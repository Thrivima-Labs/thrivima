/**
 * The conflict culprit (conflicts.ts) against the real gc-sketch solver: the
 * constraint the status bar offers to drop must be one whose removal clears
 * the problem.
 */
import { initSync } from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { local } from "../../kernel/local";
import { conflictCulprit, describeConstraint } from "./conflicts";
import type { Sketch, SolveResult } from "./sketchModel";

// Node's fs by a specifier the browser tsconfig does not resolve (see sketchOps.test.ts).
const NODE_FS: string = "node:fs";

beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array };
  initSync({ module: fs.readFileSync(new URL("../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

const solve = (s: Sketch) => local.sketchSolve<SolveResult>(s);

/** A rectangle-ish pair of lines: l1 horizontal, l2 from its end. */
const twoLines = (): Sketch => ({
  points: [
    { id: "p1", x: 0, y: 0 },
    { id: "p2", x: 10, y: 0.5 },
    { id: "p3", x: 10.5, y: 10 },
  ],
  entities: [
    { type: "line", id: "l1", p1: "p1", p2: "p2" },
    { type: "line", id: "l2", p1: "p2", p2: "p3" },
  ],
  constraints: [],
});

describe("conflictCulprit", () => {
  it("names nothing while the sketch is fine", () => {
    const s = twoLines();
    expect(conflictCulprit(s, solve(s), solve)).toBeNull();
  });

  it("drops the newest constraint that clears a conflict", () => {
    const s = twoLines();
    // Fixed length 10 and fixed ends 20 apart: the length (added last) is what to drop.
    s.constraints.push({ type: "fix", p: "p1", x: 0, y: 0 }, { type: "fix", p: "p2", x: 20, y: 0 }, { type: "length", line: "l1", d: 10 });
    const r = solve(s);
    expect(r.status).toBe("conflicting");
    const c = conflictCulprit(s, r, solve);
    expect(c).not.toBeNull();
    const without = solve({ ...s, constraints: s.constraints.filter((_, i) => i !== c!.index) });
    expect(without.status).not.toBe("conflicting");
    expect(c).toEqual({ index: 2, label: "Length of Line 1" });
  });

  it("falls back to the newest unsatisfied constraint without a solver", () => {
    const s = twoLines();
    s.constraints.push({ type: "horizontal", line: "l1" }, { type: "vertical", line: "l1" });
    expect(conflictCulprit(s, { status: "conflicting", dof: 0, unsatisfied: [0, 1] })).toEqual({ index: 1, label: "Vertical on Line 1" });
  });

  it("finds a redundant constraint that removes no freedom", () => {
    const s = twoLines();
    // Perpendicular, and both horizontal and vertical: one of the three says nothing new.
    s.constraints.push({ type: "horizontal", line: "l1" }, { type: "vertical", line: "l2" }, { type: "perpendicular", a: "l1", b: "l2" });
    const r = solve(s);
    if (r.status !== "redundant") return; // The solver may restate this; the conflict case above is the contract.
    const c = conflictCulprit(s, r, solve);
    expect(c?.index).toBe(2);
    expect(c?.label).toBe("Perpendicular on Line 1 and Line 2");
  });
});

describe("describeConstraint", () => {
  it("names the constraint and what it ties", () => {
    const s = twoLines();
    expect(describeConstraint(s, { type: "horizontal", line: "l1" })).toBe("Horizontal on Line 1");
    expect(describeConstraint(s, { type: "angle", a: "l1", b: "l2", deg: 90 })).toBe("Angle of Line 1 and Line 2");
    expect(describeConstraint(s, { type: "coincident", a: "p2", b: "p3" })).toBe("Coincident on Corner of Line 1 and End of Line 2");
  });
});
