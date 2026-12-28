import { closeSync, fsyncSync, lstatSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type Database from 'better-sqlite3';

/**
 * Fingerprints of earlier schemas this build can read. Every one of them differs
 * from the current schema only by CHECK lists that have since gained members, so
 * a row that was legal then is legal now and moves over unchanged.
 */
export const LEGACY_SCHEMA_VERSIONS: ReadonlySet<number> = new Set([
  1282112077, // before the last_word_v1 events and the audience actor
]);

function flush(path: string): void {
  const fd = openSync(path, 'r');
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/**
 * Write the database as it is now to `<path>.bak-<version>`, on disk before the
 * migration starts. A name that is taken is somebody's data: leave it and use the
 * next one. So is a name with a stale `-wal`, `-shm` or `-journal` beside it, which
 * SQLite would read into the backup. Only a backup left by an earlier try is used
 * again, never a second name (a link) of a file that is still in use.
 */
function backup(db: Database.Database, from: number): void {
  const bytes = db.serialize();
  const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
  let target = `${db.name}.bak-${from}`;
  for (;; target += '+') {
    if (['-wal', '-shm', '-journal'].some((suffix) => stat(target + suffix))) continue;
    const taken = stat(target);
    if (!taken) {
      writeFileSync(target, bytes, { mode: statSync(db.name).mode, flag: 'wx' });
      break;
    }
    if (taken.isFile() && taken.nlink === 1 && readFileSync(target).equals(bytes)) break;
  }
  flush(target);
  // The new name is on disk only once its directory is. Windows cannot open one.
  if (process.platform !== 'win32') flush(dirname(target));
}

/**
 * Rebuild both tables under the current DDL. SQLite cannot alter a CHECK, so the
 * rows are copied into fresh tables, in one transaction that stamps the version
 * last: whatever fails before the commit leaves the original as it was.
 */
export function migrate(db: Database.Database, from: number, to: { ddl: string; version: number }): void {
  // A table rebuild needs this off, and the pragma is ignored inside a transaction.
  db.pragma('foreign_keys = OFF');
  try {
    db.transaction(() => {
      // Another process may have migrated while this one waited for the lock.
      if (db.pragma('user_version', { simple: true }) !== from) return;
      if (!db.memory) backup(db, from);

      db.exec(`
        DROP INDEX IF EXISTS idx_events_debate_seq;
        ALTER TABLE events RENAME TO events_legacy;
        ALTER TABLE debates RENAME TO debates_legacy;
        ${to.ddl}
        INSERT INTO debates (rowid, id, state, created_at, updated_at)
          SELECT rowid, id, state, created_at, updated_at FROM debates_legacy;
        INSERT INTO events (rowid, debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at)
          SELECT rowid, debate_id, sequence_number, event_type, actor_type, actor_id, payload, created_at FROM events_legacy;
      `);

      const count = (table: string): number =>
        (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
      for (const table of ['debates', 'events']) {
        if (count(table) !== count(`${table}_legacy`)) throw new Error(`migration lost rows of ${table}`);
      }
      db.exec('DROP TABLE events_legacy; DROP TABLE debates_legacy;');
      const orphans = db.pragma('foreign_key_check') as unknown[];
      if (orphans.length > 0) throw new Error(`migration found ${orphans.length} event(s) without a debate`);

      db.pragma(`user_version = ${to.version}`);
    }).immediate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}
