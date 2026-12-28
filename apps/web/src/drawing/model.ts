/**
 * The drawing data model as the Drawing tab sees it (a subset of
 * crates/gc-drawing/README.md), plus the small pure helpers the tab's pieces
 * share.
 */

export type P2 = [number, number];
export interface SourceRef {
  document: string; tab: string; part?: string | null; configuration?: string | null; /** R7-B: the sheet-metal part's flat pattern. */ flat?: boolean;
  /** An Assembly tab's display state (id or name): its hidden instances are left out. */
  display_state?: string | null;
}
export type ViewKind =
  | { type: "base"; source: SourceRef; orientation: string | { custom: { dir: number[]; up: number[] } } }
  | { type: "projected"; parent: string; direction: string }
  | {
      type: "section"; parent: string; line: [P2, P2]; label: string; depth?: number | null; half?: boolean; path?: P2[]; aligned?: boolean;
      /** Cut on a model plane instead of the drawn line (crates/gc-drawing CutPlane): point + normal, or a named plane or datum letter. */
      plane?: { point?: number[]; normal?: number[]; datum?: string; flip?: boolean };
      /** Hatch per body id, "*" for the rest. */
      hatches?: Record<string, ViewHatch>;
    }
  | {
      type: "detail"; parent: string; center: P2; radius: number; scale: number; label: string; on?: Record<string, unknown>;
      /** A rectangular detail: width and height (parent view-local mm); absent for the circle. */
      rect?: [number, number] | null;
    }
  | { type: "auxiliary"; parent: string; edge: string };
export interface ViewHatch { pattern?: "general" | "steel" | "bronze" | "cross"; angle?: number; spacing?: number }
/** A band of a long part's view cut out (crates/gc-drawing breaks.rs): view-local model mm along x (horizontal) or y (vertical). */
export interface ViewBreak { axis: "horizontal" | "vertical"; from: number; to: number; gap?: number; style?: "zigzag" | "straight" | "curve" }
/**
 * A broken-out section (crates/gc-drawing BrokenOut): the region (view-local mm) is cut into the part from the
 * viewer's side, `depth` mm deep (0: half way through), or as deep as a point picked in another view.
 */
export interface BrokenOut { region: P2[]; depth?: number; to?: { view: string; target: Record<string, unknown> } | null }
export interface View {
  id: string; label?: string; position: P2; scale?: number; show_hidden?: boolean; show_tangent?: boolean; /** Drawn as a coloured shaded picture under its lines (server mode). */ shaded?: boolean; show_threads?: boolean; breaks?: ViewBreak[]; kind: ViewKind;
  /** Assembly views: how far exploded ("all", a step count, or a step id); derived views inherit it. */
  exploded?: string | null;
  /** Only what lies inside this outline (view-local mm) is drawn. */
  crop?: P2[];
  broken_out?: BrokenOut[];
  boundary?: boolean;
}
export type Annotation = { type: string; id: string; [k: string]: unknown };
export interface TitleBlock { [k: string]: string | Record<string, string> | undefined }
export interface RevisionRow { rev: string; description: string; date: string; author: string }
export interface Sheet {
  id: string; name: string; order?: string; size: string | { custom: { w: number; h: number } }; landscape?: boolean;
  projection?: "first_angle" | "third_angle"; title_block?: TitleBlock; views: View[]; annotations: Annotation[];
  revision_table?: RevisionRow[];
}
export interface Settings { standard?: "iso" | "ansi"; units?: "mm" | "in"; default_precision?: number; font_height?: number; decimal_separator?: "point" | "comma"; trailing_zeros?: boolean }
export interface Drawing extends Settings { sheets: Sheet[] }
export interface ViewFace {
  id: string;
  edges?: string[];
  lines?: P2[][];
  point?: P2 | null;
  circle?: [P2, number] | null;
}
export interface ViewGeometry {
  visible?: P2[][]; hidden?: P2[][]; outlines?: P2[][]; smooth?: P2[][];
  threads?: P2[][]; explode_lines?: P2[][];
  edges?: [string, P2[]][]; circles?: [string, P2, number][]; vertices?: [string, P2][];
  faces?: ViewFace[]; bbox?: [P2, P2] | null; origin?: number[];
}
export type ViewsProvider = (drawing: Drawing, sheetId: string | null, sources: SourceRef[]) =>
  Promise<{ views: Record<string, ViewGeometry>; bboxes: ([number[], number[]] | null)[]; holes?: Record<string, HoleGroup[]>; bend_tables?: Record<string, BendTableRow[]>; thread_notes?: Record<string, { text: string; at: [number, number] }[]> }>;
