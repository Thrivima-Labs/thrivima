/**
 * Track "Sheet metal": a lesson per tool (base, flange, corners, hem,
 * sketched bend, jog, convert, unfold and fold, flat pattern and DXF), two
 * lessons on the rules (a part that cannot be bent, the K-factor) and two
 * projects. Flanges and everything after them need the server's kernel: the
 * demos find the sheet's edges with sheet_metal_info, so they work on the
 * learner's own blank as well as the demo's.
 */
import type { Document, Feature } from "../../doc/types";
import type { CoachTarget, LessonUi } from "../coach";
import { count, feats, last, lastId, mm, param, regionCount, sketchEntities, sketchGeom } from "./checks";
import type { DemoCall, DemoContext, Lesson, LessonStep } from "./types";

// ---------------------------------------------------------------- targets

const SKETCH_ON_TOP: CoachTarget[] = [
  { selector: ".tree li", name: "Top", side: "right" },
  { selector: "button", name: "Sketch on Top" },
];
/** A Sheet metal menu entry: the item when the menu is open, else the menu, else More (the menu moves there on narrow screens). */
const smTool = (label: string): CoachTarget[] => [
  { selector: '[role="menuitem"]', name: label },
  { selector: "button", name: "Sheet metal" },
  { selector: "button", name: /^More/ },
];
const inTree = (name: RegExp): CoachTarget => ({ selector: ".tree li", name, side: "right" });
const FLAT_PANEL: CoachTarget = { selector: ".ps-flat-panel" };
const DFM_PANEL: CoachTarget = { selector: '[data-dock-panel="dfm"]' };
const flatOpen = (_d: Document, ui: LessonUi) => ui.visible(FLAT_PANEL);
const dfmOpen = (_d: Document, ui: LessonUi) => ui.visible(DFM_PANEL);

// ---------------------------------------------------------------- reading the document

const base = (d: Document) => last(d, "sheet_metal");
const num = (f: Feature | undefined, key: string): number | null => mm(param(f, key));
const hasProfile = (f: Feature | undefined) => f?.params.profiles?.t === "refs" && f.params.profiles.v.length > 0;
const refCount = (f: Feature | undefined, key: string) => Number(param(f, key) ?? 0);
const isRemove = (f: Feature) => f.params.operation?.t === "choice" && f.params.operation.v === "remove";
const cuts = (d: Document) => feats(d, "extrude").filter(isRemove).length;

/** The sheet's thickness and inside radius as the base says them (1.5 mm when it says something else, a variable or a gauge). */
function sheetSize(d: Document): { t: number; r: number } {
  const f = base(d);
  const gauge = param(f, "gauge");
  const table: Record<string, Record<string, [number, number]>> = {
    mild_steel: { "14": [1.897, 1.897], "16": [1.519, 1.519], "18": [1.214, 1.214] },
    aluminium_5052: { "14": [1.628, 1.628], "16": [1.29, 1.29], "18": [1.024, 1.024] },
  };
  const g = gauge && gauge !== "none" ? table[param(f, "material") ?? ""]?.[gauge] : undefined;
  if (g) return { t: g[0], r: g[1] };
  return { t: num(f, "thickness") ?? 1.5, r: num(f, "bend_radius") ?? 1.5 };
}

/** Holes in the blank's sketch: centre and radius, in the sketch's millimetres. */
function holesOf(f: Feature | undefined): { y: number; r: number }[] {
  const g = sketchGeom(f);
  if (!g) return [];
  const at = new Map(g.points.map((p) => [p.id, p]));
  return g.entities.filter((e) => e.type === "circle").map((e) => ({ y: at.get(String(e.center))?.y ?? 0, r: Number(e.r ?? 0) }));
}

/** Half the blank's height: the far long edge sits at +half (the demo's blanks are centred). */
function blankHalfHeight(f: Feature | undefined): number {
  const ys = sketchGeom(f)?.points.map((p) => p.y) ?? [];
  return ys.length ? Math.max(...ys) : 30;
}

// ---------------------------------------------------------------- demo helpers

interface FlangeEdge {
  ref: string;
  side: "a" | "b" | "flange";
  outline: boolean;
  length_mm: number;
  mid_mm: number[];
  along: number[];
}
const edgesIn = (r: unknown): FlangeEdge[] => (r as { parts?: { flange_edges?: FlangeEdge[] }[] } | undefined)?.parts?.[0]?.flange_edges ?? [];
/** The outer edges of the base on its fixed (top) side: where flanges start. */
const topEdges = (r: unknown) => edgesIn(r).filter((e) => e.side === "a" && e.outline);
/** The edge furthest along `axis` (0 x, 1 y, 2 z) in direction `sign`. */
const furthest = (es: FlangeEdge[], axis: number, sign: 1 | -1) => es.reduce<FlangeEdge | undefined>((b, e) => (!b || sign * e.mid_mm[axis] > sign * b.mid_mm[axis] ? e : b), undefined);
/** The two long edges of the base (along X). */
const longEdges = (r: unknown) => topEdges(r).filter((e) => Math.abs(e.along[0]) > 0.9);
const shortEdges = (r: unknown) => topEdges(r).filter((e) => Math.abs(e.along[1]) > 0.9);
/** A wall's free top edge, on its outer face: the highest flange edges, then the furthest out along `axis`. */
function wallTop(r: unknown, axis: number, sign: 1 | -1): string | undefined {
  const fl = edgesIn(r).filter((e) => e.side === "flange" && e.outline && Math.abs(e.along[axis]) < 0.1 && Math.abs(e.along[2]) < 0.1);
  const top = Math.max(...fl.map((e) => e.mid_mm[2]));
  return furthest(fl.filter((e) => e.mid_mm[2] > top - 0.01), axis, sign)?.ref;
}
const INFO: DemoCall = { tool: "sheet_metal_info", args: {} };

/** Sketch a centred rectangle (with holes) on Top and make it a Sheet metal base: one undo step. */
function blank(w: number, h: number, rules: Record<string, unknown>, holes: { id: string; at: [number, number]; d: number }[] = []): DemoCall[] {
  return [
    {
      tool: "create_sketch",
      args: { plane: "plane:top", name: "Blank", entities: [{ type: "rectangle", id: "blank", center: [0, 0], width: w, height: h, fixed: true }, ...holes.map((x) => ({ type: "circle", id: x.id, center: x.at, diameter: x.d }))] },
    },
    { tool: "add_sheet_metal", args: { profiles: ["${0.regions.0.ref}"], name: "Sheet metal base", ...rules } },
  ];
}
const T15 = { thickness: "1.5 mm", bend_radius: "1.5 mm" };

/** The newest feature of `kind`, edited with these parameters (one undo step). */
const edit = (kind: string, params: Record<string, unknown>): DemoCall => ({ tool: "edit_feature", args: (c: DemoContext) => ({ feature: lastId(c, kind), params }) });
const rules = (args: Record<string, unknown>): DemoCall => ({ tool: "set_sheet_metal_rules", args });

const blankStep = (title: string, hint: string, body: string, demo: DemoCall[], extra: Partial<LessonStep> = {}): LessonStep => ({
  title,
  hint,
  body,
  target: SKETCH_ON_TOP,
  done: (d) => hasProfile(base(d)),
  diagnose: (d) => (count(d, "sketch") === 0 ? "Start with a sketch on Top: a closed rectangle." : hasProfile(base(d)) ? null : "The sketch is there: now choose Sheet metal base in the Sheet metal menu and click the rectangle."),
  demo,
  ...extra,
});

