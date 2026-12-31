# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

- A lock left by a killed process whose pid now belongs to another process still has to be deleted by hand (the message names the file) when: it is on neither macOS nor Linux; on Linux, the computer was restarted since; an older version that did not write this mark, another computer or another container wrote the lock; the system (`ps`, `ioreg`, `/proc`) does not tell when the process started; or the new process started in the same second (on Linux, the same clock tick) as the old one. An unreadable lock and a `.takeover` file left by a kill have to be deleted by hand too.
- `play --live` is slow with `last_word_v2`: the speakers think before they speak, so a speech takes about 30 s instead of 5. `thinking` in `src/format/plain.ts` turns it off.
- The shipped recordings still have the easy bet: 29 of 36 questioned speakers stand by the rule, and in matchmaker, parents, memory and publish all do. The text is changed (`heldTask` in `src/format/plain.ts`; trial in `docs/renaissance/PLAIN.md`), but nothing is recorded with it. In the trial parents did not move (4 of 4 still stand).
- `last_word_v2` now differs from the text its shipped recordings ran under. Before this lands the owner decides: a new format id, all nine recorded again, or an exception to the rule at the top of `plain.ts`.
- The words to the loser can speak as the wrong person: in one of 43 notes Nietzsche is told to say "my husband" (phone, third debate). The check for relatives finds it, but when both notes of a reply have a flaw the first is shown all the same.
