import { describe, expect, it } from "vitest";
import { queryWords, rank, score } from "./rank";

const labels = (xs: { item: { label: string } }[]) => xs.map((x) => x.item.label);

describe("palette ranking", () => {
  const commands = [
    { label: "New OpenSCAD file" },
    { label: "Help: Fillet" },
    { label: "Sketch fillet" },
    { label: "Fillet" },
    { label: "Chamfer", keywords: ["bevel", "edge"] },
    { label: "Versions & history", keywords: ["history", "versions", "branches"] },
    { label: "Keyboard shortcuts" },
  ];

  it("ranks a label that starts with the query first ('fil' gives Fillet)", () => {
    expect(labels(rank(commands, "fil", (c) => c))[0]).toBe("Fillet");
  });

  it("finds a panel by its keyword and by a word of its label", () => {
    expect(labels(rank(commands, "history", (c) => c))[0]).toBe("Versions & history");
    expect(labels(rank(commands, "bevel", (c) => c))).toEqual(["Chamfer"]);
  });

  it("needs every word to match", () => {
    expect(score("sketch fil", { label: "Sketch fillet" })).toBeGreaterThan(0);
    expect(score("sketch chamfer", { label: "Sketch fillet" })).toBe(0);
  });

  it("matches letters in order for longer queries only", () => {
    expect(score("flt", { label: "Fillet" })).toBeGreaterThan(0);
    expect(score("fl", { label: "Fillet" })).toBe(0);
  });

  it("never strings letters together across words", () => {
    expect(score("fil", { label: "New Bill of materials" })).toBe(0);
    expect(labels(rank([{ label: "New Bill of materials" }, { label: "Fillet" }], "fil", (c) => c))).toEqual(["Fillet"]);
  });

  it("lets a boost break ties without beating a better match", () => {
    const r = rank([{ label: "Fillet" }, { label: "Sketch fillet" }], "fillet", (c) => c, (c) => (c.label === "Sketch fillet" ? 8 : 0));
    expect(labels(r)[0]).toBe("Fillet");
  });

  it("keeps everything for an empty query, in order", () => {
    expect(labels(rank(commands, "  ", (c) => c))).toEqual(commands.map((c) => c.label));
  });

  it("keeps valid matches even when negative boost makes total score <= 0", () => {
    const items = [
      { label: "Fillet help", description: "Round sharp corners along edges", boost: -25 },
      { label: "Disabled fillet", description: "Needs an edge selection", boost: -15 },
      { label: "Extrude", description: "Add or remove solid material", boost: 0 },
    ];
    // Description substring match (base = 16) + (-25) = -9 must not be dropped.
    const descMatch = rank(items, "corners", (x) => x, (x) => x.boost);
    expect(labels(descMatch)).toEqual(["Fillet help"]);
    // Subsequence match on disabled command (base <= 35, boost = -15) must not be dropped.
    const subMatch = rank(items, "flt", (x) => x, (x) => x.boost);
    expect(labels(subMatch)).toContain("Disabled fillet");
    expect(labels(subMatch)).toContain("Fillet help");
    // Non-matching item stays excluded even with a large positive boost.
    const noMatch = rank([{ label: "Extrude" }], "chamfer", (x) => x, () => 100);
    expect(noMatch).toEqual([]);
  });

  it("tokenizes and ranks non-ASCII queries (CJK, Cyrillic, Devanagari)", () => {
    expect(queryWords("齿轮")).toEqual(["齿轮"]);
    expect(queryWords("шестерня")).toEqual(["шестерня"]);
    expect(queryWords("ब्रैकेट")).toEqual(["ब्रैकेट"]);
    expect(queryWords("ブラケット")).toHaveLength(1);

    const docs = [
      { label: "齿轮箱", description: "Gearbox assembly" },
      { label: "Шестерня редуктора" },
      { label: "ब्रैकेट माउंट" },
      { label: "ブラケット" },
    ];
    expect(labels(rank(docs, "齿轮", (d) => d))).toEqual(["齿轮箱"]);
    expect(labels(rank(docs, "шестерня", (d) => d))).toEqual(["Шестерня редуктора"]);
    expect(labels(rank(docs, "ब्रैकेट", (d) => d))).toEqual(["ब्रैकेट माउंट"]);
    expect(labels(rank(docs, "ブラケット", (d) => d))).toEqual(["ブラケット"]);
  });
});
