/**
 * The tool engine both assistants share: the in-app Component assistant
 * and the MCP server. It owns the tools that read and change a Component
 * (features from the catalogue, sketches, variables, configurations, and the
 * geometry queries), validates every call before anything is applied, and
 * hands each change to the host, which applies it, rebuilds, and reports
 * what broke. Hosts add their own tools (the app's command bridge, the MCP
 * server's documents and exports) through the same ToolDef shape.
 */
import { formTools } from "./formTools"; // R7-E
import { mateTools } from "./mateTools";
import { threadTools } from "./threadTools"; // R8-B
import { cableTools } from "./cableTools";
import { buildTreeOutline, treeEfficiencyTools } from "./treeTools";
import { featureFolders, folderOf } from "./featureFolders";
import { closestRegionId } from "./regionMatch";
import { resolveNamedRefs } from "./namedRefs";
import {
  catalogSummary,
  coerceParams,
  featureSchema,
  featureToolDescription,
  featureToolName,
  findKind,
  NOT_GENERATED,
  offeredParams,
  prenormalize,
  paramForModel,
  paramSchema,
} from "./catalog";
import { checkExpr, exprText, normalizeExpr, VARIABLE_NAME, type Evaluator } from "./expr";
import { describeFaces, findEdges, measure, summarizeBodies } from "./geometry";
import { bodyFaceLandmarks, spatialRadarForBodies } from "./spatial";
import { directTools, FACE_PREDICATE_SCHEMA, findFacesBy } from "./directTools";
import type { FacePredicate } from "./faceQuery";
import { featureOfFace, PRINCIPAL_AXES, PRINCIPAL_PLANES, sketchOfRef } from "./refs";
import { didYouMean, formatIssues, show, validate, type JsonSchema } from "./schema";
import { PROJECTED_ORIGIN, sketchFrameOn, toSketchXY, usesProjectedOrigin } from "./sketchFrame";
import {
  compileSketch,
  CONSTRAINT_SCHEMA,
  describeConstraint,
  dimensionName,
  ENTITY_SCHEMA,
  internalId,
  labeller,
  pointRefs,
  regionInfo,
  OPERATION_SCHEMA,
  patternsOf,
  refLabelOf,
  removeFromSketch,
  schemaSummary,
  solveReport,
  visibleSketch,
  atInUnit,
  type ConstraintInput,
  type EntityInput,
  type OperationInput,
} from "./sketch";
import { findMaterial, MATERIALS } from "./materials";
import { colorFields, colorName } from "./colorName";
import { partDeleteOps, planPartDelete } from "./partDelete";
import { fixedParts, guardFixed, orientPose, poseParams, refOwner, TOWARD } from "./orient";
import { FEATURE_COLORS, featureColorValue, NAMED_COLORS, parseColorText, parseFeatureColors, sameColor } from "./featureColors";
import { CMF_FINISH_IDS, resolveCmfFinish } from "./cmfPresets";
import { fromMm, isLengthUnit, lengthUnitOf, unitSentence, type LengthUnit } from "./units";
import {
  orderedFeatures,
  type BodyView,
  type Document,
  type Feature,
  type FeatureDef,
  type FeatureStatus,
  type Frame,
  type Op,
  type ParamValue,
  type PartStudio,
  type Region,
  type RegenView,
  type Sketch,
  type SolveResult,
  type Vec3,
} from "./types";
import { failureText, partStudio, statusMessage, withPartLooks, withPartNames, type Failure } from "./verify";
import { sectionToSketch, VOCAB_ENTITY_TYPES, VOCAB_HELP, VOCAB_OPERATION_TYPES, type MeshInput } from "./sketchVocab";
import { looseEnds } from "./sketchKit";
import { surfaceReport, surfaceTools } from "./surfaces";
import { contourFlangeTool, sheetMetalTools, type SheetHost } from "./sheetMetal"; // R7-B
// R7-C
import { weldTools } from "./weld";
import { designTableTools, type ConfigHost } from "./designTable";
import { MEDIA_KINDS, mediaTools, prepareMediaArgs, type ImageInfo, type RenderedImage } from "./media";
import type { RelOptions } from "./relations/graph";

// ------------------------------------------------------------------ host

export interface ChangeInfo {
  kind: "add" | "edit" | "delete" | "variable" | "configuration" | "other";
  /** Feature ids the change adds, edits or deletes. */
  features?: string[];
  /** Past tense, for the change summary: "Added Sketch 2". */
  label: string;
}

export type ApplyOutcome =
  | { ok: true; statuses: Record<string, FeatureStatus>; warnings: Failure[]; verified: boolean }
  | { ok: false; error: string; failures?: Failure[] };

export interface EngineHost {
  /** The working document: what the user sees plus this request's changes so far. */
  doc(): Document;
  tabId(): string;
  catalog(): readonly FeatureDef[];
  /** The latest rebuild of the working document; null without a kernel. */
  regen(): RegenView | null;
  /** Apply one change, rebuild and verify; a change that breaks a feature is reverted. */
  apply(op: Op, change: ChangeInfo): Promise<ApplyOutcome>;
  solve(s: Sketch): SolveResult;
  regions(s: Sketch, construction: string[]): Region[];
  evaluate?: Evaluator;
  orderKeyBetween(a: string | null, b: string | null): string;
  newId(): string;
  selection?(): readonly string[];
  /** Why the document cannot be changed (view only), or null. */
  readOnlyReason?(): string | null;
  /** Why solids cannot be built here (no kernel), or null. */
  kernelReason?(): string | null;
  density?(bodyId: string): number | undefined;
  /** Whether the user allowed destructive changes in this request. */
  allowDestructive?(): boolean;
  /** Order key for a new feature; default: after the last one. */
  insertOrder?(): string;
  /**
   * The rebuild of the working document stopped after `lastFeature` (the
   * rollback bar), so a feature inserted or edited mid-tree is checked
   * against the model it will see; null when it cannot be had (then the
   * final model stands in).
   */
  regenUpTo?(lastFeature: string): Promise<RegenView | null>;
  // R7-G: images uploaded to the document (canvas, decal; media.ts).
  /** An uploaded image's pixel size by content hash; null when the document has none. */
  imageInfo?(hash: string): Promise<ImageInfo | null>;
  /** A crop of an uploaded image, PNG (base64) or grey levels. */
  renderImage?(hash: string, req: { rect?: [number, number, number, number]; edge?: number; format: "png" | "gray" }): Promise<RenderedImage>;
  /** Linked documents' versions and who uses this one, for get_dependencies' document scope (DocHost.relationOptions). */
  relationOptions?(doc: Document): Promise<RelOptions>;
}

export type ToolResult = { ok: boolean } & Record<string, unknown>;

export interface ToolDef {
  name: string;
  description: string;
  parameters: JsonSchema;
  /** Longer help for --describe and sketch_vocabulary: what it does and what it reports. */
  help?: string;
  /** A worked example call (its arguments), checked against the schema by describe.test.ts. */
  example?: Record<string, unknown>;
  /** Changes the document: refused on view-only documents. */
  mutates?: boolean;
  /** Deletes something: needs the user's go-ahead. */
  destructive?: boolean;
  /** Canonical spellings before validation (a choice's label for its id, "x" for "axis:x"). */
  normalize?(args: Record<string, unknown>): Record<string, unknown>;
  run(args: Record<string, unknown>): Promise<ToolResult>;
}

/** OpenAI-style function tool, which every provider the proxy speaks accepts. */
export function asFunctionTool(t: ToolDef): { type: "function"; function: { name: string; description: string; parameters: JsonSchema } } {
  return { type: "function", function: { name: t.name, description: t.description, parameters: t.parameters } };
}

// ------------------------------------------------------------------ helpers

const obj = (properties: Record<string, JsonSchema>, required: string[] = [], description?: string): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
  ...(description ? { description } : {}),
});
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const FEATURE_ARG = str('A feature id from list_features, or its name ("Extrude 1")');
const CONFIRM = { type: "boolean", description: "Set true only after the user agreed to this deletion" } as JsonSchema;
/** Where a new feature goes in the tree; the end when neither is given. */
const POSITION: Record<string, JsonSchema> = {
  before: str("Insert before this feature (id or name) instead of at the end of the tree; its references are checked against the model at that point"),
  after: str("Insert after this feature (id or name) instead of at the end of the tree"),
};
const withPosition = (s: JsonSchema): JsonSchema => ({ ...s, properties: { ...(s.properties ?? {}), ...POSITION } });

interface Place {
  order: string;
  /** The feature it follows; null at the top of the tree. */
  prev: Feature | null;
  /** Nothing follows it: the final model is the one it sees. */
  atEnd: boolean;
  /** "before Fillet 1", for the change summary. */
  label?: string;
}

function ps(host: EngineHost): PartStudio {
  const p = partStudio(host.doc(), host.tabId());
  if (!p) throw new Error("The open tab is not a Component.");
  return p;
}

