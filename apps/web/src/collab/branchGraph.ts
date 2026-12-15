/**
 * Pure DAG / tree layout & search filtering for the Branches & Versions UI.
 *
 * Key invariants:
 * - Compact depth-based lane reuse: `main` sits on lane 0; direct children
 *   share lane 1 sequentially (never overlapping vertically), grandchildren
 *   share lane 2, etc. No monotonic lane explosion or clamping pile-ups.
 * - Pixel-exact rail continuity: every parent branch's span extends down to
 *   the last row of its own versions OR its last direct child's fork row, so
 *   every fork curve connects cleanly to an active parent vertical rail with
 *   zero mid-air curves or dangling stubs.
 * - Versions match by `branch_id` first (preventing collisions when a deleted
 *   branch's name is reused) and versions from deleted branches are preserved
 *   under dedicated archived groups rather than silently dropped.
 */
import type { MergeEvent, Version } from "../api/types";

export interface GraphBranch {
  id: string;
  name: string;
  head_seq: number;
  protected: boolean;
  base_branch_id?: string | null;
  base_branch_name?: string | null;
  base_branch_deleted?: boolean;
  base_seq?: number | null;
  created_at?: number;
  last_op_at?: number | null;
  last_editor?: { id: string; name: string } | null;
}

export interface BranchMeta {
  lastEditor?: string;
  lastAt?: number;
  reviewTitle?: string;
  reviewId?: string;
}

export interface BranchMergeInfo {
  targetName: string;
  targetBranchId: string;
  sourceSeq: number;
  targetSeq: number;
  at: number;
  /** True when the branch's current head_seq has no newer changes since this merge. */
  tipMerged: boolean;
}

export interface PassLane {
  lane: number;
  color: string;
  dashed?: boolean;
}

export interface ForkEdge {
  lane: number;
  color: string;
  parentContinuesBelow: boolean;
}

export type TreeFilter = "all" | "branches" | "versions" | "review";

/** Semantic CSS token names from tokens.css so branch rails stay theme-calibrated. */
export const LANE_COLORS = [
  "var(--accent-solid)",
  "var(--fc-sketch)",
  "var(--fc-pattern)",
  "var(--fc-add)",
  "var(--fc-modify)",
  "var(--fc-assembly)",
] as const;

export interface GraphBranchNode {
  kind: "branch";
  key: string;
  branch: GraphBranch;
  parentName: string | null;
  parentDeleted: boolean;
  mergedInto: BranchMergeInfo | null;
  lane: number;
  forkFromLane: number | null;
  forkFrom: ForkEdge | null;
  color: string;
  lineAbove: boolean;
  lineBelow: boolean;
  passLanes: PassLane[];
  matched: boolean;
}

export interface GraphVersionNode {
  kind: "version";
  key: string;
  version: Version;
  archived: boolean;
  lane: number;
  color: string;
  lineAbove: boolean;
  lineBelow: boolean;
  passLanes: PassLane[];
  matched: boolean;
}

export interface GraphArchivedBranchNode {
  kind: "archived";
  key: string;
  branchName: string;
  versionCount: number;
  lane: number;
  color: string;
  lineAbove: boolean;
  lineBelow: boolean;
  passLanes: PassLane[];
  matched: boolean;
}

export type GraphNode = GraphBranchNode | GraphVersionNode | GraphArchivedBranchNode;

export function laneColor(index: number): string {
  return LANE_COLORS[Math.abs(index) % LANE_COLORS.length];
}

