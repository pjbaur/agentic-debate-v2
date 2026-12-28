# STATE - recovery checkpoint

**Loop 2 of 5 (hard maximum, project-wide).** Never reset by compaction, restarts, model or worktree changes. UI hill climbing happens inside these five loops.

- Branch `renaissance/product-experiment` (from `main` 9b2a771), main checkout. No pushes, no merge to `main`, no paid application calls (`run`, `live`, `resume`, `rejudge`, `smoke`) without the owner's approval.
- Scratch root `$S`: /private/tmp/claude-501/-Users-paulbaur-projects-agentic-debate-v2/844d6e01-2000-48f9-89e3-ddca686e5447/scratchpad
- Baseline worktree: `$S/site-k7` (detached 9b2a771; recreate with `git worktree add --detach`).
- Research reports: `$S/research/*/REPORT.md`; UX prototype `$S/research/ux/prototype.html`; loop 1 experiment `$S/exp1`.

## Spec amendment 9A - UI Council (owner, during loop 1)
Three families judge rendered screens: `claude-opus-5-6` (claudeAgent), `glm-5.4` (zai instance; OpenCode is disabled here; test its vision first), `gpt-6.3-astra` (codex).
Fresh read-only threads. Reviewers never get scores, other reviews, author, iteration or targets. Rubric, schedule and director-only rules: `ui-council/rubric.md`.
Schedule: baseline C+G+O; loops 1, 2, 4 C+G; loops 3, 5 C+G+O. Blind A/B pairs, order randomised per reviewer. Classify findings; do not implement everything. Checkpoint the best version each loop.
Keep `ui-council/scorecard.md` and `retrospective.md`; final visual comparison report. Stop early if two iterations show no progress.

## Live calls
The owner said yes to a few real model calls to verify live debates, but named Z.AI with `glm-5.4` (2026-12-28). No spending limit confirmed yet; $1 was suggested. Make none until the limit is confirmed.
The default model change is on `renaissance/glm-5-4` (needs pi-ai 1.10.0; 666 tests pass). Merge it and run `npm install` after the engine thread has finished, because its checkout may share node_modules.
They are for loop 4 or 5 verification only, never for generating the library.

## Direction
See PRODUCT.md and DECISIONS.md. Name: Last Word. Flagship: Hold Them to It.

## Loop 1: closed
Baseline median 3.46, prototype median 7.38 (ui-council/scorecard.md). Prototype snapshot: `ui-council/loop-01/prototype.html`; it needs `$S/proto/data/*.json`.
Defect batch 1 merged (665 tests). Working copy of the page: `$S/proto/index.html`.

## Loop 2: running
Objective: the flagship in the real engine and one connected journey from `debate play`.
1. Engine (new worktree thread): migration, events, format, floor, fork, answer, final lines, epilogue, projection. CONTRACT.md is the spec.
2. Page (thread B, in `$S/proto`): the loop 1 decisions table in the scorecard.
3. Dilemmas (thread C): DONE, `$S/content/dilemmas.json`: 7 dilemmas, floor_guide, opening_guide. Open with `phone`. Key insight: a case must harm someone the rule was meant to protect, not the speaker.
4. After 1: server, library and `play` command; record debates through the real engine with the file relay (no billed application calls).
5. Codex review of 1 and 4. Run and inspect. Claude + GLM reviews; paired choices in a separate fresh thread.
