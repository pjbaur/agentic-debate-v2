import type { DebaterRoleKey } from '../events/enums.js';
import { EPILOGUE_TEXT_MAX } from '../events/schemas/common.js';
import type { FormatSnapshot } from '../events/types.js';
import { countWords, findVerbatim, oneLine, type AdviceTexts } from '../format/lastWord.js';
import type { CompletionRequest } from '../llm/port.js';
import type { RoomLine } from '../visibility/contexts.js';
import { composeSystem } from './debater.js';
import { parseObject } from './lastWord.js';

/**
 * The words to the loser of a version with `advice` texts, written once the winner
 * is settled: something the winner said, word for word, and the answer the loser
 * could have given. One call returns two such notes, the better one first. The
 * quotation is checked against the transcript and the sentence around it is built
 * here, so who said what is never the model's word. What a model does not reliably
 * keep to is checked here as well: the length, who "you" is, who "he" and "she"
 * are, and years or relatives that nobody mentioned. Pure: `runVerdict` makes the calls.
 */
export interface AdviceParams {
  texts: AdviceTexts;
  topic: string;
  format: FormatSnapshot;
  lines: RoomLine[];
  model: string;
  extensions: Array<string | null | undefined>;
  loser: DebaterRoleKey;
  /** The name of the winner, as the audience hears it. */
  winner: string;
  /**
   * How long the writer may think. A writer of its own gets `medium`. The judge's
   * model, which writes when there is no other or when that one failed, gets `low`:
   * it has to finish within the time of a turn, and glm-5.4 at `medium` did not
   * (120 s, eleven calls of eleven), while at `low` it took half a minute.
   */
  reasoning: 'low' | 'medium';
}

export interface Note { quote: string; answer: string }

/** Longer than this and a listener has lost the beginning before the answer comes. */
const QUOTE_WORDS = 24;
/** The whole note, with the quotation and the name. */
export const NOTE_WORDS = 60;

const other = (role: DebaterRoleKey): DebaterRoleKey => (role === 'debater_a' ? 'debater_b' : 'debater_a');

/**
 * The speakers are called LOSER and WINNER: under ONE and TWO the judge mixed up
 * whose story was whose, and argued the side of the winner.
 */
