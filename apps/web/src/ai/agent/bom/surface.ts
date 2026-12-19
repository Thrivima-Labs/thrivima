/**
 * The assistant panel's surface in a Bill of Materials (BOM) tab. Small on
 * purpose: the agent loop and tools load lazily with the first request.
 */
import type { AgentSurface } from "../AgentPanel";
import type { Mention } from "../mentions";
import { undoFingerprintMatches } from "../changes";
import { tabFingerprint } from "../tabHost";
import type { BomAgentHost } from "./workspace";

export interface BomSurfaceHost extends BomAgentHost {
  undo(): void;
  mentions(): Mention[];
  stats(): { items: number; totalQty: number; currency: string };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function bomSurface(h: BomSurfaceHost): AgentSurface {
  const ro = h.readOnlyReason();
  const st = h.stats();
  const workspace: NonNullable<AgentSurface["workspace"]> = async (o) => (await import("./workspace")).bomWorkspace(h, o);
  return {
    key: `bom:${h.doc().id}:${h.tabId}`,
    tabId: h.tabId,
    docId: h.doc().id,
    tabName: () => h.tabName(),
    context: [count(st.items, "line"), `${st.totalQty} pcs`, st.currency].filter(Boolean).join(" · "),
    readOnly: ro,
    banner: null,
    emptyHint:
      "Manage your Bill of Materials: \"assign sequential part numbers P-001…\", \"set Aluminum 6061 on all manufactured parts\", \"estimate total cost & mass by vendor\", \"mark fasteners as purchased\", or \"place this BOM table onto Sheet 1\".",
    showLabel: "Show",
    placeholder: st.items
      ? "Assign part numbers, materials, vendors, costs, or summarize weight & cost…"
      : "Link an assembly or generate a BOM from the document…",
    workspace,
    run: async (o) => {
      const { runAgent } = await import("../loop");
      return runAgent({ ...o, workspace });
    },
    mentions: () => h.mentions(),
    undo: () => h.undo(),
    undoReason: (c) => ro ?? (!undoFingerprintMatches(h.doc(), c, () => tabFingerprint(h.doc(), h.tabId) === c.fingerprint) ? "The BOM changed since; use Edit › Undo to step back." : null),
  };
}
