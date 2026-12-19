/**
 * Track "assemblies" (learn/lessons/types.ts TRACKS): parts placed by mates,
 * motion, relations, interference and explode.
 *
 * Every lesson starts in a Component (the engine opens lessons there) and
 * models its parts first. Demos then build the assembly with the Assistant's
 * assembly tools (create_tab, insert_instance, add_mate, add_relation,
 * drive_mate…), which run while the Component is the open tab; the last
 * steps open the Assembly tab to look at the result and use its panels.
 *
 * Joints are given as connectors by numbers in the part's own
 * coordinates (a hole's centre and axis), which is exactly where the
 * Assembly tab's Add mate snaps when the learner clicks the hole's edge.
 * Fastened mates use real faces (face to face).
 */
import { orderedFeatures, type Document, type Feature, type Op } from "../../doc/types";
import type { StudioContext } from "../../partstudio/r6/context";
import type { RegenBody } from "../../partstudio/regen";
import type { LessonUi } from "../coach";
import { ADD_ELEMENT, count, feats } from "./checks";
import type { DemoCall, DemoContext, Lesson } from "./types";

// ---------------------------------------------------------------- the assembly in the document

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
  offset?: number[];
  limits?: { dof: string; min?: number; max?: number }[];
}
interface RelationRow {
  id: string;
  kind: { type: string };
}

const asmTab = (d: Document) => Object.values(d.tabs).find((t) => t.kind.type === "assembly");
function coll<T>(d: Document, name: string): T[] {
  const t = asmTab(d);
  return t && t.kind.type === "assembly" ? (Object.values(t.kind.collections?.[name] ?? {}) as T[]) : [];
}
const instances = (d: Document) => coll<Inst>(d, "instances");
const inst = (d: Document, name: string) => instances(d).find((i) => i.name === name);
const mates = (d: Document, kind?: string) => coll<MateRow>(d, "mates").filter((m) => !kind || m.kind === kind);
const relations = (d: Document, kind: string) => coll<RelationRow>(d, "relations").filter((r) => r.kind?.type === kind);
const explodeSteps = (d: Document) => coll<unknown>(d, "explode_steps");
const poses = (d: Document) => coll<unknown>(d, "poses");
const animations = (d: Document) => coll<unknown>(d, "trajectories");

/** An instance turned away from how it was modelled (its X axis no longer along X). */
const turned = (i: Inst | undefined, by = 0.1) => !!i && Math.abs(i.transform[0] - 1) > by;
/** An instance's position, mm. */
const at = (i: Inst | undefined): [number, number, number] => (i ? [i.transform[3], i.transform[7], i.transform[11]] : [0, 0, 0]);

/** The lesson's assembly, for tool arguments: its id once it exists, else the name the demo gives it. */
const asmArg = (c: DemoContext, name: string) => asmTab(c.doc)?.id ?? name;

// ---------------------------------------------------------------- parts

interface PartSpec {
  name: string;
  /** Centre on the Top plane, mm. */
  at: [number, number];
  depth: number;
  /** A rectangle's size, or a disc's diameter. */
  size?: [number, number];
  disc?: number;
  holes?: { at: [number, number]; d: number }[];
}

/**
 * Model parts on the Top plane, each a sketch, a New extrude and a name, as
 * one demo. `base` is how many results the step's earlier calls left, so
 * placeholders point at this part's own sketch and extrude.
 */
function modelParts(specs: PartSpec[], base = 0): DemoCall[] {
  return specs.flatMap((p, i): DemoCall[] => {
    const k = base + i * 3;
    const outline = p.disc ? { type: "circle", id: "outline", center: p.at, diameter: p.disc } : { type: "rectangle", id: "outline", center: p.at, width: p.size![0], height: p.size![1] };
    const holes = (p.holes ?? []).map((h, j) => ({ type: "circle", id: `hole${j + 1}`, center: h.at, diameter: h.d }));
    return [
      { tool: "create_sketch", args: { plane: "plane:top", name: `${p.name} sketch`, entities: [outline, ...holes] } },
      // Regions come largest first: the outline with its holes.
      { tool: "add_extrude", args: { profiles: [`\${${k}.regions.0.ref}`], depth: p.depth, name: p.name } },
      { tool: "set_part", args: { part: `\${${k + 1}.feature.id}`, name: p.name } },
    ];
  });
}
/** Whether the Component has parts made by extrudes with these names. */
const modelled = (d: Document, ...names: string[]) => names.every((n) => feats(d, "extrude").some((f) => f.name === n));
const missingParts = (d: Document, ...names: string[]) => {
  const gone = names.filter((n) => !feats(d, "extrude").some((f) => f.name === n));
  return gone.length ? `Model ${gone.join(" and ")} first (each its own New extrude, named so).` : null;
};

/** The id of the Component feature named `name` (an extrude the lesson made), for find_faces. */
const featId = (c: DemoContext, name: string) => feats(c.doc, "extrude").find((f) => f.name === name)?.id ?? name;
/** A part's face that looks along `facing` ("+Z", "-Z"…), found on the real model: the step's next result. */
const faceOf = (part: string, facing: string): DemoCall => ({ tool: "find_faces", args: (c: DemoContext) => ({ feature: featId(c, part), facing, type: "plane", sort: "area", limit: 1 }) });

/** Insert parts of the lesson's Component into its assembly `tab` (made first when `create` is set). */
function insertParts(names: string[], tab: string, opts: { create?: boolean; beside?: boolean } = {}): DemoCall[] {
  return [
    ...(opts.create ? [{ tool: "create_tab", args: { type: "assembly", name: tab } }] : []),
    ...names.map((n, i): DemoCall => ({
      tool: "insert_instance",
      // The first part of a new assembly goes where its Component has it (and is fixed); the rest beside it.
      args: (c: DemoContext) => ({ tab: asmArg(c, tab), part_studio: c.tab, part: n, name: n, ...(opts.beside && (i > 0 || !opts.create) ? { placement: "beside" } : {}) }),
    })),
  ];
}

/** A connector by numbers: a point and an axis in the part's own (Component) coordinates. */
const conn = (instance: string, origin: [number, number, number], z: [number, number, number] = [0, 0, 1]) => ({ instance, origin, z_axis: z });

/** Coach marks in the Assembly tab (only on screen there; the tab itself is the first place to look). */
const asmTabTarget = (name: string) => ({ selector: ".tab[data-tab-id]", name, side: "right" as const });
const openAssembly = (name: string) => ({
  title: "Open the assembly",
  hint: `Click  in the Document list on the left.`,
  target: asmTabTarget(name),
  done: (_d: Document, ui: LessonUi) => ui.visible({ selector: ".tab[data-tab-id][aria-selected=\"true\"]", name }),
  demo: [{ click: asmTabTarget(name) }] as DemoCall[],
});

const BASE: PartSpec = { name: "Base", at: [0, 0], size: [80, 50], depth: 10 };

