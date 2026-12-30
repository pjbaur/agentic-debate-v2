import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateConfig } from '@/config/validate.js';
import type { FinalResultRecordedPayload } from '@/events/types.js';
import { textsOf } from '@/format/lastWord.js';
import { PiLlm } from '@/llm/pi.js';
import { runDebate } from '@/protocol/engine.js';
import { fits, flaw, noteText, parseAdvice, soundest, type AdviceParams } from '@/roles/advice.js';
import type { RoomLine } from '@/visibility/contexts.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { ADVICE, FORMAT, NOTE, params, payloadOf, StepLlm, VERDICT } from './_helpers.js';

const PLAIN = { ...FORMAT, id: 'last_word_v2' as const };

describe('the words to the loser of last_word_v2', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());
  const run = async (port: StepLlm) => {
    await runDebate(params(store, port, { format: PLAIN }));
    return payloadOf<FinalResultRecordedPayload & { calls: number }>(store, 'root', 'final_result_recorded');
  };
  const asked = (port: StepLlm) => port.calls.filter((_, i) => port.steps[i] === 'advice');
  const notes = (...all: Array<{ quote: string; answer: string }>) => JSON.stringify({ notes: all });
  const DOOR = 'When Socrates said, \u201cA closes\u201d, you could have answered: \u201cI open the door.\u201d';

  it('are written in one call once the winner is settled, and it counts as a call of the judge', async () => {
    const port = new StepLlm();
    const result = await run(port);
    expect(port.steps.slice(-3)).toEqual(['judge', 'judge', 'advice']);
    expect(result).toMatchObject({ calls: 3, epilogue: { named_winner: 'debater_a', to_the_loser: NOTE } });
    // The judge's model has to finish within the time of a turn, so it thinks briefly.
    expect(asked(port)[0]).toMatchObject({ role: 'judge', reasoning: 'low', system: textsOf(PLAIN).advice!.system });
  });

  it('call the speakers LOSER and WINNER, and give away nothing private', async () => {
    const port = new StepLlm();
    await run(port);
    const { prompt } = asked(port)[0]!;
    expect(prompt).toContain('The side of LOSER is "Let them dream". The side of WINNER is "Tell them".');
    expect(prompt).toContain('WINNER: A asks');
    expect(prompt).toContain('LOSER: B answers');
    expect(prompt).not.toMatch(/Socrates|Nietzsche|PRIVATE|SEALED|FLOOR|CARD/);
  });

  it('are not asked for when nobody won', async () => {
    const port = new StepLlm({ judge: JSON.stringify({ ...VERDICT, two: VERDICT.one, winner: 'nobody' }) });
    expect((await run(port)).epilogue).toMatchObject({ named_winner: null, to_the_loser: null });
    expect(asked(port)).toEqual([]);
  });

  it.each([
    ['cannot be shown', notes({ quote: 'A presses', answer: 'Your man waits.' }, ADVICE.notes[1]!)],
    ['answers words that nobody said', notes({ quote: 'A shouts', answer: 'I wait.' }, ADVICE.notes[1]!)],
    ['has a flaw that a listener hears', notes({ quote: 'A presses', answer: 'She waits for forty years.' }, ADVICE.notes[1]!)],
  ])('are the second note when the first %s', async (_name, advice) => {
    expect(await run(new StepLlm({ advice }))).toMatchObject({ calls: 3, epilogue: { to_the_loser: DOOR } });
  });

  it('are a note with a flaw when there is no other', async () => {
    const { epilogue } = await run(new StepLlm({ advice: notes({ quote: 'A presses', answer: 'She waits.' }) }));
    expect(epilogue!.to_the_loser).toBe('When Socrates said, \u201cA presses\u201d, you could have answered: \u201cShe waits.\u201d');
  });

  it.each([['is not JSON', 'nonsense'], ['holds no note that can be shown', notes({ quote: 'A shouts', answer: 'I wait.' })]])(
    'are asked for once more when the reply %s', async (_name, first) => {
      expect(await run(new StepLlm({ advice: [first, JSON.stringify(ADVICE)] }))).toMatchObject({ calls: 4, epilogue: { to_the_loser: NOTE } });
    });

  it('are left out after two replies of no use, and the verdict stands', async () => {
    expect(await run(new StepLlm({ advice: 'nonsense' }))).toMatchObject({ calls: 4, rfd: { debater_a: VERDICT.one }, epilogue: { to_the_loser: null, named_winner: 'debater_a' } });
  });

  it('fail the debate when the call breaks', async () => {
    await expect(run(new StepLlm({ advice: () => Promise.reject(new Error('no balance')) }))).rejects.toThrow('no balance');
    expect(store.readState('root')).toBe('failed');
  });

  describe('with a model of their own', () => {
    const own = async (port: StepLlm, over = {}) => {
      const config = validateConfig({ max_rounds: 4, turn_timeout_ms: 5_000, model: { judge: 'zai/judge', advice: 'other/writer' } });
      await runDebate(params(store, port, { format: PLAIN, config, ...over }));
      return payloadOf<FinalResultRecordedPayload & { calls: number }>(store, 'root', 'final_result_recorded');
    };
    const writers = (port: StepLlm) => asked(port).map((c) => c.model);
    const refuse = (reply: string) => (req: { model: string }) => { if (req.model === 'other/writer') throw new Error('Your credit balance is too low'); return reply; };

    it('are written by it, and nothing else is', async () => {
      const port = new StepLlm();
      const result = await own(port);
      expect(result).toMatchObject({ calls: 3, epilogue: { to_the_loser: NOTE } });
      expect(result).not.toHaveProperty('advice_model');
      expect(writers(port)).toEqual(['other/writer']);
      expect(port.calls.filter((c) => c.model === 'other/writer')).toHaveLength(1);
      expect(port.calls.find((c) => c.model === 'other/writer')).toMatchObject({ reasoning: 'medium' });
    });

    it.each([
      ['refuses', { advice: refuse(JSON.stringify(ADVICE)) }, 1],
      ['says nothing usable', { advice: ['nonsense', 'nonsense', JSON.stringify(ADVICE)] }, 2],
    ])('are written by the judge\u2019s model when it %s', async (_name, replies, lost) => {
      const port = new StepLlm(replies);
      const result = await own(port);
      expect(result).toMatchObject({ epilogue: { to_the_loser: NOTE }, advice_model: 'zai/judge' });
      if (typeof Object.values(replies)[0] === 'function') expect(result).toMatchObject({ advice_error: 'Your credit balance is too low' });
      else expect(result).not.toHaveProperty('advice_error');
      expect(writers(port)).toEqual([...Array(lost).fill('other/writer'), 'zai/judge']);
      expect(asked(port).map((c) => c.reasoning)).toEqual([...Array(lost).fill('medium'), 'low']);
      expect(store.readState('root')).toBe('completed');
    });

    it('are not started again when the debate is stopped meanwhile', async () => {
      const stop = new AbortController();
      const port = new StepLlm({ advice: () => { stop.abort(); throw new Error('cut off'); } });
      await own(port, { signal: stop.signal });
      expect(writers(port)).not.toContain('zai/judge');
      expect(store.readState('root')).toBe('running');
    });
  });

  it('do not exist in v1', () => {
    expect(textsOf(FORMAT).advice).toBeUndefined();
  });
});

