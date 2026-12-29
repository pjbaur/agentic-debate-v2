import Database from 'better-sqlite3';
import type { DebateState } from '../events/enums.js';
import { assertValidated, type ValidatedEvent } from '../events/validate.js';
import { lockDatabase } from './lock.js';
import { applySchema } from './schema.js';

declare const txBrand: unique symbol;

/**
 * Opaque proof that a write is running inside a transaction.
 *
 * appendEvent and setState demand one, and only transact() can produce one,
 * so there is no non-atomic path to the database — not a discouraged one, an
 * absent one. This is the type-level form of the predecessor's Phase 2 fix,
 * which had to find and wrap five already-written call sites by hand.
 *
 * The brand is a `declare const unique symbol` used as a computed key, the
 * same shape as ValidatedEvent. `unique symbol` is illegal as an interface
 * property *type*, so `readonly _txBrand: unique symbol` does not compile.
 */
export interface Tx {
  readonly [txBrand]: true;
}

export interface StoredEvent {
  debate_id: string;
  sequence_number: number;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  payload: unknown;
  created_at: string;
}

/**
 * A debate row's public projection. `created_at` is NOT NULL on every row;
 * `updated_at` is set on state changes and is otherwise null. Retention reads
 * `created_at` for both age and recency (see `src/protocol/retention.ts`).
 */
export interface DebateRow {
  id: string;
  state: string;
  created_at: string;
  updated_at: string | null;
  /** For a fork, the debate it was copied from (which may have been deleted). */
  parent_id?: string | null;
}

/**
 * Someone else appended to this debate since the caller last looked: a second
 * process or call is driving it. Nothing was written.
 */
export class StreamMovedError extends Error {
  constructor(debateId: string) {
    super(`debate ${debateId} is being driven by someone else; nothing was written`);
    this.name = 'StreamMovedError';
  }
}

interface EventRow {
  debate_id: string;
  sequence_number: number;
  event_type: string;
  actor_type: string;
  actor_id: string | null;
  payload: string;
  created_at: string;
}

export class SqliteStore {
  private readonly db: Database.Database;
  private inTransaction = false;

  constructor(db: Database.Database, private readonly onClose: () => void = () => {}) {
    this.db = db;
  }

  /**
   * Run `fn` inside a SQLite transaction, committing on return and rolling
   * back on throw.
   *
   * better-sqlite3 transactions are synchronous, so `fn` must be synchronous.
   * That is a feature: an async callback could interleave awaits inside what
   * looks like a transaction, and the atomicity would be a comfortable lie.
   */
  transact<T>(fn: (tx: Tx) => T): T {
    const tx = {} as Tx;
    const runner = this.db.transaction((inner: (tx: Tx) => T) => {
      this.inTransaction = true;
      try {
        return inner(tx);
      } finally {
        this.inTransaction = false;
      }
    });
    // IMMEDIATE takes the write lock before the first read, so a second process
    // waits its turn instead of reading a stream that is about to move.
    return runner.immediate(fn);
  }

  private assertInTransaction(): void {
    if (!this.inTransaction) {
      throw new Error('write attempted outside a transaction');
    }
  }

  createDebate(_tx: Tx, id: string, state: DebateState): void {
    this.assertInTransaction();
    this.db
      .prepare('INSERT INTO debates (id, state, created_at) VALUES (?, ?, ?)')
      .run(id, state, new Date().toISOString());
  }