const BASICS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "asm-insert",
    title: "Insert parts and fix one",
    summary: "Make an assembly, insert parts and copies of a part, and fix the one that holds everything else.",
    minutes: 7,
    track: "assemblies",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["assembly"],
    steps: [
      {
        title: "Model a base and a block",
        hint: "Sketch an 80 × 50 mm rectangle on Top and extrude it 10 mm as a New part named Base. Then a 30 × 20 mm rectangle beside it, extruded 20 mm as a New part named Block.",
        body: "Parts are designed in a Component and placed in an Assembly. Each New extrude makes its own part; name them now, because the names follow the parts into the assembly, the BOM and the drawings.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Base", "Block"),
        diagnose: (d) => missingParts(d, "Base", "Block"),
        demo: modelParts([BASE, { name: "Block", at: [0, 60], size: [30, 20], depth: 20 }]),
      },
      {
        title: "Add an Assembly tab",
        hint: "Press + beside Document, at the top of the left panel, and choose Assembly.",
        body: "An assembly does not copy geometry: it holds instances, each pointing at a part in a Component. Change the part and every instance of it changes too.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => !!asmTab(d),
        demo: [{ tool: "create_tab", args: { type: "assembly", name: "Assembly 1" } }],
      },
      {
        title: "Insert the base",
        hint: "In Assembly 1, press Insert and pick Base.",
        body: "The first part inserted is fixed: it stays where its Component modelled it and everything else is placed against it. Insert the part that is the frame of the product first: the base, the housing, the chassis.",
        target: [asmTabTarget("Assembly 1"), { selector: "button", name: "Insert" }],
        needsKernel: true,
        done: (d) => !!inst(d, "Base"),
        demo: insertParts(["Base"], "Assembly 1"),
      },
      {
        title: "Insert two blocks",
        hint: "Press Insert, pick Block, then do it again: two instances of the same part.",
        body: "Two instances of one part are copies that stay identical: the BOM counts them as quantity 2 of one part number. Inserted beside what is there, they are free: they can move in every direction until mates hold them.",
        target: [asmTabTarget("Assembly 1"), { selector: "button", name: "Insert" }],
        done: (d) => instances(d).filter((i) => i.name.startsWith("Block")).length >= 2,
        diagnose: (d) => (inst(d, "Base") ? `${instances(d).filter((i) => i.name.startsWith("Block")).length} of 2 blocks inserted.` : "Insert the base first."),
        demo: [
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: asmArg(c, "Assembly 1"), part_studio: c.tab, part: "Block", name: "Block 1", placement: "beside" }) },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: asmArg(c, "Assembly 1"), part_studio: c.tab, part: "Block", name: "Block 2", placement: "beside" }) },
        ],
      },
      {
        title: "Fixed and free",
        hint: "Look at the instance list: the base shows a pin (fixed); the blocks are free, with six degrees of freedom each.",
        body: "A free part has six degrees of freedom: three slides and three turns. Mates take them away until only the motion you want is left. Fix one part per assembly: fixing more hides missing mates, and a fixed part ignores the mates that should move it.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Fix a block where it is",
        hint: "Select Block 2 and press Fix.",
        body: "Fix is for parts that never move against the ground and that you do not want to mate yet, such as a fixture while you work. In a finished assembly, prefer a fastened mate: it keeps the part attached when the base moves or changes size.",
        target: [asmTabTarget("Assembly 1"), { selector: "button", name: "Fix" }],
        done: (d) => !!inst(d, "Block 2")?.fixed,
        demo: [{ tool: "fix_instances", args: (c: DemoContext) => ({ tab: asmArg(c, "Assembly 1"), instances: ["Block 2"], fixed: true }) }],
      },
      openAssembly("Assembly 1"),
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "asm-fastened",
    title: "Fastened mates and connectors",
    summary: "Fasten a cap face to face on a base, then move and turn it with the mate's offset and angle.",
    minutes: 7,
    track: "assemblies",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-insert"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a base and a cap",
        hint: "Base: an 80 × 50 mm rectangle on Top, extruded 10 mm. Cap: a 40 × 30 mm rectangle beside it, extruded 8 mm. Each a New part, named.",
        body: "Two separate parts: in the assembly the cap will sit on the base, but in the Component it can be anywhere. Mates, not where you modelled it, decide where a part goes.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Base", "Cap"),
        diagnose: (d) => missingParts(d, "Base", "Cap"),
        demo: modelParts([BASE, { name: "Cap", at: [0, 60], size: [40, 30], depth: 8 }]),
      },
      {
        title: "Insert both into an assembly",
        hint: "Add an Assembly tab named Box, insert Base, then Cap.",
        body: "Base goes in first and is fixed; Cap comes in beside it, free to be placed by a mate.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => !!inst(d, "Base") && !!inst(d, "Cap"),
        demo: insertParts(["Base", "Cap"], "Box", { create: true, beside: true }),
      },
      {
        title: "Fasten the cap on the base",
        hint: "Press Add mate (Fastened), click the top face of the base, then the bottom face of the cap.",
        body: "Fastened takes away all six degrees of freedom: the two parts move as one. Two faces are mated face to face: each face's connector sits at its centre with Z pointing out of the part, and the second is turned over so the faces touch.",
        target: [asmTabTarget("Box"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "fastened").length > 0,
        diagnose: (d) => (inst(d, "Cap") ? "No fastened mate yet: Add mate, then a face on each part." : "Insert the cap first."),
        demo: [
          faceOf("Base", "+Z"),
          faceOf("Cap", "-Z"),
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Box"), kind: "fastened", name: "Cap on base", a: { instance: "Base", ref: "${0.faces.0.ref}" }, b: { instance: "Cap", ref: "${1.faces.0.ref}" } }) },
        ],
      },
      {
        title: "What a connector is",
        hint: "Show the mate's labels (right-click the mate): a small triad on each part, red X, green Y, blue Z.",
        body: "A connector is a frame on a part: an origin and three axes. On a flat face it snaps to the centre, a corner, an edge's midpoint or a circle's centre. It is stored with the face it was made on, so when the part changes size the connector follows the face. Pick faces that define the function (the face the cap sits on), not whichever is nearest.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Slide the cap 20 mm along X",
        hint: "Edit Cap on base and set the offset X to 20 mm.",
        body: "An offset moves the second connector in the first one's frame, so the cap stays fastened, just somewhere else. Use offsets rather than dragging: they are exact and they survive design changes.",
        target: [asmTabTarget("Box"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "fastened").some((m) => (m.offset ?? []).some((v) => Math.abs(v) > 1e-6)),
        diagnose: (d) => (mates(d, "fastened").length ? "The mate's offset is still zero." : "Fasten the cap first."),
        demo: [{ tool: "edit_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Box"), mate: mates(c.doc, "fastened")[0]?.name ?? "Cap on base", offset: [20, 0, 0] }) }],
      },
      {
        title: "Turn it a quarter turn",
        hint: "Edit the mate again and set its angle to 90°.",
        body: "The angle turns the second part about the first connector's Z axis. If a part lands upside down, use Flip; if it is turned the wrong way, change the angle. Both keep the mate, so nothing else needs redoing.",
        target: [asmTabTarget("Box"), { selector: "button", name: "Add mate" }],
        done: (d) => coll<{ kind: string; angle_offset?: number }>(d, "mates").some((m) => m.kind === "fastened" && Math.abs(m.angle_offset ?? 0) > 1),
        diagnose: (d) => (mates(d, "fastened").length ? "The mate's angle is still 0°." : "Fasten the cap first."),
        demo: [{ tool: "edit_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Box"), mate: mates(c.doc, "fastened")[0]?.name ?? "Cap on base", angle: 90 }) }],
      },
      openAssembly("Box"),
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "asm-revolute",
    title: "Revolute mates, limits and driving",
    summary: "Pin an arm to a base so it turns like a hinge, limit its swing, and drive it to an angle.",
    minutes: 8,
    track: "assemblies",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-insert"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a base and an arm with holes",
        hint: "Base: an 80 × 50 mm plate, 10 mm thick, with an 8 mm hole 25 mm right of centre. Arm: a 60 × 12 mm bar, 5 mm thick, with an 8 mm hole near one end. Name both parts.",
        body: "A hinge turns about the axis of a pin through two holes. Modelling the holes first gives the mate something exact to snap to: the circle's centre and its axis.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Base", "Arm"),
        diagnose: (d) => missingParts(d, "Base", "Arm"),
        demo: modelParts([
          { ...BASE, holes: [{ at: [25, 0], d: 8 }] },
          { name: "Arm", at: [0, 60], size: [60, 12], depth: 5, holes: [{ at: [-24, 60], d: 8 }] },
        ]),
      },
      {
        title: "Insert both into an assembly",
        hint: "Add an Assembly tab named Hinge, insert Base (it is fixed), then Arm.",
        body: "The base is inserted first, so it is the fixed reference; the arm comes in free, beside it.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => !!inst(d, "Base") && !!inst(d, "Arm"),
        demo: insertParts(["Base", "Arm"], "Hinge", { create: true, beside: true }),
      },
      {
        title: "Add a revolute mate at the hole",
        hint: "Press the arrow beside Add mate, choose Revolute, click the edge of the base's hole, then the edge of the arm's hole.",
        body: "A mate joins two connectors. Clicking a hole's edge snaps the connector to the circle's centre with its Z axis along the hole: a revolute turns about that Z axis, so the arm swings about the pin. The first pick moves to meet the second, which stays; if the first part is fixed (the base), the second one moves instead.",
        target: [asmTabTarget("Hinge"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "revolute").length > 0,
        diagnose: (d) => (inst(d, "Arm") ? "No revolute mate yet: Add mate, Revolute, then a hole edge on each part." : "Insert the arm first."),
        demo: [{ tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Hinge"), kind: "revolute", name: "Pivot", a: conn("Base", [25, 0, 10]), b: conn("Arm", [-24, 60, 0]) }) }],
      },
      {
        title: "One degree of freedom",
        hint: "Look at the mate: Pivot leaves the arm one freedom, a turn about the pin.",
        body: "Revolute keeps the connectors' origins together and their Z axes in line, leaving one rotation (Rz). The classic mistake is a revolute on two flat faces: the axis is then the faces' normal through their centres, so the part spins about the wrong point. Snap to the hole's circle, or flip the mate if the part lands upside down.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Limit the swing to ±90°",
        hint: "Edit Pivot, turn on Limits and enter -90 and 90.",
        body: "Limits stop a joint where the real part would hit something: a hinge's stop, a lever's slot. Dragging, driving and animations all respect them, so motion studies cannot show impossible poses.",
        target: [asmTabTarget("Hinge"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "revolute").some((m) => (m.limits ?? []).some((l) => l.min != null && l.max != null)),
        diagnose: (d) => (mates(d, "revolute").length ? "Pivot has no limits yet: set a minimum and a maximum." : "Add the revolute mate first."),
        demo: [{ tool: "edit_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Hinge"), mate: mates(c.doc, "revolute")[0]?.name ?? "Pivot", limits: { min: -90, max: 90 } }) }],
      },
      {
        title: "Drive the arm to 45°",
        hint: "Open the Joints tab and type 45 for Pivot, or drag the arm.",
        body: "Driving sets a joint to an exact value and solves everything that depends on it. Use it to check clearances at the extremes of travel, not just in the pose you modelled.",
        target: [asmTabTarget("Hinge"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => turned(inst(d, "Arm")),
        diagnose: (d) => (mates(d, "revolute").length ? "The arm is still at 0°: drive Pivot to 45." : "Add the revolute mate first."),
        demo: [{ tool: "drive_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Hinge"), mate: mates(c.doc, "revolute")[0]?.name ?? "Pivot", value: 45 }) }],
      },
      openAssembly("Hinge"),
    ],
  },
  // ---------------------------------------------------------------- 4
  {
    id: "asm-slider",
    title: "Slider and cylindrical mates",
    summary: "Make a carriage slide along a rail within limits, and a collar that slides and turns on a shaft.",
    minutes: 9,
    track: "assemblies",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-revolute"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a rail and a carriage",
        hint: "Rail: a 120 × 20 mm rectangle extruded 10 mm. Carriage: a 30 × 30 mm rectangle beside it, extruded 12 mm. Name both parts.",
        body: "A slide is a part that moves along a straight line: a drawer, a 3D printer's carriage, a linear guide. The rail is the reference; the carriage moves.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Rail", "Carriage"),
        diagnose: (d) => missingParts(d, "Rail", "Carriage"),
        demo: modelParts([
          { name: "Rail", at: [0, 0], size: [120, 20], depth: 10 },
          { name: "Carriage", at: [0, 50], size: [30, 30], depth: 12 },
        ]),
      },
      {
        title: "Insert them into an assembly",
        hint: "Add an Assembly tab named Slide, insert Rail, then Carriage.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => !!inst(d, "Rail") && !!inst(d, "Carriage"),
        demo: insertParts(["Rail", "Carriage"], "Slide", { create: true, beside: true }),
      },
      {
        title: "Slide the carriage along the rail, ±45 mm",
        hint: "Add mate, Slider: click the rail's top face, then the carriage's bottom face. In the mate, turn on Limits from -45 to 45 mm.",
        body: "A slider leaves one freedom, a slide along the connectors' Z axis. The connector's Z must lie along the rail, not out of its top face: in the app, snap to a long edge or turn the connector so Z runs along the rail. Limits are the end stops: without them a carriage can slide off its rail.",
        target: [asmTabTarget("Slide"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "slider").some((m) => (m.limits ?? []).length > 0),
        diagnose: (d) => (mates(d, "slider").length ? "The slider has no limits yet." : "No slider mate yet."),
        demo: [
          {
            tool: "add_mate",
            args: (c: DemoContext) => ({ tab: asmArg(c, "Slide"), kind: "slider", name: "Slide", a: conn("Rail", [0, 0, 10], [1, 0, 0]), b: conn("Carriage", [0, 50, 0], [1, 0, 0]), limits: { min: -45, max: 45 } }),
          },
        ],
      },
      {
        title: "Drive the carriage to 30 mm",
        hint: "In the Joints tab, type 30 for Slide, or drag the carriage.",
        body: "Drive to both limits and look for collisions at each end: that is where designs usually fail. A value outside the limits is refused.",
        target: [asmTabTarget("Slide"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => Math.abs(at(inst(d, "Carriage"))[0]) > 20,
        diagnose: (d) => (mates(d, "slider").length ? "The carriage is still at 0: drive Slide to 30." : "Add the slider first."),
        demo: [{ tool: "drive_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Slide"), mate: mates(c.doc, "slider")[0]?.name ?? "Slide", value: 30 }) }],
      },
      {
        title: "Model a shaft and a collar",
        hint: "In the Component: an 8 mm circle extruded 60 mm (Shaft), and a 20 mm circle with an 8 mm hole extruded 8 mm (Collar).",
        body: "A collar on a shaft can slide along it and turn about it at the same time: two freedoms, which one cylindrical mate gives.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Shaft", "Collar"),
        diagnose: (d) => missingParts(d, "Shaft", "Collar"),
        demo: modelParts([
          { name: "Shaft", at: [100, 0], disc: 8, depth: 60 },
          { name: "Collar", at: [100, 40], disc: 20, depth: 8, holes: [{ at: [100, 40], d: 8 }] },
        ]),
      },
      {
        title: "Stand the shaft on the rail",
        hint: "Insert Shaft and Collar. Fasten the shaft's bottom face to the rail's top face, 50 mm from the centre.",
        body: "The shaft is fastened, not fixed: if the rail is moved or resized, the shaft goes with it. Keep one fixed part per assembly and fasten the rest of the frame to it.",
        target: [asmTabTarget("Slide"), { selector: "button", name: "Insert" }],
        done: (d) => !!inst(d, "Shaft") && !!inst(d, "Collar") && mates(d, "fastened").length > 0,
        diagnose: (d) => (inst(d, "Shaft") ? "Fasten the shaft to the rail." : "Insert the shaft and the collar."),
        demo: [
          ...insertParts(["Shaft", "Collar"], "Slide", { beside: true }),
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Slide"), kind: "fastened", name: "Shaft on rail", a: conn("Rail", [50, 0, 10]), b: conn("Shaft", [100, 0, 0]) }) },
        ],
      },
      {
        title: "A cylindrical mate for the collar",
        hint: "Add mate, Cylindrical: click the shaft's round face, then the collar's hole. Set the offset to 20 mm so it starts partway up.",
        body: "Cylindrical keeps the axes in line and leaves a slide along them and a turn about them. Revolute is the same with the slide taken away, slider with the turn taken away. If a part should only turn, do not use cylindrical and hope: the free slide shows up later as a part that drifts when dragged.",
        target: [asmTabTarget("Slide"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "cylindrical").length > 0,
        diagnose: (d) => (inst(d, "Collar") ? "No cylindrical mate yet." : "Insert the collar first."),
        demo: [
          {
            tool: "add_mate",
            args: (c: DemoContext) => ({ tab: asmArg(c, "Slide"), kind: "cylindrical", name: "Collar on shaft", a: conn("Shaft", [100, 0, 0]), b: conn("Collar", [100, 40, 0]), offset: 20 }),
          },
        ],
      },
      openAssembly("Slide"),
    ],
  },
  // ---------------------------------------------------------------- 5
  {
    id: "asm-relations",
    title: "Gear and rack-and-pinion relations",
    summary: "Couple two gears so one drives the other at a ratio, and turn a pinion into a rack's slide.",
    minutes: 10,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-slider"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a frame, two gears and a rack",
        hint: "Frame: 140 × 80 mm, 5 mm thick. Gear A: a 40 mm disc, Gear B: a 20 mm disc, each 6 mm thick with a small off-centre hole so you can see it turn. Rack: 100 × 10 mm, 6 mm thick.",
        body: "Relations couple motion, not shape: plain discs at the gears' pitch diameters are enough to set up and check a gear train. The pitch diameters (40 and 20 mm) set the ratio and the centre distance (20 + 10 = 30 mm).",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Frame", "Gear A", "Gear B", "Rack"),
        diagnose: (d) => missingParts(d, "Frame", "Gear A", "Gear B", "Rack"),
        demo: modelParts([
          { name: "Frame", at: [0, 0], size: [140, 80], depth: 5 },
          { name: "Gear A", at: [0, 100], disc: 40, depth: 6, holes: [{ at: [12, 100], d: 6 }] },
          { name: "Gear B", at: [60, 100], disc: 20, depth: 6, holes: [{ at: [65, 100], d: 4 }] },
          { name: "Rack", at: [0, 150], size: [100, 10], depth: 6 },
        ]),
      },
      {
        title: "Insert them into an assembly",
        hint: "Add an Assembly tab named Gears; insert Frame first, then the gears and the rack.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => ["Frame", "Gear A", "Gear B", "Rack"].every((n) => !!inst(d, n)),
        demo: insertParts(["Frame", "Gear A", "Gear B", "Rack"], "Gears", { create: true, beside: true }),
      },
      {
        title: "Pin both gears to the frame",
        hint: "Add two revolute mates: Gear A's centre on the frame 20 mm left of centre, Gear B's 10 mm right of centre.",
        body: "Each gear needs its own revolute: a relation couples two motions that already exist, it does not create them. Put the axes exactly one centre distance apart, or the gears would cut into each other or not mesh.",
        target: [asmTabTarget("Gears"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "revolute").length >= 2,
        diagnose: (d) => `${mates(d, "revolute").length} of 2 revolute mates.`,
        demo: [
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Gears"), kind: "revolute", name: "Gear A axle", a: conn("Frame", [-20, 0, 5]), b: conn("Gear A", [0, 100, 0]) }) },
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Gears"), kind: "revolute", name: "Gear B axle", a: conn("Frame", [10, 0, 5]), b: conn("Gear B", [60, 100, 0]) }) },
        ],
      },
      {
        title: "Couple them with a gear relation",
        hint: "Press Relation, choose Gear, pick Gear A axle then Gear B axle, and set the ratio to 2 (40 teeth to 20). Turn on Reverse: meshing gears turn opposite ways.",
        body: "The ratio is the turns of the second per turn of the first: the first gear's teeth over the second's (or pitch diameters). External gears turn in opposite directions, so the relation is reversed; a belt or chain keeps the direction. Get the sign wrong and the animation shows teeth running through each other.",
        target: [asmTabTarget("Gears"), { selector: "button", name: "Relation" }],
        done: (d) => relations(d, "gear").length > 0,
        diagnose: (d) => (mates(d, "revolute").length >= 2 ? "No gear relation yet." : "Pin both gears first."),
        demo: [{ tool: "add_relation", args: (c: DemoContext) => ({ tab: asmArg(c, "Gears"), kind: "gear", mate_a: "Gear A axle", mate_b: "Gear B axle", ratio: 2, reverse: true, name: "A drives B" }) }],
      },
      {
        title: "Add the rack with a slider and a rack-and-pinion relation",
        hint: "Mate the rack to the frame with a slider along X, just touching Gear A's pitch circle. Then Relation, Rack and pinion: Gear A axle and the rack's slider, 125.66 mm per turn.",
        body: "One turn of a pinion moves the rack by its pitch circumference: π × 40 mm = 125.66 mm. The same relation with a lead screw is a screw relation (pitch in mm per turn) inside one cylindrical mate.",
        target: [asmTabTarget("Gears"), { selector: "button", name: "Relation" }],
        done: (d) => relations(d, "rack_pinion").length > 0,
        diagnose: (d) => (mates(d, "slider").length ? "No rack-and-pinion relation yet." : "Add the rack's slider first."),
        demo: [
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Gears"), kind: "slider", name: "Rack slide", a: conn("Frame", [0, -25, 5], [1, 0, 0]), b: conn("Rack", [0, 150, 0], [1, 0, 0]), limits: { min: -40, max: 40 } }) },
          { tool: "add_relation", args: (c: DemoContext) => ({ tab: asmArg(c, "Gears"), kind: "rack_pinion", mate_a: "Gear A axle", mate_b: "Rack slide", distance_per_rev: 125.66, name: "Pinion drives rack" }) },
        ],
      },
      {
        title: "Turn Gear A a quarter turn",
        hint: "In the Joints tab, set Gear A axle to 90°.",
        body: "Driving one joint moves everything coupled to it: Gear B turns half a turn the other way, and the rack moves 31.4 mm. A relation that cannot be met (both gears also fastened, say) is reported instead of silently ignored.",
        target: [asmTabTarget("Gears"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => turned(inst(d, "Gear A")) && turned(inst(d, "Gear B")),
        diagnose: (d) => (relations(d, "gear").length ? "Gear A is still at 0°: drive Gear A axle to 90." : "Add the gear relation first."),
        demo: [{ tool: "drive_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Gears"), mate: "Gear A axle", value: 90 }) }],
      },
      openAssembly("Gears"),
    ],
  },
  // ---------------------------------------------------------------- 6
  {
    id: "asm-interference",
    title: "Interference and explode steps",
    summary: "Find parts that overlap with an interference check, and make an exploded view that shows how a box goes together.",
    minutes: 9,
    track: "assemblies",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-fastened"],
    tools: ["assembly"],
    steps: [
      {
        title: "Model a housing, a lid and a pin",
        hint: "Housing: 60 × 40 mm, 20 mm tall. Lid: 60 × 40 mm, 5 mm thick. Pin: a 6 mm circle extruded 30 mm. Name each part.",
        body: "A box, a lid and a pin that should go through both: except that nothing has a hole for the pin yet. The interference check will find that mistake.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Housing", "Lid", "Pin"),
        diagnose: (d) => missingParts(d, "Housing", "Lid", "Pin"),
        demo: modelParts([
          { name: "Housing", at: [0, 0], size: [60, 40], depth: 20 },
          { name: "Lid", at: [0, 60], size: [60, 40], depth: 5 },
          { name: "Pin", at: [60, 60], disc: 6, depth: 30 },
        ]),
      },
      {
        title: "Insert them into an assembly",
        hint: "Add an Assembly tab named Enclosure; insert Housing first, then Lid and Pin.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => ["Housing", "Lid", "Pin"].every((n) => !!inst(d, n)),
        demo: insertParts(["Housing", "Lid", "Pin"], "Enclosure", { create: true, beside: true }),
      },
      {
        title: "Fasten the lid on the housing",
        hint: "Add mate (Fastened): the housing's top face, then the lid's bottom face.",
        target: [asmTabTarget("Enclosure"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "fastened").length > 0,
        demo: [
          faceOf("Housing", "+Z"),
          faceOf("Lid", "-Z"),
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Enclosure"), kind: "fastened", name: "Lid on housing", a: { instance: "Housing", ref: "${0.faces.0.ref}" }, b: { instance: "Lid", ref: "${1.faces.0.ref}" } }) },
        ],
      },
      {
        title: "Put the pin through both",
        hint: "Fasten the pin so it starts 5 mm above the housing's floor, 15 mm right of centre.",
        body: "This is the deliberate mistake: the pin goes through solid material, because neither part has a hole for it. On screen it looks fine; only a check finds it.",
        target: [asmTabTarget("Enclosure"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "fastened").length >= 2,
        demo: [{ tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Enclosure"), kind: "fastened", name: "Pin", a: conn("Housing", [15, 0, 5]), b: conn("Pin", [60, 60, 0]) }) }],
      },
      {
        title: "Add explode steps",
        hint: "Select the lid, press Add explode step and move it 40 mm up (Z). Then the pin, 80 mm up.",
        body: "An exploded view moves parts apart along the way they are assembled, one step at a time, for assembly instructions and drawings. Order the steps the way a person would take the product apart: the last part on is the first out.",
        target: [asmTabTarget("Enclosure"), { selector: "button", name: "Add explode step" }],
        done: (d) => explodeSteps(d).length >= 2,
        diagnose: (d) => `${explodeSteps(d).length} of 2 explode steps.`,
        demo: [
          { tool: "add_explode_step", args: (c: DemoContext) => ({ tab: asmArg(c, "Enclosure"), instances: ["Pin"], translate: [0, 0, 80] }) },
          { tool: "add_explode_step", args: (c: DemoContext) => ({ tab: asmArg(c, "Enclosure"), instances: ["Lid"], translate: [0, 0, 40] }) },
        ],
      },
      openAssembly("Enclosure"),
      {
        title: "Check interference",
        hint: "Press Interference in the toolbar. The panel lists each pair of parts that overlap and by how much.",
        body: "The pin overlaps both the housing and the lid: the fix is a hole in each (sized for the fit you want), not moving the pin. Check after every big change and at the ends of every motion. A press fit shows up too: that one is intended, so set it aside rather than ignoring the whole list.",
        target: { selector: "button", name: "Interference" },
        done: (_d, ui) => ui.visible({ selector: ".dt-interference" }),
        demo: [{ command: "assembly.interference" }],
      },
      {
        title: "Play the exploded view",
        hint: "Open the Explode tab beside Mates and drag the Explode slider from 0 to 100 %.",
        body: "The slider plays the steps in order; each row can be edited, reordered or deleted. Exploding never moves the real positions: mates and the BOM are untouched.",
        target: { selector: '[role="tab"]', name: /^Explode/ },
        done: (_d, ui) => ui.visible({ selector: ".tab[data-tab-id][aria-selected=\"true\"]", name: /^Explode/ }),
        demo: [{ click: { selector: '[role="tab"]', name: /^Explode/ } }],
      },
    ],
  },
  // ---------------------------------------------------------------- 7
  {
    id: "asm-motion",
    title: "Motion study: poses and an animation",
    summary: "Build a two-joint arm, set its joints, save poses and play an animation between them.",
    minutes: 10,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-revolute"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a base and two links",
        hint: "Base: 60 × 60 mm, 10 mm thick. Link 1: 80 × 12 mm, 6 mm thick, a 6 mm hole near each end. Link 2: 60 × 10 mm, 6 mm thick, a 6 mm hole near one end.",
        body: "An arm with a shoulder and an elbow: two joints in series, the simplest mechanism whose motion is worth studying.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Base", "Link 1", "Link 2"),
        diagnose: (d) => missingParts(d, "Base", "Link 1", "Link 2"),
        demo: modelParts([
          { name: "Base", at: [0, 0], size: [60, 60], depth: 10 },
          { name: "Link 1", at: [0, 60], size: [80, 12], depth: 6, holes: [{ at: [-34, 60], d: 6 }, { at: [34, 60], d: 6 }] },
          { name: "Link 2", at: [0, 100], size: [60, 10], depth: 6, holes: [{ at: [-24, 100], d: 6 }] },
        ]),
      },
      {
        title: "Insert them into an assembly",
        hint: "Add an Assembly tab named Arm; insert Base, Link 1 and Link 2.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => ["Base", "Link 1", "Link 2"].every((n) => !!inst(d, n)),
        demo: insertParts(["Base", "Link 1", "Link 2"], "Arm", { create: true, beside: true }),
      },
      {
        title: "Shoulder and elbow joints",
        hint: "Two revolute mates at the holes: Shoulder (base to Link 1, limits ±120°) and Elbow (Link 1 to Link 2, limits ±135°).",
        body: "Name joints for what they are: the Joints panel, poses, animations and exports (URDF for robots) all use these names. Limits keep every pose physically possible.",
        target: [asmTabTarget("Arm"), { selector: "button", name: "Add mate" }],
        done: (d) => mates(d, "revolute").length >= 2,
        diagnose: (d) => `${mates(d, "revolute").length} of 2 joints.`,
        demo: [
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Arm"), kind: "revolute", name: "Shoulder", a: conn("Base", [0, 0, 10]), b: conn("Link 1", [-34, 60, 0]), limits: { min: -120, max: 120 } }) },
          { tool: "add_mate", args: (c: DemoContext) => ({ tab: asmArg(c, "Arm"), kind: "revolute", name: "Elbow", a: conn("Link 1", [34, 60, 6]), b: conn("Link 2", [-24, 100, 0]), limits: { min: -135, max: 135 } }) },
        ],
      },
      {
        title: "Set both joints",
        hint: "In the Joints tab, set Shoulder to 30° and Elbow to -60°.",
        body: "Setting joints by value is exact and repeatable, unlike dragging. Every joint you do not set holds still, so you can pose one at a time.",
        target: [asmTabTarget("Arm"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => turned(inst(d, "Link 1")) && turned(inst(d, "Link 2")),
        diagnose: (d) => (mates(d, "revolute").length >= 2 ? "Set Shoulder and Elbow away from 0°." : "Add both joints first."),
        demo: [{ tool: "set_joints", args: (c: DemoContext) => ({ tab: asmArg(c, "Arm"), joints: { Shoulder: 30, Elbow: -60 } }) }],
      },
      {
        title: "Save two poses",
        hint: "In the Joints tab, press Save pose and call it Reach. Then save Home with both joints at 0°.",
        body: "A pose is a named set of joint values: home, reach, folded for transport. Poses are the keyframes of animations and a quick way back to a known state after experimenting.",
        target: [asmTabTarget("Arm"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => poses(d).length >= 2,
        diagnose: (d) => `${poses(d).length} of 2 poses saved.`,
        demo: [
          { tool: "save_pose", args: (c: DemoContext) => ({ tab: asmArg(c, "Arm"), name: "Reach" }) },
          { tool: "save_pose", args: (c: DemoContext) => ({ tab: asmArg(c, "Arm"), name: "Home", joints: { Shoulder: 0, Elbow: 0 } }) },
        ],
      },
      {
        title: "Make an animation",
        hint: "Open Trajectory and add keyframes Home, Reach, a wave (Shoulder -45°, Elbow 90°) and Home again.",
        body: "An animation eases from keyframe to keyframe without any joint going faster than the speed limit, so its timing is realistic. Play it with Interference on live to catch collisions anywhere along the way, not just at the keyframes.",
        target: [asmTabTarget("Arm"), { selector: "button", name: "Trajectory" }],
        done: (d) => animations(d).length > 0,
        diagnose: (d) => (poses(d).length >= 2 ? "No animation yet." : "Save the Home and Reach poses first."),
        demo: [
          {
            tool: "create_animation",
            args: (c: DemoContext) => ({ tab: asmArg(c, "Arm"), name: "Wave", steps: [{ pose: "Home" }, { pose: "Reach", hold_s: 0.5 }, { joints: { Shoulder: -45, Elbow: 90 } }, { pose: "Home" }] }),
          },
        ],
      },
      openAssembly("Arm"),
      {
        title: "Open the trajectory",
        hint: "Press Trajectory in the toolbar and play Wave.",
        body: "The timeline shows each keyframe and how long the move takes at the speed limit. Export it as CSV or JSON to drive a real robot, or use it to make an assembly video.",
        target: { selector: "button", name: "Trajectory" },
        done: (_d, ui) => ui.visible({ selector: ".dt-trajectory" }),
        demo: [{ command: "assembly.trajectory" }],
      },
    ],
  },
  // ---------------------------------------------------------------- 8
  {
    id: "asm-studio-mates",
    title: "Mates in the Component",
    summary: "Place one part on another with a Component mate, then cut a hole through both in place.",
    minutes: 7,
    track: "assemblies",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-fastened"],
    tools: ["mate", "extrude"],
    steps: [
      {
        title: "Model a base and a block",
        hint: "Base: an 80 × 50 mm rectangle extruded 10 mm. Block: a 30 × 20 mm rectangle beside it, extruded 20 mm. Both New parts.",
        body: "Sometimes parts must be designed where they will sit: a hole through two parts must line up. A Component mate puts one part against another in the Component itself.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Base", "Block"),
        diagnose: (d) => missingParts(d, "Base", "Block"),
        demo: modelParts([BASE, { name: "Block", at: [0, 60], size: [30, 20], depth: 20 }]),
      },
      {
        title: "Mate the block onto the base",
        hint: "Press Mate in the toolbar (Body tools), keep Fastened, pick the base's top face (Stays), then the block's bottom face (Moves).",
        body: "A Component mate is a feature: it moves the second part's body at that point in the history, face to face like an assembly mate. Features after it see the part in its new place.",
        target: { selector: "button", name: "Mate" },
        needsKernel: true,
        done: (d) => count(d, "mate") > 0,
        demo: [faceOf("Base", "+Z"), faceOf("Block", "-Z"), { tool: "add_studio_mate", args: { type: "fastened", first: ["${0.faces.0.ref}"], second: ["${1.faces.0.ref}"], name: "Block on base" } }],
      },
      {
        title: "Drill through both",
        hint: "Sketch a 6 mm circle on the block's top face, at the centre, and extrude it as Remove, Symmetric, 100 mm.",
        body: "Because the block now sits on the base, one cut goes through both parts and the holes line up by construction. A Remove extrude cuts every part it passes through unless you limit it with Merge with.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => feats(d, "extrude").some((f) => f.params.operation?.t === "choice" && f.params.operation.v === "remove"),
        demo: [
          faceOf("Block", "+Z"),
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Hole sketch", entities: [{ type: "circle", id: "hole", center: [0, 0], diameter: 6 }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "remove", end: "symmetric", depth: 100, name: "Through hole" } },
        ],
      },
      {
        title: "Move the block, and the hole follows",
        hint: "Edit Block on base and set Offset to 5 mm: the block lifts off the base.",
        body: "Change the mate and every later feature rebuilds against the part's new place: the hole is still through both. That is the point of designing in place, and also its risk: a later feature can depend on where a mate put a part.",
        target: { selector: ".tree li", name: /Block on base/ },
        done: (d) => feats(d, "mate").some((f) => f.params.offset?.t === "expr" && !/^\s*0(\s*mm)?\s*$/.test(String(f.params.offset.v))),
        diagnose: (d) => (count(d, "mate") ? "The mate's offset is still 0 mm." : "Add the Component mate first."),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: feats(c.doc, "mate")[0]?.id ?? "Block on base", params: { offset: "5 mm" } }) }],
      },
      {
        title: "Component mate or assembly mate?",
        hint: "Use the one that matches what the parts do.",
        body: "A Component mate places parts for modelling: it has no motion, no limits, no relations, and it does not appear in the BOM's assembly. Parts that move, or that are bought (screws, bearings), belong in an Assembly with assembly mates. Do not build a mechanism out of Component mates: it cannot be driven or checked for interference along its travel.",
        kind: "read",
        done: () => false,
      },
    ],
  },
];

