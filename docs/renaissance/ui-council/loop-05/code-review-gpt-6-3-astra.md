# Loop 5: final code review by gpt-6.3-astra (commit ac011e4)

## Verbatim answer

**Request changes.** Reproduced 11 defects at `ac011e4`, using temporary databases, fake model ports and one headless Chrome instance.

### High

1. **Committed data lost through hard links.** [lock.ts:15](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/store/lock.ts:15) — Created two hard links to one database. Separate processes opened both exclusively and committed distinct rows. Second process saw an empty database. After both closed, its committed row disappeared. Separate filenames produce separate locks and WAL files. Reject multiply linked database files before opening SQLite.

2. **Recorder overwrites unrelated files.** [record.ts:140](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/play/record.ts:140) — Linked `01-test.json` to another SQLite database, then recorded dilemma `test`. Recorder returned success. Victim database became JSON and could no longer open. Write to an exclusively created sibling temporary file, then atomically rename it over the destination.

3. **Reload starts paid generation without a click.** [play.html:695](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/server/play.html:695) — With `root` awaiting a move and `other` completed with an empty floor, saved `at:{base:"root",id:"other",step:"floor"}` in `last-word.v2`. Chrome reload triggered ten fake calls and completed `root`. Validate timeline membership and require explicit interaction before every paid pass.

4. **Old driver writes into replacement debate.** [sqlite.ts:144](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/store/sqlite.ts:144) — Delayed opening, deleted stream, recreated same ID immediately with another topic, released old opening. Reproduced on fourth iteration with real clock. Old driver completed new debate using old speech. Millisecond timestamps collide. Use unique stream-generation identifiers.

5. **Migration silently drops existing data.** [migrate.ts:62](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/store/migrate.ts:62) — Added populated `debates.notes` and a reporting view to legacy fixture, retaining its version. Migration succeeded, discarded notes and left view referencing nonexistent `debates_legacy`. Backup retained original. Verify actual legacy schema and dependent objects before rebuilding, refusing unexpected differences.

### Medium

6. **Trailing space bypasses exclusive lock.** [sqlite.ts:233](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/store/sqlite.ts:233) — Two processes opened `x.db` and `x.db ` exclusively. Both saw the same rows. SQLite adapter trims filenames. Normalize once before locking and opening.

7. **Retried pickup skips the viewer’s move.** [play-server.ts:209](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/server/play-server.ts:209) — Failed first opening, POSTed `/pass`, then repeated identical request after floor appeared. First request made three calls, retry made ten more. Distinguish pickup from passing or require expected phase.

8. **Queued call starts after deadline.** [limiter.ts:34](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/play/limiter.ts:34) — Occupied both slots, queued third under 10 ms deadline, blocked event loop 50 ms, released slots. Third provider call started at 55 ms before timer fired. Check absolute deadline before dispatch.

9. **Async sink failures escape isolation.** [port.ts:135](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/obs/port.ts:135), [feed.ts:103](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/obs/feed.ts:103) — Rejecting async `JsonlObs` and `SseFeed` callbacks produced 70 unhandled rejections. Existing isolation tests bypass these adapters. Return callback results so guards catch rejected promises.

10. **Winner disagrees across views.** [stats.ts:119](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/protocol/stats.ts:119) — Equal scores with both readings naming A produced viewer winner A and stats draw. Persona memory uses same incomplete rule. Share format-aware winner resolution.

11. **Damaged vote prevents homepage loading.** [play.html:511](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-19e1247a-2dc3d1da68678450/src/server/play.html:511) — Chrome reload with `ended:{other:1},vote:{other:"c"}` displayed permanent loading error. Validate stored vote values before indexing cast.

### Held up

295 targeted tests passed. Forced SIGKILL after backup, table copying, dropping originals, version stamping and commit preserved all 12 fixture events and SQLite integrity. Ordinary symlink locking, stale PID recovery, malformed URLs, Host/Origin/JSON/size guards, direct GETs, shutdown cancellation, sealed-line visibility and classic golden scenarios held up.

No paid calls. Checkout clean.
