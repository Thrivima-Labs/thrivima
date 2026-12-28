/**
 * Unified Off-the-Shelf (COTS) component sourcing, engineering datasheet, and
 * 3D STEP import agent tools:
 *
 * - `search_cots_parts`: searches Tier 1 (built-in parametric library +
 *   engineering datasheets with requirement filters like bore_mm, min_radial_load_n,
 *   min_torque_nm, voltage_v) AND Tier 2 (live 16,800+ MIT-licensed STEP catalog
 *   via `/api/cots/search`).
 * - `get_cots_datasheet`: returns full engineering datasheet (envelope, ISO fits,
 *   load/speed/torque/electrical ratings, exact mounting hole coordinates, MPNs,
 *   and live `step.parts` attributes when a catalog part_id is given).
 * - `import_cots_part`: fetches a real 3D STEP (or public HTTPS STEP/IGES/STL)
 *   file via `POST /api/documents/{id}/cots/fetch`, creates or reuses a
 *   BOM-tagged COTS library Component tab (`collections.library.meta`), and
 *   places instances in an Assembly or Component in ONE undoable `batch` op.
 */
import type { ToolDef, ToolResult } from "../engine";
import { fileStem, importableParts, orthonormalize, planImport, type ImportAnalysisLike } from "../importPlan";
import type { JsonSchema } from "../schema";
import type { Document, Op, PartStudio, Tab } from "../types";
import { searchLibrary } from "./catalog";
import { lookupDatasheet, recommendDatasheets, type CotsDatasheet } from "./datasheets";
import type { M16 } from "./fasteners";
import { libraryMeta, type LibraryConfigInfo, type LibraryMeta } from "./meta";
import { IDENTITY, instanceName } from "./plan";
import { LIBRARY_VERSION } from "./types";

export interface ExternalCotsItem {
  id: string;
  name: string;
  description?: string;
  category?: string;
  family?: string;
  tags?: string[];
  aliases?: string[];
  standard?: string | null;
  attributes?: Record<string, unknown>;
  png_url?: string | null;
  glb_url?: string | null;
  page_url?: string | null;
  product_page?: string | null;
  byte_size?: number | null;
  sha256?: string | null;
  catalog?: string;
  license?: string;
}

export interface ExternalCotsSearchResponse {
  catalog?: { name?: string; license?: string; part_count?: number };
  total?: number;
  page?: number;
  page_size?: number;
  items: ExternalCotsItem[];
}

export interface CotsFetchResponse {
  hash: string;
  name: string;
  size: number;
  cached?: boolean;
  part?: ExternalCotsItem & { source_url?: string };
  analysis: ImportAnalysisLike & {
    summary?: { parts?: number; solids?: number; faces?: number; bbox?: [number[], number[]] | null };
    warnings?: string[];
    analyze_ms?: number;
  };
}

export interface VendorInspectResponse {
  url: string;
  vendor: string;
  blocked: boolean;
  is_direct_cad?: boolean;
  http_status?: number;
  reason?: string;
  guidance?: string;
  title?: string;
  description?: string;
  sku?: string | null;
  mpn?: string | null;
  brand?: string | null;
  price?: number | null;
  currency?: string | null;
  availability?: string | null;
  image_url?: string | null;
  cad_urls?: string[];
  datasheet_urls?: string[];
  specs?: Record<string, string>;
  text_excerpt?: string;
}

export interface VendorOfferItem {
  vendor: string;
  vendor_id: string;
  title: string;
  sku?: string | null;
  brand?: string | null;
  price?: number | null;
  currency?: string;
  in_stock: boolean;
  url: string;
  image_url?: string | null;
  description?: string;
}

export interface CotsPlatformInfo {
  id: string;
  slug: string;
  name: string;
  base_url: string;
  adapter: "step_parts" | "shopify" | "woocommerce" | "auto" | "url_only" | string;
  currency: string;
  region: string;
  enabled: boolean;
  builtin: boolean;
  last_test_ok?: boolean | null;
  last_test_adapter?: string | null;
  last_test_message?: string | null;
  last_tested_at?: number | null;
}

export interface CotsPlatformTestResponse {
  ok: boolean;
  supports_live_search: boolean;
  detected_adapter: string;
  latency_ms: number;
  query: string;
  sample_count: number;
  samples: { title?: string; sku?: string; price?: number; currency?: string; in_stock?: boolean; url?: string }[];
  message: string;
  platform?: CotsPlatformInfo | null;
}

export interface VendorSearchResponse {
  query: string;
  region?: string;
  currency?: string;
  vendors_queried?: string[];
  total: number;
  items: VendorOfferItem[];
  warnings?: string[];
}

export interface SimReadyIndexItem {
  id: string;
  name: string;
  oem: string;
  category: string;
  dataset: string;
  asset_path: string;
  commit: string;
  packaging_url: string;
  hf_url: string;
  base_resolve_url?: string;
}

export interface SimReadySearchResponse {
  catalog?: { name?: string; mirror?: string; space?: string; total_indexed?: number };
  total: number;
  page: number;
  page_size: number;
  oems: string[];
  categories: string[];
  items: SimReadyIndexItem[];
}

export interface SimReadyPhysicsMeta {
  converter?: string;
  up_axis?: string;
  meters_per_unit?: number;
  visual_meshes?: number;
  collision_meshes?: number;
  raw_triangles?: number;
  triangles?: number;
  bbox_mm?: { min: number[]; max: number[]; size: number[] };
  total_mass_kg?: number | null;
  has_articulation?: boolean;
  joints?: { name: string; kind: string; axis?: string; lower_limit?: number; upper_limit?: number; body0?: string; body1?: string }[];
  links?: { name: string; path?: string; mass_kg?: number; pos_mm?: number[] }[];
}

export interface SimReadyFetchResponse extends CotsFetchResponse {
  simready: {
    asset_id: string;
    package_id: string;
    oem: string;
    category: string;
    license: string;
    permissive_cache_ok: boolean;
    hf_url: string;
    usda_url?: string | null;
    thumbnail_url?: string | null;
    physics?: SimReadyPhysicsMeta;
  };
}

export interface CotsToolHost {
  doc(): Document;
  currentTab?(): string | null;
  newId(prefix: string): string;
  between(a: string | null, b: string | null): string;
  apply(
    op: Op,
    label: string,
    touched: { tab: string; configuration: string | null },
  ): Promise<{ ok: true; extra?: Record<string, unknown> } | { ok: false; error: string }>;
  readOnlyReason?(): string | null;
  kernelReason?(): string | null;
  /** Live external catalog search (`GET /api/cots/search`). Optional (local mode omits). */
  searchExternal?(params: { q?: string; category?: string; family?: string; page?: number; page_size?: number }): Promise<ExternalCotsSearchResponse>;
  /** Live external part detail (`GET /api/cots/parts/{part_id}`). Optional. */
  getExternalPart?(partId: string): Promise<ExternalCotsItem>;
  /** Inspect any public vendor product page (`POST /api/cots/inspect-url`). Optional. */
  inspectVendorUrl?(url: string): Promise<VendorInspectResponse>;
  /** Search live Indian electronics/robotics storefronts (`GET /api/cots/vendors/search`, Sharvi & Robocraze). Optional. */
  searchVendors?(params: { q: string; vendors?: string[]; limit?: number; in_stock_only?: boolean }): Promise<VendorSearchResponse>;
  /** Fetch & analyze a COTS STEP file into this document's blob store (`POST /api/documents/{id}/cots/fetch`). */
  fetchCots?(req: { part_id?: string; url?: string; file_name?: string; heal?: boolean }): Promise<CotsFetchResponse>;
  /** Search NVIDIA SimReady Central robotics & AI factory OpenUSD assets (`GET /api/cots/simready/search`). */
  searchSimReady?(params: { q?: string; oem?: string; category?: string; page?: number; page_size?: number }): Promise<SimReadySearchResponse>;
  /** Fetch & convert a pinned NVIDIA SimReady OpenUSD asset (`POST /api/documents/{id}/simready/fetch`). */
  fetchSimReady?(req: { asset_id: string; name?: string; allow_custom_license?: boolean; max_tris?: number }): Promise<SimReadyFetchResponse>;
  /** Resolve a connector on an assembly instance's face/edge for `onto` placement. */
  connectorOn?(
    assemblyTab: string,
    instance: string,
    ref: string,
    flip: boolean,
  ): Promise<
    | {
        instance: string;
        name: string;
        connector: { origin: number[]; x_axis: number[]; z_axis: number[]; ref: string; attach: Record<string, unknown> };
        world: M16;
      }
    | { error: string }
  >;
}

