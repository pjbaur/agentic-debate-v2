/**
 * The debate CLI. Subcommands:
 *   run          — run a real debate against PiLlm (spends money) and persist it
 *   resume <id>  — resume a stopped debate against PiLlm (spends money)
 *   rejudge <id> — re-run a failed judge panel, append-only (spends money);
 *                  reopens a judge_evaluation_failed debate for a fresh attempt
 *   live <topic> — run a debate and stream it live over a local SSE server
 *                  (spends money); open the printed URL or `curl -N <url>feed`
 *   play         — open Last Word in the browser: recorded and stored debates;
 *                  writes new ones only with --live (spends money)
 *   record <file> — record dilemmas and every question on their floor into
 *                  recordings/ (spends money); resumable
 *   replay <id>  — reconstruct and print a stored debate's transcript and result
 *   list         — one line per stored debate: id, date, state, speakers,
 *                  winner, topic (tab-separated; read-only)
 *   export <id>  — print a stored debate's full event stream as JSON
 *   prune        — delete whole debate streams aged out of retention (operator
 *                  action; --max-age-ms / --max-count, --dry-run)
 *   stats        — cross-debate rollup (counts, wins, mean KPI, cost/tokens);
 *                  read-only, pure over the stored streams (--json for machine)
 *
 * A file-backed store (default ./debates.db, --db to override) persists a run so
 * a later replay/export can read it. Only `run`/`resume`/`rejudge`/`live`/`record` and
 * `play --live` touch the network;
 * the read paths and `prune`/`stats` are pure over the stored stream.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { cac } from 'cac';
import { validateConfig } from './config/validate.js';
import type { ModelConfig, RawConfig } from './config/defaults.js';
import { parseDebatePreset, type DebatePreset } from './config/preset.js';
import type { ConfigSnapshot, DebateForkedPayload, DebateStartedPayload, PersonaSnapshot } from './events/types.js';
import { loadPersona } from './personas/loader.js';
import { runDebate, resumeDebate, rejudgeDebate } from './protocol/engine.js';
import type { RoleKey } from './events/enums.js';
import { currentAttempt } from './protocol/resume.js';
import { buildPersonaDigest } from './memory/digest.js';
import { modelProblem, PiLlm } from './llm/pi.js';
import { JsonlObs, NOOP_OBS, RedactingObs, type ObsPort } from './obs/port.js';
import { NOOP_FEED, SseFeed, type FeedPort } from './obs/feed.js';
import { openBrowser, startPlay } from './play/play.js';
import { loadDilemmas, recordDilemmas } from './play/record.js';
import { adviceNotice } from './play/start.js';
import { serveFeed } from './server/feed-server.js';
import { lockDatabase, refuseSecondName } from './store/lock.js';
import { openStore, type SqliteStore } from './store/sqlite.js';
import { prune, selectForPrune, type RetentionPolicy } from './protocol/retention.js';
import { parseRedactionPolicy, type RedactionPolicy } from './protocol/redaction.js';
import { reconstruct, type DebateReplay } from './replay/reconstruct.js';
import { buildExport, toJson } from './export/toJson.js';
import { computeDebateStats, rollup, type Stats } from './protocol/stats.js';

const DEFAULT_DB = './debates.db';
const DEFAULT_GENRE = 'philosophy';
const DEFAULT_PERSONA_A = 'socrates';
const DEFAULT_PERSONA_B = 'nietzsche';

export interface RunFlags {
  maxRounds?: string;
  maxRetries?: string;
  turnTimeoutMs?: string;
  maxTurnLength?: string;
  judge?: boolean;
  judgeCount?: string;
  moderatorEnabled?: boolean;
  questionRound?: boolean;
  genreHints?: boolean;
  strictCoreTextOnly?: boolean;
  applyModernContext?: boolean;
  personaMemory?: boolean;
  modelDebaterA?: string;
  modelDebaterB?: string;
  modelJudge?: string;
  modelModerator?: string;
  trace?: boolean;
  traceFile?: string;
  redactFile?: string;
  feed?: boolean;
  feedFile?: string;
}

/**
 * Read and validate a `--redact-file` policy. The file is JSON matching
 * `RedactionPolicy`; a missing/unreadable file or a malformed shape throws
 * (the caller turns that into a CLI error). Reading eagerly means a bad policy
 * fails the command before any LLM call or write, not silently at first emit.
 */
export function loadRedactionPolicyFile(path: string): RedactionPolicy {
  const text = readFileSync(path, 'utf-8');
  return parseRedactionPolicy(JSON.parse(text));
}

/**
 * Build the operator trace sink from CLI flags. `--trace` emits JSON-lines trace
 * records; `--trace-file <path>` directs them to a file (one append per line),
 * otherwise to stderr. Off by default returns the no-op sink. The sink is a side
 * channel — it never touches the store or the debate stream.
 *
 * `--redact-file <path>` masks the `topic` field of each trace record before it
 * is emitted ("redact logs too", Phase 4); it requires `--trace` to do anything
 * — without a sink to wrap, the flag is a no-op (file alone is not enough,
 * matching `--trace-file`).
 */
export function buildObs(flags: { trace?: boolean; traceFile?: string; redactFile?: string }): ObsPort {
  if (!flags.trace) return NOOP_OBS;
  const base: ObsPort = flags.traceFile
    ? new JsonlObs((line) => appendFileSync(flags.traceFile as string, line))
    : new JsonlObs();
  return flags.redactFile ? new RedactingObs(base, loadRedactionPolicyFile(flags.redactFile)) : base;
}

/**
 * Build the live client feed sink from CLI flags (Phase 10b). `--feed` emits the
 * engine feed as Server-Sent-Events frames; `--feed-file <path>` directs them to
 * a file (one append per frame), otherwise to stderr. Off by default returns the
 * no-op feed. The feed is a side channel — an `ObsPort` variant — it never touches
 * the store or the debate stream, and never reaches a debater/judge context.
 *
 * Enabling the feed is also what flips the engine onto the streaming completion
 * path (`port.stream`) so it can forward accepted-turn text deltas; with the feed
 * off the engine uses the batch `port.complete` path (byte-identical to pre-10b).
 */
export function buildFeed(flags: { feed?: boolean; feedFile?: string }): FeedPort {
  if (!flags.feed) return NOOP_FEED;
  return flags.feedFile
    ? new SseFeed((frame) => appendFileSync(flags.feedFile as string, frame))
    : new SseFeed();
}

/**
 * Map the provided CLI flags into a RawConfig, leaving unset fields to the
 * config defaults. Numeric flags arrive as strings from the parser and are
 * coerced; --no-judge (judge === false) is the only way to set judge_enabled.
 */
