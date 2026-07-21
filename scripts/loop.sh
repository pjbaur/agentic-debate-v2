#!/usr/bin/env bash
#
# loop.sh — autonomous GLM/Opus phase driver (post-gate PLAN.md §3.4).
#
# Walks docs/post-gate/LEDGER.md phases until a stop condition:
#   IMPLEMENT pass = GLM 5.2 (z.ai)    when status in {pending, implementing}
#   QA pass        = Opus 4.8 (Anthropic) when status == qa
# The models read/write the ledger; this driver toggles env, stamps the
# timestamp, detects provider (quota/auth) failures the model can't self-report,
# and halts on any stop condition (question | error | quota | all-done).
#
# Kick off once:  scripts/loop.sh           (foreground, streams to console+log)
# Resume:         scripts/loop.sh           (re-reads ledger; --continue clears block)
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LEDGER="$ROOT/docs/post-gate/LEDGER.md"
QUESTIONS="$ROOT/docs/post-gate/QUESTIONS.md"
LOG="$ROOT/docs/post-gate/driver.log"

ZAI_URL="https://api.z.ai/api/anthropic"
GLM_MODEL="glm-5.2"
OPUS_MODEL="opus"
QA_ITER_CAP=3          # PLAN §8: gate still red after 3 QA iters -> blocked=error
MAX_PASSES=60          # runaway backstop; each phase is a few passes
LAST_PHASE=10          # PLAN §8: loop ends SUCCESS after phase 10 (11 is HELD)

