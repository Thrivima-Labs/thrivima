/**
 * Lightweight AI Assistant surface registration for Physics Simulation tabs.
 * Loads the full workspace lazily on the first request.
 */
import type { AgentSurface } from "../AgentPanel";
import type { Mention } from "../mentions";
import { undoFingerprintMatches } from "../changes";
import { tabFingerprint } from "../tabHost";
import type { SimAgentHost } from "./workspace";

export interface SimSurfaceHost extends SimAgentHost {
  undo(): void;
  mentions(): Mention[];
  stats(): { props: number; programs: number; runs: number };
}

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function simSurface(h: SimSurfaceHost): AgentSurface {
  const ro = h.readOnlyReason();
  const st = h.stats();
  const workspace: NonNullable<AgentSurface["workspace"]> = async (o) => (await import("./workspace")).simWorkspace(h, o);

  return {
    key: `sim:${h.doc().id}:${h.tabId}`,
    tabId: h.tabId,
    docId: h.doc().id,
    tabName: () => h.tabName(),
    context: [count(st.props, "prop"), count(st.programs, "program"), count(st.runs, "run")].join(" · "),
    readOnly: ro,
    banner: null,
    emptyHint:
      'Test physics directly in MuJoCo: "drop a 0.5 kg cube on the table and test if the arm can push it off", "switch gravity to Mars", "add a sine wave on Joint 1 and run a 4 s simulation", "make a playroom scene I can push it around in", or "apply the settled pose back to the assembly".',
    showLabel: "Show",
    placeholder: "Drop a prop, program a joint trajectory, run MuJoCo physics, or check torques…",
    workspace,
    run: async (o) => {
      const { runAgent } = await import("../loop");
      return runAgent({ ...o, workspace });
    },
    selection: () => [],
    mentions: () => h.mentions(),
    selectMention: () => {},
    undo: () => h.undo(),
    undoReason: (c) =>
      ro ?? (!undoFingerprintMatches(h.doc(), c, () => tabFingerprint(h.doc(), h.tabId) === c.fingerprint) ? "The simulation changed since; use Edit › Undo to step back." : null),
    show: () => {},
    showReason: () => "View updated directly in the Simulation dock.",
  };
}
