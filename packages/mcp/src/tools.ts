/**
 * The MCP tool set. The Component tools are ai-core's engine (the same
 * schemas, validation and verification the in-app assistant uses), each
 * given `document_id`, `branch` and `tab` arguments; around them are the
 * document-level tools: projects, documents, regenerate, export, OpenSCAD
 * source, branches, versions and the raw op escape hatch.
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import {
  attached,
  describeAnalysis,
  importableParts,
  planImport,
  catalogSummary,
  createEngine,
  judge,
  meshReport,
  orderedFeatures,
  partStudio,
  runTool,
  statusMessage,
  summarizeBodies,
  withPartNames,
  type EngineHost,
  type JsonSchema,
  type MeshQuality,
  type Op,
  type ToolDef,
  type ToolResult,
} from "@graphicad/ai-core";
import { withAliases } from "./aliases";
import { docEngineTools, vcTools } from "./docTools";
import { classifyKernelFeedback, computeGeometryDelta } from "./feedback";
import { linkTools } from "./linkTools";
import { RemoteHost, toRegenView } from "./host";
import { sketchFileTools } from "./sketchFileTools";
import { genMcpTools } from "./genTools";
import { MESH_QUALITY_ARG } from "./meshArgs";
import { driveMcpTools } from "./driveTools";
import { libraryMcpTools } from "./libraryTools";
import { massMcpTools } from "./massTools";
import { manufactureMcpTools } from "./manufactureTools";
import { electronicsMcpTools } from "./electronicsTools";
import { mediaMcpTools } from "./mediaTools";
import { urlMcpTools } from "./urlTools";
import { viewMcpTools } from "./viewTools";
import { feaViewMcpTools } from "./feaViewTools";
import { motionMcpTools } from "./motionTools";
import { multiphysicsMcpTools } from "./multiphysicsTools";
import { printMcpTools } from "./printTools";
import { interopMcpTools } from "./interopTools";
import { verificationMcpTools } from "./verificationTools";
import { configuratorMcpTools, type ConfiguratorHost } from "./configuratorTools";
import { customToolsMcp } from "./customToolsMcp";
import { assemblyAdaptiveMcpTools, type AdaptiveAssemblyHost } from "./assemblyAdaptiveTools";
import { transactionMcpTools } from "./transactionTools";
import { kernel } from "./kernel";
import { localFilesEnabled, localPath, readMemoryFile } from "./localFiles";
import type { ImportAnalysisResponse, Rest } from "./rest";

/** Reads a local CAD file for upload: absolute or relative to the working directory. */
function readCadFile(path: string): { name: string; bytes: Uint8Array } {
  const mem = readMemoryFile(path);
  if (mem) return mem;
  const p = localPath(path);
  if (!/\.(step|stp|p21|iges|igs|stl)$/i.test(p)) throw new Error(`${basename(p)} is not a STEP (.step, .stp), IGES (.iges, .igs) or STL (.stl) file`);
  const st = statSync(p);
  if (!st.isFile()) throw new Error(`${p} is not a file`);
  return { name: basename(p), bytes: new Uint8Array(readFileSync(p)) };
}

/** The analysis, trimmed for a model to read. */
function analysisView(a: ImportAnalysisResponse) {
  const parts = importableParts(a);
  return {
    summary: describeAnalysis(a),
    format: a.format,
    unit_in_file: a.unit,
    parts: parts.map((k) => {
      const p = a.products[k];
      const size = p.bbox ? p.bbox[1].map((v, i) => Math.round((v - p.bbox![0][i]) * 10) / 10) : null;
      return { id: p.id, name: p.display_name, solids: p.solids, instances: p.instances, size_mm: size, volume_mm3: p.volume != null ? Math.round(p.volume) : null };
    }),
    assemblies: a.products.filter((p) => p.kind === "assembly").map((p) => ({ id: p.id, name: p.display_name })),
    warnings: a.warnings,
    analyze_ms: a.analyze_ms,
  };
}

const DOC_ARGS: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
  branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
  tab: { type: "string", minLength: 1, description: "Component tab id or name; default the first Component" },
};

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

/** A stand-in host with no document, so the engine can describe its tools. */
function catalogOnlyHost(): EngineHost {
  const doc = { id: "catalog", name: "catalog", tabs: { t: { id: "t", name: "Component", order: "V", kind: { type: "part_studio" as const, variables: {}, features: {} } } } };
  return {
    doc: () => doc,
    tabId: () => "t",
    catalog: () => kernel.catalog(),
    regen: () => null,
    apply: async () => ({ ok: false, error: "Pass document_id." }),
    solve: kernel.solve,
    regions: kernel.regions,
    evaluate: kernel.evaluate,
    orderKeyBetween: kernel.orderKeyBetween,
    newId: () => "x",
  };
}

