import { DEBATER_ROLE_KEYS, type DebaterRoleKey } from '../events/enums.js';
import type { DebateStartedPayload, FinalResultRecordedPayload } from '../events/types.js';
import type { SqliteStore } from '../store/sqlite.js';
import { countsAsDebate } from '../format/lastWord.js';
import { winnerOfResult, type Winner } from '../protocol/stats.js';

/**
 * Cross-session persona memory (Phase C). A pure read-side reduction over the
 * store — the same posture as `src/protocol/stats.ts` / `reconstruct`: it reads
 * `listDebates()` + each stream once, never enters `transact`, never mutates a
 * stream, and adds no event / schema / `user_version`. It is the only new
 * cross-debate read besides `stats` / `retention`.
 *
 * The digest lists a persona's OWN prior debates (matched by
 * `debate_started.personas.<role>.slug`) — topic, genre, which side it argued,
 * and the outcome (won/lost/drew by the shared unweighted KPI-sum winner rule,
 * SPEC §9). It never summarizes what the debater argued (no stored position
 * summary exists, and an LLM call in a read path is forbidden — Phase 9b keeps the
 * read side pure + deterministic). Same store ⇒ same digest.
 */

/** The most-recent completed debates listed per persona (decision 6). */
export const DEFAULT_PERSONA_MEMORY_CAP = 3;

/** The labeled header the digest opens with; also the marker the runtime-effect
 *  tests assert presence/absence of in a debater `system` prompt. */
export const PERSONA_MEMORY_HEADER = 'Your own prior debates (most recent first):';

export interface PersonaDigestOptions {
  /** Max debates listed. Defaults to `DEFAULT_PERSONA_MEMORY_CAP` (3). */
  cap?: number;
  /** Optional sink notified when matching debates are dropped beyond the cap, so
   *  the bound is never a silent truncation. Off by default (the module stays
   *  pure unless a sink is injected — the `ObsPort` convention). */
  log?: (message: string) => void;
}

type Outcome = 'won' | 'lost' | 'drew';

interface DigestEntry {
  topic: string;
  genre: string;
  role: DebaterRoleKey;
  outcome: Outcome;
}

/** The outcome from one side's perspective, given the debate's KPI-sum winner. */
function outcomeFor(role: DebaterRoleKey, winner: Winner): Outcome {
  if (winner === 'draw') return 'drew';
  return winner === role ? 'won' : 'lost';
}

/**
 * Build a persona's cross-session memory digest, or `null` when it has no prior
 * adjudicated debates. Only debates with a `final_result_recorded` (an RFD — a
 * real outcome) are listed; a completed-but-unadjudicated debate (judge disabled,
 * or `judge_evaluation_failed` with no later RFD) contributes nothing. A persona
 * that argued both sides of one debate (self-play) yields one entry per side.
 *
 * Recency follows the canonical `listDebates()` order (created_at ASC, then
 * insertion) reversed — the same ordering `retention` reasons about. The cap
 * bounds the OUTPUT; the scan is O(all debates) like `stats.rollup`.
 */
export function buildPersonaDigest(
  store: SqliteStore,
  personaSlug: string,
  opts: PersonaDigestOptions = {},
): string | null {
  const cap = opts.cap ?? DEFAULT_PERSONA_MEMORY_CAP;
  // listDebates() is created_at ASC (oldest first); reverse for most-recent-first.
  const rows = [...store.listDebates()].reverse();
  const entries: DigestEntry[] = [];
  for (const row of rows) {
    const events = store.readStream(row.id);
    const started = events.find((e) => e.event_type === 'debate_started');
    if (!started) continue;
    if (!countsAsDebate(events)) continue; // a fork (its parent counts), or a recording from elsewhere
    const rfdEvent = events.find((e) => e.event_type === 'final_result_recorded');
    if (!rfdEvent) continue; // no adjudicated outcome to report
    const sp = started.payload as DebateStartedPayload;
    const winner = winnerOfResult(rfdEvent.payload as FinalResultRecordedPayload);
    for (const role of DEBATER_ROLE_KEYS) {
      if (sp.personas[role].slug === personaSlug) {
        // The digest is this persona's OWN history, so a cross-genre debate
        // (Phase B) is labeled with the genre the matched role actually argued
        // under — `debater_genres[role]` — falling back to the nominal genre for
        // single-genre debates (debater_genres null/absent).
        const genre = sp.debater_genres?.[role] ?? sp.genre;
        entries.push({ topic: sp.topic, genre, role, outcome: outcomeFor(role, winner) });
      }
    }
  }

  if (entries.length === 0) return null;

  const shown = entries.slice(0, cap);
  const dropped = entries.length - shown.length;
  if (dropped > 0) {
    opts.log?.(
      `persona memory: showing ${cap} of ${entries.length} prior debates for "${personaSlug}" (${dropped} older omitted)`,
    );
  }

  const lines = shown.map(
    (e) => `- "${e.topic}" [${e.genre}] — as ${e.role}, ${e.outcome}`,
  );
  return [PERSONA_MEMORY_HEADER, ...lines].join('\n');
}
