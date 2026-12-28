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
import { applyM, asFunctionTool, assemblyData, assemblyLayout, boxMoved, createEngine, rotateM, runTool, type BodyView, type FaceInfo, type M16, type RegenView, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import { drivetrainTools } from "@graphicad/ai-core/src/library";
import { orderedTabs, type Document, type Op } from "../../../doc/types";
import type { RegenResult } from "../../../partstudio/regen";
import { requestAd } from "../../ads/adRequest";
import type { StudioSnapshot } from "../../context";
import { docFingerprint, summarizeChanges, type ChangeItem, type ChangeSummary } from "../changes";
import type { AgentHost } from "../host";
import type { AgentWorkspace } from "../loop";
import { docTools, libraryToolsFor, cotsToolsFor, workInComponentTool } from "../toolset";
import { meshViewTools } from "../meshViewsTool";
import { showcaseSceneTools } from "../sceneTool";
import { accountTools } from "../accountTools";
import { readAttachmentTools, type ChatAttachment } from "../attachments";
import { AgentTransaction } from "../transaction";
import { openTabTool } from "../openTabTool";
import { readCanvasTool } from "../canvas/tools";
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
  /**
   * A Component rebuilt with `ops` on top, never saved: the Component tools check each change with it, and a part
   * modelled in this request can be measured and inserted before it is saved. Without it they work unchecked.
   */
  regenPreviewFor?(tab: string, configuration: string | null, ops: Op[], signal?: AbortSignal): Promise<RegenResult>;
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
  "list_tabs", "create_tab", "list_document_variables", "set_document_variable", "delete_document_variable",
  "get_relationships", "mark_scaffold", "waive_relation_issue",
  "get_assembly", "get_relations", "insert_instance", "insert_subassembly", "set_instance", "place_relative", "orient_instance", "match_holes", "add_mate_connector", "add_mate", "edit_mate", "delete_mate",
  "add_relation", "delete_relation", "drive_mate", "solve_assembly", "add_explode_step",
  "create_bom", "get_bom", "set_bom_properties",
  "set_joints", "save_pose", "go_to_pose", "list_poses", "delete_pose", "create_animation", "list_animations", "delete_animation",
  "create_rigid_group", "edit_rigid_group", "dissolve_rigid_group", "fix_instances", "ignore_interference", "unignore_interference", "check_connectors", "repair_connectors",
  "add_cam_coupling", "set_cam_profile", "inspect_cam", "add_motion_link", "add_as_built_joint", "reach_pose", "find_joint_limits",
  "create_sim", "configure_sim", "configure_mobile_drive", "set_sim_keybindings", "set_sim_terrain", "add_sim_camera", "add_sim_sensor", "remove_sim_sensor", "add_sim_cable", "remove_sim_cable", "create_factory_cell", "export_usd", "export_rl_bundle",
]);



/** The Component tools (ai-core engine.ts), offered here for the Component in focus (work_in_component). */
const COMPONENT_TOOLS: ReadonlySet<string> = new Set([
  "get_feature_catalog", "list_features", "get_feature", "list_bodies", "find_faces", "find_edges", "measure", "list_variables",
  "add_feature", "edit_feature", "delete_feature", "create_sketch", "edit_sketch", "set_variable", "delete_variable", "move_feature", "set_part",
  "set_feature_color", "sketch_vocabulary", "sketch_section", "sketch_loose_ends", "add_derived", "add_cable",
]);

/** By voice: everything here except reshaping links and connectors and modelling parts, which want the typed assistant's longer answers. */
const VOICE_OFF = /^(insert_subassembly|add_mate_connector|create_rigid_group|edit_rigid_group|dissolve_rigid_group|ignore_interference|unignore_interference|check_connectors|repair_connectors|list_tabs|create_tab|list_document_variables|set_document_variable|delete_document_variable|get_relationships|mark_scaffold|waive_relation_issue|create_bom|get_bom|set_bom_properties|list_standard_parts|insert_standard_part|search_cots_parts|get_cots_datasheet|import_cots_part|inspect_vendor_url|search_india_vendors|search_simready_assets|import_simready_asset|capture_mesh_views|inspect_design_views|list_attachments|read_attachment)$/;
export const assemblyVoiceTool = (name: string) => !VOICE_OFF.test(name) && !COMPONENT_TOOLS.has(name) && name !== "work_in_component" && name !== "instance_geometry";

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
  place_relative: "Seat part relative to target",
  orient_instance: "Orient part semantically",
  match_holes: "Project & drill matching holes",
  play_animation: "Play the animation",
  stop_animation: "Stop the animation",
  show_exploded: "Show the exploded view",
  open_auto_mate: "Run Auto-Mate analysis",
  open_tab: "Open tab",
  generate_image: "Make a picture",
  search_cots_parts: "Search off-the-shelf parts",
  get_cots_datasheet: "Read component datasheet",
  import_cots_part: "Import off-the-shelf STEP",
  inspect_vendor_url: "Inspect vendor product link",
  search_india_vendors: "Search Indian component stores",
  search_simready_assets: "Search NVIDIA SimReady Central",
  import_simready_asset: "Import NVIDIA SimReady asset",
  capture_mesh_views: "Capture 6-angle mesh snapshots",
  inspect_design_views: "Visual 6-angle design review",
  set_showcase_scene: "Set custom showcase scene",
  create_bom: "Create BOM",
  get_bom: "Read BOM",
  set_bom_properties: "Update BOM properties",
};