export function nextName(label: string, features: readonly Feature[]): string {
  const re = new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)$`);
  let n = 0;
  for (const f of features) {
    const m = re.exec(f.name);
    if (m) n = Math.max(n, Number(m[1]));
  }
  return `${label} ${n + 1}`;
}

/** A feature by id, "feature:<id>" or name (case-insensitive). */
export function resolveFeature(p: PartStudio, key: unknown): { feature?: Feature; error?: string } {
  if (typeof key !== "string" || !key.trim()) return { error: "feature is required" };
  const k = key.trim().replace(/^feature:/, "");
  const list = orderedFeatures(p);
  const f = p.features[k] ?? list.find((x) => x.name.toLowerCase() === k.toLowerCase());
  if (f) return { feature: f };
  const hint = didYouMean(k, [...list.map((x) => x.name), ...list.map((x) => x.id)]);
  return { error: `No feature ${show(key)}${hint ? `; did you mean ${show(hint)}?` : ""}. Features: ${list.map((x) => `${x.name} (${x.id})`).join(", ") || "none yet"}.` };
}

function sketchOf(f: Feature): { sketch: Sketch; construction: string[] } {
  const g = f.params.geometry?.t === "json" ? (f.params.geometry.v as Partial<Sketch> | null) : null;
  // The sketcher's pattern definitions and hidden helpers ride along (gc-sketch ignores them), so an edit keeps them.
  // So do driven (reference) dimensions and links to model edges, which the app keeps the same way (sketchModel.ts asSketch).
  const meta = g && typeof g === "object" ? Object.fromEntries(Object.entries(g).filter(([k]) => k === "helpers" || k === "patterns" || k === "driven" || k === "projections")) : {};
  const sketch: Sketch = {
    ...meta,
    points: Array.isArray(g?.points) ? g!.points : [],
    entities: Array.isArray(g?.entities) ? g!.entities : [],
    constraints: Array.isArray(g?.constraints) ? g!.constraints : [],
  };
  const c = f.params.construction?.t === "json" && Array.isArray(f.params.construction.v) ? (f.params.construction.v as string[]) : [];
  return { sketch, construction: c };
}

const PRINCIPAL_FRAMES: Record<string, Frame> = {
  "plane:top": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  "plane:front": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  "plane:right": { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};

/** The frame a sketch on `plane` is drawn in; `projected` is its origin rule (sketchFrame.ts). */
function frameOf(host: EngineHost, plane: string, view: RegenView | null = host.regen(), projected = false): Frame | undefined {
  return PRINCIPAL_FRAMES[plane] ?? sketchFrameOn(plane, view?.planes?.[plane], projected);
}

const toWorld = (f: Frame, x: number, y: number): Vec3 => [
  f.origin[0] + f.x[0] * x + f.y[0] * y,
  f.origin[1] + f.x[1] * x + f.y[1] * y,
  f.origin[2] + f.x[2] * x + f.y[2] * y,
];

/** Rebuild state for a tool result: compact, but enough to see the model changed as intended. */
function modelingFeedback(
  beforeBodies: readonly BodyView[],
  afterBodies: readonly BodyView[],
  touched: readonly Feature[],
): string[] {
  if (!touched.length || !afterBodies.length) return [];
  const out: string[] = [];
  const isSurfaceFeature = (k: string) =>
    k.startsWith("surface_") ||
    ["knit", "trim", "offset_surface", "boundary_surface", "fill", "extend_surface", "match_surface", "blend_surface", "fair_surface", "unstitch", "untrim", "reverse_normal"].includes(k);
  const solidsOf = (bs: readonly BodyView[]) => bs.filter((b) => b.kind !== "surface" && (b.volume == null || b.volume > 0));
  const surfacesOf = (bs: readonly BodyView[]) => bs.filter((b) => b.kind === "surface" || b.edges.some((e) => e.free));
  const beforeSolids = solidsOf(beforeBodies);
  const afterSolids = solidsOf(afterBodies);
  const afterSurfaces = surfacesOf(afterBodies);

  for (const f of touched) {
    if (f.suppressed) continue;
    if (f.kind === "knit" && f.params.solid?.t === "bool" && f.params.solid.v === true && afterSurfaces.length) {
      out.push(`Knit (${f.name}) had solid: true, but open surface edges remain (${afterSurfaces.map((b) => b.name ?? b.id).join(", ")}); run surface_info to check gaps and fill/extend open loops.`);
    }
    if (f.kind === "thicken" && afterSolids.length && afterSurfaces.length) {
      out.push(`Note: construction surface body ${afterSurfaces.map((b) => `${b.name ?? b.id} (body:${b.id})`).join(", ")} remains in the model alongside the solid (it stays hidden from solid drawing views).`);
    }
  }

  const solidModifiers = touched.filter((f) => !f.suppressed && f.kind !== "sketch" && f.kind !== "thicken" && f.kind !== "import" && !isSurfaceFeature(f.kind));
  if (solidModifiers.length) {
    const newOp = solidModifiers.every((f) => f.params.operation?.t === "choice" && f.params.operation.v === "new");
    if (!newOp && beforeSolids.length === 1 && afterSolids.length > 1) {
      out.push(`This operation split the part into ${afterSolids.length} separate solids (${afterSolids.map((b) => b.name ?? b.id).join(", ")}). If one body was intended, check the profile or boolean operation.`);
    }
    for (const b of afterBodies) {
      if (b.kind === "solid" && b.volume === 0) {
        out.push(`Solid body ${b.name ?? b.id} has zero volume; check profile closure or feature dimensions.`);
      }
    }
  }
  for (const note of spatialRadarForBodies(beforeBodies, afterBodies, touched)) {
    out.push(note);
  }
  return out;
}

function rebuildState(host: EngineHost): Record<string, unknown> {
  const kernel = host.kernelReason?.() ?? null;
  const regen = host.regen();
  if (kernel || !regen) return { verified: false, note: kernel ?? "No rebuild is available, so solids were not checked." };
  const p = ps(host);
  const errors = Object.entries(regen.features)
    .filter(([id, st]) => st.status === "error" && p.features[id] && !p.features[id].suppressed)
    .map(([id, st]) => ({ id, name: p.features[id]?.name, message: featureRow(p.features[id], st).message }));
  const surfaceCount = regen.bodies.filter((b) => b.kind === "surface").length;
  return {
    verified: true,
    errors,
    ...(surfaceCount ? { surface_bodies: surfaceCount } : {}),
    parts: summarizeBodies(withPartNames(regen.bodies, p), host.density).map((b) => ({ id: b.id, name: b.name, ...(b.kind ? { kind: b.kind } : {}), volume_mm3: b.volume_mm3, mass_g: b.mass_g, size_mm: b.size_mm, bbox_mm: b.bbox_mm })),
  };
}

function featureRow(f: Feature, st: FeatureStatus | undefined): Record<string, unknown> {
  // A failing feature always says something (F42): an empty kernel message would leave the model guessing.
  const message = statusMessage(f.name, st);
  // R7-E: a spring or coil reports its computed numbers (rate, solid height, pitch) with it.
  const numbers = st?.data?.spring ?? st?.data?.coil;
  return { id: f.id, name: f.name, kind: f.kind, status: f.suppressed ? "suppressed" : st?.status ?? "unknown", ...(message && !f.suppressed ? { message } : {}), ...(numbers && !f.suppressed ? { properties: numbers } : {}), ...(Array.isArray(st?.data?.skipped) && !f.suppressed ? { skipped: st.data.skipped } : {}), ...surfaceReport(f.kind, st) };
}

/** The faces a new or edited feature made, so the next call can use them. */
function facesBy(host: EngineHost, featureId: string): Record<string, unknown>[] {
  const regen = host.regen();
  if (!regen) return [];
  return describeFaces(regen.bodies)
    .filter((f) => featureOfFace(f.ref) === featureId)
    .slice(0, 16)
    .map((f) => ({ ref: f.ref, type: f.type, tags: f.tags, center_mm: f.center_mm, area_mm2: f.area_mm2 }));
}

const kernelKind = (kind: string) => kind !== "sketch";

// ------------------------------------------------------------------ engine

export interface EngineOptions {
  /** Leave these tools out (a host that has its own). */
  omit?: readonly string[];
}

export interface Engine {
  tools(): ToolDef[];
  /** Validate, gate and run one call. Never throws: errors come back as `{ ok: false, error }`. */
  run(name: string, args: unknown): Promise<ToolResult>;
}

/** The loose end farthest from its nearest partner: the gap that keeps a profile open. */
function widestGap(ends: ReturnType<typeof looseEnds>): { point: string; nearest: string; gap: number } | null {
  let best: { point: string; nearest: string; gap: number } | null = null;
  for (const e of ends) if (e.nearest && Number.isFinite(e.nearest.gap) && (!best || e.nearest.gap > best.gap)) best = { point: e.point, nearest: e.nearest.point, gap: e.nearest.gap };
  return best;
}

/** A tie_loose_ends tolerance that closes a gap of `gapMm`, in the document unit, rounded up. */
function tieTolerance(gapMm: number, unit: string): number {
  const k = unit === "in" ? 25.4 : 1;
  return Math.ceil((Math.max(0.01, gapMm) * 1.5) / k * 1e4) / 1e4;
}

/** A call's arguments with refs written by name ("region:<sketch name>", namedRefs.ts) made exact for the working model. */
export function withNamedRefs(host: EngineHost, rawArgs: unknown): unknown {
  let args = rawArgs;
  if (typeof rawArgs === "string") {
    // Cheap to skip: most calls name no ref at all, and bad JSON is runTool's to report.
    if (!/"(region|spoint|sline|face|body|feature):/.test(rawArgs)) return rawArgs;
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return rawArgs;
    }
  }
  const p = partStudio(host.doc(), host.tabId());
  if (!p) return args;
  return resolveNamedRefs(args, {
    ps: p,
    sketchOf,
    regions: (s, c) => {
      try {
        return host.regions(s, c);
      } catch {
        return [];
      }
    },
    hasBody: (id) => !!host.regen()?.bodies.some((b) => b.id === id),
  });
}

export function createEngine(host: EngineHost, opts: EngineOptions = {}): Engine {
  // `view` is the model the feature sees: the final one at the end of the tree, the rollback mid-tree.
  const ctxFor = (view: RegenView | null = host.regen()) => {
    const p = ps(host);
    return {
      variables: scopeOf(host, p),
      evaluate: host.evaluate,
      unit: unitOf(host),
      selection: host.selection?.() ?? [],
      checkRef: (ref: string) => checkRef(host, ref, view),
    };
  };

  async function commit(op: Op, change: ChangeInfo, extra: Record<string, unknown> = {}): Promise<ToolResult> {
    const beforeBodies = host.regen()?.bodies ?? [];
    const out = await host.apply(op, change);
    if (!out.ok) {
      return {
        ok: false,
        error: out.failures?.length
          ? `The change was not kept because the rebuild failed: ${failureText(out.failures)}. Change the arguments and try again.`
          : out.error,
        ...(out.failures?.length ? { failures: out.failures } : {}),
      };
    }
    const p = ps(host);
    const touched = (change.features ?? []).map((id) => p.features[id]).filter((f): f is Feature => !!f);
    const extraFeedback = Array.isArray(extra.feedback) ? (extra.feedback as string[]) : [];
    const feedback = [...new Set([...extraFeedback, ...modelingFeedback(beforeBodies, host.regen()?.bodies ?? [], touched)])];
    const { feedback: _ignored, ...restExtra } = extra;
    return {
      ok: true,
      summary: change.label,
      ...(touched.length === 1 ? { feature: featureRow(touched[0], out.statuses[touched[0].id]) } : touched.length ? { features: touched.map((f) => featureRow(f, out.statuses[f.id])) } : {}),
      ...(out.warnings.length ? { warnings: out.warnings } : {}),
      ...restExtra,
      ...(feedback.length ? { feedback } : {}),
      rebuild: rebuildState(host),
    };
  }

  function newOrder(): string {
    if (host.insertOrder) return host.insertOrder();
    const last = orderedFeatures(ps(host)).at(-1)?.order ?? null;
    return host.orderKeyBetween(last, null);
  }

  /**
   * Where a new feature goes: `before` or `after` another one, else where the
   * host inserts (the end of the tree, or the app's rollback bar). `prev` is
   * the feature it follows and `atEnd` whether nothing follows it, which
   * decides the model its references are checked against.
   */
  function placeOf(args: { before?: unknown; after?: unknown }, moving?: string): { place?: Place; error?: string } {
    const p = ps(host);
    const list = orderedFeatures(p).filter((f) => f.id !== moving);
    if (args.before != null && args.after != null) return { error: "Give before or after, not both." };
    for (const key of ["before", "after"] as const) {
      if (args[key] == null) continue;
      const { feature: f, error } = resolveFeature(p, args[key]);
      if (!f) return { error: `${key}: ${error}` };
      if (f.id === moving) return { error: `${key}: a feature cannot move relative to itself.` };
      const i = list.findIndex((x) => x.id === f.id);
      if (key === "before") {
        const prev = list[i - 1] ?? null;
        return { place: { order: host.orderKeyBetween(prev?.order ?? null, f.order), prev, atEnd: false, label: `before ${f.name}` } };
      }
      const next = list[i + 1] ?? null;
      return { place: { order: host.orderKeyBetween(f.order, next?.order ?? null), prev: f, atEnd: !next, label: `after ${f.name}` } };
    }
    const order = newOrder();
    const prev = [...list].reverse().find((f) => f.order < order) ?? null;
    return { place: { order, prev, atEnd: !list.some((f) => f.order > order) } };
  }

  /** The model a feature placed after `prev` sees (refs must exist there, sketch frames come from it). */
  async function modelAt(prev: Feature | null, atEnd: boolean): Promise<RegenView | null> {
    const final = host.regen();
    if (atEnd || !final) return final;
    if (!prev) return { bodies: [], features: {}, planes: {} };
    return (await host.regenUpTo?.(prev.id)) ?? final;
  }

  /** The model an existing feature was built on: everything before it. */
  const modelBefore = (f: Feature) => {
    const list = orderedFeatures(ps(host));
    const i = list.findIndex((x) => x.id === f.id);
    return modelAt(list[i - 1] ?? null, false);
  };

  /** A fixed part (set_part fixed) is not moved: a Move is refused, a Mate turned round so it stays (orient.ts). */
  function fixedGuard(kind: string, params: Record<string, ParamValue>) {
    const p = ps(host);
    const bodies = withPartNames(host.regen()?.bodies ?? [], p);
    return guardFixed(kind, params, fixedParts(p.collections?.parts), refOwner(bodies), (id) => bodies.find((b) => b.id === id)?.name ?? id);
  }

  async function addFeature(def: FeatureDef, args: Record<string, unknown>): Promise<ToolResult> {
    if (def.kind === "sketch") return { ok: false, error: "Use create_sketch to draw a sketch: it takes shapes and constraints and solves them." };
    const reason = kernelKind(def.kind) ? host.kernelReason?.() : null;
    if (reason) return { ok: false, error: `${def.label} needs the geometry kernel: ${reason}` };
    const { name, before, after, ...given } = args;
    let raw = given;
    // R7-G: a canvas or decal records its image's pixel size (media.ts).
    if (MEDIA_KINDS.has(def.kind)) {
      const m = await prepareMediaArgs(host, raw);
      if (!m.ok) return { ok: false, error: m.error };
      raw = m.args;
    }
    const { place, error: placeError } = placeOf({ before, after });
    if (!place) return { ok: false, error: placeError! };
    const ctx = ctxFor(await modelAt(place.prev, place.atEnd));
    const c = coerceParams(def, raw, ctx);
    if (c.issues.length) return { ok: false, error: formatIssues(c.issues, `${def.label} was not added`) };
    const p = ps(host);
    const g = fixedGuard(def.kind, c.params);
    if (g && "error" in g) return { ok: false, error: g.error };
    if (g) c.params = g.params;
    const id = host.newId();
    const feature: Feature = {
      id,
      name: typeof name === "string" && name.trim() ? name.trim() : nextName(def.label, orderedFeatures(p)),
      order: place.order,
      kind: def.kind,
      suppressed: false,
      params: c.params,
    };
    const res = await commit({ op: "add_feature", tab: host.tabId(), feature }, { kind: "add", features: [id], label: `Added ${feature.name}${place.label ? ` ${place.label}` : ""}` }, c.notes.length ? { notes: c.notes } : {});
    if (res.ok) {
      const faces = facesBy(host, id);
      if (faces.length) res.faces = faces;
    }
    return res;
  }

  const catalogTools: ToolDef[] = host
    .catalog()
    .filter((d) => !NOT_GENERATED.has(d.kind))
    .map((def) => ({
      name: featureToolName(def.kind),
      description: featureToolDescription(def),
      parameters: withPosition(featureSchema(def, { selectionFallback: true })),
      mutates: true,
      normalize: (args) => prenormalize(def, args),
      run: (args) => addFeature(def, args),
    }));

  const tools: ToolDef[] = [
    {
      name: "get_feature_catalog",
      description: "List every feature kind the Component supports, or with kind, that kind's parameters (types, units, allowed values, references).",
      parameters: obj({ kind: str("A feature kind, e.g. extrude, to get its parameters") }),
      async run(args) {
        const defs = host.catalog();
        if (typeof args.kind === "string") {
          const { def, error } = findKind(defs, args.kind);
          if (!def) return { ok: false, error: error! };
          return {
            ok: true,
            kind: def.kind,
            label: def.label,
            summary: def.summary,
            tool: def.kind === "sketch" ? "create_sketch" : featureToolName(def.kind),
            parameters: Object.fromEntries(offeredParams(def).map((s) => [s.key, paramSchema(s, def)])),
          };
        }
        return { ok: true, kinds: catalogSummary(defs) };
      },
    },
    {
      name: "list_features",
      description:
        'The feature tree in order. For large trees (>25 features), pass view: "outline" (~250 tokens: variables with usage counts, folders, errors) or filter by folder, kind, status, search, offset/limit instead of dumping every feature. Default (no args): full feature list with params.',
      parameters: obj({
        view: { type: "string", enum: ["full", "outline", "compact"], description: 'full (default): all parameters; outline: Zoom-0 folders + variables + errors (~250 tokens even for 200 features); compact: 1 line per feature without params' },
        folder: str("Only features in this folder name or id"),
        kind: str('Only features of this kind, e.g. "extrude", "sketch", "fillet"'),
        status: { type: "string", enum: ["ok", "error", "suppressed"], description: "Filter by rebuild/suppression state" },
        search: str("Case-insensitive substring match on feature name or id"),
        offset: { type: "integer", minimum: 0, description: "Pagination offset" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Max features to return" },
      }),
      async run(args) {
        const p = ps(host);
        const st = host.regen()?.features ?? {};
        if (args.view === "outline") {
          return buildTreeOutline(p, host.doc().variables ?? {}, st, unitOf(host));
        }
        const colors = parseFeatureColors(p.collections?.[FEATURE_COLORS]);
        const fMap = folderOf(p);
        const folders = featureFolders(p);
        let list = orderedFeatures(p);
        const total = list.length;
        if (typeof args.folder === "string" && args.folder.trim()) {
          const want = args.folder.trim().toLowerCase();
          const matchFid = Object.entries(folders).find(([id, f]) => id.toLowerCase() === want || f.name.toLowerCase() === want)?.[0];
          list = matchFid ? list.filter((f) => fMap.get(f.id) === matchFid) : [];
        }
        if (typeof args.kind === "string" && args.kind.trim()) {
          const k = args.kind.trim().toLowerCase();
          list = list.filter((f) => f.kind.toLowerCase() === k);
        }
        if (args.status === "error") list = list.filter((f) => st[f.id]?.status === "error");
        else if (args.status === "suppressed") list = list.filter((f) => !!f.suppressed);
        else if (args.status === "ok") list = list.filter((f) => !f.suppressed && st[f.id]?.status !== "error");
        if (typeof args.search === "string" && args.search.trim()) {
          const q = args.search.trim().toLowerCase();
          list = list.filter((f) => f.name.toLowerCase().includes(q) || f.id.toLowerCase().includes(q));
        }
        const matched = list.length;
        const offset = typeof args.offset === "number" ? Math.max(0, Math.floor(args.offset)) : 0;
        const limit = typeof args.limit === "number" ? Math.max(1, Math.floor(args.limit)) : list.length;
        const page = list.slice(offset, offset + limit);
        const isCompact = args.view === "compact";
        return {
          ok: true,
          units: unitOf(host),
          units_note: unitSentence(unitOf(host)),
          ...(offset > 0 || page.length < total ? { total, matched, offset, ...(offset + page.length < matched ? { next_offset: offset + page.length } : {}) } : {}),
          features: page.map((f) => {
            const fid = fMap.get(f.id);
            const base = { ...featureRow(f, st[f.id]), ...(fid && folders[fid] ? { folder: folders[fid].name } : {}) };
            if (isCompact) return base;
            return {
              ...base,
              ...colorFields(colors[f.id]),
              params: Object.fromEntries(Object.entries(f.params).filter(([k]) => k !== "geometry" && k !== "construction").map(([k, v]) => [k, paramForModel(v)])),
            };
          }),
          rebuild: rebuildState(host),
        };
      },
    },
    {
      name: "get_feature",
      description: "One feature in full: parameters, status, the faces it made; for a sketch, its entities, constraints, regions, points and how defined it is.",
      parameters: obj({ feature: FEATURE_ARG }, ["feature"]),
      async run(args) {
        const p = ps(host);
        const { feature: f, error } = resolveFeature(p, args.feature);
        if (!f) return { ok: false, error: error! };
        const st = host.regen()?.features[f.id];
        const out: ToolResult = { ok: true, ...featureRow(f, st) };
        if (f.kind === "sketch") {
          const { sketch, construction } = sketchOf(f);
          const unit = unitOf(host);
          const label = (x: string) => refLabelOf(x) ?? x;
          let report: unknown;
          try {
            report = solveReport(host.solve(sketch), sketch, label, construction);
          } catch (e) {
            report = { status: "error", summary: e instanceof Error ? e.message : String(e) };
          }
          // What the user sees: no hidden helpers, no reference geometry; the stored JSON is millimetres, positions here are in the document unit.
          const shown = visibleSketch(sketch);
          const isRefId = (x: string) => !!refLabelOf(x) || x === "ref-ox" || x === "ref-oy";
          out.plane = f.params.plane?.t === "refs" ? f.params.plane.v[0] : undefined;
          // On a face or Plane feature: where (0, 0) is.
          if (out.plane && !(PRINCIPAL_PLANES as readonly string[]).includes(String(out.plane))) out.origin = usesProjectedOrigin(f) ? "projected world origin" : "face centre";
          out.units = unit;
          out.entities = shown.entities.filter((e) => !isRefId(e.id)).map((e) => ({ ...e, ...(construction.includes(e.id) ? { construction: true } : {}) }));
          out.points = shown.points.filter((pt) => !isRefId(pt.id)).map((pt) => ({ id: pt.id, at: atInUnit(pt, unit) }));
          out.constraints = sketch.constraints.filter((k) => !(k as { pattern?: string }).pattern || (k as { show?: boolean }).show).map((k) => describeConstraint(k, label, unit));
          const patterns = patternsOf(sketch);
          if (patterns.length) out.patterns = patterns.map((d) => ({ id: d.id, of: d.sources, kind: d.spec.kind, count: d.spec.count, copies: d.made.entities }));
          out.solve = report;
          out.regions = safeRegionsOf(host, f.id, sketch, construction, label, unit);
        } else {
          out.params = Object.fromEntries(Object.entries(f.params).map(([k, v]) => [k, paramForModel(v)]));
          out.faces = facesBy(host, f.id);
        }
        return out;
      },
    },
    {
      name: "list_bodies",
      description: "The parts the rebuild produced: id, name, colour (hex and its everyday name: find \"the red part\" here; a feature colour can paint some of its faces, see list_features), volume, mass, bounding box, size and centre in millimetres; fixed: true on a part that must not move (set_part). A large model (an imported board) comes in pages: total says how many there are, next_offset where the next page starts.",
      parameters: obj({
        offset: { type: "integer", minimum: 0, description: "First part to list (default 0)" },
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "Most parts (default 200)" },
      }),
      async run(args) {
        const regen = host.regen();
        if (!regen) return { ok: true, parts: [], note: host.kernelReason?.() ?? "Nothing is rebuilt yet." };
        // A page at a time: a board of thousands of parts in one result outgrows the model's context.
        const offset = Math.max(0, Math.floor(Number(args.offset ?? 0)) || 0);
        const limit = Math.min(1000, Math.max(1, Math.floor(Number(args.limit ?? 200)) || 200));
        const total = regen.bodies.length;
        const page = regen.bodies.slice(offset, offset + limit);
        const ps0 = partStudio(host.doc(), host.tabId());
        const fixed = fixedParts(ps0?.collections?.parts);
        const parts = summarizeBodies(withPartLooks(page, ps0), host.density).map((b, idx) => {
          const landmarks = page.length <= 30 ? bodyFaceLandmarks(page[idx]) : undefined;
          return {
            ...b,
            ...(fixed.has(b.id) ? { fixed: true } : {}),
            ...(landmarks ? { landmarks } : {}),
          };
        });
        return offset + limit < total || offset > 0
          ? { ok: true, parts, total, offset, ...(offset + limit < total ? { next_offset: offset + limit } : {}) }
          : { ok: true, parts };
      },
    },
    {
      name: "find_faces",
      description: "Faces of the parts with descriptors: type, area, centre, outward normal, radius, a planar face's centre in the coordinates of a sketch on it (sketch_center, document unit), and tags such as \"top\", \"bottom\", \"largest planar\", \"faces +Z\". Recognised features ride along (class hole, fillet, chamfer or boss; group; role; rec with diameter, depth, radius). Filter by part, feature, type, kind (fillet, chamfer, hole, boss, planar, cylindrical), role, facing direction, area range, radius or diameter range, through or blind, convex, or adjacency to a face; sort by area, radius or along an axis. A face is drawn in the colour of the feature that made it (its ref names it) when that feature has one, else its part's.",
      parameters: obj({
        body: str("Only this part (id or body:<id>)"),
        feature: str("Only faces this feature made (id)"),
        type: { type: "string", enum: ["plane", "cylinder", "cone", "sphere", "torus", "bspline"], description: "Surface type" },
        facing: { type: ["string", "array"], description: 'Outward normal direction: "+Z", "-X", "top", "bottom" or [x, y, z]' },
        tolerance_deg: { type: "number", minimum: 0, maximum: 90, description: "Angle tolerance for facing (default 1)" },
        min_area: { type: "number", minimum: 0, description: "Smallest area, mm²" },
        radius: { type: "number", exclusiveMinimum: 0, description: "Radius, mm (a fillet's radius; half a hole's or boss's diameter; else the face's own)" },
        // R7-D: the shared face-predicate engine (faceQuery.ts).
        ...FACE_PREDICATE_SCHEMA,
        sort: { type: "string", description: '"area" (largest first), "radius" (smallest first) or a direction such as "+Z" (furthest first)' },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Most results (default 40)" },
      }),
      async run(args) {
        const regen = host.regen();
        if (!regen) return { ok: false, error: host.kernelReason?.() ?? "Nothing is rebuilt yet, so there are no faces." };
        const unit = unitOf(host);
        // Where a new sketch on each planar face would put its centre, since (0, 0) there is the projected origin.
        const found = findFacesBy(regen.bodies, args as FacePredicate);
        if ("error" in found) return { ok: false, error: found.error };
        const faces = found.map((f) => {
          const frame = f.center_mm && f.type === "plane" ? sketchFrameOn(f.ref, regen.planes?.[f.ref], true) : undefined;
          if (!frame || !f.center_mm) return f;
          const [x, y] = toSketchXY(frame, f.center_mm);
          return { ...f, sketch_center: [fromMm(x, unit), fromMm(y, unit)], sketch_axes: { x: frame.x, y: frame.y } };
        });
        return { ok: true, faces };
      },
    },
    {
      name: "find_edges",
      description: "Edges of the parts: ref, the two faces that meet there, length, end points, shape (line, circle, curve) and direction. Filter by part, by a face they bound, by feature, by shape, by axis, or free: true for the open edges of surfaces.",
      parameters: obj({
        body: str("Only this part"),
        face: str("Only edges bounding this face ref"),
        feature: str("Only edges on faces this feature made"),
        shape: { type: "string", enum: ["line", "circle", "curve"], description: "Edge shape" },
        along: { type: ["string", "array"], description: 'Straight edges along this axis: "z", "+X" or [x, y, z]' },
        free: { type: "boolean", description: "true: only open edges of surfaces (bounded by one face), which Fill and Extend surface take; false: only edges between two faces" },
        seams: { type: "boolean", description: "true: also the seams of closed surfaces (a hole wall's straight join line, marked seam: true). Left out by default: they are not corners." },
        limit: { type: "integer", minimum: 1, maximum: 300, description: "Most results (default 60)" },
      }),
      async run(args) {
        const regen = host.regen();
        if (!regen) return { ok: false, error: host.kernelReason?.() ?? "Nothing is rebuilt yet, so there are no edges." };
        return { ok: true, edges: findEdges(regen.bodies, args) };
      },
    },
    {
      name: "measure",
      description: "Measure one ref, or between two: face, edge, part (body:<id>) or sketch point. Returns centre distance, the gap between parallel planar faces, and angles.",
      parameters: obj({ a: str("First ref"), b: str("Second ref (optional)") }, ["a"]),
      async run(args) {
        const regen = host.regen();
        if (!regen) return { ok: false, error: host.kernelReason?.() ?? "Nothing is rebuilt yet." };
        return measure(regen.bodies, String(args.a), typeof args.b === "string" ? args.b : undefined, (ref) => sketchPointWorld(host, ref)) as ToolResult;
      },
    },
    {
      name: "list_variables",
      description: "Variables (name, expression, value) and configurations with their overrides.",
      parameters: obj({}),
      async run() {
        const p = ps(host);
        const vars = scopeOf(host, p);
        const docVars = host.doc().variables ?? {};
        const row = (name: string, expr: string) => {
          const r = host.evaluate?.(expr, vars);
          return { name, expr, ...(r?.error ? { error: r.error } : r?.value != null ? { value: r.value, dim: r.dim } : {}) };
        };
        return {
          ok: true,
          variables: Object.entries(p.variables ?? {}).map(([name, expr]) => ({ ...row(name, expr), ...(name in docVars ? { shadows_document_variable: true } : {}) })),
          ...(Object.keys(docVars).length ? { document_variables: Object.entries(docVars).filter(([n]) => !(n in (p.variables ?? {}))).map(([name, expr]) => row(name, expr)), document_variables_note: "Shared by every Component; change them with set_document_variable. A Component variable of the same name shadows one." } : {}),
          configurations: p.configurations ?? {},
        };
      },
    },
    {
      name: "add_feature",
      description: "Add any feature by kind with a params object. The add_<kind> tools take the same parameters with a schema each; use them when you can.",
      parameters: obj({ kind: str("Feature kind, e.g. extrude"), name: str("Name in the tree"), params: { type: "object", description: "That kind's parameters (see get_feature_catalog)" }, ...POSITION }, ["kind"]),
      mutates: true,
      async run(args) {
        const { def, error } = findKind(host.catalog(), String(args.kind));
        if (!def) return { ok: false, error: error! };
        const params = args.params && typeof args.params === "object" && !Array.isArray(args.params) ? (args.params as Record<string, unknown>) : {};
        return addFeature(def, { ...params, ...(typeof args.name === "string" ? { name: args.name } : {}), before: args.before, after: args.after });
      },
    },
    {
      name: "edit_feature",
      description: "Change an existing feature: some of its parameters (same types as its add_<kind> tool), its name, or whether it is suppressed. The rebuild is checked before the change is kept.",
      parameters: obj({
        feature: FEATURE_ARG,
        params: { type: "object", description: "Only the parameters to change" },
        name: str("New name"),
        suppressed: { type: "boolean", description: "Suppress (true) or unsuppress (false)" },
      }, ["feature"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const { feature: f, error } = resolveFeature(p, args.feature);
        if (!f) return { ok: false, error: error! };
        const tab = host.tabId();
        const ops: Op[] = [];
        let params = args.params && typeof args.params === "object" ? (args.params as Record<string, unknown>) : {};
        // R7-G: a new image on a canvas or decal brings its pixel size.
        if (MEDIA_KINDS.has(f.kind) && typeof params.image === "string") {
          const m = await prepareMediaArgs(host, params, true);
          if (!m.ok) return { ok: false, error: m.error };
          params = m.args;
        }
        let notes: string[] = [];
        if (Object.keys(params).length) {
          if (f.kind === "sketch") return { ok: false, error: "Use edit_sketch to change a sketch." };
          const { def, error: kindError } = findKind(host.catalog(), f.kind);
          if (!def) return { ok: false, error: kindError! };
          // Refs are checked against the model this feature is built on, not the final one.
          const view = JSON.stringify(params).match(/"(face|edge|body|vertex|feature):/) ? await modelBefore(f) : host.regen();
          const c = coerceParams(def, params, { ...ctxFor(view), selection: [] }, { partial: true, existing: f.params });
          if (c.issues.length) return { ok: false, error: formatIssues(c.issues, `${f.name} was not changed`) };
          notes = c.notes;
          const g = fixedGuard(f.kind, { ...f.params, ...c.params });
          if (g && "error" in g) return { ok: false, error: g.error };
          if (g) Object.assign(c.params, { first: g.params.first, second: g.params.second });
          for (const [key, value] of Object.entries(c.params)) ops.push({ op: "set_param", tab, feature: f.id, key, value });
        }
        if (typeof args.name === "string" && args.name.trim() && args.name.trim() !== f.name) ops.push({ op: "rename_feature", tab, feature: f.id, name: args.name.trim() });
        if (typeof args.suppressed === "boolean" && args.suppressed !== f.suppressed) ops.push({ op: "set_suppressed", tab, feature: f.id, suppressed: args.suppressed });
        if (!ops.length) return { ok: false, error: "Nothing to change: pass params, name or suppressed." };
        const what = Object.keys(params).length ? Object.keys(params).join(", ") : typeof args.suppressed === "boolean" ? (args.suppressed ? "suppressed" : "unsuppressed") : "renamed";
        return commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "edit", features: [f.id], label: `Changed ${f.name} (${what})` }, notes.length ? { notes } : {});
      },
    },
    {
      name: "delete_feature",
      description: "Delete one or more features. Destructive: only when the user asked for it or agreed; features that depend on them may fail, which is reported (and the deletion is then not kept).",
      parameters: obj({
        features: { type: "array", items: FEATURE_ARG, minItems: 1, description: "Feature ids or names" },
        confirmed: CONFIRM,
      }, ["features"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const p = ps(host);
        const found: Feature[] = [];
        for (const key of args.features as unknown[]) {
          const { feature, error } = resolveFeature(p, key);
          if (!feature) return { ok: false, error: error! };
          if (!found.includes(feature)) found.push(feature);
        }
        const tab = host.tabId();
        const ops: Op[] = found.map((f) => ({ op: "delete_feature", tab, feature: f.id }));
        const names = found.map((f) => f.name).join(", ");
        return commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "delete", features: found.map((f) => f.id), label: `Deleted ${names}` }, { deleted: found.map((f) => ({ id: f.id, name: f.name, kind: f.kind })) });
      },
    },
    {
      name: "delete_part",
      description: "Delete parts by deleting their history: the feature that created each, the ones that only shaped or used it, and the sketches and planes nothing else uses. A feature that also shaped another part stays (its refs to the deleted part are dropped). Refused when the creating feature made other parts too (one import or pattern: delete them together, or the whole feature). Destructive: only when the user asked for it or agreed.",
      parameters: obj({
        parts: { type: "array", items: { type: "string" }, minItems: 1, description: "Part ids (body:<id> from list_bodies) or names" },
        confirmed: CONFIRM,
      }, ["parts"]),
      mutates: true,
      destructive: true,
      async run(args) {
        const p = ps(host);
        const bodies = withPartNames(host.regen()?.bodies ?? [], p);
        const ids: string[] = [];
        for (const key of args.parts as unknown[]) {
          const k = String(key).replace(/^body:/, "");
          const b = bodies.find((x) => x.id === k) ?? bodies.find((x) => x.name?.toLowerCase() === k.toLowerCase());
          if (!b) return { ok: false, error: `No part ${show(key)}; parts: ${bodies.map((x) => `${x.name ?? x.id} (body:${x.id})`).join(", ") || "none yet"}.` };
          if (!ids.includes(b.id)) ids.push(b.id);
        }
        const ordered = orderedFeatures(p);
        const nameOf = (id: string) => p.features[id]?.name ?? id;
        const plan = planPartDelete(ordered, bodies, ids, nameOf);
        if (plan.refused) return { ok: false, error: plan.refused };
        const ops = partDeleteOps(host.tabId(), plan);
        const partNames = ids.map((id) => bodies.find((b) => b.id === id)?.name ?? id).join(", ");
        return commit(ops.length === 1 ? ops[0] : { op: "batch", ops }, { kind: "delete", features: plan.features, label: `Deleted ${partNames}` }, {
          deleted_features: plan.features.map((id) => ({ id, name: nameOf(id) })),
          ...(plan.trims.length ? { kept_but_updated: plan.trims.map((t) => nameOf(t.feature)) } : {}),
          ...(plan.broken.length ? { needs_fixing: plan.broken.map(nameOf) } : {}),
        });
      },
    },
    {
      name: "create_sketch",
      description:
        "Draw a sketch on a plane or planar face from shapes, operations and constraints, solved by the real constraint solver before it is added. Coordinates and sizes are numbers in the document unit (list_features says which; mm by default) on the sketch plane; on a face or a Plane feature, (0, 0) is the world origin projected onto that plane (as in the app's sketcher), so it does not move when the face's outline changes. A face's centre is find_faces' center_mm. Shapes: point, line, circle (diameter or radius), arc, rectangle (by center or corner, optionally turned), slot, arc_slot, polygon (inscribed or circumscribed), polyline, ellipse, elliptical_arc, spline (through points or by control points, open or closed) and bolt_circle (N holes on a pitch circle). Operations then pattern (linear_pattern, circular_pattern) or offset what was drawn. Every size you give becomes a dimension (variables allowed); fixed: true pins a shape, so sizes + fixed fully define it. Constraints and dimensions name things by handle (\"plate.top\", \"h1.center\", \"origin\", \"x_axis\"). Returns how defined the sketch is (DOF), its regions (region refs for extrude/revolve) and its points (spoint refs for holes). The fields of every shape, operation and constraint, one line each: sketch_vocabulary with topic \"summary\" (shorter than reading this schema).",
      parameters: obj({
        plane: str(
          '"plane:top", "plane:front", "plane:right", a Plane feature ("feature:<id>" or its name, from add_plane), or a planar face ref from find_faces. ' +
            "Sketch x, y in world axes (Z is up): plane:top x = +X, y = +Y, normal +Z; plane:front x = +X, y = +Z, normal -Y; plane:right x = +Y, y = +Z, normal +X. " +
            "On a face or Plane feature the result's sketch.frame gives its x_axis, y_axis and normal.",
        ),
        name: str("Name in the tree"),
        entities: { type: "array", items: ENTITY_SCHEMA, minItems: 1, description: "Shapes to draw" },
        operations: { type: "array", items: OPERATION_SCHEMA, description: "Patterns and offsets of the shapes, in order, after the shapes are drawn" },
        constraints: { type: "array", items: CONSTRAINT_SCHEMA, description: "Constraints and dimensions by handle, after the operations" },
        compact: { type: "boolean", description: "true: token-lean reply (omits curves/frame/verbose dimensions when closed regions exist; keeps id, solve/dof, regions and hole points)" },
        ...POSITION,
      }, ["plane", "entities"]),
      mutates: true,
      async run(args) {
        const { place, error: placeError } = placeOf(args);
        if (!place) return { ok: false, error: placeError! };
        const plane = canonicalPlane(String(args.plane), ps(host));
        const view = PRINCIPAL_FRAMES[plane] ? host.regen() : await modelAt(place.prev, place.atEnd);
        const planeError = checkPlane(host, plane, view, place.order);
        if (planeError) return { ok: false, error: planeError };
        const p = ps(host);
        const compiled = compileSketch({ entities: args.entities as EntityInput[], operations: (args.operations ?? []) as OperationInput[], constraints: (args.constraints ?? []) as ConstraintInput[] }, { variables: scopeOf(host, p), evaluate: host.evaluate, unit: unitOf(host), solve: (sk) => host.solve(sk) });
        if (compiled.issues.length) return { ok: false, error: formatIssues(compiled.issues, "The sketch was not added") };
        const id = host.newId();
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName("Sketch", orderedFeatures(p));
        return saveSketch(host, commit, { id, name, plane, isNew: true, order: place.order, view, where: place.label, projected: true, compact: !!args.compact }, compiled.sketch, compiled.construction, labeller(compiled.handles), measuredOf(compiled));
      },
    },
    {
      name: "edit_sketch",
      description:
        "Change a sketch: add shapes, operations (patterns, offsets, edit_pattern to change a pattern's or bolt circle's count) and constraints (same forms as create_sketch), remove things by handle or id (removing a shape's id removes the whole shape), set named dimensions to new values or expressions (\"plate.width\" → \"width\"), or move it to another plane. Solved again before the change is kept. Fields of every shape, operation and constraint, one line each: sketch_vocabulary with topic \"summary\".",
      parameters: obj({
        sketch: FEATURE_ARG,
        add_entities: { type: "array", items: ENTITY_SCHEMA, description: "Shapes to add" },
        add_operations: { type: "array", items: OPERATION_SCHEMA, description: "Patterns, offsets and pattern edits, after the shapes" },
        add_constraints: { type: "array", items: CONSTRAINT_SCHEMA, description: "Constraints and dimensions to add" },
        remove: { type: "array", items: { type: "string" }, description: "Handles, ids or dimension names to remove" },
        set_dimensions: {
          type: "array",
          items: obj({ name: str('Dimension name, e.g. "plate.width" or "dim3" (get_feature lists them)'), value: { type: ["number", "string"], description: "New value: millimetres (degrees for angles) or an expression" } }, ["name", "value"]),
          description: "Dimensions to change",
        },
        plane: str("Move the sketch to this plane or planar face"),
        reassign: {
          type: "object",
          additionalProperties: { type: "string" },
          description: 'Only when this edit removes a region a later feature uses and it cannot be followed by its outline: { "<old region ref>": "<new region ref>" }, applied with the edit',
        },
        compact: { type: "boolean", description: "true: token-lean reply omitting curves/frame/verbose dimensions when closed regions exist" },
      }, ["sketch"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const { feature: f, error } = resolveFeature(p, args.sketch);
        if (!f) return { ok: false, error: error! };
        if (f.kind !== "sketch") return { ok: false, error: `${f.name} is a ${f.kind}, not a sketch; use edit_feature.` };
        let { sketch, construction } = sketchOf(f);
        const issues: { path: string; message: string }[] = [];
        if (Array.isArray(args.remove) && args.remove.length) {
          const ids = new Set<string>();
          const all = [...sketch.points.map((x) => x.id), ...sketch.entities.map((x) => x.id)];
          for (const [i, h] of (args.remove as string[]).entries()) {
            const iid = internalId(String(h));
            const hits = all.filter((x) => x === h || x === iid || x.startsWith(`${iid}_`));
            const dims = sketch.constraints.filter((k) => dimensionName(k) === h);
            if (!hits.length && !dims.length) {
              const hint = didYouMean(String(h), all);
              issues.push({ path: `remove[${i}]`, message: `${show(h)} is not in ${f.name}${hint ? `; did you mean ${show(hint)}?` : ""}` });
            }
            hits.forEach((x) => ids.add(x));
            if (dims.length) sketch = { ...sketch, constraints: sketch.constraints.filter((k) => dimensionName(k) !== h) };
          }
          ({ sketch, construction } = removeFromSketch(sketch, construction, [...ids]));
        }
        for (const [i, d] of ((args.set_dimensions ?? []) as { name: string; value: number | string }[]).entries()) {
          const at = sketch.constraints.findIndex((k) => dimensionName(k) === d.name);
          if (at < 0) {
            const names = sketch.constraints.map((k) => dimensionName(k)).filter((n): n is string => !!n);
            const hint = didYouMean(d.name, names);
            issues.push({ path: `set_dimensions[${i}].name`, message: `${show(d.name)} is not a dimension of ${f.name}${hint ? `; did you mean ${show(hint)}?` : names.length ? `. Dimensions: ${names.join(", ")}` : " (it has no named dimensions; add one with add_constraints)"}` });
            continue;
          }
          const k = sketch.constraints[at];
          const dim = k.type === "angle" ? "angle" : "length";
          const text = exprText(d.value, dim, unitOf(host));
          const msg = checkExpr(text, dim, scopeOf(host, p), host.evaluate);
          if (msg) {
            issues.push({ path: `set_dimensions[${i}].value`, message: msg });
            continue;
          }
          const n = host.evaluate ? host.evaluate(text, scopeOf(host, p)).value : typeof d.value === "number" ? d.value : Number.parseFloat(String(d.value));
          if (n == null || !Number.isFinite(n)) {
            issues.push({ path: `set_dimensions[${i}].value`, message: `${show(d.value)} does not evaluate` });
            continue;
          }
          const keepExpr = typeof d.value === "string" && /[A-Za-z_]/.test(normalizeExpr(d.value).replace(/\b(mm|cm|m|in|ft|deg|rad)\b/g, ""));
          const { expr: _old, ...rest } = k;
          void _old;
          const v = k.type === "angle" ? n : Math.abs(n);
          const next = k.type === "radius" || k.type === "major_radius" || k.type === "minor_radius" ? { ...rest, r: v } : k.type === "angle" ? { ...rest, deg: v } : { ...rest, d: v };
          // The handle it was found by becomes its name, so it stays the same if the sketch is redrawn around it.
          sketch = { ...sketch, constraints: sketch.constraints.map((x, j) => (j === at ? ({ ...next, name: d.name, ...(keepExpr ? { expr: normalizeExpr(String(d.value)) } : {}) } as typeof x) : x)) };
        }
        if (issues.length) return { ok: false, error: formatIssues(issues, `${f.name} was not changed`) };
        const compiled = compileSketch(
          { entities: (args.add_entities ?? []) as EntityInput[], operations: (args.add_operations ?? []) as OperationInput[], constraints: (args.add_constraints ?? []) as ConstraintInput[] },
          { variables: scopeOf(host, p), evaluate: host.evaluate, unit: unitOf(host), solve: (sk) => host.solve(sk) },
          sketch,
          construction,
        );
        if (compiled.issues.length) return { ok: false, error: formatIssues(compiled.issues, `${f.name} was not changed`) };
        const plane = typeof args.plane === "string" ? canonicalPlane(args.plane, p) : f.params.plane?.t === "refs" ? f.params.plane.v[0] ?? "plane:top" : "plane:top";
        // A face's frame is the face as it was where the sketch sits: later features (a hole) move its centre.
        const view = PRINCIPAL_FRAMES[plane] ? host.regen() : await modelBefore(f);
        if (typeof args.plane === "string") {
          const planeError = checkPlane(host, plane, view, f.order);
          if (planeError) return { ok: false, error: planeError };
        }
        const reassign = args.reassign && typeof args.reassign === "object" ? (args.reassign as Record<string, string>) : {};
        return saveSketch(host, commit, { id: f.id, name: f.name, plane, isNew: false, order: f.order, planeChanged: typeof args.plane === "string", reassign, view, projected: usesProjectedOrigin(f), compact: !!args.compact }, compiled.sketch, compiled.construction, labeller(compiled.handles), measuredOf(compiled));
      },
    },
    ...vocabTools(host, commit),
    ...treeEfficiencyTools(host, commit),
    {
      name: "set_variable",
      description: "Create or change a variable, so features and sketch dimensions can use it by name (\"width\", \"width / 2\"). A bare number is a length in the document unit unless unit says otherwise.",
      parameters: obj({
        name: { type: "string", pattern: VARIABLE_NAME.source, description: "Variable name: a letter or _, then letters, digits or _" },
        value: { type: ["number", "string"], description: 'Value or expression: 80, "80 mm", "30 deg", "width * 2"' },
        unit: { type: "string", enum: ["length", "mm", "cm", "m", "in", "ft", "deg", "none"], description: "What a bare number is: a length in the document unit (length, the default for a new variable), a length in a given unit, degrees, or a plain number (none). Changing an existing variable keeps its kind unless unit says otherwise." },
      }, ["name", "value"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const name = String(args.name).replace(/^#/, "");
        if (!VARIABLE_NAME.test(name)) return { ok: false, error: `${show(args.name)} is not a valid variable name` };
        // A count stays a count when it is changed to another bare number: "60" for teeth is 60, not 60 mm.
        const unit = args.unit === "deg" ? "angle" : args.unit === "none" ? "scalar" : args.unit == null ? variableDimension(host, p, name) ?? "length" : "length";
        const lengthUnit = isLengthUnit(args.unit) ? args.unit : unitOf(host);
        const expr = exprText(args.value as number | string, unit, lengthUnit);
        const vars = { ...scopeOf(host, p), [name]: expr };
        const r = host.evaluate?.(expr, scopeOf(host, p));
        if (r?.error && !/unknown variable/.test(r.error)) return { ok: false, error: `${show(args.value)} is not a valid expression: ${r.error}` };
        const self = host.evaluate?.(name, vars);
        if (self?.error) return { ok: false, error: `${name} = ${expr} does not evaluate: ${self.error}` };
        const existed = name in (p.variables ?? {});
        return commit({ op: "set_variable", tab: host.tabId(), name, expr }, { kind: "variable", label: existed ? `Set ${name} = ${expr}` : `Added variable ${name} = ${expr}` }, {
          variable: { name, expr, ...(self?.value != null ? { value: self.value, dim: self.dim } : {}) },
        });
      },
    },
    {
      name: "delete_variable",
      description: "Remove a variable. Features that use it would fail, so that is checked first.",
      parameters: obj({ name: str("Variable name") }, ["name"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const name = String(args.name).replace(/^#/, "");
        if (!(name in (p.variables ?? {}))) {
          const hint = didYouMean(name, Object.keys(p.variables ?? {}));
          return { ok: false, error: `No variable ${show(name)}${hint ? `; did you mean ${show(hint)}?` : ""}` };
        }
        const users = orderedFeatures(p).filter((f) => Object.values(f.params).some((v) => (v.t === "expr" && mentions(v.v, name)) || (v.t === "json" && JSON.stringify(v.v).includes(`"expr":`) && mentions(JSON.stringify(v.v), name))));
        if (users.length) return { ok: false, error: `${name} is used by ${users.map((f) => f.name).join(", ")}; change those first.` };
        return commit({ op: "set_variable", tab: host.tabId(), name, expr: null }, { kind: "variable", label: `Removed variable ${name}` });
      },
    },
    {
      name: "set_configuration_value",
      description: "Override a variable in a configuration (creating the configuration if needed), or clear the override with value null.",
      parameters: obj({
        configuration: str("Configuration name"),
        variable: str("Variable name"),
        value: { type: ["number", "string", "null"], description: "Value or expression, or null to clear" },
      }, ["configuration", "variable", "value"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const name = String(args.variable).replace(/^#/, "");
        if (!(name in (p.variables ?? {}))) return { ok: false, error: `No variable ${show(name)}; create it with set_variable first.` };
        // The override has the base variable's kind: a bare 60 for a tooth count is 60, for a length 60 mm.
        const dim = variableDimension(host, p, name) ?? "length";
        const expr = args.value == null ? null : exprText(args.value as number | string, dim, unitOf(host));
        if (expr) {
          const r = host.evaluate?.(expr, scopeOf(host, p));
          if (r?.error) return { ok: false, error: `${show(args.value)} does not evaluate: ${r.error}` };
          if (r?.dim && r.dim !== dim && !(r.dim === "scalar" && dim !== "scalar")) {
            return { ok: false, error: `${name} is ${dim === "scalar" ? "a plain number" : `a${dim === "angle" ? "n angle" : " length"}`}, but ${show(args.value)} is ${r.dim === "scalar" ? "a plain number" : `a${r.dim === "angle" ? "n angle" : " length"}`}.` };
          }
        }
        const configuration = String(args.configuration);
        return commit({ op: "set_config_value", tab: host.tabId(), configuration, name, expr }, { kind: "configuration", label: expr == null ? `Cleared ${name} in ${configuration}` : `${configuration}: ${name} = ${expr}` });
      },
    },
    {
      name: "move_feature",
      description: "Move a feature to another place in the feature tree, before or after another feature, as dragging it in the tree does. Rebuilt and checked first: a move that leaves a feature without what it references is not kept.",
      parameters: obj({ feature: FEATURE_ARG, ...POSITION }, ["feature"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const { feature: f, error } = resolveFeature(p, args.feature);
        if (!f) return { ok: false, error: error! };
        if (args.before == null && args.after == null) return { ok: false, error: "Say where: before or after another feature." };
        const { place, error: placeError } = placeOf(args, f.id);
        if (!place) return { ok: false, error: placeError! };
        const res = await commit({ op: "move_feature", tab: host.tabId(), feature: f.id, order: place.order }, { kind: "edit", features: [f.id], label: `Moved ${f.name} ${place.label}` });
        if (res.ok) res.order = orderedFeatures(ps(host)).map((x) => x.name);
        return res;
      },
    },
    {
      name: "set_part",
      description: `Name a part, set its material/finish and density, colour it, or fix it in place, as the Parts list does. The name shows in list_bodies, assemblies, drawings and the BOM; a material gives the part a mass and its look; a curated CMF finish sets both a realistic physical material and an editorial colour in one step (${CMF_FINISH_IDS.join(", ")}); a colour paints the part over its material's look. Materials: ${Object.keys(MATERIALS).join(", ")}.`,
      parameters: obj({
        part: str("The part: its id or body:<id> from list_bodies, or its current name"),
        name: str("New name"),
        finish: str(`Curated industrial-design CMF finish (sets material + editorial colour together): ${CMF_FINISH_IDS.join(", ")}`),
        material: str("Material name (density follows unless density is given)"),
        density: { type: "number", exclusiveMinimum: 0, description: "Density in g/cm³, overriding the material's" },
        fixed: { type: "boolean", description: "Fix the part (true): it is not moved by drags, transforms or mates (a mate moves the other part); false unfixes" },
        color: { type: ["string", "null"], description: "\"#rrggbb\" or a name (ivory, charcoal, sage, olive, teal, sky, blush, terracotta, ochre, cobalt, orange, red, blue, green, black, white, grey, silver, gold, also \"light …\"/\"dark …\"); null goes back to the material's look" },
      }, ["part"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const regen = host.regen();
        const bodies = withPartNames(regen?.bodies ?? [], p);
        const key = String(args.part).replace(/^body:/, "");
        const body = bodies.find((b) => b.id === key) ?? bodies.find((b) => b.name?.toLowerCase() === key.toLowerCase());
        const known = (p.collections?.parts ?? {}) as Record<string, Record<string, unknown>>;
        const id = body?.id ?? (known[key] ? key : null);
        if (!id) return { ok: false, error: `No part ${show(args.part)}; parts: ${bodies.map((b) => `${b.name ?? b.id} (body:${b.id})`).join(", ") || "none yet"}.` };
        const value: Record<string, unknown> = { ...(known[id] ?? {}) };
        const changed: string[] = [];
        if (typeof args.name === "string" && args.name.trim()) {
          value.name = args.name.trim();
          changed.push(`named ${value.name}`);
        }
        if (typeof args.finish === "string" && args.finish.trim()) {
          const cmf = resolveCmfFinish(args.finish);
          if (!cmf) return { ok: false, error: `Unknown finish ${show(args.finish)}; finishes: ${CMF_FINISH_IDS.join(", ")}.` };
          value.material = cmf.material;
          if (args.density == null) delete value.density;
          value.color = [...cmf.rgb];
          if (cmf.opacity !== undefined && cmf.opacity < 1) {
            value.appearance = { opacity: cmf.opacity };
          }
          changed.push(`finish ${cmf.label}`);
        }
        if (typeof args.material === "string" && args.material.trim()) {
          const m = findMaterial(args.material);
          const customDensity = typeof args.density === "number" && Number.isFinite(args.density) && args.density > 0;
          if (!m && !customDensity) return { ok: false, error: `Unknown material ${show(args.material)}; materials: ${Object.keys(MATERIALS).join(", ")}. Give density for any other material.` };
          value.material = m ?? args.material.trim();
          if (m && args.density == null) delete value.density;
          changed.push(value.material as string);
        }
        if (typeof args.density === "number") {
          value.density = args.density;
          changed.push(`${args.density} g/cm³`);
        }
        if (typeof args.fixed === "boolean") {
          if (args.fixed) value.fixed = true;
          else delete value.fixed;
          changed.push(args.fixed ? "fixed" : "unfixed");
        }
        if (args.color !== undefined) {
          if (args.color === null) {
            delete value.color;
            changed.push("material colour");
          } else {
            const rgb = parseColorText(String(args.color));
            if (!rgb) return { ok: false, error: `Unknown colour ${show(args.color)}: give "#rrggbb" or a name (${Object.keys(NAMED_COLORS).join(", ")}).` };
            value.color = rgb;
            changed.push(`coloured ${String(args.color).trim()}`);
          }
        }
        if (!changed.length) return { ok: false, error: "Nothing to change: give name, finish, material, density, color or fixed." };
        const label = `${body?.name ?? id}: ${changed.join(", ")}`;
        return commit({ op: "set_entry", tab: host.tabId(), collection: "parts", id, value }, { kind: "other", label: `Set part ${label}` }, { part: { id, ...value } });
      },
    },
    {
      name: "orient_part",
      description: "Turn a part in place about its own centre (one Transform): turn {axis, deg}, or face, a planar face of the part (find_faces), turned toward a direction. toward down (the default) lays the part flat on that face with its lowest point on Z = 0. Fixed parts are refused.",
      parameters: obj({
        part: str("The part: id, body:<id> or name"),
        turn: { type: "object", properties: { axis: { type: "string", enum: ["x", "y", "z"] }, deg: { type: "number" } }, required: ["axis", "deg"] },
        face: str("Planar face ref of the part"),
        toward: { type: "string", enum: Object.keys(TOWARD), description: "Where the face points afterwards (default down)" },
      }, ["part"]),
      mutates: true,
      async run(args) {
        const regen = host.regen();
        if (!regen) return { ok: false, error: host.kernelReason?.() ?? "Nothing is rebuilt yet." };
        const p = ps(host);
        const bodies = withPartNames(regen.bodies, p);
        const key = String(args.part).replace(/^body:/, "");
        const b = bodies.find((x) => x.id === key) ?? bodies.find((x) => x.name?.toLowerCase() === key.toLowerCase());
        if (!b?.bbox) return { ok: false, error: `No part ${show(args.part)}; parts: ${bodies.map((x) => `${x.name ?? x.id} (body:${x.id})`).join(", ") || "none yet"}.` };
        const name = b.name ?? b.id;
        if (fixedParts(p.collections?.parts).has(b.id)) return { ok: false, error: `${name} is fixed. Unfix it first (set_part fixed: false).` };
        const face = typeof args.face === "string" ? b.faces.find((f) => f.ref === args.face) : undefined;
        if (args.face != null && !(face?.normal && /^plan/i.test(face.type))) return { ok: false, error: `${show(args.face)} is not a planar face of ${name} (find_faces body ${b.id} type plane).` };
        const pts = b.mesh?.positions ?? b.edges.flatMap((e) => Array.from(e.points ?? []));
        const pose = orientPose({ turn: args.turn as { axis: "x" | "y" | "z"; deg: number } | undefined, normal: face?.normal, toward: args.toward as string | undefined }, b.bbox, pts);
        if (typeof pose === "string") return { ok: false, error: pose };
        const { def } = findKind(host.catalog(), "transform");
        if (!def) return { ok: false, error: "No Transform feature here." };
        return addFeature(def, { bodies: [`body:${b.id}`], ...poseParams(pose) });
      },
    },
    {
      name: "set_feature_color",
      description: "Colour the faces one feature made (an extrude, boss, fillet…), though the part has faces of other features too: \"make just the boss red\". Its faces take this colour over the part's (set_part, Parts list); the rest keep the part's. Display only, no rebuild. null clears it.",
      parameters: obj({
        feature: FEATURE_ARG,
        color: { type: ["string", "null"], description: `"#rrggbb" or a name (${Object.keys(NAMED_COLORS).join(", ")}, also "light …"/"dark …"); null clears` },
      }, ["feature", "color"]),
      mutates: true,
      async run(args) {
        const p = ps(host);
        const { feature: f, error } = resolveFeature(p, args.feature);
        if (!f) return { ok: false, error: error! };
        const rgb = args.color == null ? null : parseColorText(String(args.color));
        if (args.color != null && !rgb) return { ok: false, error: `Unknown colour ${show(args.color)}; give "#rrggbb" or one of ${Object.keys(NAMED_COLORS).join(", ")}.` };
        const now = parseFeatureColors(p.collections?.[FEATURE_COLORS])[f.id];
        if (rgb ? now && sameColor(now, rgb) : !now) return { ok: true, status: "unchanged", summary: rgb ? `${f.name} is already ${colorName(rgb)}.` : `${f.name} has no colour of its own.` };
        const label = rgb ? `Coloured ${f.name} ${colorName(rgb)}` : `Cleared the colour of ${f.name}`;
        return commit({ op: "set_entry", tab: host.tabId(), collection: FEATURE_COLORS, id: f.id, value: rgb ? featureColorValue(rgb) : null }, { kind: "other", label }, { feature_color: { id: f.id, name: f.name, ...colorFields(rgb) } });
      },
    },
  ];

  // R7-D: recognition, hole resizing, removing features, press pull (directTools.ts).
  const direct = directTools(() => host.regen(), () => host.kernelReason?.() ?? null, (name, args) => runByName(name, args));
  // R7-A: surface queries (surfaces.ts).
  tools.push(...surfaceTools(host));
  // Where a Component mate can act on a part (mateTools.ts).
  tools.push(...mateTools(host));
  // R7-B: sheet-metal info, flat pattern and rules; rules change through edit_feature itself.
  const editFeature = tools.find((t) => t.name === "edit_feature")!;
  tools.push(...sheetMetalTools(host as EngineHost & SheetHost, (a) => editFeature.run(a)));
  // A contour flange is three ordinary features (sketch, thin extrude, convert), so it reuses their tools.
  tools.push(contourFlangeTool((name, a) => runByName(name, a)));
  // R7-C: weldments (profiles, members, cut list) and design tables.
  const r7c = [
    ...weldTools(host, commit),
    ...designTableTools(host as EngineHost & ConfigHost, commit, { unit: () => unitOf(host), scope: () => scopeOf(host, ps(host)), varDim: (n) => variableDimension(host, ps(host), n) }),
  ];
  tools.push(...formTools(catalogTools, host)); // R7-E: add_emboss, spring_properties, whole-sketch ribs
  tools.push(...threadTools(host, commit)); // R8-B: set_thread_representation, get_thread_info
  tools.push(...cableTools(host, commit)); // 3D wire, cable, harness & hose routing
  // R7-G: calibrate_canvas, view_canvas, trace_canvas (media.ts).
  const media: ToolDef[] = mediaTools(host);
  const all = [...tools, ...catalogTools, ...direct, ...r7c, ...media].filter((t) => !opts.omit?.includes(t.name));
  const byName = new Map(all.map((t) => [t.name, t] as const));
  const runByName = (name: string, args: unknown): Promise<ToolResult> => {
    const tool = byName.get(name);
    return tool ? runTool(host, tool, args) : Promise.resolve({ ok: false, error: `There is no tool ${name}.` });
  };

  return {
    tools: () => all,
    async run(name, rawArgs) {
      const tool = byName.get(name);
      if (!tool) {
        const hint = didYouMean(name, byName.keys());
        return { ok: false, error: `There is no tool ${show(name)}${hint ? `; did you mean ${show(hint)}?` : ""}.` };
      }
      return runTool(host, tool, withNamedRefs(host, rawArgs));
    },
  };
}

