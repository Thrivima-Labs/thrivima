/**
 * The assistant panel's surface in a Manufacture (CAM) tab. Small on purpose:
 * the agent loop and tools load lazily with the first request.
 */
import type { AgentSurface } from "../AgentPanel";
import { undoFingerprintMatches, type ChangeSummary } from "../changes";
import type { Mention } from "../mentions";
import { tabFingerprint } from "../tabHost";
import type { CamAgentHost } from "./workspace";

export interface CamSurfaceHost extends CamAgentHost {
  undo(): void;
  selectSetup?(id: string): void;
  selectOp?(id: string): void;
  mentions(): Mention[];
  stats(): { setups: number; operations: number; warnings: number };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function camSurface(h: CamSurfaceHost): AgentSurface {
  const ro = h.readOnlyReason();
  const st = h.stats();
  const workspace: NonNullable<AgentSurface["workspace"]> = async (o) => (await import("./workspace")).camWorkspace(h, o);
  const existingOpId = (c: ChangeSummary): string | null => {
    const colls = (h.doc().tabs[h.tabId]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined)?.collections;
    const ops = colls?.operations ?? {};
    for (const item of c.items) {
      if (item.id && item.verb !== "deleted" && item.id in ops) return item.id;
    }
    return null;
  };
  return {
    key: `cam:${h.doc().id}:${h.tabId}`,
    tabId: h.tabId,
    docId: h.doc().id,
    tabName: () => h.tabName(),
    context: [count(st.setups, "setup"), count(st.operations, "op"), st.warnings ? count(st.warnings, "warning") : ""].filter(Boolean).join(" · "),
    readOnly: ro,
    banner: null,
    emptyHint:
      "Program and inspect CNC toolpaths: \"auto-program this setup\", \"recognize all holes\", \"add a 6mm adaptive roughing pass and 3D waterline finishing\", \"change stepdown to 1.5mm\", \"simulate stock removal\", or \"post Fanuc G-code\".",
    showLabel: "Show",
    placeholder: st.setups
      ? "Auto-program, add/edit an operation, recognize holes, simulate, or post G-code…"
      : "Create a CNC setup for a part in 6061 Aluminum and auto-program it…",
    workspace,
    run: async (o) => {
      const { runAgent } = await import("../loop");
      return runAgent({ ...o, workspace });
    },
    selection: () => h.selection?.() ?? [],
    mentions: () => h.mentions(),
    selectMention: (m) => {
      if (m.ref.startsWith("setup:")) h.selectSetup?.(m.ref.slice(6));
      else if (m.ref.startsWith("op:")) h.selectOp?.(m.ref.slice(3));
    },
    undo: () => h.undo(),
    undoReason: (c) => ro ?? (!undoFingerprintMatches(h.doc(), c, () => tabFingerprint(h.doc(), h.tabId) === c.fingerprint) ? "The CAM setup changed since; use Edit › Undo to step back." : null),
    show: (c) => {
      const opId = existingOpId(c);
      if (opId) h.selectOp?.(opId);
    },
    showReason: (c) => {
      if (!h.selectOp) return "Not available here.";
      return existingOpId(c) ? null : "This change didn't leave an operation to select.";
    },
  };
}
