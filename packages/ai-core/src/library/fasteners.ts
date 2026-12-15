/**
 * Smart fastener insertion (modelled on SolidWorks Smart Fasteners, which
 * fills a hole series from the stack it passes through, so the length is
 * never left to the user).
 *
 * 1. `holeSites` finds the holes of an instance in the assembly: the Hole
 *    features its Component reported (size, type, counterbore) and plain
 *    cylindrical bores, each with its entry, exit and axis in world space.
 * 2. `suggestFastener` follows the axis through the parts stacked on it:
 *    the clearance holes add to the grip, a tapped hole (or a blind hole the
 *    size of a tap drill) takes the thread, and an open exit gets a nut.
 *    The length is rounded up to the next standard length, except where
 *    that would bottom out in a blind thread.
 * 3. `fastenerTransform` places the screw: its head's underside on the seat
 *    (the counterbore floor, or the entry face), its shank down the hole.
 */
import { ISO_10642, ISO_4032, ISO_4762, ISO_7089, ISO_7380, type ScrewSize } from "./families/fasteners";
import type { StandardsKernel } from "../holes";
import { ISO_7045 } from "./families/hardware";

export type Vec3 = [number, number, number];
export type M16 = number[];

/** ISO metric hole sizes (gc-core standards.rs): tap drill and clearance fits. */
export const METRIC_HOLES: { size: string; d: number; tap: number; close: number; normal: number; loose: number }[] = [
  { size: "M2", d: 2, tap: 1.6, close: 2.2, normal: 2.4, loose: 2.6 },
  { size: "M2.5", d: 2.5, tap: 2.05, close: 2.7, normal: 2.9, loose: 3.1 },
  { size: "M3", d: 3, tap: 2.5, close: 3.2, normal: 3.4, loose: 3.6 },
  { size: "M4", d: 4, tap: 3.3, close: 4.3, normal: 4.5, loose: 4.8 },
  { size: "M5", d: 5, tap: 4.2, close: 5.3, normal: 5.5, loose: 5.8 },
  { size: "M6", d: 6, tap: 5, close: 6.4, normal: 6.6, loose: 7 },
  { size: "M8", d: 8, tap: 6.8, close: 8.4, normal: 9, loose: 10 },
  { size: "M10", d: 10, tap: 8.5, close: 10.5, normal: 11, loose: 12 },
  { size: "M12", d: 12, tap: 10.2, close: 13, normal: 13.5, loose: 14.5 },
  { size: "M16", d: 16, tap: 14, close: 17, normal: 17.5, loose: 18.5 },
];

/** What a hole is for a screw: it passes through (clearance), or the screw's thread bites (tapped). */
/** "pilot": a thread-forming screw cuts its own thread in it (plastic). */
export type HoleRole = "clearance" | "tapped" | "pilot" | "other";

/** Classifies a bore by its diameter when no Hole feature says what it is. */
export function classifyBore(diameter: number): { role: HoleRole; size?: string } {
  // Exact table values first: Ø3.4 is an M3 clearance hole, though it is near M4's 3.3 tap drill.
  for (const h of METRIC_HOLES) if (Math.abs(diameter - h.tap) <= 0.02) return { role: "tapped", size: h.size };
  for (const h of METRIC_HOLES) if ([h.close, h.normal, h.loose].some((c) => Math.abs(diameter - c) <= 0.02)) return { role: "clearance", size: h.size };
  for (const h of METRIC_HOLES) if (Math.abs(diameter - h.tap) <= 0.12) return { role: "tapped", size: h.size };
  for (const h of METRIC_HOLES) if (diameter > h.d + 0.05 && diameter <= h.loose + 0.2) return { role: "clearance", size: h.size };
  return { role: "other" };
}

