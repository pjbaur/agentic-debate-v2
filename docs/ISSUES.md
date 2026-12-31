# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

- A lock left by a killed process whose pid now belongs to another process still has to be deleted by hand (the message names the file) when: it is on neither macOS nor Linux; on Linux, the computer was restarted since; an older version that did not write this mark, another computer or another container wrote the lock; the system (`ps`, `ioreg`, `/proc`) does not tell when the process started; or the new process started in the same second (on Linux, the same clock tick) as the old one. An unreadable lock and a `.takeover` file left by a kill have to be deleted by hand too.
