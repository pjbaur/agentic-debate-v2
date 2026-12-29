import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import { loadFeedPage } from '@/cli.js';
import { CannedLlm } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { openStore } from '@/store/sqlite.js';
import type { FeedEvent } from '@/obs/feed.js';
import type { TraceEvent } from '@/obs/port.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

/** Just enough DOM for the page script: elements with text, class and children. */
interface El { className: string; textContent: string; children: El[]; appendChild(child: El): void }
const element = (): El => {
  const el: El = { className: '', textContent: '', children: [], appendChild: (c) => void el.children.push(c) };
  return el;
};

/** Load the real page script and return its DOM plus handles to drive the stream. */
function page() {
  const byId = new Map<string, El>();
  const sources: { onmessage?: (m: { data: string }) => void; onerror?: () => void; closed: boolean }[] = [];
  class EventSource {
    onmessage?: (m: { data: string }) => void;
    onerror?: () => void;
    closed = false;
    constructor() { sources.push(this); }
    close() { this.closed = true; }
  }
  const document = {
    getElementById: (id: string) => byId.get(id) ?? byId.set(id, element()).get(id)!,
    createElement: element,
  };
  const script = /<script>([\s\S]*?)<\/script>/.exec(loadFeedPage())![1]!;
  runInNewContext(script, { document, EventSource });
  const source = sources[0]!;
  return {
    send: (ev: object) => source.onmessage!({ data: JSON.stringify(ev) }),
    drop: () => source.onerror!(),
    source,
    status: () => byId.get('status')!.textContent,
    /** Each turn block, in page order, as [speaker, text]. */
    turns: () => byId.get('transcript')!.children
      .filter((c) => c.className.startsWith('turn '))
      .map((c) => [c.children[0]!.textContent, c.children[1]!.textContent]),
  };
}

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 2, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: false, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };

async function liveRun() {
  const feed: FeedEvent[] = [];
  const trace: TraceEvent[] = [];
  await runDebate({
    store: openStore(':memory:'),
    port: new CannedLlm({ debater_a: [{ text: 'a one', chunks: ['a ', 'one'] }, { text: 'a two' }], debater_b: [{ text: 'b one' }, { text: 'b two' }] }),
    feed: { enabled: true, emit: (e) => void feed.push(e) },
    obs: { enabled: true, trace: (e) => void trace.push(e) },
    debateId: 'd1', topic: 'T', genre: 'philosophy', config: CONFIG,
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
  });
  return { feed, trace };
}

describe('live feed page', () => {
  it('gets the speaker names in the feed debate_started, not in the obs trace', async () => {
    const { feed, trace } = await liveRun();
    expect(feed[0]).toMatchObject({ kind: 'debate_started', speakers: { debater_a: 'Socrates', debater_b: 'Nietzsche' } });
    expect(trace[0]).not.toHaveProperty('speakers');
    expect(JSON.stringify(trace)).not.toContain('Socrates');
  });

  it('shows one block per turn, in order, under the real names', async () => {
    const { feed } = await liveRun();
    const p = page();
    for (const ev of feed) p.send(ev);
    expect(p.turns()).toEqual([
      ['Socrates', 'a one'], ['Nietzsche', 'b one'], ['Socrates', 'a two'], ['Nietzsche', 'b two'],
    ]);
  });

  it.each([
    ['debate_failed', 'failed: provider down'],
    ['debate_aborted', 'aborted: provider down'],
  ])('keeps the %s reason after the stream closes, and stops reconnecting', (kind, status) => {
    const p = page();
    p.send({ kind, debate_id: 'd1', reason: 'provider down' });
    p.drop();
    expect(p.status()).toBe(status);
    expect(p.source.closed).toBe(true);
  });

  it('still reports a stream that closes before the debate ends', () => {
    const p = page();
    p.drop();
    expect(p.status()).toBe('stream closed');
  });
});
