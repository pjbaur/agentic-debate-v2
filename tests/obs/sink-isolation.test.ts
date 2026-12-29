import { describe, it, expect, vi } from 'vitest';
import { CannedLlm } from '@/llm/canned.js';
import { SseFeed } from '@/obs/feed.js';
import { JsonlObs, RedactingObs } from '@/obs/port.js';
import { runDebate, resumeDebate, rejudgeDebate } from '@/protocol/engine.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'r' });

const boom = () => { throw new Error('sink down'); };
const sinks = () => ({ obs: { enabled: true, trace: boom }, feed: { enabled: true, emit: boom } });
const params = (store: SqliteStore, port: CannedLlm) => ({
  store, port, debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
  personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
  judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
});

describe('a throwing obs or feed sink does not touch the debate', () => {
  it('runs to completion and warns once per sink', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = openStore(':memory:');
      const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
      const outcome = await runDebate({ ...params(store, port), ...sinks() });
      expect(outcome.state).toBe('completed');
      expect(store.readStream('d1').map((e) => e.event_type)).not.toContain('debate_failed');
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([
        'warning: obs sink threw; the debate continues (sink down)',
        'warning: feed sink threw; the debate continues (sink down)',
      ]);
    } finally {
      warn.mockRestore();
    }
  });

  it('catches a sink that fails later, and warns once', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', note);
    try {
      const store = openStore(':memory:');
      const later = async () => { throw new Error('disk full'); };
      const obs = new RedactingObs({ enabled: true, trace: later }, { patterns: [] });
      const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
      expect((await runDebate({ ...params(store, port), obs, feed: { enabled: true, emit: later } })).state).toBe('completed');
      await new Promise((r) => setTimeout(r, 5));
      expect(unhandled).toEqual([]);
      expect(warn.mock.calls.map((c) => String(c[0])).sort()).toEqual([
        'warning: feed sink threw; the debate continues (disk full)',
        'warning: obs sink threw; the debate continues (disk full)',
      ]);
    } finally {
      process.off('unhandledRejection', note);
      warn.mockRestore();
    }
  });

  it('catches it behind the adapters that write lines and frames, too', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    const unhandled: unknown[] = [];
    const note = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', note);
    try {
      const later = async () => { throw new Error('disk full'); };
      const port = new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] });
      await runDebate({ ...params(openStore(':memory:'), port), obs: new JsonlObs(later), feed: new SseFeed(later) });
      await new Promise((r) => setTimeout(r, 5));
      expect(unhandled).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      process.off('unhandledRejection', note);
      warn.mockRestore();
    }
  });

  it('holds for resume and rejudge', async () => {
    const warn = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = openStore(':memory:');
      await expect(runDebate(params(store, new CannedLlm({})))).rejects.toThrow();
      const resumed = await resumeDebate({ store, port: new CannedLlm({ debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: 'nope' }] }), debateId: 'd1', ...sinks() });
      expect(resumed.state).toBe('completed');
      const rejudged = await rejudgeDebate({ store, port: new CannedLlm({ judge: [{ text: RFD }] }), debateId: 'd1', ...sinks() });
      expect(rejudged.state).toBe('completed');
    } finally {
      warn.mockRestore();
    }
  });
});
