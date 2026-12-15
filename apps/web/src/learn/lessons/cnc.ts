/**
 * Track "Design for CNC": checking a part for milling, fixing what a mill
 * cannot make (sharp inside corners, deep narrow pockets, deep holes), then
 * CAM from setup to G-code, and a project that takes one part all the way.
 *
 * Checks read the document: the part's declared process (its `made_by`),
 * features and their parameters, and the Manufacture tab's setups and
 * operations. Toolpaths, simulation and G-code leave no trace in the
 * document, so those steps are read steps with a demo (types.ts): Show me
 * runs them, and the step only moves on when they worked.
 *
 * Everything from the first real face on needs the server's kernel (DFM and
 * CAM read the exact model), so lessons mark needsKernel there and are
 * verified end to end by e2e/lessons.mjs.
 */
import type { Document, Feature } from "../../doc/types";
import type { CoachTarget } from "../coach";
import { count, feats, last, mm, param } from "./checks";
import type { DemoCall, DemoContext, Lesson, LessonStep } from "./types";

// ---------------------------------------------------------------- reading the document

type Collections = Record<string, Record<string, Record<string, unknown> | undefined> | undefined>;
const collectionsOf = (kind: unknown): Collections => ((kind as { collections?: Collections } | undefined)?.collections ?? {}) as Collections;

/** The process each part of the Component declares (`parts[<body>].made_by`). */
function madeBy(d: Document): string[] {
  const ps = Object.values(d.tabs).find((t) => t.kind.type === "part_studio");
  const parts = collectionsOf(ps?.kind).parts ?? {};
  return Object.values(parts).map((p) => String((p as { made_by?: unknown } | undefined)?.made_by ?? ""));
}
const declaredCnc = (d: Document) => madeBy(d).includes("cnc_milling");

/** The Manufacture (CAM) tab's setups and operations. */
function cam(d: Document): { setups: Record<string, unknown>[]; ops: { kind?: string; name?: string }[] } {
  const t = Object.values(d.tabs).find((x) => x.kind.type === "cam");
  const c = collectionsOf(t?.kind);
  return { setups: Object.values(c.setups ?? {}) as Record<string, unknown>[], ops: Object.values(c.operations ?? {}) as { kind?: string }[] };
}
const hasSetup = (d: Document) => cam(d).setups.length > 0;
const hasOp = (d: Document, kind: string) => cam(d).ops.some((o) => o.kind === kind);

const opOf = (f: Feature) => (f.params.operation?.t === "choice" ? String(f.params.operation.v) : "new");
const named = (d: Document, kind: string, name: string) => feats(d, kind).find((f) => f.name === name);
const cutNamed = (d: Document, name: string) => feats(d, "extrude").find((f) => f.name === name && opOf(f) === "remove");
const featureId = (c: DemoContext, kind: string, name: string) => named(c.doc, kind, name)?.id ?? name;
/** The slot's distance from the sketch's X axis, as its stored dimension says (the largest point-to-line distance). */
function slotOffset(d: Document): number | null {
  const f = named(d, "sketch", "Slot sketch");
  const cons = f?.params.geometry?.t === "json" ? (f.params.geometry.v as { constraints: { type: string; d?: number }[] }).constraints : [];
  const ds = cons.filter((c) => c.type === "point_line_distance" && typeof c.d === "number").map((c) => c.d!);
  return ds.length ? Math.max(...ds) : null;
}

// ---------------------------------------------------------------- targets

const SKETCH_ON_TOP: CoachTarget[] = [
  { selector: ".tree li", name: "Top", side: "right" },
  { selector: "button", name: "Sketch on Top" },
];
const DFM_PANEL: CoachTarget = { selector: '[data-dock-panel="dfm"]' };
const DFM_BUTTON: CoachTarget[] = [DFM_PANEL, { selector: "[data-dock-button]", name: /Design checks|Manufacturability|DFM/i, side: "left" }];
const TAB_PLUS: CoachTarget = { selector: "button", name: /Add (a )?tab|New tab/i };

// ---------------------------------------------------------------- building blocks

