import { DEBATER_ROLE_KEYS, type DebateState, type DebaterRoleKey } from '../events/enums.js';
import type { ConfigSnapshot, DebateStartedPayload, JudgeResultFailedPayload, JudgeResultRecordedPayload, PersonaSnapshot, UsageTotals } from '../events/types.js';
import { collectStream, type CompletionRequest, type CompletionResult, type LlmPort } from '../llm/port.js';
import { NOOP_FEED, type FeedPort } from '../obs/feed.js';
import { isolateFeed, isolateObs } from '../obs/isolate.js';
import { NOOP_OBS, type ObsPort } from '../obs/port.js';
import type { SqliteStore } from '../store/sqlite.js';
import { buildDebaterContext, buildJudgeContext } from '../visibility/contexts.js';
import { buildDebaterRequest, resolvePromptFlags, type RetryReason } from '../roles/debater.js';
import { aggregateRfd, buildJudgeRequest, parseJudgeResponse } from '../roles/judge.js';
import {
  buildCurveballRequest,
  buildStallDetectionRequest,
  parseCurveballResult,
  parseStallDetectionResult,
} from '../roles/moderator.js';
import { classifyTurn, runWithDeadline, TurnTimeoutError } from './limits.js';
import { persistEvent, persistStart } from './persist.js';
import { currentAttempt, eventsInCurrentAttempt, nextAction, rebuildUsage } from './resume.js';
import { UsageTracker } from './usage.js';

export interface RunDebateParams {
  store: SqliteStore;
  port: LlmPort;
  debateId: string;
  topic: string;
  genre: string;
  config: ConfigSnapshot;
  personas: { debater_a: PersonaSnapshot; debater_b: PersonaSnapshot };
  judgePrompt: { path: string; body: string };
  /** Per-genre hint body (Phase 6 `genre_hints_enabled`). `null`/omitted = flag
   *  off → no prompt change. When non-empty, appended to the debater + judge
   *  system prompts and snapshotted into `debate_started.genre_hints`. */
  genreHints?: string | null;
  /** Per-role debater genres (Phase B cross-genre). Absent/`null` ⇒ single-genre
   *  (both debaters run `genre`, the nominal/judge genre) — the byte-identical
   *  default. When a debater runs a different genre this carries both debaters'
   *  effective genres; snapshotted into `debate_started.debater_genres` and
   *  re-applied verbatim by `resume`/`rejudge` (never re-read from disk). */
  debaterGenres?: { debater_a: string; debater_b: string } | null;
  /** Per-role debater genre-hint bodies (Phase B). Absent/`null` ⇒ each debater
   *  uses the shared `genreHints`. When present, `debaterGenreHints[roleKey]`
   *  overrides the shared hint for that debater's system prompt (the judge always
   *  uses `genreHints`). Snapshotted into `debate_started.debater_genre_hints`. */
  debaterGenreHints?: { debater_a: string | null; debater_b: string | null } | null;
  /** Per-role persona-memory digests (Phase C `persona_memory_enabled`).
   *  Absent/`null` ⇒ the flag was off — no cross-debate query ran, no digest is
   *  applied, and `debate_started.persona_memory` snapshots as `null` (the
   *  byte-identical default). When present, `personaMemory[roleKey]` is that
   *  debater's digest of its OWN prior debates (or `null` if it had none),
   *  appended to that debater's system prompt and snapshotted into
   *  `debate_started.persona_memory`. Re-applied verbatim by `resume`/`rejudge`
   *  (never re-queried). The engine hot path never reads across debates. */
  personaMemory?: { debater_a: string | null; debater_b: string | null } | null;
  /** Operator trace sink. Optional — defaults to a no-op sink (off). Never
   *  persisted; the engine skips record construction entirely when disabled. */
  obs?: ObsPort;
  /** Live client feed sink (Phase 10b). Optional — defaults to a no-op feed
   *  (off). An `ObsPort`-variant side channel: never persisted, never reaches a
   *  debater/judge context. When enabled, the engine streams debater turns
   *  (`port.stream`) and emits accepted-turn text deltas AFTER classification
   *  (rejected deltas discarded); the persisted stream stays byte-identical to
   *  the batch run (10a `done`-equivalence). Off → `runTurn` uses `port.complete`
   *  exactly as pre-10b (byte-identical). */
  feed?: FeedPort;
}

export interface DebateOutcome {
  debate_id: string;
  state: DebateState;
}

/**
 * Run a debate end to end. The engine is the moderator: it owns turn order,
 * rejects turns for mechanical failures only, and persists every event through
 * the state machine. It threads the debate state explicitly and resolves each
 * LLM call before opening a (synchronous) transaction.
 */
