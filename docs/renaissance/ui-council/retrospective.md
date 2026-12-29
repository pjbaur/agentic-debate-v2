# UI council: comparison and retrospective

All of this is AI judgement on rendered screens. None of it is user research.

## Before and after

![Start: original and now](before-after-start.jpg)
![End: original and now](before-after-end.jpg)
![Front page on a phone, loops 1, 2, 3 and 5](front-by-loop.jpg)

| Moment | Original page | Last Word |
|---|---|---|
| Start | A headline, "live", "DEBATER A", empty space until a turn is complete | A small dilemma, two named people, two answers in two words, one choice |
| During | Finished turns fall in as grey-white text; turns of one speaker ran together | One sentence at a time in the speaker's own typeface, opposite the sentence it answers |
| Your part | None | Side, case, bet, ruling, marked lines, five words, vote |
| End | "completed (10 calls)", no winner | Judge's verdict beside yours, how it went each way, a poster |
| When it fails | "stream closed" | What was said is kept, and one button picks it up |

## Scores

| Loop | Claude | GLM | GPT | Median |
|---|---|---|---|---|
| Baseline | 3.13 | 3.46 | 3.76 | 3.46 |
| 1 | 7.42 | 7.35 | - | 7.38 |
| 2 | 7.61 | 7.79 | - | 7.70 |
| 3 | 7.48 | 8.14 | 7.79 | 7.79 |
| 4 | 7.78 | 7.50 | - | 7.64 |
| 5 | 7.84 | 8.02 | 8.11 | **8.02** |

Nearly all of the gain (3.92 of 4.56) came from the first redesign. The next four loops together added 0.64, which is about as much as two
reviewers differ on the same version. The pairs told more than the scores did: they showed that loop 2 was no clear step forward in
appeal, and that loop 4 had taken away something people liked.

## Who was worth asking

- **Claude** gave the most useful lists: precise, reproduced, with sizes and element names, and hardest on the writing.
  It found the hidden bet on the smallest phone and the last line credited to the wrong speaker.
- **GLM** was the best at behaviour: it measured. It alone found the worst fault of the project, the fourth argument cut off after
  its first line, which had survived a loop, two testers and the Director. It also produced the one false alarm, caused by its own test script.
- **GPT** was consulted three times and looked at meaning: a page that contradicts itself, a wording that promises too much,
  a bet that may be scored unfairly. As a code reviewer it was the most valuable of all: 36 findings in three reviews (13, 12 and 11), every one reproduced by running it.

If only one could stay for design it would be Claude; for a second, GLM, because the two rarely found the same thing.

## Where they disagreed

- Pace: GLM wants the openings shorter in every loop, Claude called the same pace comfortable in loop 4 and long in loop 5.
- Entertainment of the original: GPT 4, the others 2.5. GPT had seen only stills.
- Loop 4: Claude and GLM voted in opposite directions on the same change.
- Affordance: Claude and GLM want buttons that look like buttons; GPT found the choice obvious.
- All agree on this: The Pudding's front page is the more tempting one, and ours is understood sooner.

## Limits

- Threads started in this project load its CLAUDE.md, so reviewers knew a debate product was being developed. One pair judge said so each time.
- Fresh threads of the same model are not independent people. Three families help; they do not make a panel.
- Reviewers saw macOS and headless Chrome only: no real phone, no screen reader, no other typefaces.
- The fixes made after the last review were checked by tests and by the Director, not by the council.
- Tokens and cost of the reviewer threads are not known to the Director, and are therefore not stated.

## What to change next time

Pairs first, scores second. Tell reviewers about machine quirks (they cost two reviews). Give one reviewer the job of playing to the
very end with nothing skipped. Stop scoring once two versions are closer than two reviewers are.
