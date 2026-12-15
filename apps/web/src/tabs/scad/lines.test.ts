import { describe, expect, it } from "vitest";
import { geometryLine, isolateLine } from "./lines";

describe("geometryLine", () => {
  it("knows module calls and control statements", () => {
    for (const l of ["cube(10);", "  translate([1, 0, 0]) sphere(2);", "for (i = [0:3])", "if (vent_slots > 0)", "#cylinder(r = 2, h = 5);", "difference() {", "rounded_box([w, d, h], r);"]) {
      expect(geometryLine(l), l).toBe(true);
    }
  });
  it("leaves out assignments, definitions, comments and braces", () => {
    for (const l of ["width = 60; // [30:2:120]", "module shell() {", "function f(x) = x * 2;", "// cube(10);", "}", "", "$fn = 48;", "x = max(1, 2);", "echo(width);"]) {
      expect(geometryLine(l), l).toBe(false);
    }
  });
});

describe("isolateLine", () => {
  it("marks the line's statement as the root", () => {
    expect(isolateLine("a = 1;\n  cube(a);\nsphere(2);", 2)).toBe("a = 1;\n  !cube(a);\nsphere(2);");
    expect(isolateLine("!cube(1);", 1)).toBe("!cube(1);");
    expect(isolateLine("a = 1;", 1)).toBeNull();
    expect(isolateLine("cube(1);", 5)).toBeNull();
  });
});
