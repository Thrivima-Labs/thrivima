/**
 * Motion studies over MCP: run_motion_study, read_motion_results and
 * export_motion_csv, the Assembly tab's Motion study panel for agents. The
 * sampler, the torque estimate, the collision timeline and the CSV are the
 * app's own module (apps/web/src/tabs/assembly/motion/study.ts), loaded by
 * path like the URDF builder; the solve is the same wasm `assembly_drive`
 * the app calls, and collisions come from the Manifold contact check the
 * other assembly tools use. Studies are saved in the tab's `motion_studies`
 * collection exactly as the app stores them, so a study an agent ran opens
 * in the panel with its results, and the other way round.
 */
import { assemblyData, followConnectors, solverInput, withPartNames, type AssemblyData, type BodyView, type Document, type JsonSchema, type Tab, type ToolDef } from "@graphicad/ai-core";
import { partMaterial } from "@graphicad/ai-core/src/bomRows";
import { RemoteDocHost } from "./docTools";
import type { Rest } from "./rest";

// ------------------------------------------------------------------ the app's module, by path

type M16 = number[];
type V3 = [number, number, number];
/** The parts of motion/study.ts these tools use (typed here so this package's typecheck does not walk into the app). */
export interface MotionModule {
  MOTION_STUDIES: string;
  TORQUE_FORMULA: string;
  validateStudy(study: Study, joints: Joint[], relations: { mate_a: string; mate_b?: string; suppressed?: boolean }[]): string[];
  runStudy(input: Record<string, unknown>): Result;
  checkCollisions(result: Result, opts: { pairs: [string, string][]; boxes: Map<string, { min: V3; max: V3 }>; maxSamples?: number; check(t: Record<string, M16>, pairs: [string, string][]): Promise<{ a: string; b: string; penetration_depth: number; volume_estimate: number }[]> }): Promise<{ events: Summary["collisions"]; samples: number }>;
  motionPairs(input: Record<string, unknown>): [string, string][];
  studyCsv(result: Result, joints: Joint[]): string;
  csvColumns(joints: Joint[], motors: { name: string; rotation: boolean }[]): string[];
  summaryOf(r: Summary): Summary;
  studyKey(collections: Record<string, Record<string, unknown>> | undefined, study: Study): string;
}
export interface MassModule { partBodyMass(positions: ArrayLike<number>, indices: ArrayLike<number> | null, density: number | null | undefined): { mass: number; com: V3; inertia: number[] } | null }
interface Motor { id: string; name: string; mate: string; speed: number; accel: number; start: number; duration: number; direction: 1 | -1; after?: string; rated?: number }
interface Study { id: string; name: string; motors: Motor[]; rate?: number; propagate?: boolean; gravity?: V3; order?: string; last_run?: Summary }
interface Joint { id: string; name: string; rotation: boolean; min?: number | null; max?: number | null }
interface Summary {
  study: string; name: string; cycle_time: number; rate: number; samples: number;
  motors: { id: string; name: string; joint: string; rotation: boolean; start: number; end: number; travel: number; peak_speed: number; peak_speed_at: number; commanded_speed: number; peak_torque: number; peak_torque_at: number; peak_gravity: number; peak_moving_torque: number; rated: number | null; over_rated: boolean; held_back?: unknown }[];
  joints: { id: string; name: string; rotation: boolean; driven: boolean; peak_speed: number; peak_speed_at: number; travel: number }[];
  collisions: { a: string; b: string; from: number; to: number; depth: number; at: number; volume: number }[] | null;
  collision_samples?: number; massless: string[]; warnings: string[]; formula: string; assembly_key?: string; ran_at?: string;
}
type Result = Summary & { sampled: { t: number; extra?: boolean; transforms: Record<string, M16> }[] };