  /**
   * Append an event, assigning its sequence_number inside the transaction.
   *
   * The MAX+1 read and the insert are in the same transaction, so with one
   * writer there are no gaps and no races.
   *
   * Two independent gates keep unvalidated data out. The ValidatedEvent type
   * catches accidental misuse at compile time. assertValidated catches the
   * deliberate `raw as ValidatedEvent` cast, which TypeScript permits in one
   * step because ValidatedEvent is a structural subtype of DebateEvent — the
   * type alone is not enough, so the runtime registry is what makes "no
   * unvalidated event reaches the database" true rather than aspirational.
   *
   * `after` is where the caller believes the stream ends: its last sequence number,
   * and how it starts (`startOf`), because an id can be used again after a prune.
   * When given, the append is refused (StreamMovedError) if the stream has
   * moved past it or is another one.
   *
   * @returns the assigned sequence number
   */
  appendEvent(_tx: Tx, event: ValidatedEvent, after?: { readonly start: string; readonly last: number }): number {
    this.assertInTransaction();
    assertValidated(event);
    const row = this.db
      .prepare(
        `SELECT COALESCE(MAX(sequence_number), 0) + 1 AS next FROM events WHERE debate_id = ?`,
      )
      .get(event.debate_id) as { next: number };
    if (after && (row.next !== after.last + 1 || this.startOf(event.debate_id) !== after.start)) throw new StreamMovedError(event.debate_id);

    this.db
      .prepare(
        `INSERT INTO events
           (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        event.debate_id,
        row.next,
        event.event_type,
        event.actor_type,
        event.actor_id,
        JSON.stringify(event.payload),
        new Date().toISOString(),
      );

    return row.next;
  }

  /** What tells a stream from a later one under the same id: when its first event was
   *  written, which can be the same millisecond, and what that event says. */
  startOf(debateId: string): string | null {
    const first = this.db
      .prepare('SELECT created_at, payload FROM events WHERE debate_id = ? AND sequence_number = 1')
      .get(debateId) as { created_at: string; payload: string } | undefined;
    return first ? `${first.created_at} ${first.payload}` : null;
  }

  setState(_tx: Tx, id: string, state: DebateState): void {
    this.assertInTransaction();
    const result = this.db
      .prepare('UPDATE debates SET state = ?, updated_at = ? WHERE id = ?')
      .run(state, new Date().toISOString(), id);
    if (result.changes === 0) {
      throw new Error(`no debate with id ${id}`);
    }
  }

  readStream(debateId: string): StoredEvent[] {
    const rows = this.db
      .prepare('SELECT * FROM events WHERE debate_id = ? ORDER BY sequence_number ASC')
      .all(debateId) as EventRow[];
    return rows.map((row) => ({ ...row, payload: JSON.parse(row.payload) as unknown }));
  }

  /**
   * Every debate row, ordered `created_at` ASC (oldest first) so the retention
   * selector can reason about age and recency in a single pass. Read-only: like
   * `readStream`/`readState` it needs no transaction.
   */
  listDebates(): DebateRow[] {
    return this.db
      .prepare(
        `SELECT id, state, created_at, updated_at,
                (SELECT json_extract(payload, '$.parent_id') FROM events
                  WHERE debate_id = debates.id AND event_type = 'debate_forked') AS parent_id
           FROM debates ORDER BY created_at ASC`,
      )
      .all() as DebateRow[];
  }

  /**
   * Delete an entire debate stream: every event for the debate, then the debate
   * row. Requires the `Tx` handle — the only sanctioned delete path goes through
   * `transact`, exactly like `appendEvent`/`setState`, so a non-atomic prune is
   * unrepresentable. This is the one exception to "the stream is immutable"
   * (documented in SPEC §13): whole-stream only, operator-invoked, never partial.
   *
   * The `events.debate_id` FK carries no `ON DELETE CASCADE`, so the events must
   * be deleted before the debate row. Deleting both explicitly also survives a
   * future relaxation of the FK. Idempotent for an unknown id: deleting zero rows
   * is not an error, so an operator re-running prune after a partial failure
   * does not abort the batch.
   */
  deleteStream(_tx: Tx, debateId: string): void {
    this.assertInTransaction();
    this.db.prepare('DELETE FROM events WHERE debate_id = ?').run(debateId);
    this.db.prepare('DELETE FROM debates WHERE id = ?').run(debateId);
  }

  readState(debateId: string): DebateState | null {
    const row = this.db.prepare('SELECT state FROM debates WHERE id = ?').get(debateId) as
      | { state: DebateState }
      | undefined;
    return row?.state ?? null;
  }

  close(): void {
    this.db.close();
    this.onClose();
  }
}

/** Open a database. Whoever may spend money on it asks for `exclusive`: a second one
 *  is refused with a plain sentence (see `lock.ts`) until this store is closed. */
export function openStore(file: string, { exclusive = false }: { exclusive?: boolean } = {}): SqliteStore {
  const path = file.trim(); // as the driver does, so that the lock is on the file it opens
  const release = exclusive ? lockDatabase(path) : () => {};
  let db: Database.Database | undefined;
  try {
    db = new Database(path);
    applySchema(db);
  } catch (error) {
    db?.close();
    release();
    throw error;
  }
  return new SqliteStore(db, release);
}
