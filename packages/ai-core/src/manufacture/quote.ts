/**
 * Instant cost and lead-time estimates per part and process: what an online
 * quoting service gives back, from the model the user already has.
 *
 * - Sheet parts (sheet-metal flat patterns, thin plates) are cut by laser,
 *   waterjet or plasma: time from the cut length at a speed for the material
 *   and thickness, plus a pierce per loop; bends on a press brake.
 * - Solids are milled (stock box around the part, removal at a material's
 *   rate, finishing by surface area, a setup per direction holes face) or
 *   printed (FDM for PLA/PETG/ABS/TPU, SLS for nylon).
 * - Every rate is an assumption the result lists and the caller can override:
 *   an estimate to compare options and spot cost drivers, not a supplier's
 *   price.
 */
import { MATERIALS } from "../materials";
import type { BodyView, Vec3 } from "../types";
import { flatParts, placedCounts, type FlatPart, type ManufactureDoc } from "./flat";
import { loopPolygon, type P2 } from "./geom";

export type Process = "cnc_mill" | "laser" | "waterjet" | "plasma" | "fdm" | "sls";
export const PROCESSES: readonly Process[] = ["cnc_mill", "laser", "waterjet", "plasma", "fdm", "sls"];
export type Family = "aluminium" | "steel" | "stainless" | "titanium" | "copper" | "plastic" | "nylon" | "wood" | "other";

export interface Rates {
  currency: string;
  /** Machine time, per hour. */
  machine_per_h: Record<Process, number>;
  /** Job setup (fixturing, nesting, file prep), hours per job; milling's is per setup. */
  setup_h: Record<Process, number>;
  /** CNC programming, hours, once per part number. */
  cam_programming_h: number;
  /** Stock price per kg by material family. */
  material_per_kg: Record<Family, number>;
  /** Share of a sheet that ends up in parts (nesting yield). */
  sheet_yield: number;
  /** Press brake: minutes per bend and per-job setup hours, at this rate per hour. */
  brake_min_per_bend: number;
  brake_setup_h: number;
  brake_per_h: number;
  /** Added on top of cost, %. */
  margin_pct: number;
  /** Working hours a day the shop gives this job. */
  shop_hours_per_day: number;
}

export const DEFAULT_RATES: Rates = {
  currency: "USD",
  machine_per_h: { cnc_mill: 80, laser: 120, waterjet: 100, plasma: 80, fdm: 6, sls: 25 },
  setup_h: { cnc_mill: 0.5, laser: 0.25, waterjet: 0.25, plasma: 0.25, fdm: 0.1, sls: 0.25 },
  cam_programming_h: 1,
  material_per_kg: { aluminium: 6, steel: 2, stainless: 6, titanium: 40, copper: 12, plastic: 8, nylon: 90, wood: 4, other: 10 },
  sheet_yield: 0.8,
  brake_min_per_bend: 0.5,
  brake_setup_h: 0.25,
  brake_per_h: 60,
  margin_pct: 0,
  shop_hours_per_day: 8,
};

/** Base lead time in days before machine time is counted (queue, finishing, shipping prep). */
const BASE_DAYS: Record<Process, number> = { cnc_mill: 5, laser: 3, waterjet: 3, plasma: 3, fdm: 2, sls: 4 };

export function familyOf(material: string | null | undefined): Family {
  const m = (material ?? "").toLowerCase();
  if (!m) return "other";
  if (/titan|ti-6al/.test(m)) return "titanium";
  if (/stainless|inox|304|316/.test(m)) return "stainless";
  if (/alumin|6061|5052|7075/.test(m)) return "aluminium";
  if (/brass|copper|bronze/.test(m)) return "copper";
  if (/steel|s235|s355|1018|1045|a36|crs|hrs|galvan/.test(m)) return "steel";
  if (/nylon|pa12|pa11/.test(m)) return "nylon";
  if (/wood|oak|ply|mdf/.test(m)) return "wood";
  if (/pla|petg|abs|asa|tpu|polycarb|acetal|pom|delrin|acrylic|pmma|hdpe|uhmw|peek|plastic/.test(m)) return "plastic";
  return "other";
}

const FAMILY_DENSITY: Record<Family, number> = { aluminium: 2.7, steel: 7.85, stainless: 8.0, titanium: 4.43, copper: 8.7, plastic: 1.2, nylon: 1.01, wood: 0.7, other: 7.85 };

