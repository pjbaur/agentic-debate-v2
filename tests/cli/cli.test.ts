import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, type SqliteStore } from '@/store/sqlite.js';
import { runDebate } from '@/protocol/engine.js';
import { CannedLlm } from '@/llm/canned.js';
import { flagsToRawConfig, formatReplay, runReplay, runExport, resumeDebateCommand, rejudgeDebateCommand, buildObs, runPrune, pruneFlagsToPolicy, loadRedactionPolicyFile, formatStats, runStats, resolveRun, resolveGenreHints, loadDebatePresetFile } from '@/cli.js';
import { parseDebatePreset, type DebatePreset } from '@/config/preset.js';
import { ConfigValidationError } from '@/config/validate.js';
import type { ConfigSnapshot, PersonaSnapshot } from '@/events/types.js';
import type { DebateReplay } from '@/replay/reconstruct.js';

const P = (name: string): PersonaSnapshot => ({ slug: name.toLowerCase(), version: 'v', name, genre: 'philosophy', context: 'c', principles: ['p'], prompt: `You are ${name}.` });
const CONFIG: ConfigSnapshot = { max_rounds: 1, max_retries_per_turn: 1, turn_timeout_ms: 1000, max_turn_length: 4000, judge_enabled: true, judge_count: 1, genre_hints_enabled: false, strict_core_text_only: false, apply_modern_context: false, persona_memory_enabled: false, moderator_enabled: false, question_round_enabled: false, model: { debater_a: 'm', debater_b: 'm', judge: 'm', moderator: 'm' } };
const RFD = JSON.stringify({ debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'ok' });

describe('flagsToRawConfig', () => {
  it('maps only the provided flags, coercing numeric strings', () => {
    const raw = flagsToRawConfig({ maxRounds: '2', turnTimeoutMs: '500', modelDebaterA: 'openai/gpt-x' });
    expect(raw).toEqual({ max_rounds: 2, turn_timeout_ms: 500, model: { debater_a: 'openai/gpt-x' } });
  });

  it('omits everything when no flags are given', () => {
    expect(flagsToRawConfig({})).toEqual({});
  });

  it('sets judge_enabled false only for --no-judge', () => {
    expect(flagsToRawConfig({ judge: false })).toEqual({ judge_enabled: false });
    expect(flagsToRawConfig({ judge: true })).toEqual({});
  });

  it('sets persona_memory_enabled only for --persona-memory', () => {
    expect(flagsToRawConfig({ personaMemory: true })).toEqual({ persona_memory_enabled: true });
    expect(flagsToRawConfig({ personaMemory: false })).toEqual({});
    expect(flagsToRawConfig({})).toEqual({});
  });
});

