/**
 * Section view, as the document stores it: one active section per tab and a
 * list of named ones, in the tab's `section_views` collection. Every change
 * is one `set_entry` op (exact inverse, one undo step). It is view state: no
 * rebuild, mesh, STEP or URDF export reads this collection, so a section
 * never changes what is made or exported.
 *
 * Shared by the app (apps/web/src/section) and the MCP tools below, so a
 * section an agent sets is the one the Section panel shows.
 *
 * The plane: a source gives an origin and a unit normal (an origin axis, a
 * typed normal, or a flat face captured when it was picked). `offset` moves
 * the plane along that normal (mm). `flip` turns the plane round: the normal,
 * and so the offset's direction, reverse. The plane removes the half its
 * normal points into; `keep_other` keeps that half instead, without moving
 * the plane.
 */
import type { ChangeInfo, ToolDef, ToolResult } from "./engine";
import type { JsonSchema } from "./schema";
import type { Document, Op, Tab, Vec3 } from "./types";

export const SECTION_COLLECTION = "section_views";
/** The entry holding the section the tab shows now. */
export const ACTIVE_SECTION = "active";

export type SectionAxis = "x" | "y" | "z";

export type SectionSource =
  | { kind: "axis"; axis: SectionAxis }
  | { kind: "normal"; normal: Vec3; origin: Vec3 }
  /** A flat face, captured (world mm) when it was picked; `body` is its part or instance. */
  | { kind: "face"; ref: string; body?: string; origin: Vec3; normal: Vec3 };

export interface SectionSettings {
  source: SectionSource;
  /** mm along the source normal from its origin. */
  offset: number;
  flip: boolean;
  keep_other: boolean;
  cap: { on: boolean; hatch: boolean; opacity: number; color: "body" | [number, number, number] };
  /** "all", or the parts / instances the section cuts. */
  scope: { kind: "all" } | { kind: "bodies"; bodies: string[] };
  ghost: { on: boolean; opacity: number };
}

export interface ActiveSection extends SectionSettings {
  on: boolean;
}

export interface NamedSection {
  name: string;
  settings: SectionSettings;
}

export const GHOST_MIN = 0.1;
export const GHOST_MAX = 0.2;
/** How far the offset may go either way (mm): a typo of 1e9 should not lose the plane. */
export const OFFSET_LIMIT = 1e5;

export const DEFAULT_SECTION: SectionSettings = {
  source: { kind: "axis", axis: "x" },
  offset: 0,
  flip: false,
  keep_other: false,
  cap: { on: true, hatch: false, opacity: 1, color: "body" },
  scope: { kind: "all" },
  ghost: { on: false, opacity: 0.15 },
};

const AXES: Record<SectionAxis, Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const vec3 = (v: unknown): Vec3 | null => (Array.isArray(v) && v.length === 3 && v.every(finite) ? [v[0], v[1], v[2]] : null);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function unitVec(v: readonly number[]): Vec3 | null {
  const l = Math.hypot(v[0], v[1], v[2]);
  return Number.isFinite(l) && l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : null;
}

/** A source from stored or typed JSON, or null when it says nothing usable (a zero normal, an unknown axis). */
export function parseSource(v: unknown): SectionSource | null {
  if (!isObj(v)) return null;
  if (v.kind === "axis") return v.axis === "x" || v.axis === "y" || v.axis === "z" ? { kind: "axis", axis: v.axis } : null;
  const n = vec3(v.normal);
  const nu = n && unitVec(n);
  if (!nu) return null;
  const origin = vec3(v.origin) ?? [0, 0, 0];
  if (v.kind === "normal") return { kind: "normal", normal: nu, origin };
  if (v.kind === "face" && typeof v.ref === "string" && v.ref) return { kind: "face", ref: v.ref, ...(typeof v.body === "string" ? { body: v.body } : {}), origin, normal: nu };
  return null;
}

