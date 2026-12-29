# STATE - improvement cycle improve-endings

- **Workflow type:** improve. **Mode:** auto. **Run ID:** improve-endings. **Parent run:** `renaissance/product-experiment` (closed, five of five loops; its files are not changed).
- **Case 2:** the parent run is closed and reported. This thread took the "endings" part of its backlog item 1 and delivered 19bdb02, which is in `plainer-speech` as 35431a6.
- **Objective:** Last Word debates (`last_word_v2`) end with two people who still disagree about something real, in plain words, without the endings turning into a formula.
- **Base:** `plainer-speech` 6d64640. **Branch:** `improve-endings`, worktree `plainer-speech-endings-14d06602eae5c14d`. No push, no merge.
- **Loop:** closed after 4 of 5. Loop 5 was not used: no finding left is clear enough to risk the result.
- **Best verified revision:** 60860a4, which is 6d64640 with three changed lines in `src/format/plain.ts`. Not merged, not pushed.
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

### Control of the loop 1 judge
The old text, run twice on the same 45 debates, changes 8 winners and moves the lead by 1.44 points. Control against new text: 10 winners, 1.42 points. No sign that the new text shifts who wins; the judge is unsteady either way.

### Loop 2 result
- Endings d862c55, 16 new against 16 old, blind. As a whole set all three prefer the new ones (Claude and GLM weakly, GPT clearly). Last speeches resting on the speaker's own sleep, shame or conscience: 4 against 14, 4 against 13, 4 against 13 of 16. Pair by pair a draw: new 21, old 23, tie 4. Slightly more hard sentences (38 against 29 of 96 marks). **Accepted**, as c4c9405.
- Judge 41cf155: shorter, but one note gives in, two argue for the winner and seven of 19 leave the trouble unanswered. **Rejected** on the writer's own advice, kept on `t3/loop-2-judge`.

## Loop 3
Objective: show that the result holds on dilemmas nobody tuned on (novel, phone, memory, matchmaker, parents), with two small edits: a speaker adds no condition of their own, and the note to the loser has at most five short sentences.
Drop an edit if it makes things worse.

### Loop 3 result: rejected
Ten complete debates against ten old ones on the five untouched dilemmas, blind, labels swapped for one reviewer.

| Weighted | Old | New (b1444f1) |
|---|---|---|
| Claude | 6.95 | 6.60 |
| GPT | 8.00 | 7.50 |
| GLM | 7.35 | 6.80 |

- The second speaker improved (own sleep or conscience: 1, 1, 0 against 4, 4, 3 of 10), the first got worse (5, 6, 6 against 1, 1, 1): the card said "what it does for you".
- Costs are owned less: the new rule had lost "When an objection hurts, admit that it hurts and stay where you are".
- Notes repeat the loser or make no sense (5, 3, 3 of 8 against 0 of 10), but give in less (1, 1, 1 of 8 against 4, 3, 6 of 10).
- Lesson: loops 1 and 2 were tried on the same four dilemmas and looked better than they were.

## Loop 4
Objective: keep only what helped. Against 6d64640: "tonight" is gone, "not after asking" is in, the second speaker's last card is the one of loop 2, the judge is the one of loop 1.
Test: all nine dilemmas, two debates each; and the loop 1 judge against the old judge on the same 20 debates of the four dilemmas it was not tuned on (phone, matchmaker, parents, mammoth).

### Loop 4 result: the judge
Two blind reviewers, 18 notes from the four dilemmas the loop 1 judge was not tuned on.

| | Claude | GPT |
|---|---|---|
| Better note: original, loop 1, tie | 15, 2, 1 | 16, 2, 0 |
| Gives in: original, loop 1 | 1, 0 | 2, 0 |
| Repeats the loser: original, loop 1 | 0, 9 | 0, 7 |

**Rejected**: the judge text is the original one again (60860a4). It cured the fault it was written for and caused a worse one. Loop 1 had accepted it on the dilemmas it was tuned on.

### Loop 4 result: the speeches
All nine dilemmas, two debates each, 18 new against 18 old (the first two of each dilemma), speeches only, blind.

| | Claude | GPT | GLM |
|---|---|---|---|
| Weighted, new and old | 7.1, 6.7 | 8.4, 7.6 | 7.2, 6.75 |
| Better ending: new, old, tie | 9, 6, 3 | 10, 8, 0 | 9, 5, 4 |
| Better debate: new, old, tie | 8, 4, 6 | 11, 7, 0 | 10, 3, 5 |
| Second speaker ends on own sleep, shame or conscience: new, old | 5, 12 | 5, 12 | 4, 13 |
| Last speech brings in something new: new, old | 4, 3 | 8, 5 | 5, 4 |
| A side blurs near the end: new, old | 2, 1 | 1, 1 | 5, 0 |

**Accepted**, 3 to 0. Limits:
- On the five dilemmas the endings were not written on in loops 1 and 2, whole debates are a draw (12 new, 11 old, 7 ties) and endings lean new (15, 11, 4). The clear lead comes from the other four (17, 3, 4). Loop 4 was written after loop 3 had shown results on those five, so no dilemma is entirely fresh.
- GLM named the two sets the wrong way round. All 33 of its quotes are in the opposite file, and its working notes use the reversed names from the first debate on, so its votes are counted by content. Without GLM it is 2 to 0.
- Three AI readers are not an audience.

### Checks
On 60860a4: 957 tests in 79 files, typecheck, `gen:schema` without a difference, `check:page`.

## Next action
The owner decides about merging and about the 45 debates in `recordings-v2/`. They were made with 6d64640. If they ship, these three lines need a new format id; if the lines are merged first, the debates should be recorded again.
