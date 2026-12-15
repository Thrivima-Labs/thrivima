import { describe, expect, it } from "vitest";
import type { Document, Op } from "../types";
import type { HoleSite } from "./fasteners";
import { holdInGroups } from "./fastenerHold";
import { foldCounterbores, isPlastic, pilotSize, stackSites, threadAware } from "./holeStack";
import { familyLengths, itemConfig, itemDesignation, suggestSmartFastener } from "./smartFasteners";

/** A hole drilled down (−Z) from z = top, t deep. */
const hole = (instance: string, top: number, t: number, extra: Partial<HoleSite>): HoleSite => ({
  instance, label: "Hole", entry: [0, 0, top], exit: [0, 0, top - t], axis: [0, 0, -1], diameter: 3.4, role: "clearance", size: "M3", blind: false, ...extra,
});
const ok = <T,>(s: T | { error: string }): T => {
  if (s && typeof s === "object" && "error" in s) throw new Error((s as { error: string }).error);
  return s as T;
};

describe("hole-stack analysis", () => {
  it("reads an M3 counterbore (Ø6.5 + Ø3.4 through) as one M3 hole, never M6", () => {
    // Two plain bores on one axis: Ø6.5 from the top face 3 mm down, then Ø3.4 through the rest of a 6 mm plate.
    const cb = hole("bracket", 6, 3, { diameter: 6.5, role: "clearance", size: "M6", label: "Ø6.5 bore" });
    const through = hole("bracket", 3, 3, { diameter: 3.4, role: "clearance", size: "M3", label: "Ø3.4 bore" });
    const folded = foldCounterbores([cb, through]);
    expect(folded).toHaveLength(1);
    expect(folded[0].size).toBe("M3");
    expect(folded[0].cbore).toEqual({ diameter: 6.5, depth: 3 });
    expect(folded[0].entry).toEqual([0, 0, 6]);
    const s = ok(suggestSmartFastener(folded[0], []));
    expect(s.size).toBe("M3");
    expect(s.seat[2]).toBeCloseTo(3, 9);
  });

  it("knows a thread-forming pilot in plastic, and a library part's known holes", () => {
    expect(isPlastic("PLA")).toBe(true);
    expect(isPlastic("Aluminium 6061")).toBe(false);
    expect(pilotSize(1.5)).toBe("#1-42");
    const pilot = hole("case", 0, 6, { diameter: 1.5, role: "tapped", size: "M2", blind: true, label: "Ø1.5 bore" });
    expect(threadAware(pilot, { material: "PLA" })).toMatchObject({ role: "pilot", size: "#1-42" });
    // In metal the same hole is an M2 tap drill (1.6 within tolerance).
    expect(threadAware(pilot, { material: "Steel" })).toMatchObject({ role: "tapped", size: "M2" });
    // A library servo says what its Hole feature is, whatever the material.
    const lib = { holes: { f9: { role: "pilot" as const, size: "#1-42", family: "tapping-screw", screw: "#1-42×3/16\"" } }, bores: [{ diameter: 2.5, role: "tapped" as const, size: "M3", family: "iso7045", screw: "M3×6" }] };
    expect(threadAware({ ...pilot, feature: "f9" }, { threads: lib }, true)).toMatchObject({ role: "pilot", size: "#1-42", thread: { family: "tapping-screw" } });
    // Its horn's Ø2.5 bores are M3 threads made for ISO 7045 pan heads.
    expect(threadAware(hole("servo", 4.66, 2.5, { diameter: 2.5, role: "tapped", size: "M3", blind: false }), { threads: lib })).toMatchObject({ role: "tapped", size: "M3", thread: { family: "iso7045" } });
  });

  it("gives hardware no holes: a nut's bore is not a hole to fill", () => {
    const body = { positions: [], indices: [], faceInfo: [] };
    expect(stackSites("nut1", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], body, [], { family: "iso4032" })).toEqual([]);
    expect(stackSites("s1", [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], body, [], { family: "tapping-screw" })).toEqual([]);
  });
});

