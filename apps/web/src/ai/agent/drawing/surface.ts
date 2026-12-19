/**
 * The assistant panel's surface in a Drawing tab. Small on purpose: the agent
 * loop and its tools load lazily with the first request.
 */
import type { AgentSurface } from "../AgentPanel";
import type { Mention } from "../mentions";
import { undoFingerprintMatches } from "../changes";
import { tabFingerprint } from "../tabHost";
import type { DrawingAgentHost } from "./workspace";

export interface DrawingSurfaceHost extends DrawingAgentHost {
  undo(): void;
  selectView?(id: string): void;
  selectSheet?(id: string): void;
  mentions(): Mention[];
  stats(): { sheets: number; views: number; annotations: number };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function drawingSurface(h: DrawingSurfaceHost): AgentSurface {
  const ro = h.readOnlyReason();
  const st = h.stats();
  const workspace: NonNullable<AgentSurface["workspace"]> = async (o) => (await import("./workspace")).drawingWorkspace(h, o);
  return {
    key: `drw:${h.doc().id}:${h.tabId}`,
    tabId: h.tabId,
    docId: h.doc().id,
    tabName: () => h.tabName(),
    context: [count(st.sheets, "sheet"), count(st.views, "view"), count(st.annotations, "annotation")].join(" · "),
    readOnly: ro,
    banner: null,
    emptyHint:
      "Work on this drawing: \"add front, top, right and isometric views\", \"auto-dimension the front view\", \"add a section view through the centre\", \"add GD&T flatness 0.05 and datum A\", \"populate a hole table\", or \"review this drawing for ISO/ASME issues\".",
    showLabel: "Show",
    placeholder: st.views
      ? "Auto-dimension, add a section or detail view, GD&T, hole table, or review the drawing…"
      : "Add standard views of a part or assembly, set sheet size and title block…",
    workspace,
    run: async (o) => {
      const { runAgent } = await import("../loop");
      return runAgent({ ...o, workspace });
    },
    selection: () => h.selection?.() ?? [],
    mentions: () => h.mentions(),
    selectMention: (m) => {
      if (m.ref.startsWith("view:")) h.selectView?.(m.ref.slice(5));
      else if (m.ref.startsWith("sheet:")) h.selectSheet?.(m.ref.slice(6));
    },
    undo: () => h.undo(),
    undoReason: (c) => ro ?? (!undoFingerprintMatches(h.doc(), c, () => tabFingerprint(h.doc(), h.tabId) === c.fingerprint) ? "The drawing changed since; use Edit › Undo to step back." : null),
    show: (c) => {
      const first = c.items[0]?.id;
      if (first) h.selectSheet?.(first);
    },
    showReason: () => null,
  };
}
