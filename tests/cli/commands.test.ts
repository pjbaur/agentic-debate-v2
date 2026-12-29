import { describe, it, expect, afterAll, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { openStore } from '@/store/sqlite.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

// Every case starts a real CLI process, which takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

// Only the offline commands are spawned here: nothing below can reach a provider.
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'debate-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function cli(...args: string[]) {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/cli.ts', ...args], { cwd: ROOT, encoding: 'utf-8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };
const rfd = (a: number, b: number) => JSON.stringify({ debater_a: { clash: a, impact: 3, framework_integrity: 3 }, debater_b: { clash: b, impact: 3, framework_integrity: 3 }, rationale: 'r' });

async function seed(db: string, id: string, topic: string, judge: string): Promise<void> {
  const store = openStore(db);
  try {
    await runDebate({
      store, debateId: id, topic, genre: 'philosophy', config: CONFIG,
      port: new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: judge }] }),
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
    });
  } finally {
    store.close();
  }
}

describe('debate with an unknown or missing command', () => {
  it.each([[['replya', 'abc']], [['lsit']]])('prints help and exits non-zero for %j', (args) => {
    const r = cli(...args);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`unknown command "${args[0]}"`);
    expect(r.out).toContain('Usage:');
  });

  it('prints help for no command', () => {
    const r = cli();
    expect(r.code).toBe(0);
    expect(r.out).toContain('Usage:');
  });

  it('leaves --help on a command with an argument alone', () => {
    const r = cli('replay', 'abc', '--help');
    expect(r.code).toBe(0);
    expect(r.err).toBe('');
  });
});

describe('debate replay with an unknown id', () => {
  it('gives the export message and creates no database', () => {
    const db = join(dir, 'absent.db');
    const r = cli('replay', 'nope', '--db', db);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(`no debate with id nope in ${db}`);
    expect(existsSync(db)).toBe(false);
  });

  it('gives the same message for an existing database', async () => {
    const db = join(dir, 'one.db');
    await seed(db, 'd1', 'T', rfd(3, 3));
    expect(cli('replay', 'nope', '--db', db).err.trim()).toBe(cli('export', 'nope', '--db', db).err.trim());
    expect(cli('replay', 'd1', '--db', db).out).toContain('debate d1');
  });
});

describe('debate list', () => {
  it('shows id, date, state, speakers, winner and topic, oldest first', async () => {
    const db = join(dir, 'list.db');
    await seed(db, 'd-win', 'First\ntopic', rfd(2, 5));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await seed(db, 'd-draw', 'Second topic', rfd(3, 3));
    await new Promise((resolve) => setTimeout(resolve, 5));
    await seed(db, 'd-none', 'Third topic', 'not json');
    const r = cli('list', '--db', db);
    expect(r.code).toBe(0);
    const rows = r.out.trim().split('\n').map((line) => line.split('\t'));
    const date = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/);
    expect(rows).toEqual([
      ['d-win', date, 'completed', 'Socrates vs Nietzsche', 'winner: Nietzsche', 'First topic'],
      ['d-draw', date, 'completed', 'Socrates vs Nietzsche', 'winner: draw', 'Second topic'],
      ['d-none', date, 'completed', 'Socrates vs Nietzsche', 'winner: -', 'Third topic'],
    ]);
  });

  it('says so when there are none, without creating a database', () => {
    const db = join(dir, 'none.db');
    const r = cli('list', '--db', db);
    expect(r.code).toBe(0);
    expect(r.out.trim()).toBe(`no debates in ${db}`);
    expect(existsSync(db)).toBe(false);
  });
});

describe('read-only commands given a path with no database', () => {
  // [command and arguments, expected message for that path]
  const cases: Array<[string[], (db: string) => string]> = [
    [['export', 'nope'], (db) => `no debate with id nope in ${db}`],
    [['stats'], (db) => `no database at ${db}`],
    [['stats', '--json'], (db) => `no database at ${db}`],
    [['prune', '--dry-run', '--max-count', '1'], (db) => `no database at ${db}`],
  ];

  it.each(cases)('%j fails, names the path and leaves no file', (args, message) => {
    const empty = mkdtempSync(join(dir, 'missing-'));
    const db = join(empty, 'typo.db');
    const r = cli(...args, '--db', db);
    expect(r.code).toBe(1);
    expect(r.err.trim()).toBe(message(db));
    expect(r.out).toBe('');
    expect(readdirSync(empty)).toEqual([]);
  });

  it('finds an existing database by a path with stray spaces, as the store opens it', async () => {
    const db = join(dir, 'spaces.db');
    await seed(db, 'd1', 'T', rfd(3, 3));
    for (const args of [['export', 'd1'], ['stats'], ['prune', '--dry-run', '--max-count', '1']]) {
      expect(cli(...args, '--db', ` ${db} `).code).toBe(0);
    }
  });
});
