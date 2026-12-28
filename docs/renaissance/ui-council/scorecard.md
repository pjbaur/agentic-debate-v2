# UI council scorecard

Weighted overall computed by the Director from the category scores and the weights in `rubric.md`. Reviews are AI judgements, not user research.

| Stage | Reviewer | Saw screens | Overall | Note |
|---|---|---|---|---|
| Baseline | claude-opus-5-6 (claudeAgent) | yes | 3.13 | Also ran the page |
| Baseline | glm-5.4 (zai) | yes | 3.46 | Also ran the page, including failure and dark mode |
| Baseline | gpt-6.3-astra (codex) | yes | 3.76 | Screens only: the page did not start under that thread's Node version |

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