const NO_DOCUMENT = new Set(["get_feature_catalog"]);
// R7-E: spring design numbers need no document.
NO_DOCUMENT.add("spring_properties");
// feat/sketch-depth: the sketch vocabulary help is the same for every document.
NO_DOCUMENT.add("sketch_vocabulary");

/** Engine tools that need the server: wrapped with document arguments. */
function engineTools(rest: Rest): ToolDef[] {
  const template = createEngine(catalogOnlyHost());
  return template.tools().map((t): ToolDef => {
    if (NO_DOCUMENT.has(t.name)) return t;
    const params = t.parameters;
    return {
      ...t,
      description: `${t.description} Saved straight to the document: each change is rebuilt and checked first, and a change that breaks a feature is not saved.`,
      parameters: { ...params, properties: { ...DOC_ARGS, ...(params.properties ?? {}) }, required: ["document_id", ...(params.required ?? [])] },
      async run(args) {
        const { document_id, branch, tab, ...rest_ } = args as Record<string, unknown> & { document_id: string; branch?: string; tab?: string };
        const host = await RemoteHost.open(rest, document_id, branch, tab);
        const beforeRegen = t.mutates ? host.regen() : null;
        const engine = createEngine(host);
        // The engine validates again against its own schema (without the document arguments).
        const out = await engine.run(t.name, rest_);
        const afterRegen = t.mutates ? host.regen() : null;
        const delta = t.mutates && out.ok && beforeRegen && afterRegen ? computeGeometryDelta(t.name, rest_, beforeRegen.bodies, afterRegen.bodies) : null;
        const kernel_feedback = classifyKernelFeedback(t.name, out);
        return {
          ...out,
          ...(delta ? { delta } : {}),
          ...(kernel_feedback ? { kernel_feedback } : {}),
          document: { id: document_id, branch: host.target.branch, tab: host.target.tab },
        };
      },
    };
  });
}

function partSummary(regen: ReturnType<typeof toRegenView>, doc: Parameters<typeof partStudio>[0], tab: string): Record<string, unknown> {
  const ps = partStudio(doc, tab);
  if (!regen) return { verified: false, note: "This server has no geometry kernel configured." };
  const errors = Object.entries(regen.features)
    .filter(([id, s]) => s.status === "error" && ps?.features[id] && !ps.features[id].suppressed)
    .map(([id, s]) => ({ id, name: ps?.features[id]?.name, message: statusMessage(ps?.features[id]?.name ?? id, s) }));
  return { errors, parts: summarizeBodies(withPartNames(regen.bodies, ps)) };
}

