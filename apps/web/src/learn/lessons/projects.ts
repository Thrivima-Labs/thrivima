/**
 * Track "Projects": whole parts, each a level harder than the last, as the
 * certification exams build them: a brief first, key sizes as variables,
 * and a closing "change the design" step whose result is read back from the
 * model. Sheet-metal and CNC projects live in their own tracks.
 *
 * Demos use the same tool arguments as the tool lessons (solid.ts), which
 * e2e/lessons.mjs runs on the server's kernel; steps on real faces and edges
 * mark needsKernel.
 */
import type { Document, Feature } from "../../doc/types";
import { count, feats, mm, param, variableExpr } from "./checks";
import type { DemoCall, DemoContext, Lesson } from "./types";

// ---------------------------------------------------------------- reading the document

const refsOf = (f: Feature | undefined, key: string): string[] => {
  const p = f?.params[key];
  return p?.t === "refs" ? p.v : [];
};
const named = (d: Document, kind: string, name: string) => feats(d, kind).find((f) => f.name === name);
/** The feature a demo made, by name, else the newest of its kind (the learner's own). */
const pick = (d: Document, kind: string, name: string) => named(d, kind, name) ?? feats(d, kind).at(-1);
const idOf = (c: DemoContext, kind: string, name: string) => pick(c.doc, kind, name)?.id ?? name;
const usesVar = (f: Feature | undefined, key: string, v: string) => new RegExp(`\\b${v}\\b`).test(param(f, key) ?? "");
const varMm = (d: Document, v: string) => mm(variableExpr(d, v));

// ---------------------------------------------------------------- demo helpers

