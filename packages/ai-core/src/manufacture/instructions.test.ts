import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import type { ExplodeStep } from "../assembly";
import { instance, assembly, boxBody, doc, studio } from "./testkit";
import { axisText, buildSteps, type InstructionStep } from "./instructions";
import { instructionsPdf, prepareInstructions } from "./instructionsPdf";
import { pageCount } from "./pdf";
import { render } from "./raster";

const steps: Record<string, ExplodeStep> = {
  e1: { id: "e1", instances: ["scr1", "scr2"], translate: [0, 0, 50], order: "a" },
  e2: { id: "e2", instances: ["cover"], translate: [0, 0, 30], order: "b" },
  e3: { id: "e3", instances: ["brk"], translate: [0, 0, 20], order: "c" },
};

function fixture() {
  const s = studio("ps1", "Parts", [boxBody("base", "Base", 100, 100, 10), boxBody("brk", "Bracket", 40, 40, 10), boxBody("cover", "Cover", 100, 100, 5), boxBody("scr", "Socket Head Screw ISO 4762 - M3 x 8", 3, 3, 8), boxBody("nut", "Hex Nut ISO 4032 - M3", 5, 5, 3)], { base: { name: "Base plate" } });
  const a = assembly("a1", "Robot", [instance("base1", "Base plate", "ps1", "base"), instance("brk", "Bracket 1", "ps1", "brk"), instance("cover", "Cover", "ps1", "cover"), instance("scr1", "Screw 1", "ps1", "scr"), instance("scr2", "Screw 2", "ps1", "scr"), instance("nut1", "Nut 1", "ps1", "nut")], steps);
  // The nut is joined to the first screw by a mate (through their connectors).
  a.data.connectors = { c1: { id: "c1", instance: "scr1", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] }, c2: { id: "c2", instance: "nut1", origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } };
  a.data.mates = { m1: { id: "m1", name: "Fasten", kind: "fastened", a: "c1", b: "c2", offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } };
  // Place the instances apart so the pictures show something.
  a.data.instances.brk.transform = [1, 0, 0, 30, 0, 1, 0, 30, 0, 0, 1, 10, 0, 0, 0, 1];
  a.data.instances.cover.transform = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 20, 0, 0, 0, 1];
  a.data.instances.scr1.transform = [1, 0, 0, 10, 0, 1, 0, 10, 0, 0, 1, 25, 0, 0, 0, 1];
  a.data.instances.scr2.transform = [1, 0, 0, 80, 0, 1, 0, 80, 0, 0, 1, 25, 0, 0, 0, 1];
  return doc([s], [a]);
}

const plan = (d = fixture(), o = {}) => {
  const p = buildSteps(d, o);
  if ("error" in p) throw new Error(p.error);
  return p;
};
const titles = (s: InstructionStep[]) => s.map((x) => x.title);

