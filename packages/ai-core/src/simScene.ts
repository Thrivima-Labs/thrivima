/**
 * What a "Try it" scene needs worked out from the model itself: which way it faces, which joint to turn to show the
 * mechanism, how free its joints should be, and scenery of the right size. Pure, so the one tool call that builds a
 * scene can leave all of it out.
 */
import type { SimCompileOutput, SimJointMapEntry, SimProp, SimRunOutput, SimSceneTheme } from "./sim";

export interface ModelExtent {
  min: [number, number, number];
  max: [number, number, number];
}

const TURNED_BY_HAND = /wheel|axle|crank|handle|knob|key/i;

/** World axis of a joint at the assembly's pose. */
function jointAxis(compiled: Pick<SimCompileOutput, "bodyMap">, j: SimJointMapEntry): [number, number, number] | null {
  const f = compiled.bodyMap.find((b) => b.bodyName === j.childBody)?.initialFrame;
  return f ? [f[2], f[6], f[10]] : null;
}

/** The joint a person would turn: a wheel, axle or crank by name, else the one that carries the most others. */
export function guessSpinJoint(jointMap: readonly SimJointMapEntry[]): SimJointMapEntry | null {
  const carried = (j: SimJointMapEntry) => jointMap.filter((o) => o.mimic?.leaderJoint === j.jointName).length;
  const turning = jointMap.filter((j) => j.kind === "continuous" || j.kind === "revolute");
  const score = (j: SimJointMapEntry) =>
    carried(j) * 4 + (TURNED_BY_HAND.test(j.mateName) ? 3 : 0) + (j.kind === "continuous" ? 2 : 0) + (j.mimic ? 0 : 1);
  return turning.reduce<SimJointMapEntry | null>((best, j) => (!best || score(j) > score(best) ? j : best), null);
}

/** A model rolls square to its axles; without a level axle it faces along its longer side. */
export function guessForward(compiled: Pick<SimCompileOutput, "bodyMap" | "jointMap">, extent: ModelExtent): [number, number] {
  const wheels = compiled.jointMap.filter((j) => j.kind === "continuous");
  const named = wheels.filter((j) => /wheel|axle/i.test(j.mateName));
  for (const j of named.length ? named : wheels) {
    const a = jointAxis(compiled, j);
    if (a && Math.abs(a[2]) < 0.3) return Math.abs(a[1]) >= Math.abs(a[0]) ? [1, 0] : [0, 1];
  }
  return extent.max[0] - extent.min[0] >= extent.max[1] - extent.min[1] ? [1, 0] : [0, 1];
}

/**
 * Damping and rotor inertia for joints that turn freely, from the model's mass and length. The standard 0.2 N·m·s/rad
 * suits a servo on a robot arm; on a 200 g toy it would hold the wheels still.
 */
export function freeJoint(massKg: number, extent: ModelExtent): { joint_damping: number; joint_armature: number } {
  const length = Math.max(...[0, 1, 2].map((i) => extent.max[i] - extent.min[i])) / 1000;
  const scale = Math.max(1e-6, massKg * length * length);
  return { joint_damping: Math.min(0.2, 0.015 * scale), joint_armature: Math.min(0.01, 0.002 * scale) };
}

type Piece = Omit<SimProp, "id">;

