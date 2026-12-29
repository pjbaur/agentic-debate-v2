# FINAL REPORT - Project Renaissance

Branch `renaissance/product-experiment`, from `main` 9b2a771. Merged into the local `main` on 28 December 2026 at the owner's request; not pushed. Five development loops, the maximum, are used up.

## 1. What there is now

**Last Word.** Two great minds argue over a small, real dilemma. You pick a side. Each of them states a rule to live by. You put one
awkward case to one of them, bet on whether they will stand by the rule, and they must answer you in the next breath. Then the argument
goes on with that on the record, you seal five words of your own, everybody's last line is opened together, you name the winner, and only then does
the judge. Afterwards you can go back to the same moment and ask something else.

It runs on the event-sourced engine that was here before. Nothing of the old behaviour was removed.

## 2. Launch

```bash
cd /Users/paulbaur/projects/agentic-debate-v2
mise exec -- npm install
mise exec -- npm run debate -- play            # nine recorded dilemmas: free, no key, no database
mise exec -- npm run debate -- play --live     # also your own dilemma and your own question; needs ZAI_API_KEY
```

It opens http://127.0.0.1:8790/ and stops with Ctrl-C. A new live debate takes about 11 to 14 model calls. In the last live
run (glm-5.4) your move came after 33 s, and the answer to the question about 10 s after asking.

## 3. A demo of five minutes

1. **0:00** Front page, "If your friend's novel is bad, tell them." Press **I'm with Socrates**.
2. **0:10** Let the first opening run. Point out the sentence in heavy bars: that is the rule. Press **To your move** if the room is impatient.
3. **1:00** Choose Nietzsche's rule, "Never kill a hope you cannot replace", and the case of the wife's dowry.
4. **1:15** Ask the room to bet: **Stand by it** or **Give ground**? Read the answer aloud. The last sentence is "Socrates, hand me the spoon."
5. **1:50** **Fair answer** or **That was a dodge**. Let the argument run; press **That landed** on a line somebody laughs at.
6. **3:15** Five words. Let somebody in the room write them. Watch the three lines open.
7. **3:50** Vote before the judge. Show "The judge says ... You say ...", then the poster.
8. **4:20** **Go back and ask something else**: Nietzsche again, the children growing up. This time the rule holds. That is the point a chat window cannot make:
   the same person, the same evening, another question, another ending.

For sixty seconds: steps 1, 3 and 4 with **To your move**.

## 4. Three debates to try

- **"On a plane, you may always recline your seat."** Nietzsche against Darwin. The funniest.
- **"If a discovery could become a weapon, publish it anyway."** Curie against Socrates. The best serious one; both can win it.
- **"If you think your partner is cheating, check their phone."** Nietzsche against Curie. The one people have an opinion on at once.

## 5. Flagship: Hold Them to It

One sentence, one awkward case, an answer that must stand, narrow or withdraw. It was chosen because four of the six strategy threads picked it after
reading each other, because it gives the visitor a visible consequence within a minute, and because it needs what this engine
has and a chat has not: separate minds that cannot see each other's instructions, a claim on record, and a past that can be resumed twice.

## 6. Before and after

Pictures: [ui-council/retrospective.md](ui-council/retrospective.md).

| | Before (9b2a771) | Now |
|---|---|---|
| First thing you can watch without paying | nothing | nine dilemmas, 41 timelines |
| What you do | read | side, case, bet, ruling, marks, five words, vote |
| A speech | up to 4,000 characters, arriving in one block | about 50 words, a sentence at a time |
| The verdict on the page | not shown | yours first, then the judge's, with a reason |
| A crash in the middle | "stream closed" | what was said is kept, one button continues it |
| `debate live` | did not start (wrong path) | starts |
| Two processes on one debate | corrupted it | the second one stops |
| An older database after a schema change | refused | upgraded, with a backup beside it |
| Council median, 1 to 10 | 3.46 | 8.02 |
| Tests | 630 | 955, plus 85 checks in a real browser |

## 7. The five loops

| Loop | What it did | Council median |
|---|---|---|
| 1 | Six strategy threads, a relay experiment (12 debates), a static prototype, 12 defects of the old engine | 7.38 |
| 2 | The engine format, server, page, recorder, live mode; 25 findings of two code reviews | 7.70 |
| 3 | A livelier second half, poster, record, better writing, two more dilemmas | 7.79 |
| 4 | Fewer steps, one vocabulary, crash and return tested, 11 page faults | 7.64 |
| 5 | Feature freeze: three design reviews, 11 findings of a code review, six page faults | 8.02 (before its own fixes) |

## 8. Tests, and what they do not show

- `npm run test:run`: 955 passed. `tsc`: clean. `gen:schema`: no difference. `npm run check:page`: 85 checks in headless Chrome, passed.
- Each of the 11 defects of the last code review has a test that fails on the code before the fix.
- Live, with glm-5.4: a debate on a question of my own, the server killed in the middle of a speech, started again, picked up, and played to
  the verdict. See EVALUATION.md, loop 5.
- **Not tested**: Safari, Firefox, a real phone, a screen reader, other systems than macOS. **No human but the owner has been asked for an
  opinion; every score here is a machine's.**
- The library shows the engine at its best: about one timeline in seven was left out as too weak.
- In four of the nine dilemmas the same side wins whatever you ask.

## 9. Architecture

