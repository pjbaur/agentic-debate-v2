# PLAIN - what a plain speech is, and how to check it

Item 1 after loop 5. Format `last_word_v2` (`src/format/plain.ts`) is `last_word_v1` in plainer words.

## The worst lines of the recorded library

All from `recordings/`, word for word.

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

## Trial, 29 December 2026

Three dilemmas (novel, phone, slice), each without a question and with one, glm-5.4, against the shipped recordings of the same dilemmas with the same questions.
The new speeches were the second round of the new prompt; the rulings on them the third. glm-5.4 also did the marking: three readings of each debate, which was never
called old or new. A sentence counts when two of the three readings call it hard. The two openings of a dilemma are counted in both of its debates.

| | Old | New |
|---|---|---|
| Hard sentences in the speeches | 53 of 258 | 20 of 228 |
| Speeches that are plain | 36 of 51 | 47 of 51 |
| Hard sentences per reading | 51, 58, 63 | 22, 32, 19 |
| Judge's texts that are plain | 8 of 18 | 14 of 16 (one reading) |
| Words spoken, all six debates | 2,620 | 2,724 |

This is one model marking its own writing, and single readings differ by half, so read the direction and not the decimals. It says nothing about whether the
debates are still fun. It is not user research.
