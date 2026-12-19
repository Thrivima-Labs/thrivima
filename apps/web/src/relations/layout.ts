/**
 * A layered layout for the relationship graph: sources at the top, what they
 * feed below, in the direction data flows. Small and acyclic graphs (a
 * document has tens of elements, and Derived and subassembly loops are
 * refused), so the classic steps are enough and fit in a few kilobytes:
 *
 * 1. Back edges (an in-context link points up, from an assembly into a part)
 *    are set aside for ranking, so they never pull an assembly above its parts.
 * 2. Rank = longest path from a source; consumers of this document go last.
 * 3. Edges longer than one rank get a waypoint per rank they cross, so they
 *    bend around the nodes in between instead of running through them.
 * 4. Order within a rank: barycentre sweeps down and up.
 * 5. x: each node moves toward the mean of its neighbours, then overlaps in a
 *    rank are pushed apart, a few times over; ranks are centred.
 */

export interface LayoutNode {
  id: string;
  w: number;
  h: number;
  /** Pinned to the first or the last rank. */
  rank?: "first" | "last";
}

export interface LayoutEdge {
  id: string;
  from: string;
  to: string;
  /** Not used for ranking (it points against the flow). */
  back?: boolean;
}

export interface LayoutResult {
  /** Centre of each node. */
  pos: Map<string, { x: number; y: number }>;
  /** Waypoints of each edge, from the source's edge to the target's edge. */
  points: Map<string, { x: number; y: number }[]>;
  width: number;
  height: number;
}

export interface LayoutOptions {
  /** "down": ranks are rows; "right": ranks are columns. */
  direction?: "down" | "right";
  rankGap?: number;
  nodeGap?: number;
}

// Neighbours are kept on the vertex itself: the sweeps below run over every waypoint many times, and map lookups by id dominated.
type V = { id: string; w: number; h: number; dummy: boolean; rank: number; order: number; x: number; up: V[]; down: V[] };

