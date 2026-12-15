/**
 * Track "drawings" (learn/lessons/types.ts TRACKS): drawing views,
 * dimensions and tolerances, 3D annotations (PMI), title blocks, the BOM and
 * balloons, and the Component's section view, measure and mass.
 *
 * Lessons start in a Component (the engine opens lessons there) and model
 * a bracket with the Assistant's tools. The drawing itself is made the way a
 * learner makes one: a Drawing tab (`tab.new.drawing`, which opens it) and
 * its Create drawing card, whose standard views come from the server's
 * hidden-line kernel. The drawing tools are not Assistant tools in the app,
 * so steps that add views or annotations write the sheet exactly as the
 * Drawing tab's own tools do (one `set_entry` op on the sheet), placed from
 * the views the kernel laid out.
 */
import type { Document, Op } from "../../doc/types";
import { ADD_ELEMENT, feats, partStudio } from "./checks";
import type { DemoCall, DemoContext, Lesson, LessonStep } from "./types";

// ---------------------------------------------------------------- the bracket every lesson draws

/**
 * An 80 × 50 × 10 mm plate with two 8 mm holes on its centre line, a 24 mm
 * boss rising to 25 mm and a 12 mm bore through it: enough for views,
 * sections, hole sizes and a fit.
 */
const bracketDemo = (material?: string): DemoCall[] => [
  {
    tool: "create_sketch",
    args: {
      plane: "plane:top",
      name: "Plate sketch",
      entities: [
        { type: "rectangle", id: "plate", center: [0, 0], width: 80, height: 50, fixed: true },
        { type: "circle", id: "h1", center: [-25, 0], diameter: 8 },
        { type: "circle", id: "h2", center: [25, 0], diameter: 8 },
      ],
    },
  },
  { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } },
  { tool: "set_part", args: { part: "${1.feature.id}", name: "Bracket", ...(material ? { material } : {}) } },
  { tool: "create_sketch", args: { plane: "plane:top", name: "Boss sketch", entities: [{ type: "circle", id: "boss", center: [0, 0], diameter: 24 }] } },
  { tool: "add_extrude", args: { profiles: ["${3.regions.0.ref}"], depth: 25, operation: "add", name: "Boss" } },
  { tool: "create_sketch", args: { plane: "plane:top", name: "Bore sketch", entities: [{ type: "circle", id: "bore", center: [0, 0], diameter: 12 }] } },
  { tool: "add_extrude", args: { profiles: ["${5.regions.0.ref}"], end: "through_all", operation: "remove", name: "Bore" } },
];
const bracketDone = (d: Document) => ["Plate", "Boss", "Bore"].every((n) => feats(d, "extrude").some((f) => f.name === n));
const bracketMissing = (d: Document) => {
  const gone = ["Plate", "Boss", "Bore"].filter((n) => !feats(d, "extrude").some((f) => f.name === n));
  return gone.length ? `Still to model: ${gone.join(", ")} (extrudes named so).` : null;
};
const modelBracket = (material?: string): LessonStep => ({
  title: "Model the bracket",
  hint: "Sketch an 80 × 50 mm rectangle on Top with two 8 mm holes 25 mm either side of centre and extrude it 10 mm (Plate). Add a 24 mm boss 25 mm high (Boss), then cut a 12 mm bore through it (Bore).",
  body: "A drawing documents a part that exists: every view and dimension is read from the model, so a change to the part updates the drawing. Model first, name the part, then draw it.",
  target: { selector: "button", name: "Extrude" },
  done: bracketDone,
  diagnose: bracketMissing,
  demo: bracketDemo(material),
});

// ---------------------------------------------------------------- the drawing in the document

type P2 = [number, number];
interface View {
  id: string;
  position: P2;
  scale?: number;
  show_hidden?: boolean;
  kind: { type: string; parent?: string; direction?: string; orientation?: unknown; [k: string]: unknown };
  [k: string]: unknown;
}
interface Annotation {
  type: string;
  id: string;
  [k: string]: unknown;
}
interface Sheet {
  id: string;
  name: string;
  order?: string;
  size: string | { custom: { w: number; h: number } };
  landscape?: boolean;
  projection?: string;
  title_block?: Record<string, unknown>;
  views: View[];
  annotations: Annotation[];
  revision_table?: { rev: string; description: string; date: string; author: string }[];
}

const drawTab = (d: Document) => Object.values(d.tabs).find((t) => t.kind.type === "drawing");
function sheets(d: Document): Sheet[] {
  const t = drawTab(d);
  if (!t || t.kind.type !== "drawing") return [];
  return (Object.values(t.kind.collections?.sheets ?? {}) as Sheet[]).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
}
const sheet = (d: Document): Sheet | undefined => sheets(d)[0];
const views = (d: Document, type?: string) => (sheet(d)?.views ?? []).filter((v) => !type || v.kind.type === type);
const annotations = (d: Document, type: string) => (sheet(d)?.annotations ?? []).filter((a) => a.type === type);

