/**
 * Track "Patterns, mirrors and bodies" (learn/lessons/types.ts TRACKS):
 * repeat features and parts, mirror them, combine, move and split parts,
 * reference planes and curves to build on, part families, and what a part
 * is made of. Each demo finds what it works on by reading the document (the
 * learner's own feature when the demo's is not there), and parts by
 * list_bodies, so "Do it for me" works on the learner's model too.
 */
import type { Document, Feature } from "../../doc/types";
import { count, feats, param, sketchGeom } from "./checks";
import type { DemoCall, DemoContext, Lesson } from "./types";

// ---------------------------------------------------------------- reading the document

const refsOf = (f: Feature | undefined, key: string): string[] => {
  const p = f?.params[key];
  return p?.t === "refs" ? p.v : [];
};
const opOf = (f: Feature) => param(f, "operation") ?? "new";
const extrudes = (d: Document, operation: string) => feats(d, "extrude").filter((f) => opOf(f) === operation);
const numOf = (f: Feature | undefined, key: string) => Number(param(f, key));
const isOn = (f: Feature | undefined, key: string) => param(f, key) === "true";
/** A length or angle as typed ("90 deg", "40 mm"), as a number; NaN for an expression. */
const valueOf = (f: Feature | undefined, key: string) => parseFloat(param(f, key) ?? "");

/** The feature a demo made by its name, else the newest of its kind that passes `ok` (the learner's own). */
function pick(d: Document, kind: string, name: string, ok: (f: Feature) => boolean = () => true): Feature | undefined {
  const list = feats(d, kind);
  return list.find((f) => f.name === name) ?? list.filter(ok).at(-1);
}
const idOf = (c: DemoContext, kind: string, name: string, ok?: (f: Feature) => boolean) => pick(c.doc, kind, name, ok)?.id ?? name;
const isNew = (f: Feature) => opOf(f) === "new";
const isRemove = (f: Feature) => opOf(f) === "remove";
const isAdd = (f: Feature) => opOf(f) === "add";

type Parts = Record<string, Record<string, unknown>>;
/** The Component's part properties (name, material, colour), keyed by part id. */
function partProps(d: Document): Parts {
  const t = Object.values(d.tabs).find((x) => x.kind.type === "part_studio");
  return ((t?.kind as { collections?: Record<string, Parts> } | undefined)?.collections?.parts ?? {}) as Parts;
}
const configurations = (d: Document): Record<string, Record<string, string>> => {
  const t = Object.values(d.tabs).find((x) => x.kind.type === "part_studio");
  return (t?.kind as { configurations?: Record<string, Record<string, string>> } | undefined)?.configurations ?? {};
};

// ---------------------------------------------------------------- demo helpers

type Xy = [number, number];
const rect = (id: string, center: Xy, width: number | string, height: number | string) => ({ type: "rectangle", id, center, width, height, fixed: true });
const cornerRect = (id: string, corner: Xy, width: number | string, height: number | string) => ({ type: "rectangle", id, corner, width, height, fixed: true });
const circle = (id: string, center: Xy, diameter: number) => ({ type: "circle", id, center, diameter, fixed: true });

/** A sketch and the extrude of its one region, as one step. */
const sketchAndExtrude = (plane: string, sketchName: string, entities: unknown[], extrude: Record<string, unknown>): DemoCall[] => [
  { tool: "create_sketch", args: { plane, name: sketchName, entities } },
  { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], ...extrude } },
];

interface PartRow {
  id: string;
  name?: string;
  center_mm?: number[];
}
const partsIn = (c: DemoContext, i = 0): PartRow[] => (c.results[i] as { parts?: PartRow[] } | undefined)?.parts ?? [];
/** The part a feature made: its id is the feature's, or starts with it (a copy, a split piece). */
function partOf(c: DemoContext, i: number, featureId: string): string {
  const parts = partsIn(c, i);
  return (parts.find((p) => p.id === featureId) ?? parts.find((p) => p.id.startsWith(`${featureId}.`)) ?? parts.at(-1))?.id ?? featureId;
}
const bodyOf = (c: DemoContext, i: number, featureId: string) => `body:${partOf(c, i, featureId)}`;

