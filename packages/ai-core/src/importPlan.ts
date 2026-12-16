/**
 * Turns the analysis of an uploaded STEP, IGES or STL file into the document
 * change that imports it: Components with `import` features and, for an
 * assembly, an Assembly tab with every instance placed where the file puts
 * it. The web import dialog and the MCP `import_file` tool both use it, so
 * a person and an agent get the same structure.
 *
 * The result is one `batch` op: one history entry, one undo step.
 *
 * Body ids follow gc-features' `import` feature: `{feature}.p{k}` for product
 * `k` of the file (`.{s}` per solid when a part has several), which is what
 * assembly instances point at.
 */
import type { Feature, Op, Tab } from "./types";

/** The parts of `POST …/blobs/{hash}/analyze` the plan needs. */
export interface ImportAnalysisLike {
  file_name: string;
  products: {
    id: string;
    display_name: string;
    kind: "part" | "assembly" | string;
    solids: number;
    shells: number;
    faces: number;
  }[];
  instances: { path: string; parent: string | null; product: string; name: string }[];
  leaves: { path: string; product: string; transform: number[] }[];
}

export type ImportMode = "assembly" | "parts" | "part";

export interface ImportPlanOptions {
  analysis: ImportAnalysisLike;
  hash: string;
  /** Shown on the feature and used for names; defaults to the analysis'. */
  fileName?: string;
  mode: ImportMode;
  /** Assembly mode: a Component per distinct part (default), or one holding every part. */
  studios?: "per_part" | "single";
  /** Mode `part`: the product id to import. */
  product?: string;
  heal?: boolean;
  colors?: boolean;
  /** Unit of coordinates in an STL file (STEP and IGES carry their own unit). */
  unit?: "auto" | "mm" | "cm" | "in" | "m";
  /**
   * Assembly mode: the file's Y axis points up (Fusion, SolidWorks and many
   * other exports), so the assembly is turned +90° about X to stand on Z.
   */
  yUp?: boolean;
  /** The document the assembly instances point into. */
  documentId: string;
  /** The document's tabs, in order: for names and order keys. */
  tabs: readonly Pick<Tab, "id" | "name" | "order" | "kind">[];
  /** Add the import feature to this Component instead of making one (modes `parts` and `part`). */
  intoStudio?: string;
  /** Insert the instances into this Assembly instead of making one (mode `assembly`). */
  intoAssembly?: string;
  newId: (prefix: string) => string;
  /** gc-core fractional order key strictly between two keys (null: open end). */
  between: (a: string | null, b: string | null) => string;
}

export interface ImportPlan {
  op: Op;
  /** Components made or changed, in order. */
  studios: string[];
  /** The Assembly tab made or changed (mode `assembly`). */
  assembly?: string;
  /** The tab to open afterwards. */
  open: string;
  /** Assembly instances placed. */
  instances: number;
  /** `{tab, part}` of every body the plan expects the import features to make. */
  bodies: { tab: string; part: string; name: string }[];
}

type M16 = number[];

const IDENTITY: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** +90° about X: the file's +Y becomes +Z. */
const Y_UP: M16 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];

function mul(a: M16, b: M16): M16 {
  const m = new Array<number>(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) m[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return m;
}

/** Inverse of a rigid transform: [Rᵀ | −Rᵀt]. */
export function rigidInverse(m: M16): M16 {
  const r = IDENTITY.slice();
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) r[i * 4 + j] = m[j * 4 + i];
  for (let i = 0; i < 3; i++) r[i * 4 + 3] = -(r[i * 4] * m[3] + r[i * 4 + 1] * m[7] + r[i * 4 + 2] * m[11]);
  return r;
}

/**
 * Gram–Schmidt on the rotation's columns with z = x × y, exactly as the
 * assembly solver reads a transform: an instance placed with this is already
 * a fixed point, so opening the assembly does not rewrite it (a second
 * history entry the user never made).
 */
export function orthonormalize(t: M16): M16 {
  const norm = (v: number[]) => Math.hypot(v[0], v[1], v[2]);
  const c0 = [t[0], t[4], t[8]];
  const c1 = [t[1], t[5], t[9]];
  const n0 = norm(c0);
  const x = n0 > 1e-12 ? c0.map((v) => v / n0) : [1, 0, 0];
  const d = x[0] * c1[0] + x[1] * c1[1] + x[2] * c1[2];
  let y = [c1[0] - x[0] * d, c1[1] - x[1] * d, c1[2] - x[2] * d];
  const n1 = norm(y);
  if (n1 > 1e-12) y = y.map((v) => v / n1);
  else y = Math.abs(x[0]) < 0.9 ? normalized(cross(x, [1, 0, 0])) : normalized(cross(x, [0, 1, 0]));
  const z = cross(x, y);
  return [x[0], y[0], z[0], t[3], x[1], y[1], z[1], t[7], x[2], y[2], z[2], t[11], 0, 0, 0, 1];
}