/** Paper size, mm, landscape unless the sheet says otherwise. */
function paper(s: Sheet): P2 {
  if (typeof s.size === "object") return [s.size.custom.w, s.size.custom.h];
  const sizes: Record<string, P2> = { a4: [297, 210], a3: [420, 297], a2: [594, 420], a1: [841, 594], a0: [1189, 841], ansi_a: [279.4, 215.9], ansi_b: [431.8, 279.4], ansi_c: [558.8, 431.8], ansi_d: [863.6, 558.8], ansi_e: [1117.6, 863.6] };
  const [w, h] = sizes[s.size] ?? [420, 297];
  return s.landscape === false ? [h, w] : [w, h];
}

/**
 * The sheet changed as one op, as the Drawing tab writes it. Throws with
 * what to do first when there is no drawing yet: the demo shows it.
 */
function editSheet(c: DemoContext, change: (s: Sheet) => Sheet): Op {
  const t = drawTab(c.doc);
  const s = sheet(c.doc);
  if (!t || !s) throw new Error("Create the drawing first: open the Drawing tab and press Create drawing.");
  return { op: "set_entry", tab: t.id, collection: "sheets", id: s.id, value: change(JSON.parse(JSON.stringify(s)) as Sheet) };
}
const baseOf = (s: Sheet) => {
  const b = s.views.find((v) => v.kind.type === "base");
  if (!b) throw new Error("The sheet has no views yet: press Create drawing, or Standard views.");
  return b;
};
const uid = (p: string) => `${p}${Date.now().toString(36)}`;

/**
 * A free place on the sheet for a view `w` × `h` mm (on paper): the first
 * spot on a coarse grid, inside the frame and above the title block, that
 * keeps clear of the views already there (each taken as a box around its
 * position).
 */
function freeSpot(s: Sheet, w: number, h: number, avoid: P2[] = []): P2 {
  const [pw, ph] = paper(s);
  const boxes = [...s.views.map((v) => ({ c: v.position, r: 0.5 * 90 * (v.scale ?? 1) })), ...avoid.map((c) => ({ c, r: 40 }))];
  const clear = (x: number, y: number) =>
    boxes.every((b) => Math.abs(x - b.c[0]) > b.r + w / 2 + 6 || Math.abs(y - b.c[1]) > b.r + h / 2 + 6) &&
    // The title block sits bottom right, about 180 × 60 mm inside a 10 mm frame.
    !(x + w / 2 > pw - 190 && y - h / 2 < 70);
  for (let y = ph - 20 - h / 2; y > 20 + h / 2; y -= 10) for (let x = pw - 20 - w / 2; x > 20 + w / 2; x -= 10) if (clear(x, y)) return [x, y];
  return [pw - 20 - w / 2, ph - 20 - h / 2];
}

// ---------------------------------------------------------------- steps shared by the lessons

const ADD_TAB = { selector: "button", name: ADD_ELEMENT };
const CREATE = { selector: "button", name: "Create drawing" };
const FRONT_ROW = { selector: '[aria-label="Views"] button', name: "Front view" };

const addDrawingTab: LessonStep = {
  title: "Add a Drawing tab",
  hint: "Press + beside Document, at the top of the left panel, and choose Drawing.",
  body: "A drawing is a tab of its own, beside the Component it documents. Its views are linked to the model, not copied from it, so they follow every change to the part.",
  target: ADD_TAB,
  // The tab is open on its New drawing card (or already has a sheet).
  done: (d, ui) => !!drawTab(d) && (sheets(d).length > 0 || ui.visible(CREATE)),
  demo: [{ command: "tab.new.drawing" }],
};
const createDrawing: LessonStep = {
  title: "Create the drawing",
  hint: "On the New drawing card, keep the Component and ISO, and press Create drawing.",
  body: "Thrivima lays out the standard views at the largest standard scale that fits: the Front view looks at the part's largest face, the others are projected from it. ISO uses first-angle projection on A3; ANSI uses third angle on ANSI B.",
  target: CREATE,
  needsKernel: true,
  done: (d) => views(d).length >= 2,
  diagnose: (d) => (drawTab(d) ? (sheet(d) ? "The sheet has no views yet: wait for them, or use Standard views." : "Press Create drawing.") : "Add a Drawing tab first."),
  demo: [{ click: CREATE }],
};
const selectFront: LessonStep = {
  title: "Select the front view",
  hint: "In the Views list on the left, click Front view.",
  body: "Selecting a view shows its properties (scale, orientation, hidden and tangent lines) and is what view-based tools such as Auto-dimension and Hole callouts act on.",
  target: FRONT_ROW,
  done: (_d, ui) => ui.visible({ selector: '[aria-label="Views"] button[aria-current="true"]' }),
  demo: [{ click: FRONT_ROW }],
};
const drawingSetup = [addDrawingTab, createDrawing];

// ---------------------------------------------------------------- PMI and parts