/** A 100 × 60 × 20 mm block on the Top plane: the stock-like part every lesson starts from. */
const BLOCK: DemoCall[] = [
  { tool: "create_sketch", args: { plane: "plane:top", name: "Block sketch", entities: [{ type: "rectangle", id: "block", center: [0, 0], width: 100, height: 60, fixed: true }] } },
  { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 20, name: "Block" } },
];
const blockStep = (title = "Make a 100 × 60 × 20 mm block"): LessonStep => ({
  title,
  hint: "Sketch a 100 × 60 mm rectangle on the Top plane and extrude it 20 mm.",
  body: "Machined parts start as a block of stock, and the simplest designs look like one: flat faces, straight walls, features cut from above.",
  target: SKETCH_ON_TOP,
  done: (d) => !!named(d, "extrude", "Block") || feats(d, "extrude").some((f) => opOf(f) === "new"),
  demo: BLOCK,
});

/** The block's top face, found on the real model. */
const TOP_FACE: DemoCall = {
  tool: "find_faces",
  args: (c: DemoContext) => ({ feature: featureId(c, "extrude", "Block"), facing: "+Z", type: "plane", sort: "+Z", limit: 1 }),
};

/** A pocket cut down from the top face: a rectangle of w × h (sharp corners), `depth` deep. */
const pocket = (name: string, w: number, h: number, depth: number, at: [number, number] = [0, 0]): DemoCall[] => [
  TOP_FACE,
  { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: `${name} sketch`, entities: [{ type: "rectangle", id: "p", center: at, width: w, height: h, fixed: true }] } },
  { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "remove", depth, name } },
];

/** The pocket's vertical inside edges: where a cutter leaves its radius. */
const pocketCorners = (name: string): DemoCall => ({ tool: "find_edges", args: (c: DemoContext) => ({ feature: featureId(c, "extrude", name), along: "z", shape: "line" }) });
const edgesOf = (r: unknown) => ((r as { edges?: { ref: string }[] } | undefined)?.edges ?? []).map((e) => e.ref);

const declareCnc: DemoCall[] = [
  { tool: "list_bodies", args: {} },
  { tool: "set_dfm_profile", args: (c: DemoContext) => ({ processes: { [String((c.results[0] as { parts?: { id: string }[] }).parts?.[0]?.id ?? "")]: "cnc_milling" } }) },
];
const declareStep: LessonStep = {
  title: "Say it will be CNC milled",
  hint: "Open Design checks on the right-hand rail and set the part's process to CNC milling.",
  body: "Every process has its own rules: what is fine for a 3D print is impossible on a mill. Declaring the process also shows it in the BOM and turns on the release check.",
  target: DFM_BUTTON,
  done: declaredCnc,
  diagnose: () => "The part's process isn't CNC milling yet: choose it in Design checks.",
  demo: declareCnc,
};
const runChecks = (title: string, body: string): LessonStep => ({
  title,
  hint: "In Design checks, press Check. Click an issue to see it on the model.",
  body,
  kind: "read",
  target: DFM_BUTTON,
  done: () => false,
  demo: [{ command: "panel.dfm" }, { tool: "run_dfm", args: {} }],
});

// ---------------------------------------------------------------- CAM

/** Name the part: a setup left to find it stored an empty part, which toolpath generation then refuses. */
const SETUP: DemoCall[] = [
  { tool: "list_bodies", args: {} },
  {
    tool: "create_setup",
    args: (c: DemoContext) => ({
      name: "Top",
      part_tab: c.tab,
      part: String((c.results[0] as { parts?: { id: string }[] } | undefined)?.parts?.[0]?.id ?? ""),
      material: "aluminium-6061",
      origin: "stock_top_center",
      stock_side: 3,
      stock_top: 1,
    }),
  },
];
const setupStep: LessonStep = {
  title: "Create a Manufacture tab and a setup",
  hint: "Add a Manufacture tab (+ beside the tabs), then New setup: the part, aluminium 6061, origin at the stock's top centre, 3 mm of stock around it and 1 mm on top.",
  body: "A setup is one clamping of the part: which way the tool comes from, the stock it starts as, the material (which sets speeds and feeds) and where zero is. The machinist needs to find that zero, so the top centre of the stock is a common choice.",
  target: TAB_PLUS,
  done: hasSetup,
  diagnose: (d) => (Object.values(d.tabs).some((t) => t.kind.type === "cam") ? "The Manufacture tab has no setup yet." : "There is no Manufacture tab yet."),
  demo: SETUP,
};
const op = (kind: string, tool: string, name: string, extra: Record<string, unknown> = {}): DemoCall => ({ tool: "add_cam_operation", args: { setup: "Top", kind, tool, name, ...extra } });
const opStep = (kind: string, title: string, hint: string, body: string, call: DemoCall): LessonStep => ({
  title,
  hint,
  body,
  done: (d) => hasOp(d, kind),
  diagnose: (d) => (hasSetup(d) ? `There is no ${title.toLowerCase().replace(/^add (a |an )?/, "")} operation yet.` : "Create the setup first."),
  demo: [call],
});
/**
 * Toolpaths, simulation and posting run in the Manufacture tab, as a learner does them: the Part
 * Studio's Assistant tools rebuild the part without its mesh, which toolpaths need, so the
 * generate_toolpaths / simulate / post_gcode tools cannot machine it from here (reported as an
 * Assistant bug). The commands wait for the tab to open and for earlier results.
 */
