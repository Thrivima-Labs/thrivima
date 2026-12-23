/**
 * How the home's four ready-made designs are built: tool calls in the everyday tools' words (ai/agent/everyday.ts), on
 * variables, so that a later "taller" or "wider" is one number. Tests only: designs.test.ts turns them into the
 * features in <id>.json, which is what the app loads. The features' ids are the example's id and their number (hook5 is
 * the hook's fifth, its arm).
 *
 * Rims are bevelled, not rounded: a rounded one goes round the corners in thousands of triangles, five times the solid to
 * send to a phone, for the same look.
 */
import type { SimpleExampleId } from "../make";

type Call = { name: string; args: Record<string, unknown> };
export interface Recipe {
  /** Each variable's size, mm unless it says otherwise. */
  variables: Record<string, string | number>;
  calls: Call[];
  /** What comes out, mm: X, Y, Z. */
  size: [number, number, number];
}

const sketch = (name: string, plane: string, entities: Record<string, unknown>[], constraints: Record<string, unknown>[]): Call => ({ name: "create_sketch", args: { name, plane, entities, constraints } });
const extrude = (name: string, of: string, more: Record<string, unknown>): Call => ({ name: "add_extrude", args: { name, profiles: [`region:${of}`], ...more } });
const line = (type: "horizontal" | "vertical", ...lines: string[]) => lines.map((l) => ({ type, line: l }));
/** `b` stands this far from `a`, along the sketch's x or y. */
const across = (a: string, b: string, value: string | number) => ({ type: "horizontal_distance", a, b, value });
const up = (a: string, b: string, value: string | number) => ({ type: "vertical_distance", a, b, value });
const level = (a: string, b: string) => ({ type: "horizontal", a, b });
const inLine = (a: string, b: string) => ({ type: "vertical", a, b });
const meet = (a: string, b: string) => ({ type: "coincident", a, b });