const Y_UP: M16 = [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1];
const AXES: Record<string, number[]> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

const rowMajor = (x: readonly number[], z: readonly number[], at: readonly number[]): M16 => {
  const zl = Math.hypot(z[0], z[1], z[2]) || 1;
  const zz = [z[0] / zl, z[1] / zl, z[2] / zl];
  const d = x[0] * zz[0] + x[1] * zz[1] + x[2] * zz[2];
  let xx = [x[0] - zz[0] * d, x[1] - zz[1] * d, x[2] - zz[2] * d];
  const xl = Math.hypot(xx[0], xx[1], xx[2]);
  xx = xl < 1e-9 ? (Math.abs(zz[2]) < 0.9 ? [zz[1], -zz[0], 0] : [1, 0, 0]) : [xx[0] / xl, xx[1] / xl, xx[2] / xl];
  const n = Math.hypot(xx[0], xx[1], xx[2]) || 1;
  xx = xx.map((v) => v / n);
  const yy = [zz[1] * xx[2] - zz[2] * xx[1], zz[2] * xx[0] - zz[0] * xx[2], zz[0] * xx[1] - zz[1] * xx[0]];
  return [xx[0], yy[0], zz[0], at[0], xx[1], yy[1], zz[1], at[1], xx[2], yy[2], zz[2], at[2], 0, 0, 0, 1];
};
const mul = (a: M16, b: M16): M16 => {
  const o = new Array(16).fill(0);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
  return o;
};
const rotZ = (deg: number): M16 => {
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t);
  return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
};
const rotAbout = (axis: readonly number[], deg: number): M16 => {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const [x, y, z] = [axis[0] / l, axis[1] / l, axis[2] / l];
  const t = (deg * Math.PI) / 180, c = Math.cos(t), s = Math.sin(t), k = 1 - c;
  return [c + x * x * k, x * y * k - z * s, x * z * k + y * s, 0, y * x * k + z * s, c + y * y * k, y * z * k - x * s, 0, z * x * k - y * s, z * y * k + x * s, c + z * z * k, 0, 0, 0, 0, 1];
};
const invRigid = (m: M16): M16 => {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
};

const str = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "string", minLength: 1, description, ...extra });

function compactDatasheet(d: CotsDatasheet) {
  return {
    id: d.id,
    name: d.name,
    category: d.category,
    ...(d.standard ? { standard: d.standard } : {}),
    envelope_mm: d.envelope_mm,
    ...(d.mass_g !== undefined ? { mass_g: d.mass_g } : {}),
    ...(d.mounting ? { mounting_pattern: d.mounting.pattern, screw: d.mounting.screw } : {}),
    insert_via: d.tier1
      ? { tool: "insert_standard_part", args: d.tier1, tier: "parametric" }
      : d.stepPartsId
        ? { tool: "import_cots_part", args: { part_id: d.stepPartsId }, tier: "step_catalog" }
        : { tool: "search_cots_parts", tier: "reference_datasheet" },
  };
}

function targetTab(doc: Document, target: string, tab: string | undefined, current: string | null): { id?: string; error?: string } {
  const tabs = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1));
  if (tab) {
    const t = tabs.find((x) => x.id === tab || x.name.toLowerCase() === tab.toLowerCase());
    if (!t) return { error: `No tab ${JSON.stringify(tab)}. Tabs: ${tabs.map((x) => `${x.name} (${x.kind.type})`).join(", ")}.` };
    if (target === "assembly" && t.kind.type !== "assembly") return { error: `${t.name} is a ${t.kind.type.replace("_", " ")}, not an assembly.` };
    if (target === "part_studio" && t.kind.type !== "part_studio") return { error: `${t.name} is a ${t.kind.type.replace("_", " ")}, not a Component.` };
    return { id: t.id };
  }
  const kind = target === "part_studio" ? "part_studio" : "assembly";
  const cur = current ? doc.tabs[current] : undefined;
  if (cur?.kind.type === kind && !libraryMeta(doc, cur.id)) return { id: cur.id };
  const of = tabs.filter((t) => t.kind.type === kind && !libraryMeta(doc, t.id));
  if (of.length === 1) return { id: of[0].id };
  if (!of.length) {
    return {
      error: kind === "assembly"
        ? "This document has no assembly: pass target \"part_studio\", or create an Assembly tab first (create_tab)."
        : "This document has no Component tab.",
    };
  }
  return { error: `This document has ${of.length} ${kind === "assembly" ? "assemblies" : "Components"}: name one with tab (${of.map((t) => t.name).join(", ")}).` };
}

/** Find an already-imported COTS library tab in this document for deduplication in assemblies & BOMs. */
export function findCotsTab(doc: Document, variantKey: string): Tab | undefined {
  return Object.values(doc.tabs)
    .filter((t) => {
      const m = libraryMeta(doc, t.id);
      return m?.family === "cots-step" && m.variant === variantKey;
    })
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))[0];
}

function bodyIdsOfCotsTab(tab: Tab): string[] {
  if (tab.kind.type !== "part_studio") return [];
  const ps = tab.kind as { collections?: { library?: Record<string, unknown> }; features: Record<string, { id: string; order: string }> };
  const stored = ps.collections?.library?.cots_bodies;
  if (Array.isArray(stored) && stored.every((x) => typeof x === "string")) return stored as string[];
  const first = Object.values(ps.features).sort((a, b) => (a.order < b.order ? -1 : 1))[0];
  return first ? [`${first.id}.p0`] : [];
}

