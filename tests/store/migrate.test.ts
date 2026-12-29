import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { chmodSync, copyFileSync, existsSync, linkSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applySchema, SCHEMA_DDL, SCHEMA_VERSION, SchemaDriftError, schemaFingerprint } from '@/store/schema.js';
import { openStore, SqliteStore } from '@/store/sqlite.js';
import { reconstruct } from '@/replay/reconstruct.js';
import { runWith } from '../acceptance/_helpers.js';

const LEGACY = 1282112077;
/** Written by the last commit before the format, through `runDebate` (not hand-made). */
const FIXTURE = fileURLToPath(new URL(`./fixtures/legacy-${LEGACY}.sqlite`, import.meta.url));

/** The old DDL, verbatim; the fingerprint test below proves it is the real one. */
const LEGACY_DDL = SCHEMA_DDL
  .replace(",'floor_prepared','debate_forked','challenge_raised','challenge_answered','final_line_recorded'", '')
  .replace(",'audience'", '');

/** Every column of every row as hex, plus its storage class and rowid. */
function dump(db: Database.Database): unknown[] {
  const table = (name: string, cols: string[]) =>
    db.prepare(`SELECT rowid AS r, ${cols.map((c) => `typeof(${c}) || ':' || quote(${c}) AS ${c}`).join(', ')} FROM ${name} ORDER BY rowid`).all();
  return [
    table('debates', ['id', 'state', 'created_at', 'updated_at']),
    table('events', ['debate_id', 'sequence_number', 'event_type', 'actor_type', 'actor_id', 'payload', 'created_at']),
  ];
}
const dumpFile = (path: string): unknown[] => {
  const db = new Database(path, { readonly: true });
  try { return dump(db); } finally { db.close(); }
};
const version = (db: Database.Database) => db.pragma('user_version', { simple: true });

