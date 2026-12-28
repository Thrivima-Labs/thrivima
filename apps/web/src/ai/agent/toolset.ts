/**
 * Every tool the in-app assistant can call, behind one validated entry
 * point: the shared ai-core engine (catalogue features, sketches, variables,
 * queries), the original convenience tools from ai/tools.ts (whatever
 * TOOL_DEFS lists, now staged and verified like the rest), and the command
 * bridge to the C4 registry for UI actions.
 */
import { orderedFeatures, type Tab } from "../../doc/types";
import { asFunctionTool, classifyKernelFeedback, computeGeometryDelta, createDocEngine, createEngine, CUSTOM_TOOLS_COLLECTION, failureText, getCustomTool, listCustomTools, resolveCustomToolPlan, runTool, SIM_TOOL_NAMES, standardsKernel, validateCustomToolDef, withNamedRefs, type AssemblySolve, type Bom, type CustomToolDef, type DocHost, type DrawingKernel, type DrawingViewsResult, type JsonSchema, type SelectionContext, type ToolDef, type ToolResult } from "@graphicad/ai-core";
import { deleteLocalCustomTool, readLocalCustomTools, saveLocalCustomTool } from "../../customTools/store";
import { local } from "../../kernel/local";
import { cotsTools, libraryTools, type CotsFetchResponse, type ExternalCotsItem, type ExternalCotsSearchResponse, type SimReadyFetchResponse, type SimReadySearchResponse, type VendorInspectResponse, type VendorSearchResponse } from "@graphicad/ai-core/src/library";
import { api } from "../../api/http";
import { listCommands, normalizeParams, runCommand, type CommandInfo } from "../../ui/commands";
import { runTool as runLegacyTool, TOOL_DEFS } from "../tools";
import type { AgentTransaction } from "./transaction";
import { camKernel } from "../../cam/camClient";
import { linkedDocument, loadLinked } from "../../tabs/assembly/crossDoc";
import { regenView } from "./transaction";
import { accountTools } from "./accountTools";
import { exactSections, scadMesh } from "../../cam/partSource";
import { imageInfo, renderImage } from "../../media/images";
import { attachmentTools, type ChatAttachment } from "./attachments";
import { manufactureHostFor } from "./manufactureHost";
import { manufactureTools } from "@graphicad/ai-core/src/manufacture";
import { genTools } from "@graphicad/ai-core/src/gen/tools";
import { parametricTools } from "@graphicad/ai-core/src/gen/parametricTools";
import { genHostFor, parametricHostFor } from "./genHost";
import { openTabTool } from "./openTabTool";
import { meshViewTools } from "./meshViewsTool";
import { showcaseSceneTools } from "./sceneTool";
import { documentAway } from "./runs";
import { readCanvasTool } from "./canvas/tools";
import { requestAd } from "../ads/adRequest";
import { loadRelationOptions } from "../../relations/data";

/** Commands the assistant may not run, and why. */
const BLOCKED: Record<string, string> = {
  "edit.undo": "The assistant's changes are one undo step the user takes from the change card or Edit › Undo; do not undo from a tool.",
  "edit.redo": "Redo is the user's.",
  "panel.assistant": "The assistant panel is already open.",
};

/** Groups whose commands edit the document directly; the model tools do that, checked and as one undo step. */
const EDITING_GROUPS = new Set(["feature", "edit", "sketch"]);

/** A request goes on after its document is left: the page then shows something else, whose commands are not its to run. */
const AWAY = "The user has left this document, so its view and panels are not on screen. Carry on with the model tools and tell them what they can open when they are back.";