describe("instruction steps", () => {
  it("runs the explode steps backwards to build, one page per step, with names and quantities", () => {
    const p = plan();
    expect(p.steps).toHaveLength(3);
    expect(titles(p.steps)).toEqual(["Install Bracket", "Install Cover", "Install 2 × M3 × 8 socket head screw"]);
    expect(p.steps.map((s) => [s.number, s.of, s.step_id])).toEqual([[1, 3, "e3"], [2, 3, "e2"], [3, 3, "e1"]]);
    expect(p.steps[0].parts).toEqual([{ name: "Bracket", quantity: 1, instances: ["brk"] }]);
    expect(p.steps[0].motion).toBe("20 mm along −Z into place");
    expect(p.base.sort()).toEqual(["base1", "nut1"]);
  });

  it("names a step after the list folders it moves whole, then the parts outside them", () => {
    const d = fixture();
    const a = d.assemblies[0].data;
    a.folders = { top: { id: "top", name: "Lid" }, f1: { id: "f1", name: "Cover kit", parent: "top" }, f2: { id: "f2", name: "Cover kit (1)", parent: "top" } };
    a.instances.cover.folder = "f1";
    a.instances.scr1.folder = "f2";
    a.explode_steps = { e1: { id: "e1", instances: ["cover", "scr1"], translate: [0, 0, 30], order: "a" }, e2: { id: "e2", instances: ["cover", "scr1", "scr2"], translate: [0, 0, 10], order: "b" }, e3: { id: "e3", instances: ["cover", "brk"], translate: [0, 0, 5], order: "c" } };
    // Lid is all of it, so its kits are not named; the second screw is outside any folder. In e3 the Lid's other
    // kit takes no part, so only the kit that moves is named.
    expect(titles(plan(d).steps)).toEqual(["Install Cover kit, Bracket", "Install Lid, M3 × 8 socket head screw", "Install Lid"]);
    a.folders = { f1: { id: "f1", name: "Cover kit RS-25" }, f2: { id: "f2", name: "Cover kit RS-25 (1) 2" } };
    a.instances.scr1.folder = "f2";
    expect(titles(plan(d).steps)[2]).toBe("Install 2 × Cover kit RS-25");
  });

  it("keeps a part built onto a sub-assembly in the picture until the sub-assembly goes in with it", () => {
    const d = fixture();
    // Explode order: the cover lifts off with its screws (e1), the bracket comes off (e2), the screws come off the lifted cover (e3).
    d.assemblies[0].data.explode_steps = {
      e1: { id: "e1", instances: ["cover", "scr1", "scr2"], translate: [0, 0, 40], order: "a" },
      e2: { id: "e2", instances: ["brk"], translate: [0, 0, 20], order: "b" },
      e3: { id: "e3", instances: ["scr1", "scr2"], translate: [0, 0, 20], order: "c" },
    };
    const [screws, bracket, lid] = plan(d).steps;
    expect(screws.state).toMatchObject({ scr1: "moving", brk: "hidden", base1: "base" });
    // The screws are in (on the lifted cover): they stay in the picture while the bracket goes on, 40 mm up.
    expect(bracket.state).toMatchObject({ brk: "moving", scr1: "installed", scr2: "installed" });
    expect(bracket.offsets.scr1).toEqual([0, 0, 40]);
    expect(lid.state).toMatchObject({ cover: "moving", scr1: "moving", brk: "installed" });
  });

  it("names a step after a folder whose other parts are not in yet", () => {
    const d = fixture();
    const a = d.assemblies[0].data;
    a.folders = { lid: { id: "lid", name: "Lid" } };
    for (const id of ["cover", "scr1", "scr2"]) a.instances[id].folder = "lid";
    // The cover goes on first; its screws come after it (they come off first).
    a.explode_steps = { e1: { id: "e1", instances: ["scr1", "scr2"], translate: [0, 0, 10], order: "a" }, e2: { id: "e2", instances: ["cover"], translate: [0, 0, 30], order: "b" } };
    // Then the screws go into a cover already in place: they are named, not the Lid again.
    expect(titles(plan(d).steps)).toEqual(["Install Lid", "Install 2 × M3 × 8 socket head screw"]);
  });

  it("keeps a long fastener list above the page footer", () => {
    const n = 30;
    // A full parts table above it: 15 different brackets.
    const bodies = [boxBody("base", "Base", 100, 100, 10), ...Array.from({ length: n }, (_, k) => boxBody(`s${k}`, `Socket Head Screw ISO 4762 - M3 x ${k + 4}`, 3, 3, k + 4)), ...Array.from({ length: 15 }, (_, k) => boxBody(`p${k}`, `Bracket ${String.fromCharCode(65 + k)}`, 10, 10, 2))];
    const insts = [instance("b", "Base", "ps1", "base"), ...Array.from({ length: n }, (_, k) => instance(`i${k}`, `Screw ${k}`, "ps1", `s${k}`)), ...Array.from({ length: 15 }, (_, k) => instance(`q${k}`, `Bracket ${String.fromCharCode(65 + k)}`, "ps1", `p${k}`))];
    const a = assembly("a1", "Box", insts, { e1: { id: "e1", instances: insts.slice(1).map((i) => i.id), translate: [0, 0, 40], order: "a" } });
    const p = prepareInstructions(doc([studio("ps1", "Parts", bodies)], [a]), { picture: [90, 62] });
    if ("error" in p) throw new Error(p.error);
    const page = p.page(0);
    const footer = page.texts.find((t) => /^page 1 of 1$/.test(t.text))!.y;
    const body = page.texts.filter((t) => t.y !== footer);
    expect(Math.min(...body.map((t) => t.y))).toBeGreaterThan(footer + 10);
    expect(body.filter((t) => /^and \d+ more$/.test(t.text))).toHaveLength(2);
  });

  it("lists the fasteners involved: those that move, and those joined to a part that does", () => {
    const last = plan().steps[2];
    expect(last.parts).toEqual([]);
    expect(last.fasteners.map((f) => [f.name, f.quantity, f.via])).toEqual([["M3 × 8 socket head screw", 2, "moves"], ["M3 hex nut", 1, "mated"]]);
    expect(plan().steps[0].fasteners).toEqual([]);
  });

  it("draws the exploded state each page starts from: moving parts out, later ones absent, earlier ones home", () => {
    const [bracket, cover, screws] = plan().steps;
    // Page 1: the bracket is out by its own 20 mm; the cover and screws are not in yet.
    expect(bracket.state).toMatchObject({ brk: "moving", cover: "hidden", scr1: "hidden", scr2: "hidden", base1: "base" });
    expect(bracket.offsets.brk).toEqual([0, 0, 20]);
    expect(bracket.arrows[0]).toEqual({ instance: "brk", from: [0, 0, 20], to: [0, 0, 0] });
    // Page 2: the bracket is in, the cover is 30 mm out.
    expect(cover.state).toMatchObject({ brk: "installed", cover: "moving", scr1: "hidden" });
    expect(cover.offsets.brk).toEqual([0, 0, 0]);
    expect(cover.offsets.cover).toEqual([0, 0, 30]);
    // Page 3: both are in; the screws are 50 mm out.
    expect(screws.state).toMatchObject({ brk: "installed", cover: "installed", scr1: "moving", scr2: "moving", nut1: "base" });
    expect(screws.offsets.scr1).toEqual([0, 0, 50]);
  });

  it("disassembly follows the explode steps in order, from the state before each", () => {
    const p = plan(fixture(), { direction: "disassemble" });
    expect(titles(p.steps)).toEqual(["Remove 2 × M3 × 8 socket head screw", "Remove Cover", "Remove Bracket"]);
    expect(p.steps[0].offsets.scr1).toEqual([0, 0, 0]);
    expect(p.steps[0].arrows[0]).toEqual({ instance: "scr1", from: [0, 0, 0], to: [0, 0, 50] });
    expect(p.steps[1].offsets.scr1).toEqual([0, 0, 50]);
    expect(p.steps[1].state.scr1).toBe("hidden");
    expect(p.steps[0].motion).toBe("50 mm along +Z out");
  });

  it("follows the order keys, not the ids, and skips suppressed and unknown instances with a warning", () => {
    const d = fixture();
    const a = d.assemblies[0];
    a.data.explode_steps = { z: { id: "z", instances: ["brk"], translate: [0, 0, 20], order: "a" }, y: { id: "y", instances: ["cover", "ghost"], translate: [0, 0, 30], order: "b" } };
    a.data.instances.cover.suppressed = false;
    const p = plan(d);
    expect(p.steps.map((s) => s.step_id)).toEqual(["y", "z"]);
    expect(p.warnings.join(" ")).toMatch(/ghost/);
    a.data.instances.brk.suppressed = true;
    expect(plan(d).steps[1].notes.join(" ")).toMatch(/nothing moves/);
  });

  it("explains what is missing", () => {
    const d = fixture();
    expect(buildSteps(doc([], []))).toEqual({ error: expect.stringMatching(/no assembly/) });
    d.assemblies[0].data.explode_steps = {};
    expect(buildSteps(d)).toEqual({ error: expect.stringMatching(/no explode steps/) });
    expect(buildSteps(fixture(), { assembly: "Nope" })).toEqual({ error: expect.stringMatching(/No assembly "Nope"/) });
    expect(axisText([0, -3, 0])).toBe("−Y");
    expect(axisText([1, 0, 1])).toBe("(0.71, 0, 0.71)");
  });
});