describe('buildObs', () => {
  it('returns a disabled sink (no-op) when --trace is absent', () => {
    expect(buildObs({}).enabled).toBe(false);
    expect(buildObs({ traceFile: '/tmp/x' }).enabled).toBe(false); // file alone is not enough
  });

  it('returns an enabled JSON-lines sink for stderr when only --trace is set', () => {
    expect(buildObs({ trace: true }).enabled).toBe(true);
  });

  it('routes --trace-file to a file-writing sink that appends JSON lines', () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-trace-'));
    try {
      const path = join(dir, 'trace.jsonl');
      const obs = buildObs({ trace: true, traceFile: path });
      expect(obs.enabled).toBe(true);
      obs.trace({ kind: 'debate_started', debate_id: 'd', topic: 't', genre: 'g' });
      obs.trace({ kind: 'round_started', debate_id: 'd', round: 1 });
      const written = readFileSync(path, 'utf-8').split('\n').filter(Boolean);
      expect(written).toHaveLength(2);
      expect((JSON.parse(written[0]!) as { kind: string }).kind).toBe('debate_started');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('formatReplay', () => {
  it('shows the transcript, the state, and the RFD scores', () => {
    const replay: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed',
      turns: [{ role_key: 'debater_a', name: 'Socrates', round: 1, text: 'A' }],
      transcript: 'Socrates: A',
      result: { kind: 'rfd', rfd: { debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'ok' } },
      panel: [],
      usage_summary: null,
    };
    const out = formatReplay(replay);
    expect(out).toContain('Socrates: A');
    expect(out).toContain('completed');
    expect(out).toContain('clash');
  });

  it('names a judge failure instead of an RFD', () => {
    const replay: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed', turns: [], transcript: '',
      result: { kind: 'judge_failed', error_kind: 'parse_error', error_message: 'bad json' },
      panel: [],
      usage_summary: null,
    };
    expect(formatReplay(replay)).toContain('parse_error');
  });

  it('reports the total cost when it is a number, and omits it when null', () => {
    const base: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed', turns: [], transcript: '',
      result: { kind: 'none' }, panel: [], usage_summary: null,
    };
    const withCost: DebateReplay = {
      ...base,
      usage_summary: {
        total: { input_tokens: 30, output_tokens: 12, cost: 0.42 },
        by_role: {
          debater_a: { input_tokens: 10, output_tokens: 5, cost: 0.2 },
          debater_b: { input_tokens: 12, output_tokens: 6, cost: 0.22 },
          judge: { input_tokens: 8, output_tokens: 1, cost: 0 },
          moderator: { input_tokens: 0, output_tokens: 0, cost: 0 },
        },
        llm_call_count: 3,
      },
    };
    const shown = formatReplay(withCost);
    expect(shown).toContain('3 calls');
    expect(shown).toContain('$0.42 cost');

    // A legacy pre-cost summary (or any non-numeric cost) drops the segment —
    // the tracker itself always sums to a number, so this is the read-back guard.
    const noCost: DebateReplay = {
      ...withCost,
      usage_summary: { ...withCost.usage_summary!, total: { input_tokens: 30, output_tokens: 12, cost: null } },
    };
    const hidden = formatReplay(noCost);
    expect(hidden).toContain('30 in / 12 out tokens');
    expect(hidden).not.toContain('cost');
  });

  it('surfaces the per-judge panel before the aggregate RFD (Phase 9b)', () => {
    const replay: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed', turns: [], transcript: '',
      result: { kind: 'rfd', rfd: { debater_a: { clash: 4, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'Judge 1: j1\n\nJudge 2: j2' } },
      panel: [
        { judge_index: 0, kind: 'recorded', rfd: { debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: 'j1' } },
        { judge_index: 1, kind: 'failed', error_kind: 'parse_error', error_message: 'bad json' },
      ],
      usage_summary: null,
    };
    const out = formatReplay(replay);
    // Panel header + both judges, 1-based display index, before the aggregate RFD.
    expect(out).toContain('panel — 2 judge(s):');
    expect(out).toContain('judge 1:');
    expect(out).toContain('judge 2: failed (parse_error): bad json');
    expect(out.indexOf('panel —')).toBeLessThan(out.indexOf('RFD:'));
    // The aggregate RFD still renders after the panel.
    expect(out).toContain('rationale: Judge 1: j1');
  });

  it('renders no panel block when the panel is empty (judge_count=1 byte-identical to pre-9b)', () => {
    const replay: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed', turns: [], transcript: '',
      result: { kind: 'rfd', rfd: { debater_a: { clash: 4, impact: 3, framework_integrity: 5 }, debater_b: { clash: 3, impact: 4, framework_integrity: 2 }, rationale: 'ok' } },
      panel: [],
      usage_summary: null,
    };
    const out = formatReplay(replay);
    expect(out).not.toContain('panel');
    expect(out).toContain('RFD:');
  });

  it('groups the panel by attempt when a debate was re-judged (Phase A)', () => {
    const kpis = { clash: 3, impact: 3, framework_integrity: 3 };
    const replay: DebateReplay = {
      debate_id: 'd1', topic: 'T', genre: 'philosophy', state: 'completed', turns: [], transcript: '',
      result: { kind: 'rfd', rfd: { debater_a: kpis, debater_b: kpis, rationale: 'ok' }, attempt: 2 },
      panel: [
        // attempt 1 (no attempt field — the first pass) both failed
        { judge_index: 0, kind: 'failed', error_kind: 'parse_error', error_message: 'a1 boom' },
        { judge_index: 1, kind: 'failed', error_kind: 'parse_error', error_message: 'a1 boom2' },
        // attempt 2 (re-judge) both recorded
        { judge_index: 0, kind: 'recorded', rfd: { debater_a: kpis, debater_b: kpis, rationale: 'r0' }, attempt: 2 },
        { judge_index: 1, kind: 'recorded', rfd: { debater_a: kpis, debater_b: kpis, rationale: 'r1' }, attempt: 2 },
      ],
      usage_summary: null,
    };
    const out = formatReplay(replay);
    // Two attempt-labeled headers, each with its own judge count, in order.
    expect(out).toContain('panel (attempt 1) — 2 judge(s):');
    expect(out).toContain('panel (attempt 2) — 2 judge(s):');
    expect(out.indexOf('panel (attempt 1)')).toBeLessThan(out.indexOf('panel (attempt 2)'));
    expect(out).toContain('judge 1: failed (parse_error): a1 boom');
  });
});

