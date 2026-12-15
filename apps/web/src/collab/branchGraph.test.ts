import { describe, expect, it } from "vitest";
import type { MergeEvent, Version } from "../api/types";
import { buildBranchGraph, type BranchMeta, type GraphBranch } from "./branchGraph";

const mkBranch = (
  id: string,
  name: string,
  head_seq: number,
  base_branch_id: string | null = null,
  base_seq: number | null = null,
  extra: Partial<GraphBranch> = {},
): GraphBranch => ({
  id,
  name,
  head_seq,
  protected: false,
  base_branch_id,
  base_seq,
  created_at: head_seq * 100,
  ...extra,
});

const mkVersion = (
  id: string,
  name: string,
  branch_id: string,
  branch_name: string,
  seq: number,
  author = "Alice",
  description = "",
  extra: Partial<Version> = {},
): Version => ({
  id,
  name,
  description,
  branch_id,
  branch_name,
  seq,
  created_by: { id: "u1", name: author },
  created_at: seq * 1000,
  ...extra,
});

describe("buildBranchGraph", () => {
  const branches: GraphBranch[] = [
    mkBranch("b-main", "main", 12),
    mkBranch("b-feat", "feat/geneva-cam", 18, "b-main", 8),
    mkBranch("b-fix", "fix/bracket", 20, "b-feat", 15),
  ];
  const versions: Version[] = [
    mkVersion("v1", "V1 Baseline", "b-main", "main", 5, "Alice", "Initial housing"),
    mkVersion("v2", "V2 Proto", "b-main", "main", 10, "Bob", "Added ribs"),
    mkVersion("v3", "V2-cam", "b-feat", "feat/geneva-cam", 16, "Alice", "Indexed slot"),
  ];
  const meta = new Map<string, BranchMeta>([
    ["feat/geneva-cam", { lastEditor: "Alice", lastAt: 1000, reviewTitle: "Review Geneva indexing" }],
  ]);

  it("places main on lane 0 and connects forked child branches and versions", () => {
    const g = buildBranchGraph(branches, versions, meta, "", "all");
    expect(g.maxLane).toBe(2);
    expect(g.nodes.map((n) => n.key)).toEqual([
      "b:b-main",
      "v:v2", // seq 10 (> fork base_seq 8)
      "b:b-feat",
      "v:v3", // seq 16 (> fork base_seq 15)
      "b:b-fix",
      "v:v1", // seq 5 (<= fork base_seq 8)
    ]);
    const main = g.nodes[0];
    expect(main.lane).toBe(0);
    expect(main.lineBelow).toBe(true);
    const feat = g.nodes[2];
    expect(feat.kind).toBe("branch");
    if (feat.kind === "branch") {
      expect(feat.forkFromLane).toBe(0);
      expect(feat.forkFrom?.parentContinuesBelow).toBe(true);
    }
    const fix = g.nodes[4];
    if (fix.kind === "branch") {
      expect(fix.forkFromLane).toBe(1);
      expect(fix.forkFrom?.parentContinuesBelow).toBe(false);
    }
    // Main lane continues vertically past child branch rows until v:v1.
    expect(feat.passLanes.map((p) => p.lane)).toContain(0);
    expect(fix.passLanes.map((p) => p.lane)).toEqual([0]);
  });

  it("reuses sibling lanes and keeps continuous parent rails even without versions below children", () => {
    const many: GraphBranch[] = [
      mkBranch("b-main", "main", 10),
      mkBranch("b-1", "feat/one", 3, "b-main", 10),
      mkBranch("b-2", "feat/two", 2, "b-main", 8),
      mkBranch("b-3", "feat/three", 1, "b-main", 6),
      mkBranch("b-4", "feat/four", 1, "b-main", 4),
      mkBranch("b-5", "feat/five", 1, "b-main", 2),
      mkBranch("b-6", "feat/six", 1, "b-main", 1),
    ];
    const g = buildBranchGraph(many, [], new Map(), "", "all");
    // All 6 direct children of main reuse lane 1 (no lane-5 clamping pile-up).
    expect(g.maxLane).toBe(1);
    const main = g.nodes[0];
    expect(main.lineBelow).toBe(true);
    // Intermediate siblings keep lane 0 passing through so later siblings connect cleanly.
    for (let i = 1; i < g.nodes.length - 1; i++) {
      expect(g.nodes[i].lane).toBe(1);
      expect(g.nodes[i].passLanes.map((p) => p.lane)).toEqual([0]);
    }
    // Last sibling terminates lane 0 smoothly into its fork curve with no dangling stub.
    const last = g.nodes[g.nodes.length - 1];
    expect(last.lane).toBe(1);
    expect(last.passLanes).toEqual([]);
    if (last.kind === "branch") {
      expect(last.forkFrom?.parentContinuesBelow).toBe(false);
    }
  });

  it("matches versions by branch_id and preserves deleted-branch versions under archived groups", () => {
    const reusedBranches: GraphBranch[] = [
      mkBranch("b-main", "main", 5),
      mkBranch("b-new-feat", "feat/x", 2, "b-main", 5),
    ];
    const mixedVersions: Version[] = [
      mkVersion("v-old", "V-old", "b-deleted-feat", "feat/x", 4, "Alice", "Before delete", { branch_deleted: true }),
      mkVersion("v-new", "V-new", "b-new-feat", "feat/x", 1, "Bob", "New branch"),
    ];
    const g = buildBranchGraph(reusedBranches, mixedVersions, new Map(), "", "all");
    expect(g.nodes.map((n) => n.key)).toEqual([
      "b:b-main",
      "b:b-new-feat",
      "v:v-new",
      "a:__orphan:b-deleted-feat",
      "v:v-old",
    ]);
    const archived = g.nodes[3];
    expect(archived.kind).toBe("archived");
    expect(archived.lineBelow).toBe(true);
    const oldV = g.nodes[4];
    expect(oldV.kind).toBe("version");
    if (oldV.kind === "version") {
      expect(oldV.archived).toBe(true);
      expect(oldV.lineAbove).toBe(true);
      expect(oldV.lineBelow).toBe(false);
    }
  });

  it("attaches merge status to branches from merge events", () => {
    const merges: MergeEvent[] = [
      {
        id: "m1",
        source_branch_id: "b-feat",
        source_branch: "feat/geneva-cam",
        target_branch_id: "b-main",
        target_branch: "main",
        source_seq: 18,
        target_seq: 12,
        merged_by: { id: "u1", name: "Alice" },
        created_at: 20_000,
      },
      {
        id: "m2",
        source_branch_id: "b-fix",
        source_branch: "fix/bracket",
        target_branch_id: "b-feat",
        target_branch: "feat/geneva-cam",
        source_seq: 15, // behind head_seq 20 -> partially merged
        target_seq: 17,
        merged_by: { id: "u1", name: "Alice" },
        created_at: 19_000,
      },
    ];
    const g = buildBranchGraph(branches, versions, meta, "", "all", merges);
    const feat = g.nodes.find((n) => n.key === "b:b-feat");
    const fix = g.nodes.find((n) => n.key === "b:b-fix");
    expect(feat?.kind === "branch" && feat.mergedInto?.tipMerged).toBe(true);
    expect(feat?.kind === "branch" && feat.mergedInto?.targetName).toBe("main");
    expect(fix?.kind === "branch" && fix.mergedInto?.tipMerged).toBe(false);
    expect(fix?.kind === "branch" && fix.mergedInto?.sourceSeq).toBe(15);
  });

  it("filters branches and versions by search query and keeps tree scaffolding", () => {
    const g = buildBranchGraph(branches, versions, meta, "ribs", "all");
    expect(g.matchCount).toBe(1);
    const keys = g.nodes.map((n) => n.key);
    expect(keys).toEqual(["b:b-main", "v:v2"]);
    expect(g.nodes[0].matched).toBe(false);
    expect(g.nodes[1].matched).toBe(true);
  });

  it("filters to in-review branches only when filter is review", () => {
    const g = buildBranchGraph(branches, versions, meta, "", "review");
    expect(g.matchCount).toBe(1);
    expect(g.nodes.some((n) => n.key === "b:b-feat" && n.matched)).toBe(true);
    expect(g.nodes.some((n) => n.kind === "version")).toBe(false);
  });
});