describe('a reply with notes', () => {
  const line = (role_key: 'debater_a' | 'debater_b', text: string, kind = 'turn') => ({ role_key, text, kind, seq: 1, round: 1 });
  const long = 'word '.repeat(25).trim();
  const p = { loser: 'debater_b', winner: 'Ann', lines: [
    line('debater_a', 'He printed it at his own cost.'), line('debater_b', 'He was happy.'), line('debater_a', 'He asks you\nwhy nobody came. Well?'),
    line('debater_a', 'A reader asks this.', 'challenge'), line('debater_a', long),
  ] } as unknown as AdviceParams;
  const read = (...all: unknown[]) => parseAdvice(JSON.stringify({ notes: all }), p);
  const to = (quote: unknown, answer: unknown = 'I stay.') => ({ quote, answer });

  it('keeps what the winner really said, as it was said, and the answer without quotation marks of its own', () => {
    expect(read(to('he asks you why nobody came', '"I ask him in."'), to('He laughed.'), to('Well?')))
      .toEqual([{ quote: 'He asks you why nobody came.', answer: 'I ask him in.' }, { quote: 'Well?', answer: 'I stay.' }]);
  });

  it.each([['the loser', 'He was happy.'], ['a reader', 'A reader asks this.'], ['the opening', 'He printed it at his own cost.'], ['nobody', 'No.'], ['somebody long-winded', long], ['no text', 7]])(
    'drops a note to words of %s', (_name, quote) => { expect(read(to(quote))).toEqual([]); });

  it.each([
    ['no answer', ' '], ['a label', 'I tell WINNER so.'], ['a speech', 'x'.repeat(600)],
    ['more than sixty words', 'word '.repeat(53).trim()], ['a "you" that is not the loser', 'Your man sleeps.'],
  ])('drops a note with %s', (_name, answer) => { expect(read(to('Well?', answer))).toEqual([]); });

  it('may speak of a reader, and is counted with the name and the quotation', () => {
    expect(read(to('Well?', 'I find him one reader.'))).toHaveLength(1);
    expect(fits({ quote: 'Well?', answer: 'word '.repeat(52).trim() }, 'Ann')).toBe(true);
    expect(fits({ quote: 'Well?', answer: 'word '.repeat(52).trim() }, 'Ann Lee')).toBe(false);
  });

  it('is of no use without notes', () => {
    expect(read()).toEqual([]);
    expect(parseAdvice('{"notes":[null,"I stay."]}', p)).toEqual([]);
    expect(parseAdvice('{}', p)).toEqual([]);
  });

  it('is said as a question when the winner asked, and without the full stop of the quotation, because the sentence goes on', () => {
    expect(noteText({ quote: 'Well?', answer: 'I stay.' }, 'Ann')).toBe('When Ann asked, \u201cWell?\u201d, you could have answered: \u201cI stay.\u201d');
    expect(noteText({ quote: 'He sleeps.', answer: 'He pays.' }, 'Ann')).toBe('When Ann said, \u201cHe sleeps\u201d, you could have answered: \u201cHe pays.\u201d');
  });
});

