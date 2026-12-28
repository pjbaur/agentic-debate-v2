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
Objective: the flagship in the real engine and one connected journey from `debate play`.
1. Engine: merged at 64fca95 (case and answer prompts, floor retry, cancellation; abort proven against the real provider). The engine played all five "novel" timelines live, see EVALUATION.md. Codex (gpt-6.3-astra) reviewed 9b2a771..64fca95: 13 reproduced findings (5 high), none critical; sent to the engine thread, merge its branch again when it reports. Decisions: classic default model and empty-reply feedback changed on purpose (#9); a fork and its parent are pruned together (#11). `rejudgeDebate` has no `signal`. Full suite on this branch not rerun since the merge (engine branch: 802 passed).
2. Page (thread B, `$S/proto/index.html`): all follow-ups done; Director fixed four faults found on real engine data (a fork has no floor of its own, model names, rule capitals). Final copy goes to `src/server/play.html`.
3. Dilemmas: done, `content/dilemmas.json`.
4. Server, library, `play`, `record`: merged (a0968e9, page 85fe547); 872 tests pass, tsc clean, SCHEMA.md unchanged. `record` is running live into scratch (`$S/rec`, `$S/rec.db`, log `$S/rec.log`); rerun the same command to continue it. Read every debate, then copy to `recordings/`. Page thread is adding "pick up an interrupted debate" in `$S/proto/index.html`; copy to `src/server/play.html` when it reports.
5. Then: Director runs `debate record` live with glm-5.4 (35 timelines at most), reads the debates, commits `recordings/`.
6. Then: Codex review of engine and server; Claude + GLM page reviews, and paired choices in separate fresh threads. Loop 2 report.
