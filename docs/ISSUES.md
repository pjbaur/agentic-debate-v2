# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

- A lock left by a killed process whose pid now belongs to another process still has to be deleted by hand (the message names the file) when: it is not on macOS; an older version or another computer wrote the lock; `ps` or `ioreg` gives no answer; or the new process started in the same second as the old one. An unreadable lock and a leftover `.takeover` file have to be deleted by hand too.
- A recording imported before imports were marked still counts in `debate stats` and persona memory.
- `live` checks for a second name of the database (hard link) when it starts, not when the first browser connects.
- `npm audit` reports 3 findings in the test tooling only (vitest); fixing them needs a major upgrade.
- `play --live` is slow with `last_word_v2`: the speakers think before they speak, so a speech takes about 30 s instead of 5. `thinking` in `src/format/plain.ts` turns it off.
- In `last_word_v2` a speaker who is asked now nearly always stands by the rule: 29 of 36 answers in the recordings of 30 December 2026, 15 of 36 the day before. In matchmaker, parents, memory and publish that bet always wins.
- The words to the loser can speak as the wrong person: in one of 43 notes Nietzsche is told to say "my husband" (phone, third debate). The check for relatives finds it, but when both notes of a reply have a flaw the first is shown all the same.
