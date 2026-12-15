/**
 * Track "capstone" (learn/lessons/types.ts TRACKS): the RD-12 robot dog, a
 * 12-servo quadruped, designed from a blank document in ten lessons.
 *
 * Everything is modelled in one Component, in place, at the robot's zero
 * pose (legs straight down), in one frame: X forward, Y left, Z up, origin at
 * the body's centre on the hip roll axes. One leg (front right) is modelled;
 * the assembly makes the other three from it. Sizes and the positions that
 * matter are expressions of variables, so a link length, the servo or the
 * printing clearance can change later.
 *
 * Each lesson starts where the ones it needs ended (`setup`, built by
 * `replay`): only their steps that change the document are replayed.
 * Removes always name the part they cut (merge_scope), because every part
 * lives in the same Component and a cut would otherwise go through every
 * part in its way, including the servo stand-in.
 */
import type { Document, Feature } from "../../doc/types";
import type { CoachTarget, LessonUi } from "../coach";
import { ADD_ELEMENT, feats, fullyDefined, mm, param, sketchGeom, variableExpr } from "./checks";
import type { DemoCall, DemoContext, Lesson, LessonStep } from "./types";

// ---------------------------------------------------------------- numbers from the layout (front right leg, zero pose)

/** Pitch axis from the body's centre along X, leg plane from the centreline, femur length (the variables' values). */
const HIP_X = 123.7;
const LEG_Y = 78;
const FEMUR_L = 110;
/** The pitch servo is the knee servo moved up the femur and in to the hip bracket (its horn on the femur's inner face). */
const PITCH_SERVO_AT: [number, number, number] = [0, 48.7, FEMUR_L];

// ---------------------------------------------------------------- reading the document

const named = (d: Document, kind: string, name: string): Feature | undefined => feats(d, kind).find((f) => f.name === name);
const has = (d: Document, kind: string, name: string) => !!named(d, kind, name);
const missing = (d: Document, list: [string, string][]) => {
  const gone = list.filter(([k, n]) => !has(d, k, n)).map(([, n]) => n);
  return gone.length ? `Still to make: ${gone.join(", ")}.` : null;
};
const hasVars = (d: Document, ...names: string[]) => names.every((n) => variableExpr(d, n) !== undefined);
const missingVars = (d: Document, ...names: string[]) => {
  const gone = names.filter((n) => variableExpr(d, n) === undefined);
  return gone.length ? `Variables still to add: ${gone.join(", ")}.` : null;
};
const usesVar = (f: Feature | undefined, key: string, v: string) => new RegExp(`\\b${v}\\b`).test(param(f, key) ?? "");
/** A sketch's dimensions as stored, for "is this driven by a variable" checks. */
const sketchUses = (f: Feature | undefined, v: string) => JSON.stringify(sketchGeom(f)?.constraints ?? []).includes(v);

type Parts = Record<string, Record<string, unknown>>;
function partProps(d: Document): Parts {
  const t = Object.values(d.tabs).find((x) => x.kind.type === "part_studio");
  return ((t?.kind as { collections?: Record<string, Parts> } | undefined)?.collections?.parts ?? {}) as Parts;
}
const partNamed = (d: Document, name: string) => Object.values(partProps(d)).find((p) => p?.name === name);
const partIs = (d: Document, name: string, key: string, value: unknown) => partNamed(d, name)?.[key] === value;
const madeBy = (d: Document) => Object.values(partProps(d)).map((p) => String(p?.made_by ?? ""));

// The assembly
interface Inst {
  id: string;
  name: string;
  fixed: boolean;
  transform: number[];
}
interface MateRow {
  id: string;
  name: string;
  kind: string;
  limits?: { min?: number; max?: number }[];
}
const asmTab = (d: Document) => Object.values(d.tabs).find((t) => t.kind.type === "assembly");
function coll<T>(d: Document, name: string): T[] {
  const t = asmTab(d);
  return t && t.kind.type === "assembly" ? (Object.values(t.kind.collections?.[name] ?? {}) as T[]) : [];
}
const instances = (d: Document) => coll<Inst>(d, "instances");
const inst = (d: Document, name: string) => instances(d).find((i) => i.name === name);
const mates = (d: Document, kind?: string) => coll<MateRow>(d, "mates").filter((m) => !kind || m.kind === kind);
const limited = (d: Document) => mates(d, "revolute").filter((m) => (m.limits ?? []).some((l) => l.min != null && l.max != null));
const turned = (i: Inst | undefined) => !!i && (Math.abs(i.transform[0] - 1) > 0.05 || Math.abs(i.transform[10] - 1) > 0.05);
const asmArg = (c: DemoContext, name: string) => asmTab(c.doc)?.id ?? name;
const bomTab = (d: Document) => Object.values(d.tabs).find((t) => t.kind.type === "bom");
const bomProps = (d: Document) => {
  const t = bomTab(d);
  return t && t.kind.type === "bom" ? (Object.values(t.kind.collections?.properties ?? {}) as Record<string, unknown>[]) : [];
};
const drawTab = (d: Document) => Object.values(d.tabs).find((t) => t.kind.type === "drawing");
const drawingViews = (d: Document) => {
  const t = drawTab(d);
  const sheets = t && t.kind.type === "drawing" ? (Object.values(t.kind.collections?.sheets ?? {}) as { views?: unknown[] }[]) : [];
  return sheets.flatMap((s) => s.views ?? []).length;
};

// ---------------------------------------------------------------- demo helpers

const setVar = (name: string, value: string): DemoCall => ({ tool: "set_variable", args: { name, value } });
const fid = (c: DemoContext, kind: string, name: string) => named(c.doc, kind, name)?.id ?? name;
/** A part made by a New extrude (or revolve, loft) has that feature's id. */
const bodyRef = (c: DemoContext, name: string, kind = "extrude") => `body:${fid(c, kind, name)}`;
const plane = (name: string, reference: string, offset: string): DemoCall => ({ tool: "add_plane", args: { method: "offset", reference: [reference], offset, name } });
const regions = (c: DemoContext, i: number) => ((c.results[i] as { regions?: { ref: string }[] } | undefined)?.regions ?? []).map((r) => r.ref);
const points = (c: DemoContext, i: number) => ((c.results[i] as { points?: { ref: string; handle?: string }[] } | undefined)?.points ?? []).map((p) => p.ref);
const found = (c: DemoContext, i: number, key: "edges" | "faces") => ((c.results[i] as Record<string, { ref: string }[] | undefined> | undefined)?.[key] ?? []).map((x) => x.ref);
interface PartRow {
  id: string;
  name?: string;
}
const partsIn = (c: DemoContext, i: number): PartRow[] => (c.results[i] as { parts?: PartRow[] } | undefined)?.parts ?? [];
/** Part ids by name from a list_bodies result (the manufacturing checks know parts by id). */
const idsOf = (c: DemoContext, i: number, ...names: string[]) => partsIn(c, i).filter((p) => names.includes(p.name ?? "")).map((p) => p.id);
/** Pins a sketch point at (x, z) on a sketch whose x is world X and y world Z (Front, its offsets, a -Y face). */
const placeAt = (pt: string, x: string, z: string | null) => [
  { type: "horizontal_distance", a: "origin", b: pt, value: x },
  z === null ? { type: "horizontal", a: "origin", b: pt } : { type: "vertical_distance", a: "origin", b: pt, value: z },
];
/** A face of a feature, found on the real model (the step's next result). */
const faceOf = (kind: string, feature: string, facing: string, sort = facing): DemoCall => ({
  tool: "find_faces",
  args: (c: DemoContext) => ({ feature: fid(c, kind, feature), facing, type: "plane", sort, limit: 1 }),
});
/** The current Component's steps that change the document, for a later lesson's setup. */
const replay = (...steps: LessonStep[][]): LessonStep[] => steps.flat().filter((s) => s.kind !== "read" && !!s.demo?.length && !s.demo.some((c) => "click" in c || "command" in c));

// ---------------------------------------------------------------- coach marks

const btn = (name: string): CoachTarget => ({ selector: "button", name });
const VARIABLES: CoachTarget = { selector: "[data-dock-button]", name: "Variables", side: "left" };
const SKETCH_ON_FRONT: CoachTarget[] = [{ selector: ".tree li", name: "Front", side: "right" }, btn("Sketch on Front")];
const SKETCH_ON_TOP: CoachTarget[] = [{ selector: ".tree li", name: "Top", side: "right" }, btn("Sketch on Top")];
const PARTS: CoachTarget = { selector: '[role="tree"][aria-label="Parts"]', side: "right" };
const DFM: CoachTarget[] = [{ selector: '[data-dock-panel="dfm"]' }, { selector: "[data-dock-button]", name: /Design checks|Manufacturability|DFM/i, side: "left" }];
const asmTabTarget = (name: string): CoachTarget => ({ selector: ".tab[data-tab-id]", name, side: "right" });
const STUDIO_TAB: CoachTarget = { selector: ".tab[data-tab-id]", name: /^Component/, side: "right" };
const JOINTS: CoachTarget = { selector: '[role="tab"]', name: /^Joints/ };
const openAssembly = (name: string): LessonStep => ({
  title: "Open the assembly",
  hint: `Click  in the Document list on the left.`,
  body: "Everything so far was built with the assembly tools while the Component was open. The tab shows the instances, the mates and the Joints panel where you can drive them yourself.",
  target: asmTabTarget(name),
  done: (_d: Document, ui: LessonUi) => ui.visible({ selector: ".tab[data-tab-id][aria-selected=\"true\"]", name }),
  demo: [{ click: asmTabTarget(name) }],
});
const interferenceStep = (body: string): LessonStep => ({
  title: "Check interference",
  hint: "Press Interference in the toolbar and read the list of overlapping pairs.",
  body,
  target: btn("Interference"),
  done: (_d, ui) => ui.visible({ selector: ".dt-interference" }),
  demo: [{ command: "assembly.interference" }],
});

// ================================================================ 1. the brief and a master layout

