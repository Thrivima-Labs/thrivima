import { describe, expect, it } from "vitest";
import { frames, peakSpeed, sampleAt, sampleTimes, timeline, trajectoryCsv, trajectoryJson, type Keyframe, type TrajJoint } from "./trajectory";

const joints: TrajJoint[] = [
  { id: "a", name: "shoulder_pan", rotation: true },
  { id: "b", name: "elbow_flex", rotation: true, calibration: 2 },
  { id: "s", name: "lift", rotation: false },
];
const traj = {
  speed: 60,
  linear_speed: 20,
  keyframes: <Keyframe[]>[
    { id: "k1", values: { a: 0, b: 0, s: 0 } },
    { id: "k2", values: { a: 90, b: -30, s: 10 }, hold: 0.5 },
    { id: "k3", values: { a: 30 } },
  ],
};

describe("trajectory timeline", () => {
  it("times each segment by its slowest joint under the speed limit", () => {
    const tl = timeline(traj, joints);
    // 90° at 60°/s with a cubic ease (peak 1.5× the mean): 2.25 s; then a 0.5 s hold; then 60° back: 1.5 s.
    expect(tl.segments[0].t1).toBeCloseTo(2.25, 9);
    expect(tl.segments[1].t0).toBeCloseTo(2.75, 9);
    expect(tl.duration).toBeCloseTo(4.25, 9);
    expect(tl.times).toEqual([0, 2.25, 4.25]);
    const peak = peakSpeed(tl, joints);
    expect(peak.rotation).toBeLessThanOrEqual(60 + 1e-9);
    expect(peak.rotation).toBeGreaterThan(59);
    expect(peak.linear).toBeLessThanOrEqual(20 + 1e-9);
  });

  it("interpolates in joint space and holds the joints a keyframe leaves out", () => {
    const tl = timeline(traj, joints);
    expect(sampleAt(tl, 0)).toEqual({ a: 0, b: 0, s: 0 });
    const mid = sampleAt(tl, 1.125);
    expect(mid.a).toBeCloseTo(45, 9);
    expect(mid.b).toBeCloseTo(-15, 9);
    expect(sampleAt(tl, 2.5)).toEqual({ a: 90, b: -30, s: 10 });
    expect(sampleAt(tl, 99)).toEqual({ a: 30, b: -30, s: 10 });
  });

  it("samples finely enough for a collision check, with every keyframe", () => {
    const tl = timeline(traj, joints);
    const t = sampleTimes(tl, 5);
    for (const k of tl.times) expect(t.some((x) => Math.abs(x - k) < 1e-9)).toBe(true);
    for (let i = 1; i < t.length; i++) {
      const a = sampleAt(tl, t[i - 1]), b = sampleAt(tl, t[i]);
      expect(Math.max(...joints.map((j) => Math.abs(a[j.id] - b[j.id])))).toBeLessThanOrEqual(5 * 1.5 + 1e-6);
    }
    expect(sampleTimes(tl, 0.1, 30).length).toBeLessThanOrEqual(33);
  });

  it("exports CSV in degrees with calibration and ROS-style JSON in radians", () => {
    const tl = timeline(traj, joints);
    const csv = trajectoryCsv(tl, joints, 10).trim().split("\n");
    expect(csv[0]).toBe("time_s,shoulder_pan_deg,elbow_flex_deg,lift_mm");
    expect(csv).toHaveLength(frames(tl, 10).length + 1);
    expect(csv[1]).toBe("0,0,2,0");
    expect(csv[csv.length - 1]).toBe("4.25,30,-28,10");
    const j = JSON.parse(trajectoryJson("demo", tl, joints, 10));
    expect(j.joint_names).toEqual(["shoulder_pan", "elbow_flex", "lift"]);
    const last = j.points[j.points.length - 1];
    expect(last.positions[0]).toBeCloseTo(Math.PI / 6, 6);
    expect(last.positions[2]).toBeCloseTo(0.01, 9);
    expect(last.time_from_start).toEqual({ sec: 4, nanosec: 250000000 });
  });

  it("normalizes ROS time_from_start so nanosec is strictly less than 1e9", () => {
    // 0.9999999999 s rounds nanosec to 1_000_000_000 unless carried into sec.
    const tl = {
      duration: 0.9999999999,
      times: [0, 0.9999999999],
      joints: ["a"],
      segments: [{ t0: 0, t1: 0.9999999999, from: { a: 0 }, to: { a: 10 }, index: 0, linear: true }],
    };
    const j = JSON.parse(trajectoryJson("edge", tl, [joints[0]], 1));
    const last = j.points[j.points.length - 1];
    expect(last.time_from_start).toEqual({ sec: 1, nanosec: 0 });
    for (const pt of j.points) {
      expect(pt.time_from_start.nanosec).toBeGreaterThanOrEqual(0);
      expect(pt.time_from_start.nanosec).toBeLessThan(1_000_000_000);
    }
  });
});
