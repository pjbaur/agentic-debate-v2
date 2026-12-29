# UI council scorecard

Weighted overall computed by the Director from the category scores and the weights in `rubric.md`. Reviews are AI judgements, not user research.

| Stage | Reviewer | Saw screens | Overall | Note |
|---|---|---|---|---|
| Baseline | claude-opus-5-6 (claudeAgent) | yes | 3.13 | Also ran the page |
| Baseline | glm-5.4 (zai) | yes | 3.46 | Also ran the page, including failure and dark mode |
| Baseline | gpt-6.3-astra (codex) | yes | 3.76 | Screens only: the page did not start under that thread's Node version |
| Loop 1 prototype | claude-opus-5-6 (claudeAgent) | yes | 7.42 | Ran it at three sizes |
| Loop 1 prototype | glm-5.4 (zai) | yes | 7.35 | Ran it at two sizes |
| Loop 2 application | claude-opus-5-6 (claudeAgent) | yes | 7.61 | Played four debates: mouse, touch and keyboard |
| Loop 2 application | glm-5.4 (zai) | yes | 7.79 | Played four debates, also at 200% zoom |
| Loop 3 application | claude-opus-5-6 (claudeAgent) | yes | 7.48 | Two debates to the end, two in part; keyboard, touch, 320 px, sideways |
| Loop 3 application | gpt-6.3-astra (codex) | yes | 7.79 | Three debates to the end, mouse and keyboard |
| Loop 3 application | glm-5.4 (zai) | yes | 8.14 | Four debates to the end at 12x speed; mouse, keyboard, touch, 320 to 1920 px |
| Loop 4 application | claude-opus-5-6 (claudeAgent) | yes | 7.78 | Four debates to the end; mouse, touch, keyboard; real pace checked |
| Loop 4 application | glm-5.4 (zai) | yes | 7.50 | Four debates to the end at 6x speed. One "critical" fault was made by its own test script, see loop 4 |
| Loop 5 application | claude-opus-5-6 (claudeAgent) | yes | 7.84 | Three debates to the end; mouse, touch, keyboard; one opening at real pace |
| Loop 5 application | glm-5.4 (zai) | yes | 8.02 | Four debates to the end, two by keyboard alone; contrast and overflow measured |
| Loop 5 application | gpt-6.3-astra (codex) | yes | 8.11 | Three debates to the end at three sizes, both reading modes |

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

## Loop 2: the real application (seven recorded dilemmas, live mode)

Median 7.70: up 0.32 on loop 1 and 4.24 on the baseline. Reviewers did not see earlier scores. A gain this small is within what two reviewers can differ by; the pairs below say the same.

| Pair | Claude | GLM |
|---|---|---|
| Loop 2 against original | loop 2, overwhelming | loop 2, overwhelming |
| Loop 2 against loop 1 | loop 2, slight ("made" went to loop 1) | loop 1, slight ("understand" went to loop 2) |
| First screen against The Pudding | The Pudding, clear ("understand" went to ours) | The Pudding, slight ("understand" and "made" went to ours) |

Limit: the Claude pair judge reported that its session had loaded this project's instructions and commit titles, so it was not fully blind.

Reading: loop 2 made the thing real and easier to understand, but did not make it clearly more attractive than the prototype. Loop 3 has to work on the experience, not on more screens.

