import { describe, expect, it } from "vitest";
import { markParts, matchElement, queryWords, scadEntries, searchEntries } from "./navSearch";

const studio = {
  kind: {
    type: "part_studio" as const,
    variables: { wall: "2 mm" },
    features: {
      b: { id: "b", name: "Fillet 2", order: "b", kind: "fillet", params: {}, suppressed: false },
      a: { id: "a", name: "Sketch 1", order: "a", kind: "sketch", params: {}, suppressed: false },
    },
  },
};

describe("searchEntries", () => {
  it("lists a Component's features in rebuild order, then its variables", () => {
    expect(searchEntries(studio as never)).toEqual([
      { label: "Sketch 1", what: "sketch", also: "feature", feature: "a" },
      { label: "Fillet 2", what: "fillet", also: "feature", feature: "b" },
      { label: "wall", what: "variable" },
    ]);
  });

  it("names collection entries by name or label and skips the rest", () => {
    const asm = { kind: { type: "assembly", collections: { instances: { i1: { name: "Bracket <1>" } }, mates: { m1: { name: "Hinge" } }, settings: { main: { assembly: "x" } } } } };
    expect(searchEntries(asm as never)).toEqual([
      { label: "Bracket <1>", what: "instance" },
      { label: "Hinge", what: "joint" },
    ]);
    const drawing = { kind: { type: "drawing", collections: { views: { v: { label: "Section A-A" } } } } };
    expect(searchEntries(drawing as never)).toEqual([{ label: "Section A-A", what: "view" }]);
  });
});

describe("scadEntries", () => {
  it("finds modules, functions and top-level parameters, not locals or specials", () => {
    const src = "width = 60; // [30:120]\n$fn = 48;\nmodule shell() {\n  inner = 3;\n}\nfunction area(r) = r * r;\nif (a == b) {}\n";
    expect(scadEntries(src)).toEqual([
      { label: "width", what: "parameter" },
      { label: "shell", what: "module" },
      { label: "area", what: "function" },
    ]);
  });
});

describe("matchElement", () => {
  const entries = searchEntries(studio as never);
  it("finds an element by what is inside it", () => {
    expect(matchElement("Bracket", "Component", entries, queryWords("fillet"))).toEqual({ byName: false, hits: [entries[1]], total: 1 });
  });
  it("lists the element alone when only its name matched", () => {
    expect(matchElement("Bracket", "Component", entries, queryWords("brack"))).toEqual({ byName: true, hits: [], total: 0 });
  });
  it("lets the element's name narrow a query", () => {
    expect(matchElement("Bracket", "Component", entries, queryWords("bracket sketch"))?.hits.map((h) => h.label)).toEqual(["Sketch 1"]);
    expect(matchElement("Bracket", "Component", [{ label: "Footprint", what: "sketch", also: "feature" }], queryWords("brack sketch"))?.hits.map((h) => h.label)).toEqual(["Footprint"]);
    expect(matchElement("Lid", "Component", entries, queryWords("bracket sketch"))).toBeNull();
  });
  it("finds a feature by its type when its name says something else", () => {
    const round = [{ label: "Round corners", what: "fillet", also: "feature", feature: "f" }];
    expect(matchElement("Tray", "Component", round, queryWords("fillet"))?.hits).toEqual(round);
    expect(matchElement("Tray", "Component", round, queryWords("feature round"))?.hits).toEqual(round);
  });
  it("matches the entry's word too, and caps the list", () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ label: `Hole ${i}`, what: "feature" }));
    const m = matchElement("Plate", "Component", many, queryWords("hole feature"), 5);
    expect(m?.hits).toHaveLength(5);
    expect(m?.total).toBe(8);
  });
  it("is null for an empty query or no match", () => {
    expect(matchElement("Bracket", "Component", entries, [])).toBeNull();
    expect(matchElement("Bracket", "Component", entries, queryWords("gear"))).toBeNull();
  });
});

describe("markParts", () => {
  it("alternates plain and marked text, case-insensitively, merging overlaps", () => {
    expect(markParts("Fillet 2", ["fil"])).toEqual(["", "Fil", "let 2"]);
    expect(markParts("Sketch 1", ["ske", "ketch"])).toEqual(["", "Sketch", " 1"]);
    expect(markParts("abc", [])).toEqual(["abc"]);
    expect(markParts("abc", ["c"])).toEqual(["ab", "c", ""]);
  });
});
