/** Regeneration contract between the Component UI and a geometry provider. */
import type { Document, Op } from "../doc/types";
import type { ViewBody } from "../viewport/types";
import type { Frame } from "./sketch/sketchModel";
import type { SheetView } from "@graphicad/ai-core";
import type { MemberView } from "@graphicad/ai-core/src/weld";

export interface FaceInfo {
  ref: string;
  start: number;
  count: number;
  type: string;
  area?: number;
  origin?: [number, number, number];
  normal?: [number, number, number];
  axis?: { origin: [number, number, number]; dir: [number, number, number] } | null;
  radius?: number | null;
}

export interface RegenBody extends ViewBody {
  kind: "solid" | "sheet" | "surface";
  faceInfo: FaceInfo[];
  /** The kernel's own name ("Part 1") when `name` is one the user gave (partNames.ts). */
  kernelName?: string;
  /** `inertia`: row-major ∫(|r|²E − r rᵀ) dV about `com` at unit density, mm⁵ (solids only; massprops/rigid.ts). */
  mass?: { volume: number; area: number; com: [number, number, number]; inertia?: number[] };
  /** R7-B: sheet-metal rules, flat pattern, bend table and checks. */
  sheet?: SheetView | null;
  /** R8-B: a part with modeled threads also carries its pre-thread mesh (the assembly's far LOD). */
  lod?: { positions: Float32Array; normals: Float32Array; indices: Uint32Array; triangles: number };
  /**
   * Frames of this body's planar faces, as the result's `planes` had them when the body came in full. A body
   * the server calls unchanged comes without them (perf contract), so they are put back from here (regenCache.ts).
   */
  facePlanes?: Record<string, Frame>;
}

export interface FeatureStatus {
  status: "ok" | "warning" | "error";
  message?: string;
  /** How long it took to rebuild, ms (server regenerations; absent when suppressed). */
  ms?: number;
  /** Feature-specific data, e.g. a script's declared parameters. */
  data?: {
    params?: { key: string; label?: string; type: string; default?: unknown; options?: string[]; help?: string }[];
    /** Patterns: instances made (the original included), those skipped, and the resolved directions (fieldLayout.ts). */
    instances?: number;
    skipped?: string[];
    guide?: unknown;
  };
}

export interface SketchProjection {
  points: Record<string, [number, number]>;
  radii?: Record<string, number>;
  missing?: string[];
}

/** One Hole feature location: where it was drilled from, which way, and its standard size and type. */
export interface HoleReport {
  feature: string;
  point: [number, number, number];
  axis: [number, number, number];
  standard: string;
  size: string;
  kind: string;
  callout: string;
  spec?: { diameter?: number; depth?: number | null; through?: boolean; cbore?: { diameter: number; depth: number } | null; csink?: { diameter: number } | null };
}

/**
 * A regenerate response's `timings` (`RegenerateTimings` in @graphicad/protocol,
 * which this app does not depend on). Servers before the rebuild-performance
 * work send `total_ms` only, and then it is the regeneration alone.
 */
export interface RegenerateTimings {
  /** The whole server time for the request: regen, output and serialisation. */
  total_ms: number;
  regen_ms?: number;
  output_ms?: number;
  features_rebuilt?: number;
  features_reused?: number;
  bodies_sent?: number;
  bodies_unchanged?: number;
  cache?: "hit" | "partial" | "miss" | "off" | "disk";
  /** Loading the document (and applying `preview`). */
  load_ms?: number;
  /** Loading the other documents Derived features read. */
  sources_ms?: number;
  /** Reading imported files the parse cache did not hold. */
  blobs_ms?: number;
  /** Waiting for a geometry worker: a free job slot, then the worker's queue. */
  queued_ms?: number;
  /** Joined an identical request already running; `queued_ms` is the wait for its result. */
  joined?: boolean;
  /** Geometry jobs the server runs at once (`GC_GEOMETRY_JOBS`). */
  workers?: number;
}

