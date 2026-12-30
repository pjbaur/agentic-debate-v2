import { get } from 'node:http';
import { describe, it, expect } from 'vitest';
import { get as httpGet, type IncomingMessage } from 'node:http';
import { feedFrame, type FeedEvent } from '@/obs/feed.js';
import { FanoutFeed, createFeedServer, serveFeed, type FeedRunOutcome } from '@/server/feed-server.js';

// Phase 10c: a minimal stdlib `node:http` SSE bridge from the 10b FeedPort to an
// HTTP client. The server forwards engine FeedEvents unchanged (byte-for-frame)
// and writes nothing to the store — a client/transport bridge, not debate state.
// These tests pin (1) feedFrame (the shared wire shape, factored out of SseFeed),
// (2) FanoutFeed fanout/drop/end, (3) routing, and (4) the end-to-end loopback:
// a scripted run's FeedEvents arrive at an HTTP client as the identical 10b frames
// in order — proving the bridge consumes the 10b feed.

/** Fetch one path on the server; resolve with { status, headers, body } on end. */
function fetch(
  port: number,
  path: string,
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = httpGet({ host: '127.0.0.1', port, path }, (res: IncomingMessage) => {
      let body = '';
      res.setEncoding('utf-8');
      res.on('data', (c) => {
        body += c;
      });
      res.on('end', () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body }),
      );
    });
    req.on('error', reject);
  });
}

/**
 * Strip the sink-stamped `ts` (it varies per write — `new Date().toISOString()`
 * at emit time) from one frame's payload, so two frames for the same event
 * compare equal regardless of when each was rendered. The frame *shape* (`data:
 * <json>\n\n` + a valid ISO `ts`) is asserted separately.
 */
