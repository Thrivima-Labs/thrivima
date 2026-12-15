/**
 * Joint trajectories: a timeline of keyframes (joint values, from named poses
 * or captured), interpolated in joint space under a speed limit, sampled for
 * playback, collision checks and export. The exports are what LeRobot and ROS
 * replay: a CSV of joint positions per frame, and JSON in the shape of a ROS
 * `trajectory_msgs/JointTrajectory` (radians and metres, with velocities).
 *
 * Each segment eases in and out (cubic, zero velocity at the keyframes), and
 * lasts long enough that no joint's peak speed exceeds the limit: a cubic
 * ease peaks at 1.5 times its mean speed, so a segment takes 1.5·|Δq|/v for
 * its slowest joint. Timing comes from a speed limit rather than fixed step
 * times, because a speed limit is what a real servo has.
 */

export interface Keyframe {
  id: string;
  /** Joint (mate id) → value, deg or mm. */
  values: Record<string, number>;
  /** The named pose it came from, for its label. */
  pose?: string;
  /** Seconds to stay here before moving on. */
  hold?: number;
  /** Time (s) the keyframe is reached, on a trajectory with `timing: "sampled"` (a recorded motion study). */
  at?: number;
}

export interface Trajectory {
  id: string;
  name: string;
  keyframes: Keyframe[];
  /** Rotation speed limit, deg/s. */
  speed: number;
  /** Slide speed limit, mm/s. */
  linear_speed?: number;
  order?: string;
  /**
   * "sampled": the keyframes carry their own times (`at`) and are joined by straight lines in joint space, as a
   * recorded motion study is; the speed limit does not apply. Absent: laid out under the speed limit.
   */
  timing?: "sampled";
  /** Where a recorded trajectory came from (the motion study's id and name). */
  source?: { motion: string; name: string };
}

export interface TrajJoint {
  id: string;
  name: string;
  rotation: boolean;
  /** Added to every exported value: what the robot's own encoder reads at this joint's zero. */
  calibration?: number;
}

export interface Segment {
  from: Record<string, number>;
  to: Record<string, number>;
  /** Start and end of the motion (s); a hold before it ends at `t0`. */
  t0: number;
  t1: number;
  /** The keyframe the segment starts from. */
  index: number;
  /** Straight line in joint space (constant speed) instead of the eased cubic: recorded samples. */
  linear?: boolean;
}

export interface Timeline {
  segments: Segment[];
  duration: number;
  /** Keyframe times (s), where each keyframe is reached. */
  times: number[];
  joints: string[];
}

export const DEFAULT_SPEED = 60;
export const DEFAULT_LINEAR_SPEED = 50;
/** The shortest move, so a tiny step still reads as motion. */
const MIN_SEGMENT = 0.25;
/** A cubic ease peaks at 1.5× its mean speed. */
const PEAK = 1.5;

/** The keyframes laid out in time. Joints a keyframe does not name keep the value they had. */
export function timeline(traj: Pick<Trajectory, "keyframes" | "speed" | "linear_speed" | "timing">, joints: readonly TrajJoint[], start: Record<string, number> = {}): Timeline {
  const ids = joints.map((j) => j.id);
  const rot = new Map(joints.map((j) => [j.id, j.rotation]));
  if (traj.timing === "sampled") return sampledTimeline(traj.keyframes, ids, rot, start);
  const vr = traj.speed > 0 ? traj.speed : DEFAULT_SPEED;
  const vl = (traj.linear_speed ?? 0) > 0 ? traj.linear_speed! : DEFAULT_LINEAR_SPEED;
  let cur: Record<string, number> = Object.fromEntries(ids.map((id) => [id, start[id] ?? 0]));
  const segments: Segment[] = [];
  const times: number[] = [];
  let t = 0;
  traj.keyframes.forEach((k, index) => {
    const to = { ...cur, ...Object.fromEntries(Object.entries(k.values).filter(([id]) => rot.has(id))) };
    if (index === 0) {
      cur = to;
      times.push(0);
      t += Math.max(0, k.hold ?? 0);
      return;
    }
    const need = Math.max(0, ...ids.map((id) => (PEAK * Math.abs(to[id] - cur[id])) / (rot.get(id) ? vr : vl)));
    const d = need > 1e-9 ? Math.max(MIN_SEGMENT, need) : 0;
    segments.push({ from: cur, to, t0: t, t1: t + d, index: index - 1 });
    t += d;
    times.push(t);
    t += Math.max(0, k.hold ?? 0);
    cur = to;
  });
  // The first keyframe's values are where the robot starts.
  if (!segments.length && traj.keyframes.length) segments.push({ from: cur, to: cur, t0: 0, t1: 0, index: 0 });
  return { segments, duration: t, times, joints: ids };
}

