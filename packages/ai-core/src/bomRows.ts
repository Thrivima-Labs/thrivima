/**
 * The BOM rows of a document, built one way for the BOM tab, drawing BOM
 * tables and the agents' get_bom (R5F-25): names (a library part's standard
 * designation, hardware relabelled from its file name), the Part / Hardware
 * type, materials, masses (entered, a library part's datasheet mass, else
 * volume × density), and the Purchased flag. `bomRequest` returns gc-bom's
 * input and options; the host runs gc-bom (apps/web bomData.ts `buildBom`,
 * docEngine.ts `get_bom`). Pure.
 */
import { fastenerInfo, isHardware } from "./hardware";
import { libraryInfo } from "./library/meta";
import { MATERIALS as MATERIAL_TABLE } from "./materials";
import { processLabel } from "./dfm";
import { normalizePathDrive, pathBomLine, pathDrivesOf, resolvePath, type Resolved } from "./pathDrive";
import type { Document } from "./types";
import { isLinkedRef, subassemblyBom, type AsmData, type InstanceLike, type SourceRef } from "./subassembly";

export interface Bom {
  columns: { key: string; label: string; numeric: boolean }[];
  lines: { key: string; path: string; item: string; level: number; kind: string; quantity: number; total_quantity: number; purchased?: boolean; properties?: Record<string, string | number | boolean>; cells: (string | number | null)[] }[];
  totals: Record<string, number>;
  item_numbers: Record<string, number>;
  warnings?: string[];
}

/** Densities (g/cm³) for the mass column (materials.ts). */
export const MATERIALS: Record<string, number> = MATERIAL_TABLE as Record<string, number>;

type Collections = Record<string, Record<string, unknown>>;
interface InstanceLite { id: string; name: string; source: { tab: string; part: string; configuration?: string | null }; suppressed: boolean }

const collections = (doc: Document, tabId: string | undefined): Collections =>
  ((tabId ? doc.tabs[tabId]?.kind : undefined) as { collections?: Collections } | undefined)?.collections ?? {};

const orderedTabs = (doc: Document) => Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));

/** Part properties (`"<tab>:<part>"` → fields) from every BOM tab, first tab wins. */
export function partProperties(doc: Document): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  for (const t of orderedTabs(doc).filter((t) => t.kind.type === "bom").reverse()) {
    Object.assign(out, (collections(doc, t.id).properties ?? {}) as Record<string, Record<string, unknown>>);
  }
  return out;
}

/**
 * A BOM line's Purchased flag: the one set in the BOM, else true for standard library parts (R5-E) and for parts
 * that are hardware by their flag or name (imported fasteners, F30).
 */
export function purchasedOf(doc: Document, key: string, props: Record<string, unknown> | undefined, name?: string): boolean {
  if (props?.purchased != null) return Boolean(props.purchased);
  const parsed = splitPartKey(key);
  if (parsed.path) return true;
  if (!parsed.linked && parsed.tab) {
    if (libraryInfo(doc as never, parsed.tab, parsed.configuration)) return true;
    return isHardware(props, name ?? studioPart(doc, parsed.tab, parsed.part).name ?? "");
  }
  return isHardware(props, name ?? "");
}

/** The columns a BOM can show, in order. */
export const BOM_COLUMNS: readonly { key: string; label?: string; formula?: string }[] = [
  { key: "item" }, { key: "part_number", label: "Part number" }, { key: "name", label: "Name" },
  // Part or Hardware, in words, so the CSV and a screen reader say what the table's glyph shows.
  { key: "type", label: "Type" },
  { key: "description", label: "Description" },
  { key: "qty", label: "Qty" }, { key: "material", label: "Material" },
  // R7-I: how the part is made (its made_by, set in the Manufacturability panel or by set_dfm_profile).
  { key: "made_by", label: "Process" },
  { key: "vendor", label: "Vendor" },
  { key: "mass", label: "Mass" }, { key: "cost", label: "Unit cost" }, { key: "ext_cost", label: "Extended cost", formula: "round(qty * cost, 2)" },
  // A column of its own, so the CSV carries it like every other column the tab shows.
  { key: "purchased", label: "Purchased" },
];

/**
 * What the BOM's Show control lists. gc-bom filters on purchased only, so
 * "hardware" and "parts" are applied here, by excluding the other kind's lines
 * before generation (totals then add up what is shown).
 */
export type BomFilter = "all" | "purchased" | "manufactured" | "hardware" | "parts";

export interface BomSettings {
  assembly?: string; view?: string; filter?: BomFilter | string; item_numbers?: Record<string, number>; hidden_columns?: string[];
  /** ISO 4217 code the costs are in; USD when absent. */
  currency?: string;
}

