import { describe, it, expect } from 'vitest';
import { Value } from '@sinclair/typebox/value';
import { fileURLToPath } from 'node:url';
import { PersonaSnapshotSchema } from '@/events/schemas/common.js';
import { parseFrontmatter, parsePersona, loadPersona, PersonaParseError } from '@/personas/loader.js';

const PERSONAS_DIR = fileURLToPath(new URL('../../personas', import.meta.url));

const SAMPLE = `---
slug: test-persona
version: test_v1
name: Test Persona
genre: philosophy
context: Nowhere, no time
updated_at: 2026-07-17
principles:
  - First principle
  - Second principle
---

You are a test persona.

Argue well.`;

describe('parseFrontmatter', () => {
  it('splits scalar fields, list fields, and the body', () => {
    const { data, body } = parseFrontmatter(SAMPLE);
    expect(data.slug).toBe('test-persona');
    expect(data.name).toBe('Test Persona');
    expect(data.principles).toEqual(['First principle', 'Second principle']);
    expect(body.trim().startsWith('You are a test persona.')).toBe(true);
  });

  it('throws when the frontmatter fence is missing', () => {
    expect(() => parseFrontmatter('no frontmatter here')).toThrow(PersonaParseError);
  });
});

describe('parsePersona', () => {
  it('produces a snapshot with exactly the seven schema fields', () => {
    const persona = parsePersona(SAMPLE);
    expect(persona).toEqual({
      slug: 'test-persona',
      version: 'test_v1',
      name: 'Test Persona',
      genre: 'philosophy',
      context: 'Nowhere, no time',
      principles: ['First principle', 'Second principle'],
      prompt: 'You are a test persona.\n\nArgue well.',
    });
  });

  it('drops non-snapshot frontmatter keys such as updated_at', () => {
    // The snapshot schema is closed; carrying updated_at would make it invalid.
    const persona = parsePersona(SAMPLE) as Record<string, unknown>;
    expect(persona.updated_at).toBeUndefined();
  });

  it('produces a snapshot that validates against the closed schema', () => {
    expect(Value.Check(PersonaSnapshotSchema, parsePersona(SAMPLE))).toBe(true);
  });

  it('rejects a persona using the pre-rename era field instead of context', () => {
    const withEra = SAMPLE.replace('context: Nowhere, no time', 'era: Nowhere, no time');
    // context is required; era is ignored, so the snapshot is missing context.
    expect(() => parsePersona(withEra)).toThrow(PersonaParseError);
  });

  it('rejects a persona missing a required field', () => {
    const noVersion = SAMPLE.replace('version: test_v1\n', '');
    expect(() => parsePersona(noVersion)).toThrow(PersonaParseError);
  });

  it('throws on a nested frontmatter block such as the deferred canonical_texts feature', () => {
    // canonical_texts belongs to the strict_core_text_only flag, deferred past
    // the review gate. The core parser rejects nested structures loudly rather
    // than silently mangling them, so a persona cannot smuggle a deferred
    // feature into the core.
    const nested = `---
slug: x
version: v
name: X
genre: philosophy
context: somewhere
principles:
  - one
canonical_texts:
  - citation: "A, §1"
    passage: "text"
---

Body.`;
    expect(() => parsePersona(nested)).toThrow(PersonaParseError);
  });
});

describe('loadPersona', () => {
  it('loads the bundled Socrates persona and it validates', () => {
    const socrates = loadPersona('socrates', PERSONAS_DIR);
    expect(socrates.slug).toBe('socrates');
    expect(socrates.name).toBe('Socrates');
    expect(socrates.genre).toBe('philosophy');
    expect(socrates.principles.length).toBeGreaterThan(0);
    expect(Value.Check(PersonaSnapshotSchema, socrates)).toBe(true);
  });

  it('loads the bundled Nietzsche persona and it validates', () => {
    const n = loadPersona('nietzsche', PERSONAS_DIR);
    expect(n.slug).toBe('nietzsche');
    expect(n.name).toBe('Friedrich Nietzsche');
    expect(Value.Check(PersonaSnapshotSchema, n)).toBe(true);
  });

  it('throws for an unknown slug', () => {
    expect(() => loadPersona('nonexistent', PERSONAS_DIR)).toThrow(PersonaParseError);
  });
});
