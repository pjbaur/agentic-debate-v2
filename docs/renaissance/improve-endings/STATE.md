# STATE - improvement cycle improve-endings

- **Workflow type:** improve. **Mode:** auto. **Run ID:** improve-endings. **Parent run:** `renaissance/product-experiment` (closed, five of five loops; its files are not changed).
- **Case 2:** the parent run is closed and reported. This thread took the "endings" part of its backlog item 1 and delivered 19bdb02, which is in `plainer-speech` as 35431a6.
- **Objective:** Last Word debates (`last_word_v2`) end with two people who still disagree about something real, in plain words, without the endings turning into a formula.
- **Base:** `plainer-speech` 6d64640. **Branch:** `improve-endings`, worktree `plainer-speech-endings-14d06602eae5c14d`. No push, no merge.
- **Loop:** 1 of 5 (reserved). **Phase:** two writers, each in an own worktree from this commit.
- **Best verified revision:** 6d64640.
- **Do not touch:** `recordings/`, the uncommitted `recordings-v2/` in the main checkout (45 debates; the owner has not decided what ships), v1 texts and their pins.
- **Live calls:** glm-5.4 on the owner's coding plan only (approved in the parent STATE.md), through the shared lock, small trials; stop at a quota or balance message.

## Rubric (frozen before the baseline scores)
Sides held 30, a disagreement a newcomer could state 20, plain at first hearing 15, costs owned without surrender 15, judge's advice serves the loser 10, endings differ 10.
Adapted from the nonvisual rubric (correctness, task success, discoverability, recovery, compatibility, efficiency), because the product here is text.

## Baseline council (45 debates of 6d64640, blind, no shared opinions)
Weighted: Claude 7.3, GPT 7.5, GLM 6.8; median 7.3. All three put the judge's advice and the repeated ending first.

## Loop 1
Objective: advice that serves the loser's own side, and endings that do not all rest on the speaker's sleep or conscience.
- Writer "endings" owns `beats` and the bullet "Hold your side" in `houseRules` (`src/format/plain.ts`): F1, F3, F4, F5.
- Writer "judge" owns `judgeBody`, `verdictFields` and, if needed, `buildVerdictRequest`: F2.
Accept when, on fresh debates, at most 1 of 8 second speakers closes on sleep or conscience, no side is left and speeches stay plain; and when at most 2 rulings of 25 give in, none of them in slice or recline.

## Next action
Integrate the two commits one at a time, test, then one blind comparison by reviewers who wrote neither.
