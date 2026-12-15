/**
 * A BOM with sub-assemblies (ai-core subassembly.ts): which lines a collapsed
 * sub-assembly hides in the structured view, plus the walks shared with the
 * agents' get_bom: the Components its masses come from and the other
 * documents its linked sub-assemblies need. Pure, so unit-tested in Node.
 */
export { linkedNeeded, partConfigsUsed, partTabsUsed } from "@graphicad/ai-core/src/subassembly";

/** Lines a structured BOM shows with `collapsed` sub-assembly lines (by path) closed: their children go. */
export function visibleLines<L extends { path: string }>(lines: readonly L[], collapsed: ReadonlySet<string>): L[] {
  if (!collapsed.size) return [...lines];
  return lines.filter((l) => ![...collapsed].some((c) => l.path.startsWith(`${c}/`)));
}
