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

  it('appends a non-empty genre hint to the system prompt (genre_hints_enabled)', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm', genreHints: 'Define your terms.' });
    expect(req.system).toBe('You are Socrates.\n\nDefine your terms.');
  });

  it('leaves the system prompt byte-identical when the hint is null/empty/whitespace', () => {
    for (const genreHints of [null, undefined, '', '   '] as (string | null | undefined)[]) {
      const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm', genreHints });
      expect(req.system).toBe('You are Socrates.');
    }
  });

  it('appends the strict-core-text instruction (strict_core_text_only, Phase 7)', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm', strictCoreText: 'STRICT CORE TEXT MODE is on.' });
    expect(req.system).toBe('You are Socrates.\n\nSTRICT CORE TEXT MODE is on.');
  });

  it('appends the modern-context instruction (apply_modern_context, Phase 7)', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm', modernContext: 'MODERN CONTEXT MODE is on.' });
    expect(req.system).toBe('You are Socrates.\n\nMODERN CONTEXT MODE is on.');
  });

  it('appends the persona-memory digest (persona_memory_enabled, Phase C)', () => {
    const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm', personaMemory: 'Your own prior debates: won once.' });
    expect(req.system).toBe('You are Socrates.\n\nYour own prior debates: won once.');
  });

  it('leaves the system prompt byte-identical when persona memory is null/empty/whitespace', () => {
    for (const personaMemory of [null, undefined, '', '   '] as (string | null | undefined)[]) {
      const req = buildDebaterRequest({ persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm', personaMemory });
      expect(req.system).toBe('You are Socrates.');
    }
  });

  it('composes every extension in a defined order: base, genre hint, strict core text, modern context, persona memory', () => {
    const req = buildDebaterRequest({
      persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm',
      genreHints: 'GENRE.', strictCoreText: 'STRICT.', modernContext: 'MODERN.', personaMemory: 'MEMORY.',
    });
    expect(req.system).toBe('You are Socrates.\n\nGENRE.\n\nSTRICT.\n\nMODERN.\n\nMEMORY.');
  });

  it('drops null/empty/whitespace extension parts (byte-identical when all off)', () => {
    const req = buildDebaterRequest({
      persona: PERSONA, roleKey: 'debater_a', topic: 'T', transcript: '', model: 'm',
      genreHints: '   ', strictCoreText: null, modernContext: undefined, personaMemory: null,
    });
    expect(req.system).toBe('You are Socrates.');
  });
});
