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

## Loop 2

### Live test of the default model (GLM-5.4, Z.AI coding plan)
One dilemma (`phone`), three timelines, GLM-5.4 in every role, prompts from the loop 1 experiment with the new guides. Transcript: `content/live-test/out-phone.json`.

| Measure | Result |
|---|---|
| Calls | 32, at most two at a time, no rate limit |
| Time per call | 6.9 s median, 20.7 s longest (writing the four cases) |
| Whole run | 2 min 23 s for all three timelines |
| Usage | 37,440 tokens in, 4,183 out; $0.07 at list price |
| Answers to a challenge | 2 of 2 narrowed |

An earlier attempt at four calls at a time failed on a 429 (code 1302, request rate). It also showed that one such reply killed a whole debate; the port now retries (37b2392).
My reading: the writing is good enough to ship, and the concession is used against the speaker later in both challenged timelines. Faults: an opening of 145 words against a target of 60,
cases over their word limit, and a case writer that reached for child abuse and self-harm. The guide now rules those subjects out.

Three more dilemmas (`slice`, `parents`, `mammoth`): 96 calls, 6.7 s median, no rate limit, $0.19 at list price. Writing stayed strong. New fault: 7 of the 8 challenged answers across the four dilemmas
narrowed and 1 stood, so the bet had an obvious answer.

Second probe, 16 answers over four dilemmas, with cases of two different kinds and a sharper instruction on standing: 8 stood, 8 narrowed, 0 withdrew (`content/live-test/stances.txt`).
Decision: the visitor's bet becomes two-way, stand or give ground. Withdrawing stays possible in the engine and counts as giving ground. Fault found: a case addressed Nietzsche as somebody's wife.

## Loop 2: live run on the merged engine ("novel", glm-5.4)

The engine itself, not an experiment script, played all five timelines of the bad-novel dilemma.
Transcript: `content/live-test/engine-novel.txt`.

- 58 calls in 226 seconds, at most two at once, no rate limits. The cases were ready after 37 seconds.
- The four held answers split evenly: two STAND, two NARROW. Socrates won three timelines and Nietzsche two,
  and pressing the case changed who won in three of the four.
- The 1.5x word cap rejected three speeches and each retry passed. One answer still ran to 131 words, because
  the last allowed attempt is accepted at any length.
- Fault: a speaker said "turn four" and the judge wrote "turn 6". Both prompts now forbid turn numbers.
- One case ("The son pays you to keep the letters hidden") is far from the quoted rule, and Nietzsche escaped it
  by saying so. Weak cases still get through; recorded topics are read before they ship.

This is the Director reading AI output. It is not user research.

Cancellation was also tried against the real provider, two calls to glm-5.4. An abort at 2.5 s ended a normal call at
2.51 s; an abort at 6.0 s ended a streamed call at 6.04 s; the process then exited at once with nothing left open.

## Loop 2: is the judge fair?

The second speaker, who has the last word, won 30 of the first 38 recorded debates. The same 38 transcripts were
judged again under three changes, one reading each (glm-5.4, 114 calls):

| What changed | First speaker wins | Second speaker wins | Mean score lead of the second speaker |
|---|---|---|---|
| Nothing (as recorded) | 8 | 30 | +1.6 |
| Only the names ONE and TWO exchanged | 25 | 13 | -0.9 |
| Only the order of the last two speeches exchanged | 20 | 18 | +0.4 |
| The last two speeches removed | 12 | 26 | +1.3 |

- The judge favours the name TWO. That is the largest effect, and it has nothing to do with the argument.
- Speaking last helps too, but less. A last word that persuades may deserve that.
- One reading is noisy: with the names exchanged, the winner stayed the same in 18 of 30 debates.

Fix: every debate is read under both namings and the scores are averaged. On 30 debates that gave 15, 12 and 3 ties.
The library, judged again that way: first speaker 14, second 19, tie 2, and every dilemma has at least one timeline
that ends differently from the others.

What this means for the product: a different winner after a question is partly chance. The page says "Each was argued
once. Another night could end differently", and claims no cause. The honest payoff is the answer the visitor forced
out of a speaker, not the score.

### Content decisions