/** R7-B: one bend of a flat-pattern view (from the server, for the bend table). */
export interface BendTableRow { id: string; direction: string; angle: number; radius: number; allowance: number; length: number }
/** R7-B: the bend table of a flat-pattern view, as a table annotation (the BOM table's kind). */
export function bendTableAnnotation(id: string, at: P2, rows: readonly BendTableRow[]): Annotation {
  const r = (v: number, d = 2) => String(Math.round(v * 10 ** d) / 10 ** d);
  return {
    type: "bom_table", id, position: at, anchor: "top_left",
    columns: ([["bend", "BEND", 14], ["dir", "DIRECTION", 22], ["angle", "ANGLE", 16], ["radius", "RADIUS", 18], ["ba", "ALLOWANCE", 24], ["len", "LENGTH", 20]] as const).map(([key, header, width]) => ({ key, header, width })),
    rows: rows.map((b) => [b.id, b.direction.toUpperCase(), `${r(b.angle)}°`, r(b.radius, 3), r(b.allowance, 3), r(b.length)]),
  };
}
/** Holes of one feature seen end-on in a view (from the server, for callouts). */
export interface HoleGroup { feature: string; callout: string; spec: Record<string, unknown>; count: number; edge: string; center: P2; centers?: P2[] }
/** `anchor` and `rotation` (degrees CCW) come with text items: crates/gc-drawing/src/display.rs. */
export interface DisplayItem {
  type: string; a?: P2; b?: P2; pts?: P2[]; closed?: boolean; center?: P2; radius?: number; start?: number; end?: number;
  pos?: P2; height?: number; rotation?: number; anchor?: string; text?: string; style?: string;
}
export interface DisplayList { items: DisplayItem[]; groups: { id: string; start: number; end: number }[]; warnings: string[] }

export type Tool = "select" | "dimension" | "note" | "balloon" | "gdt" | "datum" | "finish" | "projected" | "auxiliary" | "section" | "stepped_section" | "aligned_section" | "detail" | "crop" | "broken_out";
export type Sel = { kind: "view" | "annotation"; id: string } | null;
/**
 * A picked entity: `at` is where it was clicked on the sheet; `ends` are a
 * straight edge's end points on the sheet, so a dimension on one edge can
 * read its direction.
 */
export type Pick = { view: string; target: { edge: string } | { vertex: string } | { point: P2 }; at: P2; circle?: boolean; ends?: [P2, P2] };

export const SIZES = ["a4", "a3", "a2", "a1", "a0", "ansi_a", "ansi_b", "ansi_c", "ansi_d", "ansi_e"];
export const SCALES = [10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02];
export const ORIENTATIONS = ["front", "back", "top", "bottom", "left", "right", "isometric", "dimetric"];
export const TITLE_FIELDS: [string, string][] = [
  ["title", "Title"], ["part_number", "Part number"], ["revision", "Revision"], ["material", "Material"], ["finish", "Finish"],
  ["drawn_by", "Drawn by"], ["checked_by", "Checked by"], ["approved_by", "Approved by"], ["date", "Date"], ["company", "Company"],
  ["general_tolerances", "General tolerances"],
];
export const DIRS: [string, number][] = [["right", 0], ["up_right", 45], ["up", 90], ["up_left", 135], ["left", 180], ["down_left", 225], ["down", 270], ["down_right", 315]];

export const ANN_NAMES: Record<string, string> = {
  note: "Note", dimension: "Dimension", balloon: "Balloon",
  gdt: "Feature control frame", datum: "Datum feature", datum_target: "Datum target", surface_finish: "Surface texture", bom_table: "BOM table",
  hole_callout: "Hole callout", center_mark: "Centre mark", centerline: "Centre line", weld_symbol: "Weld symbol",
  bolt_circle: "Bolt circle",
};
// R7-C: the weldment cut list is a BOM-style table with its own id (add_cut_list_table, cutListTable.ts).
export const annotationName = (a: Annotation) => (a.type === "bom_table" && a.id === "cut_list" ? "Cut list table" : ANN_NAMES[a.type] ?? a.type.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));

