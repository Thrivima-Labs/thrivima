// Which parts a drag can move. Dragging one part of a 1,600-part assembly used to send the whole assembly to the
// solver on every pointer move; only the parts tied to the dragged one by mates, relations or rigid groups can
// move with it, and in an imported assembly that is usually the part alone.
import type { Connector, Instance, Mate, Relation } from "./model";

export interface IslandInput {
  instances: Instance[];
  connectors: Connector[];
  mates: Mate[];
  relations: Relation[];
  groups: { instances?: string[]; suppressed?: boolean }[];
}

/**
 * The instances a drag of `seed` can reach. A fixed part is included as the ground its mates hold on to, but the
 * search does not go on through it: it does not move, so nothing beyond it feels the drag.
 */
export function dragIsland(seed: string, a: IslandInput): Set<string> {
  const fixed = new Set(a.instances.filter((i) => i.fixed && i.id !== seed).map((i) => i.id));
  const owner = new Map(a.connectors.map((c) => [c.id, c.instance]));
  const links = new Map<string, Set<string>>();
  const link = (x: string | undefined, y: string | undefined) => {
    if (!x || !y || x === y) return;
    (links.get(x) ?? links.set(x, new Set()).get(x)!).add(y);
    (links.get(y) ?? links.set(y, new Set()).get(y)!).add(x);
  };
  const mateEnds = new Map<string, [string | undefined, string | undefined]>();
  for (const m of a.mates) {
    if (m.suppressed) continue;
    const ends: [string | undefined, string | undefined] = [owner.get(m.a), owner.get(m.b)];
    mateEnds.set(m.id, ends);
    link(ends[0], ends[1]);
  }
  const memberGroups = new Map<string, string[][]>();
  for (const g of a.groups) {
    if (g.suppressed) continue;
    const ids = g.instances ?? [];
    if (ids.length < 2) continue;
    for (const id of ids) {
      const list = memberGroups.get(id);
      if (list) list.push(ids);
      else memberGroups.set(id, [ids]);
    }
  }
  const island = new Set<string>();
  const grow = (from: string) => {
    const queue = [from];
    while (queue.length) {
      const id = queue.pop()!;
      if (island.has(id)) continue;
      island.add(id);
      if (fixed.has(id)) continue;
      for (const n of links.get(id) ?? []) if (!island.has(n)) queue.push(n);
      for (const grp of memberGroups.get(id) ?? []) for (const n of grp) if (!island.has(n)) queue.push(n);
    }
  };
  grow(seed);
  // A relation makes one mate's joint follow another's: when the drag can turn one, the other's parts move too.
  const moving = (mate: string | undefined) => (mate ? (mateEnds.get(mate) ?? []).some((i) => i && island.has(i) && !fixed.has(i)) : false);
  for (let grew = true; grew; ) {
    grew = false;
    for (const r of a.relations) {
      if (moving(r.mate_a) === moving(r.mate_b)) continue;
      const before = island.size;
      for (const m of [r.mate_a, r.mate_b]) for (const i of (m && mateEnds.get(m)) || []) if (i && !fixed.has(i)) grow(i);
      // Both ends fixed on the far side: nothing to add, and nothing more to learn from this relation.
      grew ||= island.size > before;
    }
  }
  return island;
}

/** The assembly the solver needs for that drag: the island's parts and what ties them, nothing else. */
export function islandAssembly<T extends IslandInput>(a: T, island: Set<string>): T {
  const connectors = a.connectors.filter((c) => island.has(c.instance));
  const kept = new Set(connectors.map((c) => c.id));
  const mates = a.mates.filter((m) => kept.has(m.a) && kept.has(m.b));
  const mateIds = new Set(mates.map((m) => m.id));
  return {
    ...a,
    instances: a.instances.filter((i) => island.has(i.id)),
    connectors,
    mates,
    relations: a.relations.filter((r) => mateIds.has(r.mate_a) && (!r.mate_b || mateIds.has(r.mate_b))),
    groups: a.groups
      .map((g) => ({ ...g, instances: (g.instances ?? []).filter((i) => island.has(i)) }))
      .filter((g) => g.instances.length >= 2),
  };
}
