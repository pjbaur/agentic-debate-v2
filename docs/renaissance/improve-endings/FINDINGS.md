# FINDINGS

Evidence is the 45 debates recorded with 6d64640, unless it says otherwise. The counts come from a script and one reader; they are not user research.

| ID | Finding | Evidence | Class | Decision and reason | Owner | Verified |
|---|---|---|---|---|---|---|
| F1 | The second speaker closes on their own sleep or conscience | 17 of 45, against 3 of 41 in the shipped library; the card asks "what would happen to you" | High | accepted, loop 1: named by all three reviewers (16 to 19 of 45) | writer endings | - |
| F2 | The judge's advice drops the loser's side or the secret | 7 of 42 by an earlier reader; the judge sees only the label, and both example replies are compromises. Reviewers: 13, 10 and 15 clear cases of 42 | High | accepted, loop 1: first defect of all three | writer judge | - |
| F3 | "Tonight" is echoed from the house rule | 24 of 90 last speeches, against 5 of 82; 18 of 45 debates | Medium | accepted, loop 1: same text as F1 | writer endings | - |
| F4 | A speaker leaves their side at the end | recline 5: "So I speak first, and rest after" (all three reviewers; GPT also memory 2) | Medium | accepted, loop 1 | writer endings | - |
| F5 | The house rule on sides is one bullet of about 170 words | `src/format/plain.ts` | Low | accepted, loop 1, only together with F1 | writer endings | - |
| F6 | Five-word lines confess with "still" or "once" and sometimes undo the ending | 17 of 45 (Claude); GLM: none undoes one | Optional | deferred: a confession is asked for and liked, reviewers disagree | - | - |
| F7 | A promised visit counts as a debt in the rulings on parents | GLM yes; GPT no; Claude arguable | Optional | rejected: a promise one chose to make is not owed for being born | - | - |
| F8 | A changed text needs a new format id once debates made with it are kept | comment in `plain.ts`; 45 debates wait for the owner's decision | Medium | the owner decides: nothing here is merged | director | - |
| F9 | Three debates have no ruling | novel 5, memory 4, mammoth 3 | Rejected | a tie has no loser; this is by design (`mergeVerdicts`) | - | - |
