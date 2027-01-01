# PLAIN - what a plain speech is, and how to check it

Item 1 after loop 5. Format `last_word_v2` (`src/format/plain.ts`) is `last_word_v1` in plainer words.

## The worst lines of the recorded library

All from `recordings/` as it was at 2e25811, word for word. Most of those debates have been replaced since (see "The library, recorded again").

| Line | Who, where | Why it is hard |
|---|---|---|
| "You carry no spare hope in that bowl." | Nietzsche, novel | The bowl is a picture of asking for an opinion. The listener translates before they can follow |
| "it is her money wearing his dream as a costume." | Nietzsche, novel | Money wears a dream. What happened: he spent her dowry |
| "You grieve, Darwin, and grief is the invoice you refuse to read." | Nietzsche, parents | Picture and saying in one. No person does anything one could see |
| "Free love is love that forgot its gardener. Gratitude is memory grown strong." | Nietzsche, parents | Two sayings in a row. They sound wise and state nothing one could disagree with |
| "Ignorance dressed as delicacy is just cowardice with good manners" | Nietzsche, phone | Four abstract words, nobody in the sentence |
| "The lock that mattered was his, and you broke it from her side." | Curie, phone | Whose lock, and who is "her"? The speaker switched examples without saying so |
| "Emergencies, let the expert work. Dailies, keep them." | Curie, matchmaker | Shorthand. "Dailies" means choices one makes every day |
| "One mistake is a locked door. The other is a fire in a dry field." | Socrates, publish | The listener must work out which mistake is which |
| "A debt that is paid by whatever the debtor wanted anyway is no debt at all." | Darwin, parents | The sentence the point hangs on, and the hardest one in the speech |
| "Answer the attic-years bill directly; that question went unpaid." | the judge, novel | Words from the debate used as names for arguments |
| "Your ticket argument was strong until it was conceded and turned against you. [...] answer the bill, not the flattery." | the judge, recline | A debating coach's notes, not a ruling for the room |

The sentences are short already. Length was never the problem: missing words were. The old prompt caused much of it. It asked for
"one picture the reader will remember", for "their own word or example against them" (so the soup of the first speech lasted all evening), and for "a line worth
repeating" at the end. It allowed one proverb per speech, which is eight an evening. Nietzsche's card asked for "aphorisms with a sting in the last word".

## Definition

Listeners hear each sentence once and know only what was said before it. A sentence is **hard** if one of these is true:

1. **Picture.** A thing or event stands for something else, so it has to be translated. (Idioms nobody notices are fine; so is a real example told as one.)
2. **Saying.** A general sentence about abstract things in which no person does anything.
3. **Lost.** It is unclear who or what "he", "she", "it" or "that" is, or a name or fact comes out of nowhere.
4. **Gap.** A fragment or a leap: the listener must supply the missing step.
5. **Load.** Over 25 words, or so many parts that the start is forgotten before the end.

A **speech** is plain when at most one of its sentences is hard, and not the one its point hangs on.
The **judge** is plain when none is. Sharp, rude, funny and surprising are all allowed.

## Trials, 29 December 2026

Three dilemmas (novel, phone, slice), each without a question and with one, glm-5.4, against the shipped recordings of the same dilemmas with the same questions.
glm-5.4 also did the marking: three readings of each debate, which was never called old or new. A sentence counts when two of the three call it hard. The two openings of a
dilemma are counted in both of its debates. "Final" is one recording with exactly the texts of this branch, not the best of several.

| | Old | First trial | Final |
|---|---|---|---|
| Hard sentences in the speeches | 53 of 258 | 20 of 228 | 21 of 256 |
| Hard sentences per reading | 51, 58, 63 | 22, 32, 19 | 28, 20, 25 |
| Speeches that are plain | 36 of 51 | 47 of 51 | 47 of 51 |
| Judge's texts that are plain | 8 of 18 | 14 of 16 (one reading) | 17 of 17 |
| Words spoken, all six debates | 2,620 | 2,724 | 2,767 |

