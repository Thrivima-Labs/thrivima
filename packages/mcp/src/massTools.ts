/**
 * MCP `mass_properties`: the Mass properties panel's numbers for a Part
 * Studio's parts or an Assembly's instances, as the same JSON (the web app's
 * massprops/report.ts builds both). Each part's volume integrals are the
 * kernel's exact ones from the server's regenerate (`mass.inertia`, mm⁵ at
 * unit density); a body without them is integrated from its mesh. Densities
 * are read as the app reads them: the part's own, its material's, the BOM's
 * material, then (assembly) a library part's datasheet mass.
 */
import { partMaterial, partProperties, studioPart } from "@graphicad/ai-core/src/bomRows";
import { libraryInfo } from "@graphicad/ai-core/src/library/meta";
import type { Document, JsonSchema, ToolDef } from "@graphicad/ai-core";
import { decodeF32, decodeU32 } from "./host";
import type { Rest, ServerBody } from "./rest";

type V3 = [number, number, number];

// ------------------------------------------------------------------ the app's shared module, loaded by path

/** What this tool uses of apps/web/src/massprops (structural, so the typecheck does not walk into the app). */
interface MassItem { id: string; name: string; material?: string; density?: number; mass?: number; volume?: number; area?: number; com?: V3; unitInertia?: readonly number[]; source?: "brep" | "mesh" }
interface MassModules {
  report: {
    massReport(items: MassItem[], opts?: { support?: { support: V3[]; up?: V3 } | null; faces?: { ref: string; area: number; origin: V3; normal: V3 }[] }): Record<string, unknown>;
    roundedReport<T>(v: T): T;
  };
  rigid: { transformRigid(b: { mass: number; com: V3; inertia: number[] }, m: readonly number[]): { mass: number; com: V3; inertia: number[] } };
  stability: { lowestPoints(positions: ArrayLike<number>, transform: readonly number[] | null, up?: V3, tol?: number): V3[] };
  mesh: { meshMassProps(positions: ArrayLike<number>, indices: ArrayLike<number> | null, transform?: readonly number[]): { volume: number; com: V3; inertia: number[] } };
}
const WEB = new URL("../../../apps/web/src/massprops/", import.meta.url);
let mods: Promise<MassModules> | null = null;
const load = (f: string) => import(new URL(f, WEB).href);
const modules = (): Promise<MassModules> =>
  (mods ??= Promise.all([load("report.ts"), load("rigid.ts"), load("stability.ts"), load("mesh.ts")]).then(([report, rigid, stability, mesh]) => ({ report, rigid, stability, mesh }) as MassModules));

/** The published bundle has no apps/web beside it: scripts/entry.mjs hands the modules in. */
export function provideMassModules(m: MassModules): void {
  mods = Promise.resolve(m);
}

// ------------------------------------------------------------------ the tool

const UP: V3 = [0, 0, 1];
const CONTACT_TOL = 0.5;

/**
 * g/cm³ for a part with no density of its own, no material and no datasheet mass. 1.0 rather than a guess at
 * the material (1.24 for PLA, 2.7 for aluminium): it pretends to be no material, so mass_g reads as the volume
 * in cm³ and scales to any real one by multiplying, and a reader who skips the flags is off by the
 * material's density, not by a wrong material's. Every part weighed this way says so (`assumed_density`).
 */
export const DEFAULT_DENSITY = 1.0;

const list = (description: string): JsonSchema => ({ type: "array", items: { type: "string", minLength: 1 }, description });

interface InstanceLite { id: string; name: string; source: { document?: string; tab: string; part: string; configuration?: string | null }; transform: number[]; suppressed?: boolean }

