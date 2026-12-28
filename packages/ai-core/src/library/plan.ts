/**
 * Library parts as document ops. Pure: callers give the document, id and
 * order-key makers, and apply the ops as one batch (one undo step).
 *
 * - A *library tab* is a Component holding one variant's recipe. It is
 *   tagged in `collections.library`, so a second insert of the same variant
 *   reuses it, and the same configuration is never made twice: two inserts
 *   of an M3×10 are two instances of one part, and the BOM counts them.
 * - Into an assembly: the library tab (created or reused) plus an instance.
 * - Into a Component: the recipe's features with the configuration's
 *   values written in, making a new part at the origin.
 */
import type { Document, Feature, Op, ParamValue, PartStudio, Tab } from "../types";
import { familyById } from "./catalog";
import type { M16 } from "./fasteners";
import { FASTENER_FAMILIES, HARDWARE_FAMILIES, libraryInfo, libraryMeta, libraryThreads, type LibraryConfigInfo, type LibraryMeta } from "./meta";
import { LIBRARY_VERSION, type FeatureSpec, type HoleThread, type LibraryItem, type LibraryPick, type LibraryVariant } from "./types";

export { FASTENER_FAMILIES, HARDWARE_FAMILIES, libraryInfo, libraryMeta, libraryThreads, type LibraryConfigInfo, type LibraryMeta };

export interface PlanContext {
  doc: Document;
  newId(prefix: string): string;
  /** Fractional order key strictly between a and b (null = open end). */
  between(a: string | null, b: string | null): string;
}

const studio = (t: Tab | undefined): (PartStudio & { type: "part_studio" }) | null => (t?.kind.type === "part_studio" ? (t.kind as PartStudio & { type: "part_studio" }) : null);

/** The library tab already holding this variant, if any. */
export function findLibraryTab(doc: Document, family: string, variant: string): Tab | undefined {
  return Object.values(doc.tabs)
    .filter((t) => {
      const m = libraryMeta(doc, t.id);
      return m?.family === family && m.variant === variant;
    })
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))[0];
}

/** The configuration an item lives in: none when it is the variant's only, override-free item. */
export const configurationOf = (item: LibraryItem): string | null => (Object.keys(item.vars).length ? item.config : null);

// ------------------------------------------------------------------ features

/**
 * Writes the configuration's values into an expression (Component inserts
 * carry no variables): a whole variable becomes its value, and a variable
 * inside an expression ("-case_h - base_h") its value in brackets.
 */
