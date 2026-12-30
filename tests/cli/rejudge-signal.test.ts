import { describe, it, expect, vi, afterAll } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { openStore } from '@/store/sqlite.js';
import { rejudgeDebateCommand } from '@/cli.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

// The command builds its own PiLlm: replaced by a judge that only an abort ends.
const judge = vi.hoisted(() => ({ signal: undefined as AbortSignal | undefined, onCall: () => {} }));
vi.mock('@/llm/pi.js', () => ({
  modelProblem: async () => null,
  PiLlm: class {
    complete(_req: unknown, signal?: AbortSignal) {
      return new Promise((_resolve, reject) => {
        judge.signal = signal;
        signal?.addEventListener('abort', () => reject(new Error('aborted by provider')));
        judge.onCall();
      });
    }
  },
}));

const dir = mkdtempSync(join(tmpdir(), 'debate-rejudge-signal-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 60_000, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };

async function seedFailedJudge(db: string): Promise<void> {
  const store = openStore(db);
  try {
    await runDebate({
      store, debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
      port: new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'not json' }] }),
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'p', body: 'judge' },
    });
  } finally {
    store.close();
  }
}

describe('debate rejudge — shutdown', () => {
  it.each(['SIGINT', 'SIGTERM'] as const)('%s aborts the judge call and leaves the debate running', async (name) => {
    const db = join(dir, `${name}.db`);
    await seedFailedJudge(db);
    const listeners = process.listenerCount(name);
    judge.onCall = () => setTimeout(() => process.emit(name, name), 5);

    const outcome = await rejudgeDebateCommand({ id: 'd1', db });

    expect(outcome).toMatchObject({ state: 'running', stopped: true, interrupted: name, attempt: 2 });
    expect(judge.signal?.aborted).toBe(true);
    // Only the lock's own listener is left; it goes when the process does.
    expect(process.listenerCount(name)).toBeLessThanOrEqual(listeners + 1);
    const store = openStore(db);
    try {
      expect(store.readStream('d1').at(-1)!.event_type).toBe('debate_rejudged');
      expect(store.readState('d1')).toBe('running');
    } finally {
      store.close();
    }
  });
});
