# Post-Gate Implementation Plan — Autonomous GLM/Opus Loop

**Date:** 2026-07-20
**Owner decision doc.** Execution playbook for building all post-gate work via
an autonomous two-model loop. This document is the contract; the loop reads it
plus the live ledger (`docs/post-gate/LEDGER.md`) and per-phase specs
(`docs/post-gate/phases/NN-<slug>.md`).

> **Scope caution (read once).** The core's design treats *scope restraint as
> the deliverable* — "feature-expansion-before-hardening" was the predecessor's
> root cause of remediation debt. Building all 11 deferred items reverses that
> posture and several stated conventions (`No cost field anywhere`,
> `No moderator LLM exists in the core`, one-judge/one-RFD, strict visibility).
> (Cross-session memory is held out of this run per §8.)
> This is **allowed** — every item is explicitly post-gate — but each reversal
> must be a deliberate, documented edit to `SPEC.md` / `CLAUDE.md`, never silent
> drift. The build order below front-loads foundations and low-risk additive
> work so the loop earns telemetry and confidence *before* the protocol-changing
> phases.

---

## 1. Locked decisions

| # | Decision | Choice |
|---|---|---|
| 1 | Scope | **All deferred items in dependency order** (I sequence). Resumption already shipped → certified in Phase 0. Phase 11 cross-session-memory **HELD** (§8). Net build: Phases 0–10. |
| 2 | Loop realization | **Alternating sessions (base-URL toggle)** — GLM 5.2 implements, Opus 4.8 QAs, coordinated by a ledger file + external driver |
| 3 | QA gate | **Full rigor** (suite + tsc + schema-drift + config meta-test + adversarial refute-lens + docs) |
| 4 | Plan depth | **Orchestration + per-phase briefs**; deep spec brainstormed at phase entry |

**Feasibility fact that forced #2:** the native Agent-tool `model` param accepts
only `sonnet|opus|haiku|fable`. This process is pointed at Anthropic (no
`ANTHROPIC_BASE_URL`, no provider router). A GLM subagent cannot run inside one
Anthropic session. Alternating whole sessions is the proven z.ai + Claude Code
path and, as a bonus, gives each pass **fresh context** — directly serving the
<50% context goal.

---

## 2. Roles and models

- **Implementer = GLM 5.2** (z.ai). Reads the current phase spec + ledger,
  writes code + tests, self-checks with `test:run` / `tsc`, commits WIP, sets
  ledger status → `qa`.
- **Reviewer/Fixer = Opus 4.8** (Anthropic). Runs the full-rigor QA gate (§5),
  **fixes defects itself, iterating until the gate is green**, updates
  `SPEC.md`/`CLAUDE.md`/`SCHEMA.md`, commits, marks the phase `done`, advances
  the ledger to the next phase.

The implementer proposes; the reviewer disposes. Opus is the quality authority
and is the model that decides a phase is finished.

---

## 3. Orchestration

### 3.1 Alternating-session mechanics

Two headless `claude -p` invocations per phase, launched by an external driver
(`scripts/loop.sh`, built in Phase 0).

**Critical env fact (locked):** `ANTHROPIC_BASE_URL="https://api.z.ai/api/anthropic"`
is now set **globally** in your shell, so the default `claude` points at z.ai
(GLM). The driver therefore **sets env explicitly per pass** rather than relying
on the default — the QA pass must actively override back to Anthropic:

```bash
# IMPLEMENT pass — GLM 5.2 (z.ai). Explicit, not relying on global default.
env ANTHROPIC_BASE_URL="https://api.z.ai/api/anthropic" \
    ANTHROPIC_AUTH_TOKEN="$ZAI_API_KEY" \
    claude -p "$(impl_prompt)" --model glm-5.2 --permission-mode acceptEdits

# QA pass — Opus 4.8 (Anthropic). Unset the z.ai vars so it falls back to your
# normal Anthropic auth (OAuth login, or ANTHROPIC_API_KEY if you use one).
env -u ANTHROPIC_BASE_URL -u ANTHROPIC_AUTH_TOKEN \
    claude -p "$(qa_prompt)" --model opus --permission-mode acceptEdits
```

