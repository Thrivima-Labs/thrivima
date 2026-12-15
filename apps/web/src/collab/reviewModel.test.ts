import { describe, expect, it } from "vitest";
import { mergedRefs, mergeGate, type GateInput, type ReviewLike, timeline } from "./reviewModel";

const ada = { id: "u-ada", name: "Ada Lovelace" };
const bob = { id: "u-bob", name: "Bob Builder" };
const cy = { id: "u-cy", name: "Cy Young" };
const plural = (n: number, one: string, other: string) => `${n} ${n === 1 ? one : other}`;

const review = (over: Partial<ReviewLike> = {}): ReviewLike => ({
  title: "Deeper plate",
  description: "Thicker for the load.",
  status: "open",
  source_branch: "deeper",
  target_branch: "main",
  created_by: ada,
  created_at: 1000,
  merged_at: null,
  reviewers: [],
  approvals: 0,
  ...over,
});

describe("timeline", () => {
  it("joins a verdict and the comment written with it", () => {
    const r = review({ reviewers: [{ user: bob, state: "approved", updated_at: 50_000 }], approvals: 1 });
    const threads = [
      { id: "c1", author: bob, body: "Is 12 mm enough?", created_at: 20_000 },
      { id: "c2", author: bob, body: "Looks good", created_at: 50_002 },
    ];
    const t = timeline(r, threads);
    expect(t.map((e) => e.kind)).toEqual(["opened", "comment", "verdict"]);
    const v = t[2];
    expect(v.kind === "verdict" && v.state === "approved" && v.comment?.body).toBe("Looks good");
  });

  it("keeps someone else's comment at the same moment as a comment", () => {
    const r = review({ reviewers: [{ user: bob, state: "changes_requested", updated_at: 50_000 }] });
    const t = timeline(r, [{ id: "c1", author: cy, body: "Agree", created_at: 50_001 }]);
    expect(t.find((e) => e.kind === "verdict")).toMatchObject({ comment: null });
    expect(t.filter((e) => e.kind === "comment")).toHaveLength(1);
  });

  it("leaves out pending reviewers and ends with the merge", () => {
    const r = review({ status: "merged", merged_at: 90_000, reviewers: [{ user: bob, state: "pending", updated_at: 1000 }] });
    const t = timeline(r, [], ada);
    expect(t.map((e) => e.kind)).toEqual(["opened", "merged"]);
    expect(t[1]).toMatchObject({ who: ada, at: 90_000 });
  });

  it("shows every verdict a reviewer gave, each with the comment it names", () => {
    const r = review({
      reviewers: [{ user: bob, state: "approved", updated_at: 60_000 }],
      approvals: 1,
      verdicts: [
        { id: "v1", user: bob, verdict: "changes_requested", comment_id: null, created_at: 30_000 },
        { id: "v2", user: bob, verdict: "approved", comment_id: "c2", created_at: 60_000 },
      ],
    });
    // c2 is far from the verdict's time: the id decides, not the clock.
    const threads = [
      { id: "c1", author: bob, body: "Thicker please", created_at: 30_001 },
      { id: "c2", author: bob, body: "Fixed, thanks", created_at: 45_000 },
    ];
    const t = timeline(r, threads);
    expect(t.map((e) => (e.kind === "verdict" ? `${e.state}:${e.comment?.id ?? "-"}` : e.kind))).toEqual(["opened", "changes_requested:-", "comment", "approved:c2"]);
  });

  it("ends a closed review with its closing", () => {
    expect(timeline(review({ status: "closed", updated_at: 7000 }), []).at(-1)).toEqual({ kind: "closed", at: 7000 });
  });
});

describe("mergeGate", () => {
  const base: GateInput = { loading: false, conflicts: 0, unresolved: 0, identical: false, reviewers: [], approvals: 0, target: "main", targetProtected: false, plural };

  it("is ready with no conflicts and no reviewers asked", () => {
    const g = mergeGate(base);
    expect(g.ready).toBe(true);
    expect(g.anyway).toBeNull();
    expect(g.checks.map((c) => c.text)).toEqual(["No conflicts", "No reviewers were asked"]);
  });

  it("waits while the preview loads", () => {
    const g = mergeGate({ ...base, loading: true });
    expect(g.ready).toBe(false);
    expect(g.reason).toBe("Checking the branches…");
  });

  it("blocks on unresolved conflicts, also for Merge anyway", () => {
    const g = mergeGate({ ...base, conflicts: 2, unresolved: 1, reviewers: [{ user: bob, state: "pending", updated_at: 0 }] });
    expect(g.ready).toBe(false);
    expect(g.reason).toBe("Resolve 1 conflict first");
    expect(g.checks[0]).toMatchObject({ id: "conflicts", state: "fail", text: "1 of 2 conflicts to resolve" });
    expect(g.anyway).toEqual({ reason: "Resolve 1 conflict first" });
  });

  it("offers Merge anyway when only a review is pending", () => {
    const g = mergeGate({ ...base, reviewers: [{ user: bob, state: "pending", updated_at: 0 }, { user: cy, state: "approved", updated_at: 0 }], approvals: 1 });
    expect(g.ready).toBe(false);
    expect(g.checks.find((c) => c.id === "reviews")).toMatchObject({ state: "pending", text: "1 review pending · 1 of 2 approved" });
    expect(g.anyway).toEqual({ reason: null });
  });

  it("names who requested changes", () => {
    const g = mergeGate({ ...base, reviewers: [{ user: bob, state: "changes_requested", updated_at: 0 }] });
    expect(g.checks.find((c) => c.id === "reviews")?.text).toBe("Changes requested by Bob Builder");
    expect(g.anyway).toEqual({ reason: null });
  });

  it("follows branch protection: one approval is needed, even to merge anyway", () => {
    const g = mergeGate({ ...base, targetProtected: true, reviewers: [{ user: bob, state: "pending", updated_at: 0 }] });
    expect(g.checks.at(-1)).toMatchObject({ id: "protection", state: "fail" });
    expect(g.anyway?.reason).toBe("main is protected: it needs at least one approval");
    const ok = mergeGate({ ...base, targetProtected: true, approvals: 1, reviewers: [{ user: bob, state: "approved", updated_at: 0 }] });
    expect(ok.ready).toBe(true);
  });

  it("says when there is nothing to merge", () => {
    const g = mergeGate({ ...base, identical: true });
    expect(g.ready).toBe(false);
    expect(g.reason).toBe("Nothing to merge: the branches are the same");
  });

  it("surfaces deleted branches and preview errors instead of spinning forever (2.10)", () => {
    const del = mergeGate({ ...base, loading: true, branchDeleted: true });
    expect(del.ready).toBe(false);
    expect(del.checks[0]).toMatchObject({ id: "branches", state: "fail", text: "A branch in this review was deleted" });
    expect(del.anyway).toBeNull();
    const err = mergeGate({ ...base, loading: false, previewError: "Preview timed out" });
    expect(err.ready).toBe(false);
    expect(err.checks[0]).toMatchObject({ id: "branches", state: "fail", text: "Preview timed out" });
  });
});

describe("mergedRefs", () => {
  it("brackets the merge change on the target", () => {
    expect(mergedRefs({ target_branch: "main", merge_seq: 9 })).toEqual({ before: "seq:main:8", after: "seq:main:9" });
    expect(mergedRefs({ target_branch: "main", merge_seq: null })).toBeNull();
  });
});
