# Loop 2 review: glm-5.4 (zai)

## Verbatim answer

VISION: yes — [screens/01-front-desktop.png](screens/01-front-desktop.png) splits the first screen into a cornflower-blue (#9fc6ff) left door, "Socrates · Tell them", and a vermilion (#f5503a) right door, "Friedrich Nietzsche · Let them dream", each name in a different typeface.

**Run.** `start.sh` + headless Chromium. Four debates to the verdict: 1440×900 mouse; 390×844 touch; 1280×800 keyboard only; 640×400 (= 200% zoom). Also 375×667 to the reckoning, 320×568 to the floor, reduced motion. Server and browser each hit the background time limit once; restarted; both stopped at the end. Not exercised: live mode (absent in static packet), "Say nothing" on the floor, "Hear who won" jumps, real screen reader, Safari, Firefox, real devices.

**Scores:** hierarchy 8, typography 8, clarity 7, first use 8, consistency 8, density 7, personality 9, entertainment 8, accessibility 7, responsive 7, polish 8. Weighted: 7.8.

**BRIEF questions**
1. First impression: theatre poster. Confident, no template smell.
2. Attention first: headline dilemma, then two coloured doors; in the room, one large line on a coloured stage (`02-opening-*`).
3. Primary action obvious: yes. Doors fill the screen; later screens use yellow/ink cards and sticky halves.
4. Professional: typographic system (Avenir Next + one face per person), four-colour palette, sentence-style controls.
5. Amateurish/unfinished: empty space. Bet cards ≈240px tall around two short lines (`04-bet-*`); five-words page: ≈300px blank, 1310px writing line, 42×12px slot boxes ([08-five-words-desktop.png](screens/08-five-words-desktop.png)).
6. Generic or AI-made: no. No gradients, shadows, dashboards.
7. Unneeded load: slot boxes' meaning; "Or Say nothing." row (`11-verdict-*`); seven answer lines as Tab stops before the ruling; "Leave" last in Tab order though top-right.
8. Enjoyable: yes. Bet, answer, "You lost the bet.", sealed lines, your vote first. About four minutes a debate.
9. Discourages: ≈44 s of openings before the first input, unless skipped; on short phones the ruling sits below the fold while "Let them go on" stays sticky.
10. Brings back: "How it went each way", unheard cases, taking the other side.

**Objective defects**
- Side buttons' accessible names omit the question: accessibility tree says "Check it I'm with Nietzsche". Screen-reader users tabbing hear no dilemma. Top doors same.
- 375×667 reckoning: page 892px tall; ruling buttons at y=750; sticky pair at y=585.
- 640×400: "Seal it" ends at 429px; "Socrates won" cut at the fold. No horizontal overflow at 320, 375, 390, 640.
- Five-word slots stop at five: six or seven words look complete until "Seal it" objects.
- Room footer: "Back" and "Next" 38px wide; all else ≥ 44px.
- Line mode gives no hint that stage tap advances or line tap marks; Whole turns has one.

Verified good: contrast 5.65–19.5:1; 3px focus rings; heading focused per screen; live regions; reduced motion (whole turns, no animation); zoom allowed; full keyboard play (Tab, Enter, Space, ArrowRight).

**Subjective preferences**
- Ballot (`10-who-won-*`) and "What you kept" set the lines that carry your vote at ≈17px on phones: smallest text on the page.
- Continue bar ([12-continue-desktop.png](screens/12-continue-desktop.png)) is quiet beside the 78px headline.
- Selected floor tab shows only an ink underline.
- "Friedrich Nietzsche" in light Bodoni on red is the faintest text on the front.
- "GLM-5.4" on the first screen: jargon. Honesty right, name not.

**Five improvements**
1. Name side buttons with the question. Acceptance: every door and list button: name = question + stance + "I'm with X"; visible text inside the name.
2. Put the ruling before "go on" on short screens. Acceptance: at 375×667 and 640×400 both ruling buttons are visible without scrolling, or the sticky bar offers the ruling first; bar ≤ 20% of viewport height.
3. Keep the primary action in view at 200% zoom. Acceptance: at 640×400 the primary action's bottom edge ≤ viewport height on every screen, or its row is sticky (five words, ballot).
4. Live feedback in five words. Acceptance: a sixth word shows "That is 6. It has to be five." at once; slots ≥ 24px tall at 390 wide; phone shows focus or "Tap to write".
5. Enlarge the words that carry the vote. Acceptance: quoted lines on ballot and "What you kept" ≥ 22px on phones.

**Worth keeping**
1. Colour = seat, yellow = you, on every screen.
2. Second-person consequence lines: "You lost the bet. You said Darwin would stand by it."; "You came in with Curie. You are leaving with Darwin."
3. One face per person, plus honesty: "Each was argued once. Another night could end differently."; "Not real quotations."

Scratch (13 MB) stays at `/var/folders/27/2lxwgvn91656cpppj15jcvfm0000gn/T/x6r2review.w7dIrgEi2v/`; deletion needs approval.

```json
{"scores":{"hierarchy":8,"typography":8,"clarity":7,"first_use":8,"consistency":8,"density":7,"personality":9,"entertainment":8,"accessibility":7,"responsive":7,"polish":8},"overall":7.8,"coverage":"85%","confidence":"medium","critical":["Side buttons carry no question in their accessible name: a screen-reader user tabbing the dilemma list hears only 'Check it, I'm with Nietzsche'."]}
```
