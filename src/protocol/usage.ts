import type { RoleKey } from '../events/enums.js';
import type { DebateCompletedPayload } from '../events/types.js';

/** The usage summary carried by every terminal event. Derived from the schema. */
export type UsageSummary = DebateCompletedPayload['usage_summary'];

interface Tokens {
  input_tokens: number;
  output_tokens: number;
}

/** A call's usage as handed to `record`: tokens plus an optional cost. `cost`
 *  is the provider-computed USD total; omitted/null (fixture ports, unpriced
 *  models) contributes 0 to the aggregate. */
interface CallUsage extends Tokens {
  cost?: number | null;
}

/**
 * Accumulates per-role token counts, a per-role cost, and a global LLM call
 * count across a debate, producing the usage_summary the terminal event carries.
 * The aggregate cost is a well-defined number: a null/absent call cost
 * contributes 0.
 */
export class UsageTracker {
  private readonly byRole: Record<RoleKey, Tokens & { cost: number }> = {
    debater_a: { input_tokens: 0, output_tokens: 0, cost: 0 },
    debater_b: { input_tokens: 0, output_tokens: 0, cost: 0 },
    judge: { input_tokens: 0, output_tokens: 0, cost: 0 },
    moderator: { input_tokens: 0, output_tokens: 0, cost: 0 },
  };
  private callCount = 0;

  /** Record the usage of a completed call, or the sum of several, against a role. */
  record(role: RoleKey, usage: CallUsage, calls = 1): void {
    this.callCount += calls;
    this.byRole[role].input_tokens += usage.input_tokens;
    this.byRole[role].output_tokens += usage.output_tokens;
    this.byRole[role].cost += usage.cost ?? 0;
  }

  /** Record a call that produced no usable result (e.g. a timed-out turn). */
  recordCallOnly(): void {
    this.callCount += 1;
  }

  /** Overwrite the accumulator from a prior summary — used to resume a debate
   *  so the final terminal event covers the whole run, not just the resumed part. */
  seedFrom(summary: UsageSummary): void {
    this.byRole.debater_a = {
      input_tokens: summary.by_role.debater_a.input_tokens,
      output_tokens: summary.by_role.debater_a.output_tokens,
      cost: summary.by_role.debater_a.cost ?? 0,
    };
    this.byRole.debater_b = {
      input_tokens: summary.by_role.debater_b.input_tokens,
      output_tokens: summary.by_role.debater_b.output_tokens,
      cost: summary.by_role.debater_b.cost ?? 0,
    };
    this.byRole.judge = {
      input_tokens: summary.by_role.judge.input_tokens,
      output_tokens: summary.by_role.judge.output_tokens,
      cost: summary.by_role.judge.cost ?? 0,
    };
    this.byRole.moderator = {
      input_tokens: summary.by_role.moderator?.input_tokens ?? 0,
      output_tokens: summary.by_role.moderator?.output_tokens ?? 0,
      cost: summary.by_role.moderator?.cost ?? 0,
    };
    this.callCount = summary.llm_call_count;
  }

  summary(): UsageSummary {
    return {
      total: {
        input_tokens:
          this.byRole.debater_a.input_tokens +
          this.byRole.debater_b.input_tokens +
          this.byRole.judge.input_tokens +
          this.byRole.moderator.input_tokens,
        output_tokens:
          this.byRole.debater_a.output_tokens +
          this.byRole.debater_b.output_tokens +
          this.byRole.judge.output_tokens +
          this.byRole.moderator.output_tokens,
        cost:
          this.byRole.debater_a.cost +
          this.byRole.debater_b.cost +
          this.byRole.judge.cost +
          this.byRole.moderator.cost,
      },
      by_role: {
        debater_a: { ...this.byRole.debater_a },
        debater_b: { ...this.byRole.debater_b },
        judge: { ...this.byRole.judge },
        moderator: { ...this.byRole.moderator },
      },
      llm_call_count: this.callCount,
    };
  }
}
