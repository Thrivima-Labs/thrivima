import { describe, expect, it } from "vitest";
import { apply, buildChain, defaultTool, forward, linkMotion, pathTo, reachEnvelope, solveIk, type ChainInput } from "./kinematics";
import { buildUrdf, type UrdfInput } from "./urdf";
import { fkDeviation, mjcfBodyPoses, randomPoses } from "./robotCheck";
import type { M16, Vec3 } from "./model";

// A three-joint arm standing on the origin: pan about z, then lift and elbow about y at 100 and 200 mm up.
const arm = (over: Partial<Record<"pan" | "lift" | "elbow", { value?: number; min?: number; max?: number }>> = {}): ChainInput => ({
  root: "base",
  links: ["base", "l1", "l2", "l3"],
  joints: [
    { id: "pan", name: "pan", kind: "revolute", a: "base", b: "l1", frame: { origin: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] }, value: 0, min: -90, max: 90, ...over.pan },
    { id: "lift", name: "lift", kind: "revolute", a: "l1", b: "l2", frame: { origin: [0, 0, 100], x: [1, 0, 0], z: [0, 1, 0] }, value: 0, min: -90, max: 90, ...over.lift },
    { id: "elbow", name: "elbow", kind: "revolute", a: "l2", b: "l3", frame: { origin: [0, 0, 200], x: [1, 0, 0], z: [0, 1, 0] }, value: 0, min: -120, max: 120, ...over.elbow },
  ],
});
const near = (a: readonly number[], b: readonly number[], eps = 1e-6) => a.every((v, k) => Math.abs(v - b[k]) <= eps);
const tool: Vec3 = [100, 0, 200];

describe("kinematic chain", () => {
  it("places links at the committed pose and moves them by joint values", () => {
    const c = buildChain(arm());
    expect(c.joints.map((j) => j.id)).toEqual(["pan", "lift", "elbow"]);
    const m = linkMotion(c, {});
    for (const l of ["base", "l1", "l2", "l3"]) expect(near(m[l], [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])).toBe(true);
    const f = forward(c, { pan: 90 });
    const p = apply(f.l3, apply(invOf(c.frame0.l3), tool));
    expect(near(p, [0, 100, 200], 1e-9)).toBe(true);
  });

  it("keeps a joint's meaning when connector A is on the child side", () => {
    const flipped = arm();
    flipped.joints = [{ ...flipped.joints[0], a: "l1", b: "base" }, ...flipped.joints.slice(1)];
    const a = forward(buildChain(arm()), { pan: -30 }).l3;
    const b = forward(buildChain(flipped), { pan: 30 }).l3;
    expect(near(a, b, 1e-9)).toBe(true);
  });

  it("starts from a pose that is not the mates' zero", () => {
    // The same arm, its elbow committed at 40°: the elbow frame turned, the tool where that puts it.
    const c = buildChain(arm({ elbow: { value: 40 } }));
    const back = forward(c, { elbow: 0 });
    const ref = forward(buildChain(arm()), {});
    expect(near(back.l3, ref.l3, 1e-9)).toBe(true);
  });

  it("finds the path to a link and the tool link", () => {
    const c = buildChain(arm());
    expect(pathTo(c, "l3").map((j) => j.id)).toEqual(["pan", "lift", "elbow"]);
    expect(defaultTool(c)).toBe("l3");
    const g = arm();
    g.links = [...g.links, "jaw"];
    g.joints = [...g.joints, { id: "grip", name: "gripper", kind: "revolute", a: "l3", b: "jaw", frame: { origin: [80, 0, 200], x: [1, 0, 0], z: [0, 0, 1] }, value: 0, min: 0, max: 40 }];
    expect(defaultTool(buildChain(g))).toBe("l3");
  });

  it("leaves out a joint that closes a loop", () => {
    const g = arm();
    g.joints = [...g.joints, { id: "loop", name: "loop", kind: "revolute", a: "base", b: "l3", frame: { origin: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] }, value: 0 }];
    const c = buildChain(g);
    expect(c.joints.map((j) => j.id)).not.toContain("loop");
    expect(c.warnings.join(" ")).toMatch(/loop/);
  });
});

describe("inverse kinematics", () => {
  const c = buildChain(arm());
  const local = apply(invOf(c.frame0.l3), tool);

  it("reaches a target inside the workspace", () => {
    const target: Vec3 = [60, 50, 230];
    const r = solveIk(c, {}, "l3", local, target);
    expect(r.error).toBeLessThan(0.01);
    const p = apply(forward(c, r.q).l3, local);
    expect(Math.hypot(p[0] - target[0], p[1] - target[1], p[2] - target[2])).toBeLessThan(0.01);
    for (const j of c.joints) expect(Math.abs(r.q[j.id])).toBeLessThanOrEqual((j.max ?? 180) + 1e-9);
  });

  it("stays within the limits and gets as close as it can when the target is out of reach", () => {
    const r = solveIk(c, {}, "l3", local, [0, 0, 1000]);
    expect(r.error).toBeGreaterThan(500);
    const far = solveIk(buildChain(arm({ pan: { min: -10, max: 10 } })), {}, "l3", local, [0, 100, 200]);
    expect(Math.abs(far.q.pan)).toBeLessThanOrEqual(10 + 1e-9);
    expect(far.atLimit).toContain("pan");
  });

  it("moves only the joints it may", () => {
    const r = solveIk(c, {}, "l3", local, [80, 30, 220], { movable: new Set(["pan", "lift"]) });
    expect(r.q.elbow).toBe(0);
  });
});