describe("the suggestion engine", () => {
  it("a bracket's M3 counterbore on a servo horn's M3 thread takes an ISO 7045 M3×6, no nut", () => {
    // 3 mm of PLA under a 3 mm counterbore, sitting on the horn's 2.5 mm thread (made for pan heads).
    const bracket = hole("bracket", 6, 6, { diameter: 3.2, cbore: { diameter: 6.5, depth: 3 }, feature: "h1" });
    const horn = hole("servo", 0, 2.5, { diameter: 2.5, role: "tapped", size: "M3", blind: false, thread: { family: "iso7045", screw: "M3×6" } });
    const s = ok(suggestSmartFastener(bracket, [horn]));
    expect(s.family).toBe("iso7045");
    expect(s.designation).toBe("ISO 7045 M3×6");
    expect(s.into).toMatchObject({ kind: "tapped", instance: "servo" });
    expect(s.nutAt).toBeUndefined();
    // Picking the horn's thread finds the same screw from the bracket side.
    const back = ok(suggestSmartFastener(horn, [bracket]));
    expect(back.designation).toBe("ISO 7045 M3×6");
    // A head asked for explicitly wins over the horn's pan head.
    expect(ok(suggestSmartFastener(bracket, [horn], { head: "iso4762" })).designation).toBe("ISO 4762 M3×6");
  });

  it("a holder's Ø2.2 hole on the STS3215's Ø1.5 pilot takes a #1-42 × 3/16\" thread-forming screw", () => {
    // A 2 mm holder plate on the servo's cover, then the 6 mm pilot.
    const holder = hole("holder", 2, 2, { diameter: 2.2, role: "clearance", size: "M2", feature: "h2" });
    const pilot = hole("servo", 0, 6, { diameter: 1.5, role: "pilot", size: "#1-42", blind: true, thread: { family: "tapping-screw", screw: "#1-42×3/16\"" } });
    const s = ok(suggestSmartFastener(holder, [pilot]));
    expect(s.family).toBe("tapping-screw");
    expect(s.config).toBe("#1-42×3/16\"");
    expect(s.designation).toBe("ASME B18.6.3 #1-42×3/16\"");
    expect(s.into.kind).toBe("tapped");
    expect(s.why).toMatch(/formed thread/);
  });

  it("only a stack of clearance holes takes a screw and a nut", () => {
    const a = hole("a", 6, 3, {}), b = hole("b", 3, 3, {});
    const s = ok(suggestSmartFastener(a, [b]));
    expect(s.into).toEqual({ kind: "nut", m: 2.4 });
    expect(s.designation).toBe("ISO 4762 M3×10");
    expect(s.nutAt?.[2]).toBeCloseTo(0, 9);
    // A thread-forming screw never gets a nut: no pilot, no screw.
    const t = suggestSmartFastener(hole("a", 2, 2, { diameter: 2.2, size: "#1-42" }), []);
    expect("error" in t && t.error).toMatch(/pilot/);
  });

  it("names and lengths of thread-forming screws are the inch series", () => {
    expect(familyLengths("tapping-screw", "#1-42").map((l) => l.label)).toEqual(["1/8\"", "3/16\"", "1/4\"", "5/16\"", "3/8\""]);
    expect(itemConfig("tapping-screw", "#1-42", 4.7625)).toBe("#1-42×3/16\"");
    expect(itemDesignation("iso7045", "M2.5", 4)).toBe("ISO 7045 M2.5×4");
  });
});

describe("fasteners held in their part's rigid group", () => {
  const doc = (groups: Record<string, unknown>): Document => ({
    id: "d", name: "d", tabs: { asm: { id: "asm", name: "Assembly", order: "V", kind: { type: "assembly", collections: { groups } } } },
  } as unknown as Document);
  const plan = {
    screws: ["s1", "s2"], nuts: ["n1"],
    ops: [
      { op: "set_entry", tab: "asm", collection: "instances", id: "s1", value: { id: "s1" } },
      { op: "set_entry", tab: "asm", collection: "connectors", id: "c1", value: { id: "c1", instance: "arm" } },
      { op: "set_entry", tab: "asm", collection: "connectors", id: "c2", value: { id: "c2", instance: "s1" } },
      { op: "set_entry", tab: "asm", collection: "connectors", id: "c3", value: { id: "c3", instance: "arm" } },
      { op: "set_entry", tab: "asm", collection: "connectors", id: "c4", value: { id: "c4", instance: "s2" } },
      { op: "set_entry", tab: "asm", collection: "connectors", id: "c5", value: { id: "c5", instance: "s2" } },
      { op: "set_entry", tab: "asm", collection: "connectors", id: "c6", value: { id: "c6", instance: "n1" } },
      { op: "set_entry", tab: "asm", collection: "mates", id: "m1", value: { id: "m1", kind: "fastened", a: "c1", b: "c2" } },
      { op: "set_entry", tab: "asm", collection: "mates", id: "m2", value: { id: "m2", kind: "fastened", a: "c3", b: "c4" } },
      { op: "set_entry", tab: "asm", collection: "mates", id: "m3", value: { id: "m3", kind: "fastened", a: "c5", b: "c6" } },
    ] as Op[],
  };

  it("joins the link's existing group: no fastened mates, one group entry", () => {
    const ops = holdInGroups(doc({ g1: { id: "g1", name: "Upper arm", instances: ["arm", "servo2"] } }), "asm", plan, (p) => `${p}new`);
    expect(ops.filter((o) => o.op === "set_entry" && (o.collection === "mates" || o.collection === "connectors"))).toEqual([]);
    const g = ops.filter((o) => o.op === "set_entry" && o.collection === "groups");
    expect(g).toHaveLength(1);
    expect((g[0] as { value: { instances: string[] } }).value.instances).toEqual(["arm", "servo2", "s1", "s2", "n1"]);
  });

  it("makes the part a group when it has none, named after it", () => {
    const ops = holdInGroups(doc({}), "asm", plan, (p) => `${p}new`, () => "Upper arm");
    const g = ops.find((o) => o.op === "set_entry" && o.collection === "groups") as { id: string; value: { name: string; instances: string[] } };
    expect(g.id).toBe("gnew");
    expect(g.value).toMatchObject({ name: "Upper arm", instances: ["arm", "s1", "s2", "n1"] });
  });
});