`$ZAI_API_KEY` is confirmed present. GLM model string confirmed: `glm-5.2`.

**Anthropic auth for the QA pass (verified):** Anthropic auth is an OAuth
subscription login stored in the macOS Keychain (`Claude Code-credentials`);
there is no `ANTHROPIC_API_KEY`. Auth precedence is
`ANTHROPIC_AUTH_TOKEN`+`ANTHROPIC_BASE_URL` (z.ai) → `ANTHROPIC_API_KEY` →
Keychain OAuth. `env -u ANTHROPIC_BASE_URL -u ANTHROPIC_AUTH_TOKEN` drops the
z.ai override, and with no API key set the QA pass falls through to the Keychain
OAuth → real Anthropic/Opus. Post-restart sanity check:
`env -u ANTHROPIC_BASE_URL -u ANTHROPIC_AUTH_TOKEN claude -p "reply OK" --model opus`.
First headless Keychain read may prompt in macOS — allow it. The "Anthropic
quota" stop condition is the OAuth subscription usage limit.

### 3.2 Progress ledger — the single source of truth

`docs/post-gate/LEDGER.md`. Both models read it at the start of every pass and
write it at the end. It survives context compaction and process switches (the
reason alternating sessions need it). Machine-parseable front block + human log:

```markdown
# LEDGER
current_phase: 2
status: qa            # pending | implementing | qa | blocked | done
qa_iteration: 1
blocked_reason:       # none | question | error | quota
quota: { zai: ok, anthropic: ok }
updated: 2026-07-20T00:00:00Z   # models MUST pass a real timestamp; the driver stamps it

## Phases
- [x] 0  loop-infra + resumption close-out   done   commit=abc123
- [~] 1  observability                        done   commit=def456
- [>] 2  cost-pricing                          qa     commit=WIP
- [ ] 3  retention
- [ ] 4  redaction
- [ ] 5  stats-rollups
- [ ] 6  second-genre
- [ ] 7  prompt-extension-flags
- [ ] 8  moderator-llm            (splits 8a/8b/8c)
- [ ] 9  multi-judge              (splits 9a/9b)
- [ ] 10 streaming-ui             (splits 10a/10b/10c)  <-- last phase; loop ends here
- [-] 11 cross-session-memory     HELD (out of scope — do not enter)

## Log
2026-07-20T.. GLM  phase2 implement: threaded usage.cost through port + turn_accepted; tests green
2026-07-20T.. OPUS phase2 qa iter1: found export not byte-stable with cost; fixed; gate green; done
```

### 3.3 Per-phase spec files

When a phase begins, the **implementer first brainstorms the phase's detailed
spec** into `docs/post-gate/phases/NN-<slug>.md` (goal, scope, events/config
touched, acceptance criteria, QA checklist, sub-phase split if needed) and the
reviewer confirms it before code. This keeps the master plan lean and each pass
loading only *current phase spec + ledger*, never the whole plan — a context
discipline, not just tidiness.

### 3.4 The driver (`scripts/loop.sh`) — pseudo-code

```
loop:
  read LEDGER
  if all phases done: exit 0 (SUCCESS)
  if status == blocked: exit 0 (WAIT for `continue`)

  if status in {pending, implementing}:
     set status=implementing
     run IMPLEMENT pass (GLM env)
     if z.ai quota/auth error:  set status=blocked, blocked_reason=quota; exit 0
     if implementer raised a question: set status=blocked, blocked_reason=question; exit 0
     set status=qa

  if status == qa:
     run QA pass (Opus env)     # Opus reviews, fixes, re-runs gate until green
     case QA result:
        green      -> mark phase done; advance current_phase; status=pending
        question   -> status=blocked, blocked_reason=question; exit 0
        stuck (>N iters / unrecoverable) -> status=blocked, blocked_reason=error; exit 0
        anthropic quota -> status=blocked, blocked_reason=quota; exit 0

  goto loop
```

