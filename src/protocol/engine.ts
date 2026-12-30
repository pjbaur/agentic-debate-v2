import { DEBATER_ROLE_KEYS, type DebateState, type DebaterRoleKey, type EventType } from '../events/enums.js';
import type { ConfigSnapshot, DebateEvent, DebateStartedPayload, FloorPreparedPayload, FormatSnapshot, JudgeResultFailedPayload, JudgeResultRecordedPayload, PersonaSnapshot, TurnRejectedPayload, UsageTotals } from '../events/types.js';
import { collectStream, type CompletionRequest, type CompletionResult, type LlmPort } from '../llm/port.js';
import { NOOP_FEED, type FeedPort } from '../obs/feed.js';
import { isolateFeed, isolateObs } from '../obs/isolate.js';
import { NOOP_OBS, type ObsPort } from '../obs/port.js';
import { assertFormatConfig, countWords, FINAL_LINE_ATTEMPTS, FINAL_LINE_WORDS, FLOOR_AFTER_ROUND, FLOOR_ATTEMPTS, isFork, oneLine, textsOf, wordCap } from '../format/lastWord.js';
import { EPILOGUE_TEXT_MAX, FINAL_LINE_MAX } from '../events/schemas/common.js';
import { StreamMovedError, type SqliteStore, type StoredEvent } from '../store/sqlite.js';
import { buildDebaterContext, buildJudgeContext, roomLines } from '../visibility/contexts.js';
import { buildDebaterRequest, resolvePromptFlags, type RetryReason } from '../roles/debater.js';
import {
  buildBeatRequest,
  buildFinalLineRequest,
  buildFloorRequest,
  buildHeldRequest,
  buildVerdictRequest,
  parseFloorReply,
  parseHeldReply,
  mergeVerdicts,
  parseVerdictReply,
  type SpeakerParams,
} from '../roles/lastWord.js';
import {
  buildChoiceRequest, buildDraftRequest, buildPickRequest, joinDrafts, noteText, parseChoice, parseDraft, parsePick,
  type AdviceParams, type Note,
} from '../roles/advice.js';
import { aggregateRfd, buildJudgeRequest, parseJudgeResponse } from '../roles/judge.js';
import {
  buildCurveballRequest,
  buildStallDetectionRequest,
  parseCurveballResult,
  parseStallDetectionResult,
} from '../roles/moderator.js';
import { classifyTurn, DebateStoppedError, runWithDeadline, TurnTimeoutError } from './limits.js';
import { persistEvent, persistStart, type StreamCursor } from './persist.js';
import { currentAttempt, eventsInCurrentAttempt, nextAction, rebuildUsage, trailingRejections } from './resume.js';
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
  /** The debate format (`last_word_v1`). Absent = the classic protocol, with
   *  byte-identical prompts and payloads. Snapshotted into `debate_started.format`. */
  format?: FormatSnapshot;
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
  /** Return once the floor is prepared instead of running on (`last_word_v1`
   *  only). A runtime choice like `feed`: never snapshotted. */
  stopAtFloor?: boolean;
  /** Stops the run (a server shutting down): the call in flight is aborted, nothing
   *  is recorded for it, and the debate stays `running`, to be resumed. A runtime
   *  argument like `feed`: never snapshotted. */
  signal?: AbortSignal;
}

export interface DebateOutcome {
  debate_id: string;
  state: DebateState;
  /** The debate waits for the visitor: resume it to pass, or fork it to challenge. */
  awaiting?: 'move';
  /** `signal` ended the run before the debate was over. */
  stopped?: true;
}

/** A run in progress: its params plus the point in the stream it has reached. */
type Run = RunDebateParams & {
  cursor: StreamCursor;
  /** The models in `debate_started`, when the run has a config of its own. */
  startedWith?: ConfigSnapshot['model'];
};

/** Names the writer of a speech when `debate_started` names another. */
const writtenBy = ({ config, startedWith }: Run, role: DebaterRoleKey): { model?: string } =>
  startedWith && startedWith[role] !== config.model[role] ? { model: config.model[role] } : {};

/** Every append of a run goes through its cursor, so a second driver is noticed. */
const persist = <E extends EventType>(run: Run, state: DebateState, event: DebateEvent<E>): DebateState =>
  persistEvent(run.store, state, event, run.cursor);

