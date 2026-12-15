/**
 * "Conveyor belt" and "Chain on rail" in the app: the drive the picked parts make, and the robot export coupling
 * its jointed nodes to the driving joint (URDF mimic, MJCF joint equality) as the solver does.
 */
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { Connector, Instance, Mate } from "./model";
import { planPathDrive } from "./pathDrivePlan";
import { buildUrdf, type UrdfInput } from "./urdf";

const I = (x: number, y: number, z: number) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const inst = (id: string, t: number[]): Instance => ({ id, name: id, kind: "part", source: { document: "d", tab: id, part: id }, transform: t, fixed: false, suppressed: false, hidden: false });
const conn = (id: string, instance: string, origin: [number, number, number]): Connector => ({ id, instance, origin, x_axis: [1, 0, 0], z_axis: [0, 0, 1] });
const rev = (id: string, a: string, b: string): Mate => ({ id, name: id, kind: "revolute", a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false });

describe("planPathDrive", () => {
  const drum = (id: string, x: number) => ({ instance: inst(id, I(x, 0, 0)), box: { min: [-20, -20, 0], max: [20, 20, 30] } as { min: [number, number, number]; max: [number, number, number] } });
  const connectors = { f1: conn("f1", "frame", [0, 0, 0]), c1: conn("c1", "d1", [0, 0, 0]), f2: conn("f2", "frame", [300, 0, 0]), c2: conn("c2", "d2", [0, 0, 0]) };
  const mates = [rev("J1", "f1", "c1"), rev("J2", "f2", "c2")];
  const instances = [inst("frame", I(0, 0, 0))];

  it("makes a belt from the picks in order, each node on its part's joint, sized from its box", () => {
    const r = planPathDrive("belt", [drum("d1", 0), drum("d2", 300)], { doc: null, mates, connectors, instances, id: "pd1", name: "Conveyor belt" });
    if (!("drive" in r)) throw new Error(r.error);
    expect(r.drive.nodes.map((n) => [n.instance, n.kind, n.mate, n.radius, n.center])).toEqual([["d1", "pulley", "J1", 20, [0, 0, 15]], ["d2", "pulley", "J2", 20, [0, 0, 15]]]);
    expect(r.drive).toMatchObject({ kind: "belt", closed: true, width: 30, thickness: 2, normal: [0, 0, 1] });
  });

  it("gives a chain's first free idler the slack, and says why it cannot make one", () => {
    const r = planPathDrive("chain", [drum("d1", 0), drum("d2", 300), { ...drum("jockey", 200), instance: inst("jockey", I(200, -60, 0)) }], { doc: null, mates, connectors, instances, id: "pd2", name: "Chain" });
    if (!("drive" in r)) throw new Error(r.error);
    expect(r.drive.tensioner).toBe("n3");
    expect(r.drive.nodes.map((n) => n.kind)).toEqual(["sprocket", "sprocket", "tensioner"]);
    expect(planPathDrive("belt", [drum("d1", 0)], { doc: null, mates, connectors, instances, id: "x", name: "x" })).toEqual({ error: "Select the pulleys in order first (ctrl-click), two or more" });
    // Two drums on one axis: no straight run joins them.
    expect(planPathDrive("belt", [drum("d1", 0), drum("d2", 0)], { doc: null, mates, connectors, instances, id: "x", name: "x" })).toEqual({ error: "d1 and d2 overlap: no straight run joins them" });
  });
});

describe("robot export couples path drive joints", () => {
  const cube = (s: number) => {
    const q = (a: number[], b: number[], c: number[], d: number[]) => [...a, ...b, ...c, ...a, ...c, ...d];
    return new Float32Array([
      ...q([0, 0, 0], [0, s, 0], [s, s, 0], [s, 0, 0]), ...q([0, 0, s], [s, 0, s], [s, s, s], [0, s, s]), ...q([0, 0, 0], [s, 0, 0], [s, 0, s], [0, 0, s]),
      ...q([0, s, 0], [0, s, s], [s, s, s], [s, s, 0]), ...q([0, 0, 0], [0, 0, s], [0, s, s], [0, s, 0]), ...q([s, 0, 0], [s, s, 0], [s, s, s], [s, 0, s]),
    ]);
  };
  const link = (id: string, x: number) => ({ id, name: id, parts: [{ name: id, positions: cube(10), indices: null, transform: I(x, 0, 0), density: 1.24 }] });
  const input: UrdfInput = {
    robotName: "line", root: "frame",
    links: [link("frame", 0), link("ring", 0), link("cog", 100)],
    joints: [
      { id: "J1", name: "J1", kind: "revolute", parent: "frame", child: "ring", frame: { origin: [0, 0, 0], x: [1, 0, 0], z: [0, 0, 1] } },
      { id: "J2", name: "J2", kind: "revolute", parent: "frame", child: "cog", frame: { origin: [100, 0, 0], x: [1, 0, 0], z: [0, 0, 1] } },
    ],
    couplings: [{ joint: "J2", leader: "J1", multiplier: 4, offset: 0.5 }],
    formats: { urdf: true, mjcf: true },
  };

  it("writes a mimic on the follower and an equality in MJCF, without an actuator of its own", () => {
    const out = buildUrdf(input);
    // URDF names are lower case.
    expect(out.urdf).toMatch(/<joint name="j2"[\s\S]*?<mimic joint="j1" multiplier="4" offset="0.5"\/>[\s\S]*?<\/joint>/);
    expect(out.urdf.match(/<mimic /g)).toHaveLength(1);
    const files = unzipSync(out.zip);
    const xml = strFromU8(files[Object.keys(files).find((f) => f.endsWith(".xml"))!]);
    expect(xml).toContain(`<joint joint1="j2" joint2="j1" polycoef="0.5 4 0 0 0"/>`);
    expect(xml).not.toMatch(/<position name="j2"/);
    expect(xml).toMatch(/<position name="j1"/);
  });
});
