import type {
  DebateState,
  DebaterRoleKey,
  JudgeErrorKind,
  RejectionReasonCode,
} from '../events/enums.js';
import { redactText, type RedactionPolicy } from '../protocol/redaction.js';
import type { UsageTotals } from '../events/types.js';
import type { UsageSummary } from '../protocol/usage.js';

/**
 * A structured trace record for one engine transition. This is an operator
 * side-channel: it mirrors the debate's lifecycle (rounds, turns, retries,
 * judge, terminal events) but is **never** persisted as a debate event and
 * **never** shown to a debater or the judge. Records carry structural metadata
 * only — role/round/attempt/reason/usage — never the turn text or the RFD, so
 * even a misrouted sink cannot leak transcript content.
 *
 * `kind` mirrors the corresponding debate event where one exists; the two
 * judge-related kinds (`judge_started`/`judge_completed`) bracket the single
 * judge port call and have no debate-event analogue.
 */
export type TraceEvent =
  | { kind: 'debate_started'; debate_id: string; topic: string; genre: string }
  | { kind: 'debate_resumed'; debate_id: string; from_state: DebateState }
  | { kind: 'debate_rejudged'; debate_id: string; from_state: DebateState }
  | { kind: 'round_started'; debate_id: string; round: number }
  | {
      kind: 'turn_started';
      debate_id: string;
      round: number;
      role_key: DebaterRoleKey;
      attempt: number;
    }
  | {
      kind: 'turn_accepted';
      debate_id: string;
      round: number;
      role_key: DebaterRoleKey;
      attempt: number;
      usage: UsageTotals;
    }
  | {
      kind: 'turn_rejected';
      debate_id: string;
      round: number;
      role_key: DebaterRoleKey;
      attempt: number;
      rejection_reason_code: RejectionReasonCode;
    }
  | { kind: 'judge_started'; debate_id: string }
  | {
      kind: 'judge_completed';
      debate_id: string;
      ok: boolean;
      error_kind?: JudgeErrorKind;
    }
  | {
      kind: 'moderator_started';
      debate_id: string;
      round: number;
      role_key: DebaterRoleKey;
    }
  | {
      kind: 'moderator_completed';
      debate_id: string;
      stalled: boolean;
    }
  | {
      kind: 'curveball_started';
      debate_id: string;
      round: number;
      role_key: DebaterRoleKey;
    }
  | {
      kind: 'curveball_completed';
      debate_id: string;
      injected: boolean;
    }
  | { kind: 'round_completed'; debate_id: string; round: number }
  | { kind: 'floor_prepared'; debate_id: string; options: number; usage: UsageTotals }
  | { kind: 'challenge_answered'; debate_id: string; role_key: DebaterRoleKey; attempt: number; usage: UsageTotals }
  | { kind: 'final_line_recorded'; debate_id: string; role_key: DebaterRoleKey; usage: UsageTotals }
  | { kind: 'debate_completed'; debate_id: string; usage_summary: UsageSummary }
  | { kind: 'debate_failed'; debate_id: string; reason: string }
  | { kind: 'debate_aborted'; debate_id: string; reason: string };

/**
 * The observability seam. Injected through `RunDebateParams` /
 * `ResumeDebateParams` exactly like the `LlmPort` — it is a runtime dependency,
 * not debate config, so it is never snapshotted into a debate event.
 *
 * `enabled` is load-bearing for the off-by-default contract: the engine checks
 * it before building a record, so a disabled sink costs nothing. A real sink
 * (`JsonlObs`) reports `enabled: true`; the default (`NoopObs`) reports `false`.
 */
export interface ObsPort {
  readonly enabled: boolean;
  trace(event: TraceEvent): void;
}

/**
 * The default sink: records nothing, costs nothing. The engine resolves to this
 * when no `obs` is injected, so observability is off unless an operator opts in.
 */
export class NoopObs implements ObsPort {
  public readonly enabled = false;
  trace(_event: TraceEvent): void {
    /* no-op */
  }
}

/** Shared singleton; `NoopObs` holds no state. */
export const NOOP_OBS = new NoopObs();

/**
 * Emit one JSON line per trace record to an injectable sink (default
 * `process.stderr.write`). The sink owns time: it stamps an ISO `ts` at write
 * time so the engine never reads `Date` to build a record and stays deterministic
 * and unit-testable. A file destination is wired by passing a `sink` bound to a
 * `WriteStream` (see the CLI's `--trace-file`).
 */
export class JsonlObs implements ObsPort {
  public readonly enabled = true;
  private readonly sink: (line: string) => void;

  constructor(sink: (line: string) => void = (line) => {
    process.stderr.write(line);
  }) {
    this.sink = sink;
  }

  trace(event: TraceEvent): void {
    const line = JSON.stringify({ ts: new Date().toISOString(), ...event });
    return this.sink(`${line}\n`); // a promise of an async sink has to reach whoever guards it
  }
}

/**
 * Wrap an inner sink and mask the one content-bearing trace field (`topic`)
 * before it is emitted. Trace records otherwise carry metadata only — no turn
 * text, no RFD (see `TraceEvent`) — so `topic` is the sole residual leak surface
 * in a trace line; this closes it ("redact logs too", Phase 4). The wrapper
 * delegates to `inner` for everything else (including `enabled`, so the engine's
 * off-by-default gate is unchanged) and never mutates the record it received.
 */
export class RedactingObs implements ObsPort {
  constructor(
    private readonly inner: ObsPort,
    private readonly policy: RedactionPolicy,
  ) {}

  get enabled(): boolean {
    return this.inner.enabled;
  }

  trace(event: TraceEvent): void {
    if ('topic' in event) {
      // Returned, so that a promise of an async sink reaches whoever guards it.
      return this.inner.trace({ ...event, topic: redactText(event.topic, this.policy) });
    }
    // A provider's error may quote the prompt, and with it the topic.
    if ('reason' in event) return this.inner.trace({ ...event, reason: redactText(event.reason, this.policy) });
    return this.inner.trace(event);
  }
}