export async function runDebate(params: RunDebateParams): Promise<DebateOutcome> {
  const obs = isolateObs(params.obs ?? NOOP_OBS);
  const feed = isolateFeed(params.feed ?? NOOP_FEED);
  const state = persistStart(params.store, {
    debate_id: params.debateId,
    event_type: 'debate_started',
    actor_type: 'engine',
    actor_id: null,
    payload: {
      topic: params.topic, genre: params.genre, config: params.config,
      personas: params.personas, judge_prompt: params.judgePrompt,
      genre_hints: params.genreHints ?? null,
      debater_genres: params.debaterGenres ?? null,
      debater_genre_hints: params.debaterGenreHints ?? null,
      persona_memory: params.personaMemory ?? null,
    },
  });
  const started = { kind: 'debate_started' as const, debate_id: params.debateId, topic: params.topic, genre: params.genre };
  if (obs.enabled) obs.trace(started);
  // The feed (not the trace) also names the speakers, for a client to show.
  const speakers = { debater_a: params.personas.debater_a.name, debater_b: params.personas.debater_b.name };
  if (feed.enabled) feed.emit({ ...started, speakers });
  return runToTerminal(params, obs, feed, new UsageTracker(), state);
}

export interface ResumeDebateParams {
  store: SqliteStore;
  port: LlmPort;
  debateId: string;
  /** Operator trace sink for the resumed run. Optional — off by default. */
  obs?: ObsPort;
  /** Live client feed sink for the resumed run (Phase 10b). Optional — off by
   *  default. A runtime transport, not debate state — a resumed run gets whatever
   *  feed is injected here (it is never rehydrated from the stream). */
  feed?: FeedPort;
}

export class ResumeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResumeError';
  }
}

/**
 * Resume a stopped debate. Rehydrates the original params from debate_started,
 * brings the debate back to 'running' (reopening a terminal one with a
 * debate_resumed event), seeds usage from the stream so the final summary covers
 * the whole run, then drives to a terminal state via the same loop as a fresh
 * run. Refuses a completed debate or an unknown id.
 */
export async function resumeDebate({ store, port, debateId, obs: injectedObs, feed: injectedFeed }: ResumeDebateParams): Promise<DebateOutcome> {
  const obs = isolateObs(injectedObs ?? NOOP_OBS);
  const feed = isolateFeed(injectedFeed ?? NOOP_FEED);
  const events = store.readStream(debateId);
  const started = events.find((e) => e.event_type === 'debate_started');
  const current = store.readState(debateId);
  if (!started || current === null) {
    throw new ResumeError(`no debate to resume: ${debateId}`);
  }
  if (current === 'completed') {
    throw new ResumeError(`debate ${debateId} is already completed`);
  }

  const sp = started.payload as DebateStartedPayload;
  const params: RunDebateParams = {
    store, port, debateId,
    topic: sp.topic, genre: sp.genre, config: sp.config,
    personas: sp.personas,
    judgePrompt: { path: sp.judge_prompt.path, body: sp.judge_prompt.body },
    genreHints: sp.genre_hints ?? null,
    // Phase B: re-apply the per-role genre snapshot (never re-read from disk), so a
    // cross-genre debate resumes with each debater's own-genre hint intact.
    debaterGenres: sp.debater_genres ?? null,
    debaterGenreHints: sp.debater_genre_hints ?? null,
    // Phase C: re-apply the persona-memory snapshot so a resumed memory-enabled
    // debate replays the digest resolved at start — never a fresh cross-debate query.
    personaMemory: sp.persona_memory ?? null,
  };

  let state: DebateState = current;
  if (current === 'failed' || current === 'aborted') {
    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'debate_resumed',
      actor_type: 'engine',
      actor_id: null,
      payload: { from_state: current },
    });
    const resumed = { kind: 'debate_resumed' as const, debate_id: debateId, from_state: current };
    if (obs.enabled) obs.trace(resumed);
    if (feed.enabled) feed.emit(resumed);
  }
  return runToTerminal(params, obs, feed, rebuildUsage(events), state);
}

export interface RejudgeDebateParams {
  store: SqliteStore;
  port: LlmPort;
  debateId: string;
  /** Operator trace sink for the re-judge run. Optional — off by default. */
  obs?: ObsPort;
  /** Live client feed sink for the re-judge run. Optional — off by default. */
  feed?: FeedPort;
}

export class RejudgeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RejudgeError';
  }
}