const L1: LessonStep[] = [
  {
    title: "The brief",
    hint: "Read the requirements, then start.",
    body: "RD-12 is a quadruped that walks: 12 Waveshare ST3215 bus servos (12 V, 30 kg·cm), an ESP32-S3, a 3S 5000 mAh LiPo, and every structural part printed in PETG with TPU feet. Targets: under 2.5 kg with the battery, the hip about 250 mm off the ground, and a model clean enough to export to a simulator and walk there before anything is printed.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Architecture and the frame you design in",
    hint: "Note the axes: X forward, Y to the left, Z up, origin in the body's centre on the hip roll axes.",
    body: "Each leg has three joints: hip roll (about X, swings the leg sideways), hip pitch and knee (both about Y, swing it fore and aft). Every joint axis is a servo's output axis, so the servos decide where the parts go. Agree one frame before you draw anything: every part, the assembly and the robot export share it, and a simulator expects exactly this convention (REP 103).",
    kind: "read",
    done: () => false,
  },
  {
    title: "Size the body: body_l, body_w, pan_h, seam_z",
    hint: "Open Variables on the right-hand rail and add body_l = 200 mm, body_w = 104 mm, pan_h = 52 mm and seam_z = 6 mm.",
    body: "Start with the numbers the whole design hangs on, as variables, before any geometry. The belly pan is 200 × 104 mm and 52 mm deep; the top shell sits on it at a seam 6 mm above the hip axes. Naming them now means a change later is one edit, not a hunt through sketches.",
    target: VARIABLES,
    done: (d) => hasVars(d, "body_l", "body_w", "pan_h", "seam_z"),
    diagnose: (d) => missingVars(d, "body_l", "body_w", "pan_h", "seam_z"),
    demo: [setVar("body_l", "200 mm"), setVar("body_w", "104 mm"), setVar("pan_h", "52 mm"), setVar("seam_z", "6 mm")],
  },
  {
    title: "Place the hips: hip_x, hip_y, leg_y",
    hint: "Add hip_x = 123.7 mm (pitch axes from the centre along X), hip_y = 33 mm (roll axes from the centreline) and leg_y = 78 mm (each leg's middle plane).",
    body: "The pitch axes sit 247.4 mm apart, just beyond the belly pan's ends, so the hip brackets and pitch servos hang outside it. The roll servos live inside the pan, 33 mm either side of the centreline. leg_y = 78 mm sets the track (the feet's spacing across the robot): wider is steadier when it rolls, narrower is lighter and cheaper on hip torque.",
    target: VARIABLES,
    done: (d) => hasVars(d, "hip_x", "hip_y", "leg_y"),
    diagnose: (d) => missingVars(d, "hip_x", "hip_y", "leg_y"),
    demo: [setVar("hip_x", "123.7 mm"), setVar("hip_y", "33 mm"), setVar("leg_y", "78 mm")],
  },
  {
    title: "Link lengths: femur_l, tibia_l, foot_d, femur_t",
    hint: "Add femur_l = 110 mm, tibia_l = 130 mm, foot_d = 28 mm and femur_t = 44 mm.",
    body: "femur_l is pitch axis to knee axis and tibia_l knee axis to the foot's centre: the robot's kinematics in two numbers. Longer links take longer strides but need more torque, since torque is force times lever arm. femur_t is the femur's thickness across the leg: the knee servo (32 mm) has to fit inside it.",
    target: VARIABLES,
    done: (d) => hasVars(d, "femur_l", "tibia_l", "foot_d", "femur_t"),
    diagnose: (d) => missingVars(d, "femur_l", "tibia_l", "foot_d", "femur_t"),
    demo: [setVar("femur_l", "110 mm"), setVar("tibia_l", "130 mm"), setVar("foot_d", "28 mm"), setVar("femur_t", "44 mm")],
  },
  {
    title: "Draw the leg as a skeleton",
    hint: "Sketch on Front, name it Layout: a construction polyline from the pitch axis (123.7, 0) straight down to the knee and the foot. Dimension it with hip_x, femur_l and tibia_l, both segments vertical.",
    body: "A layout sketch is the design's skeleton: lines for links, points for joints, all construction so it never becomes a region. Parts are designed against it, and moving it shows at once what a new link length does. On Front, the sketch's x is world X and its y is world Z, so the leg hangs in -y.",
    target: SKETCH_ON_FRONT,
    done: (d) => {
      const f = named(d, "sketch", "Layout");
      return !!f && sketchUses(f, "femur_l") && sketchUses(f, "tibia_l");
    },
    diagnose: (d) => (has(d, "sketch", "Layout") ? "Dimension the two segments with femur_l and tibia_l." : "No sketch named Layout yet."),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "plane:front",
          name: "Layout",
          entities: [{ type: "polyline", id: "leg", points: [[HIP_X, 0], [HIP_X, -FEMUR_L], [HIP_X, -240]], closed: false, construction: true }],
          constraints: [
            ...placeAt("leg.v1", "hip_x", null),
            { type: "vertical", line: "leg.e1" },
            { type: "vertical", line: "leg.e2" },
            { type: "length", line: "leg.e1", value: "femur_l", name: "femur" },
            { type: "length", line: "leg.e2", value: "tibia_l", name: "tibia" },
          ],
        },
      },
    ],
  },
  {
    title: "Add the foot and the ground",
    hint: "In Layout, add a construction circle of diameter foot_d on the end of the tibia, and a horizontal construction line tangent to its bottom: the ground.",
    body: "The ground line gives the number everything else is checked against: hip height = femur_l + tibia_l + foot_d / 2 = 254 mm at zero pose. With the belly pan's floor 46 mm under the hip axes, the body clears the ground by about 208 mm standing, and still by about 100 mm in a deep crouch.",
    target: SKETCH_ON_FRONT,
    done: (d) => sketchUses(named(d, "sketch", "Layout"), "foot_d"),
    diagnose: (d) => (has(d, "sketch", "Layout") ? "Add the foot circle (diameter foot_d) on the tibia's end." : "Draw the Layout sketch first."),
    demo: [
      {
        tool: "edit_sketch",
        args: {
          sketch: "Layout",
          add_entities: [
            { type: "circle", id: "foot", center: [HIP_X, -240], diameter: "foot_d", construction: true },
            { type: "line", id: "ground", from: [60, -254], to: [190, -254], construction: true },
          ],
          add_constraints: [
            { type: "coincident", a: "foot.center", b: "leg.v3" },
            { type: "horizontal", line: "ground" },
            { type: "tangent", a: "ground", b: "foot" },
          ],
        },
      },
    ],
  },
  {
    title: "Add the body's side outline",
    hint: "In Layout, add a construction rectangle body_l wide and pan_h tall, centred on the Y axis, its top on the seam (seam_z above the origin).",
    body: "Seen from the side, the pan ends at x = 100 mm and the pitch axis is 23.7 mm beyond it: the hip bracket and pitch servo sit outside the pan, under the top shell's overhang. Drawing the body in the layout makes that relationship visible before any part exists.",
    target: SKETCH_ON_FRONT,
    done: (d) => sketchUses(named(d, "sketch", "Layout"), "body_l"),
    diagnose: (d) => (has(d, "sketch", "Layout") ? "Add the body rectangle, body_l wide." : "Draw the Layout sketch first."),
    demo: [
      {
        tool: "edit_sketch",
        args: {
          sketch: "Layout",
          add_entities: [{ type: "rectangle", id: "body", center: [0, -20], width: "body_l", height: "pan_h", construction: true }],
          add_constraints: [
            { type: "symmetric", a: "body.top_left", b: "body.top_right", line: "y_axis" },
            { type: "vertical_distance", a: "origin", b: "body.top_left", value: "seam_z" },
          ],
        },
      },
    ],
  },
  {
    title: "The torque budget",
    hint: "Read the numbers, then check them against the layout.",
    body: "An ST3215 stalls at 30 kg·cm, 2.94 N·m. RD-12 weighs about 2.4 kg with its battery; trotting on two legs, each carries about 12 N. With the foot 80 mm ahead of the knee in a crouch the knee needs about 1 N·m, a third of stall, which is what the walking simulation measured (0.97 N·m peak). Keep static torque under half of stall: servos heat up, and the margin is what lets the robot recover from a stumble.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Top layout: the support polygon",
    hint: "Sketch on Top, name it Footprint: a construction rectangle 2 × hip_x long and 2 × leg_y wide, centred on the origin. Its corners are the feet.",
    body: "Seen from above, the feet make the support polygon. Standing on four feet the centre of mass must stay inside it; trotting on two diagonal feet it must stay near the diagonal, so keep the heavy battery in the middle. A wider track (leg_y) makes roll stability easier at the cost of hip torque.",
    target: SKETCH_ON_TOP,
    done: (d) => sketchUses(named(d, "sketch", "Footprint"), "leg_y"),
    diagnose: (d) => (has(d, "sketch", "Footprint") ? "Dimension the rectangle with hip_x and leg_y." : "No sketch named Footprint yet."),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "plane:top",
          name: "Footprint",
          entities: [{ type: "rectangle", id: "feet", center: [0, 0], width: "2 * hip_x", height: "2 * leg_y", construction: true, fixed: true }],
        },
      },
    ],
  },
];

// ================================================================ 2. the servo stand-in

const SERVO_VARS: LessonStep = {
  title: "The datasheet as variables",
  hint: "Add servo_l = 45.2 mm, servo_w = 24.7 mm, servo_h = 32 mm, axis_off = 10.1 mm, horn_d = 19.2 mm and horn_pcd = 14 mm.",
  body: "From Waveshare's drawing: a 45.2 × 24.7 mm case, 32 mm between its two main faces, the output axis 10.1 mm from the output end, a Ø19.2 mm metal horn with four M3 tapped holes on a 14 mm pitch circle. Measure one real servo with calipers too: vendors change suppliers, and the drawing is not always the part you get.",
  target: VARIABLES,
  done: (d) => hasVars(d, "servo_l", "servo_w", "servo_h", "axis_off", "horn_d", "horn_pcd"),
  diagnose: (d) => missingVars(d, "servo_l", "servo_w", "servo_h", "axis_off", "horn_d", "horn_pcd"),
  demo: [setVar("servo_l", "45.2 mm"), setVar("servo_w", "24.7 mm"), setVar("servo_h", "32 mm"), setVar("axis_off", "10.1 mm"), setVar("horn_d", "19.2 mm"), setVar("horn_pcd", "14 mm")],
};
const GAP_VAR: LessonStep = {
  title: "The clearance as a variable: gap = 0.25 mm",
  hint: "Add gap = 0.25 mm in Variables.",
  body: "Every pocket round the servo will be the servo's size plus gap on each side. 0.25 mm is a good start for PETG on a 0.4 mm nozzle; print the tolerance coupon first, and if the test pocket is tight on your printer, change this one number and every pocket in the robot follows.",
  target: VARIABLES,
  done: (d) => hasVars(d, "gap"),
  demo: [setVar("gap", "0.25 mm")],
};

const L2: LessonStep[] = [
  {
    title: "Model the parts you buy",
    hint: "Read why, then start.",
    body: "Every pocket, horn interface and screw hole in RD-12 is designed around the servo, so the servo comes first: a stand-in with the real envelope and interfaces (case, output axis, horn, its holes, the boss on the back), not its gears. A stand-in drawn from the datasheet is checked by interference later and gives the robot export a realistic mass.",
    kind: "read",
    done: () => false,
  },
  SERVO_VARS,
  {
    title: "A plane through the knee servo's middle",
    hint: "Click Plane, Offset from Front by leg_y + femur_t / 2 - servo_h / 2, and name it Knee servo plane.",
    body: "The stand-in is modelled where the knee servo will sit, in the front right femur: its horn face flush with the femur's outer face (leg_y + femur_t / 2 = 100 mm out), so the 32 mm case runs from y = -100 to -68. A plane at its middle lets one symmetric extrude make it.",
    target: btn("Plane"),
    done: (d) => has(d, "plane", "Knee servo plane"),
    demo: [plane("Knee servo plane", "plane:front", "leg_y + femur_t / 2 - servo_h / 2")],
  },
  {
    title: "Sketch the case, placed by the knee axis",
    hint: "On Knee servo plane, draw a rectangle servo_w wide and servo_l tall; place its centre at hip_x along X and its bottom edge axis_off below the knee (femur_l down).",
    body: "Place the case from its output axis, because the axis is the joint: the case hangs off it, 10.1 mm to the output end and 35.1 mm to the other. The servo stands output end down, so the horn sits at the knee and the case runs up inside the femur.",
    target: btn("Rectangle"),
    done: (d) => {
      const f = named(d, "sketch", "Servo case");
      return !!f && sketchUses(f, "servo_l") && fullyDefined(f);
    },
    diagnose: (d) => (has(d, "sketch", "Servo case") ? "Size it with servo_w and servo_l and place it from hip_x and femur_l, so it is fully defined." : "No sketch named Servo case yet."),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "Knee servo plane",
          name: "Servo case",
          entities: [{ type: "rectangle", id: "case", center: [HIP_X, -97.5], width: "servo_w", height: "servo_l" }],
          constraints: [
            { type: "horizontal_distance", a: "origin", b: "case.center", value: "hip_x" },
            { type: "vertical_distance", a: "origin", b: "case.bottom_left", value: "-femur_l - axis_off" },
          ],
        },
      },
    ],
  },
  {
    title: "Extrude the case, servo_h, symmetric",
    hint: "Extrude the rectangle, End type Symmetric, depth servo_h, as a New part. Name the part ST3215 servo.",
    body: "Symmetric about its middle plane, the case lands exactly between y = -68 and -100. A New part, not merged into anything: a bought part is never one body with a printed one.",
    target: btn("Extrude"),
    done: (d) => usesVar(named(d, "extrude", "Servo"), "depth", "servo_h") && !!partNamed(d, "ST3215 servo"),
    diagnose: (d) => (has(d, "extrude", "Servo") ? "Name the part ST3215 servo in the Parts list." : "Extrude the case by servo_h, symmetric."),
    demo: [
      { tool: "get_feature", args: { feature: "Servo case" } },
      { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], end: "symmetric", depth: "servo_h", name: "Servo" } },
      { tool: "set_part", args: { part: "${1.feature.id}", name: "ST3215 servo" } },
    ],
  },
  {
    title: "Add the horn on the knee axis",
    hint: "Plane Horn plane: Offset from Front by leg_y + femur_t / 2. On it, a circle of diameter horn_d on the knee axis; extrude it 4.7 mm outward, Add, merged with the servo only.",
    body: "The horn is the output: everything the servo drives bolts to its face, 4.7 mm proud of the case. Its centre is the joint axis, so the tibia's horn interface and the assembly's knee joint are both placed from this one point.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Horn"),
    demo: [
      plane("Horn plane", "plane:front", "leg_y + femur_t / 2"),
      {
        tool: "create_sketch",
        args: {
          plane: "Horn plane",
          name: "Horn sketch",
          entities: [{ type: "circle", id: "horn", center: [HIP_X, -FEMUR_L], diameter: "horn_d" }],
          constraints: placeAt("horn.center", "hip_x", "-femur_l"),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: [`\${1.regions.0.ref}`], operation: "add", depth: "4.7 mm", merge_scope: [bodyRef(c, "Servo")], name: "Horn" }) },
    ],
  },
  {
    title: "Four M3 tapped holes on PCD 14",
    hint: "Sketch on the horn's face: a bolt circle of 4 holes, Ø2.5, on pitch diameter horn_pcd, centred on the axis. Extrude-remove them 4 mm deep, merged with the servo only.",
    body: "Ø2.5 is the M3 tap drill: the metal horn's holes are tapped, so the screws go through the printed part into the horn. Waveshare warns that a screw reaching more than 3.5 mm into the horn touches the case and stalls the servo; the 4 mm holes here make that limit visible when you choose screw lengths.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Horn holes"),
    demo: [
      faceOf("extrude", "Horn", "-Y"),
      {
        tool: "create_sketch",
        args: {
          plane: "${0.faces.0.ref}",
          name: "Horn holes sketch",
          entities: [{ type: "bolt_circle", id: "holes", center: [HIP_X, -FEMUR_L], pitch_diameter: "horn_pcd", count: 4, hole_diameter: 2.5 }],
          constraints: placeAt("holes.center", "hip_x", "-femur_l"),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 1), operation: "remove", depth: "4 mm", merge_scope: [bodyRef(c, "Servo")], name: "Horn holes" }) },
    ],
  },
  {
    title: "The boss on the back face",
    hint: "Plane Idler plane: Offset from Front by leg_y + femur_t / 2 - servo_h - 1.5 mm. On it a Ø10 mm circle on the knee axis, extruded 1.5 mm toward the case (Add, servo only).",
    body: "The ST3215 has a round boss on its idler (back) face, round the axis. It is easy to miss on a datasheet and it is exactly what makes a printed pocket too shallow: a stand-in without it would pass every check and the real servo would not seat. Model what touches your parts.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Idler boss"),
    demo: [
      plane("Idler plane", "plane:front", "leg_y + femur_t / 2 - servo_h - 1.5 mm"),
      {
        tool: "create_sketch",
        args: {
          plane: "Idler plane",
          name: "Idler boss sketch",
          entities: [{ type: "circle", id: "boss", center: [HIP_X, -FEMUR_L], diameter: 10 }],
          constraints: placeAt("boss.center", "hip_x", "-femur_l"),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: [`\${1.regions.0.ref}`], operation: "add", depth: "1.5 mm", merge_scope: [bodyRef(c, "Servo")], name: "Idler boss" }) },
    ],
  },
  {
    title: "Give it the servo's real mass",
    hint: "In the Parts list, set the ST3215 servo's density to 1.7 g/cm³.",
    body: "A solid stand-in has the case's volume, not the servo's mass. About 36 cm³ at 1.7 g/cm³ gives roughly 62 g, close to the real servo: weigh yours and adjust. The robot export computes each link's mass and inertia from these numbers, and 12 servos are a third of the robot's weight, so a wrong servo mass is a wrong simulation.",
    target: PARTS,
    needsKernel: true,
    done: (d) => partNamed(d, "ST3215 servo")?.density === 1.7,
    demo: [{ tool: "set_part", args: (c: DemoContext) => ({ part: fid(c, "extrude", "Servo"), density: 1.7 }) }],
  },
  {
    title: "Fits for printed parts",
    hint: "Read, then add the clearance variable.",
    body: "A printer makes holes and pockets slightly small and bosses slightly big (the nozzle squashes plastic outward). So a pocket is the part's size plus a clearance per side: about 0.2–0.3 mm for a sliding fit in PETG, 0 to -0.05 mm for a press fit such as a 608 bearing (Ø22.05 seat for a Ø22 bearing). Never guess: print a coupon with the real pockets and holes and measure it.",
    kind: "read",
    done: () => false,
  },
  GAP_VAR,
];

