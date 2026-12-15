import { describe, expect, it } from "vitest";
import { draftSurface, evalField, gridIndices, spreadMoves, type Axis, type CageData, type V3 } from "./field";
import { announce, cageKey, cancelDrag, dragTo, endDrag, flatten, fromParams, key, mirror, movableKeys, offsetLine, regrid, reset, selectInRect, setNormal, smooth, startDrag, toParams, type CageGeom } from "./cageState";

/** A flat 20 × 20 face at z = 10, as the rebuild reports a 4 × 4 cage on a box top. */
function boxTop(nu = 4, nv = 4): CageData {
  const nodes: V3[] = [];
  const normals: V3[] = [];
  const locked: boolean[] = [];
  for (let v = 0; v < nv; v++) {
    for (let u = 0; u < nu; u++) {
      nodes.push([(20 * u) / (nu - 1), (20 * v) / (nv - 1), 10]);
      normals.push([0, 0, 1]);
      locked.push(u === 0 || v === 0 || u === nu - 1 || v === nv - 1);
    }
  }
  const ns = 25;
  const points: number[] = [];
  const nrm: number[] = [];
  for (let b = 0; b < ns; b++) for (let a = 0; a < ns; a++) points.push((20 * a) / (ns - 1), (20 * b) / (ns - 1), 10), nrm.push(0, 0, 1);
  return { face: "face:top", grid: [nu, nv], closed: [false, false], orders: [1, 1], nodes, normals, locked, offsets: nodes.map(() => [0, 0, 0]), samples: { n: [ns, ns], points, normals: nrm } };
}

describe("cage field (the kernel's arithmetic)", () => {
  it("integrates to the number gc-features' cube test measures", () => {
    // tests/deform.rs cube: centre four of 4 × 4 at +5 mm, G1, over 20 × 20 → 880.7322 mm³.
    const ax: Axis = { n: 4, closed: false, order: 1 };
    const nodes: V3[] = Array.from({ length: 16 }, (_, q) => ([5, 6, 9, 10].includes(q) ? [0, 0, 5] : [0, 0, 0]));
    const m = 400;
    let dv = 0;
    for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) dv += (evalField(ax, ax, nodes, (i + 0.5) / m, (j + 0.5) / m)[2] * 400) / (m * m);
    expect(dv).toBeCloseTo(880.7322, 3);
  });

  it("draws the draft surface through the moved handles, flat at the border", () => {
    const cage = boxTop();
    const offs = spreadMoves(cage, new Map([[5, [0, 0, 5] as V3]]), 0, false);
    const s = draftSurface(cage, offs);
    // Sample (8, 8) is node (1, 1): 25 samples, 3 spans of 8.
    expect(s[(8 * 25 + 8) * 3 + 2]).toBeCloseTo(15, 9);
    expect(s[(0 * 25 + 12) * 3 + 2]).toBeCloseTo(10, 9);
    expect(gridIndices(25, 25).length).toBe(24 * 24 * 6);
  });

  it("spreads a move over the falloff, never onto locked handles", () => {
    const cage = boxTop(5, 5);
    const offs = spreadMoves(cage, new Map([[12, [0, 0, 4] as V3]]), 8, false);
    expect(offs[12][2]).toBeCloseTo(4, 9);
    expect(offs[7][2]).toBeGreaterThan(0);
    expect(offs[7][2]).toBeLessThan(4);
    expect(offs[0][2]).toBe(0);
  });

  it("draws a 25 × 25 draft well inside a frame", () => {
    const cage = boxTop(12, 12);
    const moves = new Map<number, V3>(Array.from({ length: 30 }, (_, k) => [13 + k * 3, [0, 0, 1 + (k % 4)] as V3]));
    const t0 = performance.now();
    for (let k = 0; k < 20; k++) draftSurface(cage, spreadMoves(cage, moves, 5, false));
    const per = (performance.now() - t0) / 20;
    expect(per).toBeLessThan(16);
  });
});

const geom = (c: CageData): CageGeom => c;