| Finding | Raised by | Class | Decision |
|---|---|---|---|
| No visible keyboard focus in the footer of the room | Claude | critical defect | Fixed 67d4a6f |
| Buttons do not name their question to a screen reader | GLM | critical defect | Fixed at the close of loop 2 |
| Marks, keys and tapping are not explained | both | consensus | Footer says what a mark is for and names the keys; more in loop 3 |
| Ruling below the fold on short phones; words that carry the vote are small | GLM, Claude in part | defect | Fixed at the close of loop 2 |
| Some sealed lines have six words; a sixth word of the visitor is accepted until sent | both | defect | The line says "took 6 words"; the visitor is told at once |
| Quotes without capital or full stop; a draw reads "Nobody won" | Claude | defect | Fixed 67d4a6f |
| Eight or nine similar turns; nothing to do after the one question | Claude | high value | Loop 3, first priority |
| The model's name on the first screen | both reviewers, one pair judge | consensus | Loop 3: "Simulated voices. Not real quotations." stays there; the name moves to the end |
| One dilemma against an evening of choice | both pair judges | consensus | Loop 3: show the others on the first screen, several at the end |
| Boxed cards and the results grid look crowded or puzzling | both pair judges | accepted | Loop 3 |
| Reader wants a slower, lasting pace | Claude | accepted | Loop 3 |
| Empty halves of cards | both | taste, partly accepted | Loop 3, with the changing room |
| Prose repeats "Suppose a ..." and aphorisms; "a appetite" | Claude | accepted | Loop 3, content |

Preserve: colour as seat, yellow as the visitor, one typeface per person, the bet and its plain result, "How it went each way" with its caveat.

## Loop 2 code review (gpt-6.3-astra)

Twelve findings, all reproduced by the reviewer: five high, five medium, two low. All fixed (page 7a34610, server and judge 170745f, lock narrowed 8b376a3). The most important: reloading a page could start a paid run, two servers could pay for one turn, and an imported file could choose the model a new question is answered with.

## Loop 3: a second half, stakes and a keepsake (reviewed at bf86e17)

Median 7.79: up 0.09 on loop 2 and 4.33 on the baseline. The three scores span 0.66, so a change this small says
nothing by itself. Reviewers did not see earlier scores. The first Claude reviewer could not start the app: this project
refuses any command that contains `curl`, and the server start was in the same command. Its findings are kept, its
score (7.60) is not counted, and a fresh thread repeated the review with a server that says when it is ready.

| Pair | Claude | GLM | GPT |
|---|---|---|---|
| Loop 3 against original | loop 3, overwhelming | loop 3, overwhelming | loop 3, overwhelming |
| Loop 3 against loop 2 | loop 3, slight ("made" went to loop 2) | loop 3, slight ("understand" went to loop 2) | loop 3, slight ("understand" and "made" went to loop 2) |
| First screen against The Pudding | The Pudding, slight | The Pudding, slight ("understand" went to ours) | The Pudding, slight ("understand" went to ours) |

Reading: for the first time every judge would rather use the new version than the one before. The scores do not show it:
the new parts brought new defects, and polish is among the lowest scores of all three reviewers (6.2, 6.8 and 7). The fixes below came
after the scores, so what they are worth is for loop 4 to say.

| Finding | Raised by | Class | Decision |
|---|---|---|---|
| The halfway vote quotes the last speeches before they are given | GPT and Claude, by playing | critical defect | Fixed 3855d3a, with a page check |
| Poster and "You, so far" contradict the verdict after a change of side | both Claude reviews, GPT, two pair judges | consensus, critical | Fixed 1dedb83 and 3855d3a, with a page check |
| Controls run off a 320 px phone; on a phone held sideways they cover the line | GPT, Claude | defect | Fixed 3855d3a and 72acafc, with page checks |
| Space takes back a mark after a click on "That landed" | Claude, from the source | defect, confirmed | Fixed 3855d3a, with a page check |
| Ten or more tab stops before the next step | GPT, Claude | accessibility | "Skip the lines", 3855d3a |
| Question cards mostly empty, above all a single one | all reviewers, two pair judges | consensus | Cards as tall as their text, 72acafc |
| Every question in the first dilemma ends the same way, so one bet always wins | Claude | high value | Recorded again, b85e6b1 |
| The exchange no longer says who answers whom, nor the question | two pair judges | regression from loop 3 | Restored 1dedb83 |
| Five-word field does not look like a field | Claude, GPT | accepted | 3855d3a |
| "Now try Socrates" hides that you go back in time | GPT | accepted | "Go back and ask Socrates" |
| The verdict page is long; no clear next step | Claude, GPT | accepted in part | Next step under the verdict; length is for loop 4 |
| Marie Curie calls themself a man in one recording | GPT | content defect | Timeline dropped |
| Too many small rituals: side, rule, case, bet, ruling, halfway, five words, vote | both Claude reviews | open | Loop 4: see what can go |
| Model name means nothing to the audience | Claude, a pair judge | kept on purpose | It stays at the foot, now "written by an AI (GLM-5.4)": honesty about the source |
| Earlier sentences vanish, lower half of the room is empty | Claude | taste | Kept: one line has the floor. "Whole turns" is one press away |
| The narrowed rule wraps again while its walls come in, and pushes the page 121 px | GLM | defect | Loop 4 |
| The longest ruling does not fit the window at 1440x900 and 390x844 | GLM | defect | Loop 4 |
| The "Or:" strip of dilemmas scrolls sideways with no sign of it | GLM | defect | Loop 4 |
| Bet says "Give ground", the outcome says "narrows it" or "takes it back" | GLM, Claude | consensus | Loop 4: one vocabulary |
| Nothing says that the speech starts by itself | GLM | accepted | Loop 4 |
| Tab title and heading differ at the halfway vote; the turn total changes after a question | GLM | defect, small | Loop 4 |
| One laptop picture in the packet showed the wrong page | GLM | fault in our packet, not the app | Corrected for the second Claude review only; GLM and GPT also used the live app |
| Aphorisms | all | open, content | Prompt limits them; see EVALUATION.md |

