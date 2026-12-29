VISION: yes — Debater A's label and left rule are blue, Debater B's are orange, and on the desktop waiting screen that blue rule sits alone near the top-left of a blank white page.

**Verdict:** functional debug viewer, not yet entertainment. Overall 3.5/10.

**First look.** Page opens nearly empty: 20.8px bold topic, grey "genre: philosophy · debate b1", bold "live", then blue rule + "DEBATER A", no text (shot 1). Eye finds the title, then nothing. No primary action exists; the sole control is 13px grey "▸ raw event log", a debug tool.

**Objective defects (shots + live runs)**
1. Rounds 2–4 show no speech. One block per debater; later speeches append into the round-1 block, no separator ("…tonight.Suppose…", "…now?No, and…"). Rounds 2–4 hold only grey "turn accepted" lines; A's rebuttals land above B's speech they answer. Live: 8 `turn_delta` events, 2 `.turn` blocks (shot 3).
2. No verdict. End state is "completed (10 calls)" + "judge done"; winner, scores, reasons absent (shot 3 bottom).
3. Failure unreadable. Real reason ("failed: uncaught_error: …") shows for 1 ms, then "stream closed" overwrites it in the same black bold style as "live". No cause, no next step, no transcript marker (shot 4; measured in fail mode).
4. Page dies with server. Reload after end gives "This site can't be reached — ERR_CONNECTION_REFUSED"; transcript lost (shot 5). Page still retries `/feed` every 3 s.
5. Participants anonymous: "DEBATER A / DEBATER B". No names, no famous minds, no side, no "round 1 of 4".
6. Machine text on screen: "(10 calls)", "debate b1", "turn rejected (empty_output)", "turn accepted", "round complete"; tab title "agentic-debate — live feed".
7. Red rejection line sits below the speech it does not concern, so that speech reads as rejected (shot 2).
8. Contrast on white: grey #888 3.54:1, blue label 3.34:1, orange label 3.16:1 at ~13px, all under 4.5:1. No `aria-live`; speakers are plain `div`s. "raw event log" target is 20px tall.
9. Waiting state = label + blank space; zero animation, no "thinking" cue (shot 1). Desktop measure ~105–110 characters per line, one paragraph per speech. Follow-scroll skips marker lines; view ends ~370px above page bottom.
10. Normal launch command fails (packet README; not re-run).

**Subjective.** Professional: clean system type, 16/24 body, restrained two-colour coding, coherent dark mode. Amateurish/generic: default-font page, no brand or layout identity; reads as developer tool. Cognitive load: reader must rebuild round order and who-answers-whom unaided. Enjoyable: the writing itself ("I am sorry to report that somebody always eats the last slice…") is the only pull. Discourages: no payoff, merged text walls, blank waits. Return for: named minds, verdict, visible round structure.

**Top 5 improvements**
1. One speech block per turn under its round header. Acceptance: 4-round fixture shows 8 blocks; each "— round N —" is followed by that round's blocks; no "now?No" joins; each rebuttal sits below the speech it answers.
2. Show verdict. Acceptance: after judge finishes, page shows winner, three 1–5 scores, rationale; status is a plain sentence without call counts.
3. Real failure state. Acceptance: cause plus next-step line persists while page is open and differs from live/completed by colour and text; transcript gets "debate interrupted" marker.
4. Participants and progress. Acceptance: every block labelled with name and side; header shows "Round 2 of 4"; waiting shows "<Name> is thinking…" with a visible cue.
5. Hide telemetry. Acceptance: calls, debate id, "turn accepted", "round complete", "(empty_output)" absent from default view; raw log sits behind a labelled "Debug" toggle inside a capped, scrollable box.

**Preserve.** Blue/orange speaker coding with left rule; follow-scroll that stops when reader scrolls away; 16/24 body with 318px text width on mobile and no horizontal overflow; working dark mode.

Confidence medium: fixture only (one delta chunk per turn, scripted content); desktop, mobile viewport and dark mode run live.

```json
{"scores":{"hierarchy":3.5,"typography":4,"clarity":3,"first_use":2.5,"consistency":6,"density":4,"personality":1.5,"entertainment":2.5,"accessibility":4.5,"responsive":6,"polish":2.5},"overall":3.5,"coverage":"100%","confidence":"medium","critical":["Rounds 2-4 show no speech: later turns merge into round-1 blocks (shot 3)","No verdict or winner at debate end (shot 3)","Failure shows only 'stream closed'; real reason overwritten after 1 ms (shot 4)","Reload after end returns ERR_CONNECTION_REFUSED; transcript lost (shot 5)","Participants anonymous (DEBATER A/B); no names or round progress","Normal launch command fails (packet README, not re-run)"]}
```
