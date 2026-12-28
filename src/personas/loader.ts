import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Value } from '@sinclair/typebox/value';
import { PersonaSnapshotSchema } from '../events/schemas/common.js';
import type { PersonaSnapshot } from '../events/types.js';

export class PersonaParseError extends Error {
  public readonly issues: string[];
  constructor(message: string, issues: string[] = []) {
    super(issues.length ? `${message}: ${issues.join('; ')}` : message);
    this.name = 'PersonaParseError';
    this.issues = issues;
  }
}

/**
 * Parse a Markdown persona's YAML-ish frontmatter and body.
 *
 * This is a deliberately small parser, not a general YAML engine: personas use
 * only `key: value` scalars and `key:` followed by `  - item` lists, so that is
 * all it handles. It handles flat scalars and flat lists only. A multi-key
 * nested mapping (such as the real canonical_texts, whose items span two
 * indented lines) is rejected because its continuation line matches neither
 * the list-item nor the key/value pattern. It does not attempt to detect every
 * nested shape: a single-key nested item would be captured as raw list text.
 * Core personas therefore must not carry nested frontmatter; the deferred
 * canonical_texts parser support (nested frontmatter + a persona field) is a
 * separate, still-unbuilt data concern. The Phase 7 `strict_core_text_only`
 * flag shipped as a prompt-extension flag only — it appends a system-prompt
 * instruction and does not touch this parser.
 */
export function parseFrontmatter(markdown: string): {
  data: Record<string, string | string[]>;
  body: string;
} {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    throw new PersonaParseError('persona is missing a --- frontmatter fence');
  }
  const frontmatter = match[1] ?? '';
  const body = match[2] ?? '';

  const data: Record<string, string | string[]> = {};
  const lines = frontmatter.split('\n');
  let currentListKey: string | null = null;

  for (const line of lines) {
    if (line.trim() === '') continue;

    const listItem = /^\s*-\s+(.*)$/.exec(line);
    if (listItem && currentListKey) {
      const list = data[currentListKey];
      if (Array.isArray(list)) {
        list.push((listItem[1] ?? '').trim());
      }
      continue;
    }

    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (!kv) {
      throw new PersonaParseError(`unparseable frontmatter line: ${line}`);
    }
    const key = kv[1] ?? '';
    const value = (kv[2] ?? '').trim();
    if (value === '') {
      data[key] = [];
      currentListKey = key;
    } else {
      data[key] = value;
      currentListKey = null;
    }
  }

  return { data, body: body.trim() };
}

/**
 * Parse a persona into a snapshot with exactly the seven schema fields, then
 * validate it against the closed PersonaSnapshotSchema. Frontmatter keys that
 * are not snapshot fields (e.g. updated_at) are dropped; a missing required
 * field, or the pre-rename `era` in place of `context`, fails validation.
 */
export function parsePersona(markdown: string): PersonaSnapshot {
  const { data, body } = parseFrontmatter(markdown);

  const snapshot = {
    slug: data.slug,
    version: data.version,
    name: data.name,
    genre: data.genre,
    context: data.context,
    principles: data.principles,
    prompt: body,
  } as unknown as PersonaSnapshot;

  const issues = [...Value.Errors(PersonaSnapshotSchema, snapshot)].map(
    (error) => `${error.path || '/'} ${error.message}`,
  );
  if (issues.length > 0) {
    throw new PersonaParseError('persona snapshot is invalid', issues);
  }
  return snapshot;
}

const DEFAULT_PERSONAS_DIR = fileURLToPath(new URL('../../personas', import.meta.url));

/**
 * Read personas/<slug>.md and parse it. The snapshot this returns is what the
 * engine stores in debate_started, so a later edit to the file cannot change
 * what a past debate saw.
 */
export function loadPersona(slug: string, personasDir: string = DEFAULT_PERSONAS_DIR): PersonaSnapshot {
  const path = join(personasDir, `${slug}.md`);
  let markdown: string;
  try {
    markdown = readFileSync(path, 'utf-8');
  } catch {
    throw new PersonaParseError(`persona file not found: ${path}`);
  }
  return parsePersona(markdown);
}

/**
 * Read personas/cards/<slug>.md: the short body a `last_word_v1` debater speaks
 * from. Snapshotted into `debate_started.format`, like the persona itself.
 */
export function loadCard(slug: string, personasDir: string = DEFAULT_PERSONAS_DIR): string {
  const path = join(personasDir, 'cards', `${slug}.md`);
  let body: string;
  try {
    body = readFileSync(path, 'utf-8').trim();
  } catch {
    throw new PersonaParseError(`persona card not found: ${path}`);
  }
  if (body.length === 0) throw new PersonaParseError(`persona card is empty: ${path}`);
  return body;
}