/**
 * Re-run a failed judge panel (Phase A operator action). Reopens a terminated
 * debate whose CURRENT attempt failed judging — a `judge_evaluation_failed` with
 * no later `final_result_recorded` — with a `debate_rejudged` event, then drives a
 * fresh judge attempt through the same loop as `run`/`resume`. Append-only:
 * nothing in the existing stream is rewritten; the re-run's judge events append
 * after `debate_rejudged` carrying `attempt ≥ 2`.
 *
 * Refuses (throws `RejudgeError`, appends nothing): an unknown id, a judge-disabled
 * debate (nothing to re-run), or a debate whose current attempt did NOT fail
 * judging (already adjudicated, or never reached the judge) — never overwrite or
 * duplicate a valid RFD. Rehydrates config/personas/topic from `debate_started`
 * exactly as `resumeDebate` does, and seeds usage from the stream so the re-run's
 * terminal summary covers the whole debate.
 */
export async function rejudgeDebate({ store, port, debateId, obs: injectedObs, feed: injectedFeed }: RejudgeDebateParams): Promise<DebateOutcome> {
  const obs = isolateObs(injectedObs ?? NOOP_OBS);
  const feed = isolateFeed(injectedFeed ?? NOOP_FEED);
  const events = store.readStream(debateId);
  const started = events.find((e) => e.event_type === 'debate_started');
  const current = store.readState(debateId);
  if (!started || current === null) {
    throw new RejudgeError(`no debate to rejudge: ${debateId}`);
  }
  const sp = started.payload as DebateStartedPayload;
  if (!sp.config.judge_enabled) {
    throw new RejudgeError(`debate ${debateId} ran with the judge disabled — nothing to re-judge`);
  }
  // Refuse unless the current attempt window failed judging with no valid RFD.
  const window = eventsInCurrentAttempt(events);
  const hasRfd = window.some((e) => e.event_type === 'final_result_recorded');
  const hasFailure = window.some((e) => e.event_type === 'judge_evaluation_failed');
  if (hasRfd || !hasFailure) {
    throw new RejudgeError(
      `debate ${debateId} has no failed judge verdict to re-run — rejudge only reopens a judge_evaluation_failed outcome with no later RFD`,
    );
  }
  // debate_rejudged reopens a TERMINATED debate (from ∈ TERMINAL_STATES). A
  // non-terminal (still running/pending) debate is a crash to `resume`, not a
  // re-judge; refuse cleanly (and this narrows `current` to the from_state type).
  if (current === 'running' || current === 'pending') {
    throw new RejudgeError(`debate ${debateId} is still ${current}; resume it before re-judging`);
  }

  const params: RunDebateParams = {
    store, port, debateId,
    topic: sp.topic, genre: sp.genre, config: sp.config,
    personas: sp.personas,
    judgePrompt: { path: sp.judge_prompt.path, body: sp.judge_prompt.body },
    genreHints: sp.genre_hints ?? null,
    // Phase B: re-apply the per-role genre snapshot on rejudge too. The re-run only
    // drives the judge phase (which uses the nominal `genreHints`), but threading
    // these keeps the reopened params complete and identical to the resume path.
    debaterGenres: sp.debater_genres ?? null,
    debaterGenreHints: sp.debater_genre_hints ?? null,
    // Phase C: re-apply the persona-memory snapshot on rejudge too (same rationale
    // as Phase B's fields — the reopened params stay complete and query-free).
    personaMemory: sp.persona_memory ?? null,
  };

  // Reopen the terminated debate for a fresh judge attempt (current → running).
  // The transition guard enforces `from ∈ TERMINAL_STATES`.
  const state = persistEvent(store, current, {
    debate_id: debateId,
    event_type: 'debate_rejudged',
    actor_type: 'engine',
    actor_id: null,
    payload: { from_state: current },
  });
  const rejudged = { kind: 'debate_rejudged' as const, debate_id: debateId, from_state: current };
  if (obs.enabled) obs.trace(rejudged);
  if (feed.enabled) feed.emit(rejudged);
  return runToTerminal(params, obs, feed, rebuildUsage(events), state);
}

/** Wraps the driver so any uncaught throw (typically a provider/network error)
 *  records a terminal debate_failed and rethrows — the lifecycle is never left
 *  'running'. Shared by fresh runs and resumes. */
async function runToTerminal(
  params: RunDebateParams,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  state: DebateState,
): Promise<DebateOutcome> {
  try {
    return await drive(params, obs, feed, usage, state);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    try {
      persistEvent(params.store, state, {
        debate_id: params.debateId,
        event_type: 'debate_failed',
        actor_type: 'engine',
        actor_id: null,
        payload: { reason: `uncaught_error: ${message}`, usage_summary: usage.summary() },
      });
      const failed = { kind: 'debate_failed' as const, debate_id: params.debateId, reason: `uncaught_error: ${message}` };
      if (obs.enabled) obs.trace(failed);
      if (feed.enabled) feed.emit(failed);
    } catch {
      // The store itself is unwritable; surface the original throw, not this one.
    }
    throw error;
  }
}