function payloadOf(frame: string): Record<string, unknown> {
  const stripped = frame.replace(/^data: /, '').replace(/\n\n$/, '');
  const { ts: _ts, ...ev } = JSON.parse(stripped) as Record<string, unknown>;
  expect(_ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  return ev;
}

/** Parse a concatenated SSE body into one de-ts'd payload per frame (in order). */
function payloadsOf(body: string): Record<string, unknown>[] {
  return body
    .split('\n\n')
    .filter((b) => b.length > 0)
    .map((b) => payloadOf(b));
}

/** A minimal writable stand-in for an http ServerResponse (FanoutFeed unit tests). */
class FakeRes {
  public readonly written: string[] = [];
  public writableEnded = false;
  private readonly closeCbs: Array<() => void> = [];
  write(s: string): boolean {
    this.written.push(s);
    return true;
  }
  end(): void {
    this.writableEnded = true;
  }
  on(ev: string, cb: () => void): void {
    if (ev === 'close') this.closeCbs.push(cb);
  }
  simulateClose(): void {
    for (const cb of this.closeCbs) cb();
  }
}

const DELTA: FeedEvent = { kind: 'turn_delta', debate_id: 'd1', round: 1, role_key: 'debater_a', text: 'Hi' };

describe('feedFrame', () => {
  it('renders `data: <json>\\n\\n` with a sink-stamped ISO ts (the shared 10b wire shape)', () => {
    const frame = feedFrame({ kind: 'round_started', debate_id: 'd1', round: 1 });
    expect(frame).toMatch(/^data: \{.*\}\n\n$/);
    const parsed = JSON.parse(frame.slice('data: '.length, -2)) as FeedEvent & { ts: string };
    expect(parsed.ts).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
    expect(parsed.kind).toBe('round_started');
    expect((parsed as { round: number }).round).toBe(1);
  });

  it('carries a turn_delta text payload verbatim (the sole text-carrying kind)', () => {
    const parsed = JSON.parse(feedFrame(DELTA).slice('data: '.length, -2)) as FeedEvent;
    expect(parsed).toMatchObject({ kind: 'turn_delta', text: 'Hi' });
  });
});

describe('FanoutFeed', () => {
  it('is enabled and writes the identical feedFrame to every attached response', () => {
    const feed = new FanoutFeed();
    const a = new FakeRes();
    const b = new FakeRes();
    feed.attach(a);
    feed.attach(b);
    expect(feed.size).toBe(2);
    feed.emit(DELTA);
    expect(a.written.length).toBe(1);
    // Fanout sends the SAME frame (one emit ⇒ one ts) to every recipient.
    expect(a.written[0]).toBe(b.written[0]);
    expect(a.written[0]).toMatch(/^data: \{.*\}\n\n$/);
    expect(payloadOf(a.written[0]!)).toEqual({
      kind: 'turn_delta',
      debate_id: 'd1',
      round: 1,
      role_key: 'debater_a',
      text: 'Hi',
    });
  });

  it('drops a response on close (best-effort) so it stops receiving frames', () => {
    const feed = new FanoutFeed();
    const a = new FakeRes();
    const b = new FakeRes();
    feed.attach(a);
    feed.attach(b);
    a.simulateClose(); // client went away
    expect(feed.size).toBe(1);
    feed.emit(DELTA);
    expect(a.written.length).toBe(0); // nothing more after close
    expect(payloadOf(b.written[0]!)).toEqual({
      kind: 'turn_delta',
      debate_id: 'd1',
      round: 1,
      role_key: 'debater_a',
      text: 'Hi',
    });
  });

  it('end() ends every connected response and clears the set', () => {
    const feed = new FanoutFeed();
    const a = new FakeRes();
    const b = new FakeRes();
    feed.attach(a);
    feed.attach(b);
    feed.end();
    expect(a.writableEnded).toBe(true);
    expect(b.writableEnded).toBe(true);
    expect(feed.size).toBe(0);
    // a post-end emit reaches nobody (all ended/dropped)
    feed.emit(DELTA);
    expect(a.written).toEqual([]);
  });
});

describe('createFeedServer routing', () => {
  it('GET / serves the HTML page; /feed is an SSE stream; anything else is 404', async () => {
    const calls: FeedEvent[] = [];
    const server = await serveFeed({
      port: 0,
      html: '<html>client</html>',
      run: async (feed) => {
        calls.push({ kind: 'debate_started', debate_id: 'd', topic: 't', genre: 'philosophy' });
        feed.emit({ kind: 'debate_started', debate_id: 'd', topic: 't', genre: 'philosophy' });
        return { debate_id: 'd', state: 'completed' };
      },
    });
    const port = (server.server.address() as { port: number }).port;
    try {
      const root = await fetch(port, '/');
      expect(root.status).toBe(200);
      expect(root.headers['content-type']).toContain('text/html');
      expect(root.body).toBe('<html>client</html>');

      const miss = await fetch(port, '/nope');
      expect(miss.status).toBe(404);

      const feed = await fetch(port, '/feed');
      expect(feed.status).toBe(200);
      expect(feed.headers['content-type']).toContain('text/event-stream');
      expect(feed.headers['cache-control']).toBe('no-cache');
      // The frame the client received is the 10b shape carrying the event verbatim.
      expect(feed.body).toMatch(/^data: \{.*\}\n\n$/);
      expect(payloadsOf(feed.body)).toEqual([
        { kind: 'debate_started', debate_id: 'd', topic: 't', genre: 'philosophy' },
      ]);
    } finally {
      await server.close();
    }
  });

  it('starts the run exactly once on first /feed connect (a late second client tails)', async () => {
    let runCount = 0;
    const server = await serveFeed({
      port: 0,
      html: '',
      run: async () => {
        runCount++;
        return { debate_id: 'd', state: 'completed' };
      },
    });
    const port = (server.server.address() as { port: number }).port;
    try {
      await fetch(port, '/feed');
      await fetch(port, '/feed'); // second connect must NOT start a second run
      expect(runCount).toBe(1);
      const outcome = await server.done;
      expect(outcome).toEqual({ debate_id: 'd', state: 'completed' });
    } finally {
      await server.close();
    }
  });
});

describe('serveFeed end-to-end (loopback, port 0)', () => {
  it('forwards a scripted run FeedEvent sequence to the HTTP client byte-for-frame, in order', async () => {
    // A scripted debate: two accepted turns (chunked deltas) + judge + completion.
    // The run emits the EXACT FeedEvents the engine would; the client must receive
    // each as the identical 10b frame, in order — proving the bridge is a pure
    // forwarder (no transform, no drop, no leak beyond the feed).
    const script: FeedEvent[] = [
      { kind: 'debate_started', debate_id: 'd', topic: 'cats vs dogs', genre: 'philosophy' },
      { kind: 'round_started', debate_id: 'd', round: 1 },
      { kind: 'turn_started', debate_id: 'd', round: 1, role_key: 'debater_a', attempt: 1 },
      { kind: 'turn_delta', debate_id: 'd', round: 1, role_key: 'debater_a', text: 'He' },
      { kind: 'turn_delta', debate_id: 'd', round: 1, role_key: 'debater_a', text: 'llo' },
      { kind: 'turn_accepted', debate_id: 'd', round: 1, role_key: 'debater_a', attempt: 1, usage: { input_tokens: 1, output_tokens: 2, cost: null } },
      { kind: 'turn_started', debate_id: 'd', round: 1, role_key: 'debater_b', attempt: 1 },
      { kind: 'turn_delta', debate_id: 'd', round: 1, role_key: 'debater_b', text: 'No' },
      { kind: 'turn_accepted', debate_id: 'd', round: 1, role_key: 'debater_b', attempt: 1, usage: { input_tokens: 1, output_tokens: 1, cost: null } },
      { kind: 'judge_started', debate_id: 'd' },
      { kind: 'judge_completed', debate_id: 'd', ok: true },
      { kind: 'round_completed', debate_id: 'd', round: 1 },
      { kind: 'debate_completed', debate_id: 'd', usage_summary: { llm_call_count: 3, total: { input_tokens: 2, output_tokens: 3, cost: 0 }, by_role: { debater_a: { input_tokens: 1, output_tokens: 2, cost: null }, debater_b: { input_tokens: 1, output_tokens: 1, cost: null }, judge: { input_tokens: 0, output_tokens: 0, cost: null }, moderator: { input_tokens: 0, output_tokens: 0, cost: null } } } },
    ];
    let emittedTo: unknown = null;
    const server = await serveFeed({
      port: 0,
      html: '',
      run: async (feed) => {
        emittedTo = feed; // the run receives the FanoutFeed (the bridge input)
        for (const ev of script) feed.emit(ev);
        return { debate_id: 'd', state: 'completed' };
      },
    });
    const port = (server.server.address() as { port: number }).port;
    try {
      const { body } = await fetch(port, '/feed');
      // The run was handed a FanoutFeed (the 10b FeedPort), not a raw sink.
      expect(emittedTo).toBeInstanceOf(FanoutFeed);
      // The body is a clean run of `data: <json>\n\n` frames.
      expect(body).toMatch(/^(data: \{.*\}\n\n)+$/);
      // Every scripted event arrived, in order — the central 10c invariant: the
      // HTTP client sees the feed payloads, byte-for-frame, nothing more/less.
      expect(payloadsOf(body)).toEqual(script);
    } finally {
      await server.close();
    }
  });

  it('a failed run resolves `done` with state=failed and closes the feed (no hang)', async () => {
    const server = await serveFeed({
      port: 0,
      html: '',
      run: async () => {
        throw new Error('boom');
      },
    });
    const port = (server.server.address() as { port: number }).port;
    try {
      await fetch(port, '/feed');
      const outcome: FeedRunOutcome = await server.done;
      expect(outcome.state).toBe('failed');
      expect(server.feed.size).toBe(0);
    } finally {
      await server.close();
    }
  });
});

describe('serveFeed only answers this computer', () => {
  const start = async () => {
    let runs = 0;
    const server = await serveFeed({ port: 0, html: 'x', run: async () => { runs++; return { debate_id: 'd', state: 'completed' }; } });
    return { server, runs: () => runs };
  };
  const status = (url: string, headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => { get(url, { headers }, (res) => { res.resume(); resolve(res.statusCode!); }).on('error', reject); });

  it('prints the port it really has', async () => {
    const { server } = await start();
    expect(server.url).not.toContain(':0/');
    await server.close();
  });

  it.each([
    { host: 'evil.example' },
    { 'sec-fetch-site': 'cross-site' },
  ] as Record<string, string>[])('refuses %o without starting the run', async (headers) => {
    const { server, runs } = await start();
    expect(await status(`${server.url}feed`, headers)).toBe(403);
    expect(runs()).toBe(0);
    await server.close();
  });

  it('rejects, rather than crashes, on a busy port', async () => {
    const { server } = await start();
    const port = Number(new URL(server.url).port);
    await expect(serveFeed({ port, html: 'x', run: async () => ({ debate_id: 'd', state: 'completed' }) })).rejects.toThrow(`Port ${port} is already in use`);
    await server.close();
  });
});
