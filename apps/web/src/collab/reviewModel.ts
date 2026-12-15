/**
 * What a review's detail shows, as data (plan 4.10 task 8, CO-9): the
 * conversation timeline and the merge box's checks. Pure, so the rules are
 * tested without a server.
 *
 * gc-server keeps every verdict with its time (`verdicts`), each naming
 * the comment posted with it, so the timeline shows each one, with its
 * comment, as one entry ("Bob approved: Looks good"), changes of mind
 * included. A server from before that kept only each reviewer's latest
 * verdict; then a comment by the reviewer stamped within a few seconds of
 * it is taken for its comment.
 */

export interface UserRef {
  id: string;
  name: string;
}
export type ReviewerState = "pending" | "approved" | "changes_requested";
export interface Reviewer {
  user: UserRef;
  state: ReviewerState;
  updated_at: number;
}
export type ReviewStatus = "open" | "merged" | "closed";
export interface ReviewLike {
  title: string;
  description: string;
  status: ReviewStatus;
  source_branch: string;
  target_branch: string;
  created_by: UserRef;
  created_at: number;
  updated_at?: number;
  merged_by?: string | null;
  merged_at: number | null;
  reviewers: Reviewer[];
  approvals: number;
  /** Every verdict, oldest first (ReviewDetail); absent from list rows and older servers. */
  verdicts?: VerdictLike[];
}
export interface VerdictLike {
  id: string;
  user: UserRef;
  verdict: Exclude<ReviewerState, "pending">;
  comment_id: string | null;
  created_at: number;
}
export interface ThreadLike {
  id: string;
  author: UserRef;
  body: string;
  created_at: number;
  deleted?: boolean;
  replies?: ThreadLike[];
}

export type TimelineEvent =
  | { kind: "opened"; at: number; who: UserRef; description: string }
  | { kind: "verdict"; at: number; who: UserRef; state: Exclude<ReviewerState, "pending">; comment: ThreadLike | null }
  | { kind: "comment"; at: number; who: UserRef; comment: ThreadLike }
  | { kind: "merged"; at: number; who: UserRef | null }
  | { kind: "closed"; at: number };

/** A verdict's comment is written with it; allow for clock steps between the two rows. */
export const VERDICT_WINDOW_MS = 5000;

/**
 * The review's story, oldest first: opened (with the description), every
 * verdict with its comment, the other comments, then merged or closed.
 * `mergedBy` names the person who merged when it is known.
 */
export function timeline(r: ReviewLike, threads: readonly ThreadLike[], mergedBy: UserRef | null = null): TimelineEvent[] {
  const out: TimelineEvent[] = [{ kind: "opened", at: r.created_at, who: r.created_by, description: r.description }];
  const used = new Set<string>();
  for (const v of r.verdicts ?? []) {
    const comment = v.comment_id ? (threads.find((t) => t.id === v.comment_id) ?? null) : null;
    if (comment) used.add(comment.id);
    out.push({ kind: "verdict", at: v.created_at, who: v.user, state: v.verdict, comment });
  }
  for (const x of r.verdicts ? [] : r.reviewers) {
    if (x.state === "pending") continue;
    const match = threads
      .filter((t) => !used.has(t.id) && t.author.id === x.user.id && Math.abs(t.created_at - x.updated_at) <= VERDICT_WINDOW_MS)
      .sort((a, b) => Math.abs(a.created_at - x.updated_at) - Math.abs(b.created_at - x.updated_at))[0];
    if (match) used.add(match.id);
    out.push({ kind: "verdict", at: x.updated_at, who: x.user, state: x.state, comment: match ?? null });
  }
  for (const t of threads) if (!used.has(t.id)) out.push({ kind: "comment", at: t.created_at, who: t.author, comment: t });
  if (r.status === "merged" && r.merged_at != null) out.push({ kind: "merged", at: r.merged_at, who: mergedBy });
  if (r.status === "closed") out.push({ kind: "closed", at: r.updated_at ?? r.created_at });
  // Stable: equal times keep the order above (a verdict before a comment made in the same instant).
  return out.map((e, i) => [e, i] as const).sort((a, b) => a[0].at - b[0].at || a[1] - b[1]).map(([e]) => e);
}

// ---------------------------------------------------------------- merge checks

export type CheckState = "ok" | "pending" | "fail";
export interface MergeCheck {
  id: "branches" | "conflicts" | "reviews" | "protection";
  state: CheckState;
  text: string;
}
export interface MergeGate {
  checks: MergeCheck[];
  /** The primary "Merge into …": enabled when every check passes. */
  ready: boolean;
  /** Why the primary button is disabled. */
  reason: string | null;
  /**
   * "Merge anyway": offered when only reviews hold the merge back (pending or
   * changes requested); null when it is not offered. `reason` says why it is
   * disabled, null when it can be used.
   */
  anyway: { reason: string | null } | null;
}