/** g/cm³: the app's material table when it knows the name, else the family's. */
export function densityOf(material: string | null | undefined): number {
  if (material && MATERIALS[material]) return MATERIALS[material];
  return FAMILY_DENSITY[familyOf(material)];
}

/** Material removal rate when roughing, cm³/min, and finishing rate, cm²/min, on a 3-axis mill. */
const MRR: Record<Family, number> = { aluminium: 25, plastic: 40, nylon: 40, wood: 60, copper: 15, steel: 6, stainless: 4, titanium: 2.5, other: 8 };
const FINISH: Record<Family, number> = { aluminium: 20, plastic: 25, nylon: 25, wood: 30, copper: 15, steel: 8, stainless: 6, titanium: 4, other: 8 };

/** Cutting speed, mm/min, by process, family and thickness (fits to published fibre laser, abrasive waterjet and plasma charts). */
export function cutSpeed(process: "laser" | "waterjet" | "plasma", family: Family, t: number): number {
  const th = Math.max(0.5, t);
  if (process === "laser") {
    const k = { aluminium: 0.8, stainless: 0.9, copper: 0.5, titanium: 0.7, plastic: 1.5, wood: 1.2, nylon: 1.5, steel: 1, other: 1 }[family];
    return Math.min(30000, 20000 * th ** -1.3 * k);
  }
  if (process === "waterjet") {
    const k = { aluminium: 1, steel: 0.6, stainless: 0.55, titanium: 0.5, copper: 0.7, plastic: 2, nylon: 2, wood: 2.5, other: 0.6 }[family];
    return 1500 * th ** -1.0 * k;
  }
  return 6000 * th ** -0.8;
}

/** The thickest a process cuts well, mm; beyond it the estimate switches process and says so. */
export function maxThickness(process: "laser" | "waterjet" | "plasma", family: Family): number {
  if (process === "laser") return { aluminium: 15, stainless: 20, copper: 6, titanium: 10, plastic: 20, wood: 20, nylon: 10, steel: 25, other: 20 }[family];
  if (process === "plasma") return ["plastic", "wood", "nylon"].includes(family) ? 0 : 40;
  return 150;
}

const pierceSeconds = (process: "laser" | "waterjet" | "plasma", t: number) => (process === "laser" ? 0.5 + 0.1 * t : process === "waterjet" ? 4 + 0.5 * t : 1 + 0.1 * t);

export interface Drivers {
  /** Machine minutes per part. */
  machine_min: number;
  /** Stock bought per part, kg. */
  material_kg: number;
  setups?: number;
  cut_length_mm?: number;
  pierces?: number;
  bends?: number;
  removed_cm3?: number;
  print_h?: number;
}

export interface QuoteBreak {
  quantity: number;
  unit: number;
  total: number;
  lead_days: number;
  /** Per part at this quantity. */
  split: { material: number; machine: number; setup: number; programming: number; bending: number };
}

export interface QuoteRow {
  key: string;
  part: string;
  studio: string;
  process: Process;
  material: string;
  family: Family;
  /** Parts per build: how many the assemblies place (1 when none does). */
  per_build: number;
  drivers: Drivers;
  breaks: QuoteBreak[];
  notes: string[];
}

export interface QuoteOptions {
  /** Pieces to price; default [1, 10, 100]. The build quantity (assemblies × builds) is added. */
  quantities?: number[];
  /** Builds of the whole product (default 1): multiplies the assemblies' counts. */
  builds?: number;
  /** One process for every part, or per part (id, name or "<studio>/<part>"); default chosen per part. */
  process?: Process;
  processes?: Record<string, Process>;
  /** Override a part's material for pricing (id or name → material). */
  materials?: Record<string, string>;
  studio?: string;
  parts?: string[];
  rates?: Partial<Omit<Rates, "machine_per_h" | "setup_h" | "material_per_kg">> & { machine_per_h?: Partial<Rates["machine_per_h"]>; setup_h?: Partial<Rates["setup_h"]>; material_per_kg?: Partial<Rates["material_per_kg"]> };
}

export interface QuoteResult {
  currency: string;
  rows: QuoteRow[];
  /** Whole build per quantity of builds priced (every part × its per-build count). */
  totals: { builds: number; cost: number; lead_days: number }[];
  /** The rates used: every number above comes from these. */
  rates: Rates;
  skipped: { part: string; reason: string }[];
  warnings: string[];
}

const money = (v: number) => Math.round(v * 100) / 100;
const r1 = (v: number) => Math.round(v * 10) / 10;

