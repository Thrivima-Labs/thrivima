import { describe, expect, it } from "vitest";
import { proposeLinks, type LinkContact, type LinkPart } from "./proposeLinks";

const p = (id: string, volume = 1000, hardware = false, fixed = false): LinkPart => ({ id, name: id, hardware, volume, fixed });
const touch = (a: string, b: string, overlap = false): LinkContact => ({ a, b, distance: 0, overlap });

// A tiny servo arm: base ← screwed → servo case; horn turns on the case; horn ← screwed → arm; motor loose inside the case.
const parts = [p("base", 50000, false, true), p("case", 8000), p("motor", 2000), p("horn", 300), p("arm", 20000), p("s1", 5, true), p("s2", 5, true), p("nut", 2, true)];
const contacts = [
  touch("s1", "base"), touch("s1", "case", true), // base screw
  touch("s2", "horn", true), touch("s2", "arm"), touch("nut", "s2"), // horn screw with its nut
  touch("motor", "case"), // unfastened, inside
  touch("horn", "case"), // the joint: touching, not fastened
];

describe("proposeLinks", () => {
  it("joins what fasteners hold and keeps loose parts with what they touch", () => {
    const r = proposeLinks({ parts, contacts });
    const sets = r.links.map((l) => [...l.instances].sort());
    expect(sets).toContainEqual(["base", "case", "motor", "s1"]);
    expect(sets).toContainEqual(["arm", "horn", "nut", "s2"]);
    expect(r.links[0].fixed).toBe(true);
    expect(r.links[0].name).toBe("base");
    expect(r.links.find((l) => l.instances.includes("arm"))?.name).toBe("arm");
  });

  it("never joins across a joint, even by contact", () => {
    const r = proposeLinks({ parts, contacts, joints: [["case", "horn"]], byContact: true });
    expect(r.links.length).toBe(2);
    expect(r.blocked).toBeGreaterThan(0);
  });

  it("joins everything by contact without joints, and keeps existing groups", () => {
    expect(proposeLinks({ parts, contacts, byContact: true }).links.length).toBe(1);
    const kept = proposeLinks({ parts: [...parts, p("lonely")], contacts, groups: [{ id: "g1", name: "My base", instances: ["base", "case"] }] });
    expect(kept.links.find((l) => l.instances.includes("base"))?.name).toBe("base");
    expect(kept.loose).toEqual(["lonely"]);
  });

  it("keeps a group's name when the proposal leaves it as it is", () => {
    const r = proposeLinks({ parts: [p("a"), p("b"), p("c")], contacts: [], groups: [{ id: "g1", name: "Link A", instances: ["a", "b"] }] });
    expect(r.links).toEqual([{ keep: "g1", name: "Link A", instances: ["a", "b"], hardware: 0, fixed: false }]);
    expect(r.loose).toEqual(["c"]);
  });
});
