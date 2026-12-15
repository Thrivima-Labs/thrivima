/**
 * Track "sculpt" (learn/lessons/types.ts TRACKS): Deform in depth. Face
 * cages (grid, normal and x, y, z moves, falloff and its profiles, border
 * continuity, an unlocked border, symmetry) and body cages (lattices), on
 * parametric bases driven by variables, checked with zebra stripes and the
 * rebuild report, and combined with fillets, shell, boundary surfaces, fill,
 * knit and thicken into hand-held and printable parts.
 *
 * Deform is server-only, so every lesson marks needsKernel from its first
 * Deform (or face query) on. The catalogue's add_deform / edit_feature take
 * the cage's scalar settings, but their schema reads every array-valued Data
 * parameter as a list of [x, y, z] points (ai-core catalog.ts), so a cage's
 * grid, moves, lattice and lattice moves are set with a set_param op on the
 * Deform, exactly as the Deform panel stores them (setCage below).
 */
import type { Feature } from "../../doc/types";
import { count, feats, last, mm, param, partStudio, variableExpr } from "./checks";
import type { DemoCall, DemoContext, Lesson } from "./types";

// ---------------------------------------------------------------- helpers

type Doc = Parameters<typeof feats>[0];
type FaceRow = { ref: string; center_mm?: number[] };
type EdgeRow = { ref: string; faces?: string[]; start_mm?: number[]; end_mm?: number[] };
type Move = { u: number; v: number; dn?: number; xyz?: number[]; face?: number };
type LatticeMove = { i: number; j: number; k: number; xyz: [number, number, number] };

const res = <T>(c: DemoContext, i: number): T => c.results[i] as T;

/** Toolbar groups that fold into More on narrower screens: the button, or More when it is folded away. */
const tool = (name: string | RegExp) => [{ selector: "button", name }, { selector: "button", name: "More" }];
const treeItem = (name: RegExp) => ({ selector: ".tree li", name });
const ANALYSIS = { selector: "[data-dock-button]", name: "Analysis", side: "left" as const };

/** The Deform called `name` (or the newest one). */
const deform = (d: Doc, name?: string): Feature | undefined => (name ? feats(d, "deform").find((f) => f.name === name) : last(d, "deform"));
const jsonOf = <T>(f: Feature | undefined, key: string, fallback: T): T => {
  const p = f?.params[key];
  return p?.t === "json" && p.v != null ? (p.v as T) : fallback;
};
const movesOf = (f: Feature | undefined) => jsonOf<Move[]>(f, "moves", []);
const latticeMovesOf = (f: Feature | undefined) => jsonOf<LatticeMove[]>(f, "lattice_moves", []);
const gridOf = (f: Feature | undefined) => jsonOf<number[]>(f, "grid", [4, 4]);
const refsOf = (f: Feature | undefined, key: string): string[] => {
  const p = f?.params[key];
  return p?.t === "refs" ? p.v : [];
};
const isOn = (f: Feature | undefined, key: string) => param(f, key) === "true";
/** Equal as JSON, whatever the key order (the server stores objects with sorted keys). */
const canon = (v: unknown): unknown => (Array.isArray(v) ? v.map(canon) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, canon(x)])) : v);
const same = (a: unknown, b: unknown) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
const vars = (d: Doc) => partStudio(d)?.variables ?? {};
const varMm = (d: Doc, name: string) => mm(variableExpr(d, name));

/**
 * Set a Deform's cage data (grid, moves, lattice, lattice_moves) as one op, on the Deform called `name`
 * (or the newest one). `data` may read the document, to add to the moves already there.
 */
const setCage = (name: string, data: Record<string, unknown> | ((f: Feature | undefined) => Record<string, unknown>)): DemoCall => ({
  op: (c: DemoContext) => {
    const f = deform(c.doc, name) ?? last(c.doc, "deform");
    const d = typeof data === "function" ? data(f) : data;
    return { op: "batch", ops: Object.entries(d).map(([key, v]) => ({ op: "set_param", tab: c.tab, feature: f?.id ?? "deform", key, value: { t: "json", v } })) } as never;
  },
});

/** The interior points of a u × v block, all moved by dn. */
const block = (u0: number, u1: number, v0: number, v1: number, dn: number): Move[] => {
  const out: Move[] = [];
  for (let v = v0; v <= v1; v++) for (let u = u0; u <= u1; u++) out.push({ u, v, dn });
  return out;
};

/** Selects refs in the view, as a click would (the Analysis panel reads the selected edge). */
const select = (refs: (c: DemoContext) => string[]): DemoCall => ({
  run: async (c: DemoContext) => {
    const { runCommand } = await import("../../ui/commands/registry");
    return runCommand("select.refs", { refs: refs(c) });
  },
});

/** Opens a feature's dialog, as a double-click in the list does (Edit feature runs on the selected feature). */
const openDialog = (name: string): DemoCall[] => [
  select((c) => {
    const f = Object.values(partStudio(c.doc)?.features ?? {}).find((x) => x.name === name);
    return f ? [`feature:${f.id}`] : [];
  }),
  { command: "feature.edit", args: { feature: name } },
];

/** Closes an open feature dialog (Done), if the learner has not already. */
const closeDialog: DemoCall = {
  run: () => {
    const b = document.querySelector<HTMLButtonElement>('.feature-dialog button[aria-label="Done"]');
    b?.click();
    return !!b;
  },
};

/** Zebra stripes on, as a step of its own. */
const zebraOn = (body: string): Lesson["steps"][number] => ({
  title: "Look at it in zebra stripes",
  hint: "Open Analysis on the right-hand rail and choose Zebra stripes (or run Zebra stripes from the command palette). Turn the model so the stripes cross the borders.",
  body,
  target: ANALYSIS,
  done: (_d, ui) => ui.visible({ selector: 'section[aria-label="Zebra stripes"]' }),
  demo: [{ command: "view.zebra" }],
});

// ---------------------------------------------------------------- 1. face cage