function mergeRates(o?: QuoteOptions["rates"]): Rates {
  return {
    ...DEFAULT_RATES,
    ...(o ?? {}),
    machine_per_h: { ...DEFAULT_RATES.machine_per_h, ...(o?.machine_per_h ?? {}) },
    setup_h: { ...DEFAULT_RATES.setup_h, ...(o?.setup_h ?? {}) },
    material_per_kg: { ...DEFAULT_RATES.material_per_kg, ...(o?.material_per_kg ?? {}) },
  };
}

function perimeter(p: FlatPart): { length: number; loops: number } {
  let length = 0;
  for (const l of p.loops) {
    const poly: P2[] = loopPolygon(l.edges);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      length += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
  }
  return { length, loops: p.loops.length };
}

function bboxOf(b: BodyView): { min: Vec3; max: Vec3 } | null {
  if (b.bbox) return b.bbox;
  const p = b.mesh?.positions;
  if (!p || p.length < 3) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) for (let k = 0; k < 3; k++) {
    min[k] = Math.min(min[k], p[i + k]);
    max[k] = Math.max(max[k], p[i + k]);
  }
  return { min, max };
}

/** The principal directions round features face, for counting milling setups (+Z, the top, always). */
function setupsOf(b: BodyView): { setups: number; round: number } {
  const dirs = new Set<string>(["z"]);
  let round = 0;
  for (const f of b.faces ?? []) {
    if (f.type !== "cylinder" || !f.axis) continue;
    round++;
    const d = f.axis.dir;
    const a = [Math.abs(d[0]), Math.abs(d[1]), Math.abs(d[2])];
    const k = a[0] > 0.9 ? "x" : a[1] > 0.9 ? "y" : a[2] > 0.9 ? "z" : "angled";
    dirs.add(k);
  }
  // Each axis is one or two setups; count one per axis plus the flip that most parts need.
  return { setups: Math.min(4, dirs.size + 1), round };
}

const matchKey = (sel: Record<string, unknown> | undefined, studioId: string, studioName: string, id: string, name: string) => {
  if (!sel) return undefined;
  for (const k of [`${studioId}/${id}`, `${studioName}/${name}`, id, name]) if (k in sel) return sel[k];
  const lower = Object.fromEntries(Object.entries(sel).map(([k, v]) => [k.toLowerCase(), v]));
  return lower[name.toLowerCase()] ?? lower[`${studioName}/${name}`.toLowerCase()];
};