export function buildAdviceRequest(p: AdviceParams): CompletionRequest {
  const tag = (role: DebaterRoleKey): string => (role === p.loser ? 'LOSER' : 'WINNER');
  const { sides } = p.format;
  return {
    role: 'judge',
    model: p.model,
    reasoning: p.reasoning,
    system: composeSystem(p.texts.system, p.extensions),
    prompt: [
      `MOTION: ${p.topic}\nThe side of LOSER is "${sides[p.loser].label}". The side of WINNER is "${sides[other(p.loser)].label}".`,
      'WHAT THEY SAID, one line per speech.',
      ...p.lines.map((line) => `${line.kind === 'challenge' ? `A READER, to ${tag(line.role_key)}` : tag(line.role_key)}: ${line.text}`),
      p.texts.ask,
    ].join('\n\n'),
  };
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';

/** The audience never hears these names, so an answer with one in it cannot be shown. */
const STAGE_NAMES = /\b(?:LOSER|WINNER|READER|BLOW)\b/;
/** In the note "you" is the loser, so the answer inside it cannot say "you" to somebody else. */
const YOU = /\byou(?:rs?|rself)?\b/i;

/** Whether the note can be shown at all: within the length, and with nobody in it whom the audience cannot place. */
export function fits(note: Note, winner: string): boolean {
  const text = noteText(note, winner);
  return !STAGE_NAMES.test(note.answer) && !YOU.test(note.answer) && countWords(text) <= NOTE_WORDS && text.length <= EPILOGUE_TEXT_MAX;
}

const NUMBER = '(?:\\d+|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand)';
const SPAN = new RegExp(`\\b(${NUMBER})(?:[- ](?:${NUMBER}))?\\s+(?:\\w+\\s+)?(?:years?|decades?|months?|winters?|summers?)\\b`, 'gi');
const PERSON = 'friend|neighbou?r|guest|child|stranger|partner|person|baby|cousin|doctor|teacher|pupil|student|cook|baker|driver|waiter|host|visitor|boss|colleague|owner|lodger|keeper|passenger|customer|clerk|thief|calf|dog|cat|somebody|someone|anybody|anyone|everybody|everyone|nobody';
const WHO = {
  he: { pronoun: /\b(?:he|him|his|himself)\b/i, named: new RegExp(`\\b(?:he|him|his|man|husband|father|brother|son|boy|uncle|grandfather|gentleman|fellow|king|mr|sir|${PERSON})\\b`, 'i') },
  she: { pronoun: /\b(?:she|her|hers|herself)\b/i, named: new RegExp(`\\b(?:she|her|hers|woman|wife|mother|sister|daughter|girl|aunt|grandmother|lady|queen|mrs|miss|madame?|cow|${PERSON})\\b`, 'i') },
};

const KIN = /\bmy (?:\w+ )?(wife|husband|son|daughter|child|children|boy|girl|mother|father|sister|brother|aunt|uncle|grandmother|grandfather|niece|nephew|cousin|family)\b/gi;

/**
 * What is wrong with a note that a listener would hear at once, or null. A span of
 * years that nobody mentioned is a made-up past ("thirty years of Tuesdays"). A
 * relative of the loser ("my wife") must be one the loser spoke of, or was told of
 * ("your wife"): the audience knows who these people were. A "he" or "she" needs
 * somebody before it, in the quotation or in the answer, who it can be: one of the
 * people above, the winner by name, or any name in the middle of a sentence.
 */
export function flaw(note: Note, { lines, loser, winner }: Pick<AdviceParams, 'lines' | 'loser' | 'winner'>): 'years' | 'kin' | 'who' | null {
  const said = lines.map((line) => line.text).join(' ').toLowerCase();
  for (const [, number] of note.answer.matchAll(SPAN)) {
    if (!new RegExp(`\\b${number!.toLowerCase()}\\b`).test(said)) return 'years';
  }
  const own = (role: boolean): string => lines.filter((l) => (l.role_key === loser && l.kind !== 'challenge') === role).map((l) => l.text).join(' ');
  for (const [, kin] of note.answer.matchAll(KIN)) {
    const known = new RegExp(`\\b(?:my|our) (?:\\w+ )?${kin}\\b`, 'i').test(own(true)) || new RegExp(`\\byour (?:\\w+ )?${kin}\\b`, 'i').test(own(false));
    if (!known) return 'kin';
  }
  const byName = new RegExp(`\\b(?:${winner.split(/\s+/).map((part) => part.replace(/[^\p{L}]/gu, '')).filter(Boolean).join('|') || '\\b\\B'})\\b|(?<=[a-z,;:] )[A-Z][a-z]+`);
  for (const { pronoun, named } of Object.values(WHO)) {
    const at = pronoun.exec(note.answer);
    const before = at && `${note.quote} ${note.answer.slice(0, at.index)}`;
    if (before && !named.test(before) && !byName.test(before)) return 'who';
  }
  return null;
}

/**
 * The notes of a reply that can be shown, in its order. Each one answers something
 * that the winner really said, after the first speech: that one the loser had the
 * whole evening to answer.
 */
export function parseAdvice(text: string, p: AdviceParams): Note[] {
  const { notes } = parseObject(text);
  const said = p.lines.filter((l) => l.role_key !== p.loser && l.kind !== 'challenge').slice(1).map((l) => oneLine(l.text));
  return (Array.isArray(notes) ? notes : []).flatMap((one: { quote?: unknown; answer?: unknown } | null): Note[] => {
    const wanted = one?.quote;
    const answer = one?.answer;
    const quote = isText(wanted) ? said.map((line) => findVerbatim(line, oneLine(wanted))).find((q) => q !== null) : null;
    if (!quote || quote.split(' ').length > QUOTE_WORDS || !isText(answer)) return [];
    const note = { quote, answer: oneLine(answer).replace(/^["\u201c]+|["\u201d]+$/g, '') };
    return fits(note, p.winner) ? [note] : [];
  });
}

/** The first note without a flaw, or the first one when each has one. Null without notes. */
export const soundest = (notes: Note[], p: Pick<AdviceParams, 'lines' | 'loser' | 'winner'>): Note | null =>
  notes.find((note) => flaw(note, p) === null) ?? notes[0] ?? null;

/** The sentence the audience hears. It goes on after the quotation, so a full stop at the end of that one is left out. */
export const noteText = ({ quote, answer }: Note, winner: string): string =>
  `When ${winner} ${quote.endsWith('?') ? 'asked' : 'said'}, \u201c${quote.replace(/(?<!\.)\.$/, '')}\u201d, you could have answered: \u201c${answer}\u201d`;
