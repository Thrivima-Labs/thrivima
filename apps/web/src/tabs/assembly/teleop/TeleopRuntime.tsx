/**
 * Leader → follower teleoperation in the Assembly tab (R7-J), loaded on
 * demand. Modelled on LeRobot's SO-101 teleoperation (a leader arm's joints
 * read and sent to the follower every frame, after a per-joint calibration)
 * and on MuJoCo's and Isaac Sim's mirrored-arm views (both arms in one
 * scene, side by side).
 *
 * `TeleopLive` runs while this tab is in a pairing. As the leader's joints
 * move (slider, typed value, IK drag, a pose or trajectory playing), the
 * follower is driven through ai-core's `followLeader`, the same function the
 * `drive_leader` tool calls, and drawn beside the leader in this view. The
 * motion is a preview, like the Joints panel's drive; when the leader's pose
 * is committed, the follower's is committed with it (one undo). Record keeps
 * the follower's values as a trajectory of the follower.
 *
 * `TeleopPanel` is the dock's Teleop tab: the pairing, each joint's leader
 * value, follower value, gain, offset, invert and clamp, Calibrate, Record,
 * Swap and Delete; or, unpaired, the Pair action.
 */
import { phrase } from "../../../i18n";
import { ArrowLeftRight, CircleAlert, CircleDot, Crosshair, Gamepad2, Square, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import {
  assemblyData, calibrateMapping, editMapping, effectiveGain, followLeader, jointValues, kernelContext, mulM, newPairing, pairingOfTab, pairingOp, recordedTrajectory, replacePairingOps,
  solverInput, swapPairing, teleopBlocked, teleopFollow, teleopJoints,
  type AssemblyData, type AssemblySolve, type CalibrationInput, type M16, type TeleopFollow, type TeleopJoint, type TeleopMethod, type TeleopPairing,
} from "@graphicad/ai-core";
import type { Document, Op } from "../../../doc/types";
import { local } from "../../../kernel/local";
import type { RegenBody, RegenResult } from "../../../partstudio/regen";
import { Badge, Button, Checkbox, Dialog, EmptyState, IconButton, NumberInput, RadioCards, Select, toast, Toggle, Tooltip, useCommands, type Command, type MenuItem } from "../../../ui";
import type { ViewBody } from "../../../viewport/Viewport";
import { appearanceFor } from "../../../viewport/materials";
import { offWhen } from "../../offWhen";
import { isLinked, loadLinked, partSourceKey } from "../crossDoc";
import { displayName, toViewMatrix } from "../model";
import { asmKey, docReader, expandSubassembly, mergeSubassembly, type Expanded, type SourceRef } from "../subassembly";
import type { JointView } from "../JointsPanel";
import type { TeleopHost } from "./types";
import "./teleop.css";

// ------------------------------------------------------------------ shared state of the live part and the panel

interface Recording { t0: number; last: number; frames: { t: number; values: Record<string, number> }[] }
class TeleopStore {
  follow: TeleopFollow | null = null;
  /** The follower's joint values as driven now, by mate id. */
  followerValues: Record<string, number> | null = null;
  driveError: string | null = null;
  recording: Recording | null = null;
  lastRecording: { name: string; frames: number; duration: number } | null = null;
  calibrate: { method: Exclude<TeleopMethod, "default" | "manual">; joint?: string } | null = null;
  jointMenu: ((j: JointView) => MenuItem[]) | null = null;
  private listeners = new Set<() => void>();
  private version = 0;
  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  getVersion = () => this.version;
  emit() {
    this.version++;
    this.listeners.forEach((f) => f());
  }
}
const storeOf = (host: TeleopHost): TeleopStore => (host.bus.current.store ??= new TeleopStore()) as TeleopStore;
const useStore = (host: TeleopHost) => {
  const s = storeOf(host);
  useSyncExternalStore(s.subscribe, s.getVersion);
  return s;
};

const kernel = kernelContext({
  solve: (asm) => local.assemblySolve<AssemblySolve>(asm),
  drive: (asm, drives) => local.assemblyDrive<AssemblySolve>(asm, drives),
  animate: (asm, mate, value) => local.assemblyAnimate<AssemblySolve>(asm, mate, value),
});

type Coll = Record<string, Record<string, unknown>>;
const collectionsOf = (doc: Document, tab: string): Coll | undefined => (doc.tabs[tab]?.kind as { collections?: Coll } | undefined)?.collections;
const now = () => new Date().toISOString();
const fmt = (v: number, unit: string) => `${v < 0 ? "−" : ""}${Math.abs(Math.round(v * 10) / 10)}${unit}`;
const unitOf = (j: Pick<TeleopJoint, "rotation">) => (j.rotation ? "°" : " mm");
/** Each joint's value in an arm's committed pose. */
function solvedValues(d: AssemblyData): Record<string, number> {
  try {
    return jointValues(d, local.assemblySolve<AssemblySolve>(solverInput(d)));
  } catch {
    return {};
  }
}
const sameM = (a: M16, b: M16) => a.every((v, k) => Math.abs(v - b[k]) < 1e-9);

/** Both arms of this tab's pairing, as the panel and the live part read them. */
function useArms(host: TeleopHost) {
  const doc = host.session.doc() as unknown as Document;
  const p = pairingOfTab(doc as never, host.tabId);
  const leaderColl = p ? collectionsOf(doc, p.leader) : undefined;
  const followerColl = p ? collectionsOf(doc, p.follower) : undefined;
  const L = useMemo(() => (leaderColl ? assemblyData(leaderColl) : null), [leaderColl]);
  const F = useMemo(() => (followerColl ? assemblyData(followerColl) : null), [followerColl]);
  const LJ = useMemo(() => (L ? teleopJoints(L) : []), [L]);
  const FJ = useMemo(() => (F ? teleopJoints(F) : []), [F]);
  const role: "leader" | "follower" | null = p ? (p.leader === host.tabId ? "leader" : "follower") : null;
  const blocked = p ? teleopBlocked(doc as never, p) : null;
  return { doc, p, L, F, LJ, FJ, role, blocked };
}

// ------------------------------------------------------------------ the live part

export default function TeleopLive({ host }: { host: TeleopHost }) {
  const store = storeOf(host);
  const { doc, p, F, LJ, FJ, role, blocked } = useArms(host);
  const leaderValues = useMemo(() => Object.fromEntries(host.joints.map((j) => [j.mate.id, j.value])), [host.joints]);
  const valuesKey = JSON.stringify(leaderValues);
  const pairingKey = JSON.stringify(p);
  const lastFrame = useRef<Record<string, M16> | undefined>(undefined);
  useEffect(() => {
    lastFrame.current = undefined;
  }, [F]);

  // The follower's parts (local, linked, and inside sub-assemblies): those this tab has not rebuilt are loaded here, once.
  const [extra, setExtra] = useState<Record<string, RegenResult>>({});
  const [expandedSubs, setExpandedSubs] = useState<Record<string, Expanded>>({});
  const follower = role === "leader" ? F : null;
  useEffect(() => {
    if (!follower) return;
    let alive = true;
    const loadSource = (src: SourceRef) => {
      const k = partSourceKey(src);
      if (host.parts[k] || extra[k]) return;
      const req = isLinked(src) ? loadLinked(src) : host.regenFor(src.tab, src.configuration ?? null);
      req.then((r) => alive && setExtra((e) => (e[k] ? e : { ...e, [k]: r }))).catch(() => undefined);
    };
    const reader = docReader(() => host.session.doc() as unknown as Document);
    for (const i of Object.values(follower.instances)) {
      const src = i.source as SourceRef;
      if ((i as { kind?: string }).kind === "assembly") {
        const sk = asmKey(src);
        void expandSubassembly(src, reader, { hidden: (i as { hidden_children?: string[] }).hidden_children }).then((exp) => {
          if (!alive) return;
          setExpandedSubs((prev) => ({ ...prev, [sk]: exp }));
          if (exp.ok) {
            for (const leaf of exp.leaves) loadSource(leaf.source);
          }
        }).catch(() => undefined);
      } else {
        loadSource(src);
      }
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follower, doc]);
  const bodyOf = (i: AssemblyData["instances"][string]): RegenBody | undefined => {
    const src = i.source as SourceRef;
    if ((i as { kind?: string }).kind === "assembly") {
      const exp = expandedSubs[asmKey(src)];
      if (!exp?.ok) return undefined;
      const leaves = exp.leaves.map((leaf) => {
        const k = partSourceKey(leaf.source);
        return { leaf, body: (host.parts[k] ?? extra[k])?.bodies.find((b) => b.id === leaf.source.part) ?? null };
      });
      if (!leaves.some((l) => l.body)) return undefined;
      return mergeSubassembly(i.name, leaves, { drawn: true });
    }
    const k = partSourceKey(src);
    return (host.parts[k] ?? extra[k])?.bodies.find((b) => b.id === src.part);
  };

  // Where the follower is drawn: beside the leader, along +X, clear of it.
  const shift = useMemo((): M16 => {
    if (!follower) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    let lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const i of Object.values(follower.instances)) {
      const b = bodyOf(i);
      if (!b) continue;
      const t = i.transform;
      for (let k = 0; k < b.positions.length; k += 3 * 7) {
        const x = b.positions[k], y = b.positions[k + 1], z = b.positions[k + 2];
        const w = [t[0] * x + t[1] * y + t[2] * z + t[3], t[4] * x + t[5] * y + t[6] * z + t[7], t[8] * x + t[9] * y + t[10] * z + t[11]];
        lo = lo.map((v, n) => Math.min(v, w[n]));
        hi = hi.map((v, n) => Math.max(v, w[n]));
      }
    }
    if (!Number.isFinite(lo[0])) return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const size = hi.map((v, n) => v - lo[n]);
    const dx = size[0] + Math.max(60, 0.5 * Math.max(...size));
    return [1, 0, 0, Math.round(dx), 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [follower, extra, expandedSubs, host.parts]);

  const attachedCanvas = useRef<HTMLElement | null>(null);
  const TELEOP_ATTRS = ["data-teleop", "data-teleop-leader", "data-teleop-follower", "data-teleop-target", "data-teleop-clamped"] as const;

  // Drive the follower from the leader's values; draw it.
  useEffect(() => {
    if (!follower || !p) {
      host.setFollowerView(null);
      for (const a of TELEOP_ATTRS) attachedCanvas.current?.removeAttribute(a);
      if (store.follow) {
        store.follow = null;
        store.followerValues = null;
        store.emit();
      }
      return;
    }
    let transforms: Record<string, M16> = Object.fromEntries(Object.values(follower.instances).map((i) => [i.id, i.transform]));
    let follow: TeleopFollow | null = null;
    let values: Record<string, number> | null = null;
    let error: string | null = null;
    if (!blocked) {
      const r = followLeader(kernel, p, LJ, follower, leaderValues, lastFrame.current);
      follow = r.follow;
      if (r.outcome.error) error = r.outcome.error;
      else if (r.outcome.result) {
        lastFrame.current = r.outcome.result.transforms;
        transforms = { ...transforms, ...r.outcome.result.transforms };
        values = r.outcome.after;
      }
      const rec = store.recording;
      if (rec && values) {
        const t = performance.now();
        // A frame every 50 ms at most, and only when a joint moved.
        const prev = rec.frames.at(-1);
        const moved = !prev || Object.keys(follow.targets).some((id) => Math.abs((prev.values[id] ?? 0) - follow!.targets[id]) > 0.05);
        if (moved && (!prev || t - rec.last >= 50)) {
          rec.frames.push({ t: (t - rec.t0) / 1000, values: { ...follow.targets } });
          rec.last = t;
        }
      }
    } else values = solvedValues(follower);
    store.follow = follow;
    store.followerValues = values;
    store.driveError = error;
    store.emit();
    const view: ViewBody[] = [];
    for (const i of Object.values(follower.instances)) {
      if (i.suppressed || i.hidden) continue;
      const b = bodyOf(i);
      if (!b) continue;
      const isAsm = (i as { kind?: string }).kind === "assembly";
      view.push({
        id: `teleop:${i.id}`, name: `${displayName(i.name)} (follower)`, positions: b.positions, normals: b.normals, indices: b.indices,
        geometryKey: isAsm ? `teleop-sub:${asmKey(i.source as SourceRef)}:${b.positions.length}` : `${partSourceKey(i.source)}/${i.source.part}`,
        appearance: appearanceFor(null, b.color ?? null), kind: b.kind,
        matrix: toViewMatrix(mulM(shift, transforms[i.id] ?? i.transform)),
      });
    }
    host.setFollowerView(view);
    // For tests and agents reading the page: the follower's values, full precision.
    const canvas = host.canvas;
    if (attachedCanvas.current && attachedCanvas.current !== canvas) {
      for (const a of TELEOP_ATTRS) attachedCanvas.current.removeAttribute(a);
    }
    attachedCanvas.current = canvas ?? null;
    if (canvas) {
      canvas.setAttribute("data-teleop", blocked ? "blocked" : error ? "error" : "following");
      canvas.setAttribute("data-teleop-leader", LJ.map((j) => `${j.name}=${leaderValues[j.id] ?? 0}`).join(";"));
      canvas.setAttribute("data-teleop-follower", values ? FJ.map((j) => `${j.name}=${values![j.id] ?? 0}`).join(";") : "");
      canvas.setAttribute("data-teleop-target", follow ? follow.rows.map((r) => `${r.follower}=${r.value}`).join(";") : "");
      canvas.setAttribute("data-teleop-clamped", follow?.clamps.map((c) => c.follower).join(" ") ?? "");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [valuesKey, follower, pairingKey, blocked, extra, expandedSubs, host.parts, host.canvas, shift]);
  useEffect(() => () => {
    host.setFollowerView(null);
    host.commitHook.current = null;
    store.jointMenu = null;
    for (const a of TELEOP_ATTRS) (attachedCanvas.current ?? host.canvas)?.removeAttribute(a);
    attachedCanvas.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The leader's commit carries the follower's pose: one undo for both.
  host.commitHook.current = role === "leader" && follower && p && !blocked && !host.editReason
    ? (committed) => {
      const r = followLeader(kernel, p, LJ, follower, { ...leaderValues, ...committed }, lastFrame.current);
      if (!r.outcome.result) return [];
      const t = r.outcome.result.transforms;
      return Object.values(follower.instances).filter((i) => t[i.id] && !sameM(t[i.id], i.transform)).map((i) => ({ op: "set_entry", tab: p.follower, collection: "instances", id: i.id, value: { ...i, transform: t[i.id] } }) as Op);
    }
    : null;

  // Labels over both arms, so the view says which is which.
  const [labels, setLabels] = useState<{ leader: [number, number] | null; follower: [number, number] | null }>({ leader: null, follower: null });
  useEffect(() => {
    const o = host.overlay;
    if (!o || !follower) return setLabels({ leader: null, follower: null });
    const top = (d: AssemblyData, m: M16 | null) => {
      let best: number[] | null = null;
      for (const i of Object.values(d.instances)) {
        const t = m ? mulM(m, i.transform) : i.transform;
        if (!best || t[11] > best[2]) best = [t[3], t[7], t[11]];
      }
      return best;
    };
    const lead = host.session.doc().tabs[host.tabId] ? assemblyData(collectionsOf(host.session.doc() as unknown as Document, host.tabId)) : null;
    const place = () => {
      const lt = lead ? top(lead, null) : null, ft = top(follower, shift);
      const at = (p3: number[] | null): [number, number] | null => {
        if (!p3) return null;
        const s = o.project([p3[0], p3[1], p3[2] + 60]);
        return s.visible ? [s.x, s.y] : null;
      };
      setLabels({ leader: at(lt), follower: at(ft) });
    };
    place();
    return o.onCameraChange(place);
  }, [host.overlay, follower, shift, host.session, host.tabId]);

  // Commands (C4): reachable from the palette and the keyboard.
  const leaderName = p ? doc.tabs[p.leader]?.name ?? "the leader" : "";
  const commands: Command[] = p ? [
    {
      id: "assembly.teleop.toggle", label: p.enabled ? "Stop following the leader" : "Follow the leader", group: "feature", icon: Gamepad2, keywords: ["teleop", "teleoperation", "leader", "follower", "lerobot", "so-101", "pairing"],
      description: `Turns the pairing ${p.enabled ? "off: the follower stops moving with" : "on: the follower moves with"} ${leaderName}`,
      enabled: () => !host.editReason, disabledReason: () => host.editReason, run: () => setEnabled(host, p, !p.enabled),
    },
    {
      id: "assembly.teleop.calibrate", label: "Calibrate teleoperation…", group: "feature", icon: Crosshair, keywords: ["teleop", "calibrate", "offset", "gain", "two point", "range", "lerobot"],
      description: "Sets each joint's gain and offset from a matching pose, two matching poses, or the joints' ranges, as one undoable change",
      enabled: () => !host.editReason && !!F, disabledReason: () => host.editReason ?? (F ? null : "The follower tab is gone"), run: () => openCalibrate(host, "offset_at_pose"),
    },
    {
      id: "assembly.teleop.record", label: store.recording ? "Stop recording teleoperation" : "Record teleoperation", group: "feature", icon: store.recording ? Square : CircleDot, keywords: ["teleop", "record", "demonstration", "trajectory", "lerobot", "dataset"],
      description: "Records the follower's motion while you drive the leader, and keeps it as a trajectory of the follower",
      enabled: () => role === "leader" && !blocked && !host.editReason, disabledReason: () => (role !== "leader" ? `Record from ${leaderName}, where the leader is driven` : blocked ?? host.editReason),
      run: () => toggleRecording(host, p, FJ),
    },
    {
      id: "assembly.teleop.swap", label: "Swap leader and follower", group: "feature", icon: ArrowLeftRight, keywords: ["teleop", "swap", "reverse", "leader", "follower"],
      description: "The follower leads from now on; each gain becomes 1 / gain, so mapped poses map back",
      enabled: () => !host.editReason && !!F, disabledReason: () => host.editReason ?? (F ? null : "The follower tab is gone"), run: () => swap(host, p),
    },
  ] : [];
  useCommands("tab", commands, [pairingKey, !!store.recording, blocked, host.editReason, role]);

  // Joint rows' context menus: what the joint drives or is driven by.
  store.jointMenu = p ? (j) => {
    const lead = role === "leader";
    const m = p.mapping.find((x) => (lead ? x.leader_joint : x.follower_joint) === j.mate.id);
    const other = m ? (lead ? FJ.find((x) => x.id === m.follower_joint) : LJ.find((x) => x.id === m.leader_joint)) : undefined;
    return [
      { label: m && other ? `Teleop: ${lead ? "drives" : "driven by"} ${other.name}…` : "Teleop: not mapped…", icon: Gamepad2, onSelect: () => host.openPanel() },
      ...(m && lead ? [{ label: `Calibrate ${j.mate.name} at this pose`, icon: Crosshair, onSelect: () => openCalibrate(host, "offset_at_pose", j.mate.id), ...offWhen(host.editReason ?? blocked) }] : []),
    ];
  } : null;

  if (!host.canvas || !follower) return null;
  return createPortal(
    <>
      {labels.leader && <span className="dt-teleop-label" style={{ left: labels.leader[0], top: labels.leader[1] }}>{phrase("Leader")}</span>}
      {labels.follower && <span className="dt-teleop-label is-follower" style={{ left: labels.follower[0], top: labels.follower[1] }}>{blocked ? "Follower (not following)" : "Follower"}</span>}
    </>,
    host.canvas,
  );
}

// ------------------------------------------------------------------ actions (one op each, the same builders as the tools)

function write(host: TeleopHost, ops: Op[], label: string, undo: Op[] | null) {
  if (host.editReason || !ops.length) return false;
  const ok = host.session.apply(ops.length === 1 ? ops[0] : { op: "batch", ops });
  if (ok && undo) host.undoToast(label, () => host.session.apply(undo.length === 1 ? undo[0] : { op: "batch", ops: undo }));
  return ok;
}
function setEnabled(host: TeleopHost, p: TeleopPairing, enabled: boolean) {
  write(host, [pairingOp(p, { ...p, enabled }) as Op], enabled ? "Following the leader" : "Stopped following", [pairingOp(p, p) as Op]);
}
function swap(host: TeleopHost, p: TeleopPairing) {
  const s = swapPairing(p);
  if (!s.pairing) return void toast({ tone: "warning", title: "Cannot swap", description: s.error! });
  // Undo of a move between tabs: remove the new entry, restore the old one.
  write(host, replacePairingOps(p, s.pairing) as Op[], "Swapped leader and follower", [pairingOp(s.pairing, null) as Op, pairingOp(p, p) as Op]);
}
function openCalibrate(host: TeleopHost, method: "offset_at_pose" | "two_point" | "ranges", joint?: string) {
  const s = storeOf(host);
  s.calibrate = { method, ...(joint ? { joint } : {}) };
  s.emit();
  host.openPanel();
}
function toggleRecording(host: TeleopHost, p: TeleopPairing, FJ: TeleopJoint[]) {
  const s = storeOf(host);
  if (!s.recording) {
    const t = performance.now();
    s.recording = { t0: t, last: t - 1000, frames: s.follow ? [{ t: 0, values: { ...s.follow.targets } }] : [] };
    s.emit();
    return;
  }
  const rec = s.recording;
  s.recording = null;
  s.emit();
  if (rec.frames.length < 2) return void toast({ tone: "warning", title: "Nothing recorded", description: "Move the leader while recording." });
  const doc = host.session.doc() as unknown as Document;
  const coll = collectionsOf(doc, p.follower) ?? {};
  const existing = Object.values(coll.trajectories ?? {}) as { id: string; name: string; order?: string }[];
  const last = existing.map((t) => t.order ?? t.id).sort().pop() ?? null;
  const name = `Teleop recording ${existing.filter((t) => /^Teleop recording/.test(t.name)).length + 1}`;
  const id = `tj${Date.now().toString(36)}`;
  // Holds keep the recorded timing: a segment takes 1.5·Δq/v under the speed limit, the rest of its time is a hold.
  const speed = 90;
  const rot = new Set(FJ.filter((j) => j.rotation).map((j) => j.id));
  const frames = rec.frames.map((f, k) => {
    const next = rec.frames[k + 1];
    if (!next) return { values: f.values };
    const dq = Math.max(0, ...Object.keys(next.values).map((j) => Math.abs(next.values[j] - (f.values[j] ?? next.values[j])) * (rot.has(j) ? 1 : 90 / 50)));
    const hold = Math.max(0, next.t - f.t - (1.5 * dq) / speed);
    return { values: f.values, ...(hold > 0.01 ? { hold: Math.round(hold * 100) / 100 } : {}) };
  });
  const traj = recordedTrajectory(id, name, frames, speed, local.orderKeyBetween(last, null), (k) => `${id}k${k}`);
  const op = { op: "set_entry", tab: p.follower, collection: "trajectories", id, value: traj } as Op;
  if (write(host, [op], `Recorded ${name}: ${frames.length} keyframes of ${doc.tabs[p.follower]?.name}`, [{ ...op, value: null } as Op])) {
    s.lastRecording = { name, frames: frames.length, duration: rec.frames.at(-1)!.t };
    s.emit();
  }
}

// ------------------------------------------------------------------ the dock panel

export function TeleopPanel({ host }: { host: TeleopHost }) {
  const store = useStore(host);
  const { doc, p, L, F, LJ, FJ, role, blocked } = useArms(host);
  const ro = host.editReason;
  const lead = role === "leader";
  const solvedLeader = useMemo(() => (p && role && !lead && L ? solvedValues(L) : {}), [p, role, lead, L]);
  const solvedFollower = useMemo(() => (p && role && lead && !store.followerValues && F ? solvedValues(F) : {}), [p, role, lead, store.followerValues, F]);
  if (!p || !role) return <PairForm host={host} doc={doc} />;
  const name = (t: string) => doc.tabs[t]?.name ?? "(deleted tab)";
  // Values: the leader's live ones here (or the committed ones from the follower's side), the follower's as driven.
  const leaderNow = lead ? Object.fromEntries(host.joints.map((j) => [j.mate.id, j.value])) : solvedLeader;
  const followerNow = lead ? store.followerValues ?? solvedFollower : Object.fromEntries(host.joints.map((j) => [j.mate.id, j.value]));
  const f = teleopFollow(p.mapping, LJ, FJ, leaderNow);
  const setRow = (leaderJoint: string, patch: Record<string, unknown>) => {
    const e = editMapping(p.mapping, [{ leader_joint: leaderJoint, ...patch }], LJ, FJ);
    if (!e.mapping) return;
    const next: TeleopPairing = { ...p, mapping: e.mapping, calibration: { method: "manual", joints: [leaderJoint], date: now(), by: "ui" } };
    write(host, [pairingOp(p, next) as Op], `${LJ.find((j) => j.id === leaderJoint)?.name}: mapping changed`, [pairingOp(p, p) as Op]);
  };
  const rec = store.recording;
  return (
    <div className="dt-teleop" data-pairing={p.id} data-enabled={p.enabled ? "on" : "off"} data-role={role}>
      <div className="dt-teleop-head">
        <div className="dt-teleop-arms">
          <span className="dt-teleop-arm"><span className="ui-caption">{phrase("Leader")}</span><span className="ui-truncate">{name(p.leader)}</span></span>
          <span className="dt-teleop-arm"><span className="ui-caption">{phrase("Follower")}</span><span className="ui-truncate">{name(p.follower)}</span></span>
        </div>
        <Toggle size="sm" checked={p.enabled} label="Follow" {...offWhen(ro)} onCheckedChange={(on) => setEnabled(host, p, on)} />
      </div>
      {(blocked || store.driveError) && (
        <p className="dt-teleop-status" role="status"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{blocked ?? `The follower cannot follow: ${store.driveError}`}</p>
      )}
      <div className="dt-teleop-actions">
        <Button size="sm" variant="secondary" icon={Crosshair} {...offWhen(ro ?? (F ? null : "The follower tab is gone"))} onClick={() => openCalibrate(host, "offset_at_pose")}>{phrase("Calibrate…")}</Button>
        <Button size="sm" variant={rec ? "primary" : "secondary"} icon={rec ? Square : CircleDot}
          {...offWhen(ro ?? (!lead ? `Record from ${name(p.leader)}, where the leader is driven` : blocked))}
          onClick={() => toggleRecording(host, p, FJ)} aria-pressed={!!rec}>{rec ? `Stop (${rec.frames.length})` : "Record"}</Button>
        <IconButton size={28} icon={ArrowLeftRight} label="Swap leader and follower" {...offWhen(ro ?? (F ? null : "The follower tab is gone"))} onClick={() => swap(host, p)} />
        <IconButton size={28} icon={Trash2} label="Delete the pairing" {...offWhen(ro)} onClick={() => write(host, [pairingOp(p, null) as Op], `Deleted the pairing ${p.name}`, [pairingOp(p, p) as Op])} />
      </div>
      {store.lastRecording && <p className="dt-panel-note" data-recorded={store.lastRecording.name}>{phrase("Saved")} {store.lastRecording.name} in {name(p.follower)}: {store.lastRecording.frames} keyframes, {Math.round(store.lastRecording.duration * 10) / 10} s. Open {name(p.follower)} and its Trajectory to play it.</p>}
      <ul className="list dt-list dt-teleop-rows" aria-label={phrase("Mapped joints")}>
        {p.mapping.map((m) => {
          const lj = LJ.find((j) => j.id === m.leader_joint), fj = FJ.find((j) => j.id === m.follower_joint);
          if (!lj || !fj) return <li key={m.leader_joint} className="dt-teleop-row is-missing">{phrase("A mapped joint is gone")}</li>;
          const row = f.rows.find((r) => r.leader_joint === lj.id);
          const fv = followerNow[fj.id];
          const u = unitOf(fj);
          return (
            <li key={m.leader_joint} className={`dt-teleop-row${row?.clamped ? " is-clamped" : ""}`} data-leader-joint={lj.name} data-follower-joint={fj.name}
              data-leader={row?.leader_value ?? leaderNow[lj.id]} data-target={row?.value} data-raw={row?.raw} data-follower={fv} data-gain={m.gain} data-offset={m.offset} data-invert={m.invert ? "1" : "0"} data-clamped={row?.clamped ?? undefined}>
              <div className="dt-teleop-joint">
                <span className="ui-truncate dt-teleop-name">{lj.name}{fj.name !== lj.name ? <span className="dt-teleop-to"> {phrase("drives")} {fj.name}</span> : null}</span>
                {row?.clamped && (
                  <Tooltip content={`gain × leader + offset is ${fmt(row.raw, u)}, past the follower's ${row.clamped} (${fmt(row.value, u)})`}>
                    <Badge size="sm" tone="warning" icon={CircleAlert} className="dt-teleop-clamp">{phrase("At")} {row.clamped}</Badge>
                  </Tooltip>
                )}
                <Checkbox checked={!!m.invert} label={<>{phrase("Invert")}<span className="ui-sr-only"> {lj.name}</span></>} {...offWhen(ro)} onCheckedChange={(c) => setRow(lj.id, { invert: c })} />
              </div>
              <div className="dt-teleop-joint">
                <span className="ui-caption dt-teleop-cap">{phrase("Leader")}</span>
                {lead ? (
                  <NumberInput size={24} aria-label={`Leader ${lj.name}`} className="dt-teleop-value" value={Math.round((leaderNow[lj.id] ?? 0) * 10) / 10} unit={unitOf(lj).trim()} step={lj.rotation ? 5 : 1}
                    min={lj.min ?? undefined} max={lj.max ?? undefined} {...offWhen(ro)} onChange={() => undefined}
                    onCommit={(_t, v) => v != null && Number.isFinite(v) && host.driveJoint(lj.id, Math.max(lj.min ?? -Infinity, Math.min(lj.max ?? Infinity, v)))} />
                ) : <span className="dt-teleop-num">{fmt(leaderNow[lj.id] ?? 0, unitOf(lj))}</span>}
                <span className="ui-caption dt-teleop-cap">{phrase("Follower")}</span>
                <span className="dt-teleop-num" aria-label={`Follower ${fj.name}`}>{fv != null ? fmt(fv, u) : "?"}</span>
              </div>
              <div className="dt-teleop-map">
                <span className="ui-caption dt-teleop-cap">{phrase("Gain")}</span>
                <NumberInput size={24} aria-label={`Gain of ${lj.name}`} className="dt-teleop-field" value={m.gain} step={0.1} precision={4} {...offWhen(ro)} onChange={() => undefined}
                  onCommit={(_t, v) => v != null && Number.isFinite(v) && v !== m.gain && setRow(lj.id, { gain: v })} />
                <span className="ui-caption dt-teleop-cap">{phrase("Offset")}</span>
                <NumberInput size={24} aria-label={`Offset of ${lj.name}`} className="dt-teleop-field" value={Math.round(m.offset * 1e4) / 1e4} unit={u.trim()} step={1} precision={4} {...offWhen(ro)} onChange={() => undefined}
                  onCommit={(_t, v) => v != null && Number.isFinite(v) && v !== m.offset && setRow(lj.id, { offset: v })} />
              </div>
            </li>
          );
        })}
      </ul>
      {p.calibration && (
        <p className="dt-panel-note dt-teleop-prov" data-method={p.calibration.method}>
          {provenance(p, LJ)}
        </p>
      )}
      {store.calibrate && L && F && <CalibrateDialog host={host} p={p} L={L} F={F} LJ={LJ} FJ={FJ} />}
    </div>
  );
}

function provenance(p: TeleopPairing, LJ: TeleopJoint[]): string {
  const c = p.calibration!;
  const what = { default: "Default mapping", offset_at_pose: "Offsets at a matching pose", two_point: "Two matching poses", ranges: "Ranges mapped", manual: "Set by hand" }[c.method];
  const joints = c.joints.map((id) => LJ.find((j) => j.id === id)?.name ?? id);
  const poses = c.poses?.map((x) => `${x.leader_pose ?? "?"} / ${x.follower_pose ?? "?"}`).join(", ");
  return `${what} · ${joints.length === p.mapping.length ? "every joint" : joints.join(", ")}${poses ? ` · poses ${poses}` : ""} · ${c.by === "mcp" ? "by an agent" : "here"}, ${new Date(c.date).toLocaleString()}`;
}

/** Unpaired: pair this assembly, as the leader, with another. */
function PairForm({ host, doc }: { host: TeleopHost; doc: Document }) {
  const others = Object.values(doc.tabs).filter((t) => t.kind.type === "assembly" && t.id !== host.tabId).sort((a, b) => (a.order < b.order ? -1 : 1));
  const [follower, setFollower] = useState<string | undefined>(others[0]?.id);
  const reason = host.editReason ?? (!others.length ? "Add a second assembly to drive: the follower" : !host.joints.length ? "This assembly has no joints yet" : null);
  const pair = () => {
    if (!follower) return;
    const made = newPairing(doc as never, host.tabId, follower, { id: `tp${Date.now().toString(36)}`, by: "ui", date: now() });
    if (!made.pairing) return void toast({ tone: "warning", title: "Cannot pair", description: made.error! });
    write(host, [pairingOp(made.pairing, made.pairing) as Op], `Paired ${doc.tabs[host.tabId]?.name} with ${doc.tabs[follower]?.name}`, [pairingOp(made.pairing, null) as Op]);
  };
  return (
    <div className="dt-teleop dt-teleop-empty">
      <EmptyState size="sm" icon={Gamepad2} title={phrase("Teleoperation")} description="Drive another assembly from this one: its joints follow this one's, joint by joint, with a gain and an offset each, as a LeRobot leader arm drives its follower." />
      <div className="dt-teleop-pair">
        <Select size={28} aria-label={phrase("Follower assembly")} value={follower} onValueChange={setFollower} disabled={!others.length}
          options={others.map((t) => ({ value: t.id, label: t.name }))} placeholder={phrase("No other assembly")} />
        <Button size="sm" variant="primary" icon={Gamepad2} {...offWhen(reason)} onClick={pair}>{phrase("Pair as leader")}</Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ calibration dialog

function CalibrateDialog({ host, p, L, F, LJ, FJ }: { host: TeleopHost; p: TeleopPairing; L: AssemblyData; F: AssemblyData; LJ: TeleopJoint[]; FJ: TeleopJoint[] }) {
  const store = storeOf(host);
  const doc = host.session.doc() as unknown as Document;
  const [method, setMethod] = useState<"offset_at_pose" | "two_point" | "ranges">(store.calibrate?.method === "two_point" || store.calibrate?.method === "ranges" ? store.calibrate.method : "offset_at_pose");
  const mapped = p.mapping.map((m) => m.leader_joint).filter((id) => LJ.some((j) => j.id === id));
  const [joints, setJoints] = useState<string[]>(store.calibrate?.joint ? [store.calibrate.joint] : mapped);
  const posesOf = (tab: string) => (Object.values(collectionsOf(doc, tab)?.poses ?? {}) as { id: string; name: string; values: Record<string, number>; order?: string }[]).sort((a, b) => ((a.order ?? a.id) < (b.order ?? b.id) ? -1 : 1));
  const lp = posesOf(p.leader), fp = posesOf(p.follower);
  const options = (list: { id: string; name: string }[]) => [{ value: "current", label: "Current pose" }, ...list.map((x) => ({ value: x.id, label: x.name }))];
  const solvedL = useMemo(() => solvedValues(L), [L]);
  const solvedF = useMemo(() => solvedValues(F), [F]);
  const pick = (list: typeof lp, solved: Record<string, number>, id: string) => ({ ...solved, ...(id === "current" ? {} : list.find((x) => x.id === id)?.values ?? {}) });
  const nameOf = (list: typeof lp, id: string) => (id === "current" ? "current" : list.find((x) => x.id === id)?.name ?? id);
  // The leader's "current" is what it shows now (a slider's draft too); the follower's is its committed pose.
  const leaderLive = p.leader === host.tabId ? Object.fromEntries(host.joints.map((j) => [j.mate.id, j.value])) : null;
  const [a, setA] = useState({ l: lp.find((x) => /rest/i.test(x.name))?.id ?? "current", f: fp.find((x) => /rest/i.test(x.name))?.id ?? "current" });
  const [b, setB] = useState({ l: lp[1]?.id ?? lp[0]?.id ?? "current", f: fp[1]?.id ?? fp[0]?.id ?? "current" });
  const lv = (id: string) => (id === "current" && leaderLive ? { ...solvedL, ...leaderLive } : pick(lp, solvedL, id));
  const input: CalibrationInput = method === "offset_at_pose" ? { method, leader: lv(a.l), follower: pick(fp, solvedF, a.f) }
    : method === "two_point" ? { method, a: { leader: lv(a.l), follower: pick(fp, solvedF, a.f) }, b: { leader: lv(b.l), follower: pick(fp, solvedF, b.f) } }
      : { method };
  const c = calibrateMapping(p.mapping, LJ, FJ, input, joints);
  const close = () => {
    store.calibrate = null;
    store.emit();
  };
  const apply = () => {
    if (!c.mapping) return;
    const poses = method === "ranges" ? undefined : [
      { leader: lv(a.l), follower: pick(fp, solvedF, a.f), leader_pose: nameOf(lp, a.l), follower_pose: nameOf(fp, a.f) },
      ...(method === "two_point" ? [{ leader: lv(b.l), follower: pick(fp, solvedF, b.f), leader_pose: nameOf(lp, b.l), follower_pose: nameOf(fp, b.f) }] : []),
    ];
    const next: TeleopPairing = { ...p, mapping: c.mapping, calibration: { method, joints: c.changed, date: now(), by: "ui", ...(poses ? { poses } : {}), ...(c.skipped.length ? { skipped: c.skipped } : {}) } };
    if (write(host, [pairingOp(p, next) as Op], `Calibrated ${c.changed.length} joint${c.changed.length === 1 ? "" : "s"} (${method.replace(/_/g, " ")})`, [pairingOp(p, p) as Op])) close();
  };
  const poseRow = (label: string, v: { l: string; f: string }, set: (v: { l: string; f: string }) => void) => (
    <div className="dt-teleop-poses">
      <span className="ui-caption">{label}</span>
      <Select size={28} aria-label={`${label}: leader pose`} value={v.l} onValueChange={(l) => set({ ...v, l })} options={options(lp)} />
      <Select size={28} aria-label={`${label}: follower pose`} value={v.f} onValueChange={(f) => set({ ...v, f })} options={options(fp)} />
    </div>
  );
  const fmtG = (m: { gain: number; invert?: boolean }) => `${Math.round(effectiveGain(m) * 1e4) / 1e4}`;
  return (
    <Dialog open onOpenChange={(o) => !o && close()} title={phrase("Calibrate teleoperation")} size={560} className="dt-teleop-cal"
      description="As LeRobot calibrates its arms: put both in the same physical pose (or two), and the gains and offsets follow. One undoable change."
      onSubmit={apply}
      footer={<>
        <Button variant="secondary" onClick={close}>{phrase("Cancel")}</Button>
        <Button variant="primary" type="submit" {...offWhen(host.editReason ?? c.error ?? null)}>{phrase("Apply")}</Button>
      </>}>
      <RadioCards label="Method" value={method} onValueChange={setMethod} options={[
        { value: "offset_at_pose", label: "Offset at a matching pose", description: "Both arms at rest: offset = follower − gain × leader" },
        { value: "two_point", label: "Two matching poses", description: "Solves gain and offset per joint; a gain near −1 means mirrored" },
        { value: "ranges", label: "Map the ranges", description: "The leader's limits onto the follower's" },
      ]} />
      {method !== "ranges" && (
        <div className="dt-teleop-poses" aria-hidden="true">
          <span />
          <span className="ui-caption">{doc.tabs[p.leader]?.name ?? "Leader"}</span>
          <span className="ui-caption">{doc.tabs[p.follower]?.name ?? "Follower"}</span>
        </div>
      )}
      {method !== "ranges" && poseRow(method === "two_point" ? "Pose A" : "Matching pose", a, setA)}
      {method === "two_point" && poseRow("Pose B", b, setB)}
      <fieldset className="dt-teleop-joints">
        <legend className="ui-caption">{phrase("Joints")}</legend>
        {mapped.map((id) => (
          <Checkbox key={id} checked={joints.includes(id)} label={LJ.find((j) => j.id === id)?.name ?? id} onCheckedChange={(on) => setJoints((js) => (on ? [...js, id] : js.filter((x) => x !== id)))} />
        ))}
      </fieldset>
      <table className="dt-teleop-preview" aria-label={phrase("What changes")}>
        <thead><tr><th scope="col">{phrase("Joint")}</th><th scope="col">{phrase("Gain")}</th><th scope="col">{phrase("Offset")}</th></tr></thead>
        <tbody>
          {p.mapping.filter((m) => joints.includes(m.leader_joint)).map((m) => {
            const n = c.mapping?.find((x) => x.leader_joint === m.leader_joint);
            const j = LJ.find((x) => x.id === m.leader_joint);
            const skipped = c.skipped.includes(j?.name ?? "");
            return (
              <tr key={m.leader_joint} data-joint={j?.name} data-gain={n ? effectiveGain(n) : undefined} data-offset={n?.offset}>
                <td>{j?.name}</td>
                <td>{fmtG(m)}{n && !skipped ? ` to ${fmtG(n)}` : ""}</td>
                <td>{Math.round(m.offset * 100) / 100}{n && !skipped ? ` to ${Math.round(n.offset * 100) / 100}` : skipped ? " (did not move)" : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {c.error && <p className="dt-teleop-status" role="alert"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{c.error}</p>}
    </Dialog>
  );
}