/**
 * What a Component says about one of its parts (`collections.parts[bodyId]`,
 * S2's partProps.ts): the name the user gave it, its material and density.
 * Read here directly rather than through partNames.ts `partNameOf()`, because
 * partProps.ts imports this module and the cycle would leave MATERIALS
 * undefined while it loads.
 */
export interface StudioPart { name?: string; material?: string; density?: number; made_by?: string }

export function studioPart(doc: Document, tab: string, part: string): StudioPart {
  const t = doc.tabs[tab];
  if (t?.kind.type !== "part_studio") return {};
  const raw = ((t.kind as { collections?: Collections }).collections?.parts?.[part] ?? null) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object") return {};
  const out: StudioPart = {};
  if (typeof raw.name === "string" && raw.name.trim()) out.name = raw.name.trim();
  if (typeof raw.material === "string" && raw.material.trim()) out.material = raw.material.trim();
  if (typeof raw.made_by === "string" && raw.made_by) out.made_by = raw.made_by;
  const d = Number(raw.density);
  if (Number.isFinite(d) && d > 0) out.density = d;
  return out;
}

export interface SplitPartKey {
  tab: string;
  part: string;
  configuration: string | null;
  linked?: boolean;
  document?: string;
  version?: string | null;
  path?: boolean;
}

/**
 * `"<tab>:<part>[@configuration]"` (or linked `"x:<doc>~<ver>/<tab>:<part>[@configuration]"` or `"path:<id>"`)
 * → its tab, part and configuration.
 */
export function splitPartKey(key: string): SplitPartKey {
  if (key.startsWith("x:")) {
    const slash = key.indexOf("/");
    if (slash > 2) {
      const head = key.slice(2, slash);
      const tilde = head.indexOf("~");
      const document = tilde < 0 ? head : head.slice(0, tilde);
      const verRaw = tilde < 0 ? "workspace" : head.slice(tilde + 1);
      const version = verRaw === "workspace" ? null : verRaw;
      const tail = key.slice(slash + 1);
      const at = tail.indexOf("@");
      const base = at < 0 ? tail : tail.slice(0, at);
      const colon = base.indexOf(":");
      return {
        tab: colon < 0 ? base : base.slice(0, colon),
        part: colon < 0 ? "" : base.slice(colon + 1),
        configuration: at < 0 ? null : tail.slice(at + 1),
        linked: true,
        document,
        version,
      };
    }
  }
  if (key.startsWith("path:")) {
    const at = key.indexOf("@");
    const base = at < 0 ? key : key.slice(0, at);
    return {
      tab: "",
      part: base.slice(5),
      configuration: at < 0 ? null : key.slice(at + 1),
      path: true,
    };
  }
  const at = key.indexOf("@");
  const base = at < 0 ? key : key.slice(0, at);
  const colon = base.indexOf(":");
  if (colon < 0) return { tab: "", part: base, configuration: at < 0 ? null : key.slice(at + 1) };
  return { tab: base.slice(0, colon), part: base.slice(colon + 1), configuration: at < 0 ? null : key.slice(at + 1) };
}

/**
 * A part's material and density as the BOM uses them. The Component's
 * properties come first, as its Parts list reads them; a material set in a BOM
 * before parts had their own is the fallback.
 */
export function partMaterial(doc: Document, key: string, bomProps: Record<string, unknown> | undefined): { material: string; density: number | null; from: "part" | "bom" | null } {
  const parsed = splitPartKey(key);
  if (!parsed.linked && !parsed.path && parsed.tab) {
    const own = studioPart(doc, parsed.tab, parsed.part);
    if (own.material) return { material: own.material, density: own.density ?? MATERIALS[own.material] ?? null, from: "part" };
  }
  const bom = typeof bomProps?.material === "string" ? bomProps.material : "";
  return bom ? { material: bom, density: MATERIALS[bom] ?? null, from: "bom" } : { material: "", density: null, from: null };
}

/** What the BOM tab knows that the document does not: masses computed from each part's volume and material (kg, by part key). */
export interface BomComputed {
  mass?: Record<string, number>;
}

/**
 * Mass in kg of `volumeMm3` of `material` (or of that `density`, g/cm³), or
 * null when there is no density: mm³ / 1000 = cm³, × g/cm³ = g, / 1000 = kg.
 */
export function massOf(volumeMm3: number, material: string | null | undefined, density?: number | null): number | null {
  const rho = density ?? (material ? MATERIALS[material] : undefined);
  if (rho == null || !Number.isFinite(rho) || rho <= 0 || !Number.isFinite(volumeMm3)) return null;
  return (volumeMm3 / 1000) * rho / 1000;
}

