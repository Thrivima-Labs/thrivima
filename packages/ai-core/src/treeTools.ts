/**
 * Token-efficient feature-tree context, dependency DAG analysis, bulk variable
 * editing, RMS folder organisation, and deterministic human-adaptability linting.
 *
 * Shared by both the in-app AI Assistant and the MCP server through `engine.ts`.
 */
import { createFolderOp, featureFolders, fileFeaturesOp, folderOf, type FeatureFolder } from "./featureFolders";
import { checkExpr, exprText, normalizeExpr } from "./expr";
import { solveReport } from "./sketch";
import { orderedFeatures, type Feature, type Op, type PartStudio, type Sketch, type SolveResult } from "./types";
import type { JsonSchema } from "./schema";
import type { ChangeInfo, EngineHost, ToolDef, ToolResult } from "./engine";
import { documentDependencies } from "./relationTools";

const MATH_AND_UNITS = new Set([
  "mm", "cm", "m", "in", "ft", "deg", "rad", "pi", "e", "tau",
  "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sqrt", "abs", "min", "max", "floor", "ceil", "round", "pow", "ln", "log",
  "true", "false",
]);

const DRESS_UP_KINDS = new Set(["fillet", "chamfer", "draft", "thread"]);
const CORE_SOLID_KINDS = new Set(["extrude", "revolve", "sweep", "loft", "hole", "shell", "rib", "sheet_metal", "flange", "boolean", "pattern", "linear_pattern", "circular_pattern", "mirror"]);
const GENERIC_NAME_RE = /^(Sketch|Extrude|Revolve|Fillet|Chamfer|Hole|Shell|Cut|Boss|Feature|Plane|Rib|Sweep|Loft|Pattern|Mirror)\s+\d+$/i;
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function sketchFromFeature(f: Feature): { sketch: Sketch; construction: string[] } {
  const g = f.params?.geometry;
  const sketch: Sketch = g?.t === "json" && g.v && typeof g.v === "object"
    ? (g.v as Sketch)
    : { points: [], entities: [], constraints: [] };
  const c = f.params?.construction;
  const construction = c?.t === "json" && Array.isArray(c.v) ? c.v.filter((x): x is string => typeof x === "string") : [];
  return { sketch, construction };
}

export interface DepLink {
  id: string;
  name: string;
  kind: string;
  via: string;
}

export interface FeatureDepNode {
  id: string;
  name: string;
  kind: string;
  orderIndex: number;
  suppressed: boolean;
  folder?: string;
  usesVariables: string[];
  parents: DepLink[];
  children: DepLink[];
  /** Planar face ref this sketch sits on, if any (not principal planes or datum planes). */
  onBrepFaceOf?: string;
}

export interface DependencyGraph {
  nodes: Map<string, FeatureDepNode>;
  order: string[];
  /** Variable name -> features and derived variables referencing it. */
  varConsumers: Map<string, { features: string[]; derivedVars: string[] }>;
  /** Variable name -> upstream variables it depends on. */
  varParents: Map<string, string[]>;
}

/** Extract identifier tokens from a CAD expression that match known variables. */
export function extractExprVars(expr: string, knownVars: ReadonlySet<string>): string[] {
  const out = new Set<string>();
  const clean = expr.replace(/#/g, "");
  for (const m of clean.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\b/g)) {
    const id = m[1];
    if (!MATH_AND_UNITS.has(id.toLowerCase()) && knownVars.has(id)) out.add(id);
  }
  return [...out];
}

/** Extract upstream feature id from a Thrivima persistent ref string. */
export function ownerFeatureOfRef(ref: string, featureIds: ReadonlySet<string>): string | null {
  const s = ref.trim();
  // region:<fid>:..., spoint:<fid>:..., sline:<fid>:..., feature:<fid>
  const colon = /^(?:region|spoint|sline|feature):([^:.]+)/.exec(s);
  if (colon && featureIds.has(colon[1])) return colon[1];
  // face:<fid>.<tag>, edge:<fid>.<tag>, vertex:<fid>.<tag>, body:<fid>
  const dot = /^(?:face|edge|vertex|body):([^.:]+)/.exec(s);
  if (dot && featureIds.has(dot[1])) return dot[1];
  if (featureIds.has(s)) return s;
  return null;
}