const MANUFACTURE_TAB: CoachTarget = { selector: ".tab[data-tab-id]", name: /^Manufacture/, side: "right" };
const inManufacture = (command: string): DemoCall[] => [{ click: MANUFACTURE_TAB }, { command }];
const generateStep: LessonStep = {
  title: "Generate the toolpaths and read the cycle time",
  hint: "Open the Manufacture tab and press Regenerate toolpaths. Each operation shows its moves, cutting length and time; the setup shows the whole program's time.",
  body: "The cycle time is the best quick guide to what a part will cost on the machine. Change a radius, a depth or a tool and generate again to compare. Warnings here (a gouge, a holder collision, a stepdown too deep for the tool) need fixing before anything is cut.",
  kind: "read",
  target: MANUFACTURE_TAB,
  done: () => false,
  demo: inManufacture("cam.generate"),
};
const simulateStep: LessonStep = {
  title: "Simulate the cut",
  hint: "In the Manufacture tab, press Simulate: the stock is cut away move by move. Read the report: collisions, gouges, and material left on the part.",
  body: "Simulation catches what a list of moves hides: a rapid move through material, a holder hitting a wall, a corner the tool could not reach. Material left over usually means a tool too big for a corner or a pocket.",
  kind: "read",
  target: MANUFACTURE_TAB,
  done: () => false,
  demo: inManufacture("cam.simulate"),
};
const postStep: LessonStep = {
  title: "Post the G-code",
  hint: "In the Manufacture tab, press Post process, choose your machine's post-processor (GRBL, LinuxCNC, Fanuc or Haas) and download the program.",
  body: "A post-processor turns toolpaths into the G-code dialect one machine controller understands: canned drilling cycles, tool changes, the work offset (G54). Always check the first part slowly, with the feed override turned down.",
  kind: "read",
  target: MANUFACTURE_TAB,
  done: () => false,
  demo: inManufacture("cam.post"),
};

// ---------------------------------------------------------------- lessons

