# BACKLOG

Weighted score: value 25, entertainment 20, repeat 15, difference 15, time to delight 10, feasibility 10, cost 5.
The scores are the director's judgement, not user research.

| Candidate | Val | Ent | Rep | Dif | Time | Feas | Cost | Score | Conf. | Smallest test |
|---|---|---|---|---|---|---|---|---|---|---|
| Hold Them to It (challenge, reckoning, retry) | 9 | 9 | 8 | 9 | 9 | 7 | 7 | **8.6** | med | loop 1 relay experiment |
| Assigned sides + short beats | 9 | 8 | 7 | 5 | 9 | 9 | 9 | **7.9** | high | same |
| Reading room (sentence pacing, marks, ballot) | 8 | 8 | 6 | 7 | 9 | 8 | 10 | **7.8** | med | UX prototype |
| Recorded library, free first session | 8 | 7 | 6 | 5 | 10 | 8 | 10 | **7.4** | high | ship four |
| Last five words against theirs | 7 | 8 | 8 | 8 | 6 | 8 | 9 | **7.6** | low | read the generated ones |
| Ask your own question (live) | 9 | 8 | 9 | 5 | 5 | 6 | 4 | **7.3** | med | needs approval to run live |
| Verdict that names the crux and best line | 7 | 7 | 5 | 6 | 6 | 8 | 8 | 6.6 | med | loop 1 |
| Secret Orders | 7 | 9 | 7 | 9 | 7 | 5 | 6 | 7.4 | low | relay experiment later |
| Petty Court (two humans) | 7 | 9 | 6 | 7 | 5 | 5 | 6 | 6.8 | low | - |
| Masked Thinkers (daily) | 6 | 7 | 8 | 7 | 8 | 5 | 6 | 6.8 | low | - |
| The Swing (when did you move) | 6 | 6 | 6 | 6 | 7 | 8 | 10 | 6.5 | med | - |
| Whisper / Cornerman | 6 | 6 | 6 | 7 | 6 | 6 | 5 | 6.1 | low | - |

## After loop 5
Open, in the order the Director would take them.

1. **Plainer speeches.** Two reviewers in every loop: maxims, sentences that need decoding, a judge who writes in shorthand. Needs new recordings.
2. **A shorter ending.** Verdict, reason, poster and one next step on the first screen, history below (all three reviewers, loop 5).
3. **Watch five people play.** Nobody but machines has judged this.
4. More dilemmas, and motions both sides can win: in four of nine the same side always does.
5. Let the visitor dispute a bet when the answer is borderline (GPT, loop 5).
6. A plain choice between "runs by itself" and "read at your own pace" in the first speech (GPT, loop 5).
7. Bars and sides that look more like buttons (Claude, GLM).
8. Safari, Firefox, a real phone, a screen reader. Typefaces ship with macOS only; elsewhere the page falls back.
9. Live cases can turn dark for a light motion: one asked about a violent husband under a question on group photos.
10. The other formats below: Secret Orders, Masked Thinkers, Petty Court.

Smaller technical items: docs/ISSUES.md.

## Must fix (found in loop 1; all fixed)
1. `debate live` cannot start: wrong page path. 2. Live page merges turns and hides names and verdict.
3. Panel rounding can hand a unanimous loser the win. 4. `SchemaDriftError` makes any new event type lock out old databases.
5. Two runners on one debate corrupt it. 6. Judge and moderator calls have no deadline.
7. Provider error text can be accepted as a turn; truncated replies too. 8. Retries repeat the same request without a reason.
9. A curveball can fire after the last turn. 10. README calls the paid smoke run "no-spend".
11. Observer exceptions can fail a debate. 12. Unknown CLI commands exit 0 in silence; no `list`.