const faceCage: Lesson = {
  id: "sculpt-face-cage",
  title: "Push and pull a slab with a face cage",
  summary: "Lay a 6 × 6 cage on a slab, raise a crown, press a dish, lean a point in x, y, z, lift a whole edge with the border unlocked, and read the rebuild report.",
  minutes: 14,
  track: "sculpt",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["free-deform"],
  tools: ["deform", "extrude"],
  steps: [
    {
      title: "A cage is a handful of points",
      kind: "read",
      hint: "Read what a face cage does, then press Next.",
      body: "Deform lays a grid of points on one face and rebuilds the face smoothly through them when you move some. You change a dozen numbers instead of modelling a surface, and the result is still an exact, closed solid whose faces keep their names. This lesson goes past a single swell: a finer cage, several moves, moves in x, y, z and an unlocked border.",
      done: () => false,
    },
    {
      title: "Make a 120 × 80 mm slab",
      hint: "Sketch a 120 × 80 mm rectangle centred on the origin on Top, then Extrude it 15 mm.",
      body: "Sculpt on a plain base. A rectangle's top face is four-sided, which a cage needs; a rectangle with rounded corners drawn in the sketch would give an eight-sided top that cannot take one. Round edges with Fillet after the extrude instead.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Slab outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 120, height: 80, fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 15, name: "Slab" } },
      ],
    },
    {
      title: "Lay a 6 × 6 cage on the top face",
      hint: "Click Deform (Direct edit group), pick the top face, keep Mode Face cage and set Grid to 6 × 6 with the steppers.",
      body: "Six points each way give four rows of movable points inside the border ring: room for two ideas side by side. u runs along the slab's 120 mm length and v across it; points are counted from 0, so the border is u 0 and u 5. A coarser cage makes smoother, broader shapes; a finer one more local ones.",
      target: tool("Deform"),
      needsKernel: true,
      done: (d) => refsOf(deform(d, "Top sculpt"), "faces").length > 0 && same(gridOf(deform(d, "Top sculpt")), [6, 6]),
      diagnose: (d) => (!count(d, "deform") ? "No Deform yet: click Deform and pick the top face." : !same(gridOf(last(d, "deform")), [6, 6]) ? "Set Grid to 6 × 6." : "Pick the top face for the cage."),
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], continuity: "g1", name: "Top sculpt" } },
        setCage("Top sculpt", { grid: [6, 6] }),
      ],
    },
    {
      title: "Raise a crown",
      hint: "Drag the four points in the middle (u 2 and 3, v 2 and 3) up 6 mm, or type 6 in their cells in the panel's table.",
      body: "Each point moves along the face's normal at that point. Four neighbouring points moved together make a broad, even crown; the points between them and the border stay, so the crown slopes down to the edge. Moving them together is what makes it smooth: one point alone would make a small, steep bump.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Top sculpt")).filter((m) => m.dn === 6).length >= 4,
      diagnose: (d) => `${movesOf(deform(d, "Top sculpt")).filter((m) => m.dn === 6).length} of the four middle points are at 6 mm.`,
      demo: [setCage("Top sculpt", { moves: block(2, 3, 2, 3, 6) })],
    },
    {
      title: "Press a dish into one corner",
      hint: "Set the point at u 4, v 1 to −3 mm.",
      body: "Negative moves pull the surface in. A dish beside a crown makes an S-shaped section, the kind of form a thumb or a finger rests in. The two moves blend into each other because the face is rebuilt as one smooth surface through every point.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Top sculpt")).some((m) => (m.dn ?? 0) < 0),
      diagnose: () => "Give the point at u 4, v 1 a negative offset (−3 mm).",
      demo: [setCage("Top sculpt", (f) => ({ moves: [...movesOf(f).filter((m) => !(m.u === 4 && m.v === 1)), { u: 4, v: 1, dn: -3 }] }))],
    },
    {
      title: "Lean the crown with an x, y, z move",
      hint: "Change the crown's two points at u 3 to an x, y, z move of [8, 0, 6] mm: 6 mm up and 8 mm towards +X.",
      body: "A move can also be a world vector instead of a distance along the normal. Moving the crown's points sideways as well as up leans the crown, like a wave about to break. x, y, z moves are also how you push a curved face in one fixed direction, which the normal (different at every point) cannot do.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Top sculpt")).some((m) => Array.isArray(m.xyz)),
      diagnose: () => "Give one of the crown's points an x, y, z move instead of a normal offset.",
      demo: [setCage("Top sculpt", (f) => ({ moves: movesOf(f).map((m) => (m.u === 3 && m.v >= 2 && m.v <= 3 ? { u: m.u, v: m.v, xyz: [8, 0, 6] } : m)) }))],
    },
    {
      title: "Read the rebuild report",
      hint: "Double-click Top sculpt in the feature list and look at the line at the top of its panel.",
      body: "Every rebuild reports how close the exact surface came to the cage: the deviation (keep it under the 0.05 mm refit tolerance) and the worst angle at the border (under 0.5° is green). A warning says what to change, such as a move on a locked border that was ignored. The panel's table holds every offset, and Smooth, Flatten, Mirror and Reset tidy a cage in one click.",
      target: treeItem(/^Top sculpt/),
      done: (_d, ui) => ui.visible({ selector: ".deform-verdict" }),
      demo: openDialog("Top sculpt"),
    },
    {
      title: "Lift a whole edge: unlock the border",
      hint: "Close the panel with Done. Then edit Top sculpt: turn Lock border off, set Falloff to 25 mm, and move the border points u 0, v 2 and u 0, v 3 up 5 mm.",
      body: "With Lock border on, border points never move, so the face stays where it meets its neighbours. Turned off, a border move warps the part around it within the falloff (at least one grid step), and the neighbouring side face stretches with it. Use it to lift an edge or a corner of a form; leave it on for everything else.",
      target: treeItem(/^Top sculpt/),
      done: (d) => !isOn(deform(d, "Top sculpt"), "lock_border") && movesOf(deform(d, "Top sculpt")).some((m) => m.u === 0),
      diagnose: (d) => (isOn(deform(d, "Top sculpt"), "lock_border") ? "Turn Lock border off." : "Move a border point (u 0) up."),
      demo: [
        closeDialog,
        { tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Top sculpt")?.id, params: { lock_border: false, falloff_mm: 25 } }) },
        setCage("Top sculpt", (f) => ({ moves: [...movesOf(f).filter((m) => m.u !== 0), { u: 0, v: 2, dn: 5 }, { u: 0, v: 3, dn: 5 }] })),
      ],
    },
    zebraOn("Stripes show what shading hides. Over the crown and the dish they should bend smoothly with no pinched or wobbly patch; at the lifted edge the side face now leans. A lump would show as stripes that bunch up suddenly."),
    {
      title: "Change the base: a 25 mm slab",
      hint: "Edit Slab and set its depth to 25 mm.",
      body: "The cage is stored as grid indices and millimetres, not as a copy of the surface, so it rides on the new top face: the crown, the dish and the lifted edge all come back on the thicker slab. Sculpt on a parametric base and you can still change the base.",
      target: treeItem(/^Slab$/),
      done: (d) => mm(param(feats(d, "extrude")[0], "depth")) === 25,
      diagnose: (d) => `Slab is ${param(feats(d, "extrude")[0], "depth") ?? "?"} deep: set it to 25 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: feats(c.doc, "extrude")[0]?.id, params: { depth: 25 } }) }],
    },
  ],
};

// ---------------------------------------------------------------- 2. falloff

/** The top face of the slab furthest towards `dir` ("-X" left, "+X" right). */
const topOf = (dir: string): DemoCall => ({ tool: "find_faces", args: { facing: "+Z", type: "plane", sort: dir, limit: 1 } });
const HILL: Move[] = [{ u: 4, v: 4, dn: 10 }];

const falloff: Lesson = {
  id: "sculpt-falloff",
  title: "Falloff and its profiles, side by side",
  summary: "Raise the same point on two test slabs and compare no falloff, a 30 mm cosine falloff, a cubic one and a falloff wide enough to reach the locked border.",
  minutes: 12,
  track: "sculpt",
  level: 3,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-face-cage"],
  tools: ["deform"],
  steps: [
    {
      title: "Two identical test slabs",
      hint: "Sketch two 90 × 90 mm squares on Top, centred at x −55 and x 55, and extrude both 10 mm.",
      body: "Comparing settings is easiest side by side: the same slab, the same move, one setting changed. The two squares make two separate parts in one extrude.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: [
        {
          tool: "create_sketch",
          args: { plane: "plane:top", name: "Test squares", entities: [{ type: "rectangle", id: "a", center: [-55, 0], width: 90, height: 90, fixed: true }, { type: "rectangle", id: "b", center: [55, 0], width: 90, height: 90, fixed: true }] },
        },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}", "${0.regions.1.ref}"], depth: 10, name: "Test slabs" } },
      ],
    },
    {
      title: "One point, no falloff",
      hint: "Deform the left slab's top face: Grid 9 × 9, and move only the centre point (u 4, v 4) up 10 mm. Leave Falloff at 0.",
      body: "On a 9 × 9 cage the points are about 11 mm apart. With no falloff only that one point moves, and the surface passes through it and through all its unmoved neighbours: a narrow, steep peak. Fine cages are for local detail; a lone point on one is a pimple.",
      target: tool("Deform"),
      needsKernel: true,
      done: (d) => same(movesOf(deform(d, "Left hill")), HILL) && same(gridOf(deform(d, "Left hill")), [9, 9]),
      diagnose: (d) => (deform(d, "Left hill") ? "Set Grid to 9 × 9 and move only the centre point (u 4, v 4) up 10 mm." : "Deform the left slab's top face."),
      demo: [topOf("-X"), { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], name: "Left hill" } }, setCage("Left hill", { grid: [9, 9], moves: HILL })],
    },
    {
      title: "Add a 30 mm falloff",
      hint: "Edit Left hill and set Falloff to 30 mm (profile Cosine).",
      body: "Falloff makes the cage points within 30 mm of the moved one follow it, fully at the centre and not at all at 30 mm. The same single move now makes a broad, round hill. One move with a falloff is the quickest way to a large soft shape; several moves without one give the most control.",
      target: treeItem(/^Left hill/),
      done: (d) => mm(param(deform(d, "Left hill"), "falloff_mm")) === 30,
      diagnose: (d) => `Falloff is ${param(deform(d, "Left hill"), "falloff_mm") ?? "0 mm"}: set it to 30 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Left hill")?.id, params: { falloff_mm: 30, falloff_profile: "cosine" } }) }],
    },
    {
      title: "The same hill with the cubic profile",
      hint: "Deform the right slab's top face the same way (Grid 9 × 9, centre point up 10 mm, Falloff 30 mm) but choose Falloff profile Cubic.",
      body: "The profile is how the follow fades between the centre and the radius. Cosine is ½(1 + cos πr), cubic is 1 − 3r² + 2r³ (r is the distance over the radius). Both are flat at both ends and both are at 50 % half way.",
      target: tool("Deform"),
      done: (d) => param(deform(d, "Right hill"), "falloff_profile") === "cubic" && same(movesOf(deform(d, "Right hill")), HILL),
      diagnose: (d) => (deform(d, "Right hill") ? "Set its Falloff profile to Cubic and move the centre point up 10 mm." : "Deform the right slab's top face."),
      demo: [
        topOf("+X"),
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], falloff_mm: 30, falloff_profile: "cubic", name: "Right hill" } },
        setCage("Right hill", { grid: [9, 9], moves: HILL }),
      ],
    },
    {
      title: "Why the two look alike",
      kind: "read",
      hint: "Compare the two hills, then press Next.",
      body: "A quarter of the way out, cosine keeps 85 % of the move and cubic 84 %; three quarters out, 15 % against 16 %. The radius changes a shape far more than the profile does. Pick the radius by eye first, and change the profile only to fine-tune how sharply a shape starts to rise.",
      done: () => false,
    },
    {
      title: "Widen the right hill to 45 mm",
      hint: "Edit Right hill and set Falloff to 45 mm.",
      body: "45 mm reaches the border of the 90 mm slab. Border points are locked, so they do not follow: the hill now rises from the very edge, and the G1 border setting keeps it leaving the edge at the old angle. A falloff that reaches the border is how you crown a whole face, like a pillow.",
      target: treeItem(/^Right hill/),
      done: (d) => mm(param(deform(d, "Right hill"), "falloff_mm")) === 45,
      diagnose: (d) => `Falloff is ${param(deform(d, "Right hill"), "falloff_mm") ?? "0 mm"}: set it to 45 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Right hill")?.id, params: { falloff_mm: 45 } }) }],
    },
    {
      title: "A falloff smaller than the grid does nothing",
      hint: "Edit Left hill and set Falloff to 8 mm.",
      body: "Falloff only moves cage points, and the nearest ones are 11 mm away. With 8 mm none of them is in reach, so the left hill is back to the narrow peak. If a falloff seems to have no effect, compare it with the spacing of the cage.",
      target: treeItem(/^Left hill/),
      done: (d) => mm(param(deform(d, "Left hill"), "falloff_mm")) === 8,
      diagnose: (d) => `Falloff is ${param(deform(d, "Left hill"), "falloff_mm") ?? "0 mm"}: set it to 8 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Left hill")?.id, params: { falloff_mm: 8 } }) }],
    },
    zebraOn("Compare the two slabs in stripes: the narrow peak bunches the stripes into a tight knot, the wide hill bends them in long, even curves. Even spacing of the stripes is what a smooth, pleasant highlight looks like."),
    {
      title: "Change the design: a hill and a hollow",
      hint: "Edit Left hill: Falloff 20 mm, and add a second move at u 2, v 6 of −4 mm.",
      body: "With a falloff, every move spreads; where two spreads overlap, their offsets add. A hill and a hollow 25 mm apart blend into one rolling surface. Keep the moves of one Deform for one idea and use a second Deform for another, so each can be changed or suppressed alone.",
      target: treeItem(/^Left hill/),
      done: (d) => movesOf(deform(d, "Left hill")).length >= 2 && movesOf(deform(d, "Left hill")).some((m) => (m.dn ?? 0) < 0),
      diagnose: () => "Add a second, negative move to Left hill.",
      demo: [
        { tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Left hill")?.id, params: { falloff_mm: 20 } }) },
        setCage("Left hill", { moves: [...HILL, { u: 2, v: 6, dn: -4 }] }),
      ],
    },
  ],
};