/**
 * The transaction's view of the tab. Assembly changes are checked by the solver, not a rebuild; once a Component is in
 * focus (work_in_component), its changes are rebuilt and checked as in the Component's own assistant.
 */
function txHost(h: AsmAgentHost, focus: () => string | null): AgentHost {
  const preview = h.regenPreviewFor;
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
    // With this request's changes on top when there are any, so a part modelled just now can be inserted and measured.
    regenTab: (tab, configuration, ops, signal) => (preview && ops.length ? preview(tab, configuration, ops, signal) : h.regenFor(tab, configuration)),
    ...(preview
      ? {
        regenPreview: (ops: Op[], signal?: AbortSignal) => {
          const tab = focus();
          return tab ? preview(tab, null, ops, signal) : Promise.reject(new Error("No Component is in focus."));
        },
        canVerify: () => focus() !== null,
      }
      : {}),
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
    if (k === "instances" && all.length > max) {
      // Collapse repeated numbered copies (e.g. "ISO 4762 M3x10 <1>", "<2>", …) into "ISO 4762 M3x10 (×28)" to save context tokens.
      const counts = new Map<string, number>();
      const order: string[] = [];
      for (const raw of all) {
        const base = raw.replace(/\s*(?:<\d+>|·\s*Part\s+\d+)$/, "").trim() || raw;
        if (!counts.has(base)) order.push(base);
        counts.set(base, (counts.get(base) ?? 0) + 1);
      }
      const folded = order.map((b) => {
        const n = counts.get(b) ?? 1;
        return n > 1 ? `${b} (×${n})` : b;
      });
      return folded.length > max ? [...folded.slice(0, max), `… ${folded.length - max} more groups`] : folded;
    }
    return all.length > max ? [...all.slice(0, max), `… ${all.length - max} more`] : all;
  };
  const mates = Object.values(c.mates ?? {});
  const joints = mates.filter((m) => m.kind && ["revolute", "slider", "cylindrical", "pin_slot"].includes(m.kind));
  const inst = c.instances ?? {};
  const sel = selection.map((id) => inst[id]?.name ?? id);
  const tabsList = orderedTabs(doc).map((t) => `${t.name} (${t.kind.type}${t.id === tabId ? ", active" : ""})`).join(", ");
  const docVars = Object.entries(doc.variables ?? {}).map(([k, v]) => `${k} = ${v}`).join(", ");
  const lines = [
    `Assembly tab "${tab?.name ?? tabId}" (id ${tabId}) of the document "${doc.name}".`,
    `Document tabs: ${tabsList}.`,
    ...(docVars ? [`Document variables: ${docVars}.`] : []),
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
  if (!items.length) return { ...summarizeChanges(ops, before, after, tab), fingerprint: asmFingerprint(after, tab), docFingerprint: docFingerprint(after) };
  const phrases = [...tally.values()].map(({ verb, coll, names }) => {
    const [one, many] = NOUNS[coll] ?? [coll, coll];
    if (names.length > 1) return `${verb} ${names.length} ${many}`;
    return names[0] && coll !== "instances" ? `${verb} ${one} ${names[0]}` : `${verb} ${/^[aeiou]/.test(one) ? "an" : "a"} ${one}`;
  });
  return { title: `Assistant: ${phrases.join(", ")}`, items, featureIds: [], fingerprint: asmFingerprint(after, tab), docFingerprint: docFingerprint(after) };
}

