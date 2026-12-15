/**
 * Weldments for agents and the app (R7-C): the profile library (standard
 * sizes from the gc-core catalogue, plus the Component's own profiles), the
 * members of every frame by part, name or segment, and the cut list with its
 * plates and weld table, as data and CSV. The Component's Cut list panel,
 * the BOM tab's cut list and the drawing's cut-list table read the same rows.
 *
 * Modelled on SolidWorks' weldment cut list (identical members grouped with
 * length, end angles and quantity).
 */
import type { ChangeInfo, EngineHost, ToolDef, ToolResult } from "./engine";
import { freeTablePosition, layoutProblems, type DrawingSheet } from "./drawingTools";
import { MATERIALS } from "./materials";
import { didYouMean, show, type JsonSchema } from "./schema";
import type { Feature, FeatureDef, Op, PartStudio, Region, RegenView, Seg, Vec3 } from "./types";
import { orderedFeatures } from "./types";

// ------------------------------------------------------------------ data

/** One frame member, cap or gusset as the rebuild reports it (gc-features `Member`). */
export interface MemberView {
  feature: string;
  /** Family key: `shs`, `2020`, `plate`… */
  profile: string;
  /** "SHS 40 × 40 × 3", "End cap". */
  label: string;
  /** Cut length (mm), tip to tip; a plate's largest size. */
  length: number;
  /** Degrees from square at each end. */
  angles: [number, number];
  kind?: "member" | "end_cap" | "gusset";
  designation?: string;
  /** The path ref the member follows (members) or the members a plate sits on. */
  segment?: string;
  index?: number;
  ends?: [Vec3, Vec3];
  trimmed_by?: string[];
}

export interface CutRow {
  /** "2020 extrusion", "SHS 40 × 40 × 3", "End cap". */
  profile: string;
  /** mm, rounded to 0.1. */
  length: number;
  /** Degrees from square at each end, smaller first. */
  angles: [number, number];
  quantity: number;
  /** The studio and parts in this row. */
  studio: string;
  parts: string[];
  /** Members, or plates (end caps and gussets with their thickness). */
  kind?: "member" | "end_cap" | "gusset";
  designation?: string;
  /** Cut-list properties (SolidWorks' MATERIAL and MASS), when the parts carry them. */
  material?: string;
  /** Mass of one piece, kg. */
  mass_kg?: number;
}

/** Per-part properties a cut list adds: material and one piece's mass. */
export type CutProps = (id: string) => { material?: string; mass_kg?: number } | undefined;

const r1 = (v: number) => Math.round(v * 10) / 10;

/** Members of the same profile, cut length and end cuts are one row, longest first. */
export function cutRows(studio: string, members: Record<string, MemberView>, names: (id: string) => string, props?: CutProps): CutRow[] {
  const rows = new Map<string, CutRow>();
  for (const [id, m] of Object.entries(members)) {
    const angles = [r1(m.angles[0]), r1(m.angles[1])].sort((a, b) => a - b) as [number, number];
    const kind = m.kind ?? "member";
    const p = props?.(id);
    const key = JSON.stringify([m.label, m.designation ?? "", r1(m.length), angles, kind, p?.material ?? ""]);
    const row = rows.get(key) ?? {
      profile: m.label, length: r1(m.length), angles, quantity: 0, studio, parts: [],
      ...(m.kind ? { kind } : {}), ...(m.designation ? { designation: m.designation } : {}),
      ...(p?.material ? { material: p.material } : {}), ...(p?.mass_kg != null ? { mass_kg: Math.round(p.mass_kg * 1000) / 1000 } : {}),
    };
    row.quantity++;
    row.parts.push(names(id));
    rows.set(key, row);
  }
  const order = (r: CutRow) => (r.kind === "end_cap" ? 1 : r.kind === "gusset" ? 2 : 0);
  return [...rows.values()].sort((a, b) => order(a) - order(b) || a.profile.localeCompare(b.profile) || b.length - a.length);
}

/** "45° / 45°", "Square", "Square / 45°". */
export function cutText(angles: [number, number]): string {
  const one = (a: number) => (a < 0.05 ? "Square" : `${a}°`);
  return angles[0] === angles[1] ? (angles[0] < 0.05 ? "Square" : `${one(angles[0])} / ${one(angles[1])}`) : `${one(angles[0])} / ${one(angles[1])}`;
}

