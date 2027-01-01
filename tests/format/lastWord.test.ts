import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FormatSnapshot } from '@/events/types.js';
import { BEATS, countWords, findVerbatim, FLOOR_GUIDE, HOUSE_RULES, oneLine, textsOf, wordCap } from '@/format/lastWord.js';
import { loadCard } from '@/personas/loader.js';
import { buildBeatRequest, buildFinalLineRequest, buildFloorRequest, buildHeldRequest, parseHeldReply } from '@/roles/lastWord.js';
import { FORMAT } from './_helpers.js';

const PERSONAS = fileURLToPath(new URL('../../personas', import.meta.url));

describe('last_word_v1 helpers', () => {
  it('has a card for every persona', () => {
    const slugs = readdirSync(PERSONAS).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3));
    expect(slugs.length).toBeGreaterThan(3);
    for (const slug of slugs) expect(loadCard(slug)).toContain('HOW YOU WIN');
    expect(() => loadCard('nobody')).toThrow(/card not found/);
  });

  it('asks both openings for a rule and gives four rounds of beats', () => {
    expect(BEATS).toHaveLength(4);
    for (const card of Object.values(BEATS[0]!)) expect(card.task).toContain('You will be held to it.');
    expect(FLOOR_GUIDE).toContain('at most 20 words');
    expect(HOUSE_RULES).not.toMatch(/STAND|NARROW|WITHDRAW/);
    expect([wordCap(60), wordCap(35)]).toEqual([90, 53]);
  });

  it('lets the speakers of v2 and v3 think before they speak, and nobody in v1', () => {
    const ask = (id: FormatSnapshot['id']) => {
      const base = { format: { ...FORMAT, id }, topic: 't', names: { debater_a: 'A', debater_b: 'B' }, model: 'm' };
      const speaker = { ...base, roleKey: 'debater_a' as const, extensions: [] };
      const lines = [{ kind: 'challenge' as const, seq: 1, role_key: 'debater_a' as const, quote: 'q', case: 'c', text: 'x' }];
      return [
        buildBeatRequest({ ...speaker, lines: [], round: 1 }), buildHeldRequest({ ...speaker, lines }), buildFinalLineRequest({ ...speaker, lines: [] }),
        buildFloorRequest({ ...base, lines: [] }),
      ].map((request) => request.reasoning);
    };
    for (const id of ['last_word_v2', 'last_word_v3'] as const) expect(ask(id)).toEqual(['high', 'high', 'high', undefined]);
    expect(ask('last_word_v1')).toEqual([undefined, undefined, undefined, undefined]);
  });

  it('has a questioned speaker of v3 decide first and look at the sentence second, without a push or a word about the bet', () => {
    // Speakers who think find a reading that saves the sentence: 29 of 36 stood by it, in four dilemmas everybody did.
    const { heldTask } = textsOf({ id: 'last_word_v3' });
    expect(heldTask).not.toContain('the honest choice');
    const [decide, compare, stances] = ['decide what you would really do', 'word for word', '- STAND:'].map((s) => heldTask.indexOf(s));
    expect(decide).toBeGreaterThan(-1);
    expect(compare).toBeGreaterThan(decide!);
    expect(stances).toBeGreaterThan(compare!);
    expect(heldTask).toMatch(/- NARROW:.*what you really meant/);
    expect(heldTask).not.toMatch(/\b(bets?|audience|guess|half|often|usually|sometimes)\b/i);
    expect(heldTask).toContain('you still hold your side of the motion');
  });

  it('changes nothing else in v3, and keeps v2 as its published recordings ran', () => {
    const { heldTask: old, ...v2 } = textsOf({ id: 'last_word_v2' });
    const { heldTask, ...v3 } = textsOf({ id: 'last_word_v3' });
    expect(v3).toEqual(v2);
    expect(heldTask).not.toBe(old);
    // The texts at 44dba51. Never change this: a new text needs a new version.
    expect(createHash('sha256').update(JSON.stringify(textsOf({ id: 'last_word_v2' }))).digest('hex')).toBe('b7ebb558aaab4f140fd7e7fc7065505a073b3b3ca7ed20cccc27142f7e1c5c7d');
  });

  it('answers a retry without thinking, so that two slow calls in a row cannot end a debate', () => {
    // Seen live: reasoning ran past the limiter's deadline twice, and the debate was aborted in its second speech.
    const speaker = { format: { ...FORMAT, id: 'last_word_v2' as const }, topic: 't', names: { debater_a: 'A', debater_b: 'B' }, model: 'm', roleKey: 'debater_a' as const, extensions: [], lines: [] };
    const retryReason = { kind: 'too_slow' as const, timeoutMs: 1 };
    expect(buildBeatRequest({ ...speaker, round: 1, retryReason })).not.toHaveProperty('reasoning');
    expect(buildFinalLineRequest({ ...speaker, retryReason })).not.toHaveProperty('reasoning');
  });

  it('finds a quote whatever its quotation marks, and returns the original', () => {
    const text = 'He said “don’t” — twice.';
    expect(findVerbatim(text, `"don't"`)).toBe('“don’t”');
    expect(findVerbatim(text, ' twice. ')).toBe('twice.');
    expect(findVerbatim(text, 'He says')).toBeNull();
    expect(findVerbatim(text, '')).toBeNull();
    expect(findVerbatim(text, '...')).toBeNull();
  });

  it('finds a sentence copied from the middle of another, but never different words', () => {
    // Seen live: the capital cost a speaker their only question.
    const text = 'Here is my rule: if you suspect, always look\u2014even when\n\nit hurts, my friend.';
    expect(findVerbatim(text, 'If you suspect, always look \u2013 even when it hurts.')).toBe('if you suspect, always look\u2014even when\n\nit hurts');
    expect(findVerbatim(text, 'If you suspect always look')).toBeNull();
    expect(findVerbatim(text, 'always look even')).toBeNull();
    expect(findVerbatim(text, 'my fri')).toBeNull();
    expect(findVerbatim('Is it (a+b)? Yes.', 'is it (a+b)?')).toBe('Is it (a+b)?');
  });

  it('counts words, not dashes, and flattens whitespace', () => {
    expect(countWords('You yawned — he\nresigned, naïvely.')).toBe(5);
    expect(countWords(' ')).toBe(0);
    expect(oneLine(' a\n\n b\t c\u0085d\u2028e\u001ef ')).toBe('a b c d e f');
  });

  it.each([
    ['STAND\nYes.', 'stand', 'Yes.'],
    ['**NARROW**\r\n\r\nOnly so far.\nNo further.', 'narrow', 'Only so far.\nNo further.'],
    ['\n"Withdraw."\nI was wrong.', 'withdraw', 'I was wrong.'],
    ['NARROW. I would stop him.', 'narrow', 'I would stop him.'],
    ['NARROW | I would stop him.', 'narrow', 'I would stop him.'],
    ['NARROW |\nI would stop him.', 'narrow', 'I would stop him.'],
    ['NARROW.\n\nI would stop him.', 'narrow', 'I would stop him.'],
    ['**STAND.** Yes.', 'stand', 'Yes.'],
    ['**STAND** | Yes.', 'stand', 'Yes.'],
    ['WITHDRAW: I was wrong.', 'withdraw', 'I was wrong.'],
    ['STAND — yes.', 'stand', 'yes.'],
    ['STAND\nStand by a promise, always.\nWithdraw it and nobody trusts you.', 'stand', 'Stand by a promise, always.\nWithdraw it and nobody trusts you.'],
  ])('reads the marker of %j', (raw, stance, text) => {
    expect(parseHeldReply(raw)).toEqual({ stance, text });
  });

  it.each(['Stand. That is what I do.', 'STAND-in actors lie.', 'NARROW |', 'STAND | NARROW | WITHDRAW\nYes.', 'STAND\nNARROW. Yes.', 'STAND Yes.\nMore.', 'I STAND\nYes.', 'STAND', 'STAND\n  ', 'NARROW or STAND\nYes.', 'STAND\nwithdraw\nI give up.', 'STAND\n\n**Withdraw.**\nI give up.', 'STAND\nI hold.\nnarrow\nA bit.', 'STAND. withdraw: I give up.', 'toString\nYes.', ''])('reads no marker in %j', (raw) => {
    expect(parseHeldReply(raw)).toBeNull();
  });
});
