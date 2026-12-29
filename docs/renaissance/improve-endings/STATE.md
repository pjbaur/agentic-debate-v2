# STATE - improvement cycle improve-endings

- **Workflow type:** improve. **Mode:** auto. **Run ID:** improve-endings. **Parent run:** `renaissance/product-experiment` (closed, five of five loops; its files are not changed).
- **Case 2:** the parent run is closed and reported. This thread took the "endings" part of its backlog item 1 and delivered 19bdb02, which is in `plainer-speech` as 35431a6.
- **Objective:** Last Word debates (`last_word_v2`) end with two people who still disagree about something real, in plain words, without the endings turning into a formula.
- **Base:** `plainer-speech` 6d64640. **Branch:** `improve-endings`, worktree `plainer-speech-endings-14d06602eae5c14d`. No push, no merge.
- **Loop:** 2 of 5 (reserved). **Phase:** the same two writers, new branches from this commit.
- **Best verified revision:** fdf3729 (6d64640 with the new judge text).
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

### Loop 1 result
Blind votes on 18 pairs of notes and 8 pairs of endings, labels shuffled per reviewer.

| | Claude | GLM |
|---|---|---|
| Judge's note: new, old, tie | 12, 5, 1 | 11, 7, 0 |
| Notes that give in: new, old (partly included) | 0, 13 | 0, 11 |
| Endings: new, old | 1, 7 | 0, 8 |

- Accepted: b84d0cf (judge), in this branch as fdf3729.
- Rejected: dc83daf (endings), kept on `t3/loop-1-writer-endings-without-a-formula`. The formula was gone by every count, but the card asked for something "nobody has mentioned yet", so last speeches brought in new people, grew by five words and were harder to follow.
- The trial scripts exit 0 when the provider refuses a call (error 1302, too many requests). Count the files, not the exit code.

## Loop 2
Objective: the same two faults without the side effects.
- Writer "endings": vary the endings with what is already in the argument; the smallest change to the incumbent cards.
- Writer "judge": a reply that adds something the loser had not said and answers the trouble, in at most 60 words, still without giving in.

## Next action
Control run of the old judge text on the 45 debates (how many winners change by chance), then integrate and compare blind.
