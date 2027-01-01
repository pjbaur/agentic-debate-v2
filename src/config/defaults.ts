import type { ConfigSnapshot } from '../events/types.js';

/**
 * Per-role model identifiers. Format is "provider/model" (see the LLM port).
 * The default provider is Z.AI's glm-5.4, matching the design's default LLM.
 */
export interface ModelConfig {
  debater_a: string;
  debater_b: string;
  judge: string;
  /** Model for the optional moderator LLM judgment calls (Phase 8). */
  moderator: string;
  /** Writes the words to the loser of `last_word_v2` and later. Left out: the judge's model. */
  advice?: string;
}

/** A raw, user-supplied config: every field optional, filled from defaults. */
export interface RawConfig {
  max_rounds?: number;
  max_retries_per_turn?: number;
  turn_timeout_ms?: number;
  max_turn_length?: number;
  judge_enabled?: boolean;
  /** Opt-in (Phase 9): number of judges on the panel. `1` (the default) is the
   *  pre-Phase-9 single judge — byte-identical stream (one call, one
   *  final_result_recorded.rfd, no per-judge events). `>1` runs N judges whose
   *  per-judge RFDs (`judge_result_recorded` / `judge_result_failed`) are
   *  aggregated into the single `final_result_recorded.rfd`. Inert without
   *  `judge_enabled`. */
  judge_count?: number;
  /** Opt-in (Phase 8): enable the moderator LLM judgment layer. When true the
   *  engine makes a moderator call after each accepted turn to detect stalls.
   *  Off by default → no moderator call, byte-identical stream. */
  moderator_enabled?: boolean;
  /** Opt-in (Phase 8b): after a detected stall (requires moderator_enabled), the
   *  moderator authors a curveball question → a curveball_injected event. Off by
   *  default → no curveball call, byte-identical stream. Inert without
   *  moderator_enabled (no stalls are ever detected). */
  question_round_enabled?: boolean;
  /** Opt-in (Phase 6): append the per-genre hint to the debater + judge system
   *  prompts. Off by default, so prompts are byte-identical to the pre-flag run. */
  genre_hints_enabled?: boolean;
  /** Opt-in (Phase 7): append the strict-core-text instruction to the debater +
   *  judge system prompts. Off by default → byte-identical to the pre-flag run. */
  strict_core_text_only?: boolean;
  /** Opt-in (Phase 7): append the modern-context instruction to the debater +
   *  judge system prompts. Off by default → byte-identical to the pre-flag run. */
  apply_modern_context?: boolean;
  /** Opt-in (Phase C): append a digest of the persona's OWN prior debates to that
   *  debater's system prompt. Off by default → no cross-debate query, no snapshot,
   *  byte-identical to the pre-flag run. */
  persona_memory_enabled?: boolean;
  model?: Partial<ModelConfig>;
}

const DEFAULT_MODEL = 'zai/glm-5.4';

/**
 * The values a debate runs with when the caller specifies nothing. Every
 * field here is one the core loop reads; there are no dormant knobs.
 */
export const CONFIG_DEFAULTS: ConfigSnapshot = {
  max_rounds: 3,
  max_retries_per_turn: 2,
  turn_timeout_ms: 60_000,
  max_turn_length: 4_000,
  judge_enabled: true,
  judge_count: 1,
  moderator_enabled: false,
  question_round_enabled: false,
  genre_hints_enabled: false,
  strict_core_text_only: false,
  apply_modern_context: false,
  persona_memory_enabled: false,
  model: {
    debater_a: DEFAULT_MODEL,
    debater_b: DEFAULT_MODEL,
    judge: DEFAULT_MODEL,
    moderator: DEFAULT_MODEL,
  },
};
