import { describe, it, expect } from 'vitest';
import { validateConfig, ConfigValidationError } from '@/config/validate.js';
import { runWith, RFD } from './_runtime.js';
import {
  resolvePromptFlags,
  STRICT_CORE_TEXT_MARKER,
  MODERN_CONTEXT_MARKER,
} from '@/roles/debater.js';

// strict_core_text_only (Phase 7) is an opt-in extension flag: when true the
// engine appends the strict-core-text instruction to the debater + judge SYSTEM
// prompts; when false (the default) prompts are byte-identical to the pre-flag
// run. Unlike genre_hints, the instruction body is a constant of the flag, so
// there is no separate snapshot/CLI-resolver — config carries the flag and the
// engine resolves it. Both modes are first-class.
describe('strict_core_text_only', () => {
  it('accepts true', () => {
    expect(validateConfig({ strict_core_text_only: true }).strict_core_text_only).toBe(true);
  });
  it('accepts false', () => {
    expect(validateConfig({ strict_core_text_only: false }).strict_core_text_only).toBe(false);
  });
  it('defaults to false when absent', () => {
    expect(validateConfig({}).strict_core_text_only).toBe(false);
  });
  it('rejects a non-boolean', () => {
    expect(() => validateConfig({ strict_core_text_only: 'yes' as unknown as boolean })).toThrow(
      ConfigValidationError,
    );
  });
});

// The anti-theater block: the flag must provably reach a port call, not merely
// validate. Because the flag rides config (the engine resolves it via
// resolvePromptFlags), setting it in config is the SOLE cause — no separately-
// passed param can take the credit. Off → no request carries the instruction;
// on → every debater + judge request system prompt carries it.
describe('strict_core_text_only — runtime effect', () => {
  it('off: no debater or judge request carries the instruction', async () => {
    const { port } = await runWith(
      { strict_core_text_only: false, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    for (const call of port.calls) {
      expect(call.system).not.toContain(STRICT_CORE_TEXT_MARKER);
    }
  });

  it('on: every debater and judge request system prompt carries the instruction', async () => {
    const { port } = await runWith(
      { strict_core_text_only: true, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    const roles = port.calls.map((c) => c.role).sort();
    expect(roles).toEqual(['debater_a', 'debater_b', 'judge']);
    for (const call of port.calls) {
      expect(call.system).toContain(STRICT_CORE_TEXT_MARKER);
    }
  });

  it('on does NOT pull in the unrelated modern-context instruction', async () => {
    // Flags are independent: strict on alone must not emit the modern-context body.
    const { port } = await runWith(
      { strict_core_text_only: true, max_rounds: 1 },
      { debater_a: [{ text: 'A' }], debater_b: [{ text: 'B' }], judge: [{ text: RFD }] },
    );
    for (const call of port.calls) {
      expect(call.system).not.toContain(MODERN_CONTEXT_MARKER);
    }
  });
});

// The flag's OWN causal effect at the resolution layer: config flag → instruction
// body. This pins that resolvePromptFlags is the bool→body mapping the engine
// uses, independent of the full run.
describe('strict_core_text_only — resolution', () => {
  it('on: resolves a non-null body containing the marker', () => {
    const cfg = validateConfig({ strict_core_text_only: true });
    const flags = resolvePromptFlags(cfg);
    expect(flags.strictCoreText).not.toBeNull();
    expect(flags.strictCoreText).toContain(STRICT_CORE_TEXT_MARKER);
    // the other flag stays null
    expect(flags.modernContext).toBeNull();
  });

  it('off: resolves null', () => {
    const cfg = validateConfig({ strict_core_text_only: false });
    expect(resolvePromptFlags(cfg).strictCoreText).toBeNull();
  });
});
