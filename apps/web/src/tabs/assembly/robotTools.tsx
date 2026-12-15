/**
 * The robot tools of the assembly tab, in one hook so the Component only wires
 * them in: joint zeros and calibration, materials for parts and links,
 * dragging the tool with inverse kinematics, the reach envelope, the
 * trajectory timeline with its collision check and exports, the robot
 * export (URDF, MJCF) with its round-trip check, and interference pairs set
 * aside in the document.
 *
 * Everything moves the robot the way the Joints panel does: the joint values
 * are found here (kinematics.ts, trajectory.ts), the mate solver drives the
 * mates to them, the view shows the result, and one commit at the end makes
 * it the assembly's pose (one Undo).
 */
import { Bot, Film, Grab, LocateFixed, Radar, Weight } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import * as THREE from "three";
import type { Op } from "../../doc/types";
import type { Document } from "../../doc/types";
import type { InterferenceMesh } from "../../kernel/interference";
import type { RegenBody } from "../../partstudio/regen";
import { plural, toast, type Command, type MenuItem, type ToolbarGroup } from "../../ui";
import { focusViewport } from "../../viewport/active";
import type { OverlayContext } from "../../viewport/types";
import type { ViewportHandle } from "../../viewport/Viewport";
import { inGyro } from "../../viewport/orientationGyro";
import { bomPartKey } from "@graphicad/ai-core/src/bomRows";
import { MATERIALS, partMaterial, studioPart } from "../bomData";
import { isLinked } from "./crossDoc";
import { download, safeFileName } from "../exports";
import { offWhen } from "../offWhen";
import { candidatePairs, IGNORES, mergeClashes, pairKey, type IgnoredPair, type MotionClash } from "./clashPairs";
import type { RigidGroup } from "./instanceTree";
import type { Pose } from "./JointsPanel";
import { apply, defaultTool, forward, GRIPPER, pathTo, reachEnvelope, solveIk, type JointValues } from "./kinematics";
import { jointCouplings } from "@graphicad/ai-core/src/pathDrive";
import { MaterialPanel, PRINTED, type MaterialChoice, type MaterialRow } from "./MaterialPanel";
import { meshMassProps } from "./massProps";
import { boxOf, displayName, IDENT, invRigid, newId, type Box, type Connector, type Instance, type M16, type Mate, type SolveResult, type Vec3 } from "./model";
import { RobotLayer } from "./reachLayer";
import { exportDensity, linksForExport } from "./robotLinks";
import { chainKind, primaryLimit, rebaseValues, robotOf, turns, zeroedMate, type RobotMate } from "./robot";
import type { RoundTrip } from "./robotCheck";
import { sampleAt, sampleTimes, timeline as makeTimeline, trajectoryCsv, trajectoryJson, type Keyframe, type TrajJoint, type Trajectory } from "./trajectory";
import { TrajectoryPanel } from "./TrajectoryPanel";
import { DEFAULT_ROBOT_OPTIONS, UrdfDialog, type RobotExportOptions } from "./UrdfDialog";
import type { UrdfJoint, UrdfLink, UrdfOutput } from "./urdf";

export interface RobotToolsCtx {
  tabId: string;
  tabName: string;
  doc: Document;
  theme: "dark" | "light";
  readOnly: boolean;
  editReason: string | null;
  instances: Instance[];
  groups: RigidGroup[];
  mates: Mate[];
  connectors: Record<string, Connector>;
  /** The tab's collections (poses, trajectories, interference_ignores). */
  data: Record<string, Record<string, unknown>>;
  poses: Pose[];
  jointMates: Mate[];
  /** The last full solve (the committed pose); a new object after each solve. */
  solve: SolveResult | null;
  props: Record<string, Record<string, unknown>>;
  /** Hardware instances (screws, nuts, washers…): they ride on a link and never make one (robotLinks.ts). */
  hardware: ReadonlySet<string>;
  overlay: OverlayContext | null;
  viewport: RefObject<ViewportHandle | null>;
  insets: unknown;
  selected: ReadonlySet<string>;
  setSelected: (s: Set<string>) => void;
  bodyOf: (inst: Instance | undefined) => RegenBody | undefined;
  /** Why the parts' geometry is not there yet, or null. */
  loadingReason: string | null;
  currentJointValues: () => Record<string, number>;
  jointDraft: Record<string, number> | null;
  driveSteps: (values: Record<string, number>, from: Record<string, number>, transforms?: Record<string, M16>) => SolveResult | null;
  /** Shows a drive result in the view (not committed). */
  showDrive: (r: SolveResult, values: Record<string, number>) => void;
  lastTransforms: () => Record<string, M16> | undefined;
  commitJoints: () => void;
  goToPose: (list: Pose[]) => void;
  set: (ops: Op[]) => boolean | void;
  entry: (collection: string, id: string, value: unknown) => Op;
  undoToast: (title: string, undo: () => void, description?: string) => void;
  checkMeshes: (list: Instance[], pose: (i: Instance) => M16) => InterferenceMesh[];
  nameOf: (id: string) => string;
  orderKeyBetween: (a: string | null, b: string | null) => string;
}

const IDENT_M: M16 = IDENT;
const SI = (rotation: boolean, v: number) => (rotation ? (v * Math.PI) / 180 : v / 1000);

/** The 8 corners of a box. */
const corners = (b: Box): Vec3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [k & 1 ? b.max[0] : b.min[0], k & 2 ? b.max[1] : b.min[1], k & 4 ? b.max[2] : b.min[2]] as Vec3);