const KERNEL = { needsKernel: true } as const;

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "cnc-checks",
    title: "Check a part for CNC milling",
    summary: "Declare a part as CNC milled, run the design checks and read what a mill can and cannot make.",
    minutes: 6,
    track: "cnc",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    tools: ["extrude"],
    steps: [
      blockStep(),
      {
        ...KERNEL,
        title: "Cut a pocket with sharp corners",
        hint: "Sketch a 40 × 24 mm rectangle on the block's top face and extrude it 12 mm with Remove.",
        body: "A rectangle drawn in a sketch has sharp corners. On screen it looks fine; a mill cannot make it, because its round cutter leaves its own radius in every inside corner.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => feats(d, "extrude").some((f) => opOf(f) === "remove"),
        demo: pocket("Pocket", 40, 24, 12),
      },
      declareStep,
      runChecks(
        "Run the checks and read the results",
        "The pocket's four corners fail: their radius is smaller than the cutter's. Each issue names the rule, the measured value, the limit and where the rule comes from. Errors are what cannot be made; warnings are what will cost more.",
      ),
      {
        title: "What the checks look at",
        hint: "Scroll through the list of checks: corners, cavity depth, wall thickness, hole depth, tapped holes, and area the tool cannot reach.",
        body: "The checks read the exact model, not the mesh: inside corner radius against the smallest cutter (6 mm unless your CAM tool library has a smaller one) and against a third of the pocket's depth, depth against the tool, walls (0.8 mm in metal, 1.5 mm in plastic), holes up to 4 times their diameter deep, and faces the tool cannot see from the setup directions.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "cnc-corners",
    title: "Fix sharp inside corners",
    summary: "Give a pocket the corner radius a cutter can make, sized against the tool and the depth.",
    minutes: 7,
    track: "cnc",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["cnc-checks"],
    tools: ["fillet", "extrude"],
    steps: [
      blockStep(),
      {
        ...KERNEL,
        title: "Cut a 12 mm deep pocket",
        hint: "Sketch a 40 × 24 mm rectangle on the top face and extrude it 12 mm with Remove.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => feats(d, "extrude").some((f) => opOf(f) === "remove"),
        demo: pocket("Pocket", 40, 24, 12),
      },
      declareStep,
      {
        title: "Size the radius",
        hint: "Work out the smallest good radius: at least the cutter's radius plus about 1 mm, and at least a third of the pocket's depth.",
        body: "With a 6 mm cutter (radius 3 mm), 3 + 1 = 4 mm. A third of 12 mm deep is 4 mm. So R4 or more. A bigger radius lets the shop use a bigger, stiffer tool and cut faster; R5 here is a good choice.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Fillet the pocket's corners, R5",
        hint: "Press Fillet, pick the pocket's four vertical inside edges, set the radius to 5 mm and press Done.",
        body: "Fillet the vertical edges only. The edge between the walls and the floor can stay sharp: a flat end mill leaves it that way.",
        target: { selector: "button", name: "Fillet" },
        done: (d) => feats(d, "fillet").some((f) => (mm(param(f, "radius")) ?? 0) >= 4),
        diagnose: (d) => {
          const f = last(d, "fillet");
          if (!f) return "There is no fillet on the pocket's corners yet.";
          const r = mm(param(f, "radius"));
          return r != null && r < 4 ? `The radius is ${r} mm: a 6 mm cutter and a 12 mm deep pocket want at least 4 mm.` : null;
        },
        demo: [pocketCorners("Pocket"), { tool: "add_fillet", args: (c: DemoContext) => ({ edges: edgesOf(c.results[0]), radius: 5, name: "Pocket corners" }) }],
      },
      runChecks("Check again", "The corner errors are gone: R5 is above the cutter's radius and a third of the depth. If a square part must sit fully into this pocket, add dog-bones instead: see the guide on inside corners."),
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "cnc-depth",
    title: "Deep pockets and thin walls",
    summary: "See why a deep, narrow pocket and the thin wall beside it are trouble, and fix both.",
    minutes: 7,
    track: "cnc",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["cnc-corners"],
    tools: ["extrude"],
    steps: [
      blockStep(),
      {
        ...KERNEL,
        title: "Cut a narrow slot 18 mm deep, close to the edge",
        hint: "Sketch an 8 × 40 mm rectangle on the top face, its long side 1 mm from the block's front edge (centre at y = -20.5), and cut it 18 mm deep.",
        body: "An 8 mm slot 18 mm deep needs a tool under 8 mm reaching more than twice its width, and leaves a 1 mm wall to the outside: the tool will deflect, the wall will chatter.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => !!cutNamed(d, "Slot"),
        // The slot's distance from the centre line is a named dimension ("offset"), so moving it later
        // is a dimension change: the slot's region follows its outline and the cut keeps it.
        demo: [
          TOP_FACE,
          {
            tool: "create_sketch",
            args: {
              plane: "${0.faces.0.ref}",
              name: "Slot sketch",
              entities: [{ type: "rectangle", id: "p", center: [0, -20.5], width: 40, height: 8 }],
              constraints: [
                { type: "point_line_distance", point: "p.bottom_left", line: "x_axis", value: 24.5, name: "offset" },
                { type: "point_line_distance", point: "p.bottom_left", line: "y_axis", value: 20 },
              ],
            },
          },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "remove", depth: 18, name: "Slot" } },
        ],
      },
      declareStep,
      runChecks("Run the checks", "The slot is deep for its width, its corners are tighter than the cutter, and the wall to the outside is thin. Each one costs time or fails outright."),
      {
        title: "Make the slot shallower: 8 mm",
        hint: "Edit the Slot extrude and set its depth to 8 mm.",
        body: "Keep pockets no deeper than about 4 times their width, and a standard end mill cuts 3 to 4 times its diameter deep. Ask what the depth is for: often a shallower pocket does the same job.",
        target: { selector: ".tree li", name: /Slot/, side: "right" },
        done: (d) => (mm(param(cutNamed(d, "Slot"), "depth")) ?? 99) <= 8,
        diagnose: (d) => `The slot is ${mm(param(cutNamed(d, "Slot"), "depth")) ?? "?"} mm deep: make it 8 mm or less.`,
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: featureId(c, "extrude", "Slot"), params: { depth: 8 } }) }],
      },
      {
        title: "Thicken the wall: move the slot in",
        hint: "Edit Slot sketch and change the slot's offset dimension from 24.5 mm to 21.5 mm: its edge moves to 4 mm from the front of the block.",
        body: "Walls at least 0.8 mm in metal and 1.5 mm in plastic, more when they are tall. Here 4 mm makes the wall stiff enough to cut cleanly. Because the position is a dimension, the cut follows the sketch: no feature has to be redone.",
        target: { selector: ".tree li", name: /Slot sketch/, side: "right" },
        done: (d) => slotOffset(d) != null && slotOffset(d)! <= 21.6,
        diagnose: (d) => (slotOffset(d) == null ? "Slot sketch has no offset dimension to change." : `The slot's edge is ${slotOffset(d)} mm from the centre line: make it 21.5 mm.`),
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: featureId(c, "sketch", "Slot sketch"), set_dimensions: [{ name: "offset", value: 21.5 }] }) }],
      },
    ],
  },
  // ---------------------------------------------------------------- 4
  {
    id: "cnc-cam-setup",
    title: "CAM: setup, facing and contour",
    summary: "Make a Manufacture tab, set up the stock and zero, face the top and cut the outline.",
    minutes: 8,
    track: "cnc",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["cnc-checks"],
    tools: ["cam"],
    steps: [
      blockStep("Make the part: a 100 × 60 × 20 mm block"),
      { ...setupStep, ...KERNEL },
      opStep(
        "facing",
        "Add a facing operation",
        "In the setup, add Facing with the 25 mm face mill.",
        "Facing takes the top of the stock down flat to the top of the part: every other depth is measured from it. Use the biggest flat tool that fits: a face mill covers the top in a few wide passes.",
        op("facing", "std-face-25", "Face top"),
      ),
      opStep(
        "contour",
        "Add a 2D contour round the outside",
        "Add 2D contour with the 6 mm flat end mill, outside the part, with 2 finishing passes.",
        "A contour follows the part's outline to cut it free of the stock. Roughing passes leave a little stock; finishing passes take it off at full depth for a clean, accurate wall.",
        op("contour", "std-flat-6", "Outside profile", { params: { side: "outside", finish_passes: 2 } }),
      ),
      generateStep,
      simulateStep,
    ],
  },
  // ---------------------------------------------------------------- 5
  {
    id: "cnc-cam-pocket-drill",
    title: "CAM: pockets and drilling",
    summary: "Clear a pocket with adaptive clearing, drill holes with a peck cycle, and break the edges.",
    minutes: 9,
    track: "cnc",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["cnc-cam-setup"],
    tools: ["cam", "hole"],
    steps: [
      blockStep(),
      {
        ...KERNEL,
        title: "Cut a pocket 8 mm deep",
        hint: "Sketch a 40 × 24 mm rectangle on the top face and extrude it 8 mm with Remove.",
        body: "A pocket designed for a mill from the start: depth well under 4 times its width.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => feats(d, "extrude").some((f) => opOf(f) === "remove"),
        demo: pocket("Pocket", 40, 24, 8),
      },
      {
        title: "Radius its corners: R5",
        hint: "Fillet the pocket's four vertical inside edges at 5 mm.",
        body: "Bigger than the 6 mm cutter's radius plus a margin, and more than a third of the depth: a corner the tool can sweep round cleanly.",
        target: { selector: "button", name: "Fillet" },
        done: (d) => count(d, "fillet") > 0,
        demo: [pocketCorners("Pocket"), { tool: "add_fillet", args: (c: DemoContext) => ({ edges: edgesOf(c.results[0]), radius: 5, name: "Pocket corners" }) }],
      },
      {
        title: "Drill four M5 clearance holes",
        hint: "Sketch four points on the top face, 40 mm and 22 mm from the centre each way, and add a Hole: Type Clearance, Size M5 (5.5 mm), Through all.",
        body: "5.5 mm is the standard (ISO 273 medium) clearance hole for an M5 screw, and a standard drill size: the shop drills it in one plunge instead of milling it round. The starter tool library has a 5.5 mm drill for exactly this.",
        target: { selector: "button", name: "Hole" },
        done: (d) => count(d, "hole") > 0,
        demo: [
          TOP_FACE,
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Hole centres", entities: [40, -40].flatMap((x) => [22, -22].map((y) => ({ type: "point", id: `h${x > 0 ? "r" : "l"}${y > 0 ? "t" : "b"}`, at: [x, y] }))), constraints: [] } },
          { tool: "add_hole", args: { points: ["${1.points.0.ref}", "${1.points.1.ref}", "${1.points.2.ref}", "${1.points.3.ref}"], type: "clearance", size: "M5", end: "through_all", name: "M5 clearance" } },
        ],
      },
      { ...setupStep, ...KERNEL },
      opStep(
        "adaptive",
        "Clear the pocket with adaptive clearing",
        "Add 2D adaptive clearing with the 6 mm flat end mill, leaving 0.2 mm of stock on the walls.",
        "Adaptive clearing keeps the tool's engagement constant, so it can cut deep at a high feed without overloading the tool in corners. Leave a little stock for a finishing pass.",
        op("adaptive", "std-flat-6", "Pocket rough", { params: { stock_to_leave: 0.2 } }),
      ),
      opStep(
        "drill",
        "Drill the holes with a peck cycle",
        "Add Drill with the 5.5 mm drill, cycle Peck, 3 mm pecks.",
        "Pecking pulls the drill out every few millimetres to clear chips, which matters in deeper holes and sticky materials like aluminium. The post-processor writes it as a canned cycle (G83) on machines that have one.",
        op("drill", "std-drill-55", "Holes", { params: { cycle: "peck", peck: 3 } }),
      ),
      opStep(
        "chamfer",
        "Break the edges with a chamfer mill",
        "Add 2D chamfer with the 6 mm chamfer mill on the top edges, 0.5 mm.",
        "Shops deburr edges anyway; a programmed 0.5 mm chamfer does it consistently, makes the part safe to handle, and helps screws and mating parts start.",
        op("chamfer", "std-chamfer-6", "Edge break"),
      ),
      generateStep,
      simulateStep,
    ],
  },
  // ---------------------------------------------------------------- 6
  {
    id: "cnc-cam-post",
    title: "CAM: simulate and post G-code",
    summary: "Program a plate, check the cut in simulation, and post G-code for your machine.",
    minutes: 7,
    track: "cnc",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["cnc-cam-setup"],
    tools: ["cam"],
    steps: [
      blockStep(),
      { ...setupStep, ...KERNEL },
      opStep("facing", "Add a facing operation", "Add Facing with the 25 mm face mill.", "Every program starts by making the top of the stock flat and known.", op("facing", "std-face-25", "Face top")),
      opStep(
        "contour",
        "Add a 2D contour with tabs",
        "Add 2D contour with the 6 mm flat end mill, outside, with 4 tabs 6 mm wide and 2 mm high.",
        "Tabs hold the part to the stock as the last pass cuts it free, so it can't spin into the cutter. You cut or file them off after.",
        op("contour", "std-flat-6", "Outside profile", { params: { side: "outside", tabs: { count: 4, width: 6, height: 2 } } }),
      ),
      generateStep,
      simulateStep,
      postStep,
    ],
  },
  // ---------------------------------------------------------------- 7 (project)
  {
    id: "cnc-project-fixture",
    title: "Project: a machined fixture plate, model to G-code",
    summary: "Design a fixture plate a mill can make, check it, program it and post G-code: the whole job.",
    minutes: 20,
    track: "cnc",
    level: 5,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["cnc-corners", "cnc-cam-pocket-drill"],
    tools: ["extrude", "fillet", "hole", "cam"],
    steps: [
      {
        title: "The brief",
        hint: "Read the requirements, then start.",
        body: "A 120 × 80 × 15 mm aluminium 6061 fixture plate: a 60 × 40 mm locating pocket 6 mm deep for a part to sit in, four M5 clearance holes to bolt it down, everything machinable in one setup from the top.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Make the plate: 120 × 80 × 15 mm",
        hint: "Sketch a 120 × 80 mm rectangle on Top and extrude it 15 mm.",
        target: SKETCH_ON_TOP,
        done: (d) => !!named(d, "extrude", "Block"),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 120, height: 80, fixed: true }] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 15, name: "Block" } },
        ],
      },
      {
        ...KERNEL,
        title: "Cut the locating pocket, 6 mm deep",
        hint: "Sketch a 60 × 40 mm rectangle on the top face and cut it 6 mm deep.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => !!cutNamed(d, "Locating pocket"),
        demo: pocket("Locating pocket", 60, 40, 6),
      },
      {
        title: "Radius its corners: R4",
        hint: "Fillet the pocket's four vertical inside edges at 4 mm.",
        body: "6 mm deep with a 6 mm cutter: R4 is the cutter's radius plus 1 mm, and more than a third of the depth. The part that sits in the pocket needs its own corners chamfered or radiused to fit, or use dog-bones.",
        target: { selector: "button", name: "Fillet" },
        done: (d) => feats(d, "fillet").some((f) => (mm(param(f, "radius")) ?? 0) >= 4),
        demo: [pocketCorners("Locating pocket"), { tool: "add_fillet", args: (c: DemoContext) => ({ edges: edgesOf(c.results[0]), radius: 4, name: "Pocket corners" }) }],
      },
      {
        title: "Add four M5 clearance holes",
        hint: "Sketch four points 50 mm and 30 mm from the centre each way on the top face, and add Holes: Type Clearance, Size M5, Through all.",
        target: { selector: "button", name: "Hole" },
        done: (d) => count(d, "hole") > 0,
        demo: [
          TOP_FACE,
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Hole centres", entities: [50, -50].flatMap((x) => [30, -30].map((y) => ({ type: "point", id: `h${x > 0 ? "r" : "l"}${y > 0 ? "t" : "b"}`, at: [x, y] }))), constraints: [] } },
          { tool: "add_hole", args: { points: ["${1.points.0.ref}", "${1.points.1.ref}", "${1.points.2.ref}", "${1.points.3.ref}"], type: "clearance", size: "M5", end: "through_all", name: "M5 clearance" } },
        ],
      },
      declareStep,
      runChecks("Check it can be milled", "Corners, depth, walls and holes are all within the rules: the plate is ready to program. If anything fails, fix it before CAM: changing the model later means regenerating every toolpath."),
      setupStep,
      opStep("facing", "Face the top", "Add Facing with the 25 mm face mill.", "Flat, known top first.", op("facing", "std-face-25", "Face top")),
      opStep("adaptive", "Clear the pocket", "Add 2D adaptive clearing with the 6 mm flat end mill.", "Constant engagement, full depth, high feed.", op("adaptive", "std-flat-6", "Pocket")),
      opStep("drill", "Drill the holes", "Add Drill with the 5.5 mm drill, peck cycle.", "Drill size equals hole size (5.5 mm): one plunge each.", op("drill", "std-drill-55", "Holes", { params: { cycle: "peck", peck: 3 } })),
      opStep("contour", "Cut the outline with tabs", "Add 2D contour, 6 mm flat end mill, outside, 4 tabs.", "Last, so the part stays held while everything else is cut.", op("contour", "std-flat-6", "Outside profile", { params: { side: "outside", tabs: { count: 4, width: 6, height: 2 } } })),
      generateStep,
      simulateStep,
      postStep,
    ],
  },
];
