/**
 * Which sketch regions a profile field offers in bulk, and which it starts
 * with. "Select all" in the list used to tick the regions of every sketch in
 * the Part Studio (other planes, sketches already extruded) and the feature
 * failed; a region list is about the sketch being extruded.
 */
import { segPoints } from "./refDetail";
import type { Region } from "./sketch/sketchModel";

/** `region:<sketch>:<region>` → the sketch's feature id. */
export function regionSketch(ref: string): string | null {
  if (!ref.startsWith("region:")) return null;
  const rest = ref.slice("region:".length);
  const i = rest.lastIndexOf(":");
  return i > 0 ? rest.slice(0, i) : null;
}

/**
 * The refs "Select all" means: every region of the sketches the field
 * already holds regions of; with none chosen yet, those of `current` (the
 * sketch just finished), else of the newest sketch the list offers (it lists
 * the newest sketch first). Faces
 * and other refs the field holds stay; faces are never ticked in bulk.
 */
export function regionsInPlay(all: readonly string[], chosen: readonly string[], current: string | null): { refs: string[]; sketches: string[] } {
  const sketchesOf = (refs: readonly string[]) => [...new Set(refs.map(regionSketch).filter((s): s is string => !!s))];
  const offered = sketchesOf(all);
  let sketches = sketchesOf(chosen).filter((s) => offered.includes(s));
  if (!sketches.length) sketches = current && offered.includes(current) ? [current] : offered.slice(0, 1);
  const inPlay = new Set(sketches);
  const regions = all.filter((r) => inPlay.has(regionSketch(r) ?? ""));
  const others = chosen.filter((r) => !regionSketch(r));
  return { refs: [...others, ...regions], sketches };
}

/**
 * The one profile a sketch obviously means: its only region, or one outer
 * region whose holes are all the other regions (a plate with holes; the holes'
 * disks are not part of it). Null when the choice is the user's.
 */
export function soleProfile(regions: readonly Region[]): Region | null {
  if (regions.length === 1) return regions[0];
  // The one with a hole for each other region (those are the holes' disks; an island in a hole would be
  // one more region). Not the largest by area: a tube's bore or a box's inside outweighs its thin wall.
  const outer = regions.filter((r) => r.holes.length > 0 && r.holes.length === regions.length - 1);
  return outer.length === 1 ? outer[0] : null;
}

function insideLoop(pt: readonly [number, number], loop: Region["outer"]): boolean {
  const poly = loop.segs.flatMap(segPoints);
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/**
 * The regions a sketch's outlines make, without what fills their holes: every
 * region not lying inside another region's outline. A tube's wall, not its
 * bore; a box's wall, not its inside; all four of four separate circles
 * (book survey 3d-d-02: "Extrude Sketch N" took the largest region, the bore).
 */
export function outerProfiles(regions: readonly Region[]): Region[] {
  return regions.filter((r) => !regions.some((o) => o !== r && o.holes.length > 0 && insideLoop(r.inside, o.outer)));
}

/** True when `r` lies in another region's hole (a bore's disk): its list row says "hole". */
const outerCache = new WeakMap<readonly Region[], Set<Region>>();
export function fillsHole(regions: readonly Region[], r: Region): boolean {
  let outer = outerCache.get(regions);
  if (!outer) {
    outer = new Set(outerProfiles(regions));
    outerCache.set(regions, outer);
  }
  return regions.includes(r) && !outer.has(r);
}

type RefsParam = { t: string; v?: unknown };

/**
 * Which features already use each region: `region:<sketch>:<id>` → feature names, in
 * feature order. `skip` is the feature being edited (its own picks are not a use).
 */
export function regionUse(features: readonly { id: string; name: string; suppressed?: boolean; params: Record<string, RefsParam> }[], skip: string | null): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of features) {
    if (f.id === skip || f.suppressed) continue;
    for (const v of Object.values(f.params)) {
      if (v.t !== "refs" || !Array.isArray(v.v)) continue;
      for (const r of v.v) {
        if (typeof r !== "string" || !r.startsWith("region:")) continue;
        const names = out.get(r) ?? [];
        if (!names.includes(f.name)) out.set(r, [...names, f.name]);
      }
    }
  }
  return out;
}

/**
 * The order of a profile list (book phase 3, 3D-18 and 3D-23: every older sketch's regions, used
 * ones too, sat among the new ones and a pick by size took an old region). `sketches` oldest
 * first, as the feature list has them. The sketch in play (`current`: the one the field already
 * holds regions of, or the one just finished) comes first, then sketches newest first, those
 * with an unused region before those all used. In each sketch its unused regions come before
 * the used ones. Nothing is left out: extruding a region twice is legal.
 */
export function orderRegionRefs(sketches: readonly { id: string; refs: readonly string[] }[], current: string | null, used: ReadonlyMap<string, unknown>): string[] {
  const newest = [...sketches].reverse();
  const fresh = (s: { refs: readonly string[] }) => s.refs.some((r) => !used.has(r));
  const order = [
    ...newest.filter((s) => s.id === current),
    ...newest.filter((s) => s.id !== current && fresh(s)),
    ...newest.filter((s) => s.id !== current && !fresh(s)),
  ];
  return order.flatMap((s) => [...s.refs.filter((r) => !used.has(r)), ...s.refs.filter((r) => used.has(r))]);
}