/** Whether a part's own mass is set: an entered mass overrides the computed one. */
export const massEntered = (p: Record<string, unknown> | undefined) => p?.mass != null && p.mass !== "" && Number(p.mass) !== 0;

/**
 * How a part reads in the BOM when it is hardware: a name the user gave wins;
 * otherwise a standard description ("M3 × 6 pan head screw") from its long
 * file name, which is kept as the default description.
 */
export interface HardwareLine { hardware: boolean; name: string; description: string; original: string | null }

export function hardwareLine(props: Record<string, unknown> | undefined, rawName: string): HardwareLine {
  const hardware = isHardware(props, rawName);
  const named = props?.name != null && props.name !== "";
  const info = hardware && !named ? fastenerInfo(rawName) : null;
  const relabelled = !!info && info.label !== rawName;
  const desc = props?.description;
  return {
    hardware,
    name: named ? String(props!.name) : relabelled ? info!.label : rawName,
    description: desc != null && desc !== "" ? String(desc) : relabelled ? rawName : "",
    original: relabelled ? rawName : null,
  };
}

/** A part's Purchased flag: set in the BOM, else true for hardware, which is bought rather than made. */
export const purchasedDefault = (props: Record<string, unknown> | undefined, hardware: boolean): boolean =>
  props?.purchased == null ? hardware : Boolean(props.purchased);

const input0 = (tree: { assemblies: Record<string, unknown> }) => tree.assemblies as BomInput["assemblies"];

/** gc-bom's input: one root assembly and the part lines by key. */
export interface BomInput {
  root: string;
  assemblies: Record<string, { properties: Record<string, unknown>; instances: { source: string; kind?: "part" | "assembly"; configuration?: string; suppressed: boolean }[] }>;
  parts: Record<string, Record<string, unknown>>;
}

/**
 * Masses (kg, by part key) from part volumes (mm³, by "<tab>:<part>") and each
 * part's material, as the BOM tab computes them.
 */
export function computedMasses(doc: Document, bomTabId: string | undefined, volumes: Record<string, number>): Record<string, number> {
  const props = bomTabId ? (((collections(doc, bomTabId).properties ?? {}) as Record<string, Record<string, unknown>>)) : partProperties(doc);
  const out: Record<string, number> = {};
  for (const [key, vol] of Object.entries(volumes)) {
    const base = key.includes("@") ? key.slice(0, key.indexOf("@")) : key;
    const bomProps = base !== key ? { ...(props[base] ?? {}), ...(props[key] ?? {}) } : props[key];
    const m = massOf(vol, null, partMaterial(doc, key, bomProps).density);
    if (m != null) out[key] = m;
  }
  return out;
}

/** A linked document's key in `bomRequest`'s `linked`: its id and the version read (crossDoc.ts). */
export const linkedDocKey = (document: string, version: string | null | undefined) => `${document}@${version ?? "workspace"}`;

/** The BOM line key of a part: "<tab>:<part>" in this document; another document's part names its document and version. */
export function bomPartKey(s: SourceRef): string {
  return isLinkedRef(s) ? `x:${s.document}~${s.version ?? "workspace"}/${s.tab}:${s.part ?? ""}` : `${s.tab}:${s.part ?? ""}`;
}

/**
 * gc-bom's input and options for the BOM of `bomTabId` (or of the first assembly with default settings when absent);
 * null without an assembly. Sub-assemblies (instances of another assembly tab) become nested assemblies, so the
 * structured view keeps quantities per sub-assembly and the flattened view totals them; `linked` holds other
 * documents a sub-assembly reads (by `linkedDocKey`), and their parts are left out with a warning when absent.
 */