export const RECIPES: Record<SimpleExampleId, Recipe> = {
  phone: {
    variables: { width: 75, height: 90, depth: 80, wall: 5, tilt: "15 deg", gap: 15 },
    calls: [
      // The side: foot, a rest leaning back by `tilt`, and a lip in front with `gap` for the phone in its case.
      sketch(
        "Stand side",
        "plane:right",
        [{ type: "polyline", id: "p", points: [[0, 0], [80, 0], [80, 5], [25.18, 5], [47.6, 88.71], [42.78, 90], [20, 5], [5, 5], [5, 15], [0, 15]] }],
        [
          meet("p.v1", "origin"),
          ...line("horizontal", "p.e1", "p.e3", "p.e7", "p.e9"),
          ...line("vertical", "p.e2", "p.e8", "p.e10"),
          across("p.v1", "p.v2", "depth"),
          up("p.v2", "p.v3", "wall"),
          level("p.v3", "p.v7"),
          { type: "parallel", a: "p.e4", b: "p.e6" },
          { type: "perpendicular", a: "p.e5", b: "p.e6" },
          { type: "length", line: "p.e5", value: "wall" },
          { type: "angle", a: "p.e6", b: "p.e10", value: "tilt" },
          up("p.v1", "p.v6", "height"),
          across("p.v8", "p.v7", "gap"),
          across("p.v10", "p.v9", "wall"),
          up("p.v1", "p.v10", "wall + 10 mm"),
        ],
      ),
      extrude("Phone stand", "Stand side", { end: "symmetric", depth: "width" }),
      sketch("Cable gap", "plane:front", [{ type: "rectangle", id: "g", center: [0, 12], width: 16, height: 14 }], [inLine("origin", "g.center"), up("origin", "g.bottom_left", "wall")]),
      extrude("Room for the cable", "Cable gap", { operation: "remove", depth: "wall + 1 mm", flip: true }),
      { name: "add_chamfer", args: { name: "Soft edges", edges: ["face:Phone stand.start", "face:Phone stand.end"], distance: 1 } },
    ],
    size: [75, 80, 90],
  },
  pen: {
    variables: { width: 80, height: 100, wall: 3 },
    calls: [
      sketch("Holder outline", "plane:top", [{ type: "circle", id: "c", center: [0, 0], diameter: "width" }], [meet("c.center", "origin")]),
      extrude("Pen holder", "Holder outline", { depth: "height" }),
      { name: "add_shell", args: { name: "Holder inside", faces: ["face:Pen holder.end"], thickness: "wall" } },
    ],
    size: [80, 80, 100],
  },
  tag: {
    variables: { width: 60, depth: 25, thickness: 3 },
    calls: [
      sketch(
        "Tag outline",
        "plane:top",
        [{ type: "rounded_rectangle", id: "t", center: [0, 0], width: "width", height: "depth", radius: 8 }, { type: "circle", id: "ring", center: [-22, 0], diameter: 6 }],
        [meet("t.center", "origin"), level("origin", "ring.center"), across("ring.center", "origin", "width / 2 - 8 mm")],
      ),
      extrude("Key ring tag", "Tag outline", { depth: "thickness" }),
      { name: "add_chamfer", args: { name: "Soft edges", edges: ["face:Key ring tag.end"], distance: 0.8 } },
      // In the room right of the ring, and no wider than it when the tag is made shorter.
      { name: "add_emboss", args: { name: "Letters", source: "text", text: "NAME", size: "width / 6", face: "face:Key ring tag.end", plane: "plane:top", x: "width / 12", y: 0, depth: 1 } },
    ],
    size: [60, 25, 4],
  },
  hook: {
    variables: { width: 46, height: 76, wall: 6, reach: 38 },
    calls: [
      sketch("Plate outline", "plane:front", [{ type: "rounded_rectangle", id: "b", center: [0, 38], width: "width", height: "height", radius: 9 }], [inLine("origin", "b.center"), up("origin", "b.center", "height / 2")]),
      extrude("Coat hook", "Plate outline", { depth: "wall" }),
      { name: "add_chamfer", args: { name: "Soft plate", edges: ["face:Coat hook.end"], distance: 1.2 } },
      // The arm, from the side: out from the plate and up to a tip that keeps the coat on. A part of its own until its
      // edges are done: joined first, the ones where it meets the plate would be done with it.
      sketch(
        "Arm side",
        "plane:right",
        [{ type: "polyline", id: "a", points: [[-3, 12], [-38, 12], [-38, 40], [-32, 40], [-32, 18], [-3, 18]] }],
        [
          ...line("horizontal", "a.e1", "a.e3", "a.e5"),
          ...line("vertical", "a.e2", "a.e4", "a.e6"),
          across("a.v1", "origin", "wall / 2"),
          up("origin", "a.v1", 12),
          across("a.v2", "origin", "reach"),
          up("a.v2", "a.v3", 28),
          across("a.v3", "a.v4", "wall"),
          up("a.v1", "a.v6", "wall"),
        ],
      ),
      extrude("Arm", "Arm side", { end: "symmetric", depth: "width * 0.4" }),
      { name: "add_fillet", args: { name: "Bend", edges: ["edge:hook5.side.a_e4|hook5.side.a_e5"], radius: 6 } },
      { name: "add_fillet", args: { name: "Bend outside", edges: ["edge:hook5.side.a_e1|hook5.side.a_e2"], radius: "wall + 6 mm" } },
      { name: "add_chamfer", args: { name: "Soft arm", edges: ["face:Arm.start", "face:Arm.end"], distance: 1.2 } },
      { name: "add_boolean", args: { name: "Join", operation: "union", targets: ["body:Coat hook", "body:Arm"] } },
      sketch(
        "Screw holes",
        "plane:front",
        [{ type: "circle", id: "a", center: [-13, 63], diameter: 4.5 }, { type: "circle", id: "b", center: [13, 63], diameter: 4.5 }],
        [level("a.center", "b.center"), across("a.center", "origin", "width / 2 - 10 mm"), across("origin", "b.center", "width / 2 - 10 mm"), up("origin", "a.center", "height - 13 mm")],
      ),
      extrude("Screws", "Screw holes", { operation: "remove", end: "through_all_both" }),
    ],
    size: [46, 38, 76],
  },
};
