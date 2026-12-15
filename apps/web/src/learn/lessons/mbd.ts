/**
 * Track "mbd" (learn/lessons/types.ts TRACKS): model-based definition. The
 * 3D model carries its own datums, sizes, fits, GD&T, finish and notes as
 * PMI (ai-core pmi.ts, analysis.ts), each checked by the server's kernel
 * against the model, and leaves as STEP AP242, a drawing made from the PMI
 * and an inspection report.
 *
 * Every lesson works on one part, a bearing bracket: a 100 × 60 mm plate
 * (`thickness`, 12 mm) that bolts down on its bottom face, carries a 608
 * bearing (22 mm outside diameter) in a centre bore, and butts its left end
 * against a stop on the frame. Lessons after the first start from it (setup).
 *
 * Checks read the document: PMI items in the Component's `pmi`
 * collection, and the faces they sit on by persistent name: an extrude's
 * caps are `face:<feature>.start` / `.end`, every other face starts with
 * `face:<feature>.` (gc-features regen.rs). The server's verdict on each
 * item (OK, Check, Broken) is not stored, so steps about it read the
 * 3D annotations panel on screen.
 */
import type { Document } from "../../doc/types";
import type { CoachTarget } from "../coach";
import { feats, mm, variableExpr } from "./checks";
import type { DemoCall, DemoContext, Lesson, LessonStep } from "./types";

// ---------------------------------------------------------------- reading the document

interface Frame {
  symbol: string;
  tolerance: number;
  diameter_zone?: boolean;
  material_modifier?: string;
  datums?: { letter: string; modifier?: string }[];
}
interface Pmi {
  type: string;
  dim?: string;
  refs?: string[];
  refs2?: string[];
  value?: number;
  tolerance?: { type: string; value?: number; upper?: number; lower?: number; fit?: string };
  frames?: Frame[];
  letter?: string;
  ra?: number;
  process?: string;
  text?: string;
  name?: string;
}
type Collections = Record<string, Record<string, unknown> | undefined>;

const collections = (d: Document): Collections =>
  ((Object.values(d.tabs).find((t) => t.kind.type === "part_studio")?.kind as { collections?: Collections } | undefined)?.collections ?? {}) as Collections;
const pmiEntries = (d: Document): [string, Pmi][] => Object.entries(collections(d).pmi ?? {}).filter(([, v]) => !!v) as [string, Pmi][];
const pmi = (d: Document): Pmi[] => pmiEntries(d).map(([, v]) => v);
const pmiViews = (d: Document) => Object.values(collections(d).pmi_views ?? {}).filter(Boolean) as { name?: string; items?: string[] }[];

const named = (d: Document, kind: string, name: string) => feats(d, kind).find((f) => f.name === name);
const idOf = (d: Document, kind: string, name: string) => named(d, kind, name)?.id;
/** Whether a face ref belongs to the feature: its caps and side faces are all named after it. */
const onFeature = (ref: string | undefined, id: string | undefined) => !!ref && !!id && ref.startsWith(`face:${id}.`);
const bottomRef = (d: Document) => `face:${idOf(d, "extrude", "Base") ?? "?"}.start`;
const topRef = (d: Document) => `face:${idOf(d, "extrude", "Base") ?? "?"}.end`;
const onBase = (d: Document, ref?: string) => onFeature(ref, idOf(d, "extrude", "Base"));
const onBore = (d: Document, ref?: string) => onFeature(ref, idOf(d, "extrude", "Bearing bore"));
const onHoles = (d: Document, ref?: string) => onFeature(ref, idOf(d, "hole", "Bolt holes"));
const onSide = (d: Document, ref?: string) => onBase(d, ref) && ref !== bottomRef(d) && ref !== topRef(d);

const datum = (d: Document, letter: string) => pmi(d).find((p) => p.type === "datum" && p.letter === letter);
const datumLetters = (d: Document) => pmi(d).filter((p) => p.type === "datum").map((p) => `${p.letter}`).sort().join(", ") || "none";
const frameOf = (p: Pmi, symbol: string) => (p.type === "gdt" ? (p.frames ?? []).find((f) => f.symbol === symbol) : undefined);
const gdts = (d: Document, symbol: string) => pmi(d).filter((p) => !!frameOf(p, symbol));
const letters = (f: Frame | undefined) => (f?.datums ?? []).map((x) => x.letter).join("|");
const dims = (d: Document, kind: string) => pmi(d).filter((p) => p.type === "dimension" && p.dim === kind);
const isPair = (p: Pmi, a: string, b: string) => {
  const r = [p.refs?.[0], p.refs2?.[0]];
  return (r[0] === a && r[1] === b) || (r[0] === b && r[1] === a);
};
const thicknessDim = (d: Document) => dims(d, "linear").find((p) => isPair(p, bottomRef(d), topRef(d)));
const boreDim = (d: Document) => dims(d, "diameter").find((p) => onBore(d, p.refs?.[0]));
const holeDim = (d: Document) => dims(d, "diameter").find((p) => onHoles(d, p.refs?.[0]));
const holePosition = (d: Document) => gdts(d, "position").find((p) => (p.refs ?? []).some((r) => onHoles(d, r)));

// ---------------------------------------------------------------- demo helpers

type FaceRow = { ref: string; center_mm?: [number, number, number] };
const facesIn = (r: unknown): FaceRow[] => ((r as { faces?: FaceRow[] } | undefined)?.faces ?? []);
const refsIn = (r: unknown) => facesIn(r).map((f) => f.ref);
/** The face furthest along (sx, sy) in plan: which of the four bolt holes. */
const holeAt = (r: unknown, sx: number, sy: number) =>
  [...facesIn(r)].sort((a, b) => sx * ((b.center_mm?.[0] ?? 0) - (a.center_mm?.[0] ?? 0)) + sy * ((b.center_mm?.[1] ?? 0) - (a.center_mm?.[1] ?? 0)))[0]?.ref ?? "face:missing";
/** The id of the first PMI item that matches, for edit_pmi (a learner's own items count). */
const pmiId = (c: DemoContext, pred: (p: Pmi, d: Document) => boolean) => pmiEntries(c.doc).find(([, p]) => pred(p, c.doc))?.[0] ?? "missing";

const featureId = (c: DemoContext, kind: string, name: string) => idOf(c.doc, kind, name) ?? name;
/** A planar face of an extrude, looking along `facing`. */
const planeOf = (name: string, facing: string): DemoCall => ({ tool: "find_faces", args: (c: DemoContext) => ({ feature: featureId(c, "extrude", name), facing, type: "plane", sort: "area", limit: 1 }) });
const BOTTOM = planeOf("Base", "-Z");
const TOP = planeOf("Base", "+Z");
const LEFT_END = planeOf("Base", "-X");
const cylinderOf = (kind: string, name: string, limit = 1): DemoCall => ({ tool: "find_faces", args: (c: DemoContext) => ({ feature: featureId(c, kind, name), type: "cylinder", limit }) });
const BORE = cylinderOf("extrude", "Bearing bore");
const HOLES = cylinderOf("hole", "Bolt holes", 4);
const add = (args: Record<string, unknown> | ((c: DemoContext) => Record<string, unknown>)): DemoCall => ({ tool: "add_pmi", args });

// ---------------------------------------------------------------- targets

const DOCK: CoachTarget = { selector: "[data-dock-button]", name: "3D annotations", side: "left" };
const PANEL: CoachTarget = { selector: '[data-dock-panel="pmi"]' };
/** One of the panel's Add buttons (Dimension, GD&T frame, Datum, Surface finish, Note), else the rail button that opens it. */
const ADD = (name: string): CoachTarget[] => [{ selector: ".ps-pmi-tools button", name, side: "left" }, DOCK];
const EDIT: CoachTarget[] = [{ selector: ".ps-pmi-list button", name: "Edit", side: "left" }, DOCK];
const PANEL_BUTTON = (name: string): CoachTarget[] => [{ selector: '[data-dock-panel="pmi"] button', name, side: "left" }, DOCK];
const VARIABLES: CoachTarget = { selector: "[data-dock-button]", name: "Variables", side: "left" };
const SKETCH_ON_TOP: CoachTarget[] = [
  { selector: ".tree li", name: "Top", side: "right" },
  { selector: "button", name: "Sketch on Top" },
];
const btn = (name: string): CoachTarget => ({ selector: "button", name });