/** Scenery for a theme, sized to the model and clear of the path straight ahead of it. Forward is +X here; the caller turns it. */
function pieces(theme: SimSceneTheme, s: number): Piece[] {
  const block = 0.32 * s;
  const cube = (name: string, x: number, y: number, z: number, color: string, turn = 0, size = block): Piece => ({
    name, shape: "box", size: [size, size, size], pos: [x, y, size / 2 + z], dynamic: true, color,
    ...(turn ? { rot_deg: [0, 0, turn] as [number, number, number] } : {}),
  });
  switch (theme) {
    case "playroom":
      return [
        cube("Block 1", 1.5 * s, 1.15 * s, 0, "#e8694a", 12),
        cube("Block 2", 1.95 * s, 1.2 * s, 0, "#4f9bd9", -8),
        cube("Block 3", 1.7 * s, 1.18 * s, block, "#f2b63c", 20),
        { name: "Ball", shape: "sphere", size: [0.45 * s, 0.45 * s, 0.45 * s], pos: [2.4 * s, 0.05 * s, 0.225 * s], dynamic: true, color: "#5fb878" },
        { name: "Ramp", shape: "ramp", size: [1.6 * s, 1.1 * s, 0.22 * s], pos: [-0.5 * s, 1.7 * s, 0], dynamic: false, color: "#8b6fd1" },
      ];
    case "workbench":
      return [
        cube("Crate 1", 1.7 * s, -1.2 * s, 0, "#b98a57", 10, 0.5 * s),
        cube("Crate 2", 2.3 * s, 1.2 * s, 0, "#b98a57", -15, 0.5 * s),
        { name: "Roller", shape: "cylinder", size: [0.3 * s, 0.3 * s, 0.5 * s], pos: [2.4 * s, 0, 0.25 * s], dynamic: true, color: "#8d99a6" },
      ];
    case "outdoor":
      return [
        { name: "Slope", shape: "ramp", size: [2 * s, 1.6 * s, 0.35 * s], pos: [2.6 * s, 0, 0], dynamic: false, color: "#8a9a5b" },
        { name: "Rock 1", shape: "sphere", size: [0.5 * s, 0.5 * s, 0.5 * s], pos: [1.4 * s, 1.4 * s, 0.1 * s], dynamic: false, color: "#8c8579" },
        { name: "Rock 2", shape: "sphere", size: [0.7 * s, 0.7 * s, 0.7 * s], pos: [2 * s, -1.6 * s, 0.1 * s], dynamic: false, color: "#7d776d" },
      ];
    case "space":
      return [
        { name: "Boulder 1", shape: "sphere", size: [0.6 * s, 0.6 * s, 0.6 * s], pos: [1.8 * s, 1.3 * s, 0.05 * s], dynamic: false, color: "#9a7b68" },
        { name: "Boulder 2", shape: "sphere", size: [0.4 * s, 0.4 * s, 0.4 * s], pos: [2.4 * s, -1 * s, 0.05 * s], dynamic: false, color: "#86695a" },
        { name: "Crater rim", shape: "ramp", size: [1.6 * s, 1.6 * s, 0.25 * s], pos: [3 * s, 0.2 * s, 0], dynamic: false, color: "#93735f" },
      ];
    default:
      return [];
  }
}

/** The theme's scenery around a model of this extent, heading `forward`. */
export function sceneryFor(theme: SimSceneTheme, extent: ModelExtent, forward: readonly [number, number], massKg: number): Piece[] {
  const across = Math.hypot(extent.max[0] - extent.min[0], extent.max[1] - extent.min[1]);
  const s = Math.max(20, across);
  const centre = [(extent.min[0] + extent.max[0]) / 2, (extent.min[1] + extent.max[1]) / 2];
  const heading = (Math.atan2(forward[1], forward[0]) * 180) / Math.PI;
  const round = (v: number) => Math.round(v * 10) / 10;
  return pieces(theme, s).map((p) => {
    const [x, y, z] = p.pos;
    const turn = heading + (p.rot_deg?.[2] ?? 0);
    return {
      ...p,
      size: p.size.map(round) as Piece["size"],
      pos: [round(centre[0] + x * forward[0] - y * forward[1]), round(centre[1] + x * forward[1] + y * forward[0]), round(z)],
      ...(turn ? { rot_deg: [0, 0, round(turn)] as [number, number, number] } : {}),
      // Light next to the model, so it knocks them about rather than stopping dead.
      ...(p.dynamic ? { mass_kg: Math.max(0.002, Math.round(massKg * 0.12 * 1e4) / 1e4) } : {}),
    };
  });
}

/** How far and which way the model went in a run, and what moved on it. */
export function pushReport(
  out: Pick<SimRunOutput, "frames" | "joint_peaks" | "stability">,
  compiled: Pick<SimCompileOutput, "bodyMap" | "jointMap">,
  forward: readonly [number, number],
): { rolled_mm: number; tipped_over: boolean; moving_joints: { joint: string; travel: number }[]; still_joints: string[] } {
  const root = compiled.bodyMap.find((b) => !b.isProp)?.bodyName ?? "";
  const first = out.frames?.[0]?.bodies[root];
  const last = out.frames?.at(-1)?.bodies[root];
  const rolled = first && last ? ((last[0] - first[0]) * forward[0] + (last[1] - first[1]) * forward[1]) * 1000 : 0;
  const travels = (out.joint_peaks ?? []).map((p) => ({ joint: p.joint, travel: Math.round((p.max_pos - p.min_pos) * 10) / 10 }));
  return {
    rolled_mm: Math.round(rolled),
    tipped_over: Boolean(out.stability?.tipped_over) || (out.stability?.max_base_tilt_deg ?? 0) > 35,
    moving_joints: travels.filter((t) => t.travel >= 1),
    still_joints: travels.filter((t) => t.travel < 1).map((t) => t.joint),
  };
}
