/**
 * Document-level MCP tools: ai-core's document engine (tabs, assemblies,
 * drawings, BOMs) on a server document, plus version control (branches,
 * history, diffs, design reviews, merges), which only a server has.
 *
 * The host checks every change the way the Component host does: the op
 * must apply to the document in gc-wasm (as the server will apply it), the
 * engine has already solved or drawn what it adds, and only then is it
 * posted, as one op with a label for history.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import * as gc from "@graphicad/wasm";
import * as gcd from "@graphicad/wasm/pkg/gc_wasm_drawing.js";
import * as gci from "@graphicad/wasm/pkg/gc_wasm_interference.js";
import {
  createDocEngine,
  runTool,
  type AssemblySolve,
  type Bom,
  type ChangeInfo,
  type DocHost,
  type Document,
  type DrawingKernel,
  type JsonSchema,
  type MeshItem,
  type Op,
  type RegenView,
  type RelOptions,
  type ToolDef,
} from "@graphicad/ai-core";
import { judge, type MeshQuality } from "@graphicad/ai-core";
// R8-A: thread and hole tables (gc-core standards in gc_wasm_drawing).
import { standardsKernel, type StandardsKernel } from "@graphicad/ai-core";
import type { ContactMesh, LinkProposal, PartContact, RobotInput, RobotOutput } from "@graphicad/ai-core/src/assemblyTools";
import { toRegenView } from "./host";
import { relationOptionsFor } from "./relationOptions";
import { camKernel } from "./camKernel";
import { createSimKernel } from "./simKernel";
import { kernel, loadKernel } from "./kernel";
import { localFilesEnabled, localPath } from "./localFiles";
import { wasmFile } from "./wasmFile";
import type { Rest } from "./rest";

const DOC: JsonSchema = { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" };
const BRANCH: JsonSchema = { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" };
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });

// ------------------------------------------------------------------ kernels in Node

let drawingReady = false;
function loadDrawing(): void {
  if (drawingReady) return;
  gcd.initSync({ module: readFileSync(wasmFile("gc_wasm_drawing_bg.wasm")) });
  drawingReady = true;
}

// Cam kinematics (jointTools.ts) live in the interference module, as in the app's worker.
let interferenceReady = false;
function camKinematics(asm: unknown, request: unknown): Promise<unknown> {
  if (!interferenceReady) {
    gci.initSync({ module: readFileSync(wasmFile("gc_wasm_interference_bg.wasm")) });
    interferenceReady = true;
  }
  return Promise.resolve(JSON.parse(gci.assembly_cam(JSON.stringify(asm), JSON.stringify(request))));
}

const parse = <T>(json: string): T => {
  const v = JSON.parse(json);
  if (v && typeof v === "object" && typeof v.error === "string") throw new Error(v.error);
  return v as T;
};

// R8-A
let standards: StandardsKernel | null = null;
const standardsNode = async (): Promise<StandardsKernel> => {
  loadDrawing();
  return (standards ??= standardsKernel(gcd));
};
/** Standards lookups need no document. */
const NO_DOCUMENT_HERE = new Set(["lookup_thread", "list_hole_sizes"]);

