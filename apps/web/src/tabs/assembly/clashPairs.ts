/**
 * Which pairs of parts an interference check needs to look at. Parts of one
 * link never move apart, so their overlaps (a screw in its hole, a gear
 * modelled inside its servo) are modelling, not clashes; pairs the user set
 * aside are skipped; and parts whose boxes do not overlap cannot clash. On a
 * 266-part robot grouped into 7 links that leaves a few dozen pairs out of
 * 35,000, so a check along a trajectory runs in a fraction of the time.
 *
 * Ignored pairs live in the document (collection `interference_ignores`,
 * one entry per pair), so everyone sees the same set and it survives reload.
 */
import type { Box } from "./model";

/** The key of an unordered pair. */
export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export interface IgnoredPair { a: string; b: string; note?: string }
export const IGNORES = "interference_ignores";

/**
 * Pairs whose boxes overlap (grown by `margin` mm), from different links
 * (`linkOf`; parts in no link count as their own), not in `ignored`. Sweep
 * and prune along x.
 */
export function candidatePairs(boxes: ReadonlyMap<string, Box>, linkOf: (id: string) => string | undefined, ignored: ReadonlySet<string>, margin = 0.05): [string, string][] {
  const items = [...boxes.entries()].map(([id, b]) => ({ id, b, link: linkOf(id) ?? id })).sort((x, y) => x.b.min[0] - y.b.min[0]);
  const out: [string, string][] = [];
  for (let i = 0; i < items.length; i++) {
    const p = items[i];
    for (let j = i + 1; j < items.length; j++) {
      const q = items[j];
      if (q.b.min[0] > p.b.max[0] + margin) break;
      if (p.link === q.link) continue;
      if (q.b.min[1] > p.b.max[1] + margin || p.b.min[1] > q.b.max[1] + margin) continue;
      if (q.b.min[2] > p.b.max[2] + margin || p.b.min[2] > q.b.max[2] + margin) continue;
      if (ignored.has(pairKey(p.id, q.id))) continue;
      out.push(p.id < q.id ? [p.id, q.id] : [q.id, p.id]);
    }
  }
  return out;
}

/** A pair's clash along a motion: when it starts and ends, and how deep it gets. */
export interface MotionClash { a: string; b: string; from: number; to: number; depth: number; volume: number; at: number }

/** Clashes found at sample times, merged per pair into time spans. */
export function mergeClashes(samples: readonly { t: number; clashes: readonly { a: string; b: string; penetration_depth: number; volume_estimate: number }[] }[]): MotionClash[] {
  const by = new Map<string, MotionClash>();
  for (const s of samples) {
    for (const c of s.clashes) {
      const k = pairKey(c.a, c.b);
      const m = by.get(k);
      if (!m) by.set(k, { a: c.a < c.b ? c.a : c.b, b: c.a < c.b ? c.b : c.a, from: s.t, to: s.t, depth: c.penetration_depth, volume: c.volume_estimate, at: s.t });
      else {
        m.from = Math.min(m.from, s.t);
        m.to = Math.max(m.to, s.t);
        if (c.penetration_depth > m.depth) {
          m.depth = c.penetration_depth;
          m.at = s.t;
        }
        m.volume = Math.max(m.volume, c.volume_estimate);
      }
    }
  }
  return [...by.values()].sort((x, y) => x.from - y.from || y.depth - x.depth);
}
