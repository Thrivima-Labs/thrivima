import { strFromU8 } from "fflate";
import { describe, expect, it } from "vitest";
import type { Document } from "@graphicad/ai-core";
import { driveAssemblyOf, driveGeometry, planMobileBase, withPlanned, type PlanContext } from "@graphicad/ai-core/src/library";
import { buildUrdf, parseXml, urdfJointAxes, validateUrdf, type UrdfInput, type UrdfJoint, type UrdfLink, type V3 } from "../urdf";
import { urdfDriveOf } from "./exportDrive";

/** A 10 mm cube (triangle soup) standing in for each part's mesh. */
function cube(): Float32Array {
  const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
  const s = 10;
  return new Float32Array([
    ...q([0, 0, 0], [0, s, 0], [s, s, 0], [s, 0, 0]), ...q([0, 0, s], [s, 0, s], [s, s, s], [0, s, s]), ...q([0, 0, 0], [s, 0, 0], [s, 0, s], [0, 0, s]),
    ...q([0, s, 0], [0, s, s], [s, s, s], [s, s, 0]), ...q([0, 0, 0], [0, 0, s], [0, s, s], [0, s, 0]), ...q([s, 0, 0], [s, s, 0], [s, s, s], [s, 0, s]),
  ]);
}

function base(kind: "mecanum" | "swerve" | "differential") {
  let doc: Document = { id: "d", name: "Robot", tabs: { asm: { id: "asm", name: "Robot", order: "W", kind: { type: "assembly", collections: {} } } } };
  let n = 0;
  const ctx: PlanContext = { doc, newId: (p) => `${p}${++n}`, between: (a) => (a ? `${a}V` : "V") };
  const plan = planMobileBase(ctx, "asm", { kind, wheelDiameter: 100, wheelbase: 450, trackWidth: 450, motor: "pg36", ratio: 19.2, ...(kind === "swerve" ? { wheel: "traction" as const } : {}) });
  doc = withPlanned(doc, plan.ops);
  return { doc, plan };
}

/** The export input robotTools would make: a link per rigid group, a joint per revolute mate at its connector A′. */
function inputOf(doc: Document): UrdfInput {
  const asm = driveAssemblyOf(doc, "asm");
  const groups = asm.groups ?? [];
  const linkOf = new Map(groups.flatMap((g) => g.instances.map((i) => [i, g.id] as const)));
  const pose = new Map(asm.instances.map((i) => [i.id, i.transform]));
  const links: UrdfLink[] = groups.map((g) => ({
    id: g.id, name: (g as { name?: string }).name ?? g.id,
    parts: g.instances.map((i) => ({ name: i, positions: cube(), indices: null, transform: pose.get(i)!, density: 2.7 })),
  }));
  const joints: UrdfJoint[] = asm.mates.map((m) => {
    const a = asm.connectors.find((c) => c.id === m.a)!, b = asm.connectors.find((c) => c.id === m.b)!;
    const t = pose.get(a.instance)!;
    const z = a.z_axis, x = a.x_axis, y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    const off = m.offset ?? [0, 0, 0];
    const local = [0, 1, 2].map((k) => a.origin[k] + off[0] * x[k] + off[1] * y[k] + off[2] * z[k]);
    const at = (v: number[], w: number) => [0, 1, 2].map((i) => t[i * 4] * v[0] + t[i * 4 + 1] * v[1] + t[i * 4 + 2] * v[2] + w * t[i * 4 + 3]) as V3;
    return { id: m.id, name: (m as { name?: string }).name ?? m.id, kind: "revolute", parent: linkOf.get(a.instance)!, child: linkOf.get(b.instance)!, frame: { origin: at(local, 1), x: at(x, 0), z: at(z, 0) }, value: 0 };
  });
  return { robotName: "robot", root: linkOf.get(asm.drives[0].base)!, links, joints, formats: { urdf: true, mjcf: true } };
}

