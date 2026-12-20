/**
 * The JSON shapes ai-core reads and writes. They mirror gc-core's document
 * model, the feature catalogue and gc-sketch structurally, so the browser and
 * the MCP server can pass their own objects in unchanged. ai-core has no
 * dependencies: the solver, the expression evaluator and the kernel arrive
 * through the engine host.
 */

export type ParamValue =
  | { t: "expr"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "text"; v: string }
  | { t: "choice"; v: string }
  | { t: "refs"; v: string[] }
  | { t: "json"; v: unknown };

export interface Feature {
  id: string;
  name: string;
  order: string;
  kind: string;
  params: Record<string, ParamValue>;
  suppressed: boolean;
}

export interface PartStudio {
  variables: Record<string, string>;
  features: Record<string, Feature>;
  configurations?: Record<string, Record<string, string>>;
  collections?: Record<string, Record<string, unknown>>;
}

export type TabKind =
  | ({ type: "part_studio" } & PartStudio)
  | { type: "scad"; source: string }
  | { type: "assembly" | "drawing" | "bom" | "cam" | "sim" | "canvas"; collections: Record<string, Record<string, unknown>> };

export interface Tab {
  id: string;
  name: string;
  order: string;
  kind: TabKind;
}

export interface Document {
  id: string;
  name: string;
  units?: string;
  /** Document-level variables every Component can use (local variables shadow them); absent on older documents. */
  variables?: Record<string, string>;
  tabs: Record<string, Tab>;
}

export type Op =
  | { op: "create_tab"; tab: Tab }
  | { op: "delete_tab"; tab: string }
  | { op: "rename_tab"; tab: string; name: string }
  | { op: "move_tab"; tab: string; order: string }
  | { op: "add_feature"; tab: string; feature: Feature }
  | { op: "delete_feature"; tab: string; feature: string }
  | { op: "move_feature"; tab: string; feature: string; order: string }
  | { op: "rename_feature"; tab: string; feature: string; name: string }
  | { op: "set_suppressed"; tab: string; feature: string; suppressed: boolean }
  | { op: "set_param"; tab: string; feature: string; key: string; value: ParamValue | null }
  | { op: "set_variable"; tab: string; name: string; expr: string | null }
  | { op: "set_scad_source"; tab: string; source: string }
  | { op: "set_config_value"; tab: string; configuration: string; name: string; expr: string | null }
  | { op: "set_entry"; tab: string; collection: string; id: string; value: unknown | null }
  | { op: "set_doc_variable"; name: string; expr: string | null }
  | { op: "batch"; ops: Op[] };

// ------------------------------------------------------------------ catalogue

export type Select =
  | "faces" | "planar_faces" | "edges" | "vertices" | "bodies" | "features"
  | "sketch_regions" | "sketch_points" | "axis" | "plane" | "path" | "connector"
  // R7-A: surface bodies (body:<id>, every face) or single faces.
  | "surfaces";

export type ParamKind =
  | { type: "length" | "angle" | "count" | "scalar" | "bool" | "text" | "data" }
  | { type: "choice"; options: [string, string][] }
  | { type: "refs"; select: Select; min: number; max: number | null };

export interface ParamSpec {
  key: string;
  label: string;
  kind: ParamKind;
  default: ParamValue;
  help?: string;
  visible_when?: [string, string[]];
}

export interface FeatureDef {
  kind: string;
  label: string;
  category: string;
  summary: string;
  params: ParamSpec[];
  shortcut?: string;
}

// ------------------------------------------------------------------ sketches

export interface SPoint {
  id: string;
  x: number;
  y: number;
  fixed?: boolean;
}

export type SEntity =
  | { type: "line"; id: string; p1: string; p2: string }
  | { type: "circle"; id: string; center: string; r: number }
  | { type: "arc"; id: string; center: string; start: string; end: string }
  | { type: "ellipse"; id: string; center: string; major: string; ratio: number; minor?: string }
  | { type: "elliptical_arc"; id: string; center: string; major: string; ratio: number; start: string; end: string }
  | { type: "spline"; id: string; points: string[]; degree?: number; interpolate?: boolean };