export const uid = (p: string) => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** Paper size in millimetres, landscape unless the sheet says otherwise. */
export function sizeMm(s: Sheet): [number, number] {
  if (typeof s.size === "object") return [s.size.custom.w, s.size.custom.h];
  const iso: Record<string, [number, number]> = { a4: [297, 210], a3: [420, 297], a2: [594, 420], a1: [841, 594], a0: [1189, 841] };
  const ansi: Record<string, [number, number]> = { ansi_a: [279.4, 215.9], ansi_b: [431.8, 279.4], ansi_c: [558.8, 431.8], ansi_d: [863.6, 558.8], ansi_e: [1117.6, 863.6] };
  const [w, h] = iso[s.size] ?? ansi[s.size] ?? [420, 297];
  return s.landscape === false ? [h, w] : [w, h];
}

export const sizeLabel = (size: Sheet["size"]) => (typeof size === "string" ? size.toUpperCase().replace("ANSI_", "ANSI ") : "Custom");

/** True when `v` is the parent of an orthographic projected view (the centre of a glass box). */
const unfolds = (v: View, s: Sheet) => s.views.some((x) => x.kind.type === "projected" && x.kind.parent === v.id && !x.kind.direction.includes("_"));

/**
 * The view's name. A base view that other views unfold from is the drawing's
 * Front view (ASME Y14.3: the principal view), whichever way it looks at the
 * model (Standard views may pick Top for a plate so its face shows), and its
 * projected views are named by the glass box: Top above it in third angle,
 * and so on.
 */
export function viewTitle(v: View, s: Sheet): string {
  switch (v.kind.type) {
    case "base": {
      const o = v.kind.orientation;
      if (unfolds(v, s)) return "Front view";
      return `${typeof o === "string" ? o[0].toUpperCase() + o.slice(1) : "Custom"} view`;
    }
    case "projected": {
      const k = v.kind;
      const parent = s.views.find((x) => x.id === k.parent);
      // Name the standard views the principal view unfolds into (glass box; side flips with the projection).
      if (parent?.kind.type === "base") {
        if (k.direction.includes("_")) return "Isometric view";
        const third = s.projection === "third_angle";
        const names: Record<string, string> = third ? { up: "Top", down: "Bottom", left: "Left", right: "Right" } : { up: "Bottom", down: "Top", left: "Right", right: "Left" };
        return `${names[k.direction]} view`;
      }
      return `Projected ${k.direction.replace("_", "-")} of ${parent ? viewTitle(parent, s).replace(/ view$/, "") : "?"}`;
    }
    case "section": return `${v.kind.aligned ? "Aligned section" : (v.kind.path?.length ?? 0) > 2 ? "Stepped section" : "Section"} ${v.kind.label}-${v.kind.label}`;
    case "detail": return `Detail ${v.kind.label}`;
    case "auxiliary": return "Auxiliary view";
  }
}

export const viewScale = (v: View) => (v.kind.type === "detail" ? v.kind.scale : v.scale ?? 1);
export const scaleText = (s: number) => (s >= 1 ? `${+s.toFixed(3)}:1` : `1:${+(1 / s).toFixed(3)}`);
export const angDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;

export function segDist(p: P2, a: P2, b: P2) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function nextDatum(s: Sheet) {
  const used = new Set(s.annotations.filter((a) => a.type === "datum").map((a) => String(a.letter)));
  for (const c of "ABCDEFGHJKLMNPRTUVWXYZ") if (!used.has(c)) return c;
  return "A";
}

// The kernel lays text out with Helvetica's advance widths (1/1000 em, ASCII
// 32..126) at a font size of cap height / 0.718 (crates/gc-drawing/src/font.rs).
// Selection boxes use the same metrics, so they cover the text it draws.
const HELVETICA = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584,
];
const CAP_HEIGHT = 0.718;
const advance = (c: string) => {
  const k = c.codePointAt(0) ?? 0;
  return k >= 32 && k <= 126 ? HELVETICA[k - 32] / 1000 : 0.6;
};

