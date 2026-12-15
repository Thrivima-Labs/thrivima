/**
 * A sketch on a face: the rebuild sends the face's edges (`sketch_bounds`), and the
 * regions the app finds with them split the face where a line crosses it, as gc-features
 * does on the server (fix/face-split-regions). Runs the real gc-wasm build.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { local } from "../kernel/local";
import { decodeRegen } from "./regenDecode";
import { response } from "./regenFixtures";
import type { SketchBounds } from "./regen";
import { outerProfiles, soleProfile } from "./regionPicks";
import { loadSolver } from "./sketch/tools/testSolver";
import type { Region, Sketch } from "./sketch/sketchModel";

beforeAll(loadSolver);

/** A 20 × 20 face from (0, 0), as the server sends it (ids `~` and a hash of the edge's name). */
const square = (): SketchBounds => {
  const cs = [[0, 0], [20, 0], [20, 20], [0, 20]];
  return {
    points: cs.map(([x, y], i) => ({ id: `~p${i}`, x, y, fixed: true })),
    entities: cs.map((_, i) => ({ type: "line", id: `~e${i}`, p1: `~p${i}`, p2: `~p${(i + 1) % 4}` })),
    constraints: [],
  } as SketchBounds;
};

const sketch = (pts: [string, number, number][], lines: [string, string, string][]): Sketch =>
  ({
    points: pts.map(([id, x, y]) => ({ id, x, y })),
    entities: lines.map(([id, p1, p2]) => ({ type: "line", id, p1, p2 })),
    constraints: [],
  }) as Sketch;

const regions = (s: Sketch, bounds?: SketchBounds) => local.sketchRegions<Region[]>(s, [], bounds);

describe("regions of a face sketch", () => {
  const cut = sketch([["a", 10, 0], ["b", 10, 20]], [["cut", "a", "b"]]);

  it("a line from edge to edge makes two halves, neither of them obvious", () => {
    expect(regions(cut)).toEqual([]);
    const rs = regions(cut, square());
    expect(rs.map((r) => Math.round(r.area))).toEqual([200, 200]);
    expect(rs.map((r) => (r.inside[0] < 10 ? "left" : "right")).sort()).toEqual(["left", "right"]);
    // Extrude asks which: no half is picked for the user, and both are offered.
    expect(soleProfile(rs)).toBeNull();
    expect(outerProfiles(rs)).toHaveLength(2);
  });

  it("a shape inside the face, or nothing, is as without the edges", () => {
    expect(regions(sketch([], []), square())).toEqual([]);
    const box = sketch(
      [["a", 4, 4], ["b", 8, 4], ["c", 8, 9], ["d", 4, 9]],
      [["l0", "a", "b"], ["l1", "b", "c"], ["l2", "c", "d"], ["l3", "d", "a"]],
    );
    expect(regions(box, square())).toEqual(regions(box));
  });
});

describe("decodeRegen", () => {
  it("keeps the face edges the server sent per sketch", () => {
    const d = decodeRegen({ ...response([]), sketch_bounds: { sk: square() } });
    expect(d.rest.sketchBounds?.sk.entities).toHaveLength(4);
    expect(decodeRegen({ ...response([]), sketch_bounds: {} }).rest.sketchBounds).toBeUndefined();
  });
});
