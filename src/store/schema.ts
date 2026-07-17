import type Database from 'better-sqlite3';
import { ACTOR_TYPES, DEBATE_STATES, EVENT_TYPES } from '../events/enums.js';

/**
 * Render `CHECK (col IN ('a','b'))` from a member list.
 *
 * SQLite has no native enum. Generating the constraint from the same union
 * that feeds the TypeBox schemas is what keeps the database and the types
 * from disagreeing — the predecessor shipped free-text columns and needed a
 * migration to add pgEnum later.
 *
 * Members come from `as const` tuples in enums.ts, never from user input, so
 * there is no injection surface here.
 */
export function checkConstraint(column: string, members: readonly string[]): string {
  const list = members.map((m) => `'${m}'`).join(',');
  return `CHECK (${column} IN (${list}))`;
}

export const SCHEMA_DDL = `
CREATE TABLE IF NOT EXISTS debates (
  id          TEXT PRIMARY KEY,
  state       TEXT NOT NULL ${checkConstraint('state', DEBATE_STATES)},
  created_at  TEXT NOT NULL,
  updated_at  TEXT
);

CREATE TABLE IF NOT EXISTS events (
  debate_id        TEXT NOT NULL REFERENCES debates(id),
  sequence_number  INTEGER NOT NULL,
  event_type       TEXT NOT NULL ${checkConstraint('event_type', EVENT_TYPES)},
  actor_type       TEXT NOT NULL ${checkConstraint('actor_type', ACTOR_TYPES)},
  actor_id         TEXT,
  payload          TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  PRIMARY KEY (debate_id, sequence_number)
);

CREATE INDEX IF NOT EXISTS idx_events_debate_seq
  ON events (debate_id, sequence_number);
`;

/**
 * Apply the schema and the pragmas the store's guarantees depend on.
 *
 * foreign_keys is off by default in SQLite and must be set per connection.
 * Without it, an event could reference a debate that does not exist.
 */
export function applySchema(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA_DDL);
}
