import type { RoleKey } from '../events/enums.js';
import type { DebateCompletedPayload } from '../events/types.js';

/** The usage summary carried by every terminal event. Derived from the schema. */
export type UsageSummary = DebateCompletedPayload['usage_summary'];

interface Tokens {
  input_tokens: number;
  output_tokens: number;
}

/**
 * Accumulates per-role token counts and a global LLM call count across a debate,
 * producing the usage_summary the terminal event carries. Token counts only —
 * there is no cost in the core.
 */
export class UsageTracker {
  private readonly byRole: Record<RoleKey, Tokens> = {
    debater_a: { input_tokens: 0, output_tokens: 0 },
    debater_b: { input_tokens: 0, output_tokens: 0 },
    judge: { input_tokens: 0, output_tokens: 0 },
  };
  private callCount = 0;

  /** Record a completed call's usage against a role. */
  record(role: RoleKey, usage: Tokens): void {
    this.callCount += 1;
    this.byRole[role].input_tokens += usage.input_tokens;
    this.byRole[role].output_tokens += usage.output_tokens;
  }

  /** Record a call that produced no usable result (e.g. a timed-out turn). */
  recordCallOnly(): void {
    this.callCount += 1;
  }

  /** Overwrite the accumulator from a prior summary — used to resume a debate
   *  so the final terminal event covers the whole run, not just the resumed part. */
  seedFrom(summary: UsageSummary): void {
    this.byRole.debater_a = { ...summary.by_role.debater_a };
    this.byRole.debater_b = { ...summary.by_role.debater_b };
    this.byRole.judge = { ...summary.by_role.judge };
    this.callCount = summary.llm_call_count;
  }

  summary(): UsageSummary {
    return {
      total: {
        input_tokens:
          this.byRole.debater_a.input_tokens +
          this.byRole.debater_b.input_tokens +
          this.byRole.judge.input_tokens,
        output_tokens:
          this.byRole.debater_a.output_tokens +
          this.byRole.debater_b.output_tokens +
          this.byRole.judge.output_tokens,
      },
      by_role: {
        debater_a: { ...this.byRole.debater_a },
        debater_b: { ...this.byRole.debater_b },
        judge: { ...this.byRole.judge },
      },
      llm_call_count: this.callCount,
    };
  }
}