export function flagsToRawConfig(f: RunFlags): RawConfig {
  const raw: RawConfig = {};
  if (f.maxRounds !== undefined) raw.max_rounds = Number(f.maxRounds);
  if (f.maxRetries !== undefined) raw.max_retries_per_turn = Number(f.maxRetries);
  if (f.turnTimeoutMs !== undefined) raw.turn_timeout_ms = Number(f.turnTimeoutMs);
  if (f.maxTurnLength !== undefined) raw.max_turn_length = Number(f.maxTurnLength);
  if (f.judge === false) raw.judge_enabled = false;
  if (f.judgeCount !== undefined) raw.judge_count = Number(f.judgeCount);
  if (f.moderatorEnabled === true) raw.moderator_enabled = true;
  if (f.questionRound === true) raw.question_round_enabled = true;
  if (f.genreHints === true) raw.genre_hints_enabled = true;
  if (f.strictCoreTextOnly === true) raw.strict_core_text_only = true;
  if (f.applyModernContext === true) raw.apply_modern_context = true;
  if (f.personaMemory === true) raw.persona_memory_enabled = true;

  const model: Partial<ModelConfig> = {};
  if (f.modelDebaterA !== undefined) model.debater_a = f.modelDebaterA;
  if (f.modelDebaterB !== undefined) model.debater_b = f.modelDebaterB;
  if (f.modelJudge !== undefined) model.judge = f.modelJudge;
  if (f.modelModerator !== undefined) model.moderator = f.modelModerator;
  if (Object.keys(model).length > 0) raw.model = model;

  return raw;
}

/**
 * Collapse an absent/blank hint body to `null` so the snapshot path matches
 * `withHint`'s "empty ⇒ no hint" contract: a whitespace-only `hints.md` becomes
 * `null` (flag effectively off) rather than the empty string the closed
 * `debate_started.genre_hints` schema (minLength 1) would reject at start.
 */
