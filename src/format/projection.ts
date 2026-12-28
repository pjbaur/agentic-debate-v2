import type { DebaterRoleKey, Stance } from '../events/enums.js';
import type {
  ChallengeAnsweredPayload, ChallengeRaisedPayload, DebateForkedPayload, DebateStartedPayload,
  FinalLineRecordedPayload, FinalResultRecordedPayload, FloorPreparedPayload, Kpis, TurnAcceptedPayload,
} from '../events/types.js';
import { winnerOf } from '../protocol/stats.js';
import { deriveState } from '../replay/reconstruct.js';
import type { StoredEvent } from '../store/sqlite.js';
import { BEATS, FLOOR_AFTER_ROUND, formatOf, oneLine, type Beat } from './lastWord.js';

/**
 * What a viewer may see of a `last_word_v1` debate. Pure. Each field is picked by
 * name from an event, so prompts, persona cards, instructions, usage, rejected
 * attempts and raw error texts cannot slip through by being added somewhere. What a
 * speaker said is one line, as in the prompts, and so is every quote from it.
 */

export type Who = 'a' | 'b';

export interface PublicDebate {
  id: string;
  parentId: string | null;
  motion: string;
  recorded: boolean;
  status: 'running' | 'awaiting_move' | 'completed' | 'failed' | 'aborted';
  /** Why it stopped, or why there is no verdict, in plain words. */
  failure: string | null;
  /** `writtenBy` is the model; when several wrote for one speaker, their short names. */
  cast: Record<Who, { slug: string; name: string; label: string; writtenBy: string }>;
  turns: { seq: number; who: Who; beat: Beat | 'held'; text: string; stance?: Stance }[];
  floor: { who: Who; turnSeq: number; quote: string; cases: string[] }[];
  challenge: { who: Who; turnSeq: number; quote: string; text: string } | null;
  /** Null until both sealed lines exist: they are revealed together. */
  finals: Record<Who, string> | null;
  verdict: {
    winner: Who | null;
    crux: string | null;
    turningPoint: { turnSeq: number; quote: string; effect: string } | null;
    bestLine: { turnSeq: number; quote: string } | null;
    toTheLoser: string | null;
    scores: Record<Who, { clash: number; impact: number; integrity: number }>;
  } | null;
}

export interface LibraryItem {
  id: string;
  motion: string;
  recorded: boolean;
  status: PublicDebate['status'];
  createdAt: string;
  cast: PublicDebate['cast'];
  /** The first is the debate without an interruption; then one per challenge. */
  timelines: { id: string; challenge: PublicDebate['challenge']; stance: Stance | null; winner: Who | null; /** false when no judge's verdict was stored; a null winner is then not a draw */ judged: boolean }[];
}

export class ProjectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProjectionError';
  }
}

const who = (role: DebaterRoleKey): Who => (role === 'debater_a' ? 'a' : 'b');
const scoresOf = (k: Kpis) => ({ clash: k.clash, impact: k.impact, integrity: k.framework_integrity });

