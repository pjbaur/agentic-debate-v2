import type { DebaterRoleKey } from '../events/enums.js';
import type { TraceEvent } from './port.js';

/**
 * One event in the live client feed (Phase 10b). A streaming sink is an
 * `ObsPort` *variant* — injected through `RunDebateParams` / `ResumeDebateParams`
 * exactly like the `LlmPort` / `ObsPort`, never debate state, never snapshotted
 * into an event, off by default. "Variant" means the same injection posture as
 * `ObsPort`, not the same type: the feed carries accepted-turn **text** deltas,
 * which {@link TraceEvent} is deliberately text-free to guarantee ("even a
 * misrouted sink cannot leak transcript content"). So the feed is a sibling
 * `FeedPort`, not an `ObsPort` subtype.
 *
 * The feed reuses every {@link TraceEvent} lifecycle kind verbatim (round / turn /
 * judge / moderator / curveball / debate transitions) and adds exactly one
 * text-carrying kind, `turn_delta` — the sole, auditable leak surface. Lifecycle
 * markers share one source of truth with the trace (no shape drift); the feed's
 * `debate_started` alone also carries the speakers' display names, for the page.
 *
 * `turn_delta` carries an accepted-turn text fragment. Deltas for a turn are
 * emitted ONLY after the engine classifies the turn as accepted — a rejected
 * attempt's buffered deltas are discarded and never emitted — so the feed honors
 * SPEC §5 (accepted-turn-only visibility) for the client live view just as the
 * persisted stream does. The feed never carries the RFD, a curveball rationale, or
 * a stall rationale: judge / moderator calls are lifecycle-status-only in the feed
 * (`judge_started` / `judge_completed`, `moderator_started` /
 * `moderator_completed`, `curveball_started` / `curveball_completed`), exactly as
 * they are text-free in the trace.
 */
export type FeedEvent =
  | Exclude<TraceEvent, { kind: 'debate_started' }>
  | (Extract<TraceEvent, { kind: 'debate_started' }> & {
      speakers?: { debater_a: string; debater_b: string };
    })
  | {
      kind: 'turn_delta';
      debate_id: string;
      round: number;
      role_key: DebaterRoleKey;
      text: string;
    };

/**
 * The live-feed seam (Phase 10b) — an `ObsPort`-variant side channel (injected,
 * not debate state). `enabled` is load-bearing for the off-by-default +
 * byte-identical-off contract: the engine checks it before building/emitting any
 * event, AND it is the sole trigger for the streaming path (`port.stream` +
 * `collectStream` vs `port.complete`), so a disabled feed leaves the batch path
 * byte-identical — no `port.stream` call, no `FeedEvent` allocated, the persisted
 * stream + obs trace identical to a pre-10b run.
 */
export interface FeedPort {
  readonly enabled: boolean;
  emit(event: FeedEvent): void;
}

/**
 * The default feed: emits nothing, costs nothing. The engine resolves to this
 * when no `feed` is injected, so the live feed is off unless an operator opts in.
 */
export class NoopFeed implements FeedPort {
  public readonly enabled = false;
  emit(_event: FeedEvent): void {
    /* no-op */
  }
}

/** Shared singleton; `NoopFeed` holds no state. */
export const NOOP_FEED = new NoopFeed();

/**
 * Render a `FeedEvent` as one Server-Sent-Events frame: `data: <json>\n\n`, where
 * `<json>` is the event with a sink-side ISO `ts` stamped at write time (the sink
 * owns time so the engine never reads `Date` and stays deterministic, mirroring
 * `JsonlObs`). Shared by `SseFeed` (10b) and the `FanoutFeed` HTTP bridge (10c) so
 * a client renders byte-for-frame identically whether the source is a `--feed`
 * sink or the live server. This is the single source of truth for the wire shape.
 */
export function feedFrame(event: FeedEvent): string {
  const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
  return `data: ${line}\n\n`;
}

/**
 * Emit feed events as Server-Sent-Events frames (`data: <json>\n\n`) to an
 * injectable sink (default `process.stderr.write`). The sink owns time (it stamps
 * the ISO `ts` at write time via {@link feedFrame}) so the engine stays
 * deterministic + unit-testable (mirrors `JsonlObs`). This is the 10b feed a 10c
 * client (curl / small HTML page) consumes. Like the obs trace, it is a side
 * channel — it never touches the store or the debate stream.
 */
export class SseFeed implements FeedPort {
  public readonly enabled = true;
  private readonly sink: (frame: string) => void;

  constructor(sink: (frame: string) => void = (frame) => {
    process.stderr.write(frame);
  }) {
    this.sink = sink;
  }

  emit(event: FeedEvent): void {
    return this.sink(feedFrame(event)); // a promise of an async sink has to reach whoever guards it
  }
}