function commandTools(away: () => boolean): ToolDef[] {
  const visible = (c: CommandInfo) => !BLOCKED[c.id];
  return [
    {
      name: "list_commands",
      description: "The app's UI commands right now (views, panels, selection, export, help, …): id, label, description, whether it can run, and its arguments. Use run_command for UI actions; change the model with the model tools instead.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words to match in the id, label or description" },
          group: { type: "string", enum: ["edit", "view", "select", "feature", "sketch", "panel", "export", "navigate", "help", "settings"], description: "Only this group" },
        },
        additionalProperties: false,
      },
      async run(args) {
        if (away()) return { ok: false, error: AWAY };
        const q = typeof args.query === "string" ? args.query.toLowerCase().split(/\s+/).filter(Boolean) : [];
        const list = listCommands()
          .filter(visible)
          .filter((c) => !args.group || c.group === args.group)
          .filter((c) => q.every((w) => `${c.id} ${c.label} ${c.description ?? ""} ${(c.keywords ?? []).join(" ")}`.toLowerCase().includes(w)))
          .slice(0, 80)
          .map((c) => ({
            id: c.id,
            label: c.label,
            group: c.group,
            ...(c.description ? { description: c.description } : {}),
            enabled: c.enabled,
            ...(c.disabledReason ? { disabled_because: c.disabledReason } : {}),
            ...(c.params ? { params: c.params } : {}),
            ...(EDITING_GROUPS.has(c.group) ? { note: "edits the document: use the model tools" } : {}),
          }));
        return { ok: true, commands: list };
      },
    },
    {
      name: "run_command",
      description: "Run a UI command by id with its arguments (checked against its params): change the view, open a panel, select, export, open help. Commands that edit the model are refused; use the model tools so changes are checked and undoable as one step.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, description: "Command id from list_commands" },
          args: { type: "object", description: "Arguments, as its params describe" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      async run(args) {
        const id = String(args.id);
        if (away()) return { ok: false, error: AWAY };
        if (BLOCKED[id]) return { ok: false, error: BLOCKED[id] };
        const info = listCommands().find((c) => c.id === id);
        if (!info) {
          const near = listCommands().filter((c) => c.id.includes(id.split(".").pop() ?? id)).slice(0, 5).map((c) => c.id);
          return { ok: false, error: `No command ${JSON.stringify(id)} is available here${near.length ? `; similar: ${near.join(", ")}` : ""}. list_commands shows what is.` };
        }
        if (EDITING_GROUPS.has(info.group)) return { ok: false, error: `${info.label} edits the document directly. Use the model tools (add_*, edit_feature, delete_feature, create_sketch) so the change is checked and undoable with the rest.` };
        if (!info.enabled) return { ok: false, error: `${info.label} cannot run now${info.disabledReason ? `: ${info.disabledReason}` : "."}` };
        const schema = normalizeParams(info.params) as JsonSchema | undefined;
        const callArgs = args.args ?? {};
        if (schema) {
          const checked = await runTool({}, { name: id, description: "", parameters: schema, run: async () => ({ ok: true }) }, callArgs);
          if (!checked.ok) return checked;
        }
        const ran = runCommand(id, schema ? callArgs : undefined);
        return ran ? { ok: true, summary: `Ran ${info.label}.` } : { ok: false, error: `${info.label} did not run.` };
      },
    },
  ];
}

/**
 * Pictures of a part with Google's image model, made by the Assistant panel (ai/ads) and shown in the chat: the
 * same card as Generate image on a part's right-click menu. Nothing in the document changes.
 */
function imageTools(tx: AgentTransaction): ToolDef[] {
  return [
    {
      name: "generate_image",
      description:
        "Make a photorealistic picture of a part with Nano Banana, Google's image model, from a render of the model as it is now; it appears in the chat, where the user opens it large and downloads it. Without prompt: four product pictures (on white, in use, close-up, to scale). With prompt: one picture as the user describes it (a scene, setting, lighting, style, or a colour or finish), e.g. \"on an oak desk in morning light\". The part's shape is kept as modelled. Takes about 15 seconds; tell the user it is coming in the chat. Use it whenever the user asks for an image, picture, photo, render or mock-up of the model.",
      parameters: {
        type: "object",
        properties: {
          prompt: { type: "string", maxLength: 600, description: "What the picture should show, in the user's words; leave it out for the four standard product pictures" },
          part: { type: "string", description: "The part: its id, body:<id> or name (list_bodies); by default the selected part, else the only or largest one" },
        },
        additionalProperties: false,
      },
      async run(args) {
        if (!tx.regen()?.bodies.length) return { ok: false, error: "There is no part with a shape to picture yet." };
        const prompt = typeof args.prompt === "string" && args.prompt.trim() ? args.prompt.trim() : undefined;
        const part = typeof args.part === "string" ? args.part : undefined;
        // Defer until after staged geometry commits so the shot photographs newly built parts and never fires on cancel.
        tx.onCommit(() => {
          if (!documentAway(tx.doc().id)) requestAd({ part, prompt, from: "assistant" });
        });
        return { ok: true, summary: prompt ? `Making a picture (“${prompt}”) in the chat; it takes about 15 seconds.` : "Making four product pictures in the chat; they take about 15 seconds." };
      },
    },
  ];
}

/** The original convenience tools, run against the transaction's staging StudioApi. */
function legacyTools(tx: AgentTransaction, taken: Set<string>): ToolDef[] {
  const defs = (TOOL_DEFS as { function: { name: string; description: string; parameters: unknown } }[]).filter((d) => !taken.has(d.function.name));
  return defs.map((d) => ({
    name: d.function.name,
    description: d.function.description,
    parameters: d.function.parameters as JsonSchema,
    mutates: true,
    async run(args): Promise<ToolResult> {
      const api = tx.legacyApi();
      const raw = await runLegacyTool(api, d.function.name, JSON.stringify(args));
      // A tool that applied without waiting still gets verified.
      if (tx.hasLegacyPending) await tx.flushLegacy();
      const outcome = tx.takeLegacyOutcome();
      let parsed: ToolResult;
      try {
        parsed = JSON.parse(raw) as ToolResult;
      } catch {
        parsed = { ok: true, summary: raw };
      }
      if (outcome && !outcome.ok) {
        return {
          ok: false,
          error: outcome.failures?.length ? `The change was not kept because the rebuild failed: ${failureText(outcome.failures)}. Change the arguments and try again.` : outcome.error,
          ...(outcome.failures ? { failures: outcome.failures } : {}),
        };
      }
      // The original tools attach the whole model context; the next user turn carries it anyway.
      if (parsed.ok && parsed.model) {
        const { model: _model, ...rest } = parsed;
        void _model;
        return { ...rest, rebuild: outcome && outcome.ok ? { verified: outcome.verified, warnings: outcome.warnings } : undefined };
      }
      return parsed;
    },
  }));
}

