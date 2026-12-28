/**
 * The document-level tools both assistants can share: tabs, assemblies
 * (instances, connectors on geometry or numbers, mates of every kind
 * with limits, relations, driving, solving, interference, explode steps),
 * drawings (create, views, auto-dimension, export) and BOMs. The Component
 * engine (engine.ts) stops at one Component; these work across tabs.
 *
 * Same rules as the Component tools: every call is validated against its
 * schema first, each request is one op (one undo step), and the change is
 * checked before it is saved: a mate the solver cannot meet, a view the
 * kernel cannot draw, a part that does not exist are refused with a message
 * and nothing is changed. Kernels arrive through the host (gc-assembly and
 * gc-bom from gc-wasm, gc-drawing from its own WASM, hidden lines and part
 * geometry from the server, mesh booleans from Manifold).
 */
import {
  assemblyData,
  besidePlacement,
  boxesOverlap,
  boxMoved,
  genevaOffsetDeg,
  IDENT,
  invRigid,
  MATE_KINDS,
  mateKind,
  mulM,
  norm,
  orthoX,
  poseFromAxes,
  poseOnto,
  RELATION_KINDS,
  rotateM,
  rotationM,
  round3,
  sameTransform,
  solverInput,
  solveWords,
  unionBox,
  applyM,
  cross,
  dot,
  type AssemblyData,
  type AssemblySolve,
  type Box,
  type Connector,
  type Dof,
  type Frame3,
  type Instance,
  type M16,
  type Mate,
  type MateLimit,
  type Relation,
} from "./assembly";
import { followConnectors, resolveAttach, type ConnectorAttach } from "./connectorAttach";
import {
  bodyFaceLandmarks,
  boxGap,
  computeOrientTransform,
  computeRelativeDelta,
  extractInstanceHoles,
  parseDirection,
  placedPart,
  relatePair,
  relations,
  spatialRadarForInstance,
  type HoleMatchType,
  type RelativeAlign,
  type RelativeSide,
  type SpatialPart,
} from "./spatial";
import { PROJECTED_ORIGIN, sketchFrameOn, toSketchXY } from "./sketchFrame";
import { camWhy, jointTools } from "./jointTools";
import { assemblyExtraTools, driveJoints, IGNORES, isHardwareInstance, jointMates, jointValues, linkOfMap, pairKey, type AsmHostHooks } from "./assemblyTools";
import { BOM_FIELDS, bomRows, type Bom } from "./bom";
import { bomRequest, computedMasses, linkedDocKey } from "./bomRows";
import {
  asmDataIn, cycleMessage, expandSubassembly, isLinkedRef, linkedNeeded, mergeBodyViews, partConfigsUsed, subassemblyCycle, SUBCONN_PREFIX, type AsmReader, type SourceRef as AsmSource,
} from "./subassembly";
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import { bakeTitleProps, remapViewIds } from "./drawingExport";
import { exprText, VARIABLE_NAME, type Evaluator } from "./expr";
import { documentSheetProps, sheetProps, type PartInfo } from "./titleBlock";
import { isLengthUnit, lengthUnitOf } from "./units";
import { didYouMean, show, type JsonSchema } from "./schema";
import type { BodyView, Document, Feature, Frame, Op, ParamValue, PartStudio, RegenView, Sketch, Tab, Vec3 } from "./types";
import { instanceBaseName, withPartNames } from "./verify";
import { camTools, type CamHost, type CamKernel } from "./cam";
// R7-C
import { weldDocTools, type WeldDocContext } from "./weld";
import { analysisTools, type AnalysisHost } from "./analysis";
import { feaTools, type FeaHost } from "./fea";
import { deformTools } from "./deformTools";
// R7-I
import { dfmTools, type DfmHost } from "./dfm";
// R7-J
import { teleopTools } from "./teleop";
import { normalizeSimConfig, SIM_COLLECTIONS } from "./sim";
import { simTools, type SimRunner } from "./simTools";
import { activeSection, sectionPlane, sectionTools } from "./sectionView";
import { appearanceTools } from "./appearance";
// R8-A: thread and hole standards
import { holeTools, type StandardsKernel } from "./holes";
// Release drawings: sections, details, breaks, GD&T, dimensions, title block and the checker (drawingTools.ts).
// The relationship graph: get_relationships, mark_scaffold, waive_relation_issue (relationTools.ts).
import { relationTools } from "./relationTools";
import type { RelOptions } from "./relations/graph";
import { drawingTools, freePosition, freeTablePosition, layoutProblems, PREFERRED_SCALES, scaleText, viewBounds, type DrawingData, type DrawingGeometry, type DrawingSheet, type LayoutProblem, type ViewGeo } from "./drawingTools";

// ------------------------------------------------------------------ host

export interface DrawingKernel {
  autoLayout(drawing: unknown, sheet: string, source: unknown, bbox: unknown, views: string[] | null): { drawing: DrawingDoc; scale?: number; views?: string[] };
  /** `options.holes`: the hole groups this view sees end-on, for callouts (newer kernels place them). */
  autoDimension(drawing: unknown, sheet: string, view: string, geometry: unknown, options?: { holes?: unknown[]; thread_notes?: unknown[] }): { drawing: DrawingDoc; added: string[] };
  pdf(drawing: unknown, sheets: string[], geometry: unknown, props: unknown): Uint8Array;
  svg?(drawing: unknown, sheet: string, geometry: unknown, props: unknown): string;
  dxf?(drawing: unknown, sheet: string, geometry: unknown, props: unknown): string;
  /** Moves a view with every annotation attached only to it; projected children keep their alignment (gc-drawing layout::move_view). */
  moveView?(drawing: unknown, sheet: string, view: string, x: number, y: number): DrawingDoc;
  /** The layout pass: overlapping annotations move to the nearest clear spot (gc-drawing arrange.rs). */
  arrange?(drawing: unknown, sheet: string, geometry: unknown, props: unknown, ids?: string[]): { drawing: DrawingDoc; moved: string[]; crowded: string[] };
  /** The sheet as drawn (texts and lines per annotation): inspection reports read the printed texts. */
  displayList?(drawing: unknown, sheet: string, geometry: unknown, props: unknown): { items: { type: string; text?: string; pos?: [number, number] }[]; groups: { id: string; start: number; end: number }[] };
}

export interface DrawingViewsResult {
  views: Record<string, unknown>;
  bboxes: ([number[], number[]] | null)[];
  holes?: Record<string, { feature: string; callout: string; spec: Record<string, unknown>; count: number; edge: string; center: [number, number] }[]>;
  /** R7-B: each flat-pattern view's bend table. */
  bend_tables?: Record<string, { id: string; direction: string; angle: number; radius: number; allowance: number; length: number }[]>;
  /** R8-A: cosmetic threads' notes per view, with the point the leader goes to. */
  thread_notes?: Record<string, { text: string; at: [number, number] }[]>;
}

export interface MeshItem {
  id: string;
  positions: ArrayLike<number>;
  indices: ArrayLike<number>;
  transform: M16;
}

export interface DocHost {
  doc(): Document;
  /** Save one op (one undo step). The host keeps doc() current. */
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  /** A Component's rebuild (bodies with faces, edges, boxes and, for interference, meshes); null without a kernel. */
  regenTab(tab: string, configuration?: string | null): Promise<RegenView | null>;
  /** The tab the user is working in, where the tools that default to a Component take it (fea.ts); absent over MCP. */
  currentTab?(): string | undefined;
  orderKeyBetween(a: string | null, b: string | null): string;
  newId(prefix: string): string;
  assembly?: {
    solve(asm: unknown): AssemblySolve;
    animate(asm: unknown, mate: string, value: number, dof?: Dof): AssemblySolve;
    /** Several mates held at values in one solve (wasm `assembly_drive`); the Joints panel's drive. */
    drive?(asm: unknown, drives: { mate: string; dof?: Dof; value: number }[]): AssemblySolve;
  };
  /** Touching and overlapping pairs of placed meshes (Group into links). */
  contacts?: AsmHostHooks["contacts"];
  /** Cam kinematics: gc_wasm_interference `assembly_cam` (setup, inspect, explain) on a solver input (jointTools.ts). */
  cams?(asm: unknown, request: unknown): Promise<unknown>;
  /** The app's "Group into links" rules (apps/web tabs/assembly/proposeLinks.ts). */
  proposeLinks?: AsmHostHooks["proposeLinks"];
  /** The app's robot (URDF/MJCF) builder (apps/web tabs/assembly/urdf.ts). */
  robot?: AsmHostHooks["robot"];
  bom?: { generate(input: unknown, options: unknown): Bom; csv?(bom: Bom): string };
  /**
   * Another document, at a version (null: its workspace), for linked sub-assemblies (insert_subassembly, get_bom);
   * null when it can't be read. Absent: only this document's assemblies can be inserted.
   */
  linkedDoc?(document: string, version: string | null): Promise<Document | null>;
  /**
   * A Component of another document rebuilt by that document (its own access check), for parts linked into an
   * assembly (insert_instance with `document`); null when it can't be built. Absent: parts come from this document only.
   */
  linkedRegen?(document: string, version: string | null, tab: string, configuration: string | null): Promise<RegenView | null>;
  drawing?: DrawingKernel;
  /** Hidden-line geometry of one sheet and model bounding boxes (the server's drawing-views). */
  drawingViews?(drawing: unknown, sheet: string | null, sources: unknown[]): Promise<DrawingViewsResult>;
  /** Overlap volumes (mm³) of the given pairs of placed meshes. */
  interference?(meshes: MeshItem[], pairs: [string, string][]): Promise<{ a: string; b: string; volume: number }[]>;
  /** Write an exported file; returns where it went. */
  writeFile?(path: string, bytes: Uint8Array): string;
  /** Files go back attached to tool results instead of to a path (the hosted MCP endpoint, which may not write to the user's disk). */
  inlineFiles?(): boolean;
  readOnlyReason?(): string | null;
  allowDestructive?(): boolean;
  evaluate?: Evaluator;
  /** Rebuild these Components with `op` on top and say which features it would break; nothing is saved. */
  verifyTabs?(op: Op, tabs: string[]): Promise<{ tab: string; name: string; message: string }[]>;
  /** gc-cam (toolpaths, simulation, posts): the CAM tools are offered when present (cam.ts). */
  cam?: CamKernel;
  scadMesh?: CamHost["scadMesh"];
  camSections?: CamHost["camSections"];
  /** R7-F: analysis and PMI from the server's kernel (analysis.ts); the tools say so when absent. */
  analyze?: AnalysisHost["analyze"];
  pmiRequest?: AnalysisHost["pmiRequest"];
  exportFile?: AnalysisHost["exportFile"];
  /** Structural analysis from the server's solver (fea.ts); the tools say so when absent. */
  feaRequest?: FeaHost["feaRequest"];
  /** R8-A: gc-core's thread and hole tables (holes.ts), loaded on first use. */
  standards?(): Promise<StandardsKernel>;
  /** R7-I: manufacturability checks from the server's kernel (dfm.ts); who waives. */
  dfm?: DfmHost["dfm"];
  author?: DfmHost["author"];
  /** Physics simulation runner (MuJoCo) & view renderer for `sim` tabs (simTools.ts). */
  simRunner?: SimRunner;
  /**
   * What the relationship graph needs beyond the document (relations/graph.ts RelOptions): linked documents'
   * versions and names, this document's own versions, and who uses it (`GET /documents/{id}/used-by`).
   * Absent: get_relationships builds the graph from the document alone and skips newer-version checks.
   */
  relationOptions?(doc: Document): Promise<RelOptions>;
}

export interface DrawingDoc {
  sheets: Sheet[];
  [k: string]: unknown;
}
interface Sheet {
  id: string;
  name: string;
  order?: string;
  views: View[];
  annotations: { type: string; id: string; view?: string; [k: string]: unknown }[];
  [k: string]: unknown;
}
interface View {
  id: string;
  position: [number, number];
  scale?: number;
  kind: { type: string; source?: SourceRef; orientation?: unknown; parent?: string; direction?: string; edge?: string };
  [k: string]: unknown;
}
interface SourceRef { document: string; tab: string; part?: string | null; configuration?: string | null; flat?: boolean; display_state?: string | null }

// ------------------------------------------------------------------ helpers

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
/** Base64 of bytes, in Node and in browsers alike. */
function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const vec3 = (description: string): JsonSchema => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description });
const CONFIRM = { type: "boolean", description: "Set true only after the user agreed to this deletion" } as JsonSchema;
const TAB = (what: string) => str(`${what} tab: its id or name`);

const DOF_ENUM = ["tx", "ty", "tz", "rx", "ry", "rz"];
const LIMIT_SCHEMA: JsonSchema = obj({
  dof: { type: "string", enum: DOF_ENUM, description: "Which freedom (default the mate's primary one: rz for revolute, tz for slider)" },
  min: { type: "number", description: "Lowest value: degrees for rotations, mm for slides" },
  max: { type: "number", description: "Highest value" },
});
const END_SCHEMA: JsonSchema = {
  anyOf: [
    { type: "string", minLength: 1, description: "An existing connector id (from add_mate_connector or get_assembly)" },
    obj({
      instance: str("Instance id or name"),
      ref: str('A face or edge of that part ("face:…", "edge:…" from find_faces / find_edges on its Component): a planar face gives its centre and outward normal, a round face or circular edge its axis, a straight edge its middle and direction'),
      origin: vec3("Connector origin in mm, in the part's own coordinates (or the assembly's with world: true)"),
      z_axis: vec3("Connector Z axis: what a revolute turns about, a slider moves along; default +Z"),
      x_axis: vec3("Connector X axis, at right angles to Z (fixes rotation about Z); default chosen"),
      world: { type: "boolean", description: "origin and axes are assembly (world) coordinates at the instance's current pose" },
      offset: vec3("Move the connector by this much along its own X, Y, Z (mm)"),
      flip_z: { type: "boolean", description: "Reverse the connector's Z axis" },
    }, ["instance"]),
  ],
  description: "One side of the mate: a connector id, or { instance, ref } on geometry, or { instance, origin, z_axis, x_axis } by numbers",
};

const nowId = (host: DocHost, prefix: string) => host.newId(prefix);

/** R7-B: a sheet's height in mm (gc-drawing's sizes; landscape unless it says otherwise). */
function sheetHeight(s: { [k: string]: unknown }): number {
  const sizes: Record<string, [number, number]> = { a4: [297, 210], a3: [420, 297], a2: [594, 420], a1: [841, 594], a0: [1189, 841], ansi_a: [279.4, 215.9], ansi_b: [431.8, 279.4], ansi_c: [558.8, 431.8], ansi_d: [863.6, 558.8], ansi_e: [1117.6, 863.6] };
  const custom = (s.size as { custom?: { w: number; h: number } } | undefined)?.custom;
  const [w, h] = custom ? [custom.w, custom.h] : sizes[String(s.size)] ?? [420, 297];
  return s.landscape === false ? w : h;
}

function orderedTabs(doc: Document): Tab[] {
  return Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
}

const TYPE_WORDS: Record<string, string> = { part_studio: "Component", assembly: "Assembly", drawing: "Drawing", bom: "BOM", scad: "OpenSCAD", sim: "Simulation" };

export function findTab(doc: Document, key: unknown, type?: string | string[]): { tab?: Tab; error?: string } {
  const types = type ? (Array.isArray(type) ? type : [type]) : null;
  const tabs = orderedTabs(doc);
  const pool = types ? tabs.filter((t) => types.includes(t.kind.type)) : tabs;
  const what = types ? types.map((t) => TYPE_WORDS[t] ?? t).join(" or ") : "tab";
  if (typeof key !== "string" || !key.trim()) {
    if (pool.length === 1) return { tab: pool[0] };
    return { error: `Say which ${what}: ${pool.map((t) => `${t.name} (${t.id})`).join(", ") || "there is none yet"}.` };
  }
  const k = key.trim();
  const t = doc.tabs[k] ?? tabs.find((x) => x.name.toLowerCase() === k.toLowerCase());
  if (t && (!types || types.includes(t.kind.type))) return { tab: t };
  if (t) return { error: `${t.name} is a ${TYPE_WORDS[t.kind.type] ?? t.kind.type} tab, not ${/^[AEIOU]/.test(what) ? "an" : "a"} ${what}.` };
  const hint = didYouMean(k, tabs.map((x) => x.name));
  return { error: `No tab ${show(key)}${hint ? `; did you mean ${show(hint)}?` : ""}. ${TYPE_WORDS[types?.[0] ?? ""] ?? "Tab"}s: ${pool.map((x) => `${x.name} (${x.id})`).join(", ") || "none yet"}.` };
}

const collectionsOf = (t: Tab): Record<string, Record<string, unknown>> => ("collections" in t.kind ? (t.kind.collections ?? {}) : {}) as Record<string, Record<string, unknown>>;

/** "Part 1 (2)": copies numbered in brackets (the Assembly tab's rule). */
function copyName(base: string, taken: readonly string[]): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let n = 2; ; n++) if (!set.has(`${base} (${n})`)) return `${base} (${n})`;
}

function nextName(label: string, taken: readonly string[]): string {
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)$`);
  let n = 0;
  for (const t of taken) {
    const m = re.exec(t);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${label} ${n + 1}`;
}

function byIdOrName<T extends { id: string; name?: string }>(items: Record<string, T>, key: unknown, what: string): { item?: T; error?: string } {
  const list = Object.values(items);
  if (typeof key !== "string" || !key.trim()) return { error: `${what} is required` };
  const k = key.trim();
  if (items[k]) return { item: items[k] };
  // A name two items share must not quietly pick one: a mate bound to the wrong copy leaves the other floating. When
  // only one of them is live (the rest suppressed), the name means that one.
  const lk = k.toLowerCase();
  const exact = list.filter((x) => (x.name ?? "").toLowerCase() === lk);
  const named = exact.length ? exact : list.filter((x) => (x.name ?? "").toLowerCase().replace(/ <(\d+)>$/, " ($1)") === lk);
  if (named.length === 1) return { item: named[0] };
  if (named.length > 1) {
    const live = named.filter((x) => !(x as { suppressed?: boolean }).suppressed);
    if (live.length === 1) return { item: live[0] };
    return { error: `${named.length} ${what}s are named ${show(key)}: ${named.map((x) => `${x.id}${(x as { suppressed?: boolean }).suppressed ? " (suppressed)" : ""}`).join(", ")}. Give the id instead.` };
  }
  const hint = didYouMean(k, list.map((x) => x.name ?? x.id));
  return { error: `No ${what} ${show(key)}${hint ? `; did you mean ${show(hint)}?` : ""}. ${what[0].toUpperCase()}${what.slice(1)}s: ${list.slice(0, 40).map((x) => `${x.name ?? x.id} (${x.id})`).join(", ") || "none yet"}.` };
}

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const unitOfDof = (d: Dof) => (d.startsWith("r") ? "°" : " mm");

// ------------------------------------------------------------------ engine

export interface DocEngine {
  tools(): ToolDef[];
}