const WEB = new URL("../../../apps/web/src/tabs/assembly/motion/", import.meta.url);
let studyMod: Promise<MotionModule> | null = null;
let massMod: Promise<MassModule> | null = null;
const webModule = <T>(file: string): Promise<T> => import(new URL(file, WEB).href) as Promise<T>;
const motion = () => (studyMod ??= webModule<MotionModule>("study.ts"));
const massModule = () => (massMod ??= webModule<MassModule>("mass.ts"));
/** The published bundle has no apps/web beside it: its entry hands the modules in, bundled. */
export function provideMotionModules(m: { study: MotionModule; mass: MassModule }): void {
  studyMod = Promise.resolve(m.study);
  massMod = Promise.resolve(m.mass);
}

// ------------------------------------------------------------------ helpers

const DOC: JsonSchema = { type: "string", minLength: 1, description: "Document id (from list_documents or create_document)" };
const BRANCH: JsonSchema = { type: "string", minLength: 1, description: "Branch name; default the document's default branch (main)" };
const TAB: JsonSchema = { type: "string", minLength: 1, description: "Assembly tab: its id or name (default the only one)" };
const STUDY: JsonSchema = { type: "string", minLength: 1, description: "A saved motion study: its id or name" };
const obj = (properties: Record<string, JsonSchema>, required: string[] = [], description?: string): JsonSchema => ({ type: "object", properties, required, additionalProperties: false, ...(description ? { description } : {}) });
const num = (description: string, extra: Partial<JsonSchema> = {}): JsonSchema => ({ type: "number", description, ...extra } as JsonSchema);
const MOTOR: JsonSchema = obj({
  name: { type: "string", minLength: 1, description: "The motor's name (unique in the study)" },
  joint: { type: "string", minLength: 1, description: "The revolute or slider mate it drives: name or id" },
  speed: num("Cruise speed: deg/s (revolute) or mm/s (slider)", { exclusiveMinimum: 0 }),
  acceleration: num("Ramp acceleration and deceleration: deg/s² or mm/s²", { exclusiveMinimum: 0 }),
  start: num("Seconds from the study's start, or the delay after `after` ends (default 0)", { minimum: 0 }),
  duration: num("Seconds the move lasts, ramps included", { exclusiveMinimum: 0 }),
  direction: { type: "string", enum: ["positive", "negative"], description: "Which way the joint turns or slides (default positive)" },
  after: { type: "string", minLength: 1, description: "Another motor of this study (by name): this one starts when it ends" },
  rated: num("What the motor is rated for: N·m (revolute) or N (slider); the results flag a motor that needs more", { exclusiveMinimum: 0 }),
}, ["name", "joint", "speed", "acceleration", "duration"]);
const DEFINITION: JsonSchema = obj({
  name: { type: "string", minLength: 1, description: "Study name; a saved study of this name is replaced" },
  motors: { type: "array", minItems: 1, items: MOTOR, description: "Motors, each on a revolute or slider joint" },
  rate: { type: "integer", minimum: 1, maximum: 1000, description: "Samples per second (default 60)" },
  relations_follow: { type: "boolean", description: "Joints a relation (gear, belt, rack and pinion, screw) ties to a motor's joint follow it (default true); every other joint holds still" },
  gravity: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: "Gravity in assembly axes, m/s² (default [0, 0, -9.81])" },
}, ["name", "motors"], "The study to run (saved unless dry_run)");

type Ctx = { host: RemoteDocHost; tab: Tab; data: AssemblyData; collections: Record<string, Record<string, unknown>> };
const r4 = (v: number) => Math.round(v * 1e4) / 1e4;
const lower = (s: string) => s.trim().toLowerCase();

async function openAsm(rest: Rest, args: Record<string, unknown>): Promise<Ctx | { error: string }> {
  const host = await RemoteDocHost.open(rest, String(args.document_id), typeof args.branch === "string" ? args.branch : undefined);
  const tabs = Object.values(host.doc().tabs).filter((t) => t.kind.type === "assembly");
  if (!tabs.length) return { error: "The document has no Assembly; make one with create_tab type assembly." };
  let tab: Tab | undefined;
  if (typeof args.tab === "string") tab = tabs.find((t) => t.id === args.tab) ?? tabs.find((t) => lower(t.name) === lower(String(args.tab)));
  else if (tabs.length === 1) tab = tabs[0];
  if (!tab) return { error: typeof args.tab === "string" ? `No Assembly ${JSON.stringify(args.tab)}; assemblies: ${tabs.map((t) => t.name).join(", ")}.` : `Name the tab: assemblies are ${tabs.map((t) => t.name).join(", ")}.` };
  const collections = ((tab.kind as { collections?: Record<string, Record<string, unknown>> }).collections ?? {});
  return { host, tab, data: assemblyData(collections), collections };
}