/**
 * The corners of a text item's box on the sheet (mm): from the descenders to
 * the cap height, placed by its anchor ("bottom" is the baseline, "top" the
 * cap height) and turned by its rotation, as the kernel draws it.
 */
export function textCorners(it: { pos: P2; height: number; rotation?: number; anchor?: string; text?: string }): P2[] {
  const h = it.height;
  const w = [...(it.text ?? "")].reduce((s, c) => s + advance(c), 0) * (h / CAP_HEIGHT);
  const a = it.anchor ?? "bottom_left";
  const left = -(a.endsWith("_center") ? 0.5 : a.endsWith("_right") ? 1 : 0) * w;
  const base = -(a.startsWith("middle_") ? 0.5 : a.startsWith("top_") ? 1 : 0) * h;
  const r = ((it.rotation ?? 0) * Math.PI) / 180;
  const [c, s] = [Math.cos(r), Math.sin(r)];
  // Descenders reach about 0.21 em below the baseline.
  return ([[left, base - 0.3 * h], [left + w, base - 0.3 * h], [left + w, base + h], [left, base + h]] as P2[]).map(([u, v]) => [it.pos[0] + u * c - v * s, it.pos[1] + u * s + v * c]);
}

/**
 * `now` with the items of `before` whose ids are in `ids` put back where they
 * were. Items still in `now` keep their current value and items added since
 * stay after them, so an Undo toast clicked seconds after a delete keeps every
 * edit made in between.
 */
export function restoreInOrder<T extends { id: string }>(before: readonly T[], now: readonly T[], ids: ReadonlySet<string>): T[] {
  const current = new Map(now.map((x) => [x.id, x]));
  const out: T[] = [];
  for (const x of before) {
    const c = current.get(x.id);
    if (c) {
      out.push(c);
      current.delete(x.id);
    } else if (ids.has(x.id)) out.push(x);
  }
  return [...out, ...current.values()];
}

/** The next free balloon number on the sheet: balloons count up from 1. */
export function nextBalloon(s: Sheet) {
  const used = s.annotations.filter((a) => a.type === "balloon").map((a) => Number.parseInt(String(a.item), 10)).filter(Number.isFinite);
  return String(used.length ? Math.max(...used) + 1 : 1);
}

/**
 * Remaps every view id on a cloned sheet to fresh ids not in `usedViewIds`,
 * updating all internal `parent`, `broken_out[].to.view`, and annotation
 * (`view`, `attach.view`, `refs[].view`, `kind.origin.view`) references, plus
 * view-prefixed auto-dimension / hole-table annotation ids.
 */
export function remapSheetViewIds(
  sheet: Sheet,
  usedViewIds: ReadonlySet<string> = new Set(),
  nextViewId: () => string = () => uid("v"),
): { sheet: Sheet; idMap: Map<string, string> } {
  const copy = structuredClone(sheet);
  const taken = new Set<string>(usedViewIds);
  for (const v of copy.views) taken.add(v.id);
  const idMap = new Map<string, string>();
  const alloc = (): string => {
    for (let i = 0; i < 1000; i++) {
      const candidate = nextViewId();
      if (!taken.has(candidate)) {
        taken.add(candidate);
        return candidate;
      }
    }
    let k = taken.size + 1;
    while (taken.has(`v${k}`)) k++;
    const fallback = `v${k}`;
    taken.add(fallback);
    return fallback;
  };
  for (const v of copy.views) {
    idMap.set(v.id, alloc());
  }
  const remap = (id: string) => idMap.get(id) ?? id;
  copy.views = copy.views.map((v) => {
    const kind = "parent" in v.kind ? { ...v.kind, parent: remap(v.kind.parent) } : v.kind;
    const broken_out = v.broken_out?.map((b) => (b.to ? { ...b, to: { ...b.to, view: remap(b.to.view) } } : b));
    return {
      ...v,
      id: remap(v.id),
      kind,
      ...(broken_out !== undefined ? { broken_out } : {}),
    };
  });
  copy.annotations = copy.annotations.map((ann) => {
    const a: Annotation = { ...ann };
    for (const [oldId, newId] of idMap) {
      if (a.id.startsWith(`${oldId}_auto_`)) {
        a.id = `${newId}_auto_${a.id.slice(oldId.length + 6)}`;
        break;
      }
      if (a.id.startsWith(`ht_${oldId}_`)) {
        a.id = `ht_${newId}_${a.id.slice(oldId.length + 4)}`;
        break;
      }
    }
    if (typeof a.view === "string") a.view = remap(a.view);
    if (a.attach && typeof a.attach === "object" && typeof (a.attach as { view?: unknown }).view === "string") {
      const att = a.attach as { view: string; [k: string]: unknown };
      a.attach = { ...att, view: remap(att.view) };
    }
    if (Array.isArray(a.refs)) {
      a.refs = (a.refs as Record<string, unknown>[]).map((r) =>
        r && typeof r === "object" && typeof r.view === "string" ? { ...r, view: remap(r.view) } : r,
      );
    }
    if (a.kind && typeof a.kind === "object") {
      const k = a.kind as { origin?: unknown; [key: string]: unknown };
      if (k.origin && typeof k.origin === "object" && typeof (k.origin as { view?: unknown }).view === "string") {
        const origin = k.origin as { view: string; [key: string]: unknown };
        a.kind = { ...k, origin: { ...origin, view: remap(origin.view) } };
      }
    }
    return a;
  });
  return { sheet: copy, idMap };
}