export interface GateInput {
  /** The merge preview has not answered yet. */
  loading: boolean;
  /** The review's source or target branch was deleted. */
  branchDeleted?: boolean;
  /** The merge preview failed for another reason. */
  previewError?: string | null;
  conflicts: number;
  unresolved: number;
  /** The preview's changes are empty and nothing conflicts. */
  identical: boolean;
  reviewers: readonly Reviewer[];
  approvals: number;
  target: string;
  targetProtected: boolean;
  plural: (n: number, one: string, other: string) => string;
}

const names = (xs: readonly Reviewer[]) => {
  const n = xs.map((x) => x.user.name);
  return n.length <= 2 ? n.join(" and ") : `${n.slice(0, 2).join(", ")} and ${n.length - 2} more`;
};

/** The merge box's honest checks (plan 4.10 task 8): conflicts, reviews and branch protection. */
export function mergeGate(g: GateInput): MergeGate {
  if (g.branchDeleted) {
    const text = "A branch in this review was deleted";
    return { checks: [{ id: "branches", state: "fail", text }], ready: false, reason: text, anyway: null };
  }
  if (g.previewError) {
    return { checks: [{ id: "branches", state: "fail", text: g.previewError }], ready: false, reason: g.previewError, anyway: null };
  }
  if (g.loading) {
    return { checks: [{ id: "branches", state: "pending", text: "Checking the branches…" }], ready: false, reason: "Checking the branches…", anyway: null };
  }
  const checks: MergeCheck[] = [];
  if (g.identical && !g.conflicts) checks.push({ id: "branches", state: "fail", text: "Nothing to merge: the branches are the same" });
  checks.push(
    !g.conflicts
      ? { id: "conflicts", state: "ok", text: "No conflicts" }
      : g.unresolved
        ? { id: "conflicts", state: "fail", text: `${g.unresolved} of ${g.plural(g.conflicts, "conflict", "conflicts")} to resolve` }
        : { id: "conflicts", state: "ok", text: g.conflicts === 1 ? "The conflict is resolved" : `All ${g.conflicts} conflicts resolved` },
  );
  const changes = g.reviewers.filter((x) => x.state === "changes_requested");
  const pending = g.reviewers.filter((x) => x.state === "pending");
  const approved = g.reviewers.filter((x) => x.state === "approved");
  checks.push(
    changes.length
      ? { id: "reviews", state: "fail", text: `Changes requested by ${names(changes)}` }
      : pending.length
        ? { id: "reviews", state: "pending", text: `${g.plural(pending.length, "review", "reviews")} pending${approved.length ? ` · ${approved.length} of ${g.reviewers.length} approved` : ""}` }
        : approved.length
          ? { id: "reviews", state: "ok", text: approved.length === 1 ? `Approved by ${approved[0].user.name}` : `Approved by all ${approved.length} reviewers` }
          : { id: "reviews", state: "ok", text: "No reviewers were asked" },
  );
  if (g.targetProtected) {
    checks.push(
      g.approvals > 0
        ? { id: "protection", state: "ok", text: `${g.target} is protected and the review is approved` }
        : { id: "protection", state: "fail", text: `${g.target} is protected: it needs at least one approval` },
    );
  }
  const blocking = checks.find((c) => c.state !== "ok");
  const ready = !blocking;
  const reason = blocking ? blockingReason(blocking, g) : null;
  // Only reviews may be overridden: conflicts, an empty merge and protection are the server's rules.
  const others = checks.filter((c) => c.id !== "reviews" && c.state !== "ok");
  const reviews = checks.find((c) => c.id === "reviews")!;
  const anyway = ready || reviews.state === "ok" ? null : { reason: others.length ? blockingReason(others[0], g) : null };
  return { checks, ready, reason, anyway };
}

function blockingReason(c: MergeCheck, g: GateInput): string {
  if (c.id === "conflicts") return `Resolve ${g.plural(g.unresolved, "conflict", "conflicts")} first`;
  if (c.id === "reviews") return c.state === "fail" ? `${c.text}; merge anyway to go ahead` : `Waiting for ${c.text.replace(/ pending.*/, "")}`;
  return c.text;
}

/** The DocRef of the target branch's state right after a merge, for "what did this merge change". */
export function mergedRefs(r: Pick<ReviewLike, "target_branch"> & { merge_seq?: number | null }): { before: string; after: string } | null {
  if (r.merge_seq == null || r.merge_seq < 1) return null;
  return { before: `seq:${r.target_branch}:${r.merge_seq - 1}`, after: `seq:${r.target_branch}:${r.merge_seq}` };
}
