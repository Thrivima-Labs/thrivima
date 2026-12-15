/**
 * The document's manufacturing hand-off host: listens for requests (bus.ts),
 * registers its commands in the palette, and mounts the lazily loaded dialog.
 * In-document but outside the tabs, like the standard parts library, so the
 * cut list, nesting, frame cut list, print check and instructions are one
 * command away from any tab.
 */
import { BookOpen, CircleDollarSign, Layers, Printer, Ruler, Scissors } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { DocSession } from "../../doc/session";
import { useCommands } from "../../ui";
import { onManufactureRequest, requestManufacture, type ManufactureSection } from "./bus";

const ManufactureDialog = lazy(() => import("./ManufactureDialog"));

export interface ManufactureHostProps {
  session: DocSession;
  /** Server mode: where the document lives. Without it the commands explain they need a server. */
  server?: { docId: string; branch: string };
}

export const MANUFACTURE_LOCAL_REASON = "The cut list, frames and print check read what the Thrivima server's exact kernel builds (flat patterns, frame members, meshes)";

export function ManufactureHost({ session, server }: ManufactureHostProps) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [section, setSection] = useState<ManufactureSection>("cutlist");
  useEffect(() => onManufactureRequest((s) => (setLoaded(true), setSection(s ?? "cutlist"), setOpen(true))), []);
  const reason = server ? null : MANUFACTURE_LOCAL_REASON;
  const cmd = (id: string, label: string, s: ManufactureSection, icon: typeof Scissors, description: string, keywords: string[]) => ({
    id: `manufacture.${id}`, label, group: "feature" as const, icon, description, keywords: ["manufacture", "hand-off", "shop", ...keywords],
    enabled: () => !reason, disabledReason: () => reason, run: () => void requestManufacture(s),
  });
  useCommands(
    "document",
    [
      cmd("cutlist", "Cut list and nesting…", "cutlist", Scissors, "List the flat parts to cut, nest them on stock sheets and export DXF, CSV and a manifest for a laser shop", ["cut list", "nest", "nesting", "dxf", "laser", "sheet", "flat pattern", "waterjet", "csv"]),
      cmd("frames", "Frame cut list…", "frames", Ruler, "Frame members with lengths, end angles and quantities, and a bar plan for a stock length", ["frame", "extrusion", "weldment", "cut list", "saw", "2020", "tube"]),
      cmd("print", "3D print check…", "print", Printer, "Fit bodies to a printer's bed, suggest the print orientation and estimate the mass", ["3d print", "printer", "bed", "overhang", "orientation", "filament", "infill", "fdm"]),
      cmd("instructions", "Assembly instructions (PDF)…", "instructions", BookOpen, "A page per explode step: the exploded view, the parts that move and the fasteners involved", ["instructions", "assembly", "explode", "pdf", "steps", "manual"]),
      cmd("cost", "Cost estimate…", "cost", CircleDollarSign, "What each part costs to make at several quantities, by laser, waterjet, milling or printing, with lead times and the rates behind them", ["cost", "quote", "price", "estimate", "lead time", "rfq", "budget"]),
      cmd("nest", "Nest on sheets…", "nest", Layers, "Nest the flat parts on stock sheets and see the sheet count and utilisation", ["nest", "sheets", "utilisation", "pack"]),
    ],
    [!!server],
  );
  if (!loaded) return null;
  return (
    <Suspense fallback={null}>
      <ManufactureDialog open={open} onClose={() => setOpen(false)} session={session} server={server} section={section} onSection={setSection} />
    </Suspense>
  );
}
