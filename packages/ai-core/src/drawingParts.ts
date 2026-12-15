/**
 * Which part a drawing view's edge belongs to, as the BOM keys parts
 * (`"<tab>:<part>"`, plus `"@<configuration>"`), so balloons agree with the
 * parts list. Shared by the Drawing tab and the drawing tools.
 */

/** What a drawing needs of an assembly instance. */
export interface AsmInstanceLite { id: string; name?: string; kind?: string; source?: { tab?: string; part?: string; configuration?: string | null } }

/**
 * For a view of an Assembly tab: the part an edge or face belongs to. The
 * server prefixes every name with the instance path ("<instance>/<edge>",
 * "<sub-assembly>/<instance>/<edge>"), so the path is walked down through the
 * sub-assemblies to the instance, whose part is the BOM's key (with its
 * configuration, as the BOM keys configurations).
 */
export function assemblyPartOf(
  instancesOf: (tab: string) => Record<string, AsmInstanceLite> | undefined,
  asmTab: string,
  target: Record<string, unknown>,
): { key: string; name: string; instance: string } | null {
  const ref = typeof target.edge === "string" ? target.edge : typeof target.face === "string" ? target.face : null;
  if (!ref || !ref.includes("/")) return null;
  const segs = ref.split("/");
  let tab = asmTab;
  for (let i = 0; i < segs.length - 1 && i < 8; i++) {
    const inst = instancesOf(tab)?.[segs[i]];
    if (!inst?.source?.tab) return null;
    if (inst.kind === "assembly") {
      tab = inst.source.tab;
      continue;
    }
    if (!inst.source.part) return null;
    const cfg = inst.source.configuration;
    return { key: `${inst.source.tab}:${inst.source.part}${cfg ? `@${cfg}` : ""}`, name: (inst.name ?? "").replace(/ (?:<\d+>|\(\d+\))$/, ""), instance: segs.slice(0, i + 1).join("/") };
  }
  return null;
}
