# UI council scorecard

Weighted overall computed by the Director from the category scores and the weights in `rubric.md`. Reviews are AI judgements, not user research.

| Stage | Reviewer | Saw screens | Overall | Note |
|---|---|---|---|---|
| Baseline | claude-opus-5-6 (claudeAgent) | yes | 3.13 | Also ran the page |
| Baseline | glm-5.4 (zai) | yes | 3.46 | Also ran the page, including failure and dark mode |
| Baseline | gpt-6.3-astra (codex) | yes | 3.76 | Screens only: the page did not start under that thread's Node version |
| Loop 1 prototype | claude-opus-5-6 (claudeAgent) | yes | 7.42 | Ran it at three sizes |
| Loop 1 prototype | glm-5.4 (zai) | yes | 7.35 | Ran it at two sizes |

Baseline median: 3.46.

## Baseline synthesis

| Finding | Raised by | Class | Decision |
|---|---|---|---|
| Later turns merge into one block per speaker | all three | critical defect | Fixed in the old page (merge 27f6edc); the new UI is one block per beat |
| Speakers never named | all three | critical defect | Same merge names them; new UI adds the side each one takes |
| No verdict or next step at the end | all three | critical defect | New UI: verdict, epilogue, try the other case |
| Reload after the end loses everything | all three | critical defect | New UI reads stored debates |
| Failure shows only "stream closed" | all three | critical defect | Reason now kept; new UI adds a recovery step |
| No way to start in the browser | Claude, GPT; GLM as "no primary action exists" | critical defect | New UI: library and start screen |
| Label contrast 3.16 to 3.54:1, no live region | Claude, GLM | accessibility | New UI must reach 4.5:1 and announce turns |
| Telemetry and debug words on screen | GLM | accepted | Not in the new UI |
| Lines of 105 to 110 characters on desktop | GLM | accepted | Cap the measure |
| Wide overflow with the log open on mobile | Claude | regression risk | Log is not in the new UI |

Keep: the question as headline, one colour per speaker, calm single-column reading, scrolling that stops when the reader scrolls away.
Disagreement: GPT scored entertainment 4, Claude and GLM 2.5. A possible reason, not confirmed: GPT saw stills only, the other two sat through the wait.

## Loop 1: prototype (recorded debates, static page)

Median 7.38, up 3.92 on the baseline median. Neither reviewer saw earlier scores.

| Pair | Claude | GLM |
|---|---|---|
| Prototype against original | prototype | prototype |
| Prototype first screen against The Pudding | The Pudding, narrowly | The Pudding |

Limit: the pairs were judged in the same thread as the review, so each reviewer recognised the application it had just used. Later loops use a separate fresh thread for pairs.

| Finding | Raised by | Class | Decision |
|---|---|---|---|
| Last line of a turn is shown under the next speaker's name for about 1.3 s; "That landed" can credit the wrong speaker | Claude; GLM saw the button half | critical defect | Fix: hold the line on its own speaker's page |
| Leave loses your place, several screens have no exit | both | consensus, critical | Leave on every screen, "Continue" on the front page |
| Five-word line clipped in its field | GLM | critical defect | Wrapping field |
| Dodge button unclear and too heavy | both, and the Director | consensus | A two-way ruling: fair answer, or a dodge |
| Playable cases do not look pressable; bets unexplained | both, in part | consensus | One-sentence task, visible buttons, a gloss per bet |
| "Start with X" is untrue | Claude | defect | "I'm with X", and the verdict uses it |
| A lost bet looks like a win | Claude | defect | Separate style and plain words |
| Outcomes differ between branches and the app never says so | Claude | high value | Show how it went each way, as fact, with no claim of cause |
| Model names too prominent | both | consensus | Move to one line at the start and end; keep it honest |
| Large empty areas; the opponent vanishes, so it reads as monologues | Claude, GLM in part, Director | accepted | Keep the opponent's last line in view |
| No sense of progress; landed marks have no number | GLM, Claude in part | accepted | "Turn 3 of 7", numbered count |
| Reply screen overflows at 375x667; forward bar cut at 390x844 | both | accepted | Fix |
| Mac-only typefaces | GLM | open | Test fallbacks; bundling fonts stays in the backlog |
| Slow default pace | GLM | conflict: Claude says lines move on while still thinking | Keep the pace, make "Next" and pause easier |

Preserve: colour as seat and typeface as person, the narrowed claim's walls, stacked closing lines with the visitor's first, the "You asked" box, "The judge says X. You say Y."
