# Loop 2 code review: gpt-6.3-astra (codex, reasoning effort high), commit 6b56562

## Verbatim answer

## Findings

All findings reproduced with fake ports, temporary SQLite databases or headless Chromium.

1. **High — Reload spends money automatically.** [play.html:592](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/server/play.html:592). Return two unusable floor replies, save the visitor at `step: 'floor'`, reload. Chromium issued `/pass` without interaction. Calls rose from 4 to 16 with an unreadable judge. Require an explicit continuation button when the floor is empty.

2. **High — Two servers pay for the same turn.** [play-server.ts:129](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/server/play-server.ts:129). Start two live servers on one database. Pass the same waiting debate through both while the first question remains outstanding. Both returned 200 and called `a:THE QUESTION`. The cursor check happens too late to prevent billing. Acquire a database-backed runner lease before generation, shared with `record`.

3. **High — Successful creation gets billed twice after refresh failure.** [play.html:468](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/server/play.html:468). In Chromium, abort the library GET following successful creation. The page says creation failed and invites retry. Retrying produced two debates and six calls. Preserve the returned ID and retry only the refresh. Add a persisted creation idempotency key for lost POST responses.

4. **High — Recording controls paid model and retry budget.** [recordings.ts:51](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/play/recordings.ts:51). Changed recorded `debater_b` model to `recording/alternate` and retries to seven. A new challenge made seven calls to that model despite a different live model configuration. Validation also accepted a completed recording containing zero speeches. Validate stream structure and enforce local spending limits and authorized models before importing for generation.

5. **High — Judge retries after terminal failure.** [engine.ts:1116](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/protocol/engine.ts:1116). First reading throws immediately. Second returns malformed JSON 30 ms later. Debate already failed at call 13, then call 14 started. Terminal summary reported 11. Cancel sibling work on failure and settle both readings before persisting terminal state.

6. **Medium — Duplicate cases generate duplicate paid forks.** [record.ts:91](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/play/record.ts:91). Give B two identical cases. Recording created five streams and called B’s challenge twice. Lookup uses a snapshot predating newly created forks. Deduplicate normalized speaker/case pairs within each job.

7. **Medium — Incorrect verdict on missing or conflicting readings.** [lastWord.ts:302](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/roles/lastWord.ts:302). Equal scores naming ONE plus an unreadable second reading awarded A. Opposite equal-margin readings produced a draw retaining “A wins” as crux. Require two matching nominations for tie-breaking. Omit outcome-dependent prose when no reading agrees.

8. **Medium — Crash loses judge usage.** [resume.ts:81](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/protocol/resume.ts:81). Cut immediately after the aggregate judge event. Resume changed 13 calls to 12, or 15 to 12 after malformed replies, and erased judge costs. Persist aggregate usage and call count. [engine.test.ts:456](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/tests/format/engine.test.ts:456) strips usage, and its accounting test cuts before judging.

9. **Medium — Page invents draws.** [play.html:715](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/server/play.html:715). Four unreadable judge replies displayed “The judge couldn’t split them.” Separately, a completed A win displayed “Nobody won” in comparison using pre-completion library data. Distinguish absent verdicts and refresh completed timeline outcomes.

10. **Medium — Raw failure details published.** [record.ts:128](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/play/record.ts:128). Throw `PRIVATE_DIAGNOSTIC` during a challenge, then rerun successfully. Export contains that diagnostic. Sanitize historical failure reasons before publication.

11. **Low — Wrong speaker credited.** [play.html:483](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/server/play.html:483). In the shipped parents debate’s Sundays branch, mark Darwin’s “Who checks the scales?” Chromium displayed it under both speakers. Match marks by speaker and text.

12. **Low — Corrupt storage prevents opening.** [play.html:281](/Users/paulbaur/.t3/worktrees/agentic-debate-v2/t3-1e252e77-82821191ed0f3a59/src/server/play.html:281). Set `last-word.v2` to `{"log":null}` and reload. Retry repeatedly fails. Validate stored shapes and reset malformed entries.

## What held up

174 targeted tests passed. Host/Origin checks, JSON restrictions, ordinary duplicate challenges, same-server concurrency, shutdown cancellation and default free playback held. All 35 shipped streams loaded and their projected quotes matched. No apparent credentials in shipped recordings. 10,000 randomized score merges preserved winner direction.

No real model calls. Source unchanged. Temporary artifacts removed and servers and browser stopped. Regex worst-case timing and screen-reader behavior remain unverified.