describe('resolveRun (Phase B cross-genre + --config precedence)', () => {
  it('defaults with no preset: single-genre philosophy, both new fields null', () => {
    const eff = resolveRun({ topic: 'T' });
    expect(eff.topic).toBe('T');
    expect(eff.genre).toBe('philosophy');
    expect(eff.personaA).toBe('socrates');
    expect(eff.personaB).toBe('nietzsche');
    expect(eff.debaterGenres).toBeNull();
    expect(eff.debaterGenreHints).toBeNull();
  });

  it('a string-genre preset is single-genre (debater_genres null); personas come from the preset', () => {
    const preset: DebatePreset = { topic: 'PT', genre: 'science', personas: { debater_a: 'darwin', debater_b: 'curie' } };
    const eff = resolveRun({}, preset);
    expect(eff.topic).toBe('PT');
    expect(eff.genre).toBe('science');
    expect(eff.personaA).toBe('darwin');
    expect(eff.personaB).toBe('curie');
    expect(eff.debaterGenres).toBeNull();
    expect(eff.debaterGenreHints).toBeNull();
  });

  it('an object-genre preset populates debater_genres; the judge/nominal genre is genre.judge', () => {
    const preset: DebatePreset = {
      topic: 'PT',
      genre: { debater_a: 'science', debater_b: 'philosophy', judge: 'philosophy' },
      personas: { debater_a: 'darwin', debater_b: 'socrates' },
      config: { genre_hints_enabled: true },
    };
    const eff = resolveRun({}, preset);
    expect(eff.genre).toBe('philosophy'); // nominal = judge genre
    expect(eff.debaterGenres).toEqual({ debater_a: 'science', debater_b: 'philosophy' });
    // Hints on + cross-genre → each debater's own-genre hint is snapshotted.
    expect(eff.debaterGenreHints).not.toBeNull();
    expect(typeof eff.debaterGenreHints!.debater_a).toBe('string');
    // debater_b's genre equals the nominal, so its hint equals the shared genreHints.
    expect(eff.debaterGenreHints!.debater_b).toBe(eff.genreHints);
    expect(eff.debaterGenreHints!.debater_a).not.toBe(eff.debaterGenreHints!.debater_b);
  });

  it('an object-genre preset with hints OFF leaves debater_genre_hints null (still cross-genre)', () => {
    const preset: DebatePreset = {
      topic: 'PT',
      genre: { debater_a: 'science', debater_b: 'philosophy', judge: 'philosophy' },
      personas: { debater_a: 'darwin', debater_b: 'socrates' },
    };
    const eff = resolveRun({}, preset);
    expect(eff.debaterGenres).toEqual({ debater_a: 'science', debater_b: 'philosophy' });
    expect(eff.debaterGenreHints).toBeNull();
    expect(eff.genreHints).toBeNull();
  });

  it('explicit CLI flags override the preset (topic, persona, an explicit --genre forces single-genre, config merge)', () => {
    const preset: DebatePreset = {
      topic: 'PRESET-TOPIC',
      genre: { debater_a: 'science', debater_b: 'philosophy', judge: 'philosophy' },
      personas: { debater_a: 'darwin', debater_b: 'socrates' },
      config: { max_rounds: 5, genre_hints_enabled: true, model: { judge: 'preset-judge-model' } },
    };
    const eff = resolveRun(
      { topic: 'FLAG-TOPIC', genre: 'philosophy', personaA: 'nietzsche', maxRounds: '2', modelDebaterA: 'flag-a-model' },
      preset,
    );
    expect(eff.topic).toBe('FLAG-TOPIC');
    // Explicit --genre forces a single-genre run over the per-role preset genre.
    expect(eff.genre).toBe('philosophy');
    expect(eff.debaterGenres).toBeNull();
    expect(eff.personaA).toBe('nietzsche'); // flag overrides preset persona
    expect(eff.personaB).toBe('socrates');  // unset flag → preset persona
    // Config: flag max_rounds wins; preset genre_hints_enabled kept; model deep-merged.
    expect(eff.config.max_rounds).toBe(2);
    expect(eff.config.genre_hints_enabled).toBe(true);
    expect(eff.config.model.judge).toBe('preset-judge-model');
    expect(eff.config.model.debater_a).toBe('flag-a-model');
  });

  it('throws when neither a flag nor a preset supplies a topic', () => {
    expect(() => resolveRun({})).toThrow(/topic is required/);
  });

  it('loadDebatePresetFile round-trips a written preset file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-preset-'));
    try {
      const path = join(dir, 'p.json');
      const preset = { topic: 'T', genre: 'philosophy', personas: { debater_a: 'socrates', debater_b: 'nietzsche' } };
      writeFileSync(path, JSON.stringify(preset));
      expect(loadDebatePresetFile(path)).toEqual(preset);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('an object-genre preset with all three roles equal collapses to single-genre (both fields null)', () => {
    const preset: DebatePreset = {
      topic: 'PT',
      genre: { debater_a: 'philosophy', debater_b: 'philosophy', judge: 'philosophy' },
      personas: { debater_a: 'socrates', debater_b: 'nietzsche' },
      config: { genre_hints_enabled: true },
    };
    const eff = resolveRun({}, preset);
    expect(eff.genre).toBe('philosophy');
    // All-equal object genre is the single-genre byte-identical form: both null.
    expect(eff.debaterGenres).toBeNull();
    expect(eff.debaterGenreHints).toBeNull();
    // Hints ride the shared genreHints (the single-genre path), not the per-role field.
    expect(eff.genreHints).toBe(resolveGenreHints(eff.config, 'philosophy'));
  });

  it('an invalid config field inside a preset is rejected via validateConfig (before any LLM call)', () => {
    // parseDebatePreset defers config FIELD validity to validateConfig, so build
    // the preset through it — pinning the whole route: preset → resolveRun → throw.
    const preset = parseDebatePreset({
      topic: 'PT',
      genre: 'philosophy',
      personas: { debater_a: 'socrates', debater_b: 'nietzsche' },
      config: { max_round: 3 },
    });
    expect(() => resolveRun({}, preset)).toThrow(ConfigValidationError);
    expect(() => resolveRun({}, preset)).toThrow(/unknown config field: max_round/);
  });

  it('an unknown genre throws a clear error naming it and the known genres (never a raw ENOENT)', () => {
    const personas = { debater_a: 'darwin', debater_b: 'socrates' };
    // String-genre preset typo. resolveRun runs before openStore/new PiLlm() in
    // both run and live, so this fails the command before any store or LLM touch.
    expect(() => resolveRun({}, { topic: 'T', genre: 'sciense', personas })).toThrow(
      'unknown genre "sciense" (known genres: philosophy, science)',
    );
    // A typo'd per-role debater genre is caught too (not just the nominal).
    expect(() =>
      resolveRun({}, { topic: 'T', genre: { debater_a: 'sciense', debater_b: 'philosophy', judge: 'philosophy' }, personas }),
    ).toThrow(/unknown genre "sciense"/);
    // And an explicit --genre flag typo.
    expect(() => resolveRun({ topic: 'T', genre: 'philosophyy' })).toThrow(/unknown genre "philosophyy"/);
  });

  it('loadDebatePresetFile names the offending file in a malformed-JSON error', () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-preset-bad-'));
    try {
      const path = join(dir, 'broken.json');
      writeFileSync(path, '{ "topic": ');
      expect(() => loadDebatePresetFile(path)).toThrow(path);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the shipped darwin-vs-socrates preset resolves to a cross-genre run', () => {
    const preset = loadDebatePresetFile('debate-configs/darwin-vs-socrates.json');
    const eff = resolveRun({}, preset);
    expect(eff.genre).toBe('philosophy');
    expect(eff.debaterGenres).toEqual({ debater_a: 'science', debater_b: 'philosophy' });
    expect(eff.personaA).toBe('darwin');
    expect(eff.personaB).toBe('socrates');
    // genre_hints_enabled in the preset → debater_a carries the science hint.
    expect(eff.debaterGenreHints!.debater_a).toBe(resolveGenreHints(eff.config, 'science'));
  });
});