/** Stream-driven protocol loop. Reads the stream, asks nextAction for the single
 *  next step, performs it, and repeats until a terminal event. Each step strictly
 *  advances the stream, so the loop terminates. Fresh and resumed runs share it. */
async function drive(
  params: RunDebateParams,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  startState: DebateState,
): Promise<DebateOutcome> {
  const { store, debateId, config, personas } = params;
  const speakerNames: Record<DebaterRoleKey, string> = {
    debater_a: personas.debater_a.name,
    debater_b: personas.debater_b.name,
  };
  let state = startState;

  for (;;) {
    const action = nextAction(store.readStream(debateId), config);
    switch (action.kind) {
      case 'start_round': {
        const roundStarted = { kind: 'round_started' as const, debate_id: debateId, round: action.round };
        state = persistEvent(store, state, {
          debate_id: debateId, event_type: 'round_started', actor_type: 'engine', actor_id: null,
          payload: { round: action.round, speaker_order: [...DEBATER_ROLE_KEYS] },
        });
        if (obs.enabled) obs.trace(roundStarted);
        if (feed.enabled) feed.emit(roundStarted);
        break;
      }
      case 'run_turn': {
        const turn = await runTurn(params, obs, feed, usage, speakerNames, state, action.round, action.roleKey);
        state = turn.state;
        if (!turn.accepted) {
          const reason = `retry_exhausted: ${action.roleKey} failed all ${config.max_retries_per_turn} attempt(s) in round ${action.round}`;
          state = persistEvent(store, state, {
            debate_id: debateId, event_type: 'debate_aborted', actor_type: 'engine', actor_id: null,
            payload: { reason, usage_summary: usage.summary() },
          });
          const aborted = { kind: 'debate_aborted' as const, debate_id: debateId, reason };
          if (obs.enabled) obs.trace(aborted);
          if (feed.enabled) feed.emit(aborted);
          return { debate_id: debateId, state };
        }
        break;
      }
      case 'complete_round': {
        const roundCompleted = { kind: 'round_completed' as const, debate_id: debateId, round: action.round };
        state = persistEvent(store, state, {
          debate_id: debateId, event_type: 'round_completed', actor_type: 'engine', actor_id: null,
          payload: { round: action.round },
        });
        if (obs.enabled) obs.trace(roundCompleted);
        if (feed.enabled) feed.emit(roundCompleted);
        break;
      }
      case 'run_judge':
        state = await runJudge(params, obs, feed, usage, speakerNames, state);
        break;
      case 'complete_debate': {
        const usageSummary = usage.summary();
        const completed = { kind: 'debate_completed' as const, debate_id: debateId, usage_summary: usageSummary };
        state = persistEvent(store, state, {
          debate_id: debateId, event_type: 'debate_completed', actor_type: 'engine', actor_id: null,
          payload: { usage_summary: usageSummary },
        });
        if (obs.enabled) obs.trace(completed);
        if (feed.enabled) feed.emit(completed);
        return { debate_id: debateId, state };
      }
      default: {
        const _exhaustive: never = action;
        throw new Error(`drive: unhandled action ${JSON.stringify(_exhaustive)}`);
      }
    }
  }
}

/**
 * Run one debater turn with up to config.max_retries_per_turn attempts. Each
 * attempt rebuilds the transcript from accepted turns only, calls the port under
 * the turn deadline, and either accepts (returns) or persists a typed rejection.
 * Returns accepted:false when every attempt failed.
 */