const flatStep = (title: string, body: string, hint = "Open the Sheet metal menu and choose Flat pattern."): LessonStep => ({
  title,
  hint,
  body,
  target: smTool("Flat pattern"),
  done: flatOpen,
  diagnose: (d, ui) => (flatOpen(d, ui) ? null : "The Flat pattern panel is not open: Sheet metal menu, then Flat pattern."),
  demo: [{ command: "sheet.flatPattern" }],
});

// ---------------------------------------------------------------- the lessons

export const LESSONS: Lesson[] = [
  // ---------------------------------------------------------------- 1
  {
    id: "sm-base",
    title: "Sheet metal base: thickness, radius and K",
    summary: "Turn a sketch into a sheet-metal blank, choose a material and gauge, and see its flat pattern.",
    minutes: 6,
    track: "sheet-metal",
    level: 1,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["first-part"],
    tools: ["sheet_metal"],
    steps: [
      {
        title: "Sketch the blank on Top",
        hint: "Start a sketch on Top, draw a 120 × 80 mm rectangle and press Finish sketch.",
        body: "Sheet metal starts from the outline of its main face, drawn at the part's outside size. Holes and cut-outs go in the same sketch: the laser cuts them while the sheet is still flat.",
        target: SKETCH_ON_TOP,
        done: (d) => feats(d, "sketch").some((f) => regionCount(f) > 0),
        diagnose: (d) => (count(d, "sketch") ? "The sketch has no closed region yet: close the rectangle." : "Start a sketch on Top first."),
        demo: [{ tool: "create_sketch", args: { plane: "plane:top", name: "Blank", entities: [{ type: "rectangle", id: "blank", center: [0, 0], width: 120, height: 80, fixed: true }] } }],
      },
      {
        title: "Make it sheet metal",
        hint: "Open the Sheet metal menu, choose Sheet metal base, click the rectangle, set Thickness 1.5 mm and Bend radius 1.5 mm, then press Done.",
        body: "The base makes a plate of constant thickness and holds the part's rules: thickness, inside bend radius and K-factor. Every flange and bend reads them, so one change here updates every bend and the flat pattern.",
        target: smTool("Sheet metal base"),
        done: (d) => hasProfile(base(d)),
        diagnose: (d) => (count(d, "sheet_metal") ? "The Sheet metal base has no region: edit it and click the rectangle." : "No Sheet metal base yet: Sheet metal menu, then Sheet metal base."),
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: lastId(c, "sketch") }) },
          { tool: "add_sheet_metal", args: { profiles: ["${0.regions.0.ref}"], name: "Sheet metal base", ...T15 } },
        ],
      },
      {
        title: "Choose a material and gauge",
        hint: "Edit Sheet metal base: set Material to Mild steel and Gauge to 16, then press Done.",
        body: "A gauge is a thickness from a table, and the tables differ by material: 16 gauge is 1.52 mm in mild steel but 1.29 mm in 5052 aluminium. Choosing one sets thickness, bend radius and K together. On drawings and quotes write the thickness in millimetres, because a gauge number alone is ambiguous.",
        target: inTree(/Sheet metal base/),
        done: (d) => param(base(d), "gauge") === "16" && param(base(d), "material") === "mild_steel",
        diagnose: (d) => (param(base(d), "material") !== "mild_steel" ? "Set Material to Mild steel first: the Gauge list appears once a material is chosen." : "Now set Gauge to 16."),
        demo: [edit("sheet_metal", { material: "mild_steel", gauge: "16" })],
      },
      {
        kind: "read",
        title: "One radius, everywhere",
        hint: "Look at Bend radius and K-factor in the dialog: the gauge filled them in.",
        body: "Use one inside bend radius for the whole part, so the shop bends it with one punch and die. A radius of about one thickness suits mild steel and 5052 aluminium; stainless wants 1 to 2 times the thickness, and 6061-T6 cracks unless the radius is 3 to 6 times it, so bend 5052-H32 instead. Protolabs bends about 95 percent of parts with a 0.76 mm radius.",
        done: () => false,
      },
      flatStep(
        "Open the flat pattern",
        "The flat pattern is the blank the laser cuts. With no bends it is just the rectangle; every flange you add grows it by the flange length less the bend deduction, which the next lessons show.",
      ),
    ],
  },
  // ---------------------------------------------------------------- 2
  {
    id: "sm-flange",
    title: "Edge flanges: length, position and offsets",
    summary: "Bend a wall up from an edge, see where the material goes, and make a partial flange with bend relief.",
    minutes: 8,
    track: "sheet-metal",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-base"],
    tools: ["flange"],
    steps: [
      blankStep(
        "Start from a 100 × 60 mm blank",
        "Sketch a 100 × 60 mm rectangle on Top and make it a Sheet metal base, 1.5 mm thick with a 1.5 mm bend radius.",
        "A rectangle is enough to learn flanges on. Its outline is the part's outside size, which matters in the position step below.",
        blank(100, 60, T15),
      ),
      {
        title: "Flange the far long edge",
        hint: "Choose Edge flange in the Sheet metal menu, click the top edge of the far long side, set Length 20 mm and press Done.",
        body: "A flange bends a wall up from an edge. Its length is measured outside, from the virtual sharp: the corner the two outside faces would make with no radius. That is the number a drawing shows and a shop checks with a caliper. Angle is the bend angle: 90 degrees for a wall, more for an open hood.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => count(d, "flange") > 0,
        diagnose: () => "No flange yet: Edge flange, then click a top edge of the blank.",
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: [furthest(longEdges(c.results[0]), 1, 1)?.ref], length: "20 mm", name: "Flange" }) }],
      },
      {
        title: "Try Material outside",
        hint: "Double-click Flange in the feature list, set Position to Material outside and press Done.",
        body: "Position says where the wall sits against the edge you picked. Material inside keeps the outer size equal to the sketch: use it when you drew the outside of an enclosure. Material outside puts the wall's inner face on the edge, so the part grows by one thickness. Bend outside starts the bend at the edge and grows it by thickness plus radius.",
        target: inTree(/^Flange/),
        done: (d) => param(last(d, "flange"), "position") === "material_outside",
        diagnose: (d) => `Position is ${param(last(d, "flange"), "position") ?? "not set"}: set it to Material outside.`,
        demo: [edit("flange", { position: "material_outside" })],
      },
      {
        title: "A partial flange with offsets",
        hint: "Edit Flange again: set Extent to Offsets, Start offset 15 mm and End offset 15 mm.",
        body: "Offsets stop the flange short of the edge's ends. Where a bend ends inside the sheet, the metal beside it has nowhere to go and tears, so Thrivima cuts a bend relief at each end: a slot at least one thickness wide that runs just past the bend, set by Bend relief on the base.",
        target: inTree(/^Flange/),
        done: (d) => param(last(d, "flange"), "extent") === "offsets" && (num(last(d, "flange"), "start_offset") ?? 0) > 0,
        diagnose: (d) => (param(last(d, "flange"), "extent") !== "offsets" ? "Set Extent to Offsets." : "Give the flange a start offset greater than 0 mm."),
        demo: [edit("flange", { extent: "offsets", start_offset: "15 mm", end_offset: "15 mm" })],
      },
      flatStep(
        "Read the bend table",
        "The panel shows the blank with its bend line, the reliefs at the flange's ends, and the bend table: direction, angle, radius, K and allowance. The flat size already includes every bend.",
      ),
    ],
  },
  // ---------------------------------------------------------------- 3
  {
    id: "sm-corners",
    title: "Corners and corner relief",
    summary: "Flange four edges at once, see why a corner with no relief tears, and fix it.",
    minutes: 8,
    track: "sheet-metal",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange"],
    tools: ["flange", "sheet_metal"],
    steps: [
      blankStep(
        "Start from a 120 × 80 mm blank",
        "Sketch a 120 × 80 mm rectangle on Top and make it a Sheet metal base, 1.5 mm thick.",
        "This becomes an open tray: a floor with four walls that meet at the corners.",
        blank(120, 80, T15),
      ),
      {
        title: "Four walls, closed corners",
        hint: "Choose Edge flange, click the top edges of all four sides, set Length 25 mm and Corners to Closed, then press Done.",
        body: "Edges picked in one flange meet at corners. Open leaves a gap as wide as the bend. Closed runs one wall past the other, leaving the small Corner gap so they don't rub and a welder can fill it. Mitred meets the walls at 45 degrees. Open corners are the cheapest; close them when the box must keep out dust or be welded.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => refCount(last(d, "flange"), "edges") >= 4,
        diagnose: (d) => (count(d, "flange") ? `The flange has ${refCount(last(d, "flange"), "edges")} edges: pick all four top edges in one flange.` : "No flange yet: Edge flange, then the four top edges."),
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: topEdges(c.results[0]).map((e) => e.ref), length: "25 mm", corner: "closed", name: "Walls" }) }],
      },
      {
        title: "Take the corner relief away",
        hint: "Open the Sheet metal menu, choose Sheet-metal rules and set Corner relief to None.",
        body: "Where two bends meet, the corner of the blank is caught between them. With nothing cut away it has nowhere to go: it tears, or bulges out of the corner. This step makes that mistake on purpose.",
        target: smTool("Sheet-metal rules"),
        needsKernel: true,
        done: (d) => param(base(d), "corner_relief") === "none",
        diagnose: (d) => `Corner relief is ${param(base(d), "corner_relief") ?? "square"}: set it to None in the sheet-metal rules.`,
        demo: [rules({ corner_relief: "none" })],
      },
      flatStep("Read the warnings", "Each corner now has a warning: the corner of the base is caught between two bends and tears when folded. Thrivima checks every bend this way, and each warning says what to change."),
      {
        title: "Fix it with round relief",
        hint: "In Sheet-metal rules set Corner relief to Round and Corner relief size to 2 mm.",
        body: "Corner relief cuts the trapped corner out of the blank. Square relief is the cheapest to program; round relief, a hole at the corner, spreads the stress and looks neater; tear relief is a cut with no gap, for thin, soft sheet. Make it at least a thickness across, and never less than 0.76 mm.",
        target: smTool("Sheet-metal rules"),
        done: (d) => ["round", "square", "tear"].includes(param(base(d), "corner_relief") ?? ""),
        diagnose: () => "Corner relief is still None: pick Round (or Square, or Tear).",
        demo: [rules({ corner_relief: "round", corner_relief_size: "2 mm" })],
      },
      {
        title: "Try open corners",
        hint: "Double-click Walls in the feature list and set Corners to Open.",
        body: "Open corners need no welding and leave room for the bends. Watch the flat: it hardly changes, but the walls no longer overlap at the corners. Choose by what the box must do, not by habit.",
        target: inTree(/^Walls/),
        done: (d) => param(last(d, "flange"), "corner") === "open",
        diagnose: (d) => `Corners is ${param(last(d, "flange"), "corner") ?? "not set"}: set it to Open.`,
        demo: [edit("flange", { corner: "open" })],
      },
    ],
  },
  // ---------------------------------------------------------------- 4
  {
    id: "sm-hem",
    title: "Hems: safe, stiff edges",
    summary: "Fold a flange's edge back on itself, inside or out, and size it so it can be made.",
    minutes: 6,
    track: "sheet-metal",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange"],
    tools: ["hem"],
    steps: [
      blankStep("Start from a 100 × 60 mm blank", "Sketch a 100 × 60 mm rectangle on Top and make it a Sheet metal base, 1.5 mm thick.", "A hem goes on a free edge, so the blank first needs a wall.", blank(100, 60, T15)),
      {
        title: "Add a 20 mm flange",
        hint: "Choose Edge flange, click the top edge of the far long side, set Length 20 mm and press Done.",
        body: "The flange's top edge is a raw laser-cut edge: sharp to handle, and a thin wall flexes there. A hem fixes both.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => count(d, "flange") > 0,
        diagnose: () => "No flange yet: Edge flange, then the far top edge.",
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: [furthest(longEdges(c.results[0]), 1, 1)?.ref], length: "20 mm", name: "Flange" }) }],
      },
      {
        title: "Hem the top of the flange",
        hint: "Choose Hem, click the flange's outer top edge, set Length 9 mm and Gap 0.75 mm, then press Done.",
        body: "A hem folds the edge back 180 degrees. Length is the return, the folded-back strip; Gap is the opening inside the fold. A return of about 6 times the thickness gives the brake something to press; here 6 × 1.5 = 9 mm.",
        target: smTool("Hem"),
        done: (d) => count(d, "hem") > 0,
        diagnose: () => "No hem yet: Hem, then the outer top edge of the flange.",
        demo: [INFO, { tool: "add_hem", args: (c: DemoContext) => ({ edges: [wallTop(c.results[0], 1, 1)], length: "9 mm", gap: "0.75 mm", name: "Hem" }) }],
      },
      {
        title: "Fold it to the inside",
        hint: "Double-click Hem in the feature list, tick Flip and press Done.",
        body: "Flip folds the return to the other face of the wall. An inside hem keeps the outside clean, but it takes room inside the box: check that it clears boards, cables and fasteners.",
        target: inTree(/^Hem/),
        done: (d) => param(last(d, "hem"), "flip") === "true",
        diagnose: () => "The hem still folds outwards: tick Flip.",
        demo: [edit("hem", { flip: true })],
      },
      {
        kind: "read",
        title: "Hem sizes that can be made",
        hint: "Compare your Gap and Length with these rules.",
        body: "Keep the inside of a hem at least one thickness across, make the return about 6 times the thickness, and never close it completely: leave an opening of at least a quarter of the thickness. A closed hem, Gap 0, is flattened in a second hit and cracks aluminium and stainless along the fold.",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 5
  {
    id: "sm-sketched-bend",
    title: "Sketched bend: fold along any line",
    summary: "Bend a flat sheet along a sketched line, choose which side moves, and keep holes clear of the bend.",
    minutes: 7,
    track: "sheet-metal",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange"],
    tools: ["sketched_bend"],
    steps: [
      blankStep(
        "A blank with a hole near one end",
        "Sketch a 120 × 80 mm rectangle on Top with a 6 mm circle 28 mm above the centre, and make it a Sheet metal base, 1.5 mm thick.",
        "The hole is on the part that will fold up. Holes that move with a bend stay round only when they keep clear of it.",
        blank(120, 80, T15, [{ id: "hole", at: [0, 28], d: 6 }]),
      ),
      {
        title: "Sketch the bend line",
        hint: "Click the top face of the sheet, press Sketch, draw a line right across it 15 mm above the centre, and press Finish sketch.",
        body: "A sketched bend folds along a line anywhere on a flat face, not only at an edge. Draw it all the way across the face: a line that stops short leaves the bend nowhere to end.",
        target: { selector: "button", name: "Line" },
        needsKernel: true,
        done: (d) => count(d, "sketch") >= 2 && sketchEntities(d, "line") >= 5,
        diagnose: (d) => (count(d, "sketch") < 2 ? "Start a second sketch on the sheet's top face." : "Draw one line across the whole face."),
        demo: [
          INFO,
          {
            tool: "create_sketch",
            args: (c: DemoContext) => {
              const flat = (c.results[0] as { parts?: { flat?: { min: number[]; max: number[] } }[] }).parts?.[0]?.flat;
              return { plane: `face:${lastId(c, "sheet_metal")}.end`, name: "Bend line", entities: [{ type: "line", id: "bend", from: [flat?.min[0] ?? -60, 15], to: [flat?.max[0] ?? 60, 15] }] };
            },
          },
        ],
      },
      {
        title: "Add the Sketched bend",
        hint: "Choose Sketched bend, click the line, leave Angle at 90 deg and press Done.",
        body: "The smaller side folds up and the larger side stays put. Position says where the bend sits on the line: Centreline puts the line in the middle of the bend; Material inside and Material outside put a face of the wall on it, as with flanges.",
        target: smTool("Sketched bend"),
        done: (d) => count(d, "sketched_bend") > 0,
        diagnose: () => "No sketched bend yet: Sketched bend, then click the line.",
        demo: [
          {
            tool: "add_sketched_bend",
            args: (c: DemoContext) => {
              const line = sketchGeom(last(c.doc, "sketch"))?.entities.find((e) => e.type === "line")?.id ?? "bend";
              return { line: [`sline:${lastId(c, "sketch")}:${line}`], angle: "90 deg", name: "Bend" };
            },
          },
        ],
      },
      {
        title: "Bend it the other way",
        hint: "Double-click Bend in the feature list, tick Flip and press Done.",
        body: "Flip bends away from the sketch side instead of towards it. Flip fixed side swaps which side stays put, which matters when the larger side is the one that must move, or when the part is drawn in an assembly.",
        target: inTree(/^Bend/),
        done: (d) => param(last(d, "sketched_bend"), "flip") === "true",
        diagnose: () => "The bend still goes up: tick Flip.",
        demo: [edit("sketched_bend", { flip: true })],
      },
      {
        kind: "read",
        title: "Where a sketched bend belongs",
        hint: "Look at the hole: it folded with the sheet and stayed round.",
        body: "Use sketched bends for brackets bent in the middle, Z shapes and tabs inside a cut-out. Keep holes at least 2.5 thicknesses plus the radius from the bend, or 4 thicknesses if your shop asks, and bend across the rolling grain where you can.",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 6
  {
    id: "sm-jog",
    title: "Jog: a step in one go",
    summary: "Offset part of a sheet with two opposite bends, and fix a jog too short to bend.",
    minutes: 7,
    track: "sheet-metal",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-sketched-bend"],
    tools: ["jog"],
    steps: [
      blankStep("Start from a 120 × 60 mm blank", "Sketch a 120 × 60 mm rectangle on Top and make it a Sheet metal base, 1.5 mm thick.", "A jog lifts part of a flat sheet up by a small step: a mounting foot, or a lip that sits over a mating panel.", blank(120, 60, T15)),
      {
        title: "Sketch the jog line",
        hint: "Click the sheet's top face, press Sketch, draw a line right across it 10 mm below the centre, then Finish sketch.",
        body: "Like a sketched bend, a jog starts from a line across a flat face. The smaller side moves.",
        target: { selector: "button", name: "Line" },
        needsKernel: true,
        done: (d) => count(d, "sketch") >= 2 && sketchEntities(d, "line") >= 5,
        diagnose: (d) => (count(d, "sketch") < 2 ? "Start a second sketch on the sheet's top face." : "Draw one line across the whole face."),
        demo: [
          INFO,
          {
            tool: "create_sketch",
            args: (c: DemoContext) => {
              const flat = (c.results[0] as { parts?: { flat?: { min: number[]; max: number[] } }[] }).parts?.[0]?.flat;
              return { plane: `face:${lastId(c, "sheet_metal")}.end`, name: "Jog line", entities: [{ type: "line", id: "jog", from: [flat?.min[0] ?? -60, -10], to: [flat?.max[0] ?? 60, -10] }] };
            },
          },
        ],
      },
      {
        title: "Add an 8 mm jog",
        hint: "Choose Jog, click the line, set Offset to 8 mm and press Done.",
        body: "A jog is two opposite bends close together. Offset is the height of the step; Measured outside takes it between the outer faces of the two flats, Inside between the inner ones, and Same side from one face to the matching face.",
        target: smTool("Jog"),
        done: (d) => count(d, "jog") > 0,
        diagnose: () => "No jog yet: Jog, then click the line.",
        demo: [
          {
            tool: "add_jog",
            args: (c: DemoContext) => {
              const line = sketchGeom(last(c.doc, "sketch"))?.entities.find((e) => e.type === "line")?.id ?? "jog";
              return { line: [`sline:${lastId(c, "sketch")}:${line}`], offset: "8 mm", name: "Jog" };
            },
          },
        ],
      },
      flatStep("Read the warning", "The flat strip between the two bends is only 5 mm: under the 2.5 t + r minimum, so the brake has nothing to hold for the second bend. Small jogs need special offset tooling, or a taller step."),
      {
        title: "Make the step 12 mm",
        hint: "Double-click Jog in the feature list, set Offset to 12 mm and press Done.",
        body: "The strip between the bends is now 9 mm, more than 4 thicknesses, and the warning goes. Shops hold a jog's height to about plus or minus 0.3 mm, so don't dimension a fit on it any tighter.",
        target: inTree(/^Jog/),
        done: (d) => (num(last(d, "jog"), "offset") ?? 0) >= 10,
        diagnose: (d) => `Offset is ${param(last(d, "jog"), "offset") ?? "not set"}: make it at least 10 mm so the strip between the bends is long enough.`,
        demo: [edit("jog", { offset: "12 mm" })],
      },
    ],
  },
  // ---------------------------------------------------------------- 7
  {
    id: "sm-convert",
    title: "Convert a solid to sheet metal",
    summary: "Model an enclosure as a shelled box, then turn it into sheet metal with bends and rips.",
    minutes: 7,
    track: "sheet-metal",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-base"],
    tools: ["convert_sheet_metal"],
    steps: [
      {
        title: "Model an 80 × 50 × 30 mm box",
        hint: "Sketch an 80 × 50 mm rectangle on Top and extrude it 30 mm.",
        body: "Sometimes it is easier to think in solids: model the outside of the enclosure first, then make it sheet.",
        target: SKETCH_ON_TOP,
        done: (d) => count(d, "extrude") > 0,
        diagnose: (d) => (count(d, "sketch") ? "Now extrude the rectangle 30 mm." : "Start with a sketch on Top."),
        demo: [
          { tool: "create_sketch", args: { plane: "plane:top", name: "Box sketch", entities: [{ type: "rectangle", id: "box", center: [0, 0], width: 80, height: 50, fixed: true }] } },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: "30 mm", name: "Box" } },
        ],
      },
      {
        title: "Shell it open at the top",
        hint: "Choose Shell, click the top face, set Thickness 1.5 mm and press Done.",
        body: "Convert needs walls of one constant thickness: exactly what Shell makes. The thickness becomes the sheet's thickness.",
        target: { selector: "button", name: "Shell" },
        done: (d) => count(d, "shell") > 0,
        diagnose: () => "No shell yet: Shell, then click the top face.",
        demo: [{ tool: "add_shell", args: (c: DemoContext) => ({ faces: [`face:${lastId(c, "extrude")}.end`], thickness: "1.5 mm", name: "Shell" }) }],
      },
      {
        title: "Convert to sheet metal",
        hint: "Choose Convert to sheet metal, click the inside of the floor as the fixed face, set Bend radius 1.5 mm and press Done.",
        body: "Sharp edges between the floor and the walls become bends with the inside radius you give. The vertical corners, where two walls meet, can't both be bends: they are ripped open with corner relief so the box unfolds.",
        target: smTool("Convert to sheet metal"),
        needsKernel: true,
        done: (d) => count(d, "convert_sheet_metal") > 0,
        diagnose: () => "Nothing converted yet: Convert to sheet metal, then the inside of the floor.",
        demo: [{ tool: "add_convert_sheet_metal", args: (c: DemoContext) => ({ fixed_face: [`face:${lastId(c, "shell")}.offset.${lastId(c, "extrude")}.start`], bend_radius: "1.5 mm", name: "Convert" }) }],
      },
      flatStep("See it flat", "Four bends, four ripped corners, and a cross-shaped blank. The fixed face stays where it is; everything else unfolds around it."),
      {
        title: "Change the K-factor",
        hint: "Open the Sheet metal menu, choose Sheet-metal rules and set K-factor to 0.4.",
        body: "A converted part keeps three rules: thickness, bend radius and K-factor. They live on the Convert feature, and every bend follows them. Watch the flat get slightly smaller.",
        target: smTool("Sheet-metal rules"),
        done: (d) => Number(param(last(d, "convert_sheet_metal"), "k_factor")) === 0.4,
        diagnose: (d) => `K-factor is ${param(last(d, "convert_sheet_metal"), "k_factor") ?? "0.44"}: set it to 0.4.`,
        demo: [rules({ k_factor: 0.4 })],
      },
    ],
  },
  // ---------------------------------------------------------------- 8
  {
    id: "sm-unfold-fold",
    title: "Unfold, cut across bends, fold",
    summary: "Lay a part flat, cut slots that cross its bends, and fold it back with the cuts.",
    minutes: 9,
    track: "sheet-metal",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange"],
    tools: ["unfold", "fold"],
    steps: [
      blankStep("Start from an 80 × 50 mm blank", "Sketch an 80 × 50 mm rectangle on Top and make it a Sheet metal base, 1.5 mm thick.", "This becomes a channel whose bends get slots cut across them.", blank(80, 50, T15)),
      {
        title: "Flange both long edges",
        hint: "Choose Edge flange, click the top edges of both long sides, set Length 25 mm and press Done.",
        body: "Two walls make a U channel. Each has a bend: the place a slot can't be cut properly once the part is folded.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => refCount(last(d, "flange"), "edges") >= 2,
        diagnose: (d) => (count(d, "flange") ? "Pick both long edges in the one flange." : "No flange yet: Edge flange, then both long edges."),
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: longEdges(c.results[0]).map((e) => e.ref), length: "25 mm", name: "Walls" }) }],
      },
      {
        title: "Unfold it",
        hint: "Open the Sheet metal menu and choose Unfold.",
        body: "Unfold lays the part flat in the feature list. Features after it see the flat sheet, so a cut can cross a bend line as easily as a flat face.",
        target: smTool("Unfold"),
        done: (d) => count(d, "unfold") > 0,
        diagnose: () => "Nothing unfolded yet: Sheet metal menu, then Unfold.",
        demo: [{ tool: "add_unfold", args: {} }],
      },
      {
        title: "Sketch three slots across a bend",
        hint: "Sketch on the flat's top face: three 5 × 16 mm rectangles centred on one bend line, 20 mm apart.",
        body: "In the flat, the bend is the strip between its two dashed extent lines. A slot across it becomes a vent that wraps round the corner once folded.",
        target: { selector: "button", name: "Rectangle" },
        done: (d) => count(d, "sketch") >= 2 && regionCount(last(d, "sketch")) >= 3,
        diagnose: (d) => (count(d, "sketch") < 2 ? "Start a sketch on the flat's top face." : "Draw three closed rectangles across the bend."),
        demo: [
          {
            tool: "create_sketch",
            args: (c: DemoContext) => {
              // The bend line of a material-inside flange on the edge at y = h/2: h/2 - (t + r) + BA/2.
              const { t, r } = sheetSize(c.doc);
              const y = blankHalfHeight(last(c.doc, "sketch")) - (t + r) + (Math.PI / 4) * (r + 0.44 * t);
              const slot = (id: string, x: number) => ({ type: "rectangle", id, center: [x, Math.round(y * 100) / 100], width: 5, height: 16 });
              return { plane: `face:${lastId(c, "unfold")}.top`, name: "Slots", entities: [slot("s1", -20), slot("s2", 0), slot("s3", 20)] };
            },
          },
        ],
      },
      {
        title: "Cut them through",
        hint: "Extrude the three slots with Remove and Through all.",
        body: "Cuts made flat keep their flat shape in the flat pattern: the laser cuts exactly this outline.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => cuts(d) > 0,
        diagnose: () => "No cut yet: Extrude, pick the slots, set Remove and Through all.",
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: lastId(c, "sketch") }) },
          { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}", "${0.regions.1.ref}", "${0.regions.2.ref}"], operation: "remove", end: "through_all", name: "Slots" } },
        ],
      },
      {
        title: "Fold it back",
        hint: "Open the Sheet metal menu and choose Fold.",
        body: "Fold carries the cuts back round the bends. Only cuts come back: material added while flat is reported, because a laser can't add metal.",
        target: smTool("Fold"),
        done: (d) => count(d, "fold") > 0,
        diagnose: () => "Not folded yet: Sheet metal menu, then Fold.",
        demo: [{ tool: "add_fold", args: {} }],
      },
    ],
  },
  // ---------------------------------------------------------------- 9
  {
    id: "sm-flat-dxf",
    title: "Flat pattern and DXF for the laser shop",
    summary: "Prepare a bracket for quoting: material, flat pattern, and a DXF with bend lines on their own layers.",
    minutes: 6,
    track: "sheet-metal",
    level: 2,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange"],
    tools: ["sheet_metal"],
    steps: [
      blankStep(
        "A 100 × 60 mm blank with two holes",
        "Sketch a 100 × 60 mm rectangle on Top with two 6 mm holes, 30 mm either side of the centre, and make it a Sheet metal base.",
        "Holes in the blank are cut by the laser in the same pass as the outline: no extra cost per hole beyond cutting time.",
        blank(100, 60, T15, [{ id: "left", at: [-30, 0], d: 6 }, { id: "right", at: [30, 0], d: 6 }]),
      ),
      {
        title: "Say what it is made of",
        hint: "Edit Sheet metal base: set Material to Mild steel and Gauge to 16.",
        body: "A quote needs material, thickness, finish and quantity. Setting them here puts the right thickness, radius and K into the flat pattern the shop cuts.",
        target: inTree(/Sheet metal base/),
        done: (d) => param(base(d), "gauge") === "16",
        diagnose: (d) => (param(base(d), "material") === "custom" ? "Pick Mild steel first; then Gauge 16." : "Set Gauge to 16."),
        demo: [edit("sheet_metal", { material: "mild_steel", gauge: "16" })],
      },
      {
        title: "Flange both short ends",
        hint: "Choose Edge flange, click the top edges of both short sides, set Length 20 mm, press Done.",
        body: "Two flanges, both bent the same way: one bend direction means the operator never turns the part over between hits.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => refCount(last(d, "flange"), "edges") >= 2,
        diagnose: (d) => (count(d, "flange") ? "Pick both short edges in one flange." : "No flange yet: Edge flange, then both short edges."),
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: shortEdges(c.results[0]).map((e) => e.ref), length: "20 mm", name: "Ends" }) }],
      },
      flatStep("Open the flat pattern", "Check the flat before you send it: size, the bend table, and no warnings. A warning here becomes a phone call from the shop, or a scrapped part."),
      {
        kind: "read",
        title: "What the DXF holds",
        hint: "Look at the bend lines and labels in the panel: the DXF has the same.",
        body: "The DXF is drawn 1 to 1 in millimetres, AutoCAD R12, with layers: OUTLINE and INNER to cut, BEND_UP and BEND_DOWN as dashed centre lines, BEND_EXTENT for each bend's edges, and ANNOTATION with labels such as B1 UP 90° R1.52. Don't offset for kerf: the shop's software does that.",
        target: FLAT_PANEL,
        done: () => false,
      },
      {
        kind: "read",
        title: "Download the DXF",
        hint: "Press DXF at the bottom of the Flat pattern panel.",
        body: "Send the DXF with a STEP of the folded part and a drawing for anything toleranced: the DXF has no tolerances. Say material, thickness, quantity, finish and which side is up.",
        target: { selector: ".ps-flat-panel button", name: "DXF" },
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 10
  {
    id: "sm-fix-unbendable",
    title: "Fix a part that can't be bent",
    summary: "A flange too short to hold and a hole too close to the bend: find both with the checks, then fix them.",
    minutes: 9,
    track: "sheet-metal",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange"],
    tools: ["flange", "sheet_metal"],
    steps: [
      blankStep(
        "A blank with a hole near the edge",
        "Sketch a 100 × 60 mm rectangle on Top with a 5 mm hole 24 mm above the centre, and make it a Sheet metal base, 1.5 mm thick.",
        "Flat, this part is fine. The trouble starts when the edge next to the hole is bent.",
        [
          {
            tool: "create_sketch",
            args: {
              plane: "plane:top",
              name: "Blank",
              entities: [{ type: "rectangle", id: "blank", center: [0, 0], width: 100, height: 60, fixed: true }, { type: "circle", id: "hole", center: [0, 24], diameter: 5 }],
              constraints: [
                { type: "vertical_distance", a: "origin", b: "hole.center", value: 24, name: "hole_y" },
                { type: "horizontal_distance", a: "origin", b: "hole.center", value: 0, name: "hole_x" },
              ],
            },
          },
          { tool: "add_sheet_metal", args: { profiles: ["${0.regions.0.ref}"], name: "Sheet metal base", ...T15 } },
        ],
      ),
      {
        title: "Add a 4 mm flange",
        hint: "Choose Edge flange, click the top edge of the long side next to the hole, set Length 4 mm and press Done.",
        body: "A deliberate mistake: 4 mm is too short to bend. The press brake's die needs the flange to span its V opening, and the hole now sits in the bend.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => count(d, "flange") > 0,
        diagnose: () => "No flange yet: Edge flange, then the long edge next to the hole.",
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: [furthest(longEdges(c.results[0]), 1, 1)?.ref], length: "4 mm", name: "Flange" }) }],
      },
      flatStep("Read the warning", "The flange is shorter than the minimum, 2.5 t + r = 5.25 mm here. Many shops ask for 4 t, 6 mm, or more: their bend tables have the exact number for each die."),
      {
        title: "Lengthen the flange to 10 mm",
        hint: "Double-click Flange in the feature list, set Length to 10 mm and press Done.",
        body: "Use the larger of 4 thicknesses and your shop's table. If the flange must be short, ask about a smaller die, or bend it longer and trim it.",
        target: inTree(/^Flange/),
        done: (d) => (num(last(d, "flange"), "length") ?? 0) >= 4 * sheetSize(d).t,
        diagnose: (d) => `The flange is ${param(last(d, "flange"), "length")}: make it at least ${Math.ceil(4 * sheetSize(d).t * 10) / 10} mm (4 × the thickness).`,
        demo: [edit("flange", { length: "10 mm" })],
      },
      {
        title: "Check manufacturability",
        hint: "Press Check manufacturability (Shift+D) and read the sheet-metal checks.",
        body: "The flat pattern checks bends; the manufacturability checks also measure holes against bends, hole sizes and the bend radius. This one finds the hole too close to the bend: it would stretch into an oval.",
        target: [{ selector: "button", name: /^Check manufacturability/ }, { selector: "[data-dock-button]", name: "Manufacturability", side: "left" }],
        done: dfmOpen,
        diagnose: () => "Open the Manufacturability panel: Check manufacturability, or Shift+D.",
        demo: [{ command: "panel.dfm" }],
      },
      {
        title: "Move the hole away from the bend",
        hint: "Edit the Blank sketch and change the hole's 24 mm dimension to 16 mm.",
        body: "Keep a hole's edge at least 2.5 t + r from where the bend starts, or 4 t if the shop prefers: here that is 6 mm. If the hole can't move, cut a relief slot along the bend instead, or cut the hole after bending.",
        target: inTree(/^Blank/),
        done: (d) => {
          const { t, r } = sheetSize(d);
          const f = feats(d, "sketch")[0];
          const start = blankHalfHeight(f) - t - r;
          const hs = holesOf(f);
          return hs.length > 0 && hs.every((h) => start - (h.y + h.r) >= Math.max(4 * t, 2.5 * t + r) - 0.01);
        },
        diagnose: (d) => {
          const { t, r } = sheetSize(d);
          const f = feats(d, "sketch")[0];
          const h = holesOf(f)[0];
          if (!h) return "The Blank sketch has no hole.";
          const gap = blankHalfHeight(f) - t - r - (h.y + h.r);
          return `The hole's edge is ${Math.max(0, gap).toFixed(1)} mm from the bend: move it at least ${Math.max(4 * t, 2.5 * t + r).toFixed(1)} mm away.`;
        },
        demo: [{ tool: "edit_sketch", args: (c: DemoContext) => ({ sketch: feats(c.doc, "sketch")[0]?.id, set_dimensions: [{ name: "hole_y", value: 16 }] }) }],
      },
    ],
  },
  // ---------------------------------------------------------------- 11
  {
    id: "sm-k-factor",
    title: "The K-factor experiment",
    summary: "Change K and the bend deduction, and watch the flat length move by tenths of a millimetre.",
    minutes: 8,
    track: "sheet-metal",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange"],
    tools: ["sheet_metal"],
    steps: [
      blankStep("Start from a 100 × 60 mm blank", "Sketch a 100 × 60 mm rectangle on Top and make it a Sheet metal base: 1.5 mm thick, 1.5 mm radius, K-factor 0.44.", "Keep Material on Custom: a gauge would set K from its table and overrule what you type.", blank(100, 60, { ...T15, k_factor: 0.44 })),
      {
        title: "Two 20 mm flanges",
        hint: "Choose Edge flange, click the top edges of both long sides, set Length 20 mm and press Done.",
        body: "A U channel with two 90 degree bends: easy to check by hand.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => refCount(last(d, "flange"), "edges") >= 2,
        diagnose: (d) => (count(d, "flange") ? "Pick both long edges in one flange." : "No flange yet: Edge flange, then both long edges."),
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: longEdges(c.results[0]).map((e) => e.ref), length: "20 mm", name: "Flanges" }) }],
      },
      flatStep(
        "Read the flat size",
        "The flat is 94.79 mm across. By hand: bend allowance BA = π/2 × (r + K t) = 3.39 mm; bend deduction BD = 2 (r + t) − BA = 2.61 mm; flat = 60 + 2 × (20 − 2.61) = 94.79 mm.",
      ),
      {
        title: "Set K to 0.33",
        hint: "Open the Sheet metal menu, choose Sheet-metal rules, set K-factor to 0.33 and press Done.",
        body: "K is where the neutral axis sits, as a fraction of the thickness from the inside face: the layer that neither stretches nor shrinks. About 0.33 suits air bending with a tight radius; it rises towards 0.5 as the radius grows. The flat is now 94.27 mm: half a millimetre for two bends.",
        target: smTool("Sheet-metal rules"),
        done: (d) => Number(param(base(d), "k_factor")) === 0.33,
        diagnose: (d) => `K-factor is ${param(base(d), "k_factor")}: set it to 0.33.`,
        demo: [rules({ k_factor: 0.33 })],
      },
      {
        title: "Use the shop's bend deduction",
        hint: "In Sheet-metal rules set Allowance by to Bend deduction and Value at 90° to 2.9 mm.",
        body: "Shops publish bend deductions from their own test bends, per material, thickness and die. Typing their number makes your flat match their brake: 60 + 2 × (20 − 2.9) = 94.2 mm.",
        target: smTool("Sheet-metal rules"),
        done: (d) => param(base(d), "allowance") === "bend_deduction",
        diagnose: (d) => `Allowance by is ${param(base(d), "allowance")}: set it to Bend deduction.`,
        demo: [rules({ allowance: "bend_deduction", allowance_value: "2.9 mm" })],
      },
      {
        kind: "read",
        title: "Calibrate with a test bend",
        hint: "Note the three flat sizes you saw: 94.79, 94.27 and 94.2 mm.",
        body: "To find your own K, cut a strip, bend it once at 90 degrees, measure both legs to the outside, and work back: BD = leg a + leg b − flat length. Typical K: 0.33 to 0.40 for soft aluminium, 0.40 to 0.45 for steel, 0.45 to 0.50 for stainless.",
        done: () => false,
      },
    ],
  },
  // ---------------------------------------------------------------- 12
  {
    id: "sm-l-bracket",
    title: "Project: an L-bracket with holes",
    summary: "A 16 gauge steel bracket with holes in both legs, checked and then changed to thicker stock.",
    minutes: 10,
    track: "sheet-metal",
    level: 3,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-flange", "sm-fix-unbendable"],
    tools: ["sheet_metal", "flange"],
    steps: [
      {
        title: "Sketch the base leg with two holes",
        hint: "Sketch a 60 × 40 mm rectangle on Top with two 5.5 mm holes (M5 clearance), 18 mm either side of the centre and 6 mm below it.",
        body: "The brief: a bracket that bolts down with two M5 screws and holds a panel with two more. 5.5 mm is the medium clearance hole for M5.",
        target: SKETCH_ON_TOP,
        done: (d) => feats(d, "sketch").some((f) => holesOf(f).length >= 2 && regionCount(f) > 0),
        diagnose: (d) => (count(d, "sketch") ? "Add two circles inside the rectangle." : "Start a sketch on Top."),
        demo: [
          {
            tool: "create_sketch",
            args: { plane: "plane:top", name: "Base leg", entities: [{ type: "rectangle", id: "leg", center: [0, 0], width: 60, height: 40, fixed: true }, { type: "circle", id: "h1", center: [-18, -6], diameter: 5.5 }, { type: "circle", id: "h2", center: [18, -6], diameter: 5.5 }] },
          },
        ],
      },
      {
        title: "16 gauge mild steel",
        hint: "Choose Sheet metal base, click the leg, set Material to Mild steel and Gauge to 16, press Done.",
        body: "1.52 mm mild steel is stiff enough for a small bracket and cheap to cut and bend. Powder coat it after bending.",
        target: smTool("Sheet metal base"),
        done: (d) => hasProfile(base(d)) && param(base(d), "gauge") === "16",
        diagnose: (d) => (hasProfile(base(d)) ? "Set Material to Mild steel and Gauge to 16." : "No Sheet metal base yet."),
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: lastId(c, "sketch") }) },
          { tool: "add_sheet_metal", args: { profiles: ["${0.regions.0.ref}"], material: "mild_steel", gauge: "16", name: "Bracket" } },
        ],
      },
      {
        title: "Bend up a 40 mm leg",
        hint: "Choose Edge flange, click the top edge of the long side away from the holes, set Length 40 mm, press Done.",
        body: "The holes are 12 mm from where the bend starts: well over 4 thicknesses, so they stay round.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => count(d, "flange") > 0,
        diagnose: () => "No flange yet: Edge flange, then the far long edge.",
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: [furthest(longEdges(c.results[0]), 1, 1)?.ref], length: "40 mm", name: "Upright" }) }],
      },
      {
        title: "Two holes in the upright",
        hint: "Sketch on the upright's outer face: two 5.5 mm circles 25 mm up and 18 mm either side of the centre; extrude them with Remove, Through all.",
        body: "Keep these holes clear of the bend too: 25 mm up puts their edge about 19 mm above it.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => cuts(d) > 0,
        diagnose: () => "No cut yet: sketch the two circles on the upright, then Extrude with Remove.",
        demo: [
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: lastId(c, "flange"), facing: "+Y", sort: "+Y", limit: 1 }) },
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Upright holes", entities: [{ type: "circle", id: "u1", center: [-18, 25], diameter: 5.5 }, { type: "circle", id: "u2", center: [18, 25], diameter: 5.5 }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}", "${1.regions.1.ref}"], operation: "remove", end: "through_all", name: "Upright holes" } },
        ],
      },
      {
        title: "Check manufacturability",
        hint: "Press Check manufacturability (Shift+D).",
        body: "Every sheet-metal check should pass: holes at least a thickness across and clear of the bend, a radius at least the thickness, and a clean flat.",
        target: [{ selector: "button", name: /^Check manufacturability/ }, { selector: "[data-dock-button]", name: "Manufacturability", side: "left" }],
        done: dfmOpen,
        diagnose: () => "Open the Manufacturability panel: Check manufacturability, or Shift+D.",
        demo: [{ command: "panel.dfm" }],
      },
      {
        title: "Change the design: 14 gauge",
        hint: "Edit Bracket and set Gauge to 14 (1.9 mm).",
        body: "The customer wants it stiffer. One change: thickness, radius, every bend and the flat follow, and the holes keep their places. Check the manufacturability panel again: it reruns on its own.",
        target: inTree(/^Bracket/),
        done: (d) => param(base(d), "gauge") === "14",
        diagnose: (d) => `Gauge is ${param(base(d), "gauge")}: set it to 14.`,
        demo: [edit("sheet_metal", { gauge: "14" })],
      },
    ],
  },
  // ---------------------------------------------------------------- 13
  {
    id: "sm-chassis",
    title: "Project: an electronics chassis",
    summary: "A 5052 aluminium tray with mounting holes, four walls, a hemmed front edge and a connector cut-out.",
    minutes: 14,
    track: "sheet-metal",
    level: 4,
    start: "blank",
    tab: "part_studio",
    needsServer: true,
    prerequisites: ["sm-corners", "sm-hem", "sm-l-bracket"],
    tools: ["sheet_metal", "flange", "hem"],
    steps: [
      {
        title: "The floor with four M3 holes",
        hint: "Sketch a 160 × 100 mm rectangle on Top with four 3.4 mm holes at ±65 mm and ±35 mm from the centre.",
        body: "The brief: a tray for a 140 × 80 mm board on M3 standoffs. 3.4 mm is the M3 clearance hole; for press-in standoffs (PEMs) use the size in the PEM catalogue instead.",
        target: SKETCH_ON_TOP,
        done: (d) => feats(d, "sketch").some((f) => holesOf(f).length >= 4 && regionCount(f) > 0),
        diagnose: (d) => (count(d, "sketch") ? "Add four circles inside the rectangle." : "Start a sketch on Top."),
        demo: [
          {
            tool: "create_sketch",
            args: {
              plane: "plane:top",
              name: "Floor",
              entities: [
                { type: "rectangle", id: "floor", center: [0, 0], width: 160, height: 100, fixed: true },
                { type: "circle", id: "m1", center: [-65, -35], diameter: 3.4 },
                { type: "circle", id: "m2", center: [65, -35], diameter: 3.4 },
                { type: "circle", id: "m3", center: [65, 35], diameter: 3.4 },
                { type: "circle", id: "m4", center: [-65, 35], diameter: 3.4 },
              ],
            },
          },
        ],
      },
      {
        title: "16 gauge 5052 aluminium",
        hint: "Choose Sheet metal base, click the floor, set Material to Aluminium 5052 and Gauge to 16, press Done.",
        body: "5052-H32 bends tightly without cracking, unlike 6061-T6, and is light and needs no paint. 16 gauge here is 1.29 mm.",
        target: smTool("Sheet metal base"),
        done: (d) => hasProfile(base(d)) && param(base(d), "material") === "aluminium_5052",
        diagnose: (d) => (hasProfile(base(d)) ? "Set Material to Aluminium 5052 and Gauge to 16." : "No Sheet metal base yet."),
        demo: [
          { tool: "get_feature", args: (c: DemoContext) => ({ feature: lastId(c, "sketch") }) },
          { tool: "add_sheet_metal", args: { profiles: ["${0.regions.0.ref}"], material: "aluminium_5052", gauge: "16", name: "Chassis" } },
        ],
      },
      {
        title: "Four 30 mm walls",
        hint: "Choose Edge flange, click all four top edges, set Length 30 mm and Corners to Closed, press Done.",
        body: "One flange for all four walls, so they share one length and one corner treatment. Closed corners keep dust out; the sheet rules add square corner relief.",
        target: smTool("Edge flange"),
        needsKernel: true,
        done: (d) => refCount(last(d, "flange"), "edges") >= 4,
        diagnose: (d) => (count(d, "flange") ? "Pick all four top edges in one flange." : "No flange yet: Edge flange, then the four top edges."),
        demo: [INFO, { tool: "add_flange", args: (c: DemoContext) => ({ edges: topEdges(c.results[0]).map((e) => e.ref), length: "30 mm", corner: "closed", name: "Walls" }) }],
      },
      {
        title: "Hem the front edge",
        hint: "Choose Hem, click the outer top edge of the front wall, set Length 8 mm and Gap 0.65 mm, press Done.",
        body: "The front edge is the one hands touch. A hem rolls it safe and stiffens the long wall. 8 mm is about 6 thicknesses; 0.65 mm is half a thickness, so the fold is open, not crushed. It folds outwards: inwards it would hit the side walls at the corners.",
        target: smTool("Hem"),
        done: (d) => count(d, "hem") > 0,
        diagnose: () => "No hem yet: Hem, then the outer top edge of the front wall.",
        demo: [INFO, { tool: "add_hem", args: (c: DemoContext) => ({ edges: [wallTop(c.results[0], 1, -1)], length: "8 mm", gap: "0.65 mm", name: "Front hem" }) }],
      },
      {
        title: "A connector cut-out in the back",
        hint: "Sketch a 40 × 12 mm rectangle on the back wall's outer face, 16 mm up, and extrude it with Remove, 5 mm deep.",
        body: "Keep cut-outs at least 4 thicknesses from the bend, here about 7 mm above it. A blind 5 mm cut goes through the back wall only; Through all would cut the front wall too.",
        target: { selector: "button", name: "Extrude" },
        done: (d) => cuts(d) > 0,
        diagnose: () => "No cut-out yet: sketch on the back wall, then Extrude with Remove.",
        demo: [
          { tool: "find_faces", args: (c: DemoContext) => ({ feature: lastId(c, "flange"), facing: "+Y", sort: "+Y", limit: 1 }) },
          { tool: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Connector", entities: [{ type: "rectangle", id: "port", center: [0, 16], width: 40, height: 12 }] } },
          { tool: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "remove", depth: "5 mm", name: "Connector cut-out" } },
        ],
      },
      flatStep("Check the flat pattern", "One blank, four bends plus the hem, no warnings. Hold the flat against a standard 1250 × 2500 mm sheet in your head: smaller blanks nest more parts per sheet."),
      {
        title: "Change the design: 40 mm walls",
        hint: "Double-click Walls in the feature list and set Length to 40 mm.",
        body: "A taller board arrived. The walls grow, the hem and the cut-out ride along, and the flat pattern updates: the reward for building it from features and rules.",
        target: inTree(/^Walls/),
        done: (d) => (num(last(d, "flange"), "length") ?? 0) >= 40,
        diagnose: (d) => `Walls is ${param(last(d, "flange"), "length")}: set Length to 40 mm.`,
        demo: [edit("flange", { length: "40 mm" })],
      },
    ],
  },
];
