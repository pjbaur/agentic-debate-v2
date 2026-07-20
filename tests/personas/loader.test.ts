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

  it('rejects a multi-key nested frontmatter mapping (the real canonical_texts shape)', () => {
    // The real canonical_texts uses two-line items (citation: + passage:). The
    // continuation line matches neither the list-item nor the key/value pattern,
    // so the parser rejects it. This pins that the core's minimal parser will not
    // silently absorb nested canonical_texts data. (The Phase 7
    // strict_core_text_only flag shipped prompt-only and did not add this parser
    // support — canonical_texts remains a separate, still-deferred concern. A
    // single-key nested item is not detected — see the loader docstring.)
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

  it('does not detect a single-key nested item — a known limit of the minimal parser', () => {
    // Documented honestly: a single-key nested mapping is captured as raw list
    // text, not rejected. Core personas must not use nested frontmatter. If this
    // ever needs to throw, that is the still-deferred canonical_texts parser
    // feature's job (Phase 7's strict_core_text_only shipped prompt-only).
    const singleKey = `---
slug: x
version: v
name: X
genre: philosophy
context: somewhere
principles:
  - one
canonical_texts:
  - citation: "A, para 1"
---

Body.`;
    // Verified empirically: canonical_texts is dropped by the snapshot builder
    // (parsePersona copies only the seven known fields out of the parsed data),
    // so the extra key never reaches the closed-schema check. The single-key
    // nested item is silently absorbed as list text and the resulting snapshot
    // is valid.
    expect(parsePersona(singleKey).slug).toBe('x');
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

  it('loads the bundled Darwin persona (science genre) and it validates', () => {
    const d = loadPersona('darwin', PERSONAS_DIR);
    expect(d.slug).toBe('darwin');
    expect(d.name).toBe('Charles Darwin');
    expect(d.genre).toBe('science');
    expect(d.principles.length).toBeGreaterThan(0);
    expect(Value.Check(PersonaSnapshotSchema, d)).toBe(true);
  });

  it('loads the bundled Curie persona (science genre) and it validates', () => {
    const c = loadPersona('curie', PERSONAS_DIR);
    expect(c.slug).toBe('curie');
    expect(c.name).toBe('Marie Curie');
    expect(c.genre).toBe('science');
    expect(Value.Check(PersonaSnapshotSchema, c)).toBe(true);
  });

  it('throws for an unknown slug', () => {
    expect(() => loadPersona('nonexistent', PERSONAS_DIR)).toThrow(PersonaParseError);
  });
});