describe("instruction PDF", () => {
  it("has one page per step, deflated or run-length coded", () => {
    const d = fixture();
    const a = instructionsPdf(d, { date: "2026-01-01", picture: [300, 200], deflate: (b) => deflateSync(b) });
    if ("error" in a) throw new Error(a.error);
    expect(a.pages).toBe(3);
    expect(pageCount(a.pdf)).toBe(3);
    const head = Buffer.from(a.pdf.slice(0, 8)).toString("latin1");
    expect(head).toMatch(/^%PDF-1\.4/);
    const text = Buffer.from(a.pdf).toString("latin1");
    expect(text).toContain("/Count 3");
    expect(text).toContain("/FlateDecode");
    expect(text).toMatch(/%%EOF\s*$/);
    // The text is there: the step title as hex in the content stream.
    expect(text).toContain(Buffer.from("Install Bracket", "latin1").toString("hex"));
    const b = instructionsPdf(d, { date: "2026-01-01", picture: [300, 200] });
    if ("error" in b) throw new Error(b.error);
    expect(pageCount(b.pdf)).toBe(3);
    expect(Buffer.from(b.pdf).toString("latin1")).toContain("/RunLengthDecode");
    // Deterministic for a given date.
    const c = instructionsPdf(d, { date: "2026-01-01", picture: [300, 200] });
    if ("error" in c) throw new Error(c.error);
    expect(Buffer.from(c.pdf).equals(Buffer.from(b.pdf))).toBe(true);
  });

  it("refuses without geometry, and says so", () => {
    const d = fixture();
    d.studios[0].regen = null;
    const r = instructionsPdf(d);
    expect(r).toEqual({ error: expect.stringMatching(/no geometry to draw/) });
  });

  it("the renderer draws the moving part in its colour, in front of what is behind it, and nothing outside the frame", () => {
    const b = boxBody("x", "x", 10, 10, 10);
    const bounds = { min: [0, 0, 0] as [number, number, number], max: [10, 10, 30] as [number, number, number] };
    const t = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const img = render([{ positions: b.mesh!.positions, indices: b.mesh!.indices, transform: t, offset: [0, 0, 0], color: [236, 120, 20] }, { positions: b.mesh!.positions, indices: b.mesh!.indices, transform: t, offset: [0, 0, 20], color: [37, 99, 235] }], { width: 120, height: 120, bounds });
    let orange = 0, blue = 0, white = 0;
    for (let i = 0; i < img.rgb.length; i += 3) {
      const [r, g, bl] = [img.rgb[i], img.rgb[i + 1], img.rgb[i + 2]];
      if (r > 150 && g > 60 && g < 150 && bl < 60) orange++;
      else if (bl > 120 && r < 90) blue++;
      else if (r > 250 && g > 250 && bl > 250) white++;
    }
    expect(orange).toBeGreaterThan(150);
    expect(blue).toBeGreaterThan(150);
    expect(white).toBeGreaterThan(120 * 120 * 0.4);
    expect(img.rgb).toHaveLength(120 * 120 * 3);
  });
});
