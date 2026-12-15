/**
 * Balloon numbers (DT-8): a balloon on a part takes that part's item number
 * from the BOM, so the drawing and its parts list agree. Without a BOM, or for
 * a part the BOM does not list, balloons on the same part share a number and
 * a new part takes the next free one.
 */
import type { Annotation, Sheet, SourceRef } from "./model";

/** The part source a view shows: its own for a base view, else its parent's, all the way up. */
export function baseSourceOf(sheet: Sheet, viewId: string): SourceRef | null {
  const seen = new Set<string>();
  let v = sheet.views.find((x) => x.id === viewId);
  while (v && !seen.has(v.id)) {
    seen.add(v.id);
    if (v.kind.type === "base") return v.kind.source;
    const parent = v.kind.parent;
    v = sheet.views.find((x) => x.id === parent);
  }
  return null;
}

/**
 * The part (body id) an edge or vertex of a view belongs to. A view of one
 * part says so; a view of a whole Component prefixes each edge with its
 * body's id when it holds several bodies ("<body>/<edge>"), and one with a
 * single solid can only mean that one. Null when it cannot be told (a vertex
 * of a multi-body view).
 */
export function partOfTarget(source: SourceRef, target: Record<string, unknown>, solids: readonly string[] | undefined): string | null {
  if (source.part) return source.part;
  const edge = typeof target.edge === "string" ? target.edge : null;
  if (edge && edge.includes("/")) return edge.slice(0, edge.indexOf("/"));
  if (solids && solids.length === 1) return solids[0];
  return null;
}

/** `"<tab>:<part>"`, the BOM's part key. */
export const partKey = (tab: string, part: string) => `${tab}:${part}`;

export interface BomItems {
  lines: { key: string; item: string; kind: string }[];
}

export interface BalloonNumber {
  item: string;
  /** Where the number came from, for the status bar and the properties. */
  from: "bom" | "sheet" | "next";
}

/**
 * The item number for a balloon on part `key` (null: unknown part).
 * `balloonPart` tells the part of an existing balloon, so balloons on the same
 * part share a number when the BOM does not list it.
 */
export function balloonNumber(
  key: string | null,
  bom: BomItems | null,
  sheet: Sheet,
  balloonPart: (a: Annotation) => string | null,
): BalloonNumber {
  if (key && bom) {
    const line = bom.lines.find((l) => l.kind === "part" && (l.key === key || l.key.startsWith(`${key}@`)));
    if (line?.item) return { item: String(line.item), from: "bom" };
  }
  const balloons = sheet.annotations.filter((a) => a.type === "balloon");
  if (key) {
    const same = balloons.find((a) => balloonPart(a) === key);
    if (same && same.item != null && String(same.item) !== "") return { item: String(same.item), from: "sheet" };
  }
  const used = balloons.map((a) => Number.parseInt(String(a.item), 10)).filter(Number.isFinite);
  const bomMax = bom ? Math.max(0, ...bom.lines.map((l) => Number.parseInt(l.item, 10)).filter(Number.isFinite)) : 0;
  return { item: String(Math.max(0, bomMax, ...used) + 1), from: "next" };
}

// One walk of the instance path for the Drawing tab and the drawing tools.
export { assemblyPartOf, type AsmInstanceLite } from "@graphicad/ai-core";
