/**
 * BOM generation shared by the BOM tab and drawing BOM tables. The rows are
 * built by @graphicad/ai-core (bomRows.ts), the same builder the agents'
 * get_bom uses, so the app and MCP list identical rows (R5F-25); gc-bom runs
 * here in the page's WASM.
 */
import type { Document } from "../doc/types";
import { local } from "../kernel/local";
import { bomRequest, type Bom, type BomComputed } from "@graphicad/ai-core/src/bomRows";

export {
  BOM_COLUMNS, computedMasses, hardwareLine, MATERIALS, massEntered, massOf, partMaterial, partProperties, purchasedDefault, purchasedOf, splitPartKey, studioPart,
  type Bom, type BomComputed, type BomFilter, type BomSettings, type HardwareLine, type StudioPart,
} from "@graphicad/ai-core/src/bomRows";

/**
 * The BOM of `bomTabId` (or of the first assembly with default settings when absent). `linked` holds the other
 * documents linked sub-assemblies are read from (bomStructure.ts `linkedNeeded`); without them their parts are left
 * out with a warning.
 */
export function buildBom(doc: Document, bomTabId?: string, computed: BomComputed = {}, linked: Record<string, Document> = {}): Bom | { error: string } | null {
  const req = bomRequest(doc as never, bomTabId, computed, linked as never);
  if (!req) return null;
  try {
    const bom = local.bomGenerate<Bom>(req.input, req.options);
    return req.warnings?.length ? { ...bom, warnings: [...(bom.warnings ?? []), ...req.warnings] } : bom;
  } catch (e) {
    return { error: String(e) };
  }
}