/**
 * Document tools that work here: tabs, assemblies, BOMs, document variables
 * and drawings, staged in the request's transaction like every other change.
 * Drawings take their hidden lines from the server's kernel and lay out in
 * the Drawing tab's WASM. Interference and file exports need Manifold or a
 * file system and stay with the MCP server.
 */
const DOC_TOOLS_HERE = new Set([
  "list_tabs", "create_tab", "rename_tab", "move_tab", "delete_tab",
  "get_assembly", "get_relations", "insert_instance", "insert_subassembly", "set_instance", "place_relative", "orient_instance", "match_holes", "add_mate_connector", "add_mate", "edit_mate", "delete_mate", "add_relation", "delete_relation", "drive_mate", "solve_assembly", "add_explode_step",
  "create_bom", "get_bom", "set_bom_properties",
  "list_document_variables", "set_document_variable", "delete_document_variable",
  // The Relationships view as tools (ai-core relationTools.ts).
  "get_relationships", "mark_scaffold", "waive_relation_issue",
  "create_setup", "add_cam_operation", "generate_toolpaths", "simulate", "post_gcode", "recognize_holes", "auto_program", "import_tool_library",
  // R6-E: joints, poses, links and connectors as the Assembly tab has them.
  "set_joints", "save_pose", "go_to_pose", "list_poses", "delete_pose", "create_animation", "list_animations", "delete_animation", "create_rigid_group", "edit_rigid_group", "dissolve_rigid_group", "fix_instances",
  "ignore_interference", "unignore_interference", "check_connectors", "repair_connectors",
  // Cams, motion links, as-built joints, reach a pose, a joint's usable range (ai-core jointTools.ts).
  "add_cam_coupling", "set_cam_profile", "inspect_cam", "add_motion_link", "add_as_built_joint", "reach_pose", "find_joint_limits",
  // R7-F: analysis, exact B-Rep verification/queries, and 3D PMI (export_step writes files: the PMI panel's Export does that here).
  "draft_analysis", "curvature_analysis", "thickness_analysis", "deviation_analysis", "edge_continuity",
  "verify_geometry", "raycast_part", "section_area", "boundary_normals", "exact_interference",
  "list_pmi", "add_pmi", "edit_pmi", "delete_pmi", "auto_pmi", "capture_pmi_view",
  // Structural analysis with the 3D-printing criterion (ai-core fea.ts).
  "fea_material", "add_fea_fixture", "add_fea_load", "fea_setup", "remove_fea_item", "run_fea", "fea_results", "print_orientation_study", "check_strength",
  // R7-I: manufacturability (DFM).
  "list_dfm_checks", "run_dfm", "apply_dfm_fix", "waive_dfm_issue", "unwaive_dfm_issue", "set_dfm_profile",
  // R7-J: leader → follower teleoperation (the Assembly tab's Teleop).
  "create_teleop_pairing", "set_teleop_mapping", "calibrate_teleop", "drive_leader", "get_teleop_state", "record_teleop", "delete_teleop_pairing",
  // R8-A: thread and hole standards.
  "lookup_thread", "list_hole_sizes", "get_hole_callouts",
  // Drawings: views, sections, details, breaks, dimensions, GD&T, the title block and the checker (ai-core drawingTools.ts).
  "create_drawing", "get_drawing", "add_drawing_sheet", "add_drawing_view", "edit_drawing_view", "auto_dimension", "add_cut_list_table", "add_bom_table",
  "add_section_view", "add_detail_view", "add_view_break", "add_broken_out_section", "add_balloons", "add_gdt", "add_datum_symbol", "add_leader_note",
  "add_dimension", "add_note", "add_center_mark", "add_centerline", "add_bolt_circle", "delete_annotation", "get_drawing_layout", "arrange_annotations",
  "add_hole_table", "add_inspection_balloons", "pmi_to_drawing", "get_view_edges", "set_title_block", "check_drawing_references", "review_drawing",
  // Physics Simulation (MuJoCo 4.1 WASM, ai-core simTools.ts).
  ...SIM_TOOL_NAMES,
]);

/**
 * The Drawing tab's WASM for the document tools. Its calls are synchronous, so
 * it is loaded by the first hidden-line request (every drawing tool asks for the
 * sheet's geometry before it lays anything out).
 */