// ================================================================ 3. the hip bracket

const L3: LessonStep[] = [
  {
    title: "What the hip bracket does",
    hint: "Read, then start.",
    body: "The bracket bolts to the roll servo's horn (roll axis along X, 33 mm off the centreline) and carries the pitch servo, whose axis runs along Y at x = hip_x. It is an L: a back plate on the roll horn and a side plate behind the pitch servo's back face. Every load from the leg passes through it, twisting it about the roll axis.",
    kind: "read",
    done: () => false,
  },
  {
    title: "The back plate, on the roll horn",
    hint: "Plane Bracket back: Offset from Right by 107.5 mm. On it, a 34.7 × 53 mm rectangle centred at (-32.65, 12.5); extrude it 7 mm, Symmetric, as a New part named Hip bracket.",
    body: "On a plane offset from Right, the sketch's x is world Y and its y is world Z. The plate runs from x = 104 (the roll horn's face) to 111 mm, and covers the roll axis at (y -33, z 0) with room for the screws round it. 7 mm of PETG at 4 walls is stiff enough for the roll joint's clamp.",
    target: btn("Extrude"),
    done: (d) => has(d, "extrude", "Hip bracket"),
    demo: [
      plane("Bracket back", "plane:right", "107.5 mm"),
      { tool: "create_sketch", args: { plane: "Bracket back", name: "Back plate sketch", entities: [{ type: "rectangle", id: "back", center: [-32.65, 12.5], width: 34.7, height: 53, fixed: true }] } },
      { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], end: "symmetric", depth: "7 mm", name: "Hip bracket" } },
      { tool: "set_part", args: { part: "${2.feature.id}", name: "Hip bracket" } },
    ],
  },
  {
    title: "The side plate, behind the pitch servo",
    hint: "Plane Bracket side: Offset from Front by 17.3 mm. On it a 36 × 53 mm rectangle centred at (122, 12.5); extrude it 4 mm, Symmetric, Add, merged with the bracket.",
    body: "The pitch servo stands output end down with its back face at y = -19.3, so the plate runs y -15.3 to -19.3 and x 104 to 140 (the servo is 24.7 wide round x = 123.7). The servo's side clears the back plate by 0.35 mm: tight, and the interference check will prove it is not touching.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Side plate"),
    demo: [
      plane("Bracket side", "plane:front", "17.3 mm"),
      { tool: "create_sketch", args: { plane: "Bracket side", name: "Side plate sketch", entities: [{ type: "rectangle", id: "side", center: [122, 12.5], width: 36, height: 53, fixed: true }] } },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${1.regions.0.ref}"], end: "symmetric", depth: "4 mm", operation: "add", merge_scope: [bodyRef(c, "Hip bracket")], name: "Side plate" }) },
    ],
  },
  {
    title: "Round the vertical edges, inside corner included",
    hint: "Fillet the bracket's vertical edges, 3 mm (Skip edges that fail on).",
    body: "The inside corner of an L is where it cracks: bending concentrates stress in a sharp corner, and in a print the layers meet there too. A 3 mm fillet spreads the stress and gives the slicer a smooth path. The outside corners are rounded for hands and for the top shell's bays.",
    target: btn("Fillet"),
    needsKernel: true,
    done: (d) => has(d, "fillet", "Bracket rounds"),
    demo: [
      { tool: "find_edges", args: (c: DemoContext) => ({ body: bodyRef(c, "Hip bracket"), along: "z" }) },
      { tool: "add_fillet", args: (c: DemoContext) => ({ edges: found(c, 0, "edges"), radius: 3, skip_failing: true, name: "Bracket rounds" }) },
    ],
  },
  {
    title: "Roll joint: 4 × M3 on PCD 14, counterbored",
    hint: "Sketch four points on the back plate's inner face (x = 111) round the roll axis (y -33, z 0), 7 mm out on the axes. Hole: Counterbore, Drilled Ø3.3, counterbore Ø6.5 × 2, Through all.",
    body: "The screws go through the plate into the horn's tapped holes. Ø3.3 clears an M3 in a print (3.2 is tight, 3.4 sloppy). M3 × 10 button heads in a Ø6.5 × 2 counterbore leave 3 mm of thread in the horn, under Waveshare's 3.5 mm limit, and keep the heads below the face the pitch servo sits beside.",
    target: btn("Hole"),
    needsKernel: true,
    done: (d) => feats(d, "hole").some((f) => f.name === "Roll joint holes"),
    demo: [
      faceOf("extrude", "Hip bracket", "+X", "-X"),
      {
        tool: "create_sketch",
        args: {
          plane: "${0.faces.0.ref}",
          name: "Roll joint points",
          entities: [
            { type: "point", id: "r1", at: [-26, 0] },
            { type: "point", id: "r2", at: [-40, 0] },
            { type: "point", id: "r3", at: [-33, 7] },
            { type: "point", id: "r4", at: [-33, -7] },
          ],
        },
      },
      {
        tool: "add_hole",
        args: (c: DemoContext) => ({ points: points(c, 1), style: "counterbore", type: "drilled", diameter: 3.3, cbore_diameter: 6.5, cbore_depth: 2, end: "through_all", name: "Roll joint holes" }),
      },
    ],
  },
  {
    title: "Pitch servo: M2 pilots and the boss relief",
    hint: "On Bracket side, sketch four Ø2.4 circles at x 113.45 / 133.95 and z 8.3 / 32.75, and a Ø10.5 circle on the pitch axis (123.7, 0). Extrude-remove them Symmetric 10 mm, bracket only.",
    body: "The ST3215 has no flanges: it is held by M2 self-tapping screws into Ø1.6 pilots in its back face, ±10.25 mm across and 8.3 / 32.75 mm up from the axis. Ø2.4 clears an M2 in the plate. The Ø10.5 hole is for the servo's back boss you modelled: without it the servo would stand 1.5 mm off the plate.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Pitch servo holes"),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "Bracket side",
          name: "Pitch servo holes sketch",
          entities: [
            ...[113.45, 133.95].flatMap((x, i) => [8.3, 32.75].map((z, j) => ({ type: "circle", id: `m${i}${j}`, center: [x, z], diameter: 2.4, fixed: true }))),
            { type: "circle", id: "relief", center: [HIP_X, 0], diameter: 10.5, fixed: true },
          ],
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 0), operation: "remove", end: "symmetric", depth: "10 mm", merge_scope: [bodyRef(c, "Hip bracket")], name: "Pitch servo holes" }) },
    ],
  },
  {
    title: "Material: PETG",
    hint: "In the Parts list, set Hip bracket's material to PETG.",
    body: "PETG over PLA for a walking robot: it is tougher (it bends before it snaps), keeps its strength in a warm servo bay, and creeps less under a constant screw clamp. The mass now follows from the volume: about 20 g solid, a little less printed at 30 % infill with 4 walls.",
    target: PARTS,
    needsKernel: true,
    done: (d) => partIs(d, "Hip bracket", "material", "PETG"),
    demo: [{ tool: "set_part", args: (c: DemoContext) => ({ part: fid(c, "extrude", "Hip bracket"), material: "PETG" }) }],
  },
  {
    title: "Say it is 3D printed",
    hint: "Open Design checks on the right-hand rail and set Hip bracket's process to 3D print (FDM).",
    body: "Declaring the process turns on the FDM rules (minimum walls, holes, overhangs) and shows it in the BOM. Print the bracket on its side, the side plate flat on the bed: the plate's layers then run along its length, and the roll screws pull across the layers, not apart.",
    target: DFM,
    needsKernel: true,
    done: (d) => madeBy(d).includes("fdm"),
    demo: [
      { tool: "list_bodies", args: {} },
      { tool: "set_dfm_profile", args: (c: DemoContext) => ({ processes: Object.fromEntries(partsIn(c, 0).filter((p) => p.name === "Hip bracket").map((p) => [p.id, "fdm"])) }) },
    ],
  },
  {
    title: "Check it for printing",
    hint: "In Design checks, press Check and look through what it finds.",
    body: "Read the findings rather than chasing a clean list: a Ø2.4 hole flagged as small for FDM is right here, because the M2 self-tapper is meant to bite. Fix what is wrong, waive what is intended, and say why.",
    kind: "read",
    target: DFM,
    done: () => false,
    demo: [{ command: "panel.dfm" }, { tool: "list_bodies", args: {} }, { tool: "run_dfm", args: (c: DemoContext) => ({ parts: idsOf(c, 0, "Hip bracket"), tier: "cheap" }) }],
  },
  {
    title: "What is simplified here",
    hint: "Compare with the real bracket, then go on.",
    body: "The RD-12 bracket is the same L (33.7 × 36.85 × 52.1 mm, here 36 × 34.7 × 53) with a cable window for the servo connector and a Ø7 access hole for the horn's centre screw. Add them the same way: a sketch on a plate, a remove extrude limited to the bracket.",
    kind: "read",
    done: () => false,
  },
];

// ================================================================ 4. the femur

