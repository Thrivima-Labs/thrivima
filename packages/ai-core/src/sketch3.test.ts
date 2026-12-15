/** R5F-07: zero horizontal/vertical distances, point alignment, precise errors and bare numbers in length expressions. */
import * as gc from "@graphicad/wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { compileSketch, CONSTRAINT_SCHEMA, type ConstraintInput, type EntityInput } from "./sketch";
import { validate } from "./schema";
import { loadWasm } from "./testing/wasmHost";
import type { Sketch, SolveResult } from "./types";

const evaluate = (e: string, v: Record<string, string>) => JSON.parse(gc.expr_evaluate(e, JSON.stringify(v)));
const solve = (s: Sketch): SolveResult => JSON.parse(gc.sketch_solve(JSON.stringify(s)));

beforeAll(loadWasm);

const compile = (entities: EntityInput[], constraints: ConstraintInput[], variables: Record<string, string> = {}) =>
  compileSketch({ entities, constraints }, { variables, evaluate });

describe("sketch DSL (R5F-07)", () => {
  const two: EntityInput[] = [{ type: "point", id: "p", at: [0, 0], fixed: true }, { type: "point", id: "q", at: [10, 3] }];

  it("accepts a horizontal or vertical distance of 0, which lines the points up", () => {
    const c = compile(two, [{ type: "horizontal_distance", a: "p", b: "q", value: 0 }, { type: "vertical_distance", a: "p", b: "q", value: 5 }]);
    expect(c.issues).toEqual([]);
    const r = solve(c.sketch);
    const q = r.sketch.points.find((x) => x.id === c.handles.get("q"))!;
    expect([q.x, q.y].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([0, 5]);
    expect(compile(two, [{ type: "distance", a: "p", b: "q", value: 0 }]).issues[0].message).toMatch(/must not be zero/);
  });

  it("levels two points (horizontal) or stacks them (vertical), as the sketcher does", () => {
    const c = compile(two, [{ type: "horizontal", a: "p", b: "q" }]);
    expect(c.issues).toEqual([]);
    expect(c.sketch.constraints.at(-1)).toMatchObject({ type: "v_distance", d: 0, align: true });
    const r = solve(c.sketch);
    expect(Math.abs(r.sketch.points.find((x) => x.id === c.handles.get("q"))!.y)).toBeLessThan(1e-9);
    expect(compile(two, [{ type: "vertical", a: "p", b: "q" }]).sketch.constraints.at(-1)).toMatchObject({ type: "h_distance", d: 0, align: true });
    expect(compile(two, [{ type: "vertical" } as ConstraintInput]).issues[0].message).toMatch(/line handle, or give two points/);
  });

  it("says what is wrong with the constraint that was meant, not the closest other one", () => {
    const issues = validate(CONSTRAINT_SCHEMA, { type: "horizontal_distance", a: "p", b: "q", valu: 0 });
    expect(issues.map((i) => i.path)).toEqual(["value", "valu"]);
    expect(issues[1].message).toMatch(/did you mean "value"/);
    const unknown = validate(CONSTRAINT_SCHEMA, { type: "horizontal_dist", a: "p", b: "q", value: 0 });
    expect(unknown[0]).toMatchObject({ path: "type" });
    expect(unknown[0].message).toMatch(/did you mean "horizontal_distance"/);
  });

  it("reads bare numbers in a length expression in the document unit, and names a missing variable", () => {
    const c = compile([{ type: "line", id: "l", from: [0, 0], to: [10, 0] }], [{ type: "length", line: "l", value: "l_upper - 1" }], { l_upper: "116 mm" });
    expect(c.issues).toEqual([]);
    expect(c.sketch.constraints.find((k) => k.type === "length")).toMatchObject({ d: 115, expr: "l_upper - 1 mm" });
    const bad = compile([{ type: "line", id: "l", from: [0, 0], to: [10, 0] }], [{ type: "length", line: "l", value: "l_uper - 1" }], { l_upper: "116 mm" });
    expect(bad.issues[0].message).toMatch(/uses the variable "l_uper", which does not exist \(variables: l_upper\)/);
  });
});
