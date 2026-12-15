/**
 * R7-F: 3D PMI items (dimensions, GD&T, datums, surface finish, notes) as
 * stored in a Component's `pmi` collection, and the one builder both the
 * PMI panel and the agents' add_pmi / edit_pmi use, so a shorthand an agent
 * writes ("±0.1", datums "A|B|C") and a dialog's fields end up the same.
 * The server (gc-features regen/pmi.rs) measures and checks them.
 */
import type { Document, Tab } from "./types";

export const PMI_COLLECTION = "pmi";
export const PMI_VIEWS = "pmi_views";
export const PMI_TYPES = ["dimension", "gdt", "datum", "surface_finish", "note"] as const;
export type PmiType = (typeof PMI_TYPES)[number];
export const DIM_KINDS = ["linear", "diameter", "radius", "angle", "length"] as const;
/** gc-drawing's GdtSymbol, in its order (also STEP's). */
export const GDT_SYMBOLS = [
  "straightness", "flatness", "circularity", "cylindricity", "profile_line", "profile_surface",
  "angularity", "perpendicularity", "parallelism", "position", "concentricity", "symmetry", "circular_runout", "total_runout",
] as const;
export type GdtSymbol = (typeof GDT_SYMBOLS)[number];
/** Form tolerances take no datum (profiles may or may not). */
export const FORM_SYMBOLS: readonly GdtSymbol[] = GDT_SYMBOLS.slice(0, 4);
/** Orientation, location and runout need at least one datum. */
export const DATUM_SYMBOLS: readonly GdtSymbol[] = GDT_SYMBOLS.slice(6);
export const MATERIAL_MODIFIERS = ["none", "mmc", "lmc", "rfs"] as const;

export type PmiTolerance =
  | { type: "none" }
  | { type: "symmetric"; value: number }
  | { type: "deviation"; upper: number; lower: number }
  | { type: "limits"; upper: number; lower: number }
  | { type: "fit"; fit: string }
  | { type: "basic" }
  | { type: "reference" };

export interface PmiDatumRef { letter: string; modifier?: (typeof MATERIAL_MODIFIERS)[number] }
export interface GdtFrame {
  symbol: GdtSymbol;
  tolerance: number;
  diameter_zone?: boolean;
  material_modifier?: (typeof MATERIAL_MODIFIERS)[number];
  datums?: PmiDatumRef[];
}

export interface PmiItem {
  type: PmiType;
  dim?: (typeof DIM_KINDS)[number];
  refs?: string[];
  refs2?: string[];
  value?: number;
  tolerance?: PmiTolerance;
  precision?: number;
  frames?: GdtFrame[];
  letter?: string;
  ra?: number;
  process?: "optional" | "required" | "prohibited";
  lay?: string;
  text?: string;
  position?: [number, number, number];
  view?: string;
  name?: string;
}

/** The server's evaluation of one item (POST …/pmi, action evaluate). */
export interface PmiRow {
  id: string;
  type: PmiType;
  status: "ok" | "warning" | "error";
  message?: string;
  warnings?: string[];
  text?: string;
  measured?: number;
  nominal?: number;
  anchor?: [number, number, number];
  anchor2?: [number, number, number];
  position?: [number, number, number];
  refs?: string[];
  refs2?: string[];
  body?: string;
  view?: string;
  [k: string]: unknown;
}

export function pmiItemsOf(tab: Tab | undefined): Record<string, PmiItem> {
  if (!tab || tab.kind.type !== "part_studio") return {};
  return ((tab.kind.collections ?? {})[PMI_COLLECTION] ?? {}) as Record<string, PmiItem>;
}

/** The Component `key` names (id or name), or the first one. */
export function partStudioTab(doc: Document, key: unknown): { tab?: Tab; error?: string } {
  const all = Object.values(doc.tabs).filter((t) => t.kind.type === "part_studio").sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  if (typeof key !== "string" || !key.trim()) return all[0] ? { tab: all[0] } : { error: "This document has no Component." };
  const k = key.trim();
  const t = doc.tabs[k] ?? all.find((x) => x.name.toLowerCase() === k.toLowerCase());
  if (!t) return { error: `No Component ${JSON.stringify(k)}; Components: ${all.map((x) => `${x.name} (${x.id})`).join(", ") || "none"}.` };
  if (t.kind.type !== "part_studio") return { error: `${t.name} is not a Component.` };
  return { tab: t };
}

