/** Lightweight AI Assistant surface for Canvas ideation tabs (workspace loads lazily on first request). */
import type { AgentSurface } from "../AgentPanel";
import { undoFingerprintMatches } from "../changes";
import { tabFingerprint } from "../tabHost";
import type { CanvasAgentHost } from "./workspace";

export interface CanvasSurfaceHost extends CanvasAgentHost {
  undo(): void;
  itemCount(): number;
}

export function canvasSurface(h: CanvasSurfaceHost): AgentSurface {
  const ro = h.readOnlyReason();
  const n = h.itemCount();
  const workspace: NonNullable<AgentSurface["workspace"]> = async (o) => (await import("./workspace")).canvasWorkspace(h, o);

  return {
    key: `doc:${h.doc().id}`,
    tabId: h.tabId,
    docId: h.doc().id,
    tabName: () => h.tabName(),
    context: n ? `${n} item${n === 1 ? "" : "s"} · sketch-to-CAD` : "Empty canvas",
    readOnly: ro,
    banner: null,
    emptyHint:
      'Sketch roughly with mouse or stylus, add notes or dimensions, then ask: "Design this robotic arm in CAD", "Identify parts, joints and missing dimensions", or "Turn this plate sketch into a Component".',
    showLabel: "Show",
    placeholder: "Design this sketch in CAD, annotate dimensions, or build an assembly…",
    workspace,
    run: async (o) => {
      const { runAgent } = await import("../loop");
      return runAgent({ ...o, workspace });
    },
    selection: () => [],
    mentions: () => [],
    selectMention: () => {},
    undo: () => h.undo(),
    undoReason: (c) =>
      ro ?? (!undoFingerprintMatches(h.doc(), c, () => tabFingerprint(h.doc(), h.tabId) === c.fingerprint) ? "The canvas changed since; use Edit › Undo to step back." : null),
    show: () => {},
    showReason: () => null,
  };
}