export function bake(expr: string, vars: Record<string, string> | null): string {
  if (!vars) return expr;
  if (Object.prototype.hasOwnProperty.call(vars, expr)) return vars[expr];
  const names = Object.keys(vars).sort((a, b) => b.length - a.length);
  if (!names.length) return expr;
  const re = new RegExp(`\\b(${names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "g");
  return expr.replace(re, (n) => `(${vars[n]})`);
}

/** Feature records for a variant's recipe; `vars` bakes values in (Component insert), null keeps the variable names (library tab). */
export function buildFeatures(ctx: PlanContext, variant: LibraryVariant, vars: Record<string, string> | null, after: string | null, prefix = ""): { features: Feature[]; ids: Record<string, string> } {
  const ids: Record<string, string> = {};
  for (const s of variant.features) ids[s.key] = ctx.newId("f");
  let order = after;
  const features: Feature[] = [];
  for (const s of variant.features) {
    order = ctx.between(order, null);
    features.push({ id: ids[s.key], name: prefix ? `${prefix} · ${s.name}` : s.name, order, kind: kindOf(s), suppressed: false, params: paramsOf(s, ids, vars, variant) });
  }
  return { features, ids };
}

const kindOf = (s: FeatureSpec) => (s.kind === "points" ? "sketch" : s.kind === "feature" ? s.feature : s.kind);

/** A points feature's plane as a ref: "plane:top" as is, "@<key>" the recipe plane of that key. */
const planeRef = (plane: string, ids: Record<string, string>) => (plane.startsWith("@") ? `feature:${ids[plane.slice(1)]}` : plane);

function paramsOf(s: FeatureSpec, ids: Record<string, string>, vars: Record<string, string> | null, variant: LibraryVariant): Record<string, ParamValue> {
  switch (s.kind) {
    case "script":
      return {
        source: { t: "text", v: s.source },
        values: { t: "json", v: Object.fromEntries(Object.entries(s.values).map(([k, e]) => [k, bake(e, vars)])) },
        operation: { t: "choice", v: s.operation },
      };
    case "plane":
      return {
        method: { t: "choice", v: "offset" },
        reference: { t: "refs", v: ["plane:top"] },
        offset: { t: "expr", v: bake(s.offset, vars) },
        angle: { t: "expr", v: s.flip ? "180 deg" : "0 deg" },
      };
    case "points":
      return {
        plane: { t: "refs", v: [planeRef(s.plane, ids)] },
        geometry: { t: "json", v: { points: s.points.map(([x, y], i) => ({ id: `p${i + 1}`, x, y, fixed: true })), entities: [], constraints: [] } },
        construction: { t: "json", v: [] },
      };
    case "hole": {
      const sketch = ids[s.sketch];
      const at = variant.features.find((f) => f.key === s.sketch);
      const n = at?.kind === "points" ? at.points.length : 0;
      const params: Record<string, ParamValue> = {};
      for (const [k, v] of Object.entries(s.params)) params[k] = v.t === "expr" ? { t: "expr", v: bake(v.v, vars) } : v;
      params.points = { t: "refs", v: Array.from({ length: n }, (_, i) => `spoint:${sketch}:p${i + 1}`) };
      return params;
    }
    case "feature":
      return Object.fromEntries(Object.entries(s.params).map(([k, v]) => [k, v.t === "expr" ? { t: "expr", v: bake(v.v, vars) } : v]));
    case "thread":
      return {
        face: { t: "refs", v: [`face:${ids[s.faceOf]}.script.0`] },
        designation: { t: "text", v: s.designation },
        length: { t: "expr", v: bake(s.length, vars) },
      };
  }
}

// ------------------------------------------------------------------ library tabs

export interface TabPlan {
  ops: Op[];
  tabId: string;
  /** The part (body) id instances point at: the recipe's first feature makes it. */
  partId: string;
  configuration: string | null;
  createdTab: boolean;
  addedConfiguration: boolean;
}

const lastTabOrder = (doc: Document) => Object.values(doc.tabs).reduce<string | null>((m, t) => (m == null || t.order > m ? t.order : m), null);

export interface BomProcurementMeta {
  vendor?: string;
  part_number?: string;
  cost?: number;
  currency?: string;
  vendor_url?: string;
}

/** Ops that make sure `pick`'s variant has a library tab with `pick`'s configuration. */
export function planLibraryTab(ctx: PlanContext, pick: LibraryPick, bom?: BomProcurementMeta): TabPlan {
  const { family, variant, item } = pick;
  const configuration = configurationOf(item);
  const bomExtras: Partial<LibraryConfigInfo> = {
    ...(bom?.vendor ? { vendor: bom.vendor } : {}),
    ...(bom?.part_number ? { part_number: bom.part_number } : {}),
    ...(typeof bom?.cost === "number" && Number.isFinite(bom.cost) && bom.cost >= 0 ? { cost: bom.cost } : {}),
    ...(bom?.currency ? { currency: bom.currency } : {}),
    ...(bom?.vendor_url ? { vendor_url: bom.vendor_url } : {}),
  };
  const hasBom = Object.keys(bomExtras).length > 0;
  const cfgEntry: LibraryConfigInfo = {
    designation: item.designation,
    description: item.description,
    ...(item.mass != null ? { mass: item.mass } : {}),
    ...bomExtras,
  };
  const existing = findLibraryTab(ctx.doc, family.id, variant.key);
  if (existing) {
    const ps = studio(existing)!;
    const first = Object.values(ps.features).sort((a, b) => (a.order < b.order ? -1 : 1))[0];
    const ops: Op[] = [];
    let added = false;
    const cfgKey = configuration ? `cfg:${configuration}` : "cfg:";
    const prevCfg = ps.collections?.library?.[cfgKey] as LibraryConfigInfo | undefined;
    if (configuration && !ps.configurations?.[configuration]) {
      added = true;
      const entries = Object.entries(item.vars);
      for (const [name, expr] of entries) ops.push({ op: "set_config_value", tab: existing.id, configuration, name, expr });
      ops.push({ op: "set_entry", tab: existing.id, collection: "library", id: cfgKey, value: cfgEntry });
    } else if (hasBom || (configuration && !prevCfg)) {
      ops.push({ op: "set_entry", tab: existing.id, collection: "library", id: cfgKey, value: { ...(prevCfg ?? cfgEntry), ...bomExtras } });
    }
    return { ops, tabId: existing.id, partId: first?.id ?? "", configuration, createdTab: false, addedConfiguration: added };
  }
  const tabId = ctx.newId("t");
  const { features, ids } = buildFeatures(ctx, variant, null, null);
  const partId = ids[variant.features[0].key];
  const base = variant.items.find((i) => !configurationOf(i)) ?? variant.items[0];
  const meta: LibraryMeta = {
    family: family.id, variant: variant.key, version: LIBRARY_VERSION,
    designation: base.designation, description: base.description,
    ...(family.standard ? { standard: family.standard } : {}), source: family.source,
  };
  const library: Record<string, unknown> = { meta, ...(configuration ? { [`cfg:${configuration}`]: cfgEntry } : { "cfg:": cfgEntry }), ...threadEntries(variant, ids) };
  const tab: Tab = {
    id: tabId,
    name: uniqueTabName(ctx.doc, variant.tabName),
    order: ctx.between(lastTabOrder(ctx.doc), null),
    kind: {
      type: "part_studio",
      variables: { ...variant.variables },
      ...(configuration ? { configurations: { [configuration]: { ...item.vars } } } : {}),
      features: Object.fromEntries(features.map((f) => [f.id, f])),
      collections: {
        library,
        parts: { [partId]: { name: variant.partName, ...(family.material ? { material: family.material } : {}) } },
      },
    },
  };
  return { ops: [{ op: "create_tab", tab }], tabId, partId, configuration, createdTab: true, addedConfiguration: !!configuration };
}

/** The library entries that tell smart fasteners what the part's holes take (`holes` by Hole feature id, `bores` by diameter). */
function threadEntries(variant: LibraryVariant, ids: Record<string, string>): Record<string, unknown> {
  const holes: Record<string, HoleThread> = {};
  for (const f of variant.features) if (f.kind === "hole" && f.thread) holes[ids[f.key]] = f.thread;
  return { ...(Object.keys(holes).length ? { holes } : {}), ...(variant.bores?.length ? { bores: variant.bores } : {}) };
}

function uniqueTabName(doc: Document, name: string): string {
  const taken = new Set(Object.values(doc.tabs).map((t) => t.name));
  if (!taken.has(name)) return name;
  for (let i = 2; ; i++) if (!taken.has(`${name} ${i}`)) return `${name} ${i}`;
}

// ------------------------------------------------------------------ inserts

export const IDENTITY: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

/** A name not used by another instance: "ISO 4762 M3×10", then "ISO 4762 M3×10 <2>". */
export function instanceName(base: string, taken: readonly string[]): string {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let i = 2; ; i++) if (!set.has(`${base} <${i}>`)) return `${base} <${i}>`;
}

export interface AssemblyInsertPlan extends TabPlan {
  instances: { id: string; name: string; transform: M16 }[];
}

/**
 * The library tab plus `transforms.length` instances of the pick in assembly
 * `assemblyTab`. The first instance of an empty assembly is fixed, as a
 * manual insert would be.
 */
export function planAssemblyInsert(
  ctx: PlanContext,
  assemblyTab: string,
  pick: LibraryPick,
  transforms: M16[] = [IDENTITY],
  bom?: BomProcurementMeta,
): AssemblyInsertPlan {
  const tab = ctx.doc.tabs[assemblyTab];
  if (tab?.kind.type !== "assembly") throw new Error(`${tab?.name ?? assemblyTab} is not an assembly`);
  const plan = planLibraryTab(ctx, pick, bom);
  const existing = Object.values(((tab.kind as { collections: Record<string, Record<string, unknown>> }).collections.instances ?? {}) as Record<string, { name: string }>);
  const names = existing.map((i) => i.name);
  const instances: AssemblyInsertPlan["instances"] = [];
  const ops: Op[] = [...plan.ops];
  for (const [k, transform] of transforms.entries()) {
    const id = ctx.newId("i");
    const name = instanceName(pick.item.designation, names);
    names.push(name);
    instances.push({ id, name, transform });
    ops.push({
      op: "set_entry", tab: assemblyTab, collection: "instances", id,
      value: {
        id, name, kind: "part",
        source: { document: ctx.doc.id, tab: plan.tabId, part: plan.partId, configuration: plan.configuration },
        transform, fixed: existing.length === 0 && k === 0, suppressed: false, hidden: false,
      },
    });
  }
  return { ...plan, ops, instances };
}

export interface StudioInsertPlan {
  ops: Op[];
  features: Feature[];
  partId: string;
}

/** The pick's recipe as features at the end of Component `tabId`, with the configuration's values written in. */
export function planStudioInsert(ctx: PlanContext, tabId: string, pick: LibraryPick, after?: string | null): StudioInsertPlan {
  const ps = studio(ctx.doc.tabs[tabId]);
  if (!ps) throw new Error(`${ctx.doc.tabs[tabId]?.name ?? tabId} is not a Component`);
  const last = after !== undefined ? after : Object.values(ps.features).reduce<string | null>((m, f) => (m == null || f.order > m ? f.order : m), null);
  const vars = { ...pick.variant.variables, ...pick.item.vars };
  const { features, ids } = buildFeatures(ctx, pick.variant, vars, last, pick.item.designation);
  const partId = ids[pick.variant.features[0].key];
  const ops: Op[] = features.map((feature) => ({ op: "add_feature", tab: tabId, feature }));
  ops.push({
    op: "set_entry", tab: tabId, collection: "parts", id: partId,
    value: { name: pick.item.designation, ...(pick.family.material ? { material: pick.family.material } : {}) },
  });
  return { ops, features, partId };
}

/** The family and item behind a library tab's configuration, when the library still has them. */
export function pickOfTab(doc: Document, tabId: string, configuration: string | null | undefined): LibraryPick | null {
  const meta = libraryMeta(doc, tabId);
  const family = meta ? familyById(meta.family) : undefined;
  const variant = family?.variants.find((v) => v.key === meta!.variant);
  if (!family || !variant) return null;
  const item = configuration ? variant.items.find((i) => i.config === configuration) : variant.items.find((i) => !configurationOf(i)) ?? variant.items[0];
  if (item) return { family, variant, item };
  // A custom size (a belt, a cut length) is not in the static list: rebuild it from the tab's configuration.
  const vars = studio(doc.tabs[tabId])?.configurations?.[configuration ?? ""];
  if (!vars) return null;
  const info = libraryInfo(doc, tabId, configuration);
  return { family, variant, item: { config: configuration!, choice: {}, vars: { ...vars }, designation: info?.designation ?? configuration!, description: info?.description ?? "" } };
}

/**
 * The ops this module emits, applied to a copy of `doc` (create_tab,
 * add_feature, set_config_value, set_entry), so a second plan in the same
 * batch sees the tabs and configurations the first one made.
 */
export function withPlanned(doc: Document, ops: readonly Op[]): Document {
  const tabs = { ...doc.tabs };
  const own = new Set<string>();
  const mine = (id: string): Tab => {
    if (!own.has(id)) {
      tabs[id] = JSON.parse(JSON.stringify(tabs[id])) as Tab;
      own.add(id);
    }
    return tabs[id];
  };
  const walk = (op: Op) => {
    if (op.op === "batch") return op.ops.forEach(walk);
    if (op.op === "create_tab") {
      tabs[op.tab.id] = JSON.parse(JSON.stringify(op.tab)) as Tab;
      own.add(op.tab.id);
    } else if (op.op === "add_feature") (mine(op.tab).kind as PartStudio).features[op.feature.id] = op.feature;
    else if (op.op === "set_config_value") {
      const k = mine(op.tab).kind as PartStudio;
      ((k.configurations ??= {})[op.configuration] ??= {})[op.name] = op.expr ?? "";
    } else if (op.op === "set_entry") {
      const k = mine(op.tab).kind as { collections?: Record<string, Record<string, unknown>> };
      const c = ((k.collections ??= {})[op.collection] ??= {});
      if (op.value == null) delete c[op.id];
      else c[op.id] = op.value;
    }
  };
  ops.forEach(walk);
  return { ...doc, tabs };
}