export function normalizeGenreHint(body: string | null | undefined): string | null {
  const trimmed = body?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Resolve the per-genre hint from the `genre_hints_enabled` flag — the flag's
 * single causal effect. On → the normalized `prompts/<genre>/hints.md` body;
 * off → `null` regardless of what the file holds. Extracted from
 * `runDebateCommand` so the flag→hint coupling is unit-testable without a real
 * (money-spending) LLM run: the meta-test's runtime-effect proof for
 * `genre_hints_enabled` exercises this, not just the downstream `genreHints`
 * param. The body is what the caller snapshots into `debate_started`.
 */
export function resolveGenreHints(config: ConfigSnapshot, genre: string): string | null {
  if (!config.genre_hints_enabled) return null;
  return normalizeGenreHint(
    readFileSync(fileURLToPath(new URL(`../prompts/${genre}/hints.md`, import.meta.url)), 'utf-8'),
  );
}

/**
 * Resolve the per-role debater genre hints (Phase B cross-genre). `null` in the
 * single-genre case (`debaterGenres === null`) — the shared `genre_hints` covers
 * both debaters, byte-identical to pre-Phase-B — and `null` when
 * `genre_hints_enabled` is off (no hint to snapshot). Populated only when a debate
 * is cross-genre AND hints are on: each debater's own `prompts/<genre>/hints.md`
 * body (or `null` if that file is blank). Sibling of `resolveGenreHints`. The
 * bodies are what the caller snapshots into `debate_started.debater_genre_hints`.
 */
export function resolveDebaterGenreHints(
  config: ConfigSnapshot,
  debaterGenres: { debater_a: string; debater_b: string } | null,
): { debater_a: string | null; debater_b: string | null } | null {
  if (debaterGenres === null) return null;
  if (!config.genre_hints_enabled) return null;
  return {
    debater_a: resolveGenreHints(config, debaterGenres.debater_a),
    debater_b: resolveGenreHints(config, debaterGenres.debater_b),
  };
}

/**
 * Resolve the per-role persona-memory digests (Phase C `persona_memory_enabled`).
 * `null` when the flag is off — and crucially `buildPersonaDigest` is NOT called,
 * so no cross-debate query runs (the flag is the SOLE cause of the digest, the
 * runtime-effect the config meta-test pins). When on, each debater's digest of its
 * OWN prior debates keyed by the snapshot persona `slug` (or `null` when that
 * persona has no prior adjudicated debates). Sibling of `resolveDebaterGenreHints`;
 * takes the store because it is the one resolution that reads OTHER debates'
 * streams — the engine hot path never does. The result is what the caller snapshots
 * into `debate_started.persona_memory`. `log` (default stderr) surfaces any drop
 * beyond the recency cap so nothing is silently truncated.
 */
export function resolvePersonaMemory(
  config: ConfigSnapshot,
  store: SqliteStore,
  personaA: PersonaSnapshot,
  personaB: PersonaSnapshot,
  log: (message: string) => void = (m) => console.error(m),
): { debater_a: string | null; debater_b: string | null } | null {
  if (!config.persona_memory_enabled) return null;
  return {
    debater_a: buildPersonaDigest(store, personaA.slug, { log }),
    debater_b: buildPersonaDigest(store, personaB.slug, { log }),
  };
}

/** The known genres: the `prompts/<genre>/` directory names shipped with the CLI. */
export function knownGenres(): string[] {
  return readdirSync(fileURLToPath(new URL('../prompts/', import.meta.url)), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

/**
 * Reject a genre that names no `prompts/<genre>/` directory. A typo like
 * "sciense" would otherwise surface as a raw ENOENT from the first prompt read
 * — or, with `genre_hints_enabled` off, not until the judge-prompt read after
 * `resolveRun`. Called eagerly from `resolveRun`, so a bad genre fails the
 * command with the genre (and the known ones) named, before any store open or
 * LLM construction.
 */
export function assertKnownGenre(genre: string): void {
  const known = knownGenres();
  if (!known.includes(genre)) {
    throw new Error(`unknown genre "${genre}" (known genres: ${known.join(', ')})`);
  }
}

/**
 * Read and validate a `--config` debate preset file. JSON matching `DebatePreset`;
 * a missing/unreadable file or a malformed shape throws (the caller turns that into
 * a CLI error), and a JSON parse failure is rethrown with the offending path named.
 * Read eagerly so a bad preset fails the command before any LLM call or write —
 * the same file→validated-object seam as `loadRedactionPolicyFile`.
 */
export function loadDebatePresetFile(path: string): DebatePreset {
  const text = readFileSync(path, 'utf-8');
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`invalid JSON in debate preset ${path}: ${detail}`);
  }
  return parseDebatePreset(parsed);
}

/** The fully-resolved run: what `runDebate` needs, after applying preset + flag
 *  precedence. `genre` is the nominal / judge genre; `debaterGenres` /
 *  `debaterGenreHints` are `null` for a single-genre run (byte-identical off). */
export interface EffectiveRun {
  topic: string;
  genre: string;
  personaA: string;
  personaB: string;
  config: ConfigSnapshot;
  genreHints: string | null;
  debaterGenres: { debater_a: string; debater_b: string } | null;
  debaterGenreHints: { debater_a: string | null; debater_b: string | null } | null;
}

/**
 * Resolve the effective run from CLI flags and an optional `--config` preset,
 * applying Phase B precedence: an explicit CLI flag overrides the preset, which
 * overrides the built-in default (flag ?? preset ?? default). Pure over its inputs
 * except for reading the genre hint files — so precedence is unit-testable without
 * a money-spending LLM run (the reason `resolveGenreHints` was extracted).
 *
 * - `topic`: flag ?? preset ?? (error — a run needs a topic).
 * - `config`: preset.config is the base; flags override (model merged per-role);
 *   validated by `validateConfig` (which rejects unknown keys — still before any
 *   LLM call).
 * - `genre`: an explicit `--genre` forces a single-genre run (overriding a per-role
 *   preset); else the preset's genre (string shorthand or `{debater_a,debater_b,
 *   judge}` object); else the default. The nominal genre is the judge's genre.
 * - `debaterGenres`: `null` unless a debater's genre differs from the nominal one.
 * - `debaterGenreHints`: resolved from the flag gate for each debater's own genre.
 */
export function resolveRun(
  opts: RunFlags & { topic?: string; genre?: string; personaA?: string; personaB?: string },
  preset?: DebatePreset,
): EffectiveRun {
  const topic = opts.topic ?? preset?.topic;
  if (topic === undefined || topic.length === 0) {
    throw new Error('a topic is required: pass --topic or a --config preset with a topic');
  }

  // Config: preset.config is the base, flags override it (deep-merge `model`).
  const presetConfig = preset?.config ?? {};
  const flagConfig = flagsToRawConfig(opts);
  const mergedModel = { ...presetConfig.model, ...flagConfig.model };
  const mergedRaw: RawConfig = { ...presetConfig, ...flagConfig };
  if (Object.keys(mergedModel).length > 0) mergedRaw.model = mergedModel;
  const config = validateConfig(mergedRaw);

  // Genre spec precedence. An explicit `--genre` flag forces single-genre.
  const genreSpec: string | { debater_a: string; debater_b: string; judge: string } =
    opts.genre !== undefined ? opts.genre : (preset?.genre ?? DEFAULT_GENRE);
  const debaterGenreA = typeof genreSpec === 'string' ? genreSpec : genreSpec.debater_a;
  const debaterGenreB = typeof genreSpec === 'string' ? genreSpec : genreSpec.debater_b;
  const nominalGenre = typeof genreSpec === 'string' ? genreSpec : genreSpec.judge;

  // A genre naming no prompts/<genre>/ directory fails here, loudly, rather
  // than as a raw ENOENT from a later prompt read (see `assertKnownGenre`).
  for (const genre of new Set([nominalGenre, debaterGenreA, debaterGenreB])) assertKnownGenre(genre);

  const personaA = opts.personaA ?? preset?.personas.debater_a ?? DEFAULT_PERSONA_A;
  const personaB = opts.personaB ?? preset?.personas.debater_b ?? DEFAULT_PERSONA_B;

  // The nominal genre's hint rides the judge system prompt (and any debater whose
  // genre equals nominal, via the engine's `?? genreHints` fallback).
  const genreHints = resolveGenreHints(config, nominalGenre);

  // Single-genre when both debaters match the nominal genre → null (byte-identical).
  const debaterGenres =
    debaterGenreA === nominalGenre && debaterGenreB === nominalGenre
      ? null
      : { debater_a: debaterGenreA, debater_b: debaterGenreB };
  const debaterGenreHints = resolveDebaterGenreHints(config, debaterGenres);

  return { topic, genre: nominalGenre, personaA, personaB, config, genreHints, debaterGenres, debaterGenreHints };
}

function kpiRow(label: string, k: { clash: number; impact: number; framework_integrity: number }, indent: string): string {
  const sum = k.clash + k.impact + k.framework_integrity;
  return `${indent}${label}: clash=${k.clash} impact=${k.impact} framework_integrity=${k.framework_integrity} (sum ${sum})`;
}

function formatKpis(label: string, k: { clash: number; impact: number; framework_integrity: number }): string {
  return kpiRow(label, k, '  ');
}

/**
 * Render the per-judge panel (Phase 9b) — each judge's RFD or failure, in
 * stream order, so an operator can see how the panel voted before the aggregate.
 * Empty panel → no lines (so `judge_count === 1`, which emits no per-judge
 * events, renders byte-identically to pre-9b). Display index is `judge_index + 1`
 * — the judge's stable panel identity. The joined aggregate rationale (`Judge i:`)
 * re-counts the *successful* judges, so the two labels coincide for an all-success
 * panel but diverge when a judge failed (the aggregate skips it; the panel keeps
 * its slot).
 *
 * Phase A: a re-judged debate's panel spans multiple attempts. Entries are grouped
 * by `attempt` (undefined = attempt 1, the first pass). A single attempt keeps the
 * `panel — N judge(s):` header verbatim (byte-identical to pre-A); with two+
 * attempts each group is headed `panel (attempt K) — N judge(s):`.
 */
function formatPanel(panel: DebateReplay['panel']): string[] {
  if (panel.length === 0) return [];
  const groups = new Map<number, DebateReplay['panel']>();
  for (const judge of panel) {
    const attempt = judge.attempt ?? 1;
    const group = groups.get(attempt);
    if (group) group.push(judge);
    else groups.set(attempt, [judge]);
  }
  const attempts = [...groups.keys()].sort((a, b) => a - b);
  const labelled = attempts.length > 1;
  const lines: string[] = [];
  for (const attempt of attempts) {
    const judges = groups.get(attempt)!;
    lines.push(
      labelled
        ? `panel (attempt ${attempt}) — ${judges.length} judge(s):`
        : `panel — ${judges.length} judge(s):`,
    );
    for (const judge of judges) {
      const n = judge.judge_index + 1;
      if (judge.kind === 'recorded') {
        lines.push(`  judge ${n}:`);
        lines.push(kpiRow('debater_a', judge.rfd.debater_a, '    '));
        lines.push(kpiRow('debater_b', judge.rfd.debater_b, '    '));
        lines.push(`    rationale: ${judge.rfd.rationale}`);
      } else {
        lines.push(`  judge ${n}: failed (${judge.error_kind}): ${judge.error_message}`);
      }
    }
  }
  return lines;
}

/** Render a replayed debate for a human reader: transcript, state, result. */
export function formatReplay(r: DebateReplay): string {
  const lines: string[] = [
    `debate ${r.debate_id} — ${r.topic} [${r.genre}]`,
    `state: ${r.state}`,
    '',
    '--- transcript ---',
    r.transcript.length > 0 ? r.transcript : '(no accepted turns)',
    ...(r.final_lines ? ['', '--- sealed last lines ---', ...r.final_lines.map((l) => `${l.name}: ${l.text}`)] : []),
    '',
    '--- result ---',
  ];
  // Phase 9b: surface the per-judge panel before the aggregate RFD (sequence-
  // correct: per-judge events precede final_result_recorded). Skipped when empty.
  lines.push(...formatPanel(r.panel));
  if (r.result.kind === 'rfd') {
    lines.push('RFD:');
    lines.push(formatKpis('debater_a', r.result.rfd.debater_a));
    lines.push(formatKpis('debater_b', r.result.rfd.debater_b));
    lines.push(`  rationale: ${r.result.rfd.rationale}`);
    const e = r.result.epilogue;
    if (e?.turning_point) lines.push(`  turning point: "${e.turning_point.quote}" (${e.turning_point.effect})`);
    if (e?.best_line) lines.push(`  best line: "${e.best_line.quote}"`);
    if (e?.to_the_loser) lines.push(`  to the loser: ${e.to_the_loser}`);
  } else if (r.result.kind === 'judge_failed') {
    lines.push(`judge evaluation failed (${r.result.error_kind}): ${r.result.error_message}`);
  } else {
    lines.push('no RFD (judge disabled or not reached)');
  }
  if (r.usage_summary) {
    const cost = r.usage_summary.total.cost;
    const costStr = typeof cost === 'number' ? `, $${cost} cost` : '';
    lines.push('', `usage: ${r.usage_summary.llm_call_count} calls, ${r.usage_summary.total.input_tokens} in / ${r.usage_summary.total.output_tokens} out tokens${costStr}`);
  }
  return lines.join('\n');
}

const unknownDebate = (id: string, dbPath: string): Error => new Error(`no debate with id ${id} in ${dbPath}`);

/** Opening a store creates the file, so a read-only command asks this first.
 *  Trimmed as `openStore` trims it, to look for the file that would be opened. */
const hasDatabase = (dbPath: string): boolean => existsSync(dbPath.trim());

/** Open the store, reconstruct the debate, format it, and close. Read-only: a
 *  missing database file is reported, never created. */
export function runReplay(dbPath: string, id: string): string {
  if (!hasDatabase(dbPath)) throw unknownDebate(id, dbPath);
  const store = openStore(dbPath);
  try {
    const events = store.readStream(id);
    if (!events.some((e) => e.event_type === 'debate_started')) throw unknownDebate(id, dbPath);
    return formatReplay(reconstruct(events));
  } finally {
    store.close();
  }
}

/** One tab-separated line per stored debate, oldest first: id, date, state,
 *  speakers, winner (a name, `draw`, or `-` when unadjudicated), topic.
 *  Read-only: a missing database file is not created. */
export function runList(dbPath: string): string {
  const empty = `no debates in ${dbPath}`;
  if (!hasDatabase(dbPath)) return empty;
  const store = openStore(dbPath);
  try {
    const lines = store.listDebates().map((row) => {
      const events = store.readStream(row.id);
      const { state, topic, winner } = computeDebateStats(events);
      const started = events.find((e) => e.event_type === 'debate_started')!;
      const { personas } = started.payload as DebateStartedPayload;
      const fork = events.find((e) => e.event_type === 'debate_forked');
      const won = winner === null ? '-' : winner === 'draw' ? 'draw' : personas[winner].name;
      return [
        row.id,
        row.created_at,
        state,
        `${personas.debater_a.name} vs ${personas.debater_b.name}`,
        `winner: ${won}`,
        topic.replace(/\s+/g, ' ') + (fork ? ` (challenge to ${(fork.payload as DebateForkedPayload).parent_id})` : ''),
      ].join('\t');
    });
    return lines.length > 0 ? lines.join('\n') : empty;
  } finally {
    store.close();
  }
}

/** Open the store, export the debate as JSON, and close. Read-only: a missing
 *  database file is reported, never created.
 *  An optional `policyPath` masks free text in the exported events; the stored
 *  stream is never mutated. */
export function runExport(dbPath: string, id: string, policyPath?: string): string {
  const policy = policyPath === undefined ? undefined : loadRedactionPolicyFile(policyPath);
  if (!hasDatabase(dbPath)) throw unknownDebate(id, dbPath);
  const store = openStore(dbPath);
  try {
    const events = store.readStream(id);
    if (!events.some((e) => e.event_type === 'debate_started')) {
      throw unknownDebate(id, dbPath);
    }
    return toJson(buildExport(id, events, policy));
  } finally {
    store.close();
  }
}

export interface PruneFlags {
  db?: string;
  maxAgeMs?: string;
  maxCount?: string;
  dryRun?: boolean;
}

/** Parse the retention knobs from string CLI flags into a policy (or throw). */
export function pruneFlagsToPolicy(f: PruneFlags): RetentionPolicy {
  const policy: RetentionPolicy = {};
  if (f.maxAgeMs !== undefined) policy.max_age_ms = wholeNumber('--max-age-ms', f.maxAgeMs);
  if (f.maxCount !== undefined) policy.max_count = wholeNumber('--max-count', f.maxCount);
  return policy;
}

/** A bound that decides what gets deleted: digits only. `Number('')` is 0, which is "everything". */
function wholeNumber(flag: string, value: string): number {
  if (!/^\d+$/.test(String(value))) throw new Error(`${flag} must be a whole number, 0 or more; got "${value}"`);
  return Number(value);
}

/** The text of an option as typed: the parser turns `007` into 7. The last one wins,
 *  under any of its spellings; what follows `--` is not an option. */
export function textOption(argv: readonly string[], ...names: string[]): string | undefined {
  let value: string | undefined;
  let typedAs = names[0]!;
  for (const [i, arg] of argv.entries()) {
    if (arg === '--') break;
    for (const name of names) {
      if (arg === name) [value, typedAs] = [argv[i + 1] ?? '', name];
      else if (arg.startsWith(`${name}=`)) [value, typedAs] = [arg.slice(name.length + 1), name];
    }
  }
  if (value?.trim() === '') throw new Error(`${typedAs} needs a value`);
  return value;
}

/**
 * The parser guesses at types: `007` arrives as 7, and `""` as 0, which `prune` reads
 * as "delete everything". Every option given a number gets back what was typed.
 */
export function restoreTyped(options: Record<string, unknown>, argv: readonly string[]): void {
  const numeric = (v: unknown): boolean => typeof v === 'number' || (Array.isArray(v) && v.some(numeric));
  for (const [key, value] of Object.entries(options)) {
    if (key === '--' || !numeric(value)) continue;
    const kebab = key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
    const typed = textOption(argv, ...new Set([`--${kebab}`, `--${key}`]));
    if (typed !== undefined) options[key] = typed;
  }
}

/** A sentence before anything is created or paid for, when a model or its key is missing. */
async function requireModels(config: ConfigSnapshot, roles: readonly RoleKey[]): Promise<void> {
  for (const model of new Set(roles.map((role) => config.model[role]))) {
    const problem = await modelProblem(model);
    if (problem) throw new Error(problem);
  }
}

const rolesOf = (config: ConfigSnapshot): RoleKey[] => [
  'debater_a', 'debater_b',
  ...(config.judge_enabled ? ['judge' as const] : []),
  ...(config.moderator_enabled ? ['moderator' as const] : []),
];

/** `resume` and `rejudge` work on a stored debate: a mistyped path creates nothing,
 *  and its models are checked first. An unknown id is left to the engine to refuse. */
async function openStored(dbPath: string, id: string, roles: (config: ConfigSnapshot) => RoleKey[]): Promise<{ store: SqliteStore; release: () => void }> {
  // A lock beside a missing file is somebody about to create it: that refusal is the better answer.
  if (!hasDatabase(dbPath) && !existsSync(`${dbPath.trim()}.lock`)) throw unknownDebate(id, dbPath);
  // Held until the command ends, so that two commands never pay for the same turn.
  const release = lockDatabase(dbPath.trim());
  let store: SqliteStore | undefined;
  try {
    if (!hasDatabase(dbPath)) throw unknownDebate(id, dbPath);
    store = openStore(dbPath);
    const started = store.readStream(id).find((e) => e.event_type === 'debate_started');
    if (started) {
      const { config } = started.payload as DebateStartedPayload;
      await requireModels(config, roles(config));
    }
    return { store, release };
  } catch (error) {
    store?.close();
    release();
    throw error;
  }
}

/**
 * Plan and (unless --dry-run) execute a whole-stream prune. Requires at least
 * one policy knob: an empty policy would be a footgun (wipe everything that is
 * old enough, with no bound), so the CLI rejects it. `--dry-run` runs the pure
 * selector only, deletes nothing and never creates a missing database. Returns the planned and (when not dry-run)
 * pruned ids, oldest-first.
 */
export function runPrune(
  dbPath: string,
  policy: RetentionPolicy,
  nowMs: number,
  dryRun: boolean,
): { planned: string[]; pruned: string[] } {
  if (policy.max_age_ms === undefined && policy.max_count === undefined) {
    throw new Error('prune requires --max-age-ms or --max-count (refusing to wipe with no bound)');
  }
  if (dryRun && !hasDatabase(dbPath)) throw new Error(`no database at ${dbPath}`);
  const store = openStore(dbPath);
  try {
    const planned = selectForPrune(store.listDebates(), policy, nowMs);
    const pruned = dryRun ? [] : prune(store, policy, nowMs);
    return { planned, pruned };
  } finally {
    store.close();
  }
}

/** Render a cross-debate rollup for a human reader. Pure: no store access. */
export function formatStats(s: Stats): string {
  const f = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2));
  const st = s.by_state;
  const stateLine = `completed=${st.completed} aborted=${st.aborted} failed=${st.failed} running=${st.running} pending=${st.pending}`;
  const lines: string[] = [
    `stats — ${s.debates} debate(s)`,
    `state: ${stateLine}`,
    `adjudicated: ${s.adjudicated} (judge_failed: ${s.judge_failed})`,
    `wins: debater_a=${s.wins.debater_a} debater_b=${s.wins.debater_b} draw=${s.wins.draw}`,
  ];
  if (s.mean_kpi) {
    const m = (role: 'debater_a' | 'debater_b') =>
      `clash=${f(s.mean_kpi![role].clash)} impact=${f(s.mean_kpi![role].impact)} framework_integrity=${f(s.mean_kpi![role].framework_integrity)}`;
    lines.push(`mean KPI (adjudicated): debater_a ${m('debater_a')} | debater_b ${m('debater_b')}`);
  } else {
    lines.push('mean KPI: (none adjudicated)');
  }
  lines.push(`turns: ${s.accepted_turns} accepted`);
  lines.push(
    `totals: ${s.total_llm_calls} calls, ${s.total_input_tokens} in / ${s.total_output_tokens} out tokens, $${f(s.total_cost)} cost`,
  );
  return lines.join('\n');
}