describe("reach envelope", () => {
  it("samples the tool's workspace within the joints' ranges", () => {
    const c = buildChain(arm());
    const local = apply(invOf(c.frame0.l3), tool);
    const r = reachEnvelope(c, {}, "l3", local, { samples: 800 });
    expect(r.points.length).toBe(2400);
    expect(r.joints).toEqual(["pan", "lift", "elbow"]);
    // The tool is 100 mm from the elbow and the elbow 100 mm from the shoulder at 100 mm up: never further than 200 mm from it.
    for (let i = 0; i < r.points.length; i += 3) expect(Math.hypot(r.points[i], r.points[i + 1], r.points[i + 2] - 100)).toBeLessThanOrEqual(200 + 1e-6);
    expect(r.maxReach).toBeGreaterThan(150);
    const again = reachEnvelope(c, {}, "l3", local, { samples: 800 });
    expect(Array.from(again.points.slice(0, 30))).toEqual(Array.from(r.points.slice(0, 30)));
  });
});

describe("export round trip", () => {
  // One 10 mm box per link, around a point on it, so masses and meshes exist.
  const box = (c: Vec3) => {
    const P: number[] = [];
    for (const [x, y, z] of [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]]) P.push(c[0] + (x - 0.5) * 10, c[1] + (y - 0.5) * 10, c[2] + (z - 0.5) * 10);
    const I = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
    return { positions: new Float32Array(P), indices: new Uint32Array(I) };
  };
  const at: Record<string, Vec3> = { base: [0, 0, -10], l1: [0, 0, 50], l2: [0, 0, 150], l3: [60, 0, 200] };
  // The arm committed away from its zero, so the check covers frames that are not the mates' own.
  const input = arm({ pan: { value: 20 }, lift: { value: -15 }, elbow: { value: 35 } });
  const chain = buildChain(input);

  it("moves like the chain in URDF and MJCF alike, at random poses", () => {
    const urdfIn: UrdfInput = {
      robotName: "arm", root: "base",
      links: input.links.map((l) => ({ id: l, name: l, parts: [{ name: l, ...box(at[l]), transform: chain.frame0[l], density: 1.24 }] })),
      joints: input.joints.map((j) => ({ id: j.id, name: j.name, kind: "revolute", parent: j.a, child: j.b, frame: j.frame, limits: { min: j.min ?? undefined, max: j.max ?? undefined }, value: j.value })),
      formats: { urdf: true, mjcf: true }, collision: "hull", visual: "high",
    };
    const out = buildUrdf(urdfIn);
    expect(out.mjcf).toBeTruthy();
    expect(out.files.map((f) => f.path)).toEqual(expect.arrayContaining(["robot.urdf", "robot.xml", "meshes/base.stl", "meshes/l3_hull0.stl"]));
    const si = (q: Record<string, number>) => Object.fromEntries(Object.entries(q).map(([k, v]) => [k, (v * Math.PI) / 180]));
    const q0 = Object.fromEntries(input.joints.map((j) => [j.id, j.value]));
    const pts = (l: string): Vec3[] => [at[l], [at[l][0] + 5, at[l][1], at[l][2]], [at[l][0], at[l][1] + 5, at[l][2] + 5]].map((p) => apply(chain.frame0[l], p));
    const samples = randomPoses(input.joints.map((j) => ({ id: j.id, min: j.min ?? null, max: j.max ?? null, rotation: true })), 5);
    for (const q of samples) {
      const m = linkMotion(chain, q);
      const probes = input.links.map((l) => ({ link: l, points0: pts(l), points: pts(l).map((p) => apply(m[l], p)) }));
      expect(fkDeviation("urdf", out.urdf, si(q0), si(q), probes)).toBeLessThan(1e-4);
      expect(fkDeviation("mjcf", out.mjcf!, si(q0), si(q), probes)).toBeLessThan(1e-4);
    }
    // And a wrong file is caught: a joint driven the wrong way is centimetres out.
    const wrong = out.mjcf!.replace('axis="0 0 1"', 'axis="0 0 -1"');
    const q = samples[0];
    const m = linkMotion(chain, q);
    const probes = input.links.map((l) => ({ link: l, points0: pts(l), points: pts(l).map((p) => apply(m[l], p)) }));
    expect(fkDeviation("mjcf", wrong, si(q0), si(q), probes)).toBeGreaterThan(1);
  });

  it("writes MJCF bodies at the URDF link frames", () => {
    const out = buildUrdf({
      robotName: "arm", root: "base",
      links: input.links.map((l) => ({ id: l, name: l, parts: [{ name: l, ...box(at[l]), transform: chain.frame0[l], density: 1.24 }] })),
      joints: input.joints.map((j) => ({ id: j.id, name: j.name, kind: "revolute", parent: j.a, child: j.b, frame: j.frame, limits: { min: j.min ?? undefined, max: j.max ?? undefined }, value: j.value })),
      formats: { urdf: false, mjcf: true },
    });
    const poses = mjcfBodyPoses(out.mjcf!, { pan: (20 * Math.PI) / 180, lift: (-15 * Math.PI) / 180, elbow: (35 * Math.PI) / 180 });
    for (const l of input.links) expect(near(poses[l].map((v, k) => (k % 4 === 3 && k < 12 ? v * 1000 : v)), chain.frame0[l], 1e-6)).toBe(true);
    expect(out.mjcf).toMatch(/<joint name="elbow" type="hinge" axis="0 0 1" range="-2.0943951[0-9]* 2.0943951/);
    expect(out.files.map((f) => f.path)).not.toContain("robot.urdf");
  });
});

function invOf(m: M16): M16 {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
}