/** Total stock length per profile, mm (members only). */
export function stockTotals(rows: readonly CutRow[]): { profile: string; length: number }[] {
  const m = new Map<string, number>();
  for (const r of rows) if (!r.kind || r.kind === "member") m.set(r.profile, (m.get(r.profile) ?? 0) + r.length * r.quantity);
  return [...m].map(([profile, length]) => ({ profile, length: r1(length) }));
}

const csvCell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** CSV of the cut list (profile, length, cut angles, quantity, parts). */
export function cutCsv(rows: readonly CutRow[]): string {
  return ["Profile,Length (mm),Cut angles,Qty,Parts", ...rows.map((r) => [csvCell(r.kind && r.kind !== "member" && r.designation ? `${r.profile} ${r.designation}` : r.profile), r.length, csvCell(r.kind && r.kind !== "member" ? "Plate" : cutText(r.angles)), r.quantity, csvCell(r.parts.join("; "))].join(","))].join("\n");
}

/** One weld of the weld table: two parts, fillet size, total length. */
export interface WeldRow {
  feature: string;
  between: [string, string];
  size_mm: number;
  length_mm: number;
  beads: number;
  butt_seam_mm: number;
  volume_mm3: number;
}

/** The weld table of a rebuild: every weld bead feature's welds. */
export function weldRows(view: RegenView | null, ps: PartStudio): WeldRow[] {
  if (!view) return [];
  const out: WeldRow[] = [];
  for (const f of orderedFeatures(ps)) {
    if (f.kind !== "weld_bead") continue;
    const data = (view.features[f.id] as { data?: { welds?: Omit<WeldRow, "feature">[] } } | undefined)?.data;
    for (const w of data?.welds ?? []) out.push({ feature: f.name, between: w.between, size_mm: w.size_mm, length_mm: w.length_mm, beads: w.beads, butt_seam_mm: w.butt_seam_mm, volume_mm3: w.volume_mm3 });
  }
  return out;
}

export function weldCsv(rows: readonly WeldRow[]): string {
  return ["Weld,Between,Fillet (mm),Length (mm),Beads", ...rows.map((w) => [csvCell(w.feature), csvCell(w.between.join(" + ")), w.size_mm, w.length_mm, w.beads].join(","))].join("\n");
}

// ------------------------------------------------------------------ profile library

/** The Component collection of user profiles (gc-features `weld::LIBRARY`). */
export const PROFILE_LIBRARY = "weld_profiles";

export type ProfileLoop = { points: [number, number][] } | { circle: [number, number, number] };

export interface LibraryProfile {
  name: string;
  loops: ProfileLoop[];
  /** A sketch region the profile follows live (`region:<sketch>:<id>`). */
  region?: string;
  description?: string;
}

export interface ProfileFamily {
  /** The frame's `profile` value. */
  profile: string;
  label: string;
  /** The frame parameter that holds the size, and the sizes. */
  size_param?: string;
  sizes?: string[];
  default_size?: string;
}

/** Standard families and their sizes, read from the frame's catalogue entry. */
export function profileFamilies(catalog: readonly FeatureDef[]): ProfileFamily[] {
  const frame = catalog.find((d) => d.kind === "frame");
  const profile = frame?.params.find((p) => p.key === "profile");
  if (!frame || profile?.kind.type !== "choice") return [];
  return profile.kind.options.map(([key, label]) => {
    const size = frame.params.find((p) => p.kind.type === "choice" && p.visible_when?.[0] === "profile" && p.visible_when[1].length === 1 && p.visible_when[1][0] === key);
    if (!size || size.kind.type !== "choice") return { profile: key, label };
    return { profile: key, label, size_param: size.key, sizes: size.kind.options.map(([k]) => k), default_size: size.default.t === "choice" ? size.default.v : undefined };
  });
}

export function libraryProfiles(ps: PartStudio | undefined): LibraryProfile[] {
  return Object.values(ps?.collections?.[PROFILE_LIBRARY] ?? {}) as LibraryProfile[];
}

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "profile";