log()  { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG"; }
die()  { log "FATAL: $*"; exit 1; }

# --- ledger helpers (front block = everything before "## Phases") ------------
front() { sed -n '1,/^## Phases/p' "$LEDGER"; }
field() { front | grep -E "^$1:" | head -1 | sed -E "s/^$1:[[:space:]]*//; s/[[:space:]]*#.*$//; s/[[:space:]]*$//"; }
stamp() {
  local now; now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  # portable in-place edit (BSD/GNU sed)
  sed -i.bak -E "s|^updated:.*|updated: $now|" "$LEDGER" && rm -f "$LEDGER.bak"
}

# --- provider-failure detection ----------------------------------------------
# Model passes can't report their own provider dying. Inspect claude output.
looks_like_quota() { grep -qiE 'rate.?limit|quota|usage limit|session limit|hit your (session|usage|limit)|reset[s]? [0-9]|reset[s]? (at|in)|insufficient|balance|402|429|overloaded' "$1"; }
looks_like_auth()  { grep -qiE 'unauthor|forbidden|invalid.*(key|token|credential)|401|403|oauth' "$1"; }

set_block() {  # $1=reason
  local reason="$1" prior; prior="$(field status)"
  # Preserve the pass we were mid-flight in so --continue resumes it (a quota-killed
  # QA pass must resume as 'qa', never restart the already-done implement pass).
  if [ "$prior" != blocked ]; then
    sed -i.bak -E "s|^resume_status:.*|resume_status: $prior|" "$LEDGER" && rm -f "$LEDGER.bak"
  fi
  sed -i.bak -E "s|^status:.*|status: blocked|; s|^blocked_reason:.*|blocked_reason: $reason|" "$LEDGER" && rm -f "$LEDGER.bak"
  stamp
  log "BLOCKED reason=$reason (was: $prior) — wrote ledger, halting. Fix, then: scripts/loop.sh --continue"
}

# --- prompts -----------------------------------------------------------------
common_preamble() {
  cat <<EOF
You are one pass of the autonomous post-gate build loop for agentic-debate-v2.
Authority documents, in order: docs/post-gate/PLAN.md (the contract),
docs/post-gate/LEDGER.md (live state), and the current phase spec under
docs/post-gate/phases/. Load ONLY the current phase spec + ledger + the plan
sections you need — never the whole plan. Context budget: keep this pass under
50% context; if you approach it, checkpoint to the ledger Log and exit cleanly.

Core-identity guardrails (PLAN §4) are never violated silently: engine stays the
moderator, no module named orchestrator, protocol/ imports llm/port.ts only,
roles stay pure, event-sourcing invariants hold, every convention reversal is a
ledger entry + explicit SPEC.md/CLAUDE.md edit in the same phase.

STOP PROTOCOL (do not guess your way past these):
- Genuine product/spec decision you must not invent -> append it to
  docs/post-gate/QUESTIONS.md, set ledger 'status: blocked' and
  'blocked_reason: question', then STOP.
- Unrecoverable error -> set 'blocked_reason: error' with detail in the Log, STOP.
Always end your pass by rewriting the LEDGER front block (status, qa_iteration,
blocked_reason) and appending one Log line prefixed with your role.
EOF
}

impl_prompt() {  # $1=phase
  common_preamble
  cat <<EOF

ROLE: IMPLEMENTER = GLM 5.2. You are working PHASE $1.
1. Read the ledger + PLAN phase brief for phase $1.
2. If docs/post-gate/phases/${1}-*.md does not exist yet, FIRST brainstorm the
   detailed phase spec into it (goal, scope, events/config touched, acceptance
   criteria, QA checklist, sub-phase split if the phase is size L), per PLAN §3.3.
   SPLIT PHASE: if the ledger shows sub-phase rows (e.g. ${1}a/${1}b/${1}c) and
   earlier ones are already done, implement the NEXT unfinished sub-phase only —
   never restart a completed one.
3. Create/switch to the per-phase branch pg-${1}-<slug> (flat name, PLAN §8; for a
   split phase use the sub-phase slug, e.g. pg-${1}a-<slug>). NOTE: 'post-gate/*'
   is impossible — the 'post-gate' branch ref blocks that namespace.
4. Implement code + tests for the phase. Self-check: run
   'mise exec -- npm run test:run' and 'mise exec -- npx tsc --noEmit --pretty false'.
   Iterate until both are green.
5. Commit WIP with a conventional message.
6. Set ledger 'status: qa', 'qa_iteration: 0', and append a Log line
   'GLM phase$1 implement: <what shipped; tests green>'. Then STOP.
The QA pass (Opus) reviews and finishes the phase — do NOT mark it done yourself.
EOF
}

qa_prompt() {  # $1=phase  $2=iteration
  common_preamble
  cat <<EOF

ROLE: REVIEWER/FIXER = Opus 4.8. You are the quality authority for PHASE $1.
This is QA iteration $2 (cap $QA_ITER_CAP; if the gate is still red after $QA_ITER_CAP
iterations, set 'blocked_reason: error' and STOP).
Run the FULL-RIGOR QA GATE (PLAN §5), and FIX defects yourself, re-running until
every item is green:
  1. mise exec -- npm run test:run          (full suite, no network)
  2. mise exec -- npx tsc --noEmit --pretty false
  3. mise exec -- npm run gen:schema        (no diff; drift meta-test green)
  4. config meta-test: every new config field has a proven runtime effect
  5. new events: TypeBox schema + valid/invalid fixtures; forged cast dies at store
  6. event-sourcing invariants (PLAN §4); user_version bumped on schema change
  7. visibility invariant intact (or deliberately changed + documented + tested)
  8. adversarial refute-lens sub-review of the phase's central invariant — blocking
  9. docs: SPEC.md (~200-line cap), CLAUDE.md on any reversal, SCHEMA.md regen,
     docs/ISSUES.md for new open items
 10. clean git: conventional commits, no stray *.db or scratch files
SPLIT PHASE: if the ledger shows sub-phase rows (e.g. ${1}a/${1}b/${1}c), this pass
QAs only the CURRENT sub-phase. When its gate is green, merge its sub-phase branch
(pg-${1}a-<slug>) into post-gate and mark that sub-phase row done. Advance
current_phase ONLY after the FINAL sub-phase is green; otherwise keep
'current_phase: $1' and set 'status: pending' so the next implement pass builds the
next sub-phase. Never advance current_phase mid-split.

When ALL green (phase, or its final sub-phase): merge branch pg-${1}-<slug> into
post-gate, mark phase $1 [x] done in the ledger with its commit, set
'current_phase: $(( $1 + 1 ))', 'status: pending', 'qa_iteration: 0', append a Log
line 'OPUS phase$1 qa iter$2: <verdict>; done'. If phase $1 was the last
($LAST_PHASE), instead append 'LOOP COMPLETE' and leave status as done. Then STOP.
EOF
}

# --- passes ------------------------------------------------------------------
run_implement() {  # $1=phase
  local phase="$1" out; out="$(mktemp)"
  log "IMPLEMENT phase=$phase (GLM $GLM_MODEL)"
  sed -i.bak -E "s|^status:.*|status: implementing|" "$LEDGER" && rm -f "$LEDGER.bak"; stamp
  set +e
  env ANTHROPIC_BASE_URL="$ZAI_URL" ANTHROPIC_AUTH_TOKEN="$ZAI_API_KEY" \
      claude -p "$(impl_prompt "$phase")" --model "$GLM_MODEL" \
             --permission-mode acceptEdits 2>&1 | tee -a "$LOG" | tee "$out"
  local rc=${PIPESTATUS[0]}
  set -e
  if [ "$rc" -ne 0 ]; then
    if looks_like_quota "$out" || looks_like_auth "$out"; then
      sed -i.bak -E "s|zai: ok|zai: down|" "$LEDGER" && rm -f "$LEDGER.bak"
      set_block quota; rm -f "$out"; return 1
    fi
    set_block error; rm -f "$out"; return 1
  fi
  rm -f "$out"; stamp
}

run_qa() {  # $1=phase $2=iteration
  local phase="$1" iter="$2" out; out="$(mktemp)"
  log "QA phase=$phase iter=$iter (Opus $OPUS_MODEL)"
  set +e
  env -u ANTHROPIC_BASE_URL -u ANTHROPIC_AUTH_TOKEN \
      claude -p "$(qa_prompt "$phase" "$iter")" --model "$OPUS_MODEL" \
             --permission-mode acceptEdits 2>&1 | tee -a "$LOG" | tee "$out"
  local rc=${PIPESTATUS[0]}
  set -e
  if [ "$rc" -ne 0 ]; then
    if looks_like_quota "$out" || looks_like_auth "$out"; then
      sed -i.bak -E "s|anthropic: ok|anthropic: down|" "$LEDGER" && rm -f "$LEDGER.bak"
      set_block quota; rm -f "$out"; return 1
    fi
    set_block error; rm -f "$out"; return 1
  fi
  rm -f "$out"; stamp
}

# --- main loop ---------------------------------------------------------------
main() {
  [ -f "$LEDGER" ] || die "no ledger at $LEDGER — run Phase 0 setup first"
  [ -n "${ZAI_API_KEY:-}" ] || die "ZAI_API_KEY not set — needed for the GLM implement pass"

  local once=0 do_continue=0 arg
  for arg in "$@"; do
    case "$arg" in
      --once)     once=1 ;;
      --continue) do_continue=1 ;;
      *) die "unknown flag: $arg" ;;
    esac
  done

  if [ "$do_continue" = 1 ]; then
    sed -i.bak -E "s|^blocked_reason:.*|blocked_reason: none|" "$LEDGER" && rm -f "$LEDGER.bak"
    local st rs; st="$(field status)"; rs="$(field resume_status)"
    if [ "$st" = "blocked" ]; then
      # restore the pass that was interrupted (set_block saved it); fall back to pending
      local target="$rs"; { [ -z "$target" ] || [ "$target" = "none" ] || [ "$target" = "blocked" ]; } && target="pending"
      sed -i.bak -E "s|^status:.*|status: $target|; s|^resume_status:.*|resume_status: none|" "$LEDGER" && rm -f "$LEDGER.bak"
      log "--continue: cleared block, resuming at status=$target"
    else
      log "--continue: cleared block (status=$st)"
    fi
  fi

  local start_phase; start_phase="$(field current_phase)"
  [ "$once" = 1 ] && log "--once: will exit after phase $start_phase completes"
  local passes=0
  while :; do
    passes=$((passes + 1))
    [ "$passes" -gt "$MAX_PASSES" ] && die "MAX_PASSES=$MAX_PASSES hit — runaway backstop"

    local phase status reason
    phase="$(field current_phase)"; status="$(field status)"; reason="$(field blocked_reason)"

    if [ "$status" = "blocked" ]; then
      log "status=blocked reason=$reason — halting (issue: scripts/loop.sh --continue after fixing)"; exit 0
    fi
    if [ "$status" = "done" ] || [ "$phase" -gt "$LAST_PHASE" ]; then
      log "ALL PHASES DONE (through $LAST_PHASE) — loop SUCCESS"; exit 0
    fi
    if [ "$once" = 1 ] && [ "$phase" -gt "$start_phase" ]; then
      log "--once: phase $start_phase complete (now at phase $phase, status=$status) — exiting for attended review"; exit 0
    fi

    case "$status" in
      pending|implementing)
        run_implement "$phase" || exit 0 ;;
      qa)
        local iter; iter="$(field qa_iteration)"; iter=$((iter + 1))
        [ "$iter" -gt "$QA_ITER_CAP" ] && { set_block error; exit 0; }
        run_qa "$phase" "$iter" || exit 0 ;;
      *)
        die "unknown ledger status: '$status'" ;;
    esac
  done
}

main "$@"