export function layoutGraph(nodes: readonly LayoutNode[], edges: readonly LayoutEdge[], opts: LayoutOptions = {}): LayoutResult {
  const right = opts.direction === "right";
  const rankGap = opts.rankGap ?? 72;
  const nodeGap = opts.nodeGap ?? 32;
  // Work as if ranks were rows; "right" swaps the axes at the end.
  const size = (n: LayoutNode) => (right ? { w: n.h, h: n.w } : { w: n.w, h: n.h });
  const vs = new Map<string, V>(nodes.map((n, i) => [n.id, { id: n.id, ...size(n), dummy: false, rank: 0, order: i, x: 0, up: [], down: [] }]));
  const known = edges.filter((e) => vs.has(e.from) && vs.has(e.to) && e.from !== e.to);

  // 1. Back edges: the marked ones, and any that would close a loop (found by a depth-first walk).
  const forward: LayoutEdge[] = [];
  const outs = new Map<string, LayoutEdge[]>();
  for (const e of known) if (!e.back) (outs.get(e.from) ?? outs.set(e.from, []).get(e.from)!).push(e);
  const state = new Map<string, 1 | 2>();
  const backs = new Set<string>(known.filter((e) => e.back).map((e) => e.id));
  const dfs = (id: string) => {
    state.set(id, 1);
    for (const e of outs.get(id) ?? []) {
      const s = state.get(e.to);
      if (s === 1) backs.add(e.id);
      else if (!s) dfs(e.to);
    }
    state.set(id, 2);
  };
  for (const n of nodes) if (!state.has(n.id)) dfs(n.id);
  for (const e of known) if (!backs.has(e.id)) forward.push(e);

  // 2. Longest-path ranks.
  const ins = new Map<string, string[]>();
  for (const e of forward) (ins.get(e.to) ?? ins.set(e.to, []).get(e.to)!).push(e.from);
  const memo = new Map<string, number>();
  const rankOf = (id: string, seen = new Set<string>()): number => {
    const m = memo.get(id);
    if (m != null) return m;
    if (seen.has(id)) return 0;
    seen.add(id);
    const r = Math.max(-1, ...(ins.get(id) ?? []).map((p) => rankOf(p, seen))) + 1;
    memo.set(id, r);
    return r;
  };
  let maxRank = 0;
  for (const n of nodes) maxRank = Math.max(maxRank, rankOf(n.id));
  for (const n of nodes) {
    const v = vs.get(n.id)!;
    v.rank = n.rank === "first" ? 0 : n.rank === "last" ? maxRank + 1 : rankOf(n.id);
  }
  // A node with no inputs sits one rank above its first consumer, not at the top: a linked document near what uses it.
  const fwdOut = new Map<string, string[]>();
  for (const e of forward) (fwdOut.get(e.from) ?? fwdOut.set(e.from, []).get(e.from)!).push(e.to);
  for (const n of nodes) {
    const v = vs.get(n.id)!;
    if (n.rank || (ins.get(n.id) ?? []).length) continue;
    const below = (fwdOut.get(n.id) ?? []).map((to) => vs.get(to)!.rank);
    if (below.length) v.rank = Math.max(0, Math.min(...below) - 1);
  }

  // 3. Waypoints for long edges (back edges included, drawn the same way).
  const chains = new Map<string, string[]>();
  const adj: [string, string][] = [];
  let dummies = 0;
  for (const e of known) {
    const a = vs.get(e.from)!;
    const b = vs.get(e.to)!;
    const [top, bottom] = a.rank <= b.rank ? [a, b] : [b, a];
    const chain = [top.id];
    for (let r = top.rank + 1; r < bottom.rank; r++) {
      const id = `\u0000d${dummies++}`;
      vs.set(id, { id, w: 8, h: 8, dummy: true, rank: r, order: top.order, x: 0, up: [], down: [] });
      chain.push(id);
    }
    chain.push(bottom.id);
    for (let i = 0; i + 1 < chain.length; i++) if (chain[i] !== chain[i + 1]) adj.push([chain[i], chain[i + 1]]);
    chains.set(e.id, a.rank <= b.rank ? chain : [...chain].reverse());
  }
  for (const [a, b] of adj) {
    const va = vs.get(a)!;
    const vb = vs.get(b)!;
    const [hi, lo] = va.rank <= vb.rank ? [va, vb] : [vb, va];
    hi.down.push(lo);
    lo.up.push(hi);
  }

  // 4. Order within ranks.
  const ranks: V[][] = [];
  for (const v of vs.values()) (ranks[v.rank] ??= []).push(v);
  for (let r = 0; r < ranks.length; r++) ranks[r] = (ranks[r] ?? []).sort((a, b) => a.order - b.order);
  const renumber = (row: V[]) => row.forEach((v, i) => (v.order = i));
  ranks.forEach(renumber);
  const bary = (v: V, ns: V[]) => {
    if (!ns.length) return v.order;
    let s = 0;
    for (const n of ns) s += n.order;
    return s / ns.length;
  };
  for (let pass = 0; pass < 8; pass++) {
    const sweep = pass % 2 === 0 ? ranks.map((_, i) => i).slice(1) : ranks.map((_, i) => ranks.length - 1 - i).slice(1);
    for (const r of sweep) {
      const row = ranks[r];
      const key = new Map(row.map((v) => [v, bary(v, pass % 2 === 0 ? v.up : v.down)]));
      row.sort((a, b) => key.get(a)! - key.get(b)! || a.order - b.order);
      renumber(row);
    }
  }

  // 5. x positions.
  const place = (row: V[]) => {
    let x = 0;
    for (const v of row) {
      v.x = x + v.w / 2;
      x += v.w + (v.dummy ? nodeGap / 2 : nodeGap);
    }
  };
  ranks.forEach(place);
  const separate = (row: V[]) => {
    for (let i = 1; i < row.length; i++) {
      const gap = (row[i - 1].dummy || row[i].dummy ? nodeGap / 2 : nodeGap) + (row[i - 1].w + row[i].w) / 2;
      if (row[i].x - row[i - 1].x < gap) row[i].x = row[i - 1].x + gap;
    }
  };
  for (let pass = 0; pass < 12; pass++) {
    const order = pass % 2 === 0 ? ranks : [...ranks].reverse();
    for (const row of order) {
      for (const v of row) {
        const k = v.up.length + v.down.length;
        if (!k) continue;
        let s = 0;
        for (const n of v.up) s += n.x;
        for (const n of v.down) s += n.x;
        v.x = (v.x + s / k) / 2;
      }
      separate(row);
    }
  }
  // Shift everything right of zero, and centre each rank's span within the widest.
  let minX = Infinity;
  let maxX = -Infinity;
  for (const v of vs.values()) {
    minX = Math.min(minX, v.x - v.w / 2);
    maxX = Math.max(maxX, v.x + v.w / 2);
  }
  for (const v of vs.values()) v.x -= minX;
  const width = Math.max(0, maxX - minX);

  // y: each rank as tall as its tallest node.
  const rowY: number[] = [];
  let y = 0;
  for (let r = 0; r < ranks.length; r++) {
    const h = Math.max(8, ...(ranks[r] ?? []).filter((v) => !v.dummy).map((v) => v.h));
    rowY[r] = y + h / 2;
    y += h + rankGap;
  }
  const height = Math.max(0, y - rankGap);

  const pos = new Map<string, { x: number; y: number }>();
  const flip = (p: { x: number; y: number }) => (right ? { x: p.y, y: p.x } : p);
  for (const v of vs.values()) if (!v.dummy) pos.set(v.id, flip({ x: v.x, y: rowY[v.rank] }));
  const points = new Map<string, { x: number; y: number }[]>();
  for (const [id, chain] of chains) {
    const pts = chain.map((cid, i) => {
      const v = vs.get(cid)!;
      if (v.dummy) return { x: v.x, y: rowY[v.rank] };
      // Leave from the bottom (or top) edge of the node, toward the next point.
      const next = vs.get(chain[i === 0 ? 1 : i - 1])!;
      const dir = rowY[next.rank] > rowY[v.rank] ? 1 : rowY[next.rank] < rowY[v.rank] ? -1 : 0;
      return { x: v.x, y: rowY[v.rank] + (dir * v.h) / 2 };
    });
    points.set(id, pts.map(flip));
  }
  return { pos, points, width: right ? height : width, height: right ? width : height };
}

/** An SVG path through `pts`, as smooth curves along the flow ("down": vertical tangents). */
export function edgePath(pts: readonly { x: number; y: number }[], direction: "down" | "right" = "down"): string {
  if (pts.length < 2) return "";
  let d = `M${pts[0].x} ${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    if (direction === "down") {
      const my = (a.y + b.y) / 2;
      d += ` C${a.x} ${my} ${b.x} ${my} ${b.x} ${b.y}`;
    } else {
      const mx = (a.x + b.x) / 2;
      d += ` C${mx} ${a.y} ${mx} ${b.y} ${b.x} ${b.y}`;
    }
  }
  return d;
}

/** The middle of a polyline, for an edge's label. */
export function midpoint(pts: readonly { x: number; y: number }[]): { x: number; y: number } {
  if (!pts.length) return { x: 0, y: 0 };
  if (pts.length % 2) return pts[(pts.length - 1) / 2];
  const a = pts[pts.length / 2 - 1];
  const b = pts[pts.length / 2];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
