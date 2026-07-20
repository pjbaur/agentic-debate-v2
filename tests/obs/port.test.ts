import { describe, it, expect } from 'vitest';
import { JsonlObs, NoopObs, NOOP_OBS, RedactingObs, type TraceEvent } from '@/obs/port.js';
import type { RedactionPolicy } from '@/protocol/redaction.js';

describe('NoopObs', () => {
  it('reports disabled and never throws', () => {
    expect(NOOP_OBS.enabled).toBe(false);
    expect(new NoopObs().enabled).toBe(false);
    const record: TraceEvent = { kind: 'debate_started', debate_id: 'd', topic: 't', genre: 'g' };
    expect(() => NOOP_OBS.trace(record)).not.toThrow();
  });
});

describe('JsonlObs', () => {
  it('reports enabled', () => {
    expect(new JsonlObs().enabled).toBe(true);
  });

  it('writes one JSON line per record to the injected sink, each with an ISO ts', () => {
    const lines: string[] = [];
    const obs = new JsonlObs((line) => lines.push(line));

    obs.trace({ kind: 'debate_started', debate_id: 'd1', topic: 't', genre: 'philosophy' });
    obs.trace({ kind: 'turn_accepted', debate_id: 'd1', round: 1, role_key: 'debater_a', attempt: 1, usage: { input_tokens: 3, output_tokens: 4, cost: null } });

    expect(lines).toHaveLength(2);
    expect(lines[0]?.endsWith('\n')).toBe(true);

    const first = JSON.parse(lines[0]!) as Record<string, unknown>;
    const second = JSON.parse(lines[1]!) as Record<string, unknown>;

    // The sink owns time; the engine never stamps it.
    expect(typeof first.ts).toBe('string');
    expect(first.ts).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(first.kind).toBe('debate_started');
    expect(first.topic).toBe('t');

    expect(second.kind).toBe('turn_accepted');
    expect(second.attempt).toBe(1);
    expect(second.usage).toEqual({ input_tokens: 3, output_tokens: 4, cost: null });
    expect(second).not.toHaveProperty('text'); // metadata only — no turn text
  });

  it('judge_completed carries ok and, on failure, the typed error_kind', () => {
    const lines: string[] = [];
    const obs = new JsonlObs((line) => lines.push(line));
    obs.trace({ kind: 'judge_completed', debate_id: 'd1', ok: true });
    obs.trace({ kind: 'judge_completed', debate_id: 'd1', ok: false, error_kind: 'parse_error' });

    const [ok, bad] = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(ok!.ok).toBe(true);
    expect(ok).not.toHaveProperty('error_kind');
    expect(bad!.ok).toBe(false);
    expect(bad!.error_kind).toBe('parse_error');
  });
});

describe('RedactingObs', () => {
  const policy: RedactionPolicy = { patterns: [{ match: 'secret' }] };

  it('masks the topic of a debate_started record before delegating', () => {
    const lines: string[] = [];
    const obs = new RedactingObs(new JsonlObs((line) => lines.push(line)), policy);
    obs.trace({ kind: 'debate_started', debate_id: 'd1', topic: 'a secret topic', genre: 'philosophy' });
    const rec = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(rec.topic).toBe('a [REDACTED] topic');
    expect(rec.kind).toBe('debate_started');
  });

  it('passes non-topic records through unchanged (no content to mask)', () => {
    const lines: string[] = [];
    const obs = new RedactingObs(new JsonlObs((line) => lines.push(line)), policy);
    obs.trace({
      kind: 'turn_accepted',
      debate_id: 'd1',
      round: 1,
      role_key: 'debater_a',
      attempt: 1,
      usage: { input_tokens: 3, output_tokens: 4, cost: null },
    });
    const rec = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(rec.kind).toBe('turn_accepted');
    expect(rec.attempt).toBe(1);
  });

  it('enabled mirrors the inner sink', () => {
    expect(new RedactingObs(new JsonlObs(), policy).enabled).toBe(true);
    expect(new RedactingObs(NOOP_OBS, policy).enabled).toBe(false);
  });

  it('never mutates the record it received', () => {
    const obs = new RedactingObs(new JsonlObs(() => {}), policy);
    const record: TraceEvent = {
      kind: 'debate_started',
      debate_id: 'd1',
      topic: 'secret',
      genre: 'philosophy',
    };
    obs.trace(record);
    expect((record as { topic: string }).topic).toBe('secret');
  });
});
