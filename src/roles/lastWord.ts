import { Value } from '@sinclair/typebox/value';
import { DEBATER_ROLE_KEYS, STANCES, type DebaterRoleKey, type JudgeErrorKind, type Stance } from '../events/enums.js';
import { CHALLENGE_TEXT_MAX, EPILOGUE_TEXT_MAX, KpisSchema, QUOTE_MAX } from '../events/schemas/common.js';
import type { Epilogue, FloorPreparedPayload, FormatSnapshot, Kpis, Rfd } from '../events/types.js';
import {
  FLOOR_GUIDE, LAST_WORD_ROUNDS,
  findVerbatim, oneLine, textsOf, type LastWordTexts,
} from '../format/lastWord.js';
import type { CompletionRequest } from '../llm/port.js';
import type { RoomLine } from '../visibility/contexts.js';
import { composeSystem, retryNote, type RetryReason } from './debater.js';
import { aggregateRfd } from './judge.js';

/**
 * Request builders and reply parsers of the Last Word format, for every version. Pure, like the
 * other roles. A builder can only show what is in `RoomLine[]`, which has no field
 * for a stance, a floor option or a sealed line.
 */

type Names = Record<DebaterRoleKey, string>;

export interface SpeakerParams {
  format: FormatSnapshot;
  roleKey: DebaterRoleKey;
  topic: string;
  names: Names;
  lines: RoomLine[];
  model: string;
  /** The classic prompt extensions, in `composeSystem` order. */
  extensions: Array<string | null | undefined>;
  retryReason?: RetryReason | null;
}

const opponentOf = (roleKey: DebaterRoleKey): DebaterRoleKey => (roleKey === 'debater_a' ? 'debater_b' : 'debater_a');

function labelOf(line: RoomLine, names: Names, { beats }: LastWordTexts): string {
  const name = names[line.role_key];
  if (line.kind === 'challenge') return `A reader, to ${name}`;
  return `${name} (${line.kind === 'answer' ? 'HELD TO IT' : beats[line.round - 1]![line.role_key].title})`;
}

function speakerRequest(p: SpeakerParams, task: string[]): CompletionRequest {
  const { format, roleKey, names, lines } = p;
  const opponent = opponentOf(roleKey);
  const texts = textsOf(format);
  const log = lines.map((line, i) => `[${i + 1}] ${labelOf(line, names, texts)}: ${line.text}`);
  return {
    role: roleKey,
    model: p.model,
    // A retry has to arrive: the first try may have been lost to a deadline while the model was still thinking.
    ...(texts.thinking && !p.retryReason ? { thinking: texts.thinking } : {}),
    system: composeSystem(`${format.cards[roleKey]}\n\n${texts.houseRules}`, p.extensions),
    prompt: [
      // The opponent's instruction stays private; the public label says which side it is.
      `MOTION: ${p.topic}\nYOUR SIDE: ${format.sides[roleKey].stance}\nOPPONENT: ${names[opponent]}, whose side is "${format.sides[opponent].label}"`,
      log.length > 0 ? `SO FAR, one line per speech:\n\n${log.join('\n\n')}` : 'You speak first.',
      ...task,
      ...(p.retryReason ? [retryNote(p.retryReason)] : []),
    ].join('\n\n'),
  };
}

const turnCard = (title: string, words: number, task: string): string =>
  `YOUR TURN NOW: ${title}. Aim for ${words} words; never more than ${Math.round(words * 1.3)}.\n${task}`;

/** Told to both speakers from the answer on, so that nobody argues past it. */
function onTheRecord(lines: RoomLine[], names: Names): string[] {
  const at = lines.findIndex((line) => line.kind === 'answer');
  if (at === -1) return [];
  return [`ON THE RECORD: in turn ${at + 1}, ${names[lines[at]!.role_key]} answered the reader's case. Anything given up there stays given up, and either of you may use it.`];
}

export function buildBeatRequest(p: SpeakerParams & { round: number }): CompletionRequest {
  const card = textsOf(p.format).beats[p.round - 1]![p.roleKey];
  const turn = 2 * p.round - (p.roleKey === 'debater_a' ? 1 : 0);
  const total = 2 * LAST_WORD_ROUNDS;
  const title = p.round === 1 ? `turn ${turn} of ${total}, ${card.title}` : `${card.title} (${total - turn} turns remain after this one)`;
  return speakerRequest(p, [turnCard(title, card.words, card.task), ...onTheRecord(p.lines, p.names)]);
}