The driver is the autonomy. Kick it off once; it walks phases until a stop
condition. `/loop` (the skill) can wrap it, or run `scripts/loop.sh` directly.

### 3.5 Stop conditions (autonomy halts ONLY on these)

1. **Question for you** — either model hits a genuine product/spec decision it
   must not guess. It appends the question to `docs/post-gate/QUESTIONS.md`, sets
   ledger `blocked=question`, driver exits. You answer, then `continue`.
2. **Critical error** — unrecoverable: gate still red after N QA iterations
   (default N=3), broken build it can't fix, git conflict, tool failure. Ledger
   `blocked=error`, driver exits with the failure captured in the log.
3. **Token/quota exhaustion** — GLM plan out of tokens (implement) or Anthropic
   usage limit (QA). Driver detects the provider error, ledger `blocked=quota`,
   exits 0. **Waits for your `continue`.**
4. **All phases done** — driver exits SUCCESS.

`continue` semantics: on your `continue`, the driver re-reads the ledger, clears
`blocked`, and resumes at the blocked phase's next step (re-run implement or QA
per `status`).

### 3.6 Context discipline (<50% per pass)

- **Fresh process per pass** resets context every implement/QA hop — the primary
  lever, free with alternating sessions.
- **Phase sizing rule:** a phase is scoped so *each* of its implement and QA
  passes fits under 50% context. Phases marked L (`moderator-llm`,
  `multi-judge`, `streaming-ui`) **split into sub-phases** (8a/8b/8c, …) at
  entry; the ledger tracks sub-phases as first-class rows.
- **Checkpoint discipline:** if a pass approaches ~50% context, the model must
  checkpoint progress to the ledger and exit cleanly; the driver starts a fresh
  continuation pass on the same phase. Never push a single pass past the budget.
- Load only the current phase spec + ledger, not the master plan.

### 3.7 Permission posture (SECURITY — confirm before first run)

Headless autonomy means tools run without a human clicking approve. Options:
- `--permission-mode acceptEdits` (recommended) + a tool allowlist scoped to
  this repo (npm/tsx/git/tsc, file edits under the repo). Auto-accepts edits,
  still bounded.
- `bypassPermissions` runs *everything* with no prompts — **higher risk**, only
  if you accept a fully unattended agent executing arbitrary tools. Not
  recommended.
Also decide git strategy (§8).

---

## 4. Core-identity guardrails (never violated silently)

- The **engine stays the moderator**: mechanical rejection (empty/length/
  timeout) remains plain code even after the moderator-LLM phase adds judgment
  calls. No LLM in the rejection loop.
- **No module named `orchestrator`** (CLAUDE.md).
- `protocol/` imports `llm/port.ts`, **never** `llm/pi.ts`.
- **Roles stay pure** — no store access; build a request / parse a result.
- **Event-sourcing invariants** hold across every phase: state↔stream lockstep,
  `transact`-only writes, branded+`WeakSet`-validated payloads, sequence inside
  the transaction, `user_version` bumped on any schema change.
- Every reversal of a stated convention is a **ledger entry + explicit
  `SPEC.md`/`CLAUDE.md` edit** in the same phase that makes it.

---

## 5. The full-rigor QA gate (Opus must pass ALL before `done`)

Prefix commands with `mise exec --`.

1. `npm run test:run` — full suite green, no network.
2. `npx tsc --noEmit --pretty false` — clean (vitest does not typecheck).
3. `npm run gen:schema` — **no diff**; `SCHEMA.md` regenerated, drift meta-test
   green.
4. **Config meta-test** green — every new config field has a
   `tests/config/<field>.test.ts` proving a runtime effect at boundaries
   (0/absent/max). A field without a proven effect is a bug.
5. **New events** — TypeBox schema + `valid.json`/`invalid.json` fixtures;
   `validateEvent` dispatches; forged-cast dies at the store boundary.
6. **Event-sourcing invariants** (§4) verified for anything touching store/
   schema; `user_version` fingerprint updated on schema change.