async function runTurn(
  params: RunDebateParams,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
): Promise<{ accepted: boolean; state: DebateState }> {
  const { store, port, debateId, topic, config, personas, genreHints } = params;
  // Phase 7 prompt flags: resolved from config (not a separately threaded param),
  // so a resumed debate re-applies them for free via debate_started.config.
  const flags = resolvePromptFlags(config);
  // Phase B cross-genre: a debater with its own genre uses that genre's hint;
  // absent (single-genre) it falls back to the shared `genreHints` (which the
  // judge also uses), so a single-genre run is byte-identical to pre-Phase-B.
  const roleGenreHint = params.debaterGenreHints?.[roleKey] ?? genreHints;
  // Phase C persona memory: this debater's own-history digest, from the snapshot
  // (resolved once at CLI start). Absent (flag off) → null, byte-identical.
  const rolePersonaMemory = params.personaMemory?.[roleKey] ?? null;
  let state = startState;
  // Told to the next attempt, so a retry is not an identical request.
  let retryReason: RetryReason | null = null;

  for (let attempt = 1; attempt <= config.max_retries_per_turn; attempt++) {
    const turnStarted = { kind: 'turn_started' as const, debate_id: debateId, round, role_key: roleKey, attempt };
    if (obs.enabled) obs.trace(turnStarted);
    if (feed.enabled) feed.emit(turnStarted);
    const transcript = buildDebaterContext(store.readStream(debateId), speakerNames);
    const request = buildDebaterRequest({
      persona: personas[roleKey],
      roleKey,
      topic,
      transcript,
      model: config.model[roleKey],
      genreHints: roleGenreHint,
      strictCoreText: flags.strictCoreText,
      modernContext: flags.modernContext,
      personaMemory: rolePersonaMemory,
      retryReason,
    });

    let text: string;
    let truncated = false;
    let turnUsage: UsageTotals;
    // Phase 10b: when a live feed is attached, stream the turn (`port.stream` +
    // `collectStream`) so the feed can surface accepted-turn text deltas; the
    // `done.result` is authoritative (≡ `complete` by the 10a done-equivalence),
    // so the persisted turn_accepted is byte-identical to the batch path. Deltas
    // are BUFFERED — emitted only post-acceptance (below); a rejected attempt's
    // buffer is discarded, so rejected text never reaches the feed (SPEC §5).
    // When the feed is off, the batch `complete` path is unchanged (byte-identical).
    const deltas: string[] = [];
    try {
      const result = await runWithDeadline(
        feed.enabled
          ? collectStream(port.stream(request), (d) => deltas.push(d))
          : port.complete(request),
        config.turn_timeout_ms,
      );
      text = result.text;
      truncated = result.truncated === true;
      // Single normalization site: a port that omits cost (CannedLlm, or any
      // unpriced model) becomes an explicit null at the event boundary.
      turnUsage = {
        input_tokens: result.usage.input_tokens,
        output_tokens: result.usage.output_tokens,
        cost: result.usage.cost ?? null,
      };
    } catch (error) {
      if (error instanceof TurnTimeoutError) {
        // Deltas (if any arrived before the deadline) are discarded — never
        // emitted — so a timed-out attempt leaks nothing to the feed.
        usage.recordCallOnly();
        state = persistEvent(store, state, {
          debate_id: debateId,
          event_type: 'turn_rejected',
          actor_type: 'debater',
          actor_id: roleKey,
          payload: { role_key: roleKey, round, attempt, rejection_reason_code: 'timeout' },
        });
        const rejected = { kind: 'turn_rejected' as const, debate_id: debateId, round, role_key: roleKey, attempt, rejection_reason_code: 'timeout' as const };
        if (obs.enabled) obs.trace(rejected);
        if (feed.enabled) feed.emit(rejected);
        retryReason = { kind: 'too_slow', timeoutMs: config.turn_timeout_ms };
        continue;
      }
      throw error;
    }

    usage.record(roleKey, turnUsage);
    // A reply the provider cut off at its output limit is not a finished turn,
    // whatever its length: reject it under the length code and retry.
    const verdict = truncated
      ? ({ accepted: false, code: 'length_exceeded' } as const)
      : classifyTurn(text, config.max_turn_length);
    if (verdict.accepted) {
      // Emit the accepted-turn deltas (the provider's chunking) BEFORE the
      // turn_accepted marker — the text streams out, then the turn is marked
      // accepted. deltas were buffered only because the feed is on; their join
      // equals `text` (the authoritative done.result.text).
      if (feed.enabled) {
        for (const d of deltas) {
          feed.emit({ kind: 'turn_delta', debate_id: debateId, round, role_key: roleKey, text: d });
        }
      }
      state = persistEvent(store, state, {
        debate_id: debateId,
        event_type: 'turn_accepted',
        actor_type: 'debater',
        actor_id: roleKey,
        payload: { role_key: roleKey, round, text, usage: turnUsage },
      });
      const accepted = { kind: 'turn_accepted' as const, debate_id: debateId, round, role_key: roleKey, attempt, usage: turnUsage };
      if (obs.enabled) obs.trace(accepted);
      if (feed.enabled) feed.emit(accepted);
      // Phase 8a moderator stall detection: an OPTIONAL judgment call after each
      // accepted turn (gated by `moderator_enabled`). The engine stays the
      // moderator — this is judgment, not part of the mechanical rejection loop.
      // Off by default, so the stream/prompt/usage are byte-identical to pre-8a.
      if (config.moderator_enabled) {
        const check = await runModeratorStallCheck(params, obs, feed, usage, speakerNames, state, round, roleKey);
        state = check.state;
        // Phase 8b curveball injection: when a stall was detected AND
        // question_round_enabled is on, the moderator authors ONE curveball
        // question targeted at the stalled speaker. The engine still owns turn
        // order — the curveball is an engine-authored intervention that does not
        // change whose turn is next. Off by default → byte-identical to pre-8b.
        // None after the final turn: no debater call is left to carry it.
        const finalTurn = round === config.max_rounds && roleKey === DEBATER_ROLE_KEYS.at(-1);
        if (check.stalled && config.question_round_enabled && !finalTurn) {
          state = await runModeratorCurveball(params, obs, feed, usage, speakerNames, state, round, roleKey, check.rationale);
        }
      }
      return { accepted: true, state };
    }

    // Rejected (empty / length): buffered deltas are discarded — never emitted.
    if (truncated) retryReason = { kind: 'cut_off', limit: config.max_turn_length };
    else if (verdict.code === 'empty_output') retryReason = { kind: 'empty' };
    else retryReason = { kind: 'too_long', length: text.length, limit: config.max_turn_length };
    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'turn_rejected',
      actor_type: 'debater',
      actor_id: roleKey,
      payload: { role_key: roleKey, round, attempt, rejection_reason_code: verdict.code },
    });
    const rejected = { kind: 'turn_rejected' as const, debate_id: debateId, round, role_key: roleKey, attempt, rejection_reason_code: verdict.code };
    if (obs.enabled) obs.trace(rejected);
    if (feed.enabled) feed.emit(rejected);
  }

  return { accepted: false, state };
}

