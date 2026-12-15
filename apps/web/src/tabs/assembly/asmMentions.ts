/**
 * What @ offers in the Assistant in an assembly (ai/agent/mentions.ts): the
 * selected instances first, then every instance and every mate, by the names
 * the instance list and the mate list show. Mates wear the assembly class
 * colour, as Component mates do in the tree.
 */
import { uniqueLabels, type Mention } from "../../ai/agent/mentions";
import { Part } from "../../ui/icons/cad/core";
import { displayName, mateKindInfo, type Instance, type Mate } from "./model";

export function assemblyMentions(instances: readonly Instance[], mates: readonly Mate[], selected: ReadonlySet<string>): Mention[] {
  const inst = (i: Instance, group: string): Mention => ({ ref: `instance:${i.id}`, label: displayName(i.name), kind: i.kind === "assembly" ? "Sub-assembly" : "Instance", group, icon: Part });
  return uniqueLabels([
    ...instances.filter((i) => selected.has(i.id)).map((i) => inst(i, "Selected")),
    ...instances.map((i) => inst(i, "Instances")),
    ...mates.map((m): Mention => {
      const k = mateKindInfo(m.kind);
      return { ref: `mate:${m.id}`, label: m.name || k.label, kind: `${k.label} mate`, group: "Mates", icon: k.icon, fc: "assembly", ...(m.suppressed ? { detail: "suppressed" } : {}) };
    }),
  ]);
}

/** Whether an assembly @ref still names an instance or a mate. */
export function assemblyRefExists(instances: readonly Pick<Instance, "id">[], mates: readonly Pick<Mate, "id">[], ref: string): boolean {
  if (ref.startsWith("instance:")) return instances.some((i) => i.id === ref.slice(9));
  if (ref.startsWith("mate:")) return mates.some((m) => m.id === ref.slice(5));
  return true;
}