const drawingKernel: DrawingKernel = {
  autoLayout(drawing, sheet, source, bbox, views) {
    loadDrawing();
    return parse(gcd.drawing_auto_layout(JSON.stringify(drawing), sheet, JSON.stringify(source), JSON.stringify(bbox), views ? JSON.stringify(views) : ""));
  },
  autoDimension(drawing, sheet, view, geometry, options) {
    loadDrawing();
    // Older drawing builds take four arguments; the fifth is ignored there.
    const f = gcd.drawing_auto_dimension as (...a: (string | null | undefined)[]) => string;
    return parse(f(JSON.stringify(drawing), sheet, view, JSON.stringify(geometry), options ? JSON.stringify(options) : undefined));
  },
  pdf(drawing, sheets, geometry, props) {
    loadDrawing();
    return gcd.drawing_pdf(JSON.stringify(drawing), JSON.stringify(sheets), JSON.stringify(geometry), JSON.stringify(props));
  },
  svg(drawing, sheet, geometry, props) {
    loadDrawing();
    return gcd.drawing_render_svg(JSON.stringify(drawing), sheet, JSON.stringify(geometry), JSON.stringify(props));
  },
  displayList(drawing, sheet, geometry, props) {
    loadDrawing();
    // { display_list, size }: the list itself is what the inspection tools read.
    return parse<{ display_list: ReturnType<NonNullable<DrawingKernel["displayList"]>> }>(gcd.drawing_display_list(JSON.stringify(drawing), sheet, JSON.stringify(geometry), JSON.stringify(props))).display_list;
  },
  dxf(drawing, sheet, geometry, props) {
    loadDrawing();
    return gcd.drawing_dxf(JSON.stringify(drawing), sheet, JSON.stringify(geometry), JSON.stringify(props));
  },
  moveView(drawing, sheet, view, x, y) {
    loadDrawing();
    return parse(gcd.drawing_move_view(JSON.stringify(drawing), sheet, view, x, y));
  },
  arrange(drawing, sheet, geometry, props, ids) {
    loadDrawing();
    return parse(gcd.drawing_arrange(JSON.stringify(drawing), sheet, JSON.stringify(geometry), JSON.stringify(props), ids ? JSON.stringify(ids) : ""));
  },
};

type ManifoldTop = {
  Mesh: new (o: { numProp: number; vertProperties: Float32Array; triVerts: Uint32Array }) => { merge(): boolean };
  Manifold: new (m: unknown) => {
    intersect(o: unknown): { volume(): number; boundingBox(): { min: number[]; max: number[] }; delete(): void };
    minGap(o: unknown, searchLength: number): number;
    delete(): void;
    status?(): unknown;
  };
  setup(): void;
};
let manifold: Promise<ManifoldTop> | null = null;
function loadManifold(): Promise<ManifoldTop> {
  manifold ??= (async () => {
    const mod = (await import("manifold-3d")).default as unknown as () => Promise<ManifoldTop>;
    const m = await mod();
    m.setup();
    return m;
  })();
  return manifold;
}

/** Overlap volumes of placed meshes with Manifold booleans (each mesh welded into a closed solid first). */
export async function meshInterference(meshes: MeshItem[], pairs: [string, string][]): Promise<{ a: string; b: string; volume: number }[]> {
  if (!pairs.length) return [];
  const M = await loadManifold();
  const solids = new Map<string, InstanceType<ManifoldTop["Manifold"]> | null>();
  const solidOf = (id: string) => {
    if (solids.has(id)) return solids.get(id)!;
    const m = meshes.find((x) => x.id === id)!;
    const t = m.transform;
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < p.length; i += 3) {
      const x = m.positions[i], y = m.positions[i + 1], z = m.positions[i + 2];
      p[i] = t[0] * x + t[1] * y + t[2] * z + t[3];
      p[i + 1] = t[4] * x + t[5] * y + t[6] * z + t[7];
      p[i + 2] = t[8] * x + t[9] * y + t[10] * z + t[11];
    }
    let s: InstanceType<ManifoldTop["Manifold"]> | null = null;
    try {
      const mesh = new M.Mesh({ numProp: 3, vertProperties: p, triVerts: Uint32Array.from(m.indices) });
      mesh.merge();
      s = new M.Manifold(mesh);
    } catch {
      s = null;
    }
    solids.set(id, s);
    return s;
  };
  const out: { a: string; b: string; volume: number }[] = [];
  for (const [a, b] of pairs) {
    const sa = solidOf(a), sb = solidOf(b);
    if (!sa || !sb) continue;
    const i = sa.intersect(sb);
    out.push({ a, b, volume: i.volume() });
    i.delete();
  }
  for (const s of solids.values()) s?.delete();
  return out;
}

/**
 * Pairs of placed meshes within `maxGap` mm: whether they overlap (and how deep: the overlap's thinnest extent) or how
 * far apart they are, for "Group into links" (the app's interference worker reports the same contacts).
 */
