# STATE - recovery checkpoint

**CLOSED. Five of five loops are used (hard maximum, project-wide): there is no sixth.** Never reset by compaction, restarts, model or worktree changes. UI hill climbing happens inside these five loops.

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

## Loop 2: closed
Application: engine `last_word_v1`, `debate play` / `record`, page `src/server/play.html`, nine recorded dilemmas (41 timelines). Median 7.70 (scorecard). Codex review: 12 findings, all fixed. Suite 945 passed at 8b376a3, tsc clean.
Live path played in a browser with glm-5.4: own topic, own case, verdict, no errors. Judge fairness: EVALUATION.md.

## Loop 3: closed (tag `renaissance-loop-3`)
Second half, form, poster, dilemma wall, pace, content, nine dilemmas (41 timelines). Median 7.79 (GPT 7.79, Claude 7.48, GLM 8.14) for version bf86e17, before the fixes. All three prefer it to loop 2.
Suite 945 passed at b85e6b1, tsc clean, schema unchanged, page checks passed.

## Loop 4: closed (tag `renaissance-loop-4`)
Fewer steps, one vocabulary, answers that fit, eleven page faults, old read-only databases, returning visitor, live crash test. Median 7.64 (Claude 7.78, GLM 7.50) for 31ecdeb, before the last fixes.

## Loop 5: closed (tag `renaissance-loop-5`)
Final council median 8.02 (Claude 7.84, GLM 8.02, GPT 8.11) for 0b24112; all three prefer it to loop 3 and to the original. Final code review
(GPT): 11 findings, all fixed in de5de00, each with a test. 955 tests, 85 page checks, one live debate with a crash in the middle.
Report: FINAL-REPORT.md. Visual comparison: ui-council/retrospective.md. What is left: BACKLOG.md, "After loop 5", and docs/ISSUES.md.
Merged into the local `main` on 28 December 2026 at the owner's request. Pushing is still the owner's decision. The branches of finished delegate threads are kept.