/** What the panel says about the items on screen: each row starts with its badge. */
const ROW = (badge: "OK" | "Check" | "Broken"): CoachTarget => ({ selector: ".ps-pmi-item", name: new RegExp(`^${badge}`) });
const OPEN_PANEL: DemoCall = { command: "pmi.annotate" };
const AUTO_DIMENSION: CoachTarget = { selector: '[data-dock-panel="pmi"] button', name: "Auto-dimension" };
/** The panel loads lazily: wait (up to 20 s) for a control before pressing it. */
async function onScreen(t: CoachTarget): Promise<boolean> {
  const { findTarget } = await import("../coach");
  for (let i = 0; i < 80; i++) {
    if (findTarget(t)) return true;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error("The 3D annotations panel did not open.");
}
const panelOpen = (ui: { visible(t: CoachTarget): boolean }) => ui.visible(PANEL);
/** The panel has checked every item and none is broken or needs a look. */
const allOk = (ui: { visible(t: CoachTarget): boolean }) => panelOpen(ui) && ui.visible(ROW("OK")) && !ui.visible(ROW("Broken")) && !ui.visible(ROW("Check"));

// ---------------------------------------------------------------- the bearing bracket

const modelBase: LessonStep = {
  title: "Model the plate: 100 × 60 mm, thickness 12 mm",
  hint: "In Variables add thickness = 12 mm. Sketch a 100 × 60 mm rectangle centred on the origin on Top and extrude it by thickness; name it Base.",
  body: "Thickness is a variable because it is the size most likely to change: a design change later in the track depends on it. The plate is centred on the origin so the bore and the bolt pattern are symmetric about it.",
  target: [VARIABLES, ...SKETCH_ON_TOP],
  done: (d) => !!named(d, "extrude", "Base") && variableExpr(d, "thickness") !== undefined,
  diagnose: (d) => (variableExpr(d, "thickness") === undefined ? "Add the variable thickness = 12 mm first." : "Extrude the rectangle by thickness and name the feature Base."),
  demo: [
    { tool: "set_variable", args: { name: "thickness", value: "12 mm" } },
    { tool: "create_sketch", args: { plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 100, height: 60, fixed: true }] } },
    { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: "thickness", name: "Base" } },
  ],
};
const modelBore: LessonStep = {
  title: "Cut the bearing bore: 22 mm through",
  hint: "Sketch a 22 mm circle at the origin on Top and extrude it with Remove, Through all; name it Bearing bore.",
  body: "The bore takes a 608 bearing, 22 mm outside diameter: the reason this part exists. In MBD its size, form and location will all be stated on this one cylindrical face.",
  target: SKETCH_ON_TOP,
  done: (d) => !!named(d, "extrude", "Bearing bore"),
  diagnose: () => "No extrude named Bearing bore yet.",
  demo: [
    { tool: "create_sketch", args: { plane: "plane:top", name: "Bore sketch", entities: [{ type: "circle", id: "bore", center: [0, 0], diameter: 22 }] } },
    { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], end: "through_all", operation: "remove", name: "Bearing bore" } },
  ],
};
const modelHoles: LessonStep = {
  title: "Drill four M6 clearance holes",
  hint: "Sketch four points on the top face at x ±40, y ±20, then add a Hole: Clearance, M6, Through all. Name it Bolt holes.",
  body: "6.6 mm is the ISO 273 medium clearance hole for an M6 screw. The holes bolt the bracket to the frame; how far they may wander from their true positions is the subject of a later lesson.",
  target: btn("Hole"),
  needsKernel: true,
  done: (d) => !!named(d, "hole", "Bolt holes"),
  diagnose: () => "No hole feature named Bolt holes yet.",
  demo: [
    TOP,
    { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Bolt hole centres", entities: [40, -40].flatMap((x) => [20, -20].map((y) => ({ type: "point", id: `h${x > 0 ? "r" : "l"}${y > 0 ? "t" : "b"}`, at: [x, y] }))), constraints: [] } },
    { tool: "add_hole", args: { points: ["${1.points.0.ref}", "${1.points.1.ref}", "${1.points.2.ref}", "${1.points.3.ref}"], type: "clearance", size: "M6", end: "through_all", name: "Bolt holes" } },
  ],
};
const MODEL: LessonStep[] = [modelBase, modelBore, modelHoles];

const datumA: LessonStep = {
  title: "Datum A: the mounting face",
  hint: "Open 3D annotations (Shift+M), select the bottom face of the plate and press Datum. Keep the letter A.",
  body: "The bracket is bolted down on this face, so this is how it meets the world: the primary datum. Resting on it removes three degrees of freedom (one translation, two rotations), exactly as the part will sit on the frame and on the inspector's surface plate.",
  target: ADD("Datum"),
  done: (d) => datum(d, "A")?.refs?.[0] === bottomRef(d),
  diagnose: (d) => (datum(d, "A") ? "Datum A is not on the bottom face: edit it and pick the face the bracket bolts down on." : "No datum A yet."),
  demo: [BOTTOM, add({ type: "datum", letter: "A", refs: "${0.faces.0.ref}" })],
};
const datumB: LessonStep = {
  title: "Datum B: the bearing bore",
  hint: "Select the bore's cylindrical face and press Datum, letter B.",
  body: "A datum need not be a plane. On a hole the datum is its axis, here the bearing's axis, which the shaft and everything on it run about. Located on A, the axis removes two more freedoms: the part can no longer slide in X or Y.",
  target: ADD("Datum"),
  done: (d) => onBore(d, datum(d, "B")?.refs?.[0]),
  diagnose: (d) => (datum(d, "B") ? "Datum B is not on the bore: put it on the 22 mm cylinder." : "No datum B yet."),
  demo: [BORE, add({ type: "datum", letter: "B", refs: "${0.faces.0.ref}" })],
};
const datumC: LessonStep = {
  title: "Datum C: the end that meets the stop",
  hint: "Select the plate's left end face (the one facing -X) and press Datum, letter C.",
  body: "The bracket's left end butts against a stop on the frame, which sets which way round it sits. As tertiary datum it removes the last freedom, the rotation about B's axis. A face that only looks convenient, such as the long front side, would describe a part that is assembled differently from the real one.",
  target: ADD("Datum"),
  done: (d) => onSide(d, datum(d, "C")?.refs?.[0]),
  diagnose: (d) => (datum(d, "C") ? "Datum C should be on an end face of the plate (the left one, facing -X)." : "No datum C yet."),
  demo: [LEFT_END, add({ type: "datum", letter: "C", refs: "${0.faces.0.ref}" })],
};
const DATUMS: LessonStep[] = [datumA, datumB, datumC];
const qualifyB: LessonStep = {
  title: "Qualify B: perpendicular to A within ⌀0.02",
  hint: "Select the bore, press GD&T frame: Perpendicularity, Zone 0.02, tick Diameter zone, Datums A.",
  body: "Datum B is only useful if its axis stands square on A: a tilted bore tilts the shaft. A diameter zone is a cylinder 0.02 mm across, square to A, that the bore's axis must lie in. It is stated regardless of feature size, because a bearing runs on the bore's real axis, however big the bore came out.",
  target: ADD("GD&T frame"),
  done: (d) => gdts(d, "perpendicularity").some((p) => onBore(d, p.refs?.[0]) && letters(frameOf(p, "perpendicularity")) === "A"),
  diagnose: (d) => (gdts(d, "perpendicularity").some((p) => onBore(d, p.refs?.[0])) ? "Refer the bore's perpendicularity to datum A only." : "No perpendicularity on the bore yet."),
  demo: [BORE, add({ type: "gdt", symbol: "perpendicularity", tolerance: 0.02, diameter_zone: true, datums: "A", refs: "${0.faces.0.ref}" })],
};

const boreFit: LessonStep = {
  title: "Size the bore: 22 H7",
  hint: "Select the bore, press Dimension, Kind Diameter, and type H7 in Tolerance.",
  body: "H7 on 22 mm is +0.021 / 0 (ISO 286): the hole is never smaller than 22.000 and at most 22.021. Against a 608 whose outside diameter is 22.000 to 21.991, that is a close clearance fit, 0 to 0.030 mm: SKF gives H7 for an outer ring that does not turn, so it can be pushed in by hand and still sits true.",
  target: ADD("Dimension"),
  done: (d) => boreDim(d)?.tolerance?.type === "fit" && /H7/i.test(boreDim(d)?.tolerance?.fit ?? ""),
  diagnose: (d) => (boreDim(d) ? `The bore's tolerance is ${boreDim(d)?.tolerance?.type ?? "none"}: type H7.` : "No diameter dimension on the bore yet."),
  demo: [BORE, add({ type: "dimension", dim: "diameter", refs: "${0.faces.0.ref}", tolerance: "H7" })],
};
const holeSize: LessonStep = {
  title: "Size the bolt holes: 6.6 H13",
  hint: "Select one bolt hole, press Dimension, Kind Diameter, Tolerance H13.",
  body: "ISO 273 gives clearance holes the wide H13 class: 6.6 mm may come out anywhere up to 6.82. A loose size is right for a hole a bolt only passes through, and a drill holds it without any special care.",
  target: ADD("Dimension"),
  needsKernel: true,
  done: (d) => /H13/i.test(holeDim(d)?.tolerance?.fit ?? ""),
  diagnose: (d) => (holeDim(d) ? "Give the bolt-hole diameter the tolerance H13." : "No diameter dimension on a bolt hole yet."),
  demo: [HOLES, add({ type: "dimension", dim: "diameter", refs: "${0.faces.0.ref}", tolerance: "H13" })],
};
const POSITION_ARGS = (r: unknown) => ({ type: "gdt", symbol: "position", tolerance: 0.6, diameter_zone: true, material_modifier: "mmc", datums: "A|B|C", refs: refsIn(r) });
const holesPosition: LessonStep = {
  title: "Position the four holes: ⌀0.6 at MMC to A|B|C",
  hint: "Select all four bolt holes, press GD&T frame: Position, Zone 0.6, tick Diameter zone, Material condition MMC, Datums A|B|C.",
  body: "For bolts that pass through clearance holes in both parts (a floating fastener) each part may use T = H − F: 6.6 − 6.0 = 0.6 mm. Any less is paying for accuracy the assembly does not need; any more and a bolt may not go in.",
  target: ADD("GD&T frame"),
  done: (d) => {
    const f = holePosition(d) && frameOf(holePosition(d)!, "position");
    return !!f && f.diameter_zone === true && f.material_modifier === "mmc" && letters(f) === "A|B|C";
  },
  diagnose: (d) => (holePosition(d) ? "The position frame needs a diameter zone, MMC and datums A|B|C." : "No position frame on the bolt holes yet."),
  demo: [HOLES, { tool: "add_pmi", args: (c: DemoContext) => POSITION_ARGS(c.results[0]) }],
};

// ---------------------------------------------------------------- shared read steps

const reviewInPanel = (title: string, body: string): LessonStep => ({
  title,
  hint: "Open 3D annotations from the right-hand rail (Shift+M) and read the list: each item has a badge, OK, Check or Broken.",
  body,
  target: [PANEL, DOCK],
  done: (_d, ui) => allOk(ui),
  diagnose: (_d, ui) => (!panelOpen(ui) ? "Open the 3D annotations panel." : ui.visible(ROW("Broken")) ? "An item is Broken: its face no longer exists. Edit it and pick the face again." : ui.visible(ROW("Check")) ? "An item says Check: read its warning under it." : null),
  demo: [OPEN_PANEL],
});

// ---------------------------------------------------------------- the lessons

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "mbd-datum-frame",
    title: "A datum reference frame from function",
    summary: "Choose datums the way the part is assembled: a mounting face, a bearing bore and an end stop, each qualified with its own tolerance.",
    minutes: 14,
    track: "mbd",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["drw-pmi"],
    tools: ["extrude", "hole"],
    steps: [
      {
        title: "The brief: a bearing bracket",
        hint: "Read how the part is used, then start.",
        body: "A machined aluminium bracket bolts down on a frame with four M6 screws, carries a 608 bearing (22 mm outside diameter) in a centre bore, and its left end butts against a stop on the frame. Everything you put on the model in this track follows from those three facts: what it sits on, what it locates, and what stops it turning.",
        kind: "read",
        done: () => false,
      },
      ...MODEL,
      datumA,
      {
        title: "Qualify A: flatness 0.02",
        hint: "Select the bottom face, press GD&T frame, Characteristic Flatness, Zone 0.02, no datums.",
        body: "A datum feature is only as good as its form: a rocking face gives a different frame each time the part is set down. Flatness is a form tolerance, so it names no datum. 0.02 mm is a fly-cut or face-milled face, not a ground one.",
        target: ADD("GD&T frame"),
        needsKernel: true,
        done: (d) => gdts(d, "flatness").some((p) => p.refs?.[0] === bottomRef(d)),
        diagnose: (d) => (gdts(d, "flatness").length ? "The flatness is not on the bottom face." : "No flatness frame yet."),
        demo: [BOTTOM, add({ type: "gdt", symbol: "flatness", tolerance: 0.02, refs: "${0.faces.0.ref}" })],
      },
      datumB,
      qualifyB,
      datumC,
      {
        title: "Qualify C: perpendicular to A within 0.05",
        hint: "Select the left end face, press GD&T frame: Perpendicularity, Zone 0.05, Datums A.",
        body: "C only has to stop the part turning about B, so it can be looser than B. It is referred to A alone: B is an axis on the part's centre, and the end face's rotation about that axis is exactly what C sets, so no earlier datum controls it.",
        target: ADD("GD&T frame"),
        done: (d) => gdts(d, "perpendicularity").some((p) => p.refs?.[0] === datum(d, "C")?.refs?.[0]),
        diagnose: (d) => (datum(d, "C") ? "Put a perpendicularity frame on the same face as datum C." : "Add datum C first."),
        demo: [LEFT_END, add({ type: "gdt", symbol: "perpendicularity", tolerance: 0.05, datums: "A", refs: "${0.faces.0.ref}" })],
      },
      {
        title: "Why A, then B, then C",
        hint: "Count the freedoms on the model: A three, B two, C one.",
        body: "Order is precedence: the part is set down on A first, then centred on B, then turned against C. The same three features in another order give a different frame and accept different parts. Function picks the order: whatever the part relies on most in its assembly comes first.",
        kind: "read",
        done: () => false,
      },
      reviewInPanel("Check the frame on the model", "Every item is measured on the model: a datum on a face that no longer exists, or a frame that names an undefined datum, shows here before anyone else sees it. Six items, all OK: the frame is ready for tolerances to refer to."),
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "mbd-fits",
    title: "Size features with fits and tolerances",
    summary: "Tolerance only the sizes that matter: an H7 bearing seat, H13 clearance holes, a controlled thickness, a reference size and a general tolerance for the rest.",
    minutes: 12,
    track: "mbd",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-datum-frame"],
    tools: ["extrude", "hole"],
    setup: MODEL,
    steps: [
      {
        title: "Which sizes matter",
        hint: "Look at the bracket: a bore that takes a bearing, four holes that take bolts, a plate that is clamped.",
        body: "Each size gets the loosest tolerance that still lets the part work. The bore meets a bearing, so it gets a fit. The bolt holes only let bolts through. The thickness sets where the bearing sits, so it is controlled. The outline is cosmetic: a general tolerance covers it.",
        kind: "read",
        done: () => false,
      },
      { ...boreFit, needsKernel: true },
      {
        title: "Read what H7 means",
        hint: "Find the bore's dimension in the 3D annotations list: it reads ⌀22 H7.",
        body: "A fit is a letter and a number: the letter puts the zone (H starts at zero for a hole), the number is the grade, its width. A shaft for this bore would be g6 for a sliding fit or p6 to press it in. The guide on fits has the table; the bearing maker's catalogue decides for bearings.",
        target: [PANEL, DOCK],
        done: (_d, ui) => panelOpen(ui) && ui.visible({ selector: ".ps-pmi-item", name: /H7/ }),
        demo: [OPEN_PANEL],
      },
      holeSize,
      {
        title: "Control the thickness: 12 ±0.1",
        hint: "Select the bottom face, then Shift-click the top face, press Dimension (Kind Linear) and type ±0.1 in Tolerance.",
        body: "The thickness sets how high the bearing sits above the frame, so it is stated with its own tolerance. ±0.1 is easy for a mill; ask for ±0.01 and the part needs grinding. A linear dimension between two parallel faces measures the gap between them, as a micrometer would.",
        target: ADD("Dimension"),
        done: (d) => thicknessDim(d)?.tolerance?.type === "symmetric",
        diagnose: (d) => (thicknessDim(d) ? "Give the thickness a ±0.1 tolerance." : "No linear dimension between the bottom and top faces yet."),
        demo: [BOTTOM, TOP, add({ type: "dimension", dim: "linear", refs: "${0.faces.0.ref}", refs2: "${1.faces.0.ref}", tolerance: "±0.1" })],
      },
      {
        title: "The length as a reference: (100)",
        hint: "Select both end faces, press Dimension (Linear) and type reference in Tolerance.",
        body: "A reference dimension is information, not a requirement: it prints in brackets and nobody inspects it. Use it for sizes a reader wants (the stock length) that are already controlled elsewhere, never to make a model look fully dimensioned.",
        target: ADD("Dimension"),
        done: (d) => dims(d, "linear").some((p) => p.tolerance?.type === "reference"),
        demo: [LEFT_END, planeOf("Base", "+X"), add({ type: "dimension", dim: "linear", refs: "${0.faces.0.ref}", refs2: "${1.faces.0.ref}", tolerance: "reference" })],
      },
      {
        title: "The width with no tolerance of its own",
        hint: "Select the front and back faces, press Dimension (Linear) and leave Tolerance empty.",
        body: "A size printed without a tolerance is not untoleranced: the general tolerance in the notes applies to it. That keeps the model readable, and puts the cost only where the function is.",
        target: ADD("Dimension"),
        done: (d) => dims(d, "linear").some((p) => !p.tolerance && onSide(d, p.refs?.[0]) && onSide(d, p.refs2?.[0])),
        demo: [planeOf("Base", "-Y"), planeOf("Base", "+Y"), add({ type: "dimension", dim: "linear", refs: "${0.faces.0.ref}", refs2: "${1.faces.0.ref}" })],
      },
      {
        title: "State the general tolerance",
        hint: "Press Note, and type: UNLESS OTHERWISE SPECIFIED: ISO 2768-m.",
        body: "ISO 2768-m gives ±0.3 mm on sizes from 30 to 120 mm and ±0.2 from 6 to 30. Without such a note, the width above means nothing contractually. ISO 2768-1 was replaced by ISO 2768:2026 this November, so agree the edition with the supplier; ASME users write their own default in a note.",
        target: ADD("Note"),
        done: (d) => pmi(d).some((p) => p.type === "note" && /2768/.test(p.text ?? "")),
        demo: [add({ type: "note", text: "UNLESS OTHERWISE SPECIFIED: ISO 2768-m" })],
      },
      reviewInPanel("Check the sizes against the model", "Each dimension shows the size the model measures: 22, 6.6, 12, 100, 60. A nominal typed by hand that the model does not meet would show Check here. None does, so the sizes say what the model is."),
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "mbd-finish-notes",
    title: "Surface finish and notes",
    summary: "Ra on the faces that need it, general and local notes for material, finish, edges and masking, and a view that shows them.",
    minutes: 10,
    track: "mbd",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-datum-frame"],
    tools: ["extrude"],
    setup: [...MODEL, ...DATUMS],
    steps: [
      {
        title: "What a dimension can't say",
        hint: "Read, then add finish and notes.",
        body: "Sizes and GD&T say where surfaces are. How smooth they are, what the part is made of, how it is finished and how its edges are left are said by surface texture symbols and notes. On a drawing they sit in the corner; in MBD they sit on the model, local ones on their faces.",
        kind: "read",
        done: () => false,
      },
      {
        title: "The bearing seat: Ra 0.8, machining required",
        hint: "Select the bore, press Surface finish, Ra 0.8 µm.",
        body: "The outer ring must sit on metal, not on peaks that wear away and loosen the fit. SKF asks Ra 1.6 for an IT7 seat and 0.8 for IT6; 0.8 keeps the roughness well inside the H7 band of 0.021. Material removal is required: the face must be bored or reamed.",
        target: ADD("Surface finish"),
        needsKernel: true,
        done: (d) => pmi(d).some((p) => p.type === "surface_finish" && onBore(d, p.refs?.[0]) && (p.ra ?? 9) <= 0.8),
        demo: [BORE, add({ type: "surface_finish", ra: 0.8, process: "required", refs: "${0.faces.0.ref}" })],
      },
      {
        title: "The mounting face: Ra 1.6",
        hint: "Select the bottom face (datum A), press Surface finish, Ra 1.6 µm.",
        body: "Ra 1.6 is a good face-milled finish: smooth enough to seat flat on the frame and to measure from as a datum, without grinding. Faces that touch nothing can stay at the shop's standard 3.2.",
        target: ADD("Surface finish"),
        done: (d) => pmi(d).some((p) => p.type === "surface_finish" && p.refs?.[0] === bottomRef(d)),
        demo: [BOTTOM, add({ type: "surface_finish", ra: 1.6, process: "required", refs: "${0.faces.0.ref}" })],
      },
      {
        title: "A general finish note",
        hint: "Press Note with nothing selected and type: ALL OVER Ra 3.2 UNLESS STATED.",
        body: "One note covers every face without its own symbol. Write the default once, and give a symbol only to the faces that differ from it.",
        target: ADD("Note"),
        done: (d) => pmi(d).some((p) => p.type === "note" && /3\.2/.test(p.text ?? "")),
        demo: [add({ type: "note", text: "ALL OVER Ra 3.2 UNLESS STATED" })],
      },
      {
        title: "Material and treatment",
        hint: "Add a note: MATERIAL EN AW-6061-T6. CLEAR ANODISE 10 µm.",
        body: "Name the alloy and temper exactly (6061-T6, not aluminium), and the finish with its thickness. Anodising grows the part: 10 µm of film is about 5 µm on each surface, which matters on an H7 bore.",
        target: ADD("Note"),
        done: (d) => pmi(d).some((p) => p.type === "note" && /6061/.test(p.text ?? "")),
        demo: [add({ type: "note", text: "MATERIAL EN AW-6061-T6. CLEAR ANODISE 10 µm." })],
      },
      {
        title: "Mask the bore: a note on its face",
        hint: "Select the bore, press Note and type: MASK BEFORE ANODISING.",
        body: "That is why the bore gets its own note: masked, it keeps its H7 size and bare metal for the bearing. A note attached to a face moves with it and is found by anyone who picks that face.",
        target: ADD("Note"),
        done: (d) => pmi(d).some((p) => p.type === "note" && onBore(d, p.refs?.[0])),
        demo: [BORE, add({ type: "note", text: "MASK BEFORE ANODISING", refs: "${0.faces.0.ref}" })],
      },
      {
        title: "Edges",
        hint: "Add a note: BREAK SHARP EDGES 0.2-0.5.",
        body: "Without it, a part may arrive with burrs that cut hands and stop it seating. Give a range: 0.2 to 0.5 mm is a quick deburr; a fixed size would have to be machined and inspected.",
        target: ADD("Note"),
        done: (d) => pmi(d).some((p) => p.type === "note" && /EDGE/i.test(p.text ?? "")),
        demo: [add({ type: "note", text: "BREAK SHARP EDGES 0.2-0.5" })],
      },
      {
        title: "A view for the finishing shop",
        hint: "In 3D annotations, press Capture view: it saves the camera and the annotations shown.",
        body: "The anodiser needs the notes and the masked bore, not the GD&T. A saved view with just those items is the MBD answer to a separate finishing drawing.",
        target: PANEL_BUTTON("Capture view"),
        done: (d) => pmiViews(d).length > 0,
        demo: [
          {
            tool: "capture_pmi_view",
            args: (c: DemoContext) => ({ name: "Finish and notes", direction: "top", items: pmiEntries(c.doc).filter(([, p]) => p.type === "note" || p.type === "surface_finish").map(([id]) => id) }),
          },
        ],
      },
      {
        title: "Where finish and notes go in STEP",
        hint: "Remember: in the STEP AP242 export, finish and notes are listed as skipped.",
        body: "Thrivima's AP242 export writes dimensions, GD&T and datums semantically, and hole callouts as notes. Surface finish and free notes have no semantic form in it: the panel's export says so, and the Assistant's export writes them to a .pmi.json side-car. Tell the supplier, or put them on a drawing too.",
        kind: "read",
        done: () => false,
      },
      reviewInPanel("Check them on the model", "A finish or note on a face is checked like any other item: if the bore were redesigned away, its mask note would show Broken, not silently vanish."),
    ],
  },
  // ---------------------------------------------------------------- 4
  {
    id: "mbd-position-mmc",
    title: "Position a bolt pattern at MMC",
    summary: "Basic dimensions, a position tolerance worked out from the fasteners, bonus tolerance, a datum at MMB and a two-row frame for the pattern.",
    minutes: 14,
    track: "mbd",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-datum-frame", "mbd-fits"],
    tools: ["hole"],
    setup: [...MODEL, ...DATUMS, holeSize],
    steps: [
      {
        title: "Where the holes are: basic dimensions",
        hint: "Select the two top bolt holes, press Dimension (Linear) and type basic in Tolerance.",
        body: "A basic dimension is exact: it prints in a box and has no tolerance, because the position frame carries it. 80 mm between hole axes is the theoretically exact distance the tolerance zones are placed at.",
        target: ADD("Dimension"),
        needsKernel: true,
        done: (d) => dims(d, "linear").filter((p) => p.tolerance?.type === "basic" && onHoles(d, p.refs?.[0])).length >= 1,
        demo: [HOLES, add((c) => ({ type: "dimension", dim: "linear", refs: holeAt(c.results[0], -1, 1), refs2: holeAt(c.results[0], 1, 1), tolerance: "basic" }))],
      },
      {
        title: "And 40 mm the other way",
        hint: "Select the two right-hand holes and add a second basic dimension.",
        body: "With 80 and 40 basic, and the pattern centred on datum B by its symmetry, every hole has an exact true position. Datum C says which way 80 runs.",
        target: ADD("Dimension"),
        done: (d) => dims(d, "linear").filter((p) => p.tolerance?.type === "basic" && onHoles(d, p.refs?.[0])).length >= 2,
        demo: [HOLES, add((c) => ({ type: "dimension", dim: "linear", refs: holeAt(c.results[0], 1, 1), refs2: holeAt(c.results[0], 1, -1), tolerance: "basic" }))],
      },
      {
        title: "Work out the tolerance from the bolts",
        hint: "Floating fastener: T = H − F = 6.6 − 6.0 = 0.6 mm.",
        body: "An M6 bolt is at most 6.0 mm. The hole is at least 6.6. If the hole's axis is within ⌀0.6 of true position, a perfect bolt at true position still passes. Both parts have clearance holes, so each may take the full 0.6: that is the floating-fastener formula from ASME Y14.5's appendix.",
        kind: "read",
        done: () => false,
      },
      holesPosition,
      {
        title: "Bonus tolerance: what MMC buys",
        hint: "Work it through: hole at 6.6 gives ⌀0.6; hole at 6.82 gives ⌀0.6 + 0.22 = ⌀0.82.",
        body: "At MMC (the smallest hole, 6.6) the zone is ⌀0.6. Every bit the hole is made bigger adds the same to the zone, because a bigger hole leaves the bolt more room. At 6.82, the H13 limit, the zone is ⌀0.82. The machinist gets that tolerance free, and an inspector can check the whole pattern at once with a gauge of four ⌀6.0 pins.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Datum B at MMB",
        hint: "Edit the position frame and change Datums to A|B(M)|C.",
        body: "Referenced at maximum material boundary, datum B is simulated by a ⌀22.000 gauge pin. A bore made at 22.021 can shift on that pin by up to 0.021, and the pattern may shift with it: datum shift. It suits a gauge, and the assembly, where the bracket's bore centres on a spigot with the same clearance.",
        target: EDIT,
        done: (d) => frameOf(holePosition(d) ?? { type: "" }, "position")?.datums?.[1]?.modifier === "mmc",
        diagnose: (d) => (holePosition(d) ? "Datums should read A|B(M)|C." : "Position the bolt holes first."),
        demo: [{ tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p, d) => !!frameOf(p, "position") && (p.refs ?? []).some((r) => onHoles(d, r))), datums: "A|B(M)|C" }) }],
      },
      {
        title: "A second row: the holes to each other",
        hint: "The panel edits one row. Ask the Assistant: add a second row to the bolt-hole position, ⌀0.2 at MMC to datum A only.",
        body: "The top row places the pattern on the part (⌀0.6 to A|B|C). The lower row only to A holds the holes to each other and square to A, ⌀0.2, while the pattern as a whole may still move within the top row's zones. Because A only orients holes that stand square on it, the stacked rows here read the same as an ASME composite frame.",
        target: [{ selector: "[data-dock-button]", name: "Assistant", side: "left" }, DOCK],
        done: (d) => (holePosition(d)?.frames?.length ?? 0) >= 2,
        demo: [
          {
            tool: "edit_pmi",
            args: (c: DemoContext) => ({
              id: pmiId(c, (p, d) => !!frameOf(p, "position") && (p.refs ?? []).some((r) => onHoles(d, r))),
              frames: [
                { symbol: "position", tolerance: 0.6, diameter_zone: true, material_modifier: "mmc", datums: "A|B(M)|C" },
                { symbol: "position", tolerance: 0.2, diameter_zone: true, material_modifier: "mmc", datums: "A" },
              ],
            }),
          },
        ],
      },
      reviewInPanel("Check the pattern", "The position frame names A, B and C, and each is defined on the model, so it reads OK. Delete datum C and the frame would say Check: a tolerance measured from a datum nobody defined is a common error on drawings that the model catches."),
    ],
  },
  // ---------------------------------------------------------------- 5
  {
    id: "mbd-profile-orientation",
    title: "Profile, orientation and form",
    summary: "Parallelism refined by flatness, cylindricity on a bearing seat, profile of a surface to locate the outline, and a saved annotation view.",
    minutes: 12,
    track: "mbd",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-datum-frame"],
    tools: ["extrude"],
    setup: [...MODEL, ...DATUMS],
    steps: [
      {
        title: "Orientation, form and profile",
        hint: "Read, then put each control on the model.",
        body: "Orientation tolerances (parallelism, perpendicularity, angularity) hold a feature's angle to datums, not its location. Form tolerances (flatness, cylindricity) hold its shape and name no datum. Profile holds shape, angle and, with datums, location all at once: the most versatile control in GD&T.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Top face parallel to A within 0.05",
        hint: "Select the top face, press GD&T frame: Parallelism, Zone 0.05, Datums A.",
        body: "The top face carries a cover, so it must not tilt. Two planes 0.05 apart, parallel to A, contain it. Parallelism does not fix the thickness: that is the size tolerance's job, and the parallelism zone floats within it.",
        target: ADD("GD&T frame"),
        needsKernel: true,
        done: (d) => gdts(d, "parallelism").some((p) => p.refs?.[0] === topRef(d) && letters(frameOf(p, "parallelism")) === "A"),
        diagnose: (d) => (gdts(d, "parallelism").length ? "The parallelism should be on the top face, to datum A." : "No parallelism frame yet."),
        demo: [TOP, add({ type: "gdt", symbol: "parallelism", tolerance: 0.05, datums: "A", refs: "${0.faces.0.ref}" })],
      },
      {
        title: "Refine it: flatness 0.02",
        hint: "Select the top face again and add a GD&T frame: Flatness, Zone 0.02.",
        body: "Parallelism already limits flatness to 0.05; a flatness of 0.02 tightens only the form, where the cover seals. A refinement must be smaller than the control it refines: form within orientation within location. A flatness of 0.1 here would say nothing.",
        target: ADD("GD&T frame"),
        done: (d) => gdts(d, "flatness").some((p) => p.refs?.[0] === topRef(d) && (frameOf(p, "flatness")?.tolerance ?? 1) < 0.05),
        diagnose: (d) => (gdts(d, "flatness").some((p) => p.refs?.[0] === topRef(d)) ? "The flatness must be smaller than the 0.05 parallelism to refine it." : "No flatness on the top face yet."),
        demo: [TOP, add({ type: "gdt", symbol: "flatness", tolerance: 0.02, refs: "${0.faces.0.ref}" })],
      },
      {
        title: "Cylindricity on the bearing seat: 0.008",
        hint: "Select the bore, press GD&T frame: Cylindricity, Zone 0.008.",
        body: "A bearing's thin outer ring takes the shape of its seat, so an oval or tapered bore makes a noisy bearing. Keep the seat's form well inside its size tolerance: 0.008 mm is about a third of H7's 0.021, so a bore at any size in the band is also round and straight enough.",
        target: ADD("GD&T frame"),
        done: (d) => gdts(d, "cylindricity").some((p) => onBore(d, p.refs?.[0])),
        demo: [BORE, add({ type: "gdt", symbol: "cylindricity", tolerance: 0.008, refs: "${0.faces.0.ref}" })],
      },
      {
        title: "Profile the outline to A|B|C",
        hint: "Select the right end face and the front and back faces, press GD&T frame: Profile surface, Zone 0.4, Datums A|B|C.",
        body: "Instead of ±0.3 on 100 and 60, one profile frame says each outside face lies within a 0.4 mm band (±0.2) about its exact place, measured from the datums. It is how MBD tolerances outlines: from the frame the part is inspected in, not from whichever face a size happens to start on.",
        target: ADD("GD&T frame"),
        done: (d) => gdts(d, "profile_surface").some((p) => (p.refs ?? []).filter((r) => onSide(d, r)).length >= 3 && letters(frameOf(p, "profile_surface")) === "A|B|C"),
        diagnose: (d) => (gdts(d, "profile_surface").length ? "Profile three outside faces (right end, front, back) to A|B|C." : "No profile frame yet."),
        demo: [
          planeOf("Base", "+X"),
          planeOf("Base", "-Y"),
          planeOf("Base", "+Y"),
          add({ type: "gdt", symbol: "profile_surface", tolerance: 0.4, datums: "A|B|C", refs: ["${0.faces.0.ref}", "${1.faces.0.ref}", "${2.faces.0.ref}"] }),
        ],
      },
      {
        title: "A form control can't name a datum",
        hint: "Try it: edit the flatness and type A in Datums. The panel refuses it.",
        body: "Form is the feature compared with a perfect copy of itself, so there is nothing to measure it from; Thrivima says so before saving. The reverse mistake, parallelism with no datum, is refused too: an orientation needs something to be oriented to.",
        kind: "read",
        target: EDIT,
        done: () => false,
        demo: [OPEN_PANEL],
      },
      {
        title: "Save an annotation view",
        hint: "Turn the model to look at the top, then press Capture view in the 3D annotations panel.",
        body: "A saved view shows a reader only the annotations that belong together, from the right direction: here the form and orientation controls, from above. MBD replaces a drawing's sheets with views like this, and they travel with the model.",
        target: PANEL_BUTTON("Capture view"),
        done: (d) => pmiViews(d).length > 0,
        demo: [
          {
            tool: "capture_pmi_view",
            args: (c: DemoContext) => ({
              name: "Form and orientation",
              direction: "iso",
              items: pmiEntries(c.doc).filter(([, p]) => ["parallelism", "flatness", "cylindricity", "profile_surface"].some((s) => frameOf(p, s)) || p.type === "datum").map(([id]) => id),
            }),
          },
        ],
      },
      reviewInPanel("Check them all", "Each frame is checked against the model: a cylindricity on a flat face, or a profile on a face that is gone, would show here. With the views saved, a reader can step through the model as through a drawing's sheets."),
    ],
  },
  // ---------------------------------------------------------------- 6
  {
    id: "mbd-auto-review",
    title: "Auto-dimension, then review it",
    summary: "Let Auto-dimension propose a scheme, then correct what it cannot know: the functional datums, a self-referencing position, the fit and the tolerances.",
    minutes: 14,
    track: "mbd",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-datum-frame", "mbd-position-mmc"],
    tools: ["hole"],
    setup: MODEL,
    steps: [
      {
        title: "Ask for a proposal",
        hint: "Open 3D annotations and press Auto-dimension.",
        body: "Auto-dimension reads the geometry: the biggest flat faces, the holes grouped by size. It is quick, and it is a draft: it knows the part's shape but not its job.",
        target: PANEL_BUTTON("Auto-dimension"),
        needsKernel: true,
        done: (_d, ui) => ui.visible({ selector: 'section[aria-label="Proposed annotations"]' }),
        demo: [OPEN_PANEL, { run: () => onScreen(AUTO_DIMENSION) }, { click: AUTO_DIMENSION }],
      },
      {
        title: "Add them all",
        hint: "Leave every proposal ticked and press Add selected.",
        body: "Taking them all and correcting is faster than building from nothing, as long as every item is then read. The list underneath now holds datums, a flatness, a perpendicularity, three overall sizes, two hole sizes and two positions.",
        target: { selector: "button", name: "Add selected" },
        done: (d) => pmi(d).length >= 8,
        demo: [{ click: { selector: "button", name: "Add selected" } }],
      },
      {
        title: "What it guessed",
        hint: "Read each row: which face is A, B and C?",
        body: "Datums went on the largest faces: A on a big flat face, B on a long side, C on an end. But this bracket is located by its bore, and its long side touches nothing. The 22 mm bore got +0.1/0 and a position to A|B|C like any hole. None of that is wrong geometry; all of it is the wrong function.",
        kind: "read",
        done: () => false,
      },
      {
        title: "A on the mounting face",
        hint: "Edit datum A and its flatness so both sit on the bottom face; tighten the flatness to 0.02.",
        body: "Top and bottom are the same size, so the proposal could have picked either. The bracket bolts down on the bottom, so that is A, and its flatness goes with it.",
        target: EDIT,
        done: (d) => datum(d, "A")?.refs?.[0] === bottomRef(d) && gdts(d, "flatness").some((p) => p.refs?.[0] === bottomRef(d) && (frameOf(p, "flatness")?.tolerance ?? 1) <= 0.02),
        diagnose: (d) => (datum(d, "A")?.refs?.[0] !== bottomRef(d) ? "Datum A is not on the bottom face yet." : "Move the flatness to the bottom face and make it 0.02."),
        demo: [
          BOTTOM,
          { tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p) => p.type === "datum" && p.letter === "A"), refs: "${0.faces.0.ref}" }) },
          { tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p) => !!frameOf(p, "flatness")), refs: "${0.faces.0.ref}", tolerance: 0.02 }) },
        ],
      },
      {
        title: "B on the bore",
        hint: "Edit datum B: select the bore and press Use the selection, then Save. Edit B's perpendicularity the same way: Diameter zone, 0.02.",
        body: "The bore locates the bearing, so it is B. Its perpendicularity frame moves with it, now a diameter zone around the axis.",
        target: EDIT,
        done: (d) => onBore(d, datum(d, "B")?.refs?.[0]) && gdts(d, "perpendicularity").some((p) => onBore(d, p.refs?.[0])),
        diagnose: (d) => (!onBore(d, datum(d, "B")?.refs?.[0]) ? "Datum B is not on the bore yet." : "Move the perpendicularity that qualified B onto the bore."),
        demo: [
          BORE,
          { tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p) => p.type === "datum" && p.letter === "B"), refs: "${0.faces.0.ref}" }) },
          { tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p) => !!frameOf(p, "perpendicularity")), refs: "${0.faces.0.ref}", tolerance: 0.02, diameter_zone: true }) },
        ],
      },
      {
        title: "C on the left end",
        hint: "Edit datum C so it sits on the left end face (facing -X), the one against the stop.",
        body: "The proposal took an end face, but maybe the wrong one: whichever end meets the stop is C. Getting it backwards mirrors every measurement along the part.",
        target: EDIT,
        done: (d) => onSide(d, datum(d, "C")?.refs?.[0]),
        demo: [LEFT_END, { tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p) => p.type === "datum" && p.letter === "C"), refs: "${0.faces.0.ref}" }) }],
      },
      {
        title: "Delete the bore's position to itself",
        hint: "Find the position frame on the 22 mm bore and press Delete.",
        body: "The bore is now datum B, and the proposal positions it to A|B|C: a feature located from itself. It means nothing and an inspector cannot measure it. The bore's location is set by being B; its squareness by the perpendicularity.",
        target: [{ selector: ".ps-pmi-list button", name: "Delete", side: "left" }, DOCK],
        done: (d) => !gdts(d, "position").some((p) => (p.refs ?? []).some((r) => onBore(d, r))),
        // The panel's Delete writes the entry away as one op (delete_pmi needs the user's confirmation).
        demo: [{ op: (c: DemoContext) => ({ op: "set_entry", tab: c.tab, collection: "pmi", id: pmiId(c, (p, d) => !!frameOf(p, "position") && (p.refs ?? []).some((r) => onBore(d, r))), value: null }) }],
      },
      {
        title: "The bore gets its fit",
        hint: "Edit the 22 mm diameter and type H7 in Tolerance.",
        body: "+0.1/0 is a drilled-hole tolerance; a bearing in it would wobble. Only the designer knows that this hole takes a bearing.",
        target: EDIT,
        done: (d) => boreDim(d)?.tolerance?.type === "fit",
        demo: [{ tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p, d) => p.dim === "diameter" && onBore(d, p.refs?.[0])), tolerance: "H7", text: null }) }],
      },
      {
        title: "The bolt holes: a tolerance from the bolts",
        hint: "Edit the bolt holes' position and make the zone 0.6.",
        body: "⌀0.1 is a guess. T = H − F gives 0.6 for M6 bolts in 6.6 holes: six times cheaper to make, and every bolt still goes in.",
        target: EDIT,
        done: (d) => (frameOf(holePosition(d) ?? { type: "" }, "position")?.tolerance ?? 0) >= 0.6,
        demo: [{ tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p, d) => !!frameOf(p, "position") && (p.refs ?? []).some((r) => onHoles(d, r))), tolerance: 0.6 }) }],
      },
      {
        title: "Leave the outline to the general tolerance",
        hint: "Edit the 100 mm and 60 mm sizes and clear their Tolerance; keep ±0.1 on the 12 mm thickness.",
        body: "±0.1 on every overall size is a blanket tolerance with no reason behind it. The thickness sets the bearing's height, so it keeps one; the length and width meet nothing and fall to the general tolerance.",
        target: EDIT,
        done: (d) => dims(d, "linear").filter((p) => p.tolerance?.type === "symmetric").length <= 1,
        diagnose: (d) => `${dims(d, "linear").filter((p) => p.tolerance?.type === "symmetric").length} overall sizes still have ±0.1.`,
        demo: pmiClearOutline(),
      },
      reviewInPanel("Review it again", "Every row is OK, and now every row has a reason. Auto-dimension saved typing; the review is where the engineering is. Make it a habit to read each proposal against the part's function before you accept the scheme."),
    ],
  },
  // ---------------------------------------------------------------- 7
  {
    id: "mbd-design-change",
    title: "Keep the PMI true through a design change",
    summary: "A thicker plate and a stepped bearing seat: see which annotations follow the model, which warn and which break, and fix each one.",
    minutes: 15,
    track: "mbd",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-datum-frame", "mbd-fits"],
    tools: ["extrude"],
    setup: [
      ...MODEL,
      ...DATUMS,
      qualifyB,
      boreFit,
      {
        title: "Thickness 12 ±0.1, nominal stated",
        hint: "",
        done: () => true,
        demo: [BOTTOM, TOP, add({ type: "dimension", dim: "linear", refs: "${0.faces.0.ref}", refs2: "${1.faces.0.ref}", value: 12, tolerance: "±0.1" })],
      },
      holeSize,
      holesPosition,
    ],
    steps: [
      {
        title: "The change request",
        hint: "Read the change, then check the annotations as they stand.",
        body: "Testing showed two problems. The plate flexes: make it 15 mm. The bearing creeps out of its bore: give the bore a shoulder, a 22 mm seat 7 mm deep (a 608 is 7 mm wide) above a 12 mm shaft hole. In MBD the annotations are part of the model, so the change isn't done until they are right too.",
        kind: "read",
        done: () => false,
      },
      reviewInPanel("All OK before the change", "Every item is OK. The thickness dimension was given its nominal, 12, by hand; the others take theirs from the model."),
      {
        title: "Make the plate 15 mm",
        hint: "In Variables, change thickness to 15 mm.",
        body: "The plate, the holes and the bore all rebuild. Annotations sit on faces by name, so they stay attached: the faces are the same faces, only further apart.",
        target: VARIABLES,
        needsKernel: true,
        done: (d) => mm(variableExpr(d, "thickness")) === 15,
        diagnose: (d) => `thickness is ${variableExpr(d, "thickness") ?? "not set"}: make it 15 mm.`,
        demo: [{ tool: "set_variable", args: { name: "thickness", value: "15 mm" } }],
      },
      {
        title: "One item says Check",
        hint: "In 3D annotations, find the row with Check and read its warning.",
        body: "The model now measures 15, but the dimension says 12 ±0.1: a part made to the model would be rejected. That is why a critical nominal is worth typing in: a change cannot move it silently. Dimensions that take their nominal from the model simply show the new size.",
        target: [PANEL, DOCK],
        done: (_d, ui) => panelOpen(ui) && ui.visible(ROW("Check")),
        demo: [OPEN_PANEL],
      },
      {
        title: "Accept the new nominal",
        hint: "Edit the thickness dimension and type 15 in Nominal.",
        body: "The warning asks a question: is the model wrong, or the requirement? Here the requirement changed on purpose, so the nominal becomes 15. Had the change been a slip, the fix would be the variable, not the annotation.",
        target: EDIT,
        done: (d) => thicknessDim(d)?.value === 15,
        diagnose: (d) => `The thickness dimension's nominal is ${thicknessDim(d)?.value ?? "the model's"}: type 15.`,
        demo: [{ tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p, d) => isPair(p, bottomRef(d), topRef(d))), value: 15 }) }],
      },
      {
        title: "Retire the through bore",
        hint: "Right-click Bearing bore in the feature list and choose Suppress.",
        body: "The seat will replace it. Suppressing rather than deleting keeps the old bore one click away while you check the new one.",
        target: { selector: ".tree li", name: /Bearing bore/, side: "right" },
        done: (d) => named(d, "extrude", "Bearing bore")?.suppressed === true,
        demo: [{ tool: "edit_feature", args: (c: DemoContext) => ({ feature: featureId(c, "extrude", "Bearing bore"), suppressed: true }) }],
      },
      {
        title: "Three items are Broken",
        hint: "In 3D annotations, find the rows marked Broken: datum B, the 22 H7 and the perpendicularity.",
        body: "Their face is gone, so they cannot be measured, and Thrivima says so instead of guessing. On a drawing the same change would leave a dimension pointing at nothing, found by the machinist if at all.",
        target: [PANEL, DOCK],
        done: (_d, ui) => panelOpen(ui) && ui.visible(ROW("Broken")),
        demo: [OPEN_PANEL],
      },
      {
        title: "Cut the seat: 22 mm, 7 deep",
        hint: "Sketch a 22 mm circle at the origin on the top face and extrude it with Remove, 7 mm deep. Name it Bearing seat.",
        body: "The seat's floor is the shoulder the bearing presses against: a new functional face, which will need its own dimension.",
        target: btn("Extrude"),
        done: (d) => !!named(d, "extrude", "Bearing seat"),
        demo: [
          TOP,
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Seat sketch", entities: [{ type: "circle", id: "seat", center: [0, 0], diameter: 22 }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "remove", depth: 7, name: "Bearing seat" } },
        ],
      },
      {
        title: "Cut the shaft hole: 12 mm through",
        hint: "Sketch a 12 mm circle at the origin on Top and extrude it with Remove, Through all. Name it Shaft hole.",
        body: "The 8 mm shaft passes through with room to spare; the shoulder that is left, 5 mm wide, carries the bearing's outer ring.",
        target: SKETCH_ON_TOP,
        done: (d) => !!named(d, "extrude", "Shaft hole"),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Shaft hole sketch", entities: [{ type: "circle", id: "shaft", center: [0, 0], diameter: 12 }] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], end: "through_all", operation: "remove", name: "Shaft hole" } },
        ],
      },
      {
        title: "Re-attach B, its fit and its perpendicularity",
        hint: "Select the seat's 22 mm cylinder. Edit each Broken row, press Use the selection, then Save.",
        body: "Same function, new face: the seat is still what locates the bearing, so it inherits datum B, the H7 and the squareness to A. The position frame on the bolt holes names B and now follows the seat with no edit at all.",
        target: EDIT,
        done: (d) => {
          const seat = idOf(d, "extrude", "Bearing seat");
          const old = idOf(d, "extrude", "Bearing bore");
          return onFeature(datum(d, "B")?.refs?.[0], seat) && !pmi(d).some((p) => (p.refs ?? []).some((r) => onFeature(r, old)));
        },
        diagnose: (d) => (onFeature(datum(d, "B")?.refs?.[0], idOf(d, "extrude", "Bearing seat")) ? "Some items are still on the old bore: edit each Broken row." : "Datum B is not on the seat yet."),
        demo: [
          cylinderOf("extrude", "Bearing seat"),
          ...[(p: Pmi) => p.type === "datum" && p.letter === "B", (p: Pmi) => p.dim === "diameter" && p.tolerance?.type === "fit", (p: Pmi) => !!frameOf(p, "perpendicularity")].map(
            (pred): DemoCall => ({ tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p, d) => pred(p) && (p.refs ?? []).some((r) => onBore(d, r))), refs: "${0.faces.0.ref}" }) }),
          ),
        ],
      },
      {
        title: "Dimension the new shoulder: 7 +0.1/0",
        hint: "Select the top face and the seat's floor, press Dimension (Linear), Tolerance +0.1/0.",
        body: "The seat must be at least as deep as the bearing is wide, 7 mm, or the bearing stands proud; a little deeper does no harm. A one-sided tolerance says exactly that.",
        target: ADD("Dimension"),
        done: (d) => dims(d, "linear").some((p) => [p.refs?.[0], p.refs2?.[0]].some((r) => onFeature(r, idOf(d, "extrude", "Bearing seat")))),
        demo: [TOP, planeOf("Bearing seat", "+Z"), add({ type: "dimension", dim: "linear", refs: "${0.faces.0.ref}", refs2: "${1.faces.0.ref}", tolerance: "+0.1/0" })],
      },
      reviewInPanel("Everything OK again", "No Broken, no Check: the model and its definition agree again. Make this check part of every change, the same way you check that features rebuild."),
    ],
  },
  // ---------------------------------------------------------------- 8
  {
    id: "mbd-step-export",
    title: "Hand it over: STEP AP242, a drawing and an inspection report",
    summary: "Write fits as limits, name the critical items, save views, export STEP AP242 with PMI and read the round-trip check, then a drawing and inspection balloons for the shop.",
    minutes: 14,
    track: "mbd",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-position-mmc"],
    tools: ["drawing"],
    setup: [...MODEL, ...DATUMS, boreFit, holeSize, holesPosition],
    steps: [
      {
        title: "What goes in the file",
        hint: "Read, then prepare the model for export.",
        body: "STEP AP242 carries the solid and its PMI as data a CAM or CMM program can use: each dimension, tolerance and datum attached to its faces. Thrivima writes dimensions, GD&T and datums that way and every hole's callout as a note. Fits go as the nominal size only, and finish and notes not at all, so prepare the model before it leaves.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Write the bore's fit as limits",
        hint: "Edit the 22 H7 dimension: Tolerance +0.021/0.",
        body: "A fit class is shorthand a person looks up; an inspection program wants numbers. H7 on 22 mm is +0.021/0, so state that, and the file carries the exact limits.",
        target: EDIT,
        needsKernel: true,
        done: (d) => boreDim(d)?.tolerance?.type === "deviation" && Math.abs((boreDim(d)?.tolerance?.upper ?? 0) - 0.021) < 1e-6,
        diagnose: (d) => `The bore's tolerance is ${boreDim(d)?.tolerance?.type ?? "missing"}: make it +0.021/0.`,
        demo: [{ tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p, d) => p.dim === "diameter" && onBore(d, p.refs?.[0])), tolerance: "+0.021/0", name: "BEARING SEAT 22 H7" }) }],
      },
      {
        title: "And the bolt holes: +0.22/0",
        hint: "Edit the 6.6 H13 dimension: Tolerance +0.22/0.",
        body: "H13 between 6 and 10 mm is 0.22 mm wide. Naming items (BOLT HOLES 6.6 H13) puts the designation in the file as the item's name, so the fit is still readable.",
        target: EDIT,
        done: (d) => holeDim(d)?.tolerance?.type === "deviation",
        demo: [{ tool: "edit_pmi", args: (c: DemoContext) => ({ id: pmiId(c, (p, d) => p.dim === "diameter" && onHoles(d, p.refs?.[0])), tolerance: "+0.22/0", name: "BOLT HOLES 6.6 H13" }) }],
      },
      {
        title: "Save the views a reader needs",
        hint: "Capture two views in 3D annotations: one from the top showing the datums and the pattern, one isometric showing everything.",
        body: "Saved views are MBD's sheets: each looks from one direction and shows the items that belong together. A reviewer steps through them as through a drawing.",
        target: PANEL_BUTTON("Capture view"),
        done: (d) => pmiViews(d).length >= 2,
        demo: [
          { tool: "capture_pmi_view", args: (c: DemoContext) => ({ name: "Datums and pattern", direction: "top", items: pmiEntries(c.doc).filter(([, p]) => p.type === "datum" || !!frameOf(p, "position")).map(([id]) => id) }) },
          { tool: "capture_pmi_view", args: { name: "All", direction: "iso" } },
        ],
      },
      {
        title: "Export STEP AP242 and read the check",
        hint: "In 3D annotations, press Export STEP AP242. The message says what was read back from the file.",
        body: "Thrivima writes the file, reads it back and compares: so many dimensions, tolerances and datums in, the same out, each on its faces. A file that fails that check is not one to send.",
        kind: "read",
        target: PANEL_BUTTON("Export STEP AP242"),
        done: () => false,
        demo: [OPEN_PANEL, { run: exportStep }],
      },
      {
        title: "What the supplier does with it",
        hint: "Read: CAM, CMM and the inspection plan come from the same file.",
        body: "CAM picks up tolerances to choose operations: a reamer for the bore. CMM software turns the datums into its alignment and each tolerance into a measurement, with no one retyping numbers from a PDF. Ask the supplier which AP242 PMI their software reads before you rely on it.",
        kind: "read",
        done: () => false,
      },
      {
        title: "A drawing for the shop that wants paper",
        hint: "Add a Drawing tab of the Component with Top and Front views and automatic dimensions.",
        body: "Many shops still want a drawing. Made from the same model, it is a view of the definition, not a second source of truth; the model stays the master, and the drawing's sizes are read from it.",
        target: { selector: "button", name: /Add (a )?tab|New tab/i },
        done: (d) => Object.values(d.tabs).some((t) => t.kind.type === "drawing"),
        demo: [{ tool: "create_drawing", args: (c: DemoContext) => ({ part_studio: c.tab, name: "Bracket drawing", views: ["top", "front"], auto_dimension: true }) }],
      },
      {
        title: "Number the characteristics",
        hint: "Ask the Assistant: add inspection balloons to the drawing.",
        body: "Every dimension, hole callout, GD&T frame and finish on the sheet gets a numbered balloon and a row in a first-article inspection report (AS9102 style): nominal, limits and blank Measured and Result columns for the inspector.",
        target: { selector: "[data-dock-button]", name: "Assistant", side: "left" },
        done: (d) => drawingAnnotations(d).some((a) => a.id.startsWith("ib_")),
        demo: [{ tool: "add_inspection_balloons", args: {} }],
      },
    ],
  },
  // ---------------------------------------------------------------- 9
  {
    id: "mbd-project-bracket",
    title: "Project: fully define a machined bracket",
    summary: "A doweled bearing bracket from blank to STEP AP242: datums from two dowel holes, fits, positions, form, finish, notes and a change that the definition survives.",
    minutes: 25,
    track: "mbd",
    level: 5,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["mbd-position-mmc", "mbd-profile-orientation", "mbd-finish-notes"],
    tools: ["extrude", "hole"],
    steps: [
      {
        title: "The brief",
        hint: "Read the requirements, then start.",
        body: "A 120 × 70 mm bracket, 15 mm thick (a variable), in 6061-T6. A 22 mm bore at the centre takes a 608 bearing. Four M6 screws on a 90 × 50 pattern clamp it, but two ⌀6 dowel pins, 100 mm apart on the centre line, locate it: so the dowel holes, not the outline, are datums B and C. Define it completely on the model and hand it over as STEP.",
        kind: "read",
        done: () => false,
      },
      {
        title: "The plate, from a variable",
        hint: "Add thickness = 15 mm in Variables. Sketch a 120 × 70 mm rectangle centred on Top, extrude it by thickness, name it Base.",
        body: "Start from the size you expect to change. Every annotation you add will sit on faces that follow it.",
        target: [VARIABLES, ...SKETCH_ON_TOP],
        done: (d) => !!named(d, "extrude", "Base") && variableExpr(d, "thickness") !== undefined,
        demo: [
          { tool: "set_variable", args: { name: "thickness", value: "15 mm" } },
          { tool: "create_sketch", args: { plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 120, height: 70, fixed: true }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], depth: "thickness", name: "Base" } },
        ],
      },
      { ...modelBore, title: "The bearing bore: 22 mm through" },
      {
        title: "Bolt holes and dowel holes",
        hint: "On the top face: four points at x ±45, y ±25 for a Hole (Clearance, M6, Through all) named Bolt holes; two points at x ±50, y 0 for a Hole (Drilled, 6 mm, Through all) named Dowel holes.",
        body: "Dowels locate, bolts clamp: never ask a bolt in a clearance hole to locate a part, it has 0.6 mm of play. Two dowels 100 mm apart fix the bracket's position and angle to a few hundredths.",
        target: btn("Hole"),
        needsKernel: true,
        done: (d) => !!named(d, "hole", "Bolt holes") && !!named(d, "hole", "Dowel holes"),
        diagnose: (d) => (named(d, "hole", "Bolt holes") ? "Add the two dowel holes (Hole, Drilled, 6 mm) named Dowel holes." : "Add the four M6 clearance holes named Bolt holes."),
        demo: [
          TOP,
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Hole centres", entities: [...[45, -45].flatMap((x) => [25, -25].map((y) => ({ type: "point", id: `b${x > 0 ? "r" : "l"}${y > 0 ? "t" : "b"}`, at: [x, y] }))), { type: "point", id: "dl", at: [-50, 0] }, { type: "point", id: "dr", at: [50, 0] }], constraints: [] } },
          { tool: "add_hole", args: { points: ["${1.points.0.ref}", "${1.points.1.ref}", "${1.points.2.ref}", "${1.points.3.ref}"], type: "clearance", size: "M6", end: "through_all", name: "Bolt holes" } },
          { tool: "add_hole", args: { points: ["${1.points.4.ref}", "${1.points.5.ref}"], type: "drilled", diameter: 6, end: "through_all", name: "Dowel holes" } },
        ],
      },
      {
        title: "Datums: A the face, B and C the dowels",
        hint: "Datum A on the bottom face, B on the left dowel hole, C on the right dowel hole.",
        body: "Plane, hole, hole: the classic frame for a doweled part, and exactly how it sits on the frame. A takes three freedoms, B two, and C, 100 mm away, only the rotation about B, so its position along the line between them is free.",
        target: ADD("Datum"),
        done: (d) => datum(d, "A")?.refs?.[0] === bottomRef(d) && onFeature(datum(d, "B")?.refs?.[0], idOf(d, "hole", "Dowel holes")) && onFeature(datum(d, "C")?.refs?.[0], idOf(d, "hole", "Dowel holes")),
        diagnose: (d) => `Datums so far: ${datumLetters(d)}. A goes on the bottom face, B and C on the dowel holes.`,
        demo: [
          BOTTOM,
          cylinderOf("hole", "Dowel holes", 2),
          add({ type: "datum", letter: "A", refs: "${0.faces.0.ref}" }),
          add((c) => ({ type: "datum", letter: "B", refs: holeAt(c.results[1], -1, 0) })),
          add((c) => ({ type: "datum", letter: "C", refs: holeAt(c.results[1], 1, 0) })),
        ],
      },
      {
        title: "Dowel holes: ⌀6 H7, positioned to each other",
        hint: "Dimension a dowel hole: Diameter, H7. Then add Position ⌀0.02 to A|B on the right dowel hole.",
        body: "An m6 dowel in an H7 hole is a light press: located without play. The distance between B and C is what both mating parts must agree on, so C is positioned to A|B tightly; B is where measuring starts.",
        target: ADD("Dimension"),
        done: (d) => dims(d, "diameter").some((p) => onFeature(p.refs?.[0], idOf(d, "hole", "Dowel holes")) && p.tolerance?.type === "fit") && gdts(d, "position").some((p) => p.refs?.[0] === datum(d, "C")?.refs?.[0]),
        demo: [
          cylinderOf("hole", "Dowel holes", 2),
          add({ type: "dimension", dim: "diameter", refs: "${0.faces.0.ref}", tolerance: "H7" }),
          add((c) => ({ type: "gdt", symbol: "position", tolerance: 0.02, diameter_zone: true, datums: "A|B", refs: holeAt(c.results[0], 1, 0) })),
        ],
      },
      {
        title: "The bearing bore, from the dowels",
        hint: "On the bore: Diameter H7, and Position ⌀0.05 to A|B|C.",
        body: "The bearing has to line up with whatever the frame carries, which is located by the same dowels. So the bore is positioned to A|B|C, regardless of its size: a bearing runs on its real axis.",
        target: ADD("GD&T frame"),
        done: (d) => !!boreDim(d) && gdts(d, "position").some((p) => onBore(d, p.refs?.[0])),
        demo: [BORE, add({ type: "dimension", dim: "diameter", refs: "${0.faces.0.ref}", tolerance: "H7" }), add({ type: "gdt", symbol: "position", tolerance: 0.05, diameter_zone: true, datums: "A|B|C", refs: "${0.faces.0.ref}" })],
      },
      {
        title: "Bolt holes: H13 and ⌀0.6 at MMC",
        hint: "Dimension a bolt hole: Diameter, H13. Position all four: ⌀0.6, MMC, A|B|C.",
        body: "The bolts only clamp, so their holes get the floating-fastener tolerance and the bonus that comes with MMC. Tight here would only add cost.",
        target: ADD("GD&T frame"),
        done: (d) => !!holeDim(d) && !!holePosition(d),
        demo: [HOLES, add({ type: "dimension", dim: "diameter", refs: "${0.faces.0.ref}", tolerance: "H13" }), { tool: "add_pmi", args: (c: DemoContext) => POSITION_ARGS(c.results[0]) }],
      },
      {
        title: "Form and orientation",
        hint: "Flatness 0.02 on the bottom face; Parallelism 0.05 to A on the top face; Profile surface 0.5 to A|B|C on the four sides.",
        body: "The mounting face must be flat, the top parallel for the cover, and the outline only roughly where it is drawn: one profile frame does the whole outline.",
        target: ADD("GD&T frame"),
        done: (d) => gdts(d, "flatness").length > 0 && gdts(d, "parallelism").length > 0 && gdts(d, "profile_surface").length > 0,
        demo: [
          BOTTOM,
          TOP,
          planeOf("Base", "-X"),
          planeOf("Base", "+X"),
          planeOf("Base", "-Y"),
          planeOf("Base", "+Y"),
          add({ type: "gdt", symbol: "flatness", tolerance: 0.02, refs: "${0.faces.0.ref}" }),
          add({ type: "gdt", symbol: "parallelism", tolerance: 0.05, datums: "A", refs: "${1.faces.0.ref}" }),
          add({ type: "gdt", symbol: "profile_surface", tolerance: 0.5, datums: "A|B|C", refs: ["${2.faces.0.ref}", "${3.faces.0.ref}", "${4.faces.0.ref}", "${5.faces.0.ref}"] }),
        ],
      },
      {
        title: "Finish and notes",
        hint: "Ra 0.8 on the bore, Ra 1.6 on the bottom face, and the notes: material and anodise, general tolerance ISO 2768-m, break edges.",
        body: "The notes complete the definition: anything not stated is the shop's guess. Read the full list back as if you were the machinist seeing the part for the first time.",
        target: ADD("Surface finish"),
        done: (d) => pmi(d).filter((p) => p.type === "surface_finish").length >= 2 && pmi(d).filter((p) => p.type === "note").length >= 3,
        demo: [
          BORE,
          BOTTOM,
          add({ type: "surface_finish", ra: 0.8, process: "required", refs: "${0.faces.0.ref}" }),
          add({ type: "surface_finish", ra: 1.6, process: "required", refs: "${1.faces.0.ref}" }),
          add({ type: "note", text: "MATERIAL EN AW-6061-T6. CLEAR ANODISE 10 µm. MASK BORE AND DOWEL HOLES." }),
          add({ type: "note", text: "UNLESS OTHERWISE SPECIFIED: ISO 2768-m. ALL OVER Ra 3.2." }),
          add({ type: "note", text: "BREAK SHARP EDGES 0.2-0.5" }),
        ],
      },
      {
        title: "Check it and save a view",
        hint: "Open 3D annotations: every row should say OK. Then press Capture view.",
        body: "A complete definition is one with no Broken and no Check, and with a view a reader can open first.",
        target: PANEL_BUTTON("Capture view"),
        done: (d, ui) => pmiViews(d).length > 0 && allOk(ui),
        demo: [OPEN_PANEL, { tool: "capture_pmi_view", args: { name: "Bracket MBD", direction: "iso" } }],
      },
      {
        title: "Export STEP AP242",
        hint: "Press Export STEP AP242 in 3D annotations and read what came back from the file.",
        body: "The round-trip check counts the dimensions, tolerances and datums written and read back. The fits go as nominals and the finish and notes are skipped: the guide on handing over MBD says what to do about that.",
        kind: "read",
        target: PANEL_BUTTON("Export STEP AP242"),
        done: () => false,
        demo: [{ run: exportStep }],
      },
      {
        title: "Change the design: 18 mm thick",
        hint: "In Variables, change thickness to 18 mm, then check the annotations again.",
        body: "Every annotation rides on named faces, so none breaks: the nominals that came from the model now read 18. That is the test of a model-based definition: one number changes and the definition still describes the part.",
        target: VARIABLES,
        done: (d) => mm(variableExpr(d, "thickness")) === 18,
        diagnose: (d) => `thickness is ${variableExpr(d, "thickness") ?? "not set"}: make it 18 mm.`,
        demo: [{ tool: "set_variable", args: { name: "thickness", value: "18 mm" } }, OPEN_PANEL],
      },
    ],
  },
];