let drawingApi: import("../../drawing/kernel").DrawingApi | null = null;
async function drawingKernelReady(): Promise<void> {
  if (drawingApi) return;
  const k = await import("../../drawing/kernel");
  drawingApi = k.drawingApi(await k.loadDrawingKernel());
}
const need = () => {
  if (!drawingApi) throw new Error("The drawing engine is still loading; try again.");
  return drawingApi;
};
const drawingKernel: DrawingKernel = {
  autoLayout: (d, sheet, source, bbox, views) => need().autoLayout<ReturnType<DrawingKernel["autoLayout"]>>(d, sheet, source, bbox, views),
  autoDimension: (d, sheet, view, geometry, options) => need().autoDimension<ReturnType<DrawingKernel["autoDimension"]>>(d, sheet, view, geometry, options),
  pdf: (d, sheets, geometry, props) => need().pdf(d, sheets, geometry, props),
  svg: (d, sheet, geometry, props) => need().svg(d, sheet, geometry, props),
  dxf: (d, sheet, geometry, props) => need().dxf(d, sheet, geometry, props),
  // The module returns the list with the sheet's size: { display_list, size }.
  displayList: (d, sheet, geometry, props) => need().displayList<{ display_list: ReturnType<NonNullable<DrawingKernel["displayList"]>> }>(d, sheet, geometry, props).display_list,
  moveView: (d, sheet, view, x, y) => need().moveView<ReturnType<NonNullable<DrawingKernel["moveView"]>>>(d, sheet, view, x, y),
  arrange: (d, sheet, geometry, props, ids) => need().arrange<ReturnType<NonNullable<DrawingKernel["arrange"]>>>(d, sheet, geometry, props, ids),
};

export function docTools(tx: AgentTransaction): ToolDef[] {
  const host: DocHost = {
    doc: () => tx.doc(),
    async apply(op, change) {
      const r = await tx.apply(op, change);
      return r.ok ? { ok: true } : { ok: false, error: r.failures?.length ? `The rebuild failed: ${failureText(r.failures)}` : r.error };
    },
    regenTab: (tab, configuration) => tx.regenTab(tab, configuration ?? null),
    ...(tx.genServer() ? { relationOptions: () => loadRelationOptions(tx.doc(), tx.genServer!()!.docId) } : {}),
    orderKeyBetween: (a, b) => tx.orderKeyBetween(a, b),
    newId: (prefix) => `${prefix}${tx.newId()}`,
    evaluate: tx.evaluate,
    assembly: {
      solve: (asm) => local.assemblySolve<AssemblySolve>(asm),
      // The app's kernel drives a mate's primary freedom; other freedoms are the MCP server's.
      animate: (asm, mate, value, dof) => {
        if (dof && dof !== "rz" && dof !== "tz") throw new Error(`driving ${dof} needs the MCP server`);
        return local.assemblyAnimate<AssemblySolve>(asm, mate, value);
      },
      drive: (asm, drives) => local.assemblyDrive<AssemblySolve>(asm, drives),
    },
    // Cam kinematics run in the interference worker, loaded on first use.
    cams: (asm, request) => import("../../kernel/interference").then((m) => m.camKinematics(asm, request)),
    bom: { generate: (input, options) => local.bomGenerate<Bom>(input, options) },
    // Linked sub-assemblies: the other document at its version, as the Assembly tab reads it (crossDoc.ts).
    linkedDoc: (document, version) => linkedDocument(document, version).then((d) => d as never, () => null),
    // Parts linked from other documents (insert_instance with document): rebuilt by that document, as the Assembly tab does.
    linkedRegen: async (document, version, tab, configuration) => {
      const r = await loadLinked({ document, version, tab, configuration });
      return r.linkProblem ? null : regenView(r);
    },
    readOnlyReason: () => tx.readOnlyReason(),
    allowDestructive: () => tx.allowDestructive(),
    // CAM (R6-A): gc-cam in the Manufacture tab's worker; meshes of OpenSCAD tabs from the geometry worker.
    cam: camKernel,
    ...(tx.genServer() ? { camSections: (req) => exactSections(tx.genServer()!.docId, tx.genServer()!.branch, req) } : {}),
    // R7-F: the server's kernel, with this request's staged changes as a preview.
    analyze: tx.kernelReason() ? undefined : tx.analyze,
    pmiRequest: tx.kernelReason() ? undefined : tx.pmiRequest,
    // Structural analysis (ai-core fea.ts): the set-up is staged like any change; solving is the server's.
    feaRequest: tx.kernelReason() ? undefined : tx.feaRequest,
    // "Analyse this part" means the Component the request is in, not the document's first.
    currentTab: () => tx.tabId(),
    // R7-I
    dfm: tx.kernelReason() ? undefined : tx.dfm,
    // Drawings: the server draws the sheet, the Drawing tab's WASM lays it out.
    drawing: drawingKernel,
    drawingViews: tx.kernelReason()
      ? undefined
      : async (drawing, sheet, sources) => {
          await drawingKernelReady();
          return (await tx.drawingViews(drawing, sheet, sources)) as unknown as DrawingViewsResult;
        },
    // R8-A: the tables live in the drawing module, loaded on first use.
    standards: () => import("../../drawing/kernel").then(async (k) => standardsKernel(await k.loadDrawingKernel())),
    scadMesh: async (tab) => {
      const t = tx.doc().tabs[tab];
      return t?.kind.type === "scad" ? scadMesh(t.kind.source) : null;
    },
    // Physics Simulation: spawns a short-lived MuJoCo 4.1 WASM worker on demand and terminates it in finally.
    simRunner: {
      async run(input) {
        const { createBrowserSimRunner } = await import("../../tabs/sim/simClient");
        return createBrowserSimRunner().run(input);
      },
    },
  };
  return createDocEngine(host).tools().filter((t) => DOC_TOOLS_HERE.has(t.name));
}