/** A face's edges as a sketch's points and entities (`~` ids), for `local.sketchRegions`. */
export interface SketchBounds {
  points: { id: string; x: number; y: number }[];
  entities: { type: string; id: string; [k: string]: unknown }[];
  constraints?: unknown[];
}

export interface RegenResult {
  bodies: RegenBody[];
  features: Record<string, FeatureStatus>;
  /** Frames for faces/planes that sketches can sit on. */
  planes: Record<string, Frame>;
  /** The frame each sketch was solved in, at its place in history (server only; R5, F4). */
  sketchFrames?: Record<string, Frame>;
  /**
   * Projected geometry as the kernel resolved it (server only; R5, F5): per
   * sketch, plane coordinates of the points linked to model edges and
   * vertices, radii of linked circles, and the links whose source is gone.
   */
  projections?: Record<string, SketchProjection>;
  /**
   * The edges of the face each sketch on a face lies on, in its plane coordinates (server only):
   * they bound the sketch's regions as on the server, so a line across the face splits it.
   * Sketches saved before `region_rule` 2 have none.
   */
  sketchBounds?: Record<string, SketchBounds>;
  /** The server's times and counts (servers before the rebuild-performance work send `total_ms` only). */
  timings?: RegenerateTimings;
  /** What this client measured for the request (server regenerations only; regenTiming.ts). */
  client?: ClientTiming;
  /** Every location of every Hole feature, in part space (the server reports them; smart fastener insertion reads them). */
  holes?: HoleReport[];
  /** R8-A: cosmetic threads (Thread features and tapped holes) with their drawing notes. */
  threads?: { feature: string; body: string; face: string; designation: string; class: string; internal: boolean; length: number; note?: string }[];
  /** Curves of curve features (3D sketch, helix, composite curve), as polylines: `curve:<feature>:<entity>` (R6). */
  curves?: CurveInfo[];
  /** Frame members by body id: what the cut list says (R6). */
  members?: Record<string, FrameMember>;
  /** Resolved points of 3D sketches: feature → point id → world mm (R6). */
  points3?: Record<string, Record<string, [number, number, number]>>;
  /** Face names merged into another face after a multi-region extrude: old → current (R6, F15). */
  aliases?: Record<string, string>;
  /** R8-B: every thread with its representation in effect and what a modeled one cost (ai-core ThreadModelView). */
  thread_models?: import("@graphicad/ai-core").ThreadModelView[];
  /** True when no exact kernel is reachable. */
  offline?: boolean;
  message?: string;
}

/** One curve of a curve feature (R6). */
export interface CurveInfo {
  ref: string;
  feature: string;
  points: Float32Array;
}

/**
 * A frame member's cut-list entry (R6; gc-features `Member`): members, and
 * since R7-C end caps and gussets with their kind, designation, segment and
 * ends. One type with the agents' tools (ai-core weld.ts).
 */
export type FrameMember = MemberView;

/** Contract C9 (producer S2). */
export interface RegenOptions {
  /**
   * Ops applied on top of the document for this regeneration only: a feature
   * dialog's draft. The server applies them to a copy and never persists or
   * broadcasts them; an op that does not apply fails the request.
   */
  preview?: Op[];
  /** Aborting rejects with the fetch `AbortError`; callers drop the stale result. */
  signal?: AbortSignal;
  /**
   * Which last result of this tab and configuration this request replaces
   * (serverRegen's body cache): the committed model, a dialog's preview, or the
   * model a selection field picks from. Default "preview" with `preview` ops,
   * else "model". Lanes never evict each other's bodies.
   */
  lane?: RegenLane;
  /**
   * Display mesh quality (server only; default "standard", what the editor
   * draws). "draft" is for results whose mesh nobody looks at closely: masses
   * and names (BOM, cut lists, drawing part lists) and translucent in-context
   * ghosts. It ships about a quarter of the triangles; when the server already
   * made a finer body (the editor's), it answers with that one instead, by
   * reference if this page holds it.
   */
  meshQuality?: MeshQuality;
}

export type RegenLane = "model" | "preview" | "pick";
export type MeshQuality = "draft" | "standard" | "fine";