/** Build the full feature + variable dependency DAG for a Part Studio. */
export function buildDependencyGraph(ps: PartStudio, docVars: Record<string, string> = {}): DependencyGraph {
  const ordered = orderedFeatures(ps);
  const featureIds = new Set(ordered.map((f) => f.id));
  const byId = new Map(ordered.map((f) => [f.id, f] as const));
  const allVars: Record<string, string> = { ...docVars, ...(ps.variables ?? {}) };
  const knownVars = new Set(Object.keys(allVars));
  const fMap = folderOf(ps);
  const folders = featureFolders(ps);

  const varConsumers = new Map<string, { features: string[]; derivedVars: string[] }>();
  const varParents = new Map<string, string[]>();
  for (const v of knownVars) {
    varConsumers.set(v, { features: [], derivedVars: [] });
    varParents.set(v, []);
  }
  for (const [name, expr] of Object.entries(allVars)) {
    const deps = extractExprVars(String(expr), knownVars).filter((d) => d !== name);
    varParents.set(name, deps);
    for (const d of deps) varConsumers.get(d)?.derivedVars.push(name);
  }

  const nodes = new Map<string, FeatureDepNode>();
  for (const [orderIndex, f] of ordered.entries()) {
    const fid = fMap.get(f.id);
    nodes.set(f.id, {
      id: f.id,
      name: f.name,
      kind: f.kind,
      orderIndex,
      suppressed: !!f.suppressed,
      ...(fid && folders[fid] ? { folder: folders[fid].name } : {}),
      usesVariables: [],
      parents: [],
      children: [],
    });
  }

  const addParent = (childId: string, parentId: string, via: string) => {
    if (parentId === childId) return;
    const child = nodes.get(childId);
    const parent = nodes.get(parentId);
    if (!child || !parent) return;
    if (!child.parents.some((p) => p.id === parentId && p.via === via)) {
      child.parents.push({ id: parentId, name: parent.name, kind: parent.kind, via });
    }
    if (!parent.children.some((c) => c.id === childId && c.via === via)) {
      parent.children.push({ id: childId, name: child.name, kind: child.kind, via });
    }
  };

  const scanJsonForExprsAndRefs = (v: unknown, key: string, fId: string, usedVars: Set<string>) => {
    if (typeof v === "string") {
      const owner = ownerFeatureOfRef(v, featureIds);
      if (owner) addParent(fId, owner, `${key}=${v}`);
      return;
    }
    if (!v || typeof v !== "object") return;
    if (Array.isArray(v)) {
      for (const x of v) scanJsonForExprsAndRefs(x, key, fId, usedVars);
      return;
    }
    const obj = v as Record<string, unknown>;
    if (typeof obj.expr === "string") {
      for (const vn of extractExprVars(obj.expr, knownVars)) usedVars.add(vn);
    }
    for (const [k, val] of Object.entries(obj)) {
      if (k === "expr" && typeof val === "string") continue;
      if (typeof val === "string" && (val.includes(":") || featureIds.has(val))) {
        const owner = ownerFeatureOfRef(val, featureIds);
        if (owner) addParent(fId, owner, `${key}.${k}=${val}`);
      } else if (val && typeof val === "object") {
        scanJsonForExprsAndRefs(val, key, fId, usedVars);
      }
    }
  };

  for (const f of ordered) {
    const node = nodes.get(f.id)!;
    const usedVars = new Set<string>();
    for (const [k, pv] of Object.entries(f.params ?? {})) {
      if (pv.t === "expr") {
        for (const vn of extractExprVars(pv.v, knownVars)) usedVars.add(vn);
      } else if (pv.t === "refs") {
        for (const r of pv.v) {
          const owner = ownerFeatureOfRef(r, featureIds);
          if (owner) {
            addParent(f.id, owner, `${k}=${r}`);
            if (f.kind === "sketch" && k === "plane" && r.startsWith("face:") && byId.get(owner)?.kind !== "plane") {
              node.onBrepFaceOf = owner;
            }
          }
        }
      } else if (pv.t === "text") {
        const owner = ownerFeatureOfRef(pv.v, featureIds);
        if (owner) addParent(f.id, owner, `${k}=${pv.v}`);
      } else if (pv.t === "json") {
        if (k === "geometry" && f.kind === "sketch") {
          const sk = pv.v as Partial<Sketch>;
          for (const c of sk.constraints ?? []) {
            const expr = (c as { expr?: string }).expr;
            if (typeof expr === "string") for (const vn of extractExprVars(expr, knownVars)) usedVars.add(vn);
          }
        } else {
          scanJsonForExprsAndRefs(pv.v, k, f.id, usedVars);
        }
      }
    }
    node.usesVariables = [...usedVars].sort();
    for (const vn of node.usesVariables) {
      varConsumers.get(vn)?.features.push(f.id);
    }
  }

  return { nodes, order: ordered.map((f) => f.id), varConsumers, varParents };
}