/** The standard parts library (list_standard_parts, insert_standard_part), staged and verified with the rest of the request. */
export function libraryToolsFor(tx: AgentTransaction): ToolDef[] {
  return libraryTools({
    doc: tx.doc,
    currentTab: tx.tabId,
    newId: (prefix) => `${prefix}${tx.newId()}`,
    between: tx.orderKeyBetween,
    readOnlyReason: tx.readOnlyReason,
    kernelReason: tx.kernelReason,
    async apply(op, label) {
      const out = await tx.apply(op, { kind: "other", label });
      if (out.ok) return { ok: true, extra: out.warnings.length ? { warnings: out.warnings } : {} };
      return { ok: false, error: out.failures?.length ? `The change was not kept because the rebuild failed: ${failureText(out.failures)}.` : out.error };
    },
  });
}

/** Off-the-shelf (COTS) sourcing, datasheets & 3D STEP import (search_cots_parts, get_cots_datasheet, import_cots_part). */
export function cotsToolsFor(tx: AgentTransaction): ToolDef[] {
  const hasServer = !tx.kernelReason();
  return cotsTools({
    doc: tx.doc,
    currentTab: tx.tabId,
    newId: (prefix) => `${prefix}${tx.newId()}`,
    between: tx.orderKeyBetween,
    readOnlyReason: tx.readOnlyReason,
    kernelReason: tx.kernelReason,
    ...(hasServer
      ? {
          searchExternal: (params) => {
            const qs = new URLSearchParams();
            if (params.q) qs.set("q", params.q);
            if (params.category) qs.set("category", params.category);
            if (params.family) qs.set("family", params.family);
            if (params.page) qs.set("page", String(params.page));
            if (params.page_size) qs.set("page_size", String(params.page_size));
            return api<ExternalCotsSearchResponse>("GET", `/cots/search?${qs.toString()}`);
          },
          getExternalPart: (partId) => api<ExternalCotsItem>("GET", `/cots/parts/${encodeURIComponent(partId)}`),
          inspectVendorUrl: (url) => api<VendorInspectResponse>("POST", "/cots/inspect-url", { url }),
          searchVendors: (params) => {
            const qs = new URLSearchParams({ q: params.q });
            if (params.vendors?.length) qs.set("vendors", params.vendors.join(","));
            if (params.limit) qs.set("limit", String(params.limit));
            if (params.in_stock_only) qs.set("in_stock_only", "true");
            return api<VendorSearchResponse>("GET", `/cots/vendors/search?${qs.toString()}`);
          },
          fetchCots: (req) => api<CotsFetchResponse>("POST", `/documents/${encodeURIComponent(tx.doc().id)}/cots/fetch`, req),
          searchSimReady: (params) => {
            const qs = new URLSearchParams();
            if (params.q) qs.set("q", params.q);
            if (params.oem) qs.set("oem", params.oem);
            if (params.category) qs.set("category", params.category);
            if (params.page) qs.set("page", String(params.page));
            if (params.page_size) qs.set("page_size", String(params.page_size));
            return api<SimReadySearchResponse>("GET", `/cots/simready/search?${qs.toString()}`);
          },
          fetchSimReady: (req) => api<SimReadyFetchResponse>("POST", `/documents/${encodeURIComponent(tx.doc().id)}/simready/fetch`, req),
        }
      : {}),
    async apply(op, label) {
      const out = await tx.apply(op, { kind: "other", label });
      if (out.ok) return { ok: true, extra: out.warnings.length ? { warnings: out.warnings } : {} };
      return { ok: false, error: out.failures?.length ? `The change was not kept because the rebuild failed: ${failureText(out.failures)}.` : out.error };
    },
  });
}

/** Compact summary of the Component now in focus (variables, features, bodies). */
export function componentFocusSummary(tx: AgentTransaction, id: string) {
  const tab = tx.doc().tabs[id];
  const ps = tab?.kind.type === "part_studio" ? tab.kind : null;
  const features = ps ? orderedFeatures(ps).slice(0, 60).map((f) => ({ id: f.id, name: f.name, kind: f.kind, ...(f.suppressed ? { suppressed: true } : {}) })) : [];
  const bodies = (tx.regen()?.bodies ?? []).slice(0, 40).map((b) => ({ id: b.id, name: b.name, ...(b.bbox ? { bbox_mm: b.bbox } : {}) }));
  return {
    id,
    name: tab?.name ?? id,
    variables: ps?.variables ?? {},
    features,
    bodies,
  };
}

