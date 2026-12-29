# DECISIONS

| # | Decision | Why | Dissent kept |
|---|---|---|---|
| 1 | Flagship: hold a speaker to one sentence, straight after the openings | Four of six threads chose it once they had read each other. Fastest to a visible consequence | Creative: the human should be able to lose |
| 2 | Whisper cut | A, B, C, E and F all rejected it for v1: a coached reply may be sampling luck and the player cannot tell | Architect: keep it expressible |
| 3 | A challenge replaces the speaker's next task, as its own turn | Debate: in the transcript alone it would be politely absorbed | - |
| 4 | No forced concession | Critic: it manufactures the outcome the player is trying to catch | Debate: concessions were its best beat |
| 5 | "Without you" is optional, never the headline | Two samples differ anyway; influence is unprovable | UX: a ten-second flip may still be a payoff |
| 6 | Assigned sides and about 500 words | Unanimous. Today nobody is given a side and turns may reach 4,000 characters | - |
| 7 | Forking copies a prefix into a new stream with one new event | Architect: no gates needed; parent stays untouched | - |
| 8 | Recorded debates ship with the app, written by isolated agents and labelled | First session costs nothing | - |
| 9 | The old behaviour stays the default for existing commands | Repository invariant | - |
| 10 | Live calls wait for the owner's approval | Standing instruction | - |
| 11 | The judge reads every debate twice with the names exchanged | glm-5.4 favours whoever is called TWO (EVALUATION.md) | Doubles the judge's cost |
| 12 | One process that spends money per database, by a lock file; plain `run` and `live` stay unlocked | Two servers paid for the same turn. The implementer locked every command; that would have broken parallel runs, which worked before | Implementer: `resume` can still pay for a turn a `run` is making |
| 13 | A question is answered with this server's model and limits, not those in the recording | An imported file could choose what the visitor pays for | - |
| 14 | Loop 3 works on the second half of a debate, stakes for the bet, and something to take home; no new screens around them | Both reviewers and both pair judges: strong start, repetitive middle | - |
| 15 | The shipped library is curated: weak timelines are left out, and a dilemma is recorded again when one bet always wins | A visitor judges the app by its first debate. EVALUATION.md says how many were left out | It shows the engine at its best, not its average |
| 16 | The page never shows a speech before it is given, and every summary is made from one place (`journey`) | Three reviewers found two stories on one screen | - |
| 17 | The halfway vote is gone; the visitor's five words are written there and opened at the end | Reviewers counted eight small rituals. Nobody praised the halfway vote; the long second half still needs one move | It told a nice story ("went over halfway, and came back") |
| 18 | Ruling an answer fair or a dodge is the way on, not a control beside it | One act instead of two, and its effect is stated | A visitor can no longer go on without ruling |
| 19 | Bet and outcome share two phrases: "stand by it", "give ground" | Two reviewers: three terms for one idea | "Takes it back" was stronger; it is now the line below |
| 20 | A database somebody added columns or views to is not upgraded, but refused | Rebuilding the tables would drop what they added; the backup alone is not a warning | - |
| 21 | Nothing is ever paid for without a press: a saved place may open a screen, never start a run | Found twice by code review, on two paths | - |
| 22 | The stance is the speaker's own word, also when a reader would call it otherwise | A second model as referee could be wrong too, and would cost a call and a wait at the best moment | GPT: a scored concession should be provable |
| 23 | "To your move" is offered in every finished opening, also the first | Two reviewers in two loops; the rule is shown again at the move | Whoever skips misses the openings, which carry the argument |

Rejected ideas: tournaments, leaderboards, audience voting for one person, argument maps, automatic grudges, avatars,
more judges, persona marketplace, accounts, side-by-side diff of timelines.