export function useRobotTools(ctx: RobotToolsCtx) {
  const live = useRef(ctx);
  live.current = ctx;
  const { instances, groups, mates, connectors, data, solve, doc, theme } = ctx;

  // ------------------------------------------------------------- the robot
  const { hardware } = ctx;
  const robot = useMemo(() => robotOf({
    instances, groups, mates: mates as RobotMate[], connectors,
    value: (id) => solve?.mates.find((m) => m.id === id)?.values?.[0]?.value ?? 0,
    // Fastened parts and hardware fold into their link (R5F-28): an SO-101 is 7 links, not one per screw.
    links: linksForExport({ instances, groups, mates, connectors, hardware: (id) => hardware.has(id) }),
  }), [instances, groups, mates, connectors, solve, hardware]);
  const chain = robot.chain;
  const movingJoints = chain?.joints.filter((j) => j.kind !== "fixed") ?? [];
  const noJoints = !chain || !movingJoints.length ? "Add revolute or slider joints between links first: the robot's joints are its mates" : null;
  const localBox = useRef(new WeakMap<RegenBody, Box | null>());
  const boxIn = (b: RegenBody) => {
    if (!localBox.current.has(b)) localBox.current.set(b, boxOf(b.positions, IDENT_M));
    return localBox.current.get(b) ?? null;
  };

  // ------------------------------------------------------------- the view's overlays
  const layer = useRef<RobotLayer | null>(null);
  useEffect(() => {
    if (!ctx.overlay) return;
    const l = new RobotLayer(ctx.overlay);
    layer.current = l;
    return () => {
      l.dispose();
      layer.current = null;
    };
  }, [ctx.overlay]);

  // ------------------------------------------------------------- joint zeros and calibration
  const calibrationOf = (id: string) => (mates.find((m) => m.id === id) as RobotMate | undefined)?.calibration;
  const setZero = (ids: string[]) => {
    const c = live.current;
    const now = c.currentJointValues();
    const shift: Record<string, number> = {};
    const ops: Op[] = [];
    const undo: Op[] = [];
    for (const id of ids) {
      const m = c.mates.find((x) => x.id === id);
      const v = now[id] ?? 0;
      if (!m || Math.abs(v) < 1e-9) continue;
      shift[id] = v;
      ops.push(c.entry("mates", id, zeroedMate(m, v)));
      undo.push(c.entry("mates", id, m));
    }
    if (!ops.length) return;
    // Saved poses and keyframes name physical poses: they move with the zero, so they still put the robot where they did.
    for (const p of c.poses) {
      if (!Object.keys(shift).some((id) => p.values[id] != null)) continue;
      ops.push(c.entry("poses", p.id, { ...p, values: rebaseValues(p.values, shift) }));
      undo.push(c.entry("poses", p.id, p));
    }
    for (const t of trajectories) {
      ops.push(c.entry("trajectories", t.id, { ...t, keyframes: t.keyframes.map((k) => ({ ...k, values: rebaseValues(k.values, shift) })) }));
      undo.push(c.entry("trajectories", t.id, t));
    }
    if (!c.set(ops)) return;
    const names = Object.keys(shift).map((id) => c.mates.find((m) => m.id === id)?.name ?? id);
    c.undoToast(names.length === 1 ? `${names[0]} reads 0 here now` : `${plural(names.length, "joint reads", "joints read")} 0 here now`, () => c.set(undo),
      "Nothing moved. Limits stay as numbers around the new zero; saved poses keep their place.");
  };
  const setCalibration = (id: string, value: number) => {
    const c = live.current;
    const m = c.mates.find((x) => x.id === id) as RobotMate | undefined;
    if (!m || (m.calibration ?? 0) === value) return;
    const { calibration: _old, ...rest } = m;
    void _old;
    c.set([c.entry("mates", id, value ? { ...rest, calibration: value } : rest)]);
  };

  // ------------------------------------------------------------- materials
  const [material, setMaterial] = useState<{ ids: string[]; scope: string } | null>(null);
  const partKey = (i: Instance) => `${i.source.tab}:${i.source.part}`;
  const linked = (i: Instance) => isLinked(i.source);
  const volumeOf = (i: Instance): number | null => {
    const b = ctx.bodyOf(i);
    if (!b) return null;
    const v = (b as RegenBody & { mass?: { volume?: number } }).mass?.volume;
    return v && v > 0 ? v : meshMassProps(b.positions, b.indices ?? null).volume || null;
  };
  const materialRows = (ids: string[]): MaterialRow[] => {
    const rows = new Map<string, MaterialRow>();
    for (const i of instances.filter((x) => ids.includes(x.id) && !linked(x))) {
      const key = partKey(i);
      const r = rows.get(key);
      if (r) {
        r.count++;
        continue;
      }
      const m = partMaterial(doc, key, ctx.props[key]);
      const raw = partsEntry(i);
      rows.set(key, { key, name: displayName(i.name).replace(/ \(\d+\)$/, ""), count: 1, material: m.material, density: m.density, infill: typeof raw.infill === "number" ? raw.infill : null, volume: volumeOf(i) });
    }
    return [...rows.values()];
  };
  const partsEntry = (i: Instance): Record<string, unknown> => {
    const t = doc.tabs[i.source.tab];
    const raw = t?.kind.type === "part_studio" ? (t.kind as { collections?: Record<string, Record<string, unknown>> }).collections?.parts?.[i.source.part] : undefined;
    return raw && typeof raw === "object" ? { ...(raw as Record<string, unknown>) } : {};
  };
  const openMaterial = (list: Instance[], scope?: string) => {
    const ids = list.map((i) => i.id);
    const kinds = new Set(list.map(partKey)).size;
    setMaterial({ ids, scope: scope ?? `${plural(list.length, "instance", "instances")} of ${plural(kinds, "part", "parts")}. Copies of a part share its material.` });
  };
  const applyMaterial = (choice: MaterialChoice) => {
    const c = live.current;
    if (!material) return;
    const list = c.instances.filter((i) => material.ids.includes(i.id) && !linked(i));
    const seen = new Set<string>();
    const ops: Op[] = [];
    const undo: Op[] = [];
    for (const i of list) {
      const key = partKey(i);
      if (seen.has(key)) continue;
      seen.add(key);
      const old = partsEntry(i);
      const next: Record<string, unknown> = { ...old };
      delete next.infill;
      delete next.bought_mass_g;
      delete next.density;
      if (choice.kind === "bought") {
        const v = volumeOf(i);
        if (!v) continue;
        next.material = "Bought part";
        next.density = Math.round((choice.grams / (v / 1000)) * 1e6) / 1e6;
        next.bought_mass_g = choice.grams;
      } else {
        next.material = choice.material;
        if (choice.infill < 100 && PRINTED.has(choice.material)) {
          next.infill = choice.infill;
          next.density = Math.round(MATERIALS[choice.material] * (choice.infill / 100) * 1e6) / 1e6;
        }
      }
      const t = c.doc.tabs[i.source.tab];
      if (t?.kind.type !== "part_studio") continue;
      ops.push({ op: "set_entry", tab: i.source.tab, collection: "parts", id: i.source.part, value: next } as Op);
      undo.push({ op: "set_entry", tab: i.source.tab, collection: "parts", id: i.source.part, value: (Object.keys(old).length ? old : null) as never } as Op);
    }
    if (!ops.length || !c.set(ops)) return;
    const what = choice.kind === "bought" ? `bought parts of ${choice.grams} g` : `${choice.material}${choice.infill < 100 && PRINTED.has(choice.material) ? ` at ${choice.infill} % infill` : ""}`;
    c.undoToast(`${plural(ops.length, "part is", "parts are")} ${what} now`, () => c.set(undo), "The BOM's masses and the robot export's masses and inertias follow.");
  };

  // ------------------------------------------------------------- dragging the tool (IK)
  const [ik, setIk] = useState(false);
  const [ikState, setIkState] = useState<{ error: number; atLimit: string[] } | null>(null);
  /** How far the last drag's target was out of reach (mm), for tests and agents reading the page. */
  const lastIk = useRef<number | null>(null);
  const ikDrag = useRef<{ link: string; point: Vec3; q: JointValues; movable: Set<string>; shown: Record<string, number>; pointerId: number; plane: THREE.Plane } | null>(null);
  useEffect(() => {
    const ov = ctx.overlay;
    if (!ov || !ik) return;
    const dom = ov.dom;
    const ray = new THREE.Raycaster();
    const ndc = (e: PointerEvent) => {
      const r = dom.getBoundingClientRect();
      return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const down = (e: PointerEvent) => {
      const c = live.current;
      if (e.button !== 0 || c.readOnly) return;
      if (inGyro(dom, e.clientX, e.clientY, c.insets as never)) return;
      ray.setFromCamera(ndc(e), ov.camera());
      const meshes: THREE.Object3D[] = [];
      ov.scene.traverse((o) => {
        if ((o as THREE.Mesh).isMesh && o.visible && !o.userData.mateMarker) meshes.push(o);
      });
      let hit: { id: string; point: THREE.Vector3 } | null = null;
      for (const h of ray.intersectObjects(meshes, false)) {
        let id: string | undefined;
        for (let o: THREE.Object3D | null = h.object; o; o = o.parent) if (typeof o.userData.bodyId === "string") { id = o.userData.bodyId; break; }
        if (id && c.instances.some((i) => i.id === id)) { hit = { id, point: h.point }; break; }
      }
      const ch = chainRef.current;
      if (!hit || !ch) return;
      e.stopPropagation();
      e.preventDefault();
      if (c.viewport.current) focusViewport(c.viewport.current);
      const link = robotRef.current.linkOf.get(hit.id);
      const path = link ? pathTo(ch, link).filter((j) => j.kind !== "fixed") : [];
      if (!link || !path.length) {
        toast({ tone: "warning", title: "That part does not move", description: "It is on the robot's base. Drag a part that a joint moves, such as the gripper." });
        return;
      }
      const shown = { ...c.currentJointValues(), ...(c.jointDraft ?? {}) };
      const f = forward(ch, shown);
      const pw: Vec3 = [hit.point.x, hit.point.y, hit.point.z];
      // The gripper's own joint opens and closes it; dragging the hand moves the arm.
      const movable = new Set(path.filter((j) => !GRIPPER.test(j.name) || path.length === 1).map((j) => j.id));
      const n = new THREE.Vector3();
      ov.camera().getWorldDirection(n);
      ikDrag.current = { link, point: apply(invRigid(f[link]), pw), q: shown, movable, shown, pointerId: e.pointerId, plane: new THREE.Plane().setFromNormalAndCoplanarPoint(n, hit.point) };
      dom.setPointerCapture(e.pointerId);
      dom.style.cursor = "grabbing";
      layer.current?.setTarget(pw, ov.worldPerPixel() * 6, true, live.current.theme);
    };
    const move = (e: PointerEvent) => {
      const d = ikDrag.current;
      const ch = chainRef.current;
      if (!d || !ch || e.pointerId !== d.pointerId) return;
      ray.setFromCamera(ndc(e), ov.camera());
      const p = new THREE.Vector3();
      if (!ray.ray.intersectPlane(d.plane, p)) return;
      const target: Vec3 = [p.x, p.y, p.z];
      const r = solveIk(ch, d.q, d.link, d.point, target, { movable: d.movable });
      const c = live.current;
      const values = { ...d.shown, ...Object.fromEntries(Object.entries(r.q).filter(([id]) => d.movable.has(id))) };
      const res = c.driveSteps(values, d.shown, c.lastTransforms());
      if (!res) return;
      c.showDrive(res, values);
      d.q = r.q;
      d.shown = values;
      setIkState({ error: r.error, atLimit: r.atLimit });
      lastIk.current = r.error;
      layer.current?.setTarget(target, ov.worldPerPixel() * 6, r.error < 1, live.current.theme);
    };
    const up = (e: PointerEvent) => {
      const d = ikDrag.current;
      if (!d || e.pointerId !== d.pointerId) return;
      if (dom.hasPointerCapture(e.pointerId)) dom.releasePointerCapture(e.pointerId);
      ikDrag.current = null;
      dom.style.cursor = "";
      layer.current?.setTarget(null, 0, true, live.current.theme);
      setIkState(null);
      live.current.commitJoints();
    };
    dom.addEventListener("pointerdown", down, true);
    dom.addEventListener("pointermove", move);
    dom.addEventListener("pointerup", up);
    dom.addEventListener("pointercancel", up);
    dom.style.cursor = "grab";
    return () => {
      dom.removeEventListener("pointerdown", down, true);
      dom.removeEventListener("pointermove", move);
      dom.removeEventListener("pointerup", up);
      dom.removeEventListener("pointercancel", up);
      dom.style.cursor = "";
      ikDrag.current = null;
      layer.current?.setTarget(null, 0, true, live.current.theme);
      setIkState(null);
    };
  }, [ctx.overlay, ik]);
  const chainRef = useRef(chain);
  chainRef.current = chain;
  const robotRef = useRef(robot);
  robotRef.current = robot;
  const ikStatus = ik
    ? ikState
      ? ikState.error > 1
        ? `Out of reach by ${ikState.error.toFixed(1)} mm${ikState.atLimit.length ? ` · ${ikState.atLimit.map((id) => mates.find((m) => m.id === id)?.name ?? id).join(", ")} at a limit` : ""}`
        : `On target${ikState.atLimit.length ? ` · ${ikState.atLimit.map((id) => mates.find((m) => m.id === id)?.name ?? id).join(", ")} at a limit` : ""} · release to keep the pose`
      : "Drag a moving part of the robot: its joints follow within their limits · Esc stops"
    : null;

  // ------------------------------------------------------------- the tool and the reach envelope
  const tool = useMemo(() => {
    if (!chain) return null;
    const link = defaultTool(chain);
    const l = robot.links.find((x) => x.id === link);
    let box: Box | null = null;
    for (const id of l?.instances ?? []) {
      const i = instances.find((x) => x.id === id);
      const b = i && ctx.bodyOf(i);
      if (i && b) box = boxOf(b.positions, i.transform, box);
    }
    if (!box || link === chain.root) return null;
    const c: Vec3 = [0, 1, 2].map((k) => (box!.min[k] + box!.max[k]) / 2) as Vec3;
    return { link, point: apply(invRigid(chain.frame0[link]), c), name: l?.name ?? link };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, robot, instances, ctx.loadingReason]);
  const [reach, setReach] = useState<{ points: number; maxReach: number; joints: number; tool: string } | null>(null);
  const showReach = (on: boolean) => {
    if (!on || !chain || !tool) {
      setReach(null);
      layer.current?.setCloud(null, theme);
      return;
    }
    const movable = new Set(pathTo(chain, tool.link).filter((j) => j.kind !== "fixed" && !GRIPPER.test(j.name)).map((j) => j.id));
    const r = reachEnvelope(chain, live.current.currentJointValues(), tool.link, tool.point, { movable, samples: 6000 });
    layer.current?.setCloud(r.points, theme);
    setReach({ points: r.points.length / 3, maxReach: r.maxReach, joints: r.joints.length, tool: tool.name });
  };
  // The robot changes (a new joint, a new limit): the envelope follows.
  useEffect(() => {
    if (reach) showReach(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chain, tool, theme]);
  /** Where the tool is (world mm, committed pose), and where that is on screen: for tests and agents that drag it. */
  const toolAt = tool && chain ? apply(chain.frame0[tool.link], tool.point) : null;
  const toolScreen = () => {
    const ov = live.current.overlay;
    if (!toolAt || !ov) return null;
    const p = ov.project(toolAt);
    return p.visible ? [Math.round(p.x), Math.round(p.y)] : null;
  };
  const reachStatus = reach ? `Reach of ${reach.tool}: ${Math.round(reach.maxReach)} mm · ${reach.points.toLocaleString("en")} poses of ${plural(reach.joints, "joint", "joints")}` : null;

  // ------------------------------------------------------------- trajectories
  const trajectories = useMemo(() => Object.values((data.trajectories ?? {}) as Record<string, Trajectory>)
    .sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1)), [data.trajectories]);
  // The trajectory shown and played: the first, unless one was asked for by id (the assistant's play_animation).
  const [playId, setPlayId] = useState<string | null>(null);
  const traj = trajectories.find((t) => t.id === playId) ?? trajectories[0] ?? null;
  const trajJoints: TrajJoint[] = useMemo(() => ctx.jointMates.map((m) => ({ id: m.id, name: m.name, rotation: turns(m.kind), calibration: (m as RobotMate).calibration })), [ctx.jointMates]);
  const tl = useMemo(() => (traj && traj.keyframes.length ? makeTimeline(traj, trajJoints, traj.keyframes[0].values) : null), [traj, trajJoints]);
  const [trajOpen, setTrajOpen] = useState(false);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [check, setCheck] = useState<{ busy: string | null; clashes: MotionClash[] | null; samples: number; ms: number | null; error: string | null } | null>(null);
  const shownRef = useRef<Record<string, number> | null>(null);
  const showAt = (t: number) => {
    const c = live.current;
    if (!tl) return;
    const values = sampleAt(tl, t);
    const from = shownRef.current ?? { ...c.currentJointValues(), ...(c.jointDraft ?? {}) };
    const r = c.driveSteps(values, from, c.lastTransforms());
    if (r) {
      c.showDrive(r, values);
      shownRef.current = values;
    }
    setTime(t);
  };
  const play = useRef(0);
  const stopPlay = (commit = true) => {
    cancelAnimationFrame(play.current);
    play.current = 0;
    setPlaying(false);
    shownRef.current = null;
    if (commit) live.current.commitJoints();
  };
  /** Plays the trajectory; `loop` starts it over at the end and never commits (a showcase, or a viewer). */
  const startPlay = (loop = false, fromStart = false) => {
    if (!tl) return;
    // One playback at a time: starting again (the tour's nudge, a second click) restarts it.
    cancelAnimationFrame(play.current);
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let t = fromStart || time >= tl.duration ? 0 : time;
    let last = performance.now();
    setPlaying(true);
    const tick = (now: number) => {
      t = reduce ? tl.duration : Math.min(tl.duration, t + (now - last) / 1000);
      last = now;
      showAt(t);
      if (t >= tl.duration) {
        if (!loop || reduce) return stopPlay(!loop);
        t = 0;
      }
      play.current = requestAnimationFrame(tick);
    };
    play.current = requestAnimationFrame(tick);
  };
  useEffect(() => () => cancelAnimationFrame(play.current), []);
  // The guest tour's robot dog: `?play=gait` in the address, or the "graphicad:play-trajectory" event, plays the first
  // trajectory on a loop as soon as there is one (shell/tour).
  const autoPlayed = useRef(false);
  const startPlayRef = useRef(startPlay);
  startPlayRef.current = startPlay;
  useEffect(() => {
    if (!tl || autoPlayed.current) return;
    if (/[?&]play=(gait|loop)\b/.test(window.location.hash)) {
      autoPlayed.current = true;
      startPlayRef.current(true);
    }
  }, [tl]);
  // A play asked for by id waits for that trajectory's timeline (a new one arrives with the next render).
  const pendingPlay = useRef<{ id: string; loop: boolean } | null>(null);
  const trajIdRef = useRef<string | null>(null);
  trajIdRef.current = tl ? traj?.id ?? null : null;
  useEffect(() => {
    const want = pendingPlay.current;
    if (!want || !tl || traj?.id !== want.id) return;
    pendingPlay.current = null;
    startPlayRef.current(want.loop, true);
  }, [tl, traj?.id]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ stop?: boolean; id?: string | null; loop?: boolean } | null>).detail;
      if (d?.stop) return stopPlay(false);
      const loop = d?.loop ?? true;
      if (d?.id && d.id === trajIdRef.current) return startPlayRef.current(loop, true);
      if (d?.id) {
        cancelAnimationFrame(play.current);
        pendingPlay.current = { id: d.id, loop };
        setPlayId(d.id);
        return;
      }
      startPlayRef.current(loop);
    };
    window.addEventListener("graphicad:play-trajectory", on);
    return () => window.removeEventListener("graphicad:play-trajectory", on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const writeTraj = (t: Trajectory, label?: string) => {
    const c = live.current;
    const old = trajectories.find((x) => x.id === t.id) ?? null;
    if (c.set([c.entry("trajectories", t.id, t)]) && label) c.undoToast(label, () => c.set([c.entry("trajectories", t.id, old)]));
  };
  const keyframeOf = (values: Record<string, number>, pose?: string): Keyframe => ({ id: newId("k"), values: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, Math.round(v * 1e6) / 1e6])), ...(pose ? { pose } : {}) });
  const nowValues = () => ({ ...live.current.currentJointValues(), ...(live.current.jointDraft ?? {}) });
  const trajActions = {
    create: () => {
      const id = newId("t");
      writeTraj({ id, name: `Trajectory ${trajectories.length + 1}`, keyframes: [keyframeOf(nowValues())], speed: 60, order: ctx.orderKeyBetween(trajectories.at(-1)?.order ?? null, null) });
      toast({ title: "Trajectory started", description: "Move the robot (drag the tool, the sliders or a pose) and add keyframes." });
    },
    addCurrent: () => traj && writeTraj({ ...traj, keyframes: [...traj.keyframes, keyframeOf(nowValues())] }),
    addPose: (p: Pose) => traj && writeTraj({ ...traj, keyframes: [...traj.keyframes, keyframeOf({ ...nowValues(), ...p.values }, p.id)] }),
    remove: (k: Keyframe) => traj && writeTraj({ ...traj, keyframes: traj.keyframes.filter((x) => x.id !== k.id) }, `Deleted keyframe ${traj.keyframes.indexOf(k) + 1}`),
    move: (k: Keyframe, dir: -1 | 1) => {
      if (!traj) return;
      const i = traj.keyframes.indexOf(k), j = i + dir;
      if (i < 0 || j < 0 || j >= traj.keyframes.length) return;
      const ks = [...traj.keyframes];
      [ks[i], ks[j]] = [ks[j], ks[i]];
      writeTraj({ ...traj, keyframes: ks });
    },
    hold: (k: Keyframe, s: number) => traj && writeTraj({ ...traj, keyframes: traj.keyframes.map((x) => (x.id === k.id ? { ...x, hold: s || undefined } : x)) }),
    speed: (v: number) => traj && writeTraj({ ...traj, speed: v }),
    goTo: (k: Keyframe) => {
      stopPlay(false);
      ctx.goToPose([{ id: k.id, name: "keyframe", values: k.values }]);
      const i = traj?.keyframes.indexOf(k) ?? -1;
      if (tl && i >= 0) setTime(tl.times[i] ?? 0);
    },
  };
  // The tool's path along the trajectory, while the timeline is open.
  useEffect(() => {
    if (!trajOpen || !tl || !chain || !tool || tl.duration <= 0) {
      layer.current?.setPath(null, theme);
      return;
    }
    const n = 120;
    const pts = new Float32Array((n + 1) * 3);
    for (let k = 0; k <= n; k++) pts.set(apply(forward(chain, sampleAt(tl, (tl.duration * k) / n))[tool.link], tool.point), k * 3);
    layer.current?.setPath(pts, theme);
  }, [trajOpen, tl, chain, tool, theme]);
  const exportTrajectory = (format: "csv" | "json") => {
    if (!tl || !traj) return;
    const name = safeFileName(traj.name.toLowerCase().replace(/[^a-z0-9]+/g, "_"), "trajectory");
    if (format === "csv") download(new Blob([trajectoryCsv(tl, trajJoints)], { type: "text/csv" }), `${name}.csv`);
    else download(new Blob([trajectoryJson(traj.name, tl, trajJoints)], { type: "application/json" }), `${name}.json`);
    toast({ title: `Exported ${name}.${format}`, description: `${tl.duration.toFixed(2)} s at 30 frames a second, ${plural(trajJoints.length, "joint", "joints")}${format === "json" ? ", in radians (ROS JointTrajectory)" : ", in degrees"}` });
  };

  // ------------------------------------------------------------- interference: pairs set aside, pairs worth checking
  const ignored = useMemo(() => new Set(Object.values((data[IGNORES] ?? {}) as Record<string, IgnoredPair>).map((p) => pairKey(p.a, p.b))), [data]);
  const ignorePairs = (pairs: { a: string; b: string }[]) => {
    const c = live.current;
    const fresh = pairs.filter((p) => !ignored.has(pairKey(p.a, p.b)));
    if (!fresh.length) return;
    const ops = fresh.map((p) => c.entry(IGNORES, pairKey(p.a, p.b), { a: p.a, b: p.b }));
    if (c.set(ops)) c.undoToast(`Set ${plural(fresh.length, "pair", "pairs")} aside`, () => c.set(fresh.map((p) => c.entry(IGNORES, pairKey(p.a, p.b), null))), "Saved in the document: interference checks skip them for everyone.");
  };
  const unignoreAll = () => {
    const c = live.current;
    const all = Object.entries((data[IGNORES] ?? {}) as Record<string, IgnoredPair>);
    if (!all.length) return;
    if (c.set(all.map(([id]) => c.entry(IGNORES, id, null)))) c.undoToast(`Brought back ${plural(all.length, "ignored pair", "ignored pairs")}`, () => c.set(all.map(([id, v]) => c.entry(IGNORES, id, v))));
  };
  /** The pairs a check at `poses` needs: different links, boxes that touch, not set aside; within `ids` when given. */
  const pairsFor = (poses: Record<string, M16> | null, ids: string[] | null): [string, string][] => {
    const c = live.current;
    const boxes = new Map<string, Box>();
    for (const i of c.instances) {
      if (i.suppressed || i.hidden) continue;
      const b = c.bodyOf(i);
      const lb = b && b.kind !== "surface" ? boxIn(b) : null;
      if (!lb) continue;
      const pose = poses?.[i.id] ?? i.transform;
      let w: Box | null = null;
      for (const p of corners(lb)) {
        const q = apply(pose, p);
        if (!w) w = { min: [...q] as Vec3, max: [...q] as Vec3 };
        for (let k = 0; k < 3; k++) {
          w.min[k] = Math.min(w.min[k], q[k]);
          w.max[k] = Math.max(w.max[k], q[k]);
        }
      }
      if (w) boxes.set(i.id, w);
    }
    const linkOf = (id: string) => robotRef.current.linkOf.get(id) ?? groupLink(id);
    const pairs = candidatePairs(boxes, linkOf, ignored);
    return ids ? pairs.filter(([a, b]) => ids.includes(a) || ids.includes(b)) : pairs;
  };
  const groupLink = (id: string) => live.current.groups.find((g) => !g.suppressed && g.instances.includes(id))?.id;
  const checkToken = useRef(0);
  useEffect(() => {
    checkToken.current++;
    if (!trajOpen) setCheck(null);
  }, [traj?.id, trajOpen]);
  useEffect(() => () => {
    checkToken.current++;
  }, []);
  const checkTrajectory = async () => {
    const c = live.current;
    if (!tl) return;
    const tok = ++checkToken.current;
    const times = sampleTimes(tl, 5, 40);
    setCheck({ busy: `Checking 0 of ${times.length} poses…`, clashes: null, samples: times.length, ms: null, error: null });
    const t0 = performance.now();
    try {
      const { checkInterference } = await import("../../kernel/interference");
      if (checkToken.current !== tok) return;
      const parts = c.instances.filter((i) => !i.suppressed && !i.hidden);
      let from = c.currentJointValues();
      let tr: Record<string, M16> | undefined = undefined;
      const samples: { t: number; clashes: { a: string; b: string; penetration_depth: number; volume_estimate: number }[] }[] = [];
      for (const [k, t] of times.entries()) {
        if (checkToken.current !== tok) return;
        const values = sampleAt(tl, t);
        const r = c.driveSteps(values, from, tr);
        if (!r) continue;
        from = values;
        tr = r.transforms;
        const pairs = pairsFor(r.transforms, null);
        if (pairs.length) {
          const pose = r.transforms;
          const res = await checkInterference(c.checkMeshes(parts, (i) => pose[i.id] ?? i.transform), { clashes: true, pairs });
          if (checkToken.current !== tok) return;
          samples.push({ t, clashes: res.clashes.filter((x) => !ignored.has(pairKey(x.a, x.b))) });
        } else samples.push({ t, clashes: [] });
        setCheck((x) => (x ? { ...x, busy: `Checking ${k + 1} of ${times.length} poses…` } : x));
      }
      if (checkToken.current !== tok) return;
      setCheck({ busy: null, clashes: mergeClashes(samples), samples: samples.length, ms: performance.now() - t0, error: null });
    } catch (e) {
      if (checkToken.current !== tok) return;
      setCheck({ busy: null, clashes: null, samples: 0, ms: null, error: `The check failed: ${String((e as Error)?.message ?? e)}` });
    }
  };

  // ------------------------------------------------------------- robot export (URDF, MJCF) and its round trip
  const [exp, setExp] = useState<{ name: string; busy: boolean; out: UrdfOutput | null; problems: string[]; leftOut: number; joints: number; error: string | null; roundTrip: RoundTrip | null; roundTripError: string | null } | null>(null);
  const [options, setOptions] = useState<RobotExportOptions>(DEFAULT_ROBOT_OPTIONS);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const buildToken = useRef(0);
  const nameTimer = useRef(0);
  useEffect(() => () => {
    clearTimeout(nameTimer.current);
    buildToken.current++;
  }, []);
  const exportReason = !instances.length ? "Insert parts first" : ctx.loadingReason ?? (!ctx.jointMates.length ? "Add a revolute or slider joint first: a robot needs joints" : null);
  const urdfInput = (name: string, o: RobotExportOptions) => {
    const c = live.current;
    const rb = robotRef.current;
    const partOf = (i: Instance) => {
      const b = c.bodyOf(i);
      if (!b || b.kind === "surface") return [];
      const isExt = isLinked(i.source);
      const key = isExt ? bomPartKey(i.source as never) : `${i.source.tab}:${i.source.part}`;
      const m = partMaterial(c.doc, key, c.props[key]);
      const own = isExt ? {} : studioPart(c.doc, i.source.tab, i.source.part);
      // A library part with no material is its datasheet mass over its volume (a servo is not a guessed density).
      const lib = (own.density ?? m.density) != null ? null : exportDensity(c.doc, i, c.props[key], b.mass?.volume);
      return [{ name: displayName(i.name), positions: b.positions, indices: b.indices ? new Uint32Array(b.indices) : null, transform: i.transform, density: own.density ?? m.density ?? lib?.density ?? null, material: (m.material || lib?.material) || undefined }];
    };
    const links: UrdfLink[] = rb.links.map((l) => ({ id: l.id, name: l.name, parts: c.instances.filter((i) => l.instances.includes(i.id)).flatMap(partOf) }));
    const joints: UrdfJoint[] = rb.joints.map((j) => {
      const lim = primaryLimit(j.mate);
      const kind = chainKind(j.mate.kind);
      return {
        id: j.id, name: j.name, kind: kind === "fixed" ? "fastened" : kind === "slider" ? "slider" : "revolute", parent: j.a, child: j.b, frame: j.frame,
        limits: lim ? { min: lim.min, max: lim.max } : undefined, value: j.value,
      };
    });
    if (!rb.root) throw new Error("No link to start from: fix the base part first.");
    // Belts, gears and path drives: their followers mimic the joint that drives them, as the solver couples them.
    const couplings = c.solve ? jointCouplings({ mates: {}, relations: (c.data.relations ?? {}) as never, path_drives: (c.data.path_drives ?? {}) as never }, c.solve) : [];
    return { robotName: name, root: rb.root, links, joints, couplings, visual: o.visual, collision: o.collision, formats: { urdf: o.format !== "mjcf", mjcf: o.format !== "urdf" }, floatingBase: !!o.floatingBase };
  };
  const roundTrip = async (out: UrdfOutput) => {
    const c = live.current;
    const rb = robotRef.current;
    const { fkDeviation, randomPoses } = await import("./robotCheck");
    const exported = new Map(out.joints.filter((j) => j.type !== "fixed").map((j) => [j.id, j]));
    const js = rb.joints.filter((j) => exported.has(j.id) && c.jointMates.some((m) => m.id === j.id));
    const now = c.currentJointValues();
    const si = (vals: Record<string, number>) => Object.fromEntries(js.map((j) => [exported.get(j.id)!.name, SI(j.kind !== "slider", vals[j.id] ?? 0)]));
    // Probes: the corners of each link's three largest parts.
    const probes = out.links.map((l) => {
      const link = rb.links.find((x) => x.id === l.id);
      const parts = c.instances.filter((i) => link?.instances.includes(i.id) && c.bodyOf(i)).map((i) => ({ i, box: boxIn(c.bodyOf(i)!) }))
        .filter((x): x is { i: Instance; box: Box } => !!x.box).sort((a, b) => volume(b.box) - volume(a.box)).slice(0, 3);
      return { link: l.name, parts };
    });
    const samples = randomPoses(js.map((j) => ({ id: j.id, min: j.min ?? null, max: j.max ?? null, rotation: j.kind !== "slider" })), 5);
    let urdfMm = 0, mjcfMm = 0;
    let worst: Record<string, number> | undefined;
    let done = 0;
    for (const q of samples) {
      const r = c.driveSteps({ ...now, ...q }, now, undefined);
      if (!r) continue;
      // The values the solver reached (a limit or a relation may hold one back): the files are checked against those.
      const reached = Object.fromEntries(js.map((j) => [j.id, r.mates.find((m) => m.id === j.id)?.values?.[0]?.value ?? q[j.id]]));
      const pr = probes.map((p) => ({
        link: p.link,
        points0: p.parts.flatMap(({ i, box }) => corners(box).map((x) => apply(i.transform, x))),
        points: p.parts.flatMap(({ i, box }) => corners(box).map((x) => apply(r.transforms[i.id] ?? i.transform, x))),
      }));
      const u = fkDeviation("urdf", out.urdf, si(now), si(reached), pr);
      const m = out.mjcf ? fkDeviation("mjcf", out.mjcf, si(now), si(reached), pr) : 0;
      if (Math.max(u, m) >= Math.max(urdfMm, mjcfMm)) worst = reached;
      urdfMm = Math.max(urdfMm, u);
      mjcfMm = Math.max(mjcfMm, m);
      done++;
    }
    if (!done) throw new Error("The assembly could not be driven to any sample pose.");
    return { samples: done, urdfMm, mjcfMm: out.mjcf ? mjcfMm : null, worst } satisfies RoundTrip;
  };
  const build = async (name: string, o: RobotExportOptions) => {
    const tok = ++buildToken.current;
    const cleanName = name.trim() || "robot";
    setExp((u) => ({ name, busy: true, out: null, problems: [], leftOut: 0, joints: 0, error: null, roundTrip: null, roundTripError: null, ...(u ? { name: u.name } : {}) }));
    // Let the dialog paint before the masses are computed.
    await new Promise((r) => setTimeout(r, 30));
    if (buildToken.current !== tok) return;
    try {
      const { buildUrdf, validateUrdf } = await import("./urdf");
      // A mobile base's wheels, steering and kinematics go in the files too (base/exportDrive.ts).
      const { urdfDriveOf } = await import("./base/exportDrive");
      if (buildToken.current !== tok) return;
      const drive = urdfDriveOf(live.current.doc as unknown as Parameters<typeof urdfDriveOf>[0], live.current.tabId);
      const input = { ...urdfInput(cleanName, o), ...(drive ? { drive } : {}) };
      const out = buildUrdf(input);
      const problems = validateUrdf(out.urdf, out.files.map((f) => f.path));
      const exportedLinks = new Set(out.links.map((l) => l.id));
      const rb = robotRef.current;
      const leftOut = live.current.instances.filter((i) => !i.suppressed && !exportedLinks.has(rb.linkOf.get(i.id) ?? "")).length;
      if (buildToken.current !== tok) return;
      setExp((u) => (u ? { ...u, busy: false, out, problems, leftOut, joints: out.joints.length } : u));
      try {
        const rt = await roundTrip(out);
        if (buildToken.current !== tok) return;
        setExp((u) => (u?.out === out ? { ...u, roundTrip: rt } : u));
      } catch (e) {
        if (buildToken.current !== tok) return;
        setExp((u) => (u?.out === out ? { ...u, roundTripError: `The round-trip check could not run: ${String((e as Error)?.message ?? e)}` } : u));
      }
    } catch (e) {
      if (buildToken.current !== tok) return;
      setExp((u) => (u ? { ...u, busy: false, error: String((e as Error)?.message ?? e) } : u));
    }
  };
  const openExport = (format?: RobotExportOptions["format"]) => {
    clearTimeout(nameTimer.current);
    const name = safeFileName((ctx.tabName || "robot").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""), "robot");
    const o = format ? { ...options, format } : options;
    if (format) setOptions(o);
    setExp({ name, busy: true, out: null, problems: [], leftOut: 0, joints: 0, error: null, roundTrip: null, roundTripError: null });
    void build(name, o);
  };

  // ------------------------------------------------------------- Esc, commands, toolbar, menus
  /** Backs out of the robot tools' own modes, innermost first; true when it did. */
  const escape = () => {
    if (ikDrag.current) return true;
    if (playing) {
      stopPlay();
      return true;
    }
    if (ik) {
      setIk(false);
      return true;
    }
    return false;
  };
  const selInst = instances.filter((i) => ctx.selected.has(i.id));
  const materialReason = ctx.editReason ?? (selInst.length ? null : "Select parts or a link first (or right-click a link)");
  const ikReason = ctx.editReason ?? noJoints;
  const reachReason = noJoints ?? (tool ? null : "The parts are still loading.");
  const commands: Command[] = [
    {
      id: "assembly.ikDrag", label: ik ? "Stop dragging the tool" : "Drag the tool (IK)", group: "feature", icon: Grab, keywords: ["ik", "inverse kinematics", "robot", "gripper", "end effector", "pose", "jog"],
      description: "Drag any moving part of the robot in the view: the joints follow within their limits (inverse kinematics, damped least squares)",
      enabled: () => !ikReason, disabledReason: () => ikReason, run: () => setIk(!ik),
    },
    {
      id: "assembly.reach", label: reach ? "Hide reach envelope" : "Show reach envelope", group: "view", icon: Radar, keywords: ["workspace", "reach", "robot", "envelope", "point cloud"],
      description: "Shows where the robot's tool can go: its joints swept through their limits, as a cloud of points",
      enabled: () => !reachReason, disabledReason: () => reachReason, run: () => showReach(!reach),
    },
    {
      id: "assembly.trajectory", label: "Trajectory", group: "feature", icon: Film, keywords: ["motion", "timeline", "keyframe", "animation", "lerobot", "ros", "csv", "path", "collision"],
      description: "Opens the trajectory timeline: keyframes between poses under a speed limit, a collision check along it, and CSV or JSON export",
      enabled: () => !noJoints, disabledReason: () => noJoints, run: () => setTrajOpen(true),
    },
    {
      id: "assembly.material", label: "Set material…", group: "feature", icon: Weight, keywords: ["material", "density", "mass", "infill", "pla", "weight", "inertia"],
      description: "Sets the material (and infill, for printed parts) or the mass of the selected parts; masses and the robot export follow",
      enabled: () => !materialReason, disabledReason: () => materialReason, run: () => openMaterial(selInst),
    },
    {
      id: "assembly.zeroAll", label: "Set every joint's zero here", group: "feature", icon: LocateFixed, keywords: ["zero", "calibrate", "home", "joint", "offset"],
      description: "Makes the current pose every joint's zero: nothing moves, limits stay around the new zero, saved poses keep their place",
      enabled: () => !ctx.editReason && !noJoints, disabledReason: () => ctx.editReason ?? noJoints, run: () => setZero(ctx.jointMates.map((m) => m.id)),
    },
    {
      id: "assembly.exportMjcf", label: "Export MJCF", group: "feature", icon: Bot, keywords: ["mujoco", "mjcf", "robot", "simulation", "export"],
      description: "Writes the robot for MuJoCo: the same links, joints, limits, masses and meshes as the URDF, checked by reading it back",
      enabled: () => !exportReason, disabledReason: () => exportReason, run: () => openExport("mjcf"),
    },
  ];
  const toolbar: ToolbarGroup = {
    id: "robot",
    label: "Robot",
    items: [
      { id: "ik", label: "Drag tool", icon: Grab, priority: 2, pressed: ik, description: "Drag a moving part of the robot: its joints follow within their limits (IK)", ...offWhen(ikReason), onClick: () => setIk(!ik) },
      { id: "reach", label: "Reach", icon: Radar, priority: 3, pressed: !!reach, description: "Shows where the robot's tool can go, as a cloud of points", ...offWhen(reachReason), onClick: () => showReach(!reach) },
      { id: "trajectory", label: "Trajectory", icon: Film, priority: 2, pressed: trajOpen, description: "Keyframes between poses under a speed limit, checked for collisions, exported for LeRobot or ROS", ...offWhen(noJoints), onClick: () => setTrajOpen(!trajOpen) },
      { id: "material", label: "Material", icon: Weight, priority: 3, description: "Material, infill or mass of the selected parts", ...offWhen(materialReason), onClick: () => openMaterial(selInst) },
    ],
  };
  const instanceMenuItems = (list: Instance[]): MenuItem[] => [
    { label: list.length > 1 ? `Set material of ${list.length} parts…` : "Set material…", icon: Weight, onSelect: () => openMaterial(list), ...offWhen(ctx.editReason) },
    ...(robot.linkOf.get(list[0]?.id ?? "") && !noJoints ? [{ label: ik ? "Stop dragging the tool" : "Drag the tool (IK)", icon: Grab, onSelect: () => setIk(!ik), ...offWhen(ikReason) }] : []),
  ];
  const groupMenuItems = (g: RigidGroup): MenuItem[] => [
    { label: "Set material of the link…", icon: Weight, onSelect: () => openMaterial(instances.filter((i) => g.instances.includes(i.id)), `Every part of ${g.name}: ${plural(g.instances.length, "instance", "instances")}. Copies of a part share its material.`), ...offWhen(ctx.editReason) },
  ];

  const panels: ReactNode = (
    <>
      {material && (
        <MaterialPanel key={material.ids.join(",")} scope={material.scope} rows={materialRows(material.ids)} materials={Object.keys(MATERIALS)} editReason={ctx.editReason}
          onApply={applyMaterial} onClose={() => setMaterial(null)} />
      )}
      {trajOpen && (
        <TrajectoryPanel traj={traj} timeline={tl} poses={ctx.poses} time={time} playing={playing} editReason={ctx.editReason} emptyReason={noJoints} check={check} nameOf={ctx.nameOf}
          onCreate={trajActions.create} onAddCurrent={trajActions.addCurrent} onAddPose={trajActions.addPose} onRemove={trajActions.remove} onMove={trajActions.move}
          onHold={trajActions.hold} onGoTo={trajActions.goTo} onSpeed={trajActions.speed}
          onScrub={(t) => { if (playing) stopPlay(false); showAt(t); }} onPlay={() => startPlay()} onStop={() => stopPlay()} onCheck={() => void checkTrajectory()}
          onPickClash={(c) => {
            showAt(c.at);
            ctx.setSelected(new Set([c.a, c.b]));
          }}
          onExport={exportTrajectory}
          onClose={() => {
            if (playing) stopPlay();
            else if (shownRef.current) {
              shownRef.current = null;
              live.current.commitJoints();
            }
            setTrajOpen(false);
          }} />
      )}
      {exp && (
        <UrdfDialog name={exp.name}
          onName={(n) => {
            setExp((u) => (u ? { ...u, name: n } : u));
            clearTimeout(nameTimer.current);
            nameTimer.current = window.setTimeout(() => {
              void build(n.trim() || "robot", optionsRef.current);
            }, 250);
          }}
          busy={exp.busy} out={exp.out} problems={exp.problems} leftOut={exp.leftOut}
          joints={exp.joints} error={exp.error}
          onClose={() => {
            clearTimeout(nameTimer.current);
            buildToken.current++;
            setExp(null);
          }}
          options={options}
          onOptions={(o) => {
            clearTimeout(nameTimer.current);
            setOptions(o);
            void build(exp.name, o);
          }}
          roundTrip={exp.roundTrip} roundTripError={exp.roundTripError}
          onRecheck={() => {
            const out = exp.out;
            if (!out) return;
            setExp((u) => (u ? { ...u, roundTrip: null, roundTripError: null } : u));
            void roundTrip(out).then(
              (rt) => setExp((u) => (u?.out === out ? { ...u, roundTrip: rt } : u)),
              (e) => setExp((u) => (u?.out === out ? { ...u, roundTripError: String((e as Error)?.message ?? e) } : u)),
            );
          }}
          onDownload={() => {
            if (!exp.out) return;
            const name = exp.name.trim() || "robot";
            download(new Blob([exp.out.zip as BlobPart], { type: "application/zip" }), `${safeFileName(name, "robot")}.zip`);
            toast({ title: `Exported ${name}.zip`, description: `${exp.out.mjcf ? (exp.out.files.some((f) => f.path === "robot.urdf") ? "robot.urdf, robot.xml" : "robot.xml") : "robot.urdf"} and ${plural(exp.out.files.filter((f) => f.path.startsWith("meshes/")).length, "mesh", "meshes")} for LeRobot, ROS or MuJoCo` });
          }} />
      )}
    </>
  );

  return {
    robot, calibrationOf, setZero, setCalibration,
    ik, setIk, ikStatus, reachStatus,
    commands, toolbar, instanceMenuItems, groupMenuItems, panels,
    openExport, exportReason, ignored, ignorePairs, unignoreAll, pairsFor, escape,
    trajOpen, playing, toolAt, toolScreen, lastIkError: () => lastIk.current,
  };
}

const volume = (b: Box) => (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
