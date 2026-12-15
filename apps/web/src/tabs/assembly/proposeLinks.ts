/**
 * "Group into links": rigid groups proposed for an imported assembly, which
 * arrives as hundreds of loose parts (the SO-101 arm: 266 instances, only the
 * base fixed, 1590 DOF). The user reviews the proposal before anything changes.
 *
 * The rules, in order of strength:
 * 1. Hardware joins hardware it touches (a nut on its screw).
 * 2. A fastener joins the two parts it holds hardest (deepest first): a screw
 *    through a bracket into a servo case holds the two together. A third part
 *    it only grazes is left alone, so a horn screw on a joint's axis never
 *    welds the joint shut.
 * 3. Existing rigid groups stay together.
 * 4. Parts nothing fastens join the group they touch most (a motor inside its
 *    case, a capacitor on its board), largest contact first.
 * 5. Once joints exist, everything that touches is one link unless a joint
 *    lies between: a revolute or slider mate's two sides never end up in one
 *    group, whichever rule tries to join them.
 *
 * Fusion 360's rigid groups and as-built joints are the model; it has no
 * proposal step, so this is where GraphiCAD does better.
 */

export interface LinkPart {
  id: string;
  name: string;
  /** A screw, nut, washer, spacer… (hardware.ts), or flagged as hardware by the user. */
  hardware: boolean;
  /** mm³, for naming a group after its biggest part and breaking ties. */
  volume: number;
  fixed?: boolean;
}
export interface LinkContact { a: string; b: string; distance: number; overlap: boolean; /** How far one solid reaches into the other (mm). */ depth?: number }

/** A fastener holds a part it touches within this (mm); further is the clearance around a neighbour. */
const HOLD_MM = 0.05;
/** A screw clamps its head's part and the part it threads into; anything else it grazes (a horn screw on the joint axis) stays apart. */
const HOLDS = 2;
export interface ProposedLink {
  /** The existing group this keeps (its id), when it does. */
  keep?: string;
  name: string;
  instances: string[];
  /** Instance ids that are hardware, for the summary ("12 screws"). */
  hardware: number;
  fixed: boolean;
}
export interface ProposalInput {
  parts: readonly LinkPart[];
  contacts: readonly LinkContact[];
  /** Pairs of instances that a joint (revolute, slider…) separates. */
  joints?: readonly [string, string][];
  /** Groups that exist now: kept whole (rule 3). */
  groups?: readonly { id: string; name: string; instances: string[] }[];
  /** Rule 5 on or off; off when there are no joints yet (everything touches, so it would make one link). */
  byContact?: boolean;
}
export interface Proposal {
  links: ProposedLink[];
  /** Parts left on their own: touching nothing, or held apart by joints. */
  loose: string[];
  /** Joins a joint refused, for the review ("kept apart by Shoulder pan"). */
  blocked: number;
}

