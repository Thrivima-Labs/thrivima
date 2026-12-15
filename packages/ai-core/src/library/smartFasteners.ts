/**
 * The smart fastener suggestion engine (modelled on SolidWorks Smart
 * Fasteners, which reads the hole series and its stack; it beats it on
 * plastics, where it knows thread-forming pilots).
 *
 * From the hole picked, along its axis through the stack:
 * - a tapped or threaded hole behind the clearance holes takes a machine
 *   screw of its size, and no nut;
 * - a thread-forming pilot (a printed or moulded part's, or a library
 *   part's known pilot such as the STS3215's) takes a thread-forming screw;
 * - only a stack of clearance holes takes a screw and a nut.
 * The screw family follows the threaded part when it says (a servo horn is
 * made for ISO 7045 pan heads), else the head style asked for. Lengths are
 * the family's standard lengths, never bottoming out in a blind thread.
 */
import { ISO_4032, ISO_7089 } from "./families/fasteners";
import { TAPPING_SCREWS, tappingConfig } from "./families/hardware";
import { matingClass, SCREW_TABLES, STANDARD_NAME, type FastenerSuggestion, type HoleSite, type ScrewStandard, type Vec3 } from "./fasteners";

export type HeadChoice = "auto" | ScrewStandard;

export interface SmartOptions {
  /** "auto": the threaded part's own screw where it names one, else ISO 4762. */
  head?: HeadChoice;
  /** Through stacks get a nut (default true). */
  nut?: boolean;
  /** An ISO 7089 washer under each head (not in a counterbore). */
  washer?: boolean;
  /** Air between the parts of a stack that still counts as one stack, mm (default 3). */
  gap?: number;
}