// ================================================================ advanced lessons (levels 3 to 5)
//
// The advanced lessons work across tabs: several Components, assemblies
// inside assemblies, and in-context design. Their checks therefore find tabs
// by name (or a Component by the part it models), never "the first one".
//
// In-context references are captured the way the Component captures a
// ghost pick (partstudio/r6/useStudioContext.ts): the other part is rebuilt
// in its own Component, `captureGeom` turns the picked face or edge into numbers
// in this studio's coordinates, and the context entry stores them under a
// key that sketches use as `ctx:<context>:<key>`. The Assistant's tools do
// not take `ctx:` references, so those steps write the same ops the Part
// Component writes when the learner picks a ghost.

type M16 = number[];

// The in-context capture code (partstudio/r6/context.ts) and the active Component load with the demo that captures,
// never with this module: a lazy lesson chunk that imports what the first load also uses makes the bundler split
// those modules into many shared chunks, which grows the first load. The two collection helpers below are the
// same one-liners as context.ts's (collection "contexts").
type R6 = typeof import("../../partstudio/r6/context");
let r6: R6 | null = null;
const loadR6 = async (): Promise<R6> => (r6 ??= await import("../../partstudio/r6/context"));
const contextsOf = (doc: Document, tab: string): Record<string, StudioContext> =>
  ((doc.tabs[tab]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.contexts ?? {}) as Record<string, StudioContext>;
const setContextOp = (tab: string, id: string, value: StudioContext | null): Op => ({ op: "set_entry", tab, collection: "contexts", id, value } as Op);
/** captureGeom, once the capture code has loaded (picks run inside captureRefs, after loadR6). */
const captureGeom: R6["captureGeom"] = (...a) => r6!.captureGeom(...a);

const tabNamed = (d: Document, name: string) => Object.values(d.tabs).find((t) => t.name === name);
function featsOf(d: Document, tab: string | undefined, kind: string): Feature[] {
  const t = tab ? d.tabs[tab] : undefined;
  return t && t.kind.type === "part_studio" ? orderedFeatures(t.kind).filter((f) => f.kind === kind) : [];
}
const featsIn = (d: Document, studio: string, kind: string) => featsOf(d, tabNamed(d, studio)?.id, kind);
/** The Component whose extrude makes `part` (the lesson's own Component, whatever it is called). */
const studioWith = (d: Document, part: string) =>
  Object.values(d.tabs).find((t) => t.kind.type === "part_studio" && Object.values(t.kind.features).some((f) => f.kind === "extrude" && f.name === part));
const madeIn = (d: Document, studio: string, part: string) => featsIn(d, studio, "extrude").some((f) => f.name === part);
const varOf = (d: Document, part: string, name: string): string | undefined => {
  const t = studioWith(d, part);
  return t && t.kind.type === "part_studio" ? t.kind.variables?.[name] : undefined;
};
const mmOf = (expr: string | undefined) => Number(/^\s*(-?[\d.]+)\s*(mm)?\s*$/.exec(expr ?? "")?.[1] ?? NaN);

/** An assembly's collection, by the assembly's name. */
function asmColl<T>(d: Document, asm: string, name: string): T[] {
  const t = tabNamed(d, asm);
  return t && t.kind.type === "assembly" ? (Object.values(t.kind.collections?.[name] ?? {}) as T[]) : [];
}
const instsIn = (d: Document, asm: string) => asmColl<Inst & { kind?: string; source: { tab: string; part: string }; suppressed?: boolean }>(d, asm, "instances");
const instIn = (d: Document, asm: string, name: string) => instsIn(d, asm).find((i) => i.name === name);
const matesIn = (d: Document, asm: string, kind?: string) => asmColl<MateRow & { a: string; b: string; flip?: boolean }>(d, asm, "mates").filter((m) => !kind || m.kind === kind);
const relationsIn = (d: Document, asm: string, kind: string) => asmColl<RelationRow>(d, asm, "relations").filter((r) => r.kind?.type === kind);

/** Whether a pose is turned at all from how the part was modelled. */
const rotated = (i: { transform: number[] } | undefined, by = 0.05) => !!i && [0, 5, 10].some((k) => Math.abs(i.transform[k] - 1) > by);

/** A tab, its coach mark, and a step that opens it. */
const tabTarget = (name: string) => ({ selector: ".tab[data-tab-id]", name, side: "right" as const });
const tabOpen = (name: string) => (_d: Document, ui: LessonUi) => ui.visible({ selector: ".tab[data-tab-id][aria-selected=\"true\"]", name });
function openTab(name: string, title: string, hint: string, body?: string, needsKernel?: boolean) {
  return { title, hint, ...(body ? { body } : {}), target: tabTarget(name), done: tabOpen(name), demo: [{ click: tabTarget(name) }] as DemoCall[], ...(needsKernel ? { needsKernel } : {}) };
}
/** An instance's row in the Assembly tab's list (its name button). */
const rowTarget = (name: string) => ({ selector: ".dt-instances .dt-row-main", name: new RegExp(`^${name}`) });
const rowSelected = (name: string) => (_d: Document, ui: LessonUi) => ui.visible({ selector: ".dt-instances .dt-row.is-selected", name: new RegExp(name) });

// ---------------------------------------------------------------- in-context captures

/** A studio's in-context snapshot (the first; the lessons make one per Component). */
function contextOf(d: Document, studio: string): [string, StudioContext] | undefined {
  const t = tabNamed(d, studio);
  return t ? Object.entries(contextsOf(d, t.id))[0] : undefined;
}
const capturedRefs = (d: Document, studio: string) => Object.values(contextOf(d, studio)?.[1].refs ?? {});
/** The newest sketch of a Component, and the projections its geometry keeps. */
const lastSketchIn = (d: Document, studio: string) => featsIn(d, studio, "sketch").at(-1);
function projectionsOf(f: Feature | undefined): { ref: string }[] {
  const g = f?.params.geometry;
  return g?.t === "json" ? (((g.v as { projections?: { ref: string }[] }).projections ?? []) as { ref: string }[]) : [];
}
const sketchPlane = (f: Feature | undefined) => (f?.params.plane?.t === "refs" ? f.params.plane.v[0] : undefined);
const inContextSketch = (d: Document, studio: string) => (sketchPlane(lastSketchIn(d, studio)) ?? "").startsWith("ctx:");
const projectedFromContext = (d: Document, studio: string, n = 1) => projectionsOf(lastSketchIn(d, studio)).filter((p) => p.ref.startsWith("ctx:")).length >= n;

interface Captured {
  tab: string;
  ctxId: string;
  context: StudioContext;
  /** `ctx:<context>:<key>` for each captured ref, in the order asked. */
  refs: string[];
}

type Pick = (body: RegenBody, m: M16) => string[];
const edgeFaces = (ref: string) => ref.replace(/^edge:/, "").split("#")[0].split("|");

/**
 * The planar face of `body` facing along `dir` (in the studio's coordinates): the one furthest along it ("far", an
 * outside face such as a top), or the nearest ("near", an inside face such as a jaw facing back into the part).
 */
const faceFacing = (dir: [number, number, number], which: "far" | "near" = "far"): Pick => (body, m) => {
  let best: { ref: string; at: number } | null = null;
  for (const f of body.faceInfo) {
    const g = captureGeom(body, f.ref, m);
    if (g?.type !== "plane") continue;
    const along = g.normal[0] * dir[0] + g.normal[1] * dir[1] + g.normal[2] * dir[2];
    if (along < 0.999) continue;
    const at = (g.origin[0] * dir[0] + g.origin[1] * dir[1] + g.origin[2] * dir[2]) * (which === "far" ? 1 : -1);
    if (!best || at > best.at) best = { ref: f.ref, at };
  }
  return best ? [best.ref] : [];
};
/** The straight edges of the face `face` picks that run along `axis` (0 x, 1 y, 2 z), lowest `by` coordinate first. */
const edgesAlong = (face: Pick, axis: number, by: number): Pick => (body, m) => {
  const f = face(body, m)[0];
  if (!f) return [];
  const name = f.replace(/^face:/, "");
  const lines = (body.edges ?? [])
    .filter((e) => edgeFaces(e.ref).includes(name))
    .map((e) => ({ ref: e.ref, g: captureGeom(body, e.ref, m) }))
    .filter((x): x is { ref: string; g: Extract<NonNullable<typeof x.g>, { type: "line" }> } => x.g?.type === "line")
    .filter((x) => Math.abs(x.g.end[axis] - x.g.start[axis]) > 0.5 * Math.hypot(x.g.end[0] - x.g.start[0], x.g.end[1] - x.g.start[1], x.g.end[2] - x.g.start[2]));
  return lines.sort((a, b) => a.g.mid[by] - b.g.mid[by]).map((x) => x.ref);
};
/** The largest circular edge (a bearing's or a boss's outside). */
const biggestCircle: Pick = (body, m) => {
  let best: { ref: string; r: number } | null = null;
  for (const e of body.edges ?? []) {
    const g = captureGeom(body, e.ref, m);
    if (g?.type === "circle" && !g.start && (!best || g.radius > best.r + 1e-6)) best = { ref: e.ref, r: g.radius };
  }
  return best ? [best.ref] : [];
};

/**
 * Capture geometry of `instance` into `studio`'s context, as picking its ghost does: the other part is rebuilt in its
 * own Component and the picked refs are stored as numbers in this studio's coordinates. Returns what the op stores.
 */
async function captureRefs(c: DemoContext, studio: string, instance: string, pick: Pick): Promise<Captured> {
  const tab = tabNamed(c.doc, studio);
  const found = tab ? Object.entries(contextsOf(c.doc, tab.id))[0] : undefined;
  if (!tab || !found) throw new Error(`${studio} is not being edited in context yet.`);
  const [ctxId, ctx] = found;
  const inst = ctx.instances.find((i) => i.name === instance);
  if (!inst) throw new Error(`${instance} is not in the context: update the context first.`);
  const { refKey, geomLabel } = await loadR6();
  const { activeStudio } = await import("../../ai/activeStudio");
  const host = activeStudio() as unknown as { regenTab?(tab: string, cfg: string | null, ops: Op[]): Promise<{ bodies: RegenBody[] }> } | null;
  if (!host?.regenTab) throw new Error("Open a Component first.");
  const regen = await host.regenTab(inst.source.tab, inst.source.configuration ?? null, []);
  const body = regen.bodies.find((b) => b.id === inst.source.part);
  if (!body) throw new Error(`${instance} has no geometry to capture.`);
  const picked = pick(body, inst.transform);
  if (!picked.length) throw new Error(`Nothing on ${instance} to capture.`);
  let next = ctx;
  const refs: string[] = [];
  for (const ref of picked) {
    const geom = captureGeom(body, ref, inst.transform);
    if (!geom) throw new Error(`${ref} of ${instance} cannot be captured.`);
    const key = refKey(next, inst.id, ref);
    next = { ...next, refs: { ...next.refs, [key]: { instance: inst.id, ref, label: geomLabel(inst.name, geom), geom } } };
    refs.push(`ctx:${ctxId}:${key}`);
  }
  return { tab: tab.id, ctxId, context: next, refs };
}

/**
 * Store a capture and use it in the studio's newest sketch, as one change: the sketch moved onto a captured face
 * (`plane`, an index into the capture's refs) and sketch entities linked to captured edges (`project`).
 */
function useCapture(c: DemoContext, studio: string, use: { plane?: number; project?: { ref: number; line?: string; circle?: string }[] }): Op {
  const cap = c.results.at(-1) as Captured;
  const ops: Op[] = [setContextOp(cap.tab, cap.ctxId, cap.context)];
  const sk = lastSketchIn(c.doc, studio);
  if (sk && use.plane != null) ops.push({ op: "set_param", tab: cap.tab, feature: sk.id, key: "plane", value: { t: "refs", v: [cap.refs[use.plane]] } });
  if (sk && use.project?.length && sk.params.geometry?.t === "json") {
    const g = sk.params.geometry.v as { entities: { id: string; type: string }[]; projections?: unknown[] };
    // The lesson's sketches name their entities; a learner's own sketch is linked by its lines and circles in order.
    const byType = (type: string, n: number) => g.entities.filter((e) => e.type === type)[n]?.id;
    const items = use.project.map((p, n) => ({
      ref: cap.refs[p.ref],
      ...(p.line ? { line: g.entities.some((e) => e.id === p.line) ? p.line : byType("line", n * 2) } : {}),
      ...(p.circle ? { circle: g.entities.some((e) => e.id === p.circle) ? p.circle : byType("circle", 0) } : {}),
    }));
    ops.push({ op: "set_param", tab: cap.tab, feature: sk.id, key: "geometry", value: { t: "json", v: { ...g, projections: [...(g.projections ?? []), ...items] } } });
  }
  return ops.length === 1 ? ops[0] : { op: "batch", ops };
}

/** The Component's in-context island: Update context re-captures every reference from the assembly as it is now. */
const UPDATE_CONTEXT = { selector: ".ps-r6-ctx button", name: /Update context/ };
const CONTEXT_CHIP = { selector: ".ps-r6-ctx" };

// ---------------------------------------------------------------- helpers for the mates, mechanisms and variants lessons

interface ConnRow { id: string; instance: string; origin: number[]; z_axis: number[]; ref?: string }
const connsIn = (d: Document, asm: string) => asmColl<ConnRow>(d, asm, "connectors");
/** The connectors made on an edge of `instance` (an instance name). */
const edgeConns = (d: Document, asm: string, instance: string) => {
  const id = instIn(d, asm, instance)?.id;
  return connsIn(d, asm).filter((c) => c.instance === id && (c.ref ?? "").startsWith("edge:"));
};
interface EdgeHit { ref: string; start_mm: number[]; end_mm: number[]; direction?: number[] }
/** Of a find_edges result, the edge furthest along Y (a box's back edge). */
const backmost = (r: unknown): EdgeHit => [...((r as { edges: EdgeHit[] }).edges ?? [])].sort((a, b) => b.start_mm[1] + b.end_mm[1] - (a.start_mm[1] + a.end_mm[1]))[0];
/**
 * A connector on a straight edge has Z along the edge, whichever way the kernel ran it. Flip it so Z points along -X,
 * and take X straight up, so both sides of the hinge agree and a positive angle opens the lid.
 */
const hingeConnector = (asm: string, instance: string, edge: EdgeHit) => ({ tab: asm, instance, ref: edge.ref, x_axis: [0, 0, 1], flip_z: (edge.direction?.[0] ?? 1) > 0 });

/** The variant recipe of an assembly as it is now (incontext/variants.ts `captureVariant`), saved and made active. */
function saveVariant(c: DemoContext, asm: string, id: string, name: string, order: string): Op {
  const t = tabNamed(c.doc, asm);
  if (!t) throw new Error(`There is no assembly ${asm}.`);
  const parts = Object.fromEntries(instsIn(c.doc, asm).map((i) => [i.id, { tab: i.source.tab, configuration: (i.source as { configuration?: string | null }).configuration ?? null, suppressed: !!i.suppressed }]));
  return {
    op: "batch",
    ops: [
      { op: "set_entry", tab: t.id, collection: "variants", id, value: { id, name, order, parts } },
      { op: "set_entry", tab: t.id, collection: "state", id: "variant", value: { id } },
    ],
  };
}
const variantsIn = (d: Document, asm: string) => asmColl<{ id: string; name: string; parts: Record<string, { tab: string }> }>(d, asm, "variants");
const activeVariant = (d: Document, asm: string) => (asmColl<{ id: string }>(d, asm, "state")[0] ?? null)?.id ?? null;
/** A Component forked as an iteration of `family` (incontext/iterations.ts records it in `collections.iteration.self`). */
const iterationOf = (d: Document, family: string | undefined) =>
  Object.values(d.tabs).find((t) => t.kind.type === "part_studio" && (t.kind.collections?.iteration?.self as { family?: string } | undefined)?.family === family);

/** The four corner holes of the stack's plates (60 × 35 mm apart). */
const HOLES_4: [number, number][] = [[-30, -17.5], [30, -17.5], [30, 17.5], [-30, 17.5]];
/** Insert fasteners in holes: its Insert button, once the selected part's holes have a screw to take. */
const INSERT_SCREWS = { selector: '.lib-fast button[type="submit"]:not([aria-disabled="true"]):not(:disabled)', name: /^Insert (\d+ screws|screw)$/ };
const JOINT_PARTS = ["Table", "Puck", "Stick", "Pin", "Rod", "Link"];
const STAGE_PARTS = ["Frame", "Motor gear", "Screw gear", "Lead screw", "Nut"];
const CART_PARTS = ["Chassis", "Tyre", "Hub", "Mast", "Sensor"];

const ADVANCED: Lesson[] = [
  // ---------------------------------------------------------------- A1: bringing parts in
  {
    id: "asm-bring-in",
    title: "Bring parts in: copies, placement and auto-fasteners",
    summary: "Insert several instances of one part at exact positions, mate a stack together, then fill its holes with screws and nuts from the standard parts library.",
    minutes: 12,
    track: "assemblies",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-fastened"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a plate, a spacer and a top plate",
        hint: "Plate: 80 × 50 mm, 6 mm thick, four 3.4 mm holes 60 × 35 mm apart. Spacer: an 8 mm disc with a 3.4 mm hole, 10 mm tall. Top: 80 × 50 mm, 3 mm thick, with the same holes. Name each part.",
        body: "A 3.4 mm hole is the medium clearance hole for an M3 screw (ISO 273). Auto-fasteners read hole sizes like this to choose the screw, so model holes at their real clearance size, not at the screw's nominal size.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Plate", "Spacer", "Top"),
        diagnose: (d) => missingParts(d, "Plate", "Spacer", "Top"),
        demo: modelParts([
          { name: "Plate", at: [0, 0], size: [80, 50], depth: 6, holes: HOLES_4.map((h) => ({ at: h, d: 3.4 })) },
          { name: "Spacer", at: [70, 0], disc: 8, depth: 10, holes: [{ at: [70, 0], d: 3.4 }] },
          { name: "Top", at: [0, 70], size: [80, 50], depth: 3, holes: HOLES_4.map(([x, y]) => ({ at: [x, y + 70] as [number, number], d: 3.4 })) },
        ]),
      },
      {
        title: "Start an assembly with the plate",
        hint: "Add an Assembly tab named Stack and insert Plate.",
        body: "The plate is the frame of this product, so it goes in first and is fixed.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => !!instIn(d, "Stack", "Plate"),
        demo: insertParts(["Plate"], "Stack", { create: true }),
      },
      {
        title: "Insert four spacers at exact positions",
        hint: "Insert Spacer four times. In each instance's position, type the hole's X and Y and Z = 6 mm, so each stands on a hole.",
        body: "Four instances of one part, not four parts: change the spacer once and all four change, and the BOM counts quantity 4 of one part number. Placed by numbers they sit in the right place, but nothing holds them there yet: each still has six degrees of freedom.",
        target: [tabTarget("Stack"), { selector: "button", name: "Insert" }],
        done: (d) => instsIn(d, "Stack").filter((i) => i.name.startsWith("Spacer")).length >= 4,
        diagnose: (d) => `${instsIn(d, "Stack").filter((i) => i.name.startsWith("Spacer")).length} of 4 spacers inserted.`,
        demo: HOLES_4.map(([x, y], n): DemoCall => ({ tool: "insert_instance", args: { tab: "Stack", part_studio: "Component 1", part: "Spacer", name: `Spacer ${n + 1}`, position: [x - 70, y, 6] } })),
      },
      {
        title: "Fasten each spacer over its hole",
        hint: "Add a fastened mate for each spacer: the plate's hole edge, then the spacer's bottom edge.",
        body: "Placing a part by numbers is not the same as holding it. A fastened mate on the hole's axis keeps the spacer on its hole when the plate moves or the hole pattern changes. The DOF badges drop to zero as each one is mated.",
        target: [tabTarget("Stack"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Stack", "fastened").length >= 4,
        diagnose: (d) => `${matesIn(d, "Stack", "fastened").length} of 4 spacers fastened.`,
        demo: HOLES_4.map(([x, y], n): DemoCall => ({ tool: "add_mate", args: { tab: "Stack", kind: "fastened", name: `Spacer ${n + 1} on plate`, a: conn("Plate", [x, y, 6]), b: conn(`Spacer ${n + 1}`, [70, 0, 0]) } })),
      },
      {
        title: "Put the top plate on the spacers",
        hint: "Insert Top and fasten it to the plate, centre on centre, with an offset of 10 mm (the spacers' height).",
        body: "The top plate is fastened to the plate, not to a spacer: the plate is the reference for the whole stack. The offset is the spacer height; if the spacers change, change this one number.",
        target: [tabTarget("Stack"), { selector: "button", name: "Add mate" }],
        done: (d) => !!instIn(d, "Stack", "Top") && matesIn(d, "Stack", "fastened").length >= 5,
        diagnose: (d) => (instIn(d, "Stack", "Top") ? "Fasten the top plate to the plate." : "Insert Top."),
        demo: [
          { tool: "insert_instance", args: { tab: "Stack", part_studio: "Component 1", part: "Top", name: "Top", placement: "beside" } },
          { tool: "add_mate", args: { tab: "Stack", kind: "fastened", name: "Top on spacers", a: conn("Plate", [0, 0, 6]), b: conn("Top", [0, 70, 0]), offset: 10 } },
        ],
      },
      openTab("Stack", "Open the assembly", "Click the Stack tab."),
      {
        title: "Select the top plate",
        hint: "Click Top in the Instances list.",
        body: "Auto-fasteners start from the part you select: a screw goes in from the top plate's side, down through the spacers and the plate. Every part's holes are listed, but a stack takes one screw, from the side you will assemble it from.",
        target: rowTarget("Top"),
        done: rowSelected("Top"),
        demo: [{ click: rowTarget("Top") }],
      },
      {
        title: "Insert fasteners in holes",
        hint: "Press Insert fasteners in holes (in the command search, or the Standard parts menu).",
        body: "Thrivima follows the top plate's hole down through the parts it lines up with, measures the grip (3 + 10 + 6 mm here), and suggests a screw: its size from the hole, its length rounded up to a standard one so that a nut and two threads fit, and a nut because the far side is open. A tapped hole takes the thread instead of a nut.",
        target: { selector: "button", name: "Insert" },
        done: (_d, ui) => ui.visible(INSERT_SCREWS),
        diagnose: () => "Select Top, then open Insert fasteners in holes with the Stack assembly open.",
        demo: [{ command: "library.fasteners" }],
      },
      {
        title: "Insert a screw and its nut",
        hint: "Check the suggestion (ISO 4762 M3×25 with an ISO 4032 nut), press Insert screw, then Done.",
        body: "The screw comes in fastened on the hole's axis, its nut under the plate, and both join the top plate's link so they move with it. They are library parts: exact geometry, flagged as purchased hardware with their ISO designation in the BOM. Plain holes are offered one at a time; the holes of one Hole feature form a group and fill together with Insert 4 screws.",
        target: INSERT_SCREWS,
        done: (d) => instsIn(d, "Stack").filter((i) => !/^(Plate|Top|Spacer)/.test(i.name)).length >= 2,
        diagnose: (d) => `${instsIn(d, "Stack").filter((i) => !/^(Plate|Top|Spacer)/.test(i.name)).length} fasteners so far.`,
        demo: [{ click: INSERT_SCREWS }, { click: { selector: ".lib-fast button", name: "Done" } }],
      },
      {
        title: "Parts from elsewhere",
        hint: "Open the arrow beside Insert: Insert part, Insert from file and Insert from another document.",
        body: "Insert from file brings in a STEP model (a supplier's motor, a board). Insert from another document links a part or an assembly from a library document: pinned to a version, it never changes under you until you update the link; following the workspace, it always shows the latest. Pin anything you release; follow only while you are designing both together.",
        kind: "read",
        target: { selector: "button", name: "Insert" },
        done: () => false,
      },
      {
        title: "Check interference",
        hint: "Press Interference in the toolbar.",
        body: "No clashes: the 3.4 mm holes clear the M3 screws. A screw in a tapped hole does overlap its thread on purpose; set such pairs aside in the panel rather than ignoring the whole list.",
        target: { selector: "button", name: "Interference" },
        done: (_d, ui) => ui.visible({ selector: ".dt-interference" }),
        demo: [{ command: "assembly.interference" }],
      },
    ],
  },
  // ---------------------------------------------------------------- A2: connectors on edges and axes
  {
    id: "asm-connectors",
    title: "Connectors on edges and axes: a hinged lid",
    summary: "Make connectors on straight edges and round faces, flip and offset them, hinge a lid on its back edge, and watch the connectors follow a design change.",
    minutes: 14,
    track: "assemblies",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-revolute"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a box, a lid and a pin",
        hint: "Box: 60 × 40 mm, 25 mm tall. Lid: 60 × 40 mm, 4 mm thick, with a 6.4 mm hole 15 mm right of centre. Pin: a 6 mm disc, 14 mm long. Name each part.",
        body: "The lid will turn about the box's back top edge, so that edge is the reference that matters. Nothing here has a hole for a hinge pin: an edge is enough to define the axis.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Box", "Lid", "Pin"),
        diagnose: (d) => missingParts(d, "Box", "Lid", "Pin"),
        demo: modelParts([
          { name: "Box", at: [0, 0], size: [60, 40], depth: 25 },
          { name: "Lid", at: [0, 60], size: [60, 40], depth: 4, holes: [{ at: [15, 60], d: 6.4 }] },
          { name: "Pin", at: [80, 60], disc: 6, depth: 14 },
        ]),
      },
      {
        title: "Insert them into an assembly",
        hint: "Add an Assembly tab named Hinged box; insert Box, Lid and Pin.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => ["Box", "Lid", "Pin"].every((n) => !!instIn(d, "Hinged box", n)),
        demo: insertParts(["Box", "Lid", "Pin"], "Hinged box", { create: true, beside: true }),
      },
      {
        title: "A connector on the box's hinge edge",
        hint: "Press Connector and click the box's back top edge. Turn the connector so Z runs along the edge to the left (Flip if it points right) and X points up.",
        body: "On a straight edge, a connector sits at the edge's middle with Z along the edge: exactly a hinge axis. Which way Z runs depends on how the edge was made, so set it on purpose: here Z points to -X, so that with the right-hand rule a positive angle lifts the lid.",
        target: [tabTarget("Hinged box"), { selector: "button", name: "Add mate" }],
        done: (d) => edgeConns(d, "Hinged box", "Box").length > 0,
        diagnose: () => "Make a connector on the box's back top edge.",
        demo: [
          faceOf("Box", "+Z"),
          { tool: "find_edges", args: { face: "${0.faces.0.ref}", along: "x" } },
          { tool: "add_mate_connector", args: (c: DemoContext) => hingeConnector("Hinged box", "Box", backmost(c.results[1])) },
        ],
      },
      {
        title: "And one on the lid's back edge",
        hint: "Make a connector on the lid's back bottom edge the same way: Z to the left, X up.",
        body: "Both connectors agree: same Z, same X. A mate then puts one exactly on the other, so the lid lands with its back edge on the box's back edge, the right way up.",
        target: [tabTarget("Hinged box"), { selector: "button", name: "Add mate" }],
        done: (d) => edgeConns(d, "Hinged box", "Lid").length > 0,
        demo: [
          faceOf("Lid", "-Z"),
          { tool: "find_edges", args: { face: "${0.faces.0.ref}", along: "x" } },
          { tool: "add_mate_connector", args: (c: DemoContext) => hingeConnector("Hinged box", "Lid", backmost(c.results[1])) },
        ],
      },
      {
        title: "Hinge the lid with a revolute",
        hint: "Add mate, Revolute: pick the box's connector, then the lid's. Name it Hinge and limit it to 0° to 110°.",
        body: "A revolute keeps the two Z axes in line and the origins together, so the lid turns about the box's edge. The limits are the real stops: 0° closed, 110° where the lid would rest against a wall.",
        target: [tabTarget("Hinged box"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Hinged box", "revolute").length > 0,
        diagnose: (d) => (edgeConns(d, "Hinged box", "Lid").length ? "Add a revolute between the two edge connectors." : "Make both edge connectors first."),
        demo: [
          {
            tool: "add_mate",
            args: (c: DemoContext) => ({ tab: "Hinged box", kind: "revolute", name: "Hinge", a: edgeConns(c.doc, "Hinged box", "Box")[0]?.id ?? "box", b: edgeConns(c.doc, "Hinged box", "Lid")[0]?.id ?? "lid", limits: { min: 0, max: 110 } }),
          },
        ],
      },
      {
        title: "What Z means on each reference",
        hint: "Show the mate's labels and look at the triads on the two edges.",
        body: "Flat face: Z out of the part. Round face, hole or circular edge: Z on the axis. Straight edge: Z along the edge. Anything else: type the origin and axes. When a part lands upside down, Flip reverses Z; when it lands turned, change the angle. Both are numbers kept with the mate, so nothing else needs redoing.",
        kind: "read",
        target: [tabTarget("Hinged box"), { selector: "button", name: "Add mate" }],
        done: () => false,
      },
      {
        title: "Leave a 0.5 mm hinge gap",
        hint: "Edit Hinge and set its offset to 0.5 mm along X (the connector's X points up).",
        body: "An offset moves the second part in the first connector's own frame. Lifting the lid half a millimetre gives the clearance a real hinge has, so the interference check does not flag the lid rubbing on the box.",
        target: [tabTarget("Hinged box"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Hinged box", "revolute").some((m) => (m.offset ?? []).some((v) => Math.abs(v) > 1e-6)),
        diagnose: (d) => (matesIn(d, "Hinged box", "revolute").length ? "Hinge's offset is still zero." : "Add the hinge first."),
        demo: [{ tool: "edit_mate", args: { tab: "Hinged box", mate: "Hinge", offset: [0.5, 0, 0] } }],
      },
      {
        title: "Centre the pin in the lid's hole",
        hint: "Add mate, Fastened: click the lid hole's round face, then the pin's round face.",
        body: "A round face gives a connector on its axis, at the middle of the face. Mating the hole's middle to the pin's middle centres the pin through the lid, sticking out equally both sides, whatever the lid's thickness becomes.",
        target: [tabTarget("Hinged box"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Hinged box", "fastened").length > 0,
        demo: [
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: featId(c, "Lid"), type: "cylinder", limit: 1 }) },
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: featId(c, "Pin"), type: "cylinder", limit: 1 }) },
          { tool: "add_mate", args: { tab: "Hinged box", kind: "fastened", name: "Pin in lid", a: { instance: "Lid", ref: "${0.faces.0.ref}" }, b: { instance: "Pin", ref: "${1.faces.0.ref}" } } },
        ],
      },
      {
        title: "Open the lid to 100°",
        hint: "In the Joints tab, type 100 for Hinge.",
        body: "The pin goes with the lid: it is fastened to it. If the lid swung down into the box instead, the connectors' Z would be the wrong way round: flip the mate and the same angle opens it.",
        target: [tabTarget("Hinged box"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => rotated(instIn(d, "Hinged box", "Lid")),
        demo: [{ tool: "drive_mate", args: { tab: "Hinged box", mate: "Hinge", value: 100 } }],
      },
      {
        title: "Make the box taller, and the hinge follows",
        hint: "Edit the Box extrude to 35 mm.",
        body: "The connector was made on the box's edge, so it is found on that edge again at 35 mm and the lid and pin move up with it, still at 100°. A connector typed in as numbers would have stayed at 25 mm. This is why you reference geometry that defines the function.",
        target: { selector: ".tree li", name: /Box/ },
        done: (d) => edgeConns(d, "Hinged box", "Box").some((c) => Math.abs(c.origin[2] - 35) < 1e-3),
        diagnose: (d) => (edgeConns(d, "Hinged box", "Box").length ? "Set the Box extrude to 35 mm." : "Make the hinge connector first."),
        demo: [
          { tool: "edit_feature", args: (c: DemoContext) => ({ feature: featId(c, "Box"), params: { depth: "35 mm" } }) },
          { tool: "solve_assembly", args: { tab: "Hinged box" } },
        ],
      },
      openTab("Hinged box", "Open the assembly", "Click the Hinged box tab and look at the open lid."),
    ],
  },
  // ---------------------------------------------------------------- A3: more joints and degrees of freedom
  {
    id: "asm-joint-types",
    title: "Planar, ball, pin slot and screw: joints and their freedom",
    summary: "Mate a puck that slides on a table, a stick on a ball joint, a link that slides and turns on a pin in its slot, and a rod that screws into a hole.",
    minutes: 14,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-slider"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a table and five small parts",
        hint: "Table: 160 × 100 mm, 6 mm thick, with a 6 mm hole at (50, 30). Puck: a 30 mm disc, 6 mm. Stick: 8 × 8 mm, 60 mm tall. Pin: 6 mm disc, 12 mm. Rod: 6 mm disc, 40 mm. Link: 60 × 14 mm, 4 mm thick, with a 30 mm long, 6.4 mm wide slot.",
        body: "Six parts, each made for one joint. Simple shapes keep the attention on the mates: what each one holds and what it leaves free.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Table", "Puck", "Stick", "Pin", "Rod", "Link"),
        diagnose: (d) => missingParts(d, "Table", "Puck", "Stick", "Pin", "Rod", "Link"),
        demo: [
          ...modelParts([
            { name: "Table", at: [0, 0], size: [160, 100], depth: 6, holes: [{ at: [50, 30], d: 6 }] },
            { name: "Puck", at: [0, 140], disc: 30, depth: 6 },
            { name: "Stick", at: [60, 140], size: [8, 8], depth: 60 },
            { name: "Pin", at: [100, 140], disc: 6, depth: 12 },
            { name: "Rod", at: [130, 140], disc: 6, depth: 40 },
          ]),
          { tool: "create_sketch", args: { plane: "plane:top", name: "Link sketch", entities: [{ type: "rectangle", id: "bar", center: [10, 200], width: 60, height: 14 }, { type: "slot", id: "slot", center: [10, 200], length: 30, width: 6.4 }] } },
          { tool: "add_extrude", args: { profiles: ["${15.regions.0.ref}"], depth: 4, name: "Link" } },
          { tool: "set_part", args: { part: "${16.feature.id}", name: "Link" } },
        ],
      },
      {
        title: "Insert them into an assembly",
        hint: "Add an Assembly tab named Joints; insert Table first, then the rest.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => JOINT_PARTS.every((n) => !!instIn(d, "Joints", n)),
        demo: insertParts(JOINT_PARTS, "Joints", { create: true, beside: true }),
      },
      {
        title: "Planar: a puck on the table",
        hint: "Add mate, Planar: the table's top face, then the puck's bottom face.",
        body: "Planar keeps the faces together and leaves three freedoms: slide in X, slide in Y, turn about Z. It is a part resting on a surface: a puck, a mouse on a desk, a slider that can also turn.",
        target: [tabTarget("Joints"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Joints", "planar").length > 0,
        demo: [
          faceOf("Table", "+Z"),
          faceOf("Puck", "-Z"),
          { tool: "add_mate", args: { tab: "Joints", kind: "planar", name: "Puck on table", a: { instance: "Table", ref: "${0.faces.0.ref}" }, b: { instance: "Puck", ref: "${1.faces.0.ref}" } } },
        ],
      },
      {
        title: "Ball: a stick on a ball joint",
        hint: "Add mate, Ball: a point on the table 55 mm left and 25 mm back of centre, then the centre of the stick's bottom.",
        body: "Ball keeps two points together and leaves all three turns: a ball-and-socket, a trailer hitch, a camera mount. Ball has no single value to drive or limit, so you pose it by dragging.",
        target: [tabTarget("Joints"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Joints", "ball").length > 0,
        demo: [{ tool: "add_mate", args: { tab: "Joints", kind: "ball", name: "Stick ball", a: conn("Table", [-55, 25, 6]), b: conn("Stick", [60, 140, 0]) } }],
      },
      {
        title: "Pin slot: a link on a pin",
        hint: "Fasten Pin upright on the table at (-40, -30). Then Add mate, Pin slot: the pin's axis 4 mm up, then the slot's centre with X along the slot. Limit X to ±15 mm.",
        body: "Pin slot leaves a turn about the pin and a slide along the slot (the connector's X). The limits are the slot's ends: the slot's centre can move 15 mm each way before the pin hits an end. Get X along the slot, or the link slides sideways through solid material.",
        target: [tabTarget("Joints"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Joints", "pin_slot").length > 0,
        diagnose: (d) => (matesIn(d, "Joints", "fastened").length ? "Add the pin slot mate between the pin and the link's slot." : "Fasten the pin to the table first."),
        demo: [
          { tool: "add_mate", args: { tab: "Joints", kind: "fastened", name: "Pin on table", a: conn("Table", [-40, -30, 6]), b: conn("Pin", [100, 140, 0]) } },
          {
            tool: "add_mate",
            args: { tab: "Joints", kind: "pin_slot", name: "Link on pin", a: conn("Pin", [100, 140, 4]), b: { instance: "Link", origin: [10, 200, 0], z_axis: [0, 0, 1], x_axis: [1, 0, 0] }, limits: { dof: "tx", min: -15, max: 15 } },
          },
        ],
      },
      {
        title: "Cylindrical and screw: a rod in a threaded hole",
        hint: "Add mate, Cylindrical: the table's hole, then the rod's bottom, offset -6 mm so the rod starts through the table. Then Relation, Screw on that mate, pitch 1 mm.",
        body: "Cylindrical leaves a slide and a turn about one axis. A screw relation couples the two inside that one mate: each turn advances the rod by the pitch, 1 mm for an M6 thread. The part now has one freedom left, as a real screw in a nut does: turn it half a turn and it advances 0.5 mm.",
        target: [tabTarget("Joints"), { selector: "button", name: "Relation" }],
        done: (d) => relationsIn(d, "Joints", "screw").length > 0,
        diagnose: (d) => (matesIn(d, "Joints", "cylindrical").length ? "Add a screw relation on the rod's cylindrical mate." : "Mate the rod in the hole with a cylindrical mate first."),
        demo: [
          { tool: "add_mate", args: { tab: "Joints", kind: "cylindrical", name: "Rod in hole", a: conn("Table", [50, 30, 6]), b: conn("Rod", [130, 140, 0]), offset: -6 } },
          { tool: "add_relation", args: { tab: "Joints", kind: "screw", mate_a: "Rod in hole", pitch: 1, name: "M6 thread" } },
        ],
      },
      {
        title: "Keep the puck on the table",
        hint: "Edit Puck on table and add limits: X from -60 to 60 mm and Y from -35 to 35 mm.",
        body: "A planar mate's slides and turn can each be limited, as a slider's can. Here the limits are the table's edges less the puck's radius, so dragging can never push it off. Limit the freedoms the real part has stops for; leave the rest free.",
        target: [tabTarget("Joints"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Joints", "planar").some((m) => (m.limits ?? []).length >= 2),
        diagnose: (d) => (matesIn(d, "Joints", "planar").length ? "Add X and Y limits to Puck on table." : "Add the planar mate first."),
        demo: [{ tool: "edit_mate", args: { tab: "Joints", mate: "Puck on table", limits: [{ dof: "tx", min: -60, max: 60 }, { dof: "ty", min: -35, max: 35 }] } }],
      },
      {
        title: "Count what is left",
        hint: "Read the status bar and the badges beside each instance.",
        body: "The table is fixed (0). The puck has 3 freedoms, the stick 3, the link 2, the rod 1: under-defined, and every freedom is one the design means to have. That is the goal: not zero, but no freedom you cannot explain. A part that should be still and shows a number is missing a mate; Over-defined means two mates say the same thing, and Conflicting means they cannot all be met.",
        kind: "read",
        target: tabTarget("Joints"),
        done: () => false,
      },
      openTab("Joints", "Open the assembly", "Click the Joints tab and drag the stick, the link and the puck to feel each joint."),
    ],
  },
  // ---------------------------------------------------------------- A4: a geared lead-screw stage
  {
    id: "asm-gearbox",
    title: "A geared lead screw: gear and rack-and-pinion relations",
    summary: "Build a lift: a motor gear drives a larger gear on a lead screw, and the screw's lead moves a nut. Couple them with relations and drive the motor.",
    minutes: 14,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-relations"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a frame, two gears, a screw and a nut",
        hint: "Frame 160 × 80 × 5 mm. Motor gear: a 16 mm disc, 8 mm thick. Screw gear: a 48 mm disc, 8 mm thick, with an 8 mm hole. Lead screw: an 8 mm rod, 100 mm long. Nut: 30 × 30 × 12 mm with an 8 mm hole. Each gear gets a small off-centre hole so you can see it turn.",
        body: "Gears are modelled at their pitch diameters: 16 and 48 mm make a 1 : 3 reduction, and their axes are 8 + 24 = 32 mm apart. Real teeth matter for strength, not for the motion: a relation is what makes them turn together.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, ...STAGE_PARTS),
        diagnose: (d) => missingParts(d, ...STAGE_PARTS),
        demo: modelParts([
          { name: "Frame", at: [0, 0], size: [160, 80], depth: 5 },
          { name: "Motor gear", at: [0, 100], disc: 16, depth: 8, holes: [{ at: [4, 100], d: 3 }] },
          { name: "Screw gear", at: [60, 100], disc: 48, depth: 8, holes: [{ at: [60, 100], d: 8 }, { at: [76, 100], d: 5 }] },
          { name: "Lead screw", at: [120, 100], disc: 8, depth: 100 },
          { name: "Nut", at: [0, 160], size: [30, 30], depth: 12, holes: [{ at: [0, 160], d: 8 }] },
        ]),
      },
      {
        title: "Insert them into an assembly",
        hint: "Add an Assembly tab named Lift; insert Frame first, then the rest.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => STAGE_PARTS.every((n) => !!instIn(d, "Lift", n)),
        demo: insertParts(STAGE_PARTS, "Lift", { create: true, beside: true }),
      },
      {
        title: "Two axles",
        hint: "Two revolute mates on the frame: Motor axle 32 mm left of centre for the motor gear, Screw axle at the centre for the lead screw.",
        body: "Each turning part gets its own revolute to the frame: relations couple motions that exist, they do not create them. The axle positions set the centre distance, so place them by numbers or by holes in the frame, never by eye.",
        target: [tabTarget("Lift"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Lift", "revolute").length >= 2,
        diagnose: (d) => `${matesIn(d, "Lift", "revolute").length} of 2 axles.`,
        demo: [
          { tool: "add_mate", args: { tab: "Lift", kind: "revolute", name: "Motor axle", a: conn("Frame", [-32, 0, 5]), b: conn("Motor gear", [0, 100, 0]) } },
          { tool: "add_mate", args: { tab: "Lift", kind: "revolute", name: "Screw axle", a: conn("Frame", [0, 0, 5]), b: conn("Lead screw", [120, 100, 0]) } },
        ],
      },
      {
        title: "Fasten the big gear to the screw",
        hint: "Add mate, Fastened: the screw's bottom centre, then the screw gear's bore.",
        body: "A gear keyed or pinned to its shaft moves with it, so one fastened mate makes them one body on the screw's axle. Do not give the gear its own revolute as well: two axles for one body is over-defined, and the solver says so.",
        target: [tabTarget("Lift"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Lift", "fastened").length > 0,
        demo: [{ tool: "add_mate", args: { tab: "Lift", kind: "fastened", name: "Gear on screw", a: conn("Lead screw", [120, 100, 0]), b: conn("Screw gear", [60, 100, 0]) } }],
      },
      {
        title: "Gear relation: 1 : 3, reversed",
        hint: "Press Relation, choose Gear: Motor axle, then Screw axle, ratio 0.3333 (16 / 48), Reverse on.",
        body: "The ratio is the turns of the second per turn of the first: the first gear's teeth over the second's. Meshing external gears turn opposite ways, so it is reversed; with an idler between them, or a belt, they turn the same way.",
        target: [tabTarget("Lift"), { selector: "button", name: "Relation" }],
        done: (d) => relationsIn(d, "Lift", "gear").length > 0,
        demo: [{ tool: "add_relation", args: { tab: "Lift", kind: "gear", mate_a: "Motor axle", mate_b: "Screw axle", ratio: 16 / 48, reverse: true, name: "Motor drives screw" } }],
      },
      {
        title: "A slider for the nut",
        hint: "Add mate, Slider: a connector on the screw's axis 35 mm above the frame, Z up, then the nut's bore. Limit it to -15 … 50 mm.",
        body: "The nut must not turn with the screw, or nothing would lift: in a real stage a guide rod stops it. A slider gives exactly that: one slide along the axis, no turn. The connector does not have to sit on geometry; a point in space on the right axis is fine.",
        target: [tabTarget("Lift"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Lift", "slider").length > 0,
        demo: [{ tool: "add_mate", args: { tab: "Lift", kind: "slider", name: "Nut slide", a: conn("Frame", [0, 0, 35]), b: conn("Nut", [0, 160, 0]), limits: { min: -15, max: 50 } } }],
      },
      {
        title: "Couple the screw to the nut: 8 mm per turn",
        hint: "Relation, Rack and pinion: Screw axle, then Nut slide, 8 mm per turn (a Tr8×8 lead screw).",
        body: "Kinematically a lead screw driving a guided nut is a rack and pinion: each turn moves the nut by the lead. The lead is the pitch times the number of starts: a Tr8×8 has a 2 mm pitch and four starts. Use the screw relation instead when one part both turns and advances inside one cylindrical mate, like a bolt in a tapped hole.",
        target: [tabTarget("Lift"), { selector: "button", name: "Relation" }],
        done: (d) => relationsIn(d, "Lift", "rack_pinion").length > 0,
        demo: [{ tool: "add_relation", args: { tab: "Lift", kind: "rack_pinion", mate_a: "Screw axle", mate_b: "Nut slide", distance_per_rev: 8, name: "Lead 8 mm" } }],
      },
      {
        title: "Run the motor two and a half turns",
        hint: "In the Joints tab, set Motor axle to 900°.",
        body: "900° of the motor is 300° of the screw (1 : 3), which lifts the nut 8 × 300 / 360 = 6.7 mm. One input moves the whole chain. Check the numbers against your own arithmetic: a wrong ratio or a missing Reverse shows up here, not on the bench.",
        target: [tabTarget("Lift"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => rotated(instIn(d, "Lift", "Screw gear")) && Math.abs(at(instIn(d, "Lift", "Nut"))[2] - 35) > 5,
        diagnose: (d) => (relationsIn(d, "Lift", "rack_pinion").length ? "Drive Motor axle to 900°." : "Couple the screw to the nut first."),
        demo: [{ tool: "drive_mate", args: { tab: "Lift", mate: "Motor axle", value: 900 } }],
      },
      {
        title: "Ratios multiply",
        hint: "Think of the whole chain as one number.",
        body: "Motor to nut: 1/3 turn of screw per motor turn, times 8 mm per screw turn, is 2.67 mm of lift per motor turn. A 200-step motor then moves the nut 0.013 mm per step. Relations chain like this through any number of stages; the Joints panel drives the input and shows every coupled joint's value.",
        kind: "read",
        target: [tabTarget("Lift"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: () => false,
      },
      openTab("Lift", "Open the assembly", "Click the Lift tab and drag the motor gear: the big gear and the nut follow."),
    ],
  },
  // ---------------------------------------------------------------- A5: rigid groups and sub-assemblies
  {
    id: "asm-rigid-sub",
    title: "Rigid groups and sub-assemblies",
    summary: "Build a wheel as its own assembly, put two of them on a cart, and make a sensor mast that moves as one rigid group.",
    minutes: 14,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-revolute"],
    tools: ["assembly", "mate"],
    steps: [
      {
        title: "Model a chassis, a wheel's parts and a mast",
        hint: "Chassis 120 × 60 × 6 mm. Tyre: a 50 mm disc with a 20 mm hole, 12 mm wide. Hub: a 20 mm disc, 16 mm long. Mast: 10 × 10 mm, 40 mm tall. Sensor: 24 × 16 mm, 10 mm thick.",
        target: { selector: "button", name: "Extrude" },
        body: "Five parts, three ways to group them: the tyre and hub are a unit you build and test on its own (a sub-assembly), the mast and sensor are bolted together for good (a rigid group), and the chassis is the frame.",
        done: (d) => modelled(d, ...CART_PARTS),
        diagnose: (d) => missingParts(d, ...CART_PARTS),
        demo: modelParts([
          { name: "Chassis", at: [0, 0], size: [120, 60], depth: 6 },
          { name: "Tyre", at: [0, 100], disc: 50, depth: 12, holes: [{ at: [0, 100], d: 20 }] },
          { name: "Hub", at: [60, 100], disc: 20, depth: 16 },
          { name: "Mast", at: [100, 100], size: [10, 10], depth: 40 },
          { name: "Sensor", at: [140, 100], size: [24, 16], depth: 10 },
        ]),
      },
      {
        title: "Build the wheel as its own assembly",
        hint: "Add an Assembly tab named Wheel. Insert Tyre, then Hub, and fasten the hub in the tyre's bore, 2 mm proud each side.",
        body: "A sub-assembly is an assembly used inside another. Build it where it can be checked on its own: the wheel's fit, its mass and its BOM line are settled here once.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => !!instIn(d, "Wheel", "Hub") && matesIn(d, "Wheel", "fastened").length > 0,
        demo: [
          ...insertParts(["Tyre", "Hub"], "Wheel", { create: true, beside: true }),
          { tool: "add_mate", args: { tab: "Wheel", kind: "fastened", name: "Hub in tyre", a: conn("Tyre", [0, 100, -2]), b: conn("Hub", [60, 100, 0]) } },
        ],
      },
      {
        title: "Start the cart",
        hint: "Add an Assembly tab named Cart and insert Chassis.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => !!instIn(d, "Cart", "Chassis"),
        demo: [
          { tool: "create_tab", args: { type: "assembly", name: "Cart" } },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: "Cart", part_studio: studioWith(c.doc, "Chassis")?.id ?? c.tab, part: "Chassis", name: "Chassis" }) },
        ],
      },
      {
        title: "Insert two wheels as sub-assemblies",
        hint: "In Cart, press Insert and choose the Wheel assembly, twice.",
        body: "Each wheel comes in as one instance that moves as one body; its own mates stay inside it. Change the Wheel assembly and both wheels change. The BOM can list them as two wheels, or flatten them into tyres and hubs.",
        target: [tabTarget("Cart"), { selector: "button", name: "Insert" }],
        done: (d) => instsIn(d, "Cart").filter((i) => i.kind === "assembly").length >= 2,
        diagnose: (d) => `${instsIn(d, "Cart").filter((i) => i.kind === "assembly").length} of 2 wheels inserted.`,
        demo: [
          { tool: "insert_subassembly", args: { tab: "Cart", assembly: "Wheel", name: "Wheel 1", placement: "beside" } },
          { tool: "insert_subassembly", args: { tab: "Cart", assembly: "Wheel", name: "Wheel 2", placement: "beside" } },
        ],
      },
      {
        title: "Put each wheel on an axle",
        hint: "Two revolute mates: each wheel's axis (its hub's centre) on an axis through the chassis's side, 30 mm forward of centre, pointing out along Y.",
        body: "The sub-assembly is mated by its own geometry, like a part. The axle connector is placed by numbers at the side of the chassis, with Z along the axle, so each wheel turns about Y.",
        target: [tabTarget("Cart"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Cart", "revolute").length >= 2,
        diagnose: (d) => `${matesIn(d, "Cart", "revolute").length} of 2 axles.`,
        demo: [
          { tool: "add_mate", args: { tab: "Cart", kind: "revolute", name: "Left axle", a: conn("Chassis", [30, 33, 3], [0, 1, 0]), b: conn("Wheel 1", [0, 100, 0]) } },
          { tool: "add_mate", args: { tab: "Cart", kind: "revolute", name: "Right axle", a: conn("Chassis", [30, -33, 3], [0, -1, 0]), b: conn("Wheel 2", [0, 100, 0]) } },
        ],
      },
      {
        title: "Turn a wheel",
        hint: "In the Joints tab, set Left axle to 90°.",
        body: "The whole wheel turns: tyre and hub together, because inside the sub-assembly they are fastened. You drive the cart's joints here; the wheel's own mates are edited in the Wheel tab.",
        target: [tabTarget("Cart"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => rotated(instIn(d, "Cart", "Wheel 1")),
        demo: [{ tool: "drive_mate", args: { tab: "Cart", mate: "Left axle", value: 90 } }],
      },
      {
        title: "Place the mast and the sensor",
        hint: "Insert Mast and Sensor into Cart. Place the mast at (-40, 0, 6) on the chassis and the sensor on top of it, 40 mm higher.",
        body: "The two parts are placed where they belong relative to each other. A rigid group will freeze exactly this relationship, so get it right first.",
        target: [tabTarget("Cart"), { selector: "button", name: "Insert" }],
        done: (d) => !!instIn(d, "Cart", "Mast") && !!instIn(d, "Cart", "Sensor"),
        demo: [
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: "Cart", part_studio: studioWith(c.doc, "Mast")?.id ?? c.tab, part: "Mast", name: "Mast", position: [-140, -100, 6] }) },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: "Cart", part_studio: studioWith(c.doc, "Sensor")?.id ?? c.tab, part: "Sensor", name: "Sensor", position: [-180, -100, 46] }) },
        ],
      },
      {
        title: "Make them one rigid group",
        hint: "Select Mast and Sensor and press Make rigid group; name it Sensor mast.",
        body: "A rigid group keeps its members where they are relative to each other and moves them as one body, with no mates between them. It is quicker than fastening each pair, and it is what a robot export reads as one link.",
        target: [tabTarget("Cart"), { selector: "button", name: "Make rigid group" }],
        done: (d) => asmColl<{ name: string; instances: string[] }>(d, "Cart", "groups").some((g) => g.instances.length >= 2),
        demo: [{ tool: "create_rigid_group", args: { tab: "Cart", instances: ["Mast", "Sensor"], name: "Sensor mast" } }],
      },
      {
        title: "Put the group on a pan joint",
        hint: "Add mate, Revolute, As built: a point on the chassis top under the mast, Z up, then the mast. Name it Pan.",
        body: "Only the mast is mated, but the joint carries the whole group. As built keeps the mast where you placed it and calls that angle 0, so nothing jumps.",
        target: [tabTarget("Cart"), { selector: "button", name: "Add mate" }],
        done: (d) => matesIn(d, "Cart", "revolute").length >= 3,
        diagnose: (d) => (asmColl(d, "Cart", "groups").length ? "Add the Pan revolute between the chassis and the mast." : "Make the rigid group first."),
        demo: [{ tool: "add_mate", args: { tab: "Cart", kind: "revolute", name: "Pan", a: conn("Chassis", [-40, 0, 6]), b: { instance: "Mast" }, as_built: true, limits: { min: -90, max: 90 } } }],
      },
      {
        title: "Pan the mast 60°",
        hint: "In the Joints tab, set Pan to 60°.",
        body: "The sensor turns with the mast though nothing mates it: the group is one body. Groups are also skipped by the interference check between their own members, and dissolving one later leaves the parts where they are.",
        target: [tabTarget("Cart"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => rotated(instIn(d, "Cart", "Sensor")),
        demo: [{ tool: "drive_mate", args: { tab: "Cart", mate: "Pan", value: 60 } }],
      },
      {
        title: "Fastened, rigid group or sub-assembly?",
        hint: "Pick the one that says what the parts are.",
        body: "Fastened mate: two parts held at a defined interface you may want to change (an offset, a flip). Rigid group: parts that are one body for motion, placed once, no interface to edit, the natural link of a robot. Sub-assembly: a unit with its own identity, built, bought, tested or reused as one, with its own BOM line and its own internal motion.",
        kind: "read",
        target: tabTarget("Cart"),
        done: () => false,
      },
      openTab("Cart", "Open the cart", "Click the Cart tab and open each wheel in the Instances list to see its parts."),
    ],
  },
  // ---------------------------------------------------------------- A6: edit in context
  {
    id: "asm-edit-in-context",
    title: "Edit in context: size a housing from its bearing",
    summary: "Open a housing in the context of its assembly, link its bore to the bearing's outside edge, then change the bearing and update the context.",
    minutes: 16,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-fastened"],
    tools: ["assembly", "sketch", "extrude"],
    steps: [
      {
        title: "Model a bearing with an outside diameter variable",
        hint: "Add a variable od = 22 mm. Sketch a circle of diameter od with an 8 mm circle inside it on Top, and extrude the ring 7 mm as a New part named Bearing.",
        body: "This stands in for a 608 bearing: 8 mm bore, 22 mm outside, 7 mm wide. The outside diameter is a variable so you can swap in another bearing later, which is exactly the change in-context design has to survive.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => !!studioWith(d, "Bearing") && mmOf(varOf(d, "Bearing", "od")) > 0,
        diagnose: (d) => (studioWith(d, "Bearing") ? "Add the variable od and use it for the ring's diameter." : "Model the Bearing first (a New extrude named Bearing)."),
        demo: [
          { tool: "set_variable", args: { name: "od", value: "22 mm" } },
          { tool: "create_sketch", args: { plane: "plane:top", name: "Bearing sketch", entities: [{ type: "circle", id: "ring", center: [0, 0], diameter: "od" }, { type: "circle", id: "bore", center: [0, 0], diameter: 8 }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: 7, name: "Bearing" } },
          { tool: "set_part", args: { part: "${2.feature.id}", name: "Bearing" } },
        ],
      },
      {
        title: "Add a Component for the housing",
        hint: "Press + beside Document, at the top of the left panel,, choose Component and name it Housing.",
        body: "In-context design links parts that live in different Components. A part never takes references from its own studio's assembly instances, so the housing needs a Component of its own.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => tabNamed(d, "Housing")?.kind.type === "part_studio",
        demo: [{ tool: "create_tab", args: { type: "part_studio", name: "Housing" } }],
      },
      openTab("Housing", "Open the Housing studio", "Click Housing in the Document list on the left.", undefined, true),
      {
        title: "Model the housing with a guessed bore",
        hint: "In Housing, sketch a 50 × 40 mm rectangle with a 20 mm circle at its centre on Top, and extrude it 10 mm as a New part named Housing.",
        body: "The bore is a guess on purpose: 20 mm looked about right. Guessed interfaces are how most fit problems start, and the assembly is where they show up.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => madeIn(d, "Housing", "Housing"),
        diagnose: () => "Model the housing in the Housing tab: a New extrude named Housing.",
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Housing sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 50, height: 40 }, { type: "circle", id: "bore", center: [0, 0], diameter: 20 }] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Housing" } },
          { tool: "set_part", args: { part: "${1.feature.id}", name: "Housing" } },
        ],
      },
      {
        title: "Put the bearing in the housing",
        hint: "Add an Assembly tab named Bearing block. Insert Housing (it is fixed), then Bearing, and fasten the bearing 1.5 mm up from the housing's bottom, on the bore's axis.",
        body: "The parts come from two Components. The assembly is the only place where they meet, so it is the only place that can tell whether they fit.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => !!instIn(d, "Bearing block", "Housing") && !!instIn(d, "Bearing block", "Bearing") && matesIn(d, "Bearing block", "fastened").length > 0,
        diagnose: (d) => (instIn(d, "Bearing block", "Bearing") ? "Fasten the bearing in the housing." : "Insert Housing, then Bearing, into Bearing block."),
        demo: [
          { tool: "create_tab", args: { type: "assembly", name: "Bearing block" } },
          { tool: "insert_instance", args: { tab: "Bearing block", part_studio: "Housing", part: "Housing", name: "Housing" } },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: "Bearing block", part_studio: studioWith(c.doc, "Bearing")?.id ?? c.tab, part: "Bearing", name: "Bearing", placement: "beside" }) },
          { tool: "add_mate", args: { tab: "Bearing block", kind: "fastened", name: "Bearing in bore", a: conn("Housing", [0, 0, 1.5]), b: conn("Bearing", [0, 0, 0]) } },
        ],
      },
      openTab("Bearing block", "Open the assembly", "Click the Bearing block tab."),
      {
        title: "Check interference",
        hint: "Press Interference in the toolbar.",
        body: "The bearing overlaps the housing all round: a 22 mm ring in a 20 mm hole. You could type 22 into the housing's sketch, but then the housing only matches this bearing by coincidence. Link it instead.",
        target: { selector: "button", name: "Interference" },
        done: (_d, ui) => ui.visible({ selector: ".dt-interference" }),
        demo: [{ command: "assembly.interference" }],
      },
      {
        title: "Select the housing",
        hint: "Click Housing in the Instances list.",
        target: rowTarget("Housing"),
        done: rowSelected("Housing"),
        demo: [{ click: rowTarget("Housing") }],
      },
      {
        title: "Edit the housing in context",
        hint: "Right-click Housing and choose Edit in context (or press Edit in context in the toolbar).",
        body: "Thrivima opens the housing's Component with the bearing around it as a see-through ghost, exactly where the assembly has it. The island at the top says which assembly you are in and how many references you have taken from it.",
        target: [{ selector: "button", name: "Edit in context" }, rowTarget("Housing")],
        done: (d) => !!contextOf(d, "Housing"),
        diagnose: (d) => (instIn(d, "Bearing block", "Housing") ? "Select Housing in Bearing block, then Edit in context." : "Insert the housing into Bearing block first."),
        demo: [{ command: "assembly.editInContext" }],
      },
      {
        title: "Link the bore to the bearing's outside edge",
        hint: "Edit Housing sketch, press Project (P) and click the bearing ghost's outside edge. The bore circle snaps onto it.",
        body: "Clicking a ghost captures it: its circle, centre and diameter are copied into the housing's Component as a reference, and the sketch's bore is linked to that copy. The bore is now 22 mm because the bearing is, not because someone typed 22.",
        target: CONTEXT_CHIP,
        needsKernel: true,
        done: (d) => projectedFromContext(d, "Housing") && capturedRefs(d, "Housing").some((r) => r.geom.type === "circle"),
        diagnose: (d) => (contextOf(d, "Housing") ? "Project the bearing's outside edge onto the bore." : "Open the housing with Edit in context first."),
        demo: [
          { run: (c: DemoContext) => captureRefs(c, "Housing", "Bearing", biggestCircle) },
          { op: (c: DemoContext) => useCapture(c, "Housing", { project: [{ ref: 0, circle: "bore" }] }) },
        ],
      },
      {
        title: "Captured, not live",
        hint: "Look at the island: In context of Bearing block, one reference, up to date.",
        body: "The reference is a frozen copy of the bearing's edge, kept in the housing's Component. Rebuilding the housing never reads the assembly, so it cannot loop, slow down or change behind your back. When the bearing changes, the island says the context is out of date and you choose when to update: one explicit, reviewable step that shows up in history and in a design review.",
        kind: "read",
        target: CONTEXT_CHIP,
        done: () => false,
      },
      {
        title: "Fit a bigger bearing",
        hint: "Open the bearing's Component and set od to 26 mm (a 6000 bearing).",
        body: "Bought parts change: a supplier, a load case, a shaft size. The housing does not follow yet; its captured edge still says 22 mm.",
        target: tabTarget("Component 1"),
        done: (d) => mmOf(varOf(d, "Bearing", "od")) === 26,
        diagnose: (d) => `od is ${varOf(d, "Bearing", "od") ?? "not set"}: set it to 26 mm.`,
        demo: [{ op: (c: DemoContext) => ({ op: "set_variable", tab: studioWith(c.doc, "Bearing")?.id ?? c.tab, name: "od", expr: "26 mm" }) }],
      },
      {
        title: "Update context",
        hint: "Back in Housing, the island says out of date: press Update context.",
        body: "Update context re-captures every reference from the assembly as it is now, and tells you how many moved and whether any are gone. The bore follows to 26 mm. Because it is a separate step you can look at what changed before you take it, which is what keeps top-down design safe in a team.",
        target: UPDATE_CONTEXT,
        done: (d) => capturedRefs(d, "Housing").some((r) => r.geom.type === "circle" && Math.abs(r.geom.radius - 13) < 1e-3),
        diagnose: (d) => (mmOf(varOf(d, "Bearing", "od")) === 26 ? "Press Update context in the Housing Component." : "Set od to 26 mm first."),
        demo: [{ click: UPDATE_CONTEXT }],
      },
      {
        title: "Check the fit again",
        hint: "Open Bearing block and press Interference.",
        body: "No overlap: the bore and the bearing are the same diameter. A real press fit adds an interference of a few hundredths of a millimetre; put that in the housing as a tolerance on the bore, not by moving the captured edge.",
        target: [tabTarget("Bearing block"), { selector: "button", name: "Interference" }],
        done: (d, ui) => tabOpen("Bearing block")(d, ui) && ui.visible({ selector: ".dt-interference" }),
        demo: [{ click: tabTarget("Bearing block") }, { command: "assembly.interference" }],
      },
    ],
  },
  // ---------------------------------------------------------------- A7: new part in context
  {
    id: "asm-new-in-context",
    title: "New part in context: a cover that fits its base",
    summary: "Start a part inside an assembly, sketch it on the base's captured face with its outline linked to the base's edges, then widen the base and update.",
    minutes: 15,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-fastened"],
    tools: ["assembly", "sketch", "extrude"],
    steps: [
      {
        title: "Model a base with a width variable",
        hint: "Add a variable width = 60 mm. Sketch a rectangle width × 40 mm on Top and extrude it 20 mm as a New part named Base.",
        body: "Top-down design starts from the part that sets the layout. The width is a variable because it is the dimension most likely to change, and the cover has to follow it.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => !!studioWith(d, "Base") && mmOf(varOf(d, "Base", "width")) > 0,
        diagnose: (d) => (studioWith(d, "Base") ? "Add the variable width and use it for the rectangle's width." : "Model the Base first."),
        demo: [
          { tool: "set_variable", args: { name: "width", value: "60 mm" } },
          { tool: "create_sketch", args: { plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "base", center: [0, 0], width: "width", height: 40 }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: 20, name: "Base" } },
          { tool: "set_part", args: { part: "${2.feature.id}", name: "Base" } },
        ],
      },
      {
        title: "Put the base in an assembly",
        hint: "Add an Assembly tab named Enclosure and insert Base.",
        body: "The base is inserted at the origin, where its Component has it, and fixed. A part made in context is placed relative to the assembly's origin, so a fixed base at the origin keeps everything simple.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => !!instIn(d, "Enclosure", "Base"),
        demo: [
          { tool: "create_tab", args: { type: "assembly", name: "Enclosure" } },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: "Enclosure", part_studio: studioWith(c.doc, "Base")?.id ?? c.tab, part: "Base", name: "Base" }) },
        ],
      },
      openTab("Enclosure", "Open the assembly", "Click the Enclosure tab."),
      {
        title: "New part in context",
        hint: "Press New part in context in the toolbar.",
        body: "Thrivima adds a Component named after the assembly, with the assembly's parts around its origin as ghosts. Nothing is linked yet: only what you pick becomes a reference.",
        target: { selector: "button", name: "New part in context" },
        done: (d) => contextOf(d, "Enclosure part")?.[1].instance === null,
        diagnose: (d) => (instIn(d, "Enclosure", "Base") ? "Press New part in context in Enclosure." : "Insert the base into Enclosure first."),
        demo: [{ command: "assembly.newPartInContext" }],
      },
      {
        title: "Sketch on the base's top face",
        hint: "Press Sketch and click the base ghost's top face. Draw a closed outline a little smaller than the base: four lines.",
        body: "Clicking a ghost face captures its plane, so the sketch sits exactly on the base's top, 20 mm up. Draw the outline with plain lines and no dimensions: its size will come from the base, and a dimension would fight the link.",
        target: { selector: "button", name: "Sketch" },
        needsKernel: true,
        done: (d) => inContextSketch(d, "Enclosure part"),
        diagnose: (d) => (contextOf(d, "Enclosure part") ? "Sketch on the base ghost's top face." : "Press New part in context first."),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Cover sketch", entities: [{ type: "polyline", id: "lid", points: [[-25, -15], [25, -15], [25, 15], [-25, 15]] }] } },
          { run: (c: DemoContext) => captureRefs(c, "Enclosure part", "Base", faceFacing([0, 0, 1])) },
          { op: (c: DemoContext) => useCapture(c, "Enclosure part", { plane: 0 }) },
        ],
      },
      {
        title: "Link the outline to the base's long edges",
        hint: "Press Project (P) and click the base's front top edge, then its back top edge. The sketch's front and back lines snap onto them.",
        body: "Two projected edges set the outline: the front and back lines take the edges' ends, and the side lines join them. The cover is now exactly as wide and as deep as the base, and stays so when the base is updated.",
        target: CONTEXT_CHIP,
        done: (d) => projectedFromContext(d, "Enclosure part", 2),
        diagnose: (d) => (inContextSketch(d, "Enclosure part") ? "Project the base's front and back top edges." : "Sketch on the base's top face first."),
        demo: [
          { run: (c: DemoContext) => captureRefs(c, "Enclosure part", "Base", edgesAlong(faceFacing([0, 0, 1]), 0, 1)) },
          { op: (c: DemoContext) => useCapture(c, "Enclosure part", { project: [{ ref: 0, line: "lid_e1" }, { ref: 1, line: "lid_e3" }] }) },
        ],
      },
      {
        title: "Extrude the cover 3 mm",
        hint: "Extrude the outline 3 mm up as a New part named Cover.",
        body: "The cover starts on the base's top face, so it sits on the base without a mate in this Component. Its thickness is its own: only the interface comes from the base.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => madeIn(d, "Enclosure part", "Cover"),
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: lastSketchIn(c.doc, "Enclosure part")?.id ?? "Cover sketch" }) },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 3, name: "Cover" } },
          { tool: "set_part", args: { part: "${1.feature.id}", name: "Cover" } },
        ],
      },
      {
        title: "Insert the cover where it was made",
        hint: "In Enclosure, insert Cover from Enclosure part: it lands on the base. Fasten it as built (Add mate, Fastened, As built).",
        body: "A part made in context is modelled in assembly coordinates, so inserted at the origin it is already in place. An as-built fastened mate keeps it there without moving anything.",
        target: tabTarget("Enclosure"),
        done: (d) => !!instIn(d, "Enclosure", "Cover") && matesIn(d, "Enclosure", "fastened").length > 0,
        diagnose: (d) => (instIn(d, "Enclosure", "Cover") ? "Fasten the cover to the base." : "Insert Cover into Enclosure."),
        demo: [
          { tool: "insert_instance", args: { tab: "Enclosure", part_studio: "Enclosure part", part: "Cover", name: "Cover" } },
          { tool: "add_mate", args: { tab: "Enclosure", kind: "fastened", name: "Cover on base", a: conn("Base", [0, 0, 20]), b: { instance: "Cover" }, as_built: true } },
        ],
      },
      {
        title: "Widen the base to 80 mm",
        hint: "Open the base's Component and set width to 80 mm.",
        body: "Layout changes come late and from elsewhere. The cover's Component is not rebuilt from the base; it keeps its captured edges until you update it.",
        target: tabTarget("Component 1"),
        done: (d) => mmOf(varOf(d, "Base", "width")) === 80,
        diagnose: (d) => `width is ${varOf(d, "Base", "width") ?? "not set"}: set it to 80 mm.`,
        demo: [{ op: (c: DemoContext) => ({ op: "set_variable", tab: studioWith(c.doc, "Base")?.id ?? c.tab, name: "width", expr: "80 mm" }) }],
      },
      {
        title: "Update context",
        hint: "In Enclosure part, the island says out of date: press Update context.",
        body: "The two edges are captured again at 80 mm and the cover follows. If a captured face or edge were gone (the base redesigned with a fillet there), the island would say so and keep the old numbers until you pick it again.",
        target: UPDATE_CONTEXT,
        done: (d) => capturedRefs(d, "Enclosure part").some((r) => r.geom.type === "line" && Math.abs(Math.hypot(r.geom.end[0] - r.geom.start[0], r.geom.end[1] - r.geom.start[1]) - 80) < 1e-3),
        diagnose: (d) => (mmOf(varOf(d, "Base", "width")) === 80 ? "Press Update context in Enclosure part." : "Set width to 80 mm first."),
        demo: [{ click: UPDATE_CONTEXT }],
      },
      {
        title: "Where references come from",
        hint: "Open the island's menu (the arrow beside Update context) to see the context and its references.",
        body: "Take as few references as you can, and take them from faces that define the interface (the face the cover sits on, the edges it must match), not from whatever is nearest. Each one is a dependency someone must keep in mind when they change the base.",
        kind: "read",
        target: CONTEXT_CHIP,
        done: () => false,
      },
      openTab("Enclosure", "See the wider cover in the assembly", "Click the Enclosure tab: the cover is 80 mm wide too.", "The assembly shows the cover's new shape at once, because the instance points at the part in its Component. Check interference after a change like this, as the next step does."),
      {
        title: "Check interference",
        hint: "Press Interference in the toolbar.",
        body: "Nothing overlaps: the cover sits on the base and matches it. In-context design keeps interfaces right by construction, but the check is still what proves it.",
        target: { selector: "button", name: "Interference" },
        done: (_d, ui) => ui.visible({ selector: ".dt-interference" }),
        demo: [{ command: "assembly.interference" }],
      },
    ],
  },
  // ---------------------------------------------------------------- A8: iterations and variants
  {
    id: "asm-variants",
    title: "Iterations and variants: try a part two ways",
    summary: "Save an assembly's build as a variant, fork a part into a second iteration with a thicker wall, save that as another variant, and switch and compare.",
    minutes: 14,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-fastened"],
    tools: ["assembly"],
    steps: [
      {
        title: "Model a base",
        hint: "An 80 × 50 mm rectangle on Top, extruded 10 mm as a New part named Base.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => !!studioWith(d, "Base"),
        diagnose: (d) => missingParts(d, "Base"),
        demo: modelParts([BASE]),
      },
      {
        title: "Add a Component for the bracket",
        hint: "Press + beside Document, choose Component and name it Bracket.",
        body: "An iteration copies a whole Component. Keeping the bracket in its own Component means only the bracket is copied and only its instances switch.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => tabNamed(d, "Bracket")?.kind.type === "part_studio",
        demo: [{ tool: "create_tab", args: { type: "part_studio", name: "Bracket" } }],
      },
      openTab("Bracket", "Open the Bracket studio", "Click the Bracket tab.", undefined, true),
      {
        title: "Model the bracket with a thickness variable",
        hint: "Add a variable t = 6 mm. Sketch a 40 mm × t rectangle on Top and extrude it 30 mm as a New part named Bracket.",
        body: "An upright plate whose thickness is a variable: the one thing the two iterations will disagree about.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => madeIn(d, "Bracket", "Bracket"),
        demo: [
          { tool: "set_variable", args: { name: "t", value: "6 mm" } },
          { tool: "create_sketch", args: { plane: "plane:top", name: "Bracket sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 40, height: "t" }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: 30, name: "Bracket" } },
          { tool: "set_part", args: { part: "${2.feature.id}", name: "Bracket" } },
        ],
      },
      {
        title: "Assemble them",
        hint: "Add an Assembly tab named Mount; insert Base, then Bracket, and fasten the bracket upright on the base's centre.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => !!instIn(d, "Mount", "Bracket") && matesIn(d, "Mount", "fastened").length > 0,
        demo: [
          { tool: "create_tab", args: { type: "assembly", name: "Mount" } },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: "Mount", part_studio: studioWith(c.doc, "Base")?.id ?? c.tab, part: "Base", name: "Base" }) },
          { tool: "insert_instance", args: { tab: "Mount", part_studio: "Bracket", part: "Bracket", name: "Bracket", placement: "beside" } },
          { tool: "add_mate", args: { tab: "Mount", kind: "fastened", name: "Bracket on base", a: conn("Base", [0, 0, 10]), b: conn("Bracket", [0, 0, 0]) } },
        ],
      },
      openTab("Mount", "Open the assembly", "Click the Mount tab."),
      {
        title: "Save this build as a variant",
        hint: "Press Save parts as a variant and call it Light.",
        body: "A variant is a recipe: which iteration and configuration each part uses, and which parts are suppressed. Saving one costs nothing and gives you a known build to come back to.",
        target: { selector: "button", name: "Iterations & variants" },
        done: (d) => variantsIn(d, "Mount").some((v) => v.name === "Light"),
        demo: [{ op: (c: DemoContext) => saveVariant(c, "Mount", "vlight", "Light", "V1") }],
      },
      {
        title: "Select the bracket",
        hint: "Click Bracket in the Instances list.",
        target: rowTarget("Bracket"),
        done: rowSelected("Bracket"),
        demo: [{ click: rowTarget("Bracket") }],
      },
      {
        title: "Make a new iteration",
        hint: "Press New iteration (Alt+N).",
        body: "Thrivima copies the Bracket Component as Bracket · B and switches this assembly's bracket to it. The copy keeps the same feature ids, so the part keeps its identity: mates, the BOM row and drawings carry over. The original is untouched.",
        target: { selector: "button", name: "New iteration" },
        done: (d) => {
          const it = iterationOf(d, tabNamed(d, "Bracket")?.id);
          return !!it && instIn(d, "Mount", "Bracket")?.source.tab === it.id;
        },
        diagnose: () => "Select Bracket in Mount, then New iteration.",
        demo: [{ command: "assembly.newIteration" }],
      },
      {
        title: "Make iteration B heavier",
        hint: "Open Bracket · B and set t to 12 mm.",
        body: "Change the iteration as much as you like: the Light variant still points at the original. This is how to try an idea without a branch, and without a pile of copies named final2.",
        target: tabTarget("Bracket · B"),
        done: (d) => {
          const it = iterationOf(d, tabNamed(d, "Bracket")?.id);
          return it?.kind.type === "part_studio" && mmOf(it.kind.variables?.t) === 12;
        },
        demo: [{ op: (c: DemoContext) => ({ op: "set_variable", tab: iterationOf(c.doc, tabNamed(c.doc, "Bracket")?.id)?.id ?? "", name: "t", expr: "12 mm" }) }],
      },
      {
        title: "Save it as the Heavy variant",
        hint: "Save parts as a variant again and call it Heavy.",
        target: { selector: "button", name: "Iterations & variants" },
        done: (d) => variantsIn(d, "Mount").some((v) => v.name === "Heavy"),
        demo: [{ op: (c: DemoContext) => saveVariant(c, "Mount", "vheavy", "Heavy", "V2") }],
      },
      {
        title: "Switch back to Light",
        hint: "Run Use variant Light (Iterations & variants panel, or the command search).",
        body: "Switching is one change that Undo reverses exactly: the bracket points at the original again, and everything downstream (BOM, drawings, exports) reads the assembly as it now is.",
        target: { selector: "button", name: "Iterations & variants" },
        done: (d) => activeVariant(d, "Mount") === "vlight" && instIn(d, "Mount", "Bracket")?.source.tab === tabNamed(d, "Bracket")?.id,
        demo: [{ command: "assembly.variant.use.vlight" }],
      },
      {
        title: "Compare with Heavy",
        hint: "Run Compare with Heavy, or hold B.",
        body: "The other variant is shown in place with the parts that differ outlined, so you see exactly what a switch would change before you make it.",
        target: { selector: "button", name: "Iterations & variants" },
        done: (_d, ui) => ui.visible({ selector: ".dt-blink" }),
        demo: [{ command: "assembly.variant.compare" }],
      },
      {
        title: "Iterations, configurations and versions",
        hint: "Use each for what it is.",
        body: "A configuration is one design with different values (a family of sizes, all valid). An iteration is a different design of the same part (an idea, maybe a dead end). A variant is a build: one choice per part. A version freezes the whole document. Try ideas as iterations, keep the build choices as variants, and save a version when one is chosen.",
        kind: "read",
        target: { selector: "button", name: "Iterations & variants" },
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- A9: project, a bench vice built top-down
  {
    id: "asm-project-vice",
    title: "Project: a bench vice, built top-down",
    summary: "Lay out a vice's base and fixed jaw, design the moving jaw in context so it matches the fixed jaw's face, make it slide within limits, then raise the jaws and update.",
    minutes: 20,
    track: "assemblies",
    level: 5,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-new-in-context", "asm-slider"],
    tools: ["assembly", "mate", "sketch", "extrude"],
    steps: [
      {
        title: "The brief",
        hint: "Read the brief, then start.",
        body: "A small bench vice: a base 120 mm long and 40 mm wide, a fixed jaw at one end, and a moving jaw that slides up to 60 mm open. The jaws must meet face to face over their whole height, whatever height they end up. The jaw height is the number most likely to change, so it is a variable, and the moving jaw takes its face from the fixed one in context.",
        kind: "read",
        target: { selector: "button", name: "Extrude" },
        done: () => false,
      },
      {
        title: "Lay out the base and the fixed jaw",
        hint: "Add a variable jaw_h = 30 mm. Base: a 120 × 40 mm rectangle extruded 10 mm (New, named Base). Fixed jaw: a 10 × 40 mm rectangle at the right end, extruded jaw_h + 10 mm as Add.",
        body: "The layout part comes first and holds the decisions: length, width, jaw height. The fixed jaw is part of the base, merged into it, because in the real vice it is one casting.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => !!studioWith(d, "Base") && featsOf(d, studioWith(d, "Base")?.id, "extrude").length >= 2 && mmOf(varOf(d, "Base", "jaw_h")) > 0,
        diagnose: (d) => (studioWith(d, "Base") ? "Add the fixed jaw: a second extrude, Add, jaw_h + 10 mm." : "Model the Base first, with the variable jaw_h."),
        demo: [
          { tool: "set_variable", args: { name: "jaw_h", value: "30 mm" } },
          { tool: "create_sketch", args: { plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "base", center: [0, 0], width: 120, height: 40 }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: 10, name: "Base" } },
          { tool: "set_part", args: { part: "${2.feature.id}", name: "Base" } },
          { tool: "create_sketch", args: { plane: "plane:top", name: "Fixed jaw sketch", entities: [{ type: "rectangle", id: "jaw", center: [55, 0], width: 10, height: 40 }] } },
          { tool: "add_extrude", args: { profiles: ["${4.regions.0.ref}"], depth: "jaw_h + 10 mm", operation: "add", name: "Fixed jaw" } },
        ],
      },
      {
        title: "Start the assembly",
        hint: "Add an Assembly tab named Vice and insert Base.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => !!instIn(d, "Vice", "Base"),
        demo: [
          { tool: "create_tab", args: { type: "assembly", name: "Vice" } },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: "Vice", part_studio: studioWith(c.doc, "Base")?.id ?? c.tab, part: "Base", name: "Base" }) },
        ],
      },
      openTab("Vice", "Open the assembly", "Click the Vice tab."),
      {
        title: "New part in context for the moving jaw",
        hint: "Press New part in context.",
        body: "The moving jaw gets its own Component, Vice part, with the base around it as a ghost. Its interface will come from the fixed jaw; everything else about it is its own.",
        target: { selector: "button", name: "New part in context" },
        done: (d) => contextOf(d, "Vice part")?.[1].instance === null,
        demo: [{ command: "assembly.newPartInContext" }],
      },
      {
        title: "Sketch on the fixed jaw's inside face",
        hint: "Press Sketch and click the fixed jaw's inside face (the one facing the base's length). Draw a closed outline of four lines a little smaller than the face.",
        body: "The moving jaw is sketched on the very face it must meet. Captured, that face's plane is the moving jaw's starting plane, so the two can never be out of line.",
        target: { selector: "button", name: "Sketch" },
        needsKernel: true,
        done: (d) => inContextSketch(d, "Vice part"),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Jaw sketch", entities: [{ type: "polyline", id: "face", points: [[-18, 12], [18, 12], [18, 38], [-18, 38]] }] } },
          { run: (c: DemoContext) => captureRefs(c, "Vice part", "Base", faceFacing([-1, 0, 0], "near")) },
          { op: (c: DemoContext) => useCapture(c, "Vice part", { plane: 0 }) },
        ],
      },
      {
        title: "Link the outline to the face's top and bottom edges",
        hint: "Project the fixed jaw face's bottom edge and its top edge: the outline's bottom and top lines snap onto them.",
        body: "Now the moving jaw's face is the fixed jaw's face: same width, same height. Raise the fixed jaw later and the link knows which edges to follow.",
        target: CONTEXT_CHIP,
        done: (d) => projectedFromContext(d, "Vice part", 2),
        demo: [
          { run: (c: DemoContext) => captureRefs(c, "Vice part", "Base", edgesAlong(faceFacing([-1, 0, 0], "near"), 1, 2)) },
          { op: (c: DemoContext) => useCapture(c, "Vice part", { project: [{ ref: 0, line: "face_e1" }, { ref: 1, line: "face_e3" }] }) },
        ],
      },
      {
        title: "Extrude the moving jaw 12 mm",
        hint: "Extrude the outline 12 mm away from the fixed jaw as a New part named Moving jaw.",
        body: "The face's normal points away from the fixed jaw, so the extrude grows back along the base: the jaws start closed, face to face.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => madeIn(d, "Vice part", "Moving jaw"),
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: lastSketchIn(c.doc, "Vice part")?.id ?? "Jaw sketch" }) },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 12, name: "Moving jaw" } },
          { tool: "set_part", args: { part: "${1.feature.id}", name: "Moving jaw" } },
        ],
      },
      {
        title: "Make the jaw slide, 0 to 60 mm",
        hint: "Insert Moving jaw into Vice where it was made. Add mate, Slider, As built: the base's top face with Z pointing away from the fixed jaw, then the moving jaw. Limits 0 to 60 mm. Name it Opening.",
        body: "As built keeps the jaw where it was designed and calls that position 0: closed. The slider's Z points away from the fixed jaw, so positive values open the vice, and the limits are its real travel.",
        target: tabTarget("Vice"),
        done: (d) => matesIn(d, "Vice", "slider").some((m) => (m.limits ?? []).length > 0),
        diagnose: (d) => (instIn(d, "Vice", "Moving jaw") ? "Add the Opening slider with limits." : "Insert Moving jaw into Vice."),
        demo: [
          { tool: "insert_instance", args: { tab: "Vice", part_studio: "Vice part", part: "Moving jaw", name: "Moving jaw" } },
          { tool: "add_mate", args: { tab: "Vice", kind: "slider", name: "Opening", a: conn("Base", [0, 0, 10], [-1, 0, 0]), b: { instance: "Moving jaw" }, as_built: true, limits: { min: 0, max: 60 } } },
        ],
      },
      {
        title: "Open the vice 40 mm",
        hint: "In the Joints tab, set Opening to 40 mm.",
        target: [tabTarget("Vice"), { selector: '[role="tab"]', name: /^Joints/ }],
        done: (d) => Math.abs(at(instIn(d, "Vice", "Moving jaw"))[0] + 40) < 0.5,
        demo: [{ tool: "drive_mate", args: { tab: "Vice", mate: "Opening", value: 40 } }],
      },
      openTab("Vice", "Look at the open vice", "Click the Vice tab."),
      {
        title: "Change the design: taller jaws",
        hint: "In Component 1, set jaw_h to 40 mm.",
        body: "A customer wants to hold taller parts. The fixed jaw grows at once; the moving jaw does not, yet, because its face is a frozen capture.",
        target: tabTarget("Component 1"),
        done: (d) => mmOf(varOf(d, "Base", "jaw_h")) === 40,
        demo: [{ op: (c: DemoContext) => ({ op: "set_variable", tab: studioWith(c.doc, "Base")?.id ?? c.tab, name: "jaw_h", expr: "40 mm" }) }],
      },
      openTab("Vice part", "Open the moving jaw's studio", "Click the Vice part tab: the island says the context is out of date."),
      {
        title: "Update context: the jaws match again",
        hint: "Press Update context.",
        body: "The top edge is captured again 10 mm higher and the moving jaw grows to match. This is the check that the design change really went through: the captured top edge is now at 50 mm, the top of the fixed jaw.",
        target: UPDATE_CONTEXT,
        done: (d) => capturedRefs(d, "Vice part").some((r) => r.geom.type === "line" && Math.abs(r.geom.mid[2] - 50) < 1e-3),
        diagnose: (d) => (mmOf(varOf(d, "Base", "jaw_h")) === 40 ? "Press Update context in Vice part." : "Set jaw_h to 40 mm first."),
        demo: [{ click: UPDATE_CONTEXT }],
      },
      openTab("Vice", "Check the vice", "Click the Vice tab: both jaws are 40 mm tall and the vice still opens 40 mm.", "Drive Opening to 0 and 60 and check interference at each end: a design change is only finished when the motion still works."),
    ],
  },
  // ---------------------------------------------------------------- A10: Scaffold Components (top-down with Derived + Remove parts + Relationships)
  {
    id: "asm-scaffold-components",
    title: "Scaffold Components: a parametric wheel and frame",
    summary: "Drive a wheel and a frame from one Scaffold Component and document variables, drop the scaffold body mid-tree with Remove parts, and verify clean top-down links in Relationships.",
    minutes: 15,
    track: "assemblies",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["asm-fastened"],
    tools: ["assembly", "sketch", "extrude"],
    steps: [
      {
        title: "Add the driving document variables",
        hint: "Open Document variables and add wheel_d = 100 mm, frame_w = 140 mm and plate_t = 6 mm.",
        body: "Keep shared sizes in Document variables so every Component reads the same source of truth. Change wheel_d once and the scaffold, wheel and frame all follow.",
        target: { selector: "button", name: "Document variables" },
        done: (d) => ["wheel_d", "frame_w", "plate_t"].every((n) => !!d.variables?.[n]),
        diagnose: (d) => {
          const missing = ["wheel_d", "frame_w", "plate_t"].filter((n) => !d.variables?.[n]);
          return missing.length ? `Add document variable${missing.length === 1 ? "" : "s"}: ${missing.join(", ")}.` : null;
        },
        demo: [
          { tool: "set_document_variable", args: { name: "wheel_d", value: "100 mm" } },
          { tool: "set_document_variable", args: { name: "frame_w", value: "140 mm" } },
          { tool: "set_document_variable", args: { name: "plate_t", value: "6 mm" } },
        ],
      },
      {
        title: "Model the shared Scaffold block",
        hint: "In Component 1, sketch a 140 × 60 mm frame outline on Top and extrude it 6 mm as a New part named Scaffold block.",
        body: "A Scaffold Component holds only the reference geometry that parts below share: outlines, bolt circles and mating datums. Keep real manufacturing detail out of it.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => modelled(d, "Scaffold block"),
        diagnose: () => "Extrude a New part named Scaffold block in Component 1.",
        demo: modelParts([{ name: "Scaffold block", at: [0, 0], size: [140, 60], depth: 6 }]),
      },
      {
        title: "Mark Component 1 as a Scaffold",
        hint: "Open Relationships (Ctrl+Shift+G), pick Component 1 and press Mark as Scaffold.",
        body: "Marking a Component as a Scaffold turns on the three top-down checks: data flows down only, no sideways links between parts, and no skipped levels.",
        target: { selector: "button", name: "Relationships" },
        done: (d) =>
          Object.values(d.tabs).some(
            (t) =>
              t.kind.type === "part_studio" &&
              (t.kind.collections?.relations?.role as { scaffold?: boolean } | undefined)?.scaffold === true,
          ),
        demo: [{ tool: "mark_scaffold", args: (c: DemoContext) => ({ tab: c.tab, scaffold: true }) }],
      },
      {
        title: "Add a Component for the Wheel",
        hint: "Press + beside Document and add a Component named Wheel.",
        body: "Each real part lives in its own Component and derives down from the Scaffold. That keeps rebuilds fast and prevents accidental sideways links.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => tabNamed(d, "Wheel")?.kind.type === "part_studio",
        demo: [{ tool: "create_tab", args: { type: "part_studio", name: "Wheel" } }],
      },
      openTab("Wheel", "Open the Wheel Component", "Click Wheel in the Document list on the left.", undefined, true),
      {
        title: "Derive the Scaffold, build the Wheel, and drop the scaffold body",
        hint: "Add a Derived feature from Component 1, sketch a 100 mm circle with a 20 mm hub hole, extrude it plate_t as Wheel, then add Remove parts to drop the derived scaffold block.",
        body: "Features above Remove parts can sketch on or cut against the scaffold geometry; after Remove parts, only the real Wheel body remains for the assembly and BOM.",
        target: { selector: "button", name: "Extrude" },
        done: (d) =>
          madeIn(d, "Wheel", "Wheel") &&
          featsIn(d, "Wheel", "derived").length > 0 &&
          featsIn(d, "Wheel", "remove_parts").length > 0,
        demo: [
          { tool: "add_feature", args: (c: DemoContext) => ({ kind: "derived", name: "Derived scaffold", params: { tab: c.tab } }) },
          {
            tool: "create_sketch",
            args: {
              plane: "plane:top",
              name: "Wheel sketch",
              entities: [
                { type: "circle", id: "rim", center: [0, 0], diameter: 100 },
                { type: "circle", id: "hub", center: [0, 0], diameter: 20 },
              ],
            },
          },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: "plate_t", name: "Wheel" } },
          { tool: "set_part", args: { part: "${2.feature.id}", name: "Wheel" } },
          {
            tool: "add_feature",
            args: (c: DemoContext) => ({
              kind: "remove_parts",
              name: "Remove scaffold",
              params: { bodies: [`body:\${0.feature.id}.${featId(c, "Scaffold block")}`] },
            }),
          },
        ],
      },
      {
        title: "Add a Component for the Frame",
        hint: "Press + beside Document and add a Component named Frame.",
        body: "The Frame derives from the same Scaffold Component — never sideways from Wheel.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => tabNamed(d, "Frame")?.kind.type === "part_studio",
        demo: [{ tool: "create_tab", args: { type: "part_studio", name: "Frame" } }],
      },
      openTab("Frame", "Open the Frame Component", "Click Frame in the Document list on the left."),
      {
        title: "Derive the Scaffold, build the Frame, and drop the scaffold body",
        hint: "Add a Derived feature from Component 1, extrude a 140 × 60 mm Frame plate of depth plate_t, then drop the derived scaffold block with Remove parts.",
        body: "Both Wheel and Frame now read only from Component 1 (the Scaffold). Neither depends on the other.",
        target: { selector: "button", name: "Extrude" },
        done: (d) =>
          madeIn(d, "Frame", "Frame") &&
          featsIn(d, "Frame", "derived").length > 0 &&
          featsIn(d, "Frame", "remove_parts").length > 0,
        demo: [
          { tool: "add_feature", args: (c: DemoContext) => ({ kind: "derived", name: "Derived scaffold", params: { tab: c.tab } }) },
          {
            tool: "create_sketch",
            args: {
              plane: "plane:top",
              name: "Frame sketch",
              entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 140, height: 60 }],
            },
          },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: "plate_t", name: "Frame" } },
          { tool: "set_part", args: { part: "${2.feature.id}", name: "Frame" } },
          {
            tool: "add_feature",
            args: (c: DemoContext) => ({
              kind: "remove_parts",
              name: "Remove scaffold",
              params: { bodies: [`body:\${0.feature.id}.${featId(c, "Scaffold block")}`] },
            }),
          },
        ],
      },
      {
        title: "Collect Wheel and Frame in an assembly",
        hint: "Add an Assembly tab named Wheel & Frame, then insert Wheel and Frame in place.",
        body: "Because both parts were modelled in shared coordinates from the Scaffold, they land aligned without extra mates.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => !!instIn(d, "Wheel & Frame", "Wheel") && !!instIn(d, "Wheel & Frame", "Frame"),
        demo: [
          { tool: "create_tab", args: { type: "assembly", name: "Wheel & Frame" } },
          { tool: "insert_instance", args: { tab: "Wheel & Frame", part_studio: "Wheel", part: "Wheel", name: "Wheel" } },
          { tool: "insert_instance", args: { tab: "Wheel & Frame", part_studio: "Frame", part: "Frame", name: "Frame" } },
        ],
      },
      {
        title: "Verify the top-down graph in Relationships",
        hint: "Open Relationships (Ctrl+Shift+G) and pick plate_t in the Variables list to trace what it rebuilds.",
        body: "The graph should show zero rule warnings: Document variables flow down to Component 1 (Scaffold), down to Wheel and Frame, and into Wheel & Frame. Adding a Derived link between Wheel and Frame would immediately light up in red as a sideways link.",
        target: { selector: "button", name: "Relationships" },
        done: (_d, ui) => ui.visible({ selector: ".rel-view" }),
        demo: [{ command: "view.relationships" }],
      },
    ],
  },
];

export const LESSONS: Lesson[] = [...BASICS, ...ADVANCED];
