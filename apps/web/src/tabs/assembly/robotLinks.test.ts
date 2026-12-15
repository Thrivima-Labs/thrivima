import { describe, expect, it } from "vitest";
import { linksForExport } from "./robotLinks";

const inst = (id: string, fixed = false) => ({ id, name: id, suppressed: false, fixed });

describe("linksForExport", () => {
  // Two links (base fixed, arm) with a servo, screws grouped in, legacy screws held by fastened mates, a nut on a screw.
  const instances = ["base", "servo1", "arm", "horn", "s1", "s2", "s3", "n1", "loose"].map((id) => inst(id, id === "base"));
  const groups = [
    { id: "g1", name: "Base link", instances: ["base", "servo1", "s1"] },
    { id: "g2", name: "Arm link", instances: ["arm"] },
  ];
  const connectors = { c1: { instance: "arm" }, c2: { instance: "horn" }, c3: { instance: "arm" }, c4: { instance: "s2" }, c5: { instance: "s2" }, c6: { instance: "n1" }, c7: { instance: "base" }, c8: { instance: "arm" }, c9: { instance: "s3" }, c10: { instance: "base" } };
  const mates = [
    { id: "m1", kind: "fastened", a: "c1", b: "c2", suppressed: false },
    { id: "m2", kind: "fastened", a: "c3", b: "c4", suppressed: false },
    { id: "m3", kind: "fastened", a: "c5", b: "c6", suppressed: false },
    { id: "j1", kind: "revolute", a: "c7", b: "c8", suppressed: false },
    { id: "m4", kind: "fastened", a: "c9", b: "c10", suppressed: false },
  ];
  const hardware = (id: string) => /^[sn]\d/.test(id);

  it("folds fastened parts and hardware into their links", () => {
    const links = linksForExport({ instances, groups, mates, connectors, hardware });
    expect(links.map((l) => [l.id, l.name, l.instances])).toEqual([
      ["g2", "Arm link", ["arm", "horn", "s2", "n1"]],
      ["g1", "Base link", ["base", "servo1", "s1", "s3"]],
    ]);
  });

  it("a joint between two links stays a joint; a suppressed fastened mate holds nothing", () => {
    const links = linksForExport({ instances, groups, mates: mates.map((m) => (m.id === "m1" ? { ...m, suppressed: true } : m)), connectors, hardware });
    expect(links.find((l) => l.id === "g2")?.instances).toEqual(["arm", "s2", "n1"]);
    expect(links.some((l) => l.instances.includes("horn"))).toBe(false);
  });

  it("hardware alone never makes a link", () => {
    const links = linksForExport({ instances: [inst("s9"), inst("n9")], groups: [], mates: [{ id: "m", kind: "fastened", a: "a", b: "b", suppressed: false }], connectors: { a: { instance: "s9" }, b: { instance: "n9" } }, hardware });
    expect(links).toEqual([]);
  });
});
