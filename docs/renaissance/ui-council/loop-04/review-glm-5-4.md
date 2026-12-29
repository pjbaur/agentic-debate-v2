# Loop 4 review: glm-5.4

## Verbatim answer

VISION: yes — `01-front-desktop` is split into a light-blue left half and a tomato-red right half, each with a short serif line ("Tell them" / "Let them dream") at lower left.

## What I ran
Headless Chrome, packet server. Four debates to the verdict at `?speed=6` (90 s script limit): by mouse and keyboard-only, each at 1440×900 and 390×844. Default-speed pacing measured on three speeches only. No horizontal scroll at six sizes, 320×568 to 1440×900. Also run: Leave/Continue, reload, re-asking, "No bet", "Leave it to them", Whole turns, reduced motion, poster download, judge table. All 42 screenshots opened. Zero console errors.

Fine: contrast ≥ 5.7:1, focus ring on every control, most controls 44–51 px, reduced motion gives manual whole turns.

Packet screenshots: `/private/tmp/claude-501/-Users-paulbaur-projects-agentic-debate-v2/844d6e01-2000-48f9-89e3-ddca686e5447/scratchpad/pk/j7-r/screens/`. My captures: `/tmp/j7-r-review.anzkm3/shots/`.

## Ten answers
1. Bold, confident poster with its own voice.
2. The large serif line on the speaker's colour (`05-answering`), then yellow "That landed".
3. Yes. One yellow button in the black bar; four black "Ask … this" buttons on `03-floor`.
4. Disciplined palette; a typeface per thinker; a verdict that names the side you leave with (`12-verdict`).
5. Defect A below; a command name in the footer (E).
6. Not generic. Copy has a voice: "You called it.", "I still miss Wagner's dinners." (`g.png`).
7. "Your bet" is a second decision before any argument. Phone bet cards are tall and empty (`04-bet-mobile`). Verdict page 2700 px long.
8. Yes. Bet, five words, sealed lines, vote. Lines up to 5.9 s apart at speed 1 feel slow.
9. Defect A as a keyboard user; 54 s to my first decision at speed 1.
10. "How it went each way", eight more dilemmas, the poster.

## Objective defects (reproduced)
- **A. Arrow-key trap.** Press ← or → on the front page, "Your move", "Your bet" or "The answer". Each later speech then stays on its first line (followed to the end once; `ST-end/02-stuck-Argument-1.png`). The bar still shows "Pause". Pause → Resume does not restore it; only → / Next moves it. Sealed lines did not open. Control runs never stalled. Seen at `?speed=6`, not re-tested at speed 1. Mouse unaffected.
- **B.** In Whole turns (chosen, normal motion) the speech waits for Next, yet the hint read "The lines move on by themselves…" (seen once; re-check). Under reduced motion the hint is right.
- **C.** Argument 4 shows its first line, yields to "Five words. You first.", then shows the same line again (`08-five-words`).
- **D.** Small: a mouse click on a bar button drops focus to `body`; no skip link; "Save the poster" gives no on-page confirmation.
- **E.** The front footer shows `play --live` and "costs money" to a non-technical player.
- **F.** At 320×568 the bar takes ~45% of the height; topic column ~8 characters wide.

## Subjective preferences
- 54 s to the first decision at speed 1 (openings 25 s + 21 s).
- Sealed bands are large empty fields until they open (`10-sealed-lines`).
- "Continue" is a thin strip while the hero promotes a new dilemma (`13-continue-desktop`).

## Five improvements
1. Fix A. Accept: after ← and → on every non-speech screen, later speeches play by themselves at speed 1, the bar label matches the state and sealed lines open within 3 s. Add a regression test.
2. Reach the first decision sooner. Accept: "Your move" within 30 s of the side choice at speed 1.
3. Let Continue win on return. Accept: with an unfinished debate, Continue is at least as large as the hero choice and Enter on it resumes.
4. End the last speech cleanly. Accept: no line shown twice around "Five words"; the Whole turns hint names the control that moves on.
5. Speak plain. Accept: no command names or backticks in player-facing copy; "Save the poster" shows a visible confirmation.

## Keep
- Bet history squares and "You called it." (`04-bet`, `06-reckoning`).
- The yellow "your side" tag (`g.png`) and the verdict line about the side you leave with (`12-verdict`).
- "Ask again. (Socrates stood by it.)" on an asked card; the shareable poster.

## Not assessed
Real touch device, on-screen keyboard, screen reader, other browsers, a whole debate at speed 1, the "That landed" list on the verdict.

## Process
The harness stopped the server twice at its ~30 min background limit; I restarted it and stopped it at the end. Nothing is left running. One `rm` in a compound command was refused earlier; not worked around. No curl or wget used.

```json
{"scores":{"hierarchy":8,"typography":8,"clarity":7,"first_use":7,"consistency":8,"density":7,"personality":9,"entertainment":8,"accessibility":5,"responsive":7,"polish":7},"overall":7.5,"coverage":"85%","confidence":"medium","critical":["Arrow key on a non-speech screen silently freezes every later speech while the bar still shows Pause; Pause/Resume does not restore it."]}
```
