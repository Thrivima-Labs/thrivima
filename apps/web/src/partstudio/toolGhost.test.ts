import { describe, expect, it } from "vitest";
import type { ParamValue } from "../doc/types";
import { ghostBody, throughLength, toolGhosts, toolSpan } from "./toolGhost";
import type { Frame, Region } from "./sketch/sketchModel";

const mm = (t: string) => (/^-?\d+(\.\d+)?\s*mm$/.test(t.trim()) ? Number.parseFloat(t) : null);
const e = (v: string): ParamValue => ({ t: "expr", v });
const c = (v: string): ParamValue => ({ t: "choice", v });
const b = (v: boolean): ParamValue => ({ t: "bool", v });
const j = (v: number): ParamValue => ({ t: "json", v });

/** What the app writes into a new extrude: both rule stamps. */
const cut = (extra: Record<string, ParamValue> = {}) => ({ operation: c("remove"), end: c("blind"), depth: e("5 mm"), start_offset: e("20 mm"), flip: b(false), flip_rule: j(2), offset_rule: j(2), ...extra });

describe("toolSpan: where an extrude's tool sits along the sketch normal", () => {
  it("starts at the offset, measured from the sketch plane along its normal", () => {
    expect(toolSpan(cut(), mm, 100)).toEqual([20, 25]);
  });
  it("Opposite direction turns the tool about its start; the offset keeps its side (offset_rule 2)", () => {
    expect(toolSpan(cut({ flip: b(true) }), mm, 100)).toEqual([15, 20]);
  });
  it("an extrude saved before offset_rule moves the offset along the extrude, as the kernel still does for it", () => {
    const { offset_rule: _, ...saved } = cut({ flip: b(true) });
    expect(toolSpan(saved, mm, 100)).toEqual([-25, -20]);
  });
  it("a Remove saved before flip_rule goes against the normal by default", () => {
    const { flip_rule: _f, offset_rule: _o, ...saved } = cut();
    expect(toolSpan(saved, mm, 100)).toEqual([-25, -20]);
  });
  it("Through all reaches the kernel's length; both sides go each way", () => {
    expect(toolSpan(cut({ end: c("through_all") }), mm, 300)).toEqual([20, 320]);
    expect(toolSpan(cut({ end: c("through_all_both") }), mm, 300)).toEqual([-280, 320]);
  });
  it("symmetric is centred on the start; nothing for Up to face or a value that does not evaluate", () => {
    expect(toolSpan(cut({ end: c("symmetric"), depth: e("6 mm") }), mm, 100)).toEqual([17, 23]);
    expect(toolSpan(cut({ end: c("up_to_face") }), mm, 100)).toBeNull();
    expect(toolSpan(cut({ depth: e("oops") }), mm, 100)).toBeNull();
  });
});

describe("the tool ghost", () => {
  const frame: Frame = { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] };
  const square: Region = {
    id: "l1+l2+l3+l4",
    outer: { segs: [
      { type: "line", a: [0, 0], b: [10, 0], entity: "l1" },
      { type: "line", a: [10, 0], b: [10, 10], entity: "l2" },
      { type: "line", a: [10, 10], b: [0, 10], entity: "l3" },
      { type: "line", a: [0, 10], b: [0, 0], entity: "l4" },
    ] },
    holes: [],
    area: 100,
    inside: [5, 5],
  };
  it("is a translucent prism over the region between the span, not picked", () => {
    const g = ghostBody("toolghost:x", frame, square, [15, 20])!;
    const zs = Array.from(g.positions).filter((_, i) => i % 3 === 2);
    expect(Math.min(...zs)).toBeCloseTo(15);
    expect(Math.max(...zs)).toBeCloseTo(20);
    expect(g.ghost).toBe(true);
    expect(g.role).toBe("preview-remove");
    expect(g.indices.length % 3).toBe(0);
  });
  it("shows for a Remove draft and moves with Opposite direction; none for a New one", () => {
    const sources = { frameOf: () => frame, regionsOf: () => [square], length: mm, bodies: [] };
    const params = { ...cut(), profiles: { t: "refs", v: ["region:sk:l1+l2+l3+l4"] } as ParamValue };
    const zOf = (p: Record<string, ParamValue>) => {
      const zs = Array.from(toolGhosts("extrude", p, sources)[0].positions).filter((_, i) => i % 3 === 2);
      return [Math.min(...zs), Math.max(...zs)].map((z) => Math.round(z * 1e6) / 1e6);
    };
    expect(zOf(params)).toEqual([20, 25]);
    expect(zOf({ ...params, flip: b(true) })).toEqual([15, 20]);
    expect(toolGhosts("extrude", { ...params, operation: c("new") }, sources)).toEqual([]);
  });
  it("Through all matches the kernel's length from the parts' extent", () => {
    // A 60 × 20 × 10 box at the origin: 2·diag + 2·max|coord| = 2·64.03 + 120.
    const positions = new Float32Array([0, -10, 0, 60, 10, 10]);
    expect(throughLength([{ positions }])).toBeCloseTo(2 * Math.hypot(60, 20, 10) + 120, 6);
    expect(throughLength([])).toBe(100);
  });
});