/** Build the pure document ops to import a fetched/analyzed COTS STEP file into an assembly or Component. */
export function planCotsImport(opts: {
  doc: Document;
  fetched: CotsFetchResponse;
  variantKey: string;
  designation: string;
  description: string;
  standard?: string | null;
  sourceUrl?: string | null;
  vendor?: string | null;
  partNumber?: string | null;
  unitPrice?: number | null;
  currency?: string | null;
  massG?: number;
  simreadyUsdUrl?: string | null;
  simreadyAssetId?: string | null;
  simreadyLicense?: string | null;
  target: "assembly" | "part_studio";
  targetTabId: string;
  transforms: M16[];
  yUp: boolean;
  instanceLabel?: string;
  newId(prefix: string): string;
  between(a: string | null, b: string | null): string;
}): {
  ops: Op[];
  libraryTabId: string;
  createdTab: boolean;
  bodyIds: string[];
  instances: { id: string; name: string; part: string; transform: M16 }[];
  groups: { id: string; name: string; primary_instance: string; member_count: number }[];
} {
  const {
    doc, fetched, variantKey, designation, description, standard, sourceUrl,
    vendor, partNumber, unitPrice, currency, massG,
    simreadyUsdUrl, simreadyAssetId, simreadyLicense,
    target, targetTabId, transforms, yUp, instanceLabel, newId, between,
  } = opts;
  const tabs = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1));
  const ops: Op[] = [];

  if (target === "part_studio") {
    const planned = planImport({
      analysis: fetched.analysis,
      hash: fetched.hash,
      fileName: fetched.name,
      mode: "parts",
      heal: true,
      colors: true,
      documentId: doc.id,
      tabs,
      intoStudio: targetTabId,
      newId,
      between,
    });
    const inner = planned.op.op === "batch" ? planned.op.ops : [planned.op];
    return {
      ops: inner,
      libraryTabId: targetTabId,
      createdTab: false,
      bodyIds: planned.bodies.map((b) => b.part),
      instances: [],
      groups: [],
    };
  }

  // Assembly target: reuse existing COTS Component tab if this exact component was already imported!
  const existingTab = findCotsTab(doc, variantKey);
  let libraryTabId: string;
  let bodyIds: string[];
  let createdTab = false;

  if (existingTab) {
    libraryTabId = existingTab.id;
    bodyIds = bodyIdsOfCotsTab(existingTab);
    // If caller supplied new procurement metadata (vendor/SKU/unit_price/currency/vendor_url), update cfg: so BOM reflects it.
    if (vendor || partNumber || (typeof unitPrice === "number" && Number.isFinite(unitPrice) && unitPrice >= 0) || currency || sourceUrl) {
      const existingLib = ((existingTab.kind as { collections?: { library?: Record<string, unknown> } }).collections?.library ?? {});
      const prevCfg = (existingLib["cfg:"] ?? { designation, description }) as Record<string, unknown>;
      const nextCfg: Record<string, unknown> = {
        ...prevCfg,
        ...(vendor ? { vendor } : {}),
        ...(partNumber ? { part_number: partNumber } : {}),
        ...(typeof unitPrice === "number" && Number.isFinite(unitPrice) && unitPrice >= 0 ? { cost: unitPrice } : {}),
        ...(currency ? { currency } : {}),
        ...(sourceUrl ? { vendor_url: sourceUrl } : {}),
      };
      ops.push({ op: "set_entry", tab: libraryTabId, collection: "library", id: "cfg:", value: nextCfg });
    }
  } else {
    createdTab = true;
    const planned = planImport({
      analysis: fetched.analysis,
      hash: fetched.hash,
      fileName: fetched.name,
      mode: "parts",
      heal: true,
      colors: true,
      documentId: doc.id,
      tabs,
      newId,
      between,
    });
    libraryTabId = planned.studios[0];
    bodyIds = planned.bodies.map((b) => b.part);
    const inner = planned.op.op === "batch" ? planned.op.ops : [planned.op];
    // Rename created Component tab to clean COTS designation and attach BOM library metadata.
    const usedNames = new Set(tabs.map((t) => t.name));
    let cleanTabName = designation.slice(0, 64).trim() || fileStem(fetched.name);
    if (usedNames.has(cleanTabName)) {
      for (let i = 2; ; i++) {
        if (!usedNames.has(`${cleanTabName} ${i}`)) {
          cleanTabName = `${cleanTabName} ${i}`;
          break;
        }
      }
    }
    const meta: LibraryMeta = {
      family: "cots-step",
      variant: variantKey,
      version: LIBRARY_VERSION,
      designation,
      description,
      ...(standard ? { standard } : {}),
      source: sourceUrl || "step.parts (MIT)",
    };
    const cfgEntry: LibraryConfigInfo = {
      designation,
      description,
      ...(massG !== undefined ? { mass: massG / 1000 } : {}),
      ...(vendor ? { vendor } : {}),
      ...(partNumber ? { part_number: partNumber } : {}),
      ...(typeof unitPrice === "number" && Number.isFinite(unitPrice) && unitPrice >= 0 ? { cost: unitPrice } : {}),
      ...(currency ? { currency } : {}),
      ...(sourceUrl ? { vendor_url: sourceUrl } : {}),
    };
    for (const op of inner) {
      if (op.op === "create_tab" && op.tab.id === libraryTabId && op.tab.kind.type === "part_studio") {
        const ps = op.tab.kind as PartStudio & { type: "part_studio" };
        ops.push({
          ...op,
          tab: {
            ...op.tab,
            name: cleanTabName,
            kind: {
              ...ps,
              collections: {
                ...(ps.collections ?? {}),
                library: {
                  meta,
                  "cfg:": cfgEntry,
                  cots_bodies: bodyIds,
                  ...(fetched.part?.id ? { step_parts_id: fetched.part.id } : {}),
                  ...(sourceUrl ? { source_url: sourceUrl } : {}),
                  ...(simreadyUsdUrl ? { simready_usd_url: simreadyUsdUrl } : {}),
                  ...(simreadyAssetId ? { simready_asset_id: simreadyAssetId } : {}),
                  ...(simreadyLicense ? { simready_license: simreadyLicense } : {}),
                },
              },
            },
          },
        });
      } else {
        ops.push(op);
      }
    }
    // Also ensure parts have readable names if single-body.
    if (!bodyIds.length) {
      const partIdx = importableParts(fetched.analysis);
      const feat = inner.find((o) => o.op === "add_feature") as { feature?: { id: string } } | undefined;
      if (feat?.feature?.id && partIdx.length) {
        bodyIds = partIdx.map((k) => `${feat.feature!.id}.p${k}`);
      }
    }
  }

  // Place instances in the target assembly.
  const asmTab = doc.tabs[targetTabId];
  const asmColls = (asmTab?.kind as { collections?: Record<string, Record<string, { name?: string }>> })?.collections ?? {};
  const existingInsts = Object.values(asmColls.instances ?? {});
  const taken = existingInsts.map((i) => i.name ?? "").filter(Boolean);
  const takenGroups = Object.values(asmColls.groups ?? {}).map((g) => g.name ?? "").filter(Boolean);
  const instances: { id: string; name: string; part: string; transform: M16 }[] = [];
  const groups: { id: string; name: string; primary_instance: string; member_count: number }[] = [];
  let isFirstInEmpty = existingInsts.length === 0;
  const baseLabel = instanceLabel?.trim() || designation;

  for (const rawM of transforms) {
    const m = orthonormalize(yUp ? mul(rawM, Y_UP) : rawM);
    const copyInstIds: string[] = [];
    for (let bi = 0; bi < bodyIds.length; bi++) {
      const part = bodyIds[bi];
      const id = newId("i");
      const label = bodyIds.length > 1 ? `${baseLabel} · Part ${bi + 1}` : baseLabel;
      const name = instanceName(label, taken);
      taken.push(name);
      copyInstIds.push(id);
      instances.push({ id, name, part, transform: m });
      ops.push({
        op: "set_entry",
        tab: targetTabId,
        collection: "instances",
        id,
        value: {
          id,
          name,
          kind: "part",
          source: { document: doc.id, tab: libraryTabId, part, configuration: null },
          transform: m,
          fixed: isFirstInEmpty && bi === 0,
          suppressed: false,
          hidden: false,
        },
      });
    }
    // Multi-body STEP parts (e.g. Raspberry Pi Pico H with 16 solids, XT60 with 3 solids)
    // are automatically locked together in a RigidGroup so they move and mate as ONE unit!
    if (copyInstIds.length > 1) {
      const gId = newId("g");
      const groupName = instanceName(baseLabel, takenGroups);
      takenGroups.push(groupName);
      ops.push({
        op: "set_entry",
        tab: targetTabId,
        collection: "groups",
        id: gId,
        value: { id: gId, name: groupName, instances: copyInstIds, suppressed: false },
      });
      groups.push({ id: gId, name: groupName, primary_instance: copyInstIds[0], member_count: copyInstIds.length });
    }
    isFirstInEmpty = false;
  }

  return { ops, libraryTabId, createdTab, bodyIds, instances, groups };
}

