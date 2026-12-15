/**
 * How inserted fasteners stay with their parts. A screw that holds a part
 * belongs to that part's link: it joins the part's rigid group (made for
 * it when the part has none) instead of getting a fastened mate of its
 * own. The solver then moves one body per link, the DOF and "links can
 * move" counts see the robot's links, and a URDF export folds the screws
 * into their link. Nuts and washers follow their screw.
 *
 * Pure: it rewrites the ops `planFastenerInsert` made (its fastened mates
 * and their connectors become group entries), so one batch is still one
 * undo step.
 */
import type { Document, Op } from "../types";
import type { FastenerInsertPlan } from "./fastenerPlan";

interface Group { id: string; name: string; instances: string[]; suppressed?: boolean }

type SetEntry = Extract<Op, { op: "set_entry" }>;
const isEntry = (op: Op, tab: string, collection: string): op is SetEntry => op.op === "set_entry" && op.tab === tab && op.collection === collection;

/**
 * `plan`'s ops with the fasteners held in rigid groups. `hardware`: the
 * instances the plan inserted (screws, nuts, washers); `newId` makes group
 * ids; `partName` names a new group after its part.
 */
export function holdInGroups(doc: Document, assemblyTab: string, plan: Pick<FastenerInsertPlan, "ops" | "screws" | "nuts"> & { washers?: string[] }, newId: (prefix: string) => string, partName: (instance: string) => string = (i) => i): Op[] {
  const hardware = new Set([...plan.screws, ...plan.nuts, ...(plan.washers ?? [])]);
  const connectors = new Map<string, string>();
  for (const op of plan.ops) if (isEntry(op, assemblyTab, "connectors") && op.value) connectors.set(op.id, (op.value as { instance: string }).instance);
  // The plan's fastened mates that touch a fastener, and the parts they tie it to.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    while (parent.get(x) !== undefined && parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  const union = (a: string, b: string) => {
    parent.set(a, parent.get(a) ?? a);
    parent.set(b, parent.get(b) ?? b);
    const ra = find(a), rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  };
  const dropMates = new Set<string>(), dropConnectors = new Set<string>();
  for (const op of plan.ops) {
    if (!isEntry(op, assemblyTab, "mates") || !op.value) continue;
    const m = op.value as { kind: string; a: string; b: string };
    const ia = connectors.get(m.a), ib = connectors.get(m.b);
    if (m.kind !== "fastened" || !ia || !ib || (!hardware.has(ia) && !hardware.has(ib))) continue;
    dropMates.add(op.id);
    dropConnectors.add(m.a).add(m.b);
    union(ia, ib);
  }
  // Each part a fastener is held to, and the fasteners on it.
  const byPart = new Map<string, string[]>();
  const roots = new Map<string, string>();
  for (const x of parent.keys()) if (!hardware.has(x)) roots.set(find(x), x);
  for (const h of hardware) {
    const part = roots.get(find(h));
    if (part) byPart.set(part, [...(byPart.get(part) ?? []), h]);
  }
  const asm = doc.tabs[assemblyTab]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined;
  const groups = Object.values((asm?.collections?.groups ?? {}) as Record<string, Group>).filter((g) => !g.suppressed);
  const changed = new Map<string, Group>();
  for (const [part, add] of byPart) {
    const g = [...changed.values()].find((x) => x.instances.includes(part)) ?? groups.find((x) => x.instances.includes(part));
    if (g) changed.set(g.id, { ...g, instances: [...g.instances, ...add.filter((h) => !g.instances.includes(h))] });
    else {
      const id = newId("g");
      changed.set(id, { id, name: partName(part), instances: [part, ...add] });
    }
  }
  const kept = plan.ops.filter((op) => !(isEntry(op, assemblyTab, "mates") && dropMates.has(op.id)) && !(isEntry(op, assemblyTab, "connectors") && dropConnectors.has(op.id)));
  return [...kept, ...[...changed.values()].map((g): Op => ({ op: "set_entry", tab: assemblyTab, collection: "groups", id: g.id, value: g }))];
}