Preserve: a typeface per thinker, yellow as the visitor, the split room, "That landed" coming back at the vote, five
sealed words before the vote.

## Loop 4: fewer steps, and proof against accidents (reviewed at 31ecdeb)

Median 7.64 of two reviewers: 0.15 below loop 3 (three reviewers), 4.18 above the baseline. Claude went up (7.48 to 7.78),
GLM went down (8.14 to 7.50). So the scores do not show progress.

GLM's drop rests in part on a critical fault that is not in the application: "an arrow key freezes every later speech"
(accessibility 5). Reproduced with its driver, then traced: the driver sends `nativeVirtualKeyCode: 39`, after which headless
Chrome on this Mac reports the page as hidden, and a hidden page waits on purpose. The same key hides a blank page with none of
our code; without that field nothing happens. The score stands as given. It is not corrected and not repeated.

| Pair | Claude | GLM |
|---|---|---|
| Loop 4 against original | loop 4, overwhelming | loop 4, overwhelming |
| Loop 4 against loop 3 | loop 4, slight (all three questions) | loop 3, slight ("understand" went to loop 4) |
| First screen against The Pudding | The Pudding, slight ("understand" went to ours) | The Pudding, slight ("understand" went to ours) |

Limit found now, true of every loop: the Claude pair judge reported that its session had loaded this project's CLAUDE.md, which
describes a debate product. Threads started in this project are not fully blind. The file says nothing of scores or loops, but it
gives away which side of "loop N against the original" is a debate product under development.

Reading: the version is simpler and easier to understand, both pair judges and Claude say so, but it lost some of its personal
ending on the way. That came back after the review.

| Finding | Raised by | Class | Decision |
|---|---|---|---|
| The fourth argument breaks off after its first line for the visitor's five words | GLM | critical defect, in the app since loop 3 | Fixed, with a page check. Everybody else missed it, two testers and the Director included |
| The visitor's marked lines and record are missing at the end | both pair judges | consensus, regression from this loop | Back beside the poster, 8f334fc |
| Nothing says who the four thinkers are | Claude | high value | One line each on the front page and in the opening, 0bad9f8 |
| A first mark changes nothing in the footer | Claude | defect | "Landed. Undo", and the count at once |
| `play --live`, "GLM-5.4", "Clash, Impact, Integrity" in the reading path | both | consensus | Behind "Who writes this"; the scores have plain names |
| Heavy marking pushes the vote off a phone | Claude | defect | Two or three lines and "And 10 more", with a page check |
| "Continue" quotes "You say yes." | Claude | defect | Stage and speaker when the line is short |
| "Save the poster" confirms nothing | GLM | accepted | It says so now |
| 46 to 54 s of openings before the first decision | GLM | accepted in part | "To your move" for whoever knows the openings. The pace stays: Claude calls it comfortable |
| Cases need decoding; judge notes in shorthand | Claude | open, content | Backlog: needs new recordings |
| Portraits, sound, one colour per person | Claude | taste | Kept: the typeface is the person, the colour is the seat |
| "Continue" is a thin strip | GLM | taste | Kept |