7. **Visibility invariant** intact — debaters/judge see only the accepted-turn
   transcript. If a phase deliberately changes this (moderator visibility,
   cross-session memory), the change is explicit, documented, and tested.
8. **Adversarial refute-lens** — a sub-review prompted to *refute* the phase's
   central invariant (config-theater / event-sourcing / state-machine /
   visibility, whichever the phase touches). Findings are blocking.
9. **Docs** — `SPEC.md` updated (respect the ~200-line cap; growth only when the
   feature forces it), `CLAUDE.md` conventions updated on any reversal,
   `SCHEMA.md` regenerated, `docs/ISSUES.md` reflects any new open item.
10. **Clean git** — conventional commit(s), no leftover scratch `*.db`, no
    stray files.

---

## 6. Phase plan (ordered; briefs only — deep spec at entry)

Legend: **S/M/L** size (L splits into sub-phases). "Reverses" = a stated
convention this phase must edit.

### Phase 0 — Loop infrastructure + resumption close-out — **S**
- **Goal:** stand up the loop's own scaffolding; certify resumption — an
  already-shipped deferred item (`src/protocol/resume.ts`, `debate resume <id>`,
  `debate_resumed`) — is complete, so it needs no build phase of its own.
- **Build:** `LEDGER.md` from the §3.2 template, `phases/` dir, `QUESTIONS.md`,
  `scripts/loop.sh` driver, permission allowlist. Remove stale scratch
  (`docs/NOTES.md`). Confirm z.ai endpoint/model + permission posture (§3.7).
- **Reverses:** none. **Events/config:** none.
- **QA lens:** driver exits correctly on quota/error/question; ledger
  round-trips; resumption acceptance tests still green.

### Phase 1 — Observability — **M**
- **Goal:** structured logging/trace seam for the engine loop, off by default,
  operator-only, no leak into the debate stream.
- **Build:** `src/obs/` sink interface injected like the LLM port (no-op default
  + JSON-lines sink); traces turn start/accept/reject, retries, judge call,
  lifecycle; CLI `--trace`. **Not** persisted as debate events — a side channel.
- **Reverses:** lean-core posture (doc note). **Events/config:** optional
  `observability` block, shipped with a behavior test.
- **QA lens:** visibility (logs are operator-only; never fed to debaters),
  event-sourcing (obs is not a debate event). Foundation for stats + streaming.

### Phase 2 — Cost/pricing — **M**
- **Goal:** surface pi-ai's already-computed `usage.cost` end-to-end.
- **Build:** carry cost on the port's `usage`; thread into `turn_accepted.usage`
  and `debate_completed` summary; explicit `null` for models absent from pi-ai's
  registry; CLI/export report it. Schema change → `user_version` bump.
- **Reverses:** `No cost field anywhere` (CLAUDE.md) + SPEC "no cost field" —
  edit both. **Events/config:** `turn_accepted`, `debate_completed` payloads
  (schemas/fixtures/gen:schema); optional `report_cost`.
- **QA lens:** event-sourcing (schema change + user_version), config-theater
  (cost proven to reach payload), export byte-stability. Foundation for stats.

### Phase 3 — Retention — **M**
- **Goal:** TTL / prune of old debate streams.
- **Build:** `retention` config (max_age / max_count), a transactional
  whole-stream `prune`, CLI `debate prune`. Whole debates only — never partial
  streams.
- **Reverses:** immutability nuance (retention-delete is allowed; document it).
- **Events/config:** `retention` config; decide at entry whether a `debate_pruned`
  audit row is warranted (likely an operator action, not a debate event).
- **QA lens:** event-sourcing (transactional delete, no orphan events), storage.

### Phase 4 — Redaction — **M/L** (may split 4a decide / 4b implement)
- **Goal:** mask/scrub sensitive stored + exported content **without** mutating
  immutable events.
- **Build:** decide the immutability-safe model — read/export-time masking layer
  vs an append-only `content_redacted` marker replay honors — then implement.
  Redact logs too (ties to Phase 1).
- **Reverses:** touches visibility + export. **Events/config:** possible
  `content_redacted` event + `redaction` config (patterns).