const DEFAULT_WORK_IN_COMPONENT_DESC =
  "Switch modelling focus to another Component in this document (component) or create a new one (create). After calling it, all Component tools (create_sketch, edit_sketch, add_feature, add_extrude, add_hole, set_variable, list_features, find_faces, measure, …) operate on that Component — no need to ask the user to click tabs. Changes across Components and Assemblies save together as one undo step.";

/** Shared tool to create or switch modelling focus to a Component inside the current transaction. */
export function workInComponentTool(
  tx: AgentTransaction,
  createTab: ToolDef | undefined,
  opts: { unverifiedNote?: boolean; description?: string; runHost?: { readOnlyReason(): string | null; allowDestructive(): boolean } } = {},
): ToolDef {
  const host = opts.runHost ?? tx;
  const components = () => Object.values(tx.doc().tabs).filter((t) => t.kind.type === "part_studio");
  return {
    name: "work_in_component",
    description: opts.description ?? DEFAULT_WORK_IN_COMPONENT_DESC,
    parameters: {
      type: "object",
      properties: {
        create: { type: "string", minLength: 1, maxLength: 80, description: "Name of a new Component to make, e.g. \"Plate\"" },
        component: { type: "string", minLength: 1, description: "An existing Component: its id or name" },
      },
      additionalProperties: false,
    },
    mutates: true,
    async run(args) {
      const create = typeof args.create === "string" ? args.create.trim() : "";
      const want = typeof args.component === "string" ? args.component.trim() : "";
      if (!!create === !!want) return { ok: false, error: "Give either create (a new Component's name) or component (an existing one's id or name)." };
      let id: string;
      if (create) {
        if (!createTab) return { ok: false, error: "Components cannot be made here." };
        const made = await runTool(host, createTab, { type: "part_studio", name: create });
        if (!made.ok) return made;
        id = String((made.tab as { id?: string } | undefined)?.id ?? "");
        if (!id) return { ok: false, error: "The Component was not made." };
      } else {
        const key = want.toLowerCase();
        const hit = components().find((t) => t.id === want) ?? components().find((t) => t.name.toLowerCase() === key);
        if (!hit) {
          const other = Object.values(tx.doc().tabs).find((t) => t.id === want || t.name.toLowerCase() === key);
          if (other) {
            return {
              ok: false,
              error: `"${other.name}" is a ${other.kind.type} tab, not a Component. Edit it directly using its tools with tab: ${JSON.stringify(other.name)} (no focus switch needed).`,
            };
          }
          return { ok: false, error: `There is no Component ${JSON.stringify(want)}. Components: ${components().map((t) => t.name).join(", ") || "none"}; or create a new one.` };
        }
        id = hit.id;
      }
      await tx.focusOn(id);
      const summaryObj = componentFocusSummary(tx, id);
      const n = summaryObj.features.length;
      return {
        ok: true,
        summary: `${create ? "Made" : "Working in"} Component ${summaryObj.name}${create ? "" : ` (${n} feature${n === 1 ? "" : "s"})`}.`,
        component: summaryObj,
        ...(opts.unverifiedNote ? { note: "Changes are not rebuilt here, so they cannot be checked or measured: tell the user to check the part in its Component." } : {}),
      };
    },
  };
}

export interface Toolset {
  tools: ToolDef[];
  /** For the request body. */
  functions: ReturnType<typeof asFunctionTool>[];
  run(name: string, args: unknown): Promise<ToolResult>;
  isMutating(name: string): boolean;
}

