# debate-configs

Reusable debate presets (Phase B). A preset bundles a whole debate — topic,
per-role genre, personas, and an optional config — into one JSON file, loaded
with `--config`:

```bash
npm run debate -- run --config debate-configs/darwin-vs-socrates.json
```

This spends money (it runs a real debate against `PiLlm`). Add `--db <path>` to
choose where the run persists, then `replay <id>` it.

## Cross-genre

A debate's two debaters can run under **different** genres while the judge uses
one nominal rubric. `genre` is either:

- a **string** — the single-genre shorthand (all roles share it; byte-identical
  to a plain `--genre <g>` run), or
- an **object** `{ "debater_a", "debater_b", "judge" }` — the per-role form. The
  judge's genre is the nominal genre (`debate_started.genre` and
  `prompts/<judge>/judge.md`); each debater argues in its own genre. When
  `config.genre_hints_enabled` is on, each debater's system prompt carries its own
  `prompts/<genre>/hints.md`, and the judge's carries the nominal genre's.

Persona `genre:` frontmatter is advisory only — nothing forces a persona and its
assigned genre to agree, so `darwin` (a science persona) can argue the science
side against `socrates` (a philosophy persona) on the philosophy side.

## Schema

```jsonc
{
  "topic": "string (required, non-empty)",
  "genre": "string | { \"debater_a\": \"...\", \"debater_b\": \"...\", \"judge\": \"...\" }",
  "personas": { "debater_a": "slug", "debater_b": "slug" },
  "config": { /* optional; the same knobs the CLI flags set (max_rounds, judge_count,
                 genre_hints_enabled, model, …). Unknown keys are rejected. */ }
}
```

## Precedence

The preset is the base; **explicit CLI flags override it** (`flag ?? preset ??
default`). For example `--config … --genre philosophy` forces a single-genre run,
and `--max-rounds 1` overrides the preset's `config.max_rounds`. A malformed
preset (unknown key, missing topic, bad genre/personas shape) is rejected **before**
any LLM call.