describe('a flaw that a listener hears at once', () => {
  const lines = [
    { role_key: 'debater_a', text: 'She has cooked for him for thirty years. Your brother is warm.', kind: 'turn' },
    { role_key: 'debater_b', text: 'My old wife sleeps well.', kind: 'turn' },
    { role_key: 'debater_b', text: 'You said "sleeps" Your aunt waits all day. Do you come?', kind: 'challenge' },
  ] as unknown as RoomLine[];
  const of = (quote: string, answer: string) => flaw({ quote, answer }, { lines, loser: 'debater_b', winner: 'Ann Lee' });

  it.each([
    ['My mother waits.', 'I have come for twenty years.'], ['My mother waits.', 'Forty long winters taught me that.'], ['My mother waits.', 'In 15 years she never asked.'],
  ])('is a span of years that nobody mentioned: %j, %j', (quote, answer) => { expect(of(quote, answer)).toBe('years'); });

  it.each([
    ['I put the phone down.', 'My son carries the plates.'], ['I put the phone down.', 'I ask my own children.'], ['My mother waits.', 'My mother never waits.'],
  ])('is a relative of the loser whom nobody mentioned: %j, %j', (quote, answer) => { expect(of(quote, answer)).toBe('kin'); });

  it.each([
    ['I put the phone down and sleep.', 'He sleeps, and I do not.'], ['I put the phone down and sleep.', 'I ask her at breakfast.'], ['My mother waits.', 'I tell him so.'],
  ])('is a "he" or "she" with nobody before it: %j, %j', (quote, answer) => { expect(of(quote, answer)).toBe('who'); });

  it.each([
    ['My mother waits.', 'She waits thirty years, and I come at forty.'], ['My mother waits.', 'I bring her fish for three days.'],
    ['He opens another bottle.', 'I ask him for his glass.'], ['I put the phone down and sleep.', 'My wife sleeps too, and I ask her at breakfast.'],
    ['The guest stays.', 'I ask him for his glass.'], ['I put the phone down.', 'I sleep.'],
    ['I put the phone down.', "Ann's village was new on her first summer there."], ['I put the phone down.', 'I met Callias, and he danced.'],
    ['I put the phone down.', 'My brother walks home in my cloak.'], ['I put the phone down.', 'My aunt hears my voice.'], ['I put the phone down.', 'The son of my neighbour sleeps.'],
  ])('is not in %j, %j', (quote, answer) => { expect(of(quote, answer)).toBeNull(); });
});

describe('the note that is shown', () => {
  const p = { lines: [] as RoomLine[], loser: 'debater_b' as const, winner: 'Ann' };
  const note = (answer: string) => ({ quote: 'My mother waits.', answer });

  it('is the first one without a flaw, or the first one when each has one', () => {
    expect(soundest([note('I tell him so.'), note('I go.'), note('I stay.')], p)).toEqual(note('I go.'));
    expect(soundest([note('I tell him so.'), note('He waits.')], p)).toEqual(note('I tell him so.'));
    expect(soundest([], p)).toBeNull();
  });
});

describe('PiLlm', () => {
  it('passes the wish to think on, and nothing when there is none', async () => {
    const seen: object[] = [];
    const reply = { content: [{ type: 'text', text: 'ok' }], stopReason: 'stop', usage: { input: 1, output: 1, cost: { total: 0 } } };
    const llm = new PiLlm({ completeFn: (async (_m: unknown, _c: unknown, o: object) => { seen.push(o); return reply; }) as never, streamFn: (() => {}) as never, modelResolver: (() => ({})) as never });
    const req = { role: 'judge' as const, model: 'zai/m', system: '', prompt: '' };
    await llm.complete(req);
    await llm.complete({ ...req, reasoning: 'low' });
    expect(seen[0]).not.toHaveProperty('reasoning');
    expect(seen[1]).toMatchObject({ reasoning: 'low' });
  });
});
