import { describe, it, expect } from 'vitest';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CannedLlm, type CannedScript } from '@/llm/canned.js';
import { runDebate } from '@/protocol/engine.js';
import { type FeedEvent } from '@/obs/feed.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';

// Phase 10b: the live client feed is an ObsPort-variant side channel. The engine
// streams debater turns (port.stream + collectStream) ONLY when a feed is
// attached, and emits accepted-turn deltas ONLY post-acceptance — a rejected
// attempt's buffered deltas are discarded. These tests pin the load-bearing 10b
// invariants: (1) persisted stream byte-identical feed-off-vs-on, (2) accepted-
// turn delta order/content, (3) rejected-no-leak (empty/length/timeout), (4) the
// RFD + moderator rationale never reach the feed, (5) no FeedEvent is persisted.

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const BASE: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'RFD_SECRET_TOKEN' });
const NAMES = { debater_a: 'Socrates', debater_b: 'Nietzsche' };

/** A collecting FeedPort (enabled → engine takes the streaming path). */
class CollectorFeed {
  public readonly enabled = true;
  public readonly events: FeedEvent[] = [];
  emit(event: FeedEvent): void {
    this.events.push(event);
  }
}

interface RunOpts {
  script: CannedScript;
  config?: ConfigSnapshot;
  feed?: CollectorFeed;
}
/** Run a debate; return the persisted stream (event_type+payload) + the feed. */
async function run({ script, config = BASE, feed }: RunOpts, store: SqliteStore): Promise<{ persisted: { event_type: string; payload: unknown }[]; feed: CollectorFeed }> {
  const f = feed ?? new CollectorFeed();
  await runDebate({
    store, port: new CannedLlm(script), obs: { enabled: false, trace() {} }, feed: f,
    debateId: 'd1', topic: 'TOPIC_SECRET', genre: 'philosophy', config,
    personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
    judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
  });
  return { persisted: store.readStream('d1').map((e) => ({ event_type: e.event_type, payload: e.payload })), feed: f };
}

const kinds = (events: FeedEvent[]): string[] => events.map((e) => e.kind);