/** A judge or moderator call under the per-call deadline (`turn_timeout_ms`);
 *  `null` when it timed out. Any other failure still throws. */
async function completeWithDeadline(port: LlmPort, request: CompletionRequest, timeoutMs: number): Promise<CompletionResult | null> {
  try {
    return await runWithDeadline(port.complete(request), timeoutMs);
  } catch (error) {
    if (error instanceof TurnTimeoutError) return null;
    throw error;
  }
}

/**
 * Run one step of the judge phase (Phase 9 panel). The engine still owns the
 * judge phase — `nextAction` returns `run_judge` until an aggregate event
 * (`final_result_recorded` / `judge_evaluation_failed`) exists. Each call either
 * runs the NEXT panel judge (emitting a per-judge detail event) or, once the
 * panel is complete, emits the aggregate. `judge_count === 1` is a byte-
 * identical fast path: the single judge's result becomes the aggregate directly,
 * with NO per-judge event — so the default stream is identical to pre-Phase-9.
 *
 * `judge_count > 1`: each success is `judge_result_recorded`, each failure
 * `judge_result_failed`; after the Nth judge, the successes are folded
 * (`aggregateRfd`) into one `final_result_recorded`. A failed judge is non-fatal;
 * only when ALL N fail does the engine emit `judge_evaluation_failed` (acceptance
 * #11 preserved — the debate still completes). A call that outlives the deadline
 * is a judge failure (`error_kind: 'timeout'`). A provider throw from any judge
 * call propagates to runToTerminal's catch (debate_failed), as before.
 */