/** The first datum letter not taken (A, B, C, … without I, O, Q). */
export function nextDatumLetter(items: Record<string, PmiItem>): string {
  const taken = new Set(Object.values(items).filter((i) => i.type === "datum").map((i) => i.letter));
  for (const c of "ABCDEFGHJKLMNPRSTUVWXYZ") if (!taken.has(c)) return c;
  return "AA";
}

const NUM = String.raw`([0-9]*\.?[0-9]+)`;

/** A tolerance from the forms people write: 0.1, "±0.1", "+0.012/-0", "H7", {upper, lower}, {type: …}. */
export function parseTolerance(t: unknown): { tolerance?: PmiTolerance; error?: string } {
  if (t == null || t === "" || t === "none") return { tolerance: { type: "none" } };
  if (typeof t === "number") return t > 0 ? { tolerance: { type: "symmetric", value: t } } : { error: "tolerance: a symmetric tolerance must be positive" };
  if (typeof t === "string") {
    const s = t.trim().replace(/\s+/g, "").replace(/−/g, "-");
    let m = s.match(new RegExp(`^(?:±|\\+-|\\+/-)${NUM}$`));
    if (m) return { tolerance: { type: "symmetric", value: Number(m[1]) } };
    m = s.match(new RegExp(`^([+-]?${NUM.slice(1, -1)})/([+-]?${NUM.slice(1, -1)})$`));
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      return { tolerance: { type: "deviation", upper: Math.max(a, b), lower: Math.min(a, b) } };
    }
    if (/^[A-Za-z]{1,2}[0-9]{1,2}$/.test(s)) return { tolerance: { type: "fit", fit: s } };
    if (s === "basic" || s === "reference") return { tolerance: { type: s } };
    if (/^[0-9.]+$/.test(s)) return parseTolerance(Number(s));
    return { error: `tolerance ${JSON.stringify(t)}: write it as 0.1 or "±0.1" (symmetric), "+0.012/-0" (deviations), "H7" (fit), "basic" or "reference"` };
  }
  if (typeof t === "object") {
    const o = t as Record<string, unknown>;
    if (typeof o.type === "string") {
      switch (o.type) {
        case "none": case "basic": case "reference": return { tolerance: { type: o.type } };
        case "symmetric": return typeof o.value === "number" && o.value > 0 ? { tolerance: { type: "symmetric", value: o.value } } : { error: "tolerance: symmetric needs a positive value" };
        case "deviation": case "limits":
          if (typeof o.upper !== "number" || typeof o.lower !== "number") return { error: `tolerance: ${o.type} needs upper and lower` };
          if (o.upper < o.lower) return { error: `tolerance: upper ${o.upper} is below lower ${o.lower}` };
          return { tolerance: { type: o.type, upper: o.upper, lower: o.lower } };
        case "fit": return typeof o.fit === "string" && o.fit ? { tolerance: { type: "fit", fit: o.fit } } : { error: "tolerance: fit needs a class such as H7" };
        default: return { error: `tolerance type ${JSON.stringify(o.type)}: none, symmetric, deviation, limits, fit, basic or reference` };
      }
    }
    if (typeof o.upper === "number" && typeof o.lower === "number") return parseTolerance({ type: "deviation", upper: o.upper, lower: o.lower });
    if (typeof o.plus === "number" && typeof o.minus === "number") return parseTolerance({ type: "deviation", upper: o.plus, lower: -Math.abs(o.minus) });
  }
  return { error: `tolerance ${JSON.stringify(t)} is not understood` };
}

