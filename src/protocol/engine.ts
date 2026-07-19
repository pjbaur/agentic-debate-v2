import { DEBATER_ROLE_KEYS, type DebateState, type DebaterRoleKey } from '../events/enums.js';
import type { ConfigSnapshot, PersonaSnapshot } from '../events/types.js';
import type { LlmPort } from '../llm/port.js';
import type { SqliteStore } from '../store/sqlite.js';
import { buildDebaterContext, buildJudgeContext } from '../visibility/contexts.js';
import { buildDebaterRequest } from '../roles/debater.js';
import { buildJudgeRequest, parseJudgeResponse } from '../roles/judge.js';
import { classifyTurn, runWithDeadline, TurnTimeoutError } from './limits.js';
import { persistEvent, persistStart } from './persist.js';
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
  const { store, port, debateId, topic, genre, config, personas, judgePrompt } = params;
  const usage = new UsageTracker();
  const speakerNames: Record<DebaterRoleKey, string> = {
    debater_a: personas.debater_a.name,
    debater_b: personas.debater_b.name,
  };

  let state = persistStart(store, {
    debate_id: debateId,
    event_type: 'debate_started',
    actor_type: 'engine',
    actor_id: null,
    payload: { topic, genre, config, personas, judge_prompt: judgePrompt },
  });

  try {
    for (let round = 1; round <= config.max_rounds; round++) {
      state = persistEvent(store, state, {
        debate_id: debateId,
        event_type: 'round_started',
        actor_type: 'engine',
        actor_id: null,
        payload: { round, speaker_order: [...DEBATER_ROLE_KEYS] },
      });

      for (const roleKey of DEBATER_ROLE_KEYS) {
        const turn = await runTurn(params, usage, speakerNames, state, round, roleKey);
        state = turn.state;
        if (!turn.accepted) {
          state = persistEvent(store, state, {
            debate_id: debateId,
            event_type: 'debate_aborted',
            actor_type: 'engine',
            actor_id: null,
            payload: {
              reason: `retry_exhausted: ${roleKey} failed all ${config.max_retries_per_turn} attempt(s) in round ${round}`,
              usage_summary: usage.summary(),
            },
          });
          return { debate_id: debateId, state };
        }
      }

      state = persistEvent(store, state, {
        debate_id: debateId,
        event_type: 'round_completed',
        actor_type: 'engine',
        actor_id: null,
        payload: { round },
      });
    }

    if (config.judge_enabled) {
      state = await runJudge(params, usage, speakerNames, state);
    }

    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'debate_completed',
      actor_type: 'engine',
      actor_id: null,
      payload: { usage_summary: usage.summary() },
    });
    return { debate_id: debateId, state };
  } catch (error) {
    // Any uncaught throw — typically a provider/network error from a debater or
    // judge call — must not leave the debate stuck 'running'. Record a terminal
    // debate_failed, then rethrow so the failure stays loud and the original
    // stack survives. (Timeouts and retry exhaustion are handled above and never
    // reach here.) This closes the lifecycle; it is not resumption.
    const message = error instanceof Error ? error.message : String(error);
    try {
      persistEvent(store, state, {
        debate_id: debateId,
        event_type: 'debate_failed',
        actor_type: 'engine',
        actor_id: null,
        payload: { reason: `uncaught_error: ${message}`, usage_summary: usage.summary() },
      });
    } catch {
      // The store itself is unwritable; surface the original throw, not this one.
    }
    throw error;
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
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
  round: number,
  roleKey: DebaterRoleKey,
): Promise<{ accepted: boolean; state: DebateState }> {
  const { store, port, debateId, topic, config, personas } = params;
  let state = startState;

  for (let attempt = 1; attempt <= config.max_retries_per_turn; attempt++) {
    const transcript = buildDebaterContext(store.readStream(debateId), speakerNames);
    const request = buildDebaterRequest({
      persona: personas[roleKey],
      roleKey,
      topic,
      transcript,
      model: config.model[roleKey],
    });

    let text: string;
    let turnUsage: { input_tokens: number; output_tokens: number };
    try {
      const result = await runWithDeadline(port.complete(request), config.turn_timeout_ms);
      text = result.text;
      turnUsage = result.usage;
    } catch (error) {
      if (error instanceof TurnTimeoutError) {
        usage.recordCallOnly();
        state = persistEvent(store, state, {
          debate_id: debateId,
          event_type: 'turn_rejected',
          actor_type: 'debater',
          actor_id: roleKey,
          payload: { role_key: roleKey, round, attempt, rejection_reason_code: 'timeout' },
        });
        continue;
      }
      throw error;
    }

    usage.record(roleKey, turnUsage);
    const verdict = classifyTurn(text, config.max_turn_length);
    if (verdict.accepted) {
      state = persistEvent(store, state, {
        debate_id: debateId,
        event_type: 'turn_accepted',
        actor_type: 'debater',
        actor_id: roleKey,
        payload: { role_key: roleKey, round, text, usage: turnUsage },
      });
      return { accepted: true, state };
    }

    state = persistEvent(store, state, {
      debate_id: debateId,
      event_type: 'turn_rejected',
      actor_type: 'debater',
      actor_id: roleKey,
      payload: { role_key: roleKey, round, attempt, rejection_reason_code: verdict.code },
    });
  }

  return { accepted: false, state };
}

/**
 * Run the single judge evaluation. One port call, not wrapped in a deadline.
 * An unparseable or invalid JSON response becomes a judge_evaluation_failed
 * data event and the debate still completes. A provider throw from the port is
 * not handled here: it propagates to runDebate's catch, which records a terminal
 * debate_failed and rethrows.
 */
async function runJudge(
  params: RunDebateParams,
  usage: UsageTracker,
  speakerNames: Record<DebaterRoleKey, string>,
  startState: DebateState,
): Promise<DebateState> {
  const { store, port, debateId, topic, config, judgePrompt } = params;
  const transcript = buildJudgeContext(store.readStream(debateId), speakerNames);
  const request = buildJudgeRequest({
    judgeSystem: judgePrompt.body,
    topic,
    transcript,
    debaterNames: speakerNames,
    model: config.model.judge,
  });
  const result = await port.complete(request);
  usage.record('judge', result.usage);

  const parsed = parseJudgeResponse(result.text);
  if (parsed.ok) {
    return persistEvent(store, startState, {
      debate_id: debateId,
      event_type: 'final_result_recorded',
      actor_type: 'judge',
      actor_id: 'judge',
      payload: { rfd: parsed.rfd },
    });
  }
  return persistEvent(store, startState, {
    debate_id: debateId,
    event_type: 'judge_evaluation_failed',
    actor_type: 'judge',
    actor_id: 'judge',
    payload: { error_kind: parsed.error_kind, error_message: parsed.error_message },
  });
}
