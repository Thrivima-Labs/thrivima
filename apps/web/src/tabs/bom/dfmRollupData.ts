/**
 * R7-I: which BOM lines the manufacturability roll-up checks: parts made in
 * this document's Components, once each, without purchased, library
 * (standard) or hardware parts, by the same rules the BOM and the agents'
 * get_bom use (bomRows.ts `purchasedOf`). Pure, so vitest covers it.
 */
import type { Document } from "../../doc/types";
import { purchasedOf, splitPartKey } from "../bomData";

export interface RollupPart { key: string; tab: string; part: string; configuration: string | null; name: string; quantity: number }
interface LineLite { key: string; kind: string; quantity: number; total_quantity: number; cells: (string | number | null)[] }

export function rollupParts(doc: Document, lines: readonly LineLite[], nameCol: number, props: Record<string, Record<string, unknown>>): { parts: RollupPart[]; skipped: number } {
  const out = new Map<string, RollupPart>();
  let skipped = 0;
  for (const l of lines) {
    if (l.kind !== "part") continue;
    const parsed = splitPartKey(l.key);
    if (parsed.linked || parsed.path || !parsed.tab) {
      skipped++;
      continue;
    }
    const { tab, part, configuration } = parsed;
    const name = String(l.cells[nameCol] ?? part);
    const base = l.key.includes("@") ? l.key.slice(0, l.key.indexOf("@")) : l.key;
    const mergedProps = base !== l.key ? { ...(props[base] ?? {}), ...(props[l.key] ?? {}) } : props[l.key];
    if (doc.tabs[tab]?.kind.type !== "part_studio" || purchasedOf(doc, l.key, mergedProps, name)) {
      skipped++;
      continue;
    }
    const q = l.total_quantity || l.quantity || 0;
    const rowKey = configuration ? `${tab}:${part}@${configuration}` : `${tab}:${part}`;
    const cur = out.get(rowKey);
    if (cur) cur.quantity += q;
    else out.set(rowKey, { key: rowKey, tab, part, configuration, name, quantity: q });
  }
  return { parts: [...out.values()], skipped };
}