/** Points of a region's loop, arcs sampled (for the stored fallback of a live profile). */
function loopPoints(segs: Seg[]): [number, number][] {
  const out: [number, number][] = [];
  for (const s of segs) {
    if (s.type === "arc") {
      const a0 = Math.atan2(s.a[1] - s.center[1], s.a[0] - s.center[0]);
      let sweep = Math.atan2(s.b[1] - s.center[1], s.b[0] - s.center[0]) - a0;
      if (s.ccw && sweep <= 0) sweep += 2 * Math.PI;
      if (!s.ccw && sweep >= 0) sweep -= 2 * Math.PI;
      const n = Math.max(2, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * 64));
      for (let i = 0; i < n; i++) {
        const t = a0 + (sweep * i) / n;
        out.push([s.center[0] + s.r * Math.cos(t), s.center[1] + s.r * Math.sin(t)]);
      }
    } else out.push(s.a);
  }
  return out.map(([x, y]) => [Math.round(x * 1e6) / 1e6, Math.round(y * 1e6) / 1e6]);
}

const area = (p: [number, number][]) => p.reduce((s, a, i) => { const b = p[(i + 1) % p.length]; return s + a[0] * b[1] - b[0] * a[1]; }, 0) / 2;

/** Loops of a sketch region, outer first. */
export function regionLoops(r: Region): ProfileLoop[] {
  const one = (segs: Seg[]): ProfileLoop => {
    // A full circle comes out of region detection as two arcs of one entity.
    if (segs.length === 2 && segs.every((s) => s.type === "arc") && segs[0].entity === segs[1].entity) {
      const s = segs[0] as Extract<Seg, { type: "arc" }>;
      return { circle: [s.center[0], s.center[1], s.r] };
    }
    return { points: loopPoints(segs) };
  };
  return [one(r.outer.segs), ...r.holes.map((h) => one(h.segs))];
}

/** Why a profile's loops can't make a section, or null. */
export function checkLoops(loops: unknown): string | null {
  if (!Array.isArray(loops) || !loops.length) return "loops: give at least the outer loop";
  for (const [i, l] of loops.entries()) {
    const at = `loops[${i}]`;
    if (l && typeof l === "object" && "circle" in l) {
      const c = (l as { circle: unknown }).circle;
      if (!Array.isArray(c) || c.length !== 3 || !c.every((v) => typeof v === "number") || (c[2] as number) <= 0) return `${at}.circle: [cx, cy, r] with r > 0`;
      continue;
    }
    const pts = (l as { points?: unknown })?.points;
    if (!Array.isArray(pts) || pts.length < 3) return `${at}.points: at least three [x, y] points`;
    if (!pts.every((q) => Array.isArray(q) && q.length === 2 && q.every((v) => typeof v === "number" && Number.isFinite(v)))) return `${at}.points: every point is [x, y] in mm`;
    if (Math.abs(area(pts as [number, number][])) < 1e-6) return `${at}: the loop encloses no area`;
  }
  return null;
}

// ------------------------------------------------------------------ members

export interface MemberRow {
  ref: string;
  name: string;
  frame: string;
  kind: string;
  profile: string;
  designation?: string;
  segment?: string;
  index?: number;
  length_mm: number;
  angles_deg: [number, number];
  ends_mm?: [Vec3, Vec3];
  end_faces?: { start: string; end: string };
  trimmed_by?: string[];
}

/** Every member, cap and gusset of a rebuild, in tree then path order. */
export function memberRows(view: RegenView | null, ps: PartStudio): MemberRow[] {
  const members = (view as { members?: Record<string, MemberView> } | null)?.members ?? {};
  const names = new Map(view?.bodies.map((b) => [b.id, b.name]) ?? []);
  const named = (ps.collections?.parts ?? {}) as Record<string, { name?: string }>;
  const order = new Map(orderedFeatures(ps).map((f, i) => [f.id, i]));
  return Object.entries(members)
    .filter(([id]) => names.has(id))
    .sort(([a, x], [b, y]) => (order.get(x.feature) ?? 0) - (order.get(y.feature) ?? 0) || (x.index ?? 0) - (y.index ?? 0) || a.localeCompare(b))
    .map(([id, m]) => ({
      ref: `body:${id}`,
      name: named[id]?.name ?? names.get(id) ?? id,
      frame: ps.features[m.feature]?.name ?? m.feature,
      kind: m.kind ?? "member",
      profile: m.label,
      ...(m.designation ? { designation: m.designation } : {}),
      ...(m.segment ? { segment: m.segment } : {}),
      ...(m.index != null ? { index: m.index } : {}),
      length_mm: m.length,
      angles_deg: m.angles,
      ...(m.ends ? { ends_mm: m.ends } : {}),
      ...((m.kind ?? "member") === "member" ? { end_faces: { start: `face:${id}.start`, end: `face:${id}.end` } } : {}),
      ...(m.trimmed_by?.length ? { trimmed_by: m.trimmed_by.map((f) => ps.features[f]?.name ?? f) } : {}),
    }));
}