async function runJudge(
  params: RunDebateParams,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
): Promise<DebateState> {
  const { store, port, debateId, topic, config, judgePrompt, genreHints } = params;
  const flags = resolvePromptFlags(config);
  const transcript = buildJudgeContext(store.readStream(debateId), speakerNames);
  const request = buildJudgeRequest({
    judgeSystem: judgePrompt.body,
    topic,
    transcript,
    debaterNames: speakerNames,
    model: config.model.judge,
    genreHints,
    strictCoreText: flags.strictCoreText,
    modernContext: flags.modernContext,
  });

  // Phase A: the judge phase is scoped to the CURRENT attempt window (events
  // after the last debate_rejudged, or the whole stream when never re-judged), so
  // a re-run starts a fresh panel rather than seeing the prior attempt's judge
  // events. `attempt = currentAttempt` is stamped on every judge event this
  // emits — spread in ONLY when > 1, so an attempt-1 payload is byte-identical to
  // pre-Phase-A (no `attempt` key).
  const stream = store.readStream(debateId);
  const attempt = currentAttempt(stream);
  const attemptField = attempt > 1 ? { attempt } : {};
  const window = eventsInCurrentAttempt(stream);
  // How many panel judges have adjudicated in THIS attempt (each emits one event).
  const doneCount = window.filter(
    (e) => e.event_type === 'judge_result_recorded' || e.event_type === 'judge_result_failed',
  ).length;

  // Panel complete: emit the aggregate. Reached only at judge_count > 1 (the
  // judge_count === 1 fast path below emits the aggregate on its first call, and
  // nextAction stops calling run_judge once an aggregate event exists).
  if (doneCount >= config.judge_count) {
    const successes = window
      .filter((e) => e.event_type === 'judge_result_recorded')
      .map((e) => (e.payload as JudgeResultRecordedPayload).rfd);
    if (successes.length >= 1) {
      if (obs.enabled) obs.trace({ kind: 'judge_completed', debate_id: debateId, ok: true });
      if (feed.enabled) feed.emit({ kind: 'judge_completed', debate_id: debateId, ok: true });
      return persistEvent(store, startState, {
        debate_id: debateId,
        event_type: 'final_result_recorded',
        actor_type: 'judge',
        actor_id: 'judge',
        payload: { rfd: aggregateRfd(successes), ...attemptField },
      });
    }
    // All N judges failed → judge_evaluation_failed (no aggregate RFD possible).
    const failures = window.filter((e) => e.event_type === 'judge_result_failed');
    const first = (failures[0]!.payload as JudgeResultFailedPayload);
    if (obs.enabled) obs.trace({ kind: 'judge_completed', debate_id: debateId, ok: false, error_kind: first.error_kind });
    if (feed.enabled) feed.emit({ kind: 'judge_completed', debate_id: debateId, ok: false, error_kind: first.error_kind });
    return persistEvent(store, startState, {
      debate_id: debateId,
      event_type: 'judge_evaluation_failed',
      actor_type: 'judge',
      actor_id: 'judge',
      payload: {
        error_kind: first.error_kind,
        error_message: `${doneCount}/${config.judge_count} panel judges failed. First: ${first.error_message}`,
        ...attemptField,
      },
    });
  }

  // Run the next panel judge (index = doneCount within this attempt). One port
  // call, under the deadline.
  const judgeIndex = doneCount;
  if (obs.enabled) obs.trace({ kind: 'judge_started', debate_id: debateId });
  if (feed.enabled) feed.emit({ kind: 'judge_started', debate_id: debateId });
  const result = await completeWithDeadline(port, request, config.turn_timeout_ms);
  const judgeUsage: UsageTotals = {
    input_tokens: result?.usage.input_tokens ?? 0,
    output_tokens: result?.usage.output_tokens ?? 0,
    cost: result?.usage.cost ?? null,
  };
  if (result) usage.record('judge', judgeUsage);
  else usage.recordCallOnly();
  const parsed = result
    ? parseJudgeResponse(result.text)
    : ({ ok: false, error_kind: 'timeout', error_message: `judge call exceeded turn_timeout_ms=${config.turn_timeout_ms}` } as const);

  // judge_count === 1 fast path: byte-identical to pre-Phase-9. Emit the
  // aggregate straight from the single judge's result; no per-judge detail event.
  if (config.judge_count === 1) {
    if (parsed.ok) {
      if (obs.enabled) obs.trace({ kind: 'judge_completed', debate_id: debateId, ok: true });
      if (feed.enabled) feed.emit({ kind: 'judge_completed', debate_id: debateId, ok: true });
      return persistEvent(store, startState, {
        debate_id: debateId,
        event_type: 'final_result_recorded',
        actor_type: 'judge',
        actor_id: 'judge',
        payload: { rfd: parsed.rfd, ...attemptField },
      });
    }
    if (obs.enabled) obs.trace({ kind: 'judge_completed', debate_id: debateId, ok: false, error_kind: parsed.error_kind });
    if (feed.enabled) feed.emit({ kind: 'judge_completed', debate_id: debateId, ok: false, error_kind: parsed.error_kind });
    return persistEvent(store, startState, {
      debate_id: debateId,
      event_type: 'judge_evaluation_failed',
      actor_type: 'judge',
      actor_id: 'judge',
      payload: { error_kind: parsed.error_kind, error_message: parsed.error_message, ...attemptField },
    });
  }

  // judge_count > 1: persist this judge's per-judge detail event. A failed judge
  // is non-fatal — the loop continues to the next index, and the aggregate folds
  // only the successes.
  if (parsed.ok) {
    if (obs.enabled) {
      obs.trace({ kind: 'judge_completed', debate_id: debateId, ok: true });
    }
    return persistEvent(store, startState, {
      debate_id: debateId,
      event_type: 'judge_result_recorded',
      actor_type: 'judge',
      actor_id: 'judge',
      payload: { judge_index: judgeIndex, rfd: parsed.rfd, usage: judgeUsage, ...attemptField },
    });
  }
  if (obs.enabled) {
    obs.trace({ kind: 'judge_completed', debate_id: debateId, ok: false, error_kind: parsed.error_kind });
  }
  return persistEvent(store, startState, {
    debate_id: debateId,
    event_type: 'judge_result_failed',
    actor_type: 'judge',
    actor_id: 'judge',
    payload: { judge_index: judgeIndex, error_kind: parsed.error_kind, error_message: parsed.error_message, usage: judgeUsage, ...attemptField },
  });
}

/**
 * One moderator stall-detection call after an accepted turn (Phase 8a,
 * `moderator_enabled`). The moderator judges the accepted transcript for a stall.
 * The call's usage is always recorded (it spent tokens); a `stall_detected`
 * event is persisted only when the verdict is a genuine stall with a rationale.
 * A confused/unparseable verdict degrades to "no stall" (roles/moderator parser)
 * and produces no event, and so does a call that outlives the deadline. A provider
 * throw propagates to runToTerminal's catch (debate_failed). Returns the new
 * state plus the stall verdict + rationale so the caller (Phase 8b) can decide
 * whether to author a curveball.
 */
