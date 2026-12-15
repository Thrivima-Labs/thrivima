/**
 * The cut list of frame members (R6, R7-C): members of the same profile, cut
 * length and end angles are one row with a quantity, longest first, then end
 * caps and gussets as plates, as a weldment cut list reads (SolidWorks' cut
 * list). The rows, totals, weld table and CSV come
 * from @graphicad/ai-core (weld.ts), the same builder the agents' cut_list
 * tool uses, so the panel, the BOM tab and the tool never disagree.
 */
import type { RegenView } from "@graphicad/ai-core";
import type { PartStudio } from "../../doc/types";
import type { RegenResult } from "../regen";
import { cutListOf } from "@graphicad/ai-core/src/weld";

export { cutCsv, cutListOf, cutRows, cutText, stockTotals, weldCsv, weldRows, type CutRow, type WeldRow } from "@graphicad/ai-core/src/weld";

export type CutList = ReturnType<typeof cutListOf>;

/** The cut list of a Component's rebuild; parts named as the Component names them. */
export function studioCutList(result: Pick<RegenResult, "bodies" | "features" | "members">, ps: PartStudio, studio: string, name?: (id: string) => string | undefined): CutList {
  const view = {
    // Volumes give the cut list its masses (material density × volume), as cut_list reports them.
    bodies: result.bodies.map((b) => ({ id: b.id, name: name?.(b.id) ?? b.name, volume: b.mass?.volume })),
    features: result.features,
    members: result.members ?? {},
  } as unknown as RegenView;
  return cutListOf(view, ps, studio);
}