- **QA lens:** visibility (masked content truly absent from export; redaction
  never reveals more), event-sourcing (no in-place mutation).

### Phase 5 — Stats/rollups — **M**
- **Goal:** aggregate metrics across debates (win rates, KPI trends, cost
  rollups).
- **Build:** read-only aggregation over `readStream` across debates; `debate
  stats` CLI; consumes Phase 2 cost. Pure read-side.
- **Reverses:** lean-core (doc note). **Events/config:** none (read-side).
- **QA lens:** aggregation correctness, read-only (no writes), replay-consistency.

### Phase 6 — Second genre — **M**
- **Goal:** a second genre beyond philosophy; exercise the existing genre
  dispatch (`prompts/<genre>/judge.md`).
- **Build:** new-genre `personas/` + `prompts/<genre>/`; deliver
  `genre_hints_enabled` extension flag **with** its prompt effect + boundary
  test. Mostly data — machinery already exists.
- **Reverses:** none (multi-genre machinery was designed in). **Events/config:**
  `genre_hints_enabled`.
- **QA lens:** config-theater (flag has proven effect), persona-snapshot
  correctness, visibility unchanged.

### Phase 7 — Prompt/format extension flags — **S/M**
- **Goal:** remaining opt-in prompt flags: `strict_core_text_only`,
  `apply_modern_context` — each shipped **with** its runtime prompt effect +
  boundary test (meta-test forbids a flag without a proven effect).
- **Build:** debater/judge prompt builders honor the flags; config surface;
  tests. (`question_round_enabled` → Phase 8; `genre_hints_enabled` → Phase 6.)
- **Reverses:** none. **QA lens:** config-theater per flag at boundaries, roles
  stay pure, visibility.

### Phase 8 — Moderator LLM — **L** (splits 8a/8b/8c)
- **Goal:** add LLM moderator *judgment* calls (stall detection, curveball /
  question-round injection) the core omitted — the mechanical rejection loop
  stays plain code.
- **Build:** `src/roles/moderator.ts` (pure prompt builder + parser); engine
  invokes it at decision points gated by `moderator_enabled` /
  `question_round_enabled`; new events (e.g. `stall_detected`,
  `curveball_injected` — decide at entry). Engine still owns turn order +
  rejection. `protocol/` → `llm/port.ts` only.
  - **8a** stall detection · **8b** curveball / question-round injection ·
    **8c** transcript integration + explicit visibility rules for interventions.
- **Reverses:** `No moderator LLM exists in the core` (CLAUDE.md) + SPEC — big
  edits. **Events/config:** new events (schemas/fixtures/gen:schema),
  `moderator_enabled`, `question_round_enabled`.
- **QA lens:** state-machine (new events create no illegal transition),
  visibility (intervention visibility explicit + tested), config-theater,
  event-sourcing. **Highest-risk protocol change.**

### Phase 9 — Multi-judge — **L** (splits 9a/9b)
- **Goal:** panel of judges → aggregated RFD (reverse one-judge/one-RFD).
- **Build:** `judge.panel` config (list of models); N judge calls; aggregation
  (KPI mean/median + combined rationale); RFD carries panel results.
  - **9a** multiple judge invocations + per-judge results (+ per-judge
    `judge_evaluation_failed` semantics) · **9b** aggregation + RFD shape +
    replay/export stability.
- **Reverses:** SPEC §9 (one RFD) + judge-role assumptions. **Events/config:**
  `final_result_recorded` payload change (schema/fixtures/gen:schema),
  `judge.panel`.
- **QA lens:** event-sourcing (schema change + user_version), config-theater,
  replay stability.

### Phase 10 — Streaming UI — **L** (splits 10a/10b/10c)
- **Goal:** live token/turn streaming to a client — largest net-new surface. The
  batch, event-sourced core stays intact; streaming is a live *view*.
- **Build:** **10a** add a streaming completion path to `LlmPort`/`PiLlm`
  without breaking the batch path the canned tests use · **10b** a stream feed
  (SSE/websocket) over engine turn events, reusing the Phase 1 obs seam ·
  **10c** a minimal client UI.