/** Transitive downstream features affected when `startIds` change. */
export function transitiveDownstream(dag: DependencyGraph, startIds: readonly string[]): string[] {
  const seen = new Set<string>(startIds);
  const out: string[] = [];
  const queue = [...startIds];
  while (queue.length) {
    const cur = queue.shift()!;
    const node = dag.nodes.get(cur);
    if (!node) continue;
    for (const ch of node.children) {
      if (!seen.has(ch.id)) {
        seen.add(ch.id);
        out.push(ch.id);
        queue.push(ch.id);
      }
    }
  }
  return out;
}

/** How deep a feature sits in a face-on-face sketching chain (0 = anchored to principal/datum plane). */
export function faceChainDepth(dag: DependencyGraph, fid: string): number {
  let depth = 0;
  let cur: string | undefined = fid;
  const visited = new Set<string>();
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    const node = dag.nodes.get(cur);
    if (!node) break;
    if (node.onBrepFaceOf) {
      depth++;
      cur = node.onBrepFaceOf;
      continue;
    }
    // Follow extrude/revolve/hole back to its defining sketch to detect Sketch -> Extrude -> Sketch -> Extrude chains
    const sketchParent = node.parents.find((p) => p.kind === "sketch");
    if (sketchParent) {
      cur = sketchParent.id;
      continue;
    }
    break;
  }
  return depth;
}

/** Zoom-0 compact outline of a feature tree (stays ~200-500 tokens even for 200+ features). */
export function buildTreeOutline(
  ps: PartStudio,
  docVars: Record<string, string>,
  statusMap: Record<string, { status: string; message?: string }> = {},
  unit = "mm",
) {
  const ordered = orderedFeatures(ps);
  const dag = buildDependencyGraph(ps, docVars);
  const folders = featureFolders(ps);
  const fMap = folderOf(ps);

  const vars = [
    ...Object.entries(ps.variables ?? {}).map(([name, expr]) => ({
      name,
      expr,
      scope: "component" as const,
      used_by: dag.varConsumers.get(name)?.features.length ?? 0,
    })),
    ...Object.entries(docVars)
      .filter(([name]) => !(name in (ps.variables ?? {})))
      .map(([name, expr]) => ({
        name,
        expr,
        scope: "document" as const,
        used_by: dag.varConsumers.get(name)?.features.length ?? 0,
      })),
  ];

  const grouped = new Map<string, Feature[]>();
  const unfiled: Feature[] = [];
  for (const f of ordered) {
    const fid = fMap.get(f.id);
    if (fid && folders[fid]) {
      const arr = grouped.get(fid) ?? [];
      arr.push(f);
      grouped.set(fid, arr);
    } else {
      unfiled.push(f);
    }
  }

  const shortRow = (f: Feature) => {
    const st = statusMap[f.id];
    const flag = f.suppressed ? "~" : st?.status === "error" ? "!" : "";
    return `${flag}${f.id}:${f.name}(${f.kind})`;
  };

  const compactList = (fs: Feature[], cap: number) =>
    fs.length <= cap
      ? fs.map(shortRow)
      : [...fs.slice(0, Math.floor(cap / 2)).map(shortRow), `…+${fs.length - cap} more…`, ...fs.slice(-Math.ceil(cap / 2)).map(shortRow)];

  const folderRows = Object.entries(folders).map(([id, def]) => {
    const members = grouped.get(id) ?? [];
    const errs = members.filter((f) => statusMap[f.id]?.status === "error").map((f) => ({ id: f.id, name: f.name, error: statusMap[f.id]?.message }));
    return {
      id,
      name: def.name,
      count: members.length,
      suppressed: members.filter((f) => f.suppressed).length,
      ...(errs.length ? { errors: errs } : {}),
      features: compactList(members, ordered.length > 40 ? 6 : 16),
    };
  });

  const errors = ordered
    .filter((f) => statusMap[f.id]?.status === "error")
    .map((f) => ({ id: f.id, name: f.name, kind: f.kind, message: statusMap[f.id]?.message ?? "rebuild error" }));

  return {
    ok: true,
    view: "outline",
    units: unit,
    total_features: ordered.length,
    variables: vars,
    folders: folderRows,
    ...(unfiled.length ? { unfiled_count: unfiled.length, unfiled: compactList(unfiled, ordered.length > 40 ? 12 : 30) } : {}),
    errors,
    next: ordered.length > 30
      ? "Large tree: use list_features({folder, kind, search, offset, limit}) or get_dependencies({target}) to inspect only the relevant subgraph before editing."
      : "Use get_dependencies({target}) before editing base features, or get_feature({feature}) for full sketch/param details.",
  };
}