/** Open the store, roll up every debate, and render (or emit JSON). Read-only: a
 *  missing database file is reported, never created.
 *  `--json` emits the structured `Stats`; otherwise a human summary. */
export function runStats(dbPath: string, opts: { json?: boolean } = {}): string {
  if (!hasDatabase(dbPath)) throw new Error(`no database at ${dbPath}`);
  const store = openStore(dbPath);
  try {
    const stats = rollup(store);
    return opts.json ? JSON.stringify(stats, null, 2) : formatStats(stats);
  } finally {
    store.close();
  }
}

/**
 * Run a real debate against PiLlm and persist it. This spends money and touches
 * the network — it is the one path no automated test exercises. Returns the id
 * and terminal state; the caller prints them.
 */
export async function runDebateCommand(
  opts: RunFlags & { topic?: string; db?: string; genre?: string; personaA?: string; personaB?: string; config?: string },
): Promise<{ debate_id: string; state: string }> {
  const dbPath = opts.db ?? DEFAULT_DB;
  // Phase B: an optional `--config` preset supplies topic/genre/personas/config;
  // CLI flags override it. Loaded+validated eagerly so a bad preset fails before
  // any LLM call. `resolveRun` snapshots per-role genre hints for a cross-genre
  // run; a single-genre run leaves both new fields null (byte-identical off).
  const preset = opts.config ? loadDebatePresetFile(opts.config) : undefined;
  const eff = resolveRun(opts, preset);
  const judgeBody = readFileSync(fileURLToPath(new URL(`../prompts/${eff.genre}/judge.md`, import.meta.url)), 'utf-8');
  refuseSecondName(dbPath);
  await requireModels(eff.config, rolesOf(eff.config));
  const store = openStore(dbPath);
  try {
    const personaA = loadPersona(eff.personaA);
    const personaB = loadPersona(eff.personaB);
    const debateId = randomUUID();
    // Said before the first paid call: after a failure or Ctrl-C this is how to go on.
    console.error(`debate ${debateId}; if it stops: npm run debate -- resume ${debateId} --db ${dbPath}`);
    const outcome = await runDebate({
      store,
      port: new PiLlm(),
      obs: buildObs(opts),
      feed: buildFeed(opts),
      debateId,
      topic: eff.topic,
      genre: eff.genre,
      config: eff.config,
      personas: { debater_a: personaA, debater_b: personaB },
      judgePrompt: { path: `prompts/${eff.genre}/judge.md`, body: judgeBody },
      genreHints: eff.genreHints,
      debaterGenres: eff.debaterGenres,
      debaterGenreHints: eff.debaterGenreHints,
      // Phase C: resolve each persona's own-history digest at start (the one read
      // that spans OTHER debates' streams) and snapshot it; null when the flag is
      // off (no cross-debate query runs).
      personaMemory: resolvePersonaMemory(eff.config, store, personaA, personaB),
    });
    return outcome;
  } finally {
    store.close();
  }
}