/**
 * Client-side times of one server regeneration, `performance.now()` based.
 * The viewport adds when it drew the result (regenTiming.ts).
 */
export interface ClientTiming {
  /** When the first request was sent. */
  start: number;
  /** Request sent to response body received, every attempt; includes the server's time. */
  fetchMs: number;
  /** JSON and base64 to typed arrays. */
  decodeMs: number;
  decodedIn: "worker" | "main";
  /** Unchanged bodies matched to the ones already held. */
  mergeMs: number;
  /** When the result was handed back. */
  end: number;
  /** Compressed bytes are not visible to fetch; this is the decoded body size. */
  bytes: number;
  /** A body the server called unchanged was not held here, so it was fetched again in full. */
  refetched?: boolean;
}

export interface RegenBatchItem {
  key: string;
  tab: string;
  configuration?: string | null;
  meshQuality?: MeshQuality;
}

export interface RegenProvider {
  /**
   * Providers without `previews` ignore `opts.preview`; callers preview with
   * them by passing a draft copy of the document as `doc` instead.
   */
  regen(doc: Document, tab: string, rollbackTo?: string | null, configuration?: string | null, opts?: RegenOptions): Promise<RegenResult>;
  /** Regenerate many tabs of one document concurrently over one server stream, calling `onItem`/`onError` as each finishes. */
  regenBatch?(
    doc: Document,
    items: readonly RegenBatchItem[],
    onItem: (key: string, result: RegenResult) => void,
    onError: (key: string, err: unknown) => void,
    signal?: AbortSignal,
  ): Promise<void>;
  /** True when the provider applies `opts.preview` itself (the server regenerates its own copy of the document). */
  previews?: boolean;
  /** R7-B: the flat pattern of a sheet-metal part as the server writes it (staged `preview` ops on top). */
  flatFile?(tab: string, format: "dxf" | "svg", bodyId?: string, preview?: Op[]): Promise<string>;
  /** Downloads the tab's parts as a file; absent when nothing can export them (local mode). */
  exportFile?(tab: string, format: ExportFormat, fileName?: string): Promise<void>;
  /** No exact kernel behind it (local mode): sketches only, so tools that build solids say they need a server. */
  noKernel?: boolean;
  /** R7-F: analysis (draft, curvature, thickness, deviation, continuity) from the server's kernel. */
  analyze?(req: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
  /** R7-F: PMI evaluate / propose / export (STEP AP242) from the server's kernel. */
  pmi?(req: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
  /** Structural analysis (POST …/fea): run, check, orientation, materials. */
  fea?(req: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
  /** Generative design studies run on this server document (api/gen.rs). */
  server?: { docId: string; branch: string };
  /** R7-I: manufacturability checks (`POST …/dfm`) from the server's kernel. */
  dfm?(req: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>;
  /** Hidden-line drawing of a drawing sheet at the branch head (`POST …/drawing-views`): the Assistant's drawing tools. */
  drawingViews?(drawing: unknown, sheet: string | null, sources: unknown[], signal?: AbortSignal): Promise<Record<string, unknown>>;
  /** R7-I: the same check streamed (NDJSON): `start`, one `check` row per check as it finishes, then `done` with the report, or `error`. */
  dfmStream?(req: Record<string, unknown>, onEvent: (e: Record<string, unknown>) => void, signal?: AbortSignal): Promise<void>;
}

/** Formats a Component exports through the server (C6 labels: "STEP (AP214)", "STL", "DXF (flat pattern)"). */
export type ExportFormat = "step" | "stl" | "glb" | "dxf";

/** Why a local document builds no solids; the status bar shows "Sketch only: no kernel" with this in its tooltip. */
export const OFFLINE_MESSAGE = "Sketches work here. Solids, holes and fillets need a Thrivima server: open the document on a server to build them.";

/** What disabled kernel tools say in local mode (plan §5.5). */
export const NEEDS_SERVER = "Requires a Thrivima server";

export const offlineProvider: RegenProvider = {
  noKernel: true,
  async regen() {
    return { bodies: [], features: {}, planes: {}, offline: true, message: OFFLINE_MESSAGE };
  },
};
