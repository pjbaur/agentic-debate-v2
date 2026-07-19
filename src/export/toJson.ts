import type { DebateState } from '../events/enums.js';
import { deriveState } from '../replay/reconstruct.js';
import type { SqliteStore, StoredEvent } from '../store/sqlite.js';

/**
 * A debate exported as its full, ordered event stream plus a small header. The
 * events ARE the export — nothing is filtered or summarized — because the event
 * stream is the system of record. Redacted export is deferred past the gate;
 * this is plain JSON only.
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
 * of the stream alone and agrees with replay.
 */
export function buildExport(debateId: string, events: StoredEvent[]): DebateExport {
  return {
    debate_id: debateId,
    state: deriveState(events),
    event_count: events.length,
    events,
  };
}

/** Read a debate's stream from the store and build its export. */
export function exportDebate(store: SqliteStore, debateId: string): DebateExport {
  return buildExport(debateId, store.readStream(debateId));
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
