import type { DebaterRoleKey } from '../events/enums.js';
import { EPILOGUE_TEXT_MAX } from '../events/schemas/common.js';
import type { FormatSnapshot } from '../events/types.js';
import { findVerbatim, oneLine, type AdviceTexts } from '../format/lastWord.js';
import type { CompletionRequest } from '../llm/port.js';
import type { RoomLine } from '../visibility/contexts.js';
import { composeSystem } from './debater.js';
import { parseObject } from './lastWord.js';

/**
 * The words to the loser of a version with `advice` texts, written once the winner
 * is settled: something the winner said, word for word, and the answer the loser
 * could have given. Two drafts, two choices among all their answers, and a last pick
 * between those two. The quotation is checked against the transcript and the
 * sentence around it is built here, so who said what is never the model's word.
 * Pure: `runVerdict` makes the calls.
 */
export interface AdviceParams {
  texts: AdviceTexts;
  topic: string;
  format: FormatSnapshot;
  lines: RoomLine[];
  model: string;
  extensions: Array<string | null | undefined>;
  loser: DebaterRoleKey;
}

/** One thing the winner said, and the answers thought of so far. */
export interface Blow { quote: string; answers: string[] }
export interface Draft { act: string; usedUp: string[]; blows: Blow[] }
export interface Note { quote: string; answer: string }

/** Longer than this and a listener has lost the beginning before the answer comes. */
const QUOTE_WORDS = 24;

const other = (role: DebaterRoleKey): DebaterRoleKey => (role === 'debater_a' ? 'debater_b' : 'debater_a');

/**
 * The speakers are called LOSER and WINNER: under ONE and TWO the judge mixed up
 * whose story was whose, and argued the side of the winner.
 */
function request(p: AdviceParams, step: { system: string; ask: string }, extra: string[] = []): CompletionRequest {
  const tag = (role: DebaterRoleKey): string => (role === p.loser ? 'LOSER' : 'WINNER');
  const { sides } = p.format;
  return {
    role: 'judge',
    model: p.model,
    reasoning: 'low',
    system: composeSystem(step.system, p.extensions),
    prompt: [
      `MOTION: ${p.topic}\nThe side of LOSER is "${sides[p.loser].label}". The side of WINNER is "${sides[other(p.loser)].label}".`,
      'WHAT THEY SAID, one line per speech.',
      ...p.lines.map((line) => `${line.kind === 'challenge' ? `A READER, to ${tag(line.role_key)}` : tag(line.role_key)}: ${line.text}`),
      ...extra,
      step.ask,
    ].join('\n\n'),
  };
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter(isText).map(oneLine) : []);

export const buildDraftRequest = (p: AdviceParams): CompletionRequest => request(p, p.texts.draft);

/** Null unless something in it was really said by the winner, after the first speech. */
export function parseDraft(text: string, p: AdviceParams): Draft | null {
  const reply = parseObject(text);
  const said = p.lines.filter((l) => l.role_key !== p.loser && l.kind !== 'challenge').slice(1).map((l) => oneLine(l.text));
  const blows = (Array.isArray(reply.blows) ? reply.blows : []).flatMap((blow: { quote?: unknown; answers?: unknown } | null): Blow[] => {
    const wanted = blow?.quote;
    const quote = isText(wanted) ? said.map((line) => findVerbatim(line, oneLine(wanted))).find((q) => q !== null) : null;
    const answers = strings(blow?.answers);
    return quote && quote.split(' ').length <= QUOTE_WORDS && answers.length > 0 ? [{ quote, answers }] : [];
  });
  return blows.length > 0 ? { act: isText(reply.act) ? oneLine(reply.act) : '', usedUp: strings(reply.used_up), blows } : null;
}

/** The answers of all drafts, those to the same words together. */
export function joinDrafts(drafts: Draft[]): Draft {
  const blows = new Map<string, string[]>();
  for (const { quote, answers } of drafts.flatMap((d) => d.blows)) blows.set(quote, [...(blows.get(quote) ?? []), ...answers]);
  return {
    act: drafts.find((d) => d.act)?.act ?? '',
    usedUp: [...new Set(drafts.flatMap((d) => d.usedUp))],
    blows: [...blows].map(([quote, answers]) => ({ quote, answers })),
  };
}

const letter = (i: number): string => String.fromCharCode(97 + i);

export function buildChoiceRequest(p: AdviceParams, { act, usedUp, blows }: Draft): CompletionRequest {
  return request(p, p.texts.choose, [
    `WHAT THE SIDE OF LOSER DOES: ${act}\nUSED UP: ${usedUp.join('; ')}`,
    ...blows.map(({ quote, answers }, i) => `BLOW ${i + 1}: "${quote}"\n${answers.map((a, j) => `${i + 1}${letter(j)}. ${a}`).join('\n')}`),
  ]);
}

/** The chosen answer as finished by the chooser. Null when it names no blow, or cannot be shown. */
export function parseChoice(text: string, { blows }: Draft): Note | null {
  const { best, answer } = parseObject(text);
  const blow = blows[Number.parseInt(String(best), 10) - 1];
  if (!blow || !isText(answer)) return null;
  const note = { quote: blow.quote, answer: oneLine(answer).replace(/^["\u201c]+|["\u201d]+$/g, '') };
  // The audience never hears these names, so an answer with one in it cannot be shown. The room is left for a name.
  return /\b(?:LOSER|WINNER|READER|BLOW)\b/.test(note.answer) || noteText(note, '').length > EPILOGUE_TEXT_MAX - 100 ? null : note;
}

export function buildPickRequest(p: AdviceParams, [x, y]: [Note, Note]): CompletionRequest {
  return request(p, p.texts.pick, [`X. ${noteText(x, 'WINNER')}`, `Y. ${noteText(y, 'WINNER')}`]);
}

export const parsePick = (text: string): 'X' | 'Y' | null => {
  const { better } = parseObject(text);
  return better === 'X' || better === 'Y' ? better : null;
};

/** The sentence the audience hears. It goes on after the quotation, so a full stop at the end of that one is left out. */
export const noteText = ({ quote, answer }: Note, winner: string): string =>
  `When ${winner} ${quote.endsWith('?') ? 'asked' : 'said'}, \u201c${quote.replace(/(?<!\.)\.$/, '')}\u201d, you could have answered: \u201c${answer}\u201d`;
