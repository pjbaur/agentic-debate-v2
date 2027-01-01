import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validateConfig } from '../config/validate.js';
import type { ConfigSnapshot } from '../events/types.js';
import { LAST_WORD_ROUNDS, textsOf } from '../format/lastWord.js';
import { loadCard, loadPersona } from '../personas/loader.js';
import type { RunDebateParams } from '../protocol/engine.js';

/** One speaker of a new debate. */
export interface Side {
  slug: string;
  /** The short line a viewer reads. */
  label: string;
  /** The instruction the speaker gets. */
  stance: string;
}

/**
 * How long a call may wait for its turn plus run. The real deadline is the
 * limiter's (`CALL_DEADLINE_MS`), which starts when the call does; the engine's
 * clock starts when it asks, so it must outlast the queue.
 */
const TURN_TIMEOUT_MS = 15 * 60_000;

/** The people who can take part: everyone with a persona card. */
export const personaSlugs = (): string[] =>
  readdirSync(fileURLToPath(new URL('../../personas/cards/', import.meta.url)))
    .filter((f) => f.endsWith('.md'))
    .map((f) => f.slice(0, -3))
    .sort();

/** The instruction for a side a visitor described in a few words. */
export const stanceFor = (motion: string, label: string): string =>
  `The motion: "${motion}" Your side of it: "${label}". Argue for that side, and commit in your opening to one plain rule about how people should behave that your side rests on.`;

/** Writes the words to the loser, the one step glm-5.4 is not good enough at. */
export const ADVICE_MODEL = 'anthropic/claude-opus-5-5';

/** The models and limits every debate, challenge and pass of this program runs with. A `model` given does everything. */
export const lastWordConfig = (model?: string): ConfigSnapshot =>
  validateConfig({
    max_rounds: LAST_WORD_ROUNDS,
    turn_timeout_ms: TURN_TIMEOUT_MS,
    model: model ? { debater_a: model, debater_b: model, judge: model, moderator: model } : { advice: ADVICE_MODEL },
  });

/** What to tell the owner when the words to the loser will come from the judge's model instead, or null. */
export async function adviceNotice(modelProblem: (model?: string) => Promise<string | null>, model?: string): Promise<string | null> {
  const problem = model ? null : await modelProblem(ADVICE_MODEL);
  return problem && `NOTE: ${problem} Until then ${lastWordConfig().model.judge} writes the words to the loser.`;
}

/** The version new debates run under. */
const FORMAT_ID = 'last_word_v3';

/** Everything `runDebate` needs for a Last Word debate, apart from where it runs. */
export function lastWordRun(motion: string, a: Side, b: Side, model?: string): Omit<RunDebateParams, 'store' | 'port' | 'debateId'> {
  return {
    topic: motion,
    genre: 'philosophy',
    config: lastWordConfig(model),
    personas: { debater_a: loadPersona(a.slug), debater_b: loadPersona(b.slug) },
    judgePrompt: textsOf({ id: FORMAT_ID }).judgePrompt,
    format: {
      id: FORMAT_ID,
      sides: { debater_a: { label: a.label, stance: a.stance }, debater_b: { label: b.label, stance: b.stance } },
      cards: { debater_a: loadCard(a.slug), debater_b: loadCard(b.slug) },
    },
  };
}