// ---------------------------------------------------------------- 4. symmetry, variables, deform last

const symmetry: Lesson = {
  id: "sculpt-symmetry",
  title: "Symmetric sculpting on a base driven by variables",
  summary: "Drive a base with variables, round it, sculpt one half of its top with a symmetry plane, put a move on the plane itself, then change the base and watch the sculpt follow.",
  minutes: 14,
  track: "sculpt",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-face-cage", "variables"],
  tools: ["deform", "fillet", "variables"],
  steps: [
    {
      title: "Design intent first",
      kind: "read",
      hint: "Read the plan, then press Next.",
      body: "A sculpt is only useful if it survives the next change. The plan: the overall size lives in variables, the base is centred on the Right plane so it is symmetric, the edges are rounded before the sculpt, and the Deform comes last with a symmetry plane so you shape one half and get both.",
      done: () => false,
    },
    {
      title: "Three variables",
      hint: "In Variables add length = 120 mm, width = 80 mm and height = 14 mm.",
      body: "Variables are the numbers you expect to change. Everything after uses their names, so one edit changes the base and everything built on it.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => ["length", "width", "height"].every((n) => n in vars(d)),
      diagnose: (d) => `Still missing: ${["length", "width", "height"].filter((n) => !(n in vars(d))).join(", ")}.`,
      demo: [
        { tool: "set_variable", args: { name: "length", value: "120 mm" } },
        { tool: "set_variable", args: { name: "width", value: "80 mm" } },
        { tool: "set_variable", args: { name: "height", value: "14 mm" } },
      ],
    },
    {
      title: "A base driven by them",
      hint: "Sketch a centred rectangle on Top with width length and height width; extrude it by height.",
      body: "Centred on the origin, the rectangle is symmetric about Right (X = 0) and Front (Y = 0), so a cage on its top pairs up across both planes.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => feats(d, "extrude").some((f) => String(param(f, "depth")).includes("height")),
      diagnose: (d) => (count(d, "extrude") ? "Type height in the extrude's Depth." : "Sketch the rectangle and extrude it."),
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Base outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: "length", height: "width", fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: "height", name: "Base" } },
      ],
    },
    {
      title: "Round the top edges before you sculpt",
      hint: "Fillet the four edges of the top face with a 5 mm radius.",
      body: "Rounds that border the sculpted face go before the Deform. The top face stays four-sided, and every border becomes tangent, so the sculpt can be kept curvature-continuous (G2) at its edges.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "find_edges", args: { face: "${0.faces.0.ref}" } },
        { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 1).edges.map((e) => e.ref), radius: 5, name: "Top round" }) },
      ],
    },
    {
      title: "A cage with a symmetry plane",
      hint: "Deform the top face: Grid 7 × 5, Border continuity G2, Symmetry plane Right.",
      body: "Seven points along the length put the middle column (u 3) on the Right plane and pair the others: u 0 with u 6, u 1 with u 5, u 2 with u 4. Every move is now copied to its partner.",
      target: tool("Deform"),
      done: (d) => refsOf(deform(d, "Sculpt"), "symmetry").length === 1 && same(gridOf(deform(d, "Sculpt")), [7, 5]),
      diagnose: (d) => (!deform(d, "Sculpt") ? "Deform the top face." : !refsOf(deform(d, "Sculpt"), "symmetry").length ? "Set Symmetry plane to Right." : "Set Grid to 7 × 5."),
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], continuity: "g2", symmetry: "plane:right", name: "Sculpt" } },
        setCage("Sculpt", { grid: [7, 5] }),
      ],
    },
    {
      title: "Sculpt one half",
      hint: "Move u 1, v 2 up 6 mm, u 1, v 1 and u 1, v 3 up 4 mm, and u 2, v 2 up 3 mm.",
      body: "Only one half is moved, yet both swell: the mirror copies each move to its partner. Move only one side: moving both sides as well as mirroring adds the two moves together.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Sculpt")).length >= 4,
      diagnose: (d) => `${movesOf(deform(d, "Sculpt")).length} points moved; move the four on one side.`,
      demo: [setCage("Sculpt", { moves: [{ u: 1, v: 2, dn: 6 }, { u: 1, v: 1, dn: 4 }, { u: 1, v: 3, dn: 4 }, { u: 2, v: 2, dn: 3 }] })],
    },
    {
      title: "A move on the plane itself",
      hint: "Move the middle point u 3, v 2 down 2 mm.",
      body: "A point on the symmetry plane is its own mirror, so it moves once. Pulling the middle down between the two swells makes a saddle: two pads with a valley between them, the start of a two-handed grip or a seat.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Sculpt")).some((m) => m.u === 3 && (m.dn ?? 0) < 0),
      diagnose: () => "Give the middle point (u 3, v 2) a negative move.",
      demo: [setCage("Sculpt", (f) => ({ moves: [...movesOf(f).filter((m) => m.u !== 3), { u: 3, v: 2, dn: -2 }] }))],
    },
    {
      title: "Change the base: 160 mm long",
      hint: "In Variables set length to 160 mm.",
      body: "The sketch, the extrude and the rounds update, the cage is laid on the new top face and the same moves are applied: the two swells move apart with the ends, still mirrored. That is why the Deform goes last, on a base driven by numbers.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => varMm(d, "length") === 160,
      diagnose: (d) => `length is ${variableExpr(d, "length") ?? "missing"}: set it to 160 mm.`,
      demo: [{ tool: "set_variable", args: { name: "length", value: "160 mm" } }],
    },
    {
      title: "Suppress the sculpt to compare",
      hint: "Right-click Sculpt in the feature list and choose Suppress.",
      body: "Suppressed, the part goes back to its parametric shape at once. Comparing with and without is the quickest way to judge a sculpt, and the switch costs nothing: the cage is kept.",
      target: treeItem(/^Sculpt/),
      done: (d) => !!deform(d, "Sculpt")?.suppressed,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Sculpt")?.id, suppressed: true }) }],
    },
    {
      title: "Back on",
      hint: "Unsuppress Sculpt.",
      body: "The sculpt returns exactly as it was. Keep big ideas in separate Deforms (a crown, a thumb dish, a waist) and you can switch each on and off on its own.",
      target: treeItem(/^Sculpt/),
      done: (d) => !!deform(d, "Sculpt") && !deform(d, "Sculpt")?.suppressed,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Sculpt")?.id, suppressed: false }) }],
    },
  ],
};

