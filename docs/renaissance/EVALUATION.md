# Evaluation log

Every result below comes from something that was run or read. AI judgements are labelled as such and are not user research.

## Loop 1

### Baseline engine (main 9b2a771)
630/630 tests passed; typecheck clean.

### Experiment: does an awkward case change the debate? (12 debates)
Four motions, each argued three ways: no challenge, challenge 1, challenge 2. Real models played the debaters through a file relay
(Claude Opus 5.6 against GPT-6.3 Astra; Claude Sonnet 5.6 as floor and judge), so no application-level call was billed.

| Measure | Result |
|---|---|
| Debater replies over the word cap | 1 of 112, by one word |
| Debate length | 431 to 518 words |
| Answers to a challenge | 6 stood, 2 narrowed, 0 withdrew |
| Winner changed with the case | 2 of 4 motions (memory, slice) |
| Wins by model | 6 Opus, 6 GPT |

What it supports: short beats read far better than the old long turns, a challenge produces a direct answer, and the sealed five-word
endings work. What it does not support: a claim that the reader's case *caused* a changed result (one sample per branch), or that
the default GLM debaters write this well (untested). Betting on the answer is weak while three in four stand, so the cases need more bite.

### Defect batch 1 (merged)
Ten defects fixed on `renaissance/defects-1`. After the merge: 665/665 tests, typecheck clean, `SCHEMA.md` unchanged on regeneration.
Known leftovers: a timed-out call is abandoned but not cancelled, so it may still bill; panel verdicts already stored are not recomputed.

### Prototype against the original page
A scripted click-through passed from front page to verdict; 36 screens at three sizes, no sideways overflow on the measured screen.
Blind reviews: 7.42 (Claude) and 7.35 (GLM), against 3.13, 3.46 and 3.76 for the original. Details in `ui-council/scorecard.md`.

### Loop 1 decision
Continue with the flagship. Both reviewers named the bet and the held-to-it reply as the enjoyable part without being told it was the idea.
Main risks carried into loop 2: only one speaker can be challenged in the recordings, nobody has yet taken a claim back, and the prototype is not connected to the engine.