/**
 * gc-sketch constraints. Dimensions may carry `expr` (re-evaluated against the
 * variables by the app and gc-features) and `name` (ai-core's handle for
 * `edit_sketch`); the solver ignores both.
 */
export type SConstraint = (
  | { type: "coincident"; a: string; b: string }
  | { type: "fix"; p: string; x: number; y: number }
  | { type: "horizontal"; line: string }
  | { type: "vertical"; line: string }
  | { type: "parallel"; a: string; b: string }
  | { type: "perpendicular"; a: string; b: string }
  | { type: "angle"; a: string; b: string; deg: number }
  | { type: "distance"; a: string; b: string; d: number }
  | { type: "h_distance"; a: string; b: string; d: number }
  | { type: "v_distance"; a: string; b: string; d: number }
  | { type: "length"; line: string; d: number }
  | { type: "equal"; a: string; b: string }
  | { type: "radius"; circle: string; r: number }
  | { type: "diameter"; circle: string; d: number }
  | { type: "point_on_line"; p: string; line: string }
  | { type: "point_on_circle"; p: string; circle: string }
  | { type: "midpoint"; p: string; line: string }
  | { type: "symmetric"; a: string; b: string; line: string }
  | { type: "concentric"; a: string; b: string }
  | { type: "tangent"; a: string; b: string }
  | { type: "curvature"; a: string; b: string; g3?: boolean }
  | { type: "point_line_distance"; p: string; line: string; d: number }
  | { type: "line_distance"; a: string; b: string; d: number }
  | { type: "equal_angle"; a: string; b: string; c: string; d: string }
  | { type: "major_radius"; ellipse: string; r: number }
  | { type: "minor_radius"; ellipse: string; r: number }
  | { type: "point_on_curve"; p: string; curve: string }
) & { expr?: string; name?: string };

export interface Sketch {
  points: SPoint[];
  entities: SEntity[];
  constraints: SConstraint[];
}

export interface SolveResult {
  status: "under_constrained" | "fully_constrained" | "redundant" | "conflicting";
  dof: number;
  sketch: Sketch;
  max_residual: number;
  unsatisfied: number[];
  constrained_points: string[];
}

export type Seg =
  | { type: "line"; a: [number, number]; b: [number, number]; entity: string }
  | { type: "arc"; a: [number, number]; b: [number, number]; center: [number, number]; r: number; ccw: boolean; entity: string }
  | { type: "ellipse"; a: [number, number]; b: [number, number]; center: [number, number]; major: [number, number]; ratio: number; ccw: boolean; entity: string }
  | { type: "spline"; a: [number, number]; b: [number, number]; degree: number; poles: [number, number][]; knots: number[]; u0: number; u1: number; entity: string };

export interface Region {
  id: string;
  outer: { segs: Seg[] };
  holes: { segs: Seg[] }[];
  area: number;
  inside: [number, number];
}

// ------------------------------------------------------------------ rebuild

export type Vec3 = [number, number, number];

export interface FaceInfo {
  ref: string;
  type: string;
  area?: number;
  origin?: Vec3;
  normal?: Vec3;
  axis?: { origin: Vec3; dir: Vec3 } | null;
  radius?: number | null;
  // R7-D: feature recognition (gc-features regen/recognize.rs); faceQuery.ts reads them.
  /** "hole", "fillet", "chamfer" or "boss". */
  class?: string;
  /** The recognised feature this face belongs to, unique within its body ("hole3"). */
  group?: string;
  /** The face's part in it: "bore", "bottom", "tip", "counterbore", "countersink", "floor", "side", "top", "face". */
  role?: string;
  /** The recognised feature's measures (mm, degrees). */
  rec?: RecognizedParams;
  /** Angle a round face turns about its axis. */
  sweep_deg?: number;
  /** The material is on the axis side (holes, concave fillets). */
  concave?: boolean;
}

