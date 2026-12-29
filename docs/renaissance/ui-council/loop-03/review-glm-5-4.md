# Loop 3 review: glm-5.4

## Verbatim answer

VISION: yes — the front door is a pale blue left half (#9fc6ff) saying "Tell them" beside a red right half (#f5503a) saying "Let them dream" (01-front-desktop.png).

**Ran.** Viewed all 43 packet screenshots. Played four debates to the verdict in headless Chrome at 12× speed: 1440×900 mouse, 1440×900 keyboard, 390×844 touch, 390×844 keyboard (65 Tab presses). Probed 320, 768, 1024 and 1920 px widths on seven screens each. No JS exception; only console noise is the expected `/api/library` 404. Server and browser are stopped.

**Ten answers**
1. First impression: confident poster; I know what to do.
2. Attention first: the two claims, "Tell them" / "Let them dream".
3. Primary action: obvious on every screen; least clear on the verdict, where four ways, a poster and three links compete.
4. Professional: typography and copy.
5. Unfinished: reckoning reflow, the "Or:" strip, the sway tab title.
6. Generic: no.
7. Cognitive load: about ten named steps in one sitting, introduced one at a time; the first bet is the steepest.
8. Enjoyable: yes; ruling an answer and opening the sealed lines most.
9. Discouraging: a tap on empty stage space skips a line; long verdict on a phone; a bet before the first answer.
10. Return for: "Not heard yet", six more dilemmas, the poster.

**Scores** (weight, reason)
- Hierarchy 9 (12%): one idea, one primary action per screen.
- Typography 9 (12%): a face per character; headings scale 31–83 px; smallest text 15 px.
- Clarity 8 (12%): plain, short copy. Minus: bet words "Stand by it" / "Give ground" differ from outcomes "stands by it" / "narrows it" / "takes it back"; a ruling's effect is not stated.
- First use 8 (10%): the front page explains the game in two sentences. Minus: nothing says the speech starts by itself.
- Consistency 8 (8%): bars, pair bars, "Leave" and colours repeat. Minus: tab title "Where are you now?" against heading "Who has you now?"; turn total changes from 8 to 9 after a challenge.
- Density 7 (8%): speech screens are airy by design; the verdict runs 2.9 screens on desktop, 4.1–4.6 on a phone, 5.8 at 320 px.
- Personality 9 (10%): poster colours, character faces, own voice.
- Entertainment 8 (10%): the loop and the reveal pay off. Minus: the first move stops at "What will Socrates do?" before any answer.
- Accessibility 8 (6%): each screen focuses its heading; live regions; 3 px focus ring; controls ≥ 44 px on all probed screens; Space, arrows and M work; reduced motion opens in Whole turns (from code). Minus: 10 Tabs reach the first ruling button, since each answer sentence is a tab stop.
- Responsive 7 (5%): no horizontal overflow at any width; phone tabs for the two rules. Minus: the longest reckoning exceeds the window (996 px at 1440×900, 979 px at 390×844), so the next-step bar sits on the fold; the "Or:" strip scrolls sideways with a hidden scrollbar and cut labels.
- Polish 7 (7%): on a "narrows it" reckoning the quote rewraps from 6 lines to 2 for about 1.2 s and moves the content below by 121 px (06-reckoning; `walls` keyframes).

**Objective defects.** 1. Reckoning reflow and shift. 2. Long reckoning overflows the window. 3. "Or:" strip has no scroll cue. 4. Sway tab title differs from its heading. 5. Packet: 01b-front-whole-laptop.png is the verdict image (same md5 as 11-verdict-laptop.png). **Critical: none** — every run reached the verdict.

**Subjective.** The pace (255 ms a word plus 0.8–1.05 s) should suit most readers; I did not feel it in real time. On a phone one two-line sentence covered 15% of the 350×467 px speech box: fitting for a stage, possibly slow for some.

**Five improvements** (acceptance criteria)
1. Keep the reckoning inside the window. Page height ≤ window height at 1440×900, 1280×800, 390×844 and 390×664; both rulings and both next-step buttons fully visible at scroll 0.
2. No reflow on arrival. Quote line count and page height stay constant from 0 to 2 s on every reckoning.
3. Announce auto-play. Until the first pause, the first turn shows "It starts on its own. Tap Pause or press space."
4. One vocabulary. Bet options and outcome headlines use the same words, or the headline states the result in the bet's words.
5. Shorter verdict on phones. "How it went each way" becomes a disclosure or two columns; total ≤ 3 screens at 390×844.

**Keep.** "The judge says Curie. You say Nietzsche." with colour-coded names (11-verdict). "That landed" marks that return on the ballot ("Nothing landed." on the other side). Leave, then the yellow "Continue … Back to your place" bar (12-continue-desktop); a reload restores the place, paused.

**Not exercised.** Real-time pacing, real devices, Safari and Firefox, screen reader, on-screen keyboard, the live "Start your own" path, poster download, clipboard copy, reduced motion end to end.

```json
{"scores":{"hierarchy":9,"typography":9,"clarity":8,"first_use":8,"consistency":8,"density":7,"personality":9,"entertainment":8,"accessibility":8,"responsive":7,"polish":7},"overall":8.1,"coverage":"85%","confidence":"medium","critical":[]}
```