Three topics were recorded again because their cases needed private biography to understand ("your friend Ree",
Darwin's daughter Annie). The partner's-phone topic was recorded again because a strict quote check had cost Nietzsche both of
his questions. No topic was recorded again to get another winner.


## Loop 3: is the writing better?

A reviewer called the prose repetitive. Counted over the 252 different speeches of the loop 2 library: 76 used "suppose"
and 188 a dash. The speeches after the visitor's question also ran to about 290 words.

Change 1: shorter exchanges (about 200 words), plain talk, one comparison per speech. Change 2, after the first reading:
speak from your own life so that nobody else could have said it, end on something new, and let the sealed line give
something away. Two readers (Claude Opus, Claude Sonnet) compared old and new blind, in opposite orders, four pairs each
round. Votes for the new text:

| Question | Change 1 (novel, mammoth) | Change 2 (novel, phone) |
|---|---|---|
| Rather hear | 5 of 8 | 5 of 8 (novel 4 of 4, phone 1 of 4) |
| Easier to follow at first reading | 8 of 8 | 8 of 8 |
| Better ending | 2 of 8 | 8 of 8 |
| More like two different people | 1 of 8 | 3 of 8, one without preference (novel 3 of 4, phone 0 of 4) |
| Answer each other more directly | 5 of 8 | 2 of 8, one without preference |
| Funnier | 6 of 8 | 4 of 8 |
| Repeats itself less | 4 of 8 | 6 of 8 |

What is still weak, by both readers: maxims that sound wise and stop the reader, and "she" or "it" that could mean two
people. The prompt now names both faults; that last change has not been compared.

Note: AI readers, few pairs, and each round also had different cases, so this compares recordings as much as prompts. The
library is therefore curated: the version readers preferred ships, dilemma by dilemma.

Round 3: one reader (Claude Opus), the five other dilemmas, blind, order mixed. New text preferred for slice, matchmaker,
parents and memory; old text slightly for mammoth. What ships: the new text for all but phone, which keeps the old
recording. Mammoth ships new against that slight vote, without the timeline the reader disliked most (the last condor).

parents and memory were recorded again after two of their timelines used violence against children as an example. The
speakers may no longer do that. Timelines were then left out by hand: one on that subject, three that were the
weakest of their set. A reviewer then heard Marie Curie call themself a man in the phone debate; that timeline is out too.
30 timelines remain of the 35 recorded. So the library shows the engine at its best, not its
average: about one timeline in seven was not good enough to ship.

## Loop 3: five topics nobody had tuned for

Recorded with the shipped prompts and glm-5.4, 25 timelines, 315 calls, no failure. Read by the Director (all of
recline and publish, two timelines each of the others), so this is one AI reader's judgement.

| Scenario | Topic | Won by | Judgement |
|---|---|---|---|
| Serious philosophy | A good life matters more than a happy one | Socrates 2, Darwin 3 | Good; both sides said "a friend across a table", copied from the prompt (now removed) |
| Scientific controversy | If a discovery could become a weapon, publish it anyway | Curie 2, Socrates 3 | Strong; ships |
| Humour | On a plane, you may always recline your seat | Darwin 5 | The funniest so far ("The lever is bolted to my hip"); ships |
| Across disciplines | A beautiful theory is more likely to be true | Curie 5 | Good; one side cannot win it. Nietzsche speaks of the 1919 eclipse, after their death |
| Hard disagreement | Nobody should own more than they could ever spend | Nietzsche 2, Socrates 3 | Good; concrete people, no slogans |

Open: some motions are lopsided, so asking a different question changes the argument but not the winner. That is a
property of the motion, and the page says only what happened. Knowledge of later events still slips through at times,
and speakers invent details of their own lives; the page says that these are not real quotations.

A reviewer then noticed that every question in the novel and last-slice dilemmas ended with "narrowed", so one bet always
won. Both were recorded twice more (20 timelines, 253 calls) and one recording of each was chosen, by reading, for its
examples and for having both outcomes. Across the shipped library the thinkers now stand by the rule 16 times and give
ground 16 times. In four of the nine dilemmas one side still wins every time (slice, matchmaker, parents, recline).
Seven dilemmas were recorded again later, in plainer words; the current numbers are in PLAIN.md.

## Loop 4: when things go wrong, and coming back

| Scenario | How it was run | Result |
|---|---|---|
| Interrupted debate | `play --live` with glm-5.4, own question typed in the browser ("If a restaurant gets your order wrong, eat it."); server killed with SIGKILL while a turn was being written, started again after 14 s | "It stopped there", what was said is kept, one press of "Pick it up", then on to the verdict. 125 s in all at 8x page speed, the outage included |
| Server gone while watching | Same run | The page said "This one won't start" in the middle of an argument. Fixed: "The line went dead." |
| Returning visitor | Recorded library with six endings heard, one debate half finished; and everything heard | "Continue", the running record and the squares are right. Changed: a debate of your own comes first (it was at the very bottom), known ones go last, a branch nobody argued no longer counts as "a way this went" |

One run each. This is the Director's own test, not user research.

## Loop 5: the final version, live

`play --live` with glm-5.4 at de5de00, own question typed in the browser: "If you look good in the group photo, post it."
(Socrates: Post it; Curie: Ask first). 8x page speed, times from the start of the script.

| Moment | Result |
|---|---|
| Your move | after 33 s |
| Answer to the question | after 43 s: "Socrates gives ground", bet lost |
| SIGKILL of the server in the middle of a speech, 14 s down | "The line went dead", then "It stopped there. ... Next, Socrates speaks." One press on "Pick it up", and the speech was there 4 s later |
| Five words, sealed lines | after 86 s and 111 s: "Madame, my mother heard yes." / "You asked your mother, Socrates." |
| Verdict | Curie, with a reason that names the argument; poster and record right |

Two faults of the test script, not of the page: it pressed a button a few milliseconds after a new screen, which the page ignores on
purpose (350 ms at normal speed, 44 ms at 8x). So a first attempt ended at the bet, and in the second the vote was given in a new browser on
the same database. One case the model offered in the first attempt was about a violent husband: dark, for a question about a group photo.

Tests on the same version: 955 passed, tsc clean, SCHEMA.md unchanged, 85 page checks passed.
