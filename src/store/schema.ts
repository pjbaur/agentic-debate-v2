import { accessSync, constants } from 'node:fs';
import type Database from 'better-sqlite3';
import { migrate, LEGACY_SCHEMA_VERSIONS } from './migrate.js';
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
 * Deterministic string hash (FNV-1a, 32-bit), masked down to 31 bits.
 *
 * SQLite's `PRAGMA user_version` is a 32-bit *signed* integer. Masking off
 * the sign bit guarantees the result always fits as a positive value there,
 * with no risk of ever producing a negative fingerprint. No `Math.random`,
 * no `Date` — same input always produces the same output, run to run,
 * process to process.
 */
export function schemaFingerprint(ddl: string): number {
  let hash = 0x811c9dc5; // FNV offset basis
  for (let i = 0; i < ddl.length; i++) {
    hash ^= ddl.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193); // FNV prime
  }
  // >>> 0 forces unsigned 32-bit; masking to 0x7fffffff drops the sign bit,
  // leaving a deterministic, non-negative 31-bit integer.
  const masked = (hash >>> 0) & 0x7fffffff;
  // 0 is SQLite's sentinel for "fresh database" (PRAGMA user_version's
  // default). A fingerprint could legitimately hash to 0; if it did, a
  // freshly-created database would be indistinguishable from one already
  // stamped with a genuine version-0 fingerprint. Remap 0 to 1 so the
  // fingerprint space never collides with the fresh-database sentinel.
  return masked === 0 ? 1 : masked;
}

/**
 * `SCHEMA_DDL`'s fingerprint. Because `SCHEMA_DDL` is generated from the
 * enum unions in events/enums.ts, any enum change changes this value
 * automatically — there is no version constant to remember to bump.
 */
export const SCHEMA_VERSION: number = schemaFingerprint(SCHEMA_DDL);

/**
 * Thrown when an existing database's `PRAGMA user_version` does not match
 * `SCHEMA_VERSION` and is not the fresh-database sentinel (0). This means
 * the database was created against a different SCHEMA_DDL — most likely an
 * enum in events/enums.ts gained or lost a member since the database was
 * created — and its CHECK constraints no longer match what this build
 * expects. Versions listed in `LEGACY_SCHEMA_VERSIONS` are migrated instead
 * (see migrate.ts); for any other, rather than run against stale constraints
 * and silently desync the DB from the types, this fails loudly.
 */
export class SchemaDriftError extends Error {
  constructor(expected: number, found: number) {
    super(
      `Schema drift detected: database was created against schema version ${found}, ` +
        `but this build expects ${expected}. The database was created against a ` +
        `different schema that this build does not know how to migrate.`,
    );
    this.name = 'SchemaDriftError';
  }
}

function writable(path: string): boolean {
  try {
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/** SQLite does not wait its busy time for this one statement, so two processes opening
 *  one new file at once would fail the second: asked again for up to five seconds. */
function useWal(db: Database.Database): void {
  for (let tries = 1; ; tries++) {
    try {
      db.pragma('journal_mode = WAL');
      return;
    } catch (error) {
      if ((error as { code?: string }).code !== 'SQLITE_BUSY' || tries >= 250) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/**
 * Apply the schema and the pragmas the store's guarantees depend on.
 *
 * foreign_keys is off by default in SQLite and must be set per connection.
 * Without it, an event could reference a debate that does not exist.
 *
 * PRAGMA user_version is stamped with SCHEMA_VERSION, a fingerprint of
 * SCHEMA_DDL, so that a database created against a different (older or
 * newer) schema is migrated when it is known, and otherwise rejected rather
 * than silently run against stale CHECK constraints — see SchemaDriftError.
 */
export function applySchema(db: Database.Database): void {
  db.pragma('foreign_keys = ON');

  // Another process may change the file at any moment. So what to do is decided on
  // one reading, and that reading is checked again under the write lock.
  const version = (): number => db.pragma('user_version', { simple: true }) as number;
  const found = version();
  // Unstamped and holding other tables: somebody else's database, which must not gain ours.
  const foreign = (): boolean => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name NOT IN ('debates', 'events') AND name NOT LIKE 'sqlite_%'").get() !== undefined;
  // First, as two processes opening one new file collide less that way, but never on a file that is not ours.
  if (found === SCHEMA_VERSION || LEGACY_SCHEMA_VERSIONS.has(found) || (found === 0 && !foreign())) useWal(db);
  if (LEGACY_SCHEMA_VERSIONS.has(found)) {
    // A file nobody may write cannot be upgraded. Its rows are legal as they are, so it opens for reading.
    if (!db.memory && !writable(db.name)) return;
    migrate(db, found, { ddl: SCHEMA_DDL, version: SCHEMA_VERSION });
  } else if (found === 0) {
    db.transaction(() => {
      if (version() !== 0) return;
      if (foreign()) throw new Error(`${db.name} is not a debate database: it holds other tables. Choose another file with --db.`);
      db.exec(SCHEMA_DDL);
      db.pragma(`user_version = ${SCHEMA_VERSION}`);
    }).immediate();
  }

  const now = version();
  if (now !== SCHEMA_VERSION) {
    throw new SchemaDriftError(SCHEMA_VERSION, now);
  }
  db.exec(SCHEMA_DDL);
}
