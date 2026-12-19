/**
 * The assistant panel's surface in an Assembly tab: the chat edits the
 * assembly (workspace.ts), Talk does the same by voice, and Generate image
 * pictures the assembly from the view. Small on purpose: the agent loop and
 * its tools load with the first request, not with the tab.
 */
import { buildViewContext, type ViewContextInput } from "@graphicad/ai-core";
import type { AgentSurface, SurfacePicture } from "../AgentPanel";
import { undoFingerprintMatches } from "../changes";
import { asmFingerprint } from "./fingerprint";
import type { Mention } from "../mentions";
import type { AsmAgentHost } from "./workspace";

export interface AsmSurfaceHost extends AsmAgentHost {
  undo(): void;
  /** Select these instances and bring them into view ("Show"). */
  reveal(instanceIds: string[]): void;
  context(): ViewContextInput | null;
  mentions(): Mention[];
  /** Whether an @ref still names an instance or a mate (a deleted one is marked stale). */
  mentionExists?(ref: string): boolean;
  /** Select this mate, as clicking its marker does. */
  selectMate?(id: string): void;
  /** The view as it is, for a picture of the assembly; null when there is nothing to show. */
  picture(): Promise<SurfacePicture | null>;
  stats(): { instances: number; mates: number; selected: number };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function assemblySurface(h: AsmSurfaceHost): AgentSurface {
  const ro = h.readOnlyReason();
  const st = h.stats();
  const workspace: NonNullable<AgentSurface["workspace"]> = async (o) => (await import("./workspace")).assemblyWorkspace(h, o);
  return {
    key: `asm:${h.doc().id}:${h.tabId}`,
    tabId: h.tabId,
    docId: h.doc().id,
    tabName: () => h.tabName(),
    context: [count(st.instances, "instance"), count(st.mates, "mate"), st.selected ? `${st.selected} selected` : ""].filter(Boolean).join(" · "),
    readOnly: ro,
    banner: null,
    emptyHint:
      "Change or show the assembly: \"make the elbow a revolute limited to ±90°\", \"save this as Home, raise the arm and save Reach, then animate Home → Reach\", \"explode it\", or \"a photo of it on a workbench\". Each request is one undo step.",
    showLabel: "Show",
    placeholder: st.instances ? "Animate from Home to Reach and back, then play it…" : "Insert the base and the arm, then add a revolute between them…",
    workspace,
    run: async (o) => {
      const { runAgent } = await import("../loop");
      return runAgent({ ...o, workspace });
    },
    selection: () => h.selection().map((id) => `instance:${id}`),
    picture: () => h.picture(),
    mentions: () => h.mentions(),
    mentionExists: h.mentionExists ? (ref) => h.mentionExists!(ref) : undefined,
    // A picked @item is selected through the assembly's own selection, as a click would.
    selectMention: (m) => {
      if (m.ref.startsWith("instance:")) h.reveal([m.ref.slice(9)]);
      else if (m.ref.startsWith("mate:")) h.selectMate?.(m.ref.slice(5));
    },
    undo: () => h.undo(),
    undoReason: (c) => ro ?? (!undoFingerprintMatches(h.doc(), c, () => asmFingerprint(h.doc(), h.tabId) === c.fingerprint) ? "The assembly changed since; use Edit › Undo to step back." : null),
    show: (c) => {
      // Instances the request placed or moved; mates, poses and steps are not in the view to select.
      h.reveal(c.items.map((i) => i.id).filter((x): x is string => !!x));
    },
    showReason: () => null,
    viewContext: (v) => {
      const input = h.context();
      return input ? buildViewContext(input, { perf: v?.perf, capturedAt: new Date().toISOString() }) : null;
    },
  };
}