const L4: LessonStep[] = [
  {
    title: "What the femur carries",
    hint: "Read, then start.",
    body: "The femur is the longest lever in the leg: clamped to the pitch servo's horn at the top, holding the knee servo in a pocket at the bottom. The foot's force times its distance bends it, most at the top, so material near the hip is worth more than material in the middle of the web.",
    kind: "read",
    done: () => false,
  },
  {
    title: "The leg plane",
    hint: "Click Plane, Offset from Front by leg_y, name it Leg plane.",
    body: "The leg's middle plane, 78 mm from the centreline: femur, tibia and foot are all centred on it, so symmetric extrudes from it keep them lined up. Change leg_y and the whole leg moves.",
    target: btn("Plane"),
    done: (d) => has(d, "plane", "Leg plane"),
    demo: [plane("Leg plane", "plane:front", "leg_y")],
  },
  {
    title: "Sketch the femur from axis to axis",
    hint: "On Leg plane, a slot 45 mm wide, femur_l long between centres, vertical, its top end on the pitch axis (hip_x, 0).",
    body: "A slot's two end centres are the femur's two joints, so the outline is built on the axes themselves: the rounded ends give the same material all round each joint, which is what a part that turns about them needs. Its length is femur_l, so the knee moves when femur_l does.",
    target: SKETCH_ON_FRONT,
    done: (d) => {
      const f = named(d, "sketch", "Femur sketch");
      return !!f && sketchUses(f, "femur_l") && fullyDefined(f);
    },
    diagnose: (d) => (has(d, "sketch", "Femur sketch") ? "Make it femur_l long and pin its top end on the pitch axis." : "No sketch named Femur sketch yet."),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "Leg plane",
          name: "Femur sketch",
          entities: [{ type: "slot", id: "femur", center: [HIP_X, -55], length: "femur_l", width: 45, angle: 90 }],
          constraints: [...placeAt("femur.end", "hip_x", null), { type: "vertical", a: "femur.start", b: "femur.end" }],
        },
      },
    ],
  },
  {
    title: "Extrude it femur_t, symmetric",
    hint: "Extrude the slot by femur_t, Symmetric, New part; name the part Femur.",
    body: "44 mm across the leg holds the 32 mm knee servo with walls round it. Symmetric about the leg plane keeps the femur centred on the leg whatever femur_t becomes.",
    target: btn("Extrude"),
    done: (d) => usesVar(named(d, "extrude", "Femur"), "depth", "femur_t"),
    diagnose: (d) => (has(d, "extrude", "Femur") ? "Use femur_t as the depth." : "Extrude the slot as Femur."),
    demo: [
      { tool: "get_feature", args: { feature: "Femur sketch" } },
      { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], end: "symmetric", depth: "femur_t", name: "Femur" } },
      { tool: "set_part", args: { part: "${1.feature.id}", name: "Femur" } },
    ],
  },
  {
    title: "Round the silhouette, R4",
    hint: "Fillet the femur's outline edges on both faces, 4 mm.",
    body: "Fillet the outline now, before the pockets cut into it: fillets on a simple body rebuild reliably, and later cuts simply trim them. Round edges also spread the load where a fall lands, and print cleaner than sharp ones.",
    target: btn("Fillet"),
    needsKernel: true,
    done: (d) => has(d, "fillet", "Femur rounds"),
    demo: [
      { tool: "find_edges", args: (c: DemoContext) => ({ feature: fid(c, "extrude", "Femur") }) },
      { tool: "add_fillet", args: (c: DemoContext) => ({ edges: found(c, 0, "edges"), radius: 4, skip_failing: true, name: "Femur rounds" }) },
    ],
  },
  {
    title: "The knee servo pocket",
    hint: "Sketch on the femur's outer face (-Y): a rectangle servo_w + 2 × gap by servo_l + 2 × gap, placed like the servo. Extrude-remove servo_h + gap deep, femur only.",
    body: "Size a pocket from the part it holds, never from a number: servo plus gap each side, 25.2 × 45.7 mm, and servo_h + gap deep so the floor sits 0.25 mm past the case. On a -Y face the sketch's x is world X and its y world Z, as on Front. Limit the cut to the femur, or it would also carve the servo sitting in it.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Knee pocket"),
    demo: [
      faceOf("extrude", "Femur", "-Y"),
      {
        tool: "create_sketch",
        args: {
          plane: "${0.faces.0.ref}",
          name: "Knee pocket sketch",
          entities: [{ type: "rectangle", id: "pocket", center: [HIP_X, -97.5], width: "servo_w + 2 * gap", height: "servo_l + 2 * gap" }],
          constraints: [
            { type: "horizontal_distance", a: "origin", b: "pocket.center", value: "hip_x" },
            { type: "vertical_distance", a: "origin", b: "pocket.bottom_left", value: "-femur_l - axis_off - gap" },
          ],
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${1.regions.0.ref}"], operation: "remove", depth: "servo_h + gap", merge_scope: [bodyRef(c, "Femur")], name: "Knee pocket" }) },
    ],
  },
  {
    title: "Relief for the servo's back boss",
    hint: "On the pocket's floor, a Ø10.5 circle on the knee axis, cut 1.5 mm deeper (femur only).",
    body: "The boss on the servo's back face is 1.5 mm tall: without a relief the servo stands proud of the floor and its horn no longer lines up with the tibia. Ø10.5 is the Ø10 boss plus clearance.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Boss relief"),
    demo: [
      faceOf("extrude", "Knee pocket", "-Y", "+Y"),
      {
        tool: "create_sketch",
        args: {
          plane: "${0.faces.0.ref}",
          name: "Boss relief sketch",
          entities: [{ type: "circle", id: "relief", center: [HIP_X, -FEMUR_L], diameter: 10.5 }],
          constraints: placeAt("relief.center", "hip_x", "-femur_l"),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${1.regions.0.ref}"], operation: "remove", depth: "1.5 mm", merge_scope: [bodyRef(c, "Femur")], name: "Boss relief" }) },
    ],
  },
  {
    title: "A 608 bearing seat on the inner face",
    hint: "On the femur's inner face (+Y), a Ø22.05 circle on the knee axis, cut 7 mm deep (femur only). On a +Y face the sketch's x runs along -X: place it at -hip_x.",
    body: "The tibia is a fork: one arm on the servo's horn, the other on a stub axle in a 608-2RS bearing (8 × 22 × 7) on this side. Supporting the knee on both sides takes the bending off the servo's own output bearing, which is not made for side loads. Ø22.05 is a light press for a Ø22 bearing in PETG: confirm it on the coupon.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Bearing seat"),
    demo: [
      faceOf("extrude", "Femur", "+Y"),
      {
        tool: "create_sketch",
        args: {
          plane: "${0.faces.0.ref}",
          name: "Bearing seat sketch",
          entities: [{ type: "circle", id: "seat", center: [-HIP_X, -FEMUR_L], diameter: 22.05 }],
          constraints: placeAt("seat.center", "-hip_x", "-femur_l"),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${1.regions.0.ref}"], operation: "remove", depth: "7 mm", merge_scope: [bodyRef(c, "Femur")], name: "Bearing seat" }) },
    ],
  },
  {
    title: "The pitch horn interface: head bore and clamp",
    hint: "On the outer face, a Ø20.5 circle on the pitch axis, cut femur_t - 6 mm deep. Then on the inner face, a bolt circle of 4 × Ø3.3 on horn_pcd and a Ø7 centre hole, cut 6 mm (femur only).",
    body: "The femur clamps the pitch horn with a 6 mm floor: M3 × 12 screws through the floor go 3 mm into the horn. The Ø20.5 bore from outside lets a driver reach them (a long 2.5 mm key, 38 mm down) and the Ø7 hole reaches the horn's centre screw. The holes sit on the axes, like the horn's.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Head bore") && has(d, "extrude", "Pitch horn holes"),
    diagnose: (d) => missing(d, [["extrude", "Head bore"], ["extrude", "Pitch horn holes"]]),
    demo: [
      faceOf("extrude", "Femur", "-Y"),
      { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Head bore sketch", entities: [{ type: "circle", id: "bore", center: [HIP_X, 0], diameter: 20.5 }], constraints: placeAt("bore.center", "hip_x", null) } },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${1.regions.0.ref}"], operation: "remove", depth: "femur_t - 6 mm", merge_scope: [bodyRef(c, "Femur")], name: "Head bore" }) },
      faceOf("extrude", "Femur", "+Y"),
      {
        tool: "create_sketch",
        args: {
          plane: "${3.faces.0.ref}",
          name: "Pitch horn holes sketch",
          entities: [
            { type: "bolt_circle", id: "pitch", center: [-HIP_X, 0], pitch_diameter: "horn_pcd", count: 4, hole_diameter: 3.3 },
            { type: "circle", id: "access", center: [-HIP_X, 0], diameter: 7 },
          ],
          constraints: [...placeAt("pitch.center", "-hip_x", null), { type: "coincident", a: "access.center", b: "pitch.center" }],
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 4), operation: "remove", depth: "6 mm", merge_scope: [bodyRef(c, "Femur")], name: "Pitch horn holes" }) },
    ],
  },
  {
    title: "Lighten the web",
    hint: "On Leg plane, a slot 18 mm wide from 31 mm under the pitch axis, femur_l - 84 mm long, vertical. Extrude-remove it Symmetric, femur_t + 2 mm, femur only.",
    body: "In bending, the outer walls carry the load and the middle of the web carries little, so a window there saves mass where it costs least stiffness. Its rounded ends matter: a sharp-cornered window would start a crack at the root of the femur's head, where the bending is greatest. Its length follows femur_l, so it never runs into the pocket.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Lightening"),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "Leg plane",
          name: "Lightening sketch",
          entities: [{ type: "slot", id: "win", center: [HIP_X, -44], length: "femur_l - 84 mm", width: 18, angle: 90 }],
          constraints: [...placeAt("win.end", "hip_x", "-31 mm"), { type: "vertical", a: "win.start", b: "win.end" }],
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${0.regions.0.ref}"], operation: "remove", end: "symmetric", depth: "femur_t + 2 mm", merge_scope: [bodyRef(c, "Femur")], name: "Lightening" }) },
    ],
  },
  {
    title: "Material and print orientation",
    hint: "Set Femur's material to PETG in the Parts list.",
    body: "Print the femur on its side, outer face down and pocket opening up: the layers then run along the femur, so bending loads them along their length instead of peeling them apart. It needs tree supports under the rounded silhouette, and a 5 mm brim, because its contact patch is small for its height.",
    target: PARTS,
    needsKernel: true,
    done: (d) => partIs(d, "Femur", "material", "PETG"),
    demo: [{ tool: "set_part", args: (c: DemoContext) => ({ part: fid(c, "extrude", "Femur"), material: "PETG" }) }],
  },
];

// ================================================================ 5. the tibia and the TPU foot

const L5: LessonStep[] = [
  {
    title: "A fork round the femur",
    hint: "Read, then start.",
    body: "The tibia straddles the femur's lower end: its outer arm bolts to the knee servo's horn, its inner arm carries a stub axle in the femur's 608 bearing. Below the femur a bridge joins the arms and a slim shin runs down to the foot. Each arm clears the femur by 4.7 mm, the horn's height, so nothing rubs as the knee turns.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Sketch the tibia from knee to ankle",
    hint: "On Leg plane: a Ø30 circle on the knee axis and a slot 14 mm wide, tibia_l - 4 mm long, hanging vertically from it.",
    body: "Again the outline is built on the axis: the Ø30 head gives the horn interface room, and the slot narrows to 14 mm so its end sits well inside the Ø28 foot, with walls round it. Its length follows tibia_l from the knee, which itself follows femur_l.",
    target: SKETCH_ON_FRONT,
    done: (d) => sketchUses(named(d, "sketch", "Tibia sketch"), "tibia_l"),
    diagnose: (d) => (has(d, "sketch", "Tibia sketch") ? "Make the slot tibia_l - 8 mm long." : "No sketch named Tibia sketch yet."),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "Leg plane",
          name: "Tibia sketch",
          entities: [
            { type: "slot", id: "tib", center: [HIP_X, -173], length: "tibia_l - 4 mm", width: 14, angle: 90 },
            { type: "circle", id: "head", center: [HIP_X, -FEMUR_L], diameter: 30 },
          ],
          constraints: [...placeAt("tib.end", "hip_x", "-femur_l"), { type: "vertical", a: "tib.start", b: "tib.end" }, { type: "coincident", a: "head.center", b: "tib.end" }],
        },
      },
    ],
  },
  {
    title: "Extrude it the fork's full width",
    hint: "Extrude all its regions, Symmetric, femur_t + 2 × 4.7 mm + 2 × 6 mm, New part named Tibia.",
    body: "65.4 mm: the femur, a horn's height of clearance each side and a 6 mm arm each side. Making one solid and cutting the fork out of it keeps both arms exactly symmetric about the leg plane.",
    target: btn("Extrude"),
    done: (d) => has(d, "extrude", "Tibia"),
    demo: [
      { tool: "get_feature", args: { feature: "Tibia sketch" } },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 0), end: "symmetric", depth: "femur_t + 2 * 4.7 mm + 2 * 6 mm", name: "Tibia" }) },
      { tool: "set_part", args: { part: "${1.feature.id}", name: "Tibia" } },
    ],
  },
  {
    title: "Cut the fork",
    hint: "Plane Leg section: Offset from Right by hip_x. On it a rectangle femur_t + 9.4 mm wide, centred at y = -78, from z -150 to -60. Extrude-remove Symmetric 40 mm, tibia only.",
    body: "On a plane offset from Right the sketch's x is world Y. The window leaves two 6 mm arms and a solid bridge from z -150 down. The bridge must clear the femur's round end (22.5 mm round the knee) through the knee's whole travel: it sits 40 mm below the axis.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Fork"),
    demo: [
      plane("Leg section", "plane:right", "hip_x"),
      { tool: "create_sketch", args: { plane: "Leg section", name: "Fork sketch", entities: [{ type: "rectangle", id: "win", center: [-LEG_Y, -105], width: "femur_t + 9.4 mm", height: 90, fixed: true }] } },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${1.regions.0.ref}"], operation: "remove", end: "symmetric", depth: "40 mm", merge_scope: [bodyRef(c, "Tibia")], name: "Fork" }) },
    ],
  },
  {
    title: "Slim the shin",
    hint: "On Leg section, two rectangles from z -160 down, one each side of a 16 mm shin centred at y = -78. Extrude-remove Symmetric 40 mm, tibia only.",
    body: "Below the bridge the shin only carries the foot: 16 × 14 mm of PETG is plenty, and every gram at the end of the leg costs knee torque and speed, since its inertia grows with the square of its distance from the joint.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Shin"),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "Leg section",
          name: "Shin sketch",
          entities: [
            { type: "rectangle", id: "inner", corner: [-70, -400], width: 40, height: 240, fixed: true },
            { type: "rectangle", id: "outer", corner: [-126, -400], width: 40, height: 240, fixed: true },
          ],
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 0), operation: "remove", end: "symmetric", depth: "40 mm", merge_scope: [bodyRef(c, "Tibia")], name: "Shin" }) },
    ],
  },
  {
    title: "The knee horn interface",
    hint: "On the tibia's outer face (-Y): a bolt circle of 4 × Ø3.3 on horn_pcd and a Ø7 centre hole, on the knee axis. Extrude-remove 6 mm, tibia only.",
    body: "The same pattern as the horn: on the axes, on PCD 14. M3 × 12 cap screws through the 6 mm arm reach 3 mm into the horn's threads. The arm's inner face sits on the horn's face, so the horn's height is also the arm's clearance from the femur.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Knee horn holes"),
    demo: [
      faceOf("extrude", "Tibia", "-Y"),
      {
        tool: "create_sketch",
        args: {
          plane: "${0.faces.0.ref}",
          name: "Knee horn holes sketch",
          entities: [
            { type: "bolt_circle", id: "knee", center: [HIP_X, -FEMUR_L], pitch_diameter: "horn_pcd", count: 4, hole_diameter: 3.3 },
            { type: "circle", id: "access", center: [HIP_X, -FEMUR_L], diameter: 7 },
          ],
          constraints: [...placeAt("knee.center", "hip_x", "-femur_l"), { type: "coincident", a: "access.center", b: "knee.center" }],
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 1), operation: "remove", depth: "6 mm", merge_scope: [bodyRef(c, "Tibia")], name: "Knee horn holes" }) },
    ],
  },
  {
    title: "The stub axle into the bearing",
    hint: "Plane Idler arm: Offset from Front by leg_y - femur_t / 2 - 4.7 mm. On it a Ø8 circle on the knee axis, extruded 11.7 mm toward the femur, Add, tibia only.",
    body: "Ø8 is the 608's bore. The axle crosses the 4.7 mm gap and runs the bearing's full 7 mm width: a bearing supported over only part of its width tilts. Printed axles are fine at this load; for a heavier robot, use a steel dowel pressed into the arm.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Stub axle"),
    demo: [
      plane("Idler arm", "plane:front", "leg_y - femur_t / 2 - 4.7 mm"),
      {
        tool: "create_sketch",
        args: {
          plane: "Idler arm",
          name: "Stub axle sketch",
          entities: [{ type: "circle", id: "axle", center: [HIP_X, -FEMUR_L], diameter: 8 }],
          constraints: placeAt("axle.center", "hip_x", "-femur_l"),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: ["${1.regions.0.ref}"], operation: "add", depth: "4.7 mm + 7 mm", merge_scope: [bodyRef(c, "Tibia")], name: "Stub axle" }) },
    ],
  },
  {
    title: "A ball foot with a collar, made at the origin",
    hint: "Sketch on Front, against the Z axis: an arc of radius foot_d / 2 from the bottom up to x = 13, then a Ø26 collar up to z = 12 and back down the axis. Revolve it about the Z axis as a New part named Foot.",
    body: "A ball touches the ground at one point whatever the leg's angle, which is what a walking controller and a simulator assume (the simulation's foot is a 14 mm sphere). The collar matters for printing: a shin pushed straight into a bare ball leaves knife-edge walls where it enters, which Design checks flags; through a flat collar the walls stay over 2 mm. Modelling at the origin, about a real axis, is simpler; the next step moves it.",
    target: btn("Revolve"),
    done: (d) => has(d, "revolve", "Foot"),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "plane:front",
          name: "Foot sketch",
          entities: [
            { type: "arc", id: "fa", center: [0, 0], radius: "foot_d / 2", start_angle: -90, end_angle: 21.79 },
            { type: "polyline", id: "fl", points: [[13, 5.196], [13, 12], [0, 12], [0, -14]], closed: false },
          ],
          constraints: [
            { type: "coincident", a: "fa.center", b: "origin" },
            { type: "coincident", a: "fa.end", b: "fl.v1" },
            { type: "coincident", a: "fa.start", b: "fl.v4" },
            { type: "vertical", line: "fl.e1" },
            { type: "horizontal", line: "fl.e2" },
            { type: "vertical", line: "fl.e3" },
            { type: "vertical", a: "origin", b: "fl.v3" },
            { type: "horizontal_distance", a: "fl.v3", b: "fl.v2", value: "13 mm", name: "collar" },
            { type: "vertical_distance", a: "origin", b: "fl.v3", value: "12 mm" },
          ],
        },
      },
      { tool: "add_revolve", args: { profiles: ["${0.regions.0.ref}"], axis: ["axis:z"], name: "Foot" } },
      { tool: "set_part", args: { part: "${1.feature.id}", name: "Foot" } },
    ],
  },
  {
    title: "Move the foot to the end of the leg",
    hint: "Transform the Foot: Δx hip_x, Δy -leg_y, Δz -(femur_l + tibia_l).",
    body: "Typing the variables, not 123.7, -78 and -240, keeps the foot on the end of the leg when a link length changes. A transform is a feature like any other, so its numbers can be expressions.",
    target: btn("Transform"),
    needsKernel: true,
    done: (d) => has(d, "transform", "Foot to ankle"),
    demo: [{ tool: "add_transform", args: (c: DemoContext) => ({ bodies: [bodyRef(c, "Foot", "revolve")], dx: "hip_x", dy: "-leg_y", dz: "-(femur_l + tibia_l)", name: "Foot to ankle" }) }],
  },
  {
    title: "A socket for the shin",
    hint: "Boolean, Subtract: target Foot, tool Tibia, Keep tools on.",
    body: "Subtracting the tibia from the foot leaves a socket that is exactly the shin's end: TPU 95A stretches over it and grips. Keep tools, or the tibia is consumed. For a press fit in a rigid material you would offset the socket; a flexible foot is its own clearance.",
    target: btn("Boolean"),
    needsKernel: true,
    done: (d) => feats(d, "boolean").some((f) => f.name === "Foot socket"),
    demo: [
      { tool: "list_bodies", args: {} },
      {
        tool: "add_boolean",
        args: (c: DemoContext) => {
          const id = (n: string) => partsIn(c, 0).find((p) => p.name === n)?.id ?? n;
          return { operation: "subtract", targets: [`body:${id("Foot")}`], tools: [`body:${id("Tibia")}`], keep_tools: true, name: "Foot socket" };
        },
      },
    ],
  },
  {
    title: "Materials: PETG tibia, TPU foot",
    hint: "In the Parts list, set Tibia to PETG and Foot to TPU 95A.",
    body: "Print the TPU foot upside down and slowly (30–40 mm/s); it grips the floor and takes the shock of each step. The tibia prints standing up, with supports under the bridge and the stub axle. The Parts list shows solid masses (the tibia about 50 g); printed at 30 % infill it is less, and the print check estimates it. The lighter the end of the leg, the faster the knee can swing it.",
    target: PARTS,
    needsKernel: true,
    done: (d) => partIs(d, "Tibia", "material", "PETG") && partIs(d, "Foot", "material", "TPU 95A"),
    demo: [
      { tool: "set_part", args: (c: DemoContext) => ({ part: fid(c, "extrude", "Tibia"), material: "PETG" }) },
      { tool: "set_part", args: (c: DemoContext) => ({ part: fid(c, "revolve", "Foot"), material: "TPU 95A" }) },
    ],
  },
];