/**
 * Run a debate end to end. The engine is the moderator: it owns turn order,
 * rejects turns for mechanical failures only, and persists every event through
 * the state machine. It threads the debate state explicitly and resolves each
 * LLM call before opening a (synchronous) transaction.
 */
export async function runDebate(params: RunDebateParams): Promise<DebateOutcome> {
  const obs = isolateObs(params.obs ?? NOOP_OBS);
  const feed = isolateFeed(params.feed ?? NOOP_FEED);
  if (params.format) assertFormatConfig(params.config);
  const cursor: StreamCursor = { start: '', last: 0 };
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
      ...(params.format ? { format: params.format } : {}),
    },
  }, cursor);
  const started = { kind: 'debate_started' as const, debate_id: params.debateId, topic: params.topic, genre: params.genre };
  if (obs.enabled) obs.trace(started);
  // The feed (not the trace) also names the speakers, for a client to show.
  const speakers = { debater_a: params.personas.debater_a.name, debater_b: params.personas.debater_b.name };
  if (feed.enabled) feed.emit({ ...started, speakers });
  return runToTerminal({ ...params, cursor }, obs, feed, new UsageTracker(), state);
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
  /** Run with this config instead of the one in `debate_started`, which stays as it
   *  is. A runtime argument like `feed`; a speech by another model says so. */
  config?: ConfigSnapshot;
  /** As in `RunDebateParams`. Resuming a waiting debate without it is a "pass". */
  stopAtFloor?: boolean;
  /** As in `RunDebateParams`. */
  signal?: AbortSignal;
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
export async function resumeDebate({ store, port, debateId, obs: injectedObs, feed: injectedFeed, config, stopAtFloor, signal }: ResumeDebateParams): Promise<DebateOutcome> {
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
  // Before a stopped debate is reopened: that would be recorded.
  if (signal?.aborted) return { debate_id: debateId, state: current, stopped: true };

  const sp = started.payload as DebateStartedPayload;
  if (config && sp.format) assertFormatConfig(config);
  const params: Run = {
    store, port, debateId, cursor: { start: store.startOf(debateId)!, last: events.at(-1)!.sequence_number },
    topic: sp.topic, genre: sp.genre, config: config ?? sp.config, startedWith: sp.config.model,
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
    format: sp.format,
    stopAtFloor,
    signal,
  };

  let state: DebateState = current;
  if (current === 'failed' || current === 'aborted') {
    state = persist(params, state, {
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
  /** As in `RunDebateParams`. A re-judge it stops is finished by `resumeDebate`. */
  signal?: AbortSignal;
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
export async function rejudgeDebate({ store, port, debateId, obs: injectedObs, feed: injectedFeed, signal }: RejudgeDebateParams): Promise<DebateOutcome> {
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
  // Before the debate is reopened: that would be recorded.
  if (signal?.aborted) return { debate_id: debateId, state: current, stopped: true };

  const params: Run = {
    store, port, debateId, cursor: { start: store.startOf(debateId)!, last: events.at(-1)!.sequence_number },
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
    format: sp.format,
    signal,
  };

  // Reopen the terminated debate for a fresh judge attempt (current → running).
  // The transition guard enforces `from ∈ TERMINAL_STATES`.
  const state = persist(params, current, {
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
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  state: DebateState,
): Promise<DebateOutcome> {
  try {
    return await drive(params, obs, feed, usage, state);
  } catch (error) {
    if (error instanceof DebateStoppedError) return { debate_id: params.debateId, state: 'running', stopped: true };
    const message = error instanceof Error ? error.message : String(error);
    try {
      persist(params, state, {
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
  params: Run,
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
    const events = store.readStream(debateId);
    // Checked before the step as well as on append: the step may cost money.
    if (events.at(-1)?.sequence_number !== params.cursor.last || store.startOf(debateId) !== params.cursor.start) throw new StreamMovedError(debateId);
    const action = nextAction(events, config);
    if (params.stopAtFloor && params.format && !isFork(events) && action.kind === 'start_round' && action.round === FLOOR_AFTER_ROUND + 1) {
      return { debate_id: debateId, state, awaiting: 'move' };
    }
    if (params.signal?.aborted) throw new DebateStoppedError();
    switch (action.kind) {
      case 'start_round': {
        const roundStarted = { kind: 'round_started' as const, debate_id: debateId, round: action.round };
        state = persist(params, state, {
          debate_id: debateId, event_type: 'round_started', actor_type: 'engine', actor_id: null,
          payload: { round: action.round, speaker_order: [...DEBATER_ROLE_KEYS] },
        });
        if (obs.enabled) obs.trace(roundStarted);
        if (feed.enabled) feed.emit(roundStarted);
        break;
      }
      case 'run_turn':
      case 'answer_challenge': {
        const held = action.kind === 'answer_challenge';
        const round = held ? FLOOR_AFTER_ROUND : action.round;
        const turn = await runTurn(params, obs, feed, usage, speakerNames, state, round, action.roleKey, held);
        state = turn.state;
        if (!turn.accepted) {
          const reason = `retry_exhausted: ${action.roleKey} failed all ${config.max_retries_per_turn} attempt(s) ${held ? 'to answer the challenge' : `in round ${round}`}`;
          state = persist(params, state, {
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
        state = persist(params, state, {
          debate_id: debateId, event_type: 'round_completed', actor_type: 'engine', actor_id: null,
          payload: { round: action.round },
        });
        if (obs.enabled) obs.trace(roundCompleted);
        if (feed.enabled) feed.emit(roundCompleted);
        break;
      }
      case 'prepare_floor':
        state = await prepareFloor(params, obs, feed, usage, speakerNames, state);
        break;
      case 'final_line':
        state = await runFinalLine(params, obs, feed, usage, speakerNames, state, action.roleKey);
        break;
      case 'run_judge':
        state = await (params.format ? runVerdict : runJudge)(params, obs, feed, usage, speakerNames, state);
        break;
      case 'complete_debate': {
        const usageSummary = usage.summary();
        const completed = { kind: 'debate_completed' as const, debate_id: debateId, usage_summary: usageSummary };
        state = persist(params, state, {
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
 *
 * `held` (`last_word_v1`): the turn answers a visitor's challenge. Same loop and
 * same rules, plus one: the reply must open with a stance marker, which is kept in
 * the event and cut from the speech.
 */
async function runTurn(
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
  held = false,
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
  // Only a format has a word cap; the classic protocol knows characters alone.
  const texts = params.format ? textsOf(params.format) : null;
  const maxWords = texts ? wordCap(held ? texts.heldWords : texts.beats[round - 1]![roleKey].words) : Infinity;
  let state = startState;
  // A turn that was stopped half-way goes on with the attempts it has left.
  const earlier = trailingRejections(store.readStream(debateId));
  // Told to the next attempt, so a retry is not an identical request.
  let retryReason = storedRetryReason(earlier.at(-1), config, maxWords);

  for (let attempt = earlier.length + 1; attempt <= config.max_retries_per_turn; attempt++) {
    const turnStarted = { kind: 'turn_started' as const, debate_id: debateId, round, role_key: roleKey, attempt };
    if (obs.enabled) obs.trace(turnStarted);
    if (feed.enabled) feed.emit(turnStarted);
    const events = store.readStream(debateId);
    const request: CompletionRequest = params.format
      ? (held ? buildHeldRequest : buildBeatRequest)({ ...speakerParams(params, speakerNames, events, roleKey), round, retryReason })
      : buildDebaterRequest({
          persona: personas[roleKey],
          roleKey,
          topic,
          transcript: buildDebaterContext(events, speakerNames),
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
        (signal) => feed.enabled
          ? collectStream(port.stream(request, signal), (d) => deltas.push(d))
          : port.complete(request, signal),
        config.turn_timeout_ms,
        params.signal,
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
        state = persist(params, state, {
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
    let verdict = truncated
      ? ({ accepted: false, code: 'length_exceeded' } as const)
      : classifyTurn(text, config.max_turn_length);
    const answer = held && verdict.accepted ? parseHeldReply(text) : null;
    if (held && verdict.accepted && !answer) verdict = { accepted: false, code: 'unparseable_stance' };
    const words = countWords(answer?.text ?? text);
    const tooManyWords = verdict.accepted && words > maxWords && attempt < config.max_retries_per_turn;
    if (tooManyWords) verdict = { accepted: false, code: 'length_exceeded' };
    if (verdict.accepted) {
      // Emit the accepted-turn deltas (the provider's chunking) BEFORE the
      // turn_accepted marker — the text streams out, then the turn is marked
      // accepted — but only once the turn is stored: a driver that lost the stream
      // must not show a speech that is not in it. deltas were buffered only because
      // the feed is on; their join equals `text` (the authoritative done.result.text).
      const emitText = (): void => {
        if (!feed.enabled) return;
        // A format shows a speech as its projection does: on one line, and an answer
        // without its marker. So not as the provider chunked it.
        for (const d of params.format ? [oneLine(answer?.text ?? text)] : deltas) {
          feed.emit({ kind: 'turn_delta', debate_id: debateId, round, role_key: roleKey, text: d });
        }
      };
      if (answer) {
        state = persist(params, state, {
          debate_id: debateId,
          event_type: 'challenge_answered',
          actor_type: 'debater',
          actor_id: roleKey,
          payload: { role_key: roleKey, ...answer, usage: turnUsage, ...writtenBy(params, roleKey) },
        });
        const answered = { kind: 'challenge_answered' as const, debate_id: debateId, role_key: roleKey, attempt, usage: turnUsage };
        emitText();
        if (obs.enabled) obs.trace(answered);
        if (feed.enabled) feed.emit(answered);
        return { accepted: true, state };
      }
      state = persist(params, state, {
        debate_id: debateId,
        event_type: 'turn_accepted',
        actor_type: 'debater',
        actor_id: roleKey,
        payload: { role_key: roleKey, round, text, usage: turnUsage, ...writtenBy(params, roleKey) },
      });
      const accepted = { kind: 'turn_accepted' as const, debate_id: debateId, round, role_key: roleKey, attempt, usage: turnUsage };
      emitText();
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
    else if (tooManyWords) retryReason = { kind: 'too_many_words', words, limit: maxWords };
    else if (verdict.code === 'empty_output') retryReason = { kind: 'empty' };
    else if (verdict.code === 'unparseable_stance') retryReason = { kind: 'no_stance' };
    else retryReason = { kind: 'too_long', length: text.length, limit: config.max_turn_length };
    state = persist(params, state, {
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

/** What the next attempt is told about a rejection known only from the stream, which
 *  has its code but not its length. */
function storedRetryReason(rejected: TurnRejectedPayload | undefined, config: ConfigSnapshot, maxWords: number): RetryReason | null {
  switch (rejected?.rejection_reason_code) {
    case undefined:
      return null;
    case 'empty_output':
      return { kind: 'empty' };
    case 'timeout':
      return { kind: 'too_slow', timeoutMs: config.turn_timeout_ms };
    case 'unparseable_stance':
      return { kind: 'no_stance' };
    case 'length_exceeded':
      return { kind: 'over_limit', limit: config.max_turn_length, words: Number.isFinite(maxWords) ? maxWords : null };
  }
}

/** A judge or moderator call under the per-call deadline (`turn_timeout_ms`);
 *  `null` when it timed out. Any other failure still throws. */
async function completeWithDeadline({ port, config, signal: stop }: Run, request: CompletionRequest): Promise<CompletionResult | null> {
  try {
    return await runWithDeadline((signal) => port.complete(request, signal), config.turn_timeout_ms, stop);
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
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
): Promise<DebateState> {
  const { store, debateId, topic, config, judgePrompt, genreHints } = params;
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
      return persist(params, startState, {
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
    return persist(params, startState, {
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
  const result = await completeWithDeadline(params, request);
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
      return persist(params, startState, {
        debate_id: debateId,
        event_type: 'final_result_recorded',
        actor_type: 'judge',
        actor_id: 'judge',
        payload: { rfd: parsed.rfd, ...attemptField },
      });
    }
    if (obs.enabled) obs.trace({ kind: 'judge_completed', debate_id: debateId, ok: false, error_kind: parsed.error_kind });
    if (feed.enabled) feed.emit({ kind: 'judge_completed', debate_id: debateId, ok: false, error_kind: parsed.error_kind });
    return persist(params, startState, {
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
    return persist(params, startState, {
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
  return persist(params, startState, {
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
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  state: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
): Promise<{ state: DebateState; stalled: boolean; rationale: string }> {
  const { store, debateId, topic, config } = params;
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
  const result = await completeWithDeadline(params, request);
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
    const next = persist(params, state, {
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
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  state: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
  stallRationale: string,
): Promise<DebateState> {
  const { store, debateId, topic, config } = params;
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
  const result = await completeWithDeadline(params, request);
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
    return persist(params, state, {
      debate_id: debateId,
      event_type: 'curveball_injected',
      actor_type: 'engine',
      actor_id: null,
      payload: { role_key: roleKey, round, question: parsed.question, rationale: parsed.rationale, usage: modUsage },
    });
  }
  return state;
}

/** What every `last_word_v1` speaker request is built from. */
function speakerParams(
  params: Run,
  names: Record<DebaterRoleKey, string>,
  events: StoredEvent[],
  roleKey: DebaterRoleKey,
): SpeakerParams {
  const flags = resolvePromptFlags(params.config);
  return {
    format: params.format!,
    roleKey,
    topic: params.topic,
    names,
    lines: roomLines(events),
    model: params.config.model[roleKey],
    extensions: [
      params.debaterGenreHints?.[roleKey] ?? params.genreHints,
      flags.strictCoreText,
      flags.modernContext,
      params.personaMemory?.[roleKey],
    ],
  };
}

const usageOf = (result: CompletionResult | null): UsageTotals => ({
  input_tokens: result?.usage.input_tokens ?? 0,
  output_tokens: result?.usage.output_tokens ?? 0,
  cost: result?.usage.cost ?? null,
});

function addUsage(total: UsageTotals, call: UsageTotals): void {
  total.input_tokens += call.input_tokens;
  total.output_tokens += call.output_tokens;
  if (call.cost !== null) total.cost = (total.cost ?? 0) + call.cost;
}

/**
 * `last_word_v1`: one moderator call that picks a sentence of each speaker and two
 * awkward cases for it. For the viewer only. If a speaker is left without an
 * option the call is made once more, saying what was unusable. The event is
 * recorded even when the floor stays empty: it is what lets the debate move on.
 * It carries the usage of both calls, and their number.
 */
async function prepareFloor(
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  names: Record<DebaterRoleKey, string>,
  state: DebateState,
): Promise<DebateState> {
  const { store, debateId, topic, config } = params;
  const lines = roomLines(store.readStream(debateId));
  const floorUsage = usageOf(null);
  const found: FloorPreparedPayload['options'] = [];
  let problems: string[] = [];
  let calls = 0;
  for (let attempt = 1; attempt <= FLOOR_ATTEMPTS && (attempt === 1 || problems.length > 0); attempt++) {
    const request = buildFloorRequest({ format: params.format!, topic, names, lines, model: config.model.moderator, problems });
    const result = await completeWithDeadline(params, request);
    calls += 1;
    const callUsage = usageOf(result);
    usage.record('moderator', callUsage);
    addUsage(floorUsage, callUsage);
    const reply = result ? parseFloorReply(result.text, lines) : { options: [], problems: ['it took too long'] };
    found.push(...reply.options);
    problems = reply.problems;
  }
  // Speaker by speaker, so one good half of each reply still makes a whole floor.
  const options = DEBATER_ROLE_KEYS.flatMap((role) => found.find((o) => o.role_key === role) ?? []);
  const next = persist(params, state, {
    debate_id: debateId, event_type: 'floor_prepared', actor_type: 'engine', actor_id: null,
    payload: { options, usage: floorUsage, ...(calls > 1 ? { calls } : {}) },
  });
  const prepared = { kind: 'floor_prepared' as const, debate_id: debateId, options: options.length, usage: floorUsage };
  if (obs.enabled) obs.trace(prepared);
  if (feed.enabled) feed.emit(prepared);
  return next;
}

/**
 * `last_word_v1`: one speaker's sealed line. A line that is not five words is
 * asked for again, up to three times, and then the nearest is taken, so it can never
 * abort a debate.
 * The event carries the usage of all tries, and their number.
 */
async function runFinalLine(
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  names: Record<DebaterRoleKey, string>,
  state: DebateState,
  roleKey: DebaterRoleKey,
): Promise<DebateState> {
  const { store, debateId } = params;
  const speaker = speakerParams(params, names, store.readStream(debateId), roleKey);
  const spent = usageOf(null);
  let line = '';
  let retryReason: RetryReason | null = null;
  let calls = 0;
  for (let attempt = 1; attempt <= FINAL_LINE_ATTEMPTS; attempt++) {
    const result = await completeWithDeadline(params, buildFinalLineRequest({ ...speaker, retryReason }));
    calls += 1;
    const callUsage = usageOf(result);
    usage.record(roleKey, callUsage);
    addUsage(spent, callUsage);
    const text = oneLine(result?.text ?? '').slice(0, FINAL_LINE_MAX);
    const words = countWords(text);
    // The nearest to five so far: a later try can be worse than an earlier one.
    if (text.length > 0 && (line === '' || Math.abs(words - FINAL_LINE_WORDS) < Math.abs(countWords(line) - FINAL_LINE_WORDS))) line = text;
    if (words === FINAL_LINE_WORDS) break;
    retryReason = { kind: 'wrong_word_count', words, wanted: FINAL_LINE_WORDS };
  }
  const next = persist(params, state, {
    debate_id: debateId, event_type: 'final_line_recorded', actor_type: 'debater', actor_id: roleKey,
    payload: { role_key: roleKey, text: line, usage: spent, ...(calls > 1 ? { calls } : {}), ...writtenBy(params, roleKey) },
  });
  const recorded = { kind: 'final_line_recorded' as const, debate_id: debateId, role_key: roleKey, usage: spent };
  if (obs.enabled) obs.trace(recorded);
  if (feed.enabled) feed.emit(recorded);
  return next;
}

/** All of these results. When one throws, the others are cut off and waited for, so that no call outlives its failure. */
async function together<T>(running: Promise<T>[], broken: AbortController): Promise<T[]> {
  let failure: { error: unknown } | null = null;
  const settled = await Promise.all(running.map((one) => one.catch((error: unknown) => {
    // The first one counts; what another throws after it is only its being cut off.
    failure ??= { error };
    broken.abort();
    return null;
  })));
  if (failure) throw (failure as { error: unknown }).error;
  return settled as T[];
}

/**
 * The words to the loser, or null when no usable ones came. A step that fails is
 * done without, because the verdict never waits for good advice: one draft, one
 * choice or no pick is enough. When a call throws, the debate fails as with any other.
 */
async function writeAdvice(
  p: AdviceParams,
  call: (request: CompletionRequest) => Promise<CompletionResult | null>,
  broken: AbortController,
): Promise<Note | null> {
  const ask = async <T>(request: CompletionRequest, parse: (text: string) => T | null): Promise<T | null> => {
    const result = await call(request);
    try {
      return result && parse(result.text);
    } catch {
      return null; // not JSON
    }
  };
  const twice = async <T>(request: CompletionRequest, parse: (text: string) => T | null): Promise<T[]> =>
    (await together([ask(request, parse), ask(request, parse)], broken)).flatMap((x) => (x === null ? [] : [x]));

  const drafts = await twice(buildDraftRequest(p), (text) => parseDraft(text, p));
  if (drafts.length === 0) return null;
  const draft = joinDrafts(drafts);
  const [x, y] = await twice(buildChoiceRequest(p, draft), (text) => parseChoice(text, draft));
  if (!x || !y) return x ?? null;
  return (await ask(buildPickRequest(p, [x, y]), parsePick)) === 'Y' ? y : x;
}

/**
 * `last_word_v1`: the judge, who also writes the epilogue. The judge reads the
 * debate twice, each speaker being called ONE once and TWO once, and the readings
 * are merged; if only one can be read, it stands alone. Failures are recorded
 * as in `runJudge`, and either event carries the usage and number of the calls. When
 * a call of one reading throws, the other reading is cut off and starts no other.
 */
async function runVerdict(
  params: Run,
  obs: ObsPort,
  feed: FeedPort,
  usage: UsageTracker,
  names: Record<DebaterRoleKey, string>,
  state: DebateState,
): Promise<DebateState> {
  const { store, debateId, topic, config } = params;
  const flags = resolvePromptFlags(config);
  const events = store.readStream(debateId);
  const lines = roomLines(events);
  const spent = usageOf(null);
  let calls = 0;
  const common = {
    topic, format: params.format!, lines, model: config.model.judge,
    extensions: [params.genreHints, flags.strictCoreText, flags.modernContext],
  };
  /** One paid call; null when it missed its deadline. It ends when the debate is stopped or `broken` fires. */
  const callUntil = (broken: AbortController) => async (request: CompletionRequest): Promise<CompletionResult | null> => {
    const signal = AbortSignal.any([broken.signal, ...(params.signal ? [params.signal] : [])]);
    if (signal.aborted) throw new DebateStoppedError();
    calls += 1;
    let result: CompletionResult | null;
    try {
      result = await completeWithDeadline({ ...params, signal }, request);
    } catch (error) {
      usage.recordCallOnly();
      throw error;
    }
    const callUsage = usageOf(result);
    usage.record('judge', callUsage);
    addUsage(spent, callUsage);
    return result;
  };
  const broken = new AbortController();
  const call = callUntil(broken);
  const ask = async (one: DebaterRoleKey, problem: string | null = null): Promise<ReturnType<typeof parseVerdictReply>> => {
    const result = await call(buildVerdictRequest({ ...common, judgeSystem: params.judgePrompt.body, one, problem }));
    return result
      ? parseVerdictReply(result.text, lines, names, one)
      : { ok: false, error_kind: 'timeout', error_message: `judge call exceeded turn_timeout_ms=${config.turn_timeout_ms}` };
  };

  if (obs.enabled) obs.trace({ kind: 'judge_started', debate_id: debateId });
  if (feed.enabled) feed.emit({ kind: 'judge_started', debate_id: debateId });
  const read = async (one: DebaterRoleKey) => {
    const first = await ask(one);
    // A long argument should not end without a verdict over one stray quotation mark.
    return first.ok || first.error_kind === 'timeout' ? first : ask(one, first.error_message);
  };
  const readings = await together(DEBATER_ROLE_KEYS.map(read), broken);
  const usable = readings.flatMap((r) => (r.ok ? [r.verdict] : []));
  const failed = readings.find((r) => !r.ok);
  const reply = usable.length === 0 && failed ? failed : { ok: true as const, verdict: mergeVerdicts(usable) };
  const advice = textsOf(common.format).advice;
  const adviceFields: { advice_model?: string; advice_error?: string } = {};
  if (reply.ok && advice && reply.verdict.epilogue.named_winner !== null) {
    const winner = reply.verdict.epilogue.named_winner;
    const loser = winner === 'debater_a' ? 'debater_b' : 'debater_a';
    const write = async (model: string, broken: AbortController): Promise<string | null> => {
      const note = await writeAdvice({ ...common, model, texts: advice, loser }, callUntil(broken), broken);
      const text = note && noteText(note, names[winner]);
      return text && text.length <= EPILOGUE_TEXT_MAX ? text : null;
    };
    const { judge } = config.model;
    let model = config.model.advice ?? judge;
    let text: string | null = null;
    if (model !== judge) {
      // A verdict that is paid for must not be lost because another provider refuses
      // the last few words of it: the judge's model writes them then.
      text = await write(model, new AbortController()).catch((error: unknown) => {
        if (params.signal?.aborted) throw error;
        adviceFields.advice_error = (error instanceof Error && error.message) || String(error);
        return null;
      });
      if (text === null) model = judge;
    }
    text ??= await write(judge, broken);
    reply.verdict.epilogue.to_the_loser = text;
    const planned = params.startedWith ?? config.model;
    if (text !== null && model !== (planned.advice ?? planned.judge)) adviceFields.advice_model = model;
  }

  const attempt = currentAttempt(events);
  const lastFields = { usage: spent, ...(calls > 1 ? { calls } : {}), ...(attempt > 1 ? { attempt } : {}) };
  const completed = { kind: 'judge_completed' as const, debate_id: debateId, ok: reply.ok, ...(reply.ok ? {} : { error_kind: reply.error_kind }) };
  if (obs.enabled) obs.trace(completed);
  if (feed.enabled) feed.emit(completed);
  if (reply.ok) {
    const { rfd, epilogue } = reply.verdict;
    return persist(params, state, {
      debate_id: debateId, event_type: 'final_result_recorded', actor_type: 'judge', actor_id: 'judge',
      payload: { rfd, epilogue, ...lastFields, ...adviceFields },
    });
  }
  return persist(params, state, {
    debate_id: debateId, event_type: 'judge_evaluation_failed', actor_type: 'judge', actor_id: 'judge',
    payload: { error_kind: reply.error_kind, error_message: reply.error_message, ...lastFields },
  });
}
