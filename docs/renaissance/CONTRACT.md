# CONTRACT - the Last Word format (`last_word_v1`; `last_word_v2` and `last_word_v3` have the same shape and other texts)

Everything here is additive. A debate without `format` behaves and serialises exactly as before.

## Snapshot
`debate_started.format?` (optional key, omitted when unused):
`{ id: "last_word_v1", sides: { debater_a: { label, stance }, debater_b: { label, stance } }, cards: { debater_a, debater_b } }`
`stance` is the instruction ("FOR: tell them it is bad."), `label` the line on the door ("Tell them."), `cards` the short persona bodies
(`personas/cards/<slug>.md`), snapshotted like `genre_hints`. Requires `max_rounds: 4`, `judge_count: 1`, moderator flags off; rejected before any call otherwise.
Beat texts, word targets and the floor position are versioned constants in `src/format/lastWord.ts` (pure, no store, no port).

## Shape
Rounds 1-4 are the existing rounds: openings / question, answer and return / press, hit back / last words.
Floor: after `round_completed` 1.

## New events (one migration covers all; engine-authored unless stated)
| Event | Payload | Actor |
|---|---|---|
| `floor_prepared` | `{ options: [{ role_key, turn_seq, quote, cases: [string, string] }], usage }` (one option per speaker) | engine |
| `debate_forked` | `{ parent_id, parent_seq }` | engine |
| `challenge_raised` | `{ role_key, turn_seq, quote, text }` | **audience** (new actor type) |
| `challenge_answered` | `{ role_key, stance: "stand"\|"narrow"\|"withdraw", text, usage }` | debater |

All are `running -> running`. `quote` must be a verbatim substring of the accepted turn at `turn_seq` spoken by `role_key`; `text` is 1-200 characters.
`final_result_recorded.epilogue?`: `{ crux, turning_point: { turn_seq, quote, effect }, best_line: { turn_seq, quote }, to_the_loser }`. A quote that is not verbatim drops that
item (null), never the verdict. KPI keys and the winner rule are unchanged; in this format `framework_integrity` means "kept to their own stated rule, or owned the change".

## Flow
`nextAction`, format on: after round 1, if no `floor_prepared` and not a fork -> `prepare_floor` (moderator role and usage bucket; a confused reply records an empty `options`).
With a `challenge_raised` and no answer -> `answer_challenge` (ordinary turn retry rules; unparseable stance is a retry, then the debate aborts like any turn).
Then rounds 2-4 and the judge as today.
Runtime param `stopAtFloor` (like `feed`: never snapshotted): the driver returns `{ state: "running", awaiting: "move" }` once the floor is prepared.
Pass = resume without `stopAtFloor`. Challenge = `forkWithChallenge(store, parentId, { role_key, turn_seq, quote, text })`: one transaction copies `debate_started`, round 1 and its
accepted turns into a new stream, appends `debate_forked` and `challenge_raised`. The parent is never written. Usage counts only events after `debate_forked`.

## Visibility
Debaters and the judge both see the challenge and its answer (it was said in the room). `floor_prepared` reaches nobody but the viewer. The stance marker is never shown to a model.
The epilogue never reaches a debater. Persona memory and stats ignore forks, and debates imported from a recording (`debate_started.imported?`).

## Migration
`src/store/migrate.ts`: known legacy fingerprint -> rebuild `events` and `debates` with the new CHECKs inside one transaction, preserve every byte, verify counts and foreign keys, stamp last.
Unknown fingerprints still throw `SchemaDriftError`. A file database is copied to `<path>.bak-<version>` first.