describe('rejudgeDebateCommand', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'debate-cli-rejudge-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('rejudgeDebateCommand refuses an unknown debate id', async () => {
    const db = join(dir, 'rejudge.sqlite');
    await expect(rejudgeDebateCommand({ id: 'does-not-exist', db })).rejects.toThrow();
  });
});

describe('runReplay / runExport against a seeded file store', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'debate-cli-'));
    dbPath = join(dir, 'debates.db');
    const store: SqliteStore = openStore(dbPath);
    const port = new CannedLlm({ debater_a: [{ text: 'The examined life.' }], debater_b: [{ text: 'God is dead.' }], judge: [{ text: RFD }] });
    await runDebate({
      store, port, debateId: 'cli-1', topic: 'T', genre: 'philosophy', config: CONFIG,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    });
    store.close();
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('runReplay reads the persisted debate and renders its transcript', () => {
    const out = runReplay(dbPath, 'cli-1');
    expect(out).toContain('Socrates: The examined life.');
    expect(out).toContain('Nietzsche: God is dead.');
    expect(out).toContain('completed');
  });

  it('runExport emits parseable JSON with the full event list', () => {
    const parsed = JSON.parse(runExport(dbPath, 'cli-1')) as { debate_id: string; event_count: number; events: unknown[] };
    expect(parsed.debate_id).toBe('cli-1');
    expect(parsed.events).toHaveLength(parsed.event_count);
    expect(parsed.event_count).toBeGreaterThan(0);
  });

  it('runExport throws for an unknown debate id', () => {
    expect(() => runExport(dbPath, 'does-not-exist')).toThrow();
  });
});