/** Parse, validate and gate one call to any ToolDef, the engine's or a host's. */
export async function runTool(host: Pick<EngineHost, "readOnlyReason" | "allowDestructive">, tool: ToolDef, rawArgs: unknown): Promise<ToolResult> {
  let args: unknown = rawArgs;
  if (typeof rawArgs === "string") {
    try {
      args = rawArgs.trim() ? JSON.parse(rawArgs) : {};
    } catch (e) {
      return { ok: false, error: `The arguments are not valid JSON (${e instanceof Error ? e.message : String(e)}). Send one JSON object.` };
    }
  }
  if (args == null) args = {};
  if (typeof args !== "object" || Array.isArray(args)) return { ok: false, error: "The arguments must be a JSON object." };
  if (tool.normalize) args = tool.normalize(args as Record<string, unknown>);
  const issues = validate(tool.parameters, args);
  if (issues.length) return { ok: false, error: formatIssues(issues, `${tool.name} was not run`) };
  if (tool.mutates) {
    const ro = host.readOnlyReason?.();
    if (ro) return { ok: false, error: `${ro} Nothing can be changed, so ${tool.name} is unavailable; answer from the read-only tools instead.` };
  }
  if (tool.destructive) {
    const a = args as Record<string, unknown>;
    // In the app the user's own words decide (they asked for the deletion, or said go ahead); elsewhere the caller confirms.
    const allowed = host.allowDestructive ? host.allowDestructive() : a.confirmed === true;
    if (!allowed) {
      return {
        ok: false,
        needs_confirmation: true,
        error: "This deletes part of the model and the user has not asked for that. Ask them to confirm in one short sentence naming what goes, then stop; call again with confirmed: true only after they agree.",
      };
    }
  }
  try {
    return await tool.run(args as Record<string, unknown>);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ------------------------------------------------------------------ sketch save

interface SketchTarget {
  id: string;
  name: string;
  plane: string;
  isNew: boolean;
  order: string;
  planeChanged?: boolean;
  /** Old region ref → new one, for features the edit would otherwise leave on a region that is gone. */
  reassign?: Record<string, string>;
  /** The model the sketch is built on, for its plane's frame. */
  view?: RegenView | null;
  /** "before Fillet 1" for an insert mid-tree. */
  where?: string;
  /** (0, 0) is the world origin projected onto the plane (sketchFrame.ts); new sketches always. */
  projected: boolean;
  /** Token-lean response omitting curves/frame/redundant dimensions when closed regions exist. */
  compact?: boolean;
}

async function saveSketch(
  host: EngineHost,
  commit: (op: Op, change: ChangeInfo, extra?: Record<string, unknown>) => Promise<ToolResult>,
  t: SketchTarget,
  sketch: Sketch,
  construction: string[],
  label: (id: string) => string,
  extra: Record<string, unknown> = {},
): Promise<ToolResult> {
  let solved: SolveResult;
  try {
    solved = host.solve(sketch);
  } catch (e) {
    return { ok: false, error: `The solver rejected the sketch: ${e instanceof Error ? e.message : String(e)}` };
  }
  const unit = unitOf(host);
  const report = solveReport(solved, sketch, label, construction);
  if (report.status === "conflicting") return { ok: false, error: `The sketch was not ${t.isNew ? "added" : "changed"}. ${report.summary}`, solve: report };
  // The solver's copy drops the fields it does not know (a dimension's expr and name, the sketcher's metadata): keep ours, with solved positions and sizes.
  const solvedAt = new Map(solved.sketch.points.map((p) => [p.id, p] as const));
  const solvedEnt = new Map(solved.sketch.entities.map((e) => [e.id, e] as const));
  const geometry: Sketch = {
    ...sketch,
    points: sketch.points.map((p) => {
      const q = solvedAt.get(p.id);
      return q ? { ...p, x: q.x, y: q.y } : p;
    }),
    entities: sketch.entities.map((e) => {
      const q = solvedEnt.get(e.id);
      if (e.type === "circle" && q?.type === "circle") return { ...e, r: q.r };
      if ((e.type === "ellipse" || e.type === "elliptical_arc") && (q?.type === "ellipse" || q?.type === "elliptical_arc")) return { ...e, ratio: q.ratio };
      return e;
    }),
    constraints: sketch.constraints,
  };
  const regions = safeRegionsOf(host, t.id, geometry, construction, label, unit);
  const frame = frameOf(host, t.plane, t.view === undefined ? host.regen() : t.view, t.projected);
  const tab = host.tabId();
  // Region ids name their boundary, so an edit that adds a hole renames the region an extrude uses: follow it.
  const follow = t.isNew ? null : followRegions(ps(host), tab, t.id, regions.map((r) => r.ref), t.reassign ?? {});
  if (follow?.lost.length) {
    return {
      ok: false,
      error: `${t.name} was not changed: ${follow.lost.map((l) => `${l.feature} uses ${l.ref}, which this edit removes`).join("; ")}. Its regions after the edit would be ${regions.map((r) => `${r.ref} (${r.area_mm2} mm², ${r.holes} holes)`).join(", ") || "none"}. Call edit_sketch again with reassign {"<old ref>": "<new ref>"}, or change the edit.`,
      lost: follow.lost,
      regions,
    };
  }
  const params: Record<string, ParamValue> = {
    plane: { t: "refs", v: [t.plane] },
    geometry: { t: "json", v: geometry },
    construction: { t: "json", v: construction },
    // A stable (0, 0) on faces and Plane features, like the sketcher's (F4).
    ...(t.isNew ? { origin: PROJECTED_ORIGIN } : {}),
  };
  const op: Op = t.isNew
    ? { op: "add_feature", tab, feature: { id: t.id, name: t.name, order: t.order, kind: "sketch", suppressed: false, params } }
    : {
        op: "batch",
        ops: [
          { op: "set_param", tab, feature: t.id, key: "geometry", value: params.geometry },
          { op: "set_param", tab, feature: t.id, key: "construction", value: params.construction },
          ...(t.planeChanged ? [{ op: "set_param" as const, tab, feature: t.id, key: "plane", value: params.plane }] : []),
          ...(follow?.ops ?? []),
        ],
      };
  const points = pointRefs(t.id, geometry, label, construction, unit);
  const dims = geometry.constraints.filter((k) => dimensionName(k)).map((k) => describeConstraint(k, label, unit));
  const patterns = patternsOf(geometry).map((d) => ({ id: d.id, kind: d.spec.kind, count: d.spec.count, copies: d.made.entities.length }));
  const drawnEntities = geometry.entities.filter((e) => !construction.includes(e.id) && !e.id.startsWith("ref-"));
  const sketchFeedback: string[] = [];
  if (drawnEntities.length > 0 && regions.length === 0) {
    const ends = looseEnds(geometry, construction);
    if (ends.length > 0) {
      // The widest of the nearest gaps is the one that keeps the loop open; ends
      // that already touch (gap 0) say nothing about it.
      const open = widestGap(ends);
      const at = open ? `, widest gap ${Math.round(fromMm(open.gap, unit) * 1e4) / 1e4} ${unit} between ${open.point} and ${open.nearest}` : "";
      const fix = open && open.gap <= 0.5 ? `edit_sketch add_operations [{"type": "tie_loose_ends", "tolerance": ${tieTolerance(open.gap, unit)}}] closes it` : `run sketch_loose_ends to see where, or edit_sketch add_operations [{"type": "tie_loose_ends"}]`;
      sketchFeedback.push(`Profile is open (${ends.length} loose end${ends.length === 1 ? "" : "s"}${at}): ${fix} if you need a closed region.`);
    }
  } else if (regions.length > 1) {
    sketchFeedback.push(
      `Sketch has ${regions.length} closed regions (largest ${regions[0].area_mm2} mm²). Pass the needed region ref(s) in profiles; if overlapping shapes should be 1 continuous loop (e.g. for sheet_metal), trim crossing entities with trim_path.`,
    );
  }
  if (t.compact) {
    const holePts = points.slice(0, 64).map((p) => ({ ref: p.ref, ...(p.handle ? { handle: p.handle } : {}), at: p.at }));
    return commit(op, { kind: t.isNew ? "add" : "edit", features: [t.id], label: `${t.isNew ? "Added" : "Changed"} ${t.name}${t.where ? ` ${t.where}` : ""}` }, {
      sketch: { id: t.id, name: t.name, plane: t.plane },
      solve: { status: report.status, ...(report.dof != null ? { dof: report.dof } : {}) },
      ...(unit !== "mm" ? { units: unit } : {}),
      regions,
      ...(regions.length === 0 || holePts.length <= 16 ? { points: holePts } : { points_count: points.length }),
      ...(follow?.followed.length ? { followed: follow.followed } : {}),
      ...(sketchFeedback.length ? { feedback: sketchFeedback } : {}),
      ...extra,
    });
  }
  return commit(op, { kind: t.isNew ? "add" : "edit", features: [t.id], label: `${t.isNew ? "Added" : "Changed"} ${t.name}${t.where ? ` ${t.where}` : ""}` }, {
    sketch: { id: t.id, name: t.name, plane: t.plane, ...(frame ? { frame: { origin: frame.origin, x_axis: frame.x, y_axis: frame.y, normal: frame.n } } : {}) },
    solve: report,
    ...(unit !== "mm" ? { units: unit } : {}),
    regions,
    points: points.slice(0, 64).map((p) => {
      const mm = geometry.points.find((q) => q.id === p.ref.slice(p.ref.lastIndexOf(":") + 1));
      return { ...p, ...(frame && mm ? { world_mm: toWorld(frame, mm.x, mm.y).map((n) => Math.round(n * 1000) / 1000) } : {}) };
    }),
    dimensions: dims,
    // R7-A: curve refs, for surface tools (boundary_surface sections, trim curves, fill boundaries) and sweep paths.
    curves: geometry.entities.filter((e) => !construction.includes(e.id) && !e.id.startsWith("ref-")).slice(0, 64).map((e) => ({ ref: `sline:${t.id}:${e.id}`, type: e.type })),
    ...(patterns.length ? { patterns } : {}),
    ...(follow?.followed.length ? { followed: follow.followed } : {}),
    ...(sketchFeedback.length ? { feedback: sketchFeedback } : {}),
    ...extra,
    next: regions.length
      ? `Extrude a region with add_extrude profiles ["${regions[0].ref}"]${points.length ? `; drill points with add_hole points ["${points[0].ref}", …]` : ""}.`
      : points.length
        ? `Drill these points with add_hole points [${points.slice(0, 2).map((p) => `"${p.ref}"`).join(", ")}${points.length > 2 ? ", …" : ""}].`
        : sketchFeedback[0] ?? "The sketch has no closed region yet.",
  });
}

// ------------------------------------------------------------------ sketch vocabulary (feat/sketch-depth)

const measuredOf = (c: { measured: Record<string, unknown>[] }) => (c.measured.length ? { measured: c.measured } : {});
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

/** sketch_vocabulary (help with worked examples), sketch_section and sketch_loose_ends. */
function vocabTools(host: EngineHost, commit: (op: Op, change: ChangeInfo, extra?: Record<string, unknown>) => Promise<ToolResult>): ToolDef[] {
  const sketchFeature = (key: unknown): { f: Feature } | { error: string } => {
    const { feature: f, error } = resolveFeature(ps(host), key);
    if (!f) return { error: error! };
    if (f.kind !== "sketch") return { error: `${f.name} is a ${f.kind}, not a sketch.` };
    return { f };
  };
  const planeOf = (f: Feature) => (f.params.plane?.t === "refs" ? f.params.plane.v[0] ?? "plane:top" : "plane:top");
  return [
    {
      name: "sketch_vocabulary",
      description: "Help for the sketch shapes, operations and constraints create_sketch and edit_sketch take. topic \"summary\": one line per shape, operation and constraint with its required [and optional] fields, much shorter than create_sketch's schema (\"shapes\", \"operations\" or \"constraints\" gives one part of it). Other topics: the shapes and operations beyond the basics (tangent and 3-point circles, rounded and edge-centre rectangles, slots, polygon by edge, conic, equation curve, NACA airfoil, stroke text, SVG; trim, trim_path, extend, split, intersect, mirror, transform, copy, divide, spline point edits, break_offset, auto_constrain, tie_loose_ends, dimension_display) and the sketch_section / sketch_loose_ends tools: what each does, what it reports, and a worked example call. Without a topic: the topics.",
      parameters: obj({ topic: { type: "string", description: 'A shape or operation type, e.g. "tangent_circle", "airfoil", "trim_path", or a tool name' } }),
      help: "Every topic's example is a complete call that works on an empty document (create_sketch on plane:top), so it can be sent as it is to see the result and its measured numbers.",
      example: { topic: "conic" },
      async run(args) {
        const topics = Object.keys(VOCAB_HELP);
        if (args.topic == null || args.topic === "") return { ok: true, summary: 'topic "summary": every shape, operation and constraint in one line each', shapes: VOCAB_ENTITY_TYPES, operations: VOCAB_OPERATION_TYPES, tools: ["sketch_section", "sketch_loose_ends"], topics };
        const t = String(args.topic).trim();
        if (t === "summary") return { ok: true, topic: t, shapes: schemaSummary(ENTITY_SCHEMA), operations: schemaSummary(OPERATION_SCHEMA), constraints: schemaSummary(CONSTRAINT_SCHEMA), every_shape: "id (unique in the sketch) [construction, fixed]" };
        // One part of the summary: agents asked for "constraints" by name in the MCP benchmark.
        if (t === "shapes") return { ok: true, topic: t, shapes: schemaSummary(ENTITY_SCHEMA), every_shape: "id (unique in the sketch) [construction, fixed]" };
        if (t === "operations") return { ok: true, topic: t, operations: schemaSummary(OPERATION_SCHEMA) };
        if (t === "constraints") return { ok: true, topic: t, constraints: schemaSummary(CONSTRAINT_SCHEMA) };
        const h = VOCAB_HELP[t];
        // A basic shape, operation or constraint ("polyline", "bolt_circle", "distance") has no worked example: its summary line answers.
        const lines = h ? [] : [...schemaSummary(ENTITY_SCHEMA), ...schemaSummary(OPERATION_SCHEMA), ...schemaSummary(CONSTRAINT_SCHEMA)].filter((l) => l.split(":")[0].split(" | ").includes(t));
        if (lines.length) return { ok: true, topic: t, fields: lines, note: "required fields, then [optional ones]; every shape also takes id [construction, fixed]" };
        if (!h) {
          const hint = didYouMean(t, topics);
          return { ok: false, error: `${show(t)} is not a topic${hint ? `; did you mean ${show(hint)}?` : ""}. Topics: ${topics.join(", ")}` };
        }
        return { ok: true, topic: t, help: h.help, example: h.example };
      },
    },
    {
      name: "sketch_section",
      description: "Draw, into a sketch, where its plane cuts the bodies: mode \"curves\" (intersection curve: lines, arcs, circles, or a spline where nothing simpler fits within tolerance) or \"spline\" (fit curves to section: the fewest fit-point splines within tolerance, broken only at sharp corners). Made from the bodies' display mesh and pinned (placed geometry); one undo step. Reports the deviation from the section and the mesh's own deflection from the exact surface.",
      parameters: obj({
        sketch: FEATURE_ARG,
        mode: { type: "string", enum: ["curves", "spline"], description: "curves (default) or spline" },
        tolerance: { type: "number", exclusiveMinimum: 0, maximum: 5, description: "How far the drawn curves may stray from the section, in the document unit (default 0.01 mm)" },
        bodies: { type: "array", items: { type: "string" }, description: "Body ids or names to cut (default: every body)" },
      }, ["sketch"]),
      mutates: true,
      help: "The section is of the display mesh: on planar faces it is exact; on curved faces the cut can cross a facet's diagonal, inside the true surface by up to the mesh deflection (reported as mesh_deflection_mm).",
      example: { sketch: "Sketch 2", mode: "curves", tolerance: 0.01 },
      async run(args) {
        const found = sketchFeature(args.sketch);
        if ("error" in found) return { ok: false, error: found.error };
        const f = found.f;
        const { sketch, construction } = sketchOf(f);
        const plane = planeOf(f);
        const view = host.regen();
        const frame = frameOf(host, plane, view, usesProjectedOrigin(f));
        if (!frame) return { ok: false, error: `The plane of ${f.name} could not be found in the model.` };
        const want = Array.isArray(args.bodies) ? new Set((args.bodies as unknown[]).map(String)) : null;
        const bodies = (view?.bodies ?? []).filter((b) => !want || want.has(b.id) || (b.name != null && want.has(b.name)));
        const withMesh = bodies.filter((b) => b.mesh);
        if (!withMesh.length) return { ok: false, error: bodies.length ? "This host has no meshes for the bodies (rebuild the model, then try again)." : "There is no body to cut." };
        const unit = unitOf(host);
        const k = unit === "in" ? 25.4 : 1;
        const tol = ((args.tolerance as number | undefined) ?? 0.01 / k) * k;
        const meshes: MeshInput[] = withMesh.map((b) => ({ positions: b.mesh!.positions, indices: b.mesh!.indices }));
        const mode = args.mode === "spline" ? "spline" : "curves";
        const r = sectionToSketch(sketch, meshes, frame, { tol, mode });
        if (!r.ok) return { ok: false, error: r.error };
        const deflection = Math.max(0, ...withMesh.map((b) => (b.meshStats as { deflection?: { linear?: number } } | undefined)?.deflection?.linear ?? 0));
        return saveSketch(host, commit, { id: f.id, name: f.name, plane, isNew: false, order: f.order, view, projected: usesProjectedOrigin(f) }, r.sketch, construction, (id) => id, {
          measured: [{ operation: "sketch_section", mode, loops: r.report.loops, entities: r.report.entities, deviation_mm: r4(r.report.deviation), tolerance_mm: r4(r.report.tolerance), ...(deflection ? { mesh_deflection_mm: deflection } : {}), bodies: withMesh.map((b) => b.name ?? b.id) }],
        });
      },
    },
    {
      name: "sketch_loose_ends",
      description: "The open ends of a sketch's drawn (not construction) profile: each end point, where it is, and the nearest other loose end with the gap between them. Tie them with edit_sketch add_operations [{type: \"tie_loose_ends\", tolerance}].",
      parameters: obj({ sketch: FEATURE_ARG }, ["sketch"]),
      example: { sketch: "Sketch 1" },
      async run(args) {
        const found = sketchFeature(args.sketch);
        if ("error" in found) return { ok: false, error: found.error };
        const { sketch, construction } = sketchOf(found.f);
        const unit = unitOf(host);
        const k = unit === "in" ? 25.4 : 1;
        const ends = looseEnds(sketch, construction);
        return {
          ok: true,
          sketch: found.f.name,
          count: ends.length,
          ...(unit !== "mm" ? { units: unit } : {}),
          loose_ends: ends.slice(0, 64).map((e) => ({ point: e.point, entity: e.entity, at: [r4(e.at[0] / k), r4(e.at[1] / k)], ...(e.nearest ? { nearest: e.nearest.point, gap: r4(e.nearest.gap / k) } : {}) })),
          next: ends.length ? `Tie the ends closer than a tolerance with edit_sketch add_operations [{"type": "tie_loose_ends", "tolerance": ${tieTolerance(widestGap(ends)?.gap ?? 0, unit)}}].` : "The profile has no open ends.",
        };
      },
    },
  ];
}

/**
 * Features that use a region of sketch `sketchId` which the edit renamed: a
 * new region with the same outline (only its holes changed) takes its place,
 * or the one `reassign` names; anything else is lost, and the edit is refused
 * with the new regions listed rather than left for the rebuild to fail.
 */
function followRegions(p: PartStudio, tab: string, sketchId: string, newRefs: string[], reassign: Record<string, string>) {
  const prefix = `region:${sketchId}:`;
  const live = new Set(newRefs);
  const outline = (ref: string) => ref.slice(prefix.length).split("-")[0];
  const ops: Op[] = [];
  const followed: { feature: string; from: string; to: string }[] = [];
  const lost: { feature: string; ref: string }[] = [];
  for (const f of orderedFeatures(p)) {
    if (f.id === sketchId) continue;
    for (const [key, v] of Object.entries(f.params)) {
      if (v.t !== "refs" || !v.v.some((r) => r.startsWith(prefix) && !live.has(r))) continue;
      const next = v.v.map((ref) => {
        if (!ref.startsWith(prefix) || live.has(ref)) return ref;
        const given = reassign[ref];
        const same = newRefs.filter((n) => outline(n) === outline(ref));
        const to = given && live.has(given) ? given : same.length === 1 ? same[0] : null;
        if (!to) {
          lost.push({ feature: f.name, ref });
          return ref;
        }
        followed.push({ feature: f.name, from: ref, to });
        return to;
      });
      ops.push({ op: "set_param", tab, feature: f.id, key, value: { t: "refs", v: next } });
    }
  }
  return { ops, followed, lost };
}

function safeRegionsOf(host: EngineHost, sketchId: string, s: Sketch, construction: string[], label: (id: string) => string, unit: LengthUnit = "mm") {
  try {
    return regionInfo(sketchId, host.regions(s, construction), label, unit);
  } catch {
    return [];
  }
}

/** The document's length unit: numbers without a unit are in it. */
function unitOf(host: EngineHost): LengthUnit {
  return lengthUnitOf(host.doc());
}

/**
 * A sketch plane as the document stores it. Principal planes by name; a
 * construction Plane feature (add_plane) by "feature:<id>", and also by
 * "plane:<id or name>" or its bare name, which is how models write it.
 */
function canonicalPlane(p: string, studio?: PartStudio): string {
  const s = p.trim();
  const low = s.toLowerCase();
  if (["top", "front", "right"].includes(low)) return `plane:${low}`;
  if (low === "xy") return "plane:top";
  if (low === "xz") return "plane:front";
  if (low === "yz") return "plane:right";
  if ((PRINCIPAL_PLANES as readonly string[]).includes(low)) return low;
  const key = s.replace(/^(plane|feature):/i, "");
  const planeFeature = studio && orderedFeatures(studio).find((f) => f.kind === "plane" && (f.id === key || f.name.toLowerCase() === key.toLowerCase()));
  if (planeFeature) return `feature:${planeFeature.id}`;
  return s.startsWith("plane:") ? low : s;
}

/** Whether a sketch at `order` can sit on `plane`, checked against the model `view` it is built on. */
function checkPlane(host: EngineHost, plane: string, view: RegenView | null, order: string): string | null {
  if ((PRINCIPAL_PLANES as readonly string[]).includes(plane)) return null;
  const p = ps(host);
  const planes = orderedFeatures(p).filter((f) => f.kind === "plane");
  const planeList = planes.length ? `; Plane features: ${planes.map((f) => `${f.name} (feature:${f.id})`).join(", ")}` : "";
  if (plane.startsWith("feature:")) {
    const f = p.features[plane.slice(8)];
    if (!f) return `${show(plane)} does not exist${planeList || "; make one with add_plane"}.`;
    if (f.kind !== "plane") return `${f.name} is a ${f.kind}, not a Plane feature; use plane:top, plane:front, plane:right, a Plane feature or a planar face${planeList}.`;
    if (f.order >= order) return `${f.name} comes after this sketch in the tree; insert the sketch after it.`;
    return null;
  }
  if (plane.startsWith("plane:")) return `${show(plane)} is not a plane; use plane:top, plane:front, plane:right, a Plane feature or a planar face${planeList}.`;
  if (!plane.startsWith("face:")) return `${show(plane)} is not a plane or face ref.`;
  if (!view) return null;
  const face = view.bodies.flatMap((b) => b.faces).find((f) => f.ref === plane);
  if (!face) return checkRef(host, plane, view);
  if (face.type !== "plane") return `${plane} is a ${face.type} face; a sketch needs a planar face (find_faces type "plane").`;
  return null;
}

/** The variables a Component's expressions see: the document's, with its own on top (they shadow). */
export function scopeOf(host: Pick<EngineHost, "doc">, p: PartStudio): Record<string, string> {
  return { ...(host.doc().variables ?? {}), ...(p.variables ?? {}) };
}

/** What kind of value a variable holds, from its current value; null when it does not evaluate. */
function variableDimension(host: EngineHost, p: PartStudio, name: string): "length" | "angle" | "scalar" | null {
  const vars = scopeOf(host, p);
  if (!(name in vars) || !host.evaluate) return null;
  const r = host.evaluate(name, vars);
  return r.error ? null : r.dim === "angle" ? "angle" : r.dim === "scalar" ? "scalar" : r.dim === "length" ? "length" : null;
}

function mentions(text: string, name: string): boolean {
  return new RegExp(`(^|[^A-Za-z0-9_])${name}([^A-Za-z0-9_]|$)`).test(text);
}

/** World position of a sketch point ref, for measure. */
function sketchPointWorld(host: EngineHost, ref: string): Vec3 | null {
  const m = /^spoint:([^:]+):(.+)$/.exec(ref);
  if (!m) return null;
  const f = ps(host).features[m[1]];
  if (!f || f.kind !== "sketch") return null;
  const pt = sketchOf(f).sketch.points.find((p) => p.id === m[2]);
  const plane = f.params.plane?.t === "refs" ? f.params.plane.v[0] : "plane:top";
  const frame = plane ? frameOf(host, plane, host.regen(), usesProjectedOrigin(f)) : undefined;
  return pt && frame ? toWorld(frame, pt.x, pt.y) : null;
}

/** Whether a ref exists in the working model; a message saying what does when it does not. */
export function checkRef(host: EngineHost, ref: string, view: RegenView | null = host.regen()): string | null {
  const p = ps(host);
  const [kind] = ref.split(":");
  if (kind === "plane") return (PRINCIPAL_PLANES as readonly string[]).includes(ref) ? null : `${show(ref)} is not a plane; use ${PRINCIPAL_PLANES.join(", ")} or a planar face`;
  if (kind === "axis") return (PRINCIPAL_AXES as readonly string[]).includes(ref) ? null : `${show(ref)} is not an axis; use ${PRINCIPAL_AXES.join(", ")}, a sketch line or a straight edge`;
  if (kind === "feature") {
    const id = ref.slice(8);
    if (p.features[id]) return null;
    const byName = orderedFeatures(p).find((f) => f.name.toLowerCase() === id.toLowerCase());
    return byName ? `use the feature's id: "feature:${byName.id}"` : resolveFeature(p, id).error ?? null;
  }
  const sk = sketchOfRef(ref);
  if (sk) {
    const f = p.features[sk];
    if (!f || f.kind !== "sketch") return `${show(ref)} names sketch ${show(sk)}, which does not exist (sketches: ${orderedFeatures(p).filter((x) => x.kind === "sketch").map((x) => `${x.name} = ${x.id}`).join(", ") || "none"})`;
    const { sketch, construction } = sketchOf(f);
    const local = ref.slice(kind.length + sk.length + 2);
    if (kind === "spoint") {
      return sketch.points.some((q) => q.id === local) ? null : `${f.name} has no point ${show(local)} (points: ${sketch.points.map((q) => q.id).slice(0, 20).join(", ")})`;
    }
    if (kind === "sline") {
      return sketch.entities.some((e) => e.id === local) ? null : `${f.name} has no curve ${show(local)}`;
    }
    if (kind === "region") {
      let regions: Region[] = [];
      try {
        regions = host.regions(sketch, construction);
      } catch {
        return null;
      }
      // A region renamed by a change that moved a piece of its boundary still resolves (R5F-19).
      if (regions.some((r) => r.id === local) || closestRegionId(regions.map((r) => r.id), local)) return null;
      return `${f.name} has no region ${show(local)}; its regions are ${regions.map((r) => `"region:${sk}:${r.id}"`).join(", ") || "none (it has no closed profile)"}`;
    }
    return null;
  }
  if (kind === "region" || kind === "spoint" || kind === "sline") {
    const sketches = orderedFeatures(p).filter((x) => x.kind === "sketch");
    return `${show(ref)} names no sketch here, or more than one (sketches: ${sketches.map((x) => `${x.name} = ${x.id}`).join(", ") || "none; a create_sketch that failed added none"})`;
  }
  const regen = view;
  if (!regen) return null;
  if (kind === "body") return regen.bodies.some((b) => b.id === ref.slice(5)) ? null : `${show(ref)} is not a part; parts: ${regen.bodies.map((b) => `body:${b.id}`).join(", ") || "none"}`;
  if (kind === "face") {
    if (regen.bodies.some((b) => b.faces.some((f) => f.ref === ref))) return null;
    const fid = featureOfFace(ref);
    const same = fid ? describeFaces(regen.bodies).filter((f) => f.ref.startsWith(`face:${fid}.`)).slice(0, 10) : [];
    return `${show(ref)} does not exist${same.length ? `; faces of that feature: ${same.map((f) => `${f.ref} (${f.tags.join(", ") || f.type})`).join("; ")}` : "; find faces with find_faces"}`;
  }
  if (kind === "edge") {
    if (regen.bodies.some((b) => b.edges.some((e) => e.ref === ref))) return null;
    return `${show(ref)} does not exist; find edges with find_edges (for example by face)`;
  }
  return null;
}