// ================================================================ 6. the belly pan

/** The four roll servo bays, front and rear, left and right: centres along X and Y. */
const BAYS = [1, -1].flatMap((sx) => [1, -1].map((sy) => [sx, sy] as const));

const L6: LessonStep[] = [
  {
    title: "What the body has to do",
    hint: "Read, then start.",
    body: "The belly pan is the robot's ground link: the four roll servos stand upright in bays at its ends, their horns out through the end walls; the battery lies under them; the electronics go on top. The top shell closes it at the seam with screws into heat-set inserts. Everything is printed, so every face needs a way to be printed.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Model the pan as a block",
    hint: "Plane Pan floor: Offset from Top by seam_z - pan_h. On it, a centred rectangle body_l × body_w; extrude it pan_h up as a New part named Belly pan.",
    body: "Box first, detail later: one sketch and one extrude make the envelope from four variables. The floor plane is an expression, so the pan's top stays on the seam when pan_h changes.",
    target: btn("Extrude"),
    done: (d) => usesVar(named(d, "extrude", "Belly pan"), "depth", "pan_h"),
    diagnose: (d) => (has(d, "extrude", "Belly pan") ? "Extrude it by pan_h." : "Extrude the block as Belly pan."),
    demo: [
      plane("Pan floor", "plane:top", "seam_z - pan_h"),
      { tool: "create_sketch", args: { plane: "Pan floor", name: "Pan sketch", entities: [{ type: "rectangle", id: "pan", center: [0, 0], width: "body_l", height: "body_w", fixed: true }] } },
      { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: "pan_h", name: "Belly pan" } },
      { tool: "set_part", args: { part: "${2.feature.id}", name: "Belly pan" } },
    ],
  },
  {
    title: "Round the corners, R4",
    hint: "Fillet the pan's four vertical edges, 4 mm.",
    body: "Round the outside before you shell: the shell then gives rounded inside corners with an even 2.5 mm wall. Keep the radius small here: the servo pockets break out through the end walls 6.4 mm from the sides, so a large corner radius curves into them and leaves a sliver too thin to print: at R10, Design checks finds 0.45 mm walls there. R4 keeps the straight end wall past the pockets.",
    target: btn("Fillet"),
    needsKernel: true,
    done: (d) => has(d, "fillet", "Pan corners"),
    demo: [
      { tool: "find_edges", args: (c: DemoContext) => ({ feature: fid(c, "extrude", "Belly pan"), along: "z" }) },
      { tool: "add_fillet", args: (c: DemoContext) => ({ edges: found(c, 0, "edges"), radius: 4, name: "Pan corners" }) },
    ],
  },
  {
    title: "Shell it from the top, 2.5 mm",
    hint: "Shell the pan, removing its top face, 2.5 mm thick.",
    body: "2.5 mm is six 0.4 mm perimeters: solid walls with no infill, which is what you want in a shell that carries the hips. Thinner walls flex when the robot lands; thicker ones only add mass.",
    target: btn("Shell"),
    needsKernel: true,
    done: (d) => has(d, "shell", "Pan shell"),
    demo: [faceOf("extrude", "Belly pan", "+Z"), { tool: "add_shell", args: { faces: ["${0.faces.0.ref}"], thickness: "2.5 mm", name: "Pan shell" } }],
  },
  {
    title: "Shelves for the roll servos",
    hint: "Plane Shelf plane: Offset from Top by -(axis_off + gap + 3 mm). Sketch four 33.6 × 29.6 mm rectangles at x ±80.8, y ±32.2; extrude them up to the seam (seam_z + axis_off + gap + 3 mm), Add, pan only.",
    body: "Each roll servo stands output end down with its axis on z = 0, so its case bottom is axis_off below the axis. A shelf 3 mm under that holds it, and leaves 30 mm of clear floor below for the battery to slide under the servos. The shelves touch the end walls, so they print as part of the pan.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Servo shelves"),
    demo: [
      plane("Shelf plane", "plane:top", "-(axis_off + gap + 3 mm)"),
      {
        tool: "create_sketch",
        args: {
          plane: "Shelf plane",
          name: "Shelves sketch",
          entities: BAYS.map(([sx, sy], i) => ({ type: "rectangle", id: `s${i}`, center: [sx * 80.8, sy * 32.2], width: 33.6, height: 29.6, fixed: true })),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 1), operation: "add", depth: "seam_z + axis_off + gap + 3 mm", merge_scope: [bodyRef(c, "Belly pan")], name: "Servo shelves" }) },
    ],
  },
  {
    title: "Pockets for the roll servos, out through the end walls",
    hint: "Plane Bay floor: Offset from Top by -(axis_off + gap). Four rectangles 35.95 mm long at x ±85.03, servo_w + 2 × gap wide at y ±hip_y; extrude-remove them 20 mm up, pan only.",
    body: "The servo drops in from the top and its horn comes out through the end wall to meet the hip bracket. The pocket is the servo plus gap; it runs from the servo's back face (x 67.05) out past the wall (x 103) so the wall is cut through. Width follows servo_w and gap: change either and all four bays follow.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Servo bays"),
    demo: [
      plane("Bay floor", "plane:top", "-(axis_off + gap)"),
      {
        tool: "create_sketch",
        args: {
          plane: "Bay floor",
          name: "Bays sketch",
          entities: BAYS.map(([sx, sy], i) => ({ type: "rectangle", id: `b${i}`, center: [sx * 85.025, sy * 33], width: 35.95, height: "servo_w + 2 * gap", fixed: true })),
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 1), operation: "remove", depth: "20 mm", merge_scope: [bodyRef(c, "Belly pan")], name: "Servo bays" }) },
    ],
  },
  {
    title: "Reliefs for the servos' back bosses",
    hint: "Planes at x = ±67.05 (Offset from Right). On each, Ø10.5 circles on the roll axes (y ±33, z 0); extrude-remove Symmetric 3.5 mm, pan only.",
    body: "Same boss, same fix as in the femur: each roll servo's back face sits against the shelf's wall, and its 1.5 mm boss needs a hole there. An interference check would have found it; designing it in from the stand-in means it never has to.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => feats(d, "extrude").filter((f) => f.name.startsWith("Boss reliefs")).length >= 2,
    demo: [1, -1].flatMap((sx, k): DemoCall[] => [
      plane(sx > 0 ? "Front bay wall" : "Rear bay wall", "plane:right", `${sx * 67.05} mm`),
      { tool: "create_sketch", args: { plane: sx > 0 ? "Front bay wall" : "Rear bay wall", name: `Boss reliefs sketch ${k + 1}`, entities: [1, -1].map((sy, j) => ({ type: "circle", id: `r${j}`, center: [sy * 33, 0], diameter: 10.5, fixed: true })) } },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, k * 3 + 1), operation: "remove", end: "symmetric", depth: "3.5 mm", merge_scope: [bodyRef(c, "Belly pan")], name: `Boss reliefs ${k + 1}` }) },
    ]),
  },
  {
    title: "Screw bosses for the top shell",
    hint: "On Pan floor, six Ø9 circles at x -60 / 0 / 60, y ±45.5; extrude them pan_h up, Add, pan only.",
    body: "The top shell is screwed down into the pan at six points. The bosses touch the side walls so they print as part of them and stiffen them; 9 mm round a 4 mm insert hole leaves 2.5 mm of wall, enough for the insert to melt into without bursting the boss.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Screw bosses"),
    demo: [
      {
        tool: "create_sketch",
        args: { plane: "Pan floor", name: "Bosses sketch", entities: [-60, 0, 60].flatMap((x, i) => [45.5, -45.5].map((y, j) => ({ type: "circle", id: `c${i}${j}`, center: [x, y], diameter: 9, fixed: true }))) },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 0), operation: "add", depth: "pan_h", merge_scope: [bodyRef(c, "Belly pan")], name: "Screw bosses" }) },
    ],
  },
  {
    title: "Holes for M3 heat-set inserts",
    hint: "Sketch six points on the seam face over the bosses' centres; Hole: Drilled Ø4.0, Blind 6 mm.",
    body: "A brass M3 insert (Ø4.6 × 5.7) is pressed in hot: it melts its way into a Ø4.0 hole and the plastic flows into its knurls. The hole is a little deeper than the insert so the melted plastic has somewhere to go. Inserts take many more screw cycles than threads cut into plastic, which matters on a robot you will open often.",
    target: btn("Hole"),
    needsKernel: true,
    done: (d) => feats(d, "hole").some((f) => f.name === "Insert holes"),
    demo: [
      { tool: "find_faces", args: (c: DemoContext) => ({ body: bodyRef(c, "Belly pan"), facing: "+Z", type: "plane", sort: "+Z", limit: 1 }) },
      {
        tool: "create_sketch",
        args: { plane: "${0.faces.0.ref}", name: "Insert points", entities: [-60, 0, 60].flatMap((x, i) => [45.5, -45.5].map((y, j) => ({ type: "point", id: `p${i}${j}`, at: [x, y] }))) },
      },
      { tool: "add_hole", args: (c: DemoContext) => ({ points: points(c, 1), type: "drilled", diameter: 4, end: "blind", depth: 6, name: "Insert holes" }) },
    ],
  },
  {
    title: "Battery rails",
    hint: "Plane Inner floor: Offset from Top by seam_z - pan_h + 2.5 mm. Two 140 × 3 mm rectangles at y ±25.5; extrude them 6 mm up, Add, pan only.",
    body: "A 3S 5000 mAh pack is about 138 × 47 × 26 mm. Two rails 48 mm apart keep it centred, under the servo shelves, low and in the middle where its 350 g helps stability most. A strap over it (not modelled here) holds it down.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Battery rails"),
    demo: [
      plane("Inner floor", "plane:top", "seam_z - pan_h + 2.5 mm"),
      { tool: "create_sketch", args: { plane: "Inner floor", name: "Rails sketch", entities: [25.5, -25.5].map((y, j) => ({ type: "rectangle", id: `r${j}`, center: [0, y], width: 140, height: 3, fixed: true })) } },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 1), operation: "add", depth: "6 mm", merge_scope: [bodyRef(c, "Belly pan")], name: "Battery rails" }) },
    ],
  },
  {
    title: "Material: PETG",
    hint: "Set Belly pan's material to PETG in the Parts list.",
    body: "Print it stood on an end wall: the walls then go up in clean layers and only the screw bosses' undersides and the end-wall openings need support. Flat on its floor it would need support under every shelf. It is the heaviest printed part, about 240 g.",
    target: PARTS,
    needsKernel: true,
    done: (d) => partIs(d, "Belly pan", "material", "PETG"),
    demo: [{ tool: "set_part", args: (c: DemoContext) => ({ part: fid(c, "extrude", "Belly pan"), material: "PETG" }) }],
  },
];

// ================================================================ 7. the top shell