describe('runExport --redact-file + loadRedactionPolicyFile', () => {
  const SECRET = 'TOPSECRET-TOKEN';
  let dir: string;
  let dbPath: string;
  let policyPath: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'debate-cli-redact-'));
    dbPath = join(dir, 'debates.db');
    policyPath = join(dir, 'policy.json');
    writeFileSync(policyPath, JSON.stringify({ patterns: [{ match: SECRET }] }));
    const store: SqliteStore = openStore(dbPath);
    const port = new CannedLlm({
      debater_a: [{ text: `leak ${SECRET} here` }],
      debater_b: [{ text: 'clean' }],
      judge: [{ text: JSON.stringify({ debater_a: { clash: 3, impact: 3, framework_integrity: 3 }, debater_b: { clash: 3, impact: 3, framework_integrity: 3 }, rationale: SECRET }) }],
    });
    await runDebate({
      store, port, debateId: 'red-1', topic: `${SECRET} topic`, genre: 'philosophy', config: CONFIG,
      personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
      judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
    });
    store.close();
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('masks the secret everywhere it appears in the export', () => {
    const out = runExport(dbPath, 'red-1', policyPath);
    expect(out).not.toContain(SECRET);
    expect(out).toContain('[REDACTED]');
  });

  it('without a policy path the secret is still present (off by default)', () => {
    expect(runExport(dbPath, 'red-1')).toContain(SECRET);
  });

  it('throws on a missing policy file', () => {
    expect(() => runExport(dbPath, 'red-1', join(dir, 'nope.json'))).toThrow();
  });

  it('throws on a malformed policy file', () => {
    const bad = join(dir, 'bad.json');
    writeFileSync(bad, JSON.stringify({ patterns: [{ match: '' }] }));
    expect(() => runExport(dbPath, 'red-1', bad)).toThrow();
  });

  it('loadRedactionPolicyFile parses a valid file into a policy', () => {
    expect(loadRedactionPolicyFile(policyPath)).toEqual({
      patterns: [{ match: SECRET }],
    });
  });
});

