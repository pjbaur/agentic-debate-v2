# STATE - recovery checkpoint

**Loop 1 of 5 (hard maximum, project-wide).** Never reset by compaction, restarts, model or worktree changes. UI hill climbing happens inside these five loops.

- Branch `renaissance/product-experiment` (from `main` 9b2a771), main checkout. No pushes, no merge to `main`, no paid application calls (`run`, `live`, `resume`, `rejudge`, `smoke`) without the owner's approval.
- Scratch root `$S`: /private/tmp/claude-501/-Users-paulbaur-projects-agentic-debate-v2/844d6e01-2000-48f9-89e3-ddca686e5447/scratchpad
- Baseline worktree: `$S/site-k7` (detached 9b2a771; recreate with `git worktree add --detach`).
- Research reports: `$S/research/*/REPORT.md`; UX prototype `$S/research/ux/prototype.html`; loop 1 experiment `$S/exp1`.

## Spec amendment 9A - UI Council (owner, during loop 1)
Three families judge rendered screens: `claude-opus-5-6` (claudeAgent), `glm-5.4` (zai instance; OpenCode is disabled here; test its vision first), `gpt-6.3-astra` (codex).
Fresh read-only threads. Reviewers never get scores, other reviews, author, iteration or targets. Rubric, schedule and director-only rules: `ui-council/rubric.md`.
Schedule: baseline C+G+O; loops 1, 2, 4 C+G; loops 3, 5 C+G+O. Blind A/B pairs, order randomised per reviewer. Classify findings; do not implement everything. Checkpoint the best version each loop.
Keep `ui-council/scorecard.md` and `retrospective.md`; final visual comparison report. Stop early if two iterations show no progress.

## Direction
See PRODUCT.md and DECISIONS.md. Name: Last Word. Flagship: Hold Them to It.

## Loop 1 status
Done: research and challenge round, relay experiment (EVALUATION.md), contract (CONTRACT.md), defect batch 1 merged (27f6edc, 665 tests),
baseline reviews from Claude and GPT (ui-council/scorecard.md; verbatim text in `$S/council/saved/`).
Open: GLM baseline review (thread "Design review k7 (2)"); Director's inspection of the prototype.
Prototype: delivered by thread B at `$S/proto/index.html`, not yet inspected by the Director or the council. B reports the full journey, keyboard-only
run, reload and failure screens working; "takes it back" tested only with altered data, one challengeable speaker, no screen reader or phone.
BLOCKED: the owner's permission prompt declined the Director's command that read `index.html` and requested http://127.0.0.1:8790/. Asked the owner; do not
reach either by another route until answered.
Then: capture three viewports, fresh anonymous packet (pin Node 22 path in its start script; ask reviewers to save the review to a file),
blind Claude + GLM review with A/B against baseline on the same `slice` debate, synthesis, loop report.
Do not edit packet k7 while the GLM reviewer is reading it.

## Loop 2 plan
Order: migration and new events, then format/fork/floor/answer/final lines/epilogue in the engine, then server and library, then UI. See CONTRACT.md.