// ---------------------------------------------------------------- 5. lattice

const bendX = (dz: number): LatticeMove[] => [0, 1].flatMap((j) => [0, 1].map((k) => ({ i: 2, j, k, xyz: [0, 0, dz] as [number, number, number] })));
const taperY = (dy: number): LatticeMove[] => [0, 1].flatMap((k) => [{ i: 1, j: 0, k, xyz: [0, dy, 0] as [number, number, number] }, { i: 1, j: 1, k, xyz: [0, -dy, 0] as [number, number, number] }]);

const lattice: Lesson = {
  id: "sculpt-lattice",
  title: "Bend and taper a whole part with a lattice",
  summary: "Put a body cage round a rounded bar, bow it into an arch, taper one end in a second Deform, then make the bar longer and see both lattices follow.",
  minutes: 12,
  track: "sculpt",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-face-cage"],
  tools: ["deform", "fillet", "variables"],
  steps: [
    {
      title: "A bar with its length in a variable",
      hint: "Add a variable bar_length = 160 mm. Sketch a centred rectangle on Top, bar_length by 24 mm, and extrude it 24 mm.",
      body: "A body cage bends every face of a part at once, so it suits shapes defined by their whole form: handles, levers, the overall sweep of a product. The length is a variable so you can change it after the bend.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0 && "bar_length" in vars(d),
      demo: [
        { tool: "set_variable", args: { name: "bar_length", value: "160 mm" } },
        { tool: "create_sketch", args: { plane: "plane:top", name: "Bar outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: "bar_length", height: 24, fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: 24, name: "Bar" } },
      ],
    },
    {
      title: "Round the long edges",
      hint: "Fillet the four edges that run along X with a 6 mm radius.",
      body: "A lattice bends rounds along with everything else, and they stay tangent: the deformation is smooth, so it cannot make a crease. Round first, bend after.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: [
        { tool: "find_edges", args: { along: "x" } },
        { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 0).edges.map((e) => e.ref), radius: 6, name: "Long rounds" }) },
      ],
    },
    {
      title: "A 5 × 2 × 2 lattice round the part",
      hint: "Click Deform, set Mode to Body cage and set Lattice to 5 × 2 × 2.",
      body: "The lattice fills the part's bounding box: five points along the 160 mm length (40 mm apart), two across and two up. Points are numbered i, j, k from the box's low corner. Two points along an axis can only tilt or stretch; three or more can bow. With nothing moved the part is unchanged.",
      target: tool("Deform"),
      done: (d) => param(deform(d, "Arch"), "mode") === "body_cage" && same(jsonOf(deform(d, "Arch"), "lattice", []), [5, 2, 2]),
      diagnose: (d) => (!deform(d, "Arch") ? "Add a Deform with Mode Body cage." : "Set Lattice to 5 × 2 × 2."),
      demo: [{ tool: "add_deform", args: { mode: "body_cage", name: "Arch" } }, setCage("Arch", { lattice: [5, 2, 2] })],
    },
    {
      title: "Bow the middle up",
      hint: "In the Lattice moves table, move the four points with i = 2 (the middle slice) by z 20 mm.",
      body: "Each lattice point pulls the space around it with a smooth weight that is strongest at the point and fades along the whole box (free-form deformation). Lifting the middle slice arches the whole bar, ends included a little, with no kink anywhere. Move every point of a slice together to bend without twisting.",
      target: tool("Deform"),
      done: (d) => latticeMovesOf(deform(d, "Arch")).filter((m) => m.i === 2 && m.xyz[2] > 0).length >= 4,
      diagnose: () => "Move all four i = 2 points up in z.",
      demo: [setCage("Arch", { lattice_moves: bendX(20) })],
    },
    {
      title: "Taper one end in a second Deform",
      hint: "Add another Deform, Mode Body cage, Lattice 2 × 2 × 2, and move the +X end's points inwards: j 0 points by y +6 mm, j 1 points by y −6 mm.",
      body: "One Deform per idea: the arch and the taper can now be changed or suppressed apart. This lattice is laid round the arched bar's box. With two points along X the taper grows linearly from nothing at one end to 12 mm narrower at the other.",
      target: tool("Deform"),
      done: (d) => latticeMovesOf(deform(d, "Taper")).length >= 4,
      diagnose: (d) => (!deform(d, "Taper") ? "Add a second Deform with Mode Body cage." : "Move the four points at the +X end (i 1) inwards in y."),
      demo: [{ tool: "add_deform", args: { mode: "body_cage", name: "Taper" } }, setCage("Taper", { lattice: [2, 2, 2], lattice_moves: taperY(6) })],
    },
    {
      title: "Look at the lattice table",
      hint: "Double-click Taper in the feature list and look at its Lattice moves table and the verdict above it.",
      body: "The table lists each moved lattice point and its move in mm; the verdict reports the deviation of the refitted faces (a body cage refits every face) against the refit tolerance. If lattice moves cross each other the part would fold over itself, and the rebuild refuses it with a message to move the points less.",
      target: treeItem(/^Taper/),
      done: (_d, ui) => ui.visible({ selector: 'table[aria-label="Lattice moves"]' }),
      demo: openDialog("Taper"),
    },
    {
      title: "Change the base: a 200 mm bar",
      hint: "Close the panel with Done, then set bar_length to 200 mm in Variables.",
      body: "Both lattices are laid round the part's box at every rebuild, so they grow with it: the arch stays in the middle and the taper at the end. Moves are in millimetres, so the arch is as high as before on a longer bar: gentler. Scale the moves by hand if the proportion matters.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => varMm(d, "bar_length") === 200,
      diagnose: (d) => `bar_length is ${variableExpr(d, "bar_length") ?? "missing"}: set it to 200 mm.`,
      demo: [closeDialog, { tool: "set_variable", args: { name: "bar_length", value: "200 mm" } }],
    },
    {
      title: "Lattice or face cage?",
      kind: "read",
      hint: "Read when to use which, then press Next.",
      body: "Use a lattice for the whole form: bending, tapering, waisting, a crown that runs over several faces, and any part whose faces are not four-sided (rounded outlines, imports). Use a face cage for one face: a swell, a dish, a lip, with control of how it meets its neighbours. Many products use both: a lattice for the overall sweep, then a face cage for the details.",
      done: () => false,
    },
  ],
};

// ---------------------------------------------------------------- 3. continuity

const CROWN: Move[] = block(1, 3, 1, 3, 7);
/** An edge of the Crown's face (its border with the round along +X), for the continuity readout. */
const crownEdge = (c: DemoContext) => {
  const edges = res<{ edges: EdgeRow[] }>(c, 0).edges;
  const along = edges.filter((e) => e.start_mm && e.end_mm && Math.abs(e.start_mm[1] - e.end_mm[1]) > 1);
  return [(along[0] ?? edges[0]).ref];
};

