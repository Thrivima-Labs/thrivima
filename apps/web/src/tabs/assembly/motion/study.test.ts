/**
 * Motion studies (study.ts): the trapezoidal profile and the schedule, the sampler against an analytic two-link arm,
 * the torque formula against the textbook two-link dynamics, a slider and a gear, and the collision timeline.
 */
import { describe, expect, it } from "vitest";
import type { M16 } from "../model";
import { frames, sampleAt, timeline } from "../trajectory";
import {
  checkCollisions, collisionTimeline, recordTrajectory, csvColumns, generalizedForces, jacobianColumn, motionPairs, motorAt, runStudy, sampleTimes, schedule, studyCsv, studyJson, studyKey,
  summaryOf, trapezoid, validateStudy, type BodyMass, type Motor, type MotionStudy, type SolveLike, type StudyJoint, type V3,
} from "./study";

// ---------------------------------------------------------------- an analytic arm

const G = 9.81;
/** Rotation by `deg` about −Y (so a positive angle lifts +X towards +Z), then a translation. */
function rotNegY(deg: number, at: V3 = [0, 0, 0]): M16 {
  const a = (deg * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return [c, 0, -s, at[0], 0, 1, 0, at[1], s, 0, c, at[2], 0, 0, 0, 1];
}
function mul(a: M16, b: M16): M16 {
  const o = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
  return o;
}
const L1 = 200, L2 = 150; // mm
/** A rod along +X of length L (mm), `kg` kilograms: centre at L/2, I = mL²/12 about the centre (perpendicular axes). */
const rod = (L: number, kg: number): BodyMass => {
  const l = L / 1000, I = (kg * l * l) / 12;
  return { mass: kg, com: [l / 2, 0, 0], inertia: [1e-9, 0, 0, 0, I, 0, 0, 0, I] };
};
const JOINTS: StudyJoint[] = [
  { id: "j1", name: "Shoulder", rotation: true, min: -180, max: 180 },
  { id: "j2", name: "Elbow", rotation: true, min: -150, max: 150 },
];
/** The arm's transforms at joint values (deg); the base never moves. */
function armAt(q1: number, q2: number): Record<string, M16> {
  const t1 = rotNegY(q1);
  return { base: rotNegY(0), link1: t1, link2: mul(t1, rotNegY(q2, [L1, 0, 0])), post: rotNegY(0) };
}
/** A stand-in for gc-assembly's `animate_mates` on the arm: the drives set the joints, undriven ones keep the last pose. */
function armDriver(start: Record<string, number>, opts: { limit?: Record<string, [number, number]>; gear?: { a: string; b: string; ratio: number } } = {}) {
  const now = { ...start };
  const calls = { n: 0 };
  const drive = (drives: { mate: string; value: number }[], _from: Record<string, M16>, relations: boolean): SolveLike => {
    calls.n++;
    for (const d of drives) {
      const lim = opts.limit?.[d.mate];
      now[d.mate] = lim ? Math.min(lim[1], Math.max(lim[0], d.value)) : d.value;
    }
    if (opts.gear && relations && !drives.some((d) => d.mate === opts.gear!.b)) now[opts.gear.b] = start[opts.gear.b] + opts.gear.ratio * (now[opts.gear.a] - start[opts.gear.a]);
    // The solver reports rotations wrapped to (−180, 180].
    const wrap = (d: number) => d - 360 * Math.round(d / 360);
    return { status: "solved", transforms: armAt(now.j1, now.j2), mates: Object.keys(now).map((id) => ({ id, values: [{ dof: "rz", value: wrap(now[id]) }] })) };
  };
  return { drive, calls };
}
const motor = (over: Partial<Motor> & Pick<Motor, "id" | "mate">): Motor => ({ name: over.id.toUpperCase(), speed: 90, accel: 360, start: 0, duration: 1, direction: 1, ...over });
const study = (motors: Motor[], over: Partial<MotionStudy> = {}): MotionStudy => ({ id: "s1", name: "Lift", motors, ...over });
const masses = { base: null, link1: rod(L1, 0.5), link2: rod(L2, 0.3) };

// ---------------------------------------------------------------- profiles and schedule

describe("trapezoidal profile", () => {
  it("ramps, cruises and stops in its duration, with the travel the area says", () => {
    const p = trapezoid(90, 360, 1);
    expect(p.ramp).toBeCloseTo(0.25, 12);
    expect(p.peak).toBe(90);
    expect(p.travel).toBeCloseTo(90 * 0.75, 12);
    const [m] = schedule([motor({ id: "m1", mate: "j1", start: 0.5 })]);
    expect(motorAt(m, 0.5)).toEqual({ pos: 0, vel: 0, acc: 0 });
    expect(motorAt(m, 0.6).acc).toBe(360);
    expect(motorAt(m, 1).vel).toBe(90);
    expect(motorAt(m, 1).acc).toBe(0);
    expect(motorAt(m, 1.4).acc).toBe(-360);
    expect(motorAt(m, 1.5).pos).toBeCloseTo(67.5, 12);
    expect(motorAt(m, 9).pos).toBeCloseTo(67.5, 12);
    // Position is the integral of speed: a fine numeric integral matches.
    let x = 0;
    for (let t = 0.5; t < 1.5; t += 1e-4) x += motorAt(m, t + 5e-5).vel * 1e-4;
    expect(x).toBeCloseTo(67.5, 3);
  });
  it("becomes a triangle when the duration is too short to reach the speed", () => {
    const p = trapezoid(180, 100, 1);
    expect(p.ramp).toBe(0.5);
    expect(p.peak).toBe(50);
    expect(p.travel).toBeCloseTo(25, 12);
  });
  it("runs backwards with direction -1", () => {
    const [m] = schedule([motor({ id: "m1", mate: "j1", direction: -1 })]);
    expect(motorAt(m, 1).pos).toBeCloseTo(-67.5, 12);
    expect(motorAt(m, 0.1).acc).toBe(-360);
  });
  it("chains motors with after, plus a delay, and refuses a loop", () => {
    const t = schedule([motor({ id: "a", mate: "j1", start: 0.2 }), motor({ id: "b", mate: "j2", after: "a", start: 0.3, duration: 0.5 })]);
    expect(t[1].t0).toBeCloseTo(1.5, 12);
    expect(t[1].t1).toBeCloseTo(2, 12);
    expect(() => schedule([motor({ id: "a", mate: "j1", after: "b" }), motor({ id: "b", mate: "j2", after: "a" })])).toThrow(/loop/);
  });
});

describe("sample times", () => {
  it("samples at the fixed rate, ending exactly at the cycle time", () => {
    const t = sampleTimes(schedule([motor({ id: "a", mate: "j1", duration: 1.25 })]), 60);
    const grid = t.filter((x) => !x.extra);
    expect(grid.length).toBe(76);
    expect(grid[1].t).toBeCloseTo(1 / 60, 12);
    expect(grid.at(-1)!.t).toBe(1.25);
  });
  it("adds the middle of a ramp shorter than two steps, flagged", () => {
    const t = sampleTimes(schedule([motor({ id: "a", mate: "j1", speed: 90, accel: 9000, duration: 1 })]), 60);
    const extra = t.filter((x) => x.extra).map((x) => x.t);
    expect(extra).toHaveLength(2);
    expect(extra[0]).toBeCloseTo(0.005, 12);
    expect(extra[1]).toBeCloseTo(0.995, 12);
  });
});

describe("validation", () => {
  it("names each problem", () => {
    const errs = validateStudy(study([motor({ id: "a", mate: "nope", speed: 0, accel: -1, duration: 0, start: -1 })]), JOINTS);
    expect(errs.join("\n")).toMatch(/not a revolute or slider/);
    expect(errs.join("\n")).toMatch(/speed must be more than 0/);
    expect(errs.join("\n")).toMatch(/acceleration/);
    expect(errs.join("\n")).toMatch(/duration/);
    expect(errs.join("\n")).toMatch(/start must be 0 s or later/);
  });
  it("lets two motors take turns on a joint but not overlap", () => {
    expect(validateStudy(study([motor({ id: "a", mate: "j1" }), motor({ id: "b", mate: "j1", after: "a", direction: -1 })]), JOINTS)).toEqual([]);
    expect(validateStudy(study([motor({ id: "a", mate: "j1" }), motor({ id: "b", mate: "j1", start: 0.5 })]), JOINTS)[0]).toMatch(/at the same time/);
  });
  it("refuses motors on two joints a relation ties, unless relations are off", () => {
    const rel = [{ mate_a: "j1", mate_b: "j2" }];
    const s = study([motor({ id: "a", mate: "j1" }), motor({ id: "b", mate: "j2" })]);
    expect(validateStudy(s, JOINTS, rel)[0]).toMatch(/tied by a relation/);
    expect(validateStudy({ ...s, propagate: false }, JOINTS, rel)).toEqual([]);
  });
});

// ---------------------------------------------------------------- the sampler

describe("sampler", () => {
  it("runs two timed motors on the arm: cycle time, end pose, peak speed and when", () => {
    const start = { j1: 0, j2: 0 };
    const { drive } = armDriver(start);
    const s = study([
      motor({ id: "sh", mate: "j1", speed: 90, accel: 360, duration: 1 }),
      motor({ id: "el", mate: "j2", speed: 120, accel: 600, start: 0.25, duration: 0.75, after: "sh" }),
    ]);
    const r = runStudy({ study: s, joints: JOINTS, relations: [], start, startTransforms: armAt(0, 0), mass: masses, drive });
    expect(r.cycle_time).toBeCloseTo(2, 12);
    expect(r.samples).toBe(121);
    const last = r.sampled.at(-1)!;
    expect(last.values.j1).toBeCloseTo(67.5, 9);
    expect(last.values.j2).toBeCloseTo(120 * (0.75 - 0.2), 9);
    const sh = r.motors.find((m) => m.id === "sh")!;
    expect(sh.peak_speed).toBeCloseTo(90, 6);
    expect(sh.peak_speed_at).toBeGreaterThanOrEqual(0.25);
    expect(sh.peak_speed_at).toBeLessThanOrEqual(0.75);
    const el = r.motors.find((m) => m.id === "el")!;
    expect(el.start).toBe(1.25);
    expect(el.peak_speed).toBeCloseTo(120, 6);
    expect(r.warnings).toEqual([]);
    // The elbow holds still while the shoulder moves.
    expect(r.sampled.find((x) => Math.abs(x.t - 0.5) < 1e-9)!.values.j2).toBe(0);
  });
  it("keeps counting past 180° (unwrapped) for a motor that turns on", () => {
    const { drive } = armDriver({ j1: 170, j2: 0 });
    const r = runStudy({ study: study([motor({ id: "a", mate: "j1", speed: 180, accel: 720, duration: 2.25 })]), joints: JOINTS.map((j) => ({ ...j, min: null, max: null })), relations: [], start: { j1: 170, j2: 0 }, startTransforms: armAt(170, 0), mass: {}, drive, torque: false });
    expect(r.sampled.at(-1)!.values.j1).toBeCloseTo(170 + 180 * 2, 6);
    expect(Math.max(...r.sampled.map((x) => Math.abs(x.velocities.j1)))).toBeLessThan(181);
  });
  it("reports a motor held back by a limit", () => {
    const { drive } = armDriver({ j1: 0, j2: 0 }, { limit: { j1: [-10, 30] } });
    const r = runStudy({ study: study([motor({ id: "a", mate: "j1" })]), joints: JOINTS, relations: [], start: { j1: 0, j2: 0 }, startTransforms: armAt(0, 0), mass: {}, drive, torque: false });
    expect(r.motors[0].held_back?.error).toBeCloseTo(37.5, 6);
    expect(r.warnings.join(" ")).toMatch(/held back/);
  });
  it("lets a geared joint follow its motor, or holds it with relations off", () => {
    const gear = { a: "j1", b: "j2", ratio: -0.5 };
    const on = runStudy({ study: study([motor({ id: "a", mate: "j1" })]), joints: JOINTS, relations: [{ mate_a: "j1", mate_b: "j2" }], start: { j1: 0, j2: 0 }, startTransforms: armAt(0, 0), mass: {}, drive: armDriver({ j1: 0, j2: 0 }, { gear }).drive, torque: false });
    expect(on.sampled.at(-1)!.values.j2).toBeCloseTo(-33.75, 9);
    expect(on.joints.find((j) => j.id === "j2")).toMatchObject({ driven: false });
    expect(on.joints.find((j) => j.id === "j2")!.peak_speed).toBeCloseTo(45, 6);
    const off = runStudy({ study: study([motor({ id: "a", mate: "j1" })], { propagate: false }), joints: JOINTS, relations: [{ mate_a: "j1", mate_b: "j2" }], start: { j1: 0, j2: 0 }, startTransforms: armAt(0, 0), mass: {}, drive: armDriver({ j1: 0, j2: 0 }, { gear }).drive, torque: false });
    expect(off.sampled.at(-1)!.values.j2).toBe(0);
  });
});

// ---------------------------------------------------------------- torque

describe("torque formula", () => {
  const bodies = Object.entries(masses).filter((e): e is [string, BodyMass] => !!e[1]);
  /** Jacobian columns of the arm at (q1, q2) by the same finite step the study takes. */
  const columns = (q1: number, q2: number) => {
    const d = 0.05, span = (2 * d * Math.PI) / 180;
    return [jacobianColumn(bodies, armAt(q1 - d, q2), armAt(q1 + d, q2), span), jacobianColumn(bodies, armAt(q1, q2 - d), armAt(q1, q2 + d), span)];
  };
  it("matches the textbook two-link mass matrix and gravity torques", () => {
    const q1 = 30, q2 = 45;
    const f = generalizedForces(bodies, columns(q1, q2), [0, 0], [0, 0, -G], armAt(q1, q2));
    const [m1, m2] = [0.5, 0.3], [l1, l2] = [L1 / 1000, L2 / 1000], [r1, r2] = [l1 / 2, l2 / 2];
    const [I1, I2] = [(m1 * l1 * l1) / 12, (m2 * l2 * l2) / 12];
    const c2 = Math.cos((q2 * Math.PI) / 180);
    const M11 = I1 + m1 * r1 * r1 + I2 + m2 * (l1 * l1 + r2 * r2 + 2 * l1 * r2 * c2);
    const M12 = I2 + m2 * (r2 * r2 + l1 * r2 * c2);
    const M22 = I2 + m2 * r2 * r2;
    expect(f.inertia[0][0]).toBeCloseTo(M11, 6);
    expect(f.inertia[0][1]).toBeCloseTo(M12, 6);
    expect(f.inertia[1][0]).toBeCloseTo(M12, 6);
    expect(f.inertia[1][1]).toBeCloseTo(M22, 6);
    const a1 = (q1 * Math.PI) / 180, a12 = ((q1 + q2) * Math.PI) / 180;
    expect(f.gravity[0]).toBeCloseTo(G * (m1 * r1 * Math.cos(a1) + m2 * (l1 * Math.cos(a1) + r2 * Math.cos(a12))), 5);
    expect(f.gravity[1]).toBeCloseTo(G * m2 * r2 * Math.cos(a12), 5);
  });
  it("adds M·q̈ to gravity: τ = (I_cm + m·r²)·α + m·g·r for one rod", () => {
    const one: [string, BodyMass][] = [["link1", rod(L1, 0.5)]];
    const here = armAt(0, 0);
    const col = jacobianColumn(one, armAt(-0.05, 0), armAt(0.05, 0), (0.1 * Math.PI) / 180);
    const alpha = 10; // rad/s²
    const f = generalizedForces(one, [col], [alpha], [0, 0, -G], here);
    const l = L1 / 1000, I = (0.5 * l * l) / 12 + 0.5 * (l / 2) ** 2;
    expect(f.total[0]).toBeCloseTo(I * alpha + 0.5 * G * (l / 2), 6);
  });
  it("gives F = m·(a + g) for a vertical slider", () => {
    const body: [string, BodyMass][] = [["lift", { mass: 2, com: [0, 0, 0], inertia: [0.01, 0, 0, 0, 0.01, 0, 0, 0, 0.01] }]];
    const at = (z: number): Record<string, M16> => ({ lift: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z, 0, 0, 0, 1] });
    const col = jacobianColumn(body, at(100), at(100.05), 0.05 / 1000);
    const f = generalizedForces(body, [col], [3], [0, 0, -G], at(100));
    expect(f.total[0]).toBeCloseTo(2 * (3 + G), 9);
  });
  it("reflects a geared body's inertia by the ratio squared", () => {
    // A disc on a shaft geared 3:1 below the motor, spinning about Z (no gravity torque).
    const disc: [string, BodyMass][] = [["disc", { mass: 1, com: [0, 0, 0], inertia: [0, 0, 0, 0, 0, 0, 0, 0, 0.002] }]];
    const rz = (deg: number): M16 => {
      const a = (deg * Math.PI) / 180;
      return [Math.cos(a), -Math.sin(a), 0, 0, Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    };
    const col = jacobianColumn(disc, { disc: rz(0) }, { disc: rz(3 * 0.05) }, (0.05 * Math.PI) / 180);
    const f = generalizedForces(disc, [col], [5], [0, 0, -G], { disc: rz(0) });
    expect(f.total[0]).toBeCloseTo(9 * 0.002 * 5, 6);
  });
  it("in a run: holding torque from gravity, the ramp adds inertia, and a motor over its rating is flagged", () => {
    const start = { j1: 0, j2: 0 };
    const { drive } = armDriver(start);
    const s = study([
      motor({ id: "sh", mate: "j1", speed: 90, accel: 360, duration: 1, rated: 0.5 }),
      motor({ id: "el", mate: "j2", speed: 120, accel: 600, duration: 0.75, after: "sh", rated: 2 }),
    ]);
    const r = runStudy({ study: s, joints: JOINTS, relations: [], start, startTransforms: armAt(0, 0), mass: masses, drive });
    const sh = r.motors.find((m) => m.id === "sh")!, el = r.motors.find((m) => m.id === "el")!;
    // Held level at t = 0: τ1 = g·(m1·r1 + m2·(l1 + r2)), τ2 = g·m2·r2 (no acceleration at t = 0 exactly).
    const t0 = r.sampled[0];
    expect(t0.gravity.sh).toBeCloseTo(G * (0.5 * 0.1 + 0.3 * (0.2 + 0.075)), 5);
    expect(t0.gravity.el).toBeCloseTo(G * 0.3 * 0.075, 5);
    // The shoulder's peak is at the start of its ramp (arm level, full acceleration up).
    expect(sh.peak_torque).toBeGreaterThan(t0.gravity.sh);
    expect(sh.peak_torque_at).toBeLessThan(0.25);
    expect(sh.over_rated).toBe(true);
    expect(el.over_rated).toBe(false);
    expect(Math.abs(el.peak_torque)).toBeLessThan(2);
  });
  it("computes non-zero gravity holding torque even when a motor command is clamped past a joint limit", () => {
    const start = { j1: 0, j2: 0 };
    const { drive } = armDriver(start, { limit: { j1: [-10, 30] } });
    // Motor commands 67.5° while limit clamps j1 at 30°; Jacobian must perturb around solved 30° (not 67.5°).
    const s = study([motor({ id: "sh", mate: "j1", speed: 90, accel: 360, duration: 1 })]);
    const r = runStudy({ study: s, joints: JOINTS, relations: [], start, startTransforms: armAt(0, 0), mass: masses, drive });
    const last = r.sampled.at(-1)!;
    expect(last.values.j1).toBeCloseTo(30, 6);
    const a1 = (30 * Math.PI) / 180;
    const expectedGravity = G * (0.5 * 0.1 * Math.cos(a1) + 0.3 * (0.2 + 0.075) * Math.cos(a1));
    expect(last.gravity.sh).toBeCloseTo(expectedGravity, 3);
    expect(Math.abs(last.torque.sh)).toBeGreaterThan(0.5);
  });
  it("invalidates studyKey when groups or path_drives change", () => {
    const s = study([motor({ id: "sh", mate: "j1" })]);
    const base = { instances: { a: { id: "a", transform: armAt(0, 0).link1 } }, mates: {}, relations: {}, connectors: {} };
    const k0 = studyKey(base, s);
    const kGroup = studyKey({ ...base, groups: { g1: { id: "g1", instances: ["a", "b"] } } }, s);
    const kPath = studyKey({ ...base, path_drives: { p1: { id: "p1", kind: "belt" } } }, s);
    expect(kGroup).not.toBe(k0);
    expect(kPath).not.toBe(k0);
    expect(kGroup).not.toBe(kPath);
  });
});

// ---------------------------------------------------------------- collisions

describe("collision timeline", () => {
  const c = (a: string, b: string, d: number) => ({ a, b, penetration_depth: d, volume_estimate: d * 10 });
  it("merges contiguous samples per pair, splits a clash that clears, and keeps the deepest moment", () => {
    const ev = collisionTimeline([
      { t: 0, clashes: [] },
      { t: 0.1, clashes: [c("b", "a", 0.5)] },
      { t: 0.2, clashes: [c("a", "b", 1.5), c("x", "y", 0.2)] },
      { t: 0.3, clashes: [c("a", "b", 0.7)] },
      { t: 0.4, clashes: [] },
      { t: 0.5, clashes: [c("a", "b", 0.3)] },
    ]);
    expect(ev).toEqual([
      { a: "a", b: "b", from: 0.1, to: 0.3, depth: 1.5, at: 0.2, volume: 15 },
      { a: "x", b: "y", from: 0.2, to: 0.2, depth: 0.2, at: 0.2, volume: 2 },
      { a: "a", b: "b", from: 0.5, to: 0.5, depth: 0.3, at: 0.5, volume: 3 },
    ]);
  });
  it("checks only moving, unmated, ungrouped pairs whose boxes touch", async () => {
    const start = { j1: 0, j2: 0 };
    const { drive } = armDriver(start);
    const r = runStudy({ study: study([motor({ id: "el", mate: "j2", speed: 180, accel: 1800, duration: 1 })]), joints: JOINTS, relations: [], start, startTransforms: armAt(0, 0), mass: {}, drive, torque: false });
    const pairs = motionPairs({
      instances: [{ id: "base" }, { id: "link1" }, { id: "link2" }, { id: "post" }],
      mated: [["base", "link1"], ["link1", "link2"]], groups: [], ignored: new Set(), sampled: r.sampled,
    });
    // base–link1 is mated; post never moves against base or link1 (both still): only link2's pairs move.
    expect(pairs).toEqual([["base", "link2"], ["link2", "post"]]);
    const boxes = new Map([["link2", { min: [0, -5, -5] as V3, max: [L2, 5, 5] as V3 }], ["post", { min: [140, -5, 40] as V3, max: [160, 5, 400] as V3 }], ["base", { min: [-20, -20, -40] as V3, max: [20, 20, -30] as V3 }]]);
    const seen: number[] = [];
    // A fake checker: link2 hits the post when its tip is above z = 40.
    const res = await checkCollisions(r, {
      pairs, boxes,
      async check(tr, ps) {
        seen.push(ps.length);
        const tip = tr.link2[8] * L2 + tr.link2[11];
        return ps.some(([a, b]) => a === "link2" && b === "post") && tip > 40 ? [{ a: "link2", b: "post", penetration_depth: tip - 40, volume_estimate: 1 }] : [];
      },
    });
    expect(res.samples).toBe(61);
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({ a: "link2", b: "post", to: 1 });
    expect(res.events[0].from).toBeGreaterThan(0.2);
    // The boxes first meet once the link swings back over the post (elbow ≈ 105°); the tip is past its highest
    // there, so the first contact is the deepest.
    const first = r.sampled.find((x) => x.t === res.events[0].from)!;
    expect(first.values.j2).toBeGreaterThan(100);
    expect(first.values.j2).toBeLessThan(112);
    expect(res.events[0].at).toBe(res.events[0].from);
    // Boxes cull: the base is far below, so it never reaches the checker.
    expect(Math.max(...seen)).toBe(1);
  });
});

// ---------------------------------------------------------------- exports

describe("exports", () => {
  it("writes the CSV columns and one row per fixed-rate sample, and the study JSON", () => {
    const start = { j1: 0, j2: 0 };
    const { drive } = armDriver(start);
    const s = study([motor({ id: "sh", mate: "j1", speed: 90, accel: 9000, duration: 0.5, rated: 1 })]);
    const r = runStudy({ study: s, joints: JOINTS, relations: [], start, startTransforms: armAt(0, 0), mass: masses, drive });
    const csv = studyCsv(r, JOINTS).trim().split("\n");
    expect(csv[0].split(",")).toEqual(["time_s", "Shoulder_deg", "Shoulder_deg_s", "Elbow_deg", "Elbow_deg_s", "SH_accel_deg_s2", "SH_torque_Nm"]);
    expect(csvColumns(JOINTS, r.motors)).toHaveLength(7);
    expect(csv).toHaveLength(1 + 31);
    const json = JSON.parse(studyJson(s, JOINTS, summaryOf(r)));
    expect(json.motors[0]).toMatchObject({ joint: "Shoulder", unit: "deg", rated: 1, rated_unit: "N·m" });
    expect(json.results.cycle_time).toBe(0.5);
    expect(json.results.motors[0].over_rated).toBe(true);
  });
});

describe("recording", () => {
  it("saves the run as a sampled trajectory that plays back within the tolerance, with far fewer keyframes", () => {
    const start = { j1: 0, j2: 0 };
    const { drive } = armDriver(start);
    const s = study([motor({ id: "sh", mate: "j1" }), motor({ id: "el", mate: "j2", after: "sh", direction: -1 })]);
    const r = runStudy({ study: s, joints: JOINTS, relations: [], start, startTransforms: armAt(0, 0), mass: {}, drive, torque: false });
    const traj = recordTrajectory(r, { id: "t1", name: "Lift (recorded)", tolerance: 0.05 });
    expect(traj.timing).toBe("sampled");
    expect(traj.source).toEqual({ motion: "s1", name: "Lift" });
    expect(traj.keyframes.length).toBeLessThan(r.samples / 2);
    const tl = timeline(traj, JOINTS, traj.keyframes[0].values);
    expect(tl.duration).toBeCloseTo(2, 9);
    for (const x of r.sampled) {
      const v = sampleAt(tl, x.t);
      expect(Math.abs(v.j1 - x.values.j1)).toBeLessThanOrEqual(0.05 + 1e-5);
      expect(Math.abs(v.j2 - x.values.j2)).toBeLessThanOrEqual(0.05 + 1e-5);
    }
    // The trajectory exports at 30 frames a second like any other.
    expect(frames(tl, 30)).toHaveLength(61);
  });
});
