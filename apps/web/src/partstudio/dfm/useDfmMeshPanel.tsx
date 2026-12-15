/**
 * R7-I: Manufacturability in an OpenSCAD tab. Its parts are meshes (no
 * B-rep), so the panel runs the print checks it can on them in the browser
 * (build volume, overhangs), in local and server documents alike, and says
 * which checks need a Component's exact model. The panel's code is the
 * Component's, loaded on first use.
 */
import { lazy, Suspense, type RefObject } from "react";
import { Factory } from "lucide-react";
import { Spinner, useCommands, useDock, useDockPanel } from "../../ui";
import type { Document } from "../../doc/types";
import type { ViewBody, ViewportHandle } from "../../viewport/types";
import type { RegenBody, RegenProvider } from "../regen";
import type { AnalysisContext } from "../analysis/useAnalysisPanels";
import { requestDfmRun } from "./state";

const DfmPanel = lazy(() => import("./DfmPanel"));

const MESH_ONLY = "OpenSCAD parts are meshes, so only the print checks run on them. Draft, walls, corners, holes and bends are measured on a Component's exact model on a Thrivima server.";
const noRegen: RegenProvider = { noKernel: true, regen: async () => ({ bodies: [], features: {}, planes: {} }) };

export function useDfmMeshPanel(p: { doc: Document; tabId: string; bodies: readonly ViewBody[]; viewport: RefObject<ViewportHandle | null>; theme: string }): void {
  const dock = useDock();
  const key = p.bodies.map((b) => `${b.id}:${b.positions.length}`).join(",");
  const c: AnalysisContext = {
    doc: p.doc, tabId: p.tabId, regen: noRegen,
    result: { bodies: p.bodies.map((b) => ({ ...b, kind: "solid", faceInfo: [] }) as RegenBody), features: {}, planes: {} },
    overlay: p.viewport.current?.overlay() ?? null, viewport: p.viewport,
    selection: new Set(), setSelection: () => undefined, describe: (r) => r, apply: () => false,
    readOnly: true, offline: MESH_ONLY, units: "mm", theme: p.theme,
  };
  useDockPanel(
    {
      id: "dfm", label: "Manufacturability", icon: Factory, group: "tab", order: 42,
      description: "Print checks on the OpenSCAD parts: build volume and overhangs, with the guideline and its source.",
      render: () => <Suspense fallback={<p className="ps-analysis-wait"><Spinner size={12} label="Loading manufacturability" /></p>}><DfmPanel {...c} /></Suspense>,
    },
    [key, p.theme, !!c.overlay],
  );
  useCommands(
    "tab",
    [{
      id: "panel.dfm", label: "Check manufacturability", group: "panel", icon: Factory, shortcut: "Shift+D",
      keywords: ["dfm", "manufacturability", "3d print", "overhang", "build volume"],
      description: "Check the OpenSCAD parts for 3D printing: build volume and overhangs",
      run: () => {
        requestDfmRun();
        dock.open("dfm");
      },
    }],
    [key],
  );
}
