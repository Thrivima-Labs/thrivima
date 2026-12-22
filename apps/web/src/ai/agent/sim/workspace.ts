/**
 * The AI Assistant workspace inside a Physics Simulation (`sim`) tab:
 * configures gravity/floor/timestep/damping, places static & dynamic props,
 * writes joint actuator programs, runs real MuJoCo 4.1 WASM physics in-browser,
 * inspects joint torque saturation / contacts / tip-over stability, and applies
 * settled poses back to the linked Assembly — all staged as one undoable op.
 */
import { asFunctionTool, runTool, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import { readSimTab } from "@graphicad/ai-core/src/sim";
import { SIM_TOOL_NAMES } from "@graphicad/ai-core/src/simTools";
import { orderedTabs, type Document, type Op } from "../../../doc/types";
import type { RegenResult } from "../../../partstudio/regen";
import { accountTools } from "../accountTools";
import { readAttachmentTools, type ChatAttachment } from "../attachments";
import type { ChangeSummary } from "../changes";
import type { AgentWorkspace } from "../loop";
import { collectionTxHost, summarizeCollectionChanges } from "../tabHost";
import { openTabTool } from "../openTabTool";
import { docTools } from "../toolset";
import { AgentTransaction } from "../transaction";

export interface SimAgentHost {
  tabId: string;
  tabName(): string;
  doc(): Document;
  apply(op: Op, label?: string): boolean;
  readOnlyReason(): string | null;
  regenTab(tab: string, configuration: string | null, preview?: Op[], signal?: AbortSignal): Promise<RegenResult>;
  nextId(): string;
  onPlaySim?(): void;
  onPauseSim?(): void;
  onResetSim?(): void;
  onOpenTab?(tabId: string): void;
  onCommitted?(): void;
}

const SIM_ALLOWED_TOOLS: ReadonlySet<string> = new Set([
  "list_tabs",
  "get_assembly",
  "list_document_variables",
  ...SIM_TOOL_NAMES,
]);

const SIM_SYSTEM = `You are Thrivima's Physics Simulation Assistant, helping an engineer configure MuJoCo scenes, place static or dynamic props, design joint actuator trajectories, run real MuJoCo physics simulations, diagnose torque saturation / collisions / tip-over stability, and commit settled poses back to the CAD Assembly.

Rules:
- Default \`tab\` to the active Simulation tab in <sim_context> unless the user names another Simulation tab.
- Prop dimensions (\`size\`) and world positions (\`pos\`) are in millimetres (mm, Z-up): for box/cylinder/sphere \`pos\` is the center; for ramp/table \`pos\` is the base center resting on \`pos[2]\`.
- After placing props or setting joint actuator programs, run \`run_physics_sim\` to verify physics behavior with real MuJoCo telemetry, then report concise engineering numbers (peak joint torques vs limits, contact forces in N, prop displacements in mm, base tilt/stability, and any divergence warnings).
- Use \`get_sim_cad_links\` to inspect editable Component/Document variables, link materials, joints, and staleness; use \`sim_tune_cad_variable\` to iterate on CAD parameters/materials/joint limits with automatic Before/After physics deltas; use \`sync_sim_load_to_fea\` to transfer peak MuJoCo contact or joint reaction loads to a Component's FEA setup.
- Use \`apply_sim_pose\` when the user wants to keep the settled physics pose in the linked CAD Assembly.
- Use \`play_sim\` or \`reset_sim\` when the user asks to watch the interactive simulation live in the 3D viewport. All edits save as one undo step.
- \`build_play_scene\` makes the optional interactive "Try it" scene (a furnished room where the user pushes the model and watches its gears). Call it only when the user asks to play with, push, try out or show off the model, and once per request: it sizes the scenery, checks that the model rolls, and says what to fix. Give \`props\` when they describe a place of their own.`;

const SIM_VOICE_RULES = `## Voice
You are talking with the user out loud while they watch their live MuJoCo physics simulation.
- Answer in one or two short spoken sentences. Never read out JSON, ids, or raw arrays; report peak torques, contact forces, displacements, and pass/fail stability concisely.
- Act with the simulation tools (configure_sim, add_sim_prop, set_sim_program, run_physics_sim, sim_tune_cad_variable, sync_sim_load_to_fea, apply_sim_pose, play_sim, pause_sim, reset_sim, open_tab), then say what happened in one sentence.`;

const SIM_VOICE_OFF = /^(list_tabs|list_attachments|read_attachment|export_mjcf)$/;
export const simVoiceTool = (name: string) => !SIM_VOICE_OFF.test(name);

const NOUNS: Record<string, [string, string]> = {
  config: ["simulation setting", "simulation settings"],
  props: ["scene prop", "scene props"],
  programs: ["actuator program", "actuator programs"],
  runs: ["simulation run", "simulation runs"],
  scene: ["Try it scene", "Try it scenes"],
};

function simContext(doc: Document, tabId: string, prompt: string): string {
  const tab = doc.tabs[tabId];
  const sim = readSimTab(tab);
  const otherTabs = orderedTabs(doc).map((t) => ({ id: t.id, name: t.name, type: t.kind.type }));
  return `<sim_context>\n${JSON.stringify(
    {
      tab_id: tabId,
      tab_name: tab?.name,
      units: doc.units ?? "mm",
      config: sim.config,
      props: sim.props.map((p) => ({ id: p.id, name: p.name, shape: p.shape, dynamic: p.dynamic, size: p.size, pos: p.pos })),
      programs: sim.programs.map((p) => ({ id: p.id, name: p.name, joint: p.joint, mode: p.mode, unit: p.unit })),
      recent_runs: sim.runs.slice(0, 5).map((r) => ({
        id: r.id,
        duration: r.duration,
        diverged: r.diverged,
        tipped_over: r.stability?.tipped_over ?? false,
        contacts: r.contacts?.length ?? 0,
      })),
      document_tabs: otherTabs,
    },
    null,
    2,
  )}\n</sim_context>\n\n${prompt}`;
}

export async function simWorkspace(
  h: SimAgentHost,
  o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] },
): Promise<AgentWorkspace> {
  const baseHost = collectionTxHost({
    tabId: h.tabId,
    keyPrefix: "sim",
    tabName: () => h.tabName(),
    doc: () => h.doc(),
    apply: (op, label) => h.apply(op, label),
    readOnlyReason: () => h.readOnlyReason(),
    regenTab: (t, cfg) => h.regenTab(t, cfg),
    nextId: () => h.nextId(),
  });
  const tx = new AgentTransaction(
    {
      ...baseHost,
      regenTab: (t, cfg, preview, signal) => h.regenTab(t, cfg, preview, signal),
    },
    { signal: o.signal, allowDestructive: o.allowDestructive },
  );
  const before = tx.doc();
  const after: (() => void)[] = [];

  const simExtra: ToolDef[] = [
    {
      name: "play_sim",
      description: "Start live interactive MuJoCo playback in the Simulation viewport.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        after.push(() => h.onPlaySim?.());
        return { ok: true, summary: "Starting live simulation playback in the viewport." };
      },
    },
    {
      name: "pause_sim",
      description: "Pause live interactive MuJoCo playback in the Simulation viewport.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        after.push(() => h.onPauseSim?.());
        return { ok: true, summary: "Pausing live simulation playback." };
      },
    },
    {
      name: "reset_sim",
      description: "Reset the live MuJoCo simulation back to its initial assembly keyframe.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        after.push(() => h.onResetSim?.());
        return { ok: true, summary: "Resetting simulation to initial pose." };
      },
    },
    openTabTool({ doc: () => tx.doc(), currentTabId: h.tabId, openTab: h.onOpenTab, after }),
  ];

  const tools = [
    ...docTools(tx).filter((t) => SIM_ALLOWED_TOOLS.has(t.name)),
    ...simExtra,
    ...readAttachmentTools(o.attachments ?? []),
    ...accountTools(tx),
  ];
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const runHost = { readOnlyReason: () => tx.readOnlyReason(), allowDestructive: () => o.allowDestructive() };
  const flush = () => {
    const list = after.splice(0);
    if (list.length) setTimeout(() => list.forEach((f) => f()), 120);
  };

  return {
    system: [
      SIM_SYSTEM,
      tx.readOnlyReason() ? "This document is view only: use read-only tools and explain what simulation changes would be needed." : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    voice: { rules: SIM_VOICE_RULES, tool: simVoiceTool },
    context: (prompt) => simContext(tx.doc(), h.tabId, prompt),
    stepTitle: (tool) => tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
    toolset: {
      functions: tools.map(asFunctionTool),
      isMutating: (name) => !!byName.get(name)?.mutates,
      async run(name, args): Promise<ToolResult> {
        const tool = byName.get(name);
        if (!tool) return { ok: false, error: `There is no tool ${JSON.stringify(name)} in Simulation.` };
        return runTool(runHost, tool, args);
      },
    },
    syncExternal: () => tx.syncExternal(),
    rollback: () => {
      after.length = 0;
      tx.rollback();
    },
    commit: (): ChangeSummary | null | false => {
      const staged = tx.changes;
      if (!staged.length) {
        tx.commit();
        flush();
        return null;
      }
      const summary = summarizeCollectionChanges(staged.map((s) => s.op), before, tx.result, h.tabId, NOUNS);
      const ok = tx.commit(summary.title);
      if (ok) {
        h.onCommitted?.();
        flush();
      } else {
        after.length = 0;
      }
      return ok ? summary : false;
    },
  };
}