const PRIMARY: Record<string, string> = { revolute: "rz", slider: "tz", cylindrical: "tz", pin_slot: "rz" };
function jointsOf(d: AssemblyData): { all: Joint[]; motor: Joint[] } {
  const all = Object.values(d.mates).filter((m) => PRIMARY[m.kind] && !m.suppressed).map((m) => {
    const lim = m.limits?.find((l) => l.dof === PRIMARY[m.kind]);
    return { id: m.id, name: m.name || m.id, rotation: PRIMARY[m.kind].startsWith("r"), min: lim?.min ?? null, max: lim?.max ?? null, kind: m.kind };
  });
  return { all: all.map(({ kind: _k, ...j }) => j), motor: all.filter((j) => j.kind === "revolute" || j.kind === "slider").map(({ kind: _k, ...j }) => j) };
}

function studiesOf(c: Ctx, mod: MotionModule): Study[] {
  return Object.values((c.collections[mod.MOTION_STUDIES] ?? {}) as Record<string, Study>).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
}
function findStudy(c: Ctx, mod: MotionModule, key: string): Study | undefined {
  const all = studiesOf(c, mod);
  return all.find((s) => s.id === key) ?? all.find((s) => lower(s.name) === lower(key));
}

/** A definition in the tools' words (joint and motor names, acceleration, direction) as the app stores it. */
function studyFrom(def: Record<string, unknown>, joints: Joint[], id: string, keep?: Study): Study | { error: string } {
  const motorsIn = def.motors as Record<string, unknown>[];
  const ids = motorsIn.map((_, i) => `${id}m${i + 1}`);
  const names = motorsIn.map((m) => lower(String(m.name)));
  const motors: Motor[] = [];
  for (const [i, m] of motorsIn.entries()) {
    const jk = String(m.joint);
    const j = joints.find((x) => x.id === jk) ?? joints.find((x) => lower(x.name) === lower(jk));
    if (!j) return { error: `motors[${i}] (${String(m.name)}): no revolute or slider joint ${JSON.stringify(jk)}; joints: ${joints.map((x) => x.name).join(", ") || "none"}.` };
    if (names.indexOf(names[i]) !== i) return { error: `motors[${i}]: two motors are called ${JSON.stringify(m.name)}.` };
    let after: string | undefined;
    if (typeof m.after === "string") {
      const k = names.indexOf(lower(m.after));
      if (k < 0) return { error: `motors[${i}] (${String(m.name)}): after ${JSON.stringify(m.after)} is not a motor of this study; motors: ${motorsIn.map((x) => x.name).join(", ")}.` };
      after = ids[k];
    }
    motors.push({
      id: ids[i], name: String(m.name), mate: j.id, speed: Number(m.speed), accel: Number(m.acceleration), start: typeof m.start === "number" ? m.start : 0,
      duration: Number(m.duration), direction: m.direction === "negative" ? -1 : 1, ...(after ? { after } : {}), ...(typeof m.rated === "number" ? { rated: m.rated } : {}),
    });
  }
  return {
    id, name: String(def.name), motors, rate: typeof def.rate === "number" ? def.rate : 60, propagate: def.relations_follow !== false,
    ...(Array.isArray(def.gravity) ? { gravity: def.gravity as V3 } : {}), ...(keep?.order ? { order: keep.order } : {}),
  };
}