Preserve: the rule in heavy bars and its closing walls, the three sealed lines, "You called it.", the yellow "your side".

## Loop 4 testers

- Regression (claude-sonnet-5-6): eight classic scenarios against 9b2a771 identical apart from intended changes; two low findings, fixed or documented.
- Page (claude-opus-5-6): eleven faults, two of them major ("Mr." ended a sentence; a double click bet or voted on the next screen). All fixed in 56d3db5, each with a page check where one was possible.

## Loop 5: feature freeze (reviewed at 0b24112)

Median 8.02 (8.02, 8.11, 7.84): up 0.23 on loop 3, the best before, and 4.56 on the baseline. The scores span 0.27, the narrowest
of any loop with three reviewers. The lowest single category mark is 7.0 (GLM, ease of first use). GPT marked one "critical" fault, which was
not accepted (see the table). **The Director's own targets were not all met: a median of 9.0 (8.02) and no category below 8.0.** The clear
preference over the original was.

| Pair | Claude | GLM | GPT |
|---|---|---|---|
| Loop 5 against original | loop 5, overwhelming | loop 5, overwhelming | loop 5, overwhelming |
| Loop 5 against loop 3 | loop 5, slight (all three questions) | loop 5, slight (all three questions) | loop 5, clear (all three questions) |
| First screen against The Pudding | The Pudding, slight ("understand" went to ours) | The Pudding, slight ("understand" and "made" went to ours) | The Pudding, slight ("understand" went to ours) |

Reading: the first loop in which every judge preferred the new version on every question. GLM, which had preferred loop 3 to
loop 4, changed its vote after the marked lines and the record came back. The Claude pair judge again reported having seen the
project's notes and commit titles, and that they suggested which side was newer: its vote on loop 3 counts for less.

| Finding | Raised by | Class | Decision |
|---|---|---|---|
| On a 320x568 phone the bar at the foot covers "Give ground" | Claude | defect | Fixed f2dd52a, with a page check. The older check at 320 px had opened neither the move nor the bet |
| Six words fill five boxes, as five would | Claude; GLM found the boxes unlabelled | defect | A crossed sixth box, f2dd52a |
| A phone keeps only one earlier sentence | Claude | defect | Two when they fit, 24b3e85 |
| The scores run off a 320 px screen when opened | GPT | defect | Fixed de5de00, with a page check |
| 54 s of openings before the first choice | Claude, GLM (also in loop 4) | consensus | "To your move" in the bar during every finished opening, de5de00. The pace itself stays |
| "Another night could end differently" promises what recordings cannot do | GPT | accepted | Reworded, de5de00 |
| The wedding answer is scored as giving ground although Socrates refuses false praise ("critical") | GPT | not accepted, noted | In that answer Socrates says "But I narrow the rule so". The call is the speaker's, not the game's. That a visitor cannot dispute it is in the backlog |
| The verdict page is long; the poster sits low; one next step should lead | all three | consensus | Backlog: a rearrangement, not a defect |
| Dialogue leans on aphorisms and leaves things out | Claude, GPT | consensus, content | Backlog: needs new recordings |
| Bars and side choices do not look like buttons | Claude, GLM | conflict: GPT says choosing a side "feels obvious" | Backlog |
| "Whole turns" is easy to overlook | GPT | accepted | Backlog |
| A click in the first third of a second is ignored | GLM | kept on purpose | It stops a double click from betting on the next screen |
| Colour is the side, not the person | Claude | taste | Kept |

The fixes came after the scores and were not scored again: five loops are the limit.
