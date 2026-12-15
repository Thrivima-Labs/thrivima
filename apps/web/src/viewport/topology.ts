/**
 * Mesh topology the highlights need (plan §3.6): the outline of a B-rep
 * face, from its triangles. Pure functions, unit-tested without WebGL.
 */

/**
 * The boundary of the triangles `first .. first + count - 1` of a mesh, as
 * closed or open polylines (xyz triples): the triangle edges used by exactly
 * one of those triangles, chained end to end. Vertices are matched by
 * position (to 1e-4 mm), not by index, so a face whose triangles do not
 * share vertices still has only its outline. `vertexOf(t, k)` is the vertex
 * index of corner k of triangle t.
 */
export function triangleBoundary(
  positions: ArrayLike<number>,
  vertexOf: (t: number, k: number) => number,
  first: number,
  count: number,
): { points: Float32Array; closed: boolean }[] {
  const keyOf = (v: number) => `${Math.round(positions[v * 3] * 1e4)},${Math.round(positions[v * 3 + 1] * 1e4)},${Math.round(positions[v * 3 + 2] * 1e4)}`;
  // Undirected edge key -> [uses, a vertex, b vertex].
  const edges = new Map<string, [number, number, number]>();
  const vkeys = new Map<number, string>();
  const vkey = (v: number) => {
    let k = vkeys.get(v);
    if (k === undefined) vkeys.set(v, (k = keyOf(v)));
    return k;
  };
  for (let t = first; t < first + count; t++) {
    for (let k = 0; k < 3; k++) {
      const a = vertexOf(t, k), b = vertexOf(t, (k + 1) % 3);
      const ka = vkey(a), kb = vkey(b);
      if (ka === kb) continue;
      const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
      const e = edges.get(key);
      if (e) e[0]++;
      else edges.set(key, [1, a, b]);
    }
  }
  // Boundary segments, and which of them start or end at each position.
  const segs: [number, number][] = [];
  for (const [uses, a, b] of edges.values()) if (uses === 1) segs.push([a, b]);
  const at = new Map<string, number[]>();
  segs.forEach(([a, b], i) => {
    for (const v of [a, b]) {
      const k = vkey(v);
      const list = at.get(k);
      if (list) list.push(i);
      else at.set(k, [i]);
    }
  });
  const used = new Uint8Array(segs.length);
  const loops: { points: Float32Array; closed: boolean }[] = [];
  const walk = (start: number, fromKey: string) => {
    const pts: number[] = [];
    let s = start;
    let key = fromKey;
    const push = (v: number) => pts.push(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]);
    const [a0, b0] = segs[s];
    push(vkey(a0) === key ? a0 : b0);
    let closed = false;
    for (;;) {
      used[s] = 1;
      const [a, b] = segs[s];
      const far = vkey(a) === key ? b : a;
      push(far);
      key = vkey(far);
      if (key === fromKey) {
        closed = true;
        pts.length -= 3;
        break;
      }
      const next = (at.get(key) ?? []).find((i) => !used[i]);
      if (next === undefined) break;
      s = next;
    }
    loops.push({ points: new Float32Array(pts), closed });
  };
  // Open chains first, from their ends (a position with one segment), then loops.
  for (const [key, list] of at) if (list.length === 1 && !used[list[0]]) walk(list[0], key);
  for (let i = 0; i < segs.length; i++) if (!used[i]) walk(i, vkey(segs[i][0]));
  return loops;
}