export function createDocEngine(host: DocHost): DocEngine {
  const regenCache = new Map<string, Promise<RegenView | null>>();
  const regenOf = (tab: string, cfg?: string | null) => {
    // Keyed by what the rebuild depends on, so an engine kept across changes (the in-app assistant) never reads stale geometry.
    const d = host.doc();
    const k = `${tab}\u0001${cfg ?? ""}\u0001${JSON.stringify(d.tabs[tab]?.kind ?? null)}\u0001${JSON.stringify(d.variables ?? {})}`;
    let p = regenCache.get(k);
    if (!p) {
      p = host.regenTab(tab, cfg ?? null);
      regenCache.set(k, p);
    }
    return p;
  };

  async function commit(op: Op, label: string, extra: Record<string, unknown> = {}): Promise<ToolResult> {
    const out = await host.apply(op, { kind: "other", label });
    if (!out.ok) return { ok: false, error: out.error };
    return { ok: true, summary: label, ...extra };
  }
  const batch = (ops: Op[]): Op => (ops.length === 1 ? ops[0] : { op: "batch", ops });
  const entry = (tab: string, collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab, collection, id, value });

  // ---------------------------------------------------------------- assembly helpers

  function asmTab(key: unknown): { tab?: Tab; data?: AssemblyData; error?: string } {
    const { tab, error } = findTab(host.doc(), key, "assembly");
    if (!tab) return { error };
    return { tab, data: assemblyData(collectionsOf(tab)) };
  }

  /**
   * The assembly with its attached connectors followed onto the parts as they are rebuilt now (R5F-04), the way the
   * Assembly tab does each time a part regenerates: connectors whose face or edge moved are written back with the
   * instances the mates then move, as one change, before the tool runs. Incomplete recipes from older MCP mates are
   * completed on the way (repairedAttach). Read-only documents get the followed assembly in memory only.
   */
  /** What the last liveAsm followed, reported with the tool's result. */
  let lastFollowed: Record<string, unknown> | null = null;
  async function liveAsm(key: unknown): Promise<{ tab?: Tab; data?: AssemblyData; followed?: Record<string, unknown>; error?: string }> {
    const first = asmTab(key);
    if (!first.tab || !first.data) return first;
    const d = first.data;
    const instOf = (id: string) => d.instances[id];
    const bodies = new Map<string, BodyView | null>();
    // A sub-assembly child's own connector (subconn:…) is read from that child's assembly, not found on a face.
    const viaFace = (c: Connector) => ![c.ref, c.attach?.ref].some((r) => typeof r === "string" && r.startsWith(SUBCONN_PREFIX));
    for (const c of Object.values(d.connectors)) {
      if (!(c.attach || c.ref) || !viaFace(c) || bodies.has(c.instance)) continue;
      const inst = instOf(c.instance);
      bodies.set(c.instance, inst ? (await partBody(inst)).body ?? null : null);
    }
    if (!bodies.size) return first;
    const changes = followConnectors(Object.fromEntries(Object.entries(d.connectors).filter(([, c]) => viaFace(c))), (id) => (bodies.has(id) ? bodies.get(id) : undefined));
    const real = changes.filter((x) => x.kind !== "lost");
    const lost = changes.filter((x) => x.kind === "lost").map((x) => x.connector);
    if (!real.length) {
      if (lost.length) lastFollowed = { lost: lost.map((c) => connectorLabel(d, c)) };
      return lost.length ? { ...first, followed: lastFollowed ?? undefined } : first;
    }
    const connectors = { ...d.connectors, ...Object.fromEntries(real.map((x) => [x.connector.id, x.connector as Connector])) };
    let d2: AssemblyData = { ...d, connectors };
    // The joints keep their values through a design change: they are held where they were while the parts move onto
    // the followed connectors (a plain solve would let a longer arm settle at other angles).
    const r0 = solve(d);
    const joints = jointMates(d);
    let r: AssemblySolve | { error: string } = { error: "" };
    if (!("error" in r0) && joints.length && host.assembly?.drive) {
      const held = jointValues(d, r0);
      try {
        r = host.assembly.drive(solverInput(d2), joints.map((m) => ({ mate: m.id, value: held[m.id] ?? 0 })));
        if (r.status === "conflicting") r = { error: "conflicting" };
      } catch (e) {
        r = { error: String(e) };
      }
    }
    if ("error" in r) r = solve(d2);
    const moved = !("error" in r) ? movedOps(first.tab.id, d2, r) : { ops: [], names: [] };
    const followed: Record<string, unknown> = {
      connectors: real.filter((x) => x.kind === "moved").map((x) => `${connectorLabel(d, x.connector)}${x.moved_mm ? ` (${x.moved_mm} mm)` : " (turned)"}`),
      ...(real.some((x) => x.repaired) ? { repaired: real.filter((x) => x.repaired).map((x) => connectorLabel(d, x.connector)) } : {}),
      ...(moved.names.length ? { instances_moved: moved.names.length > 24 ? [...moved.names.slice(0, 24), `and ${moved.names.length - 24} more`] : moved.names } : {}),
      ...(lost.length ? { lost: lost.map((c) => connectorLabel(d, c)) } : {}),
    };
    if (!("error" in r)) d2 = { ...d2, instances: Object.fromEntries(Object.values(d2.instances).map((i) => [i.id, r.transforms[i.id] ? { ...i, transform: r.transforms[i.id] } : i])) };
    lastFollowed = followed;
    const why = host.readOnlyReason?.();
    if (why) {
      lastFollowed = { ...followed, saved: false, note: "Read-only: the connectors were followed for this answer only." };
      return { tab: first.tab, data: d2, followed: lastFollowed };
    }
    const ops = [...real.map((x) => entry(first.tab!.id, "connectors", x.connector.id, x.connector)), ...moved.ops];
    const out = await host.apply(batch(ops), { kind: "other", label: `${first.tab.name}: connectors followed the parts' geometry` });
    if (!out.ok) return { tab: first.tab, data: d2, followed: { ...followed, saved: false, error: out.error } };
    const again = asmTab(first.tab.id);
    return { tab: again.tab, data: again.data, followed };
  }

  /** "J2 B (Upper arm)": a connector by the mate that uses it. */
  function connectorLabel(d: AssemblyData, c: Pick<Connector, "id" | "instance">): string {
    const m = Object.values(d.mates).find((x) => x.a === c.id || x.b === c.id || x.c === c.id);
    const side = m ? (m.a === c.id ? "A" : m.b === c.id ? "B" : "C") : "";
    return `${m ? `${m.name} ${side}` : c.id} (${d.instances[c.instance]?.name ?? c.instance})`;
  }

  /** Assembly tabs here, and (when the host can read them) in other documents at their versions. */
  const readAsm: AsmReader = async (ref) => {
    if (!isLinkedRef(ref)) return asmDataIn(host.doc(), ref.tab);
    const other = host.linkedDoc ? await host.linkedDoc(ref.document, ref.version ?? null).catch(() => null) : null;
    return other ? asmDataIn(other, ref.tab) : null;
  };
  /** The host's assembly, for cycle checks: what it is called and where it lives. */
  const hostAsm = (tab: Tab) => ({ document: host.doc().id, tab: tab.id, name: tab.name });

  /**
   * A sub-assembly as one body (subassembly.ts): its parts at every depth, in its own frame, faces and edges named
   * with their child (`face:…~arm.servo`). Parts of other documents are not rebuilt here, so they add no faces.
   */
  async function subassemblyBody(inst: Pick<Instance, "source" | "name">): Promise<{ body?: BodyView; error?: string }> {
    const exp = await expandSubassembly(inst.source as AsmSource, readAsm);
    if (!exp.ok) return { error: `${inst.name}: ${exp.error}` };
    const leaves = await Promise.all(exp.leaves.map(async (leaf) => {
      if (isLinkedRef(leaf.source)) return { leaf, body: null };
      const regen = await regenOf(leaf.source.tab, leaf.source.configuration ?? null).catch(() => null);
      return { leaf, body: regen?.bodies.find((b) => b.id === leaf.source.part) ?? null };
    }));
    if (!leaves.some((l) => l.body)) return { error: `${inst.name}: none of its parts could be rebuilt here.` };
    return { body: mergeBodyViews<BodyView>(exp.name, leaves) };
  }

  /** A part linked from another document (the Assembly tab's crossDoc.ts rule: it carries a `version` key). */
  const linkedPart = (src: Instance["source"]) => src.version !== undefined && !!src.document && src.document !== host.doc().id;
  const linkedRegenCache = new Map<string, Promise<RegenView | null>>();
  /** The rebuild a source's part comes from: this document's Component, or the other document's. */
  function regenOfSource(src: Instance["source"]): Promise<RegenView | null> {
    if (!linkedPart(src)) return regenOf(src.tab, src.configuration ?? null);
    const k = `${src.document}@${src.version ?? "workspace"}/${src.tab}/${src.configuration ?? ""}`;
    let p = linkedRegenCache.get(k);
    if (!p) {
      p = host.linkedRegen ? host.linkedRegen(src.document, src.version ?? null, src.tab, src.configuration ?? null).catch(() => null) : Promise.resolve(null);
      linkedRegenCache.set(k, p);
    }
    return p;
  }
  /** The Component tab a source names, in this document or the linked one. */
  async function tabOfSource(src: Instance["source"]): Promise<Tab | undefined> {
    if (!linkedPart(src)) return host.doc().tabs[src.tab];
    const other = host.linkedDoc ? await host.linkedDoc(src.document, src.version ?? null).catch(() => null) : null;
    return other?.tabs[src.tab];
  }

  async function partBody(inst: Pick<Instance, "source" | "name" | "kind">): Promise<{ body?: BodyView; error?: string }> {
    if (inst.kind === "assembly") return subassemblyBody(inst);
    const regen = await regenOfSource(inst.source);
    if (!regen) return { error: linkedPart(inst.source) ? `${inst.name} comes from ${inst.source.document_name || "another document"}, which can't be rebuilt here (no access, or no kernel).` : "This server has no geometry kernel, so parts cannot be measured." };
    const ps = await tabOfSource(inst.source);
    const bodies = withPartNames(regen.bodies, ps?.kind.type === "part_studio" ? ps.kind : null);
    const body = bodies.find((b) => b.id === inst.source.part);
    if (!body) return { error: `${inst.name}'s part ${show(inst.source.part)} is not in ${ps?.name ?? inst.source.tab} any more; parts there: ${bodies.map((b) => `${b.name} (${b.id})`).join(", ") || "none"}.` };
    return { body };
  }

  function solve(d: AssemblyData, over: Parameters<typeof solverInput>[1] = {}): AssemblySolve | { error: string } {
    if (!host.assembly) return { error: "The assembly solver is not available here." };
    try {
      return host.assembly.solve(solverInput(d, over));
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  /** Instances the solve moved, as set_entry ops that keep their new poses. */
  function movedOps(tab: string, d: AssemblyData, r: AssemblySolve): { ops: Op[]; names: string[] } {
    const ops: Op[] = [];
    const names: string[] = [];
    for (const i of Object.values(d.instances)) {
      const t = r.transforms[i.id];
      if (t && !sameTransform(t, i.transform, 1e-7)) {
        ops.push(entry(tab, "instances", i.id, { ...i, transform: t }));
        names.push(i.name);
      }
    }
    return { ops, names };
  }

  function solveSummary(d: AssemblyData, r: AssemblySolve, focus?: string[]): Record<string, unknown> {
    const dofOf = (id: string) => (d.instances[id]?.fixed ? "fixed" : r.instance_dof?.[id]);
    return {
      status: r.status,
      summary: solveWords(r),
      dof: r.dof,
      ...(focus ? { instance_dof: Object.fromEntries(focus.map((id) => [d.instances[id]?.name ?? id, dofOf(id)])) } : {}),
      ...(r.warnings?.length ? { warnings: r.warnings } : {}),
    };
  }

  /**
   * A connector from a mate end: an existing one, or a new one on geometry or by numbers. One on geometry is made
   * by the shared resolver (connectorAttach.ts) from the recipe it stores, so the app finds exactly this frame again.
   */
  async function connectorFor(d: AssemblyData, spec: unknown, path: string): Promise<{ connector?: Connector; isNew?: boolean; body?: BodyView; error?: string }> {
    if (typeof spec === "string") {
      const c = d.connectors[spec];
      if (c) return { connector: c, isNew: false };
      return { error: `${path}: no connector ${show(spec)}; give { instance, ref } or { instance, origin, z_axis } to make one` };
    }
    const s = spec as { instance: string; ref?: string; origin?: number[]; z_axis?: number[]; x_axis?: number[]; world?: boolean; offset?: number[]; flip_z?: boolean };
    const { item: inst, error } = byIdOrName(d.instances, s.instance, "instance");
    if (!inst) return { error: `${path}.instance: ${error}` };
    const id = nowId(host, "c");
    const off = s.offset && s.offset.some((v) => v !== 0) ? (s.offset.slice(0, 3) as Vec3) : undefined;
    if (s.ref?.startsWith(SUBCONN_PREFIX)) {
      if (inst.kind !== "assembly") return { error: `${path}.ref: ${show(s.ref)} names a sub-assembly child's connector, and ${inst.name} is not a sub-assembly` };
      const exp = await expandSubassembly(inst.source as AsmSource, readAsm);
      const c = exp.ok ? exp.connectors.find((x) => x.ref === s.ref) : undefined;
      if (!c) return { error: `${path}.ref: ${inst.name} has no child connector ${show(s.ref)}${exp.ok ? `; it has ${exp.connectors.map((x) => x.ref).join(", ") || "none"}` : `: ${exp.error}`}` };
      return { connector: { id, instance: inst.id, origin: c.origin, x_axis: c.x_axis, z_axis: c.z_axis, ref: c.ref, attach: { ref: c.ref } }, isNew: true };
    }
    if (s.ref) {
      if (s.origin) return { error: `${path}: give ref or origin, not both` };
      const { body, error: bodyError } = await partBody(inst);
      if (!body) return { error: `${path}: ${bodyError}` };
      const ref = s.ref.trim();
      if (ref.startsWith("face:")) {
        if (!body.faces.some((f) => f.ref === ref)) return { error: `${path}.ref: ${inst.name} has no face ${show(ref)}; find its faces with find_faces tab ${show(inst.source.tab)}${inst.source.configuration ? ` (configuration ${inst.source.configuration})` : ""}. Some: ${body.faces.slice(0, 8).map((f) => `${f.ref} (${f.type})`).join(", ")}` };
      } else if (ref.startsWith("edge:")) {
        if (!body.edges.some((e) => e.ref === ref && e.points)) return { error: `${path}.ref: ${inst.name} has no usable edge ${show(ref)}; find its edges with find_edges tab ${show(inst.source.tab)}` };
      } else {
        return { error: `${path}.ref: ${show(ref)} is not a face or edge ref` };
      }
      // The recipe goes with the frame, so the connector follows its face or edge when the part changes (F22).
      let x: Vec3 | undefined;
      if (s.x_axis) x = norm(s.world ? rotateM(invRigid(inst.transform), s.x_axis) : s.x_axis);
      const attach: ConnectorAttach = { ref, ...(s.flip_z ? { flip: true } : {}), ...(off ? { offset: off } : {}), ...(x ? { x: round3(x) } : {}) };
      const r = resolveAttach({ origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1], attach }, body);
      if (r.state !== "ok") return { error: `${path}.ref: no connector can be placed on ${show(ref)} of ${inst.name}` };
      return { connector: { id, instance: inst.id, origin: r.frame.origin, x_axis: r.frame.x, z_axis: r.frame.z, ref, attach }, isNew: true, body };
    }
    const z = norm(s.z_axis ?? [0, 0, 1]);
    let origin: Vec3 = (s.origin ?? [0, 0, 0]) as Vec3;
    let zz = z;
    let x = orthoX(z, s.x_axis);
    if (s.world) {
      const inv = invRigid(inst.transform);
      origin = applyM(inv, origin);
      zz = norm(rotateM(inv, z));
      x = norm(rotateM(inv, x));
    }
    let frame: Frame3 = { origin, x, z: zz };
    if (off) {
      const y = cross(frame.z, frame.x);
      frame = { ...frame, origin: [0, 1, 2].map((k) => frame.origin[k] + frame.x[k] * off[0] + y[k] * off[1] + frame.z[k] * off[2]) as Vec3 };
    }
    if (s.flip_z) frame = { ...frame, z: [-frame.z[0], -frame.z[1], -frame.z[2]] };
    return { connector: { id, instance: inst.id, origin: round3(frame.origin), x_axis: round3(frame.x), z_axis: round3(frame.z) }, isNew: true };
  }

  function limitsOf(kind: string, raw: unknown, path: string): { limits?: MateLimit[]; error?: string } {
    if (raw == null) return { limits: [] };
    const info = mateKind(kind)!;
    const list = Array.isArray(raw) ? raw : [raw];
    const out: MateLimit[] = [];
    for (const [i, l] of (list as { dof?: Dof; min?: number; max?: number }[]).entries()) {
      const dof = l.dof ?? info.measurable[0];
      if (!dof || !info.measurable.includes(dof)) return { error: `${path}[${i}]: a ${info.label.toLowerCase()} mate ${info.measurable.length ? `can limit ${info.measurable.join(", ")}` : "has nothing to limit"}` };
      if (l.min == null && l.max == null) return { error: `${path}[${i}]: give min, max or both` };
      if (l.min != null && l.max != null && l.min > l.max) return { error: `${path}[${i}]: min ${l.min} is above max ${l.max}` };
      out.push({ dof, ...(l.min != null ? { min: l.min } : {}), ...(l.max != null ? { max: l.max } : {}) });
    }
    return { limits: out };
  }

  const mateRow = (d: AssemblyData, m: Mate, r?: AssemblySolve | null) => {
    const ca = d.connectors[m.a], cb = d.connectors[m.b];
    const mr = r?.mates.find((x) => x.id === m.id);
    return {
      id: m.id, name: m.name, kind: m.kind,
      a: ca ? d.instances[ca.instance]?.name : m.a, b: cb ? d.instances[cb.instance]?.name : m.b,
      ...(m.limits?.length ? { limits: m.limits } : {}),
      ...(m.suppressed ? { suppressed: true } : {}),
      ...(m.flip ? { flip: true } : {}),
      ...(m.angle_offset ? { angle: m.angle_offset } : {}),
      ...(m.rotation_offset?.some((v) => v) ? { rotation: m.rotation_offset } : {}),
      ...(m.offset?.some((v) => v) ? { offset: m.offset } : {}),
      ...(mr ? { status: mr.status, ...(mr.values?.length ? { values: Object.fromEntries(mr.values.map((v) => [v.dof, r3(v.value)])) } : {}), ...(mr.message ? { message: mr.message } : {}) } : {}),
    };
  };

  async function worldBox(inst: Instance): Promise<Box | null> {
    const { body } = await partBody(inst);
    return body?.bbox ? boxMoved(body.bbox, inst.transform) : null;
  }

  /** A pose from position / rotate / transform arguments, on top of `base`. */
  function poseFrom(args: Record<string, unknown>, base: M16): { pose?: M16; error?: string } {
    if (Array.isArray(args.transform)) {
      const t = args.transform as number[];
      if (t.length !== 16) return { error: "transform: 16 numbers, a row-major 4×4 matrix" };
      return { pose: t };
    }
    let pose = [...base];
    if (Array.isArray(args.x_axis) || Array.isArray(args.z_axis)) {
      const z = (args.z_axis as number[] | undefined) ?? [pose[2], pose[6], pose[10]];
      const x = (args.x_axis as number[] | undefined) ?? orthoX(z);
      pose = poseFromAxes(x, z, [pose[3], pose[7], pose[11]]);
    }
    for (const r of (args.rotate ?? []) as { axis: string | number[]; deg: number }[]) {
      const axis = typeof r.axis === "string" ? ({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } as Record<string, number[]>)[r.axis.toLowerCase().replace(/^[+-]/, "")] : r.axis;
      if (!axis) return { error: `rotate: axis ${show(r.axis)} is not x, y, z or [x, y, z]` };
      const t = [pose[3], pose[7], pose[11]];
      pose = mulM(rotationM(axis, r.deg), [...pose.slice(0, 3), 0, ...pose.slice(4, 7), 0, ...pose.slice(8, 11), 0, 0, 0, 0, 1]);
      pose[3] = t[0];
      pose[7] = t[1];
      pose[11] = t[2];
    }
    if (Array.isArray(args.position)) {
      const p = args.position as number[];
      pose[3] = p[0];
      pose[7] = p[1];
      pose[11] = p[2];
    }
    return { pose };
  }

  const POSE_ARGS: Record<string, JsonSchema> = {
    position: vec3("Where the part's origin goes in the assembly, mm"),
    rotate: { type: "array", items: obj({ axis: { type: ["string", "array"], description: '"x", "y", "z" or [x, y, z]' }, deg: { type: "number" } }, ["axis", "deg"]), description: "Rotations about world axes through the part's origin, applied in order" },
    x_axis: vec3("World direction of the part's X axis (with z_axis: orient by axes instead of rotations)"),
    z_axis: vec3("World direction of the part's Z axis"),
    transform: { type: "array", items: { type: "number" }, minItems: 16, maxItems: 16, description: "Or the whole pose: a row-major 4×4 matrix" },
  };

  // ---------------------------------------------------------------- drawing helpers

  function drawingTab(key: unknown): { tab?: Tab; drawing?: DrawingDoc; error?: string } {
    const { tab, error } = findTab(host.doc(), key, "drawing");
    if (!tab) return { error };
    const c = collectionsOf(tab);
    const settings = (c.settings?.main ?? {}) as Record<string, unknown>;
    const sheets = Object.values((c.sheets ?? {}) as Record<string, Sheet>).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
    return { tab, drawing: { ...settings, sheets } };
  }

  /** Preserves sheet `order` keys across Rust gc-drawing round-trips (gc-drawing's Sheet struct does not carry `order`). */
  function preserveSheetOrders<T extends { sheets: { id: string; order?: string }[] }>(before: { sheets: { id: string; order?: string }[] }, after: T): T {
    const orders = new Map(before.sheets.map((s) => [s.id, s.order]));
    return {
      ...after,
      sheets: after.sheets.map((s) => {
        const ord = s.order || orders.get(s.id);
        return ord ? { ...s, order: ord } : s;
      }),
    };
  }

  /** A display state of assembly `asm` by id or name, or an error naming those there are. */
  function displayStateOf(asm: Tab, key: unknown): { id?: string | null; error?: string } {
    if (typeof key !== "string") return { id: null };
    const states = Object.values((collectionsOf(asm).display_states ?? {}) as Record<string, { id: string; name?: string }>);
    const hit = states.find((d) => d.id === key) ?? states.find((d) => (d.name ?? "").toLowerCase() === key.toLowerCase());
    return hit ? { id: hit.id } : { error: `display_state: ${asm.name} has no display state ${show(key)}; it has ${states.map((d) => d.name || d.id).join(", ") || "none"}.` };
  }
  /** create_drawing of an Assembly: views of every instance where it is placed, from the server's kernel. */
  async function createAssemblyDrawing(args: Record<string, unknown>): Promise<ToolResult> {
    const doc = host.doc();
    const { tab: asm, error } = findTab(doc, args.assembly, "assembly");
    if (!asm) return { ok: false, error: `assembly: ${error}` };
    if (!Object.keys(collectionsOf(asm).instances ?? {}).length) return { ok: false, error: `${asm.name} has no parts yet; insert some with add_instance first.` };
    const ds = displayStateOf(asm, args.display_state);
    if (ds.error) return { ok: false, error: ds.error };
    const exploded = typeof args.exploded === "string" && args.exploded !== "none" ? args.exploded : null;
    const tabs = orderedTabs(doc);
    const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : copyName(`Drawing of ${asm.name}`, tabs.map((t) => t.name));
    const standard = args.standard === "ansi" ? "ansi" : "iso";
    const sheetId = nowId(host, "s");
    const initialOrder = host.orderKeyBetween(null, null);
    const sheet: Sheet = {
      id: sheetId, name: "Sheet 1", order: initialOrder, size: (args.size as string) ?? "a3", landscape: true,
      projection: standard === "ansi" ? "third_angle" : "first_angle", title_block: { title: asm.name, sheet: "" }, views: [], annotations: [],
    };
    let drawing: DrawingDoc = { standard, sheets: [sheet] };
    const source: SourceRef = { document: doc.id, tab: asm.id, part: null, configuration: null, ...(ds.id ? { display_state: ds.id } : {}) };
    try {
      // The exploded box, so the layout leaves room for the parts' travel.
      const { bboxes } = await host.drawingViews!(drawing, null, [{ ...source, ...(exploded ? { exploded } : {}) }]);
      if (!bboxes[0]) return { ok: false, error: `${asm.name} has no solid geometry to draw: its parts have no solids, or the display state hides them all.` };
      drawing = preserveSheetOrders(drawing, host.drawing!.autoLayout(drawing, sheetId, source, bboxes[0], Array.isArray(args.views) ? (args.views as string[]) : null).drawing);
    } catch (e) {
      return { ok: false, error: `The views could not be laid out: ${e instanceof Error ? e.message : String(e)}` };
    }
    // Derived views inherit the base views' explode state.
    if (exploded) drawing = { ...drawing, sheets: drawing.sheets.map((s) => ({ ...s, views: s.views.map((v) => (v.kind.type === "base" ? { ...v, exploded } : v)) })) };
    let dims = { added: 0, callouts: 0 };
    if (args.auto_dimension === true) {
      const r = await dimensionSheet(drawing, sheetId);
      if ("error" in r) return { ok: false, error: r.error };
      drawing = preserveSheetOrders(drawing, r.drawing);
      dims = { added: r.added, callouts: r.callouts };
    }
    const { sheets, ...settings } = drawing;
    const id = nowId(host, "drw");
    const s = sheets[0].order ? sheets[0] : { ...sheets[0], order: initialOrder };
    const layoutWarnings = await sheetLayoutWarnings(drawing, s);
    return commit({ op: "create_tab", tab: { id, name, order: host.orderKeyBetween(tabs.at(-1)?.order ?? null, null), kind: { type: "drawing", collections: { settings: { main: settings }, sheets: { [s.id]: s } } } } }, `Added drawing ${name}`, {
      tab: { id, name },
      sheet: { id: s.id, size: s.size, scale: (s.title_block as Record<string, unknown> | undefined)?.scale },
      views: s.views.map((v) => ({ id: v.id, kind: v.kind.type, ...(v.kind.orientation ? { orientation: v.kind.orientation } : {}), ...(v.kind.direction ? { direction: v.kind.direction } : {}) })),
      ...(exploded ? { exploded } : {}),
      dimensions: dims.added,
      ...(layoutWarnings.length ? { layout_warnings: layoutWarnings } : {}),
      next: "add_balloons on a view numbers the parts from the assembly's BOM",
    });
  }

  function needDrawing(): string | null {
    if (!host.drawing) return "The drawing engine is not available here.";
    if (!host.drawingViews) return "Drawings need a Thrivima server with a geometry kernel.";
    return null;
  }

  /** Overall, diameter and location dimensions plus hole callouts on every orthographic view of a sheet. */
  async function dimensionSheet(drawing: DrawingDoc, sheetId: string, only?: string): Promise<{ drawing: DrawingDoc; added: number; callouts: number } | { error: string }> {
    const geo = await host.drawingViews!(drawing, sheetId, []);
    let d = drawing;
    let added = 0;
    let callouts = 0;
    const sheet = d.sheets.find((s) => s.id === sheetId)!;
    for (const v of sheet.views) {
      if (only && v.id !== only) continue;
      const iso = v.kind.type === "projected" && (v.kind.direction ?? "").includes("_");
      const pictorial = v.kind.type === "base" && (v.kind.orientation === "isometric" || v.kind.orientation === "dimetric");
      if (!only && (iso || pictorial)) continue;
      if (!geo.views[v.id]) continue;
      try {
        // Again on a view replaces its automatic dimensions rather than stacking a second set.
        const cur = d.sheets.find((s) => s.id === sheetId)!;
        const cleared = { ...d, sheets: d.sheets.map((s) => (s.id === sheetId ? { ...cur, annotations: cur.annotations.filter((a) => !(a.id.startsWith(`${v.id}_auto_`) || (a.type === "hole_callout" && a.view === v.id && String(a.id).startsWith("hc_auto")))) } : s)) };
        const r = host.drawing!.autoDimension(cleared, sheetId, v.id, geo.views, { holes: geo.holes?.[v.id] ?? [], thread_notes: geo.thread_notes?.[v.id] ?? [] });
        d = preserveSheetOrders(cleared, r.drawing);
        added += r.added.length;
      } catch (e) {
        return { error: `Auto-dimension of ${v.id} failed: ${e instanceof Error ? e.message : String(e)}` };
      }
      const holes = geo.holes?.[v.id] ?? [];
      const placed = d.sheets.find((x) => x.id === sheetId)!.annotations.filter((a) => a.type === "hole_callout" && a.view === v.id).length;
      callouts += placed;
      // Kernels that do not place callouts themselves get them here, as the Drawing tab's Hole callouts command does.
      if (holes.length && !placed) {
        const s = d.sheets.find((x) => x.id === sheetId)!;
        const sc = v.scale ?? 1;
        const anns = s.annotations.filter((a) => !(a.type === "hole_callout" && a.view === v.id));
        holes.forEach((hg, k) => {
          const at: [number, number] = [v.position[0] + sc * hg.center[0], v.position[1] + sc * hg.center[1]];
          anns.push({ type: "hole_callout", id: `hc_auto_${v.id}_${k}`, view: v.id, edge: hg.edge, count: hg.count, hole: hg.spec, position: [at[0] + 14, at[1] + 14] });
          callouts++;
        });
        d = { ...d, sheets: d.sheets.map((x) => (x.id === sheetId ? { ...s, annotations: anns } : x)) };
      }
    }
    return { drawing: d, added, callouts };
  }

  /** Title block MATERIAL, MASS, PART NUMBER… of the part or assembly a sheet's first base view shows, as the Drawing tab fills them (R5F-31). */
  async function titleProps(sheet: Sheet): Promise<Record<string, string>> {
    const base = sheet.views.find((v) => v.kind.type === "base" && v.kind.source);
    const src = base?.kind.source ?? null;
    const doc = host.doc();
    if (!src?.tab) return documentSheetProps(doc, src, []);
    const tab = doc.tabs[src.tab];
    if (tab?.kind.type === "assembly") {
      const bomProps: Record<string, Record<string, unknown>> = {};
      for (const t of orderedTabs(doc).filter((t) => t.kind.type === "bom").reverse()) {
        Object.assign(bomProps, (((t.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.properties ?? {}) as Record<string, Record<string, unknown>>));
      }
      const cache = new Map<string, RegenView | null>();
      const getRegen = async (tId: string, cfg: string | null) => {
        const k = `${tId}@${cfg ?? ""}`;
        if (!cache.has(k)) cache.set(k, await regenOf(tId, cfg).catch(() => null));
        return cache.get(k) ?? null;
      };
      const parts: PartInfo[] = [];
      const visited = new Set<string>();
      const walkAsm = async (asmId: string) => {
        if (visited.has(asmId)) return;
        visited.add(asmId);
        const asmTab = doc.tabs[asmId];
        if (!asmTab || asmTab.kind.type !== "assembly") return;
        const data = assemblyData(asmTab.kind.collections ?? {});
        for (const inst of Object.values(data.instances)) {
          if (inst.suppressed) continue;
          if (inst.kind === "assembly") {
            if (inst.source?.tab) await walkAsm(inst.source.tab);
            continue;
          }
          const stTab = inst.source?.tab;
          const partId = inst.source?.part;
          if (!stTab || !partId) continue;
          const rv = await getRegen(stTab, inst.source?.configuration ?? null);
          const body = rv?.bodies.find((b) => b.id === partId);
          if (body?.kind === "surface") continue;
          const psTab = doc.tabs[stTab];
          const studioMeta = psTab?.kind.type === "part_studio"
            ? ((psTab.kind.collections?.parts?.[partId] ?? {}) as { name?: string; material?: string; density?: number })
            : {};
          const key = `${stTab}:${partId}${inst.source?.configuration ? `@${inst.source.configuration}` : ""}`;
          parts.push({
            id: `${inst.id}:${partId}`,
            name: studioMeta.name ?? body?.name ?? inst.name,
            material: studioMeta.material,
            density: studioMeta.density,
            volume: body?.volume,
            bom: bomProps[key] ?? bomProps[`${stTab}:${partId}`],
          });
        }
      };
      await walkAsm(src.tab);
      return parts.length
        ? sheetProps({ tab: src.tab }, parts, tab.name, doc.name)
        : { name: tab.name, document: doc.name };
    }
    const regen = await regenOf(src.tab, src.configuration ?? null).catch(() => null);
    return documentSheetProps(doc, src, regen?.bodies ?? []);
  }

  const sheetOps = (tab: string, before: DrawingDoc, after: DrawingDoc): Op[] =>
    after.sheets.filter((s) => JSON.stringify(s) !== JSON.stringify(before.sheets.find((b) => b.id === s.id))).map((s) => entry(tab, "sheets", s.id, s));

  // ---------------------------------------------------------------- BOM helpers

  /**
   * The BOM of a BOM tab, built by the BOM tab's own builder (bomRows.ts): masses come from each source Part
   * Studio's volumes in its default configuration and the parts' materials, as the BOM tab computes them, so the
   * rows match the app's exactly (R5F-25).
   */
  /** Layout warnings on a freshly created sheet (`create_drawing` / `createAssemblyDrawing`), or empty when clean or headless. */
  async function sheetLayoutWarnings(drawing: DrawingDoc, s: Sheet): Promise<string[]> {
    if (!host.drawingViews || !s.views.length) return [];
    const geo = await host.drawingViews(drawing, s.id, []).catch(() => null);
    if (!geo) return [];
    const props = host.drawing?.displayList ? await titleProps(s).catch(() => ({} as Record<string, string>)) : {};
    const dl = host.drawing?.displayList?.(drawing, s.id, geo.views, props);
    return layoutProblems(s as unknown as DrawingSheet, geo as DrawingGeometry, drawing.standard, dl).map((p) => p.message);
  }

  async function generateBom(bomTab: string, view?: string, docOverride?: Document): Promise<{ bom?: Bom; error?: string; assembly?: string }> {
    if (!host.bom) return { error: "The BOM generator is not available here." };
    const doc = docOverride ?? host.doc();
    const first = bomRequest(doc, bomTab);
    if (!first) return { error: "The document has no Assembly for this BOM; make one with create_tab type assembly, or set the BOM's assembly." };
    // Other documents its linked sub-assemblies come from (each can link further: ask again after each round).
    const linked: Record<string, Document> = {};
    for (let round = 0; round < 8 && host.linkedDoc; round++) {
      const need = linkedNeeded(doc, first.assembly, linked);
      if (!need.length) break;
      for (const n of need) {
        const d = await host.linkedDoc(n.document, n.version).catch(() => null);
        // An empty stand-in, so one that can't be read is asked for once; its parts are left out with a warning.
        linked[linkedDocKey(n.document, n.version)] = d ?? ({ id: n.document, name: "", units: "mm", tabs: {} } as unknown as Document);
      }
    }
    const volumes: Record<string, number> = {};
    // Every (Component, configuration) used here, its sub-assemblies' included,
    // so configured parts (like fasteners) carry their own volumes in the BOM.
    for (const { tab: t, configuration: cfg } of partConfigsUsed(doc, first.assembly)) {
      const regen = await regenOf(t, cfg).catch(() => null);
      for (const b of regen?.bodies ?? []) {
        if (!b.volume) continue;
        if (cfg) volumes[`${t}:${b.id}@${cfg}`] = b.volume;
        else volumes[`${t}:${b.id}`] = b.volume;
      }
    }
    const built = bomRequest(doc, bomTab, { mass: computedMasses(doc, bomTab, volumes) }, linked)!;
    try {
      const options = view ? { ...built.options, view } : built.options;
      const bom = host.bom.generate(built.input, options);
      return { bom: built.warnings?.length ? { ...bom, warnings: [...(bom.warnings ?? []), ...built.warnings] } : bom, assembly: built.assembly };
    } catch (e) {
      return { error: e instanceof Error ? e.message : String(e) };
    }
  }

  // ---------------------------------------------------------------- document variables

  /** Components whose expressions use a document variable they do not shadow. */
  function docVariableUsers(name: string): string[] {
    const re = new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`);
    return orderedTabs(host.doc()).filter((t) => {
      if (t.kind.type !== "part_studio" || name in (t.kind.variables ?? {})) return false;
      const texts = [...Object.values(t.kind.variables ?? {}), ...Object.values(t.kind.configurations ?? {}).flatMap((c) => Object.values(c)), ...Object.values(t.kind.features).map((f) => JSON.stringify(f.params))];
      return texts.some((x) => re.test(x));
    }).map((t) => t.name);
  }

  // ---------------------------------------------------------------- the assembly tools' context (assemblyTools.ts)

  const ctx = {
    host: host as DocHost & AsmHostHooks,
    liveAsm, asmTab, solve, movedOps, commit, partBody, byIdOrName,
    regenHoles: async (tab: string, cfg: string | null) => (await regenOf(tab, cfg))?.holes ?? [],
  };

  // ---------------------------------------------------------------- tools

  const tools: ToolDef[] = [
    {
      name: "list_document_variables",
      description: "Document variables: shared by every Component (a Component variable of the same name shadows one), with their values and which Components use them.",
      parameters: obj({}),
      async run() {
        const vars = host.doc().variables ?? {};
        return {
          ok: true,
          variables: Object.entries(vars).map(([name, expr]) => {
            const r = host.evaluate?.(expr, vars);
            const users = docVariableUsers(name);
            return { name, expr, ...(r?.error ? { error: r.error } : r?.value != null ? { value: r.value, dim: r.dim } : {}), ...(users.length ? { used_by: users } : {}) };
          }),
        };
      },
    },
    {
      name: "set_document_variable",
      description: "Create or change a document-wide shared variable that every Component can use by name (\"hole_pitch\", \"hole_pitch / 2\"). A bare number is a length in the document unit unless unit says otherwise; an existing variable keeps its kind.",
      parameters: obj({
        name: { type: "string", pattern: VARIABLE_NAME.source, description: "A letter or _, then letters, digits or _" },
        value: { type: ["number", "string"], description: 'Value or expression: 31, "31 mm", "teeth * 2 mm / pi"' },
        unit: { type: "string", enum: ["length", "mm", "cm", "m", "in", "ft", "deg", "none"], description: "What a bare number is" },
      }, ["name", "value"]),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const vars = doc.variables ?? {};
        const name = String(args.name).replace(/^#/, "");
        let dim: "length" | "angle" | "scalar" = args.unit === "deg" ? "angle" : args.unit === "none" ? "scalar" : "length";
        if (args.unit == null && name in vars && host.evaluate) {
          const cur = host.evaluate(name, vars);
          if (!cur.error && (cur.dim === "angle" || cur.dim === "scalar")) dim = cur.dim;
        }
        const expr = exprText(args.value as number | string, dim, isLengthUnit(args.unit) ? args.unit : lengthUnitOf(doc));
        const r = host.evaluate?.(name, { ...vars, [name]: expr });
        if (r?.error) return { ok: false, error: `${name} = ${expr} does not evaluate: ${r.error}` };
        const shadowed = orderedTabs(doc).filter((t) => t.kind.type === "part_studio" && name in (t.kind.variables ?? {})).map((t) => t.name);
        const op: Op = { op: "set_doc_variable", name, expr };
        // Every Component that uses it is rebuilt with the new value first; a change that breaks a feature is not kept.
        const users = docVariableUsers(name).map((n) => orderedTabs(doc).find((t) => t.name === n)!.id);
        const broken = users.length && host.verifyTabs ? await host.verifyTabs(op, users) : [];
        if (broken.length) return { ok: false, error: `Not changed: the rebuild failed: ${broken.map((b) => `${b.name}: ${b.message}`).join("; ")}`, failures: broken };
        return commit(op, `${name in vars ? "Set" : "Added"} document variable ${name} = ${expr}`, {
          ...(users.length ? { rebuilt: users.map((id) => doc.tabs[id].name) } : {}),
          variable: { name, expr, ...(r?.value != null ? { value: r.value, dim: r.dim } : {}) },
          ...(shadowed.length ? { note: `${shadowed.join(", ")} ${shadowed.length === 1 ? "has" : "have"} a variable of the same name, which wins there.` } : {}),
        });
      },
    },
    {
      name: "delete_document_variable",
      description: "Remove a document variable. Refused while a Component uses it.",
      parameters: obj({ name: str("Variable name") }, ["name"]),
      mutates: true,
      async run(args) {
        const vars = host.doc().variables ?? {};
        const name = String(args.name).replace(/^#/, "");
        if (!(name in vars)) {
          const hint = didYouMean(name, Object.keys(vars));
          return { ok: false, error: `No document variable ${show(name)}${hint ? `; did you mean ${show(hint)}?` : ""}` };
        }
        const users = docVariableUsers(name);
        if (users.length) return { ok: false, error: `${name} is used in ${users.join(", ")}; change those first.` };
        return commit({ op: "set_doc_variable", name, expr: null }, `Removed document variable ${name}`);
      },
    },
    // ------------------------------------------------------------ tabs
    {
      name: "list_tabs",
      description: "The document's tabs in order: id, name and type (part_studio, assembly, drawing, bom, scad, sim), with what each holds.",
      parameters: obj({}),
      async run() {
        return {
          ok: true,
          tabs: orderedTabs(host.doc()).map((t) => {
            const c = collectionsOf(t);
            const counts = t.kind.type === "part_studio"
              ? { features: Object.keys(t.kind.features).length, variables: Object.keys(t.kind.variables ?? {}).length, configurations: Object.keys(t.kind.configurations ?? {}) }
              : t.kind.type === "assembly"
                ? { instances: Object.keys(c.instances ?? {}).length, mates: Object.keys(c.mates ?? {}).length }
                : t.kind.type === "drawing"
                  ? { sheets: Object.keys(c.sheets ?? {}).length }
                  : t.kind.type === "sim"
                    ? { props: Object.keys(c[SIM_COLLECTIONS.props] ?? {}).length, programs: Object.keys(c[SIM_COLLECTIONS.programs] ?? {}).length, runs: Object.keys(c[SIM_COLLECTIONS.runs] ?? {}).length }
                    : t.kind.type === "canvas"
                      ? { items: Object.keys(c.items ?? {}).length }
                      : {};
            // The view state an agent cannot see otherwise: a section on means some of the model is cut away on screen.
            const sec = t.kind.type === "part_studio" || t.kind.type === "assembly" ? activeSection(t) : null;
            const section = sec?.on ? { section: { on: true, removes_along: sectionPlane(sec).normal, constant: Math.round(sectionPlane(sec).constant * 1e4) / 1e4, scope: sec.scope.kind === "all" ? "all" : sec.scope.bodies } } : {};
            return { id: t.id, name: t.name, type: t.kind.type, ...counts, ...section };
          }),
        };
      },
    },
    {
      name: "create_tab",
      description: "Add a tab: a Component (then model in it with create_sketch and the add_<kind> tools, passing tab), an Assembly, a BOM (of an assembly), an OpenSCAD tab, a Simulation tab (create_sim binds & configures one), a Canvas ideation board, or an empty Drawing (create_drawing makes one with views). Goes at the end, or after another tab.",
      parameters: obj({
        type: { type: "string", enum: ["part_studio", "assembly", "drawing", "bom", "scad", "sim", "canvas"], description: "What kind of tab" },
        name: str("Tab name; default like \"Component 2\""),
        after: str("Put it after this tab (id or name)"),
        assembly: str("For a BOM or Simulation: the assembly it uses (default the first)"),
      }, ["type"]),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const type = String(args.type);
        const tabs = orderedTabs(doc);
        const label = { part_studio: "Component", assembly: "Assembly", drawing: "Drawing", bom: "BOM", scad: "OpenSCAD", sim: "Simulation", canvas: "Canvas" }[type] ?? type;
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName(label, tabs.map((t) => t.name));
        if (tabs.some((t) => t.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `There is already a tab named ${show(name)}; pick another name or use that tab.` };
        let order: string;
        if (typeof args.after === "string") {
          const { tab: after, error } = findTab(doc, args.after);
          if (!after) return { ok: false, error: `after: ${error}` };
          const next = tabs[tabs.indexOf(after) + 1];
          order = host.orderKeyBetween(after.order, next?.order ?? null);
        } else {
          order = host.orderKeyBetween(tabs.at(-1)?.order ?? null, null);
        }
        let kind: Tab["kind"];
        if (type === "part_studio") kind = { type: "part_studio", variables: {}, features: {} };
        else if (type === "scad") kind = { type: "scad", source: "" };
        else if (type === "bom") {
          const { tab: asm, error } = findTab(doc, args.assembly, "assembly");
          if (!asm && typeof args.assembly === "string") return { ok: false, error: `assembly: ${error}` };
          kind = { type: "bom", collections: asm ? { settings: { main: { assembly: asm.id } } } : {} };
        } else if (type === "sim") {
          if (typeof args.assembly === "string") {
            const { tab: asm, error } = findTab(doc, args.assembly, "assembly");
            if (!asm) return { ok: false, error: `assembly: ${error}` };
            kind = { type: "sim", collections: { [SIM_COLLECTIONS.config]: { main: normalizeSimConfig({ assembly_tab: asm.id }) } } };
          } else {
            kind = { type: "sim", collections: {} };
          }
        } else kind = { type: type as "assembly" | "drawing" | "canvas", collections: {} };
        const id = nowId(host, type === "part_studio" ? "ps" : type === "canvas" ? "cv" : type.slice(0, 3));
        return commit({ op: "create_tab", tab: { id, name, order, kind } }, `Added ${label} ${name}`, { tab: { id, name, type } });
      },
    },
    {
      name: "rename_tab",
      description: "Rename a tab.",
      parameters: obj({ tab: TAB("The"), name: str("New name") }, ["tab", "name"]),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const { tab, error } = findTab(doc, args.tab);
        if (!tab) return { ok: false, error: error! };
        const name = String(args.name).trim();
        if (orderedTabs(doc).some((t) => t.id !== tab.id && t.name.toLowerCase() === name.toLowerCase())) return { ok: false, error: `There is already a tab named ${show(name)}.` };
        return commit({ op: "rename_tab", tab: tab.id, name }, `Renamed ${tab.name} to ${name}`, { tab: { id: tab.id, name } });
      },
    },
    {
      name: "move_tab",
      description: "Move a tab before or after another one.",
      parameters: obj({ tab: TAB("The"), before: str("Put it before this tab"), after: str("Put it after this tab") }, ["tab"]),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const { tab, error } = findTab(doc, args.tab);
        if (!tab) return { ok: false, error: error! };
        const rest = orderedTabs(doc).filter((t) => t.id !== tab.id);
        const key = args.before ?? args.after;
        if (key == null || (args.before != null && args.after != null)) return { ok: false, error: "Give before or after (one of them)." };
        const { tab: other, error: e2 } = findTab(doc, key);
        if (!other || other.id === tab.id) return { ok: false, error: e2 ?? "A tab cannot move relative to itself." };
        const i = rest.indexOf(other);
        const order = args.before != null ? host.orderKeyBetween(rest[i - 1]?.order ?? null, other.order) : host.orderKeyBetween(other.order, rest[i + 1]?.order ?? null);
        return commit({ op: "move_tab", tab: tab.id, order }, `Moved ${tab.name} ${args.before != null ? "before" : "after"} ${other.name}`);
      },
    },
    {
      name: "delete_tab",
      description: "Delete a tab and everything in it. Destructive: only when the user asked for it or agreed. Assemblies, drawings and BOMs that use a deleted Component lose those parts.",
      parameters: obj({ tab: TAB("The"), confirmed: CONFIRM }, ["tab"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const doc = host.doc();
        const { tab, error } = findTab(doc, args.tab);
        if (!tab) return { ok: false, error: error! };
        if (orderedTabs(doc).length === 1) return { ok: false, error: "A document keeps at least one tab." };
        const users = tab.kind.type === "part_studio"
          ? orderedTabs(doc).filter((t) => t.kind.type === "assembly" && Object.values(collectionsOf(t).instances ?? {}).some((i) => (i as Instance).source?.tab === tab.id)).map((t) => t.name)
          : [];
        return commit({ op: "delete_tab", tab: tab.id }, `Deleted ${tab.name}`, users.length ? { note: `${users.join(", ")} used parts from it; those instances no longer have geometry.` } : {});
      },
    },

    // ------------------------------------------------------------ assemblies
    {
      name: "get_assembly",
      description: "An assembly in full: instances (part, configuration, fixed, world position, DOF), connectors, mates (kind, limits, status, current values), relations, explode steps, and the solver's verdict (fully defined or how many degrees of freedom are left). For large assemblies (> 30 instances), automatically summarises secondary rigid-group sub-parts and 4+ identical unjointed fastener arrays unless compact: false is passed.",
      parameters: obj({
        tab: TAB("Assembly"),
        compact: { type: "boolean", description: "Summarise rigid-group sub-parts and 4+ identical unjointed fasteners on large assemblies (default: auto when > 30 instances). Pass false for every raw instance and connector." },
      }),
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const allInsts = Object.values(d.instances);
        const r = allInsts.length ? solve(d) : null;
        const res = r && !("error" in r) ? r : null;
        const doc = host.doc();

        const useCompact = args.compact === true || (args.compact !== false && allInsts.length > 30);
        const formatInst = (i: Instance) => ({
          id: i.id, name: i.name,
          ...(i.kind === "assembly"
            ? { kind: "assembly", assembly: isLinkedRef(i.source as AsmSource) ? `${(i.source as AsmSource).document_name ?? i.source.document} › ${i.source.tab}` : doc.tabs[i.source.tab]?.name ?? i.source.tab, ...(isLinkedRef(i.source as AsmSource) ? { version: (i.source as AsmSource).version ?? "workspace" } : {}) }
            : { part_studio: doc.tabs[i.source.tab]?.name ?? i.source.tab, part: i.source.part }),
          ...(i.source.configuration ? { configuration: i.source.configuration } : {}),
          fixed: i.fixed, ...(i.suppressed ? { suppressed: true } : {}),
          position_mm: round3([i.transform[3], i.transform[7], i.transform[11]]),
          z_axis: round3([i.transform[2], i.transform[6], i.transform[10]]),
          ...(res && !i.fixed ? { dof: res.instance_dof?.[i.id] } : {}),
        });

        let shownInsts = allInsts;
        let rigidGroupsOut: { id: string; name: string; primary_instance: string; member_count: number }[] | undefined;
        let fastenerGroupsOut: { part_studio: string; part: string; configuration?: string; count: number; sample_ids: string[] }[] | undefined;
        let shownConnectors = Object.values(d.connectors);

        if (useCompact) {
          const secondaryIds = new Set<string>();
          const groupsSummary: { id: string; name: string; primary_instance: string; member_count: number }[] = [];
          for (const raw of Object.values(d.groups ?? {})) {
            const g = raw as { id?: string; name?: string; instances?: string[]; suppressed?: boolean } | null;
            if (!g || g.suppressed || !Array.isArray(g.instances) || g.instances.length < 2) continue;
            const active = g.instances.filter((id) => d.instances[id] && !d.instances[id].suppressed);
            if (active.length < 2) continue;
            groupsSummary.push({ id: g.id ?? active[0], name: g.name || active[0], primary_instance: active[0], member_count: active.length });
            for (let k = 1; k < active.length; k++) secondaryIds.add(active[k]);
          }
          if (groupsSummary.length) rigidGroupsOut = groupsSummary;

          // Identify instances attached to any movable (non-fastened) mate so they are NEVER rolled up.
          const movableInsts = new Set<string>();
          for (const m of Object.values(d.mates)) {
            if (m.suppressed || m.kind === "fastened") continue;
            const ca = d.connectors[m.a], cb = d.connectors[m.b];
            if (ca) movableInsts.add(ca.instance);
            if (cb) movableInsts.add(cb.instance);
          }

          const remaining = allInsts.filter((i) => !secondaryIds.has(i.id));
          const bySource = new Map<string, Instance[]>();
          const FASTENER_RE = /\b(ISO|DIN|ANSI|ASME)\s*\d|\bM\d+(?:\.\d+)?\s*[x×]\s*\d|\b(screw|bolt|nut|washer|rivet|spacer|standoff)\b/i;
          for (const i of remaining) {
            if (i.kind !== "part" || i.suppressed || movableInsts.has(i.id) || !FASTENER_RE.test(i.name)) continue;
            const key = `${i.source.tab}::${i.source.part}::${i.source.configuration ?? ""}`;
            const arr = bySource.get(key) ?? [];
            arr.push(i);
            bySource.set(key, arr);
          }
          const rolledFastenerIds = new Set<string>();
          const fGroups: { part_studio: string; part: string; configuration?: string; count: number; sample_ids: string[] }[] = [];
          for (const arr of bySource.values()) {
            if (arr.length < 4) continue;
            for (const i of arr) rolledFastenerIds.add(i.id);
            const first = arr[0];
            fGroups.push({
              part_studio: doc.tabs[first.source.tab]?.name ?? first.source.tab,
              part: first.source.part,
              ...(first.source.configuration ? { configuration: first.source.configuration } : {}),
              count: arr.length,
              sample_ids: arr.slice(0, 3).map((x) => x.id),
            });
          }
          if (fGroups.length) fastenerGroupsOut = fGroups;

          shownInsts = remaining.filter((i) => !rolledFastenerIds.has(i.id));
          const shownIds = new Set(shownInsts.map((i) => i.id));
          shownConnectors = shownConnectors.filter((c) => shownIds.has(c.instance) || movableInsts.has(c.instance));
        }

        const didCompact = useCompact && (shownInsts.length < allInsts.length);
        return {
          ok: true,
          tab: { id: tab.id, name: tab.name },
          ...(res ? { solve: solveSummary(d, res) } : r && "error" in r ? { solve: { error: r.error } } : {}),
          ...(didCompact ? { total_instances: allInsts.length, compacted: true, note: "Large assembly auto-compacted (rigid-group sub-parts & 4+ identical fasteners summarised). Pass compact: false for every raw instance and connector." } : {}),
          instances: shownInsts.map(formatInst),
          ...(rigidGroupsOut ? { rigid_groups: rigidGroupsOut } : {}),
          ...(fastenerGroupsOut ? { fastener_groups: fastenerGroupsOut } : {}),
          connectors: shownConnectors.map((c) => ({ id: c.id, instance: d.instances[c.instance]?.name ?? c.instance, origin: c.origin, z_axis: c.z_axis, ...(c.ref ? { ref: c.ref } : {}) })),
          mates: Object.values(d.mates).map((m) => mateRow(d, m, res)),
          relations: Object.values(d.relations).map((x) => ({ id: x.id, name: x.name, kind: x.kind, mate_a: d.mates[x.mate_a]?.name ?? x.mate_a, mate_b: d.mates[x.mate_b]?.name ?? x.mate_b, ...(x.reverse ? { reverse: true } : {}) })),
          explode_steps: Object.values(d.explode_steps).length,
          ...(Object.keys(d.path_drives ?? {}).length
            ? {
              path_drives: Object.values(d.path_drives).map((pd) => {
                const pr = res?.path_drives?.find((x) => x.id === pd.id);
                return { id: pd.id, name: pd.name, kind: pd.kind, nodes: pd.nodes.map((n) => (n.instance && d.instances[n.instance]?.name) || n.id), ...(pr ? { length_mm: round3([pr.length, 0, 0])[0], ...(pr.links != null ? { links: pr.links } : {}) } : {}), attached: (pd.attached ?? []).length };
              }),
            }
            : {}),
        };
      },
    },
    {
      name: "get_relations",
      description: "How two parts (in a Component) or two instances (in an Assembly, in assembly coordinates) sit relative to each other, in full: the gap, contact or overlap on each axis and which side b is on, one inside the other, the closest facing planar faces (gap_mm, and move_b_mm: the move of b that makes them touch, for a transform's dx/dy/dz or set_instance's position), flush faces, and coaxial or nearly coaxial round faces (move_b_mm lines the axes up). Read it before moving or mating parts; the face refs are the ones add_mate and the Component mate take. Give a and b; only a: a against its nearest neighbours; neither: the nearest pairs in the tab.",
      parameters: obj({ tab: TAB("Component or Assembly"), a: str("A part (Component: id or name) or instance (Assembly: id or name)"), b: str("The other part or instance") }),
      async run(args) {
        const doc = host.doc();
        const { tab, error } = findTab(doc, args.tab ?? host.currentTab?.(), ["part_studio", "assembly"]);
        if (!tab) return { ok: false, error: error! };
        const parts: SpatialPart[] = [];
        const what = tab.kind.type === "assembly" ? "instance" : "part";
        if (tab.kind.type === "assembly") {
          const { data: d, error: e2 } = await liveAsm(tab.id);
          if (!d) return { ok: false, error: e2! };
          for (const i of Object.values(d.instances)) {
            if (i.suppressed) continue;
            const { body } = await partBody(i).catch(() => ({ body: undefined }));
            const p = body ? placedPart(i.id, i.name, body, i.transform) : null;
            if (p) parts.push(p);
          }
        } else {
          const regen = await regenOf(tab.id, null);
          if (!regen) return { ok: false, error: "This server has no geometry kernel, so parts cannot be measured." };
          for (const b of withPartNames(regen.bodies, tab.kind.type === "part_studio" ? tab.kind : null)) if (b.bbox) parts.push({ id: b.id, name: b.name ?? b.id, box: b.bbox, faces: b.faces });
        }
        const pick = (key: unknown, path: string): { part?: SpatialPart; error?: string } => {
          const k = String(key).trim().replace(/^(body|instance):/, "");
          const hit = parts.find((p) => p.id === k) ?? parts.find((p) => p.name.toLowerCase() === k.toLowerCase());
          if (hit) return { part: hit };
          const hint = didYouMean(k, parts.map((p) => p.name));
          return { error: `${path}: no ${what} ${show(key)} with geometry in ${tab.name}${hint ? `; did you mean ${show(hint)}?` : ""}. ${what === "part" ? "Parts" : "Instances"}: ${parts.slice(0, 40).map((p) => `${p.name} (${p.id})`).join(", ") || "none"}.` };
        };
        const frame = what === "instance" ? "assembly coordinates, mm" : "Component coordinates, mm";
        if (args.a == null && args.b == null) {
          const rel = relations(parts, { maxPairs: 24, maxChars: 24000 });
          return { ok: true, frame, relations: rel.pairs, ...(rel.omitted ? { omitted: rel.omitted, note: "Nearest pairs first; give a (and b) for others." } : {}) };
        }
        const A = pick(args.a ?? args.b, args.a != null ? "a" : "b");
        if (!A.part) return { ok: false, error: A.error! };
        if (args.a != null && args.b != null) {
          const B = pick(args.b, "b");
          if (!B.part) return { ok: false, error: B.error! };
          if (B.part === A.part) return { ok: false, error: "a and b are the same; give two different ones." };
          return { ok: true, frame, relation: relatePair(A.part, B.part, true) };
        }
        const near = parts.filter((p) => p !== A.part).sort((x, y) => boxGap(A.part!.box, x.box) - boxGap(A.part!.box, y.box)).slice(0, 5);
        return { ok: true, frame, nearest: near.map((p) => relatePair(A.part!, p)) };
      },
    },
    {
      name: "insert_instance",
      description: "Insert one part — or ALL solid parts at once (`part: \"all\"` or `parts: [...]`) — from a Component into an assembly (optionally in a configuration). When inserting multiple parts at once, they are placed in ONE batch op and automatically locked into a rigid group (unless `rigid_group: false`) so multi-body assemblies (e.g. a Sport Body shell with windows/trim) insert in 1 call instead of 20. Without a position it goes at the assembly origin, exactly where its Component models it; placement \"beside\" puts it next to what is already there instead. The first instance is fixed in place unless fixed is false.",
      parameters: obj({
        tab: TAB("Assembly"),
        part_studio: TAB("Component the part(s) come from (in `document` when given):"),
        document: str("Another document's id (find_documents), to link its part; default this document"),
        version: str("With document: a version id to pin, or \"workspace\" (default) to follow its main branch"),
        part: str("Part id or name in that Component, OR \"all\" to insert every solid part from that Component in one step (default: its first part)"),
        parts: { type: "array", items: str("Part id or name"), minItems: 1, description: "Explicit list of part ids/names to insert together in one step (alternative to `part: \"all\"`)" },
        rigid_group: { type: "boolean", description: "When inserting multiple parts together: lock them into a rigid group automatically (default true)" },
        configuration: str("Configuration name of that Component"),
        name: str("Instance name (or rigid-group name when inserting multiple parts); default the part's/Component's name"),
        fixed: { type: "boolean", description: "Fixed in place (mates move the others)" },
        placement: { type: "string", enum: ["origin", "beside"], description: "Without a position: origin (default, where the Component has it) or beside what is there" },
        ...POSE_ARGS,
      }, ["part_studio"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const here = host.doc();
        const otherId = typeof args.document === "string" && args.document.trim() && args.document.trim() !== here.id ? args.document.trim() : null;
        const version = otherId && typeof args.version === "string" && args.version.trim() && args.version.trim() !== "workspace" ? args.version.trim() : null;
        let doc = here;
        if (otherId) {
          if (!host.linkedDoc || !host.linkedRegen) return { ok: false, error: "document: parts from other documents can't be inserted here; use this document's Components." };
          const other = await host.linkedDoc(otherId, version).catch(() => null);
          if (!other) return { ok: false, error: `document: ${show(otherId)} can't be opened: check the id with find_documents (the user may have no access to it).` };
          doc = other;
        }
        const { tab: ps, error: psError } = findTab(doc, args.part_studio, "part_studio");
        if (!ps || ps.kind.type !== "part_studio") return { ok: false, error: `part_studio: ${psError}` };
        const cfg = typeof args.configuration === "string" ? args.configuration : null;
        if (cfg && !(ps.kind.configurations ?? {})[cfg]) return { ok: false, error: `configuration: ${ps.name} has no configuration ${show(cfg)}; it has ${Object.keys(ps.kind.configurations ?? {}).join(", ") || "none"}.` };
        const src: Instance["source"] = otherId
          ? { document: otherId, tab: ps.id, part: "", configuration: cfg, version, document_name: doc.name }
          : { document: here.id, tab: ps.id, part: "", configuration: cfg };
        const regen = await regenOfSource(src);
        if (!regen) return { ok: false, error: otherId ? `${ps.name} in ${doc.name} could not be rebuilt here, so its part can't be inserted.` : "This server has no geometry kernel, so parts cannot be inserted." };
        const allBodies = withPartNames(regen.bodies, ps.kind);
        const solids = allBodies.filter((b) => b.kind !== "surface");
        const bodies = solids.length ? solids : allBodies.filter((b) => (b.mesh?.positions.length ?? 0) >= 9 || !!b.bbox);
        if (!bodies.length) return { ok: false, error: `${ps.name} has no solid part yet; model one first.` };

        // Resolve single part OR bulk ("all" / explicit parts[]) selection.
        let selectedBodies = [bodies[0]];
        const wantAll = typeof args.part === "string" && args.part.trim().toLowerCase() === "all";
        if (Array.isArray(args.parts) && args.parts.length > 0) {
          const pool = allBodies.length ? allBodies : bodies;
          const resolved: typeof bodies = [];
          for (const raw of args.parts as string[]) {
            const k = String(raw).replace(/^body:/, "");
            const hit = pool.find((b) => b.id === k) ?? pool.find((b) => b.name?.toLowerCase() === k.toLowerCase());
            if (!hit) return { ok: false, error: `parts: ${ps.name} has no part ${show(raw)}; parts: ${pool.map((b) => `${b.name} (${b.id})`).join(", ")}.` };
            if (!resolved.includes(hit)) resolved.push(hit);
          }
          selectedBodies = resolved;
        } else if (wantAll) {
          selectedBodies = bodies;
        } else if (typeof args.part === "string") {
          const k = args.part.replace(/^body:/, "");
          const pool = allBodies.length ? allBodies : bodies;
          const hit = pool.find((b) => b.id === k) ?? pool.find((b) => b.name?.toLowerCase() === k.toLowerCase());
          if (!hit) return { ok: false, error: `part: ${ps.name} has no part ${show(args.part)}; parts: ${pool.map((b) => `${b.name} (${b.id})`).join(", ")}.` };
          selectedBodies = [hit];
        }

        // Compute combined bounding box for optional "beside" placement.
        let combinedBox: Box | null = null;
        for (const b of selectedBodies) if (b.bbox) combinedBox = unionBox(combinedBox, b.bbox);
        let base = IDENT;
        const placed = args.position || args.transform || args.rotate || args.x_axis || args.z_axis;
        if (!placed && args.placement === "beside" && Object.keys(d.instances).length && combinedBox) {
          let all: Box | null = null;
          for (const i of Object.values(d.instances)) all = unionBox(all, await worldBox(i));
          base = besidePlacement(combinedBox, all);
        }
        const { pose, error: poseError } = poseFrom(args, base);
        if (!pose) return { ok: false, error: poseError! };

        // Single-part fast path (exact original behavior & return shape, plus automatic Spatial Radar when other instances exist).
        if (selectedBodies.length === 1) {
          const body = selectedBodies[0];
          const id = nowId(host, "i");
          const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : copyName(instanceBaseName(body.name, ps.name, bodies.length), Object.values(d.instances).map((i) => i.name));
          const inst: Instance = {
            id, name, kind: "part",
            source: { ...src, part: body.id },
            transform: pose, fixed: typeof args.fixed === "boolean" ? args.fixed : Object.keys(d.instances).length === 0, suppressed: false, hidden: false,
          };
          const box = body.bbox ? boxMoved(body.bbox, pose) : null;
          let radar: ReturnType<typeof spatialRadarForInstance> = null;
          if (box && Object.keys(d.instances).length > 0) {
            const d2 = { ...d, instances: { ...d.instances, [id]: inst } };
            const boxes = new Map<string, Box | null>([[id, box]]);
            for (const other of Object.values(d.instances)) boxes.set(other.id, await worldBox(other));
            radar = spatialRadarForInstance(d2, id, (x) => boxes.get(x.id));
          }
          return commit(entry(tab.id, "instances", id, inst), `Inserted ${name}${cfg ? ` (${cfg})` : ""}${otherId ? ` from ${doc.name}` : ""} into ${tab.name}`, {
            instance: { id, name, part: body.id, part_studio: ps.name, ...(otherId ? { from_document: doc.name, linked: version ? `version ${version}` : "follows its main branch" } : {}), ...(cfg ? { configuration: cfg } : {}), fixed: inst.fixed, position_mm: round3([pose[3], pose[7], pose[11]]), ...(box ? { world_box_mm: { min: round3(box.min), max: round3(box.max) } } : {}) },
            ...(radar ? { spatial_radar: radar } : {}),
          });
        }

        // Bulk multi-body path: insert every selected body in ONE batch op and optionally lock into a RigidGroup!
        const takenNames = Object.values(d.instances).map((i) => i.name);
        const existingEmpty = Object.keys(d.instances).length === 0;
        const ops: Op[] = [];
        const created: { id: string; name: string; part: string }[] = [];
        for (let idx = 0; idx < selectedBodies.length; idx++) {
          const b = selectedBodies[idx];
          const id = nowId(host, "i");
          const nm = copyName(instanceBaseName(b.name, ps.name, bodies.length), takenNames);
          takenNames.push(nm);
          const inst: Instance = {
            id, name: nm, kind: "part",
            source: { ...src, part: b.id },
            transform: pose,
            fixed: typeof args.fixed === "boolean" ? (args.fixed && idx === 0) : (existingEmpty && idx === 0),
            suppressed: false, hidden: false,
          };
          ops.push(entry(tab.id, "instances", id, inst));
          created.push({ id, name: nm, part: b.id });
        }
        let groupInfo: { id: string; name: string; primary_instance: string; member_count: number } | undefined;
        if (args.rigid_group !== false) {
          const gId = nowId(host, "g");
          const takenGroups = Object.values(d.groups ?? {}).map((g) => (g as { name?: string })?.name ?? "").filter(Boolean);
          const gName = copyName((typeof args.name === "string" && args.name.trim()) || ps.name, takenGroups);
          ops.push(entry(tab.id, "groups", gId, { id: gId, name: gName, instances: created.map((c) => c.id), suppressed: false }));
          groupInfo = { id: gId, name: gName, primary_instance: created[0].id, member_count: created.length };
        }
        const worldBoxMoved = combinedBox ? boxMoved(combinedBox, pose) : null;
        return commit(
          { op: "batch", ops },
          `Inserted ${created.length} parts from ${ps.name}${groupInfo ? ` as rigid group ${groupInfo.name}` : ""} into ${tab.name}`,
          {
            instances_inserted: created.length,
            primary_instance: {
              id: created[0].id,
              name: created[0].name,
              part: created[0].part,
              part_studio: ps.name,
              position_mm: round3([pose[3], pose[7], pose[11]]),
              ...(worldBoxMoved ? { world_box_mm: { min: round3(worldBoxMoved.min), max: round3(worldBoxMoved.max) } } : {}),
            },
            ...(groupInfo ? { rigid_group: groupInfo, note: "All parts locked into one rigid group; move or mate only primary_instance." } : { instances: created }),
          },
        );
      },
    },
    {
      name: "insert_subassembly",
      description: "Insert another assembly as a sub-assembly: one instance that moves as one rigid body (its own mates stay as they are). From this document (assembly), or linked from another document (document, with version: a version id, or \"workspace\" to follow its changes). Refused when it would contain the assembly it goes into (A in B in A). Mate it by its faces (refs end in ~<child path>, list_bodies-style via get_assembly) or by its children's connectors: the result lists them as subconn:<path>:<id> refs for add_mate { instance, ref }.",
      parameters: obj({
        tab: TAB("Assembly it goes into"),
        assembly: str("The assembly to insert: its tab id or name (in `document` when given)"),
        document: str("Another document's id, to link its assembly (needs version)"),
        version: str("With document: a version id to pin, or \"workspace\""),
        name: str("Instance name; default the assembly's name, numbered for copies"),
        fixed: { type: "boolean", description: "Fixed in place (mates move the others)" },
        placement: { type: "string", enum: ["origin", "beside"], description: "Without a position: origin (default) or beside what is there" },
        ...POSE_ARGS,
      }, ["assembly"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const here = host.doc();
        let source: AsmSource;
        let srcName: string;
        if (typeof args.document === "string" && args.document && args.document !== here.id) {
          if (!host.linkedDoc) return { ok: false, error: "document: other documents can't be read here; insert one of this document's assemblies." };
          if (typeof args.version !== "string" || !args.version) return { ok: false, error: "version: give a version id to pin, or \"workspace\" to follow the other document's changes." };
          const version = args.version === "workspace" ? null : args.version;
          const other = await host.linkedDoc(args.document, version).catch(() => null);
          if (!other) return { ok: false, error: `document: ${show(args.document)}${version ? ` at version ${show(version)}` : ""} can't be read (no access, or no such document or version).` };
          const { tab: t, error: e2 } = findTab(other, args.assembly, "assembly");
          if (!t) return { ok: false, error: `assembly: ${e2}` };
          source = { document: other.id, tab: t.id, version, document_name: other.name };
          srcName = t.name;
        } else {
          const { tab: t, error: e2 } = findTab(here, args.assembly, "assembly");
          if (!t) return { ok: false, error: `assembly: ${e2}` };
          source = { document: here.id, tab: t.id };
          srcName = t.name;
        }
        const chain = await subassemblyCycle(hostAsm(tab), source, readAsm);
        if (chain) return { ok: false, error: cycleMessage(chain), cycle: chain };
        const exp = await expandSubassembly(source, readAsm);
        if (!exp.ok) return { ok: false, error: exp.error };
        let base = IDENT;
        const placed = args.position || args.transform || args.rotate || args.x_axis || args.z_axis;
        if (!placed && args.placement === "beside" && Object.keys(d.instances).length) {
          const { body } = await subassemblyBody({ source: source as Instance["source"], name: srcName });
          let all: Box | null = null;
          for (const i of Object.values(d.instances)) all = unionBox(all, await worldBox(i));
          if (body?.bbox) base = besidePlacement(body.bbox, all);
        }
        const { pose, error: poseError } = poseFrom(args, base);
        if (!pose) return { ok: false, error: poseError! };
        const id = nowId(host, "i");
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : copyName(srcName, Object.values(d.instances).map((i) => i.name));
        const inst = {
          id, name, kind: "assembly" as const,
          source: { document: source.document, tab: source.tab, part: "", configuration: null, ...(isLinkedRef(source) ? { version: source.version ?? null, document_name: source.document_name } : {}) },
          transform: pose, fixed: typeof args.fixed === "boolean" ? args.fixed : Object.keys(d.instances).length === 0, suppressed: false, hidden: false,
        } as Instance;
        return commit(entry(tab.id, "instances", id, inst), `Inserted ${name} (sub-assembly) into ${tab.name}`, {
          instance: {
            id, name, kind: "assembly", assembly: srcName, ...(isLinkedRef(source) ? { document: source.document_name, version: source.version ?? "workspace" } : {}),
            fixed: inst.fixed, position_mm: round3([pose[3], pose[7], pose[11]]),
            parts: exp.leaves.length,
            children: exp.children.filter((c) => c.depth === 0).map((c) => c.name),
            child_connectors: exp.connectors.map((c) => ({ ref: c.ref, label: c.label })),
          },
        });
      },
    },
    {
      name: "set_instance",
      description: "Change an instance: name, fixed, suppressed, hidden, configuration, or its pose (position, rotate, axes or transform). A pose change is solved against the mates; mates that hold it win. To put it against another instance, read the Assembly context's layout.relative (or get_relations): facing.move_b_mm added to b's origin_mm makes the facing faces touch; coaxial.move_b_mm lines round faces up. rotate turns from the current pose; x_axis/z_axis set the orientation outright.",
      parameters: obj({
        tab: TAB("Assembly"),
        instance: str("Instance id or name"),
        name: str("New name"),
        fixed: { type: "boolean" },
        suppressed: { type: "boolean" },
        hidden: { type: "boolean" },
        configuration: { type: ["string", "null"], description: "Configuration of its Component, or null for the default" },
        ...POSE_ARGS,
      }, ["instance"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item: inst, error: e2 } = byIdOrName(d.instances, args.instance, "instance");
        if (!inst) return { ok: false, error: e2! };
        const next: Instance = { ...inst, source: { ...inst.source } };
        const what: string[] = [];
        if (typeof args.name === "string" && args.name.trim()) { next.name = args.name.trim(); what.push(`renamed ${next.name}`); }
        for (const k of ["fixed", "suppressed", "hidden"] as const) if (typeof args[k] === "boolean" && args[k] !== inst[k]) { next[k] = args[k] as boolean; what.push(`${args[k] ? "" : "un"}${k === "fixed" ? "fixed" : k}`); }
        if (args.configuration !== undefined) {
          const ps = host.doc().tabs[inst.source.tab];
          const cfg = args.configuration as string | null;
          if (cfg && !(ps?.kind.type === "part_studio" && (ps.kind.configurations ?? {})[cfg])) return { ok: false, error: `configuration: no configuration ${show(cfg)} in ${ps?.name ?? inst.source.tab}` };
          next.source.configuration = cfg;
          what.push(`configuration ${cfg ?? "default"}`);
        }
        const posed = args.position || args.transform || args.rotate || args.x_axis || args.z_axis;
        if (posed) {
          const { pose, error: pe } = poseFrom(args, inst.transform);
          if (!pose) return { ok: false, error: pe! };
          next.transform = pose;
          what.push("moved");
        }
        if (!what.length) return { ok: false, error: "Nothing to change." };
        const d2 = { ...d, instances: { ...d.instances, [inst.id]: next } };
        const r = solve(d2);
        const ops: Op[] = [entry(tab.id, "instances", inst.id, next)];
        let extra: Record<string, unknown> = {};
        if (!("error" in r)) {
          if (r.status === "conflicting") return { ok: false, error: `Not changed: the mates can no longer all be met (${solveWords(r)}).` };
          const moved = movedOps(tab.id, d2, r);
          for (const op of moved.ops) {
            const id = (op as { id: string }).id;
            if (id === inst.id) ops[0] = op;
            else ops.push(op);
          }
          extra = { solve: solveSummary(d2, r, [inst.id]), ...(moved.names.length ? { moved_by_mates: moved.names } : {}) };
        }
        if (posed && Object.keys(d2.instances).length > 1) {
          const finalInsts: Record<string, Instance> = { ...d2.instances };
          for (const op of ops) {
            if (op.op === "set_entry" && op.collection === "instances" && op.value) {
              finalInsts[op.id] = op.value as Instance;
            }
          }
          const boxes = new Map<string, Box | null>();
          for (const cur of Object.values(finalInsts)) boxes.set(cur.id, await worldBox(cur));
          const radar = spatialRadarForInstance({ ...d2, instances: finalInsts }, inst.id, (x) => boxes.get(x.id));
          if (radar) extra = { ...extra, spatial_radar: radar };
        }
        return commit(batch(ops), `${next.name}: ${what.join(", ")}`, extra);
      },
    },
    {
      name: "place_relative",
      description:
        "Seat an assembly instance semantically relative to another instance (top/bottom/left/right/front/back/center) with optional clearance, alignment overrides, fine offset, and automatic as-built mate — NO manual 3D coordinate arithmetic needed. Computes the exact flush bounding-box delta, solves against mates, optionally creates a fastened/planar mate, and returns spatial_radar confirming 0 mm contact and 0 clashes.",
      parameters: obj(
        {
          tab: TAB("Assembly"),
          instance: str("Instance id or name to move"),
          target: str("Reference instance id or name to seat against"),
          side: {
            type: "string",
            enum: ["top", "bottom", "left", "right", "front", "back", "center"],
            description: "Which side of target to seat instance on: top (+Z), bottom (-Z), right (+X), left (-X), back (+Y), front (-Y), or center (align all 3 centres).",
          },
          align: {
            type: "array",
            items: { type: "string", enum: ["x", "y", "z", "min_x", "max_x", "min_y", "max_y", "min_z", "max_z"] },
            description: "Optional alignment overrides on transverse axes (default centres the two transverse axes; use min_x/max_x/min_y/max_y/min_z/max_z to align edges flush).",
          },
          clearance_mm: { type: "number", description: "Gap along the placement normal in mm (default 0 = flush touching)." },
          offset_mm: vec3("Optional fine [dx, dy, dz] shift in mm applied after semantic seating."),
          mate: {
            type: "string",
            enum: ["none", "fastened", "planar"],
            description: "Optionally lock instance to target with an as-built mate once seated (default 'none').",
          },
        },
        ["instance", "target", "side"],
      ),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item: inst, error: e1 } = byIdOrName(d.instances, args.instance, "instance");
        if (!inst) return { ok: false, error: e1! };
        const { item: target, error: e2 } = byIdOrName(d.instances, args.target, "instance");
        if (!target) return { ok: false, error: e2! };
        if (inst.id === target.id) return { ok: false, error: "instance and target must be different instances." };
        const [iBox, tBox] = await Promise.all([worldBox(inst), worldBox(target)]);
        if (!iBox) return { ok: false, error: `Could not read bounding box of ${inst.name}.` };
        if (!tBox) return { ok: false, error: `Could not read bounding box of ${target.name}.` };

        const side = String(args.side) as RelativeSide;
        const align = Array.isArray(args.align) ? (args.align as RelativeAlign[]) : [];
        const clearance = typeof args.clearance_mm === "number" && Number.isFinite(args.clearance_mm) ? args.clearance_mm : 0;
        const offset: [number, number, number] =
          Array.isArray(args.offset_mm) && args.offset_mm.length === 3
            ? [Number(args.offset_mm[0]) || 0, Number(args.offset_mm[1]) || 0, Number(args.offset_mm[2]) || 0]
            : [0, 0, 0];

        const delta = computeRelativeDelta(iBox, tBox, side, align, clearance, offset);
        const nextTransform: M16 = [...inst.transform];
        nextTransform[3] += delta[0];
        nextTransform[7] += delta[1];
        nextTransform[11] += delta[2];
        const nextInst: Instance = { ...inst, transform: nextTransform };

        const ops: Op[] = [entry(tab.id, "instances", inst.id, nextInst)];
        const d2: AssemblyData = {
          ...d,
          instances: { ...d.instances, [inst.id]: nextInst },
          connectors: { ...d.connectors },
          mates: { ...d.mates },
        };

        const mateChoice = typeof args.mate === "string" ? args.mate : "none";
        let addedMate: { id: string; name: string; kind: string } | undefined;
        if (mateChoice === "fastened" || mateChoice === "planar") {
          const zAxis: Vec3 =
            side === "top" ? [0, 0, 1] : side === "bottom" ? [0, 0, -1] : side === "right" ? [1, 0, 0] : side === "left" ? [-1, 0, 0] : side === "back" ? [0, 1, 0] : side === "front" ? [0, -1, 0] : [0, 0, 1];
          const xAxis = orthoX(zAxis);
          const worldOrigin: Vec3 = [
            (iBox.min[0] + iBox.max[0]) / 2 + delta[0],
            (iBox.min[1] + iBox.max[1]) / 2 + delta[1],
            (iBox.min[2] + iBox.max[2]) / 2 + delta[2],
          ];
          const toLocal = (m: M16, wP: Vec3, wX: Vec3, wZ: Vec3) => {
            const inv = invRigid(m);
            return { origin: applyM(inv, wP), x_axis: norm(rotateM(inv, wX)), z_axis: norm(rotateM(inv, wZ)) };
          };
          const cAId = nowId(host, "mc");
          const cBId = nowId(host, "mc");
          const locA = toLocal(target.transform, worldOrigin, xAxis, zAxis);
          const locB = toLocal(nextInst.transform, worldOrigin, xAxis, zAxis);
          const cA: Connector = { id: cAId, instance: target.id, ...locA };
          const cB: Connector = { id: cBId, instance: nextInst.id, ...locB };
          const mId = nowId(host, "m");
          const mName = copyName(`${inst.name} on ${target.name}`, Object.values(d.mates).map((m) => m.name));
          const mateVal = {
            id: mId,
            name: mName,
            kind: mateChoice,
            a: cAId,
            b: cBId,
            offset: 0,
            angle: 0,
            flip: false,
            suppressed: false,
          };
          d2.connectors[cAId] = cA;
          d2.connectors[cBId] = cB;
          d2.mates[mId] = mateVal as unknown as AssemblyData["mates"][string];
          ops.push(
            entry(tab.id, "connectors", cAId, cA),
            entry(tab.id, "connectors", cBId, cB),
            entry(tab.id, "mates", mId, mateVal),
          );
          addedMate = { id: mId, name: mName, kind: mateChoice };
        }

        const r = solve(d2);
        let extra: Record<string, unknown> = {
          moved_mm: round3(delta),
          position_mm: round3([nextTransform[3], nextTransform[7], nextTransform[11]]),
          ...(addedMate ? { mate: addedMate } : {}),
        };
        if (!("error" in r)) {
          if (r.status === "conflicting") {
            return { ok: false, error: `Could not seat ${inst.name} on ${side} of ${target.name}: mates conflict (${solveWords(r)}).` };
          }
          const moved = movedOps(tab.id, d2, r);
          for (const op of moved.ops) {
            const id = (op as { id: string }).id;
            if (id === inst.id) ops[0] = op;
            else ops.push(op);
          }
          extra = { ...extra, solve: solveSummary(d2, r, [inst.id]), ...(moved.names.length ? { moved_by_mates: moved.names } : {}) };
        }

        const finalInsts: Record<string, Instance> = { ...d2.instances };
        for (const op of ops) {
          if (op.op === "set_entry" && op.collection === "instances" && op.value) {
            finalInsts[op.id] = op.value as Instance;
          }
        }
        const boxes = new Map<string, Box | null>();
        for (const cur of Object.values(finalInsts)) boxes.set(cur.id, await worldBox(cur));
        const radar = spatialRadarForInstance({ ...d2, instances: finalInsts }, inst.id, (x) => boxes.get(x.id));
        if (radar) extra = { ...extra, spatial_radar: radar };

        return commit(
          batch(ops),
          `Seated ${inst.name} on ${side} of ${target.name}${addedMate ? ` (${addedMate.kind} mate)` : ""}`,
          extra,
        );
      },
    },
    {
      name: "orient_instance",
      description:
        "Rotate an assembly instance cleanly in place about its visual bounding-box centre using semantic directions — NO Euler angles or rotation matrices needed. Pick a face ('top'|'bottom'|'front'|'back'|'left'|'right'|'largest'|'hole' or 'face:...') and point it toward '+x'|'-x'|'+y'|'-y'|'+z'|'-z'|'up'|'down'|'left'|'right'|'front'|'back' (with optional secondary up_face/up roll control), OR pass align_hole_with { instance, ref?, coaxial?: true } to align its bore axis with another part's hole. Solves mates and returns spatial_radar.",
      parameters: obj(
        {
          tab: TAB("Assembly"),
          instance: str("Instance id or name to rotate"),
          face: str("Face or axis on this instance: 'top'|'bottom'|'front'|'back'|'left'|'right'|'largest'|'hole' or exact 'face:...' ref (default 'top', or 'hole' when align_hole_with is given)"),
          point_toward: {
            anyOf: [
              { type: "string", enum: ["+x", "-x", "+y", "-y", "+z", "-z", "right", "left", "back", "front", "top", "bottom", "up", "down"] },
              vec3("Target world direction [x, y, z]"),
            ],
            description: "World direction to point the chosen face/axis toward.",
          },
          up_face: str("Optional secondary face landmark ('top'|'bottom'|'front'|'back'|'left'|'right'|'face:...') to keep aligned with `up`."),
          up: {
            anyOf: [
              { type: "string", enum: ["+x", "-x", "+y", "-y", "+z", "-z", "right", "left", "back", "front", "top", "bottom", "up", "down"] },
              vec3("Secondary world up direction [x, y, z]"),
            ],
            description: "World direction for up_face (or the part's local +Z if up_face is omitted) after the primary alignment.",
          },
          align_hole_with: obj(
            {
              instance: str("Target instance whose hole/bore axis to align with"),
              ref: str("Optional specific cylindrical face ref on the target instance (default: its largest hole/cylinder)"),
              coaxial: { type: "boolean", description: "If true, also translate perpendicular to the axis so the two hole axes become strictly coaxial (default false)." },
            },
            ["instance"],
          ),
        },
        ["instance"],
      ),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item: inst, error: e1 } = byIdOrName(d.instances, args.instance, "instance");
        if (!inst) return { ok: false, error: e1! };
        const pb = await partBody(inst);
        if (!pb.body || !pb.body.bbox) return { ok: false, error: pb.error ?? `Could not read geometry of ${inst.name}.` };
        const instBox = boxMoved(pb.body.bbox, inst.transform);

        const resolveAxisOnBody = (
          m: M16,
          body: BodyView,
          spec: string,
        ): { dir: Vec3; origin?: Vec3; label: string } | { error: string } => {
          const s = spec.trim();
          const faces = body.faces ?? [];
          // Direct face ref
          if (s.startsWith("face:")) {
            const f = faces.find((x) => x.ref === s);
            if (!f) return { error: `Face ${show(s)} not found on ${body.name ?? body.id}.` };
            if (f.normal) return { dir: norm(rotateM(m, f.normal)), origin: f.origin ? applyM(m, f.origin) : undefined, label: s };
            if (f.axis) return { dir: norm(rotateM(m, f.axis.dir)), origin: applyM(m, f.axis.origin), label: s };
            return { error: `Face ${show(s)} has no normal or axis.` };
          }
          const low = s.toLowerCase();
          if (low === "hole" || low === "bore" || low === "axis") {
            const holeFaces = faces
              .filter((f) => f.type === "cylinder" && f.axis && f.radius != null && f.radius > 0)
              .sort((a, b) => {
                const ah = a.class === "hole" || a.concave ? 1 : 0;
                const bh = b.class === "hole" || b.concave ? 1 : 0;
                return bh - ah || (b.radius ?? 0) - (a.radius ?? 0);
              });
            if (!holeFaces.length) return { error: `${body.name ?? body.id} has no cylindrical hole or shaft axis.` };
            const hf = holeFaces[0];
            return { dir: norm(rotateM(m, hf.axis!.dir)), origin: applyM(m, hf.axis!.origin), label: hf.ref };
          }
          if (low === "largest") {
            const pf = faces
              .filter((f) => f.type === "plane" && f.normal)
              .sort((a, b) => (b.area ?? 0) - (a.area ?? 0))[0];
            if (!pf) return { error: `${body.name ?? body.id} has no planar faces.` };
            return { dir: norm(rotateM(m, pf.normal!)), origin: pf.origin ? applyM(m, pf.origin) : undefined, label: pf.ref };
          }
          // Semantic landmark in CURRENT world coordinates (or part local cardinal normal if no planar face)
          const wantDir = parseDirection(low);
          if (wantDir) {
            const worldPlanes = faces
              .filter((f) => f.type === "plane" && f.normal)
              .map((f) => ({ f, wn: norm(rotateM(m, f.normal!)) }));
            const best = worldPlanes
              .filter((x) => dot(x.wn, wantDir) > 0.7)
              .sort((a, b) => dot(b.wn, wantDir) - dot(a.wn, wantDir) || (b.f.area ?? 0) - (a.f.area ?? 0))[0];
            if (best) return { dir: best.wn, origin: best.f.origin ? applyM(m, best.f.origin) : undefined, label: `${low} (${best.f.ref})` };
            // Fallback to rotated local cardinal axis if the part has no planar face on that side
            return { dir: norm(rotateM(m, wantDir)), label: `local ${low}` };
          }
          return { error: `Unknown face specifier ${show(spec)}. Use 'top'|'bottom'|'front'|'back'|'left'|'right'|'largest'|'hole' or a 'face:...' ref.` };
        };

        const alignHole = args.align_hole_with as { instance: string; ref?: string; coaxial?: boolean } | undefined;
        let fromAxis: Vec3;
        let fromOrigin: Vec3 | undefined;
        let toAxis: Vec3;
        let targetOrigin: Vec3 | undefined;
        let whatLabel = "";

        if (alignHole) {
          const { item: target, error: e2 } = byIdOrName(d.instances, alignHole.instance, "instance");
          if (!target) return { ok: false, error: e2! };
          const tb = await partBody(target);
          if (!tb.body) return { ok: false, error: tb.error ?? `Could not read geometry of ${target.name}.` };

          const srcSpec = typeof args.face === "string" && args.face.trim() ? args.face : "hole";
          const srcRes = resolveAxisOnBody(inst.transform, pb.body, srcSpec);
          if ("error" in srcRes) return { ok: false, error: srcRes.error };

          const tgtSpec = typeof alignHole.ref === "string" && alignHole.ref.trim() ? alignHole.ref : "hole";
          const tgtRes = resolveAxisOnBody(target.transform, tb.body, tgtSpec);
          if ("error" in tgtRes) return { ok: false, error: tgtRes.error };

          fromAxis = srcRes.dir;
          fromOrigin = srcRes.origin;
          // Choose the sign of target axis closest to current fromAxis to avoid unnecessary 180° flips
          toAxis = dot(fromAxis, tgtRes.dir) < 0 ? ([-tgtRes.dir[0], -tgtRes.dir[1], -tgtRes.dir[2]] as Vec3) : tgtRes.dir;
          targetOrigin = tgtRes.origin;
          whatLabel = `aligned ${srcRes.label} with ${target.name} (${tgtRes.label})`;
        } else {
          if (args.point_toward === undefined) {
            return { ok: false, error: "Provide point_toward (e.g. '+z', '-y') or align_hole_with." };
          }
          const parsedTo = parseDirection(args.point_toward);
          if (!parsedTo) return { ok: false, error: `Invalid point_toward direction ${show(args.point_toward)}.` };
          const srcSpec = typeof args.face === "string" && args.face.trim() ? args.face : "top";
          const srcRes = resolveAxisOnBody(inst.transform, pb.body, srcSpec);
          if ("error" in srcRes) return { ok: false, error: srcRes.error };
          fromAxis = srcRes.dir;
          toAxis = parsedTo;
          whatLabel = `pointed ${srcRes.label} toward ${typeof args.point_toward === "string" ? args.point_toward : JSON.stringify(args.point_toward)}`;
        }

        let upFrom: Vec3 | undefined;
        let upTo: Vec3 | undefined;
        if (args.up !== undefined) {
          const parsedUp = parseDirection(args.up);
          if (!parsedUp) return { ok: false, error: `Invalid up direction ${show(args.up)}.` };
          upTo = parsedUp;
          if (typeof args.up_face === "string" && args.up_face.trim()) {
            const upRes = resolveAxisOnBody(inst.transform, pb.body, args.up_face);
            if ("error" in upRes) return { ok: false, error: upRes.error };
            upFrom = upRes.dir;
          } else {
            upFrom = norm(rotateM(inst.transform, [0, 0, 1]));
          }
        }

        let nextTransform = computeOrientTransform(inst.transform, instBox, fromAxis, toAxis, upFrom, upTo);

        // Optional coaxial shift perpendicular to the target hole axis
        if (alignHole?.coaxial && fromOrigin && targetOrigin) {
          // Find where the local hole origin landed after rotation
          const invOld = invRigid(inst.transform);
          const localHoleOrigin = applyM(invOld, fromOrigin);
          const newWorldHoleOrigin = applyM(nextTransform, localHoleOrigin);
          const diff: Vec3 = [
            targetOrigin[0] - newWorldHoleOrigin[0],
            targetOrigin[1] - newWorldHoleOrigin[1],
            targetOrigin[2] - newWorldHoleOrigin[2],
          ];
          const along = dot(diff, toAxis);
          const perp: Vec3 = [diff[0] - toAxis[0] * along, diff[1] - toAxis[1] * along, diff[2] - toAxis[2] * along];
          nextTransform = [...nextTransform];
          nextTransform[3] += perp[0];
          nextTransform[7] += perp[1];
          nextTransform[11] += perp[2];
          whatLabel += " (coaxial)";
        }

        const nextInst: Instance = { ...inst, transform: nextTransform };
        const d2: AssemblyData = { ...d, instances: { ...d.instances, [inst.id]: nextInst } };
        const ops: Op[] = [entry(tab.id, "instances", inst.id, nextInst)];
        let extra: Record<string, unknown> = {
          oriented: whatLabel,
          position_mm: round3([nextTransform[3], nextTransform[7], nextTransform[11]]),
        };

        const r = solve(d2);
        if (!("error" in r)) {
          if (r.status === "conflicting") {
            return { ok: false, error: `Could not orient ${inst.name}: mates conflict (${solveWords(r)}).` };
          }
          const moved = movedOps(tab.id, d2, r);
          for (const op of moved.ops) {
            const id = (op as { id: string }).id;
            if (id === inst.id) ops[0] = op;
            else ops.push(op);
          }
          extra = { ...extra, solve: solveSummary(d2, r, [inst.id]), ...(moved.names.length ? { moved_by_mates: moved.names } : {}) };
        }

        const finalInsts: Record<string, Instance> = { ...d2.instances };
        for (const op of ops) {
          if (op.op === "set_entry" && op.collection === "instances" && op.value) {
            finalInsts[op.id] = op.value as Instance;
          }
        }
        const boxes = new Map<string, Box | null>();
        for (const cur of Object.values(finalInsts)) boxes.set(cur.id, await worldBox(cur));
        const radar = spatialRadarForInstance({ ...d2, instances: finalInsts }, inst.id, (x) => boxes.get(x.id));
        if (radar) extra = { ...extra, spatial_radar: radar };

        return commit(batch(ops), `Oriented ${inst.name}: ${whatLabel}`, extra);
      },
    },
    {
      name: "match_holes",
      description:
        "Extract exact cylindrical mounting hole coordinates from one or more placed COTS/assembly instances (in world mm, transformed into the target Component's coordinate frame), compute ISO mating diameters (clearance, tap drill, H7 press/slip, or same), and — when apply: true — automatically create a native parametric Sketch + through-Hole feature(s) on target_part_studio with 0.00 mm coaxial precision.",
      parameters: obj(
        {
          tab: TAB("Assembly"),
          source_instances: {
            type: "array",
            items: { type: "string", minLength: 1 },
            minItems: 1,
            description: "Assembly instance ids or names whose cylindrical holes to project (e.g. ['Raspberry Pi Pico H', 'Servo Bracket']).",
          },
          target_part_studio: str("Target Component tab id or name onto which holes should be projected (required when apply: true)."),
          hole_type: {
            type: "string",
            enum: ["clearance", "tap", "press", "same"],
            description: "Diameter rule for mating holes: 'clearance' (ISO 273 medium, default), 'tap' (metric tap drill), 'press' (+0.02 mm H7 slip/press), or 'same'.",
          },
          clearance_mm: { type: "number", description: "Optional explicit diameter offset in mm overriding the ISO table." },
          axis_filter: {
            type: "string",
            enum: ["z", "x", "y", "all"],
            description: "Filter holes by world axis direction (default 'z' when apply: true, else 'all').",
          },
          plane_ref: str("Optional sketch plane ref in target_part_studio (e.g. 'plane:top' or 'face:...'); defaults to the target body's top planar face, or 'plane:top'."),
          apply: {
            type: "boolean",
            description: "If true, atomically add a native parametric Sketch + drilled Hole feature(s) to target_part_studio (default false = inspect & return exact sketch coordinates).",
          },
        },
        ["source_instances"],
      ),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };

        const apply = args.apply === true;
        const holeType = (typeof args.hole_type === "string" ? args.hole_type : "clearance") as HoleMatchType;
        const clearanceOverride = typeof args.clearance_mm === "number" && Number.isFinite(args.clearance_mm) ? args.clearance_mm : undefined;
        const axisFilter = (typeof args.axis_filter === "string" ? args.axis_filter : apply ? "z" : "all") as "z" | "x" | "y" | "all";

        const rawSources = Array.isArray(args.source_instances) ? (args.source_instances as string[]) : [];
        if (!rawSources.length) return { ok: false, error: "source_instances must name at least one instance." };

        const extracted = [];
        for (const sKey of rawSources) {
          const { item: inst, error: e } = byIdOrName(d.instances, sKey, "instance");
          if (!inst) return { ok: false, error: e! };
          const pb = await partBody(inst);
          if (!pb.body) return { ok: false, error: pb.error ?? `Could not read geometry of ${inst.name}.` };
          const found = extractInstanceHoles(inst, pb.body, holeType, clearanceOverride, axisFilter);
          extracted.push(...found);
        }

        if (!extracted.length) {
          return {
            ok: false,
            error: `No cylindrical holes matching axis_filter='${axisFilter}' found on ${rawSources.join(", ")}.`,
          };
        }

        // Resolve optional target_part_studio and transform world coordinates into its local frame
        let targetTab: Tab | undefined;
        let targetInstTransform: M16 = IDENT;
        let targetRegen: RegenView | null = null;
        if (typeof args.target_part_studio === "string" && args.target_part_studio.trim()) {
          const ft = findTab(host.doc(), args.target_part_studio, "part_studio");
          if (!ft.tab) return { ok: false, error: ft.error! };
          targetTab = ft.tab;
          // If the target Component is placed in this assembly, transform holes by inverse of its instance transform
          const placedTarget = Object.values(d.instances).find(
            (i) => !i.suppressed && i.kind !== "assembly" && i.source.tab === targetTab!.id && (!i.source.document || i.source.document === host.doc().id),
          );
          if (placedTarget) targetInstTransform = placedTarget.transform;
          targetRegen = await regenOf(targetTab.id, null).catch(() => null);
        } else if (apply) {
          return { ok: false, error: "target_part_studio is required when apply: true." };
        }

        const invTarget = invRigid(targetInstTransform);

        // Choose sketch plane & 2D frame on target_part_studio
        let planeRef = typeof args.plane_ref === "string" && args.plane_ref.trim() ? args.plane_ref.trim() : "";
        const PRINCIPAL_LOCAL: Record<string, Frame> = {
          "plane:top": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
          "plane:front": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
          "plane:right": { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
        };
        if (!planeRef && targetRegen?.bodies?.length) {
          const lm = bodyFaceLandmarks(targetRegen.bodies[0]);
          if (axisFilter === "x" && lm?.right) planeRef = lm.right.ref;
          else if (axisFilter === "y" && lm?.back) planeRef = lm.back.ref;
          else if (lm?.top) planeRef = lm.top.ref;
        }
        if (!planeRef) {
          planeRef = axisFilter === "x" ? "plane:right" : axisFilter === "y" ? "plane:front" : "plane:top";
        }

        const planeFrame: Frame =
          PRINCIPAL_LOCAL[planeRef] ??
          sketchFrameOn(planeRef, targetRegen?.planes?.[planeRef], true) ??
          PRINCIPAL_LOCAL["plane:top"];

        const r3Local = (n: number) => Math.round(n * 1000) / 1000 || 0;
        const projected = extracted.map((h, idx) => {
          const localCenter = applyM(invTarget, h.center_mm);
          const xy = toSketchXY(planeFrame, localCenter);
          return {
            index: idx + 1,
            point_id: `mh_${idx + 1}`,
            source_instance: h.source_instance,
            source_ref: h.ref,
            world_center_mm: h.center_mm,
            world_axis: h.axis,
            local_center_mm: round3(localCenter),
            sketch_xy_mm: [r3Local(xy[0]), r3Local(xy[1])] as [number, number],
            source_diameter_mm: h.source_diameter_mm,
            diameter_mm: h.recommended_diameter_mm,
            ...(h.nominal_metric ? { nominal_metric: h.nominal_metric } : {}),
          };
        });

        // Group by recommended diameter for clean per-size native Hole features
        const byDiam = new Map<number, typeof projected>();
        for (const p of projected) {
          const list = byDiam.get(p.diameter_mm) ?? [];
          list.push(p);
          byDiam.set(p.diameter_mm, list);
        }

        const groups = [...byDiam.entries()].map(([diameter_mm, pts]) => ({
          diameter_mm,
          ...(pts[0].nominal_metric ? { nominal_metric: pts[0].nominal_metric } : {}),
          count: pts.length,
          points_xy_mm: pts.map((p) => p.sketch_xy_mm),
        }));

        if (!apply || !targetTab) {
          return {
            ok: true,
            mode: "inspect",
            hole_type: holeType,
            ...(targetTab ? { target_part_studio: targetTab.name, plane_ref: planeRef } : {}),
            count: projected.length,
            groups,
            holes: projected,
            note: targetTab
              ? `Call match_holes again with apply: true to automatically create the native Sketch + Hole features on ${targetTab.name}.`
              : "Pass target_part_studio and apply: true to automatically create native Sketch + Hole features.",
          };
        }

        // Apply: build native parametric Sketch (fixed points at exact XY) + one native Hole feature per diameter group
        const ps = targetTab.kind as PartStudio;
        const existingFeats = Object.values(ps.features ?? {}).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
        let lastOrder: string | null = existingFeats.length ? existingFeats[existingFeats.length - 1].order : null;
        const takenNames = existingFeats.map((f) => f.name);

        const nextOrder = () => {
          lastOrder = host.orderKeyBetween(lastOrder, null);
          return lastOrder;
        };

        const sketchId = nowId(host, "sk");
        const sketchName = nextName("Matched Holes Sketch", takenNames);
        takenNames.push(sketchName);
        const sketchGeom: Sketch = {
          points: projected.map((p) => ({ id: p.point_id, x: p.sketch_xy_mm[0], y: p.sketch_xy_mm[1] })),
          entities: [],
          constraints: projected.map((p) => ({ type: "fix" as const, p: p.point_id, x: p.sketch_xy_mm[0], y: p.sketch_xy_mm[1] })),
        };
        const sketchFeat: Feature = {
          id: sketchId,
          name: sketchName,
          order: nextOrder(),
          kind: "sketch",
          suppressed: false,
          params: {
            plane: { t: "refs", v: [planeRef] },
            geometry: { t: "json", v: sketchGeom },
            construction: { t: "json", v: [] },
            origin: PROJECTED_ORIGIN,
          },
        };

        const ops: Op[] = [{ op: "add_feature", tab: targetTab.id, feature: sketchFeat }];
        const createdHoles: { id: string; name: string; diameter_mm: number; count: number; point_refs: string[] }[] = [];

        for (const [diameter_mm, pts] of byDiam.entries()) {
          const holeId = nowId(host, "ho");
          const holeLabelBase = pts[0].nominal_metric
            ? `Matched ${pts[0].nominal_metric} ${holeType} Hole`
            : `Matched Ø${diameter_mm} Hole`;
          const holeName = copyName(holeLabelBase, takenNames);
          takenNames.push(holeName);
          const pointRefs = pts.map((p) => `spoint:${sketchId}:${p.point_id}`);
          const holeParams: Record<string, ParamValue> = {
            points: { t: "refs", v: pointRefs },
            style: { t: "choice", v: "simple" },
            type: { t: "choice", v: "drilled" },
            diameter: { t: "expr", v: `${diameter_mm} mm` },
            end: { t: "choice", v: "through_all" },
            flip: { t: "bool", v: false },
          };
          const holeFeat: Feature = {
            id: holeId,
            name: holeName,
            order: nextOrder(),
            kind: "hole",
            suppressed: false,
            params: holeParams,
          };
          ops.push({ op: "add_feature", tab: targetTab.id, feature: holeFeat });
          createdHoles.push({ id: holeId, name: holeName, diameter_mm, count: pts.length, point_refs: pointRefs });
        }

        const op = batch(ops);
        if (host.verifyTabs) {
          const broken = await host.verifyTabs(op, [targetTab.id]);
          if (broken.length) {
            return {
              ok: false,
              error: `Matched holes failed rebuild on ${targetTab.name}: ${broken.map((b) => `${b.name}: ${b.message}`).join("; ")}`,
              failures: broken,
            };
          }
        }

        return commit(
          op,
          `Matched ${projected.length} hole(s) from ${rawSources.join(", ")} onto ${targetTab.name} (${createdHoles.length} native Hole feature${createdHoles.length === 1 ? "" : "s"})`,
          {
            mode: "applied",
            target_part_studio: targetTab.name,
            plane_ref: planeRef,
            sketch: { id: sketchId, name: sketchName },
            hole_features: createdHoles,
            holes: projected,
          },
        );
      },
    },
    {
      name: "add_mate_connector",
      description: "Make a connector on an instance without a mate yet: on a face or edge (ref), or by numbers (origin and axes, in part or world coordinates). Mates can also make their connectors themselves (add_mate with { instance, ref }).",
      parameters: obj({
        tab: TAB("Assembly"),
        instance: str("Instance id or name"),
        ref: str('A face or edge of its part: "face:…" or "edge:…" (find_faces / find_edges on its Component)'),
        origin: vec3("Origin, mm, in the part's coordinates (world with world: true)"),
        z_axis: vec3("Z axis"),
        x_axis: vec3("X axis"),
        world: { type: "boolean", description: "origin and axes are in assembly coordinates" },
        offset: vec3("Move it along its own X, Y, Z (mm)"),
        flip_z: { type: "boolean", description: "Reverse its Z axis" },
      }, ["instance"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { tab: _t, ...spec } = args;
        void _t;
        const c = await connectorFor(d, spec, "connector");
        if (!c.connector) return { ok: false, error: c.error! };
        const inst = d.instances[c.connector.instance];
        const m = inst.transform;
        return commit(entry(tab.id, "connectors", c.connector.id, c.connector), `Added a connector on ${inst.name}`, {
          connector: { ...c.connector, world: { origin: round3(applyM(m, c.connector.origin)), z_axis: round3(rotateM(m, c.connector.z_axis)) } },
        });
      },
    },
    {
      name: "add_mate",
      description: `Mate two instances: ${MATE_KINDS.map((k) => `${k.id} (${k.description})`).join("; ")}. Each side is a connector: an existing one, one on a face or edge ({ instance, ref }), or one by numbers. Side a is the reference, side b's instance moves to meet it (unless it is fixed). Two faces are mated face to face: b's connector is turned to face a's (flip turns b over). Limits bound the motion. The solver checks the mate before it is saved: one that cannot be met is refused, and the result says what is still free. Choose the faces from layout.relative in the context or get_relations: facing planar faces for fastened or planar, coaxial round faces for revolute or cylindrical.`,
      parameters: obj({
        tab: TAB("Assembly"),
        kind: { type: "string", enum: MATE_KINDS.map((k) => k.id), description: "Mate type" },
        a: END_SCHEMA,
        b: END_SCHEMA,
        c: END_SCHEMA,
        name: str('Name; default like "Revolute 1"'),
        offset: { type: ["number", "array"], description: "Offset of b from a along a's Z (mm), or [x, y, z] in a's frame; for distance, the distance" },
        angle: { type: "number", description: "Rotation of b about a's Z (deg); for angle, the angle between the Z axes" },
        rotation: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Euler rotation [rx, ry, rz] (deg) of A' in a's frame" },
        flip: { type: "boolean", description: "Turn b over (reverse the primary axis)" },
        as_built: { type: "boolean", description: "Keep the parts where they are (parts modelled in place, a robot's links): b's connector is put on a's (still attached to b's own face or edge, so it follows design changes), nothing moves and the joint reads 0 here. The app's \"as built\" mate. No offset, angle or flip" },
        limits: { anyOf: [LIMIT_SCHEMA, { type: "array", items: LIMIT_SCHEMA }], description: "Motion limits, e.g. { min: -170, max: 170 } for a revolute's rotation in degrees" },
      }, ["kind", "a", "b"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const kind = String(args.kind);
        const info = mateKind(kind)!;
        const lim = limitsOf(kind, args.limits, "limits");
        if (!lim.limits) return { ok: false, error: lim.error! };
        const ends: Connector[] = [];
        const fresh: Connector[] = [];
        const bodies: (BodyView | undefined)[] = [];
        const sides = kind === "width" && args.c != null ? ["a", "b", "c"] : ["a", "b"];
        for (const side of sides) {
          const r = await connectorFor({ ...d, connectors: { ...d.connectors, ...Object.fromEntries(fresh.map((c) => [c.id, c])) } }, args[side], side);
          if (!r.connector) return { ok: false, error: r.error! };
          ends.push(r.connector);
          bodies.push(r.body);
          if (r.isNew) fresh.push(r.connector);
        }
        const bSpec = args.b as { ref?: string; flip_z?: boolean; x_axis?: unknown } | string;
        const aSpec = args.a as { ref?: string } | string;
        const bi = fresh.indexOf(ends[1]);
        // b's recipe changes go into its attach record and the frame is found again from it, so the stored frame is
        // exactly what the app's resolver finds (R5F-01, R5F-02).
        const reattach = (change: Partial<ConnectorAttach>) => {
          const c = ends[1];
          if (!c.attach || !bodies[1]) return;
          const attach: ConnectorAttach = { ...c.attach, ...change };
          if (!attach.flip) delete attach.flip;
          const r = resolveAttach({ ...c, attach }, bodies[1]);
          if (r.state === "ok") ends[1] = { ...c, attach, origin: r.frame.origin, x_axis: r.frame.x, z_axis: r.frame.z };
        };
        const asBuilt = args.as_built === true;
        if (asBuilt) {
          if (args.offset != null || args.angle != null || args.flip != null) return { ok: false, error: "as_built keeps the parts where they are: leave out offset, angle and flip (edit_mate changes them later)." };
          if (bi < 0) return { ok: false, error: "as_built makes b's connector: give b as { instance, ref } or { instance }, not an existing connector." };
          const ia0 = d.instances[ends[0].instance], ib0 = d.instances[ends[1].instance];
          const inv = invRigid(ib0.transform);
          // a's frame as it lies now, in b's coordinates.
          const o = applyM(inv, applyM(ia0.transform, ends[0].origin));
          const x = norm(rotateM(inv, rotateM(ia0.transform, ends[0].x_axis)));
          const z = norm(rotateM(inv, rotateM(ia0.transform, ends[0].z_axis)));
          const c = ends[1];
          const base = c.attach && bodies[1] ? resolveAttach({ ...c, attach: { ref: c.attach.ref } }, bodies[1]) : null;
          if (base?.state === "ok" && Math.abs(dot(base.frame.z, z)) > 1 - 1e-6) {
            // On b's own face or edge: the recipe that lands on a's frame (offset along the face's own axes, a's X, the flip).
            const f = base.frame, y = cross(f.z, f.x), dd = [o[0] - f.origin[0], o[1] - f.origin[1], o[2] - f.origin[2]];
            const off: Vec3 = [dot(dd, f.x), dot(dd, y), dot(dd, f.z)].map((v) => (Math.abs(v) < 1e-9 ? 0 : Math.round(v * 1e9) / 1e9)) as Vec3;
            const attach: ConnectorAttach = { ref: c.attach!.ref, ...(off.some((v) => v) ? { offset: off } : {}), x: round3(x), ...(dot(f.z, z) < 0 ? { flip: true } : {}) };
            const r = resolveAttach({ ...c, attach }, bodies[1]);
            if (r.state === "ok") ends[1] = { ...c, attach, origin: r.frame.origin, x_axis: r.frame.x, z_axis: r.frame.z };
          } else {
            // Not on an axis parallel to a's: a's frame by numbers, as the app's as-built mate stores it.
            ends[1] = { id: c.id, instance: c.instance, origin: o, x_axis: x, z_axis: z };
          }
        }
        // Face to face: a face's connector points out of its part; b's is turned to point into a's, and the turn is recorded.
        if (!asBuilt && bi >= 0 && typeof bSpec === "object" && typeof aSpec === "object" && bSpec.ref?.startsWith("face:") && aSpec.ref?.startsWith("face:") && !bSpec.flip_z) {
          reattach({ flip: !ends[1].attach?.flip });
        }
        // A connector made on b's geometry takes a's X as it lies now, so the mate turns b as little as possible; the X
        // is kept as the connector's X reference, so a design change cannot turn it half a turn.
        if (!asBuilt && bi >= 0 && typeof bSpec === "object" && bSpec.ref && !bSpec.x_axis) {
          const ia0 = d.instances[ends[0].instance], ib0 = d.instances[ends[1].instance];
          const xWorld = rotateM(ia0.transform, ends[0].x_axis);
          reattach({ x: round3(norm(rotateM(invRigid(ib0.transform), xWorld))) });
        }
        if (bi >= 0) fresh[bi] = ends[1];
        const [ca, cb] = ends;
        if (ca.instance === cb.instance) return { ok: false, error: "Both sides are on the same instance; a mate joins two different instances." };
        const ia = d.instances[ca.instance], ib = d.instances[cb.instance];
        if (ia.fixed && ib.fixed) return { ok: false, error: `${ia.name} and ${ib.name} are both fixed, so neither can move to meet this mate. Unfix one with set_instance.` };
        const off = args.offset == null ? [0, 0, 0] : typeof args.offset === "number" ? [0, 0, args.offset] : (args.offset as number[]);
        if (off.length !== 3) return { ok: false, error: "offset: a number (along Z) or [x, y, z]" };
        const id = nowId(host, "m");
        const rotArg = Array.isArray(args.rotation) && args.rotation.length === 3 ? (args.rotation as Vec3) : undefined;
        const rotOff: Vec3 | undefined = rotArg
          ? [rotArg[0], rotArg[1], kind === "angle" ? rotArg[2] : 0]
          : undefined;
        const angOff = typeof args.angle === "number" ? args.angle : (kind !== "angle" && rotArg ? rotArg[2] : 0);
        const mate: Mate = {
          id, kind,
          name: typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName(info.label, Object.values(d.mates).map((m) => m.name)),
          a: ca.id, b: cb.id, ...(ends[2] ? { c: ends[2].id } : {}),
          offset: off as Vec3, angle_offset: angOff, ...(rotOff?.some((v) => v) ? { rotation_offset: rotOff } : {}), flip: args.flip === true, limits: lim.limits, suppressed: false,
        };
        const connectors = { ...d.connectors, ...Object.fromEntries(fresh.map((c) => [c.id, c])) };
        let d2: AssemblyData = { ...d, connectors, mates: { ...d.mates, [id]: mate } };
        // A part held by nothing else is put on the other side's connector before solving,
        // so the solver has nothing left to do and the mate's free motion starts at zero.
        const mated = new Set(Object.values(d.mates).filter((x) => !x.suppressed).flatMap((x) => [d.connectors[x.a]?.instance, d.connectors[x.b]?.instance]));
        if (kind !== "width" && !asBuilt) {
          if (!ib.fixed && !mated.has(ib.id)) {
            d2 = { ...d2, instances: { ...d2.instances, [ib.id]: { ...ib, transform: poseOnto(ia.transform, ca, cb, mate) } } };
          } else if (ib.fixed && !ia.fixed && !mated.has(ia.id)) {
            d2 = { ...d2, instances: { ...d2.instances, [ia.id]: { ...ia, transform: mulM(ib.transform, invRigid(poseOnto(IDENT, ca, cb, mate))) } } };
          }
        }
        const r = solve(d2);
        if ("error" in r) return { ok: false, error: `The solver failed: ${r.error}` };
        const mr = r.mates.find((m) => m.id === id);
        if (mr?.status === "invalid") return { ok: false, error: `Not added: ${mr.message ?? "the connectors do not make a valid mate"}.` };
        if (mr?.status === "unsatisfied" || r.status === "conflicting") {
          const held = [ia, ib].find((i) => !i.fixed);
          return { ok: false, error: `Not added: ${held?.name ?? "the part"} is held by its other mates, so this ${info.label.toLowerCase()} mate cannot be met (${solveWords(r)}). Use another type, other connectors, or suppress the mate that holds it.` };
        }
        const moved = movedOps(tab.id, d, r);
        const ops: Op[] = [...fresh.map((c) => entry(tab.id, "connectors", c.id, c)), entry(tab.id, "mates", id, mate), ...moved.ops];
        return commit(batch(ops), `Added ${info.label.toLowerCase()} mate ${mate.name} (${ia.name} to ${ib.name})`, {
          mate: mateRow(d2, mate, r),
          free: info.free,
          ...(moved.names.length ? { moved: moved.names } : {}),
          ...(mr?.status === "redundant" ? { note: "Other mates already hold these parts this way (redundant)." } : {}),
          solve: solveSummary(d2, r, [ia.id, ib.id]),
        });
      },
    },
    {
      name: "edit_mate",
      description: "Change a mate: name, offset, angle, flip, limits (null clears them) or suppressed. Solved before it is kept.",
      parameters: obj({
        tab: TAB("Assembly"),
        mate: str("Mate id or name"),
        name: str("New name"),
        offset: { type: ["number", "array"], description: "Along a's Z (mm) or [x, y, z]" },
        angle: { type: "number", description: "Degrees" },
        rotation: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Euler rotation [rx, ry, rz] (deg) of A' in a's frame" },
        flip: { type: "boolean" },
        limits: { anyOf: [LIMIT_SCHEMA, { type: "array", items: LIMIT_SCHEMA }, { type: "null" }], description: "New limits, or null to clear" },
        suppressed: { type: "boolean" },
      }, ["mate"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item: m, error: e2 } = byIdOrName(d.mates, args.mate, "mate");
        if (!m) return { ok: false, error: e2! };
        const next: Mate = { ...m };
        if (typeof args.name === "string" && args.name.trim()) next.name = args.name.trim();
        if (args.offset != null) next.offset = (typeof args.offset === "number" ? [0, 0, args.offset] : args.offset) as Vec3;
        if (typeof args.angle === "number") next.angle_offset = args.angle;
        if (Array.isArray(args.rotation) && args.rotation.length === 3) {
          const [rx, ry, rz] = args.rotation as Vec3;
          if (m.kind === "angle") next.rotation_offset = [rx, ry, rz];
          else {
            next.rotation_offset = [rx, ry, 0];
            if (typeof args.angle !== "number") next.angle_offset = rz;
          }
          if (!next.rotation_offset.some((v) => v)) delete next.rotation_offset;
        }
        if (typeof args.flip === "boolean") next.flip = args.flip;
        if (typeof args.suppressed === "boolean") next.suppressed = args.suppressed;
        if (args.limits !== undefined) {
          const lim = limitsOf(m.kind, args.limits, "limits");
          if (!lim.limits) return { ok: false, error: lim.error! };
          next.limits = lim.limits;
        }
        const d2 = { ...d, mates: { ...d.mates, [m.id]: next } };
        const r = solve(d2);
        if ("error" in r) return { ok: false, error: `The solver failed: ${r.error}` };
        const mr = r.mates.find((x) => x.id === m.id);
        if (!next.suppressed && (mr?.status === "unsatisfied" || mr?.status === "invalid" || r.status === "conflicting")) return { ok: false, error: `Not changed: the mate could not be met (${mr?.message ?? solveWords(r)}).` };
        const moved = movedOps(tab.id, d2, r);
        return commit(batch([entry(tab.id, "mates", m.id, next), ...moved.ops]), `Changed mate ${next.name}`, { mate: mateRow(d2, next, r), solve: solveSummary(d2, r) });
      },
    },
    {
      name: "delete_mate",
      description: "Delete mates (and relations that use them). Destructive: only when the user asked for it or agreed.",
      parameters: obj({ tab: TAB("Assembly"), mates: { type: "array", items: { type: "string" }, minItems: 1, description: "Mate ids or names" }, confirmed: CONFIRM }, ["mates"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const gone: Mate[] = [];
        for (const k of args.mates as string[]) {
          const { item, error: e2 } = byIdOrName(d.mates, k, "mate");
          if (!item) return { ok: false, error: e2! };
          gone.push(item);
        }
        const ids = new Set(gone.map((m) => m.id));
        const rels = Object.values(d.relations).filter((r) => ids.has(r.mate_a) || ids.has(r.mate_b));
        const ops: Op[] = [...gone.map((m) => entry(tab.id, "mates", m.id, null)), ...rels.map((r) => entry(tab.id, "relations", r.id, null))];
        return commit(batch(ops), `Deleted mate${gone.length > 1 ? "s" : ""} ${gone.map((m) => m.name).join(", ")}`, rels.length ? { relations_deleted: rels.map((r) => r.name) } : {});
      },
    },
    {
      name: "delete_instance",
      description: "Delete instances from an assembly, with the connectors, mates and relations that hang off them (as the app's Delete does), in one undoable step. Prefer suppress (set_instance suppressed) to keep a part out of the solve without losing its mates. Give ids where names repeat. Destructive: only when the user asked for it or agreed.",
      parameters: obj({ tab: TAB("Assembly"), instances: { type: "array", items: { type: "string" }, minItems: 1, description: "Instance ids or names" }, confirmed: CONFIRM }, ["instances"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const gone = new Map<string, Instance>();
        for (const k of args.instances as string[]) {
          const { item, error: e2 } = byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: e2! };
          gone.set(item.id, item);
        }
        const conns = Object.values(d.connectors).filter((c) => gone.has(c.instance)).map((c) => c.id);
        const cset = new Set(conns);
        const mates = Object.values(d.mates).filter((m) => cset.has(m.a) || cset.has(m.b));
        const mset = new Set(mates.map((m) => m.id));
        const rels = Object.values(d.relations).filter((r) => mset.has(r.mate_a) || (r.mate_b != null && mset.has(r.mate_b)));
        const ops: Op[] = [
          ...rels.map((r) => entry(tab.id, "relations", r.id, null)),
          ...mates.map((m) => entry(tab.id, "mates", m.id, null)),
          ...conns.map((id) => entry(tab.id, "connectors", id, null)),
          ...[...gone.keys()].map((id) => entry(tab.id, "instances", id, null)),
        ];
        const list = [...gone.values()];
        return commit(batch(ops), list.length === 1 ? `Deleted ${list[0].name}` : `Deleted ${list.length} instances`, {
          deleted: list.map((i) => ({ id: i.id, name: i.name })),
          ...(mates.length ? { mates_deleted: mates.map((m) => m.name) } : {}),
          ...(rels.length ? { relations_deleted: rels.map((r) => r.name) } : {}),
        });
      },
    },
    {
      name: "add_relation",
      description:
        "Couple the motion of two mates: gear (rotations, ratio = turns of b per turn of a), rack_pinion (a rotation and a slide, distance_per_rev mm), screw (inside one cylindrical mate, pitch mm), linear (two slides, ratio), geneva (intermittent indexing: mate_b advances 360°/slots once per turn of mate_a and dwells the rest; phase aligns mate_a = 0° with mid-index 0° or dwell 180°). reverse turns the coupling around. Belts and chains between pulleys are gear relations with the tooth-count ratio (same direction).",
      parameters: obj({
        tab: TAB("Assembly"),
        kind: { type: "string", enum: [...RELATION_KINDS], description: "Relation type" },
        mate_a: str("First mate (id or name)"),
        mate_b: str("Second mate (not for screw)"),
        ratio: { type: "number", description: "gear and linear: b's motion per unit of a's" },
        distance_per_rev: { type: "number", description: "rack_pinion: mm of slide per turn" },
        pitch: { type: "number", description: "screw: mm per turn" },
        slots: { type: "integer", minimum: 3, description: "geneva: number of slots on the Geneva wheel (3 or more, default 6)" },
        crank_ratio: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 1, description: "geneva: R_pin / center_distance (default sin(180° / slots))" },
        phase: { type: "number", description: "geneva: driver offset in degrees at mate_a = 0° (0 = mid-index, 180 = dwell centre; default 0)" },
        reverse: { type: "boolean" },
        name: str("Name"),
      }, ["kind", "mate_a"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const kind = String(args.kind);
        const { item: ma, error: ea } = byIdOrName(d.mates, args.mate_a, "mate");
        if (!ma) return { ok: false, error: `mate_a: ${ea}` };
        let mb: Mate | undefined;
        if (kind !== "screw") {
          const r = byIdOrName(d.mates, args.mate_b, "mate");
          if (!r.item) return { ok: false, error: `mate_b: ${r.error}` };
          mb = r.item;
        }
        let relKind: Relation["kind"];
        if (kind === "geneva") {
          const slots = args.slots == null ? 6 : Number(args.slots);
          if (!Number.isInteger(slots) || slots < 3) return { ok: false, error: `slots: a Geneva drive needs an integer of 3 or more slots; got ${String(args.slots)}` };
          const crankRatio = args.crank_ratio == null ? Math.sin(Math.PI / slots) : Number(args.crank_ratio);
          if (!Number.isFinite(crankRatio) || crankRatio <= 0 || crankRatio >= 1) return { ok: false, error: `crank_ratio: must be between 0 and 1; got ${String(args.crank_ratio)}` };
          const phase = typeof args.phase === "number" && Number.isFinite(args.phase) ? args.phase : 0;
          const r0 = solve(d);
          if ("error" in r0) return { ok: false, error: `The solver failed: ${r0.error}` };
          const vals = jointValues(d, r0);
          const offset = genevaOffsetDeg(slots, crankRatio, phase, vals[ma.id] ?? 0, vals[mb!.id] ?? 0, args.reverse === true);
          relKind = {
            type: "geneva",
            slots,
            ...(args.crank_ratio != null ? { crank_ratio: crankRatio } : {}),
            ...(phase !== 0 ? { phase } : {}),
            ...(offset !== 0 ? { offset } : {}),
          };
        } else {
          const need = { gear: "ratio", linear: "ratio", rack_pinion: "distance_per_rev", screw: "pitch" }[kind]!;
          const value = args[need];
          if (typeof value !== "number" || value === 0) return { ok: false, error: `${need}: a ${kind.replace("_", " ")} relation needs a non-zero ${need}` };
          relKind = { type: kind, [need]: value };
        }
        const id = nowId(host, "r");
        const baseName = kind === "rack_pinion" ? "Rack and pinion" : kind[0].toUpperCase() + kind.slice(1);
        const rel: Relation = {
          id, name: typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName(baseName, Object.values(d.relations).map((r) => r.name)),
          kind: relKind, mate_a: ma.id, mate_b: mb?.id ?? "", reverse: args.reverse === true, suppressed: false,
        };
        const d2 = { ...d, relations: { ...d.relations, [id]: rel } };
        const r = solve(d2);
        if ("error" in r) return { ok: false, error: `The solver failed: ${r.error}` };
        const rr = r.relations?.find((x) => x.id === id);
        if (rr && rr.status !== "satisfied" && rr.status !== "ok") return { ok: false, error: `Not added: ${rr.message ?? rr.status}` };
        if (r.status === "conflicting") return { ok: false, error: `Not added: the assembly would conflict (${solveWords(r)}).` };
        return commit(entry(tab.id, "relations", id, rel), `Added ${kind.replace("_", " ")} relation ${rel.name}`, { relation: rel, solve: solveSummary(d2, r) });
      },
    },
    {
      name: "delete_relation",
      description: "Delete motion relations (gear, rack_pinion, screw, linear, geneva, cam, motion_link). Destructive: only when the user asked for it or agreed.",
      parameters: obj({ tab: TAB("Assembly"), relations: { type: "array", items: { type: "string" }, minItems: 1, description: "Relation ids or names" }, confirmed: CONFIRM }, ["relations"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const gone: Relation[] = [];
        for (const k of args.relations as string[]) {
          const { item, error: e2 } = byIdOrName(d.relations, k, "relation");
          if (!item) return { ok: false, error: e2! };
          gone.push(item);
        }
        const ops: Op[] = gone.map((r) => entry(tab.id, "relations", r.id, null));
        return commit(batch(ops), `Deleted relation${gone.length > 1 ? "s" : ""} ${gone.map((r) => r.name).join(", ")}`, { deleted: gone.map((r) => r.name) });
      },
    },
    {
      name: "drive_mate",
      description: "Set a joint's value (a revolute's angle in degrees, a slider's position in mm) and move the assembly there exactly, as the Joints panel does: every other joint is held where it is (a gear or belt partner follows its relation) and big moves go in steps. Refused outside the mate's limits. The new pose is saved; set_joints sets several at once.",
      parameters: obj({ tab: TAB("Assembly"), mate: str("Mate id or name"), value: { type: "number", description: "Degrees for rotations, mm for slides" }, dof: { type: "string", enum: DOF_ENUM, description: "Which freedom (default the primary one)" } }, ["mate", "value"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        if (!host.assembly) return { ok: false, error: "The assembly solver is not available here." };
        const { item: m, error: e2 } = byIdOrName(d.mates, args.mate, "mate");
        if (!m) return { ok: false, error: e2! };
        const info = mateKind(m.kind)!;
        const dof = (args.dof as Dof | undefined) ?? info.measurable[0];
        if (!dof || !info.measurable.includes(dof)) return { ok: false, error: `${m.name} is a ${info.label.toLowerCase()} mate; ${info.measurable.length ? `it can be driven in ${info.measurable.join(", ")}` : "it has nothing to drive"}.` };
        const value = Number(args.value);
        const lim = m.limits?.find((l) => l.dof === dof);
        if (lim && ((lim.min != null && value < lim.min - 1e-9) || (lim.max != null && value > lim.max + 1e-9))) {
          return { ok: false, error: `${m.name} is limited to ${lim.min ?? "−∞"}…${lim.max ?? "∞"}${unitOfDof(dof)}; ${value}${unitOfDof(dof)} is outside. Change the limits with edit_mate first if that is intended.` };
        }
        let r: AssemblySolve;
        let extra: Record<string, unknown> = {};
        if (dof === info.measurable[0] && jointMates(d).some((j) => j.id === m.id)) {
          // The Joints panel's drive: the other joints held, exact values, stepped.
          const o = driveJoints(ctx, d, { [m.id]: value });
          if (o.error || !o.result) {
            // A cam that stops the drive says what it demands, and at which angle.
            const why = o.result ? await camWhy(host, d, o.result) : [];
            return { ok: false, error: `${m.name} cannot reach ${value}${unitOfDof(dof)}: ${o.error}${why.length ? `; ${why.join("; ")}` : ""}` };
          }
          r = o.result;
          const drift = Math.max(0, ...Object.keys(o.before).filter((id) => id !== m.id).map((id) => Math.abs((o.after[id] ?? 0) - (o.before[id] ?? 0))));
          extra = { value: r3(o.after[m.id] ?? value), held_drift: Math.round(drift * 1e6) / 1e6, steps: o.steps };
        } else {
          try {
            r = host.assembly.animate(solverInput(d), m.id, value, dof);
          } catch (e) {
            return { ok: false, error: `${m.name} cannot reach ${value}${unitOfDof(dof)}: ${e instanceof Error ? e.message : String(e)}` };
          }
          if (r.status === "conflicting") return { ok: false, error: `${m.name} cannot reach ${value}${unitOfDof(dof)}: the other mates hold it (${solveWords(r)}).` };
        }
        const moved = movedOps(tab.id, d, r);
        if (!moved.ops.length) return { ok: true, summary: `${m.name} is already at ${value}${unitOfDof(dof)}`, moved: [], ...extra };
        return commit(batch(moved.ops), `Drove ${m.name} to ${value}${unitOfDof(dof)}`, { moved: moved.names, values: mateRow(d, m, r).values, ...extra });
      },
    },
    {
      name: "solve_assembly",
      description: "Solve an assembly and report: fully defined or how many degrees of freedom are left, each instance's own freedom, and every mate's status (satisfied, redundant, unsatisfied with why). Read-only.",
      parameters: obj({ tab: TAB("Assembly") }),
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const r = solve(d);
        if ("error" in r) return { ok: false, error: r.error };
        const free = Object.values(d.instances).filter((i) => !i.fixed && !i.suppressed && (r.instance_dof?.[i.id] ?? 0) > 0);
        // Mates are only "satisfied" for the poses the solve leaves: parts it had to move were displaced, and are saved
        // where it put them (the Assembly tab commits them the same way), so the document says what the report says.
        const moved = movedOps(tab.id, d, r);
        const res = {
          ...solveSummary(d, r),
          free_instances: free.map((i) => ({ name: i.name, dof: r.instance_dof?.[i.id] })),
          mates: Object.values(d.mates).map((m) => mateRow(d, m, r)).filter((m) => m.status !== "satisfied" || m.values),
        };
        if (moved.ops.length && !host.readOnlyReason?.()) {
          const out = await commit(batch(moved.ops), `${tab.name}: parts moved to meet their mates`, { ...res, displaced_and_moved: moved.names });
          return out.ok ? { ...out, summary: solveWords(r) } : out;
        }
        return { ok: true, ...res, ...(moved.names.length ? { displaced: moved.names } : {}) };
      },
    },
    {
      name: "check_interference",
      description: "Find instances whose solids overlap (interference) at the current pose: pairs with the overlap volume in mm³, largest first, like the Assembly tab's Interference panel: parts of one link (rigid group) are not compared, pairs set aside with ignore_interference are skipped, and hardware (screws, nuts, library fasteners) can be left out. Optionally only pairs involving some instances. Parts that merely touch are not reported.",
      parameters: obj({
        tab: TAB("Assembly"),
        instances: { type: "array", items: { type: "string" }, description: "Only pairs involving these instances (ids or names)" },
        min_volume: { type: "number", minimum: 0, description: "Ignore overlaps smaller than this, mm³ (default 0.01)" },
        hardware: { type: "string", enum: ["include", "exclude", "only"], description: "Pairs with a screw, nut or other hardware: include (default), exclude, or only those" },
        same_link: { type: "boolean", description: "Also compare parts of the same rigid group (default false, as the app)" },
        ignored: { type: "boolean", description: "Also report pairs set aside with ignore_interference (default false)" },
      }),
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        if (!host.interference) return { ok: false, error: "Interference checks need the mesh kernel, which is not available here." };
        const live = Object.values(d.instances).filter((i) => !i.suppressed);
        const focus = new Set<string>();
        for (const k of (args.instances ?? []) as string[]) {
          const { item, error: e2 } = byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: e2! };
          focus.add(item.id);
        }
        const doc = host.doc();
        const hw = new Set(live.filter((i) => isHardwareInstance(doc, i)).map((i) => i.id));
        const linkOf = linkOfMap(d);
        const ignored = new Set(Object.keys(collectionsOf(tab)[IGNORES] ?? {}));
        const hwMode = (args.hardware as string | undefined) ?? "include";
        const meshes: MeshItem[] = [];
        const boxes = new Map<string, Box>();
        for (const i of live) {
          const { body } = await partBody(i);
          if (!body?.mesh || !body.bbox) continue;
          meshes.push({ id: i.id, positions: body.mesh.positions, indices: body.mesh.indices, transform: i.transform });
          boxes.set(i.id, boxMoved(body.bbox, i.transform));
        }
        const pairs: [string, string][] = [];
        const skipped = { same_link: 0, ignored: 0, hardware: 0 };
        for (let x = 0; x < meshes.length; x++) for (let y = x + 1; y < meshes.length; y++) {
          const a = meshes[x].id, b = meshes[y].id;
          if (focus.size && !focus.has(a) && !focus.has(b)) continue;
          if (!boxesOverlap(boxes.get(a)!, boxes.get(b)!)) continue;
          if (args.same_link !== true && linkOf.get(a) && linkOf.get(a) === linkOf.get(b)) { skipped.same_link++; continue; }
          if (args.ignored !== true && ignored.has(pairKey(a, b))) { skipped.ignored++; continue; }
          const anyHw = hw.has(a) || hw.has(b);
          if ((hwMode === "exclude" && anyHw) || (hwMode === "only" && !anyHw)) { skipped.hardware++; continue; }
          pairs.push([a, b]);
        }
        const min = typeof args.min_volume === "number" ? args.min_volume : 0.01;
        const hits = (await host.interference(meshes, pairs)).filter((h) => h.volume > min).sort((p, q) => q.volume - p.volume);
        // A sub-assembly is checked as one merged body, so "Main Shaft and Combustion Chamber Assembly overlap" alone
        // leaves the user opening every child to find the clash (jet-engine run, 2026-12-06). For a hit with a
        // sub-assembly on either side, its parts are checked again one by one: the largest few pairs say which.
        const leavesOf = new Map<string, { id: string; label: string; item: MeshItem; box: Box }[]>();
        const sidesOf = async (id: string) => {
          const inst = d.instances[id];
          if (!inst || inst.kind !== "assembly") return null;
          if (leavesOf.has(id)) return leavesOf.get(id)!;
          const out: { id: string; label: string; item: MeshItem; box: Box }[] = [];
          const exp = await expandSubassembly(inst.source as AsmSource, readAsm).catch(() => null);
          for (const [n, leaf] of (exp?.ok ? exp.leaves : []).entries()) {
            if (isLinkedRef(leaf.source)) continue;
            const regen = await regenOf(leaf.source.tab, leaf.source.configuration ?? null).catch(() => null);
            const body = regen?.bodies.find((b) => b.id === leaf.source.part);
            if (!body?.mesh || !body.bbox) continue;
            const transform = mulM(inst.transform, leaf.transform);
            out.push({ id: `${id}/${n}`, label: [inst.name, ...leaf.names].join(" › "), item: { id: `${id}/${n}`, positions: body.mesh.positions, indices: body.mesh.indices, transform }, box: boxMoved(body.bbox, transform) });
          }
          leavesOf.set(id, out);
          return out;
        };
        const partsOf = async (h: { a: string; b: string }) => {
          const [la, lb] = [await sidesOf(h.a), await sidesOf(h.b)];
          if (!la && !lb) return undefined;
          const side = (id: string, l: typeof la) => l ?? (meshes.some((m) => m.id === id) ? [{ id, label: d.instances[id]?.name ?? id, item: meshes.find((m) => m.id === id)!, box: boxes.get(id)! }] : []);
          const A = side(h.a, la), B = side(h.b, lb);
          const sub: [string, string][] = [];
          for (const x of A) for (const y of B) if (boxesOverlap(x.box, y.box)) sub.push([x.id, y.id]);
          if (!sub.length) return [];
          const label = new Map([...A, ...B].map((x) => [x.id, x.label]));
          const found = (await host.interference!([...A, ...B].map((x) => x.item), sub)).filter((x) => x.volume > min).sort((p, q) => q.volume - p.volume);
          return found.slice(0, 5).map((x) => ({ a: label.get(x.a) ?? x.a, b: label.get(x.b) ?? x.b, volume_mm3: r3(x.volume) }));
        };
        const detail = await Promise.all(hits.map((h) => partsOf(h)));
        return {
          ok: true,
          summary: hits.length ? `${hits.length} interfering pair${hits.length === 1 ? "" : "s"}` : "No interference",
          checked_pairs: pairs.length,
          skipped,
          interferences: hits.map((h, k) => ({ a: d.instances[h.a]?.name ?? h.a, b: d.instances[h.b]?.name ?? h.b, volume_mm3: r3(h.volume), ...(hw.has(h.a) || hw.has(h.b) ? { hardware: true } : {}), ...(detail[k]?.length ? { parts: detail[k] } : {}) })),
        };
      },
    },
    {
      name: "add_explode_step",
      description: "Add a step to the exploded view: move these instances by translate (mm, assembly axes). Steps play in order.",
      parameters: obj({ tab: TAB("Assembly"), instances: { type: "array", items: { type: "string" }, minItems: 1, description: "Instance ids or names" }, translate: vec3("Move by, mm") }, ["instances", "translate"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const ids: string[] = [];
        for (const k of args.instances as string[]) {
          const { item, error: e2 } = byIdOrName(d.instances, k, "instance");
          if (!item) return { ok: false, error: e2! };
          ids.push(item.id);
        }
        const steps = Object.values(d.explode_steps).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
        const id = nowId(host, "e");
        const step = { id, instances: ids, translate: args.translate as Vec3, order: host.orderKeyBetween(steps.at(-1)?.order ?? null, null) };
        return commit(entry(tab.id, "explode_steps", id, step), `Added explode step ${steps.length + 1} (${ids.map((i) => d.instances[i].name).join(", ")})`, { step: steps.length + 1 });
      },
    },

    // ------------------------------------------------------------ drawings
    {
      name: "create_drawing",
      description: "Make a Drawing tab of a part (or every part of a Component), or of an Assembly with every part where it is placed: a sheet with standard views at the largest scale that fits (the base view looks at the largest face), and, unless auto_dimension is false, overall, hole-size and hole-location dimensions with hole callouts on the orthographic views. An assembly drawing is not dimensioned by default; it can be exploded and show a display state, and add_balloons numbers its parts from the BOM.",
      parameters: obj({
        part_studio: TAB("Component (or Assembly) to draw:"),
        assembly: TAB("Or the Assembly to draw:"),
        exploded: str("Assembly only: \"all\" for every explode step, a number of steps, or a step id (up to and including it); default assembled"),
        display_state: str("Assembly only: a display state's name or id, whose hidden parts are left out"),
        part: str("Part id or name; default every solid in the Component"),
        configuration: str("Configuration"),
        name: str("Tab name; default \"Drawing of <part>\""),
        size: { type: "string", enum: ["a4", "a3", "a2", "a1", "a0", "ansi_a", "ansi_b", "ansi_c", "ansi_d", "ansi_e"], description: "Sheet size (default a3)" },
        standard: { type: "string", enum: ["iso", "ansi"], description: "iso (first-angle) or ansi (third-angle); default iso" },
        views: { type: "array", items: { type: "string", enum: ["front", "back", "top", "bottom", "left", "right", "iso"] }, description: 'Default ["front", "top", "right", "iso"]' },
        auto_dimension: { type: "boolean", description: "Dimension the views (default true for a part, false for an assembly)" },
      }),
      mutates: true,
      async run(args) {
        const reason = needDrawing();
        if (reason) return { ok: false, error: reason };
        const doc = host.doc();
        if (typeof args.assembly === "string") return createAssemblyDrawing(args);
        // An Assembly named as part_studio (or through the `tab` alias) is drawn as one.
        const named = findTab(doc, args.part_studio, "assembly").tab;
        if (named && typeof args.part_studio === "string") return createAssemblyDrawing({ ...args, assembly: named.id });
        if (args.exploded !== undefined || args.display_state !== undefined) return { ok: false, error: "exploded and display_state apply to an assembly drawing: give assembly instead of part_studio." };
        const { tab: ps, error } = findTab(doc, args.part_studio, "part_studio");
        if (!ps || ps.kind.type !== "part_studio") return { ok: false, error: `part_studio: ${error}` };
        const cfg = typeof args.configuration === "string" ? args.configuration : null;
        if (cfg && !(ps.kind.configurations ?? {})[cfg]) return { ok: false, error: `configuration: ${ps.name} has no configuration ${show(cfg)}` };
        let partName = ps.name;
        let part: string | null = null;
        if (typeof args.part === "string") {
          const regen = await regenOf(ps.id, cfg);
          const bodies = withPartNames(regen?.bodies ?? [], ps.kind);
          const k = args.part.replace(/^body:/, "");
          const hit = bodies.find((b) => b.id === k) ?? bodies.find((b) => b.name?.toLowerCase() === k.toLowerCase());
          if (!hit) return { ok: false, error: `part: ${ps.name} has no part ${show(args.part)}; parts: ${bodies.map((b) => `${b.name} (${b.id})`).join(", ") || "none"}` };
          part = hit.id;
          partName = hit.name ?? hit.id;
        }
        const tabs = orderedTabs(doc);
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : copyName(`Drawing of ${partName}`, tabs.map((t) => t.name));
        const standard = args.standard === "ansi" ? "ansi" : "iso";
        const sheetId = nowId(host, "s");
        const initialOrder = host.orderKeyBetween(null, null);
        const sheet: Sheet = {
          id: sheetId, name: "Sheet 1", order: initialOrder, size: (args.size as string) ?? "a3", landscape: true,
          projection: standard === "ansi" ? "third_angle" : "first_angle", title_block: { title: partName, sheet: "" }, views: [], annotations: [],
        };
        let drawing: DrawingDoc = { standard, sheets: [sheet] };
        const source: SourceRef = { document: doc.id, tab: ps.id, part, configuration: cfg };
        try {
          const { bboxes } = await host.drawingViews!(drawing, null, [source]);
          if (!bboxes[0]) return { ok: false, error: `${partName} has no solid geometry yet; model a solid first.` };
          const views = Array.isArray(args.views) ? (args.views as string[]).map((v) => (v === "iso" ? "iso" : v)) : null;
          drawing = preserveSheetOrders(drawing, host.drawing!.autoLayout(drawing, sheetId, source, bboxes[0], views).drawing);
        } catch (e) {
          return { ok: false, error: `The views could not be laid out: ${e instanceof Error ? e.message : String(e)}` };
        }
        let dims = { added: 0, callouts: 0 };
        if (args.auto_dimension !== false) {
          const r = await dimensionSheet(drawing, sheetId);
          if ("error" in r) return { ok: false, error: r.error };
          drawing = preserveSheetOrders(drawing, r.drawing);
          dims = { added: r.added, callouts: r.callouts };
        }
        const { sheets, ...settings } = drawing;
        const id = nowId(host, "drw");
        const order = host.orderKeyBetween(tabs.at(-1)?.order ?? null, null);
        const s = sheets[0].order ? sheets[0] : { ...sheets[0], order: initialOrder };
        const layoutWarnings = await sheetLayoutWarnings(drawing, s);
        return commit({ op: "create_tab", tab: { id, name, order, kind: { type: "drawing", collections: { settings: { main: settings }, sheets: { [s.id]: s } } } } }, `Added drawing ${name}`, {
          tab: { id, name },
          sheet: { id: s.id, size: s.size, scale: (s.title_block as Record<string, unknown> | undefined)?.scale },
          views: s.views.map((v) => ({ id: v.id, kind: v.kind.type, ...(v.kind.orientation ? { orientation: v.kind.orientation } : {}), ...(v.kind.direction ? { direction: v.kind.direction } : {}) })),
          dimensions: dims.added,
          hole_callouts: dims.callouts,
          ...(layoutWarnings.length ? { layout_warnings: layoutWarnings } : {}),
        });
      },
    },
    {
      name: "get_drawing",
      description: "A drawing's sheets, their views (id, kind, orientation, position, scale) and how many annotations of each kind; list_annotations gives each annotation's id, view, position and printed text.",
      parameters: obj({ tab: TAB("Drawing") }),
      async run(args) {
        const { tab, drawing, error } = drawingTab(args.tab);
        if (!tab || !drawing) return { ok: false, error: error! };
        return {
          ok: true,
          tab: { id: tab.id, name: tab.name },
          sheets: drawing.sheets.map((s) => ({
            id: s.id, name: s.name, size: s.size,
            views: s.views.map((v) => ({ id: v.id, kind: v.kind.type, ...(v.kind.orientation ? { orientation: v.kind.orientation } : {}), ...(v.kind.parent ? { parent: v.kind.parent, direction: v.kind.direction } : {}), position: v.position, scale: v.scale, ...(v.shaded ? { shaded: true } : {}), ...(typeof v.label === "string" && v.label ? { label: v.label } : {}) })),
            annotations: Object.entries(s.annotations.reduce<Record<string, number>>((m, a) => ({ ...m, [a.type]: (m[a.type] ?? 0) + 1 }), {})).map(([type, count]) => ({ type, count })),
          })),
        };
      },
    },
    {
      name: "set_drawing_options",
      description: "A drawing's settings, for every sheet: standard (iso or ansi), units (mm or in), decimals (the default precision of dimensions), decimal_separator (point or comma), trailing_zeros (millimetre values keep zeros to the precision: 5.50, not 5.5; off by default, as ISO 129-1 and ASME Y14.5 metric drop them) and font_height (mm). Settings left out keep their value.",
      parameters: obj({
        tab: TAB("Drawing"),
        standard: { type: "string", enum: ["iso", "ansi"] },
        units: { type: "string", enum: ["mm", "in"] },
        decimals: { type: "integer", minimum: 0, maximum: 6 },
        decimal_separator: { type: "string", enum: ["point", "comma"] },
        trailing_zeros: { type: "boolean" },
        font_height: { type: "number", minimum: 1.8, maximum: 10 },
      }),
      mutates: true,
      async run(args) {
        const { tab, error } = drawingTab(args.tab);
        if (!tab) return { ok: false, error: error! };
        const cur = ((collectionsOf(tab).settings?.main ?? {}) as Record<string, unknown>);
        const patch: Record<string, unknown> = {};
        for (const k of ["standard", "units", "decimal_separator", "trailing_zeros", "font_height"] as const) if (args[k] !== undefined) patch[k] = args[k];
        if (args.decimals !== undefined) patch.default_precision = args.decimals;
        if (!Object.keys(patch).length) return { ok: false, error: "Give at least one setting: standard, units, decimals, decimal_separator, trailing_zeros or font_height." };
        const value = { ...cur, ...patch };
        if (value.trailing_zeros === false) delete value.trailing_zeros;
        return commit({ op: "set_entry", tab: tab.id, collection: "settings", id: "main", value } as Op, `Drawing options of ${tab.name}`, { settings: value });
      },
    },
    {
      name: "add_drawing_view",
      description: "Add a view to a drawing sheet: a base view of a part in an orientation, a base view of an Assembly (every part where it is placed, optionally exploded or in a display state), a sheet-metal part's flat pattern with bend lines and its bend table (flat: true), or a view projected from another view (right, left, up, down; diagonal for isometric). The view is drawn by the kernel before it is kept.",
      parameters: obj({
        tab: TAB("Drawing"),
        sheet: str("Sheet id or name (default the first)"),
        parent: str("Project from this view id"),
        direction: { type: "string", enum: ["right", "left", "up", "down", "up_right", "up_left", "down_right", "down_left"], description: "Projection direction from the parent" },
        edge: str("Or edge ref (\"edge:<name>\") in parent to create an auxiliary view perpendicular to it"),
        part_studio: TAB("For a base view, the Component:"),
        assembly: TAB("Or, for a base view of an assembly, the Assembly:"),
        exploded: str("Assembly base view: \"all\", a number of steps, or a step id; default assembled"),
        display_state: str("Assembly base view: a display state's name or id"),
        part: str("For a base view, the part id (default every solid)"),
        orientation: { type: "string", enum: ["front", "back", "top", "bottom", "left", "right", "isometric", "dimetric"], description: "For a base view" },
        view_dir: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "For a base view, instead of orientation: the model direction you look along, from the eye toward the part (with view_up). Use it when the named views put the part the wrong way up, e.g. a shaft modelled along Z drawn lying down: view_dir [1, 0, 0], view_up [0, 1, 0]" },
        view_up: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "With view_dir: the model direction that points up on the sheet" },
        position: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Centre on the sheet, mm from the lower left" },
        scale: { type: "number", exclusiveMinimum: 0, description: "Scale (1 = 1:1); default the parent's or the sheet's" },
        flat: { type: "boolean", description: "For a base view of a sheet-metal part: its flat pattern, laid flat and seen from the fixed side (orientation top), with bend lines" },
        bend_table: { type: "boolean", description: "With flat: also add the bend table (bend, direction, angle, radius, allowance, length) to the sheet; default true" },
        shaded: { type: "boolean", description: "Shaded with edges: faces filled in the part colours under the lines (default true for isometric, dimetric and diagonal views, false otherwise)" },
        show_hidden: { type: "boolean", description: "Draw hidden lines (dashed); defaults to false for shaded, pictorial or flat views and true for unshaded orthographic views" },
        label: { type: "string", maxLength: 80, description: "Optional view title drawn below the view, e.g. 'FRONT VIEW', 'ISOMETRIC VIEW', 'EXPLODED VIEW', 'FORK'" },
      }),
      mutates: true,
      async run(args) {
        const reason = needDrawing();
        if (reason) return { ok: false, error: reason };
        const { tab, drawing, error } = drawingTab(args.tab);
        if (!tab || !drawing) return { ok: false, error: error! };
        const sheet = typeof args.sheet === "string" ? drawing.sheets.find((s) => s.id === args.sheet || s.name.toLowerCase() === String(args.sheet).toLowerCase()) : drawing.sheets[0];
        if (!sheet) return { ok: false, error: `No sheet ${show(args.sheet ?? "")}; sheets: ${drawing.sheets.map((s) => s.name).join(", ") || "none"}.` };
        const id = nowId(host, "v_");
        let view: View;
        // A custom orientation: the named ones assume a Z-up model, which lays
        // a part modelled along another axis on its side.
        let custom: { custom: { dir: number[]; up: number[] } } | undefined;
        if (args.view_dir !== undefined || args.view_up !== undefined) {
          const dir = args.view_dir as number[] | undefined;
          const up = args.view_up as number[] | undefined;
          if (!dir || !up) return { ok: false, error: "view_dir and view_up go together: the direction you look along and the model direction that points up on the sheet." };
          const len = (v: number[]) => Math.hypot(v[0], v[1], v[2]);
          const cross = [dir[1] * up[2] - dir[2] * up[1], dir[2] * up[0] - dir[0] * up[2], dir[0] * up[1] - dir[1] * up[0]];
          if (len(dir) < 1e-9 || len(up) < 1e-9 || len(cross) < 1e-6 * len(dir) * len(up)) return { ok: false, error: "view_dir and view_up must be non-zero and not parallel." };
          custom = { custom: { dir, up } };
        }
        if (typeof args.parent === "string") {
          const parent = sheet.views.find((v) => v.id === args.parent);
          if (!parent) return { ok: false, error: `parent: no view ${show(args.parent)} on ${sheet.name}; views: ${sheet.views.map((v) => v.id).join(", ")}` };
          if (typeof args.edge === "string") {
            const edge = args.edge.replace(/^edge:/, "");
            const step = 100 * (parent.scale ?? 1);
            view = { id, position: (args.position as [number, number]) ?? [parent.position[0] + step, parent.position[1] + step * 0.6], scale: (args.scale as number) ?? parent.scale, show_hidden: true, kind: { type: "auxiliary", parent: parent.id, edge } };
          } else {
            if (typeof args.direction !== "string") return { ok: false, error: "direction: say which way to project (right, up, …) or give edge for an auxiliary view." };
            const dir = args.direction;
            const step = 120 * (parent.scale ?? 1);
            const dx = dir.includes("right") ? step : dir.includes("left") ? -step : 0;
            const dy = dir.includes("up") ? step : dir.includes("down") ? -step : 0;
            view = { id, position: (args.position as [number, number]) ?? [parent.position[0] + dx, parent.position[1] + dy], scale: (args.scale as number) ?? parent.scale, show_hidden: !dir.includes("_"), kind: { type: "projected", parent: parent.id, direction: dir } };
          }
        } else if (typeof args.assembly === "string") {
          const { tab: asm, error: e2 } = findTab(host.doc(), args.assembly, "assembly");
          if (!asm) return { ok: false, error: `assembly: ${e2}` };
          const ds = displayStateOf(asm, args.display_state);
          if (ds.error) return { ok: false, error: ds.error };
          const source: SourceRef = { document: host.doc().id, tab: asm.id, part: null, configuration: null, ...(ds.id ? { display_state: ds.id } : {}) };
          const base = sheet.views.find((v) => v.kind.type === "base");
          const exploded = typeof args.exploded === "string" && args.exploded !== "none" ? args.exploded : null;
          view = { id, position: (args.position as [number, number]) ?? [60, 60], scale: (args.scale as number) ?? base?.scale ?? 1, show_hidden: true, kind: { type: "base", source, orientation: custom ?? (args.orientation as string) ?? "front" }, ...(exploded ? { exploded } : {}) };
        } else {
          const { tab: ps, error: e2 } = findTab(host.doc(), args.part_studio, "part_studio");
          if (!ps) return { ok: false, error: `part_studio: ${e2}` };
          const source: SourceRef = { document: host.doc().id, tab: ps.id, part: typeof args.part === "string" ? args.part.replace(/^body:/, "") : null, configuration: null, ...(args.flat ? { flat: true } : {}) };
          const base = sheet.views.find((v) => v.kind.type === "base");
          view = { id, position: (args.position as [number, number]) ?? [60, 60], scale: (args.scale as number) ?? base?.scale ?? 1, show_hidden: !args.flat, kind: { type: "base", source, orientation: custom ?? (args.orientation as string) ?? (args.flat ? "top" : "front") } };
        }
        // Pictorial views are shaded unless told otherwise, as the coloured isometric of a part drawing.
        const pictorial = String(view.kind.direction ?? "").includes("_") || view.kind.orientation === "isometric" || view.kind.orientation === "dimetric";
        const shaded = typeof args.shaded === "boolean" ? args.shaded : pictorial && !args.flat;
        if (shaded) view.shaded = true;
        if (typeof args.show_hidden === "boolean") view.show_hidden = args.show_hidden;
        else if (shaded) view.show_hidden = false;
        if (typeof args.label === "string" && args.label.trim()) view.label = args.label.trim();
        let next: Sheet = { ...sheet, views: [...sheet.views, view] };
        const d2: DrawingDoc = { ...drawing, sheets: drawing.sheets.map((s) => (s.id === sheet.id ? next : s)) };
        let addViewProblems: LayoutProblem[] = [];
        let scaleNote: string | undefined;
        try {
          const geo = await host.drawingViews!(d2, sheet.id, []);
          if (!geo.views[id]) return { ok: false, error: "The kernel drew nothing for this view; check the part and orientation." };
          // No position given: beside the parent at its drawn size (projected views stay aligned with it), or the nearest free space.
          if (!args.position) {
            const vb = viewBounds(geo.views[id] as ViewGeo);
            const parent = view.kind.type === "projected" ? sheet.views.find((v) => v.id === view.kind.parent) : undefined;
            const pb = parent ? viewBounds(geo.views[parent.id] as ViewGeo) : null;
            const dir = String(view.kind.direction ?? "");
            if (vb && parent && pb && !dir.includes("_")) {
              const ps = parent.scale ?? 1;
              const gap = 20;
              const pos: [number, number] = [...parent.position];
              if (dir === "right") pos[0] = parent.position[0] + ps * pb[1][0] - (view.scale ?? 1) * vb[0][0] + gap;
              if (dir === "left") pos[0] = parent.position[0] + ps * pb[0][0] - (view.scale ?? 1) * vb[1][0] - gap;
              if (dir === "up") pos[1] = parent.position[1] + ps * pb[1][1] - (view.scale ?? 1) * vb[0][1] + gap;
              if (dir === "down") pos[1] = parent.position[1] + ps * pb[0][1] - (view.scale ?? 1) * vb[1][1] - gap;
              view.position = pos;
            } else if (vb) {
              const orig = view.scale ?? 1;
              let sc = orig;
              let p = freePosition(next as unknown as DrawingSheet, geo as DrawingGeometry, drawing.standard, id, vb, sc, view.position);
              if (!p && typeof args.scale !== "number") {
                for (const smaller of PREFERRED_SCALES) {
                  if (smaller >= sc) continue;
                  p = freePosition(next as unknown as DrawingSheet, geo as DrawingGeometry, drawing.standard, id, vb, smaller, view.position);
                  if (p) { sc = smaller; break; }
                }
              }
              if (sc !== orig) scaleNote = `Scaled view to ${scaleText(sc)} to fit free space on the sheet.`;
              view.scale = sc;
              if (p) view.position = p;
            }
          }
          // R7-B: a flat-pattern view brings its bend table (a table annotation, as the BOM's).
          const bends = geo.bend_tables?.[id];
          if (args.flat && args.bend_table !== false && bends?.length) {
            const r = (v: number, d = 2) => String(Math.round(v * 10 ** d) / 10 ** d);
            const bendId = nowId(host, "bt_");
            const columns = [["bend", "BEND", 14], ["dir", "DIRECTION", 24], ["angle", "ANGLE", 16], ["radius", "RADIUS", 16], ["ba", "ALLOWANCE", 28], ["len", "LENGTH", 22]].map(([key, header, width]) => ({ key, header, width: Number(width) }));
            const rows = bends.map((b) => [b.id, b.direction.toUpperCase(), `${r(b.angle)}°`, r(b.radius, 3), r(b.allowance, 3), r(b.length)]);
            const tableW = columns.reduce((s, c) => s + c.width, 0);
            const tableH = 6 * (rows.length + 1);
            const placedTable = freeTablePosition(next as unknown as DrawingSheet, geo as DrawingGeometry, drawing.standard, [tableW, tableH], bendId);
            next = {
              ...next,
              annotations: [...next.annotations, {
                type: "bom_table", id: bendId,
                position: placedTable?.position ?? [25, sheetHeight(sheet) - 25],
                anchor: placedTable?.anchor ?? "top_left",
                columns,
                rows,
              }],
            };
          }
          addViewProblems = layoutProblems(next as unknown as DrawingSheet, geo as DrawingGeometry, drawing.standard);
        } catch (e) {
          return { ok: false, error: `The view could not be drawn: ${e instanceof Error ? e.message : String(e)}` };
        }
        return commit(entry(tab.id, "sheets", sheet.id, next), `Added a view to ${tab.name}`, {
          view: { id, kind: view.kind.type, position: view.position, scale: view.scale, show_hidden: !!view.show_hidden, ...(view.shaded ? { shaded: true } : {}), ...(typeof view.label === "string" && view.label ? { label: view.label } : {}) },
          ...(scaleNote ? { note: scaleNote } : {}),
          ...(addViewProblems.length ? { layout_warnings: addViewProblems.map((p) => p.message) } : {}),
        });
      },
    },
    {
      name: "auto_dimension",
      description: "Dimension a drawing's views automatically: overall sizes, one diameter per hole size (\"4× ⌀6.5\"), hole locations, and hole callouts on views that look down the holes. Running it again replaces the automatic dimensions it made before.",
      parameters: obj({ tab: TAB("Drawing"), sheet: str("Sheet id or name (default the first)"), view: str("Only this view id (default every orthographic view)") }),
      mutates: true,
      async run(args) {
        const reason = needDrawing();
        if (reason) return { ok: false, error: reason };
        const { tab, drawing, error } = drawingTab(args.tab);
        if (!tab || !drawing) return { ok: false, error: error! };
        const sheet = typeof args.sheet === "string" ? drawing.sheets.find((s) => s.id === args.sheet || s.name.toLowerCase() === String(args.sheet).toLowerCase()) : drawing.sheets[0];
        if (!sheet) return { ok: false, error: `No sheet ${show(args.sheet ?? "")}.` };
        if (typeof args.view === "string" && !sheet.views.some((v) => v.id === args.view)) return { ok: false, error: `No view ${show(args.view)} on ${sheet.name}; views: ${sheet.views.map((v) => v.id).join(", ")}` };
        const r = await dimensionSheet(drawing, sheet.id, args.view as string | undefined);
        if ("error" in r) return { ok: false, error: r.error };
        const ops = sheetOps(tab.id, drawing, r.drawing);
        if (!ops.length) return { ok: true, summary: "Nothing to dimension", dimensions: 0 };
        return commit(batch(ops), `Auto-dimensioned ${tab.name}`, { dimensions: r.added, hole_callouts: r.callouts });
      },
    },
    {
      name: "export_drawing",
      description: "Export a drawing to a file: pdf (every sheet), svg or dxf (one sheet). Where files cannot be written (the hosted MCP endpoint), the file comes back attached to the result instead.",
      parameters: obj({ tab: TAB("Drawing"), format: { type: "string", enum: ["pdf", "svg", "dxf"] }, path: str("File to write; leave out on the hosted endpoint to get the file attached"), sheet: str("Sheet id or name for svg and dxf (default the first)") }, ["format"]),
      async run(args) {
        const reason = needDrawing();
        if (reason) return { ok: false, error: reason };
        const inline = host.inlineFiles?.() ?? false;
        if (!host.writeFile && !inline) return { ok: false, error: "Files cannot be written here." };
        if (!inline && typeof args.path !== "string") return { ok: false, error: "path: say where to write the file." };
        const { tab, drawing, error } = drawingTab(args.tab);
        if (!tab || !drawing) return { ok: false, error: error! };
        if (!drawing.sheets.length) return { ok: false, error: `${tab.name} has no sheet yet.` };
        const fmt = String(args.format);
        const one = typeof args.sheet === "string" ? drawing.sheets.find((s) => s.id === args.sheet || s.name.toLowerCase() === String(args.sheet).toLowerCase()) : drawing.sheets[0];
        if (!one) return { ok: false, error: `No sheet ${show(args.sheet ?? "")}.` };
        const geometry: Record<string, unknown> = {};
        let bytes: Uint8Array;
        if (fmt === "pdf") {
          // As the Drawing tab exports: a view id another sheet already used is renamed (one geometry map for all
          // sheets), and with several sheets each title block is filled from its own sheet's part.
          const multi = drawing.sheets.length > 1;
          const seen = new Set<string>();
          const out: typeof drawing.sheets = [];
          for (const s of drawing.sheets) {
            const sv = s.views.length ? ((await host.drawingViews!(drawing, s.id, [])).views as Record<string, unknown>) : {};
            const { sheet: re, renamed } = remapViewIds(s, seen);
            for (const v of s.views) {
              const id = renamed.get(v.id) ?? v.id;
              seen.add(id);
              if (sv[v.id] !== undefined) geometry[id] = sv[v.id];
            }
            out.push(multi ? bakeTitleProps(re, await titleProps(s)) : re);
          }
          bytes = host.drawing!.pdf({ ...drawing, sheets: out }, [], geometry, multi ? {} : await titleProps(one));
        } else {
          if (one.views.length) Object.assign(geometry, (await host.drawingViews!(drawing, one.id, [])).views);
          const props = await titleProps(one);
          const f = fmt === "svg" ? host.drawing!.svg : host.drawing!.dxf;
          if (!f) return { ok: false, error: `${fmt} export is not available here.` };
          bytes = new TextEncoder().encode(f(drawing, one.id, geometry, props));
        }
        const sheets = fmt === "pdf" ? drawing.sheets.length : 1;
        if (inline) {
          const name = `${tab.name.replace(/[^\w .()-]+/g, "_").trim() || "drawing"}.${fmt}`;
          const media_type = fmt === "pdf" ? "application/pdf" : fmt === "svg" ? "image/svg+xml" : "image/vnd.dxf";
          return { ok: true, bytes: bytes.byteLength, format: fmt, sheets, file: { name, media_type, data: base64(bytes) }, note: `${name} is attached to this result: this endpoint cannot write to your computer.` };
        }
        const path = host.writeFile!(String(args.path), bytes);
        return { ok: true, path, bytes: bytes.byteLength, format: fmt, sheets };
      },
    },

    // ------------------------------------------------------------ BOM
    {
      name: "create_bom",
      description: "Add a BOM tab listing an assembly's parts (one line per part and configuration, with quantities, materials and masses) and return its rows.",
      parameters: obj({ assembly: TAB("Assembly to list:"), name: str("Tab name; default \"BOM of <assembly>\"") }),
      mutates: true,
      async run(args) {
        const doc = host.doc();
        const { tab: asm, error } = findTab(doc, args.assembly, "assembly");
        if (!asm) return { ok: false, error: `assembly: ${error}` };
        const tabs = orderedTabs(doc);
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : copyName(`BOM of ${asm.name}`, tabs.map((t) => t.name));
        const id = nowId(host, "bom");
        const res = await commit({ op: "create_tab", tab: { id, name, order: host.orderKeyBetween(tabs.at(-1)?.order ?? null, null), kind: { type: "bom", collections: { settings: { main: { assembly: asm.id } } } } } }, `Added BOM ${name}`, { tab: { id, name } });
        if (!res.ok) return res;
        const { bom, error: e2 } = await generateBom(id);
        return { ...res, ...(bom ? { rows: bomRows(bom), totals: bom.totals } : { note: e2 }) };
      },
    },
    {
      name: "get_bom",
      description: "A BOM's rows (item, part number, name, quantity, material, mass, cost, purchased…) and totals, generated from its assembly now. With sub-assemblies: flatten true lists every part once with its total quantity; flatten false keeps the tree (level and kind on each row, quantities per sub-assembly, total_qty overall). Without flatten, the BOM tab's own view.",
      parameters: obj({ tab: TAB("BOM"), flatten: { type: "boolean", description: "true: parts only, totals across sub-assemblies; false: the structured tree" } }),
      async run(args) {
        const { tab, error } = findTab(host.doc(), args.tab, "bom");
        if (!tab) return { ok: false, error: error! };
        const { bom, error: e2 } = await generateBom(tab.id, typeof args.flatten === "boolean" ? (args.flatten ? "parts_only" : "structured") : undefined);
        if (!bom) return { ok: false, error: e2! };
        return { ok: true, tab: { id: tab.id, name: tab.name }, columns: bom.columns.map((c) => c.key), rows: bomRows(bom), totals: bom.totals, ...(bom.warnings?.length ? { warnings: bom.warnings } : {}) };
      },
    },
    {
      name: "set_bom_properties",
      description: `Set a part's BOM properties: ${BOM_FIELDS.join(", ")} (cost in the BOM's currency, mass in kg overrides the computed one). The part is a BOM row's key, its name, or "<component>:<part id>[@configuration]".`,
      parameters: obj({
        tab: TAB("BOM"),
        part: str("Row key or part name"),
        properties: { type: "object", description: "Fields to set; null clears one" },
      }, ["part", "properties"]),
      mutates: true,
      async run(args) {
        const { tab, error } = findTab(host.doc(), args.tab, "bom");
        if (!tab) return { ok: false, error: error! };
        const props = args.properties as Record<string, unknown>;
        const bad = Object.keys(props).filter((k) => !(BOM_FIELDS as readonly string[]).includes(k));
        if (bad.length) return { ok: false, error: `Unknown properties ${bad.join(", ")}; use ${BOM_FIELDS.join(", ")}.` };
        const { bom, error: e2 } = await generateBom(tab.id);
        if (!bom) return { ok: false, error: e2! };
        const rows = bomRows(bom);
        const k = String(args.part);
        const row = rows.find((r) => r.key === k) ?? rows.find((r) => String(r.name ?? "").toLowerCase() === k.toLowerCase());
        if (!row) return { ok: false, error: `No BOM row ${show(k)}; rows: ${rows.map((r) => `${r.name} (${r.key})`).join(", ")}.` };
        const key = String(row.key);
        const existing = ((collectionsOf(tab).properties ?? {})[key] ?? {}) as Record<string, unknown>;
        const value: Record<string, unknown> = { ...existing };
        for (const [f, v] of Object.entries(props)) {
          if (v === null) delete value[f];
          else value[f] = f === "cost" || f === "mass" ? Number(v) : f === "purchased" ? Boolean(v) : v;
        }
        return commit(entry(tab.id, "properties", key, Object.keys(value).length ? value : null), `BOM: ${row.name}: ${Object.entries(props).map(([f, v]) => (f === "purchased" ? (v ? "purchased" : "made") : `${f.replace("_", " ")} ${v ?? "cleared"}`)).join(", ")}`, { key });
      },
    },
    {
      name: "export_bom",
      description: "Write a BOM as CSV.",
      parameters: obj({ tab: TAB("BOM"), path: str("File to write") }, ["path"]),
      async run(args) {
        if (!host.writeFile || !host.bom?.csv) return { ok: false, error: "CSV export is not available here." };
        const { tab, error } = findTab(host.doc(), args.tab, "bom");
        if (!tab) return { ok: false, error: error! };
        const { bom, error: e2 } = await generateBom(tab.id);
        if (!bom) return { ok: false, error: e2! };
        const text = host.bom.csv(bom);
        const path = host.writeFile(String(args.path), new TextEncoder().encode(text));
        return { ok: true, path, rows: bom.lines.length };
      },
    },
    {
      name: "add_bom_table",
      description:
        "Put a Bill of Materials (BOM) table on a drawing sheet from a BOM tab (or directly from the assembly on the sheet). Places the table in clear space avoiding views, revision table, title block and other tables, matching add_balloons item numbers; running it again replaces the previous BOM table.",
      parameters: obj({
        drawing: str("Drawing tab id or name"),
        sheet: str("Sheet id or name (default the first)"),
        bom: str("BOM tab id or name (default: matching BOM tab, or built directly from the assembly)"),
        assembly: str("Assembly tab id or name when no BOM tab exists yet"),
        columns: { type: "array", items: { type: "string" }, description: 'Columns to show, e.g. ["item", "part_number", "name", "qty", "material"]' },
        flatten: { type: "boolean", description: "True: flat parts-only list; false: structured indented list" },
        position: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Anchor corner [x, y] in sheet mm (default: picked in free space)" },
        anchor: { type: "string", enum: ["top_left", "top_right", "bottom_left", "bottom_right"], description: "Which corner position names" },
      }),
      mutates: true,
      async run(args) {
        const dt = drawingTab(args.drawing ?? args.tab);
        if (!dt.tab || !dt.drawing) return { ok: false, error: dt.error! };
        const sk = typeof args.sheet === "string" ? args.sheet.toLowerCase() : null;
        const sheet = sk ? dt.drawing.sheets.find((s) => s.id === args.sheet || (s.name ?? "").toLowerCase() === sk) : dt.drawing.sheets[0];
        if (!sheet) return { ok: false, error: `No sheet ${show(args.sheet)} on ${dt.tab.name}.` };
        const doc = host.doc();
        const viewMode = typeof args.flatten === "boolean" ? (args.flatten ? "parts_only" : "structured") : undefined;
        let bom: Bom | undefined;
        let err: string | undefined;
        if (args.bom != null) {
          const bTab = findTab(doc, args.bom, "bom");
          if (!bTab.tab) return { ok: false, error: bTab.error! };
          ({ bom, error: err } = await generateBom(bTab.tab.id, viewMode));
        } else {
          const asmFromSheet = sheet.views.find((v) => v.kind.type === "base" && v.kind.source?.tab && doc.tabs[v.kind.source.tab]?.kind.type === "assembly")?.kind.source?.tab;
          const asmTab = args.assembly != null ? findTab(doc, args.assembly, "assembly").tab : asmFromSheet ? doc.tabs[asmFromSheet] : orderedTabs(doc).find((t) => t.kind.type === "assembly");
          const matchingBom = orderedTabs(doc).find((t) => {
            if (t.kind.type !== "bom") return false;
            const target = ((t.kind.collections?.settings as { main?: { assembly?: string } } | undefined)?.main?.assembly);
            return !asmTab || !target || target === asmTab.id;
          });
          if (matchingBom) {
            ({ bom, error: err } = await generateBom(matchingBom.id, viewMode));
          } else if (asmTab) {
            const tmpId = "__tmp_bom__";
            const synthDoc: Document = {
              ...doc,
              tabs: { ...doc.tabs, [tmpId]: { id: tmpId, name: "BOM", order: "zzz", kind: { type: "bom", collections: { settings: { main: { assembly: asmTab.id } } } } } },
            };
            ({ bom, error: err } = await generateBom(tmpId, viewMode, synthDoc));
          } else {
            return { ok: false, error: "Give bom or assembly, or add an assembly view to the drawing first." };
          }
        }
        if (!bom) return { ok: false, error: err ?? "Could not generate BOM." };
        const wantKeys = Array.isArray(args.columns) && args.columns.length
          ? args.columns.map(String)
          : ["item", "part_number", "name", "qty", "material"];
        const colIdx = wantKeys
          .map((k) => ({ key: k, idx: bom!.columns.findIndex((c) => c.key === k) }))
          .filter((x) => x.idx >= 0);
        const chosen = colIdx.length ? colIdx : bom.columns.map((c, idx) => ({ key: c.key, idx })).slice(0, 5);
        const BOM_WIDTHS: Record<string, number> = { item: 14, part_number: 32, name: 48, type: 22, description: 55, qty: 14, material: 32, made_by: 24, vendor: 28, mass: 20, cost: 20, ext_cost: 24, purchased: 22 };
        const columns = chosen.map(({ key, idx }) => ({
          key,
          header: (bom!.columns[idx]?.label || key).toUpperCase(),
          width: BOM_WIDTHS[key] ?? 24,
        }));
        const rows = bom.lines.map((l) => chosen.map(({ key, idx }) => {
          if (key === "item" && l.level > 0) return `${"  ".repeat(l.level)}${l.cells[idx] ?? ""}`;
          const v = l.cells[idx];
          return v == null ? "" : String(v);
        }));
        const tableW = columns.reduce((s, c) => s + c.width, 0);
        const tableH = 6 * (rows.length + 1);
        const geo = ((await host.drawingViews?.(dt.drawing, sheet.id, []).catch(() => null)) ?? { views: {} }) as DrawingGeometry;
        let position: [number, number];
        let anchor: "top_left" | "top_right" | "bottom_left" | "bottom_right";
        if (Array.isArray(args.position)) {
          position = args.position as [number, number];
          anchor = (args.anchor as "top_left" | "top_right" | "bottom_left" | "bottom_right" | undefined) ?? "top_left";
        } else {
          const picked = freeTablePosition(sheet as unknown as DrawingSheet, geo, dt.drawing.standard, [tableW, tableH], "bom");
          position = picked?.position ?? [25, sheetHeight(sheet) - 25];
          anchor = (args.anchor as "top_left" | "top_right" | "bottom_left" | "bottom_right" | undefined) ?? picked?.anchor ?? "top_left";
        }
        const ann = { type: "bom_table", id: "bom", position, anchor, columns, rows };
        const next: Sheet = { ...sheet, annotations: [...sheet.annotations.filter((a) => a.id !== "bom"), ann as never] };
        const problems = layoutProblems(next as unknown as DrawingSheet, geo, dt.drawing.standard);
        return commit(entry(dt.tab.id, "sheets", sheet.id, next), `Added BOM table (${rows.length} rows) to ${dt.tab.name}`, {
          table: { id: "bom", rows: rows.length, columns: columns.map((c) => c.header), position, anchor },
          ...(problems.length ? { layout_warnings: problems.map((p) => p.message) } : {}),
        });
      },
    },
  ];

  tools.push(...assemblyExtraTools(ctx));
  // Cams, motion links, as-built joints, reach a pose, find a joint's limits (jointTools.ts).
  tools.push(...jointTools({ ...ctx, regen: (tab, cfg) => regenOf(tab, cfg ?? null) }));
  // Release drawings (drawingTools.ts): the same set in the app's Assistant and the MCP server.
  tools.push(...drawingTools({
    doc: () => host.doc(),
    drawingTab: (k) => drawingTab(k) as { tab?: Tab; drawing?: DrawingData; error?: string },
    drawingViews: host.drawingViews && host.drawing ? (d, sheet, sources) => host.drawingViews!(d, sheet, sources) as Promise<DrawingGeometry> : undefined,
    commit,
    newId: (p) => host.newId(p),
    orderKeyBetween: (a, b) => host.orderKeyBetween(a, b),
    titleProps: (sheet) => titleProps(sheet as unknown as Sheet),
    displayList: host.drawing?.displayList ? (d, sheet, geometry, props) => host.drawing!.displayList!(d, sheet, geometry, props) : undefined,
    moveView: host.drawing?.moveView ? (d, sheet, view, x, y) => preserveSheetOrders(d as DrawingDoc, host.drawing!.moveView!(d, sheet, view, x, y) as unknown as DrawingData) : undefined,
    arrange: host.drawing?.arrange ? (d, sheet, geometry, props, ids) => {
      const r = host.drawing!.arrange!(d, sheet, geometry, props, ids) as unknown as { drawing: DrawingData; moved: string[]; crowded: string[] };
      return { ...r, drawing: preserveSheetOrders(d as DrawingDoc, r.drawing) };
    } : undefined,
    bomItems: async (assembly) => {
      // The BOM tab of that assembly; a BOM without one lists the document's first assembly.
      const first = orderedTabs(host.doc()).find((t) => t.kind.type === "assembly")?.id;
      const bomTab = orderedTabs(host.doc()).find((t) => {
        if (t.kind.type !== "bom") return false;
        const of = (collectionsOf(t).settings?.main as { assembly?: string } | undefined)?.assembly ?? first;
        return assembly == null || of === assembly;
      });
      if (!bomTab) return null;
      const { bom } = await generateBom(bomTab.id);
      return bom ? Object.fromEntries(bom.lines.filter((l) => l.kind === "part" && l.item).map((l) => [l.key, String(l.item)])) : null;
    },
    solidsOf: async (tab) => ((await regenOf(tab, null).catch(() => null))?.bodies ?? []).filter((b) => (b as { kind?: string }).kind !== "surface").map((b) => b.id),
  }));
  // R7-C: the weldment cut list as a drawing table.
  tools.push(...weldDocTools({ doc: () => host.doc(), drawingTab: (k) => drawingTab(k) as ReturnType<WeldDocContext["drawingTab"]>, regenOf: (t, c) => regenOf(t, c), commit, findStudio: (k) => findTab(host.doc(), k, "part_studio") }));
  // CAM (cam.ts): offered where a gc-cam kernel is.
  if (host.cam) tools.push(...camTools(host));
  // R7-F: analysis (draft, curvature, thickness, deviation, continuity) and 3D PMI (analysis.ts).
  tools.push(...analysisTools(host));
  // Structural analysis with the 3D-printing criterion (fea.ts).
  tools.push(
    ...feaTools({
      doc: () => host.doc(),
      apply: (op, change) => host.apply(op, change),
      newId: (p) => host.newId(p),
      readOnlyReason: host.readOnlyReason ? () => host.readOnlyReason!() : undefined,
      feaRequest: host.feaRequest,
      currentTab: host.currentTab ? () => host.currentTab!() : undefined,
    }),
  );
  // Free-form deform: inspect_face_uv and deform with dry run (deformTools.ts).
  tools.push(
    ...deformTools({
      doc: () => host.doc(),
      apply: (op, change) => host.apply(op, change),
      regenTab: (t, c) => regenOf(t, c),
      orderKeyBetween: (x, y) => host.orderKeyBetween(x, y),
      newId: (p) => host.newId(p),
      analyze: host.analyze,
      readOnlyReason: host.readOnlyReason ? () => host.readOnlyReason!() : undefined,
    }),
  );
  // R7-I: design for manufacturing (dfm.ts).
  tools.push(...dfmTools(host));
  // R7-J: leader → follower teleoperation (teleop.ts).
  tools.push(...teleopTools(ctx));
  // Physics simulation (MuJoCo) tools (simTools.ts).
  tools.push(...simTools({ ...ctx, findTab }));
  // Display opacity of instances and parts (appearance.ts).
  tools.push(...appearanceTools({
    doc: () => host.doc(),
    apply: (op, change) => host.apply(op, change),
    readOnlyReason: host.readOnlyReason ? () => host.readOnlyReason!() : undefined,
    findTab,
    async partsOf(tab) {
      const view = await regenOf(tab);
      return view ? view.bodies.map((b) => ({ id: b.id, name: b.name })) : null;
    },
  }));
  // Section views (sectionView.ts): view state saved with the tab.
  tools.push(...sectionTools({
    doc: () => host.doc(),
    apply: (op, change) => host.apply(op, change),
    newId: (p) => host.newId(p),
    readOnlyReason: host.readOnlyReason ? () => host.readOnlyReason!() : undefined,
    findTab,
    async facePlane(tab, ref) {
      if (host.doc().tabs[tab]?.kind.type !== "part_studio") return null;
      const view = await regenOf(tab);
      for (const b of view?.bodies ?? []) {
        const f = b.faces.find((x) => x.ref === ref);
        if (f) return f.type === "plane" && f.origin && f.normal ? { origin: f.origin, normal: f.normal, body: b.id } : null;
      }
      return null;
    },
  }));
  // The relationship graph across tabs and linked documents (relationTools.ts).
  tools.push(...relationTools(host, findTab));
  // R8-A: lookup_thread, list_hole_sizes, get_hole_callouts (holes.ts).
  tools.push(...holeTools({ doc: () => host.doc(), regenTab: (t, c) => regenOf(t, c ?? null), standards: host.standards }));

  // A tool that followed connectors onto changed geometry says so in its result.
  const reported = tools.map((t): ToolDef => ({
    ...t,
    async run(args) {
      lastFollowed = null;
      const out = await t.run(args);
      return lastFollowed ? { ...out, followed_design_change: lastFollowed } : out;
    },
  }));
  return { tools: () => reported };
}
