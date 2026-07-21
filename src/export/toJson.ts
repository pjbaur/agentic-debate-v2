import type { DebateState } from '../events/enums.js';
import { redactEvents, type RedactionPolicy } from '../protocol/redaction.js';
import { deriveState } from '../replay/reconstruct.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';

/**
 * A debate exported as its full, ordered event stream plus a small header. The
 * events ARE the export — nothing is filtered or summarized — because the event
 * stream is the system of record. The optional redaction policy (Phase 4) masks
 * free text on the way out: the stored stream is never mutated, only the export
 * view is. No policy ⇒ byte-identical to the pre-redaction output.
 */
export interface DebateExport {
  debate_id: string;
  state: DebateState;
  event_count: number;
  events: StoredEvent[];
}

/**
 * Build the export view from an already-read stream. Pure: `state` is derived
 * from the events (not the store's state column), so the export is a function
 * of the stream alone and agrees with replay. When a `policy` is given the
 * events are masked first via `redactEvents` (a pure copy); masking touches only
 * free-text payload leaves, never the lifecycle/enum fields `deriveState` reads,
 * so a masked export's derived state equals an unmasked one's.
 */
export function buildExport(
  debateId: string,
  events: StoredEvent[],
  policy?: RedactionPolicy,
): DebateExport {
  const view = policy ? redactEvents(events, policy) : events;
  return {
    debate_id: debateId,
    state: deriveState(view),
    event_count: view.length,
    events: view,
  };
}

/**
 * Read a debate's stream from the store and build its export. The optional
 * `policy` masks the exported events; the store's stream is read-only here and
 * stays byte-identical regardless.
 */
export function exportDebate(
  store: SqliteStore,
  debateId: string,
  policy?: RedactionPolicy,
): DebateExport {
  return buildExport(debateId, store.readStream(debateId), policy);
}

/**
 * Serialize an export to stable JSON. Deterministic per debate: StoredEvent key
 * order is fixed and created_at is frozen once persisted, so re-exporting the
 * same stored debate produces byte-identical output. No canonicalization and no
 * fixed clock — byte-equality across different debates is neither needed nor
 * claimed.
 */
export function toJson(exp: DebateExport): string {
  return JSON.stringify(exp, null, 2);
}