function parseDatums(d: unknown): { datums?: PmiDatumRef[]; error?: string } {
  if (d == null) return { datums: [] };
  const list: unknown[] = typeof d === "string" ? d.split(/[|,\s]+/).filter(Boolean) : Array.isArray(d) ? d : [d];
  const out: PmiDatumRef[] = [];
  for (const x of list) {
    if (typeof x === "string") {
      const m = x.trim().match(/^([A-Z]{1,2})(?:\(?(M|L|S)\)?)?$/);
      if (!m) return { error: `datum ${JSON.stringify(x)}: a capital letter, optionally with (M) or (L)` };
      out.push({ letter: m[1], ...(m[2] ? { modifier: m[2] === "M" ? "mmc" : m[2] === "L" ? "lmc" : "rfs" } : {}) });
    } else if (x && typeof x === "object" && typeof (x as PmiDatumRef).letter === "string") {
      const r = x as PmiDatumRef;
      out.push({ letter: r.letter, ...(r.modifier && r.modifier !== "none" ? { modifier: r.modifier } : {}) });
    } else return { error: `datum ${JSON.stringify(x)} is not a letter` };
  }
  if (out.length > 3) return { error: "a frame refers to at most three datums (primary, secondary, tertiary)" };
  return { datums: out };
}

function parseFrame(f: Record<string, unknown>): { frame?: GdtFrame; error?: string } {
  const symbol = String(f.symbol ?? "").toLowerCase().replace(/[\s-]+/g, "_") as GdtSymbol;
  if (!GDT_SYMBOLS.includes(symbol)) return { error: `symbol ${JSON.stringify(f.symbol)}: one of ${GDT_SYMBOLS.join(", ")}` };
  const tol = typeof f.tolerance === "number" ? f.tolerance : typeof f.tolerance === "string" ? Number(f.tolerance.replace(/^[⌀Ø]/, "")) : NaN;
  if (!(tol > 0)) return { error: `${symbol}: tolerance must be a positive number of mm` };
  const d = parseDatums(f.datums);
  if (d.error) return { error: d.error };
  if (FORM_SYMBOLS.includes(symbol) && d.datums!.length) return { error: `${symbol} is a form tolerance and takes no datums` };
  const mm = String(f.material_modifier ?? "none").toLowerCase();
  if (!MATERIAL_MODIFIERS.includes(mm as never)) return { error: `material_modifier ${JSON.stringify(f.material_modifier)}: none, mmc, lmc or rfs` };
  const diameter = f.diameter_zone === true || (typeof f.tolerance === "string" && /^[⌀Ø]/.test(f.tolerance));
  return { frame: { symbol, tolerance: tol, ...(diameter ? { diameter_zone: true } : {}), ...(mm !== "none" ? { material_modifier: mm as GdtFrame["material_modifier"] } : {}), datums: d.datums! } };
}

const refList = (v: unknown): string[] | undefined => (v == null ? undefined : (Array.isArray(v) ? v : [v]).map(String).filter(Boolean));

/**
 * One item from tool arguments or dialog fields, over `base` (edit_pmi):
 * `null` clears a field. Shorthands: refs as one string, a frame's fields at
 * the top level, tolerance strings, datums "A|B|C". Checks what can be
 * checked without the model; the server checks the rest.
 */
