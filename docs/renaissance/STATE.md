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

## Live calls (approved 2026-12-28)
Owner: Z.AI, model `glm-5.4`, on the Max coding plan ("nowhere near the limits, go nuts"). pi-ai sends Z.AI calls to the coding-plan endpoint. Never activate paid overages or API billing; stop if
a call reports a quota or balance problem. The key is `ZAI_API_KEY` in the owner's login shell: run live commands through `zsh -lic '...'`; never print it or write it anywhere.
The default model change is on `renaissance/glm-5-4` (55ce413, pi-ai 1.10.0, 666 tests). Merge it and run `npm install` after the engine thread has finished.
Early live test of the format with GLM-5.4: `$S/exp2`.

## Direction
See PRODUCT.md and DECISIONS.md. Name: Last Word. Flagship: Hold Them to It.

## Loop 1: closed
Baseline median 3.46, prototype median 7.38 (ui-council/scorecard.md). Prototype snapshot: `ui-council/loop-01/prototype.html`; it needs `$S/proto/data/*.json`.
Defect batch 1 merged (665 tests). Working copy of the page: `$S/proto/index.html`.

## Loop 2: running

Done and merged: engine `last_word_v1` with cancellation, floor retry and the 12 fixes from the Codex review; `debate play` / `debate record`; the page (`src/server/play.html`); seven recorded dilemmas, 35 timelines, in `recordings/` (opener: the bad novel). Suite: 912 passed at c1e768c, tsc clean.

Judge fairness (EVALUATION.md): glm-5.4 favours the name TWO, so each debate is read twice with the names exchanged (`mergeVerdicts`). The library was judged again with that judge.

Live path played in a browser with glm-5.4: own topic, own case, verdict, no errors.

Out for review (completions wake the Director; key in scratch `council/key-loop2.json`, never shown to reviewers): page reviews w2-r1 (Claude) and x6-r2 (GLM), pairs y1 (Claude) and z4 (GLM), server code review (Codex).

Then: synthesis, fixes that are defects, scorecard, loop 2 report.
