import { describe, expect, it } from "vitest";
import { consoleLines, consoleText, countKinds, filterConsole } from "./consoleLines";
import { applyOverrides, findAssignment, formatScadValue, valueTexts, writeValueTexts } from "./customizerSource";
import { colourWord, nameObjects, pairStatements, topLevelStatements, type Rgba } from "./objectNames";
import { readTabState, readTabUploads, writeTabState, writeTabUploads } from "./tabState";

const NAMED: Record<string, Rgba> = { steelblue: [70 / 255, 130 / 255, 180 / 255, 1], lightgray: [211 / 255, 211 / 255, 211 / 255, 1], red: [1, 0, 0, 1] };
const resolve = (c: string) => NAMED[c.toLowerCase()] ?? null;

const ENCLOSURE = `/* [Size] */
// Inside width
width = 60; // [30:2:120]
lid = "separate"; // [separate, none]
wall = 2;
$fn = 48;

module shell() {
  difference() { cube(10); }
  if (true) cube(2);
}
module lid_part() { cube(1); }

color("steelblue") shell();
if (lid == "separate") color("lightgray") lid_part();
`;

describe("topLevelStatements", () => {
  it("keeps the module calls and control statements, not definitions or assignments", () => {
    const s = topLevelStatements(ENCLOSURE);
    expect(s.map((x) => [x.module, x.colour, x.optional, x.line])).toEqual([
      ["shell", "steelblue", false, 14],
      ["lid_part", "lightgray", true, 15],
    ]);
  });
  it("reads shapes, modifiers, vector colours and else branches", () => {
    const s = topLevelStatements(`include <lib.scad>\nuse <x.scad>\n*cube(1);\ntranslate([1,0,0]) #sphere(2);\ncolor([1, 0, 0]) cylinder(h = 2, r = 1);\nif (a) cube(1); else sphere(1);\nfor (i = [0:2]) { translate([i, 0, 0]) cube(1); }\necho("x");\n`);
    expect(s.map((x) => [x.primitive, x.modifier, x.colour])).toEqual([
      ["cube", "*", null],
      ["sphere", "", null],
      ["cylinder", "", "[1, 0, 0]"],
      ["cube", "", null],
      [null, "", null],
    ]);
  });
  it("ignores code in comments and strings", () => {
    expect(topLevelStatements(`// cube(1);\n/* sphere(1); */\ntext("a; b");\n`).map((x) => x.primitive)).toEqual(["text"]);
  });
});

describe("nameObjects", () => {
  it("names objects by module, then colour and shape, then shape", () => {
    const parts = [{ color: NAMED.steelblue, is2d: false }, { color: NAMED.lightgray, is2d: false }];
    expect(nameObjects(parts, ENCLOSURE, resolve).map((o) => [o.name, o.line])).toEqual([["shell", 14], ["lid_part", 15]]);
    expect(nameObjects([{ color: [1, 0, 0, 1], is2d: false }, { color: null, is2d: false }, { color: null, is2d: false }], `color("red") cube(1);\ncube(2);\ncube(3);`, resolve).map((o) => o.name))
      .toEqual(["red cube", "cube", "cube 2"]);
  });
  it("skips an if that made nothing, matching the colours", () => {
    const parts = [{ color: NAMED.steelblue, is2d: false }];
    expect(nameObjects(parts, `if (a) color("lightgray") lid();\ncolor("steelblue") shell();`, resolve).map((o) => o.name)).toEqual(["shell"]);
  });
  it("keeps plain names when the pairing is not certain", () => {
    expect(nameObjects([{ color: null, is2d: false }, { color: null, is2d: true }], `cube(1);`, resolve).map((o) => o.name)).toEqual(["Body 1", "Sketch 2"]);
    expect(nameObjects([{ color: [0, 0.6, 0, 1], is2d: false }], ``, resolve).map((o) => o.name)).toEqual(["green body"]);
  });
  it("counts only the ! statement when there is one", () => {
    expect(pairStatements([{ color: null, is2d: false }], topLevelStatements(`cube(1);\n!sphere(1);`), resolve)?.map((s) => s?.primitive)).toEqual(["sphere"]);
  });
  it("puts colours in words", () => {
    expect([colourWord([1, 0, 0]), colourWord([0.5, 0.5, 0.5]), colourWord([0.1, 0.2, 0.9]), colourWord([1, 1, 1])]).toEqual(["red", "grey", "blue", "white"]);
  });
});