## Viewer API (loopback only)
`projectPublic(events)` -> names, sides, motion, turns, floor options, challenge, answer, verdict; no prompts, cards, usage or rejected attempts.
`GET /api/library`, `GET /api/debates/:id`, `POST /api/debates`, `POST /api/debates/:id/challenge`, `POST /api/debates/:id/pass` (optional `pickup: true`: continue what broke off, never pass a waiting move). `POST /api/debates` takes an optional `requestId` (8-64 of `[A-Za-z0-9-]`); the same one again returns the same id. Polling, no new stream protocol. One runner per debate.
Recorded debates are event streams in `recordings/*.json`, validated on load, served through the same projection.

## Sealed five words (added after the loop 1 experiment)
After round 4 and before the judge, each debater writes one line of exactly five words without seeing the other's. Event `final_line_recorded` `{ role_key, text, usage }`
(debater, `running -> running`). A line that is not five words is asked for again, up to three times in all, and the nearest is kept; it can never abort a debate. Neither the opponent nor the judge sees it.

## Public projection (what the page reads)
```ts
type Who = 'a' | 'b';
type Beat = 'opening' | 'held' | 'question' | 'answer' | 'press' | 'hit_back' | 'last_word';
interface PublicDebate {
  id: string; parentId: string | null; motion: string; recorded: boolean;
  status: 'running' | 'awaiting_move' | 'completed' | 'failed' | 'aborted'; failure: string | null; // plain words
  cast: Record<Who, { slug: string; name: string; label: string; writtenBy: string }>;              // writtenBy = model, or "m1 and m2" when several wrote for them
  turns: { seq: number; who: Who; beat: Beat; text: string; stance?: 'stand' | 'narrow' | 'withdraw' }[];
  floor: { who: Who; turnSeq: number; quote: string; cases: string[] }[];
  challenge: { who: Who; turnSeq: number; quote: string; text: string } | null;
  finals: Record<Who, string> | null;
  verdict: { winner: Who | null; crux: string | null; turningPoint: { turnSeq: number; quote: string; effect: string } | null;
             bestLine: { turnSeq: number; quote: string } | null; toTheLoser: string | null;
             scores: Record<Who, { clash: number; impact: number; integrity: number }> } | null;
}
interface LibraryItem { id: string; motion: string; recorded: boolean; status: PublicDebate['status']; createdAt: string;
  cast: PublicDebate['cast']; timelines: { id: string; challenge: PublicDebate['challenge']; stance: 'stand' | 'narrow' | 'withdraw' | null; winner: Who | null; judged: boolean }[] }   // first = no interruption
```
Winner: higher KPI sum over two readings of the debate, in which the speakers exchange the names ONE and TWO (loop 2: the judge favours TWO).
On a tie, the winner both readings name; otherwise (also with one usable reading) null, and the page says the judge could not split them.

## Added after the loop 1 reviews
- **Paid generation is opt-in.** `debate play` serves recordings and stored debates only. `POST /api/debates`, `/challenge` and `/pass` answer 403 with a plain sentence unless the server was started with
  `--live`. The page asks `GET /api/library` for `{ live: boolean, items: LibraryItem[] }` and hides what it cannot do. Playing recordings never constructs a real port.
- **Outcomes per timeline.** `timelines[].stance` and `.winner` let the page show how each heard branch went. The page shows only branches the visitor has heard, states them as facts, and never says the question caused the result. `judged` is false when the judge never gave a usable verdict, so a missing winner is not shown as a draw.
- **Floor quality.** Each case must make the quoted rule cost its speaker something: applying it should produce a result the speaker would dislike or a reader would find absurd. Plain words, one situation, at most 20 words, ending so
  that it is obviously a question to that speaker. Both speakers get an option.
- **Honesty.** Every screen that starts or ends a debate says the voices are simulated and names the models that wrote them.
- **Two kinds of case** (`floor_two_kinds`, `held_choices` in `content/dilemmas.json`): one the speaker should bend to, one they could stand on at somebody else's cost. The bet is two-way: stand, or give ground (narrow or withdraw).
- **Word caps**: 1.5x a beat's target is a normal length rejection; the last allowed attempt is accepted if within `max_turn_length`.