function documentTools(rest: Rest): ToolDef[] {
  return [
    {
      name: "list_projects",
      description: "Projects you can see: id, name, document count.",
      parameters: obj({}),
      async run() {
        return { ok: true, projects: await rest.projects() };
      },
    },
    {
      name: "list_documents",
      description: "Documents you can open, newest first; query matches name and description.",
      parameters: obj({ query: { type: "string", description: "Words to match" }, project_id: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 200 } }),
      async run(args) {
        const docs = await rest.documents({ q: args.query as string | undefined, project_id: args.project_id as string | undefined, limit: (args.limit as number | undefined) ?? 50 });
        return { ok: true, documents: docs.map((d) => ({ id: d.id, name: d.name, project: d.project_name, project_id: d.project_id, role: d.role, updated_at: d.updated_at })) };
      },
    },
    {
      name: "create_document",
      description: "Create a document: template part_studio (the default) makes an empty Component, scad an OpenSCAD file, default both. Without project_id it goes in your first project (one named \"AI designs\" is created if you have none). The result's document.tabs lists the tabs it made: with part_studio, model in that Component tab (pass its id as tab); create_tab is only for more tabs.",
      parameters: obj({
        name: { type: "string", minLength: 1, description: "Document name" },
        project_id: { type: "string", description: "Project id from list_projects" },
        template: { type: "string", enum: ["part_studio", "scad", "default", "blank"], description: "Default part_studio" },
        description: { type: "string" },
      }, ["name"]),
      mutates: true,
      async run(args) {
        let project = args.project_id as string | undefined;
        if (!project) {
          const projects = await rest.projects();
          project = projects[0]?.id;
          if (!project) {
            const me = await rest.me();
            if (!me.orgs.length) return { ok: false, error: "You belong to no organization, so there is nowhere to create a document." };
            project = (await rest.createProject(me.orgs[0].id, "AI designs")).id;
          }
        }
        const d = await rest.createDocument(project, String(args.name), (args.template as string | undefined) ?? "part_studio", args.description as string | undefined);
        const head = await rest.head(d.id, d.default_branch ?? "main");
        return { ok: true, document: { id: d.id, name: d.name, branch: d.default_branch ?? "main", tabs: Object.values(head.doc.tabs).map((t) => ({ id: t.id, name: t.name, type: t.kind.type })) } };
      },
    },
    {
      name: "get_document",
      description: "A document's tabs, branches, and for each Component its feature tree with rebuild status, variables, configurations and parts.",
      parameters: obj({ document_id: DOC_ARGS.document_id, branch: DOC_ARGS.branch }, ["document_id"]),
      async run(args) {
        const info = await rest.document(String(args.document_id));
        const branch = (args.branch as string | undefined) ?? info.default_branch ?? "main";
        const head = await rest.head(info.id, branch);
        const sorted = Object.values(head.doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1));
        const psTabs = sorted.filter((t) => t.kind.type === "part_studio");
        const batchRaw = psTabs.length > 1
          ? await rest.regenerateBatch(info.id, branch, psTabs.map((t) => ({ tab_id: t.id, mesh_quality: "draft" })))
          : psTabs.length === 1
            ? [await rest.regenerate(info.id, branch, psTabs[0].id)]
            : [];
        const regenByTab = new Map<string, ReturnType<typeof toRegenView>>();
        for (let i = 0; i < psTabs.length; i++) {
          const raw = batchRaw[i];
          if (raw) regenByTab.set(psTabs[i].id, toRegenView(raw));
        }
        const tabs = [];
        for (const t of sorted) {
          if (t.kind.type !== "part_studio") {
            tabs.push({ id: t.id, name: t.name, type: t.kind.type, ...(t.kind.type === "scad" ? { source_lines: t.kind.source.split("\n").length } : {}) });
            continue;
          }
          const regen = regenByTab.get(t.id) ?? toRegenView({});
          const ps = partStudio(head.doc, t.id)!;
          tabs.push({
            id: t.id,
            name: t.name,
            type: t.kind.type,
            features: orderedFeatures(ps).map((f) => ({ id: f.id, name: f.name, kind: f.kind, status: f.suppressed ? "suppressed" : regen?.features[f.id]?.status ?? "unknown", ...(statusMessage(f.name, regen?.features[f.id]) ? { message: statusMessage(f.name, regen?.features[f.id]) } : {}) })),
            variables: ps.variables,
            configurations: ps.configurations ?? {},
            ...partSummary(regen, head.doc, t.id),
          });
        }
        return { ok: true, id: info.id, name: info.name, role: info.role, branch, seq: head.seq, branches: info.branches.map((b) => b.name), tabs };
      },
    },
    {
      name: "regenerate",
      description: "Rebuild a Component: feature status (errors with the kernel's message), parts with volume and bounding box, and what the display mesh is (mesh: quality, triangles, sliver % and p95 aspect over curved faces, per part). mesh_quality draft|standard|fine sets how finely parts are meshed for display: fine halves the chord error and grades every curved face to well-shaped triangles, for close-ups.",
      parameters: obj({ ...DOC_ARGS, configuration: { type: "string", description: "Configuration name" }, mesh_quality: MESH_QUALITY_ARG }, ["document_id"]),
      async run(args) {
        const mq = args.mesh_quality as MeshQuality | undefined;
        const host = await RemoteHost.open(rest, String(args.document_id), args.branch as string | undefined, args.tab as string | undefined, mq);
        const { document, branch, tab } = host.target;
        const raw = args.configuration ? await rest.regenerate(document, branch, tab, { configuration: String(args.configuration), ...(mq ? { mesh_quality: mq } : {}) }) : null;
        const regen = raw ? toRegenView(raw) : host.regen();
        const timings = raw ? raw.timings : host.timings();
        const ps = partStudio(host.doc(), tab)!;
        const mesh = regen ? meshReport(regen.bodies) : null;
        return {
          ok: true,
          document: host.target,
          features: orderedFeatures(ps).map((f) => ({ id: f.id, name: f.name, kind: f.kind, status: f.suppressed ? "suppressed" : regen?.features[f.id]?.status ?? "unknown", ...(statusMessage(f.name, regen?.features[f.id]) ? { message: statusMessage(f.name, regen?.features[f.id]) } : {}) })),
          ...partSummary(regen, host.doc(), tab),
          ...(mesh ? { mesh } : {}),
          // Where the server's time went (queued_ms: waiting for a geometry worker).
          ...(timings ? { timings } : {}),
        };
      },
    },
    {
      name: "export",
      description: "Export a Component's parts to a file: step (STEP AP214), stl, glb (glTF 2.0 binary with PBR materials), or dxf (sheet-metal flat pattern). Writes it to path on this machine, or, on the hosted endpoint, attaches it to the result (up to 20 MB). A STEP carries modeled threads as plain cylinders and cones (the pre-thread solid) unless thread_geometry is true; an STL keeps them.",
      parameters: obj({ ...DOC_ARGS, format: { type: "string", enum: ["step", "stl", "glb", "dxf"] }, path: { type: "string", minLength: 1, description: "File to write (absolute, or relative to the working directory); leave out on the hosted endpoint to get the file attached" }, thread_geometry: { type: "boolean", description: "STEP only: include the real geometry of modeled threads (default false)" } /* R8-B */ }, ["document_id", "format"]),
      async run(args) {
        const inline = !localFilesEnabled();
        if (!inline && typeof args.path !== "string") return { ok: false, error: "path: say where to write the file." };
        const path = inline ? "" : localPath(String(args.path));
        const host = await RemoteHost.open(rest, String(args.document_id), args.branch as string | undefined, args.tab as string | undefined);
        const { document, branch, tab } = host.target;
        const format = String(args.format);
        await rest.exportAudit(document, { format, tab_id: tab, branch }).catch(() => undefined);
        const file = await rest.exportFile(document, branch, tab, format, undefined, { thread_geometry: args.thread_geometry === true });
        const facts = { bytes: file.bytes.byteLength, format, server_filename: file.filename, ...(format === "step" ? { thread_geometry: args.thread_geometry === true } : {}) };
        if (inline) {
          const mime = format === "step" ? "model/step" : format === "stl" ? "model/stl" : format === "glb" ? "model/gltf-binary" : "image/vnd.dxf";
          const a = attached(file.filename || `part.${format}`, mime, file.bytes);
          return "error" in a ? { ok: false, error: a.error } : { ok: true, ...facts, ...a };
        }
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, file.bytes);
        return { ok: true, path, bytes: file.bytes.byteLength, format, server_filename: file.filename, ...(format === "step" ? { thread_geometry: args.thread_geometry === true } : {}) };
      },
    },
    {
      name: "set_scad_source",
      description: "Replace the OpenSCAD source of a scad tab.",
      parameters: obj({ document_id: DOC_ARGS.document_id, branch: DOC_ARGS.branch, tab: { type: "string", minLength: 1, description: "OpenSCAD tab id or name; default the first one" }, source: { type: "string", description: "The whole OpenSCAD program" } }, ["document_id", "source"]),
      mutates: true,
      async run(args) {
        const info = await rest.document(String(args.document_id));
        const branch = (args.branch as string | undefined) ?? info.default_branch ?? "main";
        const head = await rest.head(info.id, branch);
        const tabs = Object.values(head.doc.tabs);
        const want = args.tab as string | undefined;
        const t = want ? tabs.find((x) => x.id === want || x.name.toLowerCase() === want.toLowerCase()) : tabs.find((x) => x.kind.type === "scad");
        if (!t || t.kind.type !== "scad") return { ok: false, error: `No OpenSCAD tab${want ? ` ${JSON.stringify(want)}` : ""}; tabs: ${tabs.map((x) => `${x.name} (${x.kind.type})`).join(", ")}.` };
        const op: Op = { op: "set_scad_source", tab: t.id, source: String(args.source) };
        try {
          kernel.docApply(head.doc, op);
        } catch (e) {
          return { ok: false, error: `The change does not apply: ${e instanceof Error ? e.message : String(e)}` };
        }
        const applied = await rest.postOp(info.id, branch, op, `Agent: edited the OpenSCAD source of ${t.name}`);
        return { ok: true, summary: applied.summary, tab: { id: t.id, name: t.name } };
      },
    },
    {
      name: "create_branch",
      description: "Create a branch (from the default branch, or from a ref such as branch:<name> or version:<id>), to try changes without touching main.",
      parameters: obj({ document_id: DOC_ARGS.document_id, name: { type: "string", minLength: 1 }, from: { type: "string", description: "DocRef, default branch:main" } }, ["document_id", "name"]),
      mutates: true,
      async run(args) {
        const b = await rest.createBranch(String(args.document_id), String(args.name), args.from as string | undefined);
        return { ok: true, branch: b };
      },
    },
    {
      name: "create_version",
      description: "Save an immutable, named version of a branch (a milestone people can return to).",
      parameters: obj({ document_id: DOC_ARGS.document_id, name: { type: "string", minLength: 1 }, description: { type: "string" }, branch: DOC_ARGS.branch }, ["document_id", "name"]),
      mutates: true,
      async run(args) {
        const v = await rest.createVersion(String(args.document_id), String(args.name), args.description as string | undefined, args.branch as string | undefined);
        return { ok: true, version: v };
      },
    },
    {
      name: "analyze_file",
      description: "Upload a local STEP, IGES or STL file to a document (nothing in the document changes) and describe what is inside: its distinct parts with ids, sizes and instance counts, sub-assemblies, the file's unit and warnings. Use the part ids with import_file mode part.",
      parameters: obj({ document_id: DOC_ARGS.document_id, path: { type: "string", minLength: 1, description: "Local path of the .step, .stp, .iges, .igs or .stl file" }, heal: { type: "boolean", description: "Heal before counting (default true)" } }, ["document_id", "path"]),
      async run(args) {
        const f = readCadFile(String(args.path));
        const up = await rest.uploadBlob(String(args.document_id), f.name, f.bytes);
        const a = await rest.analyzeBlob(String(args.document_id), up.hash, args.heal !== false);
        return { ok: true, hash: up.hash, file: up.name, size_bytes: up.size, ...analysisView(a) };
      },
    },
    {
      name: "import_file",
      description: "Import a local STEP, IGES or STL file into a document, exactly as the app's import dialog does, as one undoable change. mode assembly (default for multi-part files): a Component per distinct part (or one for all with studios single) and an Assembly with every instance placed as in the file, sub-assemblies as folders, the first instance fixed. mode parts: every distinct part once in one Component. mode part: one part (product from analyze_file).",
      parameters: obj(
        {
          document_id: DOC_ARGS.document_id,
          branch: DOC_ARGS.branch,
          path: { type: "string", minLength: 1, description: "Local path of the .step, .stp, .iges, .igs or .stl file" },
          mode: { type: "string", enum: ["assembly", "parts", "part"], description: "What to make (default: assembly when the file places more than one instance, else part)" },
          studios: { type: "string", enum: ["per_part", "single"], description: "Assembly mode: a Component per part (default up to 24 parts) or one for all" },
          product: { type: "string", description: "Mode part: the product id (analyze_file parts[].id); default the first part" },
          unit: { type: "string", enum: ["auto", "mm", "cm", "in", "m"], description: "Unit of coordinates in an STL file (default mm; STEP and IGES carry their own unit)" },
          heal: { type: "boolean", description: "Heal on import (default true)" },
          colors: { type: "boolean", description: "Keep the file's colours (default true)" },
          y_up: { type: "boolean", description: "Assembly mode: the file's Y axis points up (Fusion, SolidWorks); the assembly is turned to stand on Z (default false)" },
        },
        ["document_id", "path"],
      ),
      mutates: true,
      async run(args) {
        const info = await rest.document(String(args.document_id));
        const branch = (args.branch as string | undefined) ?? info.default_branch ?? "main";
        const f = readCadFile(String(args.path));
        const t0 = Date.now();
        const up = await rest.uploadBlob(info.id, f.name, f.bytes);
        const heal = args.heal !== false;
        const a = await rest.analyzeBlob(info.id, up.hash, heal);
        const parts = importableParts(a);
        const mode = (args.mode as "assembly" | "parts" | "part" | undefined) ?? (a.summary.instances > 1 ? "assembly" : "part");
        const head = await rest.head(info.id, branch);
        const tabs = Object.values(head.doc.tabs).sort((x, y) => (x.order < y.order ? -1 : x.order > y.order ? 1 : x.id.localeCompare(y.id)));
        let n = 0;
        const stamp = Date.now().toString(36);
        let plan;
        try {
          plan = planImport({
            analysis: a,
            hash: up.hash,
            fileName: f.name,
            mode,
            studios: (args.studios as "per_part" | "single" | undefined) ?? (parts.length > 24 ? "single" : "per_part"),
            product: (args.product as string | undefined) ?? a.products[parts[0]]?.id,
            unit: args.unit as "auto" | "mm" | "cm" | "in" | "m" | undefined,
            heal,
            colors: args.colors !== false,
            yUp: args.y_up === true,
            documentId: info.id,
            tabs,
            newId: (prefix) => `${prefix}${stamp}${(++n).toString(36)}m`,
            between: kernel.orderKeyBetween,
          });
        } catch (e) {
          return { ok: false, error: `${e instanceof Error ? e.message : String(e)}. Nothing was saved.` };
        }
        try {
          kernel.docApply(head.doc, plan.op);
        } catch (e) {
          return { ok: false, error: `The import does not apply to the document: ${e instanceof Error ? e.message : String(e)}. Nothing was saved.` };
        }
        const applied = await rest.postOp(info.id, branch, plan.op, `Agent: imported ${f.name}`);
        // The first Component's rebuild proves the geometry came in.
        const first = toRegenView(await rest.regenerate(info.id, branch, plan.studios[0]));
        return {
          ok: true,
          seq: applied.seq,
          file: f.name,
          analysis: describeAnalysis(a),
          mode,
          part_studios: plan.studios,
          assembly: plan.assembly,
          instances: plan.instances,
          parts: plan.bodies,
          first_studio: first ? summarizeBodies(first.bodies) : undefined,
          seconds: Math.round((Date.now() - t0) / 100) / 10,
          undo: "One change: undo it in the app (Ctrl+Z) to remove the whole import.",
        };
      },
    },
    {
      name: "apply_ops",
      description: "Escape hatch: apply raw gc-core ops (the document model's add_feature, set_param, set_variable, create_tab, batch, …) as one batch. Component changes are rebuilt and checked first; nothing is saved if a feature breaks. Prefer the typed tools.",
      parameters: obj({ document_id: DOC_ARGS.document_id, branch: DOC_ARGS.branch, ops: { type: "array", items: { type: "object" }, minItems: 1, description: "Ops, applied in order" } }, ["document_id", "ops"]),
      mutates: true,
      async run(args) {
        const info = await rest.document(String(args.document_id));
        const branch = (args.branch as string | undefined) ?? info.default_branch ?? "main";
        const head = await rest.head(info.id, branch);
        const ops = args.ops as Op[];
        const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
        let next = head.doc;
        try {
          next = kernel.docApply(head.doc, op);
        } catch (e) {
          return { ok: false, error: `The ops do not apply to the document: ${e instanceof Error ? e.message : String(e)}. Nothing was saved.` };
        }
        // Verify every Component the ops touch.
        const touched = new Set<string>();
        const walk = (o: Op) => (o.op === "batch" ? o.ops.forEach(walk) : "tab" in o && typeof o.tab === "string" ? touched.add(o.tab) : undefined);
        walk(op);
        const results: Record<string, unknown> = {};
        for (const tab of touched) {
          if (partStudio(next, tab) == null) continue;
          const isNew = partStudio(head.doc, tab) == null;
          const before = isNew ? null : toRegenView(await rest.regenerate(info.id, branch, tab));
          if (isNew) continue;
          const after = toRegenView(await rest.regenerate(info.id, branch, tab, { preview: [op] }));
          if (!before || !after) continue;
          const v = judge(before.features, after.features, next, tab);
          if (v.failures.length) return { ok: false, error: `Nothing was saved: the rebuild failed: ${v.failures.map((f) => `${f.name}: ${f.message}`).join("; ")}`, failures: v.failures };
          results[tab] = partSummary(after, next, tab);
        }
        const applied = await rest.postOp(info.id, branch, op, "Agent: applied an op");
        return { ok: true, seq: applied.seq, summary: applied.summary, rebuild: results };
      },
    },
    {
      name: "capture_kernel_repro",
      description:
        "Capture a self-contained, copy-pasteable minimal kernel bug-reproducer JSON bundle for a Component tab: inspects failing/erroring features (or a specified feature_id), collects ordered feature definitions up through the failure, tab & document variables, and optional body summaries, and emits error_features[], feature_history[], variables, and repro_summary so genuine geometry-kernel bugs can be reported cleanly. Changes nothing.",
      parameters: obj(
        {
          document_id: DOC_ARGS.document_id,
          branch: DOC_ARGS.branch,
          tab: DOC_ARGS.tab,
          feature_id: { type: "string", minLength: 1, description: "Optional feature id or name to focus on; default every erroring feature" },
          include_bodies: { type: "boolean", description: "Include rebuilt body summaries (default true)" },
          include_suppressed: { type: "boolean", description: "Include suppressed features in feature_history (default false)" },
          notes: { type: "string", description: "Optional symptom or expected-behavior note embedded in the repro bundle" },
        },
        ["document_id"],
      ),
      async run(args) {
        const info = await rest.document(String(args.document_id));
        const branch = (args.branch as string | undefined) ?? info.default_branch ?? "main";
        const head = await rest.head(info.id, branch);
        const tabs = Object.values(head.doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1));
        const want = args.tab as string | undefined;
        const tabObj = want
          ? tabs.find((t) => t.id === want || t.name.toLowerCase() === want.toLowerCase())
          : tabs.find((t) => t.kind.type === "part_studio");
        if (!tabObj || tabObj.kind.type !== "part_studio") {
          return {
            ok: false,
            error: `No Component tab${want ? ` ${JSON.stringify(want)}` : ""}; tabs: ${tabs.map((t) => `${t.name} (${t.kind.type})`).join(", ") || "none"}.`,
          };
        }
        const ps = partStudio(head.doc, tabObj.id)!;
        const raw = await rest.regenerate(info.id, branch, tabObj.id);
        const regen = toRegenView(raw);
        const ordered = orderedFeatures(ps);
        const focus = typeof args.feature_id === "string" && args.feature_id.trim() ? args.feature_id.trim() : null;
        const includeSuppressed = args.include_suppressed === true;
        const includeBodies = args.include_bodies !== false;

        if (focus) {
          const exists = ordered.some((f) => f.id === focus || f.name.toLowerCase() === focus.toLowerCase());
          if (!exists) {
            return {
              ok: false,
              error: `No feature ${JSON.stringify(focus)} in tab ${JSON.stringify(tabObj.name)}; features: ${ordered.map((f) => `${f.name} (${f.id})`).join(", ") || "none"}.`,
            };
          }
        }

        const annotated = ordered.map((f, idx) => {
          const st = regen?.features[f.id];
          const status = f.suppressed ? "suppressed" : st?.status ?? "unknown";
          const message = statusMessage(f.name, st) ?? null;
          return {
            order_index: idx,
            id: f.id,
            name: f.name,
            kind: f.kind,
            suppressed: !!f.suppressed,
            status,
            ...(message ? { message } : {}),
            params: f.params,
          };
        });

        const errorFeatures = annotated.filter((f) =>
          focus ? f.id === focus || f.name.toLowerCase() === focus.toLowerCase() : !f.suppressed && f.status === "error",
        );

        const cutoff =
          errorFeatures.length > 0
            ? Math.max(...errorFeatures.map((f) => f.order_index))
            : annotated.length - 1;

        const featureHistory = annotated
          .filter((f) => f.order_index <= cutoff && (includeSuppressed || !f.suppressed || errorFeatures.some((e) => e.id === f.id)))
          .map(({ order_index: _i, suppressed, ...restItem }) => (suppressed ? { ...restItem, suppressed } : restItem));

        const summaryParts = errorFeatures.map((f) => `${f.id} (${f.name}, ${f.kind}): ${f.message ?? f.status}`);
        const reproSummary =
          errorFeatures.length > 0
            ? `Document "${info.name}" / tab "${tabObj.name}" (branch ${branch}, seq ${head.seq}): ${errorFeatures.length} ${focus ? "focused" : "erroring"} feature(s) [${summaryParts.join("; ")}] across ${featureHistory.length}/${ordered.length} feature(s).`
            : `Document "${info.name}" / tab "${tabObj.name}" (branch ${branch}, seq ${head.seq}): no erroring features detected across ${ordered.length} feature(s).`;

        const bodies = includeBodies && regen ? summarizeBodies(withPartNames(regen.bodies, ps)) : undefined;
        return {
          ok: true,
          format: "graphicad-kernel-repro/1",
          document: {
            id: info.id,
            name: info.name,
            branch,
            seq: head.seq,
            tab: { id: tabObj.id, name: tabObj.name },
            units: head.doc.units ?? "mm",
          },
          repro_summary: reproSummary,
          ...(typeof args.notes === "string" && args.notes.trim() ? { notes: args.notes.trim() } : {}),
          error_features: errorFeatures,
          feature_history: featureHistory,
          variables: ps.variables,
          document_variables: head.doc.variables ?? {},
          ...(bodies ? { bodies } : {}),
        };
      },
    },
  ];
}