export async function meshContacts(meshes: ContactMesh[], pairs: [string, string][], maxGap: number): Promise<PartContact[]> {
  if (!pairs.length) return [];
  const M = await loadManifold();
  const solids = new Map<string, InstanceType<ManifoldTop["Manifold"]> | null>();
  const solidOf = (id: string) => {
    if (solids.has(id)) return solids.get(id)!;
    const m = meshes.find((x) => x.id === id)!;
    const t = m.transform;
    const p = new Float32Array(m.positions.length);
    for (let i = 0; i < p.length; i += 3) {
      const x = m.positions[i], y = m.positions[i + 1], z = m.positions[i + 2];
      p[i] = t[0] * x + t[1] * y + t[2] * z + t[3];
      p[i + 1] = t[4] * x + t[5] * y + t[6] * z + t[7];
      p[i + 2] = t[8] * x + t[9] * y + t[10] * z + t[11];
    }
    let s: InstanceType<ManifoldTop["Manifold"]> | null = null;
    try {
      const mesh = new M.Mesh({ numProp: 3, vertProperties: p, triVerts: Uint32Array.from(m.indices) });
      mesh.merge();
      s = new M.Manifold(mesh);
    } catch {
      s = null;
    }
    solids.set(id, s);
    return s;
  };
  const out: PartContact[] = [];
  for (const [a, b] of pairs) {
    const sa = solidOf(a), sb = solidOf(b);
    if (!sa || !sb) continue;
    const i = sa.intersect(sb);
    const vol = i.volume();
    if (vol > 1e-6) {
      const bb = i.boundingBox();
      out.push({ a, b, distance: 0, overlap: true, depth: Math.min(bb.max[0] - bb.min[0], bb.max[1] - bb.min[1], bb.max[2] - bb.min[2]) });
    } else {
      const gap = sa.minGap(sb, maxGap);
      if (gap <= maxGap) out.push({ a, b, distance: gap, overlap: false });
    }
    i.delete();
  }
  for (const s of solids.values()) s?.delete();
  return out;
}

// ------------------------------------------------------------------ the app's link proposer and robot builder

/**
 * Modules of the web app that are pure TypeScript (no DOM), loaded by path so the agents use the app's own rules:
 * "Group into links" (proposeLinks.ts) and the URDF/MJCF builder (urdf.ts). Loaded on first use; their paths are
 * built at run time so this package's typecheck does not walk into the app.
 */
const WEB = new URL("../../../apps/web/src/tabs/assembly/", import.meta.url);
type ProposeModule = { proposeLinks: (input: Parameters<NonNullable<DocHost["proposeLinks"]>>[0]) => LinkProposal };
type UrdfModule = { buildUrdf(input: RobotInput): RobotOutput; validateUrdf?(urdf: string, files: string[]): string[] };
let proposeMod: Promise<ProposeModule> | null = null;
let urdfMod: Promise<UrdfModule> | null = null;
const webModule = <T>(file: string): Promise<T> => import(new URL(file, WEB).href) as Promise<T>;

/** The published bundle has no apps/web next to it: its entry (scripts/entry.mjs) hands the modules in, bundled. */
export function provideWebModules(m: { proposeLinks: ProposeModule; urdf: UrdfModule }): void {
  proposeMod = Promise.resolve(m.proposeLinks);
  urdfMod = Promise.resolve(m.urdf);
}

// ------------------------------------------------------------------ host

/** Rebuilds by what they depend on, across calls of this MCP process (most recent last). */
const REGENS = new Map<string, RegenView | null>();
function regenKey(doc: Document, document: string, branch: string, tab: string, configuration: string | null): string {
  const t = doc.tabs[tab];
  const own = JSON.stringify(t?.kind ?? null);
  // A Component can name another tab (a derived part): those count too.
  const named = Object.keys(doc.tabs).filter((id) => id !== tab && own.includes(id)).sort().map((id) => JSON.stringify(doc.tabs[id].kind));
  return `${document}\u0001${branch}\u0001${tab}\u0001${configuration ?? ""}\u0001${hash(own + named.join("") + JSON.stringify(doc.variables ?? {}) + (doc.units ?? ""))}`;
}
function hash(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619);
    h2 = Math.imul(h2 + c, 2246822519) ^ (h2 >>> 13);
  }
  return `${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}${text.length.toString(36)}`;
}