Between the first trial and the final one, three faults were fixed, found by reading and not by counting:

- **Endings.** Debates ended in "then we agree". Now each speaker keeps doing what their side does, and neither may declare agreement. Final: 6 of 6 end apart. The slice
  needed "telling nobody" in Darwin's instruction as well, because the motion is about a secret.
- **Nietzsche.** The card now asks for what people do on a Tuesday, and gives Nietzsche failures of their own to admit.
- **The judge.** The advice was thin, and a first repair credited stories to the wrong speaker in 4 of 12 rulings. A ruling now tells the trouble and then the reply that would have
  helped, and names nobody as the source of anything.

Still weak: the judge's reply sometimes gives in to the winner (both slice rulings of the final trial tell Darwin to eat openly). Speakers invent small facts about their lives.

This is one model marking its own writing, and single readings differ by half, so read the direction and not the decimals. The other judgements are the reading of one AI. None of it is user research.

## The library, recorded again, 29 December 2026

All nine dilemmas were recorded once with the texts of 6d64640: 45 debates, 597 calls, none repeated. One AI read all of them. glm-5.4 marked two debates
per dilemma, one without a question and one with, as in the trials; the questions differ between old and new.

| | Old library | New recordings, all nine |
|---|---|---|
| Hard sentences in the speeches | 125 of 728 | 61 of 725 |
| Of these, Nietzsche's | 58 | 23 |

The owner chose what ships: 32 new debates and 9 old ones, 41 in all.