/** Keyframes at their own times, joined by straight lines: a recorded run plays back exactly as it was sampled. */
function sampledTimeline(keyframes: readonly Keyframe[], ids: string[], rot: Map<string, boolean>, start: Record<string, number>): Timeline {
  let cur: Record<string, number> = Object.fromEntries(ids.map((id) => [id, start[id] ?? 0]));
  const segments: Segment[] = [];
  const times: number[] = [];
  let last = 0;
  keyframes.forEach((k, index) => {
    const to = { ...cur, ...Object.fromEntries(Object.entries(k.values).filter(([id]) => rot.has(id))) };
    const t = Math.max(last, k.at ?? last);
    if (index > 0) segments.push({ from: cur, to, t0: last, t1: t, index: index - 1, linear: true });
    times.push(t);
    last = t;
    cur = to;
  });
  if (!segments.length && keyframes.length) segments.push({ from: cur, to: cur, t0: 0, t1: 0, index: 0, linear: true });
  return { segments, duration: last, times, joints: ids };
}

const ease = (k: number) => k * k * (3 - 2 * k);
const easeRate = (k: number) => 6 * k * (1 - k);

/** Joint values at time `t` (clamped to the timeline). */
export function sampleAt(tl: Timeline, t: number): Record<string, number> {
  const s = segmentAt(tl, t);
  if (!s) return {};
  if (t <= s.t0 || s.t1 <= s.t0) return t >= s.t1 ? { ...s.to } : { ...s.from };
  if (t >= s.t1) return { ...s.to };
  const e = s.linear ? (t - s.t0) / (s.t1 - s.t0) : ease((t - s.t0) / (s.t1 - s.t0));
  return Object.fromEntries(tl.joints.map((id) => [id, s.from[id] + (s.to[id] - s.from[id]) * e]));
}

/** Joint speeds at time `t` (deg/s or mm/s). */
export function velocityAt(tl: Timeline, t: number): Record<string, number> {
  const s = segmentAt(tl, t);
  if (!s || t <= s.t0 || t >= s.t1 || s.t1 <= s.t0) return Object.fromEntries(tl.joints.map((id) => [id, 0]));
  const r = (s.linear ? 1 : easeRate((t - s.t0) / (s.t1 - s.t0))) / (s.t1 - s.t0);
  return Object.fromEntries(tl.joints.map((id) => [id, (s.to[id] - s.from[id]) * r]));
}

function segmentAt(tl: Timeline, t: number): Segment | undefined {
  if (!tl.segments.length) return undefined;
  for (const s of tl.segments) if (t < s.t1) return s;
  return tl.segments[tl.segments.length - 1];
}

/** The highest speed any joint reaches (deg/s for rotations), sampled finely: tests check it stays under the limit. */
export function peakSpeed(tl: Timeline, joints: readonly TrajJoint[]): { rotation: number; linear: number } {
  const rot = new Map(joints.map((j) => [j.id, j.rotation]));
  let r = 0, l = 0;
  for (const s of tl.segments) {
    if (s.t1 <= s.t0) continue;
    const mid = (s.t0 + s.t1) / 2;
    for (const [id, v] of Object.entries(velocityAt(tl, mid))) {
      if (rot.get(id)) r = Math.max(r, Math.abs(v));
      else l = Math.max(l, Math.abs(v));
    }
  }
  return { rotation: r, linear: l };
}