function branchMatches(b: GraphBranch, meta: BranchMeta | undefined, q: string, filter: TreeFilter): boolean {
  if (filter === "versions") return false;
  if (filter === "review" && !meta?.reviewTitle) return false;
  if (!q) return true;
  const hay = [
    b.name,
    meta?.lastEditor ?? b.last_editor?.name,
    meta?.reviewTitle,
    b.protected ? "protected" : "",
    b.base_branch_name ?? "",
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((term) => hay.includes(term));
}

function versionMatches(v: Version, q: string, filter: TreeFilter): boolean {
  if (filter === "branches" || filter === "review") return false;
  if (!q) return true;
  const hay = [v.name, v.description, v.branch_name, v.created_by?.name].filter(Boolean).join(" ").toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((term) => hay.includes(term));
}

interface BuiltItem {
  kind: "branch" | "version" | "archived";
  ownerId: string;
  forkFromParentId: string | null;
  branch?: GraphBranch;
  parentName?: string | null;
  parentDeleted?: boolean;
  mergedInto?: BranchMergeInfo | null;
  version?: Version;
  archivedBranchName?: string;
  archivedVersionCount?: number;
  archived?: boolean;
  lane: number;
  color: string;
  dashed?: boolean;
  matched: boolean;
}

/**
 * Computes branch + version tree rows with rail lane routing and search filtering.
 * When a query or filter is active, unmatched ancestor branches are kept as dimmed
 * scaffolding only when they host a matching version or descendant.
 */
export function buildBranchGraph(
  branches: readonly GraphBranch[],
  versions: readonly Version[],
  metaByName: ReadonlyMap<string, BranchMeta>,
  query: string,
  filter: TreeFilter,
  merges: readonly MergeEvent[] = [],
): { nodes: GraphNode[]; maxLane: number; matchCount: number } {
  if (!branches.length && !versions.length) return { nodes: [], maxLane: 0, matchCount: 0 };

  const q = query.trim().toLowerCase();
  const filtering = q.length > 0 || filter !== "all";
  const byId = new Map<string, GraphBranch>(branches.map((b) => [b.id, b]));
  const byName = new Map<string, GraphBranch>(branches.map((b) => [b.name, b]));

  // Latest outgoing merge per source branch id.
  const latestMergeBySource = new Map<string, MergeEvent>();
  for (const m of merges) {
    const prev = latestMergeBySource.get(m.source_branch_id);
    if (!prev || m.source_seq > prev.source_seq || (m.source_seq === prev.source_seq && m.created_at > prev.created_at)) {
      latestMergeBySource.set(m.source_branch_id, m);
    }
  }

  // Group versions by live branch id first; preserve deleted-branch versions under orphan buckets.
  const versionsByBranch = new Map<string, Version[]>();
  const orphanBuckets = new Map<string, { name: string; versions: Version[] }>();
  for (const v of versions) {
    let liveOwner: GraphBranch | undefined;
    if (!v.branch_deleted) {
      if (v.branch_id) liveOwner = byId.get(v.branch_id);
      else liveOwner = byName.get(v.branch_name);
    }
    if (liveOwner) {
      const list = versionsByBranch.get(liveOwner.id) ?? [];
      list.push(v);
      versionsByBranch.set(liveOwner.id, list);
    } else {
      const key = `__orphan:${v.branch_id ?? v.branch_name}`;
      const bucket = orphanBuckets.get(key) ?? { name: v.branch_name || "Deleted branch", versions: [] };
      bucket.versions.push(v);
      orphanBuckets.set(key, bucket);
    }
  }
  for (const list of versionsByBranch.values()) {
    list.sort((a, b) => b.seq - a.seq || b.created_at - a.created_at);
  }
  for (const bucket of orphanBuckets.values()) {
    bucket.versions.sort((a, b) => b.seq - a.seq || b.created_at - a.created_at);
  }

  // Guard against any cyclic base_branch_id pointers and compute each live branch's live parent.
  const parentOf = new Map<string, string | null>();
  for (const b of branches) {
    let pid = b.base_branch_id && byId.has(b.base_branch_id) && b.base_branch_id !== b.id ? b.base_branch_id : null;
    if (pid) {
      const seen = new Set<string>([b.id]);
      let cur: string | null = pid;
      while (cur) {
        if (seen.has(cur)) {
          pid = null;
          break;
        }
        seen.add(cur);
        const pb = byId.get(cur);
        cur = pb?.base_branch_id && byId.has(pb.base_branch_id) ? pb.base_branch_id : null;
      }
    }
    parentOf.set(b.id, pid);
  }

  const children = new Map<string | null, GraphBranch[]>();
  for (const b of branches) {
    const pid = parentOf.get(b.id) ?? null;
    const list = children.get(pid) ?? [];
    list.push(b);
    children.set(pid, list);
  }
  for (const [pid, list] of children) {
    list.sort((a, b) => {
      if (pid === null) {
        if (a.name === "main" && b.name !== "main") return -1;
        if (b.name === "main" && a.name !== "main") return 1;
      }
      return (
        (b.base_seq ?? b.created_at ?? 0) - (a.base_seq ?? a.created_at ?? 0) ||
        (b.created_at ?? 0) - (a.created_at ?? 0) ||
        a.name.localeCompare(b.name)
      );
    });
  }

  // Track matches so active search/filter preserves ancestor scaffolding cleanly.
  const subtreeHasMatch = new Map<string, boolean>();
  const directMatch = new Map<string, boolean>();
  const versionMatch = new Map<string, boolean>();
  for (const b of branches) {
    directMatch.set(b.id, branchMatches(b, metaByName.get(b.name), q, filter));
  }
  for (const v of versions) {
    versionMatch.set(v.id, versionMatches(v, q, filter));
  }
  const hasAny = (id: string, visiting = new Set<string>()): boolean => {
    const cached = subtreeHasMatch.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return false;
    visiting.add(id);
    let hit = !!directMatch.get(id);
    if (!hit) hit = (versionsByBranch.get(id) ?? []).some((v) => !!versionMatch.get(v.id));
    if (!hit) hit = (children.get(id) ?? []).some((c) => hasAny(c.id, visiting));
    subtreeHasMatch.set(id, hit);
    return hit;
  };
  for (const b of branches) hasAny(b.id);

  // Assign compact depth-based lanes (siblings reuse lane = parentLane + 1) and distinct branch colors.
  const laneOf = new Map<string, number>();
  const colorOf = new Map<string, string>();
  let colorCursor = 1;
  const assign = (b: GraphBranch, depth: number) => {
    laneOf.set(b.id, depth);
    if (b.name === "main" && depth === 0) {
      colorOf.set(b.id, LANE_COLORS[0]);
    } else {
      const idx = 1 + ((colorCursor++ - 1) % (LANE_COLORS.length - 1));
      colorOf.set(b.id, LANE_COLORS[idx]);
    }
    for (const c of children.get(b.id) ?? []) {
      assign(c, depth + 1);
    }
  };
  const roots = children.get(null) ?? [];
  for (const r of roots) assign(r, 0);

  // Build ordered flat items via DFS pre-order.
  const raw: BuiltItem[] = [];
  const walk = (b: GraphBranch, parentId: string | null) => {
    if (filtering && !subtreeHasMatch.get(b.id)) return;
    const lane = laneOf.get(b.id) ?? 0;
    const color = colorOf.get(b.id) ?? LANE_COLORS[0];
    const ownVersions = (versionsByBranch.get(b.id) ?? []).filter((v) => !filtering || !!versionMatch.get(v.id));
    const liveParent = parentId ? byId.get(parentId) : undefined;
    const parentName = liveParent?.name ?? b.base_branch_name ?? null;
    const parentDeleted = !liveParent && !!b.base_branch_deleted;
    const m = latestMergeBySource.get(b.id);
    const mergedInto: BranchMergeInfo | null = m
      ? {
          targetName: byId.get(m.target_branch_id)?.name ?? m.target_branch,
          targetBranchId: m.target_branch_id,
          sourceSeq: m.source_seq,
          targetSeq: m.target_seq,
          at: m.created_at,
          tipMerged: m.source_seq >= b.head_seq,
        }
      : null;

    raw.push({
      kind: "branch",
      ownerId: b.id,
      forkFromParentId: parentId,
      branch: b,
      parentName,
      parentDeleted,
      mergedInto,
      lane,
      color,
      matched: !!directMatch.get(b.id),
    });

    const kids = (children.get(b.id) ?? []).filter((c) => !filtering || !!subtreeHasMatch.get(c.id));
    // Interleave versions above and below child forks based on sequence number when known.
    let vi = 0;
    for (const k of kids) {
      const fseq = k.base_seq ?? -1;
      while (vi < ownVersions.length && ownVersions[vi].seq > fseq) {
        const v = ownVersions[vi++];
        raw.push({
          kind: "version",
          ownerId: b.id,
          forkFromParentId: null,
          version: v,
          archived: false,
          lane,
          color,
          matched: !!versionMatch.get(v.id),
        });
      }
      walk(k, b.id);
    }
    while (vi < ownVersions.length) {
      const v = ownVersions[vi++];
      raw.push({
        kind: "version",
        ownerId: b.id,
        forkFromParentId: null,
        version: v,
        archived: false,
        lane,
        color,
        matched: !!versionMatch.get(v.id),
      });
    }
  };
  for (const r of roots) walk(r, null);

  // Append preserved versions belonging to deleted branches under archived groups.
  const sortedOrphans = [...orphanBuckets.entries()].sort((a, b) => {
    const aTime = a[1].versions[0]?.created_at ?? 0;
    const bTime = b[1].versions[0]?.created_at ?? 0;
    return bTime - aTime || a[1].name.localeCompare(b[1].name);
  });
  for (const [orphanKey, bucket] of sortedOrphans) {
    const matchedVersions = bucket.versions.filter((v) => !filtering || !!versionMatch.get(v.id));
    if (!matchedVersions.length) continue;
    const archivedColor = "var(--text-tertiary)";
    raw.push({
      kind: "archived",
      ownerId: orphanKey,
      forkFromParentId: null,
      archivedBranchName: bucket.name,
      archivedVersionCount: matchedVersions.length,
      lane: 0,
      color: archivedColor,
      dashed: true,
      matched: false,
    });
    for (const v of matchedVersions) {
      raw.push({
        kind: "version",
        ownerId: orphanKey,
        forkFromParentId: null,
        version: v,
        archived: true,
        lane: 0,
        color: archivedColor,
        dashed: true,
        matched: !!versionMatch.get(v.id),
      });
    }
  }

  // Compute per-owner vertical rail spans [firstRow, lastRow]:
  // An owner's vertical rail starts at its branch row and extends through BOTH
  // its own versions AND the fork rows of all its direct children.
  const ownerSpan = new Map<string, { first: number; last: number; lane: number; color: string; dashed?: boolean }>();
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    const cur = ownerSpan.get(item.ownerId);
    if (!cur) ownerSpan.set(item.ownerId, { first: i, last: i, lane: item.lane, color: item.color, dashed: item.dashed });
    else if (i > cur.last) cur.last = i;

    if (item.forkFromParentId) {
      const pSpan = ownerSpan.get(item.forkFromParentId);
      if (pSpan && i > pSpan.last) pSpan.last = i;
    }
  }

  let maxLane = 0;
  let matchCount = 0;
  const nodes: GraphNode[] = raw.map((item, idx) => {
    if (item.lane > maxLane) maxLane = item.lane;
    if (item.matched) matchCount++;
    const ownSpan = ownerSpan.get(item.ownerId)!;

    const passLanes: PassLane[] = [];
    for (const [oid, s] of ownerSpan) {
      if (oid !== item.ownerId && idx > s.first && idx < s.last) {
        passLanes.push({ lane: s.lane, color: s.color, dashed: s.dashed });
      }
    }
    passLanes.sort((a, b) => a.lane - b.lane);

    const lineAbove = item.kind === "version" && idx > ownSpan.first;
    const lineBelow = idx < ownSpan.last;

    if (item.kind === "branch") {
      const pSpan = item.forkFromParentId ? ownerSpan.get(item.forkFromParentId) : undefined;
      const forkFrom: ForkEdge | null = pSpan
        ? {
            lane: pSpan.lane,
            color: item.color,
            parentContinuesBelow: idx < pSpan.last,
          }
        : null;
      return {
        kind: "branch",
        key: `b:${item.branch!.id}`,
        branch: item.branch!,
        parentName: item.parentName ?? null,
        parentDeleted: !!item.parentDeleted,
        mergedInto: item.mergedInto ?? null,
        lane: item.lane,
        forkFromLane: forkFrom?.lane ?? null,
        forkFrom,
        color: item.color,
        lineAbove: false,
        lineBelow,
        passLanes,
        matched: item.matched,
      };
    }

    if (item.kind === "archived") {
      return {
        kind: "archived",
        key: `a:${item.ownerId}`,
        branchName: item.archivedBranchName!,
        versionCount: item.archivedVersionCount!,
        lane: item.lane,
        color: item.color,
        lineAbove: false,
        lineBelow,
        passLanes,
        matched: false,
      };
    }

    return {
      kind: "version",
      key: `v:${item.version!.id}`,
      version: item.version!,
      archived: !!item.archived,
      lane: item.lane,
      color: item.color,
      lineAbove,
      lineBelow,
      passLanes,
      matched: item.matched,
    };
  });

  return { nodes, maxLane, matchCount };
}