describe('migrating a known legacy database', () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'migrate-'));
    path = join(dir, 'debates.db');
    copyFileSync(FIXTURE, path);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const backups = () => readdirSync(dir).filter((f) => f.includes('.bak-'));

  it('knows the old schema by its real fingerprint', () => {
    expect(schemaFingerprint(LEGACY_DDL)).toBe(LEGACY);
  });

  it('keeps every row byte for byte and ends with exactly the current schema', () => {
    const before = dumpFile(path);
    expect((before[1] as unknown[]).length).toBe(12);
    openStore(path).close();
    expect(dumpFile(path)).toEqual(before);

    const db = new Database(path);
    const fresh = new Database(':memory:');
    applySchema(fresh);
    const master = (d: Database.Database) => d.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all();
    expect(master(db)).toEqual(master(fresh));
    expect(version(db)).toBe(SCHEMA_VERSION);
    db.close();
    fresh.close();
  });

  it('leaves a working store: old debates replay, new ones run, new actors are accepted', async () => {
    const store = openStore(path);
    expect(store.listDebates().map((d) => d.id)).toEqual(['z', 'a']);
    expect(reconstruct(store.readStream('z')).transcript).toContain('A\n“q”');
    await runWith({ max_rounds: 1, judge_enabled: false }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] }, store);
    expect(store.readState('d1')).toBe('completed');
    store.close();
    const db = new Database(path);
    db.prepare(`INSERT INTO events VALUES ('z', 99, 'challenge_raised', 'audience', NULL, '{}', 'now')`).run();
    db.close();
  });

  it.each([
    ['a column', `ALTER TABLE debates ADD COLUMN notes TEXT`, /debates\.notes/],
    ['a view', `CREATE VIEW report AS SELECT id FROM debates`, /report/],
  ])('refuses a database with %s of somebody else, and leaves it alone', (_what, sql, name) => {
    const db = new Database(path);
    db.exec(sql);
    db.close();
    const before = readFileSync(path);
    expect(() => openStore(path)).toThrow(name);
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(backups()).toEqual([]);
  });

  it('writes a backup that is the original database', () => {
    const before = dumpFile(path);
    openStore(path).close();
    expect(backups()).toEqual([`debates.db.bak-${LEGACY}`]);
    const copy = join(dir, backups()[0]!);
    expect(dumpFile(copy)).toEqual(before);
    const db = new Database(copy);
    expect(version(db)).toBe(LEGACY);
    db.close();
  });

  it('opens a file nobody may write for reading, and leaves it alone', () => {
    const old = new Database(path);
    old.pragma('journal_mode = WAL'); // as every file the old version wrote
    old.close();
    const before = dumpFile(path);
    chmodSync(path, 0o444);
    const store = openStore(path);
    expect(store.listDebates().map((d) => d.id)).toEqual(['z', 'a']);
    expect(() => store.transact((tx) => store.setState(tx, 'z', 'failed'))).toThrow(/readonly/);
    store.close();
    expect(dumpFile(path)).toEqual(before);
    expect(backups()).toEqual([]);
  });

  it('includes rows that so far exist only in the write-ahead log', () => {
    const writer = new Database(path);
    writer.pragma('journal_mode = WAL');
    writer.pragma('wal_autocheckpoint = 0');
    writer.prepare(`INSERT INTO debates VALUES ('late', 'running', 'now', NULL)`).run();
    openStore(path).close();
    writer.close();
    expect(JSON.stringify(dumpFile(join(dir, backups()[0]!)))).toContain('late');
    expect(JSON.stringify(dumpFile(path))).toContain('late');
  });

  it('never overwrites a different backup', () => {
    const taken = join(dir, `debates.db.bak-${LEGACY}`);
    writeFileSync(taken, 'mine');
    openStore(path).close();
    expect(readFileSync(taken, 'utf-8')).toBe('mine');
    expect(backups()).toHaveLength(2);
  });

  it.each(['-wal', '-shm', '-journal'])('never puts a backup beside a stale %s file, which SQLite would read into it', (suffix) => {
    const before = dumpFile(path);
    const name = `debates.db.bak-${LEGACY}`;
    writeFileSync(join(dir, name + suffix), 'stale');
    openStore(path).close();
    expect(existsSync(join(dir, name))).toBe(false);
    expect(readFileSync(join(dir, name + suffix), 'utf-8')).toBe('stale');
    expect(dumpFile(join(dir, `${name}+`))).toEqual(before);
  });

  it('does not take a second name of the database itself for a backup', () => {
    const name = join(dir, `debates.db.bak-${LEGACY}`);
    // As the file will be when the backup is made: the first open switches it to WAL.
    const db = new Database(path);
    db.pragma('journal_mode = WAL');
    db.close();
    linkSync(path, name);
    const before = dumpFile(path);
    openStore(path).close();
    const copy = new Database(`${name}+`);
    expect(version(copy)).toBe(LEGACY);
    copy.close();
    expect(dumpFile(`${name}+`)).toEqual(before);
  });

  /** Another process moves the file to a version nobody here knows, right after our first look at it. */
  function openWhileMoved(file: string, ddl: string): Database.Database {
    const db = new Database(file);
    const pragma = db.pragma.bind(db);
    let looks = 0;
    db.pragma = ((sql: string, options?: Database.PragmaOptions) => {
      const result = pragma(sql, options);
      if (sql === 'user_version' && ++looks === 1) {
        const other = new Database(file);
        other.exec(ddl);
        other.pragma('user_version = 424242');
        other.close();
      }
      return result;
    }) as typeof db.pragma;
    return db;
  }

  it('does not migrate a database that was moved to an unknown version after it looked', () => {
    const db = openWhileMoved(path, `ALTER TABLE debates ADD COLUMN extra TEXT; UPDATE debates SET extra = 'keep'`);
    expect(() => applySchema(db)).toThrow(SchemaDriftError);
    expect(db.prepare('SELECT DISTINCT extra FROM debates').all()).toEqual([{ extra: 'keep' }]);
    expect(version(db)).toBe(424242);
    expect(backups()).toEqual([]);
    db.close();
  });

  it('does not stamp a new database that somebody else set up first', () => {
    const db = openWhileMoved(join(dir, 'new.db'), 'CREATE TABLE theirs (x)');
    expect(() => applySchema(db)).toThrow(SchemaDriftError);
    expect(version(db)).toBe(424242);
    db.close();
  });

  it('does nothing on the second open', () => {
    openStore(path).close();
    const after = readFileSync(path);
    openStore(path).close();
    expect(readFileSync(path).equals(after)).toBe(true);
    expect(backups()).toHaveLength(1);
  });

  it('leaves the original intact when it fails half-way, and says why each time', () => {
    // An event without its debate: the tables are already rebuilt when this is found.
    const db = new Database(path);
    db.pragma('foreign_keys = OFF');
    db.prepare(`INSERT INTO events VALUES ('ghost', 1, 'round_completed', 'engine', NULL, '{}', 'now')`).run();
    db.close();
    const before = dumpFile(path);
    expect(() => openStore(path)).toThrow(/without a debate/);
    expect(() => openStore(path)).toThrow(/without a debate/);
    expect(dumpFile(path)).toEqual(before);
    const again = new Database(path);
    expect(version(again)).toBe(LEGACY);
    expect(again.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`).all()).toEqual([{ name: 'debates' }, { name: 'events' }]);
    again.close();
    expect(backups()).toHaveLength(1);
  });

  it('still refuses a version it does not know, without a backup', () => {
    const db = new Database(path);
    db.pragma('user_version = 424242');
    db.close();
    expect(() => openStore(path)).toThrow(SchemaDriftError);
    expect(backups()).toEqual([]);
  });

  it('works in memory, with foreign keys back on afterwards', async () => {
    const db = new Database(':memory:');
    db.exec(LEGACY_DDL);
    db.pragma(`user_version = ${LEGACY}`);
    await runWith({ max_rounds: 1, judge_enabled: false }, { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }] }, new SqliteStore(db));
    const before = dump(db);
    applySchema(db);
    expect(dump(db)).toEqual(before);
    expect(version(db)).toBe(SCHEMA_VERSION);
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    db.close();
  });
});
