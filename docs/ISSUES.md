# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

- A lock left by a killed process is cleared by itself only on macOS, within one boot. After a reboot, on Linux, or for a lock written by an older version, the message says which file to delete.
- A recording imported before imports were marked still counts in `debate stats` and persona memory.
- `live` checks for a second name of the database (hard link) when it starts, not when the first browser connects.
- `npm audit` reports 3 findings in the test tooling only (vitest); fixing them needs a major upgrade.
