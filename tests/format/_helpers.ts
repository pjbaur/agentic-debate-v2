import { validateConfig } from '@/config/validate.js';
import type { DebateEvent, FormatSnapshot, PersonaSnapshot } from '@/events/types.js';
import type { DebateState } from '@/events/enums.js';
import { validateEvent } from '@/events/validate.js';
import { LAST_WORD_JUDGE_PROMPT } from '@/format/lastWord.js';
import { completeAsStream, type CompletionChunk, type CompletionRequest, type CompletionResult, type LlmPort } from '@/llm/port.js';
import { forkWithChallenge } from '@/protocol/fork.js';
import { runDebate, type RunDebateParams } from '@/protocol/engine.js';
import { openStore, type SqliteStore, type StoredEvent } from '@/store/sqlite.js';

const persona = (slug: string, name: string): PersonaSnapshot => ({
  slug, version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `LONG PERSONA ${name}`,
});

export const FORMAT: FormatSnapshot = {
  id: 'last_word_v1',
  sides: {
    debater_a: { label: 'Tell them', stance: 'Argue FOR telling, PRIVATE-A' },
    debater_b: { label: 'Let them dream', stance: 'Argue AGAINST telling, PRIVATE-B' },
  },
  cards: { debater_a: 'CARD-A', debater_b: 'CARD-B' },
};

export const OPENING_A = 'Suppose a boat leaks. Never praise what isn’t good. Say so.';
export const OPENING_B = 'You mend boats, not hearts. Never kill a hope you cannot replace.';
export const RULE_B = 'Never kill a hope you cannot replace.';
export const CASE = 'He is selling his house to print it. Do you stay quiet?';

export const FLOOR = {
  a: { quote: "Never praise what isn't good.", cases: ['She is dying and asks you. FLOOR-A1?', 'He sings at your wedding. FLOOR-A2?'] },
  b: { quote: RULE_B, cases: [CASE, 'She quits her job tomorrow. FLOOR-B2?'] },
};
export const VERDICT = {
  crux: 'Whether ONE owes the truth.',
  turning_point: { turn: 4, quote: 'B answers', effect: 'TWO gave ground.' },
  best_line: { turn: 3, quote: 'A asks' },
  one: { clash: 5, impact: 4, framework_integrity: 4 },
  two: { clash: 4, impact: 4, framework_integrity: 3 },
  winner: 'ONE',
  verdict: 'You needed a better answer than ONE had.',
};

/** Socrates wins VERDICT, so these are his words and what Nietzsche could have answered. */
export const DRAFT = { act: 'says nothing', used_up: ['B answers'], blows: [
  { quote: 'A presses', answers: ['I press back.', 'I wait.'] },
  { quote: 'A closes', answers: ['I open again.'] },
] };
export const CHOICE = { checks: [], best: '1b', answer: 'I wait for him with two cups.' };
export const NOTE = 'When Socrates said, \u201cA presses\u201d, you could have answered: \u201cI wait for him with two cups.\u201d';

/** Which call a request is, read from the request alone. */
export function stepOf(req: CompletionRequest): string {
  if (req.role === 'moderator') return 'floor';
  if (req.role === 'judge') {
    if (!req.prompt.includes('The side of LOSER is')) return 'judge';
    return req.prompt.includes('\n\nY. ') ? 'pick' : req.prompt.includes('BLOW 1:') ? 'choose' : 'draft';
  }
  const side = req.role === 'debater_a' ? 'a' : 'b';
  const title = /YOUR TURN NOW: (?:turn \d of 8, )?([A-Z ]+)/.exec(req.prompt)?.[1]?.trim();
  return `${side}:${title}`;
}

export const REPLIES: Record<string, string> = {
  'a:OPENING': OPENING_A,
  'b:OPENING': OPENING_B,
  floor: JSON.stringify(FLOOR),
  'a:HELD TO IT': 'STAND\nA holds.',
  'b:HELD TO IT': 'NARROW\nI would stop him at the bank.',
  'a:THE QUESTION': 'A asks',
  'b:ANSWER AND RETURN': 'B answers',
  'a:ANSWER AND PRESS': 'A presses',
  'b:HIT BACK': 'B hits back',
  'a:LAST WORD': 'A closes',
  'b:LAST WORD': 'B closes',
  'a:FIVE WORDS': 'SEALED-A one two three four',
  'b:FIVE WORDS': 'SEALED-B one two three four',
  judge: JSON.stringify(VERDICT),
  draft: JSON.stringify(DRAFT),
  choose: JSON.stringify(CHOICE),
  pick: JSON.stringify({ better: 'X' }),
};