export interface McpTools {
  tools: ToolDef[];
  call(name: string, args: unknown): Promise<ToolResult>;
}

export function buildTools(rest: Rest): McpTools {
  const tools = [...documentTools(rest), ...engineTools(rest), ...docEngineTools(rest), ...vcTools(rest), ...linkTools(rest), ...libraryMcpTools(rest), ...driveMcpTools(rest), ...massMcpTools(rest)];
  // Motion studies (motionTools.ts): run_motion_study, read_motion_results, export_motion_csv.
  tools.push(...motionMcpTools(rest));
  // R7-G: images and document files (mediaTools.ts); add_canvas / add_decal also take image_path.
  tools.push(...mediaMcpTools(rest, tools));
  // Files from a public link (urlTools.ts): import_url, for the hosted endpoint where paths are refused.
  tools.push(...urlMcpTools(rest, tools));
  // Manufacturing hand-off. Its cut_list stands in front of the weldment one (same name), so that one is taken out.
  const manufacture = manufactureMcpTools(rest, tools);
  for (const m of manufacture) {
    const at = tools.findIndex((x) => x.name === m.name);
    if (at >= 0) tools.splice(at, 1);
  }
  tools.push(...manufacture);
  // Electronics: boards, enclosures, apertures, panel DXF (electronicsTools.ts).
  tools.push(...electronicsMcpTools(rest, () => tools));
  // A picture of the view plus its model context, as the app's Ask AI sends it (viewTools.ts).
  tools.push(...viewMcpTools(rest));
  // Structural analysis pictures (the FEA tools themselves come with the document engine).
  tools.push(...feaViewMcpTools(rest));
  // Transactions (batch with rollback and expect, undo/redo, try_variables) and document archives; batch runs the other tools through call.
  const byName = new Map<string, ToolDef>();
  const call = async (name: string, args: unknown): Promise<ToolResult> => {
    const tool = byName.get(name);
    if (!tool) return { ok: false, error: `There is no tool ${JSON.stringify(name)}.` };
    // MCP clients confirm with their user before calling a tool; a deletion still needs confirmed: true.
    return runTool({}, tool, args);
  };
  tools.push(...transactionMcpTools(rest, () => call, (name) => byName.get(name)));
  // feat/sketch-depth: a DXF into an existing sketch, through the server's DXF reader (sketchFileTools.ts).
  tools.push(...sketchFileTools(rest));
  // Generative design studies on the server (genTools.ts; gc-gen).
  tools.push(...genMcpTools(rest));
  // Multi-physics simulation (thermal, modal, buckling, fatigue, CFD, beam, nonlinear, drop-impact).
  tools.push(...multiphysicsMcpTools(rest));
  // 3D-printing slicer hand-off and timing belt/pulley calculator.
  tools.push(...printMcpTools(rest));
  // File interop: GLB export, KiCad PCB direct import, OBJ/3MF mesh import, Fusion/Inventor import, DWG export.
  tools.push(...interopMcpTools(rest));
  // Persistent design requirements, pre-edit impact analysis, and 1D tolerance stack-up calculator.
  tools.push(...verificationMcpTools(rest));
  // Parametric Configurator SDK + icLogic design rules, and associative in-context adaptive assembly references.
  const loadDocForHost = async (documentId: string, branch?: string) => {
    const info = await rest.document(documentId);
    const br = branch ?? info.default_branch;
    const head = await rest.head(documentId, br);
    return { doc: head.doc, branch: br, role: info.role };
  };
  const applyOpForHost = async (documentId: string, branch: string, op: Op, label: string) => {
    try {
      const r = await rest.postOp(documentId, branch, op, label);
      return { ok: true as const, seq: r.seq };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : String(e) };
    }
  };
  const configuratorHost: ConfiguratorHost = {
    loadDocument: loadDocForHost,
    applyOp: applyOpForHost,
    async executeStep(documentId, branch, tabId, step) {
      const res = await call(step.tool, { document_id: documentId, branch, tab: tabId, ...step.args });
      return res.ok ? { ok: true, result: res } : { ok: false, error: typeof res.error === "string" ? res.error : "step failed", result: res };
    },
  };
  let adaptiveSeq = 0;
  const adaptiveHost: AdaptiveAssemblyHost = {
    loadDocument: loadDocForHost,
    applyOp: applyOpForHost,
    newId: (prefix: string) => `${prefix}_${Date.now().toString(36)}_${(++adaptiveSeq).toString(36)}`,
    orderKeyBetween: (a: string | null, b: string | null) => kernel.orderKeyBetween(a, b),
  };
  tools.push(...configuratorMcpTools(configuratorHost));
  tools.push(...customToolsMcp(configuratorHost));
  tools.push(...assemblyAdaptiveMcpTools(adaptiveHost));
  // `tab` on every per-tab tool, the older spellings kept (aliases.ts). In place: the electronics tools hold this array.
  for (let i = 0; i < tools.length; i++) tools[i] = withAliases(tools[i]);
  for (const t of tools) byName.set(t.name, t);
  return { tools, call };
}

/** For README and --list-tools: the catalogue as the engine describes it. */
export function catalogText(): string {
  return catalogSummary(kernel.catalog()).map((k) => `${k.tool.padEnd(26)} ${k.label}: ${k.summary}`).join("\n");
}