/** A member by ref, part name, segment ref or `<frame name> <n>`; with a message when it is not one. */
export function findMember(rows: readonly MemberRow[], key: string): { member?: MemberRow; error?: string } {
  const k = key.trim();
  const low = k.toLowerCase();
  const hit =
    rows.find((r) => r.ref === k || r.ref === `body:${k}`) ??
    rows.find((r) => r.name.toLowerCase() === low) ??
    rows.find((r) => r.segment === k) ??
    rows.find((r) => r.index != null && `${r.frame} ${r.index + 1}`.toLowerCase() === low);
  if (hit) return { member: hit };
  const hint = didYouMean(k, rows.map((r) => r.name));
  return { error: `${show(key)} is not a frame member${hint ? `; did you mean ${show(hint)}?` : ""}. Members: ${rows.slice(0, 12).map((r) => `${r.name} = ${r.ref}`).join(", ") || "none (add a frame first)"}` };
}

// ------------------------------------------------------------------ tools

type Commit = (op: Op, change: ChangeInfo, extra?: Record<string, unknown>) => Promise<ToolResult>;

const o = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const s = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });

function studio(host: EngineHost): PartStudio {
  const t = host.doc().tabs[host.tabId()];
  if (!t || t.kind.type !== "part_studio") throw new Error("not a Component");
  return t.kind;
}

/** Cut list of the working rebuild: rows, plates, welds, totals and CSV. */
export function cutListOf(view: RegenView | null, ps: PartStudio, studioName: string) {
  const members = (view as { members?: Record<string, MemberView> } | null)?.members ?? {};
  const names = new Map(view?.bodies.map((b) => [b.id, b.name]) ?? []);
  const named = (ps.collections?.parts ?? {}) as Record<string, { name?: string }>;
  const live = Object.fromEntries(Object.entries(members).filter(([id]) => names.has(id)));
  const parts = (ps.collections?.parts ?? {}) as Record<string, { material?: string; density?: number }>;
  const volumes = new Map(view?.bodies.map((b) => [b.id, b.volume]) ?? []);
  const props: CutProps = (id) => {
    const material = parts[id]?.material;
    const density = parts[id]?.density ?? (material ? MATERIALS[material] : undefined);
    const v = volumes.get(id);
    return { ...(material ? { material } : {}), ...(density && v ? { mass_kg: (v * density) / 1e6 } : {}) };
  };
  const rows = cutRows(studioName, live, (id) => named[id]?.name ?? names.get(id) ?? id, props);
  const welds = weldRows(view, ps);
  return {
    rows,
    stock: stockTotals(rows),
    welds,
    totals: {
      members: rows.filter((r) => !r.kind || r.kind === "member").reduce((n, r) => n + r.quantity, 0),
      plates: rows.filter((r) => r.kind && r.kind !== "member").reduce((n, r) => n + r.quantity, 0),
      weld_length_mm: Math.round(welds.reduce((n, w) => n + w.length_mm, 0) * 1000) / 1000,
      ...(rows.some((r) => r.mass_kg != null) ? { mass_kg: Math.round(Object.keys(live).reduce((n, id) => n + (props(id)?.mass_kg ?? 0), 0) * 1000) / 1000 } : {}),
    },
    csv: cutCsv(rows),
    ...(welds.length ? { weld_csv: weldCsv(welds) } : {}),
  };
}

