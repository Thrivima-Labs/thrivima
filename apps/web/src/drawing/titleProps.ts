/**
 * The part properties a sheet's title block and `{{fields}}` read (DT-14,
 * DT-18): those of the part its first base view shows, its material and its
 * mass included. The rules live in ai-core so the MCP `export_drawing` tool
 * fills the same title block (R5F-31).
 */
export { combine, massLabel, partMass, sheetProps, type PartInfo } from "@graphicad/ai-core/src/titleBlock";
