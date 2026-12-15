/**
 * Hole-stack analysis for smart fasteners: what each hole in an assembly is
 * for a screw, read from everything the document knows rather than from
 * the bore's diameter alone.
 *
 * In order of trust:
 * 1. A library part's known holes (`collections.library.holes` by Hole
 *    feature, `bores` by diameter): the STS3215's Ø1.5 thread-forming
 *    pilots, a horn's M3 threads.
 * 2. A Hole feature's own type and size: a clearance M3 with a Ø6.5
 *    counterbore is M3, a tapped M3 is a thread.
 * 3. The bore's diameter, with the part's material: in plastic a hole the
 *    size of a thread-forming screw's pilot is a pilot.
 *
 * Counterbores made without a Hole feature (two coaxial bores, the wider
 * one at the entry) are folded into the narrow hole, so a Ø6.5 counterbore
 * is never read as an M6 hole. Hardware (screws, nuts, washers) has no
 * holes to fill: a nut's bore is not a place for another screw.
 */
import { TAPPING_SCREWS } from "./families/hardware";
import { classifyBore, holeSites, type HoleReport, type HoleSite, type M16, type SiteBody, type SiteOptions, type Vec3 } from "./fasteners";
import type { BoreThread, HoleThread } from "./types";

import { HARDWARE_FAMILIES } from "./meta";

/** Plastics a thread-forming screw is made for (printed and moulded parts). */
export function isPlastic(material: string | null | undefined): boolean {
  return !!material && /\b(pla|abs|petg?|asa|nylon|pa ?\d*|pc|polycarbonate|pom|delrin|acetal|tpu|resin|plastic|pp|hdpe|pei|ultem|peek)\b/i.test(material);
}

/** What the analysis knows about one instance besides its geometry. */
export interface InstanceFacts {
  /** The library family of the instance's Component, when it is a library part. */
  family?: string | null;
  /** Its known threaded holes and bores. */
  threads?: { holes: Record<string, HoleThread>; bores: BoreThread[] };
  /** The part's material ("PLA"), when set. */
  material?: string | null;
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const near = (a: Vec3, b: Vec3, tol: number) => Math.hypot(...sub(a, b)) < tol;
const sameAxis = (a: HoleSite, b: HoleSite) => Math.abs(Math.abs(dot(a.axis, b.axis)) - 1) < 1e-3 && Math.hypot(...cross(sub(a.entry, b.entry), a.axis)) < 0.05;

/** The thread-forming size whose pilot this diameter is, if any (within 0.08 mm). */
export function pilotSize(diameter: number): string | undefined {
  let best: { size: string; err: number } | undefined;
  for (const z of TAPPING_SCREWS) {
    const err = Math.abs(diameter - z.pilot);
    if (err <= 0.08 && (!best || err < best.err)) best = { size: z.size, err };
  }
  return best?.size;
}

/** The clearance size of a thread-forming screw a hole passes (#1-42 through a Ø2 to Ø2.4 hole). */
export function tappingClearance(diameter: number, size: string): boolean {
  const z = TAPPING_SCREWS.find((t) => t.size === size);
  return !!z && diameter >= z.d + 0.05 && diameter <= z.d + 0.8;
}

/**
 * Folds bores made without a Hole feature into the hole they belong to: a
 * wider coaxial bore that ends where a narrower one starts is its
 * counterbore. A plain bore on the axis of a Hole feature's hole is part of
 * that hole (its counterbore, or the wall the report already covers).
 */
export function foldCounterbores(sites: readonly HoleSite[]): HoleSite[] {
  const out = sites.map((s) => ({ ...s }));
  const drop = new Set<HoleSite>();
  for (const wide of out) {
    if (wide.feature) continue;
    for (const narrow of out) {
      if (narrow === wide || drop.has(narrow) || narrow.instance !== wide.instance || narrow.diameter >= wide.diameter - 0.05 || !sameAxis(wide, narrow)) continue;
      // The wide bore's one end meets the narrow bore's end: the far end of the wide one is the entry.
      const ends: [Vec3, Vec3][] = [[wide.entry, wide.exit], [wide.exit, wide.entry]];
      const meet = ends.find(([, inner]) => near(inner, narrow.entry, 0.05) || near(inner, narrow.exit, 0.05));
      if (!meet && !narrow.feature) continue;
      if (meet) {
        const [outer, inner] = meet;
        const depth = Math.hypot(...sub(inner, outer));
        const exit = near(inner, narrow.entry, 0.05) ? narrow.exit : narrow.entry;
        const axis = sub(exit, outer);
        const l = Math.hypot(...axis) || 1;
        Object.assign(narrow, {
          entry: outer, exit, axis: [axis[0] / l, axis[1] / l, axis[2] / l] as Vec3,
          cbore: narrow.cbore ?? { diameter: wide.diameter, depth },
        });
      }
      drop.add(wide);
      break;
    }
  }
  return out.filter((s) => !drop.has(s));
}

/**
 * Corrects one site's role and size from the instance's facts (library
 * threads, material). `drilled`: a drilled Hole feature or a plain bore,
 * whose diameter is all there is to go by.
 */
export function threadAware(site: HoleSite, facts: InstanceFacts, drilled = !site.feature): HoleSite {
  const known = site.feature ? facts.threads?.holes[site.feature] : undefined;
  const bore = known ? undefined : facts.threads?.bores.find((b) => Math.abs(b.diameter - site.diameter) <= 0.05);
  const hint = known ?? bore;
  if (hint) return { ...site, role: hint.role, size: hint.size, thread: { family: hint.family, ...(hint.screw ? { screw: hint.screw } : {}) } };
  if (!drilled) return site;
  // In plastic, a hole a thread-forming screw's pilot wide takes that screw, before it reads as a tap drill.
  if (isPlastic(facts.material)) {
    const pilot = pilotSize(site.diameter);
    if (pilot) return { ...site, role: "pilot", size: pilot, thread: { family: "tapping-screw" } };
  }
  const c = classifyBore(site.diameter);
  if (c.role !== "other") return { ...site, role: c.role, size: c.size };
  // Too small for a metric clearance: a thread-forming screw's clearance (#1 through Ø2).
  const tap = TAPPING_SCREWS.find((z) => tappingClearance(site.diameter, z.size));
  return tap ? { ...site, role: "clearance", size: tap.size } : { ...site, role: "other", size: undefined };
}

/**
 * Every hole of one instance a screw can use, in world space, read from
 * everything known about it. Hardware has none.
 */
export function stackSites(instance: string, transform: M16, body: SiteBody, holes: readonly HoleReport[], facts: InstanceFacts, featureName?: (id: string) => string, opts: SiteOptions = {}): HoleSite[] {
  if (facts.family && HARDWARE_FAMILIES.has(facts.family)) return [];
  // Drilled holes keep their geometry here; their role is decided below.
  const drilled = new Set(holes.filter((h) => h.kind === "drilled").map((h) => h.feature));
  const reports = holes.map((h) => (h.kind === "drilled" ? { ...h, size: "" } : h));
  const raw = holeSites(instance, transform, body, reports, featureName, true, opts);
  return foldCounterbores(raw).map((s) => threadAware(s, facts, !s.feature || drilled.has(s.feature))).filter((s) => s.role !== "other");
}
