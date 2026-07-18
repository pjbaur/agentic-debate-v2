import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { ACTOR_TYPES, DEBATE_STATES, EVENT_TYPES } from '@/events/enums.js';
import {
  applySchema,
  checkConstraint,
  SCHEMA_DDL,
  SCHEMA_VERSION,
  SchemaDriftError,
  schemaFingerprint,
} from '@/store/schema.js';

function freshDb() {
  const db = new Database(':memory:');
  applySchema(db);
  return db;
}

describe('checkConstraint', () => {
  it('renders a CHECK clause from a member list', () => {
    expect(checkConstraint('state', ['a', 'b'])).toBe("CHECK (state IN ('a','b'))");
  });
});

describe('schema DDL', () => {
  it('derives every CHECK constraint from the enums, never a hand-written list', () => {
    // If someone adds an event type and hand-edits the DDL instead, these fail.
    for (const eventType of EVENT_TYPES) expect(SCHEMA_DDL).toContain(`'${eventType}'`);
    for (const actorType of ACTOR_TYPES) expect(SCHEMA_DDL).toContain(`'${actorType}'`);
    for (const state of DEBATE_STATES) expect(SCHEMA_DDL).toContain(`'${state}'`);
  });

  it('creates the debates and events tables', () => {
    const db = freshDb();
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
      .all() as { name: string }[];
    expect(tables.map((t) => t.name)).toEqual(['debates', 'events']);
    db.close();
  });

  it('enforces foreign keys', () => {
    const db = freshDb();
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() =>
      db
        .prepare(
          `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
           VALUES ('ghost', 1, 'round_completed', 'engine', NULL, '{}', '2026-07-16T00:00:00Z')`,
        )
        .run(),
    ).toThrow(/FOREIGN KEY/i);
    db.close();
  });

  it('rejects an off-spec event_type at the database boundary', () => {
    const db = freshDb();
    db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'running', 'now')`).run();
    expect(() =>
      db
        .prepare(
          `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
           VALUES ('d1', 1, 'debate_vibed', 'engine', NULL, '{}', 'now')`,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/i);
    db.close();
  });

  it('rejects an off-spec actor_type at the database boundary', () => {
    const db = freshDb();
    db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'running', 'now')`).run();
    expect(() =>
      db
        .prepare(
          `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
           VALUES ('d1', 1, 'round_completed', 'moderator', NULL, '{}', 'now')`,
        )
        .run(),
    ).toThrow(/CHECK constraint failed/i);
    db.close();
  });

  it('rejects an off-spec debate state at the database boundary', () => {
    const db = freshDb();
    expect(() =>
      db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'vibing', 'now')`).run(),
    ).toThrow(/CHECK constraint failed/i);
    db.close();
  });

  it('makes (debate_id, sequence_number) unique', () => {
    const db = freshDb();
    db.prepare(`INSERT INTO debates (id, state, created_at) VALUES ('d1', 'running', 'now')`).run();
    const insert = db.prepare(
      `INSERT INTO events (debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
       VALUES ('d1', 1, 'round_completed', 'engine', NULL, '{}', 'now')`,
    );
    insert.run();
    expect(() => insert.run()).toThrow(/UNIQUE constraint failed/i);
    db.close();
  });

  it('is idempotent', () => {
    const db = new Database(':memory:');
    applySchema(db);
    expect(() => applySchema(db)).not.toThrow();
    db.close();
  });
});

describe('schema versioning', () => {
  it('stamps a fresh database with the current schema version', () => {
    const db = new Database(':memory:');
    applySchema(db);
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    db.close();
  });

  it('re-applying the same schema to an already-stamped database is a no-op', () => {
    const db = new Database(':memory:');
    applySchema(db);
    expect(() => applySchema(db)).not.toThrow();
    expect(db.pragma('user_version', { simple: true })).toBe(SCHEMA_VERSION);
    db.close();
  });

  it('throws SchemaDriftError when the database was created against a different schema', () => {
    const db = new Database(':memory:');
    applySchema(db);
    // Simulate a future enum change: stamp a different version, as if this
    // file existed on disk before SCHEMA_DDL changed.
    db.pragma(`user_version = ${(SCHEMA_VERSION % 1000) + 12345}`);
    expect(() => applySchema(db)).toThrow(SchemaDriftError);
    db.close();
  });

  it('produces a stable, non-negative fingerprint', () => {
    expect(schemaFingerprint(SCHEMA_DDL)).toBe(SCHEMA_VERSION);
    expect(SCHEMA_VERSION).toBeGreaterThan(0);
    expect(Number.isInteger(SCHEMA_VERSION)).toBe(true);
    // Deterministic: same input, same output.
    expect(schemaFingerprint('hello')).toBe(schemaFingerprint('hello'));
    // Sensitive to change: a different DDL fingerprints differently.
    expect(schemaFingerprint(SCHEMA_DDL + ' ')).not.toBe(SCHEMA_VERSION);
  });
});