export function weldTools(host: EngineHost, commit: Commit): ToolDef[] {
  const view = () => host.regen();
  const noKernel = () => (view() ? null : host.kernelReason?.() ?? "Nothing is rebuilt yet, so there are no members.");
  return [
    {
      name: "list_profiles",
      description:
        "The weldment profile library: standard families (T-slot 2020/2040/3030/4040, EN 10219 SHS/RHS/CHS, EN 10056 equal angles, UPE channels, IPE beams, flat bars) with every size, and this Component's own profiles. Use the profile and size values in add_frame (profile, and the family's size parameter, e.g. shs_size: \"40x40x3\"); a library profile is profile: \"custom\" with custom_profile: its name.",
      parameters: o({ family: { type: "string", description: "Only this family (a frame profile value, e.g. shs)" } }),
      async run(args) {
        const fam = profileFamilies(host.catalog());
        const want = typeof args.family === "string" ? args.family : null;
        if (want && !fam.some((f) => f.profile === want)) return { ok: false, error: `No profile family ${show(want)}; families: ${fam.map((f) => f.profile).join(", ")}` };
        const custom = libraryProfiles(studio(host)).map((p) => ({ name: p.name, loops: p.loops.length, ...(p.region ? { follows: p.region } : {}), ...(p.description ? { description: p.description } : {}) }));
        return { ok: true, families: want ? fam.filter((f) => f.profile === want) : fam, library: custom };
      },
    },
    {
      name: "add_profile",
      description:
        "Add a profile to this Component's weldment library, for frames (profile: \"custom\", custom_profile: name). Give its outline as loops in the profile plane (mm; outer loop first, then holes; the origin sits on the frame's segment unless a pierce point moves it), or a closed sketch region (region:<sketch>:<id>) that the profile then follows: change the sketch and every frame using it follows. Replaces a profile of the same name.",
      parameters: o(
        {
          name: s("Profile name, as frames will name it"),
          loops: { type: "array", description: "Outer loop first, then holes: {points: [[x, y], …]} or {circle: [cx, cy, r]}", items: { type: "object" } },
          region: s("A sketch region (region:<sketch id>:<region id>) to take the outline from and follow"),
          description: { type: "string", description: "Note for the cut list" },
        },
        ["name"],
      ),
      mutates: true,
      async run(args) {
        const ps = studio(host);
        const name = String(args.name).trim();
        let loops = args.loops as ProfileLoop[] | undefined;
        const region = typeof args.region === "string" ? args.region : undefined;
        if (region) {
          const m = /^region:([^:]+):(.+)$/.exec(region);
          const f = m ? ps.features[m[1]] : undefined;
          if (!m || !f || f.kind !== "sketch") return { ok: false, error: `${show(region)} is not a sketch region; create_sketch's result lists region refs` };
          const g = f.params.geometry?.t === "json" ? (f.params.geometry.v as Record<string, unknown>) : {};
          const construction = f.params.construction?.t === "json" && Array.isArray(f.params.construction.v) ? (f.params.construction.v as string[]) : [];
          const sk = { points: (g.points as never[]) ?? [], entities: (g.entities as never[]) ?? [], constraints: (g.constraints as never[]) ?? [] };
          const regions = host.regions(sk, construction);
          const r = regions.find((x) => x.id === m[2]);
          if (!r) return { ok: false, error: `${f.name} has no region ${show(m[2])}; its regions: ${regions.map((x) => `region:${f.id}:${x.id}`).join(", ") || "none"}` };
          loops = regionLoops(r);
        }
        if (!loops) return { ok: false, error: "Give loops (the outline in mm) or a region to take it from." };
        const bad = checkLoops(loops);
        if (bad) return { ok: false, error: bad };
        const entry: LibraryProfile = { name, loops, ...(region ? { region } : {}), ...(typeof args.description === "string" && args.description ? { description: args.description } : {}) };
        const existing = Object.entries(ps.collections?.[PROFILE_LIBRARY] ?? {}).find(([, v]) => (v as LibraryProfile).name === name);
        const id = existing?.[0] ?? slug(name);
        return commit({ op: "set_entry", tab: host.tabId(), collection: PROFILE_LIBRARY, id, value: entry as unknown as Record<string, unknown> }, { kind: "other", label: `${existing ? "Changed" : "Added"} profile ${name}` }, { profile: { name, loops: loops.length, ...(region ? { follows: region } : {}) } });
      },
    },
    {
      name: "delete_profile",
      description: "Remove a profile from this Component's weldment library. Refused while a frame uses it.",
      parameters: o({ name: s("Profile name") }, ["name"]),
      mutates: true,
      async run(args) {
        const ps = studio(host);
        const name = String(args.name);
        const hit = Object.entries(ps.collections?.[PROFILE_LIBRARY] ?? {}).find(([, v]) => (v as LibraryProfile).name === name);
        if (!hit) return { ok: false, error: `No library profile ${show(name)}; the library has ${libraryProfiles(ps).map((p) => p.name).join(", ") || "none"}` };
        const users = orderedFeatures(ps).filter((f: Feature) => f.kind === "frame" && f.params.profile?.v === "custom" && f.params.custom_profile?.v === name);
        if (users.length) return { ok: false, error: `${name} is used by ${users.map((f) => f.name).join(", ")}; change their profile first.` };
        return commit({ op: "set_entry", tab: host.tabId(), collection: PROFILE_LIBRARY, id: hit[0], value: null }, { kind: "other", label: `Removed profile ${name}` });
      },
    },
    {
      name: "list_members",
      description:
        "Frame members, end caps and gussets of this Component: each one's part ref (body:<frame>.m<k>), name, frame, profile, the segment it follows, cut length and end angles, end points, and its end faces (face:<id>.start / .end, for end caps). Filter by frame, or find one member by name, ref, segment ref (sline:… or curve:…) or \"<frame name> <n>\".",
      parameters: o({ frame: s("Only this frame (feature id or name)"), member: s("One member: ref, name, segment or \"Frame 1 3\"") }),
      async run(args) {
        const why = noKernel();
        if (why) return { ok: false, error: why };
        const ps = studio(host);
        let rows = memberRows(view(), ps);
        if (typeof args.frame === "string") {
          const f = orderedFeatures(ps).find((x) => x.id === args.frame || x.name.toLowerCase() === String(args.frame).toLowerCase());
          if (!f) return { ok: false, error: `No feature ${show(args.frame)}` };
          rows = rows.filter((r) => r.frame === f.name);
        }
        if (typeof args.member === "string") {
          const { member, error } = findMember(rows, args.member);
          return member ? { ok: true, member } : { ok: false, error };
        }
        return { ok: true, members: rows };
      },
    },
    {
      name: "cut_list",
      description:
        "The weldment cut list of this Component: identical members grouped (profile, cut length, end angles, quantity, parts), stock length per profile, end caps and gussets as plates, and the weld table (fillet size and length per pair of parts), with CSV text of each. path writes the cut-list CSV to a file on this machine.",
      parameters: o({ path: s("Write the cut-list CSV here (MCP: a local file path)") }),
      async run(args) {
        const why = noKernel();
        if (why) return { ok: false, error: why };
        const t = host.doc().tabs[host.tabId()];
        const list = cutListOf(view(), studio(host), t?.name ?? "Component");
        if (!list.rows.length) return { ok: true, ...list, note: "This Component has no frame members; add_frame makes them." };
        const write = (host as { writeFile?: (p: string, b: Uint8Array) => string }).writeFile;
        if (typeof args.path === "string") {
          if (!write) return { ok: false, error: "This assistant can't write files; use the csv text." };
          return { ok: true, ...list, written: write(args.path, new TextEncoder().encode(list.csv)) };
        }
        return { ok: true, ...list };
      },
    },
  ];
}

