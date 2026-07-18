import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import {
  UnvalidatedEventError,
  validateEvent,
  type ValidatedEvent,
} from '@/events/validate.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { SchemaDriftError } from '@/store/schema.js';
import type { DebateEvent } from '@/events/types.js';

function roundCompleted(debateId: string, round: number) {
  return validateEvent({
    debate_id: debateId,
    event_type: 'round_completed',
    actor_type: 'engine',
    actor_id: null,
    payload: { round },
  } as DebateEvent<'round_completed'>);
}

describe('SqliteStore', () => {
  let store: SqliteStore;

  beforeEach(() => {
    // Real SQLite, in memory. No RUN_DB_SMOKE gate: the storage path the
    // production code uses is the storage path every test uses.
    store = openStore(':memory:');
    store.transact((tx) => store.createDebate(tx, 'd1', 'pending'));
  });

  afterEach(() => store.close());

  it('assigns sequence numbers from 1, contiguously', () => {
    store.transact((tx) => {
      expect(store.appendEvent(tx, roundCompleted('d1', 1))).toBe(1);
      expect(store.appendEvent(tx, roundCompleted('d1', 2))).toBe(2);
      expect(store.appendEvent(tx, roundCompleted('d1', 3))).toBe(3);
    });
    expect(store.readStream('d1').map((e) => e.sequence_number)).toEqual([1, 2, 3]);
  });

  it('scopes sequence numbers per debate', () => {
    store.transact((tx) => {
      store.createDebate(tx, 'd2', 'pending');
      store.appendEvent(tx, roundCompleted('d1', 1));
      store.appendEvent(tx, roundCompleted('d2', 1));
      expect(store.appendEvent(tx, roundCompleted('d2', 2))).toBe(2);
      expect(store.appendEvent(tx, roundCompleted('d1', 2))).toBe(2);
    });
    expect(store.readStream('d1')).toHaveLength(2);
    expect(store.readStream('d2')).toHaveLength(2);
  });

  it('returns the stream ordered by sequence_number', () => {
    store.transact((tx) => {
      for (let round = 1; round <= 5; round++) store.appendEvent(tx, roundCompleted('d1', round));
    });
    const stream = store.readStream('d1');
    expect(stream.map((e) => e.sequence_number)).toEqual([1, 2, 3, 4, 5]);
    expect(stream.map((e) => (e.payload as { round: number }).round)).toEqual([1, 2, 3, 4, 5]);
  });

  it('round-trips the payload as parsed JSON', () => {
    store.transact((tx) => store.appendEvent(tx, roundCompleted('d1', 7)));
    expect(store.readStream('d1')[0]?.payload).toEqual({ round: 7 });
  });

  it('rolls back the event when the state update in the same transaction throws', () => {
    // The canonical event-sourcing failure: state and event stream diverging.
    // The predecessor ran these as separate writes for months.
    expect(() =>
      store.transact((tx) => {
        store.appendEvent(tx, roundCompleted('d1', 1));
        store.setState(tx, 'd1', 'running');
        throw new Error('boom after both writes');
      }),
    ).toThrow('boom after both writes');

    expect(store.readStream('d1')).toEqual([]);
    expect(store.readState('d1')).toBe('pending');
  });

  it('rolls back the state update when a later event append fails', () => {
    expect(() =>
      store.transact((tx) => {
        store.setState(tx, 'd1', 'running');
        store.appendEvent(tx, roundCompleted('nonexistent-debate', 1));
      }),
    ).toThrow();

    expect(store.readState('d1')).toBe('pending');
  });

  it('commits state and event together on success', () => {
    store.transact((tx) => {
      store.appendEvent(tx, roundCompleted('d1', 1));
      store.setState(tx, 'd1', 'running');
    });
    expect(store.readStream('d1')).toHaveLength(1);
    expect(store.readState('d1')).toBe('running');
  });

  it('returns the transaction function result', () => {
    expect(store.transact(() => 42)).toBe(42);
  });

  it('reads an empty stream for an unknown debate', () => {
    expect(store.readStream('never-existed')).toEqual([]);
  });

  it('reads null state for an unknown debate', () => {
    expect(store.readState('never-existed')).toBeNull();
  });

  it('refuses to setState on a debate that does not exist', () => {
    expect(() => store.transact((tx) => store.setState(tx, 'ghost', 'running'))).toThrow(
      /no debate/i,
    );
  });

  it('refuses an event forged with a cast instead of validated', () => {
    // The ValidatedEvent type cannot stop this cast on its own: TypeScript
    // permits it in one step because ValidatedEvent is a structural subtype
    // of DebateEvent. The runtime registry inside validateEvent is what makes
    // the store's guarantee real, so assert it here at the boundary that
    // depends on it.
    const forged = {
      debate_id: 'd1',
      event_type: 'round_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { round: 1 },
    } as ValidatedEvent;

    expect(() => store.transact((tx) => store.appendEvent(tx, forged))).toThrow(
      UnvalidatedEventError,
    );
    expect(store.readStream('d1')).toEqual([]);
  });

  it('stamps created_at on every event', () => {
    store.transact((tx) => store.appendEvent(tx, roundCompleted('d1', 1)));
    const created = store.readStream('d1')[0]?.created_at;
    expect(created).toBeTruthy();
    expect(() => new Date(created as string).toISOString()).not.toThrow();
  });
});

describe('openStore', () => {
  it('closes the database handle when applySchema throws on open', () => {
    const dir = mkdtempSync(join(tmpdir(), 'adv2-store-'));
    const dbPath = join(dir, 'debate.db');
    try {
      // First open stamps the current schema version.
      openStore(dbPath).close();
      // Simulate a future enum change: corrupt the stored version.
      const raw = new Database(dbPath);
      raw.pragma('user_version = 999999');
      raw.close();
      // Reopen must throw drift AND must not leak the handle.
      expect(() => openStore(dbPath)).toThrow(SchemaDriftError);
      // If the handle leaked, this second open would contend on the lock.
      const reopened = new Database(dbPath);
      expect(reopened.pragma('user_version', { simple: true })).toBe(999999);
      reopened.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