/** Resume a stored debate by id against the real PiLlm. Rehydrates everything
 *  else from the stream. */
export async function resumeDebateCommand(
  opts: { id: string; db?: string; trace?: boolean; traceFile?: string; redactFile?: string; feed?: boolean; feedFile?: string },
): Promise<{ debate_id: string; state: string }> {
  const dbPath = opts.db ?? DEFAULT_DB;
  const { store, release } = await openStored(dbPath, opts.id, rolesOf);
  try {
    return await resumeDebate({ store, port: new PiLlm(), obs: buildObs(opts), feed: buildFeed(opts), debateId: opts.id });
  } finally {
    store.close();
    release();
  }
}

/**
 * Re-run a failed judge panel against the real PiLlm (Phase A operator action).
 * Rehydrates everything from the stream and appends a fresh judge attempt; refuses
 * (throws) a debate that was not judge-failed, a judge-disabled one, or an unknown
 * id. Returns the id, terminal state, and the attempt number the re-run produced
 * (2 for the first re-judge, 3 for the next, …) so the caller can report it.
 * SIGINT or SIGTERM aborts the judge call in flight: the outcome is then
 * `stopped`, names the signal in `interrupted`, and the debate is left `running`.
 */
export async function rejudgeDebateCommand(
  opts: { id: string; db?: string; trace?: boolean; traceFile?: string; redactFile?: string; feed?: boolean; feedFile?: string },
): Promise<{ debate_id: string; state: string; attempt: number; stopped?: true; interrupted?: 'SIGINT' | 'SIGTERM' }> {
  const dbPath = opts.db ?? DEFAULT_DB;
  const { store, release } = await openStored(dbPath, opts.id, () => ['judge']);
  // Listened for only after the lock is taken: the lock's own handler exits the
  // process unless it still sees another listener when the signal arrives.
  const stopping = new AbortController();
  let interrupted: 'SIGINT' | 'SIGTERM' | undefined;
  const stop = (name: 'SIGINT' | 'SIGTERM'): void => {
    interrupted = name;
    stopping.abort();
  };
  process.once('SIGINT', stop).once('SIGTERM', stop);
  try {
    const outcome = await rejudgeDebate({ store, port: new PiLlm(), obs: buildObs(opts), feed: buildFeed(opts), debateId: opts.id, signal: stopping.signal });
    return { ...outcome, attempt: currentAttempt(store.readStream(opts.id)), ...(outcome.stopped ? { interrupted } : {}) };
  } finally {
    process.off('SIGINT', stop).off('SIGTERM', stop);
    store.close();
    release();
  }
}

