/**
 * The drawing's weldment cut-list table (R7-C): the cut list of the Part
 * Component a sheet's views show, as a table on the sheet, the way SolidWorks
 * places a weldment cut list on a drawing. The rows and the table are
 * ai-core's (weld.ts cutListAnnotation), as the agents' add_cut_list_table
 * makes them: same id, same columns, same corner.
 */
import { cutListAnnotation } from "@graphicad/ai-core/src/weld";
import type { Document, PartStudio } from "../doc/types";
import { studioCutList } from "../partstudio/r6/cutList";
import type { RegenResult } from "../partstudio/regen";

/** The id add_cut_list_table uses: one cut list per sheet, replaced when inserted again. */
export const CUT_LIST_ID = "cut_list";

export interface CutListSource {
  tab: string;
  regen?: Pick<RegenResult, "bodies" | "features" | "members">;
}

/** Why the sheet can't get a cut list, or null. */
export function cutListReason(doc: Document, src: CutListSource | null, opts: { readOnly: string | null; local: boolean }): string | null {
  if (opts.readOnly) return opts.readOnly;
  if (opts.local) return "Requires a Thrivima server: cut lists come from the exact kernel's frame members.";
  if (!src) return "Add a view of a Component first: the cut list comes from its frame.";
  const t = doc.tabs[src.tab];
  if (!t || t.kind.type !== "part_studio") return "The sheet's views don't show a Component.";
  if (!src.regen) return `Waiting for ${t.name} to rebuild.`;
  if (!Object.keys(src.regen.members ?? {}).length) return `${t.name} has no frame members: add a Frame there first.`;
  return null;
}

/** The table for `sheet` (paper w × h, mm): top right, or top left when a BOM table already sits top right. */
export function cutListTable(doc: Document, src: CutListSource, paper: [number, number], others: { type: string; id: string }[]) {
  const t = doc.tabs[src.tab];
  const ps = t.kind as unknown as PartStudio;
  const rows = studioCutList(src.regen!, ps, t.name).rows;
  const [w, h] = paper;
  const left = others.some((a) => a.type === "bom_table" && a.id !== CUT_LIST_ID);
  return cutListAnnotation(rows, CUT_LIST_ID, left ? [10, h - 10] : [w - 10, h - 10], left ? "top_left" : "top_right");
}