/** Settings from stored JSON: anything missing or malformed takes its default, so an older or hand-edited entry still shows. */
export function parseSection(v: unknown): SectionSettings {
  const o = isObj(v) ? v : {};
  const d = DEFAULT_SECTION;
  const cap = isObj(o.cap) ? o.cap : {};
  const ghost = isObj(o.ghost) ? o.ghost : {};
  const scope = isObj(o.scope) ? o.scope : {};
  const color = cap.color === "body" ? "body" : vec3(cap.color)?.map((c) => clamp(c, 0, 1)) as [number, number, number] | undefined;
  const bodies = Array.isArray(scope.bodies) ? scope.bodies.filter((b): b is string => typeof b === "string" && !!b) : [];
  return {
    source: parseSource(o.source) ?? d.source,
    offset: finite(o.offset) ? clamp(o.offset, -OFFSET_LIMIT, OFFSET_LIMIT) : 0,
    flip: o.flip === true,
    keep_other: o.keep_other === true,
    cap: {
      on: typeof cap.on === "boolean" ? cap.on : d.cap.on,
      hatch: cap.hatch === true,
      opacity: finite(cap.opacity) ? clamp(cap.opacity, 0, 1) : d.cap.opacity,
      color: color ?? "body",
    },
    scope: scope.kind === "bodies" && bodies.length ? { kind: "bodies", bodies } : { kind: "all" },
    ghost: { on: ghost.on === true, opacity: finite(ghost.opacity) ? clamp(ghost.opacity, GHOST_MIN, GHOST_MAX) : d.ghost.opacity },
  };
}

export function parseActive(v: unknown): ActiveSection | null {
  if (!isObj(v)) return null;
  return { ...parseSection(v), on: v.on === true };
}

/** The source's origin and unit normal, before flip and offset. */
export function sourceFrame(s: SectionSource): { origin: Vec3; normal: Vec3 } {
  if (s.kind === "axis") return { origin: [0, 0, 0], normal: AXES[s.axis] };
  return { origin: s.origin, normal: unitVec(s.normal) ?? [0, 0, 1] };
}

/**
 * The cutting plane as the view draws it: `normal` (unit) points into the
 * removed half, and a point p is cut away when normal · p > constant.
 * `at` is where the plane crosses the source's line (the source origin moved
 * by the offset), `facing` the plane's own direction after flip.
 */
export function sectionPlane(s: SectionSettings): { normal: Vec3; constant: number; at: Vec3; facing: Vec3 } {
  const f = sourceFrame(s.source);
  const n: Vec3 = s.flip ? [-f.normal[0], -f.normal[1], -f.normal[2]] : f.normal;
  const at: Vec3 = [f.origin[0] + n[0] * s.offset, f.origin[1] + n[1] * s.offset, f.origin[2] + n[2] * s.offset];
  const normal: Vec3 = s.keep_other ? [-n[0], -n[1], -n[2]] : n;
  const constant = normal[0] * at[0] + normal[1] * at[1] + normal[2] * at[2];
  // -0 reads oddly in a readout and in tests.
  return { normal: normal.map((c) => c + 0) as Vec3, constant: constant + 0, at, facing: n };
}

/** Which tab collections the section lives in. */
export const sectionEntries = (tab: Tab): Record<string, unknown> =>
  (("collections" in tab.kind ? (tab.kind.collections as Record<string, Record<string, unknown>> | undefined)?.[SECTION_COLLECTION] : undefined) ?? {}) as Record<string, unknown>;

export function activeSection(tab: Tab): ActiveSection | null {
  return parseActive(sectionEntries(tab)[ACTIVE_SECTION]);
}