/** The static client page `live` serves at `/`. Resolved from this module, so it
 *  does not depend on the working directory. */
export function loadFeedPage(): string {
  return readFileSync(fileURLToPath(new URL('./server/feed.html', import.meta.url)), 'utf-8');
}

/**
 * Run a real debate and stream it live over a local SSE server (Phase 10c).
 * Spends money (real `PiLlm`, like `run`). The server serves a static HTML client
 * at `/` and the live feed at `/feed`; the debate runs once, on the first `/feed`
 * connection, with a `FanoutFeed` injected exactly as `--feed` injects an
 * `SseFeed`. So the persisted stream is byte-identical to a `--feed` run — only
 * the feed sink differs (HTTP fanout vs stderr/file). The server is a client/
 * transport bridge: it forwards the engine's `FeedEvent`s and writes nothing to
 * the store. `--trace` may be combined for the operator trace side channel.
 */
export async function runLiveCommand(
  opts: RunFlags & { topic?: string; db?: string; genre?: string; personaA?: string; personaB?: string; port?: string; config?: string },
): Promise<{ debate_id: string; state: string }> {
  const dbPath = opts.db ?? DEFAULT_DB;
  const preset = opts.config ? loadDebatePresetFile(opts.config) : undefined;
  const eff = resolveRun(opts, preset);
  const genre = eff.genre;
  const judgeBody = readFileSync(fileURLToPath(new URL(`../prompts/${genre}/judge.md`, import.meta.url)), 'utf-8');
  const html = loadFeedPage();
  const port = Number(opts.port ?? '8787');
  refuseSecondName(dbPath);
  await requireModels(eff.config, rolesOf(eff.config));
  // Kept for after the close: thrown inside `run`, the server would report it its own way and the command would succeed.
  let refusal: unknown;
  const server = await serveFeed({
    port,
    html,
    run: async (feed) => {
      // Asked again: the debate starts only now, and the file may have got a second name while `live` waited.
      try {
        refuseSecondName(dbPath);
      } catch (error) {
        refusal = error;
        return { debate_id: '', state: 'failed' };
      }
      const store = openStore(dbPath);
      try {
        const personaA = loadPersona(eff.personaA);
        const personaB = loadPersona(eff.personaB);
        return await runDebate({
          store,
          port: new PiLlm(),
          obs: buildObs(opts),
          feed,
          debateId: randomUUID(),
          topic: eff.topic,
          genre,
          config: eff.config,
          personas: { debater_a: personaA, debater_b: personaB },
          judgePrompt: { path: `prompts/${genre}/judge.md`, body: judgeBody },
          genreHints: eff.genreHints,
          debaterGenres: eff.debaterGenres,
          debaterGenreHints: eff.debaterGenreHints,
          // Phase C: snapshot each persona's own-history digest (null when off).
          personaMemory: resolvePersonaMemory(eff.config, store, personaA, personaB),
        });
      } finally {
        store.close();
      }
    },
  });
  console.error(`live debate: open ${server.url} (or: curl -N ${server.url}feed)`);
  console.error('WARNING: `live` calls a real LLM and spends money; Ctrl-C to stop early.');
  const outcome = await server.done;
  await server.close();
  if (refusal) throw refusal;
  return outcome;
}