const SKETCH_ON_TOP = [
  { selector: ".tree li", name: "Top", side: "right" as const },
  { selector: "button", name: "Sketch on Top" },
];
const EXTRUDE = { selector: "button", name: "Extrude" };
const PARTS = { selector: '[role="tree"][aria-label="Parts"]', side: "right" as const };
const tree = (name: string) => ({ selector: ".tree li", name: new RegExp(`^${name}`) });

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "pat-linear",
    title: "Linear patterns: rows and grids",
    summary: "Cut one hole, then repeat it in a row and a grid; spacing or extent, features or parts.",
    minutes: 8,
    track: "patterns",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["linear_pattern"],
    steps: [
      {
        title: "Make a 120 × 70 mm plate",
        hint: "Sketch a centred 120 × 70 mm rectangle on Top and extrude it 8 mm as a New body.",
        body: "A pattern repeats something that already exists: a feature such as a hole or a rib, or a whole part. So start with a part to put the holes in.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Plate sketch", [rect("plate", [0, 0], 120, 70)], { depth: 8, name: "Plate" }),
      },
      {
        title: "Cut one hole near a corner",
        hint: "Sketch an 8 mm circle on the plate's top face, 45 mm left of and 20 mm below the centre, then Extrude it with Remove and Through all.",
        body: "Model one instance completely, at its final size, before you pattern it: the pattern copies whatever the seed is. Sketching on the top face ties the hole to the plate, and Through all keeps it a through hole if the plate later gets thicker; a blind 8 mm cut would leave a skin.",
        target: EXTRUDE,
        needsKernel: true,
        done: (d) => extrudes(d, "remove").length > 0,
        diagnose: (d) => (extrudes(d, "new").length ? (extrudes(d, "remove").length ? null : "No cut yet: extrude the circle with the operation set to Remove.") : "There is no plate yet to cut the hole in."),
        demo: [
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", "Plate", isNew), facing: "+Z", type: "plane", limit: 1 }) },
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Hole sketch", entities: [circle("h", [-45, -20], 8)] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "remove", end: "through_all", name: "Hole" } },
        ],
      },
      {
        title: "Pattern the hole along X: 4 holes, 30 mm apart",
        hint: "Click Linear pattern, pick the Hole feature in the list, set Direction to the X axis (or a long edge), Count 4 and Spacing 30 mm, then press Done.",
        body: "Pattern the feature, not the sketch or the part: each copy then cuts like the original, and the plate stays one part. Count includes the original, so 4 means three new holes. The direction can be an axis, a straight edge, a sketch line or a flat face (its normal); Opposite direction flips it.",
        target: { selector: "button", name: "Linear pattern" },
        done: (d) => feats(d, "linear_pattern").some((f) => refsOf(f, "targets").length > 0 && refsOf(f, "direction").length > 0 && numOf(f, "count") >= 2),
        diagnose: (d) => {
          const f = feats(d, "linear_pattern").at(-1);
          if (!f) return "No linear pattern yet: click Linear pattern.";
          if (!refsOf(f, "targets").length) return "The pattern has nothing to repeat: pick the Hole feature in the feature list.";
          if (!refsOf(f, "direction").length) return "The pattern has no direction: pick the X axis or a long edge of the plate.";
          return null;
        },
        demo: [
          {
            tool: "add_linear_pattern",
            args: (c: DemoContext) => ({ targets: [`feature:${idOf(c, "extrude", "Hole", isRemove)}`], direction: ["axis:x"], count: 4, spacing: "30 mm", name: "Hole row" }),
          },
        ],
      },
      {
        title: "Make it a grid: a second direction",
        hint: "Edit Hole row (double-click it), set Second direction to the Y axis, Count 2 to 2 and Spacing 2 to 40 mm.",
        body: "Two directions make a grid of count × count 2 instances, here 4 × 2 = 8 holes. The directions need not be square to each other: pick any two edges and the grid follows them, which is how a staggered or skewed hole field is made.",
        target: tree("Hole row"),
        done: (d) => feats(d, "linear_pattern").some((f) => refsOf(f, "direction2").length > 0 && numOf(f, "count2") >= 2),
        diagnose: (d) => {
          const f = feats(d, "linear_pattern").at(-1);
          if (!f) return "There is no linear pattern to edit yet.";
          if (!refsOf(f, "direction2").length) return "Second direction is empty: pick the Y axis or a short edge of the plate.";
          return numOf(f, "count2") >= 2 ? null : "Count 2 is still 1: set it to 2.";
        },
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "linear_pattern", "Hole row"), params: { direction2: ["axis:y"], count2: 2, spacing2: "40 mm" } }) }],
      },
      {
        title: "Spacing or extent: fit 5 holes in 90 mm",
        hint: "In Hole row, set Distance to Extent, Extent to 90 mm, Extent 2 to 40 mm and Count to 5.",
        body: "Spacing fixes the pitch between neighbours: use it when the pitch matters (a standard rail, a connector). Extent fixes the distance from the first instance to the last and spreads the count between: use it when the ends matter (holes that must stay 15 mm from both edges). With Extent, 5 holes in 90 mm sit 22.5 mm apart, and changing the count never runs off the part.",
        target: tree("Hole row"),
        done: (d) => feats(d, "linear_pattern").some((f) => param(f, "distance_type") === "extent" && numOf(f, "count") >= 5),
        diagnose: (d) => {
          const f = feats(d, "linear_pattern").at(-1);
          if (!f) return "There is no linear pattern to edit yet.";
          return param(f, "distance_type") !== "extent" ? "Distance is still Spacing: switch it to Extent." : numOf(f, "count") >= 5 ? null : "Set Count to 5.";
        },
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "linear_pattern", "Hole row"), params: { distance_type: "extent", extent: "90 mm", extent2: "40 mm", count: 5 } }) }],
      },
      {
        title: "Features or parts, and the usual mistakes",
        hint: "Look at the feature list: one Hole and one Hole row make all ten holes in one part.",
        body: "A feature pattern repeats what the feature did (cut or add) on the part it touches. A part pattern copies whole parts as new parts: use it for separate pieces, such as a row of identical clips. Common mistakes: a seed placed so the row runs off the plate (those copies are skipped with a warning), forgetting that the count includes the original, and patterning a hole's sketch instead of the hole.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "pat-circular",
    title: "Circular patterns: bolt circles",
    summary: "Repeat a hole round a flange: count, and a full turn or part of one.",
    minutes: 8,
    track: "patterns",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["pat-linear"],
    tools: ["circular_pattern"],
    steps: [
      {
        title: "Make a 90 mm flange, 10 mm thick",
        hint: "Sketch a 90 mm circle centred on the origin on Top, and extrude it 10 mm.",
        body: "Centre round parts on the origin: the Z axis is then their axis, which makes circular patterns, revolves and mates simple.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Flange sketch", [circle("flange", [0, 0], 90)], { depth: 10, name: "Flange" }),
      },
      {
        title: "Add a 36 mm hub, 30 mm tall",
        hint: "Sketch a 36 mm circle on the origin and extrude it 30 mm with the operation set to Add.",
        body: "Add joins the new material to the part it touches, so the flange and hub stay one part. New body would make a second part sitting inside the first.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "add").length > 0,
        diagnose: (d) => (extrudes(d, "new").length >= 2 ? "The hub is a separate part: set its operation to Add." : "No hub yet: extrude a 36 mm circle 30 mm with Add."),
        demo: sketchAndExtrude("plane:top", "Hub sketch", [circle("hub", [0, 0], 36)], { operation: "add", depth: 30, name: "Hub" }),
      },
      {
        title: "Cut one bolt hole on a 66 mm pitch circle",
        hint: "Sketch an 8 mm circle 33 mm right of the origin, and extrude it with Remove, Through all.",
        body: "Bolt holes are placed on a pitch circle: here 66 mm across, so each hole is 33 mm from the axis, well clear of the hub (18 mm) and the rim (45 mm). Keep at least one hole diameter of material between a hole and an edge.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "remove").length > 0,
        demo: sketchAndExtrude("plane:top", "Bolt hole sketch", [circle("bolt", [33, 0], 8)], { operation: "remove", end: "through_all", name: "Bolt hole" }),
      },
      {
        title: "Pattern it: 6 holes round the Z axis",
        hint: "Open the Pattern options menu, choose Circular pattern, pick the Bolt hole feature, set Axis to the Z axis and Count to 6.",
        body: "With Equal spacing on and a Total angle of 360°, the count is spread evenly round the full turn: 6 holes, 60° apart. The axis can be a world axis (X, Y, Z), a straight edge of the model or a sketch line. For a part off the origin, draw a construction line along its centre in a sketch and use that line: the pattern then follows the sketch.",
        target: [
          { selector: "button", name: "Circular pattern" },
          { selector: "button", name: "Pattern options" },
        ],
        done: (d) => feats(d, "circular_pattern").some((f) => refsOf(f, "targets").length > 0 && refsOf(f, "axis").length > 0 && numOf(f, "count") >= 2),
        diagnose: (d) => {
          const f = feats(d, "circular_pattern").at(-1);
          if (!f) return "No circular pattern yet: Pattern options, then Circular pattern.";
          if (!refsOf(f, "targets").length) return "Pick the Bolt hole feature to repeat.";
          return refsOf(f, "axis").length ? null : "The pattern has no axis: pick the Z axis.";
        },
        demo: [
          {
            tool: "add_circular_pattern",
            args: (c: DemoContext) => ({ targets: [`feature:${idOf(c, "extrude", "Bolt hole", isRemove)}`], axis: ["axis:z"], count: 6, equal_spacing: true, angle: "360 deg", name: "Bolt circle" }),
          },
        ],
      },
      {
        title: "Part of a turn: 4 holes over 90°",
        hint: "Edit Bolt circle: set Total angle to 90° and Count to 4.",
        body: "A full turn spreads the count evenly (the last copy would land on the first). A part turn puts the last copy on the end of the angle, so 4 over 90° are 30° apart. To set the gap between neighbours instead, turn Equal spacing off and type the Angle between.",
        target: tree("Bolt circle"),
        done: (d) => feats(d, "circular_pattern").some((f) => (!isOn(f, "equal_spacing") || (valueOf(f, "angle") > 0 && valueOf(f, "angle") < 360)) && numOf(f, "count") >= 2),
        diagnose: (d) => (feats(d, "circular_pattern").length ? "The pattern still covers a full turn: set Total angle to 90°." : "There is no circular pattern to edit yet."),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "circular_pattern", "Bolt circle"), params: { angle: "90 deg", count: 4 } }) }],
      },
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "pat-mirror",
    title: "Mirror: model half, get both",
    summary: "Mirror a boss and its hole across a plane, then mirror a whole part into a handed pair.",
    minutes: 8,
    track: "patterns",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["mirror"],
    steps: [
      {
        title: "Make a 100 × 50 mm base, centred",
        hint: "Sketch a 100 × 50 mm rectangle centred on the origin on Top and extrude it 6 mm.",
        body: "Mirroring works across a plane, so put the plane of symmetry where you want it from the start: a part centred on the origin is symmetric about the Right and Front planes.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Base sketch", [rect("base", [0, 0], 100, 50)], { depth: 6, name: "Base" }),
      },
      {
        title: "Add a boss on the right",
        hint: "Sketch a 20 mm circle 30 mm right of the origin and extrude it 20 mm with Add.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "add").length > 0,
        demo: sketchAndExtrude("plane:top", "Boss sketch", [circle("boss", [30, 0], 20)], { operation: "add", depth: 20, name: "Boss" }),
      },
      {
        title: "Drill the boss",
        hint: "Sketch an 8 mm circle on the boss's centre and extrude it with Remove, Through all.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "remove").length > 0,
        demo: sketchAndExtrude("plane:top", "Boss hole sketch", [circle("bore", [30, 0], 8)], { operation: "remove", end: "through_all", name: "Boss hole" }),
      },
      {
        title: "Mirror the boss and its hole across Right",
        hint: "Click Mirror, pick Boss and then Boss hole in the feature list, and pick the Right plane as the mirror plane.",
        body: "Mirror the features, in the order they were made: the boss first, then its hole. Mirror only the hole and it cuts air on the far side, because there is no boss there yet. The mirrored copies follow the originals, so change the boss once and both sides change.",
        target: { selector: "button", name: "Mirror" },
        done: (d) => feats(d, "mirror").some((f) => refsOf(f, "targets").filter((r) => r.startsWith("feature:")).length >= 2 && refsOf(f, "plane").length > 0),
        diagnose: (d) => {
          const f = feats(d, "mirror").at(-1);
          if (!f) return "No mirror yet: click Mirror.";
          if (refsOf(f, "targets").length < 2) return "Mirror both the Boss and the Boss hole, or the far side gets no boss to drill.";
          return refsOf(f, "plane").length ? null : "Pick the Right plane as the mirror plane.";
        },
        demo: [
          {
            tool: "add_mirror",
            args: (c: DemoContext) => ({ targets: [`feature:${idOf(c, "extrude", "Boss", isAdd)}`, `feature:${idOf(c, "extrude", "Boss hole", isRemove)}`], plane: ["plane:right"], name: "Mirror boss" }),
          },
        ],
      },
      {
        title: "Make a separate tab part",
        hint: "Sketch a 20 × 20 mm square with its corner at (60, -10) on Top and extrude it 6 mm as a New body.",
        body: "New body makes a second part, even next to the first. Left and right versions of a part (handed parts) are separate parts with their own part numbers, which is what mirroring a part gives you.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "new").length >= 2,
        demo: sketchAndExtrude("plane:top", "Tab sketch", [cornerRect("tab", [60, -10], 20, 20)], { depth: 6, name: "Tab" }),
      },
      {
        title: "Mirror the part into a handed pair",
        hint: "Click Mirror, pick the tab part in the Parts list (not a feature), and the Right plane.",
        body: "A mirrored part is a new part: the original stays. Mirror features to keep one symmetric part; mirror parts to get a left-hand and right-hand pair. The mirror plane can also be a flat face or a Plane feature.",
        target: [{ selector: "button", name: "Mirror" }, PARTS],
        needsKernel: true,
        done: (d) => feats(d, "mirror").some((f) => refsOf(f, "targets").some((r) => r.startsWith("body:"))),
        diagnose: (d) => (feats(d, "mirror").length ? "No part is mirrored yet: pick the tab in the Parts list, not in the feature list." : "No mirror yet: click Mirror."),
        demo: [
          { tool: "list_bodies" },
          { tool: "add_mirror", args: (c: DemoContext) => ({ targets: [bodyOf(c, 0, idOf(c, "extrude", "Tab", isNew))], plane: ["plane:right"], name: "Mirror tab" }) },
        ],
      },
    ],
  },
  // ---------------------------------------------------------------- 4
  {
    id: "pat-part-props",
    title: "Part names, materials and mass",
    summary: "Name a part, give it a material to see its mass, compare materials and set its colour.",
    minutes: 5,
    track: "patterns",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["parts"],
    steps: [
      {
        title: "Make a 100 × 60 × 10 mm plate",
        hint: "Sketch a centred 100 × 60 mm rectangle on Top and extrude it 10 mm.",
        body: "This plate is 60 cm³. The Parts list shows each part's volume; a mass needs a material.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Plate sketch", [rect("plate", [0, 0], 100, 60)], { depth: 10, name: "Plate" }),
      },
      {
        title: "Name the part Base plate",
        hint: "Double-click the part in the Parts list (or press F2), type Base plate and press Enter.",
        body: "A part's name is what the bill of materials, drawings and assemblies show. Name parts for what they are, not how they were made: Part 1 tells a reader nothing.",
        target: PARTS,
        done: (d) => Object.values(partProps(d)).some((p) => typeof p.name === "string" && p.name.trim() !== ""),
        demo: [{ tool: "list_bodies" }, { tool: "set_part", args: { part: "${0.parts.0.id}", name: "Base plate" } }],
      },
      {
        title: "Make it Aluminium 6061",
        hint: "Right-click the part, choose Properties and pick Aluminium 6061 as the Material.",
        body: "Mass is volume times density: 60 cm³ of aluminium at 2.7 g/cm³ is 162 g. The Parts list shows it, and the total for every part with a material sits at the top of the list.",
        target: PARTS,
        done: (d) => Object.values(partProps(d)).some((p) => typeof p.material === "string"),
        demo: [{ tool: "list_bodies" }, { tool: "set_part", args: { part: "${0.parts.0.id}", material: "Aluminium 6061" } }],
      },
      {
        title: "Compare: make it Steel",
        hint: "In Properties, change the Material to Steel and watch the mass.",
        body: "Steel is 7.85 g/cm³, so the same plate is 471 g, almost three times the aluminium one. Weighing alternatives this way is quick; strength, stiffness and cost decide the rest. For a material that is not listed, type its density instead.",
        target: PARTS,
        done: (d) => Object.values(partProps(d)).some((p) => p.material === "Steel"),
        diagnose: (d) => (Object.values(partProps(d)).some((p) => p.material) ? "The material is set, but not to Steel yet." : "Give the part a material first."),
        demo: [{ tool: "list_bodies" }, { tool: "set_part", args: { part: "${0.parts.0.id}", material: "Steel" } }],
      },
      {
        title: "Give it a colour",
        hint: "In Properties, click the Colour swatch and pick an orange, then press Done.",
        body: "Colour is for people: it tells parts apart in an assembly and on screenshots. It never changes the mass, and exports for manufacture ignore it.",
        target: { selector: 'input[aria-label="Part colour"]' },
        // The colour is stored under the part's id, which only the kernel's rebuild gives (list_bodies, set_part above).
        needsKernel: true,
        done: (d) => Object.values(partProps(d)).some((p) => Array.isArray(p.color)),
        demo: [
          {
            op: (c: DemoContext) => {
              const parts = partProps(c.doc);
              const id = Object.keys(parts)[0] ?? idOf(c, "extrude", "Plate", isNew);
              return { op: "set_entry", tab: c.tab, collection: "parts", id, value: { ...(parts[id] ?? {}), color: [0.93, 0.45, 0.13] } };
            },
          },
        ],
      },
      {
        title: "Where names and masses go",
        hint: "Look at the Parts list: name, material and mass on the row, and the total at the top.",
        body: "The BOM, drawings and assemblies read these properties from the part, so set them once here. A part without a material has no mass and is left out of the total. A 3D-printed part is not solid: its real mass is lower than the material's, so weigh one print and set the density to match.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 5
  {
    id: "pat-planes",
    title: "Reference planes to build on",
    summary: "Offset, mid, three-point and angled planes, and features sketched on them.",
    minutes: 10,
    track: "patterns",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["plane"],
    steps: [
      {
        title: "Make an 80 × 60 × 10 mm base",
        hint: "Sketch a centred 80 × 60 mm rectangle on Top and extrude it 10 mm.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Base sketch", [rect("base", [0, 0], 80, 60)], { depth: 10, name: "Base" }),
      },
      {
        title: "An offset plane 50 mm above Top",
        hint: "Click Plane, keep Method on Offset, pick the Top plane and set Offset to 50 mm.",
        body: "Top, Front and Right meet at the origin. When a sketch belongs somewhere else in space, an offset plane puts it there, and its offset is a dimension you can change or drive with a variable.",
        target: { selector: "button", name: "Plane" },
        done: (d) => feats(d, "plane").some((f) => param(f, "method") === "offset"),
        demo: [{ tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: "50 mm", name: "Top + 50" } }],
      },
      {
        title: "Hang a post from it",
        hint: "Sketch a 20 mm circle on the new plane, then extrude it 40 mm with Add and Opposite direction on, down to the base.",
        body: "A sketch on a plane extrudes along the plane's normal (up, here); Opposite direction sends it the other way. The post now starts at a height you set with one number, the plane's offset.",
        target: EXTRUDE,
        done: (d) => {
          const planes = new Set(feats(d, "plane").map((p) => `feature:${p.id}`));
          return feats(d, "sketch").some((s) => refsOf(s, "plane").some((r) => planes.has(r))) && extrudes(d, "add").length > 0;
        },
        diagnose: (d) => (feats(d, "plane").length ? "Sketch on the new plane (select it in the feature list, then Sketch), then extrude the circle down with Add." : "Make the offset plane first."),
        demo: [
          { tool: "create_sketch", args: (c: DemoContext) => ({ plane: `feature:${idOf(c, "plane", "Top + 50", (f) => param(f, "method") === "offset")}`, name: "Post sketch", entities: [circle("post", [0, 0], 20)] }) },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], operation: "add", depth: "40 mm", flip: true, name: "Post" } },
        ],
      },
      {
        title: "A mid plane, and a collar on it",
        hint: "Click Plane, choose Mid plane, pick Top and Top + 50. Then sketch a 30 mm circle on it and extrude it Symmetric, 6 mm, with Add.",
        body: "A mid plane stays halfway between its two references: move either and it follows. Use it for anything that must stay centred, such as a rib, a split line or a symmetric extrude.",
        target: { selector: "button", name: "Plane" },
        done: (d) => feats(d, "plane").some((f) => param(f, "method") === "mid") && extrudes(d, "add").length >= 2,
        diagnose: (d) => (feats(d, "plane").some((f) => param(f, "method") === "mid") ? "The mid plane is there: sketch the collar on it and extrude it Symmetric with Add." : "No mid plane yet: Plane, Method Mid plane, then pick Top and the offset plane."),
        demo: [
          { tool: "add_plane", args: (c: DemoContext) => ({ method: "mid", sides: ["plane:top", `feature:${idOf(c, "plane", "Top + 50", (f) => param(f, "method") === "offset")}`], name: "Mid" }) },
          { tool: "create_sketch", args: { plane: "feature:${0.feature.id}", name: "Collar sketch", entities: [circle("collar", [0, 0], 30)] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "add", end: "symmetric", depth: "6 mm", name: "Collar" } },
        ],
      },
      {
        title: "A plane through three points",
        hint: "Click Plane, choose Three point, and pick the base sketch's two front corners and the post sketch's centre point.",
        body: "Three points that are not in a line fix a plane. It is the way to build on points the model already has, such as a sloping roof through three corners. The points here are sketch points, so they move with their sketches.",
        target: { selector: "button", name: "Plane" },
        done: (d) => feats(d, "plane").some((f) => param(f, "method") === "three_point" && refsOf(f, "points").length === 3),
        demo: [
          {
            tool: "add_plane",
            args: (c: DemoContext) => {
              const sketches = feats(c.doc, "sketch");
              const base = sketches.find((s) => s.name === "Base sketch") ?? sketches[0];
              const post = sketches.find((s) => s.name === "Post sketch") ?? sketches[1];
              const corners = [...(sketchGeom(base)?.points ?? [])].sort((a, b) => a.y - b.y || a.x - b.x).slice(0, 2);
              const pg = sketchGeom(post);
              const centre = (pg?.entities.find((e) => e.type === "circle")?.center as string | undefined) ?? pg?.points[0]?.id ?? "p1";
              return { method: "three_point", points: [...corners.map((p) => `spoint:${base?.id}:${p.id}`), `spoint:${post?.id}:${centre}`], name: "Roof" };
            },
          },
        ],
      },
      {
        title: "An angled plane hinged on an edge",
        hint: "Click Plane, choose Angled, pick the base's top front edge as the axis and set Angle to 30°.",
        body: "An angled plane turns about a hinge (an edge, an axis or a sketch line) from a reference plane: the way to sketch a ramp, a chamfered mounting face or a tilted boss. Hinged on a model edge, it moves with the part.",
        target: { selector: "button", name: "Plane" },
        needsKernel: true,
        done: (d) => feats(d, "plane").some((f) => param(f, "method") === "angled" && refsOf(f, "axis").length > 0),
        demo: [
          { tool: "find_edges", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", "Base", isNew), along: "x" }) },
          {
            tool: "add_plane",
            args: (c: DemoContext) => {
              const edges = (c.results[0] as { edges?: { ref: string; start_mm?: number[] }[] }).edges ?? [];
              // The top front edge: highest, then nearest the viewer (−Y).
              const e = [...edges].sort((a, b) => (b.start_mm?.[2] ?? 0) - (a.start_mm?.[2] ?? 0) || (a.start_mm?.[1] ?? 0) - (b.start_mm?.[1] ?? 0))[0];
              return { method: "angled", reference: ["plane:top"], axis: [e?.ref ?? "axis:x"], angle: "30 deg", name: "Ramp" };
            },
          },
        ],
      },
      {
        title: "Which plane when",
        hint: "Look at the planes in the feature list: each one is a feature, with its own dimensions.",
        body: "Offset for a parallel level; Mid for something centred; Angled for a tilt about an edge; Three point for a plane through existing points; Point and plane or Point normal through a single point. Name planes for what they are for (Lid line, Ramp). A plane built on a face fails if that face goes away, so prefer the origin planes or stable faces for planes many features use.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 6
  {
    id: "pat-boolean",
    title: "Booleans: subtract and union parts",
    summary: "Cut one part with another while keeping the cutter, then join two parts into one.",
    minutes: 8,
    track: "patterns",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["pat-mirror"],
    tools: ["boolean"],
    steps: [
      {
        title: "Make a 60 × 40 × 20 mm block",
        hint: "Sketch a centred 60 × 40 mm rectangle on Top and extrude it 20 mm as a New body.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Block sketch", [rect("block", [0, 0], 60, 40)], { depth: 20, name: "Block" }),
      },
      {
        title: "Make a pin as a second part through a corner",
        hint: "Sketch a 24 mm circle on the block's back right corner (30, 20) and extrude it 30 mm with New body.",
        body: "New body keeps the pin a part of its own even where it overlaps the block. Booleans work on parts like these: a target that is changed, and tools that change it.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "new").length >= 2,
        diagnose: (d) => (extrudes(d, "add").length ? "The pin joined the block: set its operation to New body." : "There is no second part yet."),
        demo: sketchAndExtrude("plane:top", "Pin sketch", [circle("pin", [30, 20], 24)], { depth: 30, name: "Pin" }),
      },
      {
        title: "Subtract the pin, keeping it",
        hint: "Open Boolean, choose Subtract, pick the block as Target and the pin as Tool, turn Keep tools on and press Done.",
        body: "Subtract removes the tools from the targets. Keep tools leaves the tool as a part afterwards, which is how matching pairs are made: a pin and the notch it fits, a lid and its recess, a mould core and its cavity. Without it, the tool is used up.",
        target: { selector: "button", name: "Boolean" },
        needsKernel: true,
        done: (d) => feats(d, "boolean").some((f) => param(f, "operation") === "subtract" && isOn(f, "keep_tools")),
        diagnose: (d) => {
          const f = feats(d, "boolean").find((b) => param(b, "operation") === "subtract");
          if (!f) return "No subtract yet: Boolean, then Subtract.";
          return isOn(f, "keep_tools") ? null : "The pin was used up: edit the boolean and turn Keep tools on.";
        },
        demo: [
          { tool: "list_bodies" },
          {
            tool: "add_boolean",
            args: (c: DemoContext) => ({
              operation: "subtract",
              targets: [bodyOf(c, 0, idOf(c, "extrude", "Block", isNew))],
              tools: [bodyOf(c, 0, idOf(c, "extrude", "Pin", isNew))],
              keep_tools: true,
              name: "Notch",
            }),
          },
        ],
      },
      {
        title: "Union, subtract, intersect",
        hint: "Hide the pin (the eye in the Parts list) to see the notch it left.",
        body: "Union joins targets into one part. Subtract cuts the tools out of the targets. Intersect keeps only where targets and tools overlap. The usual mistake is swapping target and tool: the target is the part you keep. An extrude's own Add, Remove and Intersect do the same with a new shape in one step; Boolean is for parts that already exist.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Add a lug as its own part",
        hint: "Sketch a 20 × 20 mm square with its corner at (-45, -10) on Top and extrude it 10 mm with New body.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "new").length >= 3,
        demo: sketchAndExtrude("plane:top", "Lug sketch", [cornerRect("lug", [-45, -10], 20, 20)], { depth: 10, name: "Lug" }),
      },
      {
        title: "Union the lug into the block",
        hint: "Open Boolean, choose Union, pick the block and the lug, and press Done.",
        body: "Union makes the two one part, with one name and one mass: what a single machined or printed piece should be. Parts that only touch along a face join too; parts with a gap between them stay separate.",
        target: { selector: "button", name: "Boolean" },
        done: (d) => feats(d, "boolean").some((f) => param(f, "operation") === "union" && refsOf(f, "targets").length >= 2),
        diagnose: (d) => (feats(d, "boolean").some((f) => param(f, "operation") === "union") ? "Pick both the block and the lug as targets." : "No union yet: Boolean, then Union."),
        demo: [
          { tool: "list_bodies" },
          {
            tool: "add_boolean",
            args: (c: DemoContext) => ({
              operation: "union",
              targets: [bodyOf(c, 0, idOf(c, "extrude", "Block", isNew)), bodyOf(c, 0, idOf(c, "extrude", "Lug", isNew))],
              name: "Join lug",
            }),
          },
        ],
      },
    ],
  },
  // ---------------------------------------------------------------- 7
  {
    id: "pat-intersect",
    title: "Intersect: a part from two views",
    summary: "Extrude a side view and a top view, and keep only what both share.",
    minutes: 7,
    track: "patterns",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["pat-boolean"],
    tools: ["boolean"],
    steps: [
      {
        title: "Extrude the side view",
        hint: "On Front, sketch an L: 60 mm long, 8 mm thick, with a 40 mm upright on the left. Extrude it Symmetric, 50 mm, as a New body.",
        body: "Many brackets are easiest to read from two drawing views. Extrude each view through the whole part: what both shapes share is the part.",
        target: EXTRUDE,
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude(
          "plane:front",
          "Side view sketch",
          [{ type: "polyline", id: "side", points: [[-30, 0], [30, 0], [30, 8], [-22, 8], [-22, 40], [-30, 40]], closed: true }],
          { end: "symmetric", depth: "50 mm", name: "Side view" },
        ),
      },
      {
        title: "Extrude the top view",
        hint: "On Top, sketch a hexagon on the origin, 32 mm to a corner, and extrude it 40 mm as a New body.",
        body: "The top view is a second part overlapping the first. It shapes the bracket in plan: here it angles off the corners.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length >= 2,
        demo: sketchAndExtrude("plane:top", "Top view sketch", [{ type: "polygon", id: "plan", center: [0, 0], sides: 6, radius: 32, fixed: true }], { depth: 40, name: "Top view" }),
      },
      {
        title: "Intersect them",
        hint: "Open Boolean, choose Intersect, pick the side view as Target and the top view as Tool, and press Done.",
        body: "Intersect keeps only the volume inside both parts. If the shapes do not overlap at all, nothing is left and the feature says so: check that both views share the same origin and depth.",
        target: { selector: "button", name: "Boolean" },
        needsKernel: true,
        done: (d) => feats(d, "boolean").some((f) => param(f, "operation") === "intersect"),
        demo: [
          { tool: "list_bodies" },
          {
            tool: "add_boolean",
            args: (c: DemoContext) => ({
              operation: "intersect",
              targets: [bodyOf(c, 0, idOf(c, "extrude", "Side view", isNew))],
              tools: [bodyOf(c, 0, idOf(c, "extrude", "Top view", isNew))],
              name: "Two views",
            }),
          },
        ],
      },
      {
        title: "Change a view: 30 mm deep",
        hint: "Edit Side view and set its Depth to 30 mm.",
        body: "Both views stay live: change either and the intersection is rebuilt from them. This is why the views are worth keeping as features rather than modelling the result directly.",
        target: tree("Side view"),
        done: (d) => feats(d, "extrude").some((f) => param(f, "end") === "symmetric" && valueOf(f, "depth") === 30),
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: idOf(c, "extrude", "Side view", (f) => param(f, "end") === "symmetric"), params: { depth: "30 mm" } }) }],
      },
      {
        title: "When to intersect",
        hint: "Rotate the view: the L has the hexagon's angled sides.",
        body: "Intersect two or three views for parts defined by their outlines: brackets, cams, wire forms. An extrude's own Intersect does the same with one new shape. Common mistakes: views extruded too short to cover the part, and views drawn on planes that do not share the origin.",
        kind: "read",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 8
  {
    id: "pat-transform",
    title: "Move, rotate and copy a part",
    summary: "Copy a bar turned 90°, lift the copy, and join them into a cross.",
    minutes: 7,
    track: "patterns",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["pat-boolean"],
    tools: ["transform"],
    steps: [
      {
        title: "Make a 60 × 12 × 8 mm bar on the origin",
        hint: "Sketch a centred 60 × 12 mm rectangle on Top and extrude it 8 mm.",
        body: "Transform turns parts about the world origin, so a part centred on the origin turns in place.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Bar sketch", [rect("bar", [0, 0], 60, 12)], { depth: 8, name: "Bar" }),
      },
      {
        title: "Copy it, turned 90° about Z",
        hint: "Click Transform, pick the bar in the Parts list, set Rotate Z to 90° and turn Copy on.",
        body: "Copy leaves the original and adds the moved copy as a new part. The rotations apply about the origin's X, then Y, then Z axes, and the move comes after them, so a part far from the origin swings round in a wide arc.",
        target: { selector: "button", name: "Transform" },
        needsKernel: true,
        done: (d) => feats(d, "transform").some((f) => isOn(f, "copy") && valueOf(f, "rz") !== 0 && !Number.isNaN(valueOf(f, "rz"))),
        diagnose: (d) => (feats(d, "transform").some((f) => !isOn(f, "copy")) ? "The bar itself turned: turn Copy on so the original stays." : "No transform yet: click Transform."),
        demo: [
          { tool: "list_bodies" },
          { tool: "add_transform", args: (c: DemoContext) => ({ bodies: [bodyOf(c, 0, idOf(c, "extrude", "Bar", isNew))], rz: "90 deg", copy: true, name: "Cross bar" }) },
        ],
      },
      {
        title: "Lift the copy 8 mm",
        hint: "Click Transform, pick the copy, set Δz to 8 mm, leave Copy off.",
        body: "Δx, Δy and Δz move along the world axes. A transform is a feature: its numbers can be changed later or driven by variables, and dragging a part with the move handle writes the same feature.",
        target: { selector: "button", name: "Transform" },
        done: (d) => feats(d, "transform").some((f) => !isOn(f, "copy") && valueOf(f, "dz") !== 0 && !Number.isNaN(valueOf(f, "dz"))),
        demo: [
          { tool: "list_bodies" },
          { tool: "add_transform", args: (c: DemoContext) => ({ bodies: [bodyOf(c, 0, idOf(c, "transform", "Cross bar", (f) => isOn(f, "copy")))], dz: "8 mm", name: "Lift" }) },
        ],
      },
      {
        title: "When to transform",
        hint: "Rotate the view: two bars, one on top of the other.",
        body: "Transform fixes parts that arrive in the wrong place (an imported file, a derived part) and makes copies to combine. It is not for placing parts that move relative to each other: that is an assembly's job, with mates. If you know a part's position when you model it, sketch it there instead.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Union them into a cross",
        hint: "Open Boolean, choose Union and pick both bars.",
        body: "The bars touch along a face, so the union makes one part: a cross-lap shape from two copies of one bar.",
        target: { selector: "button", name: "Boolean" },
        done: (d) => feats(d, "boolean").some((f) => param(f, "operation") === "union"),
        demo: [
          { tool: "list_bodies" },
          { tool: "add_boolean", args: (c: DemoContext) => ({ operation: "union", targets: partsIn(c, 0).map((p) => `body:${p.id}`), name: "Cross" }) },
        ],
      },
    ],
  },
  // ---------------------------------------------------------------- 9
  {
    id: "pat-split",
    title: "Split a box into base and lid",
    summary: "Hollow a box, split it on a plane into two parts, and name the pieces.",
    minutes: 8,
    track: "patterns",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["pat-planes", "pat-part-props"],
    tools: ["split", "shell", "plane"],
    steps: [
      {
        title: "Make an 80 × 50 × 40 mm box",
        hint: "Sketch a centred 80 × 50 mm rectangle on Top and extrude it 40 mm.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Box sketch", [rect("box", [0, 0], 80, 50)], { depth: 40, name: "Box" }),
      },
      {
        title: "Place the lid line: a plane 30 mm up",
        hint: "Click Plane, Offset from Top, 30 mm, and name it Lid line.",
        body: "The split follows a plane you can move: change its offset and the lid gets deeper or shallower, with every feature after it following.",
        target: { selector: "button", name: "Plane" },
        done: (d) => feats(d, "plane").length > 0,
        demo: [{ tool: "add_plane", args: { method: "offset", reference: ["plane:top"], offset: "30 mm", name: "Lid line" } }],
      },
      {
        title: "Hollow it: a closed 2 mm shell",
        hint: "Click Shell, pick no faces, set Thickness to 2 mm and press Done.",
        body: "With no face removed, Shell hollows the part into a closed skin. Shell before you split so both pieces get the same wall; shell after and you would have to shell two parts and match them by hand.",
        target: { selector: "button", name: "Shell" },
        needsKernel: true,
        done: (d) => count(d, "shell") > 0,
        demo: [{ tool: "add_shell", args: { faces: [], thickness: "2 mm", name: "Hollow" } }],
      },
      {
        title: "Split the box on the lid line",
        hint: "Click Split part, pick the box, pick Lid line for Split with, keep Both pieces.",
        body: "Split cuts a part along a plane or a flat face into separate parts. Both keeps the two pieces; Front keeps the side the plane's normal points to and Back the other, which is how you cut a part down for a section or a print bed.",
        target: { selector: "button", name: "Split part" },
        done: (d) => feats(d, "split").some((f) => refsOf(f, "tool").length > 0 && refsOf(f, "bodies").length > 0),
        demo: [
          { tool: "list_bodies" },
          {
            tool: "add_split",
            args: (c: DemoContext) => ({ bodies: [bodyOf(c, 0, idOf(c, "extrude", "Box", isNew))], tool: [`feature:${idOf(c, "plane", "Lid line")}`], keep: "both", name: "Split lid" }),
          },
        ],
      },
      {
        title: "Order matters",
        hint: "Look at the feature list: Box, Lid line, Hollow, Split lid.",
        body: "Features that both pieces share (the shell, outside fillets, a draft) go before the split, so the outside stays continuous across the joint. Features of one piece (a lip, screw bosses in the base) go after it, on that piece. A split that misses the part leaves it whole and says so.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Name the pieces Base and Lid",
        hint: "In the Parts list, rename the lower part Base and the upper part Lid (double-click or F2).",
        body: "Two parts now, each with its own name, material and mass, and each its own row in a bill of materials.",
        target: PARTS,
        done: (d) => {
          const names = Object.values(partProps(d)).map((p) => String(p.name ?? "").toLowerCase());
          return names.includes("base") && names.includes("lid");
        },
        diagnose: () => "Name the lower part Base and the upper part Lid.",
        demo: [
          { tool: "list_bodies" },
          {
            tool: "set_part",
            args: (c: DemoContext) => {
              const low = [...partsIn(c, 0)].sort((a, b) => (a.center_mm?.[2] ?? 0) - (b.center_mm?.[2] ?? 0))[0];
              return { part: low?.id ?? "${0.parts.0.id}", name: "Base" };
            },
          },
          {
            tool: "set_part",
            args: (c: DemoContext) => {
              const high = [...partsIn(c, 0)].sort((a, b) => (b.center_mm?.[2] ?? 0) - (a.center_mm?.[2] ?? 0))[0];
              return { part: high?.id ?? "${0.parts.1.id}", name: "Lid" };
            },
          },
        ],
      },
    ],
  },
  // ---------------------------------------------------------------- 10
  {
    id: "pat-helix",
    title: "Helices and composite curves for sweeps",
    summary: "Sweep a wire along a helix into a spring, and a profile along a path joined from lines and an arc.",
    minutes: 10,
    track: "patterns",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["pat-planes"],
    tools: ["helix", "composite_curve", "sweep"],
    steps: [
      {
        title: "A helix: radius 15 mm, pitch 6 mm, 5 turns",
        hint: "Open the Curve menu, choose Helix and spiral, keep the Z axis, set Radius 15 mm, Pitch 6 mm and Turns 5.",
        body: "A helix is a path, not a solid: pitch is the rise per turn, so 5 turns at 6 mm make a 30 mm coil. Direction sets the hand (most springs and screws are right-handed), Taper makes a conical spring, and Start angle turns where it begins.",
        target: { selector: "button", name: "Curve" },
        done: (d) => count(d, "helix") > 0,
        demo: [{ tool: "add_helix", args: { type: "helix", axis: ["axis:z"], radius: "15 mm", pitch: "6 mm", turns: 5, name: "Coil path" } }],
      },
      {
        title: "Sketch the wire where the helix starts",
        hint: "On the Right plane, sketch a 3 mm circle centred 15 mm along (on the helix's start point).",
        body: "A sweep profile goes at the start of its path, across it. This helix starts on the Y axis, 15 mm out, heading along X, so the Right plane cuts across it there.",
        target: { selector: "button", name: "Circle" },
        done: (d) => feats(d, "sketch").some((s) => refsOf(s, "plane")[0] === "plane:right"),
        demo: [{ tool: "create_sketch", args: { plane: "plane:right", name: "Wire profile", entities: [circle("wire", [15, 0], 3)] } }],
      },
      {
        title: "Sweep it into a spring",
        hint: "Click Sweep, pick the circle as Profile and the helix as Path, and press Done.",
        body: "The profile follows the path, turning with it. The pitch must be larger than the wire, or the coils run into each other and the sweep fails: 6 mm pitch with a 3 mm wire leaves a 3 mm gap. For a plain round wire, Pipe does the same without a profile sketch.",
        target: { selector: "button", name: "Sweep" },
        done: (d) => feats(d, "sweep").some((f) => refsOf(f, "path").some((r) => r.startsWith("curve:"))),
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: idOf(c, "sketch", "Wire profile", (s) => refsOf(s, "plane")[0] === "plane:right") }) },
          { tool: "add_sweep", args: (c: DemoContext) => ({ profiles: ["${0.regions.0.ref}"], path: [`curve:${idOf(c, "helix", "Coil path")}`], name: "Spring" }) },
        ],
      },
      {
        title: "Sketch a path: a line, an arc and a line",
        hint: "On Top, draw a 30 mm line from (0, 40), a 15 mm arc turning left, and a 35 mm line up, joined end to end and tangent.",
        body: "A sweep path should be smooth: a sharp corner makes the profile collide with itself. Tangent arcs between straight runs are how pipes, rails and handles are drawn.",
        target: { selector: "button", name: "Line" },
        done: (d) => feats(d, "sketch").some((s) => (sketchGeom(s)?.entities ?? []).some((e) => e.type === "arc")),
        demo: [
          {
            tool: "create_sketch",
            args: {
              plane: "plane:top",
              name: "Rail path",
              entities: [
                { type: "line", id: "run1", from: [0, 40], to: [30, 40] },
                { type: "arc", id: "bend", center: [30, 55], radius: 15, start_angle: -90, end_angle: 0 },
                { type: "line", id: "run2", from: [45, 55], to: [45, 90] },
              ],
              constraints: [
                { type: "coincident", a: "run1.end", b: "bend.start" },
                { type: "coincident", a: "bend.end", b: "run2.start" },
                { type: "tangent", a: "run1", b: "bend" },
                { type: "tangent", a: "bend", b: "run2" },
              ],
            },
          },
        ],
      },
      {
        title: "Join them into one composite curve",
        hint: "Open the Curve menu, choose Composite curve and pick the line, the arc and the other line.",
        body: "A composite curve joins sketch curves and model edges, end to end, into one path that sweeps, pipes and frames can use as a single reference. It is how a path is made from pieces of different sketches or from the edges of a part.",
        target: { selector: "button", name: "Curve" },
        done: (d) => feats(d, "composite_curve").some((f) => refsOf(f, "curves").length >= 2),
        demo: [
          {
            tool: "add_composite_curve",
            args: (c: DemoContext) => {
              const s = feats(c.doc, "sketch").find((f) => f.name === "Rail path") ?? feats(c.doc, "sketch").filter((f) => (sketchGeom(f)?.entities ?? []).some((e) => e.type === "arc")).at(-1);
              const curves = (sketchGeom(s)?.entities ?? []).filter((e) => e.type === "line" || e.type === "arc").map((e) => `sline:${s?.id}:${e.id}`);
              return { curves, name: "Rail" };
            },
          },
        ],
      },
      {
        title: "Sweep an 8 × 4 mm bar along it",
        hint: "On Right, sketch an 8 × 4 mm rectangle centred 40 mm along (the path's start), then Sweep it along the composite curve.",
        body: "Any closed profile sweeps, not only circles: this makes a flat bar bent round a corner. Keep the bend radius larger than half the profile's width in the bend's plane, or the inside of the bend folds over itself.",
        target: { selector: "button", name: "Sweep" },
        done: (d) => {
          const composites = new Set(feats(d, "composite_curve").map((f) => `curve:${f.id}`));
          return feats(d, "sweep").some((f) => refsOf(f, "path").some((r) => composites.has(r)));
        },
        demo: [
          { tool: "create_sketch", args: { plane: "plane:right", name: "Bar profile", entities: [rect("bar", [40, 0], 8, 4)] } },
          { tool: "add_sweep", args: (c: DemoContext) => ({ profiles: ["${0.regions.0.ref}"], path: [`curve:${idOf(c, "composite_curve", "Rail")}`], name: "Bent bar" }) },
        ],
      },
    ],
  },
  // ---------------------------------------------------------------- 11
  {
    id: "pat-configurations",
    title: "Configurations: a family of parts",
    summary: "Drive a bar from variables, then make Long, Short and Blank versions in a design table.",
    minutes: 10,
    track: "patterns",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["pat-linear", "variables"],
    tools: ["variables", "linear_pattern"],
    steps: [
      {
        title: "Variables: length = 100 mm, holes = 4",
        hint: "Open Variables on the right-hand rail and add length = 100 mm and holes = 4.",
        body: "A family of parts differs in a few numbers. Put those numbers in variables first: configurations then override the variables, not each feature.",
        target: { selector: "[data-dock-button]", name: "Variables", side: "left" },
        done: (d) => {
          const v = Object.values(d.tabs).find((t) => t.kind.type === "part_studio")?.kind as { variables?: Record<string, string> } | undefined;
          return !!v?.variables && "length" in v.variables && "holes" in v.variables;
        },
        demo: [
          { tool: "set_variable", args: { name: "length", value: "100 mm" } },
          { tool: "set_variable", args: { name: "holes", value: 4, unit: "none" } },
        ],
      },
      {
        title: "A bar as long as length",
        hint: "Sketch a rectangle on Top from the origin, width #length and height 30 mm, and extrude it 6 mm.",
        body: "Starting the bar at the origin keeps its left end still while length changes: decide which end is the datum.",
        target: [...SKETCH_ON_TOP, EXTRUDE],
        done: (d) => extrudes(d, "new").length > 0,
        demo: sketchAndExtrude("plane:top", "Bar sketch", [cornerRect("bar", [0, 0], "length", 30)], { depth: 6, name: "Bar" }),
      },
      {
        title: "A row of holes that fits any length",
        hint: "Cut a 6 mm hole at (10, 15), then Linear pattern it along X with Distance set to Extent, Extent = length - 20 mm and Count = holes.",
        body: "With Extent = length - 20 mm the first and last holes always sit 10 mm from the ends, and Count = holes spreads the rest evenly between, whatever the length. Spacing would run the holes off a short bar.",
        target: { selector: "button", name: "Linear pattern" },
        done: (d) => feats(d, "linear_pattern").some((f) => /holes/.test(param(f, "count") ?? "")),
        diagnose: (d) => (feats(d, "linear_pattern").length ? "Type holes in the pattern's Count, so a configuration can change it." : "Cut one hole, then pattern it."),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Hole sketch", entities: [circle("h", [10, 15], 6)] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], operation: "remove", end: "through_all", name: "Hole" } },
          { tool: "add_linear_pattern", args: { targets: ["feature:${1.feature.id}"], direction: ["axis:x"], distance_type: "extent", count: "holes", extent: "length - 20 mm", name: "Hole row" } },
        ],
      },
      {
        title: "Add a configuration: Long",
        hint: "Open Configurations on the right-hand rail, add Long, and set length to 160 mm and holes to 6.",
        body: "A configuration is a named set of overrides; everything not overridden keeps the Default value. One Component then holds the whole family, and an assembly picks a configuration for each instance.",
        target: { selector: "[data-dock-button]", name: "Configurations", side: "left" },
        done: (d) => Object.values(configurations(d)).some((o) => Object.keys(o).some((k) => k !== "")),
        demo: [{ tool: "add_configuration", args: { name: "Long", values: { length: "160 mm", holes: 6 } } }],
      },
      {
        title: "Fill in the design table",
        hint: "In Configurations, add Short (length 60 mm, holes 2) and Blank, with Hole and Hole row suppressed in Blank.",
        body: "The design table shows every configuration as a row and every overridden value as a column: variables, feature parameters and whether a feature is suppressed. Suppress a hole and its pattern together: a pattern of a suppressed feature has nothing to repeat.",
        target: { selector: "[data-dock-button]", name: "Configurations", side: "left" },
        done: (d) => Object.keys(configurations(d)).length >= 3,
        diagnose: (d) => `There ${Object.keys(configurations(d)).length === 1 ? "is 1 configuration" : `are ${Object.keys(configurations(d)).length} configurations`}: add Short and Blank.`,
        demo: [
          {
            tool: "set_design_table",
            args: (c: DemoContext) => {
              const hole = pick(c.doc, "extrude", "Hole", isRemove)?.name ?? "Hole";
              const row = pick(c.doc, "linear_pattern", "Hole row")?.name ?? "Hole row";
              return { rows: { Short: { length: "60 mm", holes: 2 }, Blank: { [`${hole}.suppressed`]: "suppressed", [`${row}.suppressed`]: "suppressed" } } };
            },
          },
        ],
      },
      {
        title: "Show each version",
        hint: "In Configurations, click Long, Short and Blank in turn, then Default.",
        body: "Use configurations for versions of one design (lengths, hole counts, with or without a feature), each with its own part number. Do not use them for designs that share nothing, and keep the Default a real, buildable part. Check every row rebuilds after a change: a value that works for one length can fail for another.",
        kind: "read",
        done: () => false,
      },
    ],
  },
];