export function proposeLinks(input: ProposalInput): Proposal {
  const ids = input.parts.map((p) => p.id);
  const index = new Map(ids.map((id, k) => [id, k]));
  const part = input.parts;
  const parent = ids.map((_, k) => k);
  const find = (k: number): number => {
    while (parent[k] !== k) {
      parent[k] = parent[parent[k]];
      k = parent[k];
    }
    return k;
  };
  const joints = (input.joints ?? []).flatMap(([a, b]) => (index.has(a) && index.has(b) ? [[index.get(a)!, index.get(b)!] as const] : []));
  let blocked = 0;
  /** Joins the sets of k and l unless a joint has one side in each. */
  const join = (k: number, l: number): boolean => {
    const rk = find(k), rl = find(l);
    if (rk === rl) return true;
    for (const [a, b] of joints) {
      const ra = find(a), rb = find(b);
      if ((ra === rk && rb === rl) || (ra === rl && rb === rk)) {
        blocked++;
        return false;
      }
    }
    parent[rk] = rl;
    return true;
  };

  const contacts = input.contacts.flatMap((c) => (index.has(c.a) && index.has(c.b) && c.a !== c.b ? [{ ...c, k: index.get(c.a)!, l: index.get(c.b)! }] : []));
  // Overlaps (a shank in its hole, a press fit) before mere touches.
  contacts.sort((x, y) => Number(y.overlap) - Number(x.overlap) || x.distance - y.distance);

  // 3. Existing groups.
  for (const g of input.groups ?? []) {
    const ks = g.instances.flatMap((id) => (index.has(id) ? [index.get(id)!] : []));
    for (let i = 1; i < ks.length; i++) join(ks[0], ks[i]);
  }
  const held = (c: { distance: number }) => c.distance <= HOLD_MM;
  // 1. Hardware on hardware.
  for (const c of contacts) if (part[c.k].hardware && part[c.l].hardware && held(c)) join(c.k, c.l);
  // 2. Each fastener holds its strongest contacts.
  const grip = new Map<number, typeof contacts>();
  for (const c of contacts) {
    if (part[c.k].hardware === part[c.l].hardware || !held(c)) continue;
    const f = part[c.k].hardware ? c.k : c.l;
    grip.set(f, [...(grip.get(f) ?? []), c]);
  }
  for (const list of grip.values()) {
    list.sort((x, y) => (y.depth ?? 0) - (x.depth ?? 0) || Number(y.overlap) - Number(x.overlap) || x.distance - y.distance);
    for (const c of list.slice(0, HOLDS)) join(c.k, c.l);
  }

  // 4. Sets with no hardware and no group join the neighbour set they touch most.
  const grouped = new Set((input.groups ?? []).flatMap((g) => g.instances));
  const anchored = (root: number) => ids.some((id, k) => find(k) === root && (part[k].hardware || grouped.has(id)));
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    const roots = new Map<number, number[]>();
    ids.forEach((_, k) => roots.set(find(k), [...(roots.get(find(k)) ?? []), k]));
    const weak = [...roots.entries()].filter(([r]) => !anchored(r)).sort((x, y) => vol(x[1]) - vol(y[1]));
    for (const [r] of weak) {
      const root = find(r);
      const score = new Map<number, number>();
      for (const c of contacts) {
        const a = find(c.k), b = find(c.l);
        if (a === b) continue;
        if (a === root) score.set(b, (score.get(b) ?? 0) + 1);
        else if (b === root) score.set(a, (score.get(a) ?? 0) + 1);
      }
      const best = [...score.entries()].sort((x, y) => y[1] - x[1] || volOf(y[0]) - volOf(x[0]));
      for (const [other] of best) {
        if (join(root, other)) {
          changed = true;
          break;
        }
      }
    }
    if (!changed) break;
  }
  function vol(ks: number[]) {
    return ks.reduce((s, k) => s + part[k].volume, 0);
  }
  function volOf(root: number) {
    return ids.reduce((s, _, k) => (find(k) === root ? s + part[k].volume : s), 0);
  }

  // 5. With joints known, touching sets join unless a joint lies between them.
  if (input.byContact) for (const c of contacts) join(c.k, c.l);

  const sets = new Map<number, number[]>();
  ids.forEach((_, k) => sets.set(find(k), [...(sets.get(find(k)) ?? []), k]));
  const links: ProposedLink[] = [];
  const loose: string[] = [];
  const usedNames = new Set<string>();
  for (const members of sets.values()) {
    if (members.length < 2) {
      loose.push(ids[members[0]]);
      continue;
    }
    const memberIds = members.map((k) => ids[k]);
    // Named after its biggest made part: "Upper_arm_SO101".
    const named = [...members].sort((x, y) => Number(part[x].hardware) - Number(part[y].hardware) || part[y].volume - part[x].volume)[0];
    const keep = (input.groups ?? []).find((g) => g.instances.length && g.instances.every((id) => memberIds.includes(id)) && memberIds.length === g.instances.length);
    let name = keep?.name ?? part[named].name.replace(/ \(\d+\)$/, "");
    for (let n = 2; usedNames.has(name); n++) name = `${part[named].name} ${n}`;
    usedNames.add(name);
    links.push({
      keep: keep?.id, name, instances: memberIds, hardware: members.filter((k) => part[k].hardware).length,
      fixed: members.some((k) => part[k].fixed),
    });
  }
  // The fixed link first, then the biggest.
  links.sort((x, y) => Number(y.fixed) - Number(x.fixed) || y.instances.length - x.instances.length);
  return { links, loose, blocked };
}