const found = (c: DemoContext, i: number, key: "edges" | "faces") => ((c.results[i] as Record<string, { ref: string }[] | undefined> | undefined)?.[key] ?? []).map((x) => x.ref);
const facing = (extrude: string, dir: string): DemoCall => ({
  tool: "find_faces",
  args: (c: DemoContext) => ({ feature: idOf(c, "extrude", extrude), facing: dir, type: "plane", sort: dir, limit: 1 }),
});
const edgesAlong = (extrude: string, axis: "x" | "y" | "z"): DemoCall => ({ tool: "find_edges", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", extrude), along: axis, shape: "line" }) });

const SKETCH_ON_FRONT = [
  { selector: ".tree li", name: "Front", side: "right" as const },
  { selector: "button", name: "Sketch on Front" },
];
const SKETCH_ON_TOP = [
  { selector: ".tree li", name: "Top", side: "right" as const },
  { selector: "button", name: "Sketch on Top" },
];
const VARIABLES = { selector: "[data-dock-button]", name: "Variables", side: "left" as const };
const btn = (name: string) => ({ selector: "button", name });

/** The phone stand's side profile, drawn on Front: base, front lip and a backrest leaning back. */
const STAND_PROFILE = [
  [0, 0],
  [70, 0],
  [70, 14],
  [64, 14],
  [64, 6],
  [30, 6],
  [12, 66],
  [6, 64],
];

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "project-1-phone-stand",
    title: "Project 1: a phone stand",
    summary: "A 3D-printable phone stand from one side profile: variables, a closed outline, extrude, fillets, then a wider version.",
    minutes: 15,
    track: "projects",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part", "variables"],
    tools: ["sketch", "extrude", "fillet"],
    steps: [
      {
        title: "The brief",
        hint: "Read the requirements, then start.",
        body: "A desk stand that holds a phone at about 70° from the desk: a base, a front lip that stops the phone sliding, and a backrest. 70 mm wide to start, but wide enough for a tablet later, so the width is a variable. It will be 3D printed, so no part of it is thinner than 6 mm.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Create the variable width = 70 mm",
        hint: "Open Variables on the right-hand rail, add width with the value 70 mm.",
        body: "Decide which sizes a customer will ask you to change, and make those variables before you model: here the width. Everything that depends on it follows.",
        target: VARIABLES,
        done: (d) => variableExpr(d, "width") !== undefined,
        demo: [{ tool: "set_variable", args: { name: "width", value: "70 mm" } }],
      },
      {
        title: "Sketch the side profile on Front",
        hint: "Sketch on Front: one closed outline with the line tool, a base 70 mm long and 6 mm thick, a 14 mm lip at the front, and a backrest rising to 66 mm.",
        body: "A part that is the same all the way across is one 2D profile, extruded. Draw it as a single closed loop: a gap anywhere and there is no region to extrude.",
        target: SKETCH_ON_FRONT,
        done: (d) => feats(d, "sketch").some((f) => {
          const g = f.params.geometry?.t === "json" ? (f.params.geometry.v as { entities: { type: string }[] }) : null;
          return (g?.entities.filter((e) => e.type === "line").length ?? 0) >= 6;
        }),
        demo: [{ tool: "create_sketch", args: { plane: "plane:front", name: "Side profile", entities: [{ type: "polyline", id: "side", points: STAND_PROFILE, closed: true, fixed: true }] } }],
      },
      {
        title: "Extrude it by width",
        hint: "Click Extrude, pick the profile, and type width in the Depth field.",
        body: "Typing the variable, not 70, is what makes the stand resizable. Check the Depth field shows width = 70 mm.",
        target: btn("Extrude"),
        done: (d) => feats(d, "extrude").some((f) => usesVar(f, "depth", "width")),
        diagnose: (d) => (count(d, "extrude") ? "The extrude's depth is a number: type width instead." : "No extrude yet."),
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: idOf(c, "sketch", "Side profile") }) },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: "width", name: "Stand" } },
        ],
      },
      {
        title: "Round the long edges, 1.5 mm",
        hint: "Click Fillet, pick the edges that run across the stand's width, set 1.5 mm and press Done.",
        body: "Sharp edges on a printed part chip and feel unfinished. A small fillet across the width also removes the stress at the inside corner where the backrest meets the base, the place a stand breaks.",
        target: btn("Fillet"),
        needsKernel: true,
        done: (d) => count(d, "fillet") > 0,
        demo: [edgesAlong("Stand", "y"), { tool: "add_fillet", args: (c: DemoContext) => ({ edges: found(c, 0, "edges"), radius: 1.5, name: "Edge rounds" }) }],
      },
      {
        title: "Change the design: make it 90 mm wide",
        hint: "In Variables, change width to 90 mm. The stand rebuilds wider, fillets and all.",
        body: "This is the test of a good model: one number changed, everything follows, nothing breaks. If a feature fails after a change like this, it was built on something that did not follow the variable.",
        target: VARIABLES,
        done: (d) => varMm(d, "width") === 90,
        diagnose: (d) => `width is ${variableExpr(d, "width") ?? "not set"}: make it 90 mm.`,
        demo: [{ tool: "set_variable", args: { name: "width", value: "90 mm" } }],
      },
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "project-2-wall-bracket",
    title: "Project 2: an L-shaped wall bracket",
    summary: "A shelf bracket: an L profile extruded symmetrically, counterbored screw holes in both legs, sized from a variable.",
    minutes: 20,
    track: "projects",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["project-1-phone-stand", "solid-hole"],
    tools: ["extrude", "hole"],
    steps: [
      {
        title: "The brief",
        hint: "Read the requirements, then start.",
        body: "A bracket that holds a shelf to a wall: two 60 mm legs at right angles, 5 mm thick, 40 mm wide (a variable), and two M5 counterbored screw holes in each leg. The holes must stay centred across the width when the bracket is made wider.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Create the variable depth = 40 mm",
        hint: "Open Variables and add depth with the value 40 mm.",
        target: VARIABLES,
        done: (d) => variableExpr(d, "depth") !== undefined,
        demo: [{ tool: "set_variable", args: { name: "depth", value: "40 mm" } }],
      },
      {
        title: "Sketch the L on Front and extrude it by depth",
        hint: "Sketch on Front: a closed L, each leg 60 mm long and 5 mm thick. Extrude it by depth with End type Symmetric.",
        body: "Symmetric extrudes half each way from the sketch plane, so the Front plane is the bracket's middle: the mirror plane for the ribs comes for free.",
        target: SKETCH_ON_FRONT,
        done: (d) => feats(d, "extrude").some((f) => usesVar(f, "depth", "depth")),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:front", name: "L profile", entities: [{ type: "polyline", id: "l", points: [[0, 0], [60, 0], [60, 5], [5, 5], [5, 60], [0, 60]], closed: true, fixed: true }] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: "depth", end: "symmetric", name: "Bracket" } },
        ],
      },
      {
        title: "Two counterbored M5 holes in the shelf leg",
        hint: "Sketch two points on the top face of the shelf leg, 35 mm from the corner, 10 mm either side of the middle; then Hole: Counterbore, Clearance, M5, Through all.",
        body: "A counterbore sinks the screw head so the shelf sits flat on the bracket. Keep holes at least one diameter from any edge.",
        target: btn("Hole"),
        needsKernel: true,
        done: (d) => feats(d, "hole").length >= 1,
        demo: [
          // Two faces look up: the wall leg's end (z = 60) and the shelf (z = 5); the lower one is the shelf.
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", "Bracket"), facing: "+Z", type: "plane", sort: "-Z", limit: 1 }) },
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Shelf holes", entities: [{ type: "point", id: "a", at: [35, -10] }, { type: "point", id: "b", at: [35, 10] }] } },
          { tool: "add_hole", args: { points: ["${1.points.0.ref}", "${1.points.1.ref}"], style: "counterbore", type: "clearance", size: "M5", end: "through_all", name: "Shelf holes" } },
        ],
      },
      {
        title: "Two more in the wall leg",
        hint: "Sketch two points on the wall leg's outside face, 35 mm up, 10 mm either side of the middle; Hole: Counterbore, Clearance, M5, Through all.",
        body: "The wall leg's screws go in from the side the shelf is on, so their counterbores face the shelf. Check the direction before you press Done: Flip turns a hole round.",
        target: btn("Hole"),
        done: (d) => feats(d, "hole").length >= 2,
        demo: [
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", "Bracket"), facing: "+X", type: "plane", sort: "+X", limit: 2 }) },
          {
            tool: "create_sketch",
            args: (c: DemoContext) => {
              // Two faces look along +X: the shelf's end (x = 60) and the wall leg's inner face (x = 5), in that
              // order. On a +X face the sketch's x is world +Y and its y is world +Z (Frame::from_normal).
              const faces = found(c, 0, "faces");
              return { plane: faces.at(-1) ?? faces[0], name: "Wall holes", entities: [{ type: "point", id: "a", at: [-10, 35] }, { type: "point", id: "b", at: [10, 35] }] };
            },
          },
          { tool: "add_hole", args: { points: ["${1.points.0.ref}", "${1.points.1.ref}"], style: "counterbore", type: "clearance", size: "M5", end: "through_all", name: "Wall holes" } },
        ],
      },
      {
        title: "Change the design: 60 mm deep",
        hint: "In Variables, change depth to 60 mm.",
        body: "The bracket grows symmetrically about Front, and the holes stay 10 mm either side of the middle because they were placed from it. Holes placed from an edge would have moved; think about where each size is measured from.",
        target: VARIABLES,
        done: (d) => varMm(d, "depth") === 60,
        demo: [{ tool: "set_variable", args: { name: "depth", value: "60 mm" } }],
      },
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "project-3-enclosure",
    title: "Project 3: an electronics enclosure",
    summary: "A box for a circuit board: rounded corners, a shell with an open top, mounting holes, and a size that follows the board.",
    minutes: 20,
    track: "projects",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["project-1-phone-stand", "solid-shell", "solid-fillet"],
    tools: ["extrude", "fillet", "shell", "hole"],
    steps: [
      {
        title: "The brief",
        hint: "Read the requirements, then start.",
        body: "An enclosure for a 76 × 46 mm circuit board: 2 mm walls, 2 mm clearance round the board, 30 mm tall, open at the top for a lid, rounded vertical corners, and four mounting holes in the floor. When the board changes, one variable should resize the box.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Variables: board_w = 76 mm and board_h = 46 mm",
        hint: "Open Variables and add board_w = 76 mm and board_h = 46 mm.",
        body: "Size the box from what goes in it. The outside is then board + 2 × clearance + 2 × wall, worked out by the model, never by hand.",
        target: VARIABLES,
        done: (d) => variableExpr(d, "board_w") !== undefined && variableExpr(d, "board_h") !== undefined,
        demo: [
          { tool: "set_variable", args: { name: "board_w", value: "76 mm" } },
          { tool: "set_variable", args: { name: "board_h", value: "46 mm" } },
        ],
      },
      {
        title: "Extrude the box, 30 mm, sized from the board",
        hint: "Sketch a centred rectangle on Top, its width board_w + 8 mm and its height board_h + 8 mm, and extrude it 30 mm.",
        body: "8 mm is 2 mm of clearance and 2 mm of wall on each side. Typing an expression into a sketch dimension keeps that rule in the model.",
        target: SKETCH_ON_TOP,
        done: (d) => count(d, "extrude") > 0,
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Box sketch", entities: [{ type: "rectangle", id: "box", center: [0, 0], width: "board_w + 8 mm", height: "board_h + 8 mm", fixed: true }] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 30, name: "Box" } },
        ],
      },
      {
        title: "Round the vertical corners, R6",
        hint: "Click Fillet, pick the box's four vertical edges, 6 mm, Done.",
        body: "Fillet before you shell: the shell then follows the rounded outside and gives rounded inside corners with an even wall. Fillet after, and you round only the outside, leaving thin walls at the corners.",
        target: btn("Fillet"),
        needsKernel: true,
        done: (d) => count(d, "fillet") > 0,
        demo: [edgesAlong("Box", "z"), { tool: "add_fillet", args: (c: DemoContext) => ({ edges: found(c, 0, "edges"), radius: 6, name: "Corners" }) }],
      },
      {
        title: "Shell it from the top, 2 mm walls",
        hint: "Click Shell, pick the top face to remove, 2 mm, Done.",
        body: "The removed face is the opening for the lid. 2 mm is a good wall for a printed or moulded enclosure; much thinner and it flexes, much thicker and it wastes material and warps.",
        target: btn("Shell"),
        done: (d) => feats(d, "shell").some((f) => refsOf(f, "faces").length > 0),
        demo: [facing("Box", "+Z"), { tool: "add_shell", args: { faces: ["${0.faces.0.ref}"], thickness: 2, name: "Shell" } }],
      },
      {
        title: "Four M3 holes in the floor for the board",
        hint: "Sketch four points on Top, 34 mm and 19 mm from the centre each way, then Hole: Clearance, M3, Through all.",
        body: "Board mounting holes sit a little inside its corners; take their positions from the board's drawing. From Top, the holes go up through the 2 mm floor.",
        target: btn("Hole"),
        done: (d) => count(d, "hole") > 0,
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Board holes", entities: [34, -34].flatMap((x) => [19, -19].map((y) => ({ type: "point", id: `h${x > 0 ? "r" : "l"}${y > 0 ? "t" : "b"}`, at: [x, y] }))) } },
          { tool: "add_hole", args: { points: ["${0.points.0.ref}", "${0.points.1.ref}", "${0.points.2.ref}", "${0.points.3.ref}"], type: "clearance", size: "M3", end: "through_all", name: "Board holes" } },
        ],
      },
      {
        title: "Change the design: a bigger board, 90 × 60 mm",
        hint: "In Variables, change board_w to 90 mm and board_h to 60 mm. The box, its corners and its shell follow.",
        body: "The box grows; the holes do not, because they were placed with fixed numbers. On a real job you would make their positions follow the board too: a variable per hole spacing, or points dimensioned from the box's sides. Spotting what did not follow is part of the test.",
        target: VARIABLES,
        done: (d) => varMm(d, "board_w") === 90 && varMm(d, "board_h") === 60,
        diagnose: (d) => `board_w is ${variableExpr(d, "board_w") ?? "unset"} and board_h ${variableExpr(d, "board_h") ?? "unset"}: make them 90 mm and 60 mm.`,
        demo: [
          { tool: "set_variable", args: { name: "board_w", value: "90 mm" } },
          { tool: "set_variable", args: { name: "board_h", value: "60 mm" } },
        ],
      },
    ],
  },
];