describe("robot export of a mobile base", () => {
  it("writes wheel joints that turn without end at the motors' speed and torque, rolling the way the drive says", () => {
    const { doc } = base("mecanum");
    const drive = urdfDriveOf(doc, "asm")!;
    expect(drive).toMatchObject({ kind: "mecanum", holonomic: true, wheelbase: 450, trackWidth: 450 });
    const out = buildUrdf({ ...inputOf(doc), drive });
    expect(validateUrdf(out.urdf, out.files.map((f) => f.path))).toEqual([]);
    expect(out.warnings.filter((w) => /exported as a continuous joint/.test(w))).toEqual([]);
    const xml = parseXml(out.urdf);
    const joints = xml.children.filter((c) => c.name === "joint");
    expect(joints).toHaveLength(4);
    const vmax = (312.5 * 2 * Math.PI) / 60;
    for (const j of joints) {
      expect(j.attrs.type).toBe("continuous");
      const lim = j.children.find((c) => c.name === "limit")!;
      expect(Number(lim.attrs.velocity)).toBeCloseTo(vmax, 6);
      expect(Number(lim.attrs.effort)).toBeGreaterThan(5);
    }
    // Positive q spins each wheel about the axis whose rolling direction the drive records: axis × z = rolling.
    const mb = xml.children.find((c) => c.name === "mobile_base")!;
    expect(mb.attrs).toMatchObject({ type: "mecanum", holonomic: "true", wheelbase: "0.45", track_width: "0.45" });
    const axes = urdfJointAxes(out.urdf);
    const wheels = mb.children.filter((c) => c.name === "wheel");
    expect(wheels.map((w) => w.attrs.name)).toEqual(["FL", "FR", "RL", "RR"]);
    for (const w of wheels) {
      const a = axes[w.attrs.joint].axis;
      const rolling = w.attrs.rolling.split(" ").map(Number);
      expect(a[1]).toBeCloseTo(rolling[0], 6);
      expect(-a[0]).toBeCloseTo(rolling[1], 6);
      expect(Number(w.attrs.radius)).toBeCloseTo(0.05, 9);
    }
    // Rollers in an X: FL and RR at −45°, FR and RL at +45°.
    wheels.forEach((w, k) => expect(Number(w.attrs.roller_angle)).toBeCloseTo([-1, 1, 1, -1][k] * (Math.PI / 4), 6));
    // The ground frame sits at the root link's origin (the assembly's), on the floor.
    expect(mb.children.find((c) => c.name === "base_frame")!.attrs.xyz.split(" ").map(Number)).toEqual([0, 0, 0]);
    const json = JSON.parse(strFromU8(out.files.find((f) => f.path === "drive.json")!.data));
    expect(json).toMatchObject({ type: "mecanum", wheelbase: 0.45, units: { length: "m" } });
    expect(json.wheels).toHaveLength(4);
  });

  it("MJCF: the base is free on a floor, wheels take velocity commands, the drive is in <custom>", () => {
    const { doc } = base("mecanum");
    const out = buildUrdf({ ...inputOf(doc), drive: urdfDriveOf(doc, "asm")! });
    const mj = parseXml(out.mjcf!);
    const world = mj.children.find((c) => c.name === "worldbody")!;
    expect(world.children.some((c) => c.name === "geom" && c.attrs.type === "plane")).toBe(true);
    expect(world.children.find((c) => c.name === "body")!.children.some((c) => c.name === "freejoint")).toBe(true);
    const act = mj.children.find((c) => c.name === "actuator")!.children;
    expect(act.filter((c) => c.name === "velocity")).toHaveLength(4);
    const custom = mj.children.find((c) => c.name === "custom")!.children;
    expect(custom.find((c) => c.attrs.name === "drive_type")!.attrs.data).toBe("mecanum");
    expect(custom.filter((c) => c.attrs.name?.startsWith("drive_wheel_"))).toHaveLength(4);
  });

  it("swerve: steering joints are continuous and say which way they turn", () => {
    const { doc, plan } = base("swerve");
    const drive = urdfDriveOf(doc, "asm")!;
    expect(drive.wheels.every((w) => w.steerJoint)).toBe(true);
    const out = buildUrdf({ ...inputOf(doc), drive });
    expect(validateUrdf(out.urdf, out.files.map((f) => f.path))).toEqual([]);
    const xml = parseXml(out.urdf);
    expect(xml.children.filter((c) => c.name === "joint" && c.attrs.type === "continuous")).toHaveLength(8);
    expect(out.urdf).toMatch(/steering of swerve module FL: positive q turns it counter-clockwise seen from above/);
    const g = driveGeometry(driveAssemblyOf(doc, "asm"), plan.driveId);
    expect(g.wheels.every((w) => w.steer?.sign === 1)).toBe(true);
  });
});
