import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { openStore, type DebateRow, type SqliteStore } from '@/store/sqlite.js';
import { selectForPrune, prune, type RetentionPolicy } from '@/protocol/retention.js';
import { validateEvent } from '@/events/validate.js';
import type { DebateEvent } from '@/events/types.js';

// Rows are created_at ASC by listDebates; the selector treats its input that way.
function row(id: string, createdAt: string): DebateRow {
  return { id, state: 'completed', created_at: createdAt, updated_at: createdAt };
}

const ROWS: DebateRow[] = [
  row('old', '2026-01-01T00:00:00.000Z'),
  row('mid', '2026-04-01T00:00:00.000Z'),
  row('new', '2026-07-01T00:00:00.000Z'),
];
// nowMs is just after the newest debate.
const NOW = Date.parse('2026-07-20T00:00:00.000Z');

describe('selectForPrune', () => {
  it('max_age_ms alone prunes only the debates older than the cutoff', () => {
    // 100 days before now ≈ early April 2026 → 'old' and 'mid' are older.
    const policy: RetentionPolicy = { max_age_ms: 100 * 24 * 60 * 60 * 1000 };
    expect(selectForPrune(ROWS, policy, NOW)).toEqual(['old', 'mid']);
  });

  it('max_count alone keeps the newest N and prunes the rest, oldest-first', () => {
    expect(selectForPrune(ROWS, { max_count: 1 }, NOW)).toEqual(['old', 'mid']);
    expect(selectForPrune(ROWS, { max_count: 2 }, NOW)).toEqual(['old']);
  });

  it('max_count >= rows.length prunes nothing', () => {
    expect(selectForPrune(ROWS, { max_count: 10 }, NOW)).toEqual([]);
  });

  it('max_count 0 prunes everything (keep none)', () => {
    expect(selectForPrune(ROWS, { max_count: 0 }, NOW)).toEqual(['old', 'mid', 'new']);
  });

  it('max_age_ms 0 prunes everything created strictly before now', () => {
    expect(selectForPrune(ROWS, { max_age_ms: 0 }, NOW)).toEqual(['old', 'mid', 'new']);
  });

  it('both knobs union, de-duped, oldest-first stable order', () => {
    // age prunes 'old','mid'; count 2 keeps newest 2 (prune 'old').
    // Union = {old, mid}, no duplicate even though 'old' matches both.
    const policy: RetentionPolicy = { max_age_ms: 100 * 24 * 60 * 60 * 1000, max_count: 2 };
    expect(selectForPrune(ROWS, policy, NOW)).toEqual(['old', 'mid']);
  });

  it('empty policy prunes nothing (no throw)', () => {
    expect(selectForPrune(ROWS, {}, NOW)).toEqual([]);
  });

  it('max_age boundary: exactly at the cutoff is NOT pruned (<, not <=)', () => {
    // A debate created exactly at now - max_age_ms is retained.
    const at = new Date(NOW - 1000).toISOString();
    expect(selectForPrune([row('boundary', at)], { max_age_ms: 1000 }, NOW)).toEqual([]);
  });
});

// createDebate stamps created_at from the real clock, so seed spaces the inserts
// with a real delay to make the ASC order deterministic across the three debates.
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function seed(store: SqliteStore, orderedIds: string[]): Promise<void> {
  for (const id of orderedIds) {
    store.transact((tx) => {
      store.createDebate(tx, id, 'pending');
      store.appendEvent(
        tx,
        validateEvent({
          debate_id: id,
          event_type: 'round_completed',
          actor_type: 'engine',
          actor_id: null,
          payload: { round: 1 },
        } as DebateEvent<'round_completed'>),
      );
    });
    await wait(5);
  }
}

describe('prune (atomic whole-stream delete)', () => {
  let store: SqliteStore;

  beforeEach(() => {
    store = openStore(':memory:');
  });

  afterEach(() => store.close());

  it('deletes exactly the selected streams and leaves survivors intact + contiguous', async () => {
    await seed(store, ['old', 'mid', 'new']);
    const ids = prune(store, { max_count: 1 }, Date.now());
    expect(ids).toEqual(['old', 'mid']);
    // survivors
    expect(store.listDebates().map((r) => r.id)).toEqual(['new']);
    expect(store.readStream('new').map((e) => e.sequence_number)).toEqual([1]);
    expect(store.readState('new')).toBe('pending');
    // pruned debates are fully gone — row and events.
    expect(store.readStream('old')).toEqual([]);
    expect(store.readState('mid')).toBeNull();
  });

  it('returns [] and deletes nothing for an empty policy', async () => {
    await seed(store, ['old', 'mid', 'new']);
    expect(prune(store, {}, Date.now())).toEqual([]);
    expect(store.listDebates()).toHaveLength(3);
  });

  it('respects max_age_ms against real created_at timestamps', async () => {
    await seed(store, ['old', 'mid', 'new']);
    // now far in the future relative to all seed timestamps: everything is old.
    const farFuture = Date.parse('2027-01-01T00:00:00.000Z');
    const ids = prune(store, { max_age_ms: 1 }, farFuture);
    expect(ids).toEqual(['old', 'mid', 'new']);
    expect(store.listDebates()).toEqual([]);
  });
});
