/**
 * A minimal Server-Sent-Events bridge from the 10b {@link FeedPort} to an HTTP
 * client (Phase 10c). The 10b `SseFeed` emits `data: <json>\n\n` frames to a sink
 * (stderr / file); a `curl -N` client and a browser `EventSource` both need an
 * HTTP source. This module is that source: a stdlib `node:http` server (no
 * framework, no new dependency) that fans the engine's `FeedEvent`s out to every
 * connected `/feed` response as the identical 10b frame.
 *
 * It is a **client/transport bridge**, not a debate-state path. It holds only the
 * connected-response set + one "started" boolean; it writes nothing to the store,
 * never reaches `contexts.ts`, and forwards exactly the events the engine emits.
 * The 10b visibility invariants (accepted-turn-only; rejected/RFD/rationale never
 * streamed) therefore carry through verbatim — the HTTP client cannot see more
 * than the feed carries. Same posture as the obs/feed side channel, lifted to HTTP.
 *
 * The debate runs in-process, once, kicked off by the FIRST `/feed` connection
 * (so the operator's page/curl sees the debate from the start); a guard prevents a
 * second run. Late clients get a live tail of subsequent events (no replay —
 * minimal, documented). The debate is provided by the caller's `run(feed)` inject
 * (the CLI passes `runDebate` with a real `PiLlm`; tests pass a scripted fake), so
 * the server itself is fully unit-testable without an LLM or money.
 */
