/**
 * The guest tour's model: a desk organizer, built as a real feature tree
 * (sketches, extrudes, a fillet, a shell) with the same validated tools the
 * Assistant uses (ai-core's engine through ai/agent/toolset.ts), so each step
 * leaves features a guest can open, edit and roll back. Width, depth and
 * height are Component variables: "make it 20 centimetres wide" (Talk, or
 * the variables table) rebuilds every feature that uses them.
 *
 * Shape after "TF012" (a desk organizer: pen slots behind, a low tray in
 * front, sides that sweep up between them), redrawn here as a new model.
 * The origin is the centre of the base; the front faces -Y.
 */
import type { ToolResult } from "@graphicad/ai-core";

/** A tool call; `args` may read the results of the calls before it in the same step. */
export interface BuildCall {
  name: string;
  args: Record<string, unknown> | ((before: ToolResult[]) => Record<string, unknown>);
}

/** The variables the tour starts with (mm). */
export const SIZE = { width: 170, depth: 130, height: 80 } as const;

const regionsOf = (r: ToolResult | undefined): string[] =>
  ((r as { regions?: { ref: string }[] } | undefined)?.regions ?? []).map((x) => x.ref);

const r2 = (n: number) => Math.round(n * 100) / 100;
/** A cubic Bézier through its ends, sampled for a spline through points. */
function bezier(p0: [number, number], p1: [number, number], p2: [number, number], p3: [number, number], n: number): [number, number][] {
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, u = 1 - t;
    const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return [r2(a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0]), r2(a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1])];
  });
}

/**
 * The side wall's sweep (Right plane: x = world Y, y = Z): up from the
 * 20 mm tray at the front to just over the 80 mm top behind the pen slots,
 * steep at first and level at the end.
 */
const SIDE_CURVE = bezier([-38, 20], [-29, 65], [-13.2, 81], [-1.5, 81], 5);
/** The shelf's S-step on the front (Front plane: x = world X, y = Z), from the 20 mm tray up to 40 mm. */
const STEP_CURVE: [number, number][] = [[-15, 20], [-10, 23.13], [-5, 30], [0, 36.88], [5, 40]];

/** What each build step of the tour does, in order. */
export const BUILD: Record<"block" | "profile" | "shelf" | "round" | "shell" | "dividers", BuildCall[]> = {
  // A rectangle the size of the variables, extruded to the height.
  block: [
    {
      name: "create_sketch",
      args: { plane: "plane:top", name: "Footprint", entities: [{ type: "rectangle", id: "base", center: [0, 0], width: "width", height: "depth", fixed: true }] },
    },
    { name: "add_extrude", args: (b) => ({ name: "Block", profiles: regionsOf(b[0]).slice(0, 1), operation: "new", end: "blind", depth: "height" }) },
  ],
  // The sides sweep down to the front tray: a spline profile cut right across.
  profile: [
    {
      name: "create_sketch",
      args: {
        plane: "plane:right",
        name: "Side profile",
        entities: [
          { type: "spline", id: "sweep", points: SIDE_CURVE, fixed: true },
          { type: "polyline", id: "cap", closed: false, points: [SIDE_CURVE.at(-1), [-1.5, 95], [-90, 95], [-90, 20], SIDE_CURVE[0]] },
        ],
        constraints: [
          { type: "coincident", a: "cap.v1", b: "sweep.end" },
          { type: "coincident", a: "cap.v5", b: "sweep.start" },
          { type: "fix", point: "cap.v3" },
          { type: "vertical", line: "cap.e1" },
          { type: "horizontal", line: "cap.e2" },
          { type: "vertical", line: "cap.e3" },
          { type: "horizontal", line: "cap.e4" },
        ],
      },
    },
    { name: "add_extrude", args: (b) => ({ name: "Side sweep", profiles: regionsOf(b[0]), operation: "remove", end: "symmetric", depth: "width + 20 mm" }) },
  ],
  // The right of the tray rises to a 40 mm shelf through an S-curve; its right edge follows the width.
  shelf: [
    {
      name: "create_sketch",
      args: {
        plane: "plane:front",
        name: "Shelf profile",
        entities: [
          { type: "spline", id: "step", points: STEP_CURVE, fixed: true },
          { type: "polyline", id: "edge", closed: false, points: [STEP_CURVE.at(-1), [SIZE.width / 2, 40], [SIZE.width / 2, 0], [-15, 0], STEP_CURVE[0]] },
        ],
        constraints: [
          { type: "coincident", a: "edge.v1", b: "step.end" },
          { type: "coincident", a: "edge.v5", b: "step.start" },
          { type: "fix", point: "edge.v4" },
          { type: "horizontal", line: "edge.e1" },
          { type: "vertical", line: "edge.e2" },
          { type: "horizontal", line: "edge.e3" },
          { type: "vertical", line: "edge.e4" },
          { type: "horizontal_distance", a: "origin", b: "edge.v2", value: "width / 2" },
        ],
      },
    },
    { name: "add_extrude", args: (b) => ({ name: "Shelf", profiles: regionsOf(b[0]), operation: "add", end: "symmetric", depth: "depth" }) },
  ],
  // The four upright corners, 25 mm round.
  round: [
    { name: "find_edges", args: { along: "z" } },
    {
      name: "add_fillet",
      args: (b) => ({
        name: "Round corners",
        edges: ((b[0] as { edges?: { ref: string; length_mm?: number }[] }).edges ?? []).filter((e) => (e.length_mm ?? 99) > 10).map((e) => e.ref),
        radius: "25 mm",
        skip_failing: true,
      }),
    },
  ],
  // Hollow: every face looking up is opened, the rest become 3 mm walls and floor.
  shell: [
    { name: "find_faces", args: { facing: "+Z", tolerance_deg: 80, limit: 60 } },
    { name: "add_shell", args: (b) => ({ name: "Shell", faces: ((b[0] as { faces?: { ref: string }[] }).faces ?? []).map((f) => f.ref), thickness: "3 mm" }) },
  ],
  // Three pen slots behind a cross wall, and a divider in the tray.
  dividers: [
    {
      name: "create_sketch",
      args: {
        plane: "plane:top",
        name: "Slot walls",
        entities: [
          { type: "rectangle", id: "wall", center: [0, -1], width: "width - 4 mm", height: 2, fixed: true },
          { type: "rectangle", id: "left", center: [-33, 31], width: 2, height: 63 },
          { type: "rectangle", id: "right", center: [33, 31], width: 2, height: 63 },
        ],
        constraints: [
          { type: "symmetric", a: "left.center", b: "right.center", line: "y_axis" },
          { type: "horizontal_distance", a: "left.center", b: "right.center", value: "0.388 * width" },
          { type: "vertical_distance", a: "origin", b: "left.center", value: 31 },
        ],
      },
    },
    { name: "add_extrude", args: (b) => ({ name: "Pen slots", profiles: regionsOf(b[0]), operation: "add", end: "blind", depth: "height - 5 mm" }) },
    {
      name: "create_sketch",
      args: { plane: "plane:top", name: "Divider line", entities: [{ type: "rectangle", id: "div", center: [1, -32], width: 2, height: 61, fixed: true }] },
    },
    { name: "add_extrude", args: (b) => ({ name: "Tray divider", profiles: regionsOf(b[2]).slice(0, 1), operation: "add", end: "blind", depth: "35 mm" }) },
  ],
};
