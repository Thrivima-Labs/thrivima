import { describe, expect, it } from "vitest";
import type { Document, Tab, TabKind } from "../doc/types";
import { elementFacts, elementStates } from "./elementState";

const tab = (id: string, name: string, order: string, kind: TabKind): Tab => ({ id, name, order, kind });
const feature = (id: string) => ({ id, name: id, order: id, kind: "extrude", params: {}, suppressed: false });
const doc: Document = {
  id: "d1",
  name: "Shelf bracket",
  tabs: Object.fromEntries(
    [
      tab("ps1", "Bracket", "a", { type: "part_studio", variables: {}, features: { f1: feature("f1"), f2: feature("f2") } }),
      tab("ps2", "Wall plate", "b", { type: "part_studio", variables: {}, features: { f1: feature("f1") } }),
      tab("asm", "Shelf assembly", "c", { type: "assembly", collections: { instances: { i1: { source: { document: "d1", tab: "ps2", part: "x" } }, i2: { source: { document: "d1", tab: "ps1", part: "y" } }, i3: { source: { document: "other", tab: "zz" } } } } }),
      tab("drw", "Bracket drawing", "d", { type: "drawing", collections: { sheets: { s1: { views: [{ id: "v", kind: { orientation: "front", source: { document: "d1", tab: "ps1" } } }, { id: "w", kind: { source: { document: "d1", tab: "ps1" } } }] } } } }),
      tab("bom", "Parts list", "e", { type: "bom", collections: { settings: { main: { assembly: "asm" } } } }),
      tab("cam", "Manufacture", "f", { type: "cam", collections: { setups: { s: { source: { tab: "gone", part: "p" } } } } }),
      tab("new", "Screw cover", "g", { type: "part_studio", variables: {}, features: {} }),
      tab("scad", "Spacer", "h", { type: "scad", source: "// OpenSCAD\ncube(1);\n" }),
      tab("sim", "Drop test", "i", {
        type: "sim",
        collections: {
          config: { main: { assembly_tab: "asm" } },
          props: { p1: { id: "p1", name: "Cube" }, p2: { id: "p2", name: "Table" } },
          runs: { r1: { id: "r1", duration: 2 } },
        },
      }),
    ].map((t) => [t.id, t]),
  ),
};

describe("what a document says about its elements", () => {
  const facts = elementFacts(doc);

  it("counts what each holds", () => {
    expect(facts.get("ps1")?.detail).toBe("2 features");
    expect(facts.get("asm")?.detail).toBe("3 parts");
    expect(facts.get("drw")?.detail).toBe("1 sheet, 2 views");
    expect(facts.get("cam")?.detail).toBe("1 setup");
    expect(facts.get("scad")?.detail).toBe("1 line of code");
    expect(facts.get("sim")?.detail).toBe("2 props, 1 run");
    expect(facts.get("sim")?.empty).toBe(false);
    expect(facts.get("new")?.empty).toBe(true);
    expect(facts.get("ps2")?.empty).toBe(false);
  });

  it("reads the links in both directions, in tab order", () => {
    expect(facts.get("asm")?.uses).toEqual(["ps1", "ps2"]);
    expect(facts.get("drw")?.uses).toEqual(["ps1"]);
    expect(facts.get("bom")?.uses).toEqual(["asm"]);
    expect(facts.get("sim")?.uses).toEqual(["asm"]);
    expect(facts.get("ps1")?.usedBy).toEqual(["asm", "drw"]);
    expect(facts.get("asm")?.usedBy).toEqual(["bom", "sim"]);
  });

  it("leaves another document's parts out and counts a source that is gone", () => {
    expect(facts.get("asm")?.missing).toBe(0);
    expect(facts.get("cam")?.missing).toBe(1);
    expect(facts.get("cam")?.uses).toEqual([]);
  });

  it("counts same-document Derived links and broken Derived sources", () => {
    const derivedDoc: Document = {
      id: "d2",
      name: "Derived test",
      tabs: Object.fromEntries(
        [
          tab("src", "Scaffold", "a", { type: "part_studio", variables: {}, features: {} }),
          tab("dst", "Bracket", "b", {
            type: "part_studio",
            variables: {},
            features: {
              d_ok: { id: "d_ok", name: "Derived Scaffold", order: "a", kind: "derived", suppressed: false, params: { tab: { t: "text", v: "src" } } },
              d_bad: { id: "d_bad", name: "Derived Gone", order: "b", kind: "derived", suppressed: false, params: { tab: { t: "text", v: "gone" } } },
            },
          }),
        ].map((t) => [t.id, t]),
      ),
    };
    const f = elementFacts(derivedDoc);
    expect(f.get("dst")?.uses).toEqual(["src"]);
    expect(f.get("src")?.usedBy).toEqual(["dst"]);
    expect(f.get("dst")?.missing).toBe(1);
  });
});

describe("what the strip shows", () => {
  it("marks failing features, and the elements that draw from them", () => {
    const s = elementStates(doc, (id) => (id === "ps1" ? { errors: 2 } : id === "ps2" ? { errors: 0 } : undefined));
    expect(s.get("ps1")?.chips).toEqual([{ kind: "errors", n: 2 }, { kind: "usedBy", n: 2 }]);
    expect(s.get("ps1")?.describe).toBe("Component · 2 features · 2 features fail · used by Shelf assembly and Bracket drawing");
    expect(s.get("asm")?.chips[0]).toEqual({ kind: "upstream", names: ["Bracket"] });
    expect(s.get("drw")?.describe).toBe("Drawing · 1 sheet, 2 views · Bracket has failing features · uses Bracket");
    expect(s.get("ps2")?.chips).toEqual([{ kind: "usedBy", n: 1 }]);
  });

  it("says when it does not know, when a source is gone and when there is nothing yet", () => {
    const s = elementStates(doc);
    expect(s.get("ps1")?.describe).toContain("not opened yet in this session, so not checked");
    expect(s.get("cam")?.chips).toEqual([{ kind: "missing", n: 1 }]);
    expect(s.get("new")?.chips).toEqual([{ kind: "empty" }]);
    expect(s.get("new")?.describe).toBe("Component · 0 features · nothing in it yet");
    expect(s.get("bom")?.describe).toBe("Bill of materials · uses Shelf assembly");
  });

  it("marks the tabs the Assistant is working on, open or not", () => {
    const s = elementStates(doc, undefined, undefined, ["new"]);
    expect(s.get("new")?.chips).toEqual([{ kind: "assistant" }, { kind: "empty" }]);
    expect(s.get("new")?.describe).toBe("Component · 0 features · the Assistant is working on it · nothing in it yet");
    expect(s.get("bom")?.chips.some((c) => c.kind === "assistant")).toBe(false);
  });
});
