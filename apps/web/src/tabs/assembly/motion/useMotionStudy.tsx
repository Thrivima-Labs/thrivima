/**
 * The Assembly tab's Motion study: the right-dock panel (MotionStudyPanel),
 * its command, and the runs behind it. Studies live in the tab's
 * `motion_studies` collection, one entry per study, so every edit is one
 * `set_entry` and an agent's study (MCP run_motion_study) opens here as it
 * left it. A run samples the study through the mate solver in slices
 * (study.ts), checks the moving pairs with the interference worker, and
 * keeps the samples for playback; the summary is saved with the study.
 */
import { Timer } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Document, Op } from "../../../doc/types";
import type { InterferenceMesh } from "../../../kernel/interference";
import { local } from "../../../kernel/local";
import type { RegenBody } from "../../../partstudio/regen";
import { plural, toast, useCommands, useDock, useDockPanel } from "../../../ui";
import { partMaterial, studioPart } from "../../bomData";
import { download, safeFileName } from "../../exports";
import { IGNORES } from "../clashPairs";
import type { RigidGroup } from "../instanceTree";
import { boxOf, IDENT, newId, type Connector, type Instance, type M16, type Mate, type Relation, type SolveResult } from "../model";
import { PRIMARY } from "../robot";
import { exportDensity } from "../robotLinks";
import type { Trajectory } from "../trajectory";
import { partBodyMass } from "./mass";
import { MotionStudyPanel } from "./MotionStudyPanel";
import {
  checkCollisions, motionPairs, MOTION_STUDIES, recordTrajectory, runStudyAsync, sampleIndexAt, studyCsv, studyJson, studyKey, summaryOf, validateStudy,
  type BodyMass, type Box, type Motor, type MotionStudy, type StudyJoint, type StudyResult, type StudySummary,
} from "./study";

export const MOTION_PANEL = "assembly.motion";
/** Motors drive revolute and slider mates. */
const MOTOR_KINDS = new Set(["revolute", "slider"]);

export interface MotionCtx {
  tabId: string;
  doc: Document;
  readOnly: boolean;
  editReason: string | null;
  instances: Instance[];
  groups: RigidGroup[];
  mates: Mate[];
  /** Resolved connectors (as the solver gets them). */
  connectors: Record<string, Connector>;
  /** The tab's collections. */
  data: Record<string, Record<string, unknown>>;
  /** Mates the Joints panel drives (revolute, slider, cylindrical, pin slot). */
  jointMates: Mate[];
  solve: SolveResult | null;
  props: Record<string, Record<string, unknown>>;
  bodyOf: (inst: Instance | undefined) => RegenBody | undefined;
  loadingReason: string | null;
  set: (ops: Op[]) => boolean | void;
  entry: (collection: string, id: string, value: unknown) => Op;
  undoToast: (title: string, undo: () => void, description?: string) => void;
  orderKeyBetween: (a: string | null, b: string | null) => string;
  nameOf: (id: string) => string;
  checkMeshes: (list: Instance[], pose: (i: Instance) => M16) => InterferenceMesh[];
  /** Shows a pose in the view without committing it. */
  showDrive: (r: SolveResult, values: Record<string, number>) => void;
  /** Back to the committed pose. */
  clearDrive: () => void;
}

export interface MotionRun {
  study: string;
  busy: string | null;
  progress: number;
  result: StudyResult | null;
  error: string | null;
  /** The study key the run was made with. */
  key: string | null;
  ms: number | null;
}

const GRAVITY: Record<string, [number, number, number] | null> = {
  "-z": [0, 0, -9.81], "-y": [0, -9.81, 0], "-x": [-9.81, 0, 0], "+z": [0, 0, 9.81], "+y": [0, 9.81, 0], "+x": [9.81, 0, 0], off: [0, 0, 0],
};
export const gravityKey = (g: readonly number[] | undefined) => {
  if (!g) return "-z";
  return Object.entries(GRAVITY).find(([, v]) => v && v.every((x, i) => Math.abs(x - g[i]) < 1e-9))?.[0] ?? "-z";
};