const L7: LessonStep[] = [
  {
    title: "A shell that lets the hips move",
    hint: "Read, then start.",
    body: "The top shell closes the body from the seam up and gives the robot its look. It overhangs the pan's ends to cover the hip brackets, so it must leave room for them to move: the bays are the space a hip sweeps through its roll range, plus clearance.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Size it: shell_l, shell_w, shell_h",
    hint: "Add shell_l = 260 mm, shell_w = 109.4 mm and shell_h = 53 mm in Variables.",
    body: "260 mm covers the pitch servos at x ±136; 109.4 mm is a little wider than the pan so the seam steps inward and hides the print's first layers.",
    target: VARIABLES,
    done: (d) => hasVars(d, "shell_l", "shell_w", "shell_h"),
    diagnose: (d) => missingVars(d, "shell_l", "shell_w", "shell_h"),
    demo: [setVar("shell_l", "260 mm"), setVar("shell_w", "109.4 mm"), setVar("shell_h", "53 mm")],
  },
  {
    title: "The base profile on the seam",
    hint: "Plane Seam: Offset from Top by seam_z. On it a slot (stadium) shell_l - shell_w long between centres, shell_w wide, along X.",
    body: "Two profiles of the same kind (a stadium at each end) loft smoothly, with no twist: a loft joins matching edges, so profiles with the same number of edges give the cleanest surface.",
    target: btn("Plane"),
    done: (d) => sketchUses(named(d, "sketch", "Shell base"), "shell_l"),
    demo: [
      plane("Seam", "plane:top", "seam_z"),
      { tool: "create_sketch", args: { plane: "Seam", name: "Shell base", entities: [{ type: "slot", id: "base", center: [0, 0], length: "shell_l - shell_w", width: "shell_w", fixed: true }] } },
    ],
  },
  {
    title: "The top profile",
    hint: "Plane Shell top: Offset from Top by seam_z + shell_h. On it a stadium 130 mm between centres, 90 mm wide.",
    body: "Narrower and shorter at the top gives the sloped sides of a body, and the slope helps: sides that lean in less than 45° print without support. 90 mm wide still clears the roll servos' tops (z 35) inside the shell.",
    target: btn("Plane"),
    done: (d) => has(d, "sketch", "Shell crown"),
    demo: [
      plane("Shell top", "plane:top", "seam_z + shell_h"),
      { tool: "create_sketch", args: { plane: "Shell top", name: "Shell crown", entities: [{ type: "slot", id: "crown", center: [0, 0], length: 130, width: 90, fixed: true }] } },
    ],
  },
  {
    title: "Loft the shell's form",
    hint: "Loft from Shell base to Shell crown as a New part; name it Top shell.",
    body: "A loft blends the profiles into one smooth form; with only two it is a ruled-looking taper, and a third profile in between would bulge it. Check the result with curvature or zebra stripes if the surface will be seen.",
    target: btn("Loft"),
    done: (d) => has(d, "loft", "Top shell"),
    demo: [
      { tool: "get_feature", args: { feature: "Shell base" } },
      { tool: "get_feature", args: { feature: "Shell crown" } },
      { tool: "add_loft", args: { profiles: ["${0.regions.0.ref}", "${1.regions.0.ref}"], name: "Top shell" } },
      { tool: "set_part", args: { part: "${2.feature.id}", name: "Top shell" } },
    ],
  },
  {
    title: "Hollow it with an inner loft",
    hint: "Two inner profiles: on a plane at seam_z - 1 mm a stadium shell_l - shell_w long and shell_w - 5 mm wide; on a plane at seam_z + shell_h - 2.5 mm a stadium 130 × 85 mm. Loft them as a New part (the core), then Boolean, Subtract: target Top shell, tool the core.",
    body: "Shell offsets every face of a part, and on lofted faces the kernel's offset can fail outright. The dependable way to hollow a freeform is a second loft 2.5 mm inside the first, subtracted. Loft it as its own part and subtract it from the shell only: a Remove loft would also cut the pan and the hip brackets in its way. Start it 1 mm below the seam so it opens the bottom cleanly instead of meeting the bottom face exactly, which a Boolean handles badly.",
    target: [btn("Loft"), btn("Boolean")],
    needsKernel: true,
    done: (d) => feats(d, "boolean").some((f) => f.name === "Hollow" && param(f, "operation") === "subtract"),
    demo: [
      plane("Below seam", "plane:top", "seam_z - 1 mm"),
      { tool: "create_sketch", args: { plane: "Below seam", name: "Inner base", entities: [{ type: "slot", id: "ib", center: [0, 0], length: "shell_l - shell_w", width: "shell_w - 5 mm", fixed: true }] } },
      plane("Inner top", "plane:top", "seam_z + shell_h - 2.5 mm"),
      { tool: "create_sketch", args: { plane: "Inner top", name: "Inner crown", entities: [{ type: "slot", id: "ic", center: [0, 0], length: 130, width: 85, fixed: true }] } },
      { tool: "add_loft", args: { profiles: ["${1.regions.0.ref}", "${3.regions.0.ref}"], name: "Core" } },
      {
        tool: "add_boolean",
        args: (c: DemoContext) => ({ operation: "subtract", targets: [bodyRef(c, "Top shell", "loft")], tools: [`body:${(c.results[4] as { feature?: { id: string } }).feature?.id ?? "Core"}`], name: "Hollow" }),
      },
    ],
  },
  {
    title: "Cut the shoulder bays",
    hint: "Sketch on Top: four rectangles from x ±100 to ±140 and |y| 5 to 60. Extrude-remove them 45 mm up, Top shell only.",
    body: "A hip bracket and pitch servo reach 43 mm from the roll axis; rolled ±10° they sweep sideways by 43 × sin 10° ≈ 7.5 mm, and up to z ≈ 43. The bays clear that envelope with a couple of millimetres to spare, leaving a 10 mm spine in the middle. Limit the cut to the shell: the brackets and femurs are in this Component too.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Shoulder bays"),
    demo: [
      {
        tool: "create_sketch",
        args: { plane: "plane:top", name: "Bays", entities: BAYS.map(([sx, sy], i) => ({ type: "rectangle", id: `bay${i}`, center: [sx * 120, sy * 32.5], width: 40, height: 55, fixed: true })) },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 0), operation: "remove", depth: "45 mm", merge_scope: [bodyRef(c, "Top shell", "loft")], name: "Shoulder bays" }) },
    ],
  },
  {
    title: "Vents over the electronics",
    hint: "Sketch on Top: a 30 × 6 mm slot at (-28, 0) across the robot, patterned 5 times 14 mm apart along X. Extrude-remove 80 mm up, Top shell only.",
    body: "The servo bus adapter and the buck converter get warm. Slots across the top let warm air out where it rises. A sketch pattern keeps them as one sketch whose count and spacing can change, and 6 mm slots bridge cleanly when the shell is printed.",
    target: btn("Extrude"),
    needsKernel: true,
    done: (d) => has(d, "extrude", "Vents"),
    demo: [
      {
        tool: "create_sketch",
        args: {
          plane: "plane:top",
          name: "Vents sketch",
          entities: [{ type: "slot", id: "v", center: [-28, 0], length: 24, width: 6, angle: 90, fixed: true }],
          operations: [{ type: "linear_pattern", id: "row", of: ["v"], direction: "x", count: 5, spacing: 14 }],
        },
      },
      { tool: "add_extrude", args: (c: DemoContext) => ({ profiles: regions(c, 0), operation: "remove", depth: "80 mm", merge_scope: [bodyRef(c, "Top shell", "loft")], name: "Vents" }) },
    ],
  },
  {
    title: "Material: PETG",
    hint: "Set Top shell's material to PETG in the Parts list.",
    body: "Print it stood on its tail end: its sloped sides then need almost no support, and the bays' undersides become short bridges. Lying on its seam it would need support under the whole crown. Expect about 135 g.",
    target: PARTS,
    needsKernel: true,
    done: (d) => partIs(d, "Top shell", "material", "PETG"),
    demo: [{ tool: "set_part", args: (c: DemoContext) => ({ part: fid(c, "loft", "Top shell"), material: "PETG" }) }],
  },
  {
    title: "Section it to see the walls",
    hint: "Open Section and slide the plane through the body.",
    body: "A section shows what the outside hides: the pan's 2.5 mm walls, the shelves with their pockets, the bosses, and the gap between the shell and the roll servos' tops. Look for walls that thin out where a loft slopes, and for anything that cannot be reached by a screwdriver.",
    kind: "read",
    target: btn("Section"),
    done: () => false,
    demo: [{ command: "panel.section" }],
  },
];

// ================================================================ 8. one leg on the bench

const LEG_ASM = "Leg test";
const insertAt = (tab: string, part: string, name: string, pose: Record<string, unknown> = {}): DemoCall => ({
  tool: "insert_instance",
  args: (c: DemoContext) => ({ tab: asmArg(c, tab), part_studio: c.tab, part, name, ...pose }),
});
/** A connector by numbers at a joint, in world coordinates (every part sits where it was modelled). */
const at3 = (instance: string, origin: number[], z_axis: number[]) => ({ instance, origin, z_axis, world: true });
const fasten = (tab: string, name: string, a: ReturnType<typeof at3>, b: string): DemoCall => ({
  tool: "add_mate",
  args: (c: DemoContext) => ({ tab: asmArg(c, tab), kind: "fastened", name, a, b: { instance: b }, as_built: true }),
});
const joint = (tab: string, name: string, a: ReturnType<typeof at3> | ((c: DemoContext) => string), b: string, limits: { min: number; max: number }): DemoCall => ({
  tool: "add_mate",
  args: (c: DemoContext) => ({ tab: asmArg(c, tab), kind: "revolute", name, a: typeof a === "function" ? a(c) : a, b: { instance: b }, as_built: true, limits }),
});
interface Conn {
  id: string;
  instance: string;
  origin: number[];
}
/** The connector made on the bracket at the pitch axis (the connector step). */
const pitchConnector = (c: DemoContext) => {
  const b = inst(c.doc, "Hip bracket");
  return coll<Conn>(c.doc, "connectors").find((k) => k.instance === b?.id && Math.abs(k.origin[1] + 56) < 0.01)?.id ?? "pitch connector";
};

const L8: LessonStep[] = [
  {
    title: "Test one leg before the body",
    hint: "Read the plan, then start.",
    body: "Build one leg on the bench first, in CAD as on the real robot: the hip bracket held still, the pitch and knee servos, femur, tibia and foot. Each part goes in where it was modelled (the Component is already at the zero pose), so only the joints are new: a revolute at each servo's output axis, and fastened mates for the servos in their holders.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Add an assembly and fix the bracket",
    hint: "Add element (+ beside Document), Assembly, name it Leg test; Insert Hip bracket. The first part is fixed.",
    body: "On the bench the bracket is the ground: it does not move, everything else hangs off it. In the full robot the belly pan will take that role and the bracket will turn about the roll axis.",
    target: { selector: "button", name: ADD_ELEMENT },
    needsKernel: true,
    done: (d) => !!inst(d, "Hip bracket")?.fixed,
    demo: [{ tool: "create_tab", args: { type: "assembly", name: LEG_ASM } }, insertAt(LEG_ASM, "Hip bracket", "Hip bracket")],
  },
  {
    title: "Insert the femur, tibia and foot where they were modelled",
    hint: "Insert Femur, Tibia and Foot, each at the origin (where the Component has it).",
    body: "Parts modelled in place go in in place: no dragging, no mates needed to position them. That is the payoff of designing every part in one frame from one layout.",
    target: [asmTabTarget(LEG_ASM), btn("Insert")],
    done: (d) => ["Femur", "Tibia", "Foot"].every((n) => !!inst(d, n)),
    diagnose: (d) => `${["Femur", "Tibia", "Foot"].filter((n) => !inst(d, n)).join(", ")} still to insert.`,
    demo: ["Femur", "Tibia", "Foot"].map((n) => insertAt(LEG_ASM, n, n)),
  },
  {
    title: "Two servos from one part",
    hint: "Insert ST3215 servo as Knee servo (at the origin), and again as Pitch servo at position (0, 48.7, 110).",
    body: "One bought part, two instances: the BOM will count two ST3215s. The stand-in was modelled at the knee; the pitch servo is the same servo moved up femur_l and in 48.7 mm, so its horn sits on the femur's inner face. Never model a second copy of a bought part.",
    target: [asmTabTarget(LEG_ASM), btn("Insert")],
    done: (d) => !!inst(d, "Knee servo") && !!inst(d, "Pitch servo"),
    demo: [insertAt(LEG_ASM, "ST3215 servo", "Knee servo"), insertAt(LEG_ASM, "ST3215 servo", "Pitch servo", { position: PITCH_SERVO_AT })],
  },
  {
    title: "Fasten the servos and the foot",
    hint: "Add mate, Fastened, as built: Pitch servo to Hip bracket, Knee servo to Femur, Foot to Tibia.",
    body: "As built keeps each part where it is and locks it to its holder: the right mate when parts are already in place. A servo's case belongs to the part it is screwed into, its horn to the part it drives: that is how links are split in a robot.",
    target: [asmTabTarget(LEG_ASM), btn("Add mate")],
    done: (d) => mates(d, "fastened").length >= 3,
    diagnose: (d) => `${mates(d, "fastened").length} of 3 fastened mates.`,
    demo: [
      fasten(LEG_ASM, "Pitch servo in bracket", at3("Hip bracket", [HIP_X, -19.3, 0], [0, 1, 0]), "Pitch servo"),
      fasten(LEG_ASM, "Knee servo in femur", at3("Femur", [HIP_X, -68, -FEMUR_L], [0, 1, 0]), "Knee servo"),
      fasten(LEG_ASM, "Foot on tibia", at3("Tibia", [HIP_X, -LEG_Y, -240], [0, 0, 1]), "Foot"),
    ],
  },
  {
    title: "A connector on the pitch axis",
    hint: "Add a connector on Hip bracket at (123.7, -56, 0) with its Z along +Y: the pitch servo's output axis at the horn's face.",
    body: "A connector is a frame: origin on the axis, Z along it. Put joint connectors on the servo's output axis and nowhere else: the joint then turns about exactly the line the servo turns about, and the export writes that axis into the robot file.",
    target: [asmTabTarget(LEG_ASM), btn("Add mate")],
    done: (d) => coll<Conn>(d, "connectors").some((k) => k.instance === inst(d, "Hip bracket")?.id && Math.abs(k.origin[1] + 56) < 0.01),
    demo: [{ tool: "add_mate_connector", args: (c: DemoContext) => ({ tab: asmArg(c, LEG_ASM), instance: "Hip bracket", origin: [HIP_X, -56, 0], z_axis: [0, 1, 0], world: true }) }],
  },
  {
    title: "Hip pitch: a revolute with limits",
    hint: "Add mate, Revolute, as built: the connector on the bracket, then Femur. Limits -45° to 80°. Name it fr_hip_pitch.",
    body: "Limits are where the real leg would hit something: the femur swinging forward into the bracket, or back into the shell. Name joints the way the robot's software will (fr_hip_pitch, front right): the names go straight into the URDF and every gait script.",
    target: [asmTabTarget(LEG_ASM), btn("Add mate")],
    done: (d) => mates(d, "revolute").some((m) => m.name === "fr_hip_pitch"),
    demo: [joint(LEG_ASM, "fr_hip_pitch", pitchConnector, "Femur", { min: -45, max: 80 })],
  },
  {
    title: "The knee, 0° to 120°",
    hint: "Add mate, Revolute, as built: on Femur at the knee axis (123.7, -78, -110), Z along +Y, then Tibia. Limits 0° to 120°; name it fr_knee.",
    body: "A knee bends one way only: 0° straight, 120° folded. Stopping just short of straight keeps the controller away from the singular pose where the leg cannot push down any further.",
    target: [asmTabTarget(LEG_ASM), btn("Add mate")],
    done: (d) => mates(d, "revolute").some((m) => m.name === "fr_knee"),
    demo: [joint(LEG_ASM, "fr_knee", at3("Femur", [HIP_X, -LEG_Y, -FEMUR_L], [0, 1, 0]), "Tibia", { min: 0, max: 120 })],
  },
  {
    title: "Two joints, two degrees of freedom",
    hint: "Look at the instance list: everything except the femur and tibia's turns is held.",
    body: "Each revolute leaves one freedom, each fastened none: the leg has exactly two, the two servos. If a solve reports more, a part is not mated; if a joint will not move, two mates hold the same part.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Drive the knee to 60°",
    hint: "Open the Joints tab and type 60 for fr_knee.",
    body: "Drive joints to exact values rather than dragging: you can check a pose, repeat it and compare it. The foot swings back on its arc round the knee, and the knee servo, fastened to the femur, stays put.",
    target: [asmTabTarget(LEG_ASM), JOINTS],
    done: (d) => turned(inst(d, "Tibia")),
    demo: [{ tool: "drive_mate", args: (c: DemoContext) => ({ tab: asmArg(c, LEG_ASM), mate: "fr_knee", value: 60 }) }],
  },
  {
    title: "Save a crouch and a stand",
    hint: "Set fr_hip_pitch to -30° and fr_knee to 60°, save the pose as Crouch; save Stand with both at 0°.",
    body: "In a crouch the knee comes forward and the foot comes back under the hip: the pose a walking gait starts from. Poses are the keyframes of motion studies and the first thing to check for interference.",
    target: [asmTabTarget(LEG_ASM), JOINTS],
    done: (d) => coll(d, "poses").length >= 2,
    demo: [
      { tool: "set_joints", args: (c: DemoContext) => ({ tab: asmArg(c, LEG_ASM), joints: { fr_hip_pitch: -30, fr_knee: 60 } }) },
      { tool: "save_pose", args: (c: DemoContext) => ({ tab: asmArg(c, LEG_ASM), name: "Crouch" }) },
      { tool: "save_pose", args: (c: DemoContext) => ({ tab: asmArg(c, LEG_ASM), name: "Stand", joints: { fr_hip_pitch: 0, fr_knee: 0 } }) },
    ],
  },
  openAssembly(LEG_ASM),
  interferenceStep("With 0.25 mm round every servo, the horns' faces touching the parts they drive and the bosses relieved, nothing should overlap. Drive the joints to their limits and check again: a leg that is clear standing can still hit itself folded."),
];

