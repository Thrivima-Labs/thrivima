import { describe, expect, it } from "vitest";
import { dragIsland, islandAssembly, type IslandInput } from "./dragIsland";
import type { Connector, Instance, Mate, Relation } from "./model";

const inst = (id: string, fixed = false) => ({ id, fixed }) as Instance;
const conn = (instance: string): Connector => ({ id: `c_${instance}`, instance, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] });
const mate = (id: string, a: string, b: string, suppressed = false) => ({ id, a: `c_${a}`, b: `c_${b}`, suppressed }) as Mate;
const asm = (over: Partial<IslandInput>): IslandInput => ({
  instances: ["base", "arm", "hand", "lid", "loose", "gear"].map((i) => inst(i, i === "base")),
  connectors: ["base", "arm", "hand", "lid", "loose", "gear"].map(conn),
  mates: [],
  relations: [],
  groups: [],
  ...over,
});

describe("dragIsland", () => {
  it("is the part alone when nothing ties it", () => {
    expect([...dragIsland("loose", asm({ mates: [mate("m1", "base", "arm")] }))]).toEqual(["loose"]);
  });
  it("follows mates and stops at fixed parts", () => {
    const a = asm({ mates: [mate("m1", "base", "arm"), mate("m2", "arm", "hand"), mate("m3", "base", "lid")] });
    expect([...dragIsland("hand", a)].sort()).toEqual(["arm", "base", "hand"]);
  });
  it("goes through a fixed part when that part is the one dragged", () => {
    const a = asm({ mates: [mate("m1", "base", "arm"), mate("m3", "base", "lid")] });
    expect([...dragIsland("base", a)].sort()).toEqual(["arm", "base", "lid"]);
  });
  it("ignores suppressed mates and follows rigid groups", () => {
    const a = asm({ mates: [mate("m1", "arm", "hand", true)], groups: [{ instances: ["arm", "lid"] }] });
    expect([...dragIsland("arm", a)].sort()).toEqual(["arm", "lid"]);
  });
  it("takes in the joint a relation drives on the far side of a fixed part", () => {
    const a = asm({
      mates: [mate("m1", "base", "arm"), mate("m2", "base", "gear")],
      relations: [{ id: "r", kind: { type: "gear" }, mate_a: "m1", mate_b: "m2" } as Relation],
    });
    expect([...dragIsland("arm", a)].sort()).toEqual(["arm", "base", "gear"]);
  });
  it("keeps only what ties the island together", () => {
    const a = asm({ mates: [mate("m1", "base", "arm"), mate("m3", "base", "lid")] });
    const r = islandAssembly(a, dragIsland("arm", a));
    expect(r.instances.map((i) => i.id)).toEqual(["base", "arm"]);
    expect(r.mates.map((m) => m.id)).toEqual(["m1"]);
    expect(r.connectors.map((c) => c.instance)).toEqual(["base", "arm"]);
  });
  it("reaches all rigid-group siblings even when the first group member is fixed, and trims groups in islandAssembly", () => {
    const a = asm({
      groups: [
        { instances: ["base", "arm", "lid"] },
        { instances: ["base", "loose"] },
      ],
    });
    // Dragging "arm" must reach "lid" through the rigid group even though ids[0] ("base") is fixed.
    const island = dragIsland("arm", a);
    expect([...island].sort()).toEqual(["arm", "base", "lid"]);
    // islandAssembly filters non-island members out of groups and drops groups with fewer than 2 remaining members.
    const sub = islandAssembly(a, island);
    expect(sub.groups).toEqual([{ instances: ["base", "arm", "lid"] }]);
  });
});