export class RemoteDocHost implements DocHost {
  private working: Document;
  private readonly role: string | null;
  private n = 0;
  readonly saved: { op: Op; seq: number; label: string }[] = [];

  private readonly rest: Rest;
  readonly document: string;
  readonly branch: string;

  private constructor(rest: Rest, document: string, branch: string, doc: Document, role: string | null) {
    this.rest = rest;
    this.document = document;
    this.branch = branch;
    this.working = doc;
    this.role = role;
  }

  static async open(rest: Rest, document: string, branch?: string): Promise<RemoteDocHost> {
    loadKernel();
    const info = await rest.document(document);
    const b = branch ?? info.default_branch ?? "main";
    const head = await rest.head(document, b);
    return new RemoteDocHost(rest, document, b, head.doc, info.role);
  }

  doc = () => this.working;
  orderKeyBetween = kernel.orderKeyBetween;
  newId = (prefix: string) => `${prefix}${Date.now().toString(36)}${(++this.n).toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  readOnlyReason = () => (this.role === "viewer" || this.role === "commenter" ? `You have ${this.role} access to this document, so it cannot be changed.` : null);

  async apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }> {
    let next: Document;
    try {
      next = kernel.docApply(this.working, op);
    } catch (e) {
      return { ok: false, error: `The change does not apply to the document: ${e instanceof Error ? e.message : String(e)}` };
    }
    const applied = await this.rest.postOp(this.document, this.branch, op, `Agent: ${change.label}`);
    this.saved.push({ op, seq: applied.seq, label: change.label });
    this.working = next;
    return { ok: true };
  }

  /** How finely Components placed here are meshed for display (capture_view's mesh_quality); default standard. */
  meshQuality: MeshQuality | undefined = undefined;

  async regenTab(tab: string, configuration?: string | null): Promise<RegenView | null> {
    // Assembly tools rebuild every Component they place, on every call (connectors follow their geometry, R5F-04):
    // a rebuild is kept while what it depends on (the tab, the tabs it names, the document variables) is unchanged.
    const key = `${regenKey(this.working, this.document, this.branch, tab, configuration ?? null)}|${this.meshQuality ?? "standard"}`;
    const hit = REGENS.get(key);
    if (hit) {
      REGENS.delete(key);
      REGENS.set(key, hit);
      return hit;
    }
    const view = toRegenView(await this.rest.regenerate(this.document, this.branch, tab, { ...(configuration ? { configuration } : {}), ...(this.meshQuality ? { mesh_quality: this.meshQuality } : {}) }));
    REGENS.set(key, view);
    while (REGENS.size > 96) REGENS.delete(REGENS.keys().next().value!);
    return view;
  }

  assembly = {
    solve: (asm: unknown): AssemblySolve => parse(gc.assembly_solve(JSON.stringify(asm))),
    animate: (asm: unknown, mate: string, value: number, dof?: string): AssemblySolve =>
      parse(dof ? gc.assembly_animate_dof(JSON.stringify(asm), mate, dof, value) : gc.assembly_animate(JSON.stringify(asm), mate, value)),
    drive: (asm: unknown, drives: { mate: string; dof?: string; value: number }[]): AssemblySolve => parse(gc.assembly_drive(JSON.stringify(asm), JSON.stringify(drives))),
  };

  contacts = meshContacts;
  cams = camKinematics;

  /** Linked documents' versions and who uses this one, for the relationship tools (relationOptions.ts). */
  relationOptions = (doc: Document): Promise<RelOptions> => relationOptionsFor(this.rest, doc);

  /** Another document at a version (null: its main branch), for linked sub-assemblies; null without access. */
  linkedDoc = async (document: string, version: string | null): Promise<Document | null> => {
    try {
      return version ? (await this.rest.versionDoc(document, version)).doc : (await this.rest.head(document, "main")).doc;
    } catch {
      return null;
    }
  };

  proposeLinks: DocHost["proposeLinks"] = async (input) => (await (proposeMod ??= webModule<ProposeModule>("proposeLinks.ts"))).proposeLinks(input);

  robot: DocHost["robot"] = {
    build: async (input: RobotInput) => (await (urdfMod ??= webModule<UrdfModule>("urdf.ts"))).buildUrdf(input),
    validate: async (urdf: string, files: string[]) => (await (urdfMod ??= webModule<UrdfModule>("urdf.ts"))).validateUrdf?.(urdf, files) ?? [],
  };

  bom = {
    generate: (input: unknown, options: unknown): Bom => parse(gc.bom_generate(JSON.stringify(input), JSON.stringify(options))),
    csv: (bom: Bom): string => gc.bom_csv(JSON.stringify(bom), JSON.stringify({ utf8_bom: false, totals: true, indent: false })),
  };

  drawing = drawingKernel;
  standards = standardsNode; // R8-A

  drawingViews = (drawing: unknown, sheet: string | null, sources: unknown[]) =>
    this.rest.drawingViews(this.document, this.branch, { drawing, sheet_id: sheet, sources }) as ReturnType<NonNullable<DocHost["drawingViews"]>>;

  interference = meshInterference;

  /** CAM: gc-cam in Node; exact sections from the server's kernel. */
  cam = camKernel;
  camSections = async (req: Parameters<NonNullable<DocHost["camSections"]>>[0]) =>
    (await this.rest.camGeometry(this.document, this.branch, req)).sections;

  /** Physics simulation: real MuJoCo 4.1 WASM + headless viewRender snapshots. */
  simRunner = createSimKernel({
    regenTab: (tab, configuration) => this.regenTab(tab, configuration),
    solveAssembly: (asm) => this.assembly.solve(asm),
    linkedDoc: (document, version) => this.linkedDoc(document, version),
  });

  // R7-F: analysis and PMI from the server's kernel (ai-core analysis.ts).
  analyze = (req: Record<string, unknown>) => this.rest.analysis(this.document, this.branch, req);
  pmiRequest = (req: Record<string, unknown>) => this.rest.pmi(this.document, this.branch, req);
  feaRequest = (req: Record<string, unknown>) => this.rest.fea(this.document, this.branch, req);
  // R7-I: manufacturability checks (ai-core dfm.ts).
  dfm = (req: Record<string, unknown>) => this.rest.dfm(this.document, this.branch, req);
  exportFile = async (tab: string, format: string, opts: { threadGeometry?: boolean } = {}) => {
    await this.rest.exportAudit(this.document, { format, tab_id: tab, branch: this.branch }).catch(() => undefined);
    return (await this.rest.exportFile(this.document, this.branch, tab, format, undefined, { thread_geometry: opts.threadGeometry })).bytes;
  };

  evaluate = kernel.evaluate;

  async verifyTabs(op: Op, tabs: string[]): Promise<{ tab: string; name: string; message: string }[]> {
    const next = kernel.docApply(this.working, op);
    const out: { tab: string; name: string; message: string }[] = [];
    for (const tab of tabs) {
      const before = toRegenView(await this.rest.regenerate(this.document, this.branch, tab));
      const after = toRegenView(await this.rest.regenerate(this.document, this.branch, tab, { preview: [op] }));
      if (!before || !after) continue;
      for (const f of judge(before.features, after.features, next, tab).failures) out.push({ tab, name: `${next.tabs[tab]?.name ?? tab} › ${f.name}`, message: f.message });
    }
    return out;
  }

  writeFile(path: string, bytes: Uint8Array): string {
    const p = localPath(path);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, bytes);
    return p;
  }

  /** The hosted endpoint cannot write to the user's disk: exports come back attached to the result. */
  inlineFiles(): boolean {
    return !localFilesEnabled();
  }
}

// ------------------------------------------------------------------ tools

/** A stand-in host so the engine can describe its tools without a document. */
function describeOnly(): DocHost {
  return {
    doc: () => ({ id: "x", name: "x", tabs: {} }),
    apply: async () => ({ ok: false, error: "Pass document_id." }),
    regenTab: async () => null,
    orderKeyBetween: () => "V",
    newId: (p) => `${p}x`,
    // Listed so the CAM & Sim tools are described; nothing loads until one runs.
    cam: camKernel,
    simRunner: createSimKernel(),
    standards: standardsNode, // R8-A
  };
}

/** ai-core's document tools, each given `document_id` and `branch`. */
export function docEngineTools(rest: Rest): ToolDef[] {
  return createDocEngine(describeOnly()).tools().map((t): ToolDef => NO_DOCUMENT_HERE.has(t.name) ? t : ({
    ...t,
    description: `${t.description}${t.mutates ? " Saved straight to the document as one change." : ""}`,
    parameters: { ...t.parameters, properties: { document_id: DOC, branch: BRANCH, ...(t.parameters.properties ?? {}) }, required: ["document_id", ...(t.parameters.required ?? [])] },
    async run(args) {
      const { document_id, branch, ...rest_ } = args as Record<string, unknown> & { document_id: string; branch?: string };
      const host = await RemoteDocHost.open(rest, document_id, branch);
      const tool = createDocEngine(host).tools().find((x) => x.name === t.name)!;
      // The MCP client confirmed with its user; a deletion still needs confirmed: true (no allowDestructive on the host).
      const out = await runTool(host, tool, rest_);
      // A budgeted reply (inspect_geometry) states its own cost: appending to it would make that untrue.
      return "tokens_est" in out ? out : { ...out, document: { id: document_id, branch: host.branch } };
    },
  }));
}

/** Version control and design reviews: branches, history, diffs, reviews, merges. */
export function vcTools(rest: Rest): ToolDef[] {
  const branchOf = async (doc: string, b?: unknown) => (typeof b === "string" && b ? b : (await rest.document(doc)).default_branch ?? "main");
  return [
    {
      name: "list_branches",
      description: "A document's branches (default first) and its named versions.",
      parameters: obj({ document_id: DOC }, ["document_id"]),
      async run(args) {
        const id = String(args.document_id);
        const [branches, versions] = await Promise.all([rest.branches(id), rest.versions(id).catch(() => [])]);
        return { ok: true, branches, versions: versions.map((v) => ({ id: v.id, name: v.name, ...(v.description ? { description: v.description } : {}) })) };
      },
    },
    {
      name: "get_history",
      description: "The latest changes on a branch, newest first, with who made them and their summaries.",
      parameters: obj({ document_id: DOC, branch: BRANCH, limit: { type: "integer", minimum: 1, maximum: 200, description: "How many (default 20)" } }, ["document_id"]),
      async run(args) {
        const id = String(args.document_id);
        const b = await branchOf(id, args.branch);
        return { ok: true, branch: b, history: await rest.history(id, b, (args.limit as number | undefined) ?? 20) };
      },
    },
    {
      name: "compare",
      description: "What changed between two points: refs such as branch:<name>, version:<id> or a bare branch name. Lists every changed tab, feature, variable and entity (assembly, drawing and BOM entries).",
      parameters: obj({ document_id: DOC, from: { type: "string", minLength: 1, description: "Older ref, e.g. branch:main" }, to: { type: "string", minLength: 1, description: "Newer ref, e.g. branch:longer-arm" } }, ["document_id", "from", "to"]),
      async run(args) {
        return { ok: true, diff: await rest.diff(String(args.document_id), String(args.from), String(args.to)) };
      },
    },
    {
      name: "merge_branch",
      description: "Merge a branch into another (default the main branch) as one change. Checked first: when both sides changed the same thing, nothing is merged and the conflicts are listed; pass resolutions { <path>: \"ours\" | \"theirs\" | value } to settle them (ours = the target).",
      parameters: obj({ document_id: DOC, source: { type: "string", minLength: 1, description: "Branch to merge from" }, target: { type: "string", minLength: 1, description: "Branch to merge into (default main)" }, resolutions: { type: "object", description: "Conflict path → ours, theirs or a value" } }, ["document_id", "source"]),
      mutates: true,
      async run(args) {
        const id = String(args.document_id);
        const target = await branchOf(id, args.target);
        const source = String(args.source);
        const res = (args.resolutions ?? {}) as Record<string, unknown>;
        const preview = await rest.mergePreview(id, source, target);
        const open = preview.conflicts.filter((c) => !(c.path in res));
        if (open.length) return { ok: false, error: `Not merged: ${open.length} conflict${open.length === 1 ? "" : "s"} need a resolution (ours = ${target}, theirs = ${source}).`, conflicts: open };
        const out = await rest.merge(id, source, target, res);
        return { ok: true, summary: `Merged ${source} into ${target}`, merge: out };
      },
    },
    {
      name: "request_review",
      description: "Open a design review asking to merge a branch into another (default main), optionally naming reviewers by email or name. Reviewers approve or ask for changes; merge_review merges it.",
      parameters: obj({
        document_id: DOC,
        source: { type: "string", minLength: 1, description: "Branch with the changes" },
        target: { type: "string", minLength: 1, description: "Branch to merge into (default main)" },
        title: { type: "string", minLength: 1 },
        description: { type: "string" },
        reviewers: { type: "array", items: { type: "string" }, description: "Emails or names of people to ask" },
      }, ["document_id", "source", "title"]),
      mutates: true,
      async run(args) {
        const id = String(args.document_id);
        const target = await branchOf(id, args.target);
        const reviewers: string[] = [];
        for (const r of (args.reviewers ?? []) as string[]) {
          if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(r)) {
            reviewers.push(r);
            continue;
          }
          const hits = await rest.searchUsers(r);
          const hit = hits.find((u) => u.email.toLowerCase() === r.toLowerCase()) ?? (hits.length === 1 ? hits[0] : undefined);
          if (!hit) return { ok: false, error: `reviewers: ${hits.length ? `${JSON.stringify(r)} matches ${hits.map((u) => u.email).join(", ")}; give the email` : `nobody matches ${JSON.stringify(r)}`}` };
          reviewers.push(hit.id);
        }
        const review = await rest.createReview(id, { title: String(args.title), description: (args.description as string | undefined) ?? "", source: String(args.source), target, reviewers });
        return { ok: true, summary: `Requested review ${JSON.stringify(args.title)}`, review };
      },
    },
    {
      name: "list_reviews",
      description: "Design reviews of a document (open by default): title, branches, reviewers and their verdicts.",
      parameters: obj({ document_id: DOC, status: { type: "string", enum: ["open", "merged", "closed"] } }, ["document_id"]),
      async run(args) {
        return { ok: true, reviews: await rest.reviews(String(args.document_id), (args.status as string | undefined) ?? "open") };
      },
    },
    {
      name: "get_review",
      description: "One design review: its branches, reviewers, verdicts and whether it can merge (merge_status).",
      parameters: obj({ document_id: DOC, review_id: { type: "string", minLength: 1 } }, ["document_id", "review_id"]),
      async run(args) {
        return { ok: true, review: await rest.review(String(args.document_id), String(args.review_id)) };
      },
    },
    {
      name: "review_verdict",
      description: "Approve a design review, or ask for changes, with an optional comment (not on your own review).",
      parameters: obj({ document_id: DOC, review_id: { type: "string", minLength: 1 }, verdict: { type: "string", enum: ["approve", "request_changes"] }, comment: { type: "string" } }, ["document_id", "review_id", "verdict"]),
      mutates: true,
      async run(args) {
        const v = args.verdict === "approve" ? "approve" : "request-changes";
        const review = await rest.reviewVerdict(String(args.document_id), String(args.review_id), v, args.comment as string | undefined);
        return { ok: true, summary: v === "approve" ? "Approved" : "Asked for changes", review };
      },
    },
    {
      name: "merge_review",
      description: "Merge an approved design review's branch into its target as one change (a protected target needs an approval).",
      parameters: obj({ document_id: DOC, review_id: { type: "string", minLength: 1 }, resolutions: { type: "object", description: "Conflict path → ours, theirs or a value" } }, ["document_id", "review_id"]),
      mutates: true,
      async run(args) {
        const out = await rest.mergeReview(String(args.document_id), String(args.review_id), (args.resolutions ?? {}) as Record<string, unknown>);
        return { ok: true, summary: "Merged the review", ...out };
      },
    },
  ];
}