export function cotsTools(host: CotsToolHost): ToolDef[] {
  return [
    {
      name: "search_cots_parts",
      description:
        "Search off-the-shelf (COTS) commercial components across BOTH: (1) built-in engineering datasheets & parametric ISO/NEMA/GT2/bearing library (with requirement filtering by bore_mm, max_od_mm, min_radial_load_n, min_rpm, min_torque_nm, voltage_v) AND (2) the live 16,800+ MIT-licensed STEP catalog (Raspberry Pi, Arduino, ESP32, MGN9/12/15 linear rails, fans, USB-C/XT60/IEC connectors, bearings, servos, enclosures, extrusions, brackets, hardware). Always check this before hand-modeling any standard commercial component. Results tell you whether to call insert_standard_part (parametric) or import_cots_part (real 3D STEP).",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {
          query: str('Component keywords, code, or function, e.g. "608 bearing", "Raspberry Pi 5", "MGN12H", "USB-C", "40mm fan", "XT60", "NEMA 17"'),
          category: {
            type: "string",
            enum: [
              "bearing", "motion", "motor", "electronics", "thermal", "connector", "power",
              "structure", "power-transmission", "fastener", "actuator", "enclosure", "mechanical-hardware", "spacer", "profile",
            ],
            description: "Optional category filter",
          },
          bore_mm: { type: "number", description: "Required shaft/bore diameter in mm (filters datasheets, e.g. 8 for 8 mm shaft bearings)" },
          max_od_mm: { type: "number", description: "Maximum outer diameter or width in mm" },
          max_width_mm: { type: "number", description: "Maximum bearing width or part height in mm" },
          min_radial_load_n: { type: "number", description: "Minimum dynamic radial load rating Cr in Newtons" },
          min_rpm: { type: "number", description: "Minimum grease limiting speed in RPM" },
          min_torque_nm: { type: "number", description: "Minimum holding/stall torque in N·m (motors & servos)" },
          voltage_v: { type: "number", description: "System supply voltage in V (e.g. 5, 12, 24)" },
          include_india_vendors: { type: "boolean", description: "Also search live Indian stores (Sharvi Electronics & Robocraze) for INR prices, stock, and buy links" },
          limit: { type: "integer", minimum: 1, maximum: 25, description: "Max external STEP catalog hits to return (default 6)" },
        },
      },
      async run(args): Promise<ToolResult> {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        const category = typeof args.category === "string" ? args.category : undefined;
        const limit = typeof args.limit === "number" ? Math.min(25, Math.max(1, Math.round(args.limit))) : 6;

        // 1. Engineering datasheet matches (supports numeric engineering constraints!).
        const datasheets = recommendDatasheets({
          query: query || undefined,
          category,
          bore_mm: typeof args.bore_mm === "number" ? args.bore_mm : undefined,
          max_od_mm: typeof args.max_od_mm === "number" ? args.max_od_mm : undefined,
          max_width_mm: typeof args.max_width_mm === "number" ? args.max_width_mm : undefined,
          min_radial_load_n: typeof args.min_radial_load_n === "number" ? args.min_radial_load_n : undefined,
          min_rpm: typeof args.min_rpm === "number" ? args.min_rpm : undefined,
          min_torque_nm: typeof args.min_torque_nm === "number" ? args.min_torque_nm : undefined,
          voltage_v: typeof args.voltage_v === "number" ? args.voltage_v : undefined,
          limit: 8,
        }).map(compactDatasheet);

        // 2. Tier 1 parametric library families matching text query.
        const parametricFamilies = query
          ? searchLibrary(query, null)
              .slice(0, 6)
              .map((f) => ({
                family: f.id,
                name: f.name,
                category: f.category,
                ...(f.standard ? { standard: f.standard } : {}),
                summary: f.summary,
                insert_via: { tool: "insert_standard_part", family: f.id },
              }))
          : [];

        // 3. Tier 2 live 16,800+ step.parts STEP catalog search.
        let external: { catalog: string; total: number; items: Record<string, unknown>[]; error?: string } | null = null;
        if (host.searchExternal) {
          // Map datasheet categories to step.parts categories where they align.
          const stepCatMap: Record<string, string> = {
            bearing: "bearing",
            motion: "motion",
            motor: "actuator",
            electronics: "electronics",
            thermal: "thermal",
            connector: "electronics",
            power: "electronics",
            structure: "profile",
            "power-transmission": "power-transmission",
            fastener: "fastener",
            actuator: "actuator",
            enclosure: "enclosure",
            "mechanical-hardware": "mechanical-hardware",
            spacer: "spacer",
            profile: "profile",
          };
          const extCat = category ? stepCatMap[category] : undefined;
          const extQuery = query || (typeof args.bore_mm === "number" && category === "bearing" ? `bearing ${args.bore_mm}mm` : "");
          if (extQuery || extCat) {
            try {
              const res = await host.searchExternal({
                ...(extQuery ? { q: extQuery } : {}),
                ...(extCat ? { category: extCat } : {}),
                page: 1,
                page_size: limit,
              });
              external = {
                catalog: `${res.catalog?.name ?? "step.parts"} (${res.catalog?.part_count ?? "16,800+"} STEP parts, MIT)`,
                total: res.total ?? res.items.length,
                items: res.items.slice(0, limit).map((it) => {
                  const ds = lookupDatasheet(it.id);
                  return {
                    part_id: it.id,
                    name: it.name,
                    category: it.category,
                    family: it.family,
                    ...(it.standard ? { standard: it.standard } : {}),
                    ...(it.byte_size ? { step_kb: Math.round(it.byte_size / 1024) } : {}),
                    ...(ds ? { datasheet_id: ds.id } : {}),
                  };
                }),
              };
            } catch (e) {
              external = {
                catalog: "step.parts",
                total: 0,
                items: [],
                error: `External STEP catalog unavailable right now: ${e instanceof Error ? e.message : String(e)}`,
              };
            }
          }
        }

        // 4. Optional live Indian storefront pricing & stock search (Sharvi Electronics & Robocraze).
        let indiaVendors: { region: string; total: number; items: Record<string, unknown>[]; warnings?: string[] } | null = null;
        if (args.include_india_vendors === true && query && host.searchVendors) {
          try {
            const vr = await host.searchVendors({ q: query, limit: Math.min(5, limit) });
            indiaVendors = {
              region: vr.region ?? "IN",
              total: vr.total,
              items: vr.items.map((o) => ({
                vendor: o.vendor,
                title: o.title,
                ...(o.sku ? { sku: o.sku } : {}),
                ...(typeof o.price === "number" ? { price: o.price, currency: o.currency ?? "INR" } : {}),
                in_stock: o.in_stock,
                url: o.url,
              })),
              ...(vr.warnings?.length ? { warnings: vr.warnings } : {}),
            };
          } catch (e) {
            indiaVendors = {
              region: "IN",
              total: 0,
              items: [],
              warnings: [e instanceof Error ? e.message : String(e)],
            };
          }
        }

        return {
          ok: true,
          ...(datasheets.length ? { datasheets } : {}),
          ...(parametricFamilies.length ? { parametric_library: parametricFamilies } : {}),
          ...(external ? { step_catalog: external } : {}),
          ...(indiaVendors ? { india_vendors: indiaVendors } : {}),
          ...(!datasheets.length && !parametricFamilies.length && !external?.items.length && !indiaVendors?.items.length
            ? { note: "No parts matched those exact constraints. Broaden query or relax numeric limits." }
            : { guidance: "Call get_cots_datasheet for exact mounting holes & fits, then insert_standard_part (parametric) or import_cots_part (real 3D STEP, passing vendor/sku/unit_price/currency/vendor_url when sourcing from a store)." }),
        };
      },
    },
    {
      name: "get_cots_datasheet",
      description:
        "Retrieve full engineering specifications for an off-the-shelf component: envelope dimensions, ISO 286 shaft/housing fits, dynamic/static load ratings, speed/torque/electrical limits, exact mounting hole pattern & [x, y] mm coordinates, enclosure cutout sizes, manufacturer part numbers (MPNs), and live step.parts catalog metadata when part_id is given.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {
          id: str('Datasheet id, part code, or name, e.g. "608", "bearing-608", "MGN12H", "NEMA 17 48mm", "Raspberry Pi 5", "fan-4010", "XT60"'),
          part_id: str('Canonical step.parts part_id from search_cots_parts, e.g. "raspberry_pi_5", "linearslide_mgn12h", "bearing_608zz"'),
        },
      },
      async run(args): Promise<ToolResult> {
        const id = typeof args.id === "string" ? args.id.trim() : "";
        const partId = typeof args.part_id === "string" ? args.part_id.trim() : "";
        if (!id && !partId) {
          return { ok: false, error: "Provide id (e.g. \"608\", \"MGN12H\", \"Raspberry Pi 5\") or part_id (from search_cots_parts)." };
        }
        const ds = lookupDatasheet(partId || id) ?? (id && partId ? lookupDatasheet(id) : undefined);
        let ext: ExternalCotsItem | null = null;
        let extError: string | undefined;
        const lookupStepId = partId || ds?.stepPartsId;
        if (lookupStepId && host.getExternalPart) {
          try {
            ext = await host.getExternalPart(lookupStepId);
          } catch (e) {
            extError = e instanceof Error ? e.message : String(e);
          }
        }
        if (!ds && !ext) {
          return {
            ok: false,
            error: `No datasheet or catalog part found for ${JSON.stringify(partId || id)}${extError ? ` (${extError})` : ""}. Try search_cots_parts first.`,
          };
        }
        return {
          ok: true,
          ...(ds ? { datasheet: ds } : {}),
          ...(ext
            ? {
                step_catalog_part: {
                  part_id: ext.id,
                  name: ext.name,
                  description: ext.description,
                  category: ext.category,
                  family: ext.family,
                  ...(ext.standard ? { standard: ext.standard } : {}),
                  ...(ext.attributes && Object.keys(ext.attributes).length ? { attributes: ext.attributes } : {}),
                  ...(ext.byte_size ? { step_kb: Math.round(ext.byte_size / 1024) } : {}),
                  ...(ext.png_url ? { preview_png: ext.png_url } : {}),
                  ...(ext.page_url ? { catalog_page: ext.page_url } : {}),
                  ...(ext.product_page ? { product_page: ext.product_page } : {}),
                  import_via: { tool: "import_cots_part", args: { part_id: ext.id } },
                },
              }
            : {}),
          ...(ds?.tier1 ? { parametric_insert: { tool: "insert_standard_part", args: ds.tier1 } } : {}),
        };
      },
    },
    {
      name: "import_cots_part",
      description:
        "Download and import a real off-the-shelf 3D STEP model (by part_id from search_cots_parts, or from a verified public https:// STEP/IGES/STL URL) into the document. In an assembly (default when one exists), creates or reuses a BOM-tagged purchased-hardware Component tab (so duplicate imports are counted accurately in the BOM) and places count instances at position/positions/onto in ONE undoable step. Returns exact geometry/bounds and any matching engineering datasheet mounting notes.",
      mutates: true,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {
          part_id: str('Canonical step.parts part_id from search_cots_parts, e.g. "raspberry_pi_5", "linearslide_mgn12h", "bearing_608zz"'),
          url: str("Direct public https:// URL to a STEP, IGES, or STL CAD file (if not using part_id)"),
          name: str("Display name for the imported component / instance(s)"),
          target: { type: "string", enum: ["assembly", "part_studio"], description: "Where to place it (default: assembly if one exists, else part_studio)" },
          tab: str("Specific Assembly or Component tab by id or name"),
          count: { type: "integer", minimum: 1, maximum: 50, description: "Assembly: number of instances (default 1)" },
          position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Assembly: [x, y, z] position in mm (default [0, 0, 0])" },
          spacing: { type: "number", description: "Assembly: spacing along +X between copies in mm (default 50)" },
          positions: { type: "array", minItems: 1, maxItems: 50, items: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 }, description: "Assembly: explicit [x, y, z] mm positions for each copy" },
          rotate: {
            type: "array",
            items: {
              type: "object",
              properties: { axis: { type: ["string", "array"], description: '"x", "y", "z" or [x, y, z]' }, deg: { type: "number" } },
              required: ["axis", "deg"],
              additionalProperties: false,
            },
            description: "Assembly: rotations in degrees about world axes through origin",
          },
          x_axis: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Assembly: world X direction of part" },
          z_axis: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Assembly: world Z direction of part" },
          transform: { type: "array", items: { type: "number" }, minItems: 16, maxItems: 16, description: "Assembly: full row-major 4×4 transform" },
          y_up: { type: "boolean", description: "Rotate +90° about X if the STEP file uses Y-up coordinates (default false)" },
          vendor: str('Optional supplier/vendor name stamped onto the BOM, e.g. "Robu.in", "Sharvi Electronics", "igus", "MISUMI"'),
          sku: str("Optional vendor SKU or manufacturer part number (MPN) stamped onto the BOM part_number column"),
          vendor_url: str("Optional vendor product page URL for procurement traceability"),
          unit_price: { type: "number", minimum: 0, description: "Optional unit price stamped onto the BOM cost column (e.g. from inspect_vendor_url)" },
          currency: str('Optional currency code for unit_price, e.g. "INR", "USD", "EUR"'),
          onto: {
            type: "object",
            additionalProperties: false,
            required: ["instance", "ref"],
            properties: {
              instance: str("Target instance id or name"),
              ref: str('Target face or edge ref ("face:…", "edge:…")'),
              flip: { type: "boolean" },
              angle: { type: "number" },
              offset: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 },
            },
            description: "Assembly: place onto a face/edge connector of another instance (count 1)",
          },
          fasten: { type: "boolean", description: "With onto: add a fastened mate (default true)" },
        },
      },
      async run(args): Promise<ToolResult> {
        const partId = typeof args.part_id === "string" ? args.part_id.trim() : "";
        const url = typeof args.url === "string" ? args.url.trim() : "";
        if (!!partId === !!url) {
          return { ok: false, error: "Provide either part_id (from search_cots_parts) or url (public https:// STEP/IGES/STL URL)." };
        }
        const ro = host.readOnlyReason?.();
        if (ro) return { ok: false, error: ro };
        const kernel = host.kernelReason?.();
        if (kernel) return { ok: false, error: `Importing 3D STEP COTS parts requires the geometry kernel: ${kernel}` };
        if (!host.fetchCots) {
          return { ok: false, error: "Off-the-shelf STEP import requires a connection to the Thrivima server." };
        }

        const doc = host.doc();
        const hasAssembly = Object.values(doc.tabs).some((t) => t.kind.type === "assembly");
        const target = (typeof args.target === "string" ? args.target : hasAssembly ? "assembly" : "part_studio") as "assembly" | "part_studio";
        const t = targetTab(doc, target, typeof args.tab === "string" ? args.tab : undefined, host.currentTab?.() ?? null);
        if (!t.id) return { ok: false, error: t.error! };

        // Fetch, verify, cache, store in document blobs, and analyze STEP on the server.
        let fetched: CotsFetchResponse;
        try {
          fetched = await host.fetchCots({
            ...(partId ? { part_id: partId } : { url }),
            ...(typeof args.name === "string" && args.name.trim() ? { file_name: `${args.name.trim().replace(/[^a-zA-Z0-9._ -]+/g, "_")}.step` } : {}),
            heal: true,
          });
        } catch (e) {
          return { ok: false, error: `Could not fetch COTS CAD file: ${e instanceof Error ? e.message : String(e)}` };
        }

        const partsCount = importableParts(fetched.analysis).length;
        if (!partsCount && !fetched.analysis.products.some((p) => p.solids + p.shells + p.faces > 0)) {
          return { ok: false, error: `The fetched file (${fetched.name}) contained no importable 3D geometry.` };
        }

        const ds = partId ? lookupDatasheet(partId) : undefined;
        const variantKey = partId ? `step.parts:${partId}` : `url:${fetched.hash}`;
        const designation =
          (typeof args.name === "string" && args.name.trim()) ||
          fetched.part?.name ||
          ds?.name ||
          fileStem(fetched.name);
        const description =
          fetched.part?.description ||
          ds?.summary ||
          `Off-the-shelf 3D STEP component (${fetched.name})`;
        const sourceUrl =
          (typeof args.vendor_url === "string" && args.vendor_url.trim()) ||
          fetched.part?.product_page ||
          fetched.part?.page_url ||
          fetched.part?.source_url ||
          (url || undefined);
        const vendor = typeof args.vendor === "string" && args.vendor.trim() ? args.vendor.trim() : undefined;
        const partNumber =
          (typeof args.sku === "string" && args.sku.trim()) ||
          (partId || undefined);
        const unitPrice = typeof args.unit_price === "number" && Number.isFinite(args.unit_price) ? args.unit_price : undefined;
        const currency = typeof args.currency === "string" && args.currency.trim() ? args.currency.trim() : undefined;

        // Compute assembly placement transforms (matching insert_standard_part semantics).
        const pts = Array.isArray(args.positions) ? (args.positions as number[][]) : null;
        const n = pts ? pts.length : typeof args.count === "number" ? args.count : 1;
        const at = Array.isArray(args.position) ? (args.position as number[]) : [0, 0, 0];
        const gap = typeof args.spacing === "number" ? args.spacing : 50;
        let base: M16 = [...IDENTITY];
        if (Array.isArray(args.transform)) {
          base = [...(args.transform as number[])];
        } else if (Array.isArray(args.z_axis) || Array.isArray(args.x_axis)) {
          const z = (args.z_axis as number[] | undefined) ?? [0, 0, 1];
          const x = (args.x_axis as number[] | undefined) ?? (Math.abs(z[2]) < 0.9 ? [z[1], -z[0], 0].map((v) => -v) : [1, 0, 0]);
          base = rowMajor(x, z, [0, 0, 0]);
        }
        for (const r of (args.rotate ?? []) as { axis: string | number[]; deg: number }[]) {
          const axis = typeof r.axis === "string" ? AXES[r.axis.toLowerCase().replace(/^[+-]/, "")] : r.axis;
          if (!axis) return { ok: false, error: `rotate: axis ${JSON.stringify(r.axis)} is not x, y, z or [x, y, z]` };
          base = mul(rotAbout(axis, r.deg), base);
        }
        let transforms: M16[] = Array.from({ length: n }, (_, i) => {
          const m = [...base];
          if (pts) {
            m[3] = pts[i][0];
            m[7] = pts[i][1];
            m[11] = pts[i][2];
          } else if (!Array.isArray(args.transform) || Array.isArray(args.position)) {
            m[3] = at[0] + i * gap;
            m[7] = at[1];
            m[11] = at[2];
          } else {
            m[3] += i * gap;
          }
          return m;
        });

        let onto: Awaited<ReturnType<NonNullable<CotsToolHost["connectorOn"]>>> | null = null;
        let localM: M16 = [...IDENTITY];
        const o = args.onto as { instance: string; ref: string; flip?: boolean; angle?: number; offset?: number[] } | undefined;
        if (o && target === "assembly") {
          if (n !== 1) return { ok: false, error: "onto places one part: leave count at 1." };
          if (!host.connectorOn) return { ok: false, error: "onto needs assembly geometry, which is not available here." };
          onto = await host.connectorOn(t.id, o.instance, o.ref, o.flip === true);
          if ("error" in onto) return { ok: false, error: `onto: ${onto.error}` };
          const off = o.offset ?? [0, 0, 0];
          localM = mul([1, 0, 0, off[0], 0, 1, 0, off[1], 0, 0, 1, off[2], 0, 0, 0, 1], rotZ(o.angle ?? 0));
          transforms = [mul(onto.world, localM)];
        }

        const plan = planCotsImport({
          doc,
          fetched,
          variantKey,
          designation,
          description,
          standard: fetched.part?.standard ?? ds?.standard,
          sourceUrl,
          vendor,
          partNumber,
          unitPrice,
          currency,
          massG: ds?.mass_g,
          target,
          targetTabId: t.id,
          transforms,
          yUp: args.y_up === true,
          instanceLabel: typeof args.name === "string" ? args.name : undefined,
          newId: host.newId,
          between: host.between,
        });

        const ops = [...plan.ops];
        if (target === "assembly" && onto && !("error" in onto) && args.fasten !== false && plan.instances.length > 0) {
          const ca = host.newId("c"), cb = host.newId("c"), mId = host.newId("m");
          const inv = invRigid(localM);
          const cbFrame = { origin: [inv[3], inv[7], inv[11]], x_axis: [inv[0], inv[4], inv[8]], z_axis: [inv[2], inv[6], inv[10]] };
          const mates = Object.keys(((doc.tabs[t.id]?.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.mates) ?? {}).length;
          ops.push(
            { op: "set_entry", tab: t.id, collection: "connectors", id: ca, value: { id: ca, instance: onto.instance, ...onto.connector } },
            { op: "set_entry", tab: t.id, collection: "connectors", id: cb, value: { id: cb, instance: plan.instances[0].id, ...cbFrame } },
            { op: "set_entry", tab: t.id, collection: "mates", id: mId, value: { id: mId, name: `Fastened ${mates + 1}`, kind: "fastened", a: ca, b: cb, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } },
          );
        }

        const label = `Imported COTS ${n > 1 && target === "assembly" ? `${n}× ` : ""}${designation}`;
        const applied = await host.apply({ op: "batch", ops }, label, { tab: plan.libraryTabId, configuration: null });
        if (!applied.ok) return { ok: false, error: applied.error };

        const bbox = fetched.analysis.summary?.bbox;
        const sizeMm = bbox
          ? [0, 1, 2].map((i) => Math.round((bbox[1][i] - bbox[0][i]) * 100) / 100)
          : undefined;

        const primarySet = plan.groups.length > 0 ? new Set(plan.groups.map((g) => g.primary_instance)) : null;
        const reportedInstances = (primarySet ? plan.instances.filter((i) => primarySet.has(i.id)) : plan.instances).map((i) => ({
          id: i.id,
          name: i.name,
          part: i.part,
          position_mm: [i.transform[3], i.transform[7], i.transform[11]].map((v) => Math.round(v * 1e4) / 1e4),
        }));

        return {
          ok: true,
          summary: label,
          designation,
          ...(partId ? { part_id: partId } : {}),
          blob_hash: fetched.hash,
          file_name: fetched.name,
          cached_on_server: !!fetched.cached,
          ...(bbox ? { step_bbox_mm: { min: bbox[0], max: bbox[1], size: sizeMm } } : {}),
          ...(target === "assembly"
            ? {
                library_tab: { id: plan.libraryTabId, created: plan.createdTab, reused: !plan.createdTab },
                assembly: { id: t.id, name: doc.tabs[t.id].name },
                instances: reportedInstances,
                ...(plan.groups.length > 0
                  ? {
                      sub_parts_per_copy: plan.bodyIds.length,
                      rigid_groups: plan.groups,
                      note: "Multi-body STEP automatically locked into a rigid group and counted as Qty 1 in BOM; move or mate only the primary instance.",
                    }
                  : {}),
              }
            : {
                part_studio: { id: t.id, name: doc.tabs[t.id].name },
                bodies: plan.bodyIds,
              }),
          ...(ds ? { datasheet_mounting: ds.mounting, datasheet_fits: ds.fits } : {}),
          ...(vendor || partNumber || unitPrice !== undefined
            ? {
                bom_metadata: {
                  ...(vendor ? { vendor } : {}),
                  ...(partNumber ? { part_number: partNumber } : {}),
                  ...(unitPrice !== undefined ? { cost: unitPrice, ...(currency ? { currency } : {}) } : {}),
                  ...(sourceUrl ? { vendor_url: sourceUrl } : {}),
                },
              }
            : {}),
          ...(sourceUrl ? { source_url: sourceUrl } : {}),
          ...(applied.extra ?? {}),
        };
      },
    },
    {
      name: "inspect_vendor_url",
      description:
        "Inspect any public vendor product page URL (Robu.in, Sharvi Electronics, Robocraze, Evelta, igus, MISUMI, DigiKey, Mouser, Pololu, Adafruit, Waveshare, or a direct .step/.stp/.iges/.stl URL). Extracts product name, SKU/MPN, brand, INR/USD price, stock status, specification tables, datasheet PDF links, and direct 3D CAD links, AND automatically matches the product against our parametric library, engineering datasheets, and 16,800+ STEP catalog. Pass the extracted vendor/sku/unit_price/vendor_url into import_cots_part (or set_bom_properties) so the BOM carries the exact vendor pricing and buy link. If no STEP exists, use the extracted dimensions and mounting specs to model an accurate parametric keep-out/mounting envelope.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["url"],
        properties: {
          url: str("Public https:// product page URL (e.g. Robu.in, Sharvi Electronics, igus, MISUMI, Pololu) or direct .step/.stp URL"),
          include_cad_match: { type: "boolean", description: "Automatically search parametric & 16k+ STEP catalogs for matching 3D geometry (default true)" },
        },
      },
      async run(args): Promise<ToolResult> {
        const url = typeof args.url === "string" ? args.url.trim() : "";
        if (!url) return { ok: false, error: "Provide a public https:// vendor product URL." };
        if (!host.inspectVendorUrl) {
          return { ok: false, error: "Vendor URL inspection requires a connection to the Thrivima server." };
        }
        let info: VendorInspectResponse;
        try {
          info = await host.inspectVendorUrl(url);
        } catch (e) {
          return { ok: false, error: `Could not inspect vendor URL: ${e instanceof Error ? e.message : String(e)}` };
        }
        if (info.blocked) {
          return {
            ok: true,
            blocked: true,
            vendor: info.vendor,
            url: info.url,
            ...(info.http_status ? { http_status: info.http_status } : {}),
            reason: info.reason ?? "The vendor site requires interactive verification or login.",
            guidance:
              info.guidance ??
              "Ask the user to copy-paste the product dimensions/specifications or attach the datasheet PDF or STEP file directly in chat.",
          };
        }

        const bomArgs = {
          ...(info.vendor ? { vendor: info.vendor } : {}),
          ...(info.mpn || info.sku ? { sku: info.mpn || info.sku || undefined } : {}),
          vendor_url: info.url,
          ...(typeof info.price === "number" ? { unit_price: info.price } : {}),
          ...(info.currency ? { currency: info.currency } : {}),
        };

        const wantMatch = args.include_cad_match !== false;
        const directCad = (info.cad_urls ?? []).map((cadUrl) => ({
          source: "vendor_page_cad",
          cad_url: cadUrl,
          import_via: {
            tool: "import_cots_part",
            args: { url: cadUrl, ...(info.title ? { name: info.title.slice(0, 80) } : {}), ...bomArgs },
          },
        }));

        // Build clean search keywords from MPN / SKU / title for automatic Tier 1 & Tier 2 CAD matching.
        const rawHint = [info.mpn, info.title].filter(Boolean).join(" ");
        const cleanQuery = rawHint
          .replace(/\b(buy|online|india|robu|sharvi|electronics|price|original|best|quality|with|for|and|the)\b/gi, " ")
          .replace(/[^a-zA-Z0-9.+ -]+/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        const shortQuery = cleanQuery.split(" ").slice(0, 5).join(" ");

        let datasheetMatches: ReturnType<typeof compactDatasheet>[] = [];
        let parametricMatches: Record<string, unknown>[] = [];
        let stepMatches: Record<string, unknown>[] = [];

        if (wantMatch && !info.is_direct_cad && shortQuery) {
          // Check direct lookup on MPN or known part tokens inside title first (e.g. "608", "MGN12H", "Raspberry Pi 5", "NEMA 17", "17HS4401", "XT60", "LM8UU", "SG90").
          const dsDirect =
            (info.mpn ? lookupDatasheet(info.mpn) : undefined) ??
            lookupDatasheet(shortQuery);
          const dsList = dsDirect ? [dsDirect] : recommendDatasheets({ query: shortQuery, limit: 4 });
          datasheetMatches = dsList.map(compactDatasheet);

          parametricMatches = searchLibrary(shortQuery, null)
            .slice(0, 4)
            .map((f) => ({
              family: f.id,
              name: f.name,
              category: f.category,
              insert_via: { tool: "insert_standard_part", family: f.id },
            }));

          if (host.searchExternal) {
            try {
              const ext = await host.searchExternal({ q: info.mpn || shortQuery, page: 1, page_size: 5 });
              stepMatches = ext.items.slice(0, 4).map((it) => ({
                part_id: it.id,
                name: it.name,
                category: it.category,
                ...(it.byte_size ? { step_kb: Math.round(it.byte_size / 1024) } : {}),
              }));
            } catch {
              /* external catalog optional */
            }
          }
        }

        const has3dMatch = directCad.length > 0 || stepMatches.length > 0 || datasheetMatches.some((d) => d.insert_via.tier !== "reference_datasheet") || parametricMatches.length > 0;

        return {
          ok: true,
          blocked: false,
          url: info.url,
          vendor: info.vendor,
          ...(info.is_direct_cad ? { is_direct_cad: true } : {}),
          ...(info.title ? { title: info.title } : {}),
          ...(info.description ? { description: info.description } : {}),
          ...(info.sku ? { sku: info.sku } : {}),
          ...(info.mpn ? { mpn: info.mpn } : {}),
          ...(info.brand ? { brand: info.brand } : {}),
          ...(typeof info.price === "number" ? { price: info.price, currency: info.currency ?? "USD" } : {}),
          ...(info.availability ? { availability: info.availability } : {}),
          ...(info.image_url ? { image_url: info.image_url } : {}),
          ...(info.specs && Object.keys(info.specs).length ? { specs: info.specs } : {}),
          ...(info.datasheet_urls?.length ? { datasheet_urls: info.datasheet_urls } : {}),
          ...(info.text_excerpt ? { text_excerpt: info.text_excerpt } : {}),
          bom_args: bomArgs,
          cad_matches: {
            ...(directCad.length ? { direct_vendor_cad: directCad } : {}),
            ...(datasheetMatches.length ? { datasheets: datasheetMatches } : {}),
            ...(parametricMatches.length ? { parametric_library: parametricMatches } : {}),
            ...(stepMatches.length ? { step_catalog: stepMatches } : {}),
          },
          guidance: has3dMatch
            ? "Use the best matching import_cots_part or insert_standard_part call above (passing bom_args so vendor, SKU, and price appear in the BOM)."
            : "No exact 3D STEP match was found in the catalog. Use the extracted specs/dimensions (or ask the user to attach the linked datasheet PDF if needed) to model an accurate parametric keep-out envelope with exact mounting holes in a new Component tab, then stamp vendor/SKU/cost with set_bom_properties.",
        };
      },
    },
    {
      name: "search_india_vendors",
      description:
        "Search all ENABLED off-the-shelf vendor platforms in the user's Platform Registry (built-in Sharvi Electronics WooCommerce Store API & Robocraze Shopify storefront, PLUS any custom vendor platforms the user added and toggled ON in the Platforms tab) for real-time INR/USD pricing, stock availability, SKUs, and direct buy URLs. Respects the user's ON/OFF platform toggles and automatically pairs offers with matching Tier 1 parametric parts and Tier 2 3D STEP models for BOM-tracked import.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["query"],
        properties: {
          query: str('Component to search across enabled vendor platforms, e.g. "Raspberry Pi 5", "NEMA 17", "MGN12H", "608 bearing", "MG996R", "XT60", "LM8UU"'),
          vendors: {
            type: "array",
            items: { type: "string", minLength: 1 },
            description: 'Optional platform slugs to filter by (e.g. ["sharvi", "robocraze"] or custom platform slug); default: all enabled platforms',
          },
          in_stock_only: { type: "boolean", description: "Only return items currently in stock (default false)" },
          max_price_inr: { type: "number", minimum: 0, description: "Optional maximum unit price in INR" },
          limit: { type: "integer", minimum: 1, maximum: 15, description: "Max items per store (default 5)" },
        },
      },
      async run(args): Promise<ToolResult> {
        const query = typeof args.query === "string" ? args.query.trim() : "";
        if (!query) return { ok: false, error: "Provide a search query." };
        if (!host.searchVendors) {
          return { ok: false, error: "Live India vendor search requires a connection to the Thrivima server." };
        }
        const vendors = Array.isArray(args.vendors) ? (args.vendors as string[]) : undefined;
        const limit = typeof args.limit === "number" ? Math.min(15, Math.max(1, Math.round(args.limit))) : 5;
        const inStockOnly = args.in_stock_only === true;
        const maxPrice = typeof args.max_price_inr === "number" ? args.max_price_inr : null;

        let res: VendorSearchResponse;
        try {
          res = await host.searchVendors({ q: query, vendors, limit, in_stock_only: inStockOnly });
        } catch (e) {
          return { ok: false, error: `India vendor search failed: ${e instanceof Error ? e.message : String(e)}` };
        }

        let offers = res.items ?? [];
        if (maxPrice !== null) {
          offers = offers.filter((o) => typeof o.price !== "number" || o.price <= maxPrice);
        }

        // Pair with compact Tier 1 datasheet/parametric and Tier 2 3D STEP candidates for this query.
        const ds = recommendDatasheets({ query, limit: 2 }).map((d) => ({
          id: d.id,
          name: d.name,
          envelope_mm: d.envelope_mm,
          insert_via: compactDatasheet(d).insert_via,
        }));
        let stepCandidates: { part_id: string; name: string }[] = [];
        if (host.searchExternal) {
          try {
            const ext = await host.searchExternal({ q: query, page: 1, page_size: 3 });
            stepCandidates = ext.items.slice(0, 3).map((it) => ({
              part_id: it.id,
              name: it.name,
            }));
          } catch {
            /* external STEP optional */
          }
        }

        const compactOffers = offers.map((o) => ({
          vendor: o.vendor,
          title: o.title,
          ...(o.sku ? { sku: o.sku } : {}),
          ...(typeof o.price === "number" ? { price: o.price } : {}),
          currency: o.currency ?? "INR",
          in_stock: o.in_stock,
          url: o.url,
        }));

        return {
          ok: true,
          query,
          region: "IN",
          currency: "INR",
          vendors_queried: res.vendors_queried ?? ["robocraze", "sharvi"],
          total: compactOffers.length,
          offers: compactOffers,
          ...(ds.length ? { matched_datasheets: ds } : {}),
          ...(stepCandidates.length ? { matched_step_models: stepCandidates } : {}),
          ...(res.warnings?.length ? { warnings: res.warnings } : {}),
          guidance:
            "Pass { vendor, sku, unit_price, currency, vendor_url } from an offer into import_cots_part (using a matched part_id) or insert_standard_part so the BOM records vendor, SKU, and price.",
        };
      },
    },
    {
      name: "search_simready_assets",
      description:
        "Search NVIDIA SimReady Central (Hugging Face / OpenUSD) — thousands of OEM simulation-ready robotics, gripper, sensor, and AI factory digital-twin assets (FANUC, Franka Robotics, Robotiq, Comau, Teradyne Robotics/UR, AGIBOT, DeepRobotics, e-con Systems, Vertiv, Trane, NVIDIA). Use this when building robot workcells, designing custom end-effectors/brackets around real robots or server racks, or populating Isaac Sim / MuJoCo factory scenes. Follow up with import_simready_asset.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: [],
        properties: {
          query: str('Keywords, robot model, OEM, or equipment name, e.g. "Franka", "Robotiq 2F-85", "FANUC", "Vertiv rack", "conveyor", "gripper"'),
          oem: str('Optional OEM filter, e.g. "Franka Robotics", "Robotiq", "FANUC", "Comau", "Vertiv", "NVIDIA"'),
          category: { type: "string", enum: ["robot", "gripper", "factory", "sensor", "furniture", "prop"], description: "Optional asset category filter" },
          limit: { type: "integer", minimum: 1, maximum: 20, description: "Max assets to return (default 8)" },
        },
      },
      async run(args): Promise<ToolResult> {
        if (!host.searchSimReady) {
          return { ok: false, error: "NVIDIA SimReady Central search requires a connection to the Thrivima server." };
        }
        const q = typeof args.query === "string" ? args.query.trim() : undefined;
        const oem = typeof args.oem === "string" ? args.oem.trim() : undefined;
        const category = typeof args.category === "string" ? args.category.trim() : undefined;
        const limit = typeof args.limit === "number" ? Math.min(20, Math.max(1, Math.round(args.limit))) : 8;
        try {
          const res = await host.searchSimReady({ q, oem, category, page: 1, page_size: limit });
          return {
            ok: true,
            catalog: `${res.catalog?.name ?? "NVIDIA SimReady Central"} (${res.catalog?.total_indexed ?? res.total} indexed OEM OpenUSD assets)`,
            total: res.total,
            oems: res.oems.slice(0, 20),
            items: res.items.slice(0, limit).map((it) => ({
              asset_id: it.id,
              name: it.name,
              oem: it.oem,
              category: it.category,
              hf_url: it.hf_url,
            })),
            guidance: "Call import_simready_asset { asset_id } to import the OpenUSD geometry + UsdPhysics metadata into an Assembly or Component (and preserve native OpenUSD references on export_usd).",
          };
        } catch (e) {
          return { ok: false, error: `SimReady Central search failed: ${e instanceof Error ? e.message : String(e)}` };
        }
      },
    },
    {
      name: "import_simready_asset",
      description:
        "Download and convert a pinned NVIDIA SimReady Central OpenUSD asset (by asset_id from search_simready_assets) into this document. Converts OpenUSD geometry + UsdPhysics metadata (mass, joints, bounding box) on the server (cached by SHA-256), stamps OEM/license/USD reference into the BOM library tab so export_usd emits native OpenUSD references for NVIDIA Isaac Sim / Omniverse, and places the asset cleanly in an Assembly or Component.",
      mutates: true,
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["asset_id"],
        properties: {
          asset_id: str('Canonical asset_id from search_simready_assets, e.g. "frankarobotics/simready-assets/fr3v2_1" or "Robotiq-Official/simready-assets/Robotiq_2F_85"'),
          name: str("Optional display name for the imported asset"),
          target: { type: "string", enum: ["assembly", "part_studio"], description: "Where to place it (default: assembly if one exists, else part_studio)" },
          tab: str("Specific Assembly or Component tab by id or name"),
          position: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Assembly: [x, y, z] position in mm (default [0, 0, 0])" },
          rotate: {
            type: "array",
            items: {
              type: "object",
              properties: { axis: { type: ["string", "array"] }, deg: { type: "number" } },
              required: ["axis", "deg"],
              additionalProperties: false,
            },
            description: "Assembly: rotations in degrees about world axes",
          },
          allow_custom_license: { type: "boolean", description: "Acknowledge and import an asset with a custom (non-CC-BY/Apache/MIT) OEM license" },
        },
      },
      async run(args): Promise<ToolResult> {
        const assetId = typeof args.asset_id === "string" ? args.asset_id.trim() : "";
        if (!assetId) return { ok: false, error: "Provide asset_id from search_simready_assets." };
        const ro = host.readOnlyReason?.();
        if (ro) return { ok: false, error: ro };
        const kernel = host.kernelReason?.();
        if (kernel) return { ok: false, error: `Importing SimReady OpenUSD assets requires the geometry kernel: ${kernel}` };
        if (!host.fetchSimReady) {
          return { ok: false, error: "NVIDIA SimReady import requires a connection to the Thrivima server." };
        }
        const doc = host.doc();
        const hasAssembly = Object.values(doc.tabs).some((t) => t.kind.type === "assembly");
        const target = (typeof args.target === "string" ? args.target : hasAssembly ? "assembly" : "part_studio") as "assembly" | "part_studio";
        const t = targetTab(doc, target, typeof args.tab === "string" ? args.tab : undefined, host.currentTab?.() ?? null);
        if (!t.id) return { ok: false, error: t.error! };

        let fetched: SimReadyFetchResponse;
        try {
          fetched = await host.fetchSimReady({
            asset_id: assetId,
            ...(typeof args.name === "string" && args.name.trim() ? { name: args.name.trim() } : {}),
            ...(args.allow_custom_license === true ? { allow_custom_license: true } : {}),
          });
        } catch (e) {
          return { ok: false, error: `Could not fetch SimReady asset: ${e instanceof Error ? e.message : String(e)}` };
        }

        const sr = fetched.simready;
        const designation = (typeof args.name === "string" && args.name.trim()) || fetched.part?.name || sr.asset_id;
        const at = Array.isArray(args.position) ? (args.position as number[]) : [0, 0, 0];
        let base: M16 = [...IDENTITY];
        for (const r of (args.rotate ?? []) as { axis: string | number[]; deg: number }[]) {
          const axis = typeof r.axis === "string" ? AXES[r.axis.toLowerCase().replace(/^[+-]/, "")] : r.axis;
          if (!axis) return { ok: false, error: `rotate: axis ${JSON.stringify(r.axis)} is not x, y, z or [x, y, z]` };
          base = mul(rotAbout(axis, r.deg), base);
        }
        base[3] = at[0];
        base[7] = at[1];
        base[11] = at[2];

        const massG = typeof sr.physics?.total_mass_kg === "number" && sr.physics.total_mass_kg > 0 ? sr.physics.total_mass_kg * 1000 : undefined;
        const plan = planCotsImport({
          doc,
          fetched,
          variantKey: `simready:${sr.asset_id}`,
          designation,
          description: `NVIDIA SimReady Central (${sr.oem}, ${sr.license})`,
          sourceUrl: sr.hf_url,
          vendor: sr.oem,
          partNumber: sr.package_id,
          massG,
          simreadyUsdUrl: sr.usda_url ?? null,
          simreadyAssetId: sr.asset_id,
          simreadyLicense: sr.license,
          target,
          targetTabId: t.id,
          transforms: [base],
          yUp: false,
          instanceLabel: designation,
          newId: host.newId,
          between: host.between,
        });

        const label = `Imported SimReady ${designation} (${sr.oem})`;
        const applied = await host.apply({ op: "batch", ops: plan.ops }, label, { tab: plan.libraryTabId, configuration: null });
        if (!applied.ok) return { ok: false, error: applied.error };

        return {
          ok: true,
          summary: label,
          simready: {
            asset_id: sr.asset_id,
            oem: sr.oem,
            license: sr.license,
            hf_url: sr.hf_url,
            ...(sr.usda_url ? { usda_url: sr.usda_url, export_usd_note: "Native OpenUSD reference preserved on export_usd for NVIDIA Isaac Sim / Omniverse." } : {}),
            ...(sr.physics ? { physics: sr.physics } : {}),
          },
          ...(target === "assembly"
            ? {
                library_tab: { id: plan.libraryTabId, created: plan.createdTab, reused: !plan.createdTab },
                assembly: { id: t.id, name: doc.tabs[t.id].name },
                instances: plan.instances.slice(0, 1).map((i) => ({
                  id: i.id,
                  name: i.name,
                  position_mm: [i.transform[3], i.transform[7], i.transform[11]].map((v) => Math.round(v * 1e4) / 1e4),
                })),
              }
            : {
                part_studio: { id: t.id, name: doc.tabs[t.id].name },
                bodies: plan.bodyIds,
              }),
        };
      },
    },
  ];
}