describe("applyOverrides", () => {
  it("formats values as OpenSCAD code", () => {
    expect([formatScadValue(12.5), formatScadValue(0.1 + 0.2), formatScadValue(true), formatScadValue('a "b"'), formatScadValue([1, 2, 3])]).toEqual(["12.5", "0.3", "true", '"a \\"b\\""', "[1, 2, 3]"]);
  });
  it("writes the values and keeps the control comments", () => {
    const r = applyOverrides(ENCLOSURE, { width: 80, lid: "none", $fn: 24 });
    expect(r.applied.sort()).toEqual(["$fn", "lid", "width"]);
    expect(r.missing).toEqual([]);
    expect(r.source).toContain("width = 80; // [30:2:120]");
    expect(r.source).toContain('lid = "none"; // [separate, none]');
    expect(r.source).toContain("$fn = 24;");
    expect(r.source).toContain('if (lid == "separate")');
  });
  it("leaves assignments inside modules and comments alone, and reports what it could not write", () => {
    const src = `// width = 1;\nmodule m() { width = 2; }\nwidth=[1, 2]; // [vector]\n`;
    const r = applyOverrides(src, { width: [3, 4], depth: 5 });
    expect(r.source).toBe(`// width = 1;\nmodule m() { width = 2; }\nwidth=[3, 4]; // [vector]\n`);
    expect(r.missing).toEqual(["depth"]);
    expect(findAssignment("widths = 1;", "width")).toBeNull();
  });
  it("puts back the values it wrote and keeps edits made since", () => {
    const before = valueTexts(ENCLOSURE, ["width", "lid"]);
    expect(before).toEqual({ width: "60", lid: '"separate"' });
    const applied = applyOverrides(ENCLOSURE, { width: 80, lid: "none" }).source.replace("wall = 2;", "wall = 3;");
    const undone = writeValueTexts(applied, before);
    expect(undone).toContain("width = 60;");
    expect(undone).toContain('lid = "separate";');
    expect(undone).toContain("wall = 3;");
  });
  it("handles comments inside assignments, include/use directives before assignments, and control-char string escaping", () => {
    expect(formatScadValue("line1\nline2\r\t\"x\"")).toBe('"line1\\nline2\\r\\t\\"x\\""');

    const withInclude = `include <lib.scad>\nwidth = 10;\nuse <other.scad>\nheight = 20;\n`;
    const rInc = applyOverrides(withInclude, { width: 42, height: 84 });
    expect(rInc.applied.sort()).toEqual(["height", "width"]);
    expect(rInc.source).toBe(`include <lib.scad>\nwidth = 42;\nuse <other.scad>\nheight = 84;\n`);

    const withComments = `a = 10 /* ; comment */ + 2;\nb = "ok" // " fake quote\n;\n`;
    const rCom = applyOverrides(withComments, { a: 99, b: "done" });
    expect(rCom.applied.sort()).toEqual(["a", "b"]);
    expect(rCom.source).toBe(`a = 99;\nb = "done"\n;\n`);
  });
});

describe("console lines", () => {
  const lines = consoleLines({
    diagnostics: [{ severity: "warning", message: "unknown variable", line: 3 }, { severity: "error", message: "syntax error", line: 7 }],
    warnings: ["Object may not be a valid 2-manifold, line 12"],
    echoes: ["width = 60"],
  });
  it("puts errors first and keeps the code line", () => {
    expect(lines.map((l) => [l.kind, l.line])).toEqual([["error", 7], ["warning", 3], ["warning", 12], ["echo", null]]);
    expect(countKinds(lines)).toEqual({ all: 4, error: 1, warning: 2, echo: 1 });
    expect(consoleText(lines[0])).toBe("ERROR: syntax error (line 7)");
  });
  it("filters by kind and text", () => {
    expect(filterConsole(lines, "warning", "").length).toBe(2);
    expect(filterConsole(lines, "all", "WIDTH").map((l) => l.kind)).toEqual(["echo"]);
    expect(filterConsole(lines, "error", "manifold")).toEqual([]);
  });
});

describe("tab state", () => {
  it("keeps the Customizer values per session and tab", () => {
    const a = {}, b = {};
    writeTabState(a, "t1", { overrides: { width: 3 } });
    writeTabState(a, "t1", { hidden: ["obj0"] });
    expect(readTabState(a, "t1")).toEqual({ overrides: { width: 3 }, hidden: ["obj0"] });
    expect(readTabState(a, "t2").overrides).toEqual({});
    expect(readTabState(b, "t1").overrides).toEqual({});
  });
  it("isolates uploaded file metadata per session and tab", () => {
    const a = {}, b = {};
    const f1 = new Uint8Array([1, 2, 3]);
    writeTabUploads(a, "t1", new Map([["a.dxf", f1]]));
    expect(readTabUploads(a, "t1").get("a.dxf")).toBe(f1);
    expect(readTabUploads(a, "t2").size).toBe(0);
    expect(readTabUploads(b, "t1").size).toBe(0);
  });
});
