# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

- **Cross-session memory** — deferred on the original post-gate list (design
  spec "Out, deferred past the gate") but dropped from SPEC/CLAUDE tracking
  when the other post-gate items landed. Still unbuilt; needs its own
  decision → brainstorm → spec cycle if picked up.
- **Cross-genre debates + `debate-configs/` mechanism** — scoped out in the
  design spec (line 150); dropped from tracking, never built. The core ships
  two genres but a debate is single-genre.
- **Judge re-run on failure (append-only)** — scoped out in the design spec
  (line 113). Phase 9's panel made a single judge failure non-fatal
  (`judge_result_failed`), but re-running a failed judge append-only after
  `judge_evaluation_failed` still does not exist.
