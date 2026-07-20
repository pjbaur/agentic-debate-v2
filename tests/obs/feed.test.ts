import { describe, it, expect } from 'vitest';
import { NoopFeed, NOOP_FEED, SseFeed, type FeedEvent } from '@/obs/feed.js';

// The live client feed (Phase 10b) is an ObsPort-variant side channel: injected,
// off by default, never persisted. `FeedEvent` reuses TraceEvent lifecycle kinds
// and adds `turn_delta` (the sole text-carrying kind). These tests pin the
// FeedPort contract + the SSE frame shape; the engine integration (byte-identical
// off-vs-on, accepted-turn deltas, rejected-no-leak, RFD/rationale absent, not
// persisted) lives in engine-feed.test.ts.

describe('NoopFeed', () => {
  it('is disabled and emits nothing (the off-by-default contract)', () => {
    const feed = new NoopFeed();
    expect(feed.enabled).toBe(false);
    // emit must be a safe no-op for any FeedEvent
    feed.emit({ kind: 'debate_started', debate_id: 'd1', topic: 'T', genre: 'philosophy' });
    feed.emit({ kind: 'turn_delta', debate_id: 'd1', round: 1, role_key: 'debater_a', text: 'hi' });
  });

  it('NOOP_FEED is a shared disabled singleton', () => {
    expect(NOOP_FEED.enabled).toBe(false);
    expect(NOOP_FEED).toBeInstanceOf(NoopFeed);
  });
});

describe('SseFeed', () => {
  it('is enabled and emits `data: <json>\\n\\n` frames to the sink', () => {
    const frames: string[] = [];
    const feed = new SseFeed((f) => frames.push(f));
    expect(feed.enabled).toBe(true);
    feed.emit({ kind: 'round_started', debate_id: 'd1', round: 1 });
    feed.emit({ kind: 'turn_delta', debate_id: 'd1', round: 1, role_key: 'debater_a', text: 'Hello' });
    expect(frames).toEqual([
      expect.stringMatching(/^data: \{.*\}\n\n$/) as string,
      expect.stringMatching(/^data: \{.*"kind":"turn_delta".*"text":"Hello".*\}\n\n$/) as string,
    ]);
  });

  it('stamps an ISO ts at write time (sink owns time, engine stays deterministic)', () => {
    const frames: string[] = [];
    const feed = new SseFeed((f) => frames.push(f));
    feed.emit({ kind: 'judge_started', debate_id: 'd1' });
    const parsed = JSON.parse(frames[0]!.replace(/^data: /, '').replace(/\n\n$/, '')) as FeedEvent & { ts: string };
    expect(typeof parsed.ts).toBe('string');
    expect(parsed.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(parsed.kind).toBe('judge_started');
  });

  it('default sink writes to stderr (constructor default)', () => {
    // Smoke: the default-constructed SseFeed does not throw and reports enabled.
    const feed = new SseFeed();
    expect(feed.enabled).toBe(true);
    expect(() => feed.emit({ kind: 'round_completed', debate_id: 'd1', round: 1 })).not.toThrow();
  });
});

/** A collecting FeedPort for engine integration tests (structured assertions). */
export class CollectorFeed {
  public readonly enabled = true;
  public readonly events: FeedEvent[] = [];
  emit(event: FeedEvent): void {
    this.events.push(event);
  }
}
