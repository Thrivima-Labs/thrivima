/**
 * The joint vocabulary beyond mates and linear couplings: cams (a profile
 * pushing a follower), motion links (a joint driven along a recorded
 * table), as-built joints (from where two parts sit), reaching a pose with
 * the other joints free, and finding where a joint's sweep jams.
 *
 * The kinematics are gc-assembly's (cam.rs): the cam equation solves in the
 * core module like every mate; setting a cam up, its readouts and the
 * "demands X° at Y°" explanation run in the lazy gc_wasm_interference
 * module through `host.cams`. Each mutating tool is one op (one undo step)
 * and is solved before it is saved; one that cannot work is refused with the
 * reason and the angle.
 */
import {
  applyM,
  invRigid,
  mateKind,
  MATE_KINDS,
  norm,
  rotateM,
  round3,
  solverInput,
  solveWords,
  type AssemblyData,
  type AssemblySolve,
  type Connector,
  type Dof,
  type Instance,
  type M16,
  type Mate,
  type MateLimit,
  type Relation,
} from "./assembly";
import { animationsOf, coupledWith, jointMates, jointValues, type AsmToolContext } from "./assemblyTools";
import type { ToolDef } from "./engine";
import { didYouMean, show, type JsonSchema } from "./schema";
import { sketchFrameOn, usesProjectedOrigin } from "./sketchFrame";
import type { BodyView, Document, Feature, Frame, Op, RegenView, SEntity, SPoint, Tab, Vec3 } from "./types";

// ------------------------------------------------------------------ host

/** What these tools need beyond the assembly tools' context. */
export interface JointHostHooks {
  /** gc_wasm_interference `assembly_cam` on an assembly's solver input: `{ op: "setup" | "inspect" | "explain", … }`. */
  cams?(asm: unknown, request: unknown): Promise<unknown>;
  /** Overlap volumes of placed meshes (find_joint_limits' clash check). */
  interference?(meshes: { id: string; positions: ArrayLike<number>; indices: ArrayLike<number>; transform: M16 }[], pairs: [string, string][]): Promise<{ a: string; b: string; volume: number }[]>;
}

export interface JointToolContext extends AsmToolContext {
  host: AsmToolContext["host"] & JointHostHooks;
  /** A Component's rebuild (sketch-plane frames for profiles on faces). */
  regen(tab: string, configuration?: string | null): Promise<RegenView | null>;
}

// ------------------------------------------------------------------ cam profile from a sketch

export type ProfileSeg =
  | { type: "line"; a: Vec3; b: Vec3 }
  | { type: "arc"; center: Vec3; a: Vec3; b: Vec3; normal: Vec3 }
  | { type: "circle"; center: Vec3; radius: number; normal: Vec3 };

