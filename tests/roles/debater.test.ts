import { describe, it, expect } from 'vitest';
import { buildDebaterRequest } from '@/roles/debater.js';
import type { PersonaSnapshot } from '@/events/types.js';

const PERSONA: PersonaSnapshot = {
  slug: 'socrates',
  version: 'socrates_v2',
  name: 'Socrates',
  genre: 'philosophy',
  context: 'Athens',
  principles: ['The examined life'],
  prompt: 'You are Socrates.',
};

describe('buildDebaterRequest', () => {
  it('uses the persona prompt as the system message', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm' });
    expect(req.system).toBe('You are Socrates.');
    expect(req.role).toBe('debater_a');
    expect(req.model).toBe('m');
  });

  it('includes the topic in the prompt', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'Is virtue knowledge?', transcript: '', model: 'm' });
    expect(req.prompt).toContain('Is virtue knowledge?');
  });

  it('asks the opener to speak first when the transcript is empty', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm' });
    expect(req.prompt.toLowerCase()).toContain('first');
    expect(req.prompt).not.toContain('The debate so far');
  });

  it('includes the prior transcript when one exists', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_b', topic: 'T', transcript: 'Socrates: An opening.', model: 'm' });
    expect(req.prompt).toContain('Socrates: An opening.');
    expect(req.prompt).toContain('The debate so far');
  });
});
