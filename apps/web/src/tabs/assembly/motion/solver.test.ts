/**
 * The motion study through the real mate solver (gc-assembly `animate_mates`, wasm `assembly_drive`): a two-joint arm
 * with two timed motors, and a belt that makes a second pulley follow its motor.
 */
import { initSync } from "@graphicad/wasm";
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import type { M16 } from "../model";
import { runStudy, type BodyMass, type MotionStudy, type SolveLike, type StudyJoint } from "./study";

const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const T = (x: number, y = 0, z = 0): M16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const conn = (id: string, instance: string, origin: number[]) => ({ id, instance, origin, x_axis: [1, 0, 0], z_axis: [0, 1, 0] });
const revolute = (id: string, name: string, a: string, b: string) => ({ id, name, kind: "revolute", a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [] });

/** Base (fixed), a 200 mm upper arm on J1 at the origin, a 150 mm forearm on J2 at its end; both axes along Y. */
const ARM = {
  instances: [
    { id: "base", name: "Base", transform: T(0), fixed: true },
    { id: "upper", name: "Upper arm", transform: T(0) },
    { id: "fore", name: "Forearm", transform: T(200) },
  ],
  connectors: [conn("c0", "base", [0, 0, 0]), conn("c1", "upper", [0, 0, 0]), conn("c2", "upper", [200, 0, 0]), conn("c3", "fore", [0, 0, 0])],
  mates: [revolute("j1", "Shoulder", "c0", "c1"), revolute("j2", "Elbow", "c2", "c3")],
  relations: [] as unknown[],
};
const JOINTS: StudyJoint[] = [{ id: "j1", name: "Shoulder", rotation: true }, { id: "j2", name: "Elbow", rotation: true }];

function host(asm: typeof ARM) {
  const drive = (drives: { mate: string; value: number }[], from: Record<string, M16>, relations: boolean): SolveLike => {
    const input = { ...asm, instances: asm.instances.map((i) => ({ ...i, transform: from[i.id] ?? i.transform })), relations: relations ? asm.relations : [] };
    const r = JSON.parse(gc.assembly_drive(JSON.stringify(input), JSON.stringify(drives)));
    if (r.error) throw new Error(r.error);
    return r;
  };
  const r0 = JSON.parse(gc.assembly_solve(JSON.stringify(asm))) as SolveLike;
  const start = Object.fromEntries(asm.mates.map((m) => [m.id, r0.mates.find((x) => x.id === m.id)?.values?.[0]?.value ?? 0]));
  return { drive, start, transforms: r0.transforms };
}
const rod = (L: number, kg: number): BodyMass => ({ mass: kg, com: [L / 2000, 0, 0], inertia: [1e-9, 0, 0, 0, (kg * (L / 1000) ** 2) / 12, 0, 0, 0, (kg * (L / 1000) ** 2) / 12] });

describe("motion study on the mate solver", () => {
  it("drives a two-joint arm with two timed motors to where the profiles say", () => {
    const h = host(ARM);
    const study: MotionStudy = {
      id: "s", name: "Reach", rate: 60,
      motors: [
        { id: "m1", name: "Shoulder motor", mate: "j1", speed: 90, accel: 360, start: 0, duration: 1, direction: 1, rated: 0.3 },
        { id: "m2", name: "Elbow motor", mate: "j2", speed: 120, accel: 600, start: 0.5, duration: 0.75, direction: -1, rated: 5 },
      ],
    };
    const r = runStudy({ study, joints: JOINTS, relations: [], start: h.start, startTransforms: h.transforms, mass: { upper: rod(200, 0.5), fore: rod(150, 0.3) }, drive: h.drive });
    expect(r.warnings).toEqual([]);
    expect(r.cycle_time).toBeCloseTo(1.25, 12);
    const last = r.sampled.at(-1)!;
    expect(last.values.j1 - h.start.j1).toBeCloseTo(67.5, 4);
    expect(last.values.j2 - h.start.j2).toBeCloseTo(-120 * (0.75 - 0.2), 4);
    // The forearm's origin sits on a 200 mm circle about J1's axis, swung by 67.5° in the XZ plane.
    const f = last.transforms.fore;
    expect(Math.hypot(f[3], f[11])).toBeCloseTo(200, 4);
    expect(Math.abs((Math.atan2(Math.abs(f[11]), f[3]) * 180) / Math.PI)).toBeCloseTo(67.5, 3);
    // Held level at t = 0, gravity −Z: |τ1| = g·(m1·r1 + m2·(l1 + r2)).
    expect(Math.abs(r.sampled[0].gravity.m1)).toBeCloseTo(9.81 * (0.5 * 0.1 + 0.3 * (0.2 + 0.075)), 4);
    const [m1, m2] = r.motors;
    expect(m1.over_rated).toBe(true);
    expect(m2.over_rated).toBe(false);
    expect(m1.peak_speed).toBeCloseTo(90, 3);
  });

  it("makes a belted pulley follow its motor (relations follow), or holds it (relations off)", () => {
    const asm = {
      instances: [{ id: "frame", name: "Frame", transform: T(0), fixed: true }, { id: "p1", name: "Driver", transform: T(0) }, { id: "p2", name: "Driven", transform: T(100) }],
      connectors: [conn("f1", "frame", [0, 0, 0]), conn("f2", "frame", [100, 0, 0]), conn("a1", "p1", [0, 0, 0]), conn("a2", "p2", [0, 0, 0])],
      mates: [revolute("r1", "Driver", "f1", "a1"), revolute("r2", "Driven", "f2", "a2")],
      relations: [{ id: "belt", name: "Belt", kind: { type: "belt", ratio: 0.5 }, mate_a: "r1", mate_b: "r2" }] as unknown[],
    };
    const h = host(asm);
    const joints: StudyJoint[] = [{ id: "r1", name: "Driver", rotation: true }, { id: "r2", name: "Driven", rotation: true }];
    const study: MotionStudy = { id: "s", name: "Belt", motors: [{ id: "m", name: "M", mate: "r1", speed: 180, accel: 720, start: 0, duration: 1, direction: 1 }] };
    const rel = [{ mate_a: "r1", mate_b: "r2" }];
    const on = runStudy({ study, joints, relations: rel, start: h.start, startTransforms: h.transforms, mass: {}, drive: h.drive, torque: false });
    const travel = 180 * 0.75;
    expect(on.sampled.at(-1)!.values.r1 - h.start.r1).toBeCloseTo(travel, 4);
    expect(Math.abs(on.sampled.at(-1)!.values.r2 - h.start.r2)).toBeCloseTo(travel * 0.5, 3);
    expect(on.joints.find((j) => j.id === "r2")!.peak_speed).toBeCloseTo(90, 2);
    const off = runStudy({ study: { ...study, propagate: false }, joints, relations: rel, start: h.start, startTransforms: h.transforms, mass: {}, drive: h.drive, torque: false });
    expect(off.sampled.at(-1)!.values.r2 - h.start.r2).toBeCloseTo(0, 6);
  });
});