interface PmiItem {
  type: string;
  letter?: string;
  /** GD&T is stored as frames (pmi.ts: one frame, or several for a composite); `symbol` is kept for older items. */
  symbol?: string;
  frames?: { symbol?: string }[];
  tolerance?: unknown;
  dim?: string;
}
const pmi = (d: Document) => Object.values((partStudio(d) as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.pmi ?? {}) as PmiItem[];
/** A planar face of the feature named `name` that looks along `facing`, largest first, as a find_faces call. */
const faceOf = (name: string, facing: string): DemoCall => ({ tool: "find_faces", args: (c: DemoContext) => ({ feature: featId(c, name), facing, type: "plane", sort: "area", limit: 1 }) });
const gdtIs = (p: PmiItem, symbol: string) => p.type === "gdt" && (p.symbol === symbol || (p.frames ?? []).some((f) => f.symbol === symbol));
const featId = (c: DemoContext, name: string) => feats(c.doc, "extrude").find((f) => f.name === name)?.id ?? name;
const partProps = (d: Document) => Object.values((partStudio(d) as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.parts ?? {}) as { name?: string; material?: string }[];

// ---------------------------------------------------------------- section view state (Component)

interface SectionState {
  on?: boolean;
  source?: { kind: string; axis?: string };
  offset?: number;
}
const section = (d: Document): SectionState | undefined => (partStudio(d) as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections?.section_views?.active as SectionState | undefined;

// ---------------------------------------------------------------- BOM

const bomTab = (d: Document) => Object.values(d.tabs).find((t) => t.kind.type === "bom");
const bomProps = (d: Document) => {
  const t = bomTab(d);
  return t && t.kind.type === "bom" ? (Object.values(t.kind.collections?.properties ?? {}) as Record<string, unknown>[]) : [];
};
const asmTab = (d: Document) => Object.values(d.tabs).find((t) => t.kind.type === "assembly");
const asmInstances = (d: Document) => {
  const t = asmTab(d);
  return t && t.kind.type === "assembly" ? Object.values(t.kind.collections?.instances ?? {}) : [];
};

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "drw-first",
    title: "Your first drawing",
    summary: "Make a drawing of a part with standard views, read how they are arranged, and switch between first and third angle.",
    minutes: 6,
    track: "drawings",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["drawing"],
    steps: [
      modelBracket(),
      ...drawingSetup,
      {
        title: "How the views are arranged",
        hint: "Look at the sheet: the Front view in the middle, views projected from it beside and below it, an isometric in the corner.",
        body: "Projected views line up with the Front view, so a feature can be followed from one view to the next. Dimension the orthographic views only: the isometric is there to help people read the part, and its sizes are foreshortened. Hidden lines (dashed) show what is behind; they are on in the orthographic views and off in the isometric.",
        kind: "read",
        done: () => false,
      },
      selectFront,
      {
        title: "Switch to third-angle projection",
        hint: "Click an empty part of the sheet, then in Sheet properties set Projection to Third angle.",
        body: "First angle (ISO, Europe and Asia) puts the view of the left side on the right; third angle (ASME, North America) puts the view of the right side on the right. The views stay where they are and show the other side. The projection symbol in the title block says which one a drawing uses: always check it before reading a drawing from another company.",
        target: { selector: "label", name: "Projection" },
        done: (d) => sheet(d)?.projection === "third_angle",
        diagnose: (d) => (sheet(d) ? "The sheet is still in first angle." : "Create the drawing first."),
        demo: [{ op: (c: DemoContext) => editSheet(c, (s) => ({ ...s, projection: "third_angle" })) }],
      },
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "drw-views",
    title: "Section and detail views",
    summary: "Cut the bracket with a section view to show its bore, and enlarge a hole with a detail view.",
    minutes: 7,
    track: "drawings",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["drw-first"],
    tools: ["drawing"],
    steps: [
      modelBracket(),
      ...drawingSetup,
      {
        title: "Add section A-A through the bore",
        hint: "Press Section, click the Front view, draw the cutting line across it through the holes and the bore, then click where the section view goes.",
        body: "A section view shows the part cut along the line, with the cut faces hatched. The arrows on the cutting line point the way you look. Use a section wherever hidden lines would pile up: bores, pockets, wall thicknesses.",
        target: { selector: "button", name: "Section" },
        done: (d) => views(d, "section").length > 0,
        diagnose: (d) => (views(d).length ? "No section view yet." : "Create the drawing first."),
        demo: [
          {
            op: (c: DemoContext) =>
              editSheet(c, (s) => {
                const b = baseOf(s);
                const k = b.scale ?? 1;
                const view: View = { id: uid("v_sec"), position: freeSpot(s, 100 * k, 40 * k), scale: k, show_hidden: false, kind: { type: "section", parent: b.id, line: [[-55, 0], [55, 0]], label: "A" } };
                return { ...s, views: [...s.views, view] };
              }),
          },
        ],
      },
      {
        title: "When to section, and how",
        hint: "Compare the section with the Front view: the bore and the holes are solid lines now, the cut material hatched.",
        body: "Section along a line of symmetry when you can, so one view shows every internal feature. By convention, shafts, pins, bolts, ribs and webs cut along their length are not hatched. A half section shows the outside and inside of a symmetric part at once; a stepped section jogs to pass through features that are not in line.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Add detail B of a hole",
        hint: "Press Detail, click the centre of a hole in the Front view, drag out a circle around it, then place the view.",
        body: "A detail view enlarges a small region (here 2:1 of the view's scale) so small features can be read and dimensioned. Its scale is its own and is printed under it; dimensions on it are still true sizes.",
        target: { selector: "button", name: "Detail" },
        done: (d) => views(d, "detail").length > 0,
        diagnose: (d) => (views(d).length ? "No detail view yet." : "Create the drawing first."),
        demo: [
          {
            op: (c: DemoContext) =>
              editSheet(c, (s) => {
                const b = baseOf(s);
                const k = (b.scale ?? 1) * 2;
                const view: View = { id: uid("v_det"), position: freeSpot(s, 30 * k, 30 * k), kind: { type: "detail", parent: b.id, center: [25, 0], radius: 9, scale: k, label: "B" } };
                return { ...s, views: [...s.views, view] };
              }),
          },
        ],
      },
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "drw-dimensions",
    title: "Dimensions, auto-dimension and tolerances",
    summary: "Dimension a view automatically, put a fit on the bore and state the general tolerances.",
    minutes: 8,
    track: "drawings",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["drw-first"],
    tools: ["drawing"],
    steps: [
      modelBracket(),
      ...drawingSetup,
      selectFront,
      {
        title: "Auto-dimension the front view",
        hint: "With the Front view selected, press Auto-dimension.",
        body: "Auto-dimension adds the overall sizes, one diameter per hole size (2× ⌀8) and the hole positions, laid out off the part. It is a start, not a finished drawing: check that every size a machinist needs is there once, and only once.",
        target: { selector: "button", name: "Auto-dimension" },
        done: (d) => annotations(d, "dimension").length > 0,
        diagnose: (d) => (views(d).length ? "No dimensions yet: select the Front view, then press Auto-dimension." : "Create the drawing first."),
        demo: [{ click: { selector: "button", name: "Auto-dimension" } }],
      },
      {
        title: "Rules for good dimensions",
        hint: "Read the dimensions on the sheet and check each against these rules.",
        body: "Dimension each feature once, in the view that shows its shape. Dimension from the functional faces and holes (the datums), not edge to edge in a chain: each link of a chain adds its tolerance to the next (stack-up). Never dimension to hidden lines, and give hole sizes as callouts (2× ⌀8 THRU).",
        kind: "read",
        done: () => false,
      },
      {
        title: "Put an H7 fit on the bore",
        hint: "Click the ⌀12 dimension and, in its properties, set Tolerance to Fit, H7.",
        body: "A fit is a tolerance from ISO 286: H7 on a 12 mm bore is +0.018 / 0, the classic hole for a sliding or press fit with a g6 or p6 shaft. Tolerance only what needs it: tight tolerances cost machining time and inspection.",
        target: { selector: "label", name: "Tolerance" },
        done: (d) => annotations(d, "dimension").some((a) => (a.tolerance as { type?: string } | undefined)?.type && (a.tolerance as { type: string }).type !== "none"),
        diagnose: (d) => (annotations(d, "dimension").length ? "No dimension has a tolerance yet." : "Add the dimensions first."),
        demo: [
          {
            op: (c: DemoContext) =>
              editSheet(c, (s) => {
                const dims = s.annotations.filter((a) => a.type === "dimension");
                const target = dims.find((a) => (a.kind as { type?: string })?.type === "diameter" && /12/.test(String(a.override_text ?? ""))) ?? dims.find((a) => (a.kind as { type?: string })?.type === "diameter") ?? dims[0];
                if (!target) throw new Error("There is no dimension to tolerance yet: auto-dimension the Front view first.");
                const isDia = (target.kind as { type?: string })?.type === "diameter";
                return { ...s, annotations: s.annotations.map((a) => (a.id === target.id ? { ...a, tolerance: isDia ? { type: "fit", fit: "H7" } : { type: "symmetric", value: 0.1 } } : a)) };
              }),
          },
        ],
      },
      {
        title: "State the general tolerances",
        hint: "Click the sheet and, in Title block, set General tolerances to ISO 2768-m.",
        body: "Every size without its own tolerance takes the general one in the title block. ISO 2768-m (medium) is ±0.1 mm for sizes from 6 to 30 mm and ±0.2 mm up to 120 mm, the usual choice for machined parts. Without it, an untoleranced size cannot be accepted or rejected.",
        target: { selector: "label", name: "General tolerances" },
        done: (d) => /2768|±/.test(String(sheet(d)?.title_block?.general_tolerances ?? "")),
        diagnose: (d) => (sheet(d) ? "General tolerances is empty in the title block." : "Create the drawing first."),
        demo: [{ op: (c: DemoContext) => editSheet(c, (s) => ({ ...s, title_block: { ...(s.title_block ?? {}), general_tolerances: "ISO 2768-m" } })) }],
      },
    ],
  },
  // ---------------------------------------------------------------- 4
  {
    id: "drw-pmi",
    title: "3D annotations: datums and GD&T",
    summary: "Put datums, a fit and geometric tolerances on the model itself, as model-based definition does.",
    minutes: 9,
    track: "drawings",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["drw-dimensions"],
    tools: ["drawing"],
    steps: [
      modelBracket(),
      {
        title: "Datum A on the bottom face",
        hint: "Open 3D annotations (Shift+M), choose Datum, and click the bottom face of the plate.",
        body: "Datum A is the primary datum: the face the part sits on when it is mounted and inspected. It takes away three freedoms, as the part rests on a surface plate on three high points.",
        target: { selector: "[data-dock-button]", name: "3D annotations", side: "left" },
        needsKernel: true,
        done: (d) => pmi(d).some((p) => p.type === "datum" && p.letter === "A"),
        demo: [faceOf("Plate", "-Z"), { tool: "add_pmi", args: { type: "datum", letter: "A", refs: "${0.faces.0.ref}" } }],
      },
      {
        title: "Datums B and C on two sides",
        hint: "Add Datum B on the plate's left end face and Datum C on its front face.",
        body: "Secondary datum B (two points of contact) and tertiary C (one) lock the remaining freedoms: together A, B and C are the datum reference frame, the part's coordinate system for inspection. Choose faces that locate the part in its assembly, not ones that are easy to click.",
        target: { selector: "[data-dock-button]", name: "3D annotations", side: "left" },
        done: (d) => ["B", "C"].every((l) => pmi(d).some((p) => p.type === "datum" && p.letter === l)),
        diagnose: (d) => `Datums so far: ${pmi(d).filter((p) => p.type === "datum").map((p) => p.letter).join(", ") || "none"}.`,
        demo: [
          faceOf("Plate", "-X"),
          faceOf("Plate", "-Y"),
          { tool: "add_pmi", args: { type: "datum", letter: "B", refs: "${0.faces.0.ref}" } },
          { tool: "add_pmi", args: { type: "datum", letter: "C", refs: "${1.faces.0.ref}" } },
        ],
      },
      {
        title: "Why a datum reference frame",
        hint: "Look at the three datum flags on the model: A under it, B at the end, C in front.",
        body: "Without datums a position tolerance has nothing to be measured from, and two inspectors can measure the same part two ways. The order matters: A is fully in contact first, then B, then C. Put the datums on the functional faces and the tolerances will describe what the part has to do.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Size the bore with an H7 fit",
        hint: "Choose Dimension, Diameter, click the bore and set Tolerance to H7.",
        body: "The server measures the bore on the model (12 mm) and checks the annotation against it: a nominal the model does not meet is a warning. H7 is the standard hole tolerance for fits; give the mating shaft its own (g6 for a running fit, p6 for a press fit).",
        target: { selector: "[data-dock-button]", name: "3D annotations", side: "left" },
        done: (d) => pmi(d).some((p) => p.type === "dimension" && p.tolerance != null),
        demo: [
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: featId(c, "Bore"), type: "cylinder", limit: 1 }) },
          { tool: "add_pmi", args: { type: "dimension", dim: "diameter", refs: "${0.faces.0.ref}", tolerance: "H7" } },
        ],
      },
      {
        title: "Position the two holes",
        hint: "Choose GD&T, Position, pick both 8 mm holes, set ⌀0.1 at MMC to datums A, B, C.",
        body: "A position tolerance is a cylinder, here 0.1 mm across, that each hole's axis must lie in, located from the datums by basic (exact) dimensions. At MMC the zone grows as the hole is made bigger than its smallest size: bonus tolerance that makes bolt patterns cheaper to make and still assemble.",
        target: { selector: "[data-dock-button]", name: "3D annotations", side: "left" },
        done: (d) => pmi(d).some((p) => gdtIs(p, "position")),
        demo: [
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: featId(c, "Plate"), type: "cylinder", limit: 2 }) },
          { tool: "add_pmi", args: { type: "gdt", symbol: "position", tolerance: 0.1, diameter_zone: true, material_modifier: "mmc", datums: "A|B|C", refs: ["${0.faces.0.ref}", "${0.faces.1.ref}"] } },
        ],
      },
      {
        title: "Flatness on datum A",
        hint: "Choose GD&T, Flatness, click the bottom face and set 0.05 mm.",
        body: "A form tolerance like flatness controls a face on its own, so it never names a datum. A datum face is often given one: an inspector can only trust a datum as far as the face is flat.",
        target: { selector: "[data-dock-button]", name: "3D annotations", side: "left" },
        done: (d) => pmi(d).some((p) => gdtIs(p, "flatness")),
        demo: [faceOf("Plate", "-Z"), { tool: "add_pmi", args: { type: "gdt", symbol: "flatness", tolerance: 0.05, refs: "${0.faces.0.ref}" } }],
      },
      {
        title: "Review them in the 3D annotations panel",
        hint: "Open 3D annotations from the right-hand rail (Shift+M).",
        body: "The panel lists each annotation with the server's check of it against the model. 3D annotations travel with a STEP AP242 export, so a supplier's CAM and inspection software can read them, with or without a drawing.",
        target: { selector: "[data-dock-button]", name: "3D annotations", side: "left" },
        done: (_d, ui) => ui.visible({ selector: '[data-dock-panel="pmi"]' }),
        demo: [{ command: "panel.pmi" }],
      },
    ],
  },
  // ---------------------------------------------------------------- 5
  {
    id: "drw-title-block",
    title: "Title block, notes, revisions and export",
    summary: "Fill in the title block, add general notes and a revision row, then export and keep a version.",
    minutes: 7,
    track: "drawings",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["drw-first"],
    tools: ["drawing"],
    steps: [
      modelBracket("Aluminium 6061"),
      ...drawingSetup,
      {
        title: "Fill in the title block",
        hint: "Click an empty part of the sheet; under Title block set Title Bracket, Part number BR-001, Revision A and General tolerances ISO 2768-m. Leave Material as {{material}}.",
        body: "The title block says what the drawing is, which revision, who made it and the tolerances that apply to every size without its own. A field such as {{material}} is filled from the part's properties, so it cannot disagree with the model.",
        target: { selector: "label", name: "Part number" },
        done: (d) => !!String(sheet(d)?.title_block?.part_number ?? "").trim(),
        diagnose: (d) => (sheet(d) ? "The title block has no part number yet." : "Create the drawing first."),
        demo: [
          {
            op: (c: DemoContext) =>
              editSheet(c, (s) => ({ ...s, title_block: { ...(s.title_block ?? {}), title: "Bracket", part_number: "BR-001", revision: "A", material: "{{material}}", general_tolerances: "ISO 2768-m" } })),
          },
        ],
      },
      {
        title: "Add the general notes",
        hint: "Press Note, click a clear space above the title block and type the notes.",
        body: "Notes carry what no dimension can: edge breaks, finish, heat treatment, the standard the drawing follows. Number them, keep them short, and write requirements, not suggestions (BREAK ALL SHARP EDGES, not edges may be deburred).",
        target: { selector: "button", name: "Note" },
        done: (d) => annotations(d, "note").length > 0,
        diagnose: (d) => (sheet(d) ? "No note yet." : "Create the drawing first."),
        demo: [
          {
            op: (c: DemoContext) =>
              editSheet(c, (s) => ({
                ...s,
                annotations: [...s.annotations, { type: "note", id: uid("n"), text: "NOTES\n1. BREAK ALL SHARP EDGES 0.2 X 45°.\n2. FINISH: CLEAR ANODISE.\n3. MATERIAL: {{material}}.", position: [25, 60] }],
              })),
          },
        ],
      },
      {
        title: "Record revision A",
        hint: "In Sheet properties, under Revisions, add a row: A, First release.",
        body: "The revision table is the drawing's history: each change gets a letter, a description and a date. A part made to revision A is only interchangeable with one made to B if the change says so.",
        target: { selector: "button", name: /revision/i },
        done: (d) => (sheet(d)?.revision_table ?? []).length > 0,
        diagnose: (d) => (sheet(d) ? "The revision table is empty." : "Create the drawing first."),
        demo: [{ op: (c: DemoContext) => editSheet(c, (s) => ({ ...s, revision_table: [...(s.revision_table ?? []), { rev: "A", description: "First release", date: new Date().toISOString().slice(0, 10), author: "" }] })) }],
      },
      {
        title: "Export the drawing",
        hint: "Open Export at the top right: PDF (all sheets), SVG (this sheet) or DXF R12.",
        body: "Send PDF to people: it prints at scale and nobody can edit it by accident. DXF is for a laser cutter or CAM program (1:1 geometry), SVG for documentation and the web. Export from a saved version, so the file and the drawing in the document cannot drift apart.",
        target: { selector: "button", name: "Export" },
        kind: "read",
        done: () => false,
      },
      {
        title: "Keep a version",
        hint: "Open Versions & history from the right-hand rail and save a version called Rev A.",
        body: "A version is a snapshot of the whole document: model, drawing and BOM together. Release revision A as a version, and make the next change on a branch; a design review compares the branch with the version before it is merged.",
        target: { selector: "[data-dock-button]", name: /Versions/, side: "left" },
        done: (_d, ui) => ui.visible({ selector: '[data-dock-panel="versions"]' }),
        demo: [{ command: "panel.versions" }],
      },
    ],
  },
  // ---------------------------------------------------------------- 6
  {
    id: "drw-bom",
    title: "A BOM table and balloons",
    summary: "List an assembly's parts in a BOM with part numbers, put the BOM on a drawing and balloon each part.",
    minutes: 10,
    track: "drawings",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["drw-first", "asm-insert"],
    tools: ["bom", "drawing"],
    steps: [
      {
        title: "Model a bracket and a pin",
        hint: "Bracket: an 80 × 50 mm plate, 10 mm thick, with two 8 mm holes. Pin: an 8 mm circle beside it, extruded 30 mm. Name both parts.",
        body: "The BOM lists parts, so each part needs a good name. Two instances of the pin will count as quantity 2 of one line.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => partProps(d).filter((p) => p.name === "Bracket" || p.name === "Pin").length >= 2,
        diagnose: (d) => `Named parts so far: ${partProps(d).map((p) => p.name).filter(Boolean).join(", ") || "none"}. Name the parts Bracket and Pin.`,
        demo: [
          ...bracketDemo().slice(0, 3),
          { tool: "create_sketch", args: { plane: "plane:top", name: "Pin sketch", entities: [{ type: "circle", id: "pin", center: [0, 60], diameter: 8 }] } },
          { tool: "add_extrude", args: { profiles: ["${3.regions.0.ref}"], depth: 30, name: "Pin" } },
          { tool: "set_part", args: { part: "${4.feature.id}", name: "Pin" } },
        ],
      },
      {
        title: "Assemble one bracket and two pins",
        hint: "Add an Assembly tab named Bracket kit; insert Bracket once and Pin twice.",
        body: "The BOM is generated from an assembly: what is inserted, and how many times. Whatever is not in the assembly is not on the BOM.",
        target: { selector: "button", name: ADD_ELEMENT },
        needsKernel: true,
        done: (d) => asmInstances(d).length >= 3,
        demo: [
          { tool: "create_tab", args: { type: "assembly", name: "Bracket kit" } },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: asmTab(c.doc)?.id ?? "Bracket kit", part_studio: c.tab, part: "Bracket", name: "Bracket" }) },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: asmTab(c.doc)?.id ?? "Bracket kit", part_studio: c.tab, part: "Pin", name: "Pin 1", placement: "beside" }) },
          { tool: "insert_instance", args: (c: DemoContext) => ({ tab: asmTab(c.doc)?.id ?? "Bracket kit", part_studio: c.tab, part: "Pin", name: "Pin 2", placement: "beside" }) },
        ],
      },
      {
        title: "Make the bill of materials",
        hint: "Add element (+ beside Document), BOM, and pick Bracket kit.",
        body: "One line per part (and configuration), with the quantity, material and mass worked out from the model. Mass needs a material on each part; without one the column stays empty.",
        target: { selector: "button", name: ADD_ELEMENT },
        done: (d) => !!bomTab(d),
        demo: [{ tool: "create_bom", args: (c: DemoContext) => ({ assembly: asmTab(c.doc)?.id ?? "Bracket kit" }) }],
      },
      {
        title: "Give each part a number",
        hint: "In the BOM, type BR-100 as the bracket's part number and PN-008 for the pin; mark the pin Purchased.",
        body: "Part numbers are what purchasing and stores use; names are for people. Mark bought parts (pins, screws, bearings) as purchased, so they are ordered, not made, and their vendor and cost can be filled in.",
        target: { selector: ".tab[data-tab-id]", name: /^BOM/, side: "right" },
        done: (d) => bomProps(d).filter((p) => p.part_number).length >= 2,
        diagnose: (d) => (bomTab(d) ? `${bomProps(d).filter((p) => p.part_number).length} of 2 part numbers set.` : "Make the BOM first."),
        demo: [
          { tool: "set_bom_properties", args: (c: DemoContext) => ({ tab: bomTab(c.doc)?.id ?? "BOM", part: "Bracket", properties: { part_number: "BR-100", material: "Aluminium 6061" } }) },
          { tool: "set_bom_properties", args: (c: DemoContext) => ({ tab: bomTab(c.doc)?.id ?? "BOM", part: "Pin", properties: { part_number: "PN-008", purchased: true, material: "Steel" } }) },
        ],
      },
      addDrawingTab,
      createDrawing,
      {
        title: "Put the BOM table on the sheet",
        hint: "Press BOM table in the drawing toolbar.",
        body: "The table is generated from the BOM tab (item, part number, name, quantity, material), so it changes when the assembly does. Put it above the title block or in the top-right corner, where readers expect it.",
        target: { selector: "button", name: "BOM table" },
        done: (d) => annotations(d, "bom_table").length > 0,
        diagnose: (d) => (bomTab(d) ? "No BOM table on the sheet yet." : "Make the BOM tab first."),
        demo: [{ click: { selector: "button", name: "BOM table" } }],
      },
      {
        title: "Balloon each part",
        hint: "Press Balloon, click the bracket in the Front view, then the pin; each balloon takes its part's item number.",
        body: "A balloon ties a part on the drawing to its line in the BOM table by item number. One balloon per part, on the view where the part is easiest to see, with the leader ending on the part (a dot), not on an edge.",
        target: { selector: "button", name: "Balloon" },
        done: (d) => annotations(d, "balloon").length >= 2,
        diagnose: (d) => `${annotations(d, "balloon").length} of 2 balloons.`,
        demo: [
          {
            op: (c: DemoContext) =>
              editSheet(c, (s) => {
                const b = baseOf(s);
                const k = b.scale ?? 1;
                // View-local points (the Top view of both parts: the bounding box centre is at y = 19.5 mm).
                const on = (x: number, y: number): P2 => [x, y - 19.5];
                const balloon = (item: string, p: P2, dx: number): Annotation => ({ type: "balloon", id: uid(`b${item}`), item, position: [b.position[0] + k * p[0] + dx, b.position[1] + k * p[1] + 18], attach: { view: b.id, target: { point: p } } });
                return { ...s, annotations: [...s.annotations, balloon("1", on(-30, -15), -20), balloon("2", on(0, 60), 20)] };
              }),
          },
        ],
      },
    ],
  },
  // ---------------------------------------------------------------- 7
  {
    id: "drw-section-measure",
    title: "Section view, measure and mass",
    summary: "Cut the model open with a section view, measure it, and give it a material to get its mass.",
    minutes: 6,
    track: "drawings",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["drawing"],
    steps: [
      modelBracket(),
      {
        title: "Open the Section panel",
        hint: "Click Section on the right-hand rail.",
        body: "A section view cuts the model on screen with a plane, so you can see inside: wall thicknesses, bores, how parts fit in an assembly.",
        target: { selector: "[data-dock-button]", name: "Section", side: "left" },
        done: (d, ui) => ui.visible({ selector: '[data-dock-panel="section"]' }) || !!section(d)?.on,
        demo: [{ click: { selector: "[data-dock-button]", name: "Section" } }],
      },
      {
        title: "Cut through the bore",
        hint: "Pick the Y axis as the plane (the Front plane through the origin) and turn the section on.",
        body: "The plane through the bore's axis shows the plate, the boss and the 12 mm bore in one cut, with the cut faces filled. Offset moves the plane; Flip keeps the other half.",
        target: { selector: '[data-dock-panel="section"]', side: "left" },
        needsKernel: true,
        done: (d) => !!section(d)?.on && section(d)?.source?.axis === "y",
        demo: [
          {
            op: (c: DemoContext) => ({
              op: "set_entry",
              tab: c.tab,
              collection: "section_views",
              id: "active",
              value: {
                source: { kind: "axis", axis: "y" },
                offset: 0,
                flip: false,
                keep_other: false,
                cap: { on: true, hatch: true, opacity: 1, color: "body" },
                scope: { kind: "all" },
                ghost: { on: false, opacity: 0.15 },
                on: true,
              },
            }),
          },
        ],
      },
      {
        title: "A view, not a change",
        hint: "Rotate the view and look at the hatched cut faces.",
        body: "A section is view state saved with the tab: no feature is added, and STEP, STL and drawings are unaffected. Use it to check walls and fits; to show a section to a manufacturer, put a section view on the drawing.",
        kind: "read",
        done: () => false,
      },
      {
        title: "Measure between two faces",
        hint: "Click the bottom face, then Shift+click the top of the boss: the Measure card shows the distance (25 mm), and min, max and centre distances.",
        body: "Measure reads the exact model, not the mesh: use it to check a size before a drawing goes out, or a clearance in an assembly. A single face shows its area; a round face its diameter; a part its size.",
        target: { selector: "button", name: "Measure" },
        kind: "read",
        done: () => false,
      },
      {
        title: "Give the part a material",
        hint: "Right-click the part, choose Properties, set Material to Aluminium 6061 and press Done.",
        body: "Mass is the part's volume times its material's density, so it is only as right as the material. For 3D prints the density is lower than the plastic's (infill): enter it yourself.",
        target: { selector: "button", name: "Properties" },
        done: (d) => partProps(d).some((p) => !!p.material),
        diagnose: () => "The part has no material yet.",
        demo: [{ tool: "set_part", args: (c: DemoContext) => ({ part: feats(c.doc, "extrude").find((f) => f.name === "Plate")?.id ?? "Bracket", material: "Aluminium 6061" }) }],
      },
      {
        title: "Read its mass",
        hint: "Look at the Parts list: the mass is next to the part (and under its material in Properties).",
        body: "43 cm³ of aluminium 6061 at 2.70 g/cm³ is about 116 g. Mass properties feed the BOM's mass column and an assembly's centre of gravity; check them against a scale on the first real part.",
        kind: "read",
        done: () => false,
      },
    ],
  },
];