// R7-G: the engine reads the document's images (canvas, decal: view_canvas, trace_canvas), and the chat's attachments have tools.
function withImages(tx: AgentTransaction): AgentTransaction {
  const docId = () => tx.doc().id;
  const extra: Record<string, unknown> = {
    imageInfo: (hash: string) => imageInfo(docId(), hash),
    renderImage: (hash: string, req: Parameters<typeof renderImage>[2]) => renderImage(docId(), hash, req),
    // get_dependencies' document scope: other documents' versions and who uses this one, from the server.
    ...(tx.genServer() ? { relationOptions: () => loadRelationOptions(tx.doc(), tx.genServer!()!.docId) } : {}),
  };
  return new Proxy(tx, {
    get(t, k, r) {
      if (typeof k === "string" && k in extra && !tx.kernelReason()) return extra[k];
      const v = Reflect.get(t, k, r);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

function customUserToolsFor(tx: AgentTransaction, runEngineTool: (name: string, args: Record<string, unknown>) => Promise<ToolResult>): ToolDef[] {
  const saveTool = async (def: CustomToolDef, alsoLocal: boolean): Promise<ToolResult> => {
    const check = validateCustomToolDef(def);
    if (!check.ok) {
      return { ok: false, error: check.issues.map((i) => `${i.path}: ${i.message}`).join("; "), issues: check.issues };
    }
    const r = await tx.apply(
      {
        op: "set_entry",
        tab: tx.tabId(),
        collection: CUSTOM_TOOLS_COLLECTION,
        id: def.id,
        value: def,
      },
      { kind: "other", label: `Save custom tool ${def.name}` },
    );
    if (!r.ok) return { ok: false, error: r.error ?? "Failed to save custom tool" };
    if (alsoLocal) saveLocalCustomTool(def);
    return { ok: true, id: def.id, name: def.name, mode: def.mode, pinned: !!def.pinned, saved_locally: alsoLocal };
  };
  return [
    {
      name: "list_custom_tools",
      description: "List all user-created, AI-created, and built-in starter Custom Tools (macro pipelines, GraphiScript features, and face/edge/body selection tools).",
      parameters: {
        type: "object",
        properties: {
          category: { type: "string", description: "Optional category filter (e.g. Custom, 3D Print, Pattern, Surface)" },
          selection_kind: { type: "string", enum: ["face", "edge", "body", "plane"], description: "Filter tools accepting this live selection kind" },
        },
        additionalProperties: false,
      },
      async run(args) {
        const list = listCustomTools({
          doc: tx.doc(),
          localTools: readLocalCustomTools(),
          category: typeof args.category === "string" ? args.category : undefined,
          selectionKind: typeof args.selection_kind === "string" ? (args.selection_kind as "face" | "edge" | "body" | "plane") : undefined,
        });
        return { ok: true, count: list.length, tools: list };
      },
    },
    {
      name: "create_custom_tool",
      description: "Create, validate, and save a reusable selection-aware Custom Tool (mode: pipeline | graphiscript | ai_prompt) that the user can run from their Custom Tools panel or pin to their toolbar. Supports live CAD selections (selection_face, selection_edge, selection_body, selection_plane), numeric/length/enum inputs, {{param}} & {{expr: ...}} templates, and GraphiScript code.",
      mutates: true,
      parameters: {
        type: "object",
        properties: {
          tool: { type: "object", description: "CustomToolDef object: { id, name, description, icon, category, mode: 'pipeline'|'graphiscript'|'ai_prompt', inputs: [...], steps?, script?, prompt_template?, pinned?: true }" },
          save_to_browser: { type: "boolean", description: "Also save to the user's browser toolbar library so it appears in every document (default true)" },
        },
        required: ["tool"],
        additionalProperties: false,
      },
      async run(args) {
        const raw = args.tool as CustomToolDef;
        const def: CustomToolDef = { ...raw, created_by: raw.created_by ?? "ai", pinned: raw.pinned ?? true };
        return saveTool(def, args.save_to_browser !== false);
      },
    },
    {
      name: "edit_custom_tool",
      description: "Update an existing Custom Tool definition (inputs, steps, script, icon, pinned status).",
      mutates: true,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, description: "Existing custom tool id" },
          patch: { type: "object", description: "Fields to update on the CustomToolDef" },
          save_to_browser: { type: "boolean", description: "Also update browser local copy (default true)" },
        },
        required: ["id", "patch"],
        additionalProperties: false,
      },
      async run(args) {
        const id = String(args.id);
        const existing = getCustomTool(id, { doc: tx.doc(), localTools: readLocalCustomTools() });
        if (!existing) return { ok: false, error: `Custom tool "${id}" not found.` };
        const merged: CustomToolDef = { ...existing, ...(args.patch as Partial<CustomToolDef>), id };
        return saveTool(merged, args.save_to_browser !== false);
      },
    },
    {
      name: "delete_custom_tool",
      description: "Delete a saved Custom Tool by id.",
      mutates: true,
      destructive: true,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1 },
          confirmed: { type: "boolean" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      async run(args) {
        const id = String(args.id);
        const r = await tx.apply(
          { op: "set_entry", tab: tx.tabId(), collection: CUSTOM_TOOLS_COLLECTION, id, value: null },
          { kind: "other", label: `Delete custom tool ${id}` },
        );
        deleteLocalCustomTool(id);
        if (!r.ok) return { ok: false, error: r.error ?? "Failed to delete custom tool" };
        return { ok: true, deleted: id };
      },
    },
    {
      name: "run_custom_tool",
      description: "Resolve and execute a Custom Tool with supplied inputs and optional viewport selection refs (faces/edges/bodies/planes). Use dry_run: true to inspect resolved steps first.",
      mutates: true,
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", minLength: 1, description: "Custom tool id" },
          inputs: { type: "object", description: "Input values keyed by input.key" },
          selection: { type: "object", description: "Optional live selection context: { faces?: string[], edges?: string[], bodies?: string[], planes?: string[] }" },
          dry_run: { type: "boolean", description: "Preview resolved steps without mutating" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      async run(args) {
        const id = String(args.id);
        const def = getCustomTool(id, { doc: tx.doc(), localTools: readLocalCustomTools() });
        if (!def) return { ok: false, error: `Custom tool "${id}" not found.` };
        const plan = resolveCustomToolPlan(
          def,
          (args.inputs as Record<string, unknown> | undefined) ?? {},
          args.selection as SelectionContext | undefined,
        );
        if (!plan.ok) return { ok: false, error: plan.errors.join("; "), errors: plan.errors };
        if (args.dry_run || plan.aiPrompt) {
          return { ok: true, dry_run: !!args.dry_run, id, resolved_inputs: plan.resolvedInputs, steps: plan.steps, ...(plan.aiPrompt ? { ai_prompt: plan.aiPrompt } : {}), warnings: plan.warnings };
        }
        const results: Array<{ tool: string; ok: boolean; error?: string }> = [];
        for (const step of plan.steps) {
          const res = await runEngineTool(step.tool, step.args);
          results.push({ tool: step.tool, ok: res.ok, ...(res.ok ? {} : { error: String(res.error ?? "step failed") }) });
          if (!res.ok) return { ok: false, error: `Step ${step.tool} failed: ${res.error}`, results };
        }
        return { ok: true, id, executed_steps: results.length, results, warnings: plan.warnings };
      },
    },
  ];
}

export function buildToolset(tx: AgentTransaction, attachments: readonly ChatAttachment[] = []): Toolset {
  const engine = createEngine(withImages(tx));
  const core = engine.tools();
  const taken = new Set(core.map((t) => t.name));
  const docs = docTools(tx).filter((t) => !taken.has(t.name));
  // The manufacturing hand-off (cut list, nesting, frame cut list, print check, instructions), with a server.
  // cut_list here is the weldment one (weld.ts); the flat-parts list goes by flat_cut_list.
  const handOff = tx.kernelReason()
    ? []
    : manufactureTools(manufactureHostFor(tx))
        .map((t) => (t.name === "cut_list" ? { ...t, name: "flat_cut_list" } : t))
        .filter((t) => !taken.has(t.name) && !docs.some((d) => d.name === t.name));
  // Generative design + parametric inverse Pareto studies, with a server (genHost.ts).
  const gs = tx.genServer();
  // Shape studies (create_shape_study …) are MCP tools only: the lazy
  // bundle has no room for their schemas here (measured: 2,277 B gzipped).
  const gen = gs
    ? [...genTools(genHostFor(tx, gs)), ...parametricTools(parametricHostFor(tx, gs))].filter((t) => !taken.has(t.name))
    : [];
  const legacy = legacyTools(tx, taken);
  // They read this Component's faces and edges, so "face:<feature name>.end" works in them as in the engine's tools.
  const takesRefs = new Set(legacy.map((t) => t.name));
  const extra = [
    ...docs,
    ...handOff,
    ...gen,
    ...legacy,
    ...commandTools(() => documentAway(tx.doc().id)),
    workInComponentTool(tx, docs.find((t) => t.name === "create_tab")),
    openTabTool({
      doc: () => tx.doc(),
      currentTabId: () => tx.tabId(),
      onCommit: (fn) => tx.onCommit(fn),
      onSelect: async (hit: Tab) => {
        if (hit.kind.type === "part_studio") {
          await tx.focusOn(hit.id);
          return {
            focused: true,
            component: componentFocusSummary(tx, hit.id),
            summary: `Switched modelling focus to Component ${hit.name} (and opening its tab when finished). Component tools now target ${hit.name}.`,
          };
        }
        return {
          note: `Opening ${hit.name} when finished. You can already edit it in this reply using its tools with tab: ${JSON.stringify(hit.name)}.`,
        };
      },
    }),
    ...imageTools(tx),
    ...meshViewTools(tx),
    ...showcaseSceneTools(tx),
    ...libraryToolsFor(tx),
    ...cotsToolsFor(tx),
    ...attachmentTools(tx, attachments),
    ...accountTools(tx),
    ...customUserToolsFor(tx, (name, args) => engine.run(name, args)),
    readCanvasTool({ doc: () => tx.doc() }),
  ];
  const all = [...core, ...extra];
  const byName = new Map(all.map((t) => [t.name, t] as const));
  return {
    tools: all,
    functions: all.map(asFunctionTool),
    isMutating: (name) => !!byName.get(name)?.mutates,
    async run(name, args) {
      const tool = byName.get(name);
      const mutates = !!tool?.mutates;
      const beforeBodies = mutates ? tx.regen()?.bodies ?? null : null;
      const out = !tool || taken.has(name)
        ? await engine.run(name, args)
        : await runTool(tx, tool, takesRefs.has(name) ? withNamedRefs(tx, args) : args);
      const afterBodies = mutates && out.ok && beforeBodies ? tx.regen()?.bodies ?? null : null;
      let argsObj: Record<string, unknown> = {};
      if (typeof args === "string") {
        try {
          const parsed = JSON.parse(args);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) argsObj = parsed as Record<string, unknown>;
        } catch {
          /* invalid JSON already reported by runTool */
        }
      } else if (args && typeof args === "object" && !Array.isArray(args)) {
        argsObj = args as Record<string, unknown>;
      }
      const delta = beforeBodies && afterBodies && !("delta" in out)
        ? computeGeometryDelta(name, argsObj, beforeBodies, afterBodies)
        : null;
      const kernel_feedback = !("kernel_feedback" in out) ? classifyKernelFeedback(name, out) : null;
      if (!delta && !kernel_feedback) return out;
      return {
        ...out,
        ...(delta ? { delta } : {}),
        ...(kernel_feedback ? { kernel_feedback } : {}),
      };
    },
  };
}
