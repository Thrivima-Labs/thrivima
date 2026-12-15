import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { runTool, type ToolDef } from "../engine";
import { pageCount } from "./pdf";
import { manufactureTools, type ManufactureHost } from "./tools";
import { assembly, boxBody, doc, instance, sheetBody, studio } from "./testkit";

function host() {
  const writes = new Map<string, Uint8Array>();
  const s = studio("ps1", "Chassis", [sheetBody("b1", "Side plate", 400, 300, 2, [{ x: 50, y: 50, r: 10 }]), sheetBody("b2", "Gusset", 80, 40, 3), boxBody("scr", "Socket Head Screw ISO 4762 - M3 x 8", 3, 3, 8), boxBody("blk", "Block", 40, 30, 20)], { b2: { name: "Gusset", material: "Aluminium 6061" } });
  const a = assembly("a1", "Robot", [instance("i1", "S1", "ps1", "b1"), instance("i2", "S2", "ps1", "b1"), instance("i4", "G", "ps1", "b2"), instance("s1", "Screw 1", "ps1", "scr")], { e1: { id: "e1", instances: ["s1"], translate: [0, 0, 40], order: "a" }, e2: { id: "e2", instances: ["i4"], translate: [0, 0, 20], order: "b" } });
  const h: ManufactureHost = {
    load: async () => doc([s], [a]),
    writeFile: (p, b) => (writes.set(p, b), p),
    deflate: (b) => deflateSync(b),
    now: () => new Date("2026-02-03T04:05:06Z"),
  };
  const tools = new Map(manufactureTools(h).map((t) => [t.name, t] as const));
  const run = (name: string, args: unknown) => runTool({}, tools.get(name) as ToolDef, args);
  return { run, writes, tools };
}

describe("manufacturing tools", () => {
  it("registers the seven tools, none of which changes the document", () => {
    const { tools } = host();
    expect([...tools.keys()]).toEqual(["cut_list", "nest_sheets", "frame_cut_list", "print_check", "instructions_pdf", "cut_preflight", "estimate_cost"]);
    expect([...tools.values()].some((t) => t.mutates)).toBe(false);
  });

  it("validates arguments before running: unknown names, bad types and ranges are refused", async () => {
    const { run } = host();
    expect(await run("nest_sheets", { sheet: [1000] })).toMatchObject({ ok: false, error: expect.stringMatching(/sheet.*at least 2/) });
    expect(await run("nest_sheets", { sheeet: [1000, 1000] })).toMatchObject({ ok: false });
    expect(await run("print_check", { printer: "nope" })).toMatchObject({ ok: false, error: expect.stringMatching(/printer/) });
    expect(await run("print_check", { infill: 140 })).toMatchObject({ ok: false });
    expect(await run("instructions_pdf", { direction: "sideways" })).toMatchObject({ ok: false });
    expect(await run("cut_list", { path: "" })).toMatchObject({ ok: false });
  });

  it("cut_list returns rows, totals and CSV; path writes it; dry_run does not", async () => {
    const { run, writes } = host();
    const r = await run("cut_list", {});
    expect(r.ok).toBe(true);
    expect((r.rows as { name: string; quantity: number }[]).map((x) => [x.name, x.quantity])).toEqual([["Side plate", 2], ["Gusset", 1]]);
    expect(String(r.csv).split("\n")[0]).toMatch(/^Item,Name,Material/);
    expect((r.skipped as { name: string }[]).map((x) => x.name)).toEqual(expect.arrayContaining(["Block"]));
    const dry = await run("cut_list", { path: "/out/cut.csv", dry_run: true });
    expect(dry).toMatchObject({ ok: true, dry_run: true, would_write: "/out/cut.csv" });
    expect(writes.size).toBe(0);
    const real = await run("cut_list", { path: "/out/cut.csv" });
    expect(real).toMatchObject({ ok: true, written: "/out/cut.csv" });
    expect(new TextDecoder().decode(writes.get("/out/cut.csv"))).toBe(String(r.csv));
  });

  it("nest_sheets reports sheets and utilisation, writes a folder, and the manifest matches the files", async () => {
    const { run, writes } = host();
    const dry = await run("nest_sheets", { sheet: [1000, 700], dir: "/job", dry_run: true });
    expect(dry).toMatchObject({ ok: true, dry_run: true });
    expect(writes.size).toBe(0);
    expect((dry.totals as { sheets: number }).sheets).toBe(2);
    const r = await run("nest_sheets", { sheet: [1000, 700], dir: "/job" });
    expect(r.ok).toBe(true);
    expect([...writes.keys()].sort()).toEqual((r.files as { path: string }[]).map((f) => `/job/${f.path}`).sort());
    const manifest = JSON.parse(new TextDecoder().decode(writes.get("/job/manifest.json")));
    expect(manifest.generated).toBe("2026-02-03T04:05:06.000Z");
    expect(manifest.sheets.map((s: { file: string }) => `/job/${s.file}`).every((p: string) => writes.has(p))).toBe(true);
    expect((r.sheets as { utilisation: string }[])[0].utilisation).toMatch(/^\d+(\.\d)? %$/);
    expect(await run("nest_sheets", {})).toMatchObject({ ok: true, note: expect.stringMatching(/Nothing was written/) });
  });

  it("print_check and frame_cut_list answer read-only", async () => {
    const { run } = host();
    const p = await run("print_check", { printer: "mini", parts: ["Block"] });
    expect(p.ok).toBe(true);
    expect((p.parts as { name: string }[]).map((x) => x.name)).toEqual(["Block"]);
    expect(p.summary).toHaveLength(1);
    const f = await run("frame_cut_list", {});
    expect(f).toMatchObject({ ok: true, rows: [], hardware: { recorded: false } });
    expect((f.warnings as string[]).join(" ")).toMatch(/No frame members/);
  });

  it("instructions_pdf: dry_run lists the pages, a path writes a PDF with one page per step", async () => {
    const { run, writes } = host();
    const dry = await run("instructions_pdf", { dry_run: true, path: "/x.pdf" });
    expect(dry).toMatchObject({ ok: true, dry_run: true, pages: 2, would_write: "/x.pdf" });
    expect(writes.size).toBe(0);
    const r = await run("instructions_pdf", { path: "/x.pdf" });
    expect(r).toMatchObject({ ok: true, pages: 2, written: "/x.pdf" });
    expect(pageCount(writes.get("/x.pdf")!)).toBe(2);
    expect((r.steps as { fasteners: string[] }[])[1].fasteners).toEqual(["1 × M3 × 8 socket head screw"]);
    const noSteps = await run("instructions_pdf", { assembly: "Nope" });
    expect(noSteps).toMatchObject({ ok: false, error: expect.stringMatching(/No assembly "Nope"/) });
  });
});