export function bomRequest(doc: Document, bomTabId?: string, computed: BomComputed = {}, linked: Record<string, Document> = {}): { input: BomInput; options: Record<string, unknown>; assembly: string; warnings?: string[] } | null {
  const data = collections(doc, bomTabId);
  const settings = (data.settings?.main ?? {}) as BomSettings;
  const props = bomTabId ? ((data.properties ?? {}) as Record<string, Record<string, unknown>>) : partProperties(doc);
  const asmId = settings.assembly ?? orderedTabs(doc).find((t) => t.kind.type === "assembly")?.id;
  const asm = asmId ? doc.tabs[asmId] : undefined;
  if (!asm || !asmId) return null;
  const instances = Object.values((collections(doc, asmId).instances ?? {}) as Record<string, InstanceLite>);
  const docOf = (s: SourceRef): Document | null => (isLinkedRef(s) ? linked[linkedDocKey(s.document, s.version)] ?? null : doc);
  const readSync = (s: SourceRef): AsmData | null => {
    const d = docOf(s);
    const t = d?.tabs[s.tab];
    if (!d || t?.kind.type !== "assembly") return null;
    return { name: t.name, instances: Object.values((collections(d, s.tab).instances ?? {}) as Record<string, InstanceLike>), connectors: [] };
  };
  const tree = subassemblyBom({ key: "root", name: asm.name, instances: instances as unknown as InstanceLike[], source: { document: doc.id, tab: asmId } }, readSync, (s) => bomPartKey(s));
  const parts: Record<string, Record<string, unknown>> = {};
  const hardwareKeys = new Set<string>();
  const cotsSubBodyKeys = new Set<string>();
  for (const { key: base, source: src, instance: i } of tree.parts) {
    const cfg = src.configuration || null;
    // Configurations become their own lines (`key@config`); their properties
    // override the part's, so a size variant can carry its own part number.
    const key = cfg ? `${base}@${cfg}` : base;
    if (parts[key]) continue;
    const linkedPart = isLinkedRef(src);
    const d = docOf(src);
    const p = { ...(props[base] ?? {}), ...(cfg ? props[key] ?? {} : {}) };
    // A name given in the BOM, else the one the part has in its Component (renames reach the BOM), else the instance's.
    // Never fall back to the local document when a linked source document hasn't been loaded.
    const own: StudioPart = d ? studioPart(d, src.tab, src.part ?? "") : {};
    // Standard library parts are purchased hardware under their standard designation ("ISO 4762 M3×10", R5-E); imported
    // fasteners are hardware by their name ("M3 × 6 pan head screw", F30).
    const lib = d ? libraryInfo(d as never, src.tab, cfg) : null;
    // Multi-body COTS STEP components (e.g. a 16-solid Raspberry Pi Pico STEP) count as ONE BOM line
    // (their primary body), never 16 separate purchased rows.
    if (d && lib?.family === "cots-step" && src.part) {
      const cotsBodies = ((collections(d, src.tab).library as Record<string, unknown> | undefined)?.cots_bodies) as unknown;
      if (Array.isArray(cotsBodies) && cotsBodies.length > 1 && typeof cotsBodies[0] === "string" && src.part !== cotsBodies[0]) {
        cotsSubBodyKeys.add(key);
      }
    }
    const raw = own.name ?? i.name.replace(/ (?:<\d+>|\(\d+\))$/, "");
    // A name the user gave the part in its Component is as much theirs as one given in the BOM: relabelling it from
    // its words turned "Impeller Lock Nut", "Main Shaft Lock Nut" and "Exhaust Turbine 2 Lock Nut" into three
    // "Lock nut" lines (jet-engine run, 2026-12-06). The relabel is for long imported file names.
    const hw = hardwareLine(own.name && (p.name == null || p.name === "") ? { ...p, name: own.name } : p, raw);
    const hardware = hw.hardware || (!!lib && p.hardware !== false && p.hardware !== "false");
    if (hardware) hardwareKeys.add(key);
    parts[key] = {
      name: (p.name != null && p.name !== "" ? String(p.name) : lib?.designation ?? hw.name) + (cfg && !lib && !props[key]?.name ? ` (${cfg})` : ""),
      type: hardware ? "Hardware" : "Part",
      part_number: p.part_number ?? lib?.part_number ?? "",
      description: p.description ?? lib?.description ?? hw.description,
      material: linkedPart ? (own.material ?? (typeof p.material === "string" ? p.material : "")) : partMaterial(doc, base, p).material,
      made_by: own.made_by ? processLabel(own.made_by) : "",
      vendor: p.vendor ?? lib?.vendor ?? "",
      cost: Number(p.cost ?? lib?.cost ?? 0),
      mass: massEntered(p) ? Number(p.mass) : (lib?.mass ?? computed.mass?.[key] ?? computed.mass?.[base] ?? 0),
      purchased: p.purchased != null ? Boolean(p.purchased) : !!lib?.purchased || hardware,
      // Not a column: the tab's tooltip on a relabelled hardware line.
      ...(hw.original && !lib ? { original: hw.original } : {}),
    };
  }
  // Path drives (conveyor belts, chains): one purchased line each, with the belt's length or the chain's whole links.
  // Walk the root assembly and every visited sub-assembly so nested belts/chains appear in the BOM.
  const asmDefs = input0(tree);
  for (const { key: asmKeyId, source: asmSrc, instances: asmInsts } of tree.visited) {
    const asmDoc = asmKeyId === "root" ? doc : asmSrc ? docOf(asmSrc) : null;
    const tabId = asmKeyId === "root" ? asmId : asmSrc?.tab;
    if (!asmDoc || !tabId) continue;
    const targetInstances = asmDefs[asmKeyId]?.instances;
    if (!targetInstances) continue;
    const byId = Object.fromEntries(asmInsts.map((i) => [i.id, i as InstanceLike & { transform?: number[] }]));
    for (const raw of pathDrivesOf(collections(asmDoc, tabId))) {
      const pd = normalizePathDrive(raw);
      const key = asmKeyId === "root" ? `path:${pd.id}` : `path:${asmKeyId}/${pd.id}`;
      let r: Resolved | null = null;
      try {
        r = resolvePath(pd, (id) => byId[id]?.transform, (i) => (pd.nodes[i].instance && byId[pd.nodes[i].instance!]?.name) || pd.nodes[i].id);
      } catch {
        r = null;
      }
      const line = pathBomLine(pd, r);
      const p = props[key] ?? {};
      parts[key] = {
        name: p.name != null && p.name !== "" ? String(p.name) : line.name,
        type: "Hardware",
        part_number: p.part_number ?? "",
        description: p.description ?? line.description,
        material: typeof p.material === "string" ? p.material : pd.kind === "chain" ? "Steel" : "",
        made_by: "",
        vendor: p.vendor ?? "",
        cost: Number(p.cost ?? 0),
        mass: massEntered(p) ? Number(p.mass) : 0,
        purchased: p.purchased != null ? Boolean(p.purchased) : true,
        length_mm: Math.round(line.length * 10) / 10,
        ...(line.links != null ? { links: line.links } : {}),
      };
      hardwareKeys.add(key);
      targetInstances.push({ source: key, suppressed: !!pd.suppressed });
    }
  }
  // A sub-assembly's own line: its name, and the part number, cost or vendor the BOM gave it.
  // Omit `cost` when unset so gc-bom rolls up child part costs into the sub-assembly.
  for (const [k, a] of Object.entries(tree.assemblies)) {
    if (k === "root") continue;
    const p = props[k] ?? {};
    const hasCost = p.cost != null && p.cost !== "" && Number.isFinite(Number(p.cost));
    a.properties = { ...a.properties, type: "Assembly", ...(p.name ? { name: String(p.name) } : {}), part_number: p.part_number ?? "", description: p.description ?? "", vendor: p.vendor ?? "", ...(hasCost ? { cost: Number(p.cost) } : {}), purchased: Boolean(p.purchased ?? false) };
  }
  const input: BomInput = { root: "root", assemblies: tree.assemblies as BomInput["assemblies"], parts };
  const filter = settings.filter ?? "all";
  const byKind = filter === "hardware" || filter === "parts";
  // The other kind's lines are left out, with a reason gc-bom keeps in `excluded`.
  // Secondary sub-bodies of multi-body COTS STEP parts are always excluded so one board/connector = Qty 1.
  const exclusions = [
    ...[...cotsSubBodyKeys].map((key) => ({ key, reason: "sub-body of COTS component" })),
    ...(byKind
      ? Object.keys(parts)
          .filter((k) => !cotsSubBodyKeys.has(k) && hardwareKeys.has(k) !== (filter === "hardware"))
          .map((key) => ({ key, reason: filter === "hardware" ? "not hardware" : "hardware" }))
      : []),
  ];
  // gc-bom numbers only the lines it lists; number the left-out ones too, in
  // the order it would (first appearance), so numbers never depend on the filter.
  const item_numbers = { ...(settings.item_numbers ?? {}) };
  if (byKind) {
    let max = Math.max(0, ...Object.entries(item_numbers).filter(([k]) => !k.includes(" > ")).map(([, v]) => v));
    for (const k of input.assemblies.root.instances.filter((x) => !x.suppressed).map((x) => (x.configuration ? `${x.source}@${x.configuration}` : x.source))) {
      if (item_numbers[k] == null) item_numbers[k] = ++max;
    }
  }
  return {
    input,
    assembly: asmId!,
    ...(tree.warnings.length ? { warnings: tree.warnings } : {}),
    options: {
      view: settings.view ?? "flattened",
      filter: byKind ? "all" : filter,
      exclusions,
      // Hidden columns stay out of the table and the CSV alike; the item number always shows.
      columns: BOM_COLUMNS.filter((c) => c.key === "item" || !(settings.hidden_columns ?? []).includes(c.key)),
      item_numbers,
    },
  };
}