/** A hole in the assembly, in world space. */
export interface HoleSite {
  instance: string;
  /** Hole feature id when a Hole feature made it. */
  feature?: string;
  /** "Mounting holes", or "Ø3.4 bore". */
  label: string;
  /** Where the hole starts (on the face it was drilled from) and ends. */
  entry: Vec3;
  exit: Vec3;
  /** Unit vector from entry to exit. */
  axis: Vec3;
  diameter: number;
  role: HoleRole;
  size?: string;
  /** Blind holes end inside the part. */
  blind: boolean;
  cbore?: { diameter: number; depth: number };
  csink?: { diameter: number };
  /** The pick ref of the bore's face, `<instance>/face:…`, when known. */
  ref?: string;
  /** The screw the part is made for (a library part's known hole): its library family and configuration. */
  thread?: { family: string; screw?: string };
  // R8-A: what the Hole wizard recorded.
  /** The fastener the head was sized for (`iso4762`, `iso10642`, `iso4032`, …). */
  fastener?: string;
  /** The tapped hole's class as written (`6H`, `2B`). */
  threadClass?: string;
  /** Thread length from the entry (a tapped hole); Infinity threads it all. */
  threadLength?: number;
  pitch?: number;
  /** A fine-pitch thread (`M8x1`): the library's screws are coarse. */
  fine?: boolean;
  spotface?: { diameter: number; depth: number };
  /** The part a hole series segment belongs to. */
  body?: string;
}

// ------------------------------------------------------------------ vectors