export function useMotionStudy(ctx: MotionCtx) {
  const live = useRef(ctx);
  live.current = ctx;
  const dock = useDock();
  const { data, mates, jointMates, solve } = ctx;

  const studies = useMemo(() => Object.values((data[MOTION_STUDIES] ?? {}) as Record<string, MotionStudy>)
    .sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1)), [data]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const study = studies.find((s) => s.id === activeId) ?? studies[0] ?? null;
  const joints: StudyJoint[] = useMemo(() => jointMates.map((m) => {
    const lim = m.limits.find((l) => l.dof === PRIMARY[m.kind]);
    return { id: m.id, name: m.name || m.id, rotation: (PRIMARY[m.kind] ?? "rz").startsWith("r"), min: lim?.min ?? null, max: lim?.max ?? null };
  }), [jointMates]);
  const motorJoints = joints.filter((j) => MOTOR_KINDS.has(mates.find((m) => m.id === j.id)?.kind ?? ""));
  const relations = useMemo(() => Object.values((data.relations ?? {}) as Record<string, Relation & { suppressed?: boolean }>), [data.relations]);
  const key = study ? studyKey(data, study) : null;

  const [run, setRun] = useState<MotionRun | null>(null);
  const runFor = run && study && run.study === study.id ? run : null;
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [rate, setRate] = useState(1);
  const [collide, setCollide] = useState(true);
  const [motorSel, setMotorSel] = useState<string | null>(null);
  const shown = useRef(false);
  const abort = useRef<AbortController | null>(null);

  // ------------------------------------------------------------- edits (one set_entry each)
  const noEdit = ctx.editReason ?? (ctx.readOnly ? "View only: you can't change this document." : null);
  const write = (next: MotionStudy | null, id: string, label?: string) => {
    const c = live.current;
    const old = (c.data[MOTION_STUDIES]?.[id] ?? null) as MotionStudy | null;
    if (c.set([c.entry(MOTION_STUDIES, id, next)]) && label) c.undoToast(label, () => c.set([c.entry(MOTION_STUDIES, id, old)]));
  };
  /** Changing the definition drops the saved results: they no longer describe it. */
  const edit = (next: MotionStudy, label?: string) => write({ ...next, last_run: undefined }, next.id, label);
  const defaultMotor = (j: StudyJoint, prev?: Motor): Motor => ({
    id: newId("mo"), name: `${j.name} motor`, mate: j.id,
    speed: j.rotation ? 90 : 100, accel: j.rotation ? 360 : 500, start: 0, duration: 1, direction: 1,
    ...(prev ? { after: prev.id } : {}),
  });
  const actions = {
    create() {
      const c = live.current;
      const j = motorJoints[0];
      if (!j || noEdit) return;
      const id = newId("ms");
      const s: MotionStudy = { id, name: `Motion study ${studies.length + 1}`, motors: [defaultMotor(j)], rate: 60, propagate: true, order: c.orderKeyBetween(studies.at(-1)?.order ?? null, null) };
      write(s, id);
      setActiveId(id);
      setMotorSel(s.motors[0].id);
    },
    remove() {
      if (!study) return;
      write(null, study.id, `Deleted ${study.name}`);
      setActiveId(null);
      setRun(null);
    },
    rename: (name: string) => study && name.trim() && edit({ ...study, name: name.trim() }),
    setRate: (hz: number) => study && edit({ ...study, rate: hz }),
    setPropagate: (on: boolean) => study && edit({ ...study, propagate: on }),
    setGravity: (k: string) => study && edit({ ...study, gravity: GRAVITY[k] ?? undefined }),
    addMotor() {
      if (!study) return;
      const used = new Set(study.motors.map((m) => m.mate));
      const j = motorJoints.find((x) => !used.has(x.id)) ?? motorJoints[0];
      if (!j) return;
      const m = defaultMotor(j, study.motors.at(-1));
      edit({ ...study, motors: [...study.motors, m] });
      setMotorSel(m.id);
    },
    updateMotor(id: string, patch: Partial<Motor>) {
      if (!study) return;
      edit({
        ...study, motors: study.motors.map((m) => {
          if (m.id !== id) return m;
          const next = { ...m, ...patch };
          if (patch.rated === undefined && "rated" in patch) delete next.rated;
          if (patch.after === undefined && "after" in patch) delete next.after;
          return next;
        }),
      });
    },
    removeMotor(id: string) {
      if (!study) return;
      const m = study.motors.find((x) => x.id === id);
      // A motor that waited for this one now waits for what this one waited for.
      edit({ ...study, motors: study.motors.filter((x) => x.id !== id).map((x) => (x.after === id ? { ...x, after: m?.after } : x)).map((x) => (x.after ? x : (({ after: _a, ...rest }) => rest)(x))) }, `Deleted ${m?.name ?? "the motor"}`);
    },
  };

  // ------------------------------------------------------------- mass, boxes and the solver call
  const massCache = useRef(new WeakMap<RegenBody, Map<number, BodyMass | null>>());
  const massOf = (i: Instance): BodyMass | null => {
    const c = live.current;
    const b = c.bodyOf(i);
    if (!b || b.kind === "surface") return null;
    const linked = i.source.version !== undefined && !!i.source.document;
    const key = linked ? `x:${i.source.document}~${i.source.version ?? "workspace"}/${i.source.tab}:${i.source.part}` : `${i.source.tab}:${i.source.part}`;
    const own = linked ? {} : studioPart(c.doc, i.source.tab, i.source.part);
    const m = partMaterial(c.doc, key, c.props[key]);
    // A library part with no material is its datasheet mass over its volume, as the URDF export reads it.
    const density = own.density ?? m.density ?? exportDensity(c.doc, i, c.props[key], b.mass?.volume).density;
    if (density == null) return null;
    let per = massCache.current.get(b);
    if (!per) massCache.current.set(b, (per = new Map()));
    if (!per.has(density)) per.set(density, partBodyMass(b.positions, b.indices ?? null, density));
    return per.get(density)!;
  };
  const drive = (drives: { mate: string; value: number }[], from: Record<string, M16>, withRelations: boolean): SolveResult | null => {
    const c = live.current;
    const asm = {
      instances: c.instances.map((i) => ({ ...i, transform: from[i.id] ?? i.transform })),
      connectors: Object.values(c.connectors),
      mates: c.mates,
      relations: withRelations ? Object.values((c.data.relations ?? {}) as Record<string, unknown>) : [],
      groups: Object.values((c.data.groups ?? {}) as Record<string, unknown>),
      explode_steps: [],
      path_drives: Object.values((c.data.path_drives ?? {}) as Record<string, unknown>),
    };
    return local.assemblyDrive<SolveResult>(asm, drives);
  };

  const errors = study ? validateStudy(study, motorJoints, relations) : [];
  const runReason = !study ? "Create a study first" : ctx.loadingReason ?? (!solve || solve.status === "error" ? "The assembly does not solve yet" : errors[0] ?? null);

  const start = async () => {
    const c = live.current;
    if (!study || runReason) return;
    stopPlay();
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    const t0 = performance.now();
    const k = studyKey(c.data, study);
    setRun({ study: study.id, busy: "Sampling the motion…", progress: 0, result: null, error: null, key: k, ms: null });
    try {
      const startValues = Object.fromEntries(c.jointMates.map((m) => [m.id, c.solve?.mates.find((x) => x.id === m.id)?.values?.[0]?.value ?? 0]));
      const startTransforms = Object.fromEntries(c.instances.map((i) => [i.id, c.solve?.transforms[i.id] ?? i.transform]));
      const mass = Object.fromEntries(c.instances.filter((i) => !i.suppressed).map((i) => [i.id, massOf(i)]));
      let last = 0;
      const result = await runStudyAsync({
        study, joints, relations, start: startValues, startTransforms, mass, drive,
        progress: (p) => {
          if (p - last > 0.04) {
            last = p;
            setRun((r) => (r && r.study === study.id && !r.result ? { ...r, progress: p * (collide ? 0.6 : 1) } : r));
          }
        },
      }, { signal: ac.signal });
      if (ac.signal.aborted) return;
      result.massless = result.massless.map((id) => c.nameOf(id));
      if (collide) {
        setRun((r) => (r ? { ...r, busy: "Checking for collisions…" } : r));
        const { checkInterference } = await import("../../../kernel/interference");
        if (ac.signal.aborted) return;
        const ignored = new Set(Object.keys((c.data[IGNORES] ?? {}) as Record<string, unknown>));
        const mated = c.mates.filter((m) => !m.suppressed).flatMap((m) => {
          const a = c.connectors[m.a]?.instance, b = c.connectors[m.b]?.instance;
          return a && b ? [[a, b] as [string, string]] : [];
        });
        const pairs = motionPairs({ instances: c.instances, mated, groups: c.groups.filter((g) => !g.suppressed).map((g) => g.instances), ignored, sampled: result.sampled });
        const boxes = new Map<string, Box>();
        for (const i of c.instances) {
          const b = c.bodyOf(i);
          const box = b && b.kind !== "surface" ? boxOf(b.positions, IDENT) : null;
          if (box) boxes.set(i.id, box);
        }
        const byId = new Map(c.instances.map((i) => [i.id, i]));
        const res = await checkCollisions(result, {
          pairs, boxes, maxSamples: 240,
          async check(tr, ps) {
            const ids = [...new Set(ps.flat())];
            const out = await checkInterference(c.checkMeshes(ids.map((id) => byId.get(id)!).filter(Boolean), (i) => tr[i.id] ?? i.transform), { clashes: true, pairs: ps });
            return out.clashes;
          },
          progress: (n, total) => {
            setRun((r) => (r && r.study === study.id ? { ...r, progress: 0.6 + (0.4 * n) / total } : r));
            return !ac.signal.aborted;
          },
        });
        if (ac.signal.aborted) return;
        result.collisions = res.events;
        result.collision_samples = res.samples;
      }
      result.assembly_key = k;
      result.ran_at = new Date().toISOString();
      setRun({ study: study.id, busy: null, progress: 1, result, error: null, key: k, ms: performance.now() - t0 });
      setTime(0);
      // The summary goes with the study, so an agent (read_motion_results) and the next session see it.
      const fresh = (live.current.data[MOTION_STUDIES]?.[study.id] ?? null) as MotionStudy | null;
      if (fresh && !live.current.readOnly && !live.current.editReason && studyKey(live.current.data, fresh) === k) {
        live.current.set([live.current.entry(MOTION_STUDIES, study.id, { ...fresh, last_run: summaryOf(result) })]);
      }
    } catch (e) {
      if (!ac.signal.aborted) setRun({ study: study.id, busy: null, progress: 0, result: null, error: `The study could not run: ${String((e as Error)?.message ?? e)}`, key: k, ms: null });
    }
  };
  const cancel = () => {
    abort.current?.abort();
    setRun((r) => (r ? { ...r, busy: null, error: "Stopped." } : r));
  };

  // ------------------------------------------------------------- playback
  const result = runFor?.result ?? null;
  const grid = useMemo(() => result?.sampled.filter((s) => !s.extra) ?? [], [result]);
  const showAt = (t: number) => {
    const c = live.current;
    const i = sampleIndexAt(grid, t);
    const s = grid[i];
    if (!s) return;
    const fake = {
      status: "solved", dof: 0, transforms: s.transforms,
      mates: c.jointMates.map((m) => ({ id: m.id, status: "satisfied", values: [{ dof: PRIMARY[m.kind] ?? "rz", value: s.values[m.id] ?? 0 }] })),
    } as unknown as SolveResult;
    c.showDrive(fake, s.values);
    shown.current = true;
    setTime(t);
  };
  const raf = useRef(0);
  const rateRef = useRef(rate);
  rateRef.current = rate;
  const stopPlay = () => {
    cancelAnimationFrame(raf.current);
    raf.current = 0;
    setPlaying(false);
  };
  const play = () => {
    if (!result || !grid.length) return;
    const end = result.cycle_time;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let t = time >= end ? 0 : time;
    let lastNow = performance.now();
    setPlaying(true);
    const tick = (now: number) => {
      t = reduce ? end : Math.min(end, t + ((now - lastNow) / 1000) * rateRef.current);
      lastNow = now;
      showAt(t);
      if (t >= end) return stopPlay();
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };
  const resetView = () => {
    stopPlay();
    if (shown.current) live.current.clearDrive();
    shown.current = false;
  };
  useEffect(() => () => {
    cancelAnimationFrame(raf.current);
    abort.current?.abort();
  }, []);
  // Closing the panel (or switching studies) puts the assembly back where it was.
  const open = dock.active === MOTION_PANEL;
  useEffect(() => {
    if (!open) resetView();
    return () => resetView();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, study?.id]);

  // ------------------------------------------------------------- exports and recording
  const fileName = () => safeFileName((study?.name ?? "motion").toLowerCase().replace(/[^a-z0-9]+/g, "_"), "motion_study");
  const exportCsv = () => {
    if (!result) return;
    download(new Blob([studyCsv(result, joints)], { type: "text/csv" }), `${fileName()}.csv`);
    toast({ title: `Exported ${fileName()}.csv`, description: `${result.samples} samples at ${result.rate} a second: joint positions and speeds, motor accelerations and torques` });
  };
  const exportJson = () => {
    if (!study) return;
    const summary = result ? summaryOf(result) : study.last_run && study.last_run.assembly_key === key ? study.last_run : null;
    download(new Blob([studyJson(study, joints, summary)], { type: "application/json" }), `${fileName()}.json`);
    toast({ title: `Exported ${fileName()}.json`, description: summary ? "The study's motors and its last results" : "The study's motors (run it to add results)" });
  };
  const record = () => {
    const c = live.current;
    if (!result || !study || noEdit) return;
    const trajs = Object.values((c.data.trajectories ?? {}) as Record<string, Trajectory>).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
    const id = newId("tr");
    // First in the list: the Trajectory panel opens the first trajectory.
    const traj = recordTrajectory(result, { id, name: `${study.name} (recorded)`, order: c.orderKeyBetween(null, trajs[0]?.order ?? null) });
    if (c.set([c.entry("trajectories", id, traj)])) {
      c.undoToast(`Saved ${traj.name}`, () => c.set([c.entry("trajectories", id, null)]), `${plural(traj.keyframes.length, "keyframe", "keyframes")} over ${result.cycle_time.toFixed(2)} s. Open Trajectory to replay it, check it or export it for LeRobot or ROS.`);
    }
  };

  // ------------------------------------------------------------- the panel and its command
  const savedSummary: StudySummary | null = study?.last_run ?? null;
  const stale = !!(runFor?.result && runFor.key !== key);
  const flagged = (result ?? (savedSummary?.assembly_key === key ? savedSummary : null));
  const badge = flagged ? flagged.motors.filter((m) => m.over_rated).length + (flagged.collisions?.length ?? 0) : 0;
  const noJoints = motorJoints.length ? null : "Add a revolute or slider mate first: motors drive joints";

  useDockPanel(
    {
      id: MOTION_PANEL, label: "Motion study", icon: Timer, group: "tab", order: 30,
      badge: () => badge || null,
      badgeLabel: (n) => `${n} motion ${n === 1 ? "problem" : "problems"} (motors over their rating, collisions)`,
      description: "Motors on joints, timed against each other: torque against rating, peak speeds, collisions and cycle time.",
      render: () => (
        <MotionStudyPanel
          studies={studies} study={study} joints={motorJoints} allJoints={joints} run={runFor} saved={savedSummary && savedSummary.assembly_key === key ? savedSummary : null}
          savedStale={!!savedSummary && savedSummary.assembly_key !== key} stale={stale} errors={errors} runReason={runReason} editReason={noEdit} emptyReason={noJoints}
          time={time} playing={playing} rate={rate} collide={collide} motorSel={motorSel} gravity={gravityKey(study?.gravity)} nameOf={ctx.nameOf}
          onPick={(id) => { resetView(); setActiveId(id); setMotorSel(null); }} onCreate={actions.create} onDelete={actions.remove} onRename={actions.rename}
          onRate={actions.setRate} onPropagate={actions.setPropagate} onGravity={actions.setGravity} onCollide={setCollide}
          onAddMotor={actions.addMotor} onUpdateMotor={actions.updateMotor} onRemoveMotor={actions.removeMotor} onSelectMotor={setMotorSel}
          onRun={() => void start()} onCancel={cancel} onPlay={play} onPause={stopPlay} onScrub={(t) => { stopPlay(); showAt(t); }} onSpeed={setRate} onReset={resetView}
          onJump={(t) => { stopPlay(); showAt(t); }} onExportCsv={exportCsv} onExportJson={exportJson} onRecord={record} />
      ),
    },
    [studies, study, runFor, time, playing, rate, collide, motorSel, key, noEdit, runReason, errors.join("\n"), badge, motorJoints.length, ctx.loadingReason],
  );
  useCommands(
    "tab",
    [{
      id: "panel.motion", label: "Motion study", group: "panel", icon: Timer,
      keywords: ["motion", "motor", "torque", "simulation", "animation", "cycle time", "kinematics", "actuator", "servo", "collision", "frc", "vex", "competition"],
      description: "Opens the Motion study: motors on joints with speeds, accelerations and timing; torque against rating, peak speeds, collisions and cycle time",
      enabled: () => !noJoints, disabledReason: () => noJoints,
      run: () => dock.open(MOTION_PANEL),
    }],
    [noJoints, dock],
  );
  return { open: () => dock.open(MOTION_PANEL), studies };
}