describe('buildObs --redact-file', () => {
  it('masks the trace topic when --trace and --redact-file are both set', () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-trace-redact-'));
    try {
      const path = join(dir, 'trace.jsonl');
      const policyPath = join(dir, 'policy.json');
      writeFileSync(policyPath, JSON.stringify({ patterns: [{ match: 'secret' }] }));
      const obs = buildObs({ trace: true, traceFile: path, redactFile: policyPath });
      expect(obs.enabled).toBe(true);
      obs.trace({ kind: 'debate_started', debate_id: 'd', topic: 'a secret topic', genre: 'g' });
      const written = readFileSync(path, 'utf-8').split('\n').filter(Boolean);
      const rec = JSON.parse(written[0]!) as { topic: string };
      expect(rec.topic).toBe('a [REDACTED] topic');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('--redact-file without --trace stays disabled (file alone is not enough)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'debate-trace-redact2-'));
    try {
      const policyPath = join(dir, 'policy.json');
      writeFileSync(policyPath, JSON.stringify({ patterns: [{ match: 'x' }] }));
      expect(buildObs({ redactFile: policyPath }).enabled).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('resumeDebateCommand', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'debate-cli-resume-'));
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('resumeDebateCommand refuses an unknown debate id', async () => {
    const db = join(dir, 'resume.sqlite');
    await expect(resumeDebateCommand({ id: 'does-not-exist', db })).rejects.toThrow();
  });
});

describe('pruneFlagsToPolicy', () => {
  it('maps the provided string knobs, coercing to numbers', () => {
    expect(pruneFlagsToPolicy({ maxAgeMs: '1000', maxCount: '2' })).toEqual({
      max_age_ms: 1000,
      max_count: 2,
    });
  });

  it('omits unset knobs', () => {
    expect(pruneFlagsToPolicy({})).toEqual({});
  });
});

describe('runPrune against a seeded multi-debate file store', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'debate-cli-prune-'));
    dbPath = join(dir, 'debates.db');
    // Seed three debates with spaced created_at so retention ordering is stable.
    const ids = ['old', 'mid', 'new'];
    for (const id of ids) {
      const store: SqliteStore = openStore(dbPath);
      const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: [{ text: RFD }] });
      await runDebate({
        store, port, debateId: id, topic: 'T', genre: 'philosophy', config: CONFIG,
        personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
      });
      store.close();
      await new Promise((r) => setTimeout(r, 10));
    }
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('--max-count 1 leaves only the newest debate and prunes the rest', () => {
    const now = Date.now();
    const { planned, pruned } = runPrune(dbPath, { max_count: 1 }, now, false);
    expect(planned).toEqual(pruned);
    expect(pruned).toHaveLength(2);
    expect(pruned).not.toContain('new'); // newest kept
    // A pruned debate is gone — export now throws.
    expect(() => runExport(dbPath, pruned[0]!)).toThrow();
  });

  it('--dry-run plans but deletes nothing (a planned id still exports)', () => {
    const { planned, pruned } = runPrune(dbPath, { max_count: 1 }, Date.now(), true);
    expect(planned).toHaveLength(2);
    expect(pruned).toEqual([]);
    // Nothing deleted: all three still export cleanly.
    expect(() => runExport(dbPath, 'old')).not.toThrow();
    expect(() => runExport(dbPath, 'new')).not.toThrow();
  });

  it('refuses to run with no policy knob (no wipe)', () => {
    expect(() => runPrune(dbPath, {}, Date.now(), false)).toThrow(/max-age-ms or --max-count/);
    expect(() => runPrune(dbPath, {}, Date.now(), true)).toThrow(/max-age-ms or --max-count/);
  });
});