export interface LintFinding {
  severity: "error" | "warning" | "info";
  rule: string;
  feature?: string;
  message: string;
  fix: string;
}

/** Deterministic Resilient Modeling Strategy (RMS) & human-adaptability linter. */
export function lintFeatureTree(
  ps: PartStudio,
  docVars: Record<string, string> = {},
  solveFn?: (sk: Sketch) => SolveResult,
  statusMap: Record<string, { status: string; message?: string }> = {},
) {
  const ordered = orderedFeatures(ps);
  const dag = buildDependencyGraph(ps, docVars);
  const folders = featureFolders(ps);
  const findings: LintFinding[] = [];
  let penalty = 0;

  const push = (f: LintFinding, pts: number) => {
    findings.push(f);
    penalty += pts;
  };

  let underDefinedSketches = 0;
  let totalSketches = 0;
  let dressUpDeps = 0;
  let deepChains = 0;
  let genericNames = 0;
  let rebuildErrors = 0;

  // Track last index of core/functional feature to detect premature dress-up features
  let lastCoreIndex = -1;
  ordered.forEach((f, idx) => {
    if (!f.suppressed && CORE_SOLID_KINDS.has(f.kind)) lastCoreIndex = idx;
  });

  // Track literal numeric values across features to detect repeated magic numbers
  const magicNums = new Map<string, string[]>();

  for (const [idx, f] of ordered.entries()) {
    if (statusMap[f.id]?.status === "error") {
      rebuildErrors++;
      push(
        {
          severity: "error",
          rule: "tree.rebuild_error",
          feature: `${f.id} (${f.name})`,
          message: `${f.name} has a rebuild error: ${statusMap[f.id]?.message ?? "unknown error"}`,
          fix: `Inspect with get_feature({"feature": "${f.id}"}) and get_dependencies({"target": "${f.id}"}), then repair.`,
        },
        18,
      );
    }

    if (f.suppressed) {
      push(
        {
          severity: "info",
          rule: "tree.suppressed_feature",
          feature: `${f.id} (${f.name})`,
          message: `${f.name} is suppressed in the tree.`,
          fix: `If unused, remove with delete_feature({"feature": "${f.id}", "confirmed": true}) or control it via a Configuration.`,
        },
        2,
      );
      continue;
    }

    // Rule 1: Fully-defined sketches (DOF == 0)
    if (f.kind === "sketch") {
      totalSketches++;
      if (solveFn) {
        try {
          const { sketch, construction } = sketchFromFeature(f);
          const rep = solveReport(solveFn(sketch), sketch, (x) => x, construction);
          if (rep.status === "under_defined" && (rep.dof ?? 0) > 0) {
            underDefinedSketches++;
            push(
              {
                severity: "warning",
                rule: "sketch.under_defined",
                feature: `${f.id} (${f.name})`,
                message: `Sketch "${f.name}" is under-defined (${rep.dof} DOF) and may distort when a human edits dimensions.`,
                fix: `Pin or constrain it to origin/datums with edit_sketch({"feature": "${f.id}", "add_constraints": [...]}).`,
              },
              8,
            );
          }
        } catch {
          // solver unavailable in minimal mock
        }
      }
    }

    // Rule 2: Features depending on faces/edges made by dress-up (fillet/chamfer/draft)
    const node = dag.nodes.get(f.id)!;
    if (!DRESS_UP_KINDS.has(f.kind)) {
      const badParent = node.parents.find((p) => DRESS_UP_KINDS.has(p.kind));
      if (badParent) {
        dressUpDeps++;
        push(
          {
            severity: "warning",
            rule: "rms.dress_up_dependency",
            feature: `${f.id} (${f.name})`,
            message: `"${f.name}" references geometry created by dress-up feature "${badParent.name}" (${badParent.via}). Editing or suppressing the fillet/chamfer will break it.`,
            fix: `Reorder "${badParent.name}" after "${f.name}" with move_feature, and anchor "${f.name}" to a datum plane or core solid face.`,
          },
          10,
        );
      }
    }

    // Rule 3: Dress-up feature placed before core solid features (violates RMS ordering)
    if (DRESS_UP_KINDS.has(f.kind) && lastCoreIndex > idx && ordered.length >= 4) {
      push(
        {
          severity: "info",
          rule: "rms.dress_up_early",
          feature: `${f.id} (${f.name})`,
          message: `Dress-up feature "${f.name}" (${f.kind}) sits before later core solid features — RMS recommends quarantining fillets/chamfers at the bottom.`,
          fix: `Move it to the end of the tree with move_feature({"feature": "${f.id}"}) unless structurally required before a Shell.`,
        },
        3,
      );
    }

    // Rule 4: Deep face-on-face sketching chain (>= 3 hops)
    if (f.kind === "sketch") {
      const depth = faceChainDepth(dag, f.id);
      if (depth >= 3) {
        deepChains++;
        push(
          {
            severity: "warning",
            rule: "rms.deep_face_chain",
            feature: `${f.id} (${f.name})`,
            message: `Sketch "${f.name}" sits ${depth} hops deep on chained B-rep faces — changing an early profile risks topological breakage.`,
            fix: `Create a variable-driven Datum Plane with add_plane (e.g. offset from XY by "base_h + boss_h") and re-host "${f.name}" on it.`,
          },
          7,
        );
      }
    }

    // Rule 5: Generic names on non-trivial trees
    if (ordered.length >= 6 && GENERIC_NAME_RE.test(f.name.trim())) {
      genericNames++;
    }

    // Rule 6: Repeated hardcoded numeric literals across features
    for (const [k, pv] of Object.entries(f.params ?? {})) {
      if (pv.t !== "expr") continue;
      const m = /^\s*(\d+(?:\.\d+)?)\s*(mm|cm|in|deg)?\s*$/i.exec(pv.v);
      if (!m) continue;
      const num = Number(m[1]);
      if (!Number.isFinite(num) || num === 0 || num === 1 || num === 90 || num === 180 || num === 360) continue;
      const key = `${num}${m[2] ? ` ${m[2].toLowerCase()}` : ""}`;
      const list = magicNums.get(key) ?? [];
      list.push(`${f.name}.${k}`);
      magicNums.set(key, list);
    }
  }

  if (genericNames >= 3) {
    push(
      {
        severity: "info",
        rule: "naming.generic_features",
        message: `${genericNames} of ${ordered.length} features use generic names ("Sketch 1", "Extrude 2"…), making the tree harder for humans to scan.`,
        fix: `Give features intent-driven names ("Base Plate", "Mounting Holes", "Perimeter Fillets") via edit_feature or name at creation.`,
      },
      Math.min(10, genericNames),
    );
  }

  for (const [val, sites] of magicNums) {
    if (sites.length >= 3) {
      push(
        {
          severity: "info",
          rule: "vars.repeated_magic_number",
          message: `Literal value "${val}" is hardcoded in ${sites.length} places (${sites.slice(0, 4).join(", ")}${sites.length > 4 ? "…" : ""}) instead of a shared #variable.`,
          fix: `Define a named variable with set_variables and reference it across those features so humans can change it in one place.`,
        },
        4,
      );
    }
  }

  // Rule 7: Unused component variables
  const unusedVars = Object.keys(ps.variables ?? {}).filter(
    (v) => (dag.varConsumers.get(v)?.features.length ?? 0) === 0 && (dag.varConsumers.get(v)?.derivedVars.length ?? 0) === 0,
  );
  if (unusedVars.length > 0) {
    push(
      {
        severity: "info",
        rule: "vars.unused",
        message: `Unused variable(s): ${unusedVars.map((v) => `#${v}`).join(", ")}.`,
        fix: `Reference them in features/sketches or clean up with delete_variable.`,
      },
      Math.min(6, unusedVars.length * 2),
    );
  }

  // Rule 8: Missing folder organisation on large trees
  if (ordered.length >= 12 && Object.keys(folders).length === 0) {
    push(
      {
        severity: "warning",
        rule: "rms.missing_folders",
        message: `Tree has ${ordered.length} features with 0 folders — large trees are much easier for humans and AI to navigate when grouped into RMS folders.`,
        fix: `Group features into folders (e.g. "01_Skeleton_Datums", "02_Core_Bodies", "03_Functional", "05_Dress_Up") using manage_feature_folder.`,
      },
      8,
    );
  }

  const score = Math.max(0, Math.min(100, 100 - penalty));
  const grade = score >= 90 ? "A" : score >= 80 ? "B" : score >= 65 ? "C" : score >= 50 ? "D" : "F";
  return {
    ok: true,
    adaptability_score: score,
    grade,
    stats: {
      features: ordered.length,
      sketches: totalSketches,
      under_defined_sketches: underDefinedSketches,
      variables: Object.keys(ps.variables ?? {}).length,
      unused_variables: unusedVars.length,
      folders: Object.keys(folders).length,
      dress_up_dependencies: dressUpDeps,
      deep_face_chains: deepChains,
      rebuild_errors: rebuildErrors,
    },
    findings,
    summary:
      findings.length === 0
        ? `Excellent RMS health (${score}/100, Grade ${grade}): clean, parametric, and directly adaptable by humans.`
        : `Adaptability score ${score}/100 (Grade ${grade}) with ${findings.length} finding(s) (${findings.filter((f) => f.severity === "error").length} error, ${findings.filter((f) => f.severity === "warning").length} warning, ${findings.filter((f) => f.severity === "info").length} info).`,
  };
}