/** Times at which to sample the motion so that no joint moves more than `step` (deg or mm) between samples, plus every keyframe. */
export function sampleTimes(tl: Timeline, step = 5, cap = 60): number[] {
  const out = new Set<number>([0]);
  for (const s of tl.segments) {
    if (s.t1 <= s.t0) continue;
    const span = Math.max(0, ...tl.joints.map((id) => Math.abs(s.to[id] - s.from[id])));
    const n = Math.max(1, Math.ceil(span / step));
    for (let k = 0; k <= n; k++) out.add(s.t0 + ((s.t1 - s.t0) * k) / n);
  }
  let times = [...out].sort((a, b) => a - b);
  if (times.length > cap) {
    // Too many for a check: spread `cap` samples evenly in time, always keeping the keyframes.
    const keep = new Set([...tl.times]);
    const n = Math.max(2, cap - keep.size);
    times = [...new Set([...keep, ...Array.from({ length: n }, (_, k) => (tl.duration * k) / (n - 1))])].sort((a, b) => a - b);
  }
  return times;
}

// ---------------------------------------------------------------- export

export interface TrajectoryFrame { t: number; values: Record<string, number>; velocities: Record<string, number> }

/** The timeline sampled at `fps` (LeRobot records at 30). */
export function frames(tl: Timeline, fps = 30): TrajectoryFrame[] {
  const n = Math.max(1, Math.round(tl.duration * fps));
  const out: TrajectoryFrame[] = [];
  for (let k = 0; k <= n; k++) {
    const t = Math.min(tl.duration, k / fps);
    out.push({ t, values: sampleAt(tl, t), velocities: velocityAt(tl, t) });
  }
  return out;
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
/** A CSV header cell: quoted when it holds a comma or quote. */
const cell = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/**
 * CSV: `time_s` then one column per joint in the robot's units (degrees for
 * rotations, mm for slides), calibration offsets added, one row per frame.
 */
export function trajectoryCsv(tl: Timeline, joints: readonly TrajJoint[], fps = 30): string {
  const rows = [["time_s", ...joints.map((j) => `${j.name}${j.rotation ? "_deg" : "_mm"}`)].map(cell).join(",")];
  for (const f of frames(tl, fps)) rows.push([r6(f.t), ...joints.map((j) => r6((f.values[j.id] ?? 0) + (j.calibration ?? 0)))].join(","));
  return `${rows.join("\n")}\n`;
}

/**
 * JSON: a ROS `trajectory_msgs/JointTrajectory` (positions in radians and
 * metres, velocities, `time_from_start` as sec/nanosec), with the frame
 * rate, the units and the source keyframes alongside.
 */
export function trajectoryJson(name: string, tl: Timeline, joints: readonly TrajJoint[], fps = 30): string {
  const si = (j: TrajJoint, v: number) => (j.rotation ? (v * Math.PI) / 180 : v / 1000);
  const points = frames(tl, fps).map((f) => {
    let sec = Math.floor(f.t);
    let nanosec = Math.round((f.t - sec) * 1e9);
    if (nanosec >= 1e9) {
      sec += Math.floor(nanosec / 1e9);
      nanosec = nanosec % 1e9;
    }
    return {
      positions: joints.map((j) => r6(si(j, (f.values[j.id] ?? 0) + (j.calibration ?? 0)))),
      velocities: joints.map((j) => r6(si(j, f.velocities[j.id] ?? 0))),
      time_from_start: { sec, nanosec },
    };
  });
  return JSON.stringify({
    name,
    generator: "Thrivima",
    fps,
    units: { positions: "rad (revolute), m (prismatic)", velocities: "rad/s, m/s" },
    joint_names: joints.map((j) => j.name),
    keyframe_times: tl.times.map(r6),
    points,
  }, null, 1);
}