/** What a model needs beyond the catalogue to fill the weldment fields right. */
export const WELD_NOTES: Record<string, string> = {
  frame:
    "path: sketch lines (sline:…), 3D-sketch lines (curve:<sketch3d>:<line>) or straight edges; members are body:<frame id>.m<k> in path order, faces face:<id>.start/.end/.s<i>. profile: a family from list_profiles with its size parameter (shs → shs_size \"40x40x3\", ibeam → ibeam_size \"IPE 100\"); square_tube/round_tube/angle take size and wall; custom takes custom_profile. corner: miter, butt (earlier segment runs through), butt2, none. pierce: which profile point sits on the line. Members meeting away from their ends: trim_extend afterwards.",
  trim_extend:
    "members: frame members to trim (body:<frame>.m<k>; list_members). bound bodies: each boundary part trims the member end nearer to it, square to the face the member's axis meets (end_trim) or to the boundary's outside shape (cope); bound plane: one end, to that plane. gap leaves a weld gap. A coped member's cut length is the stock it is cut from.",
  end_cap: "faces: square member ends, face:<frame>.m<k>.start or .end (list_members gives them). outward adds thickness beyond the end; inward sits inside a tube's bore. inset shrinks the cap from the profile's outline; chamfer cuts its sharp corners.",
  gusset: "members: exactly two frame members that meet at a corner (body:<frame>.m<k>). d1 runs along the first, d2 along the second, from the inside corner. location: centred on the members' depth, or flush with one side.",
  weld_bead: "members: the parts to weld (frame members, caps, gussets); every touching pair gets fillet welds along concave corners; mitres and flush seams are listed as butt seams. size is the fillet leg. cut_list returns the weld table.",
};

