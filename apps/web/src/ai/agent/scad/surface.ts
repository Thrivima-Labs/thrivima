/**
 * The assistant panel's surface in an OpenSCAD tab. Small on purpose: the
 * agent loop, its tools and ai-core load with the first request, not with
 * the tab.
 */
import type { Document } from "../../../doc/types";
import type { AgentSurface } from "../AgentPanel";
import { undoFingerprintMatches } from "../changes";
import { scadFingerprint } from "./fingerprint";
import type { ScadAgentHost } from "./workspace";

export interface ScadSurfaceHost extends ScadAgentHost {
  conversationKey(): string;
  /** The document, whose closing stops a request still running (ai/agent/runs.ts). */
  docId?(): string;
  doc?(): Document;
  undo(): void;
  revealLine(line: number): void;
  stats(): { lines: number; objects: number; selected: number };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function scadSurface(h: ScadSurfaceHost): AgentSurface {
  const ro = h.readOnlyReason();
  const st = h.stats();
  const workspace: NonNullable<AgentSurface["workspace"]> = async (o) => (await import("./workspace")).scadWorkspace(h)(o);
  return {
    key: h.conversationKey(),
    tabId: h.tabId,
    docId: h.docId?.(),
    tabName: () => h.tabName(),
    context: st.lines ? [count(st.lines, "line"), count(st.objects, "object"), st.selected ? `${st.selected} selected` : ""].filter(Boolean).join(" · ") : "Empty program",
    readOnly: ro,
    banner: null,
    emptyHint: "Describe a model or a change: \"a parametric box 80 × 50 × 30 mm with 2 mm walls and a lid\". It writes the code, renders and checks each step, and you can undo it all at once.",
    showLabel: "Show in code",
    placeholder: st.lines ? "Add four M3 mounting holes 5 mm from the corners…" : "A 60 × 40 × 10 mm plate with rounded corners and four M4 holes…",
    workspace,
    run: async (o) => {
      const { runAgent } = await import("../loop");
      return runAgent({ ...o, workspace });
    },
    undo: () => h.undo(),
    undoReason: (c) => ro ?? (!undoFingerprintMatches(h.doc?.(), c, () => scadFingerprint(h.source()) === c.fingerprint) ? "The code changed since; use Edit › Undo to step back." : null),
    show: (c) => {
      if (c.line) h.revealLine(c.line);
    },
    showReason: (c) => (c.line ? null : "This change has no lines to show."),
  };
}