describe("cage editing", () => {
  it("round-trips the moves parameter", () => {
    const p = [{ u: 1, v: 1, dn: 5 }, { face: 1, u: 2, v: 1, xyz: [0, 1, 2] }];
    expect(toParams(fromParams(p, [4, 4]))).toEqual([{ u: 1, v: 1, dn: 5 }, { face: 1, u: 2, v: 1, xyz: [0, 1, 2] }]);
  });

  it("coalesces a drag into one change, and Esc restores", () => {
    const cages = [geom(boxTop())];
    let e = fromParams([{ u: 1, v: 1, dn: 2 }], [4, 4]);
    e = startDrag(e, cages, key(0, 1, 1));
    for (let k = 1; k <= 30; k++) e = dragTo(e, cages, [0, 0, k * 0.1], "normal");
    expect(e.moves.get(key(0, 1, 1))).toEqual({ dn: 5 });
    const done = endDrag(e);
    expect(done.commit).toEqual([{ u: 1, v: 1, dn: 5 }]);
    expect(done.edit.drag).toBeNull();
    // Esc mid-drag: back to where it was, nothing to save.
    let f = startDrag(done.edit, cages, key(0, 2, 2));
    f = dragTo(f, cages, [3, 0, 7], "free");
    expect(f.moves.get(key(0, 2, 2))).toEqual({ xyz: [3, 0, 7] });
    f = cancelDrag(f);
    expect(toParams(f)).toEqual([{ u: 1, v: 1, dn: 5 }]);
    expect(endDrag(f).commit).toBeNull();
  });

  it("snaps to 0.1 mm, constrains with Shift/Alt, and leaves the border alone", () => {
    const cages = [geom(boxTop())];
    let e = startDrag(fromParams([], [4, 4]), cages, key(0, 1, 2));
    e = dragTo(e, cages, [1.234, -0.06, 2.349], "tangent");
    expect(e.moves.get(key(0, 1, 2))).toEqual({ xyz: [1.2, -0.1, 0] });
    e = dragTo(e, cages, [1.234, -0.06, 2.349], "normal");
    expect(e.moves.get(key(0, 1, 2))).toEqual({ dn: 2.3 });
    e = { ...e, snap: false };
    e = dragTo(e, cages, [0, 0, 2.349], "normal");
    expect(e.moves.get(key(0, 1, 2))).toEqual({ dn: 2.349 });
    // A border handle cannot be dragged while the border is locked.
    expect(startDrag(fromParams([], [4, 4]), cages, key(0, 0, 1)).drag).toBeNull();
  });

  it("Ctrl mirrors a drag onto the handle across the plane", () => {
    const cages = [geom(boxTop())];
    const across = (k: string, d: V3) => (k === key(0, 1, 1) ? { key: key(0, 2, 1), d: [-d[0], d[1], d[2]] as V3 } : null);
    let e = startDrag(fromParams([], [4, 4]), cages, key(0, 1, 1));
    e = dragTo(e, cages, [1, 0, 2], "free", across);
    expect(e.moves.get(key(0, 2, 1))).toEqual({ xyz: [-1, 0, 2] });
  });

  it("drags the whole selection and offsets a row at once", () => {
    const cages = [geom(boxTop(5, 5))];
    let e = fromParams([], [5, 5]);
    e = selectInRect(e, movableKeys(cages, true), (k) => {
      const [, u, v] = k.split(":").map(Number);
      return [u * 10, v * 10];
    }, { x0: 5, y0: 5, x1: 25, y1: 15 }, false);
    expect([...e.selection].sort()).toEqual([key(0, 1, 1), key(0, 2, 1)]);
    e = startDrag(e, cages, key(0, 1, 1));
    e = dragTo(e, cages, [0, 0, 1], "normal");
    expect(endDrag(e).commit).toEqual([{ u: 1, v: 1, dn: 1 }, { u: 2, v: 1, dn: 1 }]);
    const row = offsetLine(fromParams([], [5, 5]), cages, 0, "v", 2, 1.5);
    expect(toParams(row)).toEqual([1, 2, 3].map((u) => ({ u, v: 2, dn: 1.5 })));
  });

  it("re-grids without losing the shape", () => {
    const cages = [geom(boxTop(5, 5))];
    const e = fromParams([{ u: 2, v: 2, dn: 6 }], [5, 5]);
    const up = regrid(e, cages, [9, 9]);
    expect(up.grid).toEqual([9, 9]);
    // Node (4, 4) of 9 × 9 is where (2, 2) of 5 × 5 was: same offset.
    expect(up.moves.get(key(0, 4, 4))).toEqual({ dn: 6 });
    expect(up.moves.get(key(0, 3, 4))!.dn!).toBeGreaterThan(0);
    // And back down: the original is recovered.
    const down = regrid(up, cages, [5, 5]);
    expect(down.moves.get(key(0, 2, 2))!.dn!).toBeCloseTo(6, 6);
    expect(regrid(e, cages, [1, 20]).grid).toEqual([2, 12]);
  });

  it("smooth, flatten, mirror and reset", () => {
    const cages = [geom(boxTop(5, 5))];
    const e = fromParams([{ u: 2, v: 2, dn: 4 }], [5, 5]);
    const s = smooth(e, cages);
    expect(s.moves.get(key(0, 2, 2))!.dn).toBe(2);
    expect(s.moves.get(key(0, 1, 2))!.dn).toBe(0.5);
    const f = flatten(fromParams([{ u: 1, v: 1, dn: 2 }, { u: 2, v: 1, dn: 4 }], [5, 5]), cages);
    expect(toParams(f)).toEqual([{ u: 1, v: 1, dn: 3 }, { u: 2, v: 1, dn: 3 }]);
    const m = mirror(fromParams([{ u: 1, v: 2, dn: 2 }], [5, 5]), cages);
    expect(toParams(m)).toEqual([{ u: 1, v: 2, dn: 2 }, { u: 3, v: 2, dn: 2 }]);
    expect(toParams(reset(m))).toEqual([]);
    expect(toParams(setNormal(e, cages, [key(0, 0, 0)], 3))).toEqual([{ u: 2, v: 2, dn: 4 }]);
  });
});