const continuity: Lesson = {
  id: "sculpt-continuity",
  title: "Border continuity: G0, G1 and G2 in zebra stripes",
  summary: "Raise a crown on a slab whose top edges are rounded, and switch its border between G0, G1 and G2 while you watch the stripes and measure the edge. Then see why G2 needs the rounds.",
  minutes: 14,
  track: "sculpt",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-face-cage", "surf-quality"],
  tools: ["deform", "fillet"],
  steps: [
    {
      title: "A slab",
      hint: "Sketch a 100 × 70 mm rectangle centred on Top and extrude it 12 mm.",
      body: "Continuity is about how the sculpted face meets the faces around it. To see all three settings, the face needs neighbours it can meet smoothly, which the next step adds.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Slab outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 100, height: 70, fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 12, name: "Slab" } },
      ],
    },
    {
      title: "Round the top edges",
      hint: "Fillet the four edges of the top face with a 6 mm radius.",
      body: "The top face is now bordered by four rounds that leave it tangentially: no crease at its border. It is still four-sided, so it can take a cage, and its borders are tangent, so it can take G2.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "find_edges", args: { face: "${0.faces.0.ref}" } },
        { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 1).edges.map((e) => e.ref), radius: 6, name: "Top round" }) },
      ],
    },
    {
      title: "Raise a crown with a G0 border",
      hint: "Deform the top face: Grid 5 × 5, Border continuity G0, and move all nine inner points (u 1 to 3, v 1 to 3) up 7 mm.",
      body: "With every inner point raised, the face must climb 7 mm within one grid step of its border. G0 only keeps the border where it is, so the face leaves it at a new, steep angle: a crease all round. The rebuild report gives its angle in degrees as the border gap.",
      target: tool("Deform"),
      done: (d) => param(deform(d, "Crown"), "continuity") === "g0" && movesOf(deform(d, "Crown")).length >= 9,
      diagnose: (d) => (!deform(d, "Crown") ? "Deform the top face." : param(deform(d, "Crown"), "continuity") !== "g0" ? "Set Border continuity to G0." : "Move all nine inner points up 7 mm."),
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], continuity: "g0", name: "Crown" } },
        setCage("Crown", { grid: [5, 5], moves: CROWN }),
      ],
    },
    zebraOn("At the border of the crown the stripes break and jump sideways: that is G0, position only. You would see the same line as a highlight on a glossy part and feel it as an edge."),
    {
      title: "Measure the border",
      hint: "Click one of the edges between the crown and a round, then run Edge continuity from the command palette (or read it in the Analysis panel).",
      body: "The Analysis panel reads the selected edge: its class (G0, G1 or G2), the largest angle between the two faces' normals along it, and the radius on each side. Numbers confirm what the stripes suggest.",
      target: ANALYSIS,
      done: (_d, ui) => ui.visible({ selector: ".ps-analysis-class" }),
      demo: [{ tool: "find_edges", args: (c: DemoContext) => ({ face: refsOf(deform(c.doc, "Crown"), "faces")[0] }) }, select(crownEdge), { command: "analysis.continuity" }],
    },
    {
      title: "G1: keep the angle",
      hint: "Edit Crown and set Border continuity to G1.",
      body: "G1 also keeps the angle the face leaves its border at, so the crown now rises out of the round with no crease: the stripes meet across the edge. The readout says G1: the faces share a tangent but not a curvature.",
      target: treeItem(/^Crown/),
      done: (d) => param(deform(d, "Crown"), "continuity") === "g1",
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Crown")?.id, params: { continuity: "g1" } }) }],
    },
    {
      title: "G2: keep the curvature too",
      hint: "Set Border continuity to G2.",
      body: "G2 also keeps the curvature the face had at its border: here the flat top's, zero. The crown now starts flat and curves up gradually, so the stripes near the border stay straight a little longer before they bend. The joint with the round stays G1 in the readout, because a circular round always meets a flat face in G1; G2 makes the crown no worse than the base was.",
      target: treeItem(/^Crown/),
      done: (d) => param(deform(d, "Crown"), "continuity") === "g2",
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Crown")?.id, params: { continuity: "g2" } }) }],
    },
    {
      title: "G2 needs a tangent neighbour",
      hint: "Suppress Top round.",
      body: "Without the rounds the top meets the sides at 90°. Curvature continuity across a sharp edge means nothing, so Crown is built G1 on every border and turns amber with a warning that says why. Warnings are worth reading: they tell you what was built instead of what you asked for.",
      target: treeItem(/^Top round/),
      done: (d) => !!last(d, "fillet")?.suppressed,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: last(c.doc, "fillet")?.id, suppressed: true }) }],
    },
    {
      title: "Bring the rounds back",
      hint: "Unsuppress Top round.",
      body: "With the rounds back, G2 is achieved again on all four borders and the warning goes. Round first, sculpt after: it is the order that makes the smoothest borders possible.",
      target: treeItem(/^Top round/),
      done: (d) => !!last(d, "fillet") && !last(d, "fillet")?.suppressed,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: last(c.doc, "fillet")?.id, suppressed: false }) }],
    },
    {
      title: "Which to choose",
      kind: "read",
      hint: "Read the rule of thumb, then press Next.",
      body: "G0 when you want a crisp line: a deliberate character edge, a parting line. G1 for most hand-held parts, matt or textured surfaces and anything hidden. G2 for glossy, visible surfaces where highlights run across the border, and only where the neighbour is tangent. Whatever you choose, the rebuild report gives the border gap you actually got.",
      done: () => false,
    },
  ],
};

// ---------------------------------------------------------------- 7. grip

/** Shows an analysis mode in the Analysis panel (the panel opens with zebra stripes, then switches mode). */
const analysisMode = (mode: "thickness" | "curvature"): DemoCall[] => [
  {
    run: async () => {
      const { setAnalysisState } = await import("../../partstudio/analysis/state");
      setAnalysisState({ mode: "zebra", on: false });
      return true;
    },
  },
  { command: "view.zebra" },
  {
    run: async () => {
      const { setAnalysisState } = await import("../../partstudio/analysis/state");
      setAnalysisState({ mode, on: true });
      return true;
    },
  },
];

/** The grip's wall: u runs round from +X (u 0) through +Y (u 2), −X (u 4) and −Y (u 6); v from the top (v 0) down. */
const PALM: Move[] = [
  { u: 2, v: 2, dn: 3 },
  { u: 2, v: 3, dn: 3 },
  { u: 1, v: 2, dn: 1.5 },
  { u: 3, v: 2, dn: 1.5 },
  { u: 1, v: 3, dn: 1.5 },
  { u: 3, v: 3, dn: 1.5 },
];
const FLAT: Move[] = [1, 2, 3, 4, 5].map((v) => ({ u: 6, v, xyz: [0, 2, 0] }));

