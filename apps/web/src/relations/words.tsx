/** Words and glyphs the Relationships view shares between the graph, the list and the inspector. */
import { Box, FileSliders, Link2, TriangleAlert, Users } from "lucide-react";
import type { RelEdge, RelEdgeKind, RelNode } from "@graphicad/ai-core";
import { Icon } from "../ui";
import { elementKindIcon } from "../ui/icons/cad/core/catalog";

export const EDGE_WORDS: Record<RelEdgeKind, string> = {
  variable: "Reads variables",
  derived: "Derived",
  instance: "Instance",
  subassembly: "Subassembly",
  context: "In context",
  drawing: "Drawing view",
  bom: "Bill of materials",
  cam: "Manufacture setup",
  sim: "Simulation",
  canvas: "Canvas link",
  uses_this: "Uses this document",
};

export const NODE_WORDS: Record<RelNode["kind"], string> = {
  variables: "Document variables",
  part_studio: "Component",
  part: "Part",
  assembly: "Assembly",
  drawing: "Drawing",
  bom: "Bill of materials",
  cam: "Manufacture",
  sim: "Simulation",
  canvas: "Canvas",
  scad: "OpenSCAD file",
  external: "Linked document",
  consumer: "Uses this document",
  missing: "Missing source",
};

/** "live", "main", "branch exp", "V3": what a link reads. `short` for the pill on the edge. */
export function versionLabel(e: Pick<RelEdge, "version">, short = false): string {
  const v = e.version;
  if (v.mode === "live") return short ? "" : "Live";
  if (v.mode === "workspace") return short ? "main" : "Main branch (follows it)";
  if (v.mode === "branch") return short ? v.branch ?? "branch" : `Branch ${v.branch} (follows it)`;
  return v.versionName ?? (short ? "pinned" : "A pinned version");
}

export function kindIconOf(n: RelNode) {
  switch (n.kind) {
    case "variables":
      return <FileSliders size={18} aria-hidden="true" />;
    case "part":
      return <Box size={16} aria-hidden="true" />;
    case "external":
      return <Link2 size={18} aria-hidden="true" />;
    case "consumer":
      return <Users size={18} aria-hidden="true" />;
    case "missing":
      return <TriangleAlert size={18} aria-hidden="true" />;
    default:
      return <Icon icon={elementKindIcon(n.kind)} size={20} tone="duo" />;
  }
}