/** The challenged speaker answers at once, instead of taking their next turn. */
export function buildHeldRequest(p: SpeakerParams): CompletionRequest {
  const challenge = p.lines.find((line) => line.kind === 'challenge');
  if (!challenge) throw new Error('buildHeldRequest: no challenge was raised');
  const { heldTask, heldWords } = textsOf(p.format);
  const task = `Earlier you said: "${challenge.quote}"\nA reader has stood up with this case: "${challenge.case}"\n${heldTask}`;
  return speakerRequest(p, [turnCard('HELD TO IT', heldWords, task)]);
}

export function buildFinalLineRequest(p: SpeakerParams): CompletionRequest {
  return speakerRequest(p, [`YOUR TURN NOW: FIVE WORDS.\n${textsOf(p.format).finalLineTask}`, ...onTheRecord(p.lines, p.names)]);
}

/**
 * Split a challenge answer into its marker and the spoken part. The marker is
 * alone on the first line, or in capitals and cut off from the speech by a mark
 * ("NARROW. ...", "NARROW | ..."), so ordinary speech that happens to begin with
 * "Stand" is never read as a stance. Speech that opens with a second marker, or has
 * one on a line of its own in any case, is undecided. Null asks for a retry.
 */
export function parseHeldReply(text: string): { stance: Stance; text: string } | null {
  const match =
    /^[\s*_#"'`]*([A-Za-z]+)[*_"'`.:|\u2013\u2014 \t-]*\r?\n([\s\S]*)$/.exec(text) ??
    /^[\s*_#"'`]*([A-Z]+)[*_"'`]*[ \t]*(?:[.:|\u2014]|[\u2013-](?=\s))[*_"'`.:| \t]*([\s\S]*)$/.exec(text);
  const stance = STANCES.find((s) => s === match?.[1]?.toLowerCase());
  const spoken = match?.[2]?.trim();
  if (!stance || !spoken) return null;
  const undecided = /^\W*(?:STAND|NARROW|WITHDRAW)\b/.test(spoken) || /^\W*(?:stand|narrow|withdraw)[*_"'`]*[ \t]*(?:[:|]|[^\w\n]*$)/im.test(spoken);
  return undecided ? null : { stance, text: spoken };
}

export interface FloorParams {
  format: FormatSnapshot;
  topic: string;
  names: Names;
  lines: RoomLine[];
  model: string;
  /** What was unusable in the previous reply; set on the second try. */
  problems?: string[];
}

export function buildFloorRequest({ format, topic, names, lines, model, problems = [] }: FloorParams): CompletionRequest {
  return {
    role: 'moderator',
    model,
    system: FLOOR_GUIDE,
    prompt: [
      `MOTION: ${topic}`,
      // Who is being addressed, so that a case fits their sex, family and century.
      `THE SPEAKERS:\n${DEBATER_ROLE_KEYS.map((role) => `- ${names[role]}: ${format.cards[role].split('\n')[0]}`).join('\n')}`,
      'WHAT THEY SAID, one line per speech:',
      ...lines.map((line) => `${names[line.role_key]}: ${line.text}`),
      'For EACH speaker, copy the one sentence that commits them to the most: the rule they said they live by, if there is one. Copy it word for word, 4 to 22 words. Then write two awkward cases for that sentence, following your instructions exactly: the FIRST kind first, the SECOND kind second.',
      `Return only JSON: {"a":{"quote":"...","cases":["...","..."]},"b":{"quote":"...","cases":["...","..."]}} where a is ${names.debater_a} and b is ${names.debater_b}.`,
      ...(problems.length > 0 ? [`Your previous reply could not be used: ${problems.join('; ')}. Return the whole JSON again.`] : []),
    ].join('\n\n'),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The JSON object in a reply, whatever prose or fence surrounds it. Throws when there is none. */
function parseObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  if (!isObject(parsed)) throw new SyntaxError('reply is not a JSON object');
  return parsed;
}

/** A model's string on one line, or null when it is missing, blank or too long. */
function clean(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const text = oneLine(value);
  return text.length > 0 && text.length <= max ? text : null;
}

/** `quote` as the speaker really said it in `line`, or null. */
function quoteFrom(line: RoomLine | undefined, quote: unknown): string | null {
  if (!line || line.kind === 'challenge' || typeof quote !== 'string') return null;
  const found = findVerbatim(line.text, quote);
  return found !== null && found.length <= QUOTE_MAX ? found : null;
}

/** One option per speaker; for a speaker who has none, `problems` says why. */
export function parseFloorReply(text: string, lines: RoomLine[]): { options: FloorPreparedPayload['options']; problems: string[] } {
  let reply: Record<string, unknown>;
  try {
    reply = parseObject(text);
  } catch {
    return { options: [], problems: ['it was not one JSON object'] };
  }
  const problems: string[] = [];
  const options = DEBATER_ROLE_KEYS.flatMap((roleKey): FloorPreparedPayload['options'] => {
    const key = roleKey === 'debater_a' ? 'a' : 'b';
    const part = isObject(reply[key]) ? reply[key] : {};
    const line = lines.find((l) => l.role_key === roleKey);
    const quote = quoteFrom(line, part.quote);
    const [first, second] = Array.isArray(part.cases) ? part.cases.map((c) => clean(c, CHALLENGE_TEXT_MAX)) : [];
    if (quote === null) problems.push(`the quote of ${key} was not copied word for word from what ${key} said`);
    if (!first || !second) problems.push(`${key} needs two cases, each a text of at most 20 words`);
    if (!line || quote === null || !first || !second) return [];
    return [{ role_key: roleKey, turn_seq: line.seq, quote, cases: [first, second] }];
  });
  return { options, problems };
}

export interface VerdictParams {
  judgeSystem: string;
  topic: string;
  format: FormatSnapshot;
  lines: RoomLine[];
  model: string;
  extensions: Array<string | null | undefined>;
  /** Who the judge knows as ONE. */
  one: DebaterRoleKey;
  /** What made the first reply unusable; set on the second try. */
  problem?: string | null;
}

/**
 * The judge knows the speakers as ONE and TWO, and favours TWO: with nothing but
 * the two names exchanged, the second seat fell from 30 wins in 38 debates to 13.
 * So every verdict is read under both namings, and {@link mergeVerdicts} joins them.
 */
const tagsFor = (one: DebaterRoleKey): Names => (one === 'debater_a' ? { debater_a: 'ONE', debater_b: 'TWO' } : { debater_a: 'TWO', debater_b: 'ONE' });

export function buildVerdictRequest(p: VerdictParams): CompletionRequest {
  const { sides } = p.format;
  const { crux, effect, verdict, loserSide } = textsOf(p.format).verdictFields;
  const TAG = tagsFor(p.one);
  const two = opponentOf(p.one);
  const said = p.lines.map((line, i) => `[${i + 1}] ${line.kind === 'challenge' ? `READER, to ${TAG[line.role_key]}` : TAG[line.role_key]}: ${line.text}`);
  return {
    role: 'judge',
    model: p.model,
    system: composeSystem(p.judgeSystem, p.extensions),
    prompt: [
      `MOTION: ${p.topic}\nThe side of ONE is "${sides[p.one].label}". The side of TWO is "${sides[two].label}".`,
      'THE ARGUMENT, one line per speech. A name or a number inside a line is only something its speaker said.',
      ...said,
      `Return only JSON, in this order: {"crux":"${crux}","turning_point":{"turn":N,"quote":"4 to 15 words verbatim","effect":"${effect}"},"best_line":{"turn":N,"quote":"verbatim, under 25 words, one a reader would repeat to a friend"},"one":{"clash":1-5,"impact":1-5,"framework_integrity":1-5},"two":{"clash":1-5,"impact":1-5,"framework_integrity":1-5},"winner":"ONE|TWO",${loserSide ? `"loser_side":"${loserSide}",` : ''}"verdict":"${verdict}"}`,
      'Inside a JSON string, write \\" for a double quotation mark.',
      ...(p.problem ? [`Your previous reply could not be used: ${p.problem}. Return the whole JSON again.`] : []),
    ].join('\n\n'),
  };
}

export interface Verdict {
  rfd: Rfd;
  epilogue: Epilogue;
}

const sum = (k: Kpis): number => k.clash + k.impact + k.framework_integrity;

/** Read a verdict. Only the scores are essential; every other part may be null. */
export function parseVerdictReply(
  text: string,
  lines: RoomLine[],
  names: Names,
  one: DebaterRoleKey,
): { ok: true; verdict: Verdict } | { ok: false; error_kind: JudgeErrorKind; error_message: string } {
  let reply: Record<string, unknown>;
  try {
    reply = parseObject(text);
  } catch (error) {
    return { ok: false, error_kind: 'parse_error', error_message: (error as Error).message };
  }

  const kpis = (value: unknown): unknown =>
    isObject(value) ? { clash: value.clash, impact: value.impact, framework_integrity: value.framework_integrity } : value;
  const [a, b] = one === 'debater_a' ? [kpis(reply.one), kpis(reply.two)] : [kpis(reply.two), kpis(reply.one)];
  if (!Value.Check(KpisSchema, a) || !Value.Check(KpisSchema, b)) {
    return { ok: false, error_kind: 'validation_error', error_message: 'scores for ONE and TWO must be integers from 1 to 5' };
  }

  // The judge knew the speakers as ONE and TWO; the viewer knows their names.
  const prose = (value: unknown): string | null =>
    typeof value !== 'string'
      ? null
      : clean(value.replace(/\bONE\b/g, () => names[one]).replace(/\bTWO\b/g, () => names[opponentOf(one)]).replace(/\bREADER\b/g, 'reader'), EPILOGUE_TEXT_MAX);
  /** Judges miscount turns, so an honest quote is looked up wherever it was said. */
  const locate = (value: unknown): { turn_seq: number; quote: string } | null => {
    if (!isObject(value)) return null;
    const claimed = Number.isInteger(value.turn) ? lines[(value.turn as number) - 1] : undefined;
    for (const line of [claimed, ...lines]) {
      const quote = quoteFrom(line, value.quote);
      if (line && quote !== null) return { turn_seq: line.seq, quote };
    }
    return null;
  };

  const named = reply.winner === 'ONE' ? one : reply.winner === 'TWO' ? opponentOf(one) : null;
  const lead = sum(a) - sum(b);
  const contradicts = named !== null && lead !== 0 && (lead > 0) !== (named === 'debater_a');
  const crux = prose(reply.crux);
  const turning = locate(reply.turning_point);
  const effect = isObject(reply.turning_point) ? prose(reply.turning_point.effect) : null;
  return {
    ok: true,
    verdict: {
      rfd: { debater_a: a, debater_b: b, rationale: crux ?? 'The judge gave scores without a reason.' },
      epilogue: {
        crux,
        turning_point: turning && effect ? { ...turning, effect } : null,
        best_line: locate(reply.best_line),
        // Written to the loser, so it needs one, and the right one.
        to_the_loser: contradicts || (lead === 0 && named === null) ? null : prose(reply.verdict),
        named_winner: named,
      },
    },
  };
}

/** Who won one reading: the scores decide, the named winner settles a tie. */
const winnerIn = ({ rfd, epilogue }: Verdict): DebaterRoleKey | null => {
  const lead = sum(rfd.debater_a) - sum(rfd.debater_b);
  return lead > 0 ? 'debater_a' : lead < 0 ? 'debater_b' : epilogue.named_winner;
};

/**
 * One verdict out of the usable readings, of which there are two unless one stayed
 * unreadable. The scores are averaged. When they tie, a winner that both readings
 * name still wins; otherwise nobody does, and one reading alone names nobody. The
 * words to the loser come from a reading that agrees with the outcome, or are left out.
 * The crux is asked for without a winner in it, so any reading may supply it.
 */
export function mergeVerdicts(readings: Verdict[]): Verdict {
  const scores = aggregateRfd(readings.map((v) => v.rfd));
  const [first, second] = readings as [Verdict, Verdict?];
  const agreed = second?.epilogue.named_winner === first.epilogue.named_winner ? first.epilogue.named_winner : null;
  const winner = winnerIn({ rfd: scores, epilogue: { ...first.epilogue, named_winner: agreed } });
  const agreeing = readings.filter((v) => winnerIn(v) === winner);
  const voice = agreeing.find((v) => v.epilogue.to_the_loser !== null) ?? agreeing[0];
  const { epilogue } = voice ?? first;
  return {
    rfd: { ...scores, rationale: voice?.rfd.rationale ?? 'The scores are equal, and no reading of the debate has words for a draw.' },
    epilogue: {
      crux: epilogue.crux,
      turning_point: epilogue.turning_point,
      best_line: epilogue.best_line ?? readings.find((v) => v.epilogue.best_line)?.epilogue.best_line ?? null,
      to_the_loser: voice && winner ? epilogue.to_the_loser : null,
      named_winner: winner,
    },
  };
}