function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
function normalized(v: number[]): number[] {
  const n = Math.hypot(v[0], v[1], v[2]) || 1;
  return v.map((x) => x / n);
}

/** "SO101 Assembly.step" → "SO101 Assembly". */
export function fileStem(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.(step|stp|p21|iges|igs|stl)$/i, "") || "Import";
}

function unique(name: string, used: Set<string>): string {
  let n = name;
  for (let i = 2; used.has(n); i++) n = `${name} ${i}`;
  used.add(n);
  return n;
}

/** Parts with geometry that some placed instance uses, in file order. */
export function importableParts(a: ImportAnalysisLike): number[] {
  const used = new Set(a.leaves.map((l) => l.product));
  return a.products
    .map((p, k) => [p, k] as const)
    .filter(([p]) => p.kind === "part" && p.solids + p.shells + p.faces > 0 && used.has(p.id))
    .map(([, k]) => k);
}

/** Body ids an import feature `fid` makes for product `k` (solids only: assemblies place solids). */
function bodyIds(fid: string, k: number, solids: number): string[] {
  if (solids <= 0) return [];
  if (solids === 1) return [`${fid}.p${k}`];
  return Array.from({ length: solids }, (_, s) => `${fid}.p${k}.${s}`);
}

export function planImport(o: ImportPlanOptions): ImportPlan {
  const a = o.analysis;
  const file = o.fileName ?? a.file_name;
  const stem = fileStem(file);
  const ops: Op[] = [];
  const tabNames = new Set(o.tabs.map((t) => t.name));
  let lastOrder = o.tabs.at(-1)?.order ?? null;
  const index = new Map(a.products.map((p, k) => [p.id, k]));
  const bodies: ImportPlan["bodies"] = [];

  const feature = (name: string, order: string, product: string, placement: "instances" | "parts"): Feature => ({
    id: o.newId("f"),
    name,
    order,
    kind: "import",
    suppressed: false,
    params: {
      blob: { t: "text", v: o.hash },
      file_name: { t: "text", v: file },
      format: { t: "choice", v: "auto" },
      ...(o.unit && o.unit !== "auto" ? { unit: { t: "choice", v: o.unit } } : {}),
      product: { t: "text", v: product },
      placement: { t: "choice", v: placement },
      heal: { t: "bool", v: o.heal ?? true },
      colors: { t: "bool", v: o.colors ?? true },
    },
  });
  const newStudio = (name: string): string => {
    const id = o.newId("ps");
    const order = o.between(lastOrder, null);
    lastOrder = order;
    ops.push({ op: "create_tab", tab: { id, name: unique(name, tabNames), order, kind: { type: "part_studio", variables: {}, features: {} } } });
    return id;
  };
  /** Adds the feature to a new or existing studio; returns its id. */
  const addFeature = (tab: string, name: string, product: string, placement: "instances" | "parts", afterOrder: string | null): string => {
    const f = feature(name, o.between(afterOrder, null), product, placement);
    ops.push({ op: "add_feature", tab, feature: f });
    return f.id;
  };
  const lastFeatureOrder = (tab: string): string | null => {
    const t = o.tabs.find((x) => x.id === tab);
    if (!t || t.kind.type !== "part_studio") return null;
    const orders = Object.values((t.kind as { features: Record<string, Feature> }).features).map((f) => f.order).sort();
    return orders.at(-1) ?? null;
  };

  if (o.mode === "part" || o.mode === "parts") {
    const product = o.mode === "part" ? (o.product ?? "") : "";
    const k = product ? index.get(product) : undefined;
    if (o.mode === "part" && k === undefined) throw new Error(`the file has no product ${product}`);
    const name = k !== undefined ? a.products[k].display_name : stem;
    const tab = o.intoStudio ?? newStudio(name);
    const fid = addFeature(tab, `Import ${name}`, product, "parts", o.intoStudio ? lastFeatureOrder(tab) : null);
    const parts = k !== undefined ? [k] : importableParts(a);
    for (const p of parts) for (const part of bodyIds(fid, p, Math.max(1, a.products[p].solids))) bodies.push({ tab, part, name: a.products[p].display_name });
    return { op: { op: "batch", ops }, studios: [tab], open: tab, instances: 0, bodies };
  }

  // ---- assembly
  const parts = importableParts(a);
  const studioOf = new Map<number, { tab: string; fid: string }>();
  if ((o.studios ?? "per_part") === "single") {
    const tab = newStudio(`${stem} parts`);
    const fid = addFeature(tab, `Import ${stem}`, "", "parts", null);
    for (const k of parts) studioOf.set(k, { tab, fid });
  } else {
    for (const k of parts) {
      const name = a.products[k].display_name;
      const tab = newStudio(name);
      const fid = addFeature(tab, `Import ${name}`, a.products[k].id, "parts", null);
      studioOf.set(k, { tab, fid });
    }
  }
  const single = (o.studios ?? "per_part") === "single";
  // Where each part sits in its studio: its own origin per part, or its first placement in one studio.
  const firstPlacement = new Map<string, M16>();
  for (const l of a.leaves) if (!firstPlacement.has(l.product)) firstPlacement.set(l.product, l.transform);

  // Sub-assemblies become folders: every assembly placement below the root (all of them when the file has several roots).
  const roots = a.instances.filter((i) => i.parent == null);
  const productOf = new Map(a.instances.map((i) => [i.path, i.product]));
  const folders: Record<string, { id: string; name: string; parent?: string }> = {};
  const folderOfPath = new Map<string, string>();
  const folderNames = new Set<string>();
  const folderFor = (path: string | null): string | undefined => {
    if (path == null) return undefined;
    const cached = folderOfPath.get(path);
    if (cached) return cached;
    const inst = a.instances.find((i) => i.path === path);
    if (!inst) return undefined;
    if (inst.parent == null && roots.length === 1) return undefined;
    const k = index.get(inst.product);
    const name = unique(k !== undefined ? a.products[k].display_name : "Group", folderNames);
    const id = o.newId("g");
    const parent = folderFor(inst.parent);
    folders[id] = parent ? { id, name, parent } : { id, name };
    folderOfPath.set(path, id);
    return id;
  };

  const assemblyTab = o.intoAssembly ?? o.newId("assembly");
  const existing = o.intoAssembly ? o.tabs.find((t) => t.id === o.intoAssembly) : undefined;
  const existingInstances = existing && existing.kind.type === "assembly" ? Object.values((existing.kind as { collections: Record<string, Record<string, unknown>> }).collections.instances ?? {}) : [];
  const instanceNames = new Set(existingInstances.map((i) => (i as { name?: string }).name ?? ""));
  const instances: Record<string, unknown> = {};
  let first = existingInstances.length === 0;
  for (const leaf of a.leaves) {
    const k = index.get(leaf.product);
    if (k === undefined) continue;
    const at = studioOf.get(k);
    if (!at) continue;
    const base = single ? mul(leaf.transform, rigidInverse(firstPlacement.get(leaf.product) ?? IDENTITY)) : leaf.transform;
    const transform = orthonormalize(o.yUp ? mul(Y_UP, base) : base);
    const parentPath = leaf.path.includes("/") ? leaf.path.slice(0, leaf.path.lastIndexOf("/")) : null;
    const folder = parentPath && productOf.has(parentPath) ? folderFor(parentPath) : undefined;
    for (const part of bodyIds(at.fid, k, a.products[k].solids)) {
      const id = o.newId("i");
      let name = a.products[k].display_name;
      for (let n = 2; instanceNames.has(name); n++) name = `${a.products[k].display_name} (${n})`;
      instanceNames.add(name);
      instances[id] = {
        id,
        name,
        kind: "part",
        source: { document: o.documentId, tab: at.tab, part },
        transform,
        fixed: first,
        suppressed: false,
        hidden: false,
        ...(folder ? { folder } : {}),
      };
      first = false;
    }
  }
  for (const k of parts) {
    const at = studioOf.get(k);
    if (at) for (const part of bodyIds(at.fid, k, Math.max(1, a.products[k].solids))) bodies.push({ tab: at.tab, part, name: a.products[k].display_name });
  }
  if (o.intoAssembly) {
    for (const [id, v] of Object.entries(instances)) ops.push({ op: "set_entry", tab: assemblyTab, collection: "instances", id, value: v });
    for (const [id, v] of Object.entries(folders)) ops.push({ op: "set_entry", tab: assemblyTab, collection: "folders", id, value: v });
  } else {
    const order = o.between(lastOrder, null);
    lastOrder = order;
    const collections: Record<string, Record<string, unknown>> = { instances };
    if (Object.keys(folders).length) collections.folders = folders;
    ops.push({ op: "create_tab", tab: { id: assemblyTab, name: unique(stem, tabNames), order, kind: { type: "assembly", collections } } });
  }
  const studios = [...new Set([...studioOf.values()].map((s) => s.tab))];
  return { op: { op: "batch", ops }, studios, assembly: assemblyTab, open: assemblyTab, instances: Object.keys(instances).length, bodies };
}

/** One line about an analysis: "12 parts, 31 instances, millimetres, 175 × 320 × 345 mm". */
export function describeAnalysis(a: {
  summary: { parts: number; instances: number; bbox: [number[], number[]] | null };
  unit: string;
}): string {
  const s = a.summary;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const size = s.bbox ? s.bbox[1].map((v, i) => Math.round((v - s.bbox![0][i]) * 10) / 10).join(" × ") + " mm" : "no size";
  return `${plural(s.parts, "part", "parts")}, ${plural(s.instances, "instance", "instances")}, ${a.unit || "unknown unit"}, ${size}`;
}