export function buildPmiItem(args: Record<string, unknown>, base?: PmiItem): { item?: PmiItem; error?: string } {
  const it: PmiItem = { ...(base ?? ({ type: "note" } as PmiItem)) };
  const type = (args.type ?? base?.type) as PmiType;
  if (!PMI_TYPES.includes(type)) return { error: `type ${JSON.stringify(args.type)}: one of ${PMI_TYPES.join(", ")}` };
  it.type = type;
  const set = <K extends keyof PmiItem>(k: K, v: PmiItem[K] | undefined | null) => {
    if (v === null) delete it[k];
    else if (v !== undefined) it[k] = v;
  };
  if ("refs" in args) set("refs", args.refs === null ? null : refList(args.refs));
  if ("refs2" in args) set("refs2", args.refs2 === null ? null : refList(args.refs2));
  for (const k of ["value", "precision", "ra"] as const) if (k in args) set(k, args[k] === null ? null : Number(args[k]));
  for (const k of ["letter", "text", "lay", "view", "name"] as const) if (k in args) set(k, args[k] === null ? null : String(args[k]));
  if ("process" in args) set("process", args.process as PmiItem["process"]);
  if ("position" in args) {
    const p = args.position;
    if (p !== null && !(Array.isArray(p) && p.length === 3 && p.every((x) => typeof x === "number"))) return { error: "position: [x, y, z] in mm" };
    set("position", p as PmiItem["position"]);
  }
  if (type === "dimension") {
    if ("dim" in args) set("dim", args.dim as PmiItem["dim"]);
    it.dim ??= it.refs2?.length ? "linear" : undefined;
    if (!it.dim || !DIM_KINDS.includes(it.dim)) return { error: `dim: one of ${DIM_KINDS.join(", ")}` };
    if ("tolerance" in args) {
      const t = parseTolerance(args.tolerance);
      if (t.error) return { error: t.error };
      if (t.tolerance!.type === "none") delete it.tolerance;
      else it.tolerance = t.tolerance;
    }
    if (it.value != null && !(Number.isFinite(it.value) && it.value > 0)) return { error: "value: a positive nominal (mm, or degrees for an angle)" };
  } else {
    delete it.dim;
    delete it.tolerance;
  }
  if (type === "gdt") {
    if ("frames" in args && args.frames != null) {
      if (!Array.isArray(args.frames) || !args.frames.length) return { error: "frames: a list of { symbol, tolerance, datums }" };
      const frames: GdtFrame[] = [];
      for (const f of args.frames) {
        const r = parseFrame(f as Record<string, unknown>);
        if (r.error) return { error: r.error };
        frames.push(r.frame!);
      }
      it.frames = frames;
    } else if ("symbol" in args) {
      const r = parseFrame({ symbol: args.symbol, tolerance: args.tolerance, diameter_zone: args.diameter_zone, material_modifier: args.material_modifier, datums: args.datums });
      if (r.error) return { error: r.error };
      it.frames = [r.frame!];
    } else if (base?.frames && ("tolerance" in args || "datums" in args || "material_modifier" in args || "diameter_zone" in args)) {
      const f0 = base.frames[0];
      const r = parseFrame({ ...f0, ...Object.fromEntries(["tolerance", "datums", "material_modifier", "diameter_zone"].filter((k) => k in args).map((k) => [k, args[k]])) });
      if (r.error) return { error: r.error };
      it.frames = [r.frame!, ...base.frames.slice(1)];
    }
    if (!it.frames?.length) return { error: "a GD&T frame needs symbol and tolerance (and datums for orientation, location and runout), or frames: [...]" };
  } else delete it.frames;
  if (type === "datum") {
    if (!it.letter || !/^[A-Z]{1,2}$/.test(it.letter) || ["I", "O", "Q"].includes(it.letter)) return { error: `letter ${JSON.stringify(it.letter ?? "")}: a capital letter, not I, O or Q` };
  } else delete it.letter;
  if (type === "surface_finish") {
    if (!(typeof it.ra === "number" && it.ra > 0)) return { error: "ra: the roughness Ra in µm, e.g. 1.6" };
  } else {
    delete it.ra;
    delete it.process;
    delete it.lay;
  }
  if (type === "note" && !it.text?.trim()) return { error: "text: what the note says" };
  if (type !== "note" && !it.refs?.length) return { error: "refs: the face or edge it is on (find_faces / find_edges list them)" };
  return { item: it };
}

/** One-line description for lists. */
export function describePmi(it: PmiItem, row?: PmiRow): string {
  const t = row?.text ?? "";
  switch (it.type) {
    case "dimension": return `${it.dim ?? "linear"} ${t}`.trim();
    case "gdt": return `${(it.frames ?? []).map((f) => f.symbol.replace("_", " ")).join(", ")} ${t.replace(/\n/g, " ")}`.trim();
    case "datum": return `datum ${it.letter}`;
    case "surface_finish": return `surface finish Ra ${it.ra}`;
    default: return `note: ${it.text}`;
  }
}