/** R7-D: what recognition measured for one hole, fillet, chamfer or boss. */
export interface RecognizedParams {
  kind: string;
  id: string;
  diameter?: number;
  radius?: number;
  depth?: number;
  through?: boolean;
  height?: number;
  convex?: boolean;
  capped?: boolean;
  width?: number;
  distance?: number;
  angle_deg?: number;
  axis?: { origin: Vec3; dir: Vec3 };
  counterbore?: { diameter: number; depth: number };
  countersink?: { diameter: number; angle_deg?: number | null };
}

export interface EdgeInfo {
  ref: string;
  /** Polyline, xyz triples. */
  points?: ArrayLike<number>;
  /** R7-A: an open edge of a surface (one face only, not a seam). */
  free?: boolean;
}

/** One rebuilt body, as both hosts can describe it. */
export interface BodyView {
  id: string;
  name?: string;
  kind?: string;
  /** Its colour, sRGB 0..1: the one the user gave the part (Parts list), else the rebuild's. People name parts by it. */
  color?: readonly [number, number, number];
  faces: FaceInfo[];
  edges: EdgeInfo[];
  bbox?: { min: Vec3; max: Vec3 };
  volume?: number;
  area?: number;
  com?: Vec3;
  /** R7-B: sheet-metal rules, flat pattern, bend table and checks (sheetMetal.ts SheetView). */
  sheet?: import("./sheetMetal").SheetView | null;
  /** Triangle mesh in part coordinates, when the host has it (interference checks); normals per vertex when known. */
  mesh?: { positions: ArrayLike<number>; indices: ArrayLike<number>; normals?: ArrayLike<number> };
  /** What the display mesh is: quality, deflections, triangle shape (the server's `mesh_stats`). */
  meshStats?: MeshStats;
}

/** Display mesh quality: draft (coarse, unrefined), standard (the app's), fine (close-ups). */
export type MeshQuality = "draft" | "standard" | "fine";
/** Triangle shape of a display mesh: an aspect above 10 (longest edge over its altitude, equilateral = 1) is a sliver. */
export interface MeshShape { triangles: number; sliver_pct: number; p95_aspect: number }
/** A display mesh's quality, deflections, and triangle shape over all faces and over the curved ones. */
export interface MeshStats { quality: MeshQuality; linear_mm: number; angular_rad: number; all: MeshShape; curved: MeshShape }

export interface FeatureStatus {
  status: "ok" | "warning" | "error";
  message?: string;
  /** Feature output the rebuild reports (R7-A surfaces: free edges, trim pieces, patch deviation; R7-C: a weld bead's weld table). */
  data?: Record<string, unknown>;
}

/** A sketch plane: origin and axes in world millimetres. */
export interface Frame {
  origin: Vec3;
  x: Vec3;
  y: Vec3;
  n: Vec3;
}

/** A rebuild of the working document. */
export interface RegenView {
  bodies: BodyView[];
  features: Record<string, FeatureStatus>;
  /** Frames of faces and planes sketches can sit on, by ref. */
  planes?: Record<string, Frame>;
  /** Every location of every Hole feature, in part space (smart fasteners read them; library/fasteners.ts HoleReport). */
  holes?: { feature: string; point: Vec3; axis: Vec3; size: string; kind: string; standard?: string; callout?: string; spec?: Record<string, unknown>; callout_lines?: string[]; body?: string; thread?: string; drill?: number }[];
  /** R8-A: cosmetic threads (Thread features and tapped holes) with their drawing notes. */
  threads?: { feature: string; body: string; face: string; designation: string; class: string; internal: boolean; length: number; note?: string }[];
  /** Frame members, end caps and gussets by part id (R7-C weld.ts `MemberView`). */
  members?: Record<string, import("./weld").MemberView>;
  /** R8-B: every thread with its representation in effect and, when modeled, what the kernel built (the regeneration's `thread_models`). */
  thread_models?: import("./threadTools").ThreadModelView[];
}

export interface EvalResult {
  value?: number;
  /** "length", "angle" or "scalar". */
  dim?: string;
  error?: string;
}

export const orderedFeatures = (ps: PartStudio): Feature[] =>
  Object.values(ps.features).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
