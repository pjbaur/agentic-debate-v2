import { describe, it, expect } from 'vitest';
import { aggregateRfd } from '@/roles/judge.js';
import { kpiSum } from '@/protocol/stats.js';
import type { Kpis, Rfd } from '@/events/types.js';

const KEYS = ['clash', 'impact', 'framework_integrity'] as const;
const k = (clash: number, impact: number, framework_integrity: number): Kpis => ({ clash, impact, framework_integrity });
const rfd = (a: Kpis, b: Kpis): Rfd => ({ debater_a: a, debater_b: b, rationale: 'r' });
const rawTotal = (panel: Rfd[], side: 'debater_a' | 'debater_b'): number =>
  panel.reduce((acc, r) => acc + kpiSum(r[side]), 0);

/** Seeded PRNG (mulberry32) so a failing panel is reproducible. */
function prng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Check every property of one panel; returns a description of the first breach. */
function breach(panel: Rfd[]): string | null {
  const out = aggregateRfd(panel);
  const want = Math.sign(rawTotal(panel, 'debater_a') - rawTotal(panel, 'debater_b'));
  const got = Math.sign(kpiSum(out.debater_a) - kpiSum(out.debater_b));
  if (got !== want) return `winner ${got} != ${want}`;
  for (const side of ['debater_a', 'debater_b'] as const) {
    for (const key of KEYS) {
      const mean = panel.reduce((acc, r) => acc + r[side][key], 0) / panel.length;
      const v = out[side][key];
      if (!Number.isInteger(v) || v < 1 || v > 5) return `${side}.${key}=${v} out of range`;
      if (v !== Math.floor(mean) && v !== Math.ceil(mean)) return `${side}.${key}=${v} strays from mean ${mean}`;
    }
  }
  return null;
}

describe('aggregateRfd — the aggregate never contradicts the judges', () => {
  it('three judges at 10-9 for A do not become a 9-10 loss', () => {
    const panel = [
      rfd(k(4, 3, 3), k(2, 3, 4)),
      rfd(k(3, 4, 3), k(3, 2, 4)),
      rfd(k(3, 3, 4), k(3, 3, 3)),
    ];
    const out = aggregateRfd(panel);
    expect(kpiSum(out.debater_a)).toBeGreaterThan(kpiSum(out.debater_b));
    expect(breach(panel)).toBeNull();
  });

  it('holds over many random panels, including close and tied ones', () => {
    const rand = prng(1234);
    const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
    for (let i = 0; i < 40_000; i++) {
      // Half the panels use a narrow score band, which is where rounding flips.
      const [lo, hi] = i % 2 === 0 ? [1, 5] : [3, 4];
      const panel = Array.from({ length: int(2, 7) }, () =>
        rfd(k(int(lo, hi), int(lo, hi), int(lo, hi)), k(int(lo, hi), int(lo, hi), int(lo, hi))),
      );
      const problem = breach(panel);
      if (problem !== null) throw new Error(`panel ${i}: ${problem} ${JSON.stringify(panel)}`);
    }
  });

  it('is deterministic and symmetric under swapping the sides', () => {
    const panel = [rfd(k(4, 3, 3), k(2, 3, 4)), rfd(k(3, 4, 3), k(3, 2, 4)), rfd(k(3, 3, 4), k(3, 3, 3))];
    const swapped = panel.map((r) => rfd(r.debater_b, r.debater_a));
    const out = aggregateRfd(panel);
    expect(aggregateRfd(panel)).toEqual(out);
    expect(aggregateRfd(swapped).debater_a).toEqual(out.debater_b);
    expect(aggregateRfd(swapped).debater_b).toEqual(out.debater_a);
  });
});