/** The change card for a request: the assembly's changes, then what was modelled in each Component it touched. */
export function requestSummary(ops: readonly Op[], before: Document, after: Document, tab: string): ChangeSummary {
  const asm = assemblySummary(ops, before, after, tab);
  const touched = new Set(ops.flatMap(flat).flatMap((op) => {
    const t = (op as { tab?: unknown }).tab;
    if (typeof t === "string") return [t];
    if (op.op === "create_tab") return [(op as { tab: { id: string } }).tab.id];
    return [];
  }));
  const parts = [...touched].filter((t) => t !== tab && after.tabs[t]?.kind.type === "part_studio").map((t) => {
    const s = summarizeChanges(ops.flatMap(flat).filter((op) => (op as { tab?: unknown }).tab === t || (op.op === "create_tab" && (op as { tab: { id: string } }).tab.id === t)), before, after, t);
    return { name: after.tabs[t].name, s };
  });
  if (!parts.length) return asm;
  const asmItems = asm.items.filter((i) => i.detail !== "tab");
  const said = parts.map((p) => `${p.s.title.replace(/^Assistant:\s*/, "")} in ${p.name}`);
  const asmSaid = asmItems.length ? asm.title.replace(/^Assistant:\s*/, "") : "";
  return {
    title: `Assistant: ${[...said, asmSaid].filter(Boolean).join("; ")}`,
    items: [...parts.flatMap((p) => p.s.items), ...asmItems],
    featureIds: parts.flatMap((p) => p.s.featureIds),
    fingerprint: asm.fingerprint,
    docFingerprint: asm.docFingerprint,
  };
}

