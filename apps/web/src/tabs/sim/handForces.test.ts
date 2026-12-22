import loadMujoco, { type MainModule, type MjData, type MjModel } from "@mujoco/mujoco";
import { compileAssemblyToMjcf, freeJoint, guessForward, guessSpinJoint, normalizeSimConfig, type SimConfig } from "@graphicad/ai-core";
import { beforeAll, describe, expect, it } from "vitest";
import { applyHandForces, grabAt, spinFor, type HandForces } from "./handForces";
import { pushToy } from "./play/testToy";

const EXTENT = { min: [-80, -43, 0] as [number, number, number], max: [80, 52, 72] as [number, number, number] };
const IDLE: HandForces = { push: null, spin: null, grab: null };
let mj: MainModule;
beforeAll(async () => {
  mj = await loadMujoco();
});

function open(over: Partial<SimConfig> = {}) {
  const { assembly, meshes } = pushToy();
  const c = compileAssemblyToMjcf(assembly, meshes, normalizeSimConfig({
    floating_base: true, passive: true, self_collision: false, unmated_mode: "fixed", ...freeJoint(0.45, EXTENT), ...over,
  }));
  for (const d of ["/hand", "/hand/meshes"]) if (!mj.FS.analyzePath(d, false).exists) mj.FS.mkdir(d);
  for (const [n, b] of Object.entries(c.workerMeshFiles)) mj.FS.writeFile(`/hand/meshes/${n}`, b);
  mj.FS.writeFile("/hand/s.xml", c.runnableXml);
  const model = mj.MjModel.mj_loadXML("/hand/s.xml") as MjModel;
  const data = new mj.MjData(model) as MjData;
  mj.mj_resetDataKeyframe(model, data, 0);
  mj.mj_forward(model, data);
  const name = (o: "mjOBJ_BODY" | "mjOBJ_JOINT", i: number) => mj.mj_id2name(model, (mj.mjtObj[o] as { value: number }).value ?? mj.mjtObj[o], i) as string;
  const body = (n: string) => Array.from({ length: model.nbody }, (_, i) => i).find((i) => name("mjOBJ_BODY", i) === n)!;
  const joints = Array.from({ length: model.njnt }, (_, i) => ({ name: name("mjOBJ_JOINT", i), dofAdr: (model.jnt_dofadr as Int32Array)[i], qposAdr: (model.jnt_qposadr as Int32Array)[i] }));
  const q = (mate: string) => (data.qpos as Float64Array)[joints.find((j) => j.name === c.jointMap.find((m) => m.mateId === mate)!.jointName)!.qposAdr];
  const run = (seconds: number, hand: HandForces | (() => HandForces), each?: () => void) => {
    for (let i = 0; i < seconds / model.opt.timestep; i++) {
      applyHandForces(model, data, typeof hand === "function" ? hand() : hand);
      mj.mj_step(model, data);
      each?.();
    }
  };
  const x = () => (data.xpos as Float64Array)[body("chassis") * 3];
  return { c, model, data, body, joints, q, run, x };
}

describe("a hand on a push toy (real MuJoCo)", () => {
  it("needs no motors, keeps the linkage, and follows a gear train to its head", () => {
    const { c, model } = open();
    expect(model.nu).toBe(0);
    expect(c.runnableXml).toContain("<connect ");
    expect(c.warnings.join()).not.toContain("dropped");
    const pinion = c.jointMap.find((j) => j.mateId === "m_pinion")!;
    expect(pinion.mimic?.leaderJoint).toBe(c.jointMap.find((j) => j.mateId === "m_front")!.jointName);
    expect(pinion.mimic?.multiplier).toBeCloseTo(1);
    expect(guessForward(c, EXTENT)).toEqual([1, 0]);
    expect(guessSpinJoint(c.jointMap)?.mateId).toBe("m_front");
  });

  it("a push rolls it forward, turns the gears and flaps the wing; then it coasts to rest", () => {
    const t = open();
    t.run(0.3, IDLE);
    const x0 = t.x();
    let low = Infinity, high = -Infinity;
    t.run(1.5, { ...IDLE, push: { bodyIndex: t.body("chassis"), forward: [1, 0, 0], speed: 0.6 } }, () => {
      low = Math.min(low, t.q("m_wing"));
      high = Math.max(high, t.q("m_wing"));
    });
    const pushed = t.x() - x0;
    expect(pushed).toBeGreaterThan(0.5);
    expect(pushed).toBeLessThan(1);
    // Rolling, not sliding: the axle turned by the distance over its radius.
    expect(Math.abs(t.q("m_front"))).toBeGreaterThan((pushed / 0.025) * 0.8);
    expect(t.q("m_gear")).toBeCloseTo(-t.q("m_front") * 0.5, 0);
    // The crank is 8 mm and the wing arm 25 mm, so it swings by some 35 to 45 degrees.
    expect(high - low).toBeGreaterThan(0.5);
    expect(high - low).toBeLessThan(1);
    t.run(6, IDLE);
    const rest = t.x();
    t.run(0.5, IDLE);
    expect(t.x() - rest).toBeLessThan(0.05);
  });

  it("turns the gears on a stand, from any joint of the train", () => {
    const t = open({ floating_base: false, floor: false });
    const spin = spinFor(t.c.jointMap, t.joints, "m_gear", 2)!;
    expect(spin.dofAdr).toBe(t.joints.find((j) => j.name === t.c.jointMap.find((m) => m.mateId === "m_front")!.jointName)!.dofAdr);
    t.run(2, { ...IDLE, spin });
    expect(t.q("m_gear")).toBeGreaterThan(3);
    expect(t.q("m_gear")).toBeLessThan(4.5);
    expect(t.x()).toBeCloseTo(0, 6);
    expect(spinFor(t.c.jointMap, t.joints, "no_such", 1)).toBeNull();
  });

  it("dragging a wheel's rim round turns it, and stays stable", () => {
    const t = open({ floating_base: false, floor: false });
    const b = t.body("front_axle");
    const at = (a: number): [number, number, number] => [0.055 + 0.025 * Math.cos(a), 0.043, 0.025 + 0.025 * Math.sin(a)];
    const state = grabAt(t.data, b, at(0));
    let a = 0;
    t.run(2, () => ({ ...IDLE, grab: { state, target: at((a += 0.002 * 1.5)) } }));
    expect(Math.abs(t.q("m_front"))).toBeGreaterThan(2.5);
    expect(Math.abs(t.q("m_front"))).toBeLessThan(3.5);
    expect(Math.max(...(t.data.qvel as Float64Array).map(Math.abs))).toBeLessThan(20);
  });
});
