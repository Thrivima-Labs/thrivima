/**
 * R7-F: the Analysis and 3D annotations (PMI) dock panels and their
 * commands. Only this registration is in the Component's chunk; the
 * panels, the overlay meshes, the zebra shader and the annotation labels
 * load when first used. Analysis is a view mode (nothing in the document
 * changes); PMI lives in the Component's `pmi` collection.
 */
import { lazy, Suspense, useSyncExternalStore, type ReactNode } from "react";
import { Activity, Camera, Gauge, RulerDimensionLine, Waves } from "lucide-react";
import { Spinner, useCommands, useDock, useDockPanel, type LengthUnit } from "../../ui";
import type { OverlayContext, ViewportHandle } from "../../viewport/types";
import type { Document, Op } from "../../doc/types";
import type { RegenProvider, RegenResult } from "../regen";
import { NEEDS_SERVER } from "../regen";
import { analysisState, setAnalysisState } from "./state";

const AnalysisPanel = lazy(() => import("./AnalysisPanel"));
const PmiPanel = lazy(() => import("./PmiPanel"));
const PmiLayer = lazy(() => import("./PmiLayer"));

export interface AnalysisContext {
  doc: Document;
  tabId: string;
  regen: RegenProvider;
  result: RegenResult | null;
  overlay: OverlayContext | null;
  viewport: { current: ViewportHandle | null };
  selection: ReadonlySet<string>;
  setSelection(refs: Set<string>): void;
  describe(ref: string): string;
  apply(op: Op, label?: string): boolean;
  readOnly: boolean;
  /** Why there is no kernel here (local mode), or null. */
  offline: string | null;
  units: LengthUnit;
  theme: string;
}

const wait = (label: string) => <p className="ps-analysis-wait"><Spinner size={12} label={label} /></p>;

function useAnalysis() {
  return useSyncExternalStore(analysisState.subscribe, analysisState.get, analysisState.get);
}

