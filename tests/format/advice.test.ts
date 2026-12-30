import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { validateConfig } from '@/config/validate.js';
import type { FinalResultRecordedPayload } from '@/events/types.js';
import { textsOf } from '@/format/lastWord.js';
import { PiLlm } from '@/llm/pi.js';
import { runDebate } from '@/protocol/engine.js';
import { joinDrafts, noteText, parseChoice, parseDraft, type AdviceParams } from '@/roles/advice.js';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { CHOICE, DRAFT, FORMAT, NOTE, params, payloadOf, StepLlm, VERDICT } from './_helpers.js';

const PLAIN = { ...FORMAT, id: 'last_word_v2' as const };
const STEPS = ['draft', 'choose', 'pick'];

describe('the words to the loser of last_word_v2', () => {
  let store: SqliteStore;
  beforeEach(() => { store = openStore(':memory:'); });
  afterEach(() => store.close());
  const run = async (port: StepLlm) => {
    await runDebate(params(store, port, { format: PLAIN }));
    return payloadOf<FinalResultRecordedPayload & { calls: number }>(store, 'root', 'final_result_recorded');
  };
  const asked = (port: StepLlm) => port.calls.filter((_, i) => STEPS.includes(port.steps[i]!));

  it('are written once the winner is settled, and count as calls of the judge', async () => {
    const port = new StepLlm();
    const result = await run(port);
    expect(port.steps.slice(-7)).toEqual(['judge', 'judge', 'draft', 'draft', 'choose', 'choose', 'pick']);
    expect(result).toMatchObject({ calls: 7, epilogue: { named_winner: 'debater_a', to_the_loser: NOTE } });
  });

  it('call the speakers LOSER and WINNER, and give away nothing private', async () => {
    const port = new StepLlm();
    await run(port);
    for (const { prompt } of asked(port)) {
      expect(prompt).toContain('The side of LOSER is "Let them dream". The side of WINNER is "Tell them".');
      expect(prompt).toContain('WINNER: A asks');
      expect(prompt).toContain('LOSER: B answers');
      expect(prompt).not.toMatch(/Socrates|Nietzsche|PRIVATE|SEALED|FLOOR|CARD/);
    }
  });

  it('are not asked for when nobody won', async () => {
    const port = new StepLlm({ judge: JSON.stringify({ ...VERDICT, two: VERDICT.one, winner: 'nobody' }) });
    expect((await run(port)).epilogue).toMatchObject({ named_winner: null, to_the_loser: null });
    expect(asked(port)).toEqual([]);
  });

  it('are the note that was picked', async () => {
    const choices = [JSON.stringify(CHOICE), JSON.stringify({ best: '2a', answer: 'I open the door.' })];
    const { epilogue } = await run(new StepLlm({ choose: choices, pick: JSON.stringify({ better: 'Y' }) }));
    expect(epilogue!.to_the_loser).toBe('When Socrates said, \u201cA closes\u201d, you could have answered: \u201cI open the door.\u201d');
  });

  it.each([
    ['one draft', { draft: ['nonsense', JSON.stringify(DRAFT)] }, 7],
    ['one choice', { choose: ['nonsense', JSON.stringify(CHOICE)] }, 6],
    ['no pick', { pick: 'nonsense' }, 7],
  ])('do with %s', async (_name, replies, calls) => {
    expect(await run(new StepLlm(replies))).toMatchObject({ calls, epilogue: { to_the_loser: NOTE } });
  });

  it.each([['no draft', { draft: 'nonsense' }, 4], ['no choice', { choose: 'nonsense' }, 6]])(
    'are left out with %s, and the verdict stands', async (_name, replies, calls) => {
      expect(await run(new StepLlm(replies))).toMatchObject({ calls, rfd: { debater_a: VERDICT.one }, epilogue: { to_the_loser: null, named_winner: 'debater_a' } });
    });

  it.each(['draft', 'choose'])('cut off the other %s when one breaks, before the failure is stored', async (step) => {
    let stateThen: string | null = null;
    const port: StepLlm = new StepLlm({ [step]: (_req, n) => {
      if (n === 0) return Promise.reject(new Error('no balance'));
      const signal = port.signals.at(-1)!;
      return new Promise((_, reject) => signal.addEventListener('abort', () => { stateThen = store.readState('root'); reject(new Error('cut off')); }));
    } });
    await expect(run(port)).rejects.toThrow('no balance');
    expect(stateThen).toBe('running');
    expect(port.steps.slice(-2)).toEqual([step, step]);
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
      expect(result).toMatchObject({ calls: 7, epilogue: { to_the_loser: NOTE } });
      expect(result).not.toHaveProperty('advice_model');
      expect(writers(port)).toEqual(Array(5).fill('other/writer'));
      expect(port.calls.filter((c) => c.model === 'other/writer')).toHaveLength(5);
    });

    it.each([
      ['refuses at once', { draft: refuse(JSON.stringify(DRAFT)) }, 2],
      ['refuses halfway', { choose: refuse(JSON.stringify(CHOICE)) }, 4],
      ['says nothing usable', { draft: ['nonsense', 'nonsense', JSON.stringify(DRAFT)] }, 2],
    ])('are written by the judge\u2019s model when it %s', async (_name, replies, lost) => {
      const port = new StepLlm(replies);
      const result = await own(port);
      expect(result).toMatchObject({ epilogue: { to_the_loser: NOTE }, advice_model: 'zai/judge' });
      if (typeof Object.values(replies)[0] === 'function') expect(result).toMatchObject({ advice_error: 'Your credit balance is too low' });
      else expect(result).not.toHaveProperty('advice_error');
      expect(writers(port).slice(lost)).toEqual(Array(5).fill('zai/judge'));
      expect(store.readState('root')).toBe('completed');
    });

    it('are not started again when the debate is stopped meanwhile', async () => {
      const stop = new AbortController();
      const port = new StepLlm({ draft: () => { stop.abort(); throw new Error('cut off'); } });
      await own(port, { signal: stop.signal });
      expect(writers(port)).not.toContain('zai/judge');
      expect(store.readState('root')).toBe('running');
    });
  });

  it('do not exist in v1', () => {
    expect(textsOf(FORMAT).advice).toBeUndefined();
  });
});