const PRINCIPAL: Record<string, Frame> = {
  "plane:top": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  "plane:front": { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  "plane:right": { origin: [0, 0, 0], x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
};

const onFrame = (f: Frame, x: number, y: number): Vec3 => [0, 1, 2].map((i) => f.origin[i] + f.x[i] * x + f.y[i] * y) as Vec3;

/** Sketches of a Component, for pickers: [id, name]. */
export function sketchesOf(doc: Document, tab: string): { id: string; name: string }[] {
  const ps = doc.tabs[tab];
  if (ps?.kind.type !== "part_studio") return [];
  return Object.values(ps.kind.features as Record<string, Feature>)
    .filter((f) => f.kind === "sketch" && !f.suppressed)
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map((f) => ({ id: f.id, name: f.name }));
}

/**
 * A closed curve of a sketch in the part's own coordinates, as cam profile
 * pieces: lines, arcs and circles exactly; ellipses and splines as fine
 * polylines (said in `notes`). `entities` picks curves of the sketch (default
 * every curve that is not construction geometry).
 */
export function sketchProfile(
  doc: Document,
  tab: string,
  sketch: string,
  entities: string[] | undefined,
  planes: Record<string, Frame> | undefined,
): { segments?: ProfileSeg[]; source?: string; notes?: string[]; error?: string } {
  const ps = doc.tabs[tab];
  if (ps?.kind.type !== "part_studio") return { error: "the cam is not a part of a Component, so it has no sketches to take a profile from" };
  const all = Object.values(ps.kind.features as Record<string, Feature>);
  const key = sketch.replace(/^feature:/, "").trim();
  const f = all.find((x) => x.id === key) ?? all.find((x) => x.name.toLowerCase() === key.toLowerCase());
  const sketches = all.filter((x) => x.kind === "sketch");
  if (!f || f.kind !== "sketch") {
    const hint = didYouMean(key, sketches.map((x) => x.name));
    return { error: `no sketch ${show(sketch)} in ${ps.name}${hint ? `; did you mean ${show(hint)}?` : ""}. Sketches: ${sketches.map((x) => x.name).join(", ") || "none"}` };
  }
  const g = f.params.geometry?.t === "json" ? (f.params.geometry.v as { points?: SPoint[]; entities?: SEntity[] } | null) : null;
  const construction = new Set(f.params.construction?.t === "json" && Array.isArray(f.params.construction.v) ? (f.params.construction.v as string[]) : []);
  const plane = f.params.plane?.t === "refs" ? f.params.plane.v[0] : undefined;
  const frame = plane ? PRINCIPAL[plane] ?? sketchFrameOn(plane, planes?.[plane], usesProjectedOrigin(f)) : undefined;
  if (!frame) return { error: `the sketch ${f.name} is on ${plane ?? "no plane"}, whose frame is not known until its Component is rebuilt` };
  const pts = new Map((g?.points ?? []).map((p) => [p.id, p]));
  let ents = (g?.entities ?? []).filter((e) => !construction.has(e.id));
  if (entities?.length) {
    const byId = new Map((g?.entities ?? []).map((e) => [e.id, e]));
    const missing = entities.filter((id) => !byId.has(id));
    if (missing.length) return { error: `the sketch ${f.name} has no curve ${missing.map(show).join(", ")}; its curves: ${[...byId.keys()].join(", ")}` };
    ents = entities.map((id) => byId.get(id)!);
  }
  if (!ents.length) return { error: `the sketch ${f.name} has no curves` };
  const P = (id: string): [number, number] | null => {
    const p = pts.get(id);
    return p ? [p.x, p.y] : null;
  };
  const W = (p: [number, number]) => onFrame(frame, p[0], p[1]);
  const segs: ProfileSeg[] = [];
  const notes: string[] = [];
  const poly = (xy: [number, number][]) => {
    for (let i = 1; i < xy.length; i++) segs.push({ type: "line", a: W(xy[i - 1]), b: W(xy[i]) });
  };
  for (const e of ents) {
    switch (e.type) {
      case "line": {
        const a = P(e.p1), b = P(e.p2);
        if (a && b) segs.push({ type: "line", a: W(a), b: W(b) });
        break;
      }
      case "circle": {
        const c = P(e.center);
        if (c) segs.push({ type: "circle", center: W(c), radius: e.r, normal: frame.n });
        break;
      }
      case "arc": {
        const c = P(e.center), a = P(e.start), b = P(e.end);
        if (c && a && b) segs.push({ type: "arc", center: W(c), a: W(a), b: W(b), normal: frame.n });
        break;
      }
      case "ellipse":
      case "elliptical_arc": {
        const c = P(e.center), m = P(e.major);
        if (!c || !m) break;
        const M = [m[0] - c[0], m[1] - c[1]], N = [-M[1] * e.ratio, M[0] * e.ratio];
        const at = (t: number): [number, number] => [c[0] + M[0] * Math.cos(t) + N[0] * Math.sin(t), c[1] + M[1] * Math.cos(t) + N[1] * Math.sin(t)];
        // Parameter of a point on the ellipse: its coordinates along the major and minor axes.
        const param = (p: [number, number]) => {
          const d = [p[0] - c[0], p[1] - c[1]], mm = M[0] * M[0] + M[1] * M[1], nn = N[0] * N[0] + N[1] * N[1];
          return Math.atan2((d[0] * N[0] + d[1] * N[1]) / nn, (d[0] * M[0] + d[1] * M[1]) / mm);
        };
        let t0 = 0, t1 = 2 * Math.PI;
        if (e.type === "elliptical_arc") {
          const s = P(e.start), en = P(e.end);
          if (!s || !en) break;
          t0 = param(s);
          t1 = param(en);
          while (t1 <= t0) t1 += 2 * Math.PI;
        }
        const n = Math.max(8, Math.ceil(((t1 - t0) / (2 * Math.PI)) * 720));
        poly(Array.from({ length: n + 1 }, (_, i) => at(t0 + ((t1 - t0) * i) / n)));
        notes.push(`${e.type.replace("_", " ")} ${e.id}: ${n} chords (≤ ${round(Math.hypot(...M) * (1 - Math.cos(Math.PI / 720)), 5)} mm off the curve)`);
        break;
      }
      case "spline": {
        const cp = e.points.map(P).filter((p): p is [number, number] => !!p);
        if (cp.length < 2) break;
        const xy = e.interpolate === false ? bspline(cp, e.degree ?? 3) : catmullRom(cp);
        poly(xy);
        notes.push(`spline ${e.id}: ${xy.length - 1} chords, ${e.interpolate === false ? "a clamped B-spline of its control points" : "a centripetal Catmull–Rom curve through its points (the kernel's interpolation can differ slightly)"}`);
        break;
      }
    }
  }
  return { segments: segs, source: `${tab}/${f.id}${entities?.length ? `#${entities.join(",")}` : ""}`, notes };
}

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/** A centripetal Catmull–Rom curve through the points, 24 chords per span. */
function catmullRom(p: [number, number][]): [number, number][] {
  const closed = p.length > 2 && Math.hypot(p[0][0] - p.at(-1)![0], p[0][1] - p.at(-1)![1]) < 1e-9;
  const pts = closed ? p.slice(0, -1) : p;
  const n = pts.length;
  const get = (i: number) => (closed ? pts[((i % n) + n) % n] : pts[Math.min(n - 1, Math.max(0, i))]);
  const out: [number, number][] = [];
  const spans = closed ? n : n - 1;
  for (let s = 0; s < spans; s++) {
    const [p0, p1, p2, p3] = [get(s - 1), get(s), get(s + 1), get(s + 2)];
    const tj = (a: [number, number], b: [number, number]) => Math.max(1e-9, Math.sqrt(Math.hypot(b[0] - a[0], b[1] - a[1])));
    const t0 = 0, t1 = t0 + tj(p0, p1), t2 = t1 + tj(p1, p2), t3 = t2 + tj(p2, p3);
    for (let k = s === 0 ? 0 : 1; k <= 24; k++) {
      const t = t1 + ((t2 - t1) * k) / 24;
      const lerp = (a: [number, number], b: [number, number], ta: number, tb: number): [number, number] => {
        const w = tb === ta ? 0 : (t - ta) / (tb - ta);
        return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
      };
      const a1 = lerp(p0, p1, t0, t1), a2 = lerp(p1, p2, t1, t2), a3 = lerp(p2, p3, t2, t3);
      const b1 = lerp(a1, a2, t0, t2), b2 = lerp(a2, a3, t1, t3);
      out.push(lerp(b1, b2, t1, t2));
    }
  }
  return out;
}

/** A clamped uniform B-spline of control points `c`, sampled with de Boor's algorithm. */
function bspline(c: [number, number][], degree: number): [number, number][] {
  const p = Math.min(degree, c.length - 1), n = c.length - 1;
  const knots = [...Array(p + 1).fill(0), ...Array.from({ length: n - p }, (_, i) => (i + 1) / (n - p + 1)), ...Array(p + 1).fill(1)];
  const samples = Math.max(32, 24 * (n - p + 1));
  const out: [number, number][] = [];
  for (let s = 0; s <= samples; s++) {
    const u = Math.min(s / samples, 1 - 1e-12);
    let k = p;
    while (k < n && knots[k + 1] <= u) k++;
    const d = Array.from({ length: p + 1 }, (_, j) => [...c[j + k - p]] as [number, number]);
    for (let r = 1; r <= p; r++) {
      for (let j = p; j >= r; j--) {
        const i = j + k - p, den = knots[i + p - r + 1] - knots[i];
        const a = den === 0 ? 0 : (u - knots[i]) / den;
        d[j] = [(1 - a) * d[j - 1][0] + a * d[j][0], (1 - a) * d[j - 1][1] + a * d[j][1]];
      }
    }
    out.push(d[p]);
  }
  return out;
}

// ------------------------------------------------------------------ cam setup (shared by the tool and the coupling dialog)

export interface CamArgs {
  driver: Mate;
  follower: Mate;
  /** "translating" (a slider) or "rotating" (a rocker on a revolute). */
  followerType: "translating" | "rotating";
  armLength?: number;
  /** Sketch id or name on the cam part's Component, and optionally which curves of it. */
  sketch: string;
  entities?: string[];
  /** Instance ids; default the moving side of each joint. */
  cam?: string;
  followerPart?: string;
  /** Keep this contact point (follower part coordinates), as when the profile changes. */
  tip?: Vec3;
}

/** Which parts the cam and the follower are: the sides of the joints that are not the frame they share. */
export function camParts(d: AssemblyData, driver: Mate, follower: Mate): { cam?: string; follower?: string; error?: string } {
  const sides = (m: Mate) => [d.connectors[m.a]?.instance, d.connectors[m.b]?.instance] as [string | undefined, string | undefined];
  const ds = sides(driver), fs = sides(follower);
  const shared = ds.find((x) => x && fs.includes(x));
  const moving = (s: [string | undefined, string | undefined]) => {
    if (shared) return s[0] === shared ? s[1] : s[0];
    const free = s.filter((x) => x && !d.instances[x]?.fixed);
    return free.length === 1 ? free[0] : undefined;
  };
  const cam = moving(ds), fol = moving(fs);
  if (!cam) return { error: `say which part is the cam (cam): ${driver.name} joins two parts that both move` };
  if (!fol) return { error: `say which part follows (follower_part): ${follower.name} joins two parts that both move` };
  if (cam === fol) return { error: "the cam and the follower are the same part" };
  return { cam, follower: fol };
}

const centre = (b?: BodyView["bbox"]): Vec3 | undefined => (b ? [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2) as Vec3 : undefined);

/** The `setup` request for gc-assembly's `cam_relation`, from the document as it stands. */
export function camSetupRequest(
  doc: Document,
  d: AssemblyData,
  a: CamArgs,
  geometry: { planes?: Record<string, Frame>; camBox?: BodyView["bbox"]; followerBox?: BodyView["bbox"] },
): { setup?: Record<string, unknown>; cam?: Instance; follower?: Instance; notes?: string[]; error?: string } {
  const parts = a.cam && a.followerPart ? { cam: a.cam, follower: a.followerPart } : camParts(d, a.driver, a.follower);
  if (parts.error) return { error: parts.error };
  const cam = d.instances[a.cam ?? parts.cam!], fol = d.instances[a.followerPart ?? parts.follower!];
  if (!cam || !fol) return { error: "the cam or the follower part is not in this assembly" };
  const prof = sketchProfile(doc, cam.source.tab, a.sketch, a.entities, geometry.planes);
  if (!prof.segments) return { error: prof.error };
  const near = centre(geometry.followerBox);
  return {
    cam,
    follower: fol,
    notes: prof.notes,
    setup: {
      driver: a.driver.id,
      follower: a.follower.id,
      cam: cam.id,
      follower_instance: fol.id,
      kind: a.followerType,
      ...(a.followerType === "rotating" ? { arm_length: a.armLength } : {}),
      profile: prof.segments,
      step: 1,
      ...(near ? { near: applyM(fol.transform, near) } : {}),
      ...(geometry.camBox ? { cam_box: [geometry.camBox.min, geometry.camBox.max] } : {}),
      ...(a.tip ? { tip: a.tip } : {}),
      source: prof.source,
    },
  };
}

/** gc-assembly's CamReport. */
export interface CamContact { driver: number; follower: number; displacement: number; profile_angle: number; radius: number; pressure_angle: number }
export interface CamReport {
  r_min: number; r_min_at: number; r_max: number; r_max_at: number; step: number; interpolation: string;
  follower_kind: "translating" | "rotating"; unit: "mm" | "deg"; stroke: number; lift: number;
  lowest: [number, number]; highest: [number, number]; now: CamContact; at?: CamContact; table?: [number, number][];
  stops?: [number | null, number | null]; notes?: string[];
}

const camError = (v: unknown): string | null => (v && typeof v === "object" && "error" in v && typeof (v as { error: unknown }).error === "string" ? (v as { error: string }).error : null);

/** Ask the cam kernel; its refusals come back as `{ error }` (reason and angle). */
async function camCall<T>(host: JointHostHooks, asm: unknown, req: unknown): Promise<{ value?: T; error?: string }> {
  if (!host.cams) return { error: "Cams need the kinematics module (gc_wasm_interference), which is not available here." };
  try {
    const v = await host.cams(asm, req);
    const e = camError(v);
    return e ? { error: e } : { value: v as T };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

const unitWord = (u: string) => (u === "deg" ? "°" : " mm");
const r3 = (n: number) => Math.round(n * 1000) / 1000;

/** A cam report in words and numbers for a tool result. */
export function camReadout(rep: CamReport) {
  const u = unitWord(rep.unit);
  return {
    stroke: `${r3(rep.stroke)}${u}`,
    stroke_value: r3(rep.stroke),
    unit: rep.unit,
    lift_mm: r3(rep.lift),
    radius_mm: { min: r3(rep.r_min), at_profile_deg: rep.r_min_at, max: r3(rep.r_max), max_at_profile_deg: rep.r_max_at },
    table: `r(θ) sampled every ${rep.step}°, ${rep.interpolation}`,
    lowest: { driver_deg: r3(rep.lowest[0]), follower: r3(rep.lowest[1]) },
    highest: { driver_deg: r3(rep.highest[0]), follower: r3(rep.highest[1]) },
    now: contactRow(rep.now, u),
    ...(rep.at ? { at: contactRow(rep.at, u) } : {}),
    ...(rep.stops && (rep.stops[0] != null || rep.stops[1] != null)
      ? { limit_stops_driver_deg: { turning_up: rep.stops[0] == null ? null : r3(rep.stops[0]), turning_down: rep.stops[1] == null ? null : r3(rep.stops[1]) } }
      : {}),
    ...(rep.notes?.length ? { notes: rep.notes } : {}),
    ...(rep.table?.length ? { samples: rep.table.map(([a, b]) => [r3(a), r3(b)]) } : {}),
  };
}

const contactRow = (c: CamContact, u: string) => ({
  driver_deg: r3(c.driver),
  follower: `${r3(c.follower)}${u}`,
  follower_value: r3(c.follower),
  displacement: `${r3(c.displacement)}${u}`,
  contact_profile_angle_deg: r3(c.profile_angle),
  contact_radius_mm: r3(c.radius),
  pressure_angle_deg: r3(c.pressure_angle),
});

/** Why the solve's unmet cam relations are unmet, from the kernel: "at Drive = 180.0° the cam demands Pivot = -45.0°, outside its limit -30…30°". */
export async function camWhy(host: JointHostHooks, d: AssemblyData, r: AssemblySolve): Promise<string[]> {
  const out: string[] = [];
  if (!host.cams) return out;
  const placed = withTransforms(d, r.transforms);
  for (const rr of r.relations ?? []) {
    const rel = d.relations[rr.id];
    if (!rel || rr.status !== "unsatisfied" || (rel.kind as { type: string }).type !== "cam") continue;
    const val = (mate: string, rot: boolean) => r.mates.find((m) => m.id === mate)?.values?.find((v) => v.dof.startsWith("r") === rot)?.value;
    const rotating = (rel.kind as { rotating?: boolean }).rotating === true;
    const dv = val(rel.mate_a, true), fv = val(rel.mate_b, rotating);
    if (dv == null || fv == null) continue;
    const e = await camCall<{ message: string | null }>(host, solverInput(placed), { op: "explain", relation: rel.id, driver: dv, follower: fv });
    if (e.value?.message) out.push(`${rel.name}: ${e.value.message}`);
  }
  return out;
}

function withTransforms(d: AssemblyData, t: Record<string, M16>): AssemblyData {
  return { ...d, instances: Object.fromEntries(Object.values(d.instances).map((i) => [i.id, t[i.id] ? { ...i, transform: t[i.id] } : i])) };
}

// ------------------------------------------------------------------ as built

/** Two connectors at one world frame (default b's own origin and axes): a joint between them is met where the parts are and reads 0. */
export function asBuiltConnectors(a: Instance, b: Instance, ids: [string, string], at?: { origin: Vec3; x: Vec3; z: Vec3 }): [Connector, Connector] {
  const world = at ?? { origin: applyM(b.transform, [0, 0, 0]), x: rotateM(b.transform, [1, 0, 0]), z: rotateM(b.transform, [0, 0, 1]) };
  const make = (id: string, inst: Instance): Connector => {
    const inv = invRigid(inst.transform);
    return { id, instance: inst.id, origin: applyM(inv, world.origin), x_axis: norm(rotateM(inv, world.x)), z_axis: norm(rotateM(inv, world.z)) };
  };
  return [make(ids[0], a), make(ids[1], b)];
}

// ------------------------------------------------------------------ tools

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string): JsonSchema => ({ type: "string", minLength: 1, description });
const TAB: JsonSchema = str("Assembly tab: its id or name (default the only one)");
const VEC: (d: string) => JsonSchema = (description) => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description });
const entry = (tab: string, collection: string, id: string, value: unknown): Op => ({ op: "set_entry", tab, collection, id, value });
const batch = (ops: Op[]): Op => (ops.length === 1 ? ops[0] : { op: "batch", ops });
const PROFILE: JsonSchema = {
  anyOf: [
    str("A sketch on the cam's Component (its name or id): its curves that are not construction geometry"),
    obj({ sketch: str("Sketch name or id on the cam's Component"), entities: { type: "array", items: { type: "string" }, minItems: 1, description: "Only these curves of the sketch (entity ids)" } }, ["sketch"]),
  ],
  description: "The cam profile: one closed curve in a sketch on the cam part, drawn on a plane square to the cam's axis, round the axis (every ray from the axis crosses it once)",
};
const PRIMARY: Record<string, Dof> = { revolute: "rz", slider: "tz", cylindrical: "tz", pin_slot: "rz" };
const isRot = (m: Mate) => (PRIMARY[m.kind] ?? mateKind(m.kind)?.measurable[0] ?? "rz").startsWith("r");
const unitOf = (m: Mate) => (isRot(m) ? "°" : " mm");
const nextName = (label: string, used: string[]) => {
  let n = 1;
  while (used.includes(`${label} ${n}`)) n++;
  return `${label} ${n}`;
};
const profileArg = (v: unknown): { sketch: string; entities?: string[] } =>
  typeof v === "string" ? { sketch: v } : (v as { sketch: string; entities?: string[] });
const TIME_CAP_MS = 60_000;

export function jointTools(ctx: JointToolContext): ToolDef[] {
  const { host } = ctx;
  const newId = (prefix: string) => host.newId(prefix);

  /** What the cam setup reads off the parts: sketch-plane frames, the cam's box, the follower's centre. */
  async function camGeometry(cam: Instance, fol: Instance) {
    const regen = await ctx.regen(cam.source.tab, cam.source.configuration ?? null).catch(() => null);
    const camBody = (await ctx.partBody(cam)).body;
    const folBody = (await ctx.partBody(fol)).body;
    return { planes: regen?.planes, camBox: camBody?.bbox, followerBox: folBody?.bbox };
  }

  /** Set up (or re-set) a cam relation and solve with it; nothing is saved. */
  async function buildCam(d: AssemblyData, a: CamArgs, relId: string, name: string): Promise<{ rel?: Relation; d2?: AssemblyData; r?: AssemblySolve; report?: CamReport; notes?: string[]; error?: string }> {
    const doc = host.doc();
    const parts = a.cam && a.followerPart ? { cam: a.cam, follower: a.followerPart } : camParts(d, a.driver, a.follower);
    if (parts.error) return { error: parts.error };
    const geo = await camGeometry(d.instances[parts.cam!], d.instances[parts.follower!]);
    const req = camSetupRequest(doc, d, { ...a, cam: parts.cam, followerPart: parts.follower }, geo);
    if (!req.setup) return { error: req.error };
    const s = await camCall<{ kind: Record<string, unknown> }>(host, solverInput(d), { op: "setup", setup: req.setup });
    if (!s.value) return { error: s.error };
    const rel = { id: relId, name, kind: s.value.kind, mate_a: a.driver.id, mate_b: a.follower.id, reverse: false, suppressed: false } as unknown as Relation;
    const d2: AssemblyData = { ...d, relations: { ...d.relations, [relId]: rel } };
    // The driver stays at its angle: the follower moves to the profile (a free driver could turn the cam instead).
    let placed = d2;
    const drive = host.assembly?.drive;
    const r0 = ctx.solve(d);
    const th = "error" in r0 ? undefined : r0.mates.find((m) => m.id === a.driver.id)?.values?.find((v) => v.dof.startsWith("r"))?.value;
    if (drive && th != null) {
      const held = drive(solverInput(d2), [{ mate: a.driver.id, value: th }]);
      if (held.status === "conflicting") {
        const why = await camWhy(host, d2, held);
        return { error: why.join("; ") || `the follower cannot meet this profile with ${a.driver.name} at ${r3(th)}° (${solveWords(held)})` };
      }
      placed = withTransforms(d2, held.transforms);
    }
    const r = ctx.solve(placed);
    if ("error" in r) return { error: `The solver failed: ${r.error}` };
    const rr = r.relations?.find((x) => x.id === relId);
    if (rr?.status === "invalid") return { error: rr.message ?? "the cam does not fit these joints" };
    if (rr?.status === "unsatisfied" || r.status === "conflicting") {
      const why = await camWhy(host, d2, r);
      return { error: why.join("; ") || `the assembly would conflict (${solveWords(r)})` };
    }
    const rep = await camCall<CamReport>(host, solverInput(withTransforms(d2, r.transforms)), { op: "inspect", relation: relId });
    if (!rep.value) return { error: rep.error };
    return { rel, d2, r, report: rep.value, notes: req.notes };
  }

  const mateArg = (d: AssemblyData, key: unknown, what: string) => {
    const { item, error } = ctx.byIdOrName(d.mates, key, "mate");
    return item ? { mate: item } : { error: `${what}: ${error}` };
  };

  const tools: ToolDef[] = [
    {
      name: "add_cam_coupling",
      description:
        "Couple a follower to a cam: the driver revolute turns the cam part, and its profile (a closed curve in a sketch on the cam's Component, on a plane square to the axis) pushes the follower: a translating follower slides on its slider by r(θ) − r_base, a rotating follower (a rocker on a revolute parallel to the cam axis) swings with its tip arm_length mm from the pivot. The profile becomes a radius table r(θ) every 1°, read linearly between samples; dwell, rise and fall are the profile's own shape. The follower touches where its line of action (or arm) meets the profile now. Refused, with the reason and the angle, when the profile is not closed, not planar about the axis, not star-shaped about it (a ray crosses it twice), or when the follower's axis is tilted out of the cam plane, runs outside the cam's thickness, misses the profile, or loses it somewhere in a turn. Returns the stroke (mm or degrees), the radius extrema and the contact now. One undo step. " +
        'Example: { "driver": "Cam shaft", "follower": "Rod slide", "profile": "Cam profile", "follower_type": "translating" } → stroke 10 mm for an eccentric circle R 20 mm, e 5 mm.',
      parameters: obj({
        tab: TAB,
        driver: str("The revolute that turns the cam (mate id or name)"),
        follower: str("The follower's slider (translating) or revolute (rotating), mate id or name"),
        profile: PROFILE,
        follower_type: { type: "string", enum: ["translating", "rotating"], description: "translating: slides along its slider (default); rotating: a rocker arm on its revolute" },
        arm_length: { type: "number", exclusiveMinimum: 0, description: "Rotating followers: pivot to contact point, mm" },
        cam: str("The cam part (instance id or name); default the driver's side that is not the frame"),
        follower_part: str("The follower part (instance id or name); default the follower joint's side that is not the frame"),
        name: str('Name; default like "Cam 1"'),
      }, ["driver", "follower", "profile"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const dm = mateArg(d, args.driver, "driver");
        if (!dm.mate) return { ok: false, error: dm.error! };
        const fm = mateArg(d, args.follower, "follower");
        if (!fm.mate) return { ok: false, error: fm.error! };
        const followerType = args.follower_type === "rotating" ? "rotating" : "translating";
        if (followerType === "rotating" && typeof args.arm_length !== "number") return { ok: false, error: "arm_length: a rotating follower needs its arm length (mm, pivot to contact point)" };
        const inst = (k: unknown, what: string) => (k == null ? { id: undefined } : ((r) => (r.item ? { id: r.item.id } : { error: `${what}: ${r.error}` }))(ctx.byIdOrName(d.instances, k, "instance")));
        const ci = inst(args.cam, "cam"), fi = inst(args.follower_part, "follower_part");
        if ("error" in ci) return { ok: false, error: ci.error! };
        if ("error" in fi) return { ok: false, error: fi.error! };
        const p = profileArg(args.profile);
        const id = newId("r");
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName("Cam", Object.values(d.relations).map((r) => r.name));
        const b = await buildCam(d, { driver: dm.mate, follower: fm.mate, followerType, armLength: args.arm_length as number | undefined, sketch: p.sketch, entities: p.entities, cam: ci.id, followerPart: fi.id }, id, name);
        if (!b.rel) return { ok: false, error: `Not added: ${b.error}.` };
        const moved = ctx.movedOps(tab.id, b.d2!, b.r!);
        const read = camReadout(b.report!);
        return ctx.commit(batch([entry(tab.id, "relations", id, b.rel), ...moved.ops]), `Added cam ${name}: stroke ${read.stroke}`, {
          relation: { id, name, driver: dm.mate.name, follower: fm.mate.name, follower_type: followerType },
          ...read,
          ...(b.notes?.length ? { profile_notes: b.notes } : {}),
          ...(moved.names.length ? { moved: moved.names } : {}),
        });
      },
    },
    {
      name: "set_cam_profile",
      description:
        "Change a cam's profile and keep the coupling: the same driver, follower and contact point on the follower, a new curve (a sketch on the cam's Component). The follower moves to meet the new profile. Refused with the reason and the angle when the new profile cannot work (open, not planar, not star-shaped about the axis, or the follower loses it). Returns the new stroke. One undo step. " +
        'Example: { "cam": "Cam 1", "profile": { "sketch": "Dwell profile" } }.',
      parameters: obj({ tab: TAB, cam: str("The cam coupling (relation id or name)"), profile: PROFILE }, ["cam", "profile"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item: rel, error: e2 } = ctx.byIdOrName(d.relations, args.cam, "relation");
        if (!rel) return { ok: false, error: e2! };
        const k = rel.kind as unknown as { type: string; cam: string; follower: string; rotating?: boolean; arm_length?: number; tip: Vec3 };
        if (k.type !== "cam") return { ok: false, error: `${rel.name} is a ${k.type} relation, not a cam` };
        const p = profileArg(args.profile);
        const rest = { ...d, relations: Object.fromEntries(Object.entries(d.relations).filter(([id]) => id !== rel.id)) };
        const b = await buildCam(rest, {
          driver: d.mates[rel.mate_a], follower: d.mates[rel.mate_b], followerType: k.rotating ? "rotating" : "translating", armLength: k.arm_length,
          sketch: p.sketch, entities: p.entities, cam: k.cam, followerPart: k.follower, tip: k.tip,
        }, rel.id, rel.name);
        if (!b.rel) return { ok: false, error: `Not changed: ${b.error}.` };
        const moved = ctx.movedOps(tab.id, b.d2!, b.r!);
        const read = camReadout(b.report!);
        return ctx.commit(batch([entry(tab.id, "relations", rel.id, { ...b.rel, suppressed: rel.suppressed }), ...moved.ops]), `${rel.name}: new profile, stroke ${read.stroke}`, {
          ...read,
          ...(b.notes?.length ? { profile_notes: b.notes } : {}),
          ...(moved.names.length ? { moved: moved.names } : {}),
        });
      },
    },
    {
      name: "inspect_cam",
      description:
        "Read a cam coupling: the profile's radius extrema r_min/r_max (mm, with their profile angles), the follower's stroke over a turn (mm, or degrees for a rocker) and the contact point's lift (mm), where the follower is now, and at a driver angle `at`: the follower's position and displacement, the contact angle on the profile (degrees) with the radius there, and the pressure angle (degrees between the profile normal and the follower's motion). Also the driver angles where the follower's limits stop the cam, and optionally a table every table_step degrees. Read-only. " +
        'Example: { "cam": "Cam 1", "at": 90 } → at.follower "−0.635 mm", pressure_angle_deg 14.5.',
      parameters: obj({
        tab: TAB,
        cam: str("The cam coupling (relation id or name)"),
        at: { type: "number", description: "Driver angle, degrees" },
        table_step: { type: "number", minimum: 1, maximum: 90, description: "Also list [driver °, follower] every this many degrees" },
      }, ["cam"]),
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const { item: rel, error: e2 } = ctx.byIdOrName(d.relations, args.cam, "relation");
        if (!rel) return { ok: false, error: e2! };
        if ((rel.kind as { type: string }).type !== "cam") return { ok: false, error: `${rel.name} is not a cam` };
        const r = ctx.solve(d);
        const placed = "error" in r ? d : withTransforms(d, r.transforms);
        const rep = await camCall<CamReport>(host, solverInput(placed), { op: "inspect", relation: rel.id, ...(typeof args.at === "number" ? { at: args.at } : {}), ...(typeof args.table_step === "number" ? { table_step: args.table_step } : {}) });
        if (!rep.value) return { ok: false, error: rep.error! };
        const read = camReadout(rep.value);
        return { ok: true, summary: `${rel.name}: stroke ${read.stroke}, r ${read.radius_mm.min}–${read.radius_mm.max} mm`, cam: rel.name, driver: d.mates[rel.mate_a]?.name, follower: d.mates[rel.mate_b]?.name, ...read };
      },
    },
    {
      name: "add_motion_link",
      description:
        "Drive one joint from another along a recorded table: the follower joint takes the value the record gives for the driver's value, linear between samples, repeating every `period` (default 360 for a revolute driver whose record spans a turn). Pass `cycle_step` for indexing mechanisms (e.g. -60° added to follower per 360° period). A cam built from measured motion instead of a profile. The record is a saved animation (both joints' values at each keyframe) or explicit [driver, follower] pairs. Replacing an existing link of the same name updates it instead of creating a duplicate. One undo step. " +
        'Example: { "driver": "Crank", "follower": "Lifter", "samples": [[0, 0], [90, 4.5], [180, 9], [270, 4.5]], "period": 360 }.',
      parameters: obj({
        tab: TAB,
        driver: str("The joint that is driven (mate id or name)"),
        follower: str("The joint that follows the record"),
        animation: str("A saved animation (name or id) holding both joints' values"),
        samples: { type: "array", items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, minItems: 2, description: "[driver value, follower value] pairs (degrees or mm)" },
        period: { type: "number", minimum: 0, description: "Repeat every this much of the driver (degrees or mm); 0: hold the end values without repeating" },
        cycle_step: { type: "number", description: "Amount added to the follower per full period (degrees or mm), e.g. 60 or -60 for a 6-slot indexing mechanism" },
        name: str('Name; default like "Motion link 1" (replaces an existing motion link of the same name)'),
      }, ["driver", "follower"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const dm = mateArg(d, args.driver, "driver");
        if (!dm.mate) return { ok: false, error: dm.error! };
        const fm = mateArg(d, args.follower, "follower");
        if (!fm.mate) return { ok: false, error: fm.error! };
        let pairs: [number, number][] = [];
        if (Array.isArray(args.samples)) pairs = (args.samples as number[][]).map((s) => [s[0], s[1]]);
        else if (typeof args.animation === "string") {
          const list = animationsOf(tab as Tab);
          const an = list.find((a) => a.id === args.animation || a.name.toLowerCase() === String(args.animation).toLowerCase());
          if (!an) return { ok: false, error: `animation: no animation ${show(args.animation)}; animations: ${list.map((a) => a.name).join(", ") || "none"}` };
          pairs = animationPairs(an.keyframes, dm.mate.id, fm.mate.id);
          if (pairs.length < 2) return { ok: false, error: `${an.name} has ${pairs.length} keyframe${pairs.length === 1 ? "" : "s"} with both ${dm.mate.name} and ${fm.mate.name}; a record needs two or more` };
        } else return { ok: false, error: "Give the record: animation (a saved one) or samples ([driver, follower] pairs)." };
        const cycleStep = typeof args.cycle_step === "number" && Number.isFinite(args.cycle_step) ? args.cycle_step : undefined;
        const rec = motionRecord(dm.mate, pairs, typeof args.period === "number" ? args.period : undefined, cycleStep);
        if (!rec.kind) return { ok: false, error: rec.error! };
        const period = rec.kind.period;
        const wantedName = typeof args.name === "string" && args.name.trim() ? args.name.trim() : null;
        const existing = wantedName
          ? Object.values(d.relations).find((x) => x.kind.type === "motion_link" && x.name.toLowerCase() === wantedName.toLowerCase())
          : undefined;
        const id = existing?.id ?? newId("r");
        const name = wantedName ?? nextName("Motion link", Object.values(d.relations).map((r) => r.name));
        const rel = { id, name, kind: rec.kind, mate_a: dm.mate.id, mate_b: fm.mate.id, reverse: false, suppressed: false } as unknown as Relation;
        const d2 = { ...d, relations: { ...d.relations, [id]: rel } };
        const r = ctx.solve(d2);
        if ("error" in r) return { ok: false, error: `The solver failed: ${r.error}` };
        const rr = r.relations?.find((x) => x.id === id);
        if (rr?.status === "invalid") return { ok: false, error: `Not added: ${rr.message}` };
        if (rr?.status === "unsatisfied" || r.status === "conflicting") return { ok: false, error: `Not added: ${fm.mate.name} cannot go where the record says at ${dm.mate.name}'s value (${solveWords(r)}).` };
        const moved = ctx.movedOps(tab.id, d2, r);
        const vals = jointValues(d2, r);
        return ctx.commit(batch([entry(tab.id, "relations", id, rel), ...moved.ops]), `${existing ? "Updated" : "Added"} motion link ${name}`, {
          relation: { id, name, samples: pairs.length, ...(period ? { period } : {}), ...(cycleStep != null ? { cycle_step: cycleStep } : {}) },
          follower_range: `${r3(Math.min(...pairs.map((p) => p[1])))}…${r3(Math.max(...pairs.map((p) => p[1])))}${unitOf(fm.mate)}`,
          now: { [dm.mate.name]: r3(vals[dm.mate.id] ?? 0), [fm.mate.name]: r3(vals[fm.mate.id] ?? 0) },
          ...(moved.names.length ? { moved: moved.names } : {}),
        });
      },
    },
    {
      name: "add_as_built_joint",
      description:
        `Make a joint from where two instances already sit, without picking faces: both connectors go at one frame (default b's own origin and axes, or origin and z_axis given in assembly coordinates), so nothing moves and the joint reads 0 here. The common case after moving a part into place. Kinds: ${MATE_KINDS.filter((k) => k.id !== "width").map((k) => k.id).join(", ")}. One undo step. ` +
        'Example: { "a": "Base", "b": "Lid", "kind": "revolute", "origin": [0, 40, 12], "z_axis": [1, 0, 0] } → a hinge along X through (0, 40, 12) that reads 0°.',
      parameters: obj({
        tab: TAB,
        a: str("First instance (the reference)"),
        b: str("Second instance (the one the joint frees)"),
        kind: { type: "string", enum: MATE_KINDS.filter((k) => k.id !== "width").map((k) => k.id), description: "Joint type (default fastened)" },
        origin: VEC("Joint origin, mm, assembly coordinates (default b's origin)"),
        z_axis: VEC("Joint axis (default b's Z)"),
        x_axis: VEC("Joint X (default b's X, or any square to the axis)"),
        limits: { anyOf: [{ type: "object" }, { type: "array", items: { type: "object" } }], description: "Motion limits, e.g. { min: -90, max: 90 } (degrees or mm) on the primary freedom" },
        name: str('Name; default like "Revolute 1"'),
      }, ["a", "b"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const A = ctx.byIdOrName(d.instances, args.a, "instance"), B = ctx.byIdOrName(d.instances, args.b, "instance");
        if (!A.item) return { ok: false, error: `a: ${A.error}` };
        if (!B.item) return { ok: false, error: `b: ${B.error}` };
        if (A.item.id === B.item.id) return { ok: false, error: "a and b are the same instance; a joint joins two" };
        if (A.item.fixed && B.item.fixed) return { ok: false, error: `${A.item.name} and ${B.item.name} are both fixed, so the joint could never move` };
        const kind = typeof args.kind === "string" ? args.kind : "fastened";
        const info = mateKind(kind)!;
        let at: { origin: Vec3; x: Vec3; z: Vec3 } | undefined;
        if (args.origin || args.z_axis || args.x_axis) {
          const tb = B.item.transform;
          const z = norm((args.z_axis as Vec3) ?? rotateM(tb, [0, 0, 1]));
          let x = (args.x_axis as Vec3) ?? rotateM(tb, [1, 0, 0]);
          // X square to Z (b's X projected, or any perpendicular when it lies along Z).
          const along = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
          x = [x[0] - along * z[0], x[1] - along * z[1], x[2] - along * z[2]];
          if (Math.hypot(...x) < 1e-6) x = Math.abs(z[0]) < 0.9 ? [1 - z[0] * z[0], -z[0] * z[1], -z[0] * z[2]] : [-z[1] * z[0], 1 - z[1] * z[1], -z[1] * z[2]];
          at = { origin: (args.origin as Vec3) ?? applyM(tb, [0, 0, 0]), x: norm(x), z };
        }
        const limits: MateLimit[] = [];
        if (args.limits != null) {
          const list = (Array.isArray(args.limits) ? args.limits : [args.limits]) as { dof?: Dof; min?: number; max?: number }[];
          for (const l of list) {
            const dof = l.dof ?? info.measurable[0];
            if (!dof || !info.measurable.includes(dof)) return { ok: false, error: `limits: a ${info.label.toLowerCase()} joint has ${info.measurable.length ? `only ${info.measurable.join(", ")}` : "nothing"} to limit` };
            if (l.min != null && l.max != null && l.min > l.max) return { ok: false, error: `limits: min ${l.min} is above max ${l.max}` };
            if ((l.min != null && l.min > 1e-9) || (l.max != null && l.max < -1e-9)) return { ok: false, error: `limits: the joint reads 0 where the parts are now, outside ${l.min ?? "−∞"}…${l.max ?? "∞"}` };
            limits.push({ dof, ...(l.min != null ? { min: l.min } : {}), ...(l.max != null ? { max: l.max } : {}) });
          }
        }
        const [ca, cb] = asBuiltConnectors(A.item, B.item, [newId("c"), newId("c")], at);
        const id = newId("m");
        const mate: Mate = { id, kind, name: typeof args.name === "string" && args.name.trim() ? args.name.trim() : nextName(info.label, Object.values(d.mates).map((m) => m.name)), a: ca.id, b: cb.id, offset: [0, 0, 0], angle_offset: 0, flip: false, limits, suppressed: false };
        const d2: AssemblyData = { ...d, connectors: { ...d.connectors, [ca.id]: ca, [cb.id]: cb }, mates: { ...d.mates, [id]: mate } };
        const r = ctx.solve(d2);
        if ("error" in r) return { ok: false, error: `The solver failed: ${r.error}` };
        const mr = r.mates.find((m) => m.id === id);
        if (mr?.status === "unsatisfied" || r.status === "conflicting") return { ok: false, error: `Not added: the other mates already hold ${B.item.name} another way (${solveWords(r)})` };
        const moved = ctx.movedOps(tab.id, d2, r);
        if (moved.ops.length) return { ok: false, error: `Not added: solving with it moved ${moved.names.join(", ")}; an as-built joint must leave every part where it is` };
        return ctx.commit(batch([entry(tab.id, "connectors", ca.id, ca), entry(tab.id, "connectors", cb.id, cb), entry(tab.id, "mates", id, mate)]), `Added ${info.label.toLowerCase()} joint ${mate.name} as built (${A.item.name} to ${B.item.name})`, {
          mate: { id, name: mate.name, kind, a: A.item.name, b: B.item.name },
          frame: { origin: round3(at?.origin ?? applyM(B.item.transform, [0, 0, 0])), z_axis: round3(at?.z ?? rotateM(B.item.transform, [0, 0, 1])) },
          values: (mr?.values ?? []).map((v) => ({ dof: v.dof, value: r3(v.value) })),
          free: info.free,
          dof_left: r.dof,
        });
      },
    },
    {
      name: "reach_pose",
      description:
        "Move the named joints to target values and let every other joint move as the mates allow (gears, belts and cams follow), then report whether the target is reachable, how far each named joint got, the joints that moved, and the DOF left. The deliberate alternative to drive_mate and set_joints, which hold every joint you do not name and fail with \"the other mates hold it\" when a loop (a four-bar, a parallel gripper) needs another joint to give. Big moves go in steps of at most 10°/10 mm, halved (down to 1/16) where the solver cannot follow; a solve is capped at 60 s. Saved as one undo step when reachable (dry_run: only report). " +
        'Example: { "targets": { "Crank": 90 } } on a four-bar → reachable, Coupler and Rocker moved, DOF left 1.',
      parameters: obj({
        tab: TAB,
        targets: { type: "object", additionalProperties: { type: "number" }, minProperties: 1, description: "Joint (mate id or name) → value: degrees for rotations, mm for slides" },
        dry_run: { type: "boolean", description: "Report only; save nothing" },
      }, ["targets"]),
      mutates: true,
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const drive = host.assembly?.drive;
        if (!drive) return { ok: false, error: "The assembly solver is not available here." };
        const want: Record<string, number> = {};
        for (const [k, v] of Object.entries(args.targets as Record<string, number>)) {
          const m = mateArg(d, k, "targets");
          if (!m.mate) return { ok: false, error: m.error! };
          const lim = m.mate.limits?.find((l) => l.dof === (PRIMARY[m.mate!.kind] ?? l.dof));
          if (lim && ((lim.min != null && v < lim.min - 1e-9) || (lim.max != null && v > lim.max + 1e-9))) return { ok: false, error: `${m.mate.name} is limited to ${lim.min ?? "−∞"}…${lim.max ?? "∞"}${unitOf(m.mate)}; ${v}${unitOf(m.mate)} is outside` };
          want[m.mate.id] = v;
        }
        const r0 = ctx.solve(d);
        if ("error" in r0) return { ok: false, error: r0.error };
        const before = jointValues(d, r0);
        const span = Math.max(...Object.entries(want).map(([id, v]) => Math.abs(v - (before[id] ?? v))));
        const steps = Math.max(1, Math.ceil(span / 10));
        const t0 = Date.now();
        let t: Record<string, M16> | undefined;
        let r: AssemblySolve | null = null;
        let stoppedAt = 0;
        // A step the solver cannot follow (a long chain of links swinging through a bend) is retried at half the size,
        // down to 1/16 of the nominal step, from the last pose that solved; steps grow back once they go through.
        const full = 1 / steps, least = full / 16;
        let done = 0, dt = full;
        while (done < 1 - 1e-12) {
          if (Date.now() - t0 > TIME_CAP_MS) return { ok: false, error: `Stopped after 60 s at ${Math.round(done * 100)}% of the way; nothing saved` };
          const f = Math.min(1, done + dt);
          const v = Object.entries(want).map(([mate, x]) => ({ mate, value: (before[mate] ?? x) + (x - (before[mate] ?? x)) * f }));
          r = drive(solverInput(d, { transforms: t }), v);
          if (r.status === "conflicting") {
            if (dt > least * 1.5) {
              dt /= 2;
              continue;
            }
            stoppedAt = Math.max(1, Math.ceil(done * steps + 1e-9));
            break;
          }
          t = r.transforms;
          done = f;
          dt = Math.min(full, dt * 2);
        }
        if (!r) return { ok: false, error: "nothing to drive" };
        // The pose as anyone opening it gets: a plain solve (DOF analysed) from where the drive put it.
        const placed = withTransforms(d, (stoppedAt ? t : r.transforms) ?? r0.transforms);
        const check = ctx.solve(placed);
        if ("error" in check) return { ok: false, error: check.error };
        const after = jointValues(d, check);
        const reached = Object.fromEntries(Object.entries(want).map(([id, v]) => [d.mates[id].name, { target: v, value: r3(after[id] ?? NaN), off: r3(jointError(d.mates[id], after[id] ?? NaN, v)) }]));
        const reachable = !stoppedAt && check.status !== "conflicting" && Object.entries(want).every(([id, v]) => jointError(d.mates[id], after[id] ?? NaN, v) < 1e-4);
        const moved = jointMates(d).filter((m) => !(m.id in want) && Math.abs((after[m.id] ?? 0) - (before[m.id] ?? 0)) > 1e-6).map((m) => ({ joint: m.name, from: r3(before[m.id] ?? 0), to: r3(after[m.id] ?? 0) }));
        const coupled = [...coupledWith(d, Object.keys(want))].filter((id) => !(id in want)).map((id) => d.mates[id]?.name).filter(Boolean);
        const report = {
          reachable,
          targets: reached,
          other_joints_moved: moved,
          ...(coupled.length ? { coupled: coupled } : {}),
          dof_left: check.dof,
          status: solveWords(check),
        };
        if (!reachable) {
          const why = r.status === "conflicting" ? await camWhy(host, d, r) : [];
          const lastGood = stoppedAt ? `stopped at step ${stoppedAt} of ${steps}` : "the solve ended away from the target";
          const unmet = r.mates.filter((m) => m.status === "unsatisfied").map((m) => d.mates[m.id]?.name ?? m.id);
          return { ok: false, error: `Not reachable: ${lastGood}${unmet.length ? `; ${unmet.join(", ")} cannot all be met` : ""}${why.length ? `; ${why.join("; ")}` : ""}. Nothing saved.`, ...report };
        }
        if (args.dry_run === true) return { ok: true, summary: `Reachable; ${moved.length} other joint${moved.length === 1 ? "" : "s"} move; ${check.dof} DOF left (not saved)`, ...report };
        const moves = ctx.movedOps(tab.id, d, check);
        if (!moves.ops.length) return { ok: true, summary: "Already there", ...report };
        return ctx.commit(batch(moves.ops), `Reached ${Object.entries(want).map(([id, v]) => `${d.mates[id].name} ${v}${unitOf(d.mates[id])}`).join(", ")}`, report);
      },
    },
    {
      name: "find_joint_limits",
      description:
        "Sweep one joint through its range with the solver (every other joint free, as reach_pose) and report the usable range: how far it turns or slides each way before the mechanism jams, the value where it first jams, why (mates that can no longer all be met, a cam's follower at its limit, or two parts colliding), and the instance pair involved. Starts from the current value and steps outward both ways up to the joint's limits (or ±180°, ±100 mm, or from/to). Clashes are checked when the mesh kernel is available; overlaps already there at the start are ignored. Read-only; capped at 60 s. " +
        'Example: { "joint": "Rocker pivot", "step": 2 } → usable -12°…38°, jams at 40° (Rocker against Frame, overlap 3.1 mm³).',
      parameters: obj({
        tab: TAB,
        joint: str("The joint to sweep (mate id or name)"),
        from: { type: "number", description: "Lowest value to try (degrees or mm)" },
        to: { type: "number", description: "Highest value to try" },
        step: { type: "number", exclusiveMinimum: 0, description: "Step (default 2° or 1 mm)" },
        clashes: { type: "boolean", description: "Stop at the first collision between parts (default true when meshes are available)" },
        min_volume: { type: "number", minimum: 0, description: "Overlap that counts as a collision, mm³ (default 1)" },
      }, ["joint"]),
      async run(args) {
        const { tab, data: d, error } = await ctx.liveAsm(args.tab);
        if (!tab || !d) return { ok: false, error: error! };
        const drive = host.assembly?.drive;
        if (!drive) return { ok: false, error: "The assembly solver is not available here." };
        const jm = mateArg(d, args.joint, "joint");
        if (!jm.mate) return { ok: false, error: jm.error! };
        const m = jm.mate;
        if (!PRIMARY[m.kind]) return { ok: false, error: `${m.name} is a ${m.kind} mate; sweep a revolute, slider, cylindrical or pin-slot joint` };
        const rot = isRot(m), u = unitOf(m);
        const lim = m.limits?.find((l) => l.dof === PRIMARY[m.kind]);
        const r0 = ctx.solve(d);
        if ("error" in r0) return { ok: false, error: r0.error };
        const v0 = jointValues(d, r0)[m.id] ?? 0;
        const lo = typeof args.from === "number" ? args.from : lim?.min ?? v0 - (rot ? 180 : 100);
        const hi = typeof args.to === "number" ? args.to : lim?.max ?? v0 + (rot ? 180 : 100);
        if (lo > v0 + 1e-9 || hi < v0 - 1e-9) return { ok: false, error: `${m.name} is at ${r3(v0)}${u}, outside ${lo}…${hi}${u}` };
        const step = typeof args.step === "number" ? args.step : rot ? 2 : 1;
        const minVol = typeof args.min_volume === "number" ? args.min_volume : 1;
        // Meshes for the clash check, and the overlaps already there (pins in holes, parts modelled touching).
        const live = Object.values(d.instances).filter((i) => !i.suppressed);
        const meshes: { id: string; positions: ArrayLike<number>; indices: ArrayLike<number>; transform: M16 }[] = [];
        const wantClash = args.clashes !== false && !!host.interference;
        if (wantClash) {
          for (const i of live) {
            const { body } = await ctx.partBody(i);
            if (body?.mesh) meshes.push({ id: i.id, positions: body.mesh.positions, indices: body.mesh.indices, transform: i.transform });
          }
        }
        const pairsAll: [string, string][] = [];
        for (let x = 0; x < meshes.length; x++) for (let y = x + 1; y < meshes.length; y++) pairsAll.push([meshes[x].id, meshes[y].id]);
        const overlap = async (tr: Record<string, M16>) => {
          if (!wantClash || !pairsAll.length) return new Map<string, number>();
          // Only a pair with a part that moved can start to collide; the rest keep their starting overlap.
          const movedId = (id: string) => (tr[id] ?? []).some((v, k) => Math.abs(v - (r0.transforms[id]?.[k] ?? v)) > 1e-9);
          const pairs = tr === r0.transforms ? pairsAll : pairsAll.filter(([a, b]) => movedId(a) || movedId(b));
          if (!pairs.length) return new Map<string, number>();
          const hits = await host.interference!(meshes.map((x) => ({ ...x, transform: tr[x.id] ?? x.transform })), pairs);
          return new Map(hits.map((h) => [`${h.a}|${h.b}`, h.volume]));
        };
        const { up, down, timedOut } = await sweepJoint({ d, mate: m, from: r0.transforms, value: v0, lo, hi, step, drive, overlap, minVolume: minVol, explain: (r) => camWhy(host, d, r) });
        const usable: [number, number] = [r3(down.reached), r3(up.reached)];
        const first = [up.jam, down.jam].filter(Boolean).sort((p, q) => Math.abs(p!.at - v0) - Math.abs(q!.at - v0))[0] ?? null;
        return {
          ok: true,
          summary: `${m.name}: usable ${usable[0]}…${usable[1]}${u}${first ? `; jams at ${first.at}${u} (${first.instances.join(" and ")})` : ""}${timedOut ? "; stopped at the 60 s cap" : ""}`,
          joint: m.name,
          now: r3(v0),
          unit: rot ? "deg" : "mm",
          usable,
          step,
          searched: [r3(lo), r3(hi)],
          jams: { up: up.jam, down: down.jam },
          ...(first ? { first_jam: first } : {}),
          clashes_checked: wantClash && pairsAll.length > 0,
          ...(timedOut ? { note: "stopped at the 60 s cap; the range is what was reached" } : {}),
        };
      },
    },
  ];
  return tools;
}

export interface Jam {
  /** The joint value it could not reach (degrees or mm). */
  at: number;
  reason: string;
  /** The instance pair (names) involved. */
  instances: string[];
}

/**
 * Sweep joint `mate` from `value` up to `hi` and down to `lo` in `step`s, every other joint free (each step
 * from the last pose), and stop each way at the first value the solver cannot meet or, with `overlap`, where
 * two parts collide by more than `minVolume` mm³ beyond what they overlapped at the start. 60 s cap.
 */
export async function sweepJoint(o: {
  d: AssemblyData;
  mate: Mate;
  from: Record<string, M16>;
  value: number;
  lo: number;
  hi: number;
  step: number;
  drive: (asm: unknown, drives: { mate: string; value: number }[]) => AssemblySolve;
  overlap?: (t: Record<string, M16>) => Promise<Map<string, number>>;
  minVolume?: number;
  explain?: (r: AssemblySolve) => Promise<string[]>;
}): Promise<{ up: { reached: number; jam: Jam | null }; down: { reached: number; jam: Jam | null }; timedOut: boolean }> {
  const { d, mate: m } = o;
  const name = (id: string) => d.instances[id]?.name ?? id;
  const pairOf = (mateId: string) => {
    const mm = d.mates[mateId];
    return mm ? [name(d.connectors[mm.a]?.instance ?? ""), name(d.connectors[mm.b]?.instance ?? "")] : [];
  };
  const base = o.overlap ? await o.overlap(o.from) : new Map<string, number>();
  const t0 = Date.now();
  let timedOut = false;
  const sweep = async (dir: 1 | -1): Promise<{ reached: number; jam: Jam | null }> => {
    const end = dir > 0 ? o.hi : o.lo;
    let t = o.from;
    let last = o.value;
    for (let k = 1; ; k++) {
      const v = o.value + dir * k * o.step;
      if (dir > 0 ? v > end + 1e-9 : v < end - 1e-9) break;
      if (Date.now() - t0 > TIME_CAP_MS) {
        timedOut = true;
        break;
      }
      const r = o.drive(solverInput(d, { transforms: t }), [{ mate: m.id, value: v }]);
      if (r.status === "conflicting") {
        const um = r.mates.filter((x) => x.status === "unsatisfied" && x.id !== m.id);
        const cams = o.explain ? await o.explain(r) : [];
        const rel = (r.relations ?? []).find((x) => x.status === "unsatisfied");
        const rr = rel && d.relations[rel.id];
        const pair = um.length ? pairOf(um[0].id) : rr ? [...new Set([...pairOf(rr.mate_a), ...pairOf(rr.mate_b)])] : pairOf(m.id);
        const reason = cams.length ? cams.join("; ") : um.length ? `${um.map((x) => d.mates[x.id]?.name ?? x.id).join(", ")} can no longer be met` : "the mates can no longer all be met";
        return { reached: last, jam: { at: r3(v), reason, instances: pair } };
      }
      if (o.overlap) {
        for (const [key, vol] of await o.overlap(r.transforms)) {
          const grew = vol - (base.get(key) ?? 0);
          if (grew > (o.minVolume ?? 1)) {
            const [a, b] = key.split("|");
            return { reached: last, jam: { at: r3(v), reason: `${name(a)} and ${name(b)} collide (${r3(grew)} mm³ of new overlap)`, instances: [name(a), name(b)] } };
          }
        }
      }
      t = r.transforms;
      last = v;
    }
    return { reached: last, jam: null };
  };
  const up = await sweep(1);
  const down = await sweep(-1);
  return { up, down, timedOut };
}

/**
 * A motion link's relation kind from recorded [driver, follower] pairs: sorted, the driver's values all
 * different, periodic over 360° when a revolute driver's record spans most of a turn (or over `period`).
 */
export function motionRecord(driver: Mate, pairs: [number, number][], period?: number, cycleStep?: number): { kind?: { type: "motion_link"; a: number[]; b: number[]; period?: number; cycle_step?: number }; error?: string } {
  const p = [...pairs].sort((x, y) => x[0] - y[0]);
  if (p.length < 2) return { error: "a record needs two or more [driver, follower] samples" };
  const dup = p.findIndex((x, i) => i > 0 && x[0] === p[i - 1][0]);
  if (dup > 0) return { error: `two samples at driver ${p[dup][0]}${unitOf(driver)}: the driver's values must all differ` };
  const span = p.at(-1)![0] - p[0][0];
  const per = period === 0 ? undefined : (period ?? (isRot(driver) && (span >= 270 && span < 360 || cycleStep != null) ? 360 : undefined));
  if (per != null && per > 0 && span >= per) return { error: `the record spans ${r3(span)}${unitOf(driver)}, a period of ${per} or more; drop the repeated end or lengthen the period` };
  return { kind: { type: "motion_link", a: p.map((x) => x[0]), b: p.map((x) => x[1]), ...(per ? { period: per } : {}), ...(cycleStep != null && cycleStep !== 0 ? { cycle_step: cycleStep } : {}) } };
}

/** A saved animation's keyframes as [driver, follower] pairs (both joints must be in a keyframe to count). */
export function animationPairs(keyframes: { values: Record<string, number> }[], driver: string, follower: string): [number, number][] {
  return keyframes.filter((k) => driver in k.values && follower in k.values).map((k) => [k.values[driver], k.values[follower]]);
}

/** Distance between solved joint value and target, wrapping rotational angles modulo 360°. */
export function jointError(mate: Mate, got: number, want: number): number {
  if (!isRot(mate)) return Math.abs(got - want);
  return Math.abs((((got - want) % 360) + 540) % 360 - 180);
}

/** Tool names, for the assembly assistants' lists. */
export const JOINT_TOOL_NAMES = ["add_cam_coupling", "set_cam_profile", "inspect_cam", "add_motion_link", "add_as_built_joint", "reach_pose", "find_joint_limits"] as const;

