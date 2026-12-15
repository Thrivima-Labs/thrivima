/**
 * R7-B: sheet-metal commands (C4): Flat pattern and Sheet-metal rules, in
 * the toolbar's Sheet metal menu, a sheet part's context menu and the
 * palette. The features themselves are catalogue commands (feature.<kind>).
 */
import type { SheetView } from "@graphicad/ai-core";
import type { ObjectParamSchema } from "../../ui";
import { FlatPattern, SheetMetalBase } from "../../ui/icons/cad/core";
import { editReason, targetParts, type StudioApi, type StudioCommand } from "../commands";
import { NEEDS_SERVER, type RegenBody } from "../regen";

export interface SheetExtra {
  /** The rebuild's sheet-metal parts. */
  sheets(): (RegenBody & { sheet: SheetView })[];
  /** Show the Flat pattern panel for a part (default the selected or first sheet); again hides it. */
  openFlat(part?: string): void;
}

const partArg: ObjectParamSchema = { type: "object", properties: { part: { type: "string", format: "ref", description: "Sheet-metal part id or name; defaults to the selected one, else the first" } } };

/** The sheet part a command is for: the argument, the selection, else the first. */
export function sheetTarget(api: StudioApi, x: SheetExtra, args: unknown): (RegenBody & { sheet: SheetView }) | undefined {
  const sheets = x.sheets();
  const picked = targetParts(api, args).find((b) => sheets.some((s) => s.id === b.id));
  return picked ? sheets.find((s) => s.id === picked.id) : sheets[0];
}

export function sheetCommands(api: StudioApi, x: SheetExtra): StudioCommand[] {
  const none = () => (api.local ? NEEDS_SERVER : x.sheets().length ? null : "Add a Sheet metal base, or Convert to sheet metal, first.");
  const rulesWhy = () => editReason(api) ?? none();
  return [
    {
      id: "sheet.flatPattern", label: "Flat pattern", group: "panel", icon: FlatPattern,
      keywords: ["sheet metal", "unfold", "flat", "dxf", "bend table", "bend lines", "k-factor", "laser"],
      description: "Show or hide the sheet-metal part laid flat, with its bend lines, bend table and bend checks, and download it as DXF or SVG.",
      params: partArg,
      enabled: () => !none(), disabledReason: none, reasonFor: () => none(),
      run: (args) => x.openFlat(sheetTarget(api, x, args)?.id),
    },
    {
      id: "sheet.rules", label: "Sheet-metal rules", group: "edit", icon: SheetMetalBase,
      keywords: ["sheet metal", "thickness", "k-factor", "bend allowance", "bend deduction", "gauge", "relief"],
      description: "Edit the thickness, bend radius, K-factor or bend allowance, gauge and reliefs that every bend of the part follows.",
      params: partArg,
      enabled: () => !rulesWhy(), disabledReason: rulesWhy, reasonFor: () => rulesWhy(),
      run: (args) => {
        const s = sheetTarget(api, x, args);
        if (s) api.editFeature(s.sheet.base_feature);
      },
    },
  ];
}
