/**
 * Region refs that no longer match exactly (R5F-19). A region id names the
 * sketch entities of its boundary ("a1+l2+l3+l4", holes after "-"); when a
 * change moves one shared piece of boundary to another entity, the stored id
 * stops matching though the region is plainly still there. The region whose
 * entities overlap most (Jaccard ≥ 0.6), with no other as close, is the one
 * meant; a tie is truly ambiguous and the user reselects. gc-features
 * resolves refs the same way on the server (`closest_region`).
 */

const entities = (id: string): Set<string> => new Set(id.split(/[+-]/).map((e) => e.split("#")[0]).filter(Boolean));

function jaccard(a: Set<string>, b: Set<string>): number {
  let common = 0;
  for (const x of a) if (b.has(x)) common++;
  const all = a.size + b.size - common;
  return all ? common / all : 0;
}

/** The id among `ids` that `id` most plausibly meant, or null (no clear match). Exact ids return themselves. */
export function closestRegionId(ids: readonly string[], id: string): string | null {
  if (ids.includes(id)) return id;
  const want = entities(id);
  if (!want.size) return null;
  const scored = ids.map((r) => ({ r, s: jaccard(want, entities(r)) })).sort((a, b) => b.s - a.s);
  const [best, next] = scored;
  if (!best || best.s < 0.6 || (next && best.s - next.s <= 1e-9)) return null;
  return best.r;
}

/**
 * Region refs of `refs` (`region:<sketch>:<id>`) rewritten to the regions their
 * sketches have now: `changed` when any moved, `lost` for those with no clear
 * match. `regionsOf` gives a sketch's current region ids, or null when unknown.
 */
export function followRegionRefs(refs: readonly string[], regionsOf: (sketch: string) => readonly string[] | null): { refs: string[]; changed: boolean; lost: string[] } {
  let changed = false;
  const lost: string[] = [];
  const out = refs.map((ref) => {
    const m = /^region:([^:]+):(.+)$/.exec(ref);
    if (!m) return ref;
    const ids = regionsOf(m[1]);
    if (!ids || ids.includes(m[2])) return ref;
    const to = closestRegionId(ids, m[2]);
    if (!to) {
      lost.push(ref);
      return ref;
    }
    changed = true;
    return `region:${m[1]}:${to}`;
  });
  return { refs: out, changed, lost };
}
