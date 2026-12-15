/**
 * Fastened hardware merged into its link before a robot is written (R5F-28).
 * Smart fasteners hold each screw and nut to its part with a fastened mate;
 * a screw in no rigid group would otherwise become a link of its own with a
 * fixed joint (the SO-101 gained 44 links that way). A part in no group
 * ("solo:" link) that only fastened mates hold joins the link it is fastened
 * to, chains included (a nut on a screw on a bracket). Links the user made
 * (rigid groups) and parts that move (a joint's side) are never merged away;
 * two of them fastened together keep one fixed joint between them.
 *
 * Fixed parts fold into their parent link, as URDF consumers expect: fewer
 * links, the same motion.
 */
import type { UrdfInput } from "./urdf";

export function mergeFastenedParts(input: UrdfInput): { input: UrdfInput; merged: number } {
  const ids = input.links.map((l) => l.id);
  const moving = new Set(input.joints.filter((j) => j.kind !== "fastened").flatMap((j) => [j.parent, j.child]));
  const mergeable = (id: string) => id.startsWith("solo:") && !moving.has(id);
  const parent = new Map(ids.map((id) => [id, id]));
  const find = (id: string): string => {
    let r = id;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(id, r);
    return r;
  };
  // Fastened joints with a mergeable side tie their two links into one set.
  for (const j of input.joints) {
    if (j.kind !== "fastened" || !parent.has(j.parent) || !parent.has(j.child)) continue;
    if (!mergeable(j.parent) && !mergeable(j.child)) continue;
    const a = find(j.parent), b = find(j.child);
    if (a !== b) parent.set(b, a);
  }
  // Each set's link: its first link that stays (a group, a moving part, the root), else its first.
  const sets = new Map<string, string[]>();
  for (const id of ids) {
    const r = find(id);
    if (!sets.has(r)) sets.set(r, []);
    sets.get(r)!.push(id);
  }
  const into = new Map<string, string>();
  for (const members of sets.values()) {
    const keepers = members.filter((m) => !mergeable(m) || m === input.root);
    const rep = keepers[0] ?? members[0];
    for (const m of members) into.set(m, keepers.includes(m) ? m : rep);
  }
  let merged = 0;
  const byId = new Map(input.links.map((l) => [l.id, { ...l, parts: [...l.parts] }]));
  for (const l of input.links) {
    const to = into.get(l.id)!;
    if (to === l.id) continue;
    byId.get(to)!.parts.push(...l.parts);
    byId.delete(l.id);
    merged++;
  }
  if (!merged) return { input, merged: 0 };
  const seen = new Set<string>();
  const joints = input.joints.flatMap((j) => {
    const p = into.get(j.parent) ?? j.parent, c = into.get(j.child) ?? j.child;
    if (p === c) return [];
    // Several screws between the same two links: one fixed joint, not a loop of them.
    if (j.kind === "fastened") {
      const k = p < c ? `${p}|${c}` : `${c}|${p}`;
      if (seen.has(k)) return [];
      seen.add(k);
    }
    return [{ ...j, parent: p, child: c }];
  });
  return { input: { ...input, links: [...byId.values()], joints, root: into.get(input.root) ?? input.root }, merged };
}