describe('a draft', () => {
  const line = (role_key: 'debater_a' | 'debater_b', text: string, kind = 'turn') => ({ role_key, text, kind, seq: 1, round: 1 });
  const long = 'word '.repeat(25).trim();
  const p = { loser: 'debater_b', lines: [
    line('debater_a', 'He printed it at his own cost.'), line('debater_b', 'He was happy.'), line('debater_a', 'He asks you\nwhy nobody came. Well?'),
    line('debater_a', 'A reader asks this.', 'challenge'), line('debater_a', long),
  ] } as unknown as AdviceParams;
  const read = (...quotes: unknown[]) => parseDraft(JSON.stringify({ act: 'a', used_up: ['u'], blows: quotes.map((quote) => ({ quote, answers: ['yes'] })) }), p);

  it('keeps only what the winner really said, as it was said', () => {
    expect(read('he asks you why nobody came', 'He laughed.')?.blows).toEqual([{ quote: 'He asks you why nobody came.', answers: ['yes'] }]);
  });

  it.each([['the loser', 'He was happy.'], ['a reader', 'A reader asks this.'], ['the opening', 'He printed it at his own cost.'], ['nobody', 'No.'], ['somebody long-winded', long], ['no text', 7]])(
    'is of no use with only words of %s', (_name, quote) => { expect(read(quote)).toBeNull(); });

  it('is of no use without answers or blows', () => {
    expect(parseDraft('{"blows":[{"quote":"Well?","answers":[]}, null]}', p)).toBeNull();
    expect(parseDraft('{}', p)).toBeNull();
  });

  it('joins another one', () => {
    const one = { act: '', usedUp: ['u'], blows: [{ quote: 'Q', answers: ['1'] }] };
    expect(joinDrafts([one, { act: 'a', usedUp: ['u', 'v'], blows: [{ quote: 'R', answers: ['2'] }, { quote: 'Q', answers: ['3'] }] }]))
      .toEqual({ act: 'a', usedUp: ['u', 'v'], blows: [{ quote: 'Q', answers: ['1', '3'] }, { quote: 'R', answers: ['2'] }] });
  });
});

describe('a choice', () => {
  const draft = { act: 'a', usedUp: [], blows: [{ quote: 'Well?', answers: ['1'] }] };
  const read = (best: unknown, answer: unknown) => parseChoice(JSON.stringify({ best, answer }), draft);

  it('is said without quotation marks of its own, and a question is asked', () => {
    const note = read('1a', '"I stay."')!;
    expect(note).toEqual({ quote: 'Well?', answer: 'I stay.' });
    expect(noteText(note, 'Ann')).toBe('When Ann asked, \u201cWell?\u201d, you could have answered: \u201cI stay.\u201d');
  });

  it('is said without the full stop of the quotation, because the sentence goes on', () => {
    expect(noteText({ quote: 'He sleeps.', answer: 'He pays.' }, 'Ann')).toBe('When Ann said, \u201cHe sleeps\u201d, you could have answered: \u201cHe pays.\u201d');
  });

  it.each([['an unknown blow', '2a', 'I stay.'], ['no blow', null, 'I stay.'], ['no answer', '1a', ' '], ['a label', '1a', 'I tell WINNER so.'], ['a speech', '1a', 'x'.repeat(500)]])(
    'cannot be shown with %s', (_name, best, answer) => { expect(read(best, answer)).toBeNull(); });

  it('may speak of a reader', () => { expect(read('1a', 'I find him one reader.')).not.toBeNull(); });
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
