import { describe, expect, it } from "vitest";
import type { Document, Op } from "../../types";
import { withPlanned } from "../plan";
import { drivetrainTools } from "./tools";

function host() {
  let doc: Document = { id: "d", name: "Robot", tabs: { asm: { id: "asm", name: "Assembly 1", order: "W", kind: { type: "assembly", collections: {} } } } };
  let n = 0;
  const applied: string[] = [];
  const tools = drivetrainTools({
    doc: () => doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V"),
    async apply(op: Op, label) {
      doc = withPlanned(doc, [op]);
      applied.push(label);
      return { ok: true };
    },
  });
  const run = async (name: string, args: Record<string, unknown>) => {
    const t = tools.find((x) => x.name === name)!;
    return (await t.run(args)) as Record<string, any>;
  };
  return { run, applied, doc: () => doc };
}

describe("drivetrain agent tools", () => {
  it("create_mobile_base, then drive forward, strafe and spin with odometry", async () => {
    const h = host();
    const made = await h.run("create_mobile_base", { assembly: "Assembly 1", kind: "mecanum", wheel_diameter_mm: 100, wheelbase_mm: 400, track_width_mm: 450, motor: "pg36", ratio: 19.2 });
    expect(made.ok, made.error).toBe(true);
    expect(made.geometry.wheelbase_mm).toBe(400);
    expect(made.geometry.track_width_mm).toBe(450);
    expect(made.built.top_speed_m_s).toBeCloseTo(((312.4 * 2 * Math.PI) / 60) * 0.05, 2);
    expect(made.motor.no_load_rpm).toBe(312.5);

    const fwd = await h.run("set_drive_velocity", { vx: 0.4, duration_s: 1.5 });
    expect(fwd.ok, fwd.error).toBe(true);
    expect(fwd.odometry.x_m).toBeCloseTo(0.6, 6);
    expect(fwd.odometry.wheel_speeds.map((w: { rad_s: number }) => Math.abs(w.rad_s))).toEqual([8, 8, 8, 8]);
    const left = await h.run("set_drive_velocity", { vy: 0.2, duration_s: 1 });
    expect(left.odometry.x_m).toBeCloseTo(0.6, 6);
    expect(left.odometry.y_m).toBeCloseTo(0.2, 6);
    const spin = await h.run("set_drive_velocity", { omega: Math.PI / 2, duration_s: 1 });
    expect(spin.odometry.theta_deg).toBeCloseTo(90, 6);
    // After the spin, "forward" is +y in the odometry frame.
    const fwd2 = await h.run("set_drive_velocity", { vx: 0.1, duration_s: 1 });
    expect(fwd2.odometry.x_m).toBeCloseTo(0.6, 6);
    expect(fwd2.odometry.y_m).toBeCloseTo(0.3, 6);
    const read = await h.run("read_odometry", {});
    expect(read.odometry).toEqual(fwd2.odometry);
    expect(read.odometry.time_s).toBeCloseTo(4.5, 9);
    // The plate moved with the odometry (the drive frame started under the plate's centre).
    const insts = Object.values((h.doc().tabs.asm.kind as { collections: Record<string, Record<string, { name: string; transform: number[] }>> }).collections.instances);
    const plate = insts.find((i) => i.name === "Base plate")!;
    expect(plate.transform[3]).toBeCloseTo(600, 6);
    expect(plate.transform[7]).toBeCloseTo(300, 6);
    expect(h.applied).toHaveLength(5);
  });

  it("a differential base drops vy and says so; over-speed commands are scaled", async () => {
    const h = host();
    expect((await h.run("create_mobile_base", { kind: "differential", motor: "pg36", ratio: 51 })).ok).toBe(true);
    const r = await h.run("set_drive_velocity", { vx: 5, vy: 0.3 });
    expect(r.note).toMatch(/cannot move sideways/);
    expect(r.limited).toMatch(/top out/);
    expect(r.odometry.y_m).toBe(0);
    expect(r.odometry.x_m).toBeCloseTo(((117.6 * 2 * Math.PI) / 60) * 0.05, 2);
  });

  it("errors name what to do", async () => {
    const h = host();
    expect((await h.run("read_odometry", {})).error).toMatch(/no drive/);
    expect((await h.run("create_mobile_base", { kind: "mecanum", track_width_mm: 150 })).error).toMatch(/track width must be at least/);
  });
});