const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: readonly number[], k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: readonly number[]): Vec3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
export const applyM = (m: M16, p: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as Vec3;
export const rotateM = (m: M16, v: readonly number[]): Vec3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as Vec3;
export function invRigid(m: M16): M16 {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
}

// ------------------------------------------------------------------ hole sites

/** The parts of a rebuilt body this needs (RegenBody and the ai-core BodyView both fit). */
export interface SiteBody {
  positions: ArrayLike<number>;
  normals?: ArrayLike<number>;
  indices?: ArrayLike<number>;
  faceInfo?: { ref: string; start: number; count: number; type: string; radius?: number | null; axis?: { origin: Vec3; dir: Vec3 } | null }[];
}

/** One Hole feature location as the server's regenerate reports it (`holes`). */
export interface HoleReport {
  feature: string;
  point: Vec3;
  axis: Vec3;
  size: string;
  kind: string;
  spec?: {
    diameter?: number; depth?: number | null; through?: boolean; cbore?: { diameter: number; depth: number } | null; csink?: { diameter: number; angle?: number } | null;
    // R8-A
    spotface?: { diameter: number; depth: number } | null; thread?: string | null; drill_depth?: number | null; fastener?: string | null; standard?: string;
  };
  // R8-A: the Hole wizard's standard, thread as written and the part of a hole series segment.
  standard?: string;
  thread?: string;
  body?: string;
}

/** Options for reading Hole features (R8-A). */
export interface SiteOptions {
  /** The instance's part: a hole series segment of another part is not its hole. */
  bodyId?: string;
  /** gc-core's parser (holes.ts), so a size like M8x1 or 1/4-20 UNC reads as the tables do. */
  standards?: Pick<StandardsKernel, "lookupThread">;
}

/** The class at the end of a thread as written: `M8x1.25-6H` → 6H, `1/4-20 UNC-2B` → 2B. */
export function threadClassOf(thread: string | null | undefined): string | undefined {
  const m = /-(\d[A-Za-z](?:\d[A-Za-z])?|[123][AB])(?:-LH)?$/.exec(thread ?? "");
  return m?.[1];
}

/** The class a screw takes for a tapped hole's class: 6H → 6g, 5H → 5g6g, 6G → 6e, 2B → 2A (ISO 965-1 fits; ASME B1.1 classes). */
export function matingClass(internal: string | undefined): string | undefined {
  if (!internal) return undefined;
  const u = /^([123])B$/i.exec(internal);
  if (u) return `${u[1]}A`;
  const m = /^(\d)([GH])(?:\d[GH])?$/.exec(internal);
  if (!m) return undefined;
  const pos = m[2] === "G" ? "e" : "g";
  return ["4", "6", "8"].includes(m[1]) ? `${m[1]}${pos}` : `${m[1]}${pos}6${pos}`;
}

/** A Hole feature's size as a screw size (`M8` for M8x1.25 and M8x1), its pitch and whether it is fine. */
export function screwSizeOf(h: Pick<HoleReport, "size" | "standard">, standards?: SiteOptions["standards"]): { size: string; pitch?: number; fine?: boolean } {
  if (standards && h.size) {
    try {
      const r = standards.lookupThread(h.size, h.standard ?? "") as { ok?: boolean; thread?: { family: string; size: string; pitch: number; series: string; designation: string } };
      if (r.ok && r.thread) {
        const t = r.thread;
        return t.family === "iso_metric" ? { size: t.size, pitch: t.pitch, fine: t.series === "fine" } : { size: t.designation, pitch: t.pitch };
      }
    } catch {
      // Fall through to the plain reading.
    }
  }
  const m = /^(M\d+(?:\.\d+)?)(?:\s*[x×]\s*(\d+(?:\.\d+)?))?/i.exec(h.size ?? "");
  if (!m) return { size: h.size };
  const size = m[1].toUpperCase();
  const coarse = ISO_4762.find((z) => z.size === size)?.pitch;
  const pitch = m[2] ? Number(m[2]) : coarse;
  return { size, pitch, fine: coarse != null && pitch != null && Math.abs(pitch - coarse) > 1e-9 };
}

interface Bore { ref: string; origin: Vec3; dir: Vec3; r: number; t0: number; t1: number }

/** The concave cylinders of a body: their axis and their extent along it (body space). */
export function bores(body: SiteBody): Bore[] {
  const out: Bore[] = [];
  const idx = body.indices;
  for (const f of body.faceInfo ?? []) {
    if (f.type !== "cylinder" || !f.axis || !f.radius || !idx) continue;
    const o = f.axis.origin, d = unit(f.axis.dir);
    let t0 = Infinity, t1 = -Infinity, inward = 0;
    for (let k = f.start; k < f.start + f.count; k++) {
      const v = idx[k];
      const p: Vec3 = [body.positions[3 * v], body.positions[3 * v + 1], body.positions[3 * v + 2]];
      const t = dot(sub(p, o), d);
      if (t < t0) t0 = t;
      if (t > t1) t1 = t;
      if (body.normals) {
        const radial = sub(sub(p, o), mul(d, t));
        inward += dot([body.normals[3 * v], body.normals[3 * v + 1], body.normals[3 * v + 2]], radial) < 0 ? 1 : -1;
      }
    }
    // Normals on a hole's wall point at its axis; on a boss or shaft, away from it.
    if (body.normals && inward <= 0) continue;
    if (Number.isFinite(t0) && t1 - t0 > 1e-3) out.push({ ref: f.ref, origin: o, dir: d, r: f.radius, t0, t1 });
  }
  return out;
}

const onAxis = (b: Bore, p: Vec3, dir: Vec3, tol = 0.05) => Math.abs(Math.abs(dot(b.dir, dir)) - 1) < 1e-3 && Math.hypot(...cross(sub(p, b.origin), b.dir)) < tol;

/**
 * Every hole of one instance in world space: Hole features first (with
 * their size and type), then plain bores that no Hole feature made.
 */
export function holeSites(instance: string, transform: M16, body: SiteBody, holes: readonly HoleReport[] = [], featureName: (id: string) => string = (id) => id, keepOther = false, opts: SiteOptions = {}): HoleSite[] {
  const all = bores(body);
  const used = new Set<string>();
  const out: HoleSite[] = [];
  const world = (b: Bore, t: number) => applyM(transform, add(b.origin, mul(b.dir, t)));
  for (const h of holes) {
    // R8-A: a hole series segment cut another part.
    if (h.body && opts.bodyId && h.body !== opts.bodyId) continue;
    const axis = unit(h.axis);
    const d = h.spec?.diameter ?? 0;
    // The wall: the bore of the hole's own diameter on its axis.
    const wall = all.find((b) => !used.has(b.ref) && onAxis(b, h.point, axis) && (!d || Math.abs(2 * b.r - d) < 0.02));
    if (!wall) continue;
    used.add(wall.ref);
    const cb = h.spec?.cbore ?? undefined;
    const sf = h.spec?.spotface ?? undefined;
    for (const head of [cb, sf]) if (head) for (const b of all) if (onAxis(b, h.point, axis) && Math.abs(2 * b.r - head.diameter) < 0.02) used.add(b.ref);
    // Entry at the drilled face (the report's point), exit at the far end of the wall.
    const tEntry = dot(sub(h.point, wall.origin), wall.dir);
    const far = Math.abs(wall.t0 - tEntry) > Math.abs(wall.t1 - tEntry) ? wall.t0 : wall.t1;
    const entry = applyM(transform, h.point);
    const exit = world(wall, far);
    const tapped = h.kind === "tapped" || h.kind === "tapered_tapped";
    const role: HoleRole = tapped ? "tapped" : h.kind === "clearance" ? "clearance" : classifyBore(d || 2 * wall.r).role;
    const sized = h.size ? screwSizeOf(h, opts.standards) : undefined;
    const threadText = h.thread ?? h.spec?.thread ?? undefined;
    const threadLength = tapped ? (h.spec?.through || h.spec?.depth == null ? Infinity : h.spec.depth) : undefined;
    out.push({
      instance, feature: h.feature, label: featureName(h.feature), entry, exit, axis: unit(sub(exit, entry)), diameter: d || 2 * wall.r, role,
      size: sized?.size || classifyBore(d || 2 * wall.r).size, blind: h.spec?.through === false && (!tapped || h.spec?.thread == null || h.spec?.drill_depth != null), ref: `${instance}/${wall.ref}`,
      ...(cb ? { cbore: { diameter: cb.diameter, depth: cb.depth } } : {}),
      ...(h.spec?.csink ? { csink: { diameter: h.spec.csink.diameter } } : {}),
      ...(sf ? { spotface: { diameter: sf.diameter, depth: sf.depth } } : {}),
      ...(h.spec?.fastener ? { fastener: h.spec.fastener } : {}),
      ...(tapped && threadClassOf(threadText) ? { threadClass: threadClassOf(threadText) } : {}),
      ...(threadLength != null ? { threadLength } : {}),
      ...(sized?.pitch ? { pitch: sized.pitch } : {}),
      ...(sized?.fine ? { fine: true } : {}),
      ...(h.body ? { body: h.body } : {}),
    });
  }
  for (const b of all) {
    if (used.has(b.ref)) continue;
    const c = classifyBore(2 * b.r);
    // Unsized bores are kept on request (the hole-stack analysis reads them with the part's material).
    if (c.role === "other" && !(keepOther && 2 * b.r >= 1 && 2 * b.r <= 12)) continue;
    // Without a Hole feature the drilled side is unknown: start from the end facing up (+Z), the usual way in.
    const a = world(b, b.t0), z = world(b, b.t1);
    const [entry, exit] = a[2] >= z[2] ? [a, z] : [z, a];
    out.push({ instance, label: `Ø${Math.round(2 * b.r * 100) / 100} bore`, entry, exit, axis: unit(sub(exit, entry)), diameter: 2 * b.r, role: c.role, size: c.size, blind: false, ref: `${instance}/${b.ref}` });
  }
  return out;
}

// ------------------------------------------------------------------ the stack and the screw

export type ScrewStandard = "iso4762" | "iso7380" | "iso7045" | "iso10642";
export const STANDARD_NAME: Record<ScrewStandard, string> = { iso4762: "ISO 4762", iso7380: "ISO 7380", iso7045: "ISO 7045", iso10642: "ISO 10642" };
export const SCREW_TABLES: Record<ScrewStandard, ScrewSize[]> = {
  iso4762: ISO_4762, iso7380: ISO_7380, iso10642: ISO_10642,
  iso7045: ISO_7045.map((z) => ({ size: z.size, d: z.d, pitch: z.pitch, dk: z.dk, k: z.k, s: 0, t: 0, b: 1e9, lengths: z.lengths })),
};

export interface FastenerSuggestion {
  size: string;
  standard: ScrewStandard;
  /** Chosen standard length, mm. */
  length: number;
  /** The length the stack needs before rounding. */
  needed: number;
  /** Material the screw passes through before its thread bites. */
  grip: number;
  /** Thread in the tapped hole (or past the nut). */
  engagement: number;
  /** What it screws into. */
  into: { kind: "tapped"; instance: string; depth: number } | { kind: "nut"; m: number } | { kind: "open" };
  /** The head's underside. */
  seat: Vec3;
  /** From the head into the hole. */
  axis: Vec3;
  /** Where a nut goes (when `into` is a nut). */
  nutAt?: Vec3;
  /** An ISO 7089 washer under the head: its underside on the part (`at`), `thickness` thick; the head sits on its top. */
  washer?: { size: string; at: Vec3; thickness: number };
  /** The library item, when it is not `standard` with `size`×`length` (a thread-forming screw): family and configuration. */
  family?: string;
  config?: string;
  /** What the BOM will call it: "ISO 7045 M3×6", "ASME B18.6.3 #1-42×3/16\"". */
  designation?: string;
  /** Plain-language reasoning: "5.5 mm plate + 4.5 mm thread = 10 → M3×10". */
  why: string;
  /** R8-A: the screw's thread class for the tapped hole's (6H → 6g, 2B → 2A). */
  threadClass?: string;
  warnings: string[];
}

/**
 * Follows `site`'s axis through the other holes on it and picks the screw.
 * `others` are the other instances' hole sites (any order).
 */
export function suggestFastener(site: HoleSite, others: readonly HoleSite[], opts: { standard?: ScrewStandard; nut?: boolean; washer?: boolean } = {}): FastenerSuggestion | { error: string } {
  const size = site.size;
  if (!size) return { error: `A Ø${Math.round(site.diameter * 100) / 100} mm hole matches no ISO metric screw from M2 to M16.` };
  const std = opts.standard ?? "iso4762";
  const table = SCREW_TABLES[std].find((s) => s.size === size);
  if (!table) return { error: `${STANDARD_NAME[std]} has no ${size} size here; try ${std === "iso4762" ? "ISO 7380" : "ISO 4762"}.` };
  const d = table.d;
  const axis = site.axis;
  const warnings: string[] = [];
  if (site.role === "tapped") {
    // Picking a tapped hole: the screw comes in through the clearance holes stacked in front of its entry.
    const front = others
      .filter((o) => o.instance !== site.instance && o.role === "clearance" && coaxial(o, site))
      .map((o) => ({ o, ...along(o, site) }))
      .filter((x) => x.t1 <= 0.6)
      .sort((p, q) => q.t1 - p.t1);
    let edge = 0;
    let outer: (typeof front)[number] | null = null;
    for (const x of front) {
      if (x.t1 < edge - 0.6) break;
      outer = x;
      edge = x.t0;
    }
    if (!outer) return { error: `This is a tapped ${size} hole with nothing clearance-drilled in front of it. Pick the clearance hole of the part it fastens.` };
    const sameWay = dot(outer.o.axis, site.axis) > 0;
    return suggestFastener({
      ...outer.o, entry: add(site.entry, mul(site.axis, edge)), exit: add(site.entry, mul(site.axis, Math.min(0, front[0].t1))), axis: site.axis,
      cbore: sameWay ? outer.o.cbore : undefined,
    }, others, opts);
  }
  // The head seats on the counterbore floor, or on the entry face; a washer (never in a counterbore, where it would
  // not fit round the head) lifts it by its thickness, which the grip then includes.
  const iso7089 = opts.washer && !site.cbore ? ISO_7089.find(([s]) => s === size) : undefined;
  const washer = iso7089 ? { size, at: site.entry, thickness: iso7089[3] } : undefined;
  if (opts.washer && site.cbore) warnings.push("No washer: the head sits in a counterbore.");
  const seat = site.cbore ? add(site.entry, mul(axis, site.cbore.depth)) : washer ? add(site.entry, mul(axis, -washer.thickness)) : site.entry;
  let grip = dot(sub(site.exit, seat), axis);
  // Holes further along the axis, ordered by where they start.
  const chain = others
    .filter((o) => o.instance !== site.instance && coaxial(o, site))
    .map((o) => ({ o, ...along(o, site, seat) }))
    .filter((x) => x.t1 > grip - 0.01)
    .sort((a, b) => a.t0 - b.t0);
  let into: FastenerSuggestion["into"] = { kind: "open" };
  let engagement = 0;
  let threadClass: string | undefined;
  for (const x of chain) {
    if (x.t0 > grip + 0.6) break;
    if (x.o.role === "clearance" && x.o.size === size) {
      grip = Math.max(grip, x.t1);
      continue;
    }
    if (x.o.role === "tapped" || (x.o.role === "other" && x.o.diameter < d)) {
      const depth = x.t1 - x.t0;
      into = { kind: "tapped", instance: x.o.instance, depth: x.o.blind ? depth : Infinity };
      // R8-A: a Hole wizard's thread may stop short of its drill.
      if (x.o.threadLength != null && Number.isFinite(x.o.threadLength) && dot(x.o.axis, axis) > 0) into.depth = Math.min(into.depth, Math.max(0, dot(sub(x.o.entry, seat), axis) + x.o.threadLength - x.t0));
      threadClass = matingClass(x.o.threadClass);
      if (x.o.size && x.o.size !== size) warnings.push(`The tapped hole is ${x.o.size}, not ${size}.`);
      engagement = Math.min(Number.isFinite(into.depth) ? into.depth : depth, 1.5 * d);
      grip = Math.max(grip, x.t0);
      break;
    }
    break;
  }
  const lengths = table.lengths;
  let needed: number, length: number, why: string;
  const f = (n: number) => String(Math.round(n * 100) / 100);
  // "5.5 mm grip" reads as "5.5 mm plate + 0.5 mm washer" when a washer is part of it.
  const gripText = (g: number) => (washer ? `${f(g - washer.thickness)} mm grip + ${f(washer.thickness)} mm washer` : `${f(g)} mm grip`);
  if (into.kind === "tapped") {
    needed = grip + engagement;
    length = lengths.find((l) => l >= needed - 1e-6) ?? lengths[lengths.length - 1];
    const room = grip + (Number.isFinite(into.depth) ? into.depth : Infinity);
    if (length > room + 1e-6) {
      // Rounding up would bottom out in the blind thread: the longest length that still bites a diameter's worth.
      const fit = [...lengths].reverse().find((l) => l <= room + 1e-6 && l >= grip + d - 1e-6);
      if (fit) {
        warnings.push(`${size}×${length} would bottom out in the ${f(into.depth)} mm deep thread, so ${size}×${fit} instead.`);
        length = fit;
      } else warnings.push(`No standard ${size} length fits: the thread is ${f(into.depth)} mm deep under a ${f(grip)} mm grip.`);
    }
    if (length > needed + 1e-6 && length - grip > engagement) engagement = Math.min(length - grip, Number.isFinite(into.depth) ? into.depth : Infinity);
    why = `${gripText(grip)} + ${f(Math.min(needed - grip, engagement))} mm thread = ${f(needed)} mm → ${size}×${length}`;
  } else {
    const nut = ISO_4032.find(([s]) => s === size);
    const m = nut ? nut[3] : d;
    const pitch = table.pitch;
    if (opts.nut !== false) {
      into = { kind: "nut", m };
      needed = grip + m + 2 * pitch;
      why = `${gripText(grip)} + ${f(m)} mm nut + 2 threads = ${f(needed)} mm → ${size}×`;
    } else {
      needed = grip + 2 * pitch;
      why = `${gripText(grip)}, nothing behind it → ${size}×`;
      warnings.push("Nothing threads the screw: add a nut or tap the part behind it.");
    }
    length = lengths.find((l) => l >= needed - 1e-6) ?? lengths[lengths.length - 1];
    if (length < needed - 1e-6) warnings.push(`${size} screws stop at ${length} mm here; the stack needs ${f(needed)} mm.`);
    why += String(length);
    engagement = Math.max(0, length - grip);
  }
  return {
    size, standard: std, length, needed, grip, engagement, into, seat, axis, why, warnings,
    ...(threadClass ? { threadClass } : {}),
    ...(into.kind === "nut" ? { nutAt: add(seat, mul(axis, grip)) } : {}),
    ...(washer ? { washer } : {}),
  };
}

function coaxial(o: HoleSite, s: HoleSite): boolean {
  const par = Math.abs(dot(o.axis, s.axis));
  if (par < 0.999) return false;
  return Math.hypot(...cross(sub(o.entry, s.entry), s.axis)) < 0.3;
}

/** Where `o` spans along `s`'s axis, measured from `from` (default `s`'s entry). */
function along(o: HoleSite, s: HoleSite, from: Vec3 = s.entry): { t0: number; t1: number } {
  const a = dot(sub(o.entry, from), s.axis), b = dot(sub(o.exit, from), s.axis);
  return { t0: Math.min(a, b), t1: Math.max(a, b) };
}

/**
 * The screw's placement: its local +Z (towards the head) against the hole's
 * axis, its origin on the seat. Library screws have the head's underside at
 * z = 0 and the shank down -Z.
 */
export function fastenerTransform(seat: Vec3, axis: Vec3, outward = true): M16 {
  const z = unit(outward ? mul(axis, -1) : axis);
  const ref: Vec3 = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  // x is perpendicular to z, in the plane of z and ref.
  const xx = unit(cross(cross(z, ref), z));
  const y = cross(z, xx);
  return [xx[0], y[0], z[0], seat[0], xx[1], y[1], z[1], seat[1], xx[2], y[2], z[2], seat[2], 0, 0, 0, 1];
}

/** A connector frame of `transform`'s instance at a world point and axes, in that instance's own space. */
export function localFrame(transform: M16, origin: Vec3, xAxis: Vec3, zAxis: Vec3): { origin: Vec3; x_axis: Vec3; z_axis: Vec3 } {
  const inv = invRigid(transform);
  return { origin: applyM(inv, origin), x_axis: unit(rotateM(inv, xAxis)), z_axis: unit(rotateM(inv, zAxis)) };
}

/** Sites of the same Hole feature on the same instance (a pattern of holes filled at once). */
export function siblings(site: HoleSite, all: readonly HoleSite[]): HoleSite[] {
  if (site.feature) return all.filter((s) => s.instance === site.instance && s.feature === site.feature);
  // Plain bores (an extruded cut of a bolt circle, not a Hole feature) were one group each, so a flange's 20 holes read as
  // 20 rows to fill one by one (jet-engine run, 2026-12-06). Bores of one size, drilled the same way from the same
  // face to the same depth, are one pattern.
  const along = (p: Vec3) => p[0] * site.axis[0] + p[1] * site.axis[1] + p[2] * site.axis[2];
  const depth = (h: HoleSite) => Math.hypot(h.exit[0] - h.entry[0], h.exit[1] - h.entry[1], h.exit[2] - h.entry[2]);
  return all.filter((s) => s === site || (
    !s.feature && s.instance === site.instance && s.blind === site.blind && Math.abs(s.diameter - site.diameter) < 1e-3 &&
    along(s.axis) > 1 - 1e-6 && Math.abs(along(s.entry) - along(site.entry)) < 1e-2 && Math.abs(depth(s) - depth(site)) < 1e-2
  ));
}