- **Reverses:** SPEC "core is batch" (doc note; persistence unchanged).
  **Events/config:** none persisted (streaming ≠ new debate events).
- **QA lens:** event-sourcing (persisted stream unchanged), visibility (UI shows
  only accepted turns per the rules), canned replay tests still green. **Do
  last.**

### Phase 11 — Cross-session memory — **HELD (out of current scope)**
- **Status:** deferred by decision (§8). The loop terminates SUCCESS after
  Phase 10 and does **not** enter this phase.
- **Goal (if later resumed):** debaters recall prior debates. Reverses strict
  visibility ("debaters see only the accepted-turn transcript") — the core's
  hardest rule — so it requires a fresh, explicit go and its own design pass.

**Ordering rationale:** foundations (obs, cost) → additive ops/read-side
(retention, redaction, stats) → data feature + flags (genre, prompt flags) →
protocol-changing (moderator, multi-judge) → UI (streaming) → optional risky
(memory). Reversals and high-surface changes land after the loop has telemetry
(obs) and a track record on low-risk phases.

---

## 7. How to start / resume

1. **Setup decisions are LOCKED (§8).** Reload the shell + restart `claude` so
   the global `ANTHROPIC_BASE_URL` takes effect, then verify the GLM model id on
   the first implement pass.
2. **Run Phase 0** to build the ledger + driver (the only phase whose infra is
   hand-checked, since the driver doesn't exist yet). Create the `post-gate`
   integration branch.
3. **Launch:** `scripts/loop.sh` (or wrap with `/loop`). It walks phases
   autonomously until a stop condition.
4. **On a stop:** read `LEDGER.md` (+ `QUESTIONS.md`); answer the question / fix
   the critical error / top up the token plan; then issue **`continue`**. The
   driver resumes at the blocked step.

---

## 8. Setup decisions — LOCKED

| Decision | Value |
|---|---|
| **z.ai endpoint** | `ANTHROPIC_BASE_URL="https://api.z.ai/api/anthropic"` — set globally in the shell. Requires shell reload + `claude` restart to take effect. |
| **GLM model id** | `glm-5.2` (confirmed). |
| **Permission posture** | `--permission-mode acceptEdits` + repo-scoped allowlist. |
| **Git strategy** | Long-lived `post-gate` integration branch; **per-phase sub-branches** merged into it after the QA gate passes; conventional commits. Sub-branch naming is **flat `pg-NN-<slug>`** (e.g. `pg-1-observability`) — NOT `post-gate/NN-<slug>`: git stores refs as files, so a `post-gate` branch and a `post-gate/*` ref cannot coexist. (Corrected in Phase 1.) |
| **Phase 11 (cross-session memory)** | **HELD — out of current scope.** Loop stops at the end of Phase 10 (SUCCESS). Not entered without an explicit new go. |
| **QA iteration cap N** | 3. Gate still red after 3 QA iterations → `blocked=error`. |

**Consequence of the global base-URL (do not miss):** after your restart, the
default `claude` is GLM. The driver's QA pass must unset the z.ai vars (§3.1) to
reach Opus/Anthropic. Any *interactive* Opus session you open also needs that
override. Confirm the QA pass still authenticates to Anthropic after unsetting
(OAuth login or `ANTHROPIC_API_KEY` intact).

---

## 9. Residual risks

- **Scope vs. the core's thesis** — the whole point of v2 was *not* to do this.
  The plan mitigates with per-phase docs edits and an ordering that defers the
  most-reversing work, but the net effect is a much larger surface than the
  gated core. Revisit whether all 11 are truly wanted after the first few
  phases land.
- **Autonomous headless agents** executing tools unattended — bounded by the
  permission posture; choose it deliberately.
- **Two-provider token accounting** — GLM plan and Anthropic usage deplete
  independently; either can halt the loop. The ledger records which.
- **Schema-changing phases** (2, 4, 8, 9) carry migration/`user_version` risk;
  the full-rigor gate + adversarial lens is the guard.