/** Duplicates a sheet with a new sheet id and remapped view ids so multi-sheet exports never collide. */
export function duplicateSheet(
  source: Sheet,
  opts: { id: string; name: string; order?: string; usedViewIds?: ReadonlySet<string>; nextViewId?: () => string },
): Sheet {
  const { sheet } = remapSheetViewIds(source, opts.usedViewIds, opts.nextViewId);
  return {
    ...sheet,
    id: opts.id,
    name: opts.name,
    ...(opts.order !== undefined ? { order: opts.order } : {}),
  };
}

const TB_AUTO_FIELDS = [
  "title", "part_number", "revision", "material", "finish", "mass",
  "drawn_by", "checked_by", "approved_by", "date", "company", "general_tolerances",
] as const;

function substPlaceholders(text: string, lookup: (key: string) => string | undefined): string {
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (whole, rawKey: string) => {
    const v = lookup(rawKey.trim());
    return v !== undefined ? v : whole;
  });
}

/**
 * Bakes a sheet's own part properties into a transient clone's title block and
 * `{{field}}` note placeholders so multi-sheet PDF export (whose kernel API
 * takes a single global `props` map) renders each page with its own part's
 * title, material, part number, and mass.
 */
export function bakeSheetPropsForExport(sheet: Sheet, props: Record<string, string>): Sheet {
  const copy = structuredClone(sheet);
  const tb: TitleBlock = { ...(copy.title_block ?? {}) };
  const fromProps = (key: string): string | undefined => {
    if (props[key] !== undefined) return props[key];
    if (key === "title" && props.name !== undefined) return props.name;
    return undefined;
  };
  for (const key of TB_AUTO_FIELDS) {
    const cur = typeof tb[key] === "string" ? (tb[key] as string) : "";
    if (!cur) {
      const val = fromProps(key);
      if (val) tb[key] = val;
    } else if (cur.includes("{{")) {
      tb[key] = substPlaceholders(cur, (k) => props[k]);
    }
  }
  for (const key of ["scale", "sheet"] as const) {
    const cur = typeof tb[key] === "string" ? (tb[key] as string) : "";
    if (cur.includes("{{")) tb[key] = substPlaceholders(cur, (k) => props[k]);
  }
  if (tb.custom && typeof tb.custom === "object") {
    const custom: Record<string, string> = {};
    for (const [k, v] of Object.entries(tb.custom)) {
      custom[k] = typeof v === "string" && v.includes("{{") ? substPlaceholders(v, (pk) => props[pk]) : v;
    }
    tb.custom = custom;
  }
  copy.title_block = tb;
  const noteLookup = (key: string): string | undefined => {
    const direct = typeof tb[key] === "string" ? (tb[key] as string) : undefined;
    if (direct) return direct;
    const custom = tb.custom && typeof tb.custom === "object" ? tb.custom[key] : undefined;
    if (custom) return custom;
    return props[key];
  };
  copy.annotations = copy.annotations.map((a) => {
    if (a.type === "note" && typeof a.text === "string" && a.text.includes("{{")) {
      return { ...a, text: substPlaceholders(a.text, noteLookup) };
    }
    return a;
  });
  return copy;
}