const add = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul = (a: readonly number[], k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const f2 = (n: number) => String(Math.round(n * 100) / 100);

function coaxial(o: HoleSite, s: HoleSite): boolean {
  return Math.abs(dot(o.axis, s.axis)) >= 0.999 && Math.hypot(...cross(sub(o.entry, s.entry), s.axis)) < 0.3;
}
function span(o: HoleSite, s: HoleSite, from: Vec3): { t0: number; t1: number } {
  const a = dot(sub(o.entry, from), s.axis), b = dot(sub(o.exit, from), s.axis);
  return { t0: Math.min(a, b), t1: Math.max(a, b) };
}

/** A screw size's major diameter and pitch, for metric and thread-forming sizes. */
export function threadOf(size: string): { d: number; pitch: number } | undefined {
  const t = TAPPING_SCREWS.find((z) => z.size === size);
  if (t) return { d: t.d, pitch: t.pitch };
  const m = SCREW_TABLES.iso4762.find((z) => z.size === size) ?? SCREW_TABLES.iso7045.find((z) => z.size === size);
  return m ? { d: m.d, pitch: m.pitch } : undefined;
}

/** Standard lengths (mm, with their labels) of a size in a family. */
export function familyLengths(family: string, size: string): { mm: number; label: string }[] {
  if (family === "tapping-screw") return (TAPPING_SCREWS.find((z) => z.size === size)?.lengths ?? []).map(([label, mm]) => ({ mm, label }));
  const t = SCREW_TABLES[family as ScrewStandard]?.find((z) => z.size === size);
  return (t?.lengths ?? []).map((l) => ({ mm: l, label: String(l) }));
}

/** The library configuration of a screw: "M3×6", "#1-42×3/16\"". */
export function itemConfig(family: string, size: string, lengthMm: number): string {
  if (family === "tapping-screw") {
    const z = TAPPING_SCREWS.find((t) => t.size === size);
    const l = z?.lengths.find(([, mm]) => Math.abs(mm - lengthMm) < 0.01);
    return z && l ? tappingConfig(z, l[0]) : `${size}×${lengthMm}`;
  }
  return `${size}×${Math.round(lengthMm * 1000) / 1000}`;
}

/** What the BOM calls it. */
export function itemDesignation(family: string, size: string, lengthMm: number): string {
  if (family === "tapping-screw") return `${size.startsWith("PT") ? "Thread-forming screw" : "ASME B18.6.3"} ${itemConfig(family, size, lengthMm)}`;
  return `${STANDARD_NAME[family as ScrewStandard] ?? family} ${itemConfig(family, size, lengthMm)}`;
}

/** The screw families smart fastening may place (and recognise as already placed). */
export const SCREW_FAMILIES = new Set(["iso4762", "iso7380", "iso10642", "iso7045", "tapping-screw"]);

/** R8-A: the library screw a Hole wizard's fastener choice sized the head for. */
export const HOLE_FASTENER_FAMILY: Record<string, string> = { iso4762: "iso4762", iso7380: "iso7380", iso10642: "iso10642" };

/**
 * The fastener for `site` from the stack on its axis. `others` are every
 * other instance's sites (thread-aware, from `stackSites`).
 */
export function suggestSmartFastener(site: HoleSite, others: readonly HoleSite[], opts: SmartOptions = {}): FastenerSuggestion | { error: string } {
  const gap = opts.gap ?? 3;
  const pool = others.filter((o) => o.instance !== site.instance && coaxial(o, site));
  if (site.role === "tapped" || site.role === "pilot") {
    // A threaded hole: the screw comes in through the clearance holes in front of it.
    const front = pool.filter((o) => o.role === "clearance").map((o) => ({ o, ...span(o, site, site.entry) })).filter((x) => x.t1 <= gap).sort((p, q) => q.t1 - p.t1);
    let edge = 0, outer: (typeof front)[number] | null = null;
    for (const x of front) {
      if (x.t1 < edge - gap) break;
      outer = x;
      edge = x.t0;
    }
    if (!outer) return { error: `This is ${site.role === "pilot" ? `a pilot for a ${site.size} thread-forming screw` : `a threaded ${site.size} hole`} with nothing clearance-drilled in front of it. Pick the clearance hole of the part it fastens.` };
    const sameWay = dot(outer.o.axis, site.axis) > 0;
    return suggestSmartFastener({ ...outer.o, entry: add(site.entry, mul(site.axis, edge)), exit: add(site.entry, mul(site.axis, Math.min(0, front[0].t1))), axis: site.axis, cbore: sameWay ? outer.o.cbore : undefined }, [...others, site], opts);
  }
  if (site.role !== "clearance") return { error: `A Ø${f2(site.diameter)} mm hole takes no screw this library has.` };
  const axis = site.axis;
  const warnings: string[] = [];
  // The head seats on the counterbore or spotface floor or the entry face (or on a washer there); a spotface
  // made for an ISO 4032 nut is the nut's seat, not the head's.
  const headSpot = site.spotface && site.fastener !== "iso4032" ? site.spotface : undefined;
  let seat = site.cbore ? add(site.entry, mul(axis, site.cbore.depth)) : headSpot ? add(site.entry, mul(axis, headSpot.depth)) : site.entry;
  // Clearance holes behind the first, then what the thread bites.
  const chain = pool.map((o) => ({ o, ...span(o, site, seat) })).sort((a, b) => a.t0 - b.t0);
  let grip = dot(sub(site.exit, seat), axis);
  let into: { site: HoleSite; t0: number; depth: number } | null = null;
  const through: HoleSite[] = [site];
  for (const x of chain) {
    if (x.t1 <= grip - 0.01) continue;
    if (x.t0 > grip + gap) break;
    if (x.o.role === "clearance") {
      through.push(x.o);
      grip = Math.max(grip, x.t1);
      continue;
    }
    if (x.o.role === "tapped" || x.o.role === "pilot") {
      into = { site: x.o, t0: Math.max(grip, x.t0), depth: x.o.blind ? x.t1 - Math.max(grip, x.t0) : Infinity };
      // R8-A: a Hole wizard's thread may be shorter than its drill: the screw must not run past the thread.
      const tl = x.o.threadLength;
      if (tl != null && Number.isFinite(tl) && dot(x.o.axis, axis) > 0) {
        const threadEnd = dot(sub(x.o.entry, seat), axis) + tl;
        into.depth = Math.min(into.depth, Math.max(0, threadEnd - into.t0));
      }
      grip = Math.max(grip, x.t0);
    }
    break;
  }
  // R8-A: a far part spotfaced for an ISO 4032 nut takes the nut on its spotface floor.
  const last = through[through.length - 1];
  const nutSpot = !into && last !== site && last.spotface && last.fastener === "iso4032" && dot(last.axis, axis) < 0 ? last.spotface : undefined;
  if (nutSpot) grip -= nutSpot.depth;
  // The screw's size: the thread's, when the clearance holes pass it; else the clearance holes'.
  const size = into?.site.size ?? site.size;
  if (!size) return { error: `A Ø${f2(site.diameter)} mm hole matches no screw size here.` };
  const th = threadOf(size);
  if (!th) return { error: `No library screw has a ${size} thread.` };
  const narrowest = Math.min(...through.map((t) => t.diameter));
  if (narrowest < th.d + 0.05) return { error: `A ${size} screw (Ø${f2(th.d)} mm) does not pass the Ø${f2(narrowest)} mm hole in front of the thread.` };
  if (into && site.size && site.size !== size && !site.size.startsWith("#") && !site.size.startsWith("PT") && !size.startsWith("#") && !size.startsWith("PT")) {
    warnings.push(`The clearance hole is for ${site.size}; the thread behind it is ${size}.`);
  }
  // The family: a thread-forming screw into a pilot; the threaded part's own screw when it names one; else the head asked for.
  const head = opts.head ?? "auto";
  const hint = into?.site.thread;
  let family: string;
  const fromHole = site.fastener ? HOLE_FASTENER_FAMILY[site.fastener] : undefined;
  if (into?.site.role === "pilot" || size.startsWith("#") || size.startsWith("PT")) family = "tapping-screw";
  // The head the clearance hole was made for first (R8-A), then the threaded part's own screw, then ISO 4762.
  else if (head === "auto") family = fromHole ?? (hint?.family && SCREW_FAMILIES.has(hint.family) && hint.family !== "tapping-screw" ? hint.family : "iso4762");
  else family = head;
  if (family === "iso10642" && !site.csink) warnings.push("No countersink at this hole: a countersunk head stands proud of the face.");
  else if (site.csink && family !== "iso10642" && family !== "tapping-screw") warnings.push(`The hole is countersunk for a flat head; ${STANDARD_NAME[family as ScrewStandard] ?? family} does not sit flush (ISO 10642 does).`);
  if (into?.site.fine) warnings.push(`The thread is fine pitch; the library's ${size} screws are coarse (P ${th.pitch} mm).`);
  let lengths = familyLengths(family, size);
  if (!lengths.length && family !== "iso4762") {
    warnings.push(`${STANDARD_NAME[family as ScrewStandard] ?? family} has no ${size}; ISO 4762 instead.`);
    family = "iso4762";
    lengths = familyLengths(family, size);
  }
  if (!lengths.length) return { error: `No ${size} screw in the library.` };
  // A washer under the head (never in a counterbore, where it would not fit round the head) adds to the grip.
  const w = opts.washer && !site.cbore && family !== "tapping-screw" && family !== "iso10642" ? ISO_7089.find(([s]) => s === size) : undefined;
  if (opts.washer && site.cbore) warnings.push("No washer: the head sits in a counterbore.");
  if (opts.washer && family === "iso10642") warnings.push("No washer: a countersunk head sits in its countersink.");
  const washer = w ? { size, at: site.entry, thickness: w[3] } : undefined;
  if (washer) {
    seat = add(site.entry, mul(axis, -washer.thickness));
    grip += washer.thickness;
    if (into) into = { ...into, t0: into.t0 + washer.thickness };
  }
  const gripText = washer ? `${f2(grip - washer.thickness)} mm grip + ${f2(washer.thickness)} mm washer` : `${f2(grip)} mm grip`;
  let length: number, needed: number, engagement: number, why: string;
  let result: FastenerSuggestion["into"];
  if (into) {
    const room = into.depth;
    // Thread to engage: 1.5 d of a machine thread, 1.4 d formed in plastic (makers ask 1.4 to 2 d), never more than the
    // threaded hole is long (a horn's thread is only as thick as the horn).
    const holeLength = Math.abs(dot(sub(into.site.exit, into.site.entry), axis));
    const want = Math.min(into.site.role === "pilot" ? 1.4 * th.d : 1.5 * th.d, holeLength, Number.isFinite(room) ? room - (into.site.role === "pilot" ? 0.3 : 0) : Infinity);
    needed = grip + Math.max(want, 0);
    const up = lengths.find((l) => l.mm >= needed - 1e-6) ?? lengths[lengths.length - 1];
    length = up.mm;
    if (length > grip + room + 1e-6) {
      // Rounding up would bottom out in the blind thread: the longest length that still bites.
      const minBite = into.site.role === "pilot" ? 1.2 * th.d : th.d;
      const fit = [...lengths].reverse().find((l) => l.mm <= grip + room + 1e-6 && l.mm >= grip + minBite - 1e-6);
      if (fit) {
        warnings.push(`${itemConfig(family, size, length)} would bottom out in the ${f2(room)} mm deep ${into.site.role === "pilot" ? "pilot" : "thread"}, so ${itemConfig(family, size, fit.mm)} instead.`);
        length = fit.mm;
      } else warnings.push(`No standard ${size} length fits: the ${into.site.role === "pilot" ? "pilot" : "thread"} is ${f2(room)} mm deep under a ${f2(grip)} mm grip.`);
    }
    engagement = Math.min(length - grip, Number.isFinite(room) ? room : Infinity);
    if (engagement < (into.site.role === "pilot" ? 1.2 : 1) * th.d - 1e-6) warnings.push(`Only ${f2(engagement)} mm of thread engages; ${f2((into.site.role === "pilot" ? 1.5 : 1) * th.d)} mm or more holds better.`);
    result = { kind: "tapped", instance: into.site.instance, depth: room };
    why = `${gripText} + ${f2(Math.max(0, needed - grip))} mm ${into.site.role === "pilot" ? "formed thread" : "thread"} = ${f2(needed)} mm → ${itemConfig(family, size, length)}`;
    if (into.site.threadClass && matingClass(into.site.threadClass)) why += ` (${matingClass(into.site.threadClass)} for the ${into.site.threadClass} thread)`;
  } else {
    if (family === "tapping-screw") return { error: `A ${size} thread-forming screw needs a pilot hole behind the clearance holes; there is none on this axis.` };
    const nut = ISO_4032.find(([s]) => s === size);
    const m = nut ? nut[3] : th.d;
    if (opts.nut !== false) {
      result = { kind: "nut", m };
      if (nutSpot) warnings.push(`The nut sits in the ${f2(nutSpot.diameter)} mm spotface made for it.`);
      needed = grip + m + 2 * th.pitch;
      why = `${gripText} + ${f2(m)} mm nut + 2 threads = ${f2(needed)} mm → `;
    } else {
      result = { kind: "open" };
      needed = grip + 2 * th.pitch;
      why = `${gripText}, nothing behind it → `;
      warnings.push("Nothing threads the screw: add a nut or tap the part behind it.");
    }
    const up = lengths.find((l) => l.mm >= needed - 1e-6) ?? lengths[lengths.length - 1];
    length = up.mm;
    if (length < needed - 1e-6) warnings.push(`${size} screws stop at ${length} mm here; the stack needs ${f2(needed)} mm.`);
    why += itemConfig(family, size, length);
    engagement = Math.max(0, length - grip);
  }
  const standard: ScrewStandard = family === "iso7380" || family === "iso7045" || family === "iso10642" ? family : "iso4762";
  const threadClass = matingClass(into?.site.threadClass);
  return {
    size, standard, length, needed, grip, engagement, into: result, seat, axis, why, warnings,
    ...(threadClass ? { threadClass } : {}),
    family, config: itemConfig(family, size, length), designation: itemDesignation(family, size, length),
    ...(result.kind === "nut" ? { nutAt: add(seat, mul(axis, grip)) } : {}),
    ...(washer ? { washer } : {}),
  } as FastenerSuggestion;
}
