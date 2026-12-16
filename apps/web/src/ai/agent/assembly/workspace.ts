/**
 * The assistant in an Assembly tab, typed or spoken (Gemini Live): it reads
 * the assembly and changes it with the document tools the MCP server and the
 * Component assistant share (instances, mates, joints, poses, animations,
 * explode steps, rigid groups), each checked by the assembly solver, and the
 * request is saved as one undo step through an AgentTransaction, as in a
 * Component. A few view tools (play an animation, show the exploded view,
 * make a picture) act on the tab itself; they run once the request's changes
 * are saved, so "make a wave and play it" plays the wave just made.
 */
import { asFunctionTool, assemblyData, assemblyLayout, runTool, type BodyView, type RegenView, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import type { Document, Op } from "../../../doc/types";
import type { RegenResult } from "../../../partstudio/regen";
import { requestAd } from "../../ads/adRequest";
import type { StudioSnapshot } from "../../context";
import { summarizeChanges, type ChangeItem, type ChangeSummary } from "../changes";
import type { AgentHost } from "../host";
import type { AgentWorkspace } from "../loop";
import { docTools } from "../toolset";
import { accountTools } from "../accountTools";
import { readAttachmentTools, type ChatAttachment } from "../attachments";
import { AgentTransaction } from "../transaction";
import { openTabTool } from "../openTabTool";
import { asmFingerprint } from "./fingerprint";
import { ASSEMBLY_SYSTEM, ASSEMBLY_VOICE_RULES } from "./prompt";

export interface AsmAgentHost {
  tabId: string;
  tabName(): string;
  doc(): Document;
  /** Save one op as one undo step named `label`; false when the document refused it. */
  apply(op: Op, label?: string): boolean;
  readOnlyReason(): string | null;
  /** A Component's parts (the tab's own rebuild of it). */
  regenFor(tab: string, configuration: string | null): Promise<RegenResult>;
  /** Selected instance ids. */
  selection(): string[];
  nextId(): string;
  /** Play an animation (by id; null: the first) in the view, once or on a loop. */
  playAnimation(id: string | null, loop: boolean): void;
  stopAnimation(): void;
  /** The exploded view, 0 (assembled) … 1 (every step), moved there smoothly. */
  showExploded(fraction: number): void;
  /** Open the interactive Auto-Mate proposal review panel on the assembly (optionally scoped to selected parts). */
  openAutoMate?(scope?: "selected" | "all"): void;
  /** Switch to another tab in this document (Simulation, Component, Drawing, BOM, …). */
  onOpenTab?(tabId: string): void;
}

/** The document tools that make sense in an assembly; the Component's own tools stay in Components. */
export const ASSEMBLY_TOOLS: ReadonlySet<string> = new Set([
  "list_tabs", "get_assembly", "get_relations", "insert_instance", "insert_subassembly", "set_instance", "add_mate_connector", "add_mate", "edit_mate", "delete_mate",
  "add_relation", "delete_relation", "drive_mate", "solve_assembly", "add_explode_step",
  "set_joints", "save_pose", "go_to_pose", "list_poses", "delete_pose", "create_animation", "list_animations", "delete_animation",
  "create_rigid_group", "edit_rigid_group", "dissolve_rigid_group", "fix_instances", "ignore_interference", "unignore_interference", "check_connectors", "repair_connectors",
  "add_cam_coupling", "set_cam_profile", "inspect_cam", "add_motion_link", "add_as_built_joint", "reach_pose", "find_joint_limits",
]);

/** By voice: everything here except reshaping links and connectors, which wants the typed assistant's longer answers. */
const VOICE_OFF = /^(insert_subassembly|add_mate_connector|create_rigid_group|edit_rigid_group|dissolve_rigid_group|ignore_interference|unignore_interference|check_connectors|repair_connectors|list_tabs|list_attachments|read_attachment)$/;
export const assemblyVoiceTool = (name: string) => !VOICE_OFF.test(name);

const TITLES: Record<string, string> = {
  get_assembly: "Read the assembly",
  add_mate: "Add a mate",
  edit_mate: "Change a mate",
  delete_mate: "Delete a mate",
  delete_relation: "Delete a relation",
  drive_mate: "Move a joint",
  set_joints: "Set the joints",
  save_pose: "Save a pose",
  go_to_pose: "Go to a pose",
  list_poses: "Read the poses",
  create_animation: "Make an animation",
  list_animations: "Read the animations",
  add_explode_step: "Add an explode step",
  insert_instance: "Insert a part",
  set_instance: "Move a part",
  play_animation: "Play the animation",
  stop_animation: "Stop the animation",
  show_exploded: "Show the exploded view",
  open_auto_mate: "Run Auto-Mate analysis",
  open_tab: "Open tab",
  generate_image: "Make a picture",
};

/** The transaction's view of the tab: no Component of its own, so changes are checked by the solver, not a rebuild. */
function txHost(h: AsmAgentHost): AgentHost {
  return {
    apply: (op, label) => h.apply(op, label),
    waitIdle: async () => {},
    snapshot: (): StudioSnapshot => ({
      tabId: h.tabId,
      tabName: h.tabName(),
      units: h.doc().units ?? "mm",
      features: [],
      ps: { variables: {}, features: {} } as unknown as StudioSnapshot["ps"],
      result: null,
      selection: h.selection().map((id) => `instance:${id}`),
      names: {} as StudioSnapshot["names"],
    }),
    nextId: () => h.nextId(),
    nextName: (label) => label,
    orderAfter: () => "",
    orderKeys: () => [],
    readOnly: !!h.readOnlyReason(),
    doc: () => h.doc(),
    // The tools here change only the assembly, so a Component's rebuild is the tab's own (cached) one.
    regenTab: (tab, configuration) => h.regenFor(tab, configuration),
    kernelReason: () => null,
    readOnlyReason: () => h.readOnlyReason(),
    conversationKey: () => `asm:${h.doc().id}:${h.tabId}`,
  };
}

/**
 * Where each instance is and how it sits against its neighbours (ai-core spatial.ts), from the Components' rebuilds
 * the tab already holds; null when there is nothing placed or the rebuilds do not come within a few seconds.
 */
export async function assemblyLayoutOf(doc: Document, tabId: string, regen: (tab: string, configuration: string | null) => Promise<RegenView | null>, waitMs = 4000): Promise<Record<string, unknown> | null> {
  const tab = doc.tabs[tabId];
  if (tab?.kind.type !== "assembly") return null;
  const d = assemblyData((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections);
  const insts = Object.values(d.instances).filter((i) => !i.suppressed);
  if (!insts.length) return null;
  const work = (async () => {
    const regens = new Map<string, Promise<RegenView | null>>();
    const bodies = new Map<string, BodyView | null>();
    for (const i of insts) {
      // Sub-assemblies and parts of other documents are listed by placement only.
      if (i.kind === "assembly" || (i.source.document && i.source.document !== doc.id)) continue;
      const k = `${i.source.tab}\u0001${i.source.configuration ?? ""}`;
      if (!regens.has(k)) regens.set(k, regen(i.source.tab, i.source.configuration ?? null).catch(() => null));
      bodies.set(i.id, (await regens.get(k))?.bodies.find((b) => b.id === i.source.part) ?? null);
    }
    return assemblyLayout(d, (i) => bodies.get(i.id), { maxPairs: 24, maxChars: 10_000 });
  })();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((r) => (timer = setTimeout(() => r(null), waitMs)));
  try {
    return await Promise.race([work, late]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** What goes with each message: the tab, its parts, joints, poses, animations and explode steps by name, and the layout. */
export function assemblyContext(doc: Document, tabId: string, selection: readonly string[], prompt: string, layout?: Record<string, unknown> | null): string {
  const tab = doc.tabs[tabId];
  const c = ((tab?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections ?? {}) as Record<string, Record<string, { name?: string; kind?: string }>>;
  const names = (k: string, max = 30) => {
    const all = Object.values(c[k] ?? {}).map((v) => v.name ?? "").filter(Boolean);
    return all.length > max ? [...all.slice(0, max), `… ${all.length - max} more`] : all;
  };
  const mates = Object.values(c.mates ?? {});
  const joints = mates.filter((m) => m.kind && ["revolute", "slider", "cylindrical", "pin_slot"].includes(m.kind));
  const inst = c.instances ?? {};
  const sel = selection.map((id) => inst[id]?.name ?? id);
  const lines = [
    `Assembly tab "${tab?.name ?? tabId}" (id ${tabId}) of the document "${doc.name}".`,
    `Instances (${Object.keys(inst).length}): ${names("instances").join(", ") || "none"}.`,
    `Mates (${mates.length}): ${mates.slice(0, 40).map((m) => `${m.name} (${m.kind})`).join(", ") || "none"}. Joints that move: ${joints.map((m) => m.name).join(", ") || "none"}.`,
    `Poses: ${names("poses").join(", ") || "none"}. Animations: ${names("trajectories").join(", ") || "none"}. Explode steps: ${Object.keys(c.explode_steps ?? {}).length}.`,
    sel.length ? `Selected: ${sel.join(", ")}.` : "Nothing is selected.",
    "Read details with get_assembly, list_poses and list_animations before relying on values.",
    ...(layout
      ? [
        "Layout (instances: origin_mm, rotation, bbox_mm, mated; relative: how b sits against a, per axis gap/touching/overlap, facing planar faces with gap_mm and move_b_mm, coaxial round faces; get_relations reads any pair in full):",
        JSON.stringify(layout),
      ]
      : []),
  ];
  return `<assembly>\n${lines.join("\n")}\n</assembly>\n\n${prompt}`;
}

const NOUNS: Record<string, [string, string]> = {
  instances: ["instance", "instances"], mates: ["mate", "mates"], connectors: ["connector", "connectors"], relations: ["relation", "relations"],
  poses: ["pose", "poses"], trajectories: ["animation", "animations"], explode_steps: ["explode step", "explode steps"], groups: ["link", "links"],
  interference_ignores: ["ignored clash", "ignored clashes"], path_drives: ["belt or chain", "belts and chains"],
};
const entriesOf = (d: Document, tab: string) => ((d.tabs[tab]?.kind as { collections?: Record<string, Record<string, { name?: string } | null>> })?.collections ?? {});
const flat = (op: Op): Op[] => (op.op === "batch" ? op.ops.flatMap(flat) : [op]);

/**
 * The change card and history title for an assembly request, by what it made: "saved 2 poses, made animation Wave,
 * added an explode step". A part moved by a joint or a pose is "moved"; the rest added, changed or deleted.
 */
export function assemblySummary(ops: readonly Op[], before: Document, after: Document, tab: string): ChangeSummary {
  const was = entriesOf(before, tab), now = entriesOf(after, tab);
  const touched = new Map<string, [string, string]>();
  for (const op of ops.flatMap(flat)) if (op.op === "set_entry" && op.tab === tab) touched.set(`${op.collection}/${op.id}`, [op.collection, op.id]);
  const items: ChangeItem[] = [];
  const tally = new Map<string, { verb: string; coll: string; names: string[] }>();
  for (const [coll, id] of touched.values()) {
    const a = was[coll]?.[id] ?? null, b = now[coll]?.[id] ?? null;
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    const verb: ChangeItem["verb"] = !a ? "added" : !b ? "deleted" : "changed";
    const noun = NOUNS[coll] ?? [coll.replace(/_/g, " "), coll.replace(/_/g, " ")];
    const name = (b ?? a)?.name || noun[0].replace(/^./, (c) => c.toUpperCase());
    items.push({ verb, name, detail: noun[0], ...(coll === "instances" ? { id } : {}) });
    const word = coll === "instances" && verb === "changed" ? "moved" : coll === "poses" && verb === "added" ? "saved" : coll === "trajectories" && verb === "added" ? "made" : verb;
    const k = `${word}|${coll}`;
    const t = tally.get(k) ?? { verb: word, coll, names: [] };
    t.names.push((b ?? a)?.name ?? "");
    tally.set(k, t);
  }
  if (!items.length) return { ...summarizeChanges(ops, before, after, tab), fingerprint: asmFingerprint(after, tab) };
  const phrases = [...tally.values()].map(({ verb, coll, names }) => {
    const [one, many] = NOUNS[coll] ?? [coll, coll];
    if (names.length > 1) return `${verb} ${names.length} ${many}`;
    return names[0] && coll !== "instances" ? `${verb} ${one} ${names[0]}` : `${verb} ${/^[aeiou]/.test(one) ? "an" : "a"} ${one}`;
  });
  return { title: `Assistant: ${phrases.join(", ")}`, items, featureIds: [], fingerprint: asmFingerprint(after, tab) };
}

export async function assemblyWorkspace(h: AsmAgentHost, o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }): Promise<AgentWorkspace> {
  const tx = new AgentTransaction(txHost(h), { signal: o.signal, allowDestructive: o.allowDestructive });
  const before = tx.doc();
  const layout = await assemblyLayoutOf(before, h.tabId, (tab, cfg) => tx.regenTab(tab, cfg));
  /** View actions, in order, for after the changes are saved. */
  const after: (() => void)[] = [];
  const steps = () => {
    const t = tx.doc().tabs[h.tabId];
    const c = (t?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections ?? {};
    return c;
  };
  const view: ToolDef[] = [
    {
      name: "play_animation",
      description: "Play an animation (trajectory) in the view: the one named, or the first. loop repeats it until stop_animation or the user stops it. Plays after this request's changes are saved, so an animation just made with create_animation can be played at once.",
      parameters: { type: "object", properties: { animation: { type: "string", minLength: 1, description: "Animation name or id; default the first" }, loop: { type: "boolean", description: "Repeat it (default false)" } }, additionalProperties: false },
      async run(args) {
        const all = Object.values((steps().trajectories ?? {}) as Record<string, { id: string; name: string }>);
        if (!all.length) return { ok: false, error: "This assembly has no animations yet: make one with create_animation (from poses or joint values) first." };
        const key = typeof args.animation === "string" ? args.animation.trim().toLowerCase() : null;
        const a = key ? all.find((x) => x.id.toLowerCase() === key || x.name.toLowerCase() === key) : all[0];
        if (!a) return { ok: false, error: `There is no animation ${JSON.stringify(args.animation)}. Animations: ${all.map((x) => x.name).join(", ")}.` };
        const loop = args.loop === true;
        after.push(() => h.playAnimation(a.id, loop));
        return { ok: true, summary: `Playing ${a.name}${loop ? " on a loop" : ""}.` };
      },
    },
    {
      name: "stop_animation",
      description: "Stop an animation that is playing; the joints stay where it stopped.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        after.push(() => h.stopAnimation());
        return { ok: true };
      },
    },
    {
      name: "show_exploded",
      description: "Show the exploded view: amount 1 moves every explode step out, 0 puts the assembly back together, between them part way (the Explode slider). After this request's changes are saved, so steps just added with add_explode_step show.",
      parameters: { type: "object", properties: { amount: { type: "number", minimum: 0, maximum: 1, description: "0 assembled … 1 fully exploded" } }, required: ["amount"], additionalProperties: false },
      async run(args) {
        const n = Object.keys((steps().explode_steps ?? {}) as Record<string, unknown>).length;
        const amount = Number(args.amount);
        if (!n && amount > 0) return { ok: false, error: "This assembly has no explode steps: add them with add_explode_step (instances and how far to move them) first." };
        after.push(() => h.showExploded(amount));
        return { ok: true, summary: amount ? `Exploded view at ${Math.round(amount * 100)} %.` : "Assembled view." };
      },
    },
    {
      name: "generate_image",
      description:
        "Make a photorealistic picture of the assembly with Nano Banana, Google's image model, from the view as it is now (pose, explode and camera included); it appears in the chat, where the user opens it large and downloads it. Without prompt: four product pictures. With prompt: one picture as the user describes it (a scene, lighting, style, colours or finish), e.g. \"on a workbench in a robotics lab\". The shape is kept as modelled. Takes about 15 seconds; tell the user it is coming in the chat. Use it whenever the user asks for an image, picture, photo, render or mock-up of the assembly. Pose it first (go_to_pose, set_joints, show_exploded) when they ask for a particular pose.",
      parameters: { type: "object", properties: { prompt: { type: "string", maxLength: 600, description: "What the picture should show, in the user's words; leave it out for the four standard pictures" } }, additionalProperties: false },
      async run(args) {
        if (!Object.keys((steps().instances ?? {}) as Record<string, unknown>).length) return { ok: false, error: "The assembly has no parts to picture yet." };
        const prompt = typeof args.prompt === "string" && args.prompt.trim() ? args.prompt.trim() : undefined;
        // After the pose and explode changes of this request are on screen.
        after.push(() => requestAd({ prompt, from: "assistant" }));
        return { ok: true, summary: prompt ? `Making a picture (“${prompt}”) in the chat; it takes about 15 seconds.` : "Making four pictures in the chat; they take about 15 seconds." };
      },
    },
    ...(h.openAutoMate
      ? [
          {
            name: "open_auto_mate",
            description: "Run Assembly Auto-Mate to detect coaxial shafts/bores, multi-bolt patterns, orthogonal guide rails, and facing planar contacts, and open the solver-verified review panel so the user can preview and accept mates in one click.",
            parameters: {
              type: "object",
              properties: {
                scope: { type: "string", enum: ["selected", "all"], description: "Scan only selected instances or the whole assembly" },
              },
              additionalProperties: false,
            },
            async run(args: Record<string, unknown>) {
              const scope = args.scope === "selected" ? "selected" : args.scope === "all" ? "all" : undefined;
              after.push(() => h.openAutoMate?.(scope));
              return { ok: true, summary: `Opened Auto-Mate review (${scope ?? "auto"} scope) with solver-verified mate proposals.` };
            },
          } satisfies ToolDef,
        ]
      : []),
    openTabTool({ doc: () => tx.doc(), currentTabId: h.tabId, openTab: h.onOpenTab, after }),
  ];
  const tools = [...docTools(tx).filter((t) => ASSEMBLY_TOOLS.has(t.name)), ...readAttachmentTools(o.attachments ?? []), ...accountTools(tx), ...view];
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const runHost = { readOnlyReason: () => tx.readOnlyReason(), allowDestructive: () => o.allowDestructive() };
  const flush = () => {
    const list = after.splice(0);
    // Once React has drawn the saved document (its new animation or explode steps).
    if (list.length) setTimeout(() => list.forEach((f) => f()), 120);
  };
  return {
    system: [ASSEMBLY_SYSTEM, tx.readOnlyReason() ? "This document is view only for this user: do not try to change it. Answer with the read-only tools and say what they would need to do." : ""].filter(Boolean).join("\n\n"),
    voice: { rules: ASSEMBLY_VOICE_RULES, tool: assemblyVoiceTool },
    context: (prompt) => assemblyContext(tx.doc(), h.tabId, h.selection(), prompt, layout),
    stepTitle: (tool) => TITLES[tool] ?? tool.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
    toolset: {
      functions: tools.map(asFunctionTool),
      isMutating: (name) => !!byName.get(name)?.mutates,
      async run(name, args): Promise<ToolResult> {
        const tool = byName.get(name);
        if (!tool) return { ok: false, error: `There is no tool ${JSON.stringify(name)} in an assembly. Tools: ${tools.map((t) => t.name).join(", ")}.` };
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
      const summary = assemblySummary(staged.map((s) => s.op), before, tx.result, h.tabId);
      const ok = tx.commit(summary.title);
      if (ok) flush();
      else after.length = 0;
      return ok ? summary : false;
    },
  };
}