// ---------------------------------------------------------------- helpers used above

/** Clear the tolerance of every symmetric overall size except the thickness: one edit per item, ids read now. */
function pmiClearOutline(): DemoCall[] {
  // Auto-dimension adds three overall sizes; the thickness keeps its ±0.1.
  return [0, 1].map((k) => ({
    tool: "edit_pmi",
    args: (c: DemoContext) => {
      const outline = pmiEntries(c.doc).filter(([, p]) => p.dim === "linear" && p.tolerance?.type === "symmetric" && !isPair(p, bottomRef(c.doc), topRef(c.doc)));
      return { id: outline[k]?.[0] ?? "missing", tolerance: null };
    },
  }));
}

/** The first drawing's first sheet's annotations. */
function drawingAnnotations(d: Document): { id: string }[] {
  const t = Object.values(d.tabs).find((x) => x.kind.type === "drawing");
  const sheets = Object.values(((t?.kind as { collections?: Collections } | undefined)?.collections?.sheets ?? {}) as Record<string, { annotations?: { id: string }[] }>);
  return sheets.flatMap((s) => s?.annotations ?? []);
}

/**
 * The 3D annotations panel's Export STEP AP242, done the same way (POST …/pmi, action export) so the
 * step can read the server's round-trip check: it fails out loud when the file did not read back whole.
 */
async function exportStep(c: DemoContext): Promise<unknown> {
  const { api } = await import("../../api/http");
  const out = await api<Record<string, unknown>>("POST", `/documents/${c.doc.id}/branches/main/pmi`, { tab: c.tab, action: "export" });
  const rt = out.roundtrip as { ok?: boolean; dimensions?: number; tolerances?: number; datums?: string[] } | undefined;
  if (!rt?.ok) throw new Error(`The STEP file did not read back whole: ${rt?.dimensions ?? 0} dimensions, ${rt?.tolerances ?? 0} tolerances, datums ${(rt?.datums ?? []).join(", ") || "none"}.`);
  const { file_base64: _bytes, ...report } = out;
  void _bytes;
  return report;
}