export function namedSections(tab: Tab): { id: string; name: string; settings: SectionSettings }[] {
  return Object.entries(sectionEntries(tab))
    .filter(([id, v]) => id !== ACTIVE_SECTION && isObj(v) && typeof v.name === "string")
    .map(([id, v]) => ({ id, name: (v as { name: string }).name, settings: parseSection((v as { settings?: unknown }).settings) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const sectionOp = (tab: string, id: string, value: unknown | null): Op => ({ op: "set_entry", tab, collection: SECTION_COLLECTION, id, value });

/** Settings as stored: only what parseSection reads, nothing a caller passed through. */
export const storedSettings = (s: SectionSettings): SectionSettings => parseSection(JSON.parse(JSON.stringify(s)));

/** A sentence for a history entry or a tool's summary. */
export function describeSection(s: SectionSettings): string {
  const src = s.source.kind === "axis" ? `${s.source.axis.toUpperCase()} axis` : s.source.kind === "face" ? "a picked face" : `normal [${s.source.normal.map((v) => Math.round(v * 1000) / 1000).join(", ")}]`;
  const off = s.offset ? ` offset ${Math.round(s.offset * 1000) / 1000} mm` : "";
  const scope = s.scope.kind === "all" ? "everything" : `${s.scope.bodies.length} part${s.scope.bodies.length === 1 ? "" : "s"}`;
  return `Section on ${src}${off}${s.flip ? ", flipped" : ""}${s.keep_other ? ", other side kept" : ""}, cuts ${scope}`;
}

// ------------------------------------------------------------------ MCP tools

export interface SectionHost {
  doc(): Document;
  apply(op: Op, change: ChangeInfo): Promise<{ ok: true } | { ok: false; error: string }>;
  newId(prefix: string): string;
  readOnlyReason?(): string | null;
  findTab(doc: Document, key: unknown, type?: string | string[]): { tab?: Tab; error?: string };
  /** A face's plane (world mm) by ref, from the tab's rebuild; null when it is not a flat face there. */
  facePlane?(tab: string, ref: string): Promise<{ origin: Vec3; normal: Vec3; body?: string } | null>;
}

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const XYZ: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 } as JsonSchema;
const TAB: JsonSchema = { type: "string", minLength: 1, description: "Component or Assembly tab id or name; default the only one" };
const DRY: JsonSchema = { type: "boolean", description: "Validate and return the resulting state without saving it (default false)" };
const PLANE_PROPS: Record<string, JsonSchema> = {
  axis: { type: "string", enum: ["x", "y", "z"], description: "Cut across an origin axis (the plane through the origin square to it)" },
  normal: { ...XYZ, description: "Or a typed normal [x, y, z] (any length but zero)" } as JsonSchema,
  origin: { ...XYZ, description: "With normal: a point on the plane, mm (default the origin)" } as JsonSchema,
  face: { type: "string", minLength: 1, description: "Or a flat face ref (face:…, from find_faces); the plane is captured from it now" },
  offset: { type: "number", description: "mm along the normal from the source (negative goes the other way)" },
  flip: { type: "boolean", description: "Turn the plane round: the normal and the offset's direction reverse" },
  keep_other: { type: "boolean", description: "Keep the half the plane would remove, without moving the plane" },
};
const LOOK_PROPS: Record<string, JsonSchema> = {
  cap: { type: "boolean", description: "Fill the cut faces (default true)" },
  hatch: { type: "boolean", description: "Hatch the filled cut faces" },
  cap_opacity: { type: "number", minimum: 0, maximum: 1, description: "Opacity of the filled cut faces, 0 to 1" },
  cap_color: { description: '"body" (each part\'s own colour, the default) or [r, g, b] sRGB 0..1', anyOf: [{ type: "string", enum: ["body"] }, XYZ] } as JsonSchema,
  scope: { description: '"all" (default) or a list of part ids (Component) or instance ids (Assembly) to cut', anyOf: [{ type: "string", enum: ["all"] }, { type: "array", items: { type: "string", minLength: 1 }, minItems: 1 }] } as JsonSchema,
  ghost: { type: "boolean", description: "Draw the cut-away half faintly" },
  ghost_opacity: { type: "number", minimum: GHOST_MIN, maximum: GHOST_MAX, description: `Opacity of the ghosted half, ${GHOST_MIN} to ${GHOST_MAX}` },
};

/** What read_section_state (and the other tools) report. */
export function sectionState(tab: Tab): Record<string, unknown> {
  const active = activeSection(tab);
  return {
    tab: tab.id,
    on: !!active?.on,
    active: active ? { ...active, plane: planeReadout(active) } : null,
    named: namedSections(tab).map((n) => ({ id: n.id, name: n.name, ...n.settings })),
  };
}

const r4 = (n: number) => Math.round(n * 1e4) / 1e4;
function planeReadout(s: SectionSettings) {
  const p = sectionPlane(s);
  return { removes_along: p.normal.map(r4), constant: r4(p.constant), point: p.at.map(r4) };
}

/** The settings with the tool's arguments on top; an error when they contradict or name nothing. */
async function withArgs(host: SectionHost, tab: Tab, base: SectionSettings, a: Record<string, unknown>): Promise<{ settings?: SectionSettings; error?: string }> {
  const s: SectionSettings = JSON.parse(JSON.stringify(base));
  const given = ["axis", "normal", "face"].filter((k) => a[k] !== undefined);
  if (given.length > 1) return { error: `Give one plane source: ${given.join(" or ")}.` };
  if (a.origin !== undefined && a.normal === undefined) return { error: "origin goes with normal." };
  if (a.axis !== undefined) {
    const src = parseSource({ kind: "axis", axis: a.axis });
    if (!src) return { error: 'axis: "x", "y" or "z".' };
    s.source = src;
  } else if (a.normal !== undefined) {
    const src = parseSource({ kind: "normal", normal: a.normal, origin: a.origin });
    if (!src) return { error: "normal: three numbers, not all zero." };
    s.source = src;
  } else if (a.face !== undefined) {
    const ref = String(a.face);
    if (!host.facePlane) return { error: "Picking a face needs the model's geometry, which this session has none of: use axis or normal." };
    const f = await host.facePlane(tab.id, ref);
    if (!f) return { error: `${ref} is not a flat face of ${tab.name}: a section plane takes a planar face (find_faces with type "plane").` };
    s.source = { kind: "face", ref, ...(f.body ? { body: f.body } : {}), origin: f.origin, normal: unitVec(f.normal) ?? [0, 0, 1] };
  }
  if (a.offset !== undefined) {
    if (!finite(a.offset) || Math.abs(a.offset) > OFFSET_LIMIT) return { error: `offset: a number of mm within ±${OFFSET_LIMIT}.` };
    s.offset = a.offset;
  }
  if (a.flip !== undefined) s.flip = a.flip === true;
  if (a.keep_other !== undefined) s.keep_other = a.keep_other === true;
  if (a.cap !== undefined) s.cap.on = a.cap === true;
  if (a.hatch !== undefined) s.cap.hatch = a.hatch === true;
  if (a.cap_opacity !== undefined) {
    if (!finite(a.cap_opacity) || a.cap_opacity < 0 || a.cap_opacity > 1) return { error: "cap_opacity: 0 to 1." };
    s.cap.opacity = a.cap_opacity;
  }
  if (a.cap_color !== undefined) {
    const c = a.cap_color === "body" ? "body" : vec3(a.cap_color);
    if (!c || (c !== "body" && c.some((v) => v < 0 || v > 1))) return { error: 'cap_color: "body" or [r, g, b] with each 0 to 1.' };
    s.cap.color = c;
  }
  if (a.scope !== undefined) {
    if (a.scope === "all") s.scope = { kind: "all" };
    else if (Array.isArray(a.scope) && a.scope.length && a.scope.every((b) => typeof b === "string" && b)) {
      const unknown = unknownBodies(tab, a.scope as string[]);
      if (unknown.length) return { error: `No instance ${unknown.join(", ")} in ${tab.name}.` };
      s.scope = { kind: "bodies", bodies: [...new Set(a.scope as string[])] };
    } else return { error: 'scope: "all" or a list of part or instance ids.' };
  }
  if (a.ghost !== undefined) s.ghost.on = a.ghost === true;
  if (a.ghost_opacity !== undefined) {
    if (!finite(a.ghost_opacity) || a.ghost_opacity < GHOST_MIN || a.ghost_opacity > GHOST_MAX) return { error: `ghost_opacity: ${GHOST_MIN} to ${GHOST_MAX}.` };
    s.ghost.opacity = a.ghost_opacity;
  }
  return { settings: s };
}

/** In an assembly the scope names instances, which the document knows; part ids need a rebuild, so they are taken as given. */
function unknownBodies(tab: Tab, ids: string[]): string[] {
  if (tab.kind.type !== "assembly") return [];
  const inst = (tab.kind.collections?.instances ?? {}) as Record<string, unknown>;
  return ids.filter((id) => !inst[id.split("/")[0]]);
}

export function sectionTools(host: SectionHost): ToolDef[] {
  const tabOf = (key: unknown) => host.findTab(host.doc(), key, ["part_studio", "assembly"]);
  async function save(tab: Tab, op: Op, label: string, dry: boolean, extra: Record<string, unknown>): Promise<ToolResult> {
    if (dry) return { ok: true, status: "dry_run", summary: `${label} (not saved: dry run)`, ...extra };
    const reason = host.readOnlyReason?.();
    if (reason) return { ok: false, status: "refused", error: reason };
    const r = await host.apply(op, { kind: "other", label });
    if (!r.ok) return { ok: false, status: "failed", error: r.error };
    const now = host.doc().tabs[tab.id];
    return { ok: true, status: "applied", summary: label, ...extra, state: now ? sectionState(now) : null };
  }
  return [
    {
      name: "create_section_view",
      description:
        "Turn on a section (clipping) view of a Component or an Assembly: the parts stop at a plane, their cut faces are filled (optionally hatched), and what is cut away cannot be picked. The plane comes from an origin axis, a typed normal or a flat face, moved by offset (mm). View state only: saved with the tab, never in a mesh, STEP or URDF export. With name it is also saved as a named section view the Section panel can apply. dry_run returns the state without saving.",
      parameters: obj({ tab: TAB, ...PLANE_PROPS, ...LOOK_PROPS, name: { type: "string", minLength: 1, description: "Also save it as a named section view" }, dry_run: DRY }),
      mutates: true,
      async run(a) {
        const { tab, error } = tabOf(a.tab);
        if (!tab) return { ok: false, status: "invalid", error: error! };
        const base = activeSection(tab) ?? DEFAULT_SECTION;
        const { settings, error: e } = await withArgs(host, tab, base, a);
        if (!settings) return { ok: false, status: "invalid", error: e! };
        const active: ActiveSection = { ...storedSettings(settings), on: true };
        const ops: Op[] = [sectionOp(tab.id, ACTIVE_SECTION, active)];
        let named: { id: string; name: string } | null = null;
        if (typeof a.name === "string" && a.name.trim()) {
          const name = a.name.trim();
          const same = namedSections(tab).find((n) => n.name.toLowerCase() === name.toLowerCase());
          named = { id: same?.id ?? host.newId("section"), name };
          ops.push(sectionOp(tab.id, named.id, { name, settings: storedSettings(settings) }));
        }
        const label = `${describeSection(settings)}${named ? ` · saved as ${named.name}` : ""}`;
        return save(tab, ops.length === 1 ? ops[0] : { op: "batch", ops }, label, a.dry_run === true, { section: { ...active, plane: planeReadout(active) }, ...(named ? { named } : {}) });
      },
    },
    {
      name: "set_section_plane",
      description:
        "Move or turn the active section view's plane (axis, normal, face, offset, flip, keep_other) or change how it looks (cap, hatch, scope, ghost); what is not given stays. on: false turns the section off and keeps its settings; on: true turns it back on. Fails when the tab has no section yet (create_section_view). dry_run returns the state without saving.",
      parameters: obj({ tab: TAB, ...PLANE_PROPS, ...LOOK_PROPS, on: { type: "boolean", description: "Show (true) or hide (false) the section" }, apply_named: { type: "string", minLength: 1, description: "Apply a named section view (its id or name) first" }, dry_run: DRY }),
      mutates: true,
      async run(a) {
        const { tab, error } = tabOf(a.tab);
        if (!tab) return { ok: false, status: "invalid", error: error! };
        let base: SectionSettings | null = activeSection(tab);
        let on = activeSection(tab)?.on ?? false;
        if (typeof a.apply_named === "string") {
          const k = a.apply_named.trim().toLowerCase();
          const hit = namedSections(tab).find((n) => n.id === a.apply_named || n.name.toLowerCase() === k);
          if (!hit) return { ok: false, status: "invalid", error: `No named section view ${JSON.stringify(a.apply_named)} in ${tab.name}. Named: ${namedSections(tab).map((n) => n.name).join(", ") || "none yet"}.` };
          base = hit.settings;
          on = true;
        }
        if (!base) return { ok: false, status: "invalid", error: `${tab.name} has no section view yet: call create_section_view first.` };
        const { settings, error: e } = await withArgs(host, tab, base, a);
        if (!settings) return { ok: false, status: "invalid", error: e! };
        if (a.on !== undefined) on = a.on === true;
        const active: ActiveSection = { ...storedSettings(settings), on };
        const label = on ? describeSection(settings) : "Section view off";
        return save(tab, sectionOp(tab.id, ACTIVE_SECTION, active), label, a.dry_run === true, { section: { ...active, plane: planeReadout(active) } });
      },
    },
    {
      name: "read_section_state",
      description: "The section view of a Component or an Assembly: whether it is on, its settings and the resolved plane (removes_along: unit normal into the removed half; a point p is cut away when removes_along · p > constant), and the named section views.",
      parameters: obj({ tab: TAB }),
      async run(a) {
        const { tab, error } = tabOf(a.tab);
        if (!tab) return { ok: false, status: "invalid", error: error! };
        return { ok: true, status: "read", ...sectionState(tab) };
      },
    },
  ];
}

export const SECTION_TOOL_NAMES = ["create_section_view", "set_section_plane", "read_section_state"] as const;

/**
 * A mesh with the section's removed half cut away (no cap): triangles wholly in the removed half are dropped, and
 * those the plane crosses are trimmed at it, normals and colours carried along. For pictures drawn without the app's
 * clipping (capture_view): with a section on, they showed the whole outside, so an agent could not see inside an
 * assembly it had just sectioned (jet-engine run, 2026-12-06).
 */
export function clipToSection<M extends { positions: ArrayLike<number>; indices: ArrayLike<number>; normals?: ArrayLike<number> | null; colors?: ArrayLike<number> | null }>(
  m: M,
  plane: { normal: Vec3; constant: number },
): M {
  const P = m.positions, I = m.indices;
  const nv = Math.floor(P.length / 3);
  const N = m.normals && m.normals.length >= nv * 3 ? m.normals : null;
  const C = m.colors && m.colors.length >= nv * 3 ? m.colors : null;
  const [a, b, c] = plane.normal;
  const d = new Float64Array(nv);
  let anyCut = false, anyKept = false;
  for (let i = 0; i < nv; i++) {
    d[i] = a * P[i * 3] + b * P[i * 3 + 1] + c * P[i * 3 + 2] - plane.constant;
    if (d[i] > 0) anyCut = true;
    else anyKept = true;
  }
  if (!anyCut) return m;
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [];
  if (!anyKept) return { ...m, positions: new Float32Array(0), indices: new Uint32Array(0), ...(N ? { normals: new Float32Array(0) } : {}), ...(C ? { colors: new Float32Array(0) } : {}) };
  const kept = new Map<number, number>();
  const keep = (i: number) => {
    let k = kept.get(i);
    if (k === undefined) {
      k = pos.length / 3;
      kept.set(i, k);
      pos.push(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      if (N) nor.push(N[i * 3], N[i * 3 + 1], N[i * 3 + 2]);
      if (C) col.push(C[i * 3], C[i * 3 + 1], C[i * 3 + 2]);
    }
    return k;
  };
  // A point on edge i→j where it meets the plane, made once per edge.
  const crossed = new Map<string, number>();
  const meet = (i: number, j: number) => {
    const key = i < j ? `${i},${j}` : `${j},${i}`;
    let k = crossed.get(key);
    if (k === undefined) {
      const t = d[i] / (d[i] - d[j]);
      const lerp = (A: ArrayLike<number>) => [0, 1, 2].map((q) => A[i * 3 + q] + (A[j * 3 + q] - A[i * 3 + q]) * t);
      k = pos.length / 3;
      crossed.set(key, k);
      pos.push(...lerp(P));
      if (N) {
        const n = lerp(N), l = Math.hypot(n[0], n[1], n[2]) || 1;
        nor.push(n[0] / l, n[1] / l, n[2] / l);
      }
      if (C) col.push(...lerp(C));
    }
    return k;
  };
  for (let t = 0; t + 2 < I.length; t += 3) {
    const v = [I[t], I[t + 1], I[t + 2]];
    const inside = v.map((i) => d[i] <= 0);
    if (inside.every(Boolean)) {
      idx.push(keep(v[0]), keep(v[1]), keep(v[2]));
      continue;
    }
    if (!inside.some(Boolean)) continue;
    // Walk the triangle's edges in order, keeping inside corners and adding the crossings: a triangle or a quad.
    const poly: number[] = [];
    for (let e = 0; e < 3; e++) {
      const i = v[e], j = v[(e + 1) % 3];
      if (inside[e]) poly.push(keep(i));
      if (inside[e] !== inside[(e + 1) % 3]) poly.push(meet(i, j));
    }
    for (let k = 1; k + 1 < poly.length; k++) idx.push(poly[0], poly[k], poly[k + 1]);
  }
  return {
    ...m,
    positions: new Float32Array(pos),
    indices: new Uint32Array(idx),
    ...(N ? { normals: new Float32Array(nor) } : {}),
    ...(C ? { colors: new Float32Array(col) } : {}),
  };
}

/** Whether the section cuts this part (Component: part id) or instance (Assembly: top-level instance id). */
export const sectionCuts = (s: SectionSettings, id: string): boolean => s.scope.kind === "all" || s.scope.bodies.includes(id);
