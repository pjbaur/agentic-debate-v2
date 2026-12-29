# Open Items

Open items only. This repo is local-only (no issue tracker); a resolved item is
DELETED here, not annotated — git history already records what was fixed and
when. This is the design's §9 deviation, recorded as a known compromise.

- `rejudgeDebate` takes no `signal`, so a shutdown cannot cancel a judge it has started.
- Asking a new question of a recorded debate imports that debate, which then counts in `debate stats` and persona memory.
- `debate export` and `debate stats` create the database file when it does not exist.
- A lock left by a killed process stays if its pid has since gone to another process; the message says which file to delete.
- Only `play --live` and `record` refuse a database with a second name (hard link); `run` and `live` do not.
- On a phone of 375x667 or less the longest answers scroll, and a word of 200 characters breaks anywhere.