export function buildCli() {
  const cli = cac('debate');

  cli
    .command('run', 'Run a real debate against PiLlm and persist it (spends money)')
    .option('--topic <topic>', 'The debate topic (required unless a --config preset supplies one)')
    .option('--config <path>', 'Load a debate-configs/<name>.json preset (topic/genre/personas/config); CLI flags override it')
    .option('--db <path>', 'SQLite file to persist to', { default: DEFAULT_DB })
    .option('--genre <genre>', 'Genre (selects the judge prompt set; default philosophy). An explicit value forces a single-genre run over a --config per-role genre')
    .option('--persona-a <slug>', 'Debater A persona slug (default socrates)')
    .option('--persona-b <slug>', 'Debater B persona slug (default nietzsche)')
    .option('--max-rounds <n>', 'Override max_rounds')
    .option('--max-retries <n>', 'Override max_retries_per_turn')
    .option('--turn-timeout-ms <n>', 'Override turn_timeout_ms')
    .option('--max-turn-length <n>', 'Override max_turn_length')
    .option('--no-judge', 'Disable the judge (no RFD)')
    .option('--judge-count <n>', 'Panel size: number of judges (judge_count; default 1 = single judge)')
    .option('--moderator-enabled', 'Enable the moderator LLM stall-detection layer (moderator_enabled)')
    .option('--question-round', 'After a detected stall, let the moderator inject a curveball question (question_round_enabled; requires --moderator-enabled)')
    .option('--genre-hints', 'Append the per-genre hint to debater + judge prompts (genre_hints_enabled)')
    .option('--strict-core-text-only', 'Restrict each side to its core source material (strict_core_text_only)')
    .option('--apply-modern-context', 'Frame each side\'s arguments for a present-day reader (apply_modern_context)')
    .option('--persona-memory', 'Append a digest of each persona\'s own prior debates to its debater system prompt (persona_memory_enabled)')
    .option('--model-debater-a <m>', 'Override debater_a model')
    .option('--model-debater-b <m>', 'Override debater_b model')
    .option('--model-judge <m>', 'Override judge model')
    .option('--model-moderator <m>', 'Override moderator model (moderator stall-detection calls)')
    .option('--trace', 'Emit JSON-lines engine trace to stderr (operator side channel)')
    .option('--trace-file <path>', 'Write the JSON-lines engine trace to a file instead of stderr')
    .option('--redact-file <path>', 'Mask sensitive content in the trace via a RedactionPolicy JSON file (requires --trace)')
    .option('--feed', 'Emit the live client feed (SSE) of engine transitions + accepted-turn deltas to stderr')
    .option('--feed-file <path>', 'Write the live client feed (SSE) to a file instead of stderr')
    .action(async (opts: Record<string, unknown>) => {
      const topic = opts.topic === undefined || opts.topic === null ? undefined : String(opts.topic);
      if (topic === undefined && opts.config === undefined) {
        console.error('error: --topic is required (or pass a --config preset with a topic)');
        process.exitCode = 1;
        return;
      }
      try {
        console.error('WARNING: `run` calls a real LLM and spends money.');
        const outcome = await runDebateCommand({
          topic,
          config: opts.config as string | undefined,
          db: opts.db as string | undefined,
          genre: opts.genre as string | undefined,
          personaA: opts.personaA as string | undefined,
          personaB: opts.personaB as string | undefined,
          maxRounds: opts.maxRounds as string | undefined,
          maxRetries: opts.maxRetries as string | undefined,
          turnTimeoutMs: opts.turnTimeoutMs as string | undefined,
          maxTurnLength: opts.maxTurnLength as string | undefined,
          judge: opts.judge as boolean | undefined,
          judgeCount: opts.judgeCount as string | undefined,
          moderatorEnabled: opts.moderatorEnabled as boolean | undefined,
          questionRound: opts.questionRound as boolean | undefined,
          genreHints: opts.genreHints as boolean | undefined,
          strictCoreTextOnly: opts.strictCoreTextOnly as boolean | undefined,
          applyModernContext: opts.applyModernContext as boolean | undefined,
          personaMemory: opts.personaMemory as boolean | undefined,
          modelDebaterA: opts.modelDebaterA as string | undefined,
          modelDebaterB: opts.modelDebaterB as string | undefined,
          modelJudge: opts.modelJudge as string | undefined,
          modelModerator: opts.modelModerator as string | undefined,
          trace: opts.trace as boolean | undefined,
          traceFile: opts.traceFile as string | undefined,
          redactFile: opts.redactFile as string | undefined,
          feed: opts.feed as boolean | undefined,
          feedFile: opts.feedFile as string | undefined,
        });
        console.log(`debate ${outcome.debate_id} — ${outcome.state}`);
        console.log(`replay it: npm run debate -- replay ${outcome.debate_id} --db ${opts.db as string}`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('resume <id>', 'Resume a stopped debate (running/failed/aborted) against PiLlm (spends money)')
    .option('--db <path>', 'SQLite file to read/persist', { default: DEFAULT_DB })
    .option('--trace', 'Emit JSON-lines engine trace to stderr (operator side channel)')
    .option('--trace-file <path>', 'Write the JSON-lines engine trace to a file instead of stderr')
    .option('--redact-file <path>', 'Mask sensitive content in the trace via a RedactionPolicy JSON file (requires --trace)')
    .option('--feed', 'Emit the live client feed (SSE) of engine transitions + accepted-turn deltas to stderr')
    .option('--feed-file <path>', 'Write the live client feed (SSE) to a file instead of stderr')
    .action(async (id: string, opts: Record<string, unknown>) => {
      try {
        console.error('WARNING: `resume` calls a real LLM and spends money.');
        const outcome = await resumeDebateCommand({
          id,
          db: opts.db as string | undefined,
          trace: opts.trace as boolean | undefined,
          traceFile: opts.traceFile as string | undefined,
          redactFile: opts.redactFile as string | undefined,
          feed: opts.feed as boolean | undefined,
          feedFile: opts.feedFile as string | undefined,
        });
        console.log(`debate ${outcome.debate_id} — ${outcome.state}`);
        console.log(`replay it: npm run debate -- replay ${outcome.debate_id} --db ${opts.db as string}`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('rejudge <id>', 'Re-run a failed judge panel, append-only (operator action; spends money)')
    .option('--db <path>', 'SQLite file to read/persist', { default: DEFAULT_DB })
    .option('--trace', 'Emit JSON-lines engine trace to stderr (operator side channel)')
    .option('--trace-file <path>', 'Write the JSON-lines engine trace to a file instead of stderr')
    .option('--redact-file <path>', 'Mask sensitive content in the trace via a RedactionPolicy JSON file (requires --trace)')
    .option('--feed', 'Emit the live client feed (SSE) of engine transitions + accepted-turn deltas to stderr')
    .option('--feed-file <path>', 'Write the live client feed (SSE) to a file instead of stderr')
    .action(async (id: string, opts: Record<string, unknown>) => {
      try {
        console.error('WARNING: `rejudge` calls a real LLM and spends money.');
        const outcome = await rejudgeDebateCommand({
          id,
          db: opts.db as string | undefined,
          trace: opts.trace as boolean | undefined,
          traceFile: opts.traceFile as string | undefined,
          redactFile: opts.redactFile as string | undefined,
          feed: opts.feed as boolean | undefined,
          feedFile: opts.feedFile as string | undefined,
        });
        console.log(`debate ${outcome.debate_id} — ${outcome.state} (judge attempt ${outcome.attempt})`);
        if (outcome.stopped) {
          console.log(`stopped by ${outcome.interrupted!}; finish it: npm run debate -- resume ${outcome.debate_id} --db ${opts.db as string}`);
          // Exit at once, as `play` does: an abandoned call must not keep the process alive.
          process.exit(outcome.interrupted === 'SIGINT' ? 130 : 143);
        }
        console.log(`replay it: npm run debate -- replay ${outcome.debate_id} --db ${opts.db as string}`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('live <topic>', 'Run a debate and stream it live over a local SSE server (spends money)')
    .option('--config <path>', 'Load a debate-configs/<name>.json preset (genre/personas/config); CLI flags + the <topic> arg override it')
    .option('--db <path>', 'SQLite file to persist to', { default: DEFAULT_DB })
    .option('--genre <genre>', 'Genre (selects the judge prompt set; default philosophy). An explicit value forces a single-genre run over a --config per-role genre')
    .option('--persona-a <slug>', 'Debater A persona slug (default socrates)')
    .option('--persona-b <slug>', 'Debater B persona slug (default nietzsche)')
    .option('--port <n>', 'HTTP port for the live feed server', { default: '8787' })
    .option('--max-rounds <n>', 'Override max_rounds')
    .option('--max-retries <n>', 'Override max_retries_per_turn')
    .option('--turn-timeout-ms <n>', 'Override turn_timeout_ms')
    .option('--max-turn-length <n>', 'Override max_turn_length')
    .option('--no-judge', 'Disable the judge (no RFD)')
    .option('--judge-count <n>', 'Panel size: number of judges (judge_count; default 1 = single judge)')
    .option('--moderator-enabled', 'Enable the moderator LLM stall-detection layer (moderator_enabled)')
    .option('--question-round', 'After a detected stall, let the moderator inject a curveball question (question_round_enabled; requires --moderator-enabled)')
    .option('--genre-hints', 'Append the per-genre hint to debater + judge prompts (genre_hints_enabled)')
    .option('--strict-core-text-only', 'Restrict each side to its core source material (strict_core_text_only)')
    .option('--apply-modern-context', 'Frame each side\'s arguments for a present-day reader (apply_modern_context)')
    .option('--persona-memory', 'Append a digest of each persona\'s own prior debates to its debater system prompt (persona_memory_enabled)')
    .option('--model-debater-a <m>', 'Override debater_a model')
    .option('--model-debater-b <m>', 'Override debater_b model')
    .option('--model-judge <m>', 'Override judge model')
    .option('--model-moderator <m>', 'Override moderator model (moderator stall-detection calls)')
    .option('--trace', 'Emit JSON-lines engine trace to stderr alongside the live feed (operator side channel)')
    .option('--trace-file <path>', 'Write the JSON-lines engine trace to a file instead of stderr')
    .option('--redact-file <path>', 'Mask sensitive content in the trace via a RedactionPolicy JSON file (requires --trace)')
    .action(async (topic: string, opts: Record<string, unknown>) => {
      const t = topic === undefined || topic === null ? '' : String(topic);
      if (t.length === 0) {
        console.error('error: <topic> is required');
        process.exitCode = 1;
        return;
      }
      try {
        const outcome = await runLiveCommand({
          topic: t,
          config: opts.config as string | undefined,
          db: opts.db as string | undefined,
          genre: opts.genre as string | undefined,
          personaA: opts.personaA as string | undefined,
          personaB: opts.personaB as string | undefined,
          port: opts.port as string | undefined,
          maxRounds: opts.maxRounds as string | undefined,
          maxRetries: opts.maxRetries as string | undefined,
          turnTimeoutMs: opts.turnTimeoutMs as string | undefined,
          maxTurnLength: opts.maxTurnLength as string | undefined,
          judge: opts.judge as boolean | undefined,
          judgeCount: opts.judgeCount as string | undefined,
          moderatorEnabled: opts.moderatorEnabled as boolean | undefined,
          questionRound: opts.questionRound as boolean | undefined,
          genreHints: opts.genreHints as boolean | undefined,
          strictCoreTextOnly: opts.strictCoreTextOnly as boolean | undefined,
          applyModernContext: opts.applyModernContext as boolean | undefined,
          personaMemory: opts.personaMemory as boolean | undefined,
          modelDebaterA: opts.modelDebaterA as string | undefined,
          modelDebaterB: opts.modelDebaterB as string | undefined,
          modelJudge: opts.modelJudge as string | undefined,
          modelModerator: opts.modelModerator as string | undefined,
          trace: opts.trace as boolean | undefined,
          traceFile: opts.traceFile as string | undefined,
          redactFile: opts.redactFile as string | undefined,
        });
        console.log(`debate ${outcome.debate_id} — ${outcome.state}`);
        if (outcome.debate_id) {
          console.log(`replay it: npm run debate -- replay ${outcome.debate_id} --db ${opts.db as string}`);
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('play', 'Open Last Word in the browser: recorded and stored debates, free and without a key')
    .option('--port <n>', 'HTTP port (this computer only)', { default: '8790' })
    .option('--db <path>', 'SQLite file with your own debates (created only with --live)', { default: DEFAULT_DB })
    .option('--live', 'Also write new debates and answers with a real LLM (spends money)')
    .option('--model <provider/model>', 'Model for every role of a new debate')
    .option('--no-open', 'Do not open the browser')
    .action(async (opts: Record<string, unknown>) => {
      try {
        const live = opts.live === true;
        const server = await startPlay(
          { port: Number(opts.port), db: opts.db as string, live, model: opts.model as string | undefined },
          { createPort: () => new PiLlm(), modelProblem },
        );
        const notice = live ? await adviceNotice(modelProblem, opts.model as string | undefined) : null;
        if (notice) console.error(notice);
        console.log(`Last Word: ${server.url} (live writing is ${live ? 'on and spends money' : 'off'}; Ctrl-C stops)`);
        // Exit at once: a call still in flight would keep the process alive for minutes.
        const stop = () => void server.close().then(() => process.exit(0));
        process.once('SIGINT', stop).once('SIGTERM', stop);
        if (opts.open !== false) openBrowser(server.url);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('record <file>', 'Record dilemmas with every question on their floor, for `play` (spends money)')
    .option('--out <dir>', 'Where the recordings go, one file per dilemma', { default: 'recordings/' })
    .option('--only <ids>', 'Record these dilemma ids only (comma-separated)')
    .option('--db <path>', 'SQLite file to work in; rerun with the same one to continue', { default: './recordings.db' })
    .option('--model <provider/model>', 'Model for every role; each call to it spends money')
    .action(async (file: string, opts: Record<string, unknown>) => {
      try {
        const dilemmas = loadDilemmas(file);
        const model = opts.model as string | undefined;
        const problem = await modelProblem(model);
        if (problem) throw new Error(problem);
        const store = openStore(String(opts.db), { exclusive: true });
        console.error('WARNING: `record` calls a real LLM and spends money.');
        const notice = await adviceNotice(modelProblem, model);
        if (notice) console.error(notice);
        try {
          const complete = await recordDilemmas({
            dilemmas, only: opts.only === undefined ? undefined : String(opts.only).split(','), outDir: String(opts.out),
            store, port: new PiLlm(), model, log: (line) => console.log(line),
          });
          if (!complete) throw new Error('Not everything was finished. Run the same command again to continue.');
        } finally {
          store.close();
        }
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('replay <id>', 'Reconstruct and print a stored debate')
    .option('--db <path>', 'SQLite file to read from', { default: DEFAULT_DB })
    .action((id: string, opts: Record<string, unknown>) => {
      try {
        console.log(runReplay(opts.db as string, id));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('list', 'List stored debates: id, date, state, speakers, winner, topic (read-only)')
    .option('--db <path>', 'SQLite file to read from', { default: DEFAULT_DB })
    .action((opts: Record<string, unknown>) => {
      try {
        console.log(runList(opts.db as string));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('export <id>', 'Print a stored debate as JSON')
    .option('--db <path>', 'SQLite file to read from', { default: DEFAULT_DB })
    .option('--redact-file <path>', 'Mask sensitive content in the exported events via a RedactionPolicy JSON file')
    .action((id: string, opts: Record<string, unknown>) => {
      try {
        console.log(runExport(opts.db as string, id, opts.redactFile as string | undefined));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('prune', 'Delete whole debate streams that aged out of retention (operator action)')
    .option('--db <path>', 'SQLite file to prune', { default: DEFAULT_DB })
    .option('--max-age-ms <n>', 'Prune debates older than this many ms (by created_at)')
    .option('--max-count <n>', 'Keep at most the newest N debates, each with its forks; prune the rest')
    .option('--dry-run', 'List what would be pruned without deleting anything')
    .action((opts: Record<string, unknown>) => {
      try {
        const policy = pruneFlagsToPolicy({
          maxAgeMs: opts.maxAgeMs as string | undefined,
          maxCount: opts.maxCount as string | undefined,
        });
        // `--dry-run=true` arrives as a string: anything but "false" means look, do not delete.
        const dryRun = opts.dryRun !== undefined && opts.dryRun !== false && opts.dryRun !== 'false';
        const { planned, pruned } = runPrune(
          opts.db as string,
          policy,
          Date.now(),
          dryRun,
        );
        const verb = dryRun ? 'would prune' : 'pruned';
        const ids = dryRun ? planned : pruned;
        for (const id of ids) console.log(`${verb} ${id}`);
        console.log(`${dryRun ? 'would prune' : 'pruned'} ${ids.length} debate(s)`);
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli
    .command('stats', 'Cross-debate rollup: counts, wins, mean KPI, cost/token totals (read-only)')
    .option('--db <path>', 'SQLite file to read from', { default: DEFAULT_DB })
    .option('--json', 'Emit the structured rollup as JSON instead of a human summary')
    .action((opts: Record<string, unknown>) => {
      try {
        console.log(runStats(opts.db as string, { json: opts.json === true }));
      } catch (error) {
        console.error(error instanceof Error ? error.message : String(error));
        process.exitCode = 1;
      }
    });

  cli.on('command:*', () => {
    // Also fires for `<command> <arg> --help`, which is not an unknown command.
    if (cli.options.help) return;
    console.error(`error: unknown command "${cli.args[0]}"`);
    cli.outputHelp();
    process.exitCode = 1;
  });

  cli.help();
  return cli;
}

// Parse only when run as a script, never on import (tests import the helpers).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const cli = buildCli();
  try {
    cli.parse(process.argv, { run: false });
    if (cli.matchedCommand) restoreTyped(cli.options, cli.rawArgs);
    await cli.runMatchedCommand();
    if (!cli.matchedCommand && cli.args.length === 0 && !cli.options.help) cli.outputHelp();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