// ------------------------------------------------------------------ engine tools

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });

function partStudioOf(host: EngineHost): PartStudio {
  const tab = host.doc().tabs[host.tabId()];
  if (!tab || tab.kind.type !== "part_studio") throw new Error("Active tab is not a Component");
  return tab.kind;
}

function unitOf(host: EngineHost): "mm" | "cm" | "m" | "in" | "ft" {
  const u = host.doc().units;
  return u === "cm" || u === "m" || u === "in" || u === "ft" ? u : "mm";
}

function resolveFeatureId(ps: PartStudio, raw: string): Feature | undefined {
  if (ps.features[raw]) return ps.features[raw];
  const lo = raw.trim().toLowerCase();
  return orderedFeatures(ps).find((f) => f.name.toLowerCase() === lo);
}

/** Topological order for a batch of variable declarations so derived vars like `half_w = "w / 2"` validate cleanly in 1 call. */
function topoOrderVars(entries: [string, string][]): [string, string][] {
  const names = new Set(entries.map(([k]) => k));
  const map = new Map(entries);
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const out: [string, string][] = [];
  const visit = (k: string) => {
    if (visited.has(k) || visiting.has(k)) return;
    visiting.add(k);
    const expr = map.get(k) ?? "";
    for (const dep of extractExprVars(expr, names)) {
      if (dep !== k) visit(dep);
    }
    visiting.delete(k);
    visited.add(k);
    out.push([k, expr]);
  };
  for (const [k] of entries) visit(k);
  return out;
}