// ================================================================ 9. the whole robot

const ROBOT = "RD-12";
type Leg = "fr" | "fl" | "rr" | "rl";
const LEGS: Leg[] = ["fr", "fl", "rr", "rl"];
const SX: Record<Leg, number> = { fr: 1, fl: 1, rr: -1, rl: -1 };
const SY: Record<Leg, number> = { fr: -1, fl: 1, rr: -1, rl: 1 };
const UP = (l: Leg) => l.toUpperCase();
/**
 * Where a part that is symmetric about its own x = hip_x plane goes for each
 * leg (femur, tibia, foot, servos): the front left and rear left legs are the
 * front right turned half a turn about Z, and the rear right is it moved back.
 */
function legPose(l: Leg, t0: [number, number, number] = [0, 0, 0]): Record<string, unknown> {
  const turn = l === "fl" || l === "rl";
  const p: [number, number, number] = turn ? [-t0[0], -t0[1], t0[2]] : [...t0];
  if (l === "fl") p[0] += 2 * HIP_X;
  if (l === "rr") p[0] -= 2 * HIP_X;
  const moved = p.some((v) => Math.abs(v) > 1e-9);
  return { ...(moved ? { position: p } : {}), ...(turn ? { rotate: [{ axis: "z", deg: 180 }] } : {}) };
}
/** Roll servos stand in the pan, horn out through the end wall: the stand-in turned a quarter turn. */
const ROLL_POSE: Record<Leg, Record<string, unknown>> = {
  fr: { rotate: [{ axis: "z", deg: 90 }], position: [-0.7, -156.7, FEMUR_L] },
  fl: { rotate: [{ axis: "z", deg: 90 }], position: [-0.7, -90.7, FEMUR_L] },
  rr: { rotate: [{ axis: "z", deg: -90 }], position: [0.7, 90.7, FEMUR_L] },
  rl: { rotate: [{ axis: "z", deg: -90 }], position: [0.7, 156.7, FEMUR_L] },
};
/** Brackets are handed: the left front and right rear use the mirrored one. */
const BRACKET: Record<Leg, [string, Record<string, unknown>]> = {
  fr: ["Hip bracket", {}],
  rl: ["Hip bracket", { rotate: [{ axis: "z", deg: 180 }] }],
  fl: ["Hip bracket L", {}],
  rr: ["Hip bracket L", { rotate: [{ axis: "z", deg: 180 }] }],
};
const legInstances = (l: Leg) => ["hip bracket", "pitch servo", "femur", "knee servo", "tibia", "foot", "roll servo"].map((p) => `${UP(l)} ${p}`);

const L9: LessonStep[] = [
  {
    title: "Four legs from one",
    hint: "Read the plan, then start.",
    body: "The femur, tibia, foot and servo are each symmetric about their own middle plane (x = hip_x), so one part serves all four legs: the left legs are the right ones turned half a turn about Z. The hip bracket is not symmetric, so it comes in a right and a left hand. Never mirror a bought part: a mirrored servo does not exist. Insert it again, turned.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Mirror the hip bracket into a left-hand part",
    hint: "Click Mirror, pick Hip bracket in the Parts list, and the Front plane. Name the new part Hip bracket L.",
    body: "A mirrored part is a new part with its own part number: two brackets to print, two of each. Fewer different parts means fewer files, fewer prints to tune and fewer spares; the original RD-12 bracket is designed so one part fits all four hips.",
    target: [btn("Mirror"), PARTS],
    needsKernel: true,
    done: (d) => !!partNamed(d, "Hip bracket L"),
    demo: [
      { tool: "list_bodies", args: {} },
      { tool: "add_mirror", args: (c: DemoContext) => ({ targets: [`body:${partsIn(c, 0).find((p) => p.name === "Hip bracket")?.id ?? "Hip bracket"}`], plane: ["plane:front"], name: "Left bracket" }) },
      { tool: "list_bodies", args: {} },
      {
        tool: "set_part",
        args: (c: DemoContext) => {
          const before = new Set(partsIn(c, 0).map((p) => p.id));
          return { part: partsIn(c, 2).find((p) => !before.has(p.id))?.id ?? "Hip bracket", name: "Hip bracket L", material: "PETG" };
        },
      },
    ],
  },
  {
    title: "An assembly with the body and its roll servos",
    hint: "Add an Assembly tab named RD-12. Insert Belly pan (fixed), Top shell, and four ST3215 servos as the roll servos, standing in the pan's bays.",
    body: "The pan is the robot's root link, so it goes in first and is fixed; the export will later free it (a floating base) so the robot can walk. Each roll servo is the stand-in turned a quarter turn about Z, horn forward at the front, back at the rear.",
    target: { selector: "button", name: ADD_ELEMENT },
    needsKernel: true,
    done: (d) => !!inst(d, "Belly pan") && LEGS.every((l) => !!inst(d, `${UP(l)} roll servo`)),
    demo: [
      { tool: "create_tab", args: { type: "assembly", name: ROBOT } },
      insertAt(ROBOT, "Belly pan", "Belly pan"),
      insertAt(ROBOT, "Top shell", "Top shell"),
      ...LEGS.map((l) => insertAt(ROBOT, "ST3215 servo", `${UP(l)} roll servo`, ROLL_POSE[l])),
    ],
  },
  {
    title: "Hip brackets and pitch servos",
    hint: "Insert the four hip brackets (right-hand ones front right and rear left, left-hand ones front left and rear right) and four pitch servos.",
    body: "The rear left bracket is the front right one turned half a turn; the rear right is the left-hand bracket turned. With two bracket parts and turns, every hip is covered by the same two files.",
    target: [asmTabTarget(ROBOT), btn("Insert")],
    done: (d) => LEGS.every((l) => !!inst(d, `${UP(l)} hip bracket`) && !!inst(d, `${UP(l)} pitch servo`)),
    demo: LEGS.flatMap((l) => [insertAt(ROBOT, BRACKET[l][0], `${UP(l)} hip bracket`, BRACKET[l][1]), insertAt(ROBOT, "ST3215 servo", `${UP(l)} pitch servo`, legPose(l, PITCH_SERVO_AT))]),
  },
  {
    title: "Femurs, knee servos, tibias and feet",
    hint: "Insert four of each, the left legs turned half a turn about Z.",
    body: "Sixteen instances of four parts. The BOM will read 4 femurs, 4 tibias, 4 feet and 12 servos, which is exactly what to print and to buy.",
    target: [asmTabTarget(ROBOT), btn("Insert")],
    done: (d) => LEGS.every((l) => ["femur", "knee servo", "tibia", "foot"].every((p) => !!inst(d, `${UP(l)} ${p}`))),
    demo: LEGS.flatMap((l) => [
      insertAt(ROBOT, "Femur", `${UP(l)} femur`, legPose(l)),
      insertAt(ROBOT, "ST3215 servo", `${UP(l)} knee servo`, legPose(l)),
      insertAt(ROBOT, "Tibia", `${UP(l)} tibia`, legPose(l)),
      insertAt(ROBOT, "Foot", `${UP(l)} foot`, legPose(l)),
    ]),
  },
  {
    title: "Group the parts into links",
    hint: "Make rigid groups: body (pan, shell, roll servos), and per leg a coxa (bracket and pitch servo), a thigh (femur and knee servo) and a shin (tibia and foot).",
    body: "A robot is links joined by joints. Each rigid group becomes one link in the robot file, with one mass and one inertia from its parts. A servo's case belongs to the link it is screwed into; its horn drives the next one.",
    target: [asmTabTarget(ROBOT), btn("Add mate")],
    done: (d) => coll(d, "groups").length >= 13,
    diagnose: (d) => `${coll(d, "groups").length} of 13 links grouped.`,
    demo: [
      { tool: "create_rigid_group", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), name: "body", instances: ["Belly pan", "Top shell", ...LEGS.map((l) => `${UP(l)} roll servo`)] }) },
      ...LEGS.flatMap((l): DemoCall[] => {
        const [bracket, pitch, femur, knee, tibia, foot] = legInstances(l);
        return [
          { tool: "create_rigid_group", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), name: `${l}_coxa`, instances: [bracket, pitch] }) },
          { tool: "create_rigid_group", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), name: `${l}_thigh`, instances: [femur, knee] }) },
          { tool: "create_rigid_group", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), name: `${l}_shin`, instances: [tibia, foot] }) },
        ];
      }),
    ],
  },
  {
    title: "Four hip roll joints, ±10°",
    hint: "Revolute, as built, on each roll axis (x ±104 at the horn face, y ±33, z 0, along X): Belly pan to each hip bracket, limits -10° to 10°.",
    body: "±10° is all the gaits need (they use 6°) and what the shoulder bays allow. A wider roll range would need deeper bays and a narrower spine; the front hips would also start to sweep into each other's space.",
    target: [asmTabTarget(ROBOT), btn("Add mate")],
    done: (d) => mates(d, "revolute").filter((m) => /hip_roll$/.test(m.name)).length >= 4,
    demo: LEGS.map((l) => joint(ROBOT, `${l}_hip_roll`, at3("Belly pan", [SX[l] * 104, SY[l] * 33, 0], [1, 0, 0]), `${UP(l)} hip bracket`, { min: -10, max: 10 })),
  },
  {
    title: "Four hip pitch joints",
    hint: "Revolute, as built, on each pitch axis (x ±hip_x, y ±56, along Y): hip bracket to femur, -45° to 80°.",
    body: "All four axes point the same way (+Y), so a positive angle swings every femur the same way. That makes gaits easier to write: the same number means the same motion on every leg.",
    target: [asmTabTarget(ROBOT), btn("Add mate")],
    done: (d) => mates(d, "revolute").filter((m) => /hip_pitch$/.test(m.name)).length >= 4,
    demo: LEGS.map((l) => joint(ROBOT, `${l}_hip_pitch`, at3(`${UP(l)} hip bracket`, [SX[l] * HIP_X, SY[l] * 56, 0], [0, 1, 0]), `${UP(l)} femur`, { min: -45, max: 80 })),
  },
  {
    title: "Four knees",
    hint: "Revolute, as built, on each knee axis (x ±hip_x, y ±leg_y, z -femur_l, along Y): femur to tibia, 0° to 120°.",
    body: "Twelve joints, twelve servos, twelve degrees of freedom: the solver should report exactly that once the body is fixed. Anything more is a part not held; anything less, a joint locked by a mate.",
    target: [asmTabTarget(ROBOT), btn("Add mate")],
    done: (d) => mates(d, "revolute").filter((m) => /knee$/.test(m.name)).length >= 4 && limited(d).length >= 12,
    demo: LEGS.map((l) => joint(ROBOT, `${l}_knee`, at3(`${UP(l)} femur`, [SX[l] * HIP_X, SY[l] * LEG_Y, -FEMUR_L], [0, 1, 0]), `${UP(l)} tibia`, { min: 0, max: 120 })),
  },
  {
    title: "Pose it: stand and crouch",
    hint: "In the Joints tab set every hip pitch to -30° and every knee to 60°; save it as Crouch, and save Stand with all joints at 0°.",
    body: "The crouch is where a trot starts: knees forward, feet back under the hips, body lower and more stable. Saved poses become the robot's keyframes in the export, so the simulation can start from the same stance.",
    target: [asmTabTarget(ROBOT), JOINTS],
    done: (d) => turned(inst(d, "FR tibia")) && coll(d, "poses").length >= 2,
    demo: [
      { tool: "set_joints", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), joints: Object.fromEntries(LEGS.flatMap((l) => [[`${l}_hip_pitch`, -30], [`${l}_knee`, 60]])) }) },
      { tool: "save_pose", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), name: "Crouch" }) },
      { tool: "save_pose", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), name: "Stand", joints: Object.fromEntries(LEGS.flatMap((l) => [[`${l}_hip_roll`, 0], [`${l}_hip_pitch`, 0], [`${l}_knee`, 0]])) }) },
    ],
  },
  {
    title: "Explode it for the build guide",
    hint: "Add explode steps: the top shell 120 mm up, then the four tibias and feet 60 mm down.",
    body: "An exploded view in the order of assembly is the first page of a build guide: the shell comes off first, then the legs come apart at the knees. Thrivima can turn these steps into a PDF of assembly instructions.",
    target: [asmTabTarget(ROBOT), btn("Add explode step")],
    done: (d) => coll(d, "explode_steps").length >= 2,
    demo: [
      { tool: "add_explode_step", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), instances: ["Top shell"], translate: [0, 0, 120] }) },
      { tool: "add_explode_step", args: (c: DemoContext) => ({ tab: asmArg(c, ROBOT), instances: LEGS.flatMap((l) => [`${UP(l)} tibia`, `${UP(l)} foot`]), translate: [0, 0, -60] }) },
    ],
  },
  openAssembly(ROBOT),
  interferenceStep("Check standing and crouched, and at the roll limits. Pairs inside one link are not compared. A pair you meant (a press-fit bearing, a screw in its hole) is set aside, not ignored wholesale; anything else is a design change to make now, not after printing 1.4 kg of PETG."),
];