/** Bodies (with meshes) of the instances' parts, rebuilt once per Component and configuration. */
async function partBodies(c: Ctx): Promise<Map<string, BodyView | null>> {
  const out = new Map<string, BodyView | null>();
  const regens = new Map<string, BodyView[] | null>();
  for (const i of Object.values(c.data.instances)) {
    if (i.suppressed) continue;
    const k = `${i.source.tab}\u0001${i.source.configuration ?? ""}`;
    if (!regens.has(k)) {
      const v = await c.host.regenTab(i.source.tab, i.source.configuration ?? null).catch(() => null);
      const ps = c.host.doc().tabs[i.source.tab];
      regens.set(k, v ? withPartNames(v.bodies, ps?.kind.type === "part_studio" ? ps.kind : null) : null);
    }
    out.set(i.id, regens.get(k)?.find((b) => b.id === i.source.part) ?? null);
  }
  return out;
}

interface Prepared {
  study: Study;
  joints: Joint[];
  motorJoints: Joint[];
  relations: { mate_a: string; mate_b?: string; suppressed?: boolean }[];
  run(opts: { collisions: boolean }): Promise<Result>;
}

/** Everything a run needs: followed connectors, the start pose, masses and the solver call. */
async function prepare(c: Ctx, mod: MotionModule, study: Study): Promise<Prepared | { error: string }> {
  const { all, motor } = jointsOf(c.data);
  const relations = Object.values(c.data.relations) as { mate_a: string; mate_b?: string; suppressed?: boolean }[];
  const errs = mod.validateStudy(study, motor, relations);
  if (errs.length) return { error: errs.join(" ") };
  const bodies = await partBodies(c);
  // Connectors follow their faces and edges, as the app and the other assembly tools re-place them.
  const changes = followConnectors(c.data.connectors, (inst) => (bodies.has(inst) ? bodies.get(inst) : undefined));
  const connectors = Object.values({ ...c.data.connectors, ...Object.fromEntries(changes.filter((x) => x.kind !== "lost").map((x) => [x.connector.id, x.connector])) });
  const asm = c.host.assembly;
  const r0 = asm.solve(solverInput(c.data, { connectors }));
  if ((r0 as { error?: string }).error) return { error: `The assembly does not solve: ${(r0 as { error?: string }).error}` };
  const start = Object.fromEntries(all.map((j) => [j.id, r0.mates.find((m) => m.id === j.id)?.values?.[0]?.value ?? 0]));
  const startTransforms = Object.fromEntries(Object.values(c.data.instances).map((i) => [i.id, r0.transforms[i.id] ?? i.transform]));
  const doc = c.host.doc() as Document;
  const props: Record<string, Record<string, unknown>> = {};
  for (const t of Object.values(doc.tabs).filter((x) => x.kind.type === "bom")) Object.assign(props, ((t.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.properties ?? {}) as Record<string, Record<string, unknown>>);
  const { partBodyMass } = await massModule();
  const mass: Record<string, ReturnType<MassModule["partBodyMass"]>> = {};
  const boxes = new Map<string, { min: V3; max: V3 }>();
  for (const i of Object.values(c.data.instances)) {
    const b = bodies.get(i.id);
    if (!b?.mesh || b.kind === "surface") continue;
    const key = `${i.source.tab}:${i.source.part}`;
    const t = doc.tabs[i.source.tab];
    const own = t?.kind.type === "part_studio" ? ((t.kind.collections?.parts?.[i.source.part] ?? {}) as { density?: number }) : {};
    const density = own.density ?? partMaterial(doc as never, key, props[key]).density;
    mass[i.id] = partBodyMass(b.mesh.positions, b.mesh.indices, density);
    const p = b.mesh.positions;
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (let k = 0; k + 2 < p.length; k += 3) for (let a = 0; a < 3; a++) {
      lo[a] = Math.min(lo[a], p[k + a]);
      hi[a] = Math.max(hi[a], p[k + a]);
    }
    if (p.length >= 9) boxes.set(i.id, { min: lo, max: hi });
  }
  const nameOf = (id: string) => c.data.instances[id]?.name ?? id;
  const drive = (drives: { mate: string; value: number }[], from: Record<string, M16>, withRelations: boolean) =>
    asm.drive(solverInput(c.data, { transforms: from, connectors, ...(withRelations ? {} : { relations: [] }) }), drives);
  return {
    study, joints: all, motorJoints: motor, relations,
    async run({ collisions }) {
      const result = mod.runStudy({ study, joints: all, relations, start, startTransforms, mass, drive });
      result.massless = result.massless.map(nameOf);
      if (collisions) {
        const mated = Object.values(c.data.mates).filter((m) => !m.suppressed).flatMap((m) => {
          const a = c.data.connectors[m.a]?.instance, b = c.data.connectors[m.b]?.instance;
          return a && b ? [[a, b] as [string, string]] : [];
        });
        const groups = Object.values(c.data.groups as Record<string, { instances: string[]; suppressed?: boolean }>).filter((g) => !g.suppressed).map((g) => g.instances);
        const ignored = new Set(Object.keys(c.collections.interference_ignores ?? {}));
        const pairs = mod.motionPairs({ instances: Object.values(c.data.instances), mated, groups, ignored, sampled: result.sampled });
        const res = await mod.checkCollisions(result, {
          pairs, boxes, maxSamples: 120,
          async check(tr, ps) {
            const ids = [...new Set(ps.flat())];
            const meshes = ids.flatMap((id) => {
              const m = bodies.get(id)?.mesh;
              return m ? [{ id, positions: m.positions, indices: m.indices, transform: tr[id] }] : [];
            });
            const found = await c.host.contacts(meshes, ps, 0);
            // Overlaps thinner than the app's touch tolerance (0.02 mm) are faceting, not clashes.
            return found.filter((x) => x.overlap && (x.depth ?? 0) > 0.02).map((x) => ({ a: x.a, b: x.b, penetration_depth: x.depth ?? 0, volume_estimate: 0 }));
          },
        });
        result.collisions = (res.events ?? []).map((e) => ({ ...e, a: nameOf(e.a), b: nameOf(e.b) }));
        result.collision_samples = res.samples;
      }
      result.assembly_key = mod.studyKey(c.collections, study);
      result.ran_at = new Date().toISOString();
      return result;
    },
  };
}

/** The results for an agent to read: units spelled out, the over-rated motors first. */
function resultView(s: Summary) {
  return {
    cycle_time_s: r4(s.cycle_time),
    over_rated: s.motors.filter((m) => m.over_rated).map((m) => m.name),
    motors: s.motors.map((m) => ({
      name: m.name, joint: m.joint, start_s: m.start, end_s: m.end, travel: `${r4(m.travel)} ${m.rotation ? "deg" : "mm"}`,
      peak_speed: `${r4(m.peak_speed)} ${m.rotation ? "deg/s" : "mm/s"}`, peak_speed_at_s: r4(m.peak_speed_at),
      peak_torque: `${r4(m.peak_torque)} ${m.rotation ? "N·m" : "N"}`, peak_torque_at_s: r4(m.peak_torque_at), gravity_share: r4(m.peak_gravity),
      rated: m.rated != null ? `${m.rated} ${m.rotation ? "N·m" : "N"}` : null, over_rated: m.over_rated,
      ...(m.held_back ? { held_back: m.held_back } : {}),
    })),
    following: s.joints.filter((j) => !j.driven).map((j) => ({ joint: j.name, peak_speed: `${r4(j.peak_speed)} ${j.rotation ? "deg/s" : "mm/s"}` })),
    collisions: s.collisions == null ? "not checked" : s.collisions.map((c) => ({ a: c.a, b: c.b, from_s: r4(c.from), to_s: r4(c.to), depth_mm: r4(c.depth), deepest_at_s: r4(c.at) })),
    ...(s.collision_samples != null ? { collision_samples: s.collision_samples } : {}),
    samples: s.samples, rate_hz: s.rate,
    ...(s.massless.length ? { massless: s.massless } : {}),
    ...(s.warnings.length ? { warnings: s.warnings } : {}),
    torque_formula: s.formula,
  };
}

// ------------------------------------------------------------------ tools

export function motionMcpTools(rest: Rest): ToolDef[] {
  const tools: ToolDef[] = [
    {
      name: "run_motion_study",
      description:
        "Run a motion study on an Assembly (the Assembly tab's Motion study panel): motors on revolute or slider joints, each with a speed, an acceleration (trapezoidal ramps), a start (or `after` another motor) and a duration, sampled through the mate solver at a fixed rate (60 Hz). Joints a gear, belt, rack or screw relation ties to a motor's joint follow it; the rest hold still. Returns the cycle time, each motor's peak speed and peak torque (N·m) or force (N) with when, flags motors over their rated value, lists collisions between moving parts that are not mated (from–to, depth, deepest moment), and the torque formula used (τ = M(q)·q̈ + G(q) from the parts' materials). " +
        "Pass `definition` for a new or replaced study, or `study` to run a saved one. Saved with its results unless dry_run is true (then nothing is written).",
      parameters: obj({
        document_id: DOC, branch: BRANCH, tab: TAB, study: STUDY, definition: DEFINITION,
        collisions: { type: "boolean", description: "Check moving, unmated pairs for collisions (default true; up to 120 poses)" },
        dry_run: { type: "boolean", description: "Run and report without saving the study or its results (default false)" },
      }, ["document_id"]),
      mutates: true,
      async run(args) {
        const mod = await motion();
        const c = await openAsm(rest, args);
        if ("error" in c) return { ok: false, error: c.error };
        const dry = args.dry_run === true;
        const ro = c.host.readOnlyReason();
        if (ro && !dry) return { ok: false, error: `${ro} Pass dry_run: true to run the study without saving it.` };
        let study: Study;
        const existing = typeof args.study === "string" ? findStudy(c, mod, args.study) : undefined;
        if (typeof args.study === "string" && !existing && !args.definition) {
          const names = studiesOf(c, mod).map((s) => s.name);
          return { ok: false, error: `No motion study ${JSON.stringify(args.study)} in ${c.tab.name}; ${names.length ? `studies: ${names.join(", ")}` : "it has none yet: pass definition"}.` };
        }
        if (args.definition) {
          const def = args.definition as Record<string, unknown>;
          const same = existing ?? findStudy(c, mod, String(def.name));
          const id = same?.id ?? c.host.newId("ms");
          const built = studyFrom(def, jointsOf(c.data).motor, id, same);
          if ("error" in built) return { ok: false, error: built.error };
          if (!same) built.order = c.host.orderKeyBetween(studiesOf(c, mod).at(-1)?.order ?? null, null);
          study = built;
        } else if (existing) study = existing;
        else return { ok: false, error: "Pass definition (motors to run) or study (a saved study's name)." };
        const prep = await prepare(c, mod, study);
        if ("error" in prep) return { ok: false, error: prep.error };
        const result = await prep.run({ collisions: args.collisions !== false });
        const view = resultView(result);
        const summary = `${study.name}: cycle ${r4(result.cycle_time)} s` +
          `${view.over_rated.length ? `, over rating: ${view.over_rated.join(", ")}` : ""}` +
          `${Array.isArray(view.collisions) ? `, ${view.collisions.length} collision${view.collisions.length === 1 ? "" : "s"}` : ""}`;
        if (dry) return { ok: true, summary: `${summary} (dry run: nothing saved)`, dry_run: true, study: { id: study.id, name: study.name }, results: view };
        const saved = { ...study, last_run: mod.summaryOf(result) };
        const applied = await c.host.apply({ op: "set_entry", tab: c.tab.id, collection: mod.MOTION_STUDIES, id: study.id, value: saved } as never, { kind: "other", label: `Ran motion study ${study.name}` });
        if (!applied.ok) return { ok: false, error: applied.error };
        return { ok: true, summary, saved: true, study: { id: study.id, name: study.name }, results: view };
      },
    },
    {
      name: "read_motion_results",
      description:
        "Read an Assembly's motion studies and their last results (as saved by run_motion_study or the app's Motion study panel). With `study`: its motors and its results, marked stale when the assembly or the study changed since the run. Without: every study with its cycle time and flags.",
      parameters: obj({ document_id: DOC, branch: BRANCH, tab: TAB, study: STUDY }, ["document_id"]),
      async run(args) {
        const mod = await motion();
        const c = await openAsm(rest, args);
        if ("error" in c) return { ok: false, error: c.error };
        const all = studiesOf(c, mod);
        const stale = (s: Study) => !!s.last_run && s.last_run.assembly_key !== mod.studyKey(c.collections, s);
        const { all: joints } = jointsOf(c.data);
        const jointName = (id: string) => joints.find((j) => j.id === id)?.name ?? id;
        if (typeof args.study !== "string") {
          return {
            ok: true, tab: c.tab.name,
            studies: all.map((s) => ({
              id: s.id, name: s.name, motors: s.motors.length,
              ...(s.last_run ? { cycle_time_s: r4(s.last_run.cycle_time), over_rated: s.last_run.motors.filter((m) => m.over_rated).map((m) => m.name), collisions: s.last_run.collisions?.length ?? null, stale: stale(s), ran_at: s.last_run.ran_at } : { results: "not run yet" }),
            })),
          };
        }
        const s = findStudy(c, mod, args.study);
        if (!s) return { ok: false, error: `No motion study ${JSON.stringify(args.study)} in ${c.tab.name}; studies: ${all.map((x) => x.name).join(", ") || "none"}.` };
        const motorName = (id?: string) => s.motors.find((m) => m.id === id)?.name;
        return {
          ok: true,
          study: {
            id: s.id, name: s.name, rate_hz: s.rate ?? 60, relations_follow: s.propagate !== false, gravity: s.gravity ?? [0, 0, -9.81],
            motors: s.motors.map((m) => ({ name: m.name, joint: jointName(m.mate), speed: m.speed, acceleration: m.accel, start: m.start, duration: m.duration, direction: m.direction < 0 ? "negative" : "positive", ...(m.after ? { after: motorName(m.after) } : {}), ...(m.rated != null ? { rated: m.rated } : {}) })),
          },
          ...(s.last_run ? { results: resultView(s.last_run), stale: stale(s), ran_at: s.last_run.ran_at } : { results: null, note: "Not run yet: run_motion_study with this study." }),
        };
      },
    },
    {
      name: "export_motion_csv",
      description:
        "Run a saved motion study again and write its samples as CSV (the Motion study panel's CSV): time_s, then each joint's position and speed (<joint>_deg and <joint>_deg_s, or _mm and _mm_s), then each motor's commanded acceleration and torque (<motor>_accel_deg_s2 and <motor>_torque_Nm, or _mm_s2 and _force_N), one row per sample. Nothing in the document changes.",
      parameters: obj({
        document_id: DOC, branch: BRANCH, tab: TAB, study: STUDY,
        path: { type: "string", minLength: 1, description: "Where to write the .csv (absolute, or relative to the working directory)" },
        rate: { type: "integer", minimum: 1, maximum: 1000, description: "Samples per second for this export (default: the study's)" },
      }, ["document_id", "study", "path"]),
      async run(args) {
        const mod = await motion();
        const c = await openAsm(rest, args);
        if ("error" in c) return { ok: false, error: c.error };
        if (!/\.csv$/i.test(String(args.path))) return { ok: false, error: `path must end in .csv; got ${JSON.stringify(args.path)}.` };
        const s = findStudy(c, mod, String(args.study));
        if (!s) return { ok: false, error: `No motion study ${JSON.stringify(args.study)} in ${c.tab.name}; studies: ${studiesOf(c, mod).map((x) => x.name).join(", ") || "none"}.` };
        const prep = await prepare(c, mod, typeof args.rate === "number" ? { ...s, rate: args.rate } : s);
        if ("error" in prep) return { ok: false, error: prep.error };
        const result = await prep.run({ collisions: false });
        const csv = mod.studyCsv(result, prep.joints);
        const path = c.host.writeFile(String(args.path), new TextEncoder().encode(csv));
        const columns = csv.slice(0, csv.indexOf("\n")).split(",");
        return { ok: true, summary: `Wrote ${result.samples} samples of ${s.name} (${r4(result.cycle_time)} s at ${result.rate} Hz)`, path, columns, rows: result.samples, cycle_time_s: r4(result.cycle_time) };
      },
    },
  ];
  // Schema validation, read-only refusal and thrown errors are runTool's, as for every other tool (tools.ts `call`).
  return tools;
}