async function runModeratorStallCheck(
  params: RunDebateParams,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  state: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
): Promise<{ state: DebateState; stalled: boolean; rationale: string }> {
  const { store, port, debateId, topic, config } = params;
  const transcript = buildDebaterContext(store.readStream(debateId), speakerNames);
  const request = buildStallDetectionRequest({
    topic,
    transcript,
    roleKey,
    round,
    model: config.model.moderator,
    speakerNames,
  });
  if (obs.enabled) obs.trace({ kind: 'moderator_started', debate_id: debateId, round, role_key: roleKey });
  if (feed.enabled) feed.emit({ kind: 'moderator_started', debate_id: debateId, round, role_key: roleKey });
  const result = await completeWithDeadline(port, request, config.turn_timeout_ms);
  if (!result) {
    usage.recordCallOnly();
    if (obs.enabled) obs.trace({ kind: 'moderator_completed', debate_id: debateId, stalled: false });
    if (feed.enabled) feed.emit({ kind: 'moderator_completed', debate_id: debateId, stalled: false });
    return { state, stalled: false, rationale: '' };
  }
  const modUsage: UsageTotals = {
    input_tokens: result.usage.input_tokens,
    output_tokens: result.usage.output_tokens,
    cost: result.usage.cost ?? null,
  };
  usage.record('moderator', modUsage);

  const verdict = parseStallDetectionResult(result.text);
  if (obs.enabled) obs.trace({ kind: 'moderator_completed', debate_id: debateId, stalled: verdict.stalled });
  if (feed.enabled) feed.emit({ kind: 'moderator_completed', debate_id: debateId, stalled: verdict.stalled });
  if (verdict.stalled && verdict.rationale.trim().length > 0) {
    const next = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'stall_detected',
      actor_type: 'engine',
      actor_id: null,
      payload: { role_key: roleKey, round, rationale: verdict.rationale, usage: modUsage },
    });
    return { state: next, stalled: true, rationale: verdict.rationale };
  }
  return { state, stalled: false, rationale: '' };
}

/**
 * One moderator curveball-authoring call after a detected stall (Phase 8b,
 * `question_round_enabled`). The moderator authors a sharp, neutral question
 * targeted at the stalled speaker. Usage is always recorded; a
 * `curveball_injected` event is persisted only when a non-blank question comes
 * back. A confused/unparseable result degrades to no event (no fabricated
 * question), as does a timed-out call. A provider throw propagates to
 * runToTerminal's catch (debate_failed). The engine still owns turn order — this carries information
 * only (running → running); the question surfaces to the debaters via
 * buildDebaterContext (Phase 8c) but never to the judge context.
 */
async function runModeratorCurveball(
  params: RunDebateParams,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  state: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
  stallRationale: string,
): Promise<DebateState> {
  const { store, port, debateId, topic, config } = params;
  const transcript = buildDebaterContext(store.readStream(debateId), speakerNames);
  const request = buildCurveballRequest({
    topic,
    transcript,
    roleKey,
    round,
    stallRationale,
    model: config.model.moderator,
    speakerNames,
  });
  if (obs.enabled) obs.trace({ kind: 'curveball_started', debate_id: debateId, round, role_key: roleKey });
  if (feed.enabled) feed.emit({ kind: 'curveball_started', debate_id: debateId, round, role_key: roleKey });
  const result = await completeWithDeadline(port, request, config.turn_timeout_ms);
  if (!result) {
    usage.recordCallOnly();
    if (obs.enabled) obs.trace({ kind: 'curveball_completed', debate_id: debateId, injected: false });
    if (feed.enabled) feed.emit({ kind: 'curveball_completed', debate_id: debateId, injected: false });
    return state;
  }
  const modUsage: UsageTotals = {
    input_tokens: result.usage.input_tokens,
    output_tokens: result.usage.output_tokens,
    cost: result.usage.cost ?? null,
  };
  usage.record('moderator', modUsage);

  const parsed = parseCurveballResult(result.text);
  if (obs.enabled) obs.trace({ kind: 'curveball_completed', debate_id: debateId, injected: parsed.question !== null });
  if (feed.enabled) feed.emit({ kind: 'curveball_completed', debate_id: debateId, injected: parsed.question !== null });
  if (parsed.question !== null && parsed.question.trim().length > 0) {
    return persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'curveball_injected',
      actor_type: 'engine',
      actor_id: null,
      payload: { role_key: roleKey, round, question: parsed.question, rationale: parsed.rationale, usage: modUsage },
    });
  }
  return state;
}