- New: `src/format/` (texts, public projection), `src/roles/lastWord.ts` (pure), `src/protocol/fork.ts`, `src/play/` (recorder, recordings, limiter),
  `src/server/play-server.ts` with one page and no framework, `src/store/{lock,migrate}.ts`.
- A debate has an optional `format`. Without it, prompts and payloads are byte-identical to those before the format; a golden file proves it.
- A question makes a **fork**: a new stream with a copied beginning. The parent is never written.
- Every append carries a cursor, so a second driver of a debate stops instead of corrupting it.
- Whatever a viewer sees goes through one projection. Nothing spends money without `--live`, a press of a button, and a lock on the database.
- One dependency changed (`pi-ai` 0.80 to 1.10, for glm-5.4). None was added.
- Default model: `zai/glm-5.4`, as the owner asked.

## 10. Rejected, and why

| Idea | Reason |
|---|---|
| Whispering advice to a debater | Five of the six strategy threads: you could not tell your advice from luck |
| Forcing a concession | It would manufacture the very thing the visitor is trying to catch |
| "You changed the outcome" | Two samples differ anyway; the page says what happened, not why |
| Tournaments, leaderboards, accounts, persona marketplace | Machinery around the experience instead of the experience |
| Avatars and sound | The typeface is the person. One reviewer asked for portraits; no other did |
| Halfway vote | Built in loop 3, removed in loop 4: one ritual too many |
| Secret Orders, Petty Court, Masked Thinkers | Good scores in the backlog, but the first idea was not finished yet |

Decisions with the dissent kept: DECISIONS.md.

## 11. What remains

BACKLOG.md, "After loop 5". First three: record the library again with plainer, less aphoristic speeches; put verdict, poster and one next step on
the first screen of the ending; watch five real people play.

## 12. Is it more compelling? A candid answer

Yes, by a wide margin over what was there, and that part is not in doubt: every judge in every loop, and "overwhelmingly" since loop 2. It is a thing you can
show somebody, and the moment after the bet works.

It is not finished. The target was 9.0 and it is at 8.0. All of the first loop's gain was design; four further loops moved the score by about as much
as two reviewers differ. What holds it back now is the writing: thinkers who speak in maxims are impressive for one debate and tiring in the fourth.
Whether anybody comes back a second evening is unknown. Nine recordings are used up quickly, and only live mode answers that.

## 13. Branches and commits

- `renaissance/product-experiment` is everything. Tags `renaissance-loop-2` to `renaissance-loop-5` mark the closed loops; loop 1 closed at 0abdacf.
- Against `main`: about 4,000 new lines in `src`, 3,700 in tests, 21,000 in recorded debates (JSON).
- Branches `t3/...`, `renaissance/defects-1` and `renaissance/glm-5-4` belong to finished delegate threads; what they were for is merged or was read-only.

## 14. Threads and models

49 delegated threads, all of them real T3 Code threads, plus the Director (claude-opus-5-6).

| Model | Threads | For |
|---|---|---|
| claude-opus-5-6 | 23 | Strategy, engine, server, fixes, page tester, design reviews, reading tests |
| claude-sonnet-5-6 | 5 | Defect batch, relay player, regression hunt, reading tests |
| gpt-6.3-astra | 11 | Architecture, criticism, relay player, three code reviews, design reviews |
| glm-5.4 | 10 | Design reviews and pairs. It also writes the debates in the application |

## 15. Time, tokens, cost

- Time: 27 December 23:33 to 28 December 20:10, of which about 11 hours were a pause for a new sign-in.
- Application calls to glm-5.4 on the owner's coding plan: 1,921 in 160 debates, 1.95 million tokens in and 0.23 million out, counted from the
  databases that still exist; early experiments without a database are not in it. No overage and no API billing was activated.
- The Director's session: about $235 at list price according to the usage guard, which calls itself a proxy and not a bill.
- Tokens and cost of the delegated threads: not visible to the Director, so not stated.

## 16. T3 Code, in retrospect

**Useful.** Threads of three providers side by side, with the same interface. Fresh threads without history: the only way to get a second opinion that is not
one's own. Worktrees for the implementers. Completion that wakes the parent, so nothing has to be polled. Sending a follow-up to a finished implementer who still knows the code.

**Where parallel work saved time.** The six strategy threads; engine, defect batch and prototype at once in loops 1 and 2; two or three design reviews, pairs and a code
review at the same time in every loop. The council would not have been practicable one after the other.

**Overhead.** Writing briefs and building packets, about as much work as reading the results. Several merges. One review was lost because this
project refuses any command that contains `curl`, and one score was distorted by a quirk of headless Chrome. Many images make the parent's context
heavy; the Director's was compacted several times, and STATE.md was needed each time.

**Which models did best.** Opus for the engine, the page and the most precise design reviews. GPT for breaking code. GLM for measuring behaviour, and its
writing carries the product at no extra cost. Sonnet for bounded work with a clear end.

**Did cross-model review find important things?** Yes, and it is the clearest result of the project. Code written by Claude had passed its own tests each time, and GPT
found 36 faults in it, among them lost data, double payment, and a page reload that spent money. That last one was found, fixed in loop 2, and found again by another path in
loop 5. GLM alone found the speech that was cut off.

**What to change.** Threads that review should be able to start without the project's instructions. A code review by another family in every loop, not in two of five. Two loops of
polishing the page bought less than one afternoon with real people would have. And fewer, larger delegations: the 15 reading and pair threads were worth it, but each still
needed the Director's full attention.