describe('formatStats', () => {
  it('renders a populated rollup with counts, wins, mean KPI, and totals', () => {
    const out = formatStats({
      debates: 3,
      by_state: { pending: 0, running: 0, completed: 2, aborted: 1, failed: 0 },
      adjudicated: 2,
      judge_failed: 0,
      wins: { debater_a: 1, debater_b: 1, draw: 0 },
      mean_kpi: {
        debater_a: { clash: 3, impact: 2.5, framework_integrity: 3.5 },
        debater_b: { clash: 4, impact: 4.5, framework_integrity: 3.5 },
      },
      accepted_turns: 7,
      total_cost: 0.5,
      total_input_tokens: 300,
      total_output_tokens: 110,
      total_llm_calls: 9,
    });
    expect(out).toContain('stats — 3 debate');
    expect(out).toContain('completed=2 aborted=1');
    expect(out).toContain('wins: debater_a=1 debater_b=1 draw=0');
    expect(out).toContain('mean KPI');
    expect(out).toContain('$0.50 cost');
  });

  it('notes "none adjudicated" when mean_kpi is null', () => {
    const out = formatStats({
      debates: 0,
      by_state: { pending: 0, running: 0, completed: 0, aborted: 0, failed: 0 },
      adjudicated: 0,
      judge_failed: 0,
      wins: { debater_a: 0, debater_b: 0, draw: 0 },
      mean_kpi: null,
      accepted_turns: 0,
      total_cost: 0,
      total_input_tokens: 0,
      total_output_tokens: 0,
      total_llm_calls: 0,
    });
    expect(out).toContain('none adjudicated');
    expect(out).toContain('$0 cost');
  });
});

describe('runStats against a seeded multi-debate file store', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'debate-cli-stats-'));
    dbPath = join(dir, 'debates.db');
    // Two adjudicated debates with different scripted RFDs (a-wins, b-wins),
    // plus one judge-disabled debate (no RFD). created_at spaced for stable order.
    const rfdA = JSON.stringify({ debater_a: { clash: 5, impact: 5, framework_integrity: 5 }, debater_b: { clash: 1, impact: 1, framework_integrity: 1 }, rationale: 'a' });
    const rfdB = JSON.stringify({ debater_a: { clash: 1, impact: 1, framework_integrity: 1 }, debater_b: { clash: 5, impact: 5, framework_integrity: 5 }, rationale: 'b' });
    const seed: Array<{ id: string; rfd: string | null }> = [
      { id: 'a-win', rfd: rfdA },
      { id: 'b-win', rfd: rfdB },
      { id: 'no-judge', rfd: null },
    ];
    for (const { id, rfd } of seed) {
      const store: SqliteStore = openStore(dbPath);
      const judgeScript = rfd === null ? [] : [{ text: rfd }];
      const port = new CannedLlm({ debater_a: [{ text: 'A.' }], debater_b: [{ text: 'B.' }], judge: judgeScript });
      const config: ConfigSnapshot = rfd === null ? { ...CONFIG, judge_enabled: false } : CONFIG;
      await runDebate({
        store, port, debateId: id, topic: 'T', genre: 'philosophy', config,
        personas: { debater_a: P('Socrates'), debater_b: P('Nietzsche') },
        judgePrompt: { path: 'prompts/philosophy/judge.md', body: 'You are the judge.' },
      });
      store.close();
      await new Promise((r) => setTimeout(r, 10));
    }
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('prints a human rollup over all three debates', () => {
    const out = runStats(dbPath);
    expect(out).toContain('stats — 3 debate');
    expect(out).toContain('completed=3');
    expect(out).toContain('adjudicated: 2');
    expect(out).toContain('wins: debater_a=1 debater_b=1 draw=0');
  });

  it('--json round-trips the same structured Stats', () => {
    const parsed = JSON.parse(runStats(dbPath, { json: true })) as { debates: number; wins: { debater_a: number; debater_b: number; draw: number }; adjudicated: number; mean_kpi: unknown };
    expect(parsed.debates).toBe(3);
    expect(parsed.adjudicated).toBe(2);
    expect(parsed.wins).toEqual({ debater_a: 1, debater_b: 1, draw: 0 });
    expect(parsed.mean_kpi).not.toBeNull();
  });

  it('is read-only: every debate still exports after stats runs', () => {
    runStats(dbPath);
    for (const id of ['a-win', 'b-win', 'no-judge']) {
      expect(() => runExport(dbPath, id)).not.toThrow();
    }
  });

  it('rolls up an empty store to zero debates', () => {
    const empty = join(dir, 'empty.db');
    openStore(empty).close();
    const out = runStats(empty);
    expect(out).toContain('stats — 0 debate');
    expect(out).toContain('none adjudicated');
  });
});