/** Registers both panels and their commands; returns the always-on annotation layer. */
export function useAnalysisPanels(c: AnalysisContext): ReactNode {
  const dock = useDock();
  const st = useAnalysis();
  const collections = (c.doc.tabs[c.tabId]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections;
  const pmi = collections?.pmi ?? {};
  const pmiKey = JSON.stringify(pmi);
  const feaKey = JSON.stringify(collections?.fea ?? null);
  const pmiViewsKey = JSON.stringify(collections?.pmi_views ?? null);
  const resultKey = c.result ? `${c.result.bodies.length}:${c.result.bodies.map((b) => `${b.id}:${b.positions.length}:${b.mass?.volume ?? 0}`).join(",")}` : "none";
  const selKey = [...c.selection].join("\n");
  const baseDeps = [resultKey, pmiKey, selKey, c.overlay, c.offline, c.readOnly, c.units, c.theme, c.tabId];
  useDockPanel(
    {
      id: "analysis", label: "Analysis", icon: Gauge, group: "tab", order: 40,
      description: "Draft, curvature, thickness, deviation, zebra stripes and structural analysis (stress, deflection, safety factor across print layers) on the parts, with a legend and a probe.",
      render: () => <Suspense fallback={wait("Loading analysis")}><AnalysisPanel {...c} /></Suspense>,
    },
    [...baseDeps, feaKey],
  );
  useDockPanel(
    {
      id: "pmi", label: "3D annotations", icon: RulerDimensionLine, group: "tab", order: 41,
      badge: () => Object.keys(pmi).length || null,
      description: "Model-based definition: 3D dimensions, GD&T, datums, surface finish and notes on faces and edges; auto-dimension; export STEP AP242 with PMI.",
      render: () => <Suspense fallback={wait("Loading annotations")}><PmiPanel {...c} /></Suspense>,
    },
    [...baseDeps, pmiViewsKey],
  );
  const reason = () => c.offline ? NEEDS_SERVER : null;
  useCommands(
    "tab",
    [
      { id: "panel.analysis", label: "Analysis", group: "panel", icon: Gauge, shortcut: "Shift+A", keywords: ["draft", "curvature", "zebra", "thickness", "undercut", "deviation", "continuity", "mould", "fea", "stress"], description: "Open the Analysis panel: draft, curvature, thickness and deviation colours, zebra stripes and edge continuity", run: () => dock.toggle("analysis") },
      { id: "panel.pmi", label: "3D annotations", group: "panel", icon: RulerDimensionLine, shortcut: "Shift+M", keywords: ["pmi", "mbd", "gd&t", "gdt", "datum", "tolerance", "dimension", "annotation", "ap242"], description: "Open the 3D annotations (PMI) panel: dimensions, GD&T, datums, finish and notes on the model", run: () => dock.toggle("pmi") },
      {
        id: "view.zebra", label: st.mode === "zebra" && st.on ? "Hide zebra stripes" : "Zebra stripes", group: "view", icon: Waves,
        keywords: ["reflection", "continuity", "g1", "g2", "surface quality"],
        description: "Reflective stripes on the parts: a kink shows a tangent (G1) joint, a smooth flow a curvature-continuous (G2) one",
        disabledReason: () => (c.result?.bodies.length ? null : "No parts to show stripes on."),
        enabled: () => !!c.result?.bodies.length,
        run: () => {
          const on = !(st.mode === "zebra" && st.on);
          setAnalysisState({ mode: "zebra", on });
          if (on) dock.open("analysis");
        },
      },
      {
        id: "analysis.fea", label: "Structural analysis (FEA)", group: "panel", icon: Activity,
        keywords: ["fea", "stress", "strength", "safety factor", "load", "force", "deflection", "3d print", "layer", "orientation", "von mises"],
        description: "Load the part, fix it, and see stress, deflection and the safety factor across print layers; find the best way to print it",
        disabledReason: () => reason() ?? (c.result?.bodies.length ? null : "No parts to analyse."),
        enabled: () => !reason() && !!c.result?.bodies.length,
        run: () => {
          setAnalysisState({ mode: "stress", on: true });
          dock.open("analysis");
        },
      },
      {
        id: "pmi.annotate", label: "Add a 3D annotation", group: "panel", icon: RulerDimensionLine,
        description: "Open the 3D annotations panel to put a dimension, GD&T frame, datum, finish or note on the selected faces and edges",
        disabledReason: () => reason() ?? (c.readOnly ? "View only: you can't change this document." : null),
        enabled: () => !reason() && !c.readOnly,
        run: () => dock.open("pmi"),
      },
      {
        id: "analysis.screenshot", label: "Save view as image", group: "export", icon: Camera,
        description: "Download the view, with any analysis colours and annotations, as a PNG",
        run: () => void saveScreenshot(c.viewport.current, c.doc.name),
      },
      {
        id: "analysis.continuity", label: "Edge continuity", group: "view", icon: Waves,
        description: "How the faces at the selected edge meet: G0, G1 or G2, with the curvature on each side",
        disabledReason: () => reason() ?? ([...c.selection].some((r) => r.startsWith("edge:")) ? null : "Select an edge first."),
        enabled: () => !reason() && [...c.selection].some((r) => r.startsWith("edge:")),
        run: () => {
          setAnalysisState({ mode: "zebra", on: true, edge: [...c.selection].find((r) => r.startsWith("edge:")) ?? null });
          dock.open("analysis");
        },
      },
    ],
    [st.mode, st.on, selKey, c.offline, resultKey, c.readOnly],
  );
  // Annotations stay on the model while the panel is closed; their code loads once there are some.
  if (!Object.keys(pmi).length || !c.overlay || c.offline || !st.showPmi) return null;
  return <Suspense fallback={null}><PmiLayer {...c} /></Suspense>;
}

export async function saveScreenshot(v: ViewportHandle | null, name: string): Promise<void> {
  if (!v) return;
  const dom = v.overlay()?.dom;
  const r = dom?.getBoundingClientRect();
  const scale = Math.min(2, window.devicePixelRatio || 1);
  const blob = await v.captureThumbnail(Math.round((r?.width ?? 1280) * scale), Math.round((r?.height ?? 800) * scale));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name.replace(/[^\w-]+/g, "_") || "view"}.png`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
