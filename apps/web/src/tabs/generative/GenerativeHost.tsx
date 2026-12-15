/**
 * Generative design host: a palette command and a dock-rail-free entry that
 * lazily mounts the study dialog (its own chunk: the dialog, the candidate
 * browser and the morph viewer are not in the first load). Server only: the
 * studies run on gc-server.
 */
import { SlidersHorizontal, Sparkles } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { useCommands } from "../../ui";

const GenerativeDialog = lazy(() => import("./GenerativeDialog"));

export const GENERATIVE_EVENT = "gc:generative-design";

/** Open the dialog from anywhere (menus, the Assistant's links, the Analysis panel's advice, e2e); "shape" or "parametric" picks the study mode. */
export const requestGenerative = (mode?: "shape" | "parametric") => window.dispatchEvent(new CustomEvent(GENERATIVE_EVENT, { detail: mode }));
/** The Analysis panel's target safety factor for a document, mirrored so a study starts from the same one. */
export const feaTargetKey = (docId: string) => `graphicad.feaTarget.${docId}`;

export interface GenerativeHostProps {
  server?: { docId: string; branch: string };
  activeTab: { id: string; kind: string } | null;
  openTab: (id: string) => void;
  readOnlyReason?: string | null;
}

export const GENERATIVE_LOCAL_REASON = "Generative design runs its studies on the Thrivima server";

export function GenerativeHost({ server, activeTab, openTab, readOnlyReason }: GenerativeHostProps) {
  const [open, setOpen] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<string | undefined>();
  useEffect(() => {
    const on = (e: Event) => (setMode((e as CustomEvent).detail), setLoaded(true), setOpen(true));
    window.addEventListener(GENERATIVE_EVENT, on);
    return () => window.removeEventListener(GENERATIVE_EVENT, on);
  }, []);
  const reason = !server ? GENERATIVE_LOCAL_REASON : activeTab?.kind !== "part_studio" ? "Open the Component that holds the part first" : null;
  useCommands(
    "document",
    [
      {
        id: "generative.study",
        label: "Generative design…",
        group: "feature" as const,
        icon: Sparkles,
        description: "Lighten a part for printing: topology, lattice and rib studies ranked by safety factor, then mass, with print checks",
        keywords: ["generative", "topology", "optimise", "optimize", "lighter", "lightweight", "lattice", "gyroid", "simp", "weight", "mass"],
        enabled: () => !reason,
        disabledReason: () => reason,
        run: () => requestGenerative(),
      },
      {
        id: "generative.parametric",
        label: "Parametric inverse design (Pareto)…",
        group: "feature" as const,
        icon: SlidersHorizontal,
        description: "Multi-objective Pareto optimisation on your own editable CAD variables and feature dimensions (Mass ↔ Cost ↔ Stiffness ↔ DFM)",
        keywords: ["parametric", "inverse", "pareto", "optimise", "optimize", "tradeoff", "trade-off", "variables", "cost", "stiffness", "lightest", "cheapest"],
        enabled: () => !reason,
        disabledReason: () => reason,
        run: () => requestGenerative("parametric"),
      },
    ],
    [reason],
  );
  if (!loaded || !server) return null;
  return (
    <Suspense fallback={null}>
      <GenerativeDialog open={open} onClose={() => setOpen(false)} server={server} tab={activeTab?.kind === "part_studio" ? activeTab.id : null} openTab={openTab} readOnlyReason={readOnlyReason ?? null} initialMode={mode} />
    </Suspense>
  );
}