/** Throws ProjectionError for a stream that is not a `last_word_v1` debate. */
export function projectPublic(events: StoredEvent[], recorded = false): PublicDebate {
  const format = formatOf(events);
  if (!format) throw new ProjectionError('not a last_word_v1 debate');
  const payloads = <T>(type: string): T[] => events.filter((e) => e.event_type === type).map((e) => e.payload as T);
  const last = <T>(type: string): T | null => payloads<T>(type).at(-1) ?? null;

  const started = payloads<DebateStartedPayload>('debate_started')[0]!;
  const fork = last<DebateForkedPayload>('debate_forked');
  const challenge = last<ChallengeRaisedPayload>('challenge_raised');
  const floor = last<FloorPreparedPayload>('floor_prepared');
  const result = last<FinalResultRecordedPayload>('final_result_recorded');

  const turns = events.flatMap((e): PublicDebate['turns'] => {
    if (e.event_type === 'turn_accepted') {
      const p = e.payload as TurnAcceptedPayload;
      return [{ seq: e.sequence_number, who: who(p.role_key), beat: BEATS[p.round - 1]![p.role_key].beat, text: oneLine(p.text) }];
    }
    if (e.event_type === 'challenge_answered') {
      const p = e.payload as ChallengeAnsweredPayload;
      return [{ seq: e.sequence_number, who: who(p.role_key), beat: 'held', text: oneLine(p.text), stance: p.stance }];
    }
    return [];
  });

  const sealed = payloads<FinalLineRecordedPayload>('final_line_recorded');
  const line = (role: DebaterRoleKey) => sealed.find((p) => p.role_key === role)?.text;
  const [lineA, lineB] = [line('debater_a'), line('debater_b')];

  const state = deriveState(events);
  const movedOn = events.some((e) => e.event_type === 'round_started' && (e.payload as { round: number }).round > FLOOR_AFTER_ROUND);
  const waiting = state === 'running' && floor !== null && !movedOn;

  const failure =
    state === 'failed' ? 'The debate stopped because a call to a model failed. It can be picked up where it stopped.'
    : state === 'aborted' ? 'The debate stopped because a speaker gave no usable reply. It can be picked up where it stopped.'
    : state === 'completed' && !result && events.some((e) => e.event_type === 'judge_evaluation_failed') ? 'The debate finished, but the judge gave no usable verdict.'
    : null;

  let verdict: PublicDebate['verdict'] = null;
  if (result) {
    const { rfd, epilogue } = result;
    const byScore = winnerOf(rfd);
    const winner = byScore === 'draw' ? (epilogue?.named_winner ?? null) : byScore;
    const turning = epilogue?.turning_point;
    const best = epilogue?.best_line;
    verdict = {
      winner: winner && who(winner),
      crux: epilogue?.crux ?? null,
      turningPoint: turning ? { turnSeq: turning.turn_seq, quote: oneLine(turning.quote), effect: turning.effect } : null,
      bestLine: best ? { turnSeq: best.turn_seq, quote: oneLine(best.quote) } : null,
      toTheLoser: epilogue?.to_the_loser ?? null,
      scores: { a: scoresOf(rfd.debater_a), b: scoresOf(rfd.debater_b) },
    };
  }

  /** A fork or a resume may run with another model than the speeches before it. */
  const writersOf = (role: DebaterRoleKey): string => {
    const own = started.config.model[role];
    const speeches = events
      .filter((e) => e.event_type === 'turn_accepted' || e.event_type === 'challenge_answered' || e.event_type === 'final_line_recorded')
      .map((e) => e.payload as TurnAcceptedPayload | ChallengeAnsweredPayload | FinalLineRecordedPayload)
      .filter((p) => p.role_key === role);
    const models = [...new Set(speeches.map((p) => p.model ?? own))];
    return models.length > 1 ? models.map((m) => m.split('/').pop()).join(' and ') : models[0] ?? own;
  };
  const castOf = (role: DebaterRoleKey) => ({
    slug: started.personas[role].slug,
    name: started.personas[role].name,
    label: format.sides[role].label,
    writtenBy: writersOf(role),
  });
  return {
    id: events[0]!.debate_id,
    parentId: fork?.parent_id ?? null,
    motion: started.topic,
    recorded,
    status: waiting ? 'awaiting_move' : state === 'pending' ? 'running' : state,
    failure,
    cast: { a: castOf('debater_a'), b: castOf('debater_b') },
    turns,
    floor: (floor?.options ?? []).map((o) => ({ who: who(o.role_key), turnSeq: o.turn_seq, quote: oneLine(o.quote), cases: [...o.cases] })),
    challenge: challenge && { who: who(challenge.role_key), turnSeq: challenge.turn_seq, quote: oneLine(challenge.quote), text: oneLine(challenge.text) },
    finals: lineA !== undefined && lineB !== undefined ? { a: lineA, b: lineB } : null,
    verdict,
  };
}

/**
 * Group streams into library items: one per debate, its forks as timelines, in
 * the order given. Classic debates are left out, and so is a fork whose parent is
 * not among the streams.
 */
export function projectLibrary(streams: StoredEvent[][], recorded = false): LibraryItem[] {
  const debates = streams.filter((events) => formatOf(events)).map((events) => ({ createdAt: events[0]!.created_at, view: projectPublic(events, recorded) }));
  const timeline = ({ id, challenge, turns, verdict }: PublicDebate): LibraryItem['timelines'][number] => ({
    id,
    challenge,
    stance: turns.find((t) => t.beat === 'held')?.stance ?? null,
    winner: verdict?.winner ?? null,
    judged: verdict !== null,
  });
  return debates
    .filter(({ view }) => view.parentId === null)
    .map(({ createdAt, view }) => ({
      id: view.id,
      motion: view.motion,
      recorded,
      status: view.status,
      createdAt,
      cast: view.cast,
      timelines: [view, ...debates.map((d) => d.view).filter((d) => d.parentId === view.id)].map(timeline),
    }));
}