// ------------------------------------------------------------------ drawings

/** A drawing's cut-list table (gc-drawing `bom_table`), as SolidWorks places a weldment cut list on a sheet. */
export function cutListAnnotation(rows: readonly CutRow[], id: string, position: [number, number], anchor: "top_left" | "top_right" | "bottom_left" | "bottom_right" = "top_right") {
  const angle = (r: CutRow, i: 0 | 1) => (r.kind && r.kind !== "member" ? "" : r.angles[i] < 0.05 ? "0" : `${r.angles[i]}°`);
  return {
    type: "bom_table",
    id,
    position,
    anchor,
    columns: [
      { key: "item", header: "ITEM", width: 12 },
      { key: "qty", header: "QTY", width: 12 },
      { key: "description", header: "DESCRIPTION", width: 52 },
      { key: "length", header: "LENGTH", width: 22 },
      { key: "angle1", header: "ANGLE 1", width: 18 },
      { key: "angle2", header: "ANGLE 2", width: 18 },
    ],
    rows: rows.map((r, i) => [String(i + 1), String(r.quantity), r.kind && r.kind !== "member" ? `${r.profile}, ${r.designation ?? "plate"}` : r.designation && !r.profile.includes(r.designation) ? `${r.profile}` : r.profile, r.kind && r.kind !== "member" ? "" : String(r.length), angle(r, 0), angle(r, 1)]),
  };
}

/** What the doc-level weldment tool needs from docEngine. */
export interface WeldDocContext {
  doc(): import("./types").Document;
  drawingTab(key: unknown): { tab?: import("./types").Tab; drawing?: { sheets: { id: string; name: string; views: { kind: { source?: { tab: string; configuration?: string | null } } }[]; annotations: { type: string; id: string }[]; [k: string]: unknown }[] }; error?: string };
  regenOf(tab: string, cfg?: string | null): Promise<RegenView | null>;
  drawingViews?(drawing: unknown, sheet: string | null, sources: unknown[]): Promise<{ views: Record<string, unknown> }>;
  commit(op: Op, label: string, extra?: Record<string, unknown>): Promise<ToolResult>;
  findStudio(key: unknown): { tab?: import("./types").Tab; error?: string };
}