/** Judge replies here are written with Socrates as ONE. In the reading where he is TWO, the names change places. */
const asAsked = (req: CompletionRequest, text: string): string =>
  req.role === 'judge' && req.prompt.includes('[1] TWO:')
    ? text.replace(/\b(?:ONE|TWO|one|two)\b/g, (w) => ({ ONE: 'TWO', TWO: 'ONE', one: 'two', two: 'one' })[w]!)
    : text;

type Reply = string | string[] | ((req: CompletionRequest, n: number) => Promise<string> | string);

/**
 * A port that answers by what is asked, not by order, so a run can stop and
 * resume anywhere. An array is used up one call at a time; its last item repeats.
 */
export class StepLlm implements LlmPort {
  public readonly calls: CompletionRequest[] = [];
  /** The abort signal of each call, in the order of `calls`. */
  public readonly signals: (AbortSignal | undefined)[] = [];
  private readonly seen = new Map<string, number>();
  private readonly replies: Record<string, Reply>;
  constructor(over: Record<string, Reply> = {}) {
    this.replies = { ...REPLIES, ...over };
  }
  async complete(req: CompletionRequest, signal?: AbortSignal): Promise<CompletionResult> {
    this.calls.push(req);
    this.signals.push(signal);
    const step = stepOf(req);
    const n = this.seen.get(step) ?? 0;
    this.seen.set(step, n + 1);
    const reply = this.replies[step];
    if (reply === undefined) throw new Error(`no reply for step ${step}`);
    const text = typeof reply === 'function' ? await reply(req, n) : typeof reply === 'string' ? reply : reply[Math.min(n, reply.length - 1)]!;
    return { text: asAsked(req, text), usage: { input_tokens: 10, output_tokens: 1, cost: 1 } };
  }
  stream(req: CompletionRequest, signal?: AbortSignal): AsyncIterable<CompletionChunk> {
    return completeAsStream(this, req, signal);
  }
  get steps(): string[] {
    return this.calls.map(stepOf);
  }
}

export const params = (store: SqliteStore, port: LlmPort, over: Partial<RunDebateParams> = {}): RunDebateParams => ({
  store, port, debateId: 'root', topic: 'If the novel is bad, tell them.', genre: 'philosophy',
  config: validateConfig({ max_rounds: 4, turn_timeout_ms: 5_000 }),
  personas: { debater_a: persona('socrates', 'Socrates'), debater_b: persona('nietzsche', 'Nietzsche') },
  judgePrompt: LAST_WORD_JUDGE_PROMPT, format: FORMAT, ...over,
});

/** Run to the floor and put CASE to Nietzsche in a fork called `fork`. */
export async function forkAtFloor(store: SqliteStore, port: LlmPort = new StepLlm()): Promise<void> {
  await runDebate(params(store, port, { stopAtFloor: true }));
  const turn = store.readStream('root').filter((e) => e.event_type === 'turn_accepted')[1]!;
  forkWithChallenge(store, 'root', { role_key: 'debater_b', turn_seq: turn.sequence_number, quote: RULE_B, text: CASE }, 'fork');
}

/** A new store holding exactly these events: what a crash after the last of them leaves. */
export function storeWith(events: StoredEvent[], state: DebateState = 'running'): SqliteStore {
  const store = openStore(':memory:');
  const id = events[0]!.debate_id;
  store.transact((tx) => {
    store.createDebate(tx, id, 'pending');
    for (const e of events) store.appendEvent(tx, validateEvent({ debate_id: id, event_type: e.event_type, actor_type: e.actor_type, actor_id: e.actor_id, payload: e.payload } as DebateEvent));
    store.setState(tx, id, state);
  });
  return store;
}

export const typesOf = (store: SqliteStore, id: string): string[] => store.readStream(id).map((e) => e.event_type);
export const payloadOf = <T>(store: SqliteStore, id: string, type: string): T =>
  store.readStream(id).filter((e) => e.event_type === type).at(-1)?.payload as T;
