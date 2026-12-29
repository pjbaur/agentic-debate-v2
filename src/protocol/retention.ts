import type { DebateRow, SqliteStore } from '../store/sqlite.js';

/**
 * Operator policy for pruning whole debate streams. NOT a `ConfigSnapshot`
 * field — a debate never prunes itself, so retention is cross-debate policy
 * applied after-the-fact, not a per-debate runtime knob (see phases/3-retention
 * §Scope #1). Both knobs are independent; a debate is pruned if it matches either.
 */
export interface RetentionPolicy {
  /** Prune debates whose `created_at` is older than `now - max_age_ms`. */
  max_age_ms?: number;
  /** Keep at most the newest `max_count` families; prune the rest. */
  max_count?: number;
}

/**
 * Pure selection: the debate ids a policy would prune, given the rows (already
 * `created_at` ASC from `listDebates`) and a reference time `nowMs` (epoch ms).
 * `nowMs` is injected — not read here — so behavior is deterministic and
 * testable without time travel; the CLI supplies `Date.now()`.
 *
 * A debate and its forks are one family, kept or pruned together: a fork without
 * its parent would be in no library. A family is as old as its newest member, and a
 * debate without forks is a family of one. A family is pruned if it matches EITHER
 * rule:
 *  - age: `Date.parse(created_at) < nowMs - max_age_ms`;
 *  - count: it is not among the newest `max_count` families (its 0-based
 *    oldest-first index is `< families - max_count`).
 *
 * Union of the two sets, de-duped, oldest-first stable order. An empty policy
 * (neither knob) prunes nothing — the CLI guards the operator footgun; the
 * library function returns `[]` rather than throwing.
 */
export function selectForPrune(
  rows: DebateRow[],
  policy: RetentionPolicy,
  nowMs: number,
): string[] {
  const { max_age_ms, max_count } = policy;
  if (max_age_ms === undefined && max_count === undefined) return [];

  const cutoff = max_age_ms === undefined ? Number.NEGATIVE_INFINITY : nowMs - max_age_ms;
  const familyOf = (row: DebateRow): string => row.parent_id ?? row.id;
  // Family → when its newest member was created. Rows come oldest first, so moving a
  // family to the end with each member leaves the families in that order too.
  const newest = new Map<string, string>();
  for (const row of rows) {
    newest.delete(familyOf(row));
    newest.set(familyOf(row), row.created_at);
  }
  // Number of families to KEEP from the newest (trailing) end.
  // max_count is clamped to [0, len]: 0 keeps nothing (prune all), >= len keeps
  // all. The oldest families (leading entries) are the ones pruned, so a family is
  // beyond the window when its 0-based index is below the keep boundary.
  const keep = max_count === undefined ? newest.size : Math.max(0, Math.min(max_count, newest.size));
  const pruneBeforeIndex = newest.size - keep;

  const pruned = new Set<string>();
  [...newest].forEach(([family, createdAt], index) => {
    const tooOld = Date.parse(createdAt) < cutoff;
    const beyondWindow = index < pruneBeforeIndex;
    if (tooOld || beyondWindow) pruned.add(family);
  });
  return rows.filter((row) => pruned.has(familyOf(row))).map((row) => row.id);
}

/**
 * Atomic prune: select the candidate streams and delete every one inside a
 * single `transact`, so no fork can be added in between. Whole-stream only (see `SqliteStore.deleteStream`); a
 * surviving stream is never left with a gap because no stream is partially
 * deleted. Returns the pruned ids, oldest-first. Empty policy → `[]` (no-op,
 * no throw).
 */
export function prune(store: SqliteStore, policy: RetentionPolicy, nowMs: number): string[] {
  if (policy.max_age_ms === undefined && policy.max_count === undefined) return [];
  return store.transact((tx) => {
    const ids = selectForPrune(store.listDebates(), policy, nowMs);
    for (const id of ids) store.deleteStream(tx, id);
    return ids;
  });
}