- **New:** novel, phone, matchmaker, memory, mammoth, recline, publish.
- **Left out of these:** novel 5 (Nietzsche gives in), phone 4 (the question hints at a daughter who poisoned herself), recline 5 (Darwin reclines too).
- **Old recordings kept:** slice (in the new one, all four rulings against Darwin advise the side of Socrates) and parents (an abusive father in two debates, a wrong
  fact about Darwin's mother in a third). These two still speak in the old, harder words.

Still weak: the judge's advice gives in to the winner in two shipped debates (recline 1, publish 1). In five dilemmas the same side wins every time
(novel, slice, matchmaker, parents, recline), and in phone every speaker who is asked stands by the rule, so one bet always wins there.

## All nine again with the combined texts, 30 December 2026

Three changes were combined: Nietzsche's new card with speakers that think first, the last reason about somebody already in the argument, and the words to the
loser in one call by Opus 5.5. All nine dilemmas were recorded once with the texts of eb630e2: 45 debates, 577 calls, about three hours, none repeated. Ten speeches
ran into the 120 s limit and came at the second try. They replace the whole library of the day before, also the two old ones (slice and parents): 44 of the 45 ship.
Left out: matchmaker 2 (it says Socrates "has never held a shield", but he was a soldier). The counts below are of all 45.

One AI read all of them. No debate ends in agreement or thanks, no speaker drops their side, and none of the 43 notes to the loser gives in to the winner (7 of 42 the day before).

**The speeches are not plainer.** Three blind Claude readers marked two debates per dilemma from each day, shuffled in one packet; a sentence counts when two of them call it hard.
They are stricter than glm-5.4 was, so compare only within this table.

| Hard sentences in the speeches | 29 December | 30 December |
|---|---|---|
| All nine | 109 of 725 | 105 of 702 |
| Socrates | 39 of 191 | 20 of 193 |
| Curie | 20 of 175 | 23 of 187 |
| Darwin | 21 of 136 | 20 of 135 |
| Nietzsche | 29 of 223 | 42 of 187 |

- **Better:** slice (15 to 5), matchmaker (13 to 8), memory (19 to 14). **Worse:** parents (8 to 18), mammoth (9 to 16).
- **The bet:** 29 of 36 answers now stand by the rule, 15 of 36 the day before. In matchmaker, parents, memory and publish all four do.
- **The winner:** the same side wins all five in novel, matchmaker, memory, mammoth and recline.

## The easy bet, 31 December 2026

The new text is `last_word_v3`. v2 keeps its own, because its recordings are published.

**The cause is mostly the thinking.** The same questions, asked again with thinking on and off, with the texts of 44dba51:

| Questions | Thinking off | Thinking on |
|---|---|---|
| 30 December: matchmaker, parents, memory, publish, all 16 | 12 of 16 stand | 16 of 16 in the recordings, 15 of 16 asked again |
| 29 December: the same four, first kind of case, 8 | 2 of 8 in the recordings | 5 of 8 |

The one who gave way with thinking on had run into the time limit and answered at the second try, which does not think. Nietzsche's new card is not the cause: the other
three speakers, whose cards did not change, went from 11 of 26 to 22 of 26. The endings and the judge come after the answer. A speaker who thinks looks for a
reading that saves the sentence ("My rule never said refuse comfort; it said count"), and the instruction called standing "the honest choice".
The questions and openings also differ between the two days, and may explain a part.

**The change** is in `heldTask` only: decide first what you would do, then hold it against your sentence as everybody heard it; a sentence that holds only once it is
explained counts as narrowed; "the honest choice" is gone. Thinking stays on. No quota, and nothing about the bet.

**The trial:** only the answers to the recorded questions, glm-5.4, 80 calls in all. "Stands by the rule":

| | Recorded | Old text again | New text |
|---|---|---|---|
| Matchmaker | 4 of 4 | 4 of 4 | 1 of 4 |
| Parents | 4 of 4 | 3 of 4 | 4 of 4 |
| Memory | 4 of 4 | 4 of 4 | 2 of 4 |
| Publish | 4 of 4 | 4 of 4 | 3 of 4 |
| **These four** | **16 of 16** | **15 of 16** | **10 of 16** |
| Novel | 3 of 4 | - | 3 of 4 |
| Phone | 3 of 4 | - | 3 of 4 |
| Slice | 3 of 4 | - | 1 of 4 |
| Mammoth | 2 of 4 | - | 2 of 4 |

One AI read all 32 answers of the new text: each says what the speaker would do, those who give way say what their sentence no longer covers, and nobody drops their side.
Seven of the 32 first tries ran into the 120 s limit, against one of 16 with the old text; the thinking was about equally long.

Sixteen answers show a direction and not a rate: 6 of 16 giving way fits anything from about 2 to 6 in ten, and 6 against 1 can still be chance (p = 0.08).
Four answers say next to nothing about one dilemma. Not tested: recline, new questions, and how a debate goes on after the answer.

## Four recorded again with last_word_v3, 31 December 2026

Matchmaker, parents, memory and publish, each recorded once: 20 debates, 256 calls, 74 minutes. Four speeches ran into the 120 s limit and came at the second try.
19 of the 20 ship and replace the 19 of the day before. Left out: parents 4 (the question is about an uncle's beatings). The counts below are of all 20. The other five dilemmas stay as recorded with v2, so a new live question to them still runs under the old text.

| Stands by the rule | 30 December (v2) | 31 December (v3) |
|---|---|---|
| Matchmaker | 4 of 4 | 1 of 4 |
| Parents | 4 of 4 | 0 of 4 |
| Memory | 4 of 4 | 2 of 4 |
| Publish | 4 of 4 | 2 of 4 |
| **These four** | **16 of 16** | **5 of 16** |
| The whole library | 29 of 36 | 18 of 36 |

- **Parents is still one-sided, now the other way:** all four give way. In memory and publish the answer goes with the speaker: one stands twice, the other gives way twice.
- **The winner:** the same side no longer wins all five in matchmaker (3 to 1, one without a winner) or memory (4 to 1). Publish 4 to 1, parents 3 to 2.
- One AI read all 20. No debate ends in agreement, no speaker drops their side, and none of the 19 notes to the loser gives in to the winner.
- **Flaws that ship:** in memory 5 the note has Nietzsche, who never married, say "my wife". In matchmaker 2 the judge
  calls Curie's rule "his". Matchmaker 5 has no winner, so it has no note to the loser.
- Not done: the blind count of hard sentences.