/**
 * Registers the 4 tree/efficiency tools into `createEngine`:
 * `set_variables`, `get_dependencies`, `lint_feature_tree`, `manage_feature_folder`.
 */
export function treeEfficiencyTools(
  host: EngineHost,
  commit: (op: Op, change: ChangeInfo, extra?: Record<string, unknown>) => Promise<ToolResult>,
): ToolDef[] {
  return [
    {
      name: "set_variables",
      description:
        "Create or update multiple Component variables in ONE atomic call (replaces N separate set_variable calls). Accepts numbers (in document unit unless units specifies otherwise) or expressions referencing earlier/sibling variables (e.g. {\"width\": 80, \"half_w\": \"width / 2\", \"bolts\": 4} with units {\"bolts\": \"none\"}).",
      parameters: obj(
        {
          variables: {
            type: "object",
            additionalProperties: { type: ["number", "string"] },
            description: 'Map of variable name → value or expression, e.g. {"width": 80, "wall": "3 mm", "half_w": "width / 2"}',
          },
          units: {
            type: "object",
            additionalProperties: { type: "string", enum: ["length", "mm", "cm", "m", "in", "ft", "deg", "none"] },
            description: 'Optional per-variable unit kind for bare numbers (default: document length unit, or existing kind). Use "none" for counts, "deg" for angles.',
          },
        },
        ["variables"],
      ),
      mutates: true,
      async run(args) {
        const p = partStudioOf(host);
        const raw = args.variables as Record<string, number | string> | undefined;
        if (!raw || typeof raw !== "object" || !Object.keys(raw).length) {
          return { ok: false, error: 'Pass variables as a non-empty object, e.g. {"width": 80, "wall": "3 mm"}.' };
        }
        const unitMap = (args.units ?? {}) as Record<string, string>;
        const docUnit = unitOf(host);
        const prepared: [string, string][] = [];
        for (const [rawName, val] of Object.entries(raw)) {
          const name = rawName.replace(/^#/, "").trim();
          if (!VARIABLE_NAME.test(name)) {
            return { ok: false, error: `${JSON.stringify(rawName)} is not a valid variable name (use letters, digits, _)` };
          }
          const u = unitMap[rawName] ?? unitMap[name];
          const existing = p.variables?.[name];
          const existingDim = existing && /^\s*-?[\d.]+\s*$/.test(existing) ? "scalar" : existing && /\b(deg|rad)\b/i.test(existing) ? "angle" : undefined;
          const dim: "length" | "angle" | "scalar" = u === "deg" ? "angle" : u === "none" ? "scalar" : u == null ? existingDim ?? "length" : "length";
          const lenUnit = u === "mm" || u === "cm" || u === "m" || u === "in" || u === "ft" ? u : docUnit;
          const expr = typeof val === "string" ? normalizeExpr(val) : exprText(val, dim, lenUnit);
          prepared.push([name, expr]);
        }
        const ordered = topoOrderVars(prepared);
        const scope: Record<string, string> = { ...(host.doc().variables ?? {}), ...(p.variables ?? {}) };
        const evaluated: Record<string, { expr: string; value?: number; dim?: string }> = {};
        for (const [name, expr] of ordered) {
          if (host.evaluate) {
            const err = checkExpr(expr, "length", scope, host.evaluate);
            // Allow scalar/angle expressions cleanly; check raw evaluate directly
            void err;
            const r = host.evaluate(expr, scope);
            if (r?.error) {
              return { ok: false, error: `Variable ${name} = ${JSON.stringify(expr)} failed to evaluate: ${r.error}` };
            }
            evaluated[name] = { expr, ...(r?.value != null ? { value: r.value, dim: r.dim } : {}) };
          } else {
            evaluated[name] = { expr };
          }
          scope[name] = expr;
        }
        const ops: Op[] = ordered.map(([name, expr]) => ({ op: "set_variable", tab: host.tabId(), name, expr }));
        const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
        return commit(op, { kind: "variable", label: `Set ${ordered.length} variable${ordered.length === 1 ? "" : "s"}` }, {
          count: ordered.length,
          variables: evaluated,
        });
      },
    },
    {
      name: "get_dependencies",
      description:
        "Inspect the Component's feature & variable dependency DAG before modifying a base feature or variable. Returns upstream parents, direct downstream dependents (with the exact face/region/variable link), transitive blast radius, and safe-edit guidance — so you understand large feature trees without reading every feature. scope \"document\": a tab's sources and consumers across links, or what a variable rebuilds.",
      parameters: obj({
        target: str('Feature id or name ("Extrude 1"), variable ("#wall" or "wall"), or "summary" for the whole tree\'s top drivers and bottlenecks'),
        scope: { type: "string", enum: ["component", "document"], description: "document: target is a tab, #variable or summary" },
      }, ["target"]),
      async run(args) {
        if (args.scope === "document") return documentDependencies(host, host.doc(), String(args.target), host.tabId());
        const p = partStudioOf(host);
        const docVars = host.doc().variables ?? {};
        const dag = buildDependencyGraph(p, docVars);
        const raw = String(args.target).trim();

        if (raw.toLowerCase() === "summary") {
          const topFeatures = [...dag.nodes.values()]
            .map((n) => ({
              id: n.id,
              name: n.name,
              kind: n.kind,
              direct_children: n.children.length,
              transitive_downstream: transitiveDownstream(dag, [n.id]).length,
              face_chain_depth: n.kind === "sketch" ? faceChainDepth(dag, n.id) : 0,
            }))
            .sort((a, b) => b.transitive_downstream - a.transitive_downstream)
            .slice(0, 12);
          const topVars = [...dag.varConsumers.entries()]
            .map(([name, c]) => ({ name, direct_features: c.features.length, derived_vars: c.derivedVars }))
            .sort((a, b) => b.direct_features - a.direct_features)
            .slice(0, 12);
          return { ok: true, total_features: dag.order.length, root_drivers: topFeatures, variable_drivers: topVars };
        }

        // Variable query ("#wall" or exact variable name when not matching a feature)
        const varKey = raw.startsWith("#") ? raw.slice(1) : raw;
        const feat = raw.startsWith("#") ? undefined : resolveFeatureId(p, raw);
        if (!feat && dag.varConsumers.has(varKey)) {
          const c = dag.varConsumers.get(varKey)!;
          const derived = new Set<string>(c.derivedVars);
          const q = [...c.derivedVars];
          while (q.length) {
            const d = q.shift()!;
            for (const sub of dag.varConsumers.get(d)?.derivedVars ?? []) {
              if (!derived.has(sub)) {
                derived.add(sub);
                q.push(sub);
              }
            }
          }
          const directIds = new Set<string>(c.features);
          for (const d of derived) for (const fid of dag.varConsumers.get(d)?.features ?? []) directIds.add(fid);
          const trans = transitiveDownstream(dag, [...directIds]);
          return {
            ok: true,
            kind: "variable",
            variable: varKey,
            expr: p.variables?.[varKey] ?? docVars[varKey],
            depends_on_variables: dag.varParents.get(varKey) ?? [],
            derived_variables: [...derived],
            direct_features: [...directIds].map((id) => {
              const n = dag.nodes.get(id)!;
              return { id: n.id, name: n.name, kind: n.kind };
            }),
            transitive_downstream_count: trans.length,
            safe_edit_note: "Updating this variable propagates parametrically across all listed features; test large changes with try_variables or batch(dry_run: true).",
          };
        }

        if (!feat) {
          return { ok: false, error: `No feature or variable ${JSON.stringify(raw)} found.` };
        }
        const node = dag.nodes.get(feat.id)!;
        const trans = transitiveDownstream(dag, [feat.id]);
        const faceDependents = node.children.filter((c) => c.via.includes("face:") || c.via.includes("edge:"));
        const fmtLink = (l: DepLink) => `${l.id}:${l.name}(${l.kind}) via ${l.via}`;
        return {
          ok: true,
          kind: "feature",
          feature: { id: node.id, name: node.name, kind: node.kind, folder: node.folder, order_index: node.orderIndex, suppressed: node.suppressed },
          uses_variables: node.usesVariables,
          upstream_parents: node.parents.map(fmtLink),
          direct_children_count: node.children.length,
          direct_children: node.children.slice(0, 15).map(fmtLink),
          ...(node.children.length > 15 ? { direct_children_omitted: node.children.length - 15 } : {}),
          transitive_downstream_count: trans.length,
          ...(trans.length > node.children.length
            ? {
                transitive_downstream: trans.slice(0, 15).map((id) => {
                  const n = dag.nodes.get(id)!;
                  return `${n.id}:${n.name}(${n.kind})`;
                }),
              }
            : {}),
          face_chain_depth: node.kind === "sketch" ? faceChainDepth(dag, node.id) : 0,
          safe_edit_note:
            faceDependents.length === 0
              ? "Low topological risk: no downstream feature attaches directly to faces/edges of this feature."
              : `${faceDependents.length} downstream feature(s) reference faces/edges of "${node.name}" (e.g. ${faceDependents.slice(0, 3).map((d) => `${d.name} via ${d.via}`).join("; ")}${faceDependents.length > 3 ? ` +${faceDependents.length - 3} more` : ""}). Dimension/variable edits usually survive; shape swaps should be tested with batch(dry_run: true).`,
        };
      },
    },
    {
      name: "lint_feature_tree",
      description:
        "Deterministic Resilient Modeling Strategy (RMS) & human-adaptability check on the Component's feature tree. Flags under-defined sketches (DOF > 0), features attached to fillet/chamfer faces, deep face-on-face chains, repeated magic numbers, unused variables, generic names, and missing folders on large trees — returning an adaptability score (0–100) and exact fixes.",
      parameters: obj({}),
      async run() {
        const p = partStudioOf(host);
        const st = host.regen()?.features ?? {};
        return lintFeatureTree(p, host.doc().variables ?? {}, (sk) => host.solve(sk), st);
      },
    },
    {
      name: "manage_feature_folder",
      description:
        'Create or update a named feature folder (e.g. "01_Skeleton_Datums", "02_Core_Bodies", "03_Functional", "05_Dress_Up") and file features into it in one atomic op. Folders organize large trees for both humans and Zoom-0 outline navigation without changing rebuild order.',
      parameters: obj(
        {
          name: str('Folder name, e.g. "02_Core_Bodies" or "05_Dress_Up"'),
          features: { type: "array", items: { type: "string", minLength: 1 }, description: "Feature ids or names to file into this folder" },
          kind: { type: "string", description: 'Optional auto-collect feature kind (e.g. "fillet", "sketch")' },
        },
        ["name"],
      ),
      mutates: true,
      async run(args) {
        const p = partStudioOf(host);
        const name = String(args.name).trim();
        const existing = Object.entries(featureFolders(p)).find(([, f]) => f.name.toLowerCase() === name.toLowerCase());
        const ids: string[] = [];
        for (const ref of (args.features as string[] | undefined) ?? []) {
          const f = resolveFeatureId(p, ref);
          if (!f) return { ok: false, error: `Feature ${JSON.stringify(ref)} not found` };
          ids.push(f.id);
        }
        const folderId = existing ? existing[0] : `fld_${name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 24) || "group"}`;
        const op = existing
          ? fileFeaturesOp(p, host.tabId(), ids, folderId)
          : createFolderOp(p, host.tabId(), folderId, {
              name,
              ...(ids.length ? { members: ids } : {}),
              ...(typeof args.kind === "string" && args.kind ? { kind: args.kind } : {}),
            } as FeatureFolder);
        if (!op) return { ok: true, folder: { id: folderId, name, members: ids }, unchanged: true };
        return commit(op, { kind: "edit", label: `Organized folder "${name}" (${ids.length} features)` }, {
          folder: { id: folderId, name, members: ids },
        });
      },
    },
  ];
}