export function weldDocTools(ctx: WeldDocContext): ToolDef[] {
  return [
    {
      name: "add_cut_list_table",
      description:
        "Put a Component's weldment cut list on a drawing sheet as a table (item, quantity, description, length, end angles), replacing the sheet's previous cut list. part_studio defaults to the one the sheet's views show.",
      parameters: o(
        {
          drawing: s("Drawing tab (id or name)"),
          part_studio: s("Component tab (id or name); default: the sheet's base view source"),
          configuration: s("Configuration of that Component"),
          sheet: s("Sheet id or name (default: the first)"),
          position: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2, description: "Corner of the table on the sheet, mm (default: 10 mm in from the top right)" },
          anchor: { type: "string", enum: ["top_left", "top_right", "bottom_left", "bottom_right"], description: "Which corner position is (default top_right)" },
        },
        ["drawing"],
      ),
      mutates: true,
      async run(args) {
        const { tab, drawing, error } = ctx.drawingTab(args.drawing);
        if (!tab || !drawing) return { ok: false, error: error ?? "no drawing" };
        const sheet = typeof args.sheet === "string" ? drawing.sheets.find((x) => x.id === args.sheet || x.name === args.sheet) : drawing.sheets[0];
        if (!sheet) return { ok: false, error: `No sheet ${show(args.sheet)}; sheets: ${drawing.sheets.map((x) => x.name).join(", ")}` };
        let studioId: string | undefined;
        let cfg: string | null = typeof args.configuration === "string" ? args.configuration : null;
        if (typeof args.part_studio === "string") {
          const f = ctx.findStudio(args.part_studio);
          if (!f.tab) return { ok: false, error: f.error ?? "no Component" };
          studioId = f.tab.id;
        } else {
          const src = sheet.views.map((v) => v.kind.source).find((x) => x?.tab);
          studioId = src?.tab;
          cfg = cfg ?? src?.configuration ?? null;
        }
        if (!studioId) return { ok: false, error: "The sheet has no view of a Component; give part_studio." };
        const st = ctx.doc().tabs[studioId];
        if (!st || st.kind.type !== "part_studio") return { ok: false, error: `${show(studioId)} is not a Component` };
        const view = await ctx.regenOf(studioId, cfg);
        if (!view) return { ok: false, error: "Cut lists need a Thrivima server with a geometry kernel." };
        const list = cutListOf(view, st.kind, st.name);
        if (!list.rows.length) return { ok: false, error: `${st.name} has no frame members; add a frame there first.` };
        const sample = cutListAnnotation(list.rows, "cut_list", [0, 0], "top_right");
        const tableW = sample.columns.reduce((s, c) => s + c.width, 0);
        const tableH = 6 * (sample.rows.length + 1);
        const std = ((tab.kind as { collections?: { settings?: { main?: { standard?: unknown } } } }).collections?.settings?.main?.standard) ?? "iso";
        const sources = [...new Map(sheet.views.map((v) => v.kind.source).filter((s): s is { tab: string; configuration?: string | null } => !!s).map((s) => [`${s.tab}:${s.configuration ?? ""}`, { document: ctx.doc().id, ...s }])).values()];
        const geo = ((await ctx.drawingViews?.(drawing, sheet.id, sources)) ?? { views: {} }) as import("./drawingTools").DrawingGeometry;
        let position: [number, number];
        let anchor: "top_left" | "top_right" | "bottom_left" | "bottom_right";
        if (Array.isArray(args.position)) {
          position = args.position as [number, number];
          anchor = (args.anchor as "top_left" | "top_right" | "bottom_left" | "bottom_right" | undefined) ?? "top_right";
        } else {
          const picked = freeTablePosition(sheet as unknown as DrawingSheet, geo, std, [tableW, tableH], "cut_list");
          if (picked) {
            position = picked.position;
            anchor = (args.anchor as "top_left" | "top_right" | "bottom_left" | "bottom_right" | undefined) ?? picked.anchor;
          } else {
            const sizes: Record<string, [number, number]> = { a4: [297, 210], a3: [420, 297], a2: [594, 420], a1: [841, 594], a0: [1189, 841], ansi_a: [279.4, 215.9], ansi_b: [431.8, 279.4], ansi_c: [558.8, 431.8], ansi_d: [863.6, 558.8], ansi_e: [1117.6, 863.6] };
            const size = sheet.size as string | { custom: { w: number; h: number } } | undefined;
            let [w, h] = typeof size === "object" && size ? [size.custom.w, size.custom.h] : sizes[String(size)] ?? [420, 297];
            if (sheet.landscape === false) [w, h] = [h, w];
            position = [w - 10, h - 10];
            anchor = (args.anchor as "top_right" | undefined) ?? "top_right";
          }
        }
        const ann = cutListAnnotation(list.rows, "cut_list", position, anchor);
        const next = { ...sheet, annotations: [...sheet.annotations.filter((a) => a.id !== "cut_list"), ann] };
        const problems = layoutProblems(next as unknown as DrawingSheet, geo, std);
        return ctx.commit(
          { op: "set_entry", tab: tab.id, collection: "sheets", id: sheet.id, value: next },
          `Added the cut list of ${st.name} to ${tab.name}`,
          {
            table: { rows: ann.rows.length, columns: ann.columns.map((c) => c.header), position, anchor },
            totals: list.totals,
            ...(problems.length ? { layout_warnings: problems.map((p) => p.message) } : {}),
          },
        );
      },
    },
  ];
}