/** Prices every part of the document with each quantity. Pure: the rebuilt document in, the estimate out. */
export function estimateCosts(doc: ManufactureDoc, o: QuoteOptions = {}): QuoteResult {
  const rates = mergeRates(o.rates);
  const builds = Math.max(1, Math.round(o.builds ?? 1));
  const qtys = [...new Set((o.quantities?.length ? o.quantities : [1, 10, 100]).map((q) => Math.max(1, Math.round(q))))].sort((a, b) => a - b);
  const placed = placedCounts(doc);
  const anyAssembly = doc.assemblies.length > 0;
  const rows: QuoteRow[] = [];
  const skipped: QuoteResult["skipped"] = [];
  const warnings: string[] = [];

  const pricers = new Map<string, (q: number) => QuoteBreak>();
  /** The price of `q` pieces: material and machine per piece, setup and programming spread over the batch. */
  const pricer = (process: Process, d: Drivers, perJobSetupH: number, programmingH: number, bendCost: (q: number) => number, matPerKg: number) => (q: number): QuoteBreak => {
    const material = d.material_kg * matPerKg;
    const machine = (d.machine_min / 60) * rates.machine_per_h[process];
    const setup = (perJobSetupH * rates.machine_per_h[process]) / q;
    const programming = (programmingH * rates.machine_per_h[process]) / q;
    const bending = bendCost(q);
    const unit = (material + machine + setup + programming + bending) * (1 + rates.margin_pct / 100);
    const hours = (q * d.machine_min) / 60 + perJobSetupH + programmingH;
    return {
      quantity: q,
      unit: money(unit),
      total: money(unit * q),
      lead_days: BASE_DAYS[process] + Math.ceil(hours / rates.shop_hours_per_day),
      split: { material: money(material), machine: money(machine), setup: money(setup), programming: money(programming), bending: money(bending) },
    };
  };
  const row = (r: Omit<QuoteRow, "breaks">, price: (q: number) => QuoteBreak): QuoteRow => {
    pricers.set(r.key, price);
    return { ...r, breaks: qtys.map(price) };
  };

  // Sheet parts: flat patterns and thin plates.
  const flat = flatParts(doc, { studio: o.studio, parts: o.parts });
  warnings.push(...flat.warnings);
  const flatKeys = new Set(flat.parts.map((p) => p.key));
  for (const p of flat.parts) {
    const studio = doc.studios.find((s) => s.id === p.studio_id);
    const material = String(matchKey(o.materials, p.studio_id, p.studio, p.body, p.name) ?? p.material ?? "");
    const family = familyOf(material);
    const notes: string[] = [];
    if (!material) notes.push("No material on the part: priced as steel. Set it with set_part.");
    const fam: Family = material ? family : "steel";
    const asked = (matchKey(o.processes, p.studio_id, p.studio, p.body, p.name) as Process | undefined) ?? o.process;
    let process: Process = asked && asked !== "cnc_mill" && asked !== "fdm" && asked !== "sls" ? asked : "laser";
    if (asked === "cnc_mill" || asked === "fdm" || asked === "sls") {
      const solid = studio?.regen?.bodies.find((b) => b.id === p.body);
      if (solid) {
        rows.push(solidRow(solid, studio!.id, studio!.name, p.name, asked, material, notes));
        continue;
      }
    }
    if (p.thickness > maxThickness(process as "laser", fam)) {
      notes.push(`${p.thickness} mm is past ${process}'s range for ${fam}: priced on a waterjet.`);
      process = "waterjet";
    }
    if (process === "plasma" && maxThickness("plasma", fam) === 0) {
      notes.push(`Plasma does not cut ${fam}: priced on a laser.`);
      process = "laser";
    }
    if (p.source === "projection") notes.push("Priced as a profile cut from its outline (not sheet metal): pockets, countersinks or chamfers would need milling.");
    const per = perimeter(p);
    const speed = cutSpeed(process as "laser", fam, p.thickness);
    const machine_min = per.length / speed + (per.loops * pierceSeconds(process as "laser", p.thickness)) / 60;
    const density = densityOf(material || "Steel");
    const material_kg = ((p.size[0] * p.size[1] * p.thickness) / 1e6) * density / rates.sheet_yield;
    const bends = p.bends.length;
    const d: Drivers = { machine_min: Math.round(machine_min * 100) / 100, material_kg: Math.round(material_kg * 1000) / 1000, cut_length_mm: Math.round(per.length), pierces: per.loops, ...(bends ? { bends } : {}) };
    const bendCost = (q: number) => (bends ? (bends * rates.brake_min_per_bend * rates.brake_per_h) / 60 + (rates.brake_setup_h * rates.brake_per_h) / q : 0);
    rows.push(row({
      key: p.key, part: p.name, studio: p.studio, process, material: material || "Steel (assumed)", family: fam,
      per_build: (placed.get(p.key) ?? (anyAssembly ? 0 : 1)) || 1,
      drivers: d, notes,
    }, pricer(process, d, rates.setup_h[process], 0, bendCost, rates.material_per_kg[fam])));
  }

  function solidRow(b: BodyView, studioId: string, studioName: string, name: string, process: Process, material: string, notes: string[]): QuoteRow {
    const fam = material ? familyOf(material) : process === "fdm" ? "plastic" : process === "sls" ? "nylon" : "aluminium";
    if (!material) notes.push(`No material on the part: priced as ${process === "fdm" ? "PLA" : process === "sls" ? "nylon PA12" : "aluminium 6061"}. Set it with set_part.`);
    const density = material ? densityOf(material) : FAMILY_DENSITY[fam];
    const volume = b.volume ?? 0;
    const area = b.area ?? 0;
    const key = `${studioId}/${b.id}`;
    const per_build = (placed.get(key) ?? (anyAssembly ? 0 : 1)) || 1;
    if (process === "fdm" || process === "sls") {
      // FDM: 0.8 mm of walls and 20% infill; SLS: the solid, plus 30% powder refreshed.
      const mass_g = process === "fdm" ? (Math.min(volume, area * 0.8) + 0.2 * Math.max(0, volume - area * 0.8)) / 1000 * density : (volume / 1000) * density * 1.3;
      const print_h = process === "fdm" ? mass_g / 12 + 0.2 : volume / 1000 / 60 + 0.5;
      const d: Drivers = { machine_min: Math.round(print_h * 60), material_kg: Math.round(mass_g) / 1000, print_h: r1(print_h) };
      const perKg = process === "fdm" ? 25 : rates.material_per_kg.nylon;
      return row({ key, part: name, studio: studioName, process, material: material || (process === "fdm" ? "PLA (assumed)" : "Nylon PA12 (assumed)"), family: fam as Family, per_build, drivers: d, notes }, pricer(process, d, rates.setup_h[process], 0, () => 0, perKg));
    }
    const bb = bboxOf(b);
    const size: Vec3 = bb ? [bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]] : [0, 0, 0];
    const stock = (size[0] + 6) * (size[1] + 6) * (size[2] + 3);
    const removed = Math.max(0, stock - volume);
    const { setups, round } = setupsOf(b);
    const f = fam as Family;
    const machine_min = removed / 1000 / MRR[f] + area / 100 / FINISH[f] + round * 0.3 + setups * 2;
    const d: Drivers = { machine_min: r1(machine_min), material_kg: Math.round((stock / 1e6) * density * 1000) / 1000, setups, removed_cm3: r1(removed / 1000) };
    if (removed > 4 * volume) notes.push(`Most of the stock (${Math.round((100 * removed) / stock)}%) is cut away: a casting, weldment or sheet part could cost less.`);
    if (round > 40) notes.push(`${round} round faces: many holes or bosses; check the hole operations (recognize_holes).`);
    return row({ key, part: name, studio: studioName, process: "cnc_mill", material: material || "Aluminium 6061 (assumed)", family: f, per_build, drivers: d, notes }, pricer("cnc_mill", d, rates.setup_h.cnc_mill * setups, rates.cam_programming_h, () => 0, rates.material_per_kg[f]));
  }

  // Solids that are not sheet parts: milled or printed.
  for (const s of doc.studios) {
    if (o.studio && s.id !== o.studio && s.name.toLowerCase() !== o.studio.toLowerCase()) continue;
    if (!s.regen) continue;
    for (const b of s.regen.bodies) {
      const key = `${s.id}/${b.id}`;
      if (flatKeys.has(key)) continue;
      const own = (s.ps.collections?.parts as Record<string, { name?: string; material?: string }> | undefined)?.[b.id];
      const name = own?.name || b.name || b.id;
      if (o.parts?.length && !o.parts.some((x) => [b.id, name, `${s.name}/${name}`, key].map((y) => y.toLowerCase()).includes(x.toLowerCase()))) continue;
      if (s.regen.members?.[b.id]) {
        skipped.push({ part: name, reason: "a frame member: cut from stock (frame_cut_list)" });
        continue;
      }
      if (b.kind && b.kind !== "solid") {
        skipped.push({ part: name, reason: `a ${b.kind} body` });
        continue;
      }
      if (!b.volume) {
        skipped.push({ part: name, reason: "no volume from the rebuild" });
        continue;
      }
      const material = String(matchKey(o.materials, s.id, s.name, b.id, name) ?? own?.material ?? "");
      const fam = familyOf(material);
      const asked = (matchKey(o.processes, s.id, s.name, b.id, name) as Process | undefined) ?? o.process;
      const auto: Process = fam === "nylon" ? "sls" : fam === "plastic" && /pla|petg|abs|asa|tpu/i.test(material) ? "fdm" : "cnc_mill";
      const process: Process = asked && ["cnc_mill", "fdm", "sls"].includes(asked) ? asked : auto;
      const notes: string[] = [];
      if (asked && !["cnc_mill", "fdm", "sls"].includes(asked)) notes.push(`${asked} cuts sheet parts; this is a solid, priced as ${process}.`);
      rows.push(solidRow(b, s.id, s.name, name, process, material, notes));
    }
  }
  for (const sk of flat.skipped) if (!sk.reason.startsWith("not sheet metal") && !/thicker|not thin|too thick/i.test(sk.reason)) skipped.push({ part: sk.name, reason: sk.reason });
  // The same part can be both a skipped projection and a priced solid: keep it out of skipped then.
  const priced = new Set(rows.map((r) => r.part));
  // The whole product, n builds at a time: every part at its own batch size (its per-build count × builds × n).
  const totals = qtys.map((n) => {
    let cost = 0;
    let lead = 0;
    for (const r of rows) {
      const b = pricers.get(r.key)!(r.per_build * builds * n);
      cost += b.total;
      lead = Math.max(lead, b.lead_days);
    }
    return { builds: n * builds, cost: money(cost), lead_days: lead };
  });
  if (!rows.length && !warnings.length) warnings.push("No parts to price: the document has no solid or sheet parts with a rebuild.");
  return { currency: rates.currency, rows, totals, rates, skipped: skipped.filter((s) => !priced.has(s.part)), warnings: [...new Set(warnings)] };
}
