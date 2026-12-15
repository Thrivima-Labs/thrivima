/**
 * The OpenSCAD assistant through the real agent loop and the real
 * interpreter (gc-wasm + Manifold, as the tab's worker runs them): one
 * commit per request, edits that break the program are not kept, Stop and
 * edits by the user leave the code alone, view-only refuses changes.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { CsgEvaluator, evaluateScad, loadKernels, type Manifold3D } from "@graphicad/geometry";
import type { EvaluateResult } from "../../../kernel/protocol";
import { runAgent } from "../loop";
import { scriptedModel, type ScriptTurn } from "../scripted";
import { lineChange, outline, renderReport, scadChangeSummary, scadWorkspace, type ScadAgentHost } from "./workspace";

let M: Manifold3D;
// The web app's tsconfig has no Node types; vitest runs in Node (as fakeStudio.ts does).
const NODE_FS: string = "node:fs";
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ NODE_FS)) as { readFileSync(path: URL): Uint8Array<ArrayBuffer> };
  M = await loadKernels({ gcWasm: fs.readFileSync(new URL("../../../../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
});

function evaluate(src: string, overrides: Record<string, unknown> = {}): EvaluateResult {
  const ev = evaluateScad(src, { preview: true, overrides });
  const csg = new CsgEvaluator(M, ev);
  const parts = ev.ok ? csg.parts(ev.root) : [];
  return { parts, echoes: ev.echoes, diagnostics: ev.diagnostics, params: ev.params, warnings: csg.warnings.map((w) => w.message), ok: ev.ok, timings: { interpret: 0, geometry: 0 } };
}

function fakeTab(initial = "", opts: { readOnly?: boolean } = {}) {
  const state = { source: initial, commits: [] as { source: string; label: string }[], previews: [] as (string | null)[] };
  const host: ScadAgentHost = {
    tabId: "scad1",
    tabName: () => "Bracket",
    source: () => state.source,
    readOnlyReason: () => (opts.readOnly ? "This document is view only." : null),
    evaluate: async (src) => evaluate(src),
    commit: (source, label) => {
      state.source = source;
      state.commits.push({ source, label });
      return true;
    },
    showPreview: (p) => state.previews.push(p ? p.source : null),
  };
  return { host, state };
}

const run = (tab: ReturnType<typeof fakeTab>, turns: ScriptTurn[], prompt = "go", signal?: AbortSignal) =>
  runAgent({ workspace: scadWorkspace(tab.host), model: scriptedModel(turns), history: [], prompt, signal });

const PLATE = `width = 60; // [20:200]
depth = 40;
height = 10;

difference() {
  cube([width, depth, height]);
  for (x = [6, width - 6], y = [6, depth - 6])
    translate([x, y, -1]) cylinder(d = 5.5, h = height + 2, $fn = 32);
}
`;

describe("the OpenSCAD assistant", () => {
  it("writes a program into an empty tab: rendered, measured, one commit", async () => {
    const tab = fakeTab();
    const out = await run(tab, [
      { calls: [{ name: "write_code", args: { code: PLATE } }] },
      { say: "Wrote a 60 × 40 × 10 mm plate with four M5 holes." },
    ]);
    expect(out.rolledBack).toBeUndefined();
    expect(out.steps.map((s) => [s.title, s.status])).toEqual([["Write the code", "ok"]]);
    expect(tab.state.commits).toHaveLength(1);
    expect(tab.state.source).toBe(PLATE);
    expect(out.changes?.title).toBe("Assistant: wrote the OpenSCAD code (10 lines)");
    expect(tab.state.commits[0].label).toBe(out.changes?.title);
    const r = evaluate(PLATE);
    const report = renderReport(r, PLATE) as { rendered: boolean; overall: { size_mm: number[] }; customizer: { name: string }[] };
    expect(report.rendered).toBe(true);
    expect(report.overall.size_mm).toEqual([60, 40, 10]);
    expect(report.customizer.map((p) => p.name)).toContain("width");
  });

  it("edits exact text, refuses ambiguous and missing text, and commits once with the changed lines", async () => {
    const tab = fakeTab(PLATE);
    const out = await run(tab, [
      { calls: [{ name: "edit_code", args: { old_text: "6", new_text: "8" } }] },
      { calls: [{ name: "edit_code", args: { old_text: "height = 12;", new_text: "height = 8;" } }] },
      { calls: [{ name: "edit_code", args: { old_text: "height = 10;", new_text: "height = 8;" } }] },
      { calls: [{ name: "render" }] },
      { say: "The plate is 8 mm thick now." },
    ]);
    expect(out.steps.map((s) => s.status)).toEqual(["error", "error", "ok", "ok"]);
    expect(out.steps[0].detail).toMatch(/occurs \d+ times \(lines/);
    expect(out.steps[1].detail).toMatch(/not found.*line 3/);
    expect(tab.state.commits).toHaveLength(1);
    expect(tab.state.source).toBe(PLATE.replace("height = 10;", "height = 8;"));
    expect(out.changes?.title).toBe("Assistant: edited the OpenSCAD code (+1 −1 lines)");
    expect(out.changes?.line).toBe(3);
    expect(out.changes?.items[0]).toMatchObject({ verb: "changed", name: "Line 3", detail: "+1 −1" });
  });

  it("does not keep an edit that breaks the program, and says why", async () => {
    const tab = fakeTab(PLATE);
    const out = await run(tab, [
      { calls: [{ name: "edit_code", args: { old_text: "cube([width, depth, height]);", new_text: "cube([width, depth, height];" } }] },
      { calls: [{ name: "insert_code", args: { code: "translate([0, 0, height]) cube([width, 4, 20]);" } }] },
      { say: "Added a 20 mm back wall." },
    ]);
    expect(out.steps.map((s) => s.status)).toEqual(["error", "ok"]);
    expect(out.steps[0].detail).toMatch(/was not kept: the program no longer renders\. line \d+/);
    expect(tab.state.commits).toHaveLength(1);
    expect(tab.state.source).toContain("cube([width, depth, height]);");
    expect(tab.state.source.trimEnd().endsWith("translate([0, 0, height]) cube([width, 4, 20]);")).toBe(true);
    // The preview followed the kept edit.
    expect(tab.state.previews.at(-1)).toBe(tab.state.source);
  });

  it("after four failed edits in a row keeps the edit that worked, and offers Continue", async () => {
    const tab = fakeTab(PLATE);
    const bad = { calls: [{ name: "edit_code", args: { old_text: "no such text", new_text: "x" } }] };
    const out = await run(tab, [
      { calls: [{ name: "edit_code", args: { old_text: "depth = 40;", new_text: "depth = 50;" } }] },
      bad, bad, bad, bad,
      { say: "unreachable" },
    ]);
    expect(out.rolledBack).toBeUndefined();
    expect(out.stoppedByLimit).toBe(true);
    expect(out.reply).toMatch(/kept failing \(4 attempts in a row\)/);
    expect(tab.state.commits).toHaveLength(1);
    expect(tab.state.source).toBe(PLATE.replace("depth = 40;", "depth = 50;"));
  });

  it("keeps nothing after four failed edits when none worked", async () => {
    const tab = fakeTab(PLATE);
    const bad = { calls: [{ name: "edit_code", args: { old_text: "no such text", new_text: "x" } }] };
    const out = await run(tab, [bad, bad, bad, bad, { say: "unreachable" }]);
    expect(out.rolledBack).toMatch(/kept failing \(4 attempts in a row\)/);
    expect(tab.state.commits).toHaveLength(0);
    expect(tab.state.source).toBe(PLATE);
    expect(tab.state.previews.at(-1)).toBeNull();
  });

  it("stops when the user edits the code while it works, keeping nothing", async () => {
    const tab2 = fakeTab(PLATE);
    const turns: ScriptTurn[] = [
      { calls: [{ name: "edit_code", args: { old_text: "depth = 40;", new_text: "depth = 50;" } }] },
      { calls: [{ name: "read_code" }] },
      { say: "unreachable" },
    ];
    const model = scriptedModel(turns);
    let turn = 0;
    const out2 = await runAgent({
      workspace: scadWorkspace(tab2.host),
      model: async (req) => {
        // The user types between the assistant's first and second turn.
        if (turn++ === 1) tab2.state.source = PLATE.replace("width = 60;", "width = 70;");
        return model(req);
      },
      history: [],
      prompt: "go",
    });
    expect(out2.rolledBack).toMatch(/edited while the assistant worked/);
    expect(tab2.state.commits).toHaveLength(0);
    expect(tab2.state.source).toContain("width = 70;");
  });

  it("answers but does not edit a view-only document", async () => {
    const tab = fakeTab(PLATE, { readOnly: true });
    const out = await run(tab, [
      { calls: [{ name: "write_code", args: { code: "cube(1);" } }] },
      { calls: [{ name: "render" }] },
      { say: "It is a 60 × 40 × 10 mm plate." },
    ]);
    expect(out.steps.map((s) => s.status)).toEqual(["error", "ok"]);
    expect(out.steps[0].detail).toMatch(/view only/);
    expect(tab.state.commits).toHaveLength(0);
    expect(out.changes).toBeNull();
  });

  it("puts a short program in the context with line numbers, and a long one as an outline", async () => {
    const short = scadWorkspace(fakeTab(PLATE).host)({ allowDestructive: () => false }) as { context(p: string): string };
    expect(short.context("hi")).toContain('   3| height = 10;');
    const long = Array.from({ length: 400 }, (_, i) => `v${i} = ${i};`).join("\n") + "\nmodule lid() { cube(1); }\nlid();\n";
    const ctx = (scadWorkspace(fakeTab(long).host)({ allowDestructive: () => false }) as { context(p: string): string }).context("hi");
    expect(ctx).toContain("401: module lid");
    expect(ctx).toContain("read_code");
    expect(ctx).not.toContain("| v399");
  });
});

describe("helpers", () => {
  it("finds the changed block between two programs", () => {
    expect(lineChange("a\nb\nc", "a\nb\nc")).toBeNull();
    expect(lineChange("a\nb\nc", "a\nB\nc")).toEqual({ from: 2, to: 2, added: 1, removed: 1 });
    expect(lineChange("a\nc", "a\nb1\nb2\nc")).toEqual({ from: 2, to: 3, added: 2, removed: 0 });
    expect(lineChange("a\nb\nc", "a\nc")).toEqual({ from: 2, to: 2, added: 0, removed: 1 });
    expect(scadChangeSummary("a\nb\nc", "a\nc")?.items[0].name).toBe("Line 2");
  });

  it("outlines modules, functions and top-level variables", () => {
    expect(outline("w = 1;\nmodule box(s) {\n  cube(s);\n}\nfunction f(x) = x;\n")).toEqual(["1: w =", "2: module box", "5: function f"]);
  });
});