describe("cage keyboard (accessibility)", () => {
  it("Tab cycles the movable handles and announces each", () => {
    const cages = [geom(boxTop())];
    let e = fromParams([{ u: 2, v: 2, dn: 5 }], [4, 4]);
    let r = cageKey(e, cages, { key: "Tab" });
    expect(r.handled).toBe(true);
    expect(r.announce).toBe("u 2 of 4, v 2 of 4, offset +0.0 mm");
    e = r.edit;
    for (let k = 0; k < 2; k++) e = cageKey(e, cages, { key: "Tab" }).edit;
    expect(announce(e, cages, e.focus!)).toBe("u 2 of 4, v 3 of 4, offset +0.0 mm");
    r = cageKey(e, cages, { key: "Tab" });
    expect(r.announce).toBe("u 3 of 4, v 3 of 4, offset +5.0 mm");
    // Past the last handle Tab leaves the cage (focus moves on to the page).
    r = cageKey(r.edit, cages, { key: "Tab" });
    expect(r.handled).toBe(false);
    expect(r.edit.focus).toBeNull();
    // Shift+Tab from the first goes back out too.
    const first = cageKey(fromParams([], [4, 4]), cages, { key: "Tab" }).edit;
    expect(cageKey(first, cages, { key: "Tab", shift: true }).handled).toBe(false);
  });

  it("arrows nudge 0.1 mm, Shift+arrows 1 mm, a held key is one undo step", () => {
    const cages = [geom(boxTop())];
    let e: ReturnType<typeof fromParams> = { ...fromParams([], [4, 4]), focus: key(0, 1, 1) };
    let r = cageKey(e, cages, { key: "ArrowUp" });
    expect(r.commit).toBe("soon");
    expect(r.announce).toBe("u 2 of 4, v 2 of 4, offset +0.1 mm");
    e = r.edit;
    r = cageKey(e, cages, { key: "ArrowUp", shift: true });
    expect(r.announce).toBe("u 2 of 4, v 2 of 4, offset +1.1 mm");
    r = cageKey(r.edit, cages, { key: "ArrowDown" });
    r = cageKey(r.edit, cages, { key: "ArrowLeft", shift: true });
    expect(r.announce).toBe("u 2 of 4, v 2 of 4, offset +0.0 mm");
    // Space selects, Delete clears (saved at once), Esc clears the selection.
    r = cageKey({ ...r.edit, moves: new Map([[key(0, 1, 1), { dn: 2 }]]) }, cages, { key: " " });
    expect(r.edit.selection.has(key(0, 1, 1))).toBe(true);
    const del = cageKey(r.edit, cages, { key: "Delete" });
    expect(del.commit).toBe("now");
    expect(toParams(del.edit)).toEqual([]);
    expect(cageKey(del.edit, cages, { key: "Escape" }).edit.selection.size).toBe(0);
  });

  it("Esc during a drag cancels it", () => {
    const cages = [geom(boxTop())];
    let e = startDrag(fromParams([], [4, 4]), cages, key(0, 1, 1));
    e = dragTo(e, cages, [0, 0, 3], "normal");
    const r = cageKey(e, cages, { key: "Escape" });
    expect(r.announce).toBe("Move cancelled");
    expect(toParams(r.edit)).toEqual([]);
    expect(r.edit.drag).toBeNull();
  });
});