const grip: Lesson = {
  id: "sculpt-grip",
  title: "An ergonomic handle grip",
  summary: "Size a handle from hand measurements, then sculpt its wall: a palm swell with a falloff, one side flattened into an oval with x, y, z moves, G2 into rounded ends, and a bigger size from one variable.",
  minutes: 14,
  track: "sculpt",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-falloff"],
  tools: ["deform", "fillet", "variables"],
  steps: [
    {
      title: "Size it from the hand",
      kind: "read",
      hint: "Read where the numbers come from, then press Next.",
      body: "For a power grip, Kong and Lowe (2005) found the most comfortable diameter at about 19.7 % of hand length: about 33 mm for a small hand (165 mm), 38 mm for an average man's (193 mm). 36 mm suits most adults. The grip must also be longer than the widest hand is broad (about 96 mm), so 120 mm. The Ergonomic design basics guide has the tables.",
      done: () => false,
    },
    {
      title: "Diameter and length as variables",
      hint: "In Variables add grip_d = 36 mm and grip_len = 120 mm.",
      body: "These are the two numbers a user trial will change. Keep them where they are easy to find.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => "grip_d" in vars(d) && "grip_len" in vars(d),
      demo: [
        { tool: "set_variable", args: { name: "grip_d", value: "36 mm" } },
        { tool: "set_variable", args: { name: "grip_len", value: "120 mm" } },
      ],
    },
    {
      title: "A plain cylinder",
      hint: "Sketch a circle of diameter grip_d at the origin on Top and extrude it by grip_len.",
      body: "Start from the simplest shape that has the right size. The cylinder's wall is one face that closes on itself, which a cage can take: its u points run round and its v points along the length.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => feats(d, "extrude").some((f) => String(param(f, "depth")).includes("grip_len")),
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Grip section", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: "grip_d", fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: "grip_len", name: "Grip" } },
      ],
    },
    {
      title: "Round both ends",
      hint: "Fillet the two circular edges with a 4 mm radius.",
      body: "No sharp edge where the hand presses. The rounds also make the wall's two borders tangent, so the sculpt can keep curvature continuity (G2) right into them.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: [
        { tool: "find_edges", args: { shape: "circle" } },
        { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 0).edges.map((e) => e.ref), radius: 4, name: "End rounds" }) },
      ],
    },
    {
      title: "A cage round the wall",
      hint: "Click Deform, pick the round wall, Grid 8 × 7, Border continuity G2.",
      body: "Eight points round (45° apart) and seven along (about 19 mm apart between the rounds). The wall is closed round, so it has only two borders, at the rounds; the cage wraps without a seam. u 0 faces +X, u 2 faces +Y, u 4 −X, u 6 −Y; v 0 is the top.",
      target: tool("Deform"),
      done: (d) => refsOf(deform(d, "Palm swell"), "faces").length > 0 && same(gridOf(deform(d, "Palm swell")), [8, 7]),
      diagnose: (d) => (deform(d, "Palm swell") ? "Set Grid to 8 × 7." : "Deform the grip's round wall."),
      demo: [
        { tool: "find_faces", args: { type: "cylinder", min_area: 5000, limit: 1 } },
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], continuity: "g2", name: "Palm swell" } },
        setCage("Palm swell", { grid: [8, 7] }),
      ],
    },
    {
      title: "A palm swell",
      hint: "On the +Y side, move u 2 at v 2 and v 3 out 3 mm, and their neighbours u 1 and u 3 out 1.5 mm.",
      body: "The palm's hollow is fuller than the fingers' side. A swell of a few millimetres a little above the middle fills it and spreads the pressure. Neighbours at half the height round the swell off sideways so it does not become a ridge.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Palm swell")).filter((m) => (m.dn ?? 0) > 0).length >= 6,
      diagnose: (d) => `${movesOf(deform(d, "Palm swell")).length} points moved; move the six on the +Y side.`,
      demo: [setCage("Palm swell", { moves: PALM })],
    },
    {
      title: "Soften it with a falloff",
      hint: "Edit Palm swell and set Falloff to 18 mm.",
      body: "The swell's edges were set by the grid. A falloff of about one grid step lets the next points follow a little, so the swell fades into the wall over a longer distance: stripes over it will bend gently instead of bunching.",
      target: treeItem(/^Palm swell/),
      done: (d) => mm(param(deform(d, "Palm swell"), "falloff_mm")) === 18,
      diagnose: (d) => `Falloff is ${param(deform(d, "Palm swell"), "falloff_mm") ?? "0 mm"}: set it to 18 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: deform(c.doc, "Palm swell")?.id, params: { falloff_mm: 18 } }) }],
    },
    {
      title: "Flatten the finger side into an oval",
      hint: "Add a second Deform on the same wall (Grid 8 × 7, G2) and move u 6 at v 1 to v 5 by x, y, z [0, 2, 0].",
      body: "A slightly oval section resists turning in the hand. On a round wall the normal points a different way at every point, so 'in by 2 mm' along the normal would also pinch the sides; an x, y, z move pushes every point the same way, towards +Y, flattening the −Y side evenly. A second Deform keeps this idea apart from the swell.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Oval")).filter((m) => Array.isArray(m.xyz)).length >= 5,
      diagnose: (d) => (deform(d, "Oval") ? "Move the u 6 column (v 1 to v 5) by [0, 2, 0]." : "Add a second Deform on the wall."),
      demo: [
        { tool: "add_deform", args: (c: DemoContext) => ({ mode: "face_cage", faces: refsOf(deform(c.doc, "Palm swell"), "faces"), continuity: "g2", name: "Oval" }) },
        setCage("Oval", { grid: [8, 7], moves: FLAT }),
      ],
    },
    zebraOn("Turn the grip in the stripes. Over the swell they should bend in long, even curves, and run into the end rounds without a break: that is the G2 border. A tight knot of stripes means a point moved too far for its neighbours."),
    {
      title: "Change the design: a large-hand size",
      hint: "In Variables set grip_d to 40 mm.",
      body: "40 mm is about 19.7 % of a 95th-percentile man's 210 mm hand. The cylinder, the rounds, both cages and their moves rebuild on the new wall: a second size of the same handle from one number.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => varMm(d, "grip_d") === 40,
      diagnose: (d) => `grip_d is ${variableExpr(d, "grip_d") ?? "missing"}: set it to 40 mm.`,
      demo: [{ tool: "set_variable", args: { name: "grip_d", value: "40 mm" } }],
    },
  ],
};

// ---------------------------------------------------------------- 8. pebble

const pebble: Lesson = {
  id: "sculpt-pebble",
  title: "A soap bar that becomes a pebble",
  summary: "Round every edge of a block into a soap bar, press a G2 thumb dish into its top, then let a lattice crown it, narrow one end and stretch the other into a pebble.",
  minutes: 12,
  track: "sculpt",
  level: 4,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-face-cage"],
  tools: ["deform", "fillet"],
  steps: [
    {
      title: "A 90 × 58 × 26 mm block",
      hint: "Sketch a 90 × 58 mm rectangle centred on Top and extrude it 26 mm.",
      body: "A bar of soap is a block with every edge rounded generously; a pebble is a bar that the river has made uneven. Both start parametric.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => count(d, "extrude") > 0,
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Bar outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 90, height: 58, fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 26, name: "Bar" } },
      ],
    },
    {
      title: "Round every edge",
      hint: "Fillet all twelve edges with a 10 mm radius.",
      body: "Rounding all edges with one radius leaves the top a four-sided face bordered by four rounds that meet it tangentially. That is the ideal face for a cage: it can take G2 at every border.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: [
        { tool: "find_edges", args: {} },
        { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 0).edges.map((e) => e.ref), radius: 10, name: "Soap round" }) },
      ],
    },
    {
      title: "A thumb dish in the top",
      hint: "Deform the top face: Grid 5 × 5, Border continuity G2, Falloff 20 mm, and move the centre point (u 2, v 2) down 3 mm.",
      body: "One move with a falloff makes a smooth dish that fills the middle of the face. With G2 the dish leaves the rounds with no change in curvature, so the highlight runs over the edge into the dish without a line. A dish of 2 to 3 mm is enough to feel.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Thumb dish")).some((m) => (m.dn ?? 0) < 0) && param(deform(d, "Thumb dish"), "continuity") === "g2",
      diagnose: (d) => (deform(d, "Thumb dish") ? "Set G2 and move the centre point down 3 mm." : "Deform the top face."),
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], continuity: "g2", falloff_mm: 20, name: "Thumb dish" } },
        setCage("Thumb dish", { grid: [5, 5], moves: [{ u: 2, v: 2, dn: -3 }] }),
      ],
    },
    {
      title: "Check the report",
      kind: "read",
      hint: "Read what the report should say, then press Next.",
      body: "Open Thumb dish and the verdict should be green: a deviation of thousandths of a millimetre and a border gap of 0°, G2 achieved on all four sides because the rounds are tangent. On a block without rounds the same request would come back as G1 with a warning: curvature continuity only exists across a tangent joint.",
      done: () => false,
    },
    {
      title: "A lattice round the whole bar",
      hint: "Add a Deform with Mode Body cage and Lattice 3 × 3 × 3.",
      body: "Now shape the whole form. A 3 × 3 × 3 lattice has a point at each corner, edge middle, face centre and the very centre of the bar's box: enough to crown, pinch or stretch it smoothly. The dish rides along, since the lattice moves every face.",
      target: tool("Deform"),
      done: (d) => param(deform(d, "Pebble"), "mode") === "body_cage",
      demo: [{ tool: "add_deform", args: { mode: "body_cage", name: "Pebble" } }, setCage("Pebble", { lattice: [3, 3, 3] })],
    },
    {
      title: "Crown the top",
      hint: "Move the top centre lattice point (i 1, j 1, k 2) up z 6 mm.",
      body: "The top-centre point pulls the middle of the bar up and lets the ends fall away: the bar crowns like a worn pebble. A lattice move is always smooth, so it cannot make a crease.",
      target: tool("Deform"),
      done: (d) => latticeMovesOf(deform(d, "Pebble")).some((m) => m.i === 1 && m.j === 1 && m.k === 2 && m.xyz[2] > 0),
      demo: [setCage("Pebble", { lattice_moves: [{ i: 1, j: 1, k: 2, xyz: [0, 0, 6] }] })],
    },
    {
      title: "Narrow one end, stretch the other",
      hint: "Move i 2, j 0, k 1 by y +6 mm and i 2, j 2, k 1 by y −6 mm; move i 0, j 1, k 1 by x −6 mm.",
      body: "Pebbles are never symmetric. Squeezing the +X end's sides and pulling the −X end out gives an egg-like plan, broad at one end, narrow at the other. Big shape changes like these belong to the lattice; the face cage is for details.",
      target: tool("Deform"),
      done: (d) => latticeMovesOf(deform(d, "Pebble")).length >= 4,
      diagnose: (d) => `${latticeMovesOf(deform(d, "Pebble")).length} lattice points moved; move the three for the ends too.`,
      demo: [
        setCage("Pebble", (f) => ({
          lattice_moves: [...latticeMovesOf(f).filter((m) => m.k === 2), { i: 2, j: 0, k: 1, xyz: [0, 6, 0] }, { i: 2, j: 2, k: 1, xyz: [0, -6, 0] }, { i: 0, j: 1, k: 1, xyz: [-6, 0, 0] }],
        })),
      ],
    },
    zebraOn("The stripes should run over the whole pebble in long, unbroken curves: over the rounds, into the dish and out again. Where they pinch, a lattice move is too strong for its neighbours."),
    {
      title: "Change the design: softer rounds",
      hint: "Edit Soap round and set the radius to 12 mm.",
      body: "The rounds change, the top face shrinks, the dish's cage is laid on the new face and the lattice on the new box: the pebble rebuilds with softer edges. Faces keep their names through a Deform, so nothing has to be picked again.",
      target: treeItem(/^Soap round/),
      done: (d) => mm(param(last(d, "fillet"), "radius")) === 12,
      diagnose: (d) => `The radius is ${param(last(d, "fillet"), "radius") ?? "?"}: set it to 12 mm.`,
      demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: last(c.doc, "fillet")?.id, params: { radius: 12 } }) }],
    },
  ],
};

// ---------------------------------------------------------------- 6. mouse (project)

const lift = (i: number, j: number, k: number, xyz: [number, number, number]): LatticeMove => ({ i, j, k, xyz });

const mouse: Lesson = {
  id: "sculpt-mouse",
  title: "Project: a computer mouse shell",
  summary: "Build a mouse body from variables, round and shell it, then sculpt it with two lattices: a hump behind the middle and a waist for thumb and little finger. Check the wall and change the size.",
  minutes: 18,
  track: "sculpt",
  level: 5,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-lattice"],
  tools: ["deform", "fillet", "shell", "variables"],
  steps: [
    {
      title: "The brief",
      kind: "read",
      hint: "Read the brief, then press Next.",
      body: "A palm-grip mouse shell, 116 × 64 mm, open underneath for the electronics, with a 2.5 mm wall for printing. The palm rests on a hump behind the middle; the front (+X) slopes down to the buttons; the sides pinch in where the thumb and little finger hold it. Sizes in variables, so a smaller or larger mouse is one change.",
      done: () => false,
    },
    {
      title: "Variables for the size",
      hint: "In Variables add mouse_len = 116 mm, mouse_wid = 64 mm and mouse_ht = 36 mm.",
      body: "Length, width and the height of the base block. The hump and slope come from the sculpt, on top of these.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => ["mouse_len", "mouse_wid", "mouse_ht"].every((n) => n in vars(d)),
      diagnose: (d) => `Still missing: ${["mouse_len", "mouse_wid", "mouse_ht"].filter((n) => !(n in vars(d))).join(", ")}.`,
      demo: [
        { tool: "set_variable", args: { name: "mouse_len", value: "116 mm" } },
        { tool: "set_variable", args: { name: "mouse_wid", value: "64 mm" } },
        { tool: "set_variable", args: { name: "mouse_ht", value: "36 mm" } },
      ],
    },
    {
      title: "The base block",
      hint: "Sketch a centred rectangle on Top, mouse_len by mouse_wid, and extrude it by mouse_ht.",
      body: "Centred on the origin, so the lattice and any symmetry plane line up with the middle of the mouse.",
      target: { selector: "button", name: "Extrude" },
      done: (d) => feats(d, "extrude").some((f) => String(param(f, "depth")).includes("mouse_ht")),
      demo: [
        { tool: "create_sketch", args: { plane: "plane:top", name: "Mouse outline", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: "mouse_len", height: "mouse_wid", fixed: true }] } },
        { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: "mouse_ht", name: "Body" } },
      ],
    },
    {
      title: "Round the plan",
      hint: "Fillet the four vertical edges with a 20 mm radius.",
      body: "Big radii in plan give the rounded outline of a mouse. The top face now has eight edges, so it can no longer take a face cage: this part will be sculpted with lattices, which work on any shape.",
      target: { selector: "button", name: "Fillet" },
      needsKernel: true,
      done: (d) => count(d, "fillet") > 0,
      demo: [
        { tool: "find_edges", args: { along: "z" } },
        { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 0).edges.map((e) => e.ref), radius: 20, name: "Plan rounds" }) },
      ],
    },
    {
      title: "Round the top",
      hint: "Fillet all the edges round the top face with a 12 mm radius.",
      body: "A generous top round turns the block into a soft form and leaves no edge under the palm. It must stay smaller than the plan rounds (20 mm) and than half the height, or the fillet fails.",
      target: { selector: "button", name: "Fillet" },
      done: (d) => count(d, "fillet") > 1,
      demo: [
        { tool: "find_faces", args: { facing: "+Z", type: "plane", limit: 1 } },
        { tool: "find_edges", args: { face: "${0.faces.0.ref}" } },
        { tool: "add_fillet", args: (c: DemoContext) => ({ edges: res<{ edges: EdgeRow[] }>(c, 1).edges.map((e) => e.ref), radius: 12, name: "Top round" }) },
      ],
    },
    {
      title: "Shell it, open underneath",
      hint: "Click Shell, pick the bottom face and set the thickness to 2.5 mm.",
      body: "Shell before the sculpt: the lattices then bend the outside and the inside together, so the wall stays close to 2.5 mm everywhere. Shelling after a sculpt also works, but the inside offset of tight curves can fail.",
      target: { selector: "button", name: "Shell" },
      done: (d) => count(d, "shell") > 0,
      demo: [
        { tool: "find_faces", args: { facing: "-Z", type: "plane", limit: 1 } },
        { tool: "add_shell", args: { faces: ["${0.faces.0.ref}"], thickness: 2.5, name: "Wall" } },
      ],
    },
    {
      title: "A lattice for the hump",
      hint: "Add a Deform, Mode Body cage, Lattice 4 × 3 × 3. Move i 1, j 1, k 2 up z 8 mm, i 1, j 0, k 2 and i 1, j 2, k 2 up z 4 mm, and the three front top points (i 3, k 2) down z 8 mm.",
      body: "Four slices along the length (about 39 mm apart), three across, three up. Raising the second slice from the back lifts the palm rest behind the middle; lowering the front top slice slopes the buttons down towards the fingertips. Only top points (k 2) move, so the bottom stays flat on the desk.",
      target: tool("Deform"),
      done: (d) => latticeMovesOf(deform(d, "Hump")).length >= 6,
      diagnose: (d) => (deform(d, "Hump") ? `${latticeMovesOf(deform(d, "Hump")).length} of the six lattice points are moved.` : "Add a Deform with Mode Body cage."),
      demo: [
        { tool: "add_deform", args: { mode: "body_cage", name: "Hump" } },
        setCage("Hump", {
          lattice: [4, 3, 3],
          lattice_moves: [lift(1, 1, 2, [0, 0, 8]), lift(1, 0, 2, [0, 0, 4]), lift(1, 2, 2, [0, 0, 4]), lift(3, 0, 2, [0, 0, -8]), lift(3, 1, 2, [0, 0, -8]), lift(3, 2, 2, [0, 0, -8])],
        }),
      ],
    },
    {
      title: "A second lattice for the waist",
      hint: "Add another Deform, Body cage, Lattice 3 × 3 × 2. Move i 1, j 0 (both k) by y +3 mm and i 1, j 2 (both k) by y −3 mm.",
      body: "Pinching the middle slice's sides gives the thumb and the little finger somewhere to hold. A separate Deform means you can tune the waist after a trial print without touching the hump.",
      target: tool("Deform"),
      done: (d) => latticeMovesOf(deform(d, "Waist")).length >= 4,
      diagnose: (d) => (deform(d, "Waist") ? "Move the four side points of the middle slice inwards." : "Add a second Deform with Mode Body cage."),
      demo: [
        { tool: "add_deform", args: { mode: "body_cage", name: "Waist" } },
        setCage("Waist", { lattice: [3, 3, 2], lattice_moves: [0, 1].flatMap((k) => [lift(1, 0, k, [0, 3, 0]), lift(1, 2, k, [0, -3, 0])]) }),
      ],
    },
    {
      title: "Check the wall",
      hint: "Open Analysis on the right-hand rail and choose Thickness.",
      body: "A lattice stretches some regions and squeezes others, and the wall with them. Thickness colours the part by wall thickness and reports the thinnest spot. Here it stays close to 2.5 mm; for an FDM print keep every wall above about 1 mm, and more where screws or clips go.",
      target: ANALYSIS,
      done: (_d, ui) => ui.visible({ selector: ".ps-analysis-scale" }),
      demo: analysisMode("thickness"),
    },
    {
      title: "Zebra stripes over the top",
      hint: "In the Analysis panel choose Zebra stripes and turn the mouse under them.",
      body: "The palm reads the top surface the way the eye reads its highlight. The stripes should sweep over the hump and down the front without a kink or a knot; the rounds, made before the lattices, stay tangent.",
      target: ANALYSIS,
      done: (_d, ui) => ui.visible({ selector: 'section[aria-label="Zebra stripes"]' }),
      demo: [
        {
          run: async () => {
            const { setAnalysisState } = await import("../../partstudio/analysis/state");
            setAnalysisState({ mode: "zebra", on: true });
            return true;
          },
        },
      ],
    },
    {
      title: "Change the design: a longer mouse",
      hint: "In Variables set mouse_len to 124 mm.",
      body: "Block, rounds, shell and both lattices rebuild: the lattices are laid round the new box, so the hump stays behind the middle and the waist in the middle. A size range is a few variable changes away.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => varMm(d, "mouse_len") === 124,
      diagnose: (d) => `mouse_len is ${variableExpr(d, "mouse_len") ?? "missing"}: set it to 124 mm.`,
      demo: [{ tool: "set_variable", args: { name: "mouse_len", value: "124 mm" } }],
    },
  ],
};

// ---------------------------------------------------------------- 9. cup (project)

/** A circle section on a plane, as the newest sketch's first curve. */
const curveOf = (d: Doc, name: string): string | undefined => {
  const f = feats(d, "sketch").find((x) => x.name === name);
  const g = f?.params.geometry;
  const ents = g?.t === "json" ? ((g.v as { entities?: { id: string; type: string }[] }).entities ?? []) : [];
  const e = ents.find((x) => x.type === "circle");
  return f && e ? `sline:${f.id}:${e.id}` : undefined;
};
const LOBES: Move[] = [0, 2, 4, 6].map((u) => ({ u, v: 2, dn: -3 }));

const cup: Lesson = {
  id: "sculpt-cup",
  title: "Project: a sculpted cup to print",
  summary: "Loft a cup's skin through three circles, sculpt finger lobes into it with a face cage, close the bottom with Fill, knit, and thicken it into a printable 2 mm wall. Then change the waist.",
  minutes: 18,
  track: "sculpt",
  level: 5,
  start: "blank",
  tab: "part_studio",
  needsServer: true,
  prerequisites: ["sculpt-falloff", "surf-vase"],
  tools: ["boundary_surface", "deform", "fill", "knit", "thicken", "variables"],
  steps: [
    {
      title: "The brief",
      kind: "read",
      hint: "Read the brief, then press Next.",
      body: "A drinking cup 100 mm tall, 60 mm across the base and 72 mm at the rim, with a narrower waist where four soft lobes give the fingers a hold. Printed in one piece with a 2 mm wall. You build it as surfaces (a skin and a bottom), sculpt the skin while it is still one face, and only then give it thickness. The waist is a variable, the number a trial would change.",
      done: () => false,
    },
    {
      title: "The base circle and the waist variable",
      hint: "Add a variable waist_d = 52 mm. Sketch a 60 mm circle at the origin on Top.",
      body: "Each section of the skin is one closed curve. The base is fixed by the brief; the waist will be driven by waist_d.",
      target: { selector: "button", name: "Sketch" },
      done: (d) => "waist_d" in vars(d) && !!curveOf(d, "Base"),
      demo: [
        { tool: "set_variable", args: { name: "waist_d", value: "52 mm" } },
        { tool: "create_sketch", args: { plane: "plane:top", name: "Base", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 60, fixed: true }] } },
      ],
    },
    {
      title: "Waist and rim sections",
      hint: "Add Planes 50 mm and 100 mm above Top. On the first sketch a circle of diameter waist_d, on the second a 72 mm circle.",
      body: "Three sections are enough for a smooth, exact skin: wide base, narrow waist, wider rim. More sections give more control but more chances of a wobble; the lobes will come from the sculpt, not from extra sections.",
      target: tool("Plane"),
      done: (d) => !!curveOf(d, "Waist") && !!curveOf(d, "Rim"),
      demo: [
        { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 50, name: "Waist plane" } },
        { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Waist", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: "waist_d", fixed: true }] } },
        { tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: 100, name: "Rim plane" } },
        { tool: "create_sketch", args: { plane: "feature:${2.feature.id}", name: "Rim", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 72, fixed: true }] } },
      ],
    },
    {
      title: "Boundary surface: the skin",
      hint: "Surface menu, Boundary surface: pick Base, Waist and Rim in Direction 1, bottom to top.",
      body: "The skin is one smooth face that closes round on itself, with two open borders (bottom and rim). That makes it a perfect face for a cage: four-sided in its own u and v, closed in u like a cylinder wall.",
      target: tool("Surface"),
      needsKernel: true,
      done: (d) => count(d, "boundary_surface") > 0,
      demo: [{ tool: "add_boundary_surface", args: (c: DemoContext) => ({ direction1: [curveOf(c.doc, "Base"), curveOf(c.doc, "Waist"), curveOf(c.doc, "Rim")], name: "Skin" }) }],
    },
    {
      title: "Sculpt finger lobes into the skin",
      hint: "Deform the skin: Grid 8 × 5, Falloff 15 mm, and pull the waist row (v 2) in by 3 mm at u 0, 2, 4 and 6.",
      body: "Eight points round, five up; the middle row sits at the waist. Pulling every other point in makes four shallow hollows between four ridges, where the fingers fall. Sculpt the skin while it is still a single surface: once it is thickened, both walls would have to be moved.",
      target: tool("Deform"),
      done: (d) => movesOf(deform(d, "Lobes")).length >= 4,
      diagnose: (d) => (deform(d, "Lobes") ? "Pull the four waist points (u 0, 2, 4, 6 at v 2) in by 3 mm." : "Deform the skin's face."),
      demo: [
        { tool: "find_faces", args: (c: DemoContext) => ({ feature: last(c.doc, "boundary_surface")?.id, limit: 1 }) },
        { tool: "add_deform", args: { mode: "face_cage", faces: ["${0.faces.0.ref}"], falloff_mm: 15, name: "Lobes" } },
        setCage("Lobes", { grid: [8, 5], moves: LOBES }),
      ],
    },
    {
      title: "Close the bottom with Fill",
      hint: "Surface menu, Fill: pick the skin's bottom edge loop (the 60 mm circle, not the rim), Continuity Contact.",
      body: "Fill patches a closed loop of edges. The bottom loop is a flat circle, so Contact (G0) gives an exact flat disc: the cup will stand.",
      target: tool("Surface"),
      done: (d) => count(d, "fill") > 0,
      demo: [
        { tool: "surface_info", args: (c: DemoContext) => ({ body: last(c.doc, "boundary_surface")?.id }) },
        // Loops come longest first: the 60 mm base is shorter than the 72 mm rim.
        { tool: "add_fill", args: (c: DemoContext) => ({ edges: res<{ surfaces: { open_loops: { edges: string[] }[] }[] }>(c, 0).surfaces[0].open_loops.at(-1)?.edges, continuity: "contact", name: "Bottom" }) },
      ],
    },
    {
      title: "Knit skin and bottom",
      hint: "Surface menu, Knit: pick the skin and the bottom, leave Form a solid off.",
      body: "Knit sews the two surfaces along their shared edge into one open shell. It cannot be a solid (the top is open), but one connected shell thickens into one connected wall.",
      target: tool("Surface"),
      done: (d) => count(d, "knit") > 0,
      demo: [{ tool: "add_knit", args: (c: DemoContext) => ({ surfaces: [`body:${last(c.doc, "boundary_surface")?.id}`, `body:${last(c.doc, "fill")?.id}`], solid: false, name: "Cup shell" }) }],
    },
    {
      title: "Thicken it into a 2 mm wall",
      hint: "Click Thicken, pick the skin and the bottom faces, and set Thickness to 2 mm.",
      body: "Thicken offsets the surfaces and closes the gap into a solid part: a printable cup. The smallest radius of the sculpted skin must stay larger than the wall on the side it grows towards, or the offset folds over itself; the gentle lobes are well clear of that. The knitted shell stays in the Parts list as a surface; only the solid part is printed.",
      target: tool("Thicken"),
      done: (d) => count(d, "thicken") > 0,
      demo: [
        { tool: "find_faces", args: (c: DemoContext) => ({ feature: last(c.doc, "boundary_surface")?.id }) },
        { tool: "find_faces", args: (c: DemoContext) => ({ feature: last(c.doc, "fill")?.id }) },
        { tool: "add_thicken", args: (c: DemoContext) => ({ faces: [...res<{ faces: FaceRow[] }>(c, 0).faces, ...res<{ faces: FaceRow[] }>(c, 1).faces].map((f) => f.ref), thickness: 2, name: "Wall" }) },
      ],
    },
    zebraOn("Look round the cup: the stripes should flow over the lobes in long curves and run unbroken from the waist to the rim. The lobes came from moving four points, so they are as smooth as the skin they were pushed into."),
    {
      title: "Change the design: a slimmer waist",
      hint: "In Variables set waist_d to 46 mm.",
      body: "The waist circle shrinks, the skin is lofted again, the cage is laid on it and the same moves are applied, then the bottom, knit and wall follow. The whole cup is a function of a few numbers and a few moved points.",
      target: { selector: '[data-dock-panel="variables"] input', side: "left" },
      done: (d) => varMm(d, "waist_d") === 46,
      diagnose: (d) => `waist_d is ${variableExpr(d, "waist_d") ?? "missing"}: set it to 46 mm.`,
      demo: [{ tool: "set_variable", args: { name: "waist_d", value: "46 mm" } }],
    },
  ],
};

export const LESSONS: Lesson[] = [faceCage, falloff, continuity, symmetry, lattice, pebble, grip, mouse, cup];
