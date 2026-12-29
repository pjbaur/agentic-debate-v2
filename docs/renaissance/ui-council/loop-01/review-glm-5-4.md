VISION: yes

Screenshot-only detail: in 07-argument-desktop a lone yellow block sits after the word "Socrates" at bottom-left, with no number or label to say it counts lines that "landed".

## Coverage

**Exercised:** all 36 screenshots; the live app at 1280×800 and 390×844: one full debate to the verdict, twice, covering both challenges, two bets, the dodge ruling, five words and the vote; a second debate via "Say nothing"; both playback modes, Pause, Back, Leave, keyboard only, reload mid-way.

**Not exercised:** "No bet. Just ask.", "Just open theirs", clipboard content, two of four debates, real touch devices, other operating systems, 200% zoom.

## Impressions

1. **First impression:** a confident editorial poster that knows what it is.
2. **Attention first:** two colour blocks, each holding one short serif claim (01).
3. **Primary action:** obvious on the front page and the floor. During playback the only filled button, "That landed", explains nothing.
4. **Professional:** type pairing, colour as speaker identity, one idea per screen, honest empty states, focus moved to each heading, contrast 11:1 or better.
5. **Unfinished:** a five-word field that cannot show five words (08); a browser-default score table and triangles (11); a stale tab title.
6. **Generic or AI-made:** no. But model names fill the first screen's intro and sit under every speaker, which addresses the wrong visitor.
7. **Needless load:** four verbs for one reply (narrows, stands by, take it back, dodged); a bet asked before the options mean anything; no sense of progress.
8. **Enjoyable:** yes. Betting before the answer is a real hook, "You called it." pays off, and my five words reach the verdict. Default pacing is slow: about 10 seconds a beat.
9. **Would stop me:** slow reveals, a "Leave" that loses my place, not reading my own line.
10. **Would bring me back:** "You have heard 2 of the 3 ways this went" and the untried "Say nothing" row.

## Scores

Hierarchy 7.5, typography 7.5, clarity 6.5, first use 7.5, consistency 7.0, density 7.5, personality 8.5, entertainment 8.0, accessibility 7.5, responsive 6.0, polish 6.5. **Weighted overall: 7.3.** Coverage 100%. Confidence high.

## Objective defects (seen live)

- **Critical.** The five-word line goes into a single-line field at 64 px bold (27 px on phone). At 1280 a long line lost its first letters; at 390 a valid 34-character line needs 450 px in a 335 px field.
- "No. Socrates dodged" (06) is a toggle styled as a stamp, sitting under "You called it." Pressed, it becomes "You call that a dodge." and a yellow "Dodge. Take that back".
- "That landed" credited Socrates while I was reading Darwin; the turn had changed under the button.
- "Leave" asks nothing. Choosing the same debate again restarted it at the opening. Reload does restore.
- On phone the reckoning's forward bar is cut by the fold and follows the yellow secondary action (06-mobile).
- Socrates's block is indented about 145 px in 07 but flush left in 05.

## Subjective preferences

Model credits belong in one closing line. Tally blocks without numbers read as a stray cursor. The mode toggle is named for its destination. The verdict column leaves a third of 11-desktop empty. Avenir Next and Rockwell are macOS fonts; fallback elsewhere is unverified.

## Five improvements

1. **Show the whole five-word line.** Acceptance: a five-word line up to 60 characters is fully visible at 390 px and 1280 px without horizontal scrolling.
2. **Make the ruling a visible choice.** Acceptance: two yellow buttons ("Fair answer" / "No, a dodge"); the active one is marked in text and with `aria-pressed`.
3. **Explain "That landed".** Acceptance: a first-time hint names the line on screen; a press highlights that line and announces speaker and count; a press during a speaker change applies to the line shown.
4. **Show where I am.** Acceptance: every screen from opening to closing lines reads "Turn 3 of 7" or equivalent, announced once per change.
5. **Guard "Leave".** Acceptance: it asks first; the front page offers "Continue"; the tab title matches the current screen.

## Worth preserving

The "You asked" box kept beside the answer (05, 06). "The judge says Socrates. You say Darwin.", the name in the winner's colour (11). Floor rows that tell the truth: "Heard. The reply: narrows it." and "Not heard yet".

```json
{"scores":{"hierarchy":7.5,"typography":7.5,"clarity":6.5,"first_use":7.5,"consistency":7.0,"density":7.5,"personality":8.5,"entertainment":8.0,"accessibility":7.5,"responsive":6.0,"polish":6.5},"overall":7.3,"coverage":"100%","confidence":"high","critical":["Five-word line is clipped in a single-line field (08), worst on phone.","'No. Socrates dodged' is an action styled as a stamp (06).","'Leave' discards the debate's place with no confirmation or Continue."]}
```