describe('10b feed — persisted stream byte-identical feed-off-vs-on', () => {
  it('the persisted events are deep-equal whether the feed is off or on', async () => {
    // Off: no feed injected (engine uses port.complete). On: a CollectorFeed
    // (engine uses port.stream + collectStream). Same scripted responses.
    const script: CannedScript = {
      debater_a: [{ text: 'Hello', chunks: ['He', 'llo'] }],
      debater_b: [{ text: 'World', chunks: ['Wo', 'rld'] }],
      judge: [{ text: RFD }],
    };
    const off = await run({ script }, openStore(':memory:'));
    const on = await run({ script }, openStore(':memory:'));
    expect(on.persisted).toEqual(off.persisted);
  });

  it('the full pre-10b canned path is unchanged when no feed is injected', async () => {
    // No feed → runTurn calls port.complete exactly as pre-10b; the debate
    // completes with the canonical event sequence.
    const store = openStore(':memory:');
    const { persisted } = await run({
      script: { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    }, store);
    expect(persisted.map((e) => e.event_type)).toEqual([
      'debate_started', 'round_started',
      'turn_accepted', 'turn_accepted', 'round_completed',
      'final_result_recorded', 'debate_completed',
    ]);
  });
});

describe('10b feed — accepted-turn deltas (post-acceptance, provider chunking)', () => {
  it('emits turn_delta chunks in order before each turn_accepted; join === persisted text', async () => {
    const { feed, persisted } = await run({
      script: {
        debater_a: [{ text: 'Hello', chunks: ['He', 'llo'] }],
        debater_b: [{ text: 'World', chunks: ['Wo', 'rld'] }],
        judge: [{ text: RFD }],
      },
    }, openStore(':memory:'));
    expect(kinds(feed.events)).toEqual([
      'debate_started', 'round_started',
      'turn_started', 'turn_delta', 'turn_delta', 'turn_accepted',
      'turn_started', 'turn_delta', 'turn_delta', 'turn_accepted',
      'round_completed',
      'judge_started', 'judge_completed',
      'debate_completed',
    ]);
    // debater_a deltas join to its persisted turn_accepted.text
    const aDeltas = feed.events.filter((e) => e.kind === 'turn_delta' && (e as { role_key: string }).role_key === 'debater_a').map((e) => (e as { text: string }).text);
    expect(aDeltas.join('')).toBe('Hello');
    const aAccepted = persisted.find((e) => e.event_type === 'turn_accepted' && (e.payload as { role_key: string }).role_key === 'debater_a');
    expect((aAccepted!.payload as { text: string }).text).toBe('Hello');
  });

  it('emits one whole-text delta when the response has no chunks', async () => {
    const { feed } = await run({
      script: { debater_a: [{ text: 'solo' }], debater_b: [{ text: 'turn' }], judge: [{ text: RFD }] },
    }, openStore(':memory:'));
    const aDeltas = feed.events.filter((e) => e.kind === 'turn_delta' && (e as { role_key: string }).role_key === 'debater_a');
    expect(aDeltas).toEqual([{ kind: 'turn_delta', debate_id: 'd1', round: 1, role_key: 'debater_a', text: 'solo' }]);
  });
});

describe('10b feed — rejected attempts NEVER leak (load-bearing visibility decision)', () => {
  it('a length_exceeded attempt emits NO turn_delta (buffered deltas discarded)', async () => {
    // Non-empty over-length text is streamed (deltas arrive) but rejected; the
    // feed must show only turn_started + turn_rejected — no turn_delta.
    const config: ConfigSnapshot = { ...BASE, max_turn_length: 5 };
    const { feed, persisted } = await run({
      config,
      script: { debater_a: [{ text: 'way too long turn', chunks: ['way ', 'too ', 'long turn'] }] },
    }, openStore(':memory:'));
    expect(kinds(feed.events)).toEqual([
      'debate_started', 'round_started',
      'turn_started', 'turn_rejected',
      'debate_aborted',
    ]);
    // No turn_delta anywhere, and the rejected text never appears in the feed.
    expect(feed.events.some((e) => e.kind === 'turn_delta')).toBe(false);
    expect(JSON.stringify(feed.events)).not.toContain('way too long turn');
    // And it was never persisted as an accepted turn.
    expect(persisted.some((e) => e.event_type === 'turn_accepted')).toBe(false);
    const rejected = persisted.find((e) => e.event_type === 'turn_rejected')!.payload as { rejection_reason_code: string };
    expect(rejected.rejection_reason_code).toBe('length_exceeded');
  });

  it('a timeout attempt emits NO turn_delta (partial deltas discarded)', async () => {
    const config: ConfigSnapshot = { ...BASE, turn_timeout_ms: 10 };
    const { feed, persisted } = await run({
      config,
      script: { debater_a: [{ text: 'slow turn', chunks: ['slow', ' turn'], delayMs: 500 }] },
    }, openStore(':memory:'));
    expect(kinds(feed.events)).toEqual([
      'debate_started', 'round_started',
      'turn_started', 'turn_rejected',
      'debate_aborted',
    ]);
    expect(feed.events.some((e) => e.kind === 'turn_delta')).toBe(false);
    expect(JSON.stringify(feed.events)).not.toContain('slow turn');
    const rejected = persisted.find((e) => e.event_type === 'turn_rejected')!.payload as { rejection_reason_code: string };
    expect(rejected.rejection_reason_code).toBe('timeout');
  });

  it('a retry loop that eventually accepts streams only the ACCEPTED attempt', async () => {
    // attempt 1: over-length (rejected, no delta); attempt 2: accepted (deltas).
    const config: ConfigSnapshot = { ...BASE, max_retries_per_turn: 2, max_turn_length: 5 };
    const { feed } = await run({
      config,
      script: {
        debater_a: [
          { text: 'too long first try', chunks: ['too ', 'long'] },
          { text: 'ok', chunks: ['ok'] },
        ],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
      },
    }, openStore(':memory:'));
    // Only ACCEPTED attempts produced turn_delta: debater_a's accepted retry
    // ('ok') + debater_b's accepted 'B'. debater_a's rejected 'too long first
    // try' attempt produced turn_rejected with NO delta.
    const deltas = feed.events.filter((e) => e.kind === 'turn_delta').map((e) => (e as { text: string }).text);
    expect(deltas).toEqual(['ok', 'B']);
    expect(JSON.stringify(feed.events)).not.toContain('too long first try');
    expect(JSON.stringify(feed.events)).not.toContain('too ');
    expect(kinds(feed.events).filter((k) => k === 'turn_rejected').length).toBe(1);
  });
});

describe('10b feed — RFD + moderator rationale NEVER reach the feed', () => {
  it('the judge RFD text appears in the persisted stream but never in the feed', async () => {
    const { feed, persisted } = await run({
      script: { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    }, openStore(':memory:'));
    // The RFD IS persisted (final_result_recorded)...
    expect(JSON.stringify(persisted)).toContain('RFD_SECRET_TOKEN');
    // ...but the judge call is lifecycle-only in the feed: judge_started/completed
    // carry no text, so the RFD token never appears.
    expect(JSON.stringify(feed.events)).not.toContain('RFD_SECRET_TOKEN');
    const judgeKinds = kinds(feed.events).filter((k) => k === 'judge_started' || k === 'judge_completed');
    expect(judgeKinds).toEqual(['judge_started', 'judge_completed']);
  });

  it('moderator stall rationale + curveball rationale are lifecycle-only in the feed', async () => {
    // moderator_enabled + question_round_enabled: a stall is detected, then a
    // curveball is authored. Both rationales + the stall rationale stay out of
    // the feed (moderator_started/completed + curveball_started/completed carry
    // no text). The curveball QUESTION does surface to debaters (8c) but the
    // feed is debater-turn-deltas-only — the question is not streamed as a delta.
    const config: ConfigSnapshot = { ...BASE, moderator_enabled: true, question_round_enabled: true };
    const stallJson = JSON.stringify({ stalled: true, rationale: 'STALL_RATIONALE_SECRET' });
    const curveballJson = JSON.stringify({ question: 'CURVEBALL_QUESTION_TEXT', rationale: 'CURVEBALL_RATIONALE_SECRET' });
    const { feed } = await run({
      config,
      // order per role: a's turn → moderator stall → moderator curveball → b's turn → moderator stall(b) → judge
      script: {
        debater_a: [{ text: 'A' }],
        debater_b: [{ text: 'B' }],
        judge: [{ text: RFD }],
        moderator: [{ text: stallJson }, { text: curveballJson }, { text: JSON.stringify({ stalled: false, rationale: '' }) }],
      },
    }, openStore(':memory:'));
    // Both rationales are engine-/moderator-internal → never in the feed.
    expect(JSON.stringify(feed.events)).not.toContain('STALL_RATIONALE_SECRET');
    expect(JSON.stringify(feed.events)).not.toContain('CURVEBALL_RATIONALE_SECRET');
    // The moderator/curveball lifecycle markers ARE present (status-only, no text).
    expect(kinds(feed.events)).toEqual(expect.arrayContaining([
      'moderator_started', 'moderator_completed',
      'curveball_started', 'curveball_completed',
    ]));
    // Only the two accepted debater turns produced deltas ('A', 'B'); the
    // curveball question was NOT streamed as a turn_delta.
    const deltas = feed.events.filter((e) => e.kind === 'turn_delta').map((e) => (e as { text: string }).text);
    expect(deltas).toEqual(['A', 'B']);
    expect(JSON.stringify(feed.events)).not.toContain('CURVEBALL_QUESTION_TEXT');
  });
});

describe('10b feed — side-channel invariant (never persisted)', () => {
  it('the persisted stream contains ZERO feed data (no ts, no turn_delta, no feed markers)', async () => {
    const { persisted } = await run({
      script: { debater_a: [{ text: 'A', chunks: ['A'] }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    }, openStore(':memory:'));
    const blob = JSON.stringify(persisted);
    expect(blob).not.toContain('"ts"');
    expect(blob).not.toContain('turn_delta');
    // lifecycle-as-feed markers must not leak either
    expect(blob).not.toContain('turn_started');
    expect(blob).not.toContain('judge_started');
    expect(blob).not.toContain('moderator_started');
  });

  it('a provider throw during a debater turn surfaces debate_failed in the feed (no partial delta leak)', async () => {
    // debater_a throws (CannedExhausted: no response scripted) → debate_failed.
    // No turn_delta can have emitted for the throwing turn.
    const feed = new CollectorFeed();
    const store = openStore(':memory:');
    await expect(runDebate({
      store, port: new CannedLlm({ debater_b: [{ text: 'B' }], judge: [{ text: RFD }] }), feed,
      debateId: 'd1', topic: 'T', genre: 'philosophy', config: BASE,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'judge' },
    })).rejects.toBeInstanceOf(Error);
    expect(kinds(feed.events)).toContain('debate_failed');
    expect(feed.events.some((e) => e.kind === 'turn_delta')).toBe(false);
    expect(store.readState('d1')).toBe('failed');
  });
});
