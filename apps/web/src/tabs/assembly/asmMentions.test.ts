import { describe, expect, it } from "vitest";
import { assemblyMentions } from "./asmMentions";
import type { Instance, Mate } from "./model";

const inst = (id: string, name: string, kind: "part" | "assembly" = "part") => ({ id, name, kind } as unknown as Instance);
const mate = (id: string, name: string, kind: string) => ({ id, name, kind } as unknown as Mate);

describe("@ in an assembly", () => {
  it("lists the selection, then instances by their shown names, then mates with their type", () => {
    const l = assemblyMentions([inst("i1", "Base"), inst("i2", "Arm <2>"), inst("i3", "Gripper", "assembly")], [mate("m1", "J1", "revolute"), mate("m2", "", "fastened")], new Set(["i2"]));
    expect(l.map((m) => [m.label, m.ref, m.kind, m.group])).toEqual([
      ["Arm (2)", "instance:i2", "Instance", "Selected"],
      ["Base", "instance:i1", "Instance", "Instances"],
      ["Gripper", "instance:i3", "Sub-assembly", "Instances"],
      ["J1", "mate:m1", "Revolute mate", "Mates"],
      ["Fastened", "mate:m2", "Fastened mate", "Mates"],
    ]);
  });
});
