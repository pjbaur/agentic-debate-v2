import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith, RFD } from './_runtime.js';
import {
  resolvePromptFlags,
  MODERN_CONTEXT_MARKER,
  STRICT_CORE_TEXT_MARKER,
} from '@/roles/debater.js';

// apply_modern_context (Phase 7) is an opt-in extension flag: when true the
// engine appends the modern-context instruction to the debater + judge SYSTEM
// prompts; when false (the default) prompts are byte-identical to the pre-flag
// run. Mirror of strict_core_text_only.
describe('apply_modern_context', () => {
  it('accepts true', () => {
    expect(validateConfig({ apply_modern_context: true }).apply_modern_context).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ apply_modern_context: false }).apply_modern_context).toBe(false);
  });
  it('defaults to false when absent', () => {
    expect(validateConfig({}).apply_modern_context).toBe(false);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ apply_modern_context: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});

// The anti-theater block: the flag must provably reach a port call. It rides
// config, so setting it in config is the SOLE cause. Off → no request carries
// the instruction; on → every debater + judge request system prompt carries it.
describe('apply_modern_context — runtime effect', () => {
  it('off: no debater or judge request carries the instruction', async () => {
    const { port } = await runWith(
      { apply_modern_context: false, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    for (const call of port.calls) {
      expect(call.system).not.toContain(MODERN_CONTEXT_MARKER);
    }
  });

  it('on: every debater and judge request system prompt carries the instruction', async () => {
    const { port } = await runWith(
      { apply_modern_context: true, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const roles = port.calls.map((c) => c.role).sort();
    expect(roles).toEqual(['debater_a', 'debater_b', 'judge']);
    for (const call of port.calls) {
      expect(call.system).toContain(MODERN_CONTEXT_MARKER);
    }
  });

  it('on does NOT pull in the unrelated strict-core-text instruction', async () => {
    // Flags are independent: modern-context on alone must not emit the strict body.
    const { port } = await runWith(
      { apply_modern_context: true, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    for (const call of port.calls) {
      expect(call.system).not.toContain(STRICT_CORE_TEXT_MARKER);
    }
  });
});

describe('apply_modern_context — resolution', () => {
  it('on: resolves a non-null body containing the marker', () => {
    const cfg = validateConfig({ apply_modern_context: true });
    const flags = resolvePromptFlags(cfg);
    expect(flags.modernContext).not.toBeNull();
    expect(flags.modernContext).toContain(MODERN_CONTEXT_MARKER);
    expect(flags.strictCoreText).toBeNull();
  });

  it('off: resolves null', () => {
    const cfg = validateConfig({ apply_modern_context: false });
    expect(resolvePromptFlags(cfg).modernContext).toBeNull();
  });

  it('both flags on: resolves two independent non-null bodies', () => {
    const cfg = validateConfig({ strict_core_text_only: true, apply_modern_context: true });
    const flags = resolvePromptFlags(cfg);
    expect(flags.strictCoreText).toContain(STRICT_CORE_TEXT_MARKER);
    expect(flags.modernContext).toContain(MODERN_CONTEXT_MARKER);
  });
});