// ================================================================ 10. the hand-off

const L10: LessonStep[] = [
  {
    title: "What leaves the CAD",
    hint: "Read, then start.",
    body: "The workshop gets print-ready parts with their material, orientation and checks; purchasing gets a bill of materials with the servos, bearings and screws; whoever writes the controller gets a robot file that simulates exactly what you designed. All three come from this one model, so they agree with each other.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Declare every printed part as FDM",
    hint: "In Design checks, set the process of every part except the servo to 3D print (FDM).",
    body: "The servo is bought, so it gets no process; the rest are printed. With the process declared, the checks apply the FDM rules and the BOM shows which lines are made and how.",
    target: DFM,
    needsKernel: true,
    done: (d) => madeBy(d).filter((m) => m === "fdm").length >= 6,
    diagnose: (d) => `${madeBy(d).filter((m) => m === "fdm").length} printed parts declared so far.`,
    demo: [
      { tool: "list_bodies", args: {} },
      { tool: "set_dfm_profile", args: (c: DemoContext) => ({ processes: Object.fromEntries(partsIn(c, 0).filter((p) => p.name && p.name !== "ST3215 servo").map((p) => [p.id, "fdm"])) }) },
    ],
  },
  {
    title: "Check the prints: rules, bed fit, overhang and mass",
    hint: "In Design checks, press Check; then ask for a print check of the femur and tibia on a 340 × 320 mm bed in PETG, 30 % infill, 4 walls.",
    body: "The print check tries every turn of each part on the bed, suggests the orientation with the least overhang and estimates the mass from infill and walls. Overhang over 5 % means supports: on the femur that is under the rounded silhouette, which is why it is printed on its side. Read each finding and decide; do not just chase zero.",
    kind: "read",
    target: DFM,
    done: () => false,
    demo: [
      { command: "panel.dfm" },
      { tool: "list_bodies", args: {} },
      { tool: "run_dfm", args: (c: DemoContext) => ({ parts: idsOf(c, 0, "Femur"), tier: "cheap" }) },
      { tool: "print_check", args: (c: DemoContext) => ({ parts: idsOf(c, 0, "Femur", "Tibia"), bed: [340, 320, 340], material: "PETG", infill: 30, perimeters: 4 }) },
    ],
  },
  {
    title: "A drawing of the femur",
    hint: "Add element (+ beside Document), Drawing: the Femur, ISO, A3, with its hole dimensions.",
    body: "Printed parts rarely need a drawing to be made, but they do to be checked and bought in: the bearing seat Ø22.05, the pocket 25.2 × 45.7 and the PCD 14 pattern are the dimensions to measure on the first print. A drawing also records what was meant when a part is reprinted years later.",
    target: { selector: "button", name: ADD_ELEMENT },
    needsKernel: true,
    done: (d) => !!drawTab(d) && drawingViews(d) >= 2,
    diagnose: (d) => (drawTab(d) ? "The drawing has no views yet." : "No drawing yet."),
    demo: [{ tool: "create_drawing", args: (c: DemoContext) => ({ part_studio: c.tab, part: "Femur", name: "Femur drawing", size: "a3", standard: "iso" }) }],
  },
  {
    title: "The bill of materials",
    hint: "Add element (+ beside Document), BOM, from the RD-12 assembly.",
    body: "One line per part with its quantity and mass: 12 ST3215 servos, 4 femurs, 4 tibias, 4 feet, 2 + 2 brackets, the pan and the shell. The printed parts' masses come from their materials; the total tells you whether the 2.5 kg target holds before anything is printed.",
    target: { selector: "button", name: ADD_ELEMENT },
    needsKernel: true,
    done: (d) => !!bomTab(d),
    demo: [{ tool: "create_bom", args: (c: DemoContext) => ({ assembly: asmArg(c, ROBOT), name: "RD-12 BOM" }) }],
  },
  {
    title: "Make the servo a bought line",
    hint: "In the BOM, mark ST3215 servo as Purchased, part number ST3215-C018, vendor Evelta, cost 2419.",
    body: "Buy the 12 V, 30 kg·cm ST3215, not the 7.4 V STS3215: they share the case, so the pockets fit both, but the torque budget assumes 12 V. Write the exact variant into the part number. The cost column then totals the servos (about ₹29,000 of a ₹44,000 build).",
    target: { selector: ".tab[data-tab-id]", name: /BOM/, side: "right" },
    needsKernel: true,
    done: (d) => bomProps(d).some((p) => p.purchased === true && p.part_number === "ST3215-C018"),
    demo: [{ tool: "set_bom_properties", args: (c: DemoContext) => ({ tab: bomTab(c.doc)?.id ?? "RD-12 BOM", part: "ST3215 servo", properties: { part_number: "ST3215-C018", purchased: true, vendor: "Evelta", cost: 2419 } }) }],
  },
  openAssembly(ROBOT),
  {
    title: "Export the robot for MuJoCo",
    hint: "In the toolbar, Export MJCF (or Export URDF). Choose Base: Free, then read the links, masses and the check.",
    body: "Links come from the rigid groups, joints from the revolutes with their limits, masses and inertias from the materials and densities you set. A free base lets the robot fall and walk instead of hanging from the world. The masses listed are solid parts: select the printed parts and use Material to set 30 % infill, or the simulated legs will be far heavier than the printed ones. Thrivima reads the files back and moves them like the assembly; a deviation over 0.1 mm means a frame is wrong.",
    target: { selector: "button", name: /Export (MJCF|URDF)/ },
    done: (_d, ui) => ui.visible({ selector: ".dt-urdf" }),
    demo: [{ command: "assembly.exportMjcf" }],
  },
  {
    title: "From the files to a walking robot",
    hint: "Read, then make the last change.",
    body: "In the simulator add what CAD does not know: servo limits (±2.9 N·m at stall, 4.7 rad/s), position gains, foot friction, and the battery if it is not modelled. Walk it, then read the peak torque and joint speed against the servo's: the original RD-12 trotted at 0.19 m/s with a 0.97 N·m peak. Only then print.",
    kind: "read",
    done: () => false,
  },
  {
    title: "Back to the Component",
    hint: "Click Component 1 in the Document list on the left.",
    body: "Design changes are made where the parts are designed. The assembly, the drawing, the BOM and the next export all read the Component, so one change there reaches every one of them.",
    target: STUDIO_TAB,
    done: (_d, ui) => ui.visible({ selector: ".tab[data-tab-id][aria-selected=\"true\"]", name: /^Component/ }),
    demo: [{ click: STUDIO_TAB }],
  },
  {
    title: "Change the design: a shorter tibia",
    hint: "In Variables, change tibia_l to 110 mm. The tibia, the foot and every leg in the assembly follow.",
    body: "The v2 review found the stance 40 % taller than comparable robots and recommended a 110 mm tibia: lower hips, about 15 % less knee torque at stance. One variable: the tibia's slot, the foot's transform and its socket rebuild, the four legs in the assembly follow, and the next export carries the new kinematics. Re-run interference and the simulation after a change like this.",
    target: VARIABLES,
    done: (d) => mm(variableExpr(d, "tibia_l")) === 110,
    diagnose: (d) => `tibia_l is ${variableExpr(d, "tibia_l") ?? "not set"}: make it 110 mm.`,
    demo: [setVar("tibia_l", "110 mm")],
  },
];

// ================================================================ the lessons

const META_COMMON = { track: "capstone" as const, start: "blank" as const, tab: "part_studio" as const, needsServer: true };

export const LESSONS: Lesson[] = [
  {
    id: "rd12-01-layout",
    title: "RD-12 1: the brief and a master layout",
    summary: "Requirements, the robot's frame, its key sizes as variables, and a layout sketch of one leg's kinematics and the feet's support polygon.",
    minutes: 15,
    level: 4,
    ...META_COMMON,
    prerequisites: ["project-3-enclosure"],
    tools: ["sketch", "variables"],
    steps: L1,
  },
  {
    id: "rd12-02-servo",
    title: "RD-12 2: a servo stand-in from its datasheet",
    summary: "Model the ST3215 servo from its drawing, placed by its output axis: case, horn, M3 tapped holes on PCD 14, back boss, real mass, and the clearance every pocket will use.",
    minutes: 18,
    level: 4,
    ...META_COMMON,
    prerequisites: ["rd12-01-layout"],
    tools: ["plane", "extrude", "variables"],
    setup: replay(L1),
    steps: L2,
  },
  {
    id: "rd12-03-hip-bracket",
    title: "RD-12 3: the hip bracket",
    summary: "An L bracket that couples the roll servo's horn to the pitch servo: counterbored roll screws on PCD 14, M2 pilots, a boss relief, fillets in the corner, PETG and a print check.",
    minutes: 18,
    level: 4,
    ...META_COMMON,
    prerequisites: ["rd12-02-servo"],
    tools: ["extrude", "fillet", "hole", "dfm"],
    setup: replay(L1, [SERVO_VARS, GAP_VAR]),
    steps: L3,
  },
  {
    id: "rd12-04-femur",
    title: "RD-12 4: the femur",
    summary: "A femur built on its two joint axes: the knee servo pocket with clearance, a boss relief, a 608 bearing seat, the pitch horn clamp, a lightening window and print orientation.",
    minutes: 22,
    level: 5,
    ...META_COMMON,
    prerequisites: ["rd12-02-servo"],
    tools: ["extrude", "fillet", "plane"],
    setup: replay(L1, L2),
    steps: L4,
  },
  {
    id: "rd12-05-tibia-foot",
    title: "RD-12 5: the tibia and a TPU foot",
    summary: "A fork that straddles the femur, with the knee horn interface on one arm and a stub axle into the bearing on the other; a ball foot moved by variables and socketed by a Boolean.",
    minutes: 22,
    level: 5,
    ...META_COMMON,
    prerequisites: ["rd12-04-femur"],
    tools: ["extrude", "revolve", "transform", "boolean"],
    setup: replay(L1, L2, L4),
    steps: L5,
  },
  {
    id: "rd12-06-belly-pan",
    title: "RD-12 6: the belly pan",
    summary: "The body's lower half: a shelled box with roll servo shelves and pockets through the end walls, boss reliefs, screw bosses with heat-set insert holes and battery rails.",
    minutes: 22,
    level: 5,
    ...META_COMMON,
    prerequisites: ["rd12-02-servo"],
    tools: ["extrude", "fillet", "shell", "hole"],
    setup: replay(L1, [SERVO_VARS, GAP_VAR]),
    steps: L6,
  },
  {
    id: "rd12-07-top-shell",
    title: "RD-12 7: the lofted top shell",
    summary: "A lofted, shelled top with shoulder bays sized from the hips' roll sweep and a patterned row of vents.",
    minutes: 18,
    level: 5,
    ...META_COMMON,
    prerequisites: ["rd12-06-belly-pan"],
    tools: ["loft", "shell", "extrude"],
    setup: replay(L1, [SERVO_VARS, GAP_VAR], L6),
    steps: L7,
  },
  {
    id: "rd12-08-leg-assembly",
    title: "RD-12 8: one leg on the bench",
    summary: "Assemble one leg from parts modelled in place: two servos from one part, fastened mates, a connector on the servo axis, revolute joints with limits, driving and poses.",
    minutes: 20,
    level: 5,
    ...META_COMMON,
    prerequisites: ["rd12-05-tibia-foot", "rd12-03-hip-bracket", "asm-revolute"],
    tools: ["assembly", "mate"],
    setup: replay(L1, L2, L3, L4, L5),
    steps: L8,
  },
  {
    id: "rd12-09-full-robot",
    title: "RD-12 9: the whole robot",
    summary: "Four legs from one: a handed bracket, turned instances, rigid groups as robot links, 12 limited joints, poses, an exploded view and an interference check.",
    minutes: 25,
    level: 5,
    ...META_COMMON,
    prerequisites: ["rd12-08-leg-assembly", "rd12-07-top-shell"],
    tools: ["assembly", "mate", "mirror"],
    setup: replay(L1, L2, L3, L4, L5, L6, L7),
    steps: L9,
  },
  {
    id: "rd12-10-handoff",
    title: "RD-12 10: manufacturing and the robot hand-off",
    summary: "Print checks, a drawing of the femur, the BOM with bought servos, an MJCF export for simulation, and a last design change that flows through everything.",
    minutes: 20,
    level: 5,
    ...META_COMMON,
    prerequisites: ["rd12-09-full-robot"],
    tools: ["dfm", "drawing", "bom", "assembly"],
    setup: replay(L1, L2, L3, L4, L5, L6, L7, L9),
    steps: L10,
  },
];