export function massMcpTools(rest: Rest): ToolDef[] {
  return [{
    name: "mass_properties",
    description:
      "Mass properties as the Mass properties panel shows them, for a Component's parts or an Assembly's instances (the whole tab, or `items`): mass, volume, area, centre of mass, the inertia tensor about the centre of mass, principal moments I1 ≤ I2 ≤ I3 with their axes, radii of gyration, each part's share of the mass, the distance from the centre of mass to the origin (and, in a Component, to the largest planar face), and the tip-over stability: the support polygon on the ground (Z up), the margin from the centre of mass's ground point to its nearest edge, and the tip-over angle atan(margin / height). Units: g, mm, mm², mm³, g·mm² (products negated: Ixy = −∫xy dm), g/cm³; positions in the tab's frame (assembly coordinates for an assembly). A part with no density, material or datasheet mass is weighed at default_density (1.0 g/cm³ unless you pass one) and marked assumed_density: true; the reply's assumed_density_parts lists them. With default_density 0 they are counted in `unweighed` instead and the totals are `partial`.",
    parameters: {
      type: "object",
      properties: {
        document_id: { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" },
        branch: { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" },
        tab: { type: "string", minLength: 1, description: "Component or Assembly tab id or name; default the first Component" },
        items: list("Only these parts (Component: part ids or names) or instances (Assembly: instance ids or names); default all"),
        supports: list("Assembly: the instances it stands on (wheels, feet), ids or names; default the lowest points of the weighed instances"),
        default_density: { type: "number", minimum: 0, maximum: 30, description: `g/cm³ for parts with no density, material or datasheet mass (default ${DEFAULT_DENSITY}, so their mass in g is their volume in cm³; 1.24 for PLA, 2.7 for aluminium). Those parts say assumed_density: true. 0 assumes nothing: they are left unweighed and the totals partial` },
      },
      required: ["document_id"],
      additionalProperties: false,
    },
    async run(args) {
      const a = args as { document_id: string; branch?: string; tab?: string; items?: string[]; supports?: string[]; default_density?: number };
      const fallback = a.default_density ?? DEFAULT_DENSITY;
      const info = await rest.document(a.document_id);
      const branch = a.branch ?? info.default_branch ?? "main";
      const head = await rest.head(info.id, branch);
      const doc = head.doc;
      const tabs = Object.values(doc.tabs).sort((x, y) => (x.order < y.order ? -1 : x.order > y.order ? 1 : 0));
      const want = a.tab?.trim().toLowerCase();
      const tab = want ? tabs.find((t) => t.id === a.tab || t.name.toLowerCase() === want) : tabs.find((t) => t.kind.type === "part_studio");
      if (!tab) return { ok: false, error: a.tab ? `No tab ${JSON.stringify(a.tab)}; tabs: ${tabs.map((t) => `${t.name} (${t.id}, ${t.kind.type})`).join(", ")}.` : "This document has no Component tab." };
      const m = await modules();
      const props = partProperties(doc);
      const pick = <T extends { id: string; name?: string }>(all: T[], names: string[] | undefined): T[] | string => {
        if (!names?.length) return all;
        const out: T[] = [];
        for (const n of names) {
          const k = n.trim().toLowerCase();
          const hit = all.find((x) => x.id === n) ?? all.find((x) => (x.name ?? "").toLowerCase() === k);
          if (!hit) return `No ${JSON.stringify(n)} here; there are: ${all.map((x) => x.name ?? x.id).join(", ")}.`;
          out.push(hit);
        }
        return out;
      };
      const where = { document: { id: info.id, branch, tab: tab.id, tab_name: tab.name, kind: tab.kind.type } };

      if (tab.kind.type === "part_studio") {
        const regen = await rest.regenerate(info.id, branch, tab.id);
        if (regen.status === "not_configured") return { ok: false, error: "This Thrivima server has no geometry kernel configured, so parts cannot be measured." };
        const named = (regen.bodies ?? []).map((b) => ({ ...b, name: studioPart(doc, tab.id, b.id).name ?? b.name }));
        const bodies = pick(named.filter((b) => b.kind !== "surface"), a.items);
        if (typeof bodies === "string") return { ok: false, error: bodies };
        const items = bodies.map((b) => partItem(m, doc, tab.id, b, props, null)).filter((x): x is MassItem => !!x);
        const assumed = assumeDensity(items, fallback);
        const positions = bodies.map((b) => decodeF32(b.positions));
        let support = positions.flatMap((p) => m.stability.lowestPoints(p, null, UP, CONTACT_TOL));
        support = groundOnly(support);
        const faces = bodies.flatMap((b) => b.faces.flatMap((f) => (f.type === "plane" && f.area && f.origin && f.normal ? [{ ref: f.ref, area: f.area, origin: f.origin, normal: f.normal }] : [])));
        const report = m.report.massReport(items, { support: support.length ? { support, up: UP } : null, faces });
        return { ok: true, ...where, scope: a.items?.length ? "selection" : "all parts", ...withAssumed(m.report.roundedReport(report), assumed, fallback) };
      }

      if (tab.kind.type === "assembly") {
        const all = Object.values(((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.instances ?? {}) as Record<string, InstanceLite>).filter((i) => !i.suppressed);
        const scope = pick(all, a.items);
        if (typeof scope === "string") return { ok: false, error: scope };
        const supportsPicked = a.supports?.length ? pick(all, a.supports) : null;
        if (typeof supportsPicked === "string") return { ok: false, error: supportsPicked };
        // Each (tab, configuration) is rebuilt once however many instances use it.
        const regens = new Map<string, Promise<ServerBody[] | null>>();
        const bodiesOf = (t: string, cfg: string | null | undefined) => {
          const k = `${t}\u0001${cfg ?? ""}`;
          if (!regens.has(k)) regens.set(k, rest.regenerate(info.id, branch, t, cfg ? { configuration: cfg } : {}).then((r) => (r.status === "not_configured" ? null : r.bodies ?? [])));
          return regens.get(k)!;
        };
        const linked = (i: InstanceLite) => !!i.source.document && i.source.document !== info.id;
        const bodyFor = async (i: InstanceLite) => (linked(i) ? undefined : (await bodiesOf(i.source.tab, i.source.configuration))?.find((b) => b.id === i.source.part));
        const items: MassItem[] = [];
        const skipped: string[] = [];
        for (const i of scope) {
          const b = await bodyFor(i);
          const it = b && b.kind !== "surface" ? partItem(m, doc, i.source.tab, b, props, i) : null;
          if (it) items.push(it);
          else skipped.push(i.name);
        }
        let support: V3[] = [];
        for (const i of supportsPicked ?? scope) {
          const b = await bodyFor(i);
          if (b && b.kind !== "surface") support.push(...m.stability.lowestPoints(decodeF32(b.positions), i.transform, UP, CONTACT_TOL));
        }
        if (!supportsPicked) support = groundOnly(support);
        const assumed = assumeDensity(items, fallback);
        const report = m.report.massReport(items, { support: support.length ? { support, up: UP } : null });
        return {
          ok: true, ...where, scope: a.items?.length ? "selection" : "whole assembly", frame: "assembly",
          supports: supportsPicked ? supportsPicked.map((i) => i.name) : "lowest points",
          ...(skipped.length ? { not_counted: skipped, note: `${skipped.length} instance(s) have no solid this server can measure (surfaces, linked documents, missing parts).` } : {}),
          ...withAssumed(m.report.roundedReport(report), assumed, fallback),
        };
      }
      return { ok: false, error: `${tab.name} is a ${tab.kind.type} tab; mass properties are for Components and Assemblies.` };
    },
  }];
}

/** Gives every item with neither a density nor an entered mass the fallback density; their indices. */
function assumeDensity(items: MassItem[], fallback: number): Set<number> {
  const out = new Set<number>();
  if (!(fallback > 0)) return out;
  items.forEach((it, i) => {
    if (it.density != null && it.density > 0) return;
    if (it.mass != null && it.mass > 0) return;
    it.density = fallback;
    out.add(i);
  });
  return out;
}

/** The report with each part's `assumed_density` and, when any was assumed, which parts and at what density. */
function withAssumed<T extends Record<string, unknown>>(report: T, assumed: ReadonlySet<number>, fallback: number): T & Record<string, unknown> {
  const parts = (report.parts as Record<string, unknown>[] | undefined) ?? [];
  const tagged = parts.map((p, i) => ({ ...p, assumed_density: assumed.has(i) }));
  if (!assumed.size) return { ...report, parts: tagged, assumed: false };
  const names = parts.filter((_, i) => assumed.has(i)).map((p) => String(p.name));
  return {
    ...report,
    parts: tagged,
    assumed: true,
    assumed_density_g_cm3: fallback,
    assumed_density_parts: names,
    density_note: `${names.length} of ${parts.length} part(s) have no density, material or datasheet mass and were weighed at an assumed ${fallback} g/cm³ (assumed_density: true): their mass in g is their volume in cm³ times ${fallback}. Give them a material with set_part, or pass default_density (1.24 for PLA, 2.7 for aluminium; 0 to leave them unweighed).`,
  };
}

/** Of a part's lowest points, those on the ground (the lowest of all, within the contact tolerance). */
function groundOnly(points: V3[]): V3[] {
  if (!points.length) return points;
  const lo = Math.min(...points.map((p) => p[2]));
  return points.filter((p) => p[2] <= lo + CONTACT_TOL);
}

/** One body as a report item, placed by an instance (assembly) or as is (Component). */
function partItem(m: MassModules, doc: Document, tabId: string, b: ServerBody, props: Record<string, Record<string, unknown>>, inst: InstanceLite | null): MassItem | null {
  const key = `${tabId}:${b.id}`;
  const own = studioPart(doc, tabId, b.id);
  const mat = partMaterial(doc, key, props[key]);
  const pose = inst?.transform ?? null;
  let volume = b.mass?.volume, com: V3 | undefined, unit: number[] | undefined, source: MassItem["source"];
  if (b.mass?.inertia && b.mass.volume > 0) {
    const placed = pose ? m.rigid.transformRigid({ mass: b.mass.volume, com: b.mass.com, inertia: b.mass.inertia }, pose) : { com: b.mass.com, inertia: b.mass.inertia };
    com = placed.com;
    unit = placed.inertia;
    source = "brep";
  } else {
    const p = m.mesh.meshMassProps(decodeF32(b.positions), b.indices ? decodeU32(b.indices) : null, pose ?? undefined);
    if (!(p.volume > 0)) return null;
    volume ??= p.volume;
    com = p.com;
    unit = p.inertia;
    source = "mesh";
  }
  let density = own.density ?? mat.density ?? undefined;
  let material = mat.material || undefined;
  if (density == null && inst) {
    // A library part with no material: its datasheet mass (kg) over its volume, as the URDF export does.
    const kg = Number(props[key]?.mass) > 0 ? Number(props[key]?.mass) : libraryInfo(doc as never, inst.source.tab, inst.source.configuration)?.mass;
    if (kg && volume && volume > 0) {
      density = (kg * 1e6) / volume;
      material ??= "bought part";
    }
  }
  return { id: inst?.id ?? b.id, name: inst?.name ?? b.name, ...(material ? { material } : {}), ...(density != null ? { density } : {}), ...(volume != null ? { volume } : {}), ...(b.mass?.area != null ? { area: b.mass.area } : {}), ...(com ? { com } : {}), ...(unit ? { unitInertia: unit } : {}), ...(source ? { source } : {}) };
}