import { createServer, type Server, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { feedFrame, type FeedEvent, type FeedPort } from '../obs/feed.js';

/**
 * The narrow writable shape `FanoutFeed` needs from a connected response. Real
 * `node:http` {@link ServerResponse} satisfies it; tests pass a minimal stand-in.
 * Declared as an interface so the fanout logic is pinned to just the members it
 * uses (write / writableEnded / end / on-close), not the full ServerResponse.
 */
export interface FeedWritable {
  write(chunk: string): boolean;
  readonly writableEnded: boolean;
  end(): void;
  on(event: 'close', listener: () => void): unknown;
}

/**
 * A {@link FeedPort} that writes each event as the 10b SSE frame (via
 * {@link feedFrame}) to every connected HTTP response. It adds and transforms
 * nothing: the wire bytes are identical to a 10b `SseFeed` emit, so a client
 * renders the same regardless of source. Closed / `writableEnded` responses are
 * dropped best-effort on each emit; `end()` ends every response and clears the
 * set (called once the debate run resolves, so the SSE stream terminates cleanly
 * on a completed/failed/aborted debate).
 */
export class FanoutFeed implements FeedPort {
  public readonly enabled = true;
  private readonly clients = new Set<FeedWritable>();

  /** Register an SSE response as a feed recipient; auto-removes it on close. */
  attach(res: FeedWritable): void {
    this.clients.add(res);
    res.on('close', () => {
      this.clients.delete(res);
    });
  }

  emit(event: FeedEvent): void {
    const frame = feedFrame(event);
    for (const res of this.clients) {
      if (res.writableEnded) {
        this.clients.delete(res);
        continue;
      }
      res.write(frame);
    }
  }

  /** End every connected response (terminates each SSE stream) and clear the set. */
  end(): void {
    for (const res of this.clients) {
      if (!res.writableEnded) res.end();
    }
    this.clients.clear();
  }

  /** Number of currently connected recipients (for tests / diagnostics). */
  get size(): number {
    return this.clients.size;
  }
}

/** The terminal outcome a `run` resolves with — surfaced via `FeedServer.done`. */
export interface FeedRunOutcome {
  debate_id: string;
  state: string;
}

/** Caller-supplied debate runner: receive the feed, return the terminal outcome. */
export type FeedRun = (feed: FeedPort) => Promise<FeedRunOutcome>;

export interface FeedServerOptions {
  /** TCP port to listen on. Use 0 for an ephemeral OS-assigned port (tests). */
  readonly port: number;
  /** Bind address; defaults to loopback (the live feed is a local operator view). */
  readonly hostname?: string;
  /** The static HTML page body served at `GET /`. */
  readonly html: string;
  /** The debate to run once, on the first `/feed` connection, against the feed. */
  readonly run: FeedRun;
}

export interface FeedServer {
  /** The underlying `node:http` server (caller `listen`s via {@link serveFeed}). */
  readonly server: Server;
  /** The fanout feed; the `run` emits into this, the server forwards it. */
  readonly feed: FanoutFeed;
  /** The client URL (the HTML page; append `feed` for the SSE stream). */
  readonly url: string;
  /** Resolves with the debate outcome once `run` completes (rejects never: a run
   *  failure resolves with `{ state: 'failed' }` after closing the feed). */
  readonly done: Promise<FeedRunOutcome>;
  /** Stop listening and end every connected response. Resolves on close. */
  close(): Promise<void>;
}

/**
 * Build (but do not `listen` to) the feed server. Routing: `GET /` (or
 * `/index.html`) → the HTML page; `GET /feed` → attach the response as an SSE
 * client and start the debate exactly once (a guard prevents a second run);
 * anything else → `404`. Use {@link serveFeed} to also bind the port.
 */
export function createFeedServer(opts: FeedServerOptions): FeedServer {
  const feed = new FanoutFeed();
  let started = false;
  /** Set once the run settles — a `/feed` connect after this ends immediately
   *  (the debate is over; there is nothing left to stream, so the client does not
   *  hang waiting on a stream that will never progress). */
  let finished = false;
  let resolveDone!: (o: FeedRunOutcome) => void;
  const done = new Promise<FeedRunOutcome>((resolve) => {
    resolveDone = resolve;
  });

  const settle = (outcome: FeedRunOutcome): void => {
    finished = true;
    feed.end();
    resolveDone(outcome);
  };

  const startOnce = (): void => {
    if (started) return;
    started = true;
    void opts
      .run(feed)
      .then(
        (outcome) => settle(outcome),
        (err) => {
          // A run failure is still terminal: close the feed (no partial tail) and
          // resolve `done`. The persisted `debate_failed` (if any) is the record;
          // the server only surfaces it as a closed stream + a stderr line.
          console.error('feed run failed:', err instanceof Error ? err.message : String(err));
          settle({ debate_id: '', state: 'failed' });
        },
      );
  };

  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (path === '/' || path === '/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(opts.html);
      return;
    }
    if (!fromHere(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('This server only answers this computer.');
      return;
    }
    if (path === '/feed') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });
      if (finished) {
        // Late client after the debate ended: end now rather than hang.
        res.end();
        return;
      }
      feed.attach(res);
      startOnce();
      return;
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  });

  const hostname = opts.hostname ?? '127.0.0.1';
  const port = (): number => (server.address() as AddressInfo | null)?.port ?? opts.port;
  /** A page elsewhere could start the paid run or read it: it cannot fake either header. */
  function fromHere(req: IncomingMessage): boolean {
    const host = (req.headers.host ?? '').toLowerCase();
    const site = req.headers['sec-fetch-site'];
    return [hostname, '127.0.0.1', 'localhost'].some((name) => host === `${name}:${port()}`)
      && (site === undefined || site === 'same-origin' || site === 'none');
  }
  return {
    server,
    feed,
    get url() {
      return `http://${hostname}:${port()}/`;
    },
    done,
    close: () =>
      new Promise<void>((resolve) => {
        feed.end();
        server.close(() => resolve());
      }),
  };
}

/**
 * Build + `listen` the feed server. Resolves once listening; the caller typically
 * `await`s {@link FeedServer.done} (the debate completion) then {@link
 * FeedServer.close}. See the `debate live` CLI command for the canonical wiring.
 */
export async function serveFeed(opts: FeedServerOptions): Promise<FeedServer> {
  const s = createFeedServer(opts);
  const hostname = opts.hostname ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    s.server.once('error', (error: NodeJS.ErrnoException) =>
      reject(error.code === 'EADDRINUSE' ? new Error(`Port ${opts.port} is already in use: choose another with --port.`) : error));
    s.server.listen(opts.port, hostname, resolve);
  });
  return s;
}