export async function assemblyWorkspace(h: AsmAgentHost, o: { signal?: AbortSignal; allowDestructive: () => boolean; attachments?: readonly ChatAttachment[] }): Promise<AgentWorkspace> {
  // `tx` is read lazily: the host asks which Component is in focus only once the request runs.
  const tx: AgentTransaction = new AgentTransaction(txHost(h, () => tx.focused), { signal: o.signal, allowDestructive: o.allowDestructive });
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
  const docs = docTools(tx);
  const createTab = docs.find((t) => t.name === "create_tab");
  const runHost = { readOnlyReason: () => tx.readOnlyReason(), allowDestructive: () => o.allowDestructive() };
  const engine = createEngine(tx);
  const modelling = engine.tools().filter((t) => COMPONENT_TOOLS.has(t.name)).map((t): ToolDef => ({
    ...t,
    description: `In the Component in focus (work_in_component). ${t.description}`,
    async run(args) {
      if (!tx.focused) return { ok: false, error: "No Component is in focus. Call work_in_component first: create a new one for a new part (an enclosure, a bracket), or name an existing one to change it." };
      return engine.run(t.name, args);
    },
  }));
  const geometry: ToolDef = {
    name: "instance_geometry",
    description:
      "A placed part's shape in the assembly's coordinates (mm), for modelling a new part around it: its box, its holes (centre, axis, diameter, depth), its round faces (bosses, pins, bores) and its largest flat faces (origin, outward normal, area). Read the parts a new part must fit before sketching it: an enclosure's walls from the board's box, its posts from the board's mounting holes, its openings from the connectors' boxes.",
    parameters: {
      type: "object",
      properties: { instance: { type: "string", minLength: 1, description: "Instance id or name (the context's Layout, get_assembly)" } },
      required: ["instance"],
      additionalProperties: false,
    },
    async run(args) {
      const t = tx.doc().tabs[h.tabId];
      const d = assemblyData((t?.kind as { collections?: Record<string, Record<string, unknown>> })?.collections);
      const key = String(args.instance).trim();
      const all = Object.values(d.instances);
      const inst = all.find((i) => i.id === key) ?? all.find((i) => i.name.toLowerCase() === key.toLowerCase());
      if (!inst) return { ok: false, error: `There is no instance ${JSON.stringify(key)}. Instances: ${all.slice(0, 40).map((i) => i.name).join(", ")}.` };
      if (inst.kind === "assembly" || (inst.source.document && inst.source.document !== tx.doc().id)) return { ok: false, error: `${inst.name} is a sub-assembly or a part of another document: read its parts' boxes in the context's Layout instead.` };
      const view = await tx.regenTab(inst.source.tab, inst.source.configuration ?? null);
      const body = view?.bodies.find((b) => b.id === inst.source.part) ?? (view?.bodies.length === 1 ? view.bodies[0] : undefined);
      if (!body) return { ok: false, error: `${inst.name}'s part could not be rebuilt here${tx.kernelReason() ? `: ${tx.kernelReason()}` : ""}.` };
      const m = inst.transform as M16;
      const r = (v: readonly number[]) => v.map((x) => Math.round(x * 100) / 100);
      const at = (f: FaceInfo) => ({
        ...(f.origin ? { origin: r(applyM(m, f.origin)) } : {}),
        ...(f.normal ? { normal: r(rotateM(m, f.normal)) } : {}),
        ...(f.axis ? { axis: { origin: r(applyM(m, f.axis.origin)), dir: r(rotateM(m, f.axis.dir)) } } : {}),
      });
      const holes = new Map<string, Record<string, unknown>>();
      for (const f of body.faces) {
        if (f.class !== "hole" || !f.group || f.role !== "bore" || !f.axis || !f.radius) continue;
        if (holes.has(f.group)) continue;
        const depth = (f as { depth?: number }).depth;
        holes.set(f.group, { hole: f.group, ...at(f), diameter: Math.round(f.radius * 200) / 100, ...(depth ? { depth } : {}) });
      }
      const rounds = body.faces.filter((f) => f.axis && f.radius && f.role !== "bore").slice(0, 24).map((f) => ({ ref: f.ref, type: f.type, ...(f.class ? { class: f.class } : {}), ...at(f), diameter: Math.round((f.radius ?? 0) * 200) / 100 }));
      const flats = body.faces.filter((f) => f.type === "plane" && f.normal && f.origin).sort((a, b) => (b.area ?? 0) - (a.area ?? 0)).slice(0, 12).map((f) => ({ ref: f.ref, ...at(f), area: Math.round(f.area ?? 0) }));
      const box = body.bbox ? boxMoved(body.bbox, m) : null;
      return {
        ok: true,
        instance: { id: inst.id, name: inst.name, component: tx.doc().tabs[inst.source.tab]?.name ?? inst.source.tab },
        ...(box ? { bbox_mm: { min: r(box.min), max: r(box.max) } } : {}),
        holes: [...holes.values()].slice(0, 40),
        round_faces: rounds,
        flat_faces: flats,
      };
    },
  };
  const focusTool = workInComponentTool(tx, createTab, {
    runHost,
    unverifiedNote: !!(tx.kernelReason() || !h.regenPreviewFor),
    description:
      "Model a part from here: make a new Component (create) or pick an existing one (component), and the Component tools (create_sketch, add_feature with any kind such as extrude, shell, hole, fillet, pattern; edit_feature, find_faces, measure, list_bodies, …) then work in it. A Component's origin is the assembly's origin, so model in the assembly's coordinates (the Layout's origin_mm and bbox_mm) and insert_instance the part without a position: it lands where you modelled it. Changes to the Component and the assembly are saved together as one undo step.",
  });
  const driveTools = drivetrainTools({
    doc: () => tx.doc(),
    newId: (p) => `${p}${h.nextId()}`,
    between: tx.orderKeyBetween,
    readOnlyReason: () => tx.readOnlyReason(),
    async apply(op, label) {
      const ok = await tx.apply(op, { kind: "other", label });
      return ok.ok ? { ok: true } : { ok: false, error: ok.error };
    },
  });
  const tools = [...docs.filter((t) => ASSEMBLY_TOOLS.has(t.name)), ...libraryToolsFor(tx), ...cotsToolsFor(tx), ...meshViewTools(tx), ...showcaseSceneTools(tx), ...driveTools, geometry, focusTool, ...modelling, readCanvasTool({ doc: () => tx.doc() }), ...readAttachmentTools(o.attachments ?? []), ...accountTools(tx), ...view];
  const byName = new Map(tools.map((t) => [t.name, t] as const));
  const coreTools = new Set<string>([
    "get_assembly", "get_relations", "insert_instance", "set_instance", "place_relative", "orient_instance", "match_holes", "add_mate", "edit_mate", "delete_mate",
    "drive_mate", "set_joints", "save_pose", "go_to_pose", "list_poses", "create_animation", "list_animations",
    "add_explode_step", "create_rigid_group", "fix_instances", "list_document_variables", "set_document_variable",
    "get_relationships", "create_bom", "get_bom", "set_bom_properties", "list_standard_parts", "insert_standard_part", "search_cots_parts", "get_cots_datasheet", "import_cots_part", "inspect_vendor_url", "search_india_vendors", "search_simready_assets", "import_simready_asset", "capture_mesh_views", "inspect_design_views", "instance_geometry", "work_in_component",
    "create_sketch", "edit_sketch", "add_feature", "edit_feature", "delete_feature", "set_variable",
    "list_features", "list_bodies", "find_faces", "find_edges", "measure", "list_variables",
    "play_animation", "stop_animation", "show_exploded", "open_tab", "generate_image", "set_showcase_scene", "create_tab",
  ]);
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
    coreTools,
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
      const summary = requestSummary(staged.map((s) => s.op), before, tx.result, h.tabId);
      const ok = tx.commit(summary.title);
      if (ok) flush();
      else after.length = 0;
      return ok ? summary : false;
    },
  };
}
