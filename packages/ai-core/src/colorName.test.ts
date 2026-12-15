import { describe, expect, it } from "vitest";
import { colorFields, colorName, rgbHex } from "./colorName";

const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255) as [number, number, number];

describe("colorName", () => {
  it("names the colours people pick for parts", () => {
    const cases: [string, string][] = [
      ["#e53935", "red"], ["#ff9800", "orange"], ["#fdd835", "yellow"], ["#43a047", "green"], ["#00acc1", "cyan"],
      ["#1e88e5", "blue"], ["#8e24aa", "purple"], ["#f48fb1", "pink"], ["#d81b60", "magenta"], ["#6d4c41", "brown"],
      ["#000000", "black"], ["#ffffff", "white"], ["#9e9e9e", "grey"], ["#e0e0e0", "light grey"], ["#424242", "dark grey"],
      ["#0d47a1", "dark blue"], ["#90caf9", "light blue"], ["#1b5e20", "dark green"],
    ];
    for (const [h, name] of cases) expect([h, colorName(hex(h))]).toEqual([h, name]);
  });

  it("gives the model a hex and a name, or nothing", () => {
    expect(rgbHex([1, 0, 0.5])).toBe("#ff0080");
    expect(colorFields(hex("#1e88e5"))).toEqual({ color: "#1e88e5", color_name: "blue" });
    expect(colorFields(null)).toEqual({});
  });
});

describe("list_bodies colours", () => {
  it("a part reports its colour, the one the user gave it in the Parts list first", async () => {
    const { summarizeBodies } = await import("./geometry");
    const { withPartLooks } = await import("./verify");
    const bodies = [
      { id: "a", name: "Part 1", faces: [], edges: [], color: [0.9, 0.22, 0.21] as const },
      { id: "b", name: "Part 2", faces: [], edges: [], color: [0.9, 0.22, 0.21] as const },
      { id: "c", name: "Part 3", faces: [], edges: [] },
    ];
    const ps = { variables: {}, features: {}, collections: { parts: { b: { name: "Lid", color: [0.12, 0.53, 0.9] } } } };
    const out = summarizeBodies(withPartLooks(bodies, ps as never));
    expect(out.map((p) => [p.name, p.color_name])).toEqual([["Part 1", "red"], ["Lid", "blue"], ["Part 3", undefined]]);
  });
});
