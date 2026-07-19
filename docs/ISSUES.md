# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

## Post-gate / out of core scope

- **Uncaught provider throw leaves a debate `running` with no terminal event.**
  A real network error from a debater or judge call propagates out of
  `runDebate` without a `debate_failed`/`debate_aborted` event, so the debate is
  stuck `running`. Design-intended for the core; resolved by post-gate debate
  resumption (append-only recovery), which is explicitly out of core scope.

## Test hygiene

- **`tests/config/_runtime.ts` `runWith` does not `store.close()` the `:memory:`
  handle** in five config runtime tests: `judge_enabled.test.ts` accounts for
  two (both of its runtime-effect cases), and `max_rounds.test.ts`,
  `max_retries_per_turn.test.ts`, and `model.test.ts` account for one each.
  (`max_turn_length.test.ts` and `turn_timeout_ms.test.ts` already close theirs.)
  Non-blocking (the process exit reclaims the handles).

## Cosmetic

- `roles/judge.ts` `first.path || '/'` is dead-defensive (a TypeBox error path is
  never empty here).
- `llm/pi.ts` calls `getDefaultModels()` twice per default-dependency assignment;
  it is memoized, so this is harmless.
- Several config runtime tests assert the mechanism but not the final terminal
  state; the terminal state is covered in aggregate by the acceptance suite.
