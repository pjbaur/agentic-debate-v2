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
