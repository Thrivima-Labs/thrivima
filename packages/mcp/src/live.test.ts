/**
 * Live smoke test: the real `graphicad-mcp` binary over stdio against a real
 * gc-server (GC_LIVE_URL, default http://127.0.0.1:8080), with a throwaway
 * user and personal access token. Skipped when no server answers.
 * The plate scenario is checked on the exact kernel's geometry.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const URL_ = process.env.GC_LIVE_URL ?? "http://127.0.0.1:8080";
const up = await fetch(`${URL_}/api/health`).then((r) => r.ok, () => false);

let client: Client;
type Result = Record<string, unknown> & { ok: boolean };

async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse((r.content as { text: string }[])[0].text) as Result;
}

describe.skipIf(!up)("live: graphicad-mcp against gc-server", () => {
  beforeAll(async () => {
    const email = `mcp-smoke-${Date.now()}${Math.floor(Math.random() * 1e4)}@example.com`;
    const reg = await fetch(`${URL_}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "MCP smoke", email, password: "mcp-smoke-password" }) });
    expect(reg.status).toBe(201);
    const session = ((await reg.json()) as { token: string }).token;
    const tok = await fetch(`${URL_}/api/auth/tokens`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "mcp smoke", expires_in_days: 1 }) });
    const token = ((await tok.json()) as { secret: string }).secret;
    const bin = fileURLToPath(new URL("../bin/graphicad-mcp.mjs", import.meta.url));
    client = new Client({ name: "smoke", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: { ...process.env, GC_URL: URL_, GC_TOKEN: token } as Record<string, string>, stderr: "ignore" }));
  });
  afterAll(async () => {
    await client?.close();
  });

  it("lists its tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThan(40);
  });

  it("builds a 60×40×10 plate with four M5 holes; the kernel's volume and box match", async () => {
    const doc = await call("create_document", { name: "MCP smoke plate" });
    expect(doc.ok).toBe(true);
    const id = (doc.document as { id: string }).id;
    const sk = await call("create_sketch", { document_id: id, plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] });
    expect(sk).toMatchObject({ ok: true, solve: { status: "fully_defined" } });
    const ex = await call("add_extrude", { document_id: id, profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 10, name: "Plate" });
    expect(ex).toMatchObject({ ok: true, rebuild: { verified: true, errors: [] } });
    const top = await call("find_faces", { document_id: id, facing: "+Z", sort: "+Z", limit: 1 });
    const face = (top.faces as { ref: string; tags: string[] }[])[0];
    expect(face.tags).toContain("top");
    const pts = await call("create_sketch", { document_id: id, plane: face.ref, name: "Hole centres", entities: [[-24, -14], [24, -14], [24, 14], [-24, 14]].map((at, i) => ({ type: "point", id: `h${i + 1}`, at, fixed: true })) });
    const hole = await call("add_hole", { document_id: id, points: (pts.points as { ref: string }[]).map((p) => p.ref), size: "M5", type: "clearance", end: "through_all" });
    expect(hole.ok).toBe(true);
    const rg = await call("regenerate", { document_id: id });
    const part = (rg.parts as { volume_mm3: number; bbox_mm: { min: number[]; max: number[] } }[])[0];
    expect(part.volume_mm3).toBeCloseTo(60 * 40 * 10 - 4 * Math.PI * 2.75 ** 2 * 10, 0);
    expect(part.bbox_mm).toEqual({ min: [-30, -20, 0], max: [30, 20, 10] });

    // A change that breaks the model is not saved, and the kernel says why.
    const fillet = await call("add_fillet", { document_id: id, edges: [face.ref], radius: 50 });
    expect(fillet.ok).toBe(false);
    expect(fillet.error).toMatch(/not kept because the rebuild failed/);
    const after = await call("list_features", { document_id: id });
    expect((after.features as { kind: string }[]).map((f) => f.kind)).toEqual(["sketch", "extrude", "sketch", "hole"]);

    // Parametric: width as a variable, then 80.
    expect(await call("set_variable", { document_id: id, name: "width", value: 60 })).toMatchObject({ ok: true });
    expect(await call("edit_sketch", { document_id: id, sketch: "Plate sketch", set_dimensions: [{ name: "plate.width", value: "width" }] })).toMatchObject({ ok: true });
    expect(await call("set_variable", { document_id: id, name: "width", value: "80 mm" })).toMatchObject({ ok: true });
    const wide = await call("list_bodies", { document_id: id });
    expect((wide.parts as { bbox_mm: { min: number[]; max: number[] } }[])[0].bbox_mm).toMatchObject({ min: [-40, -20, 0], max: [40, 20, 10] });

    // Files, versions, branches.
    const dir = mkdtempSync(join(tmpdir(), "gc-mcp-live-"));
    const exp = await call("export", { document_id: id, format: "step", path: join(dir, "plate.step") });
    expect(exp.ok).toBe(true);
    expect(readFileSync(join(dir, "plate.step"), "utf8").slice(0, 13)).toBe("ISO-10303-21;");
    expect(await call("create_version", { document_id: id, name: "Plate v1" })).toMatchObject({ ok: true });
    expect(await call("create_branch", { document_id: id, name: "ribs" })).toMatchObject({ ok: true });

    // Deleting needs the caller's confirmation.
    expect(await call("delete_feature", { document_id: id, features: ["Hole 1"] })).toMatchObject({ ok: false, needs_confirmation: true });
  });

  it("Round 4 shapes: a flange with a bolt circle and an elliptical boss, on the kernel", async () => {
    const doc = await call("create_document", { name: "MCP smoke flange" });
    const id = (doc.document as { id: string }).id;
    const sk = await call("create_sketch", {
      document_id: id,
      plane: "plane:top",
      name: "Flange sketch",
      entities: [{ type: "circle", id: "disc", center: [0, 0], diameter: 80, fixed: true }, { type: "bolt_circle", id: "bolt", center: [0, 0], pitch_diameter: 60, count: 6, hole_diameter: 6.6, fixed: true }],
    });
    expect(sk).toMatchObject({ ok: true, solve: { status: "fully_defined", dof: 0 }, patterns: [{ id: "bolt", kind: "circular", count: 6 }] });
    const disc = (sk.regions as { ref: string; holes: number }[])[0];
    expect(disc.holes).toBe(6);
    expect(await call("add_extrude", { document_id: id, profiles: [disc.ref], depth: 10, name: "Flange" })).toMatchObject({ ok: true, rebuild: { verified: true, errors: [] } });
    const boss = await call("create_sketch", { document_id: id, plane: "plane:top", name: "Boss sketch", entities: [{ type: "ellipse", id: "boss", center: [100, 0], major_radius: 20, minor_radius: 10, fixed: true }] });
    expect(await call("add_extrude", { document_id: id, profiles: [(boss.regions as { ref: string }[])[0].ref], depth: 10, name: "Boss" })).toMatchObject({ ok: true });
    const rg = await call("regenerate", { document_id: id });
    const parts = rg.parts as { name: string; volume_mm3: number; bbox_mm: { min: number[]; max: number[] } }[];
    const volumes = parts.map((p) => p.volume_mm3).sort((a, b) => a - b);
    expect(volumes[0]).toBeCloseTo(Math.PI * 20 * 10 * 10, 0);
    expect(volumes[1]).toBeCloseTo((Math.PI * 1600 - 6 * Math.PI * 3.3 ** 2) * 10, 0);
    // Eight holes instead of six, through the sketcher's pattern.
    const e8 = await call("edit_sketch", { document_id: id, sketch: "Flange sketch", add_operations: [{ type: "edit_pattern", pattern: "bolt", count: 8 }] });
    expect(e8).toMatchObject({ ok: true, solve: { status: "fully_defined" } });
    const after = (await call("regenerate", { document_id: id })).parts as { volume_mm3: number }[];
    expect(Math.max(...after.map((p) => p.volume_mm3))).toBeCloseTo((Math.PI * 1600 - 8 * Math.PI * 3.3 ** 2) * 10, 0);
  });

  it("Round 5: a second Component, an assembly with a limited revolute on faces, interference, a BOM, a drawing PDF, a review and a merge", async () => {
    const doc = await call("create_document", { name: "MCP smoke assembly" });
    const id = (doc.document as { id: string }).id;
    const D = { document_id: id };
    const block = await call("create_sketch", { ...D, plane: "top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 100, height: 60, fixed: true }] });
    expect(await call("add_extrude", { ...D, profiles: [(block.regions as { ref: string }[])[0].ref], depth: 20, name: "Block" })).toMatchObject({ ok: true });
    // A construction plane to sketch on (F37), mid-tree before nothing in particular.
    const plane = await call("add_plane", { ...D, name: "Datum", method: "offset", reference: ["plane:top"], offset: 5 });
    expect(await call("create_sketch", { ...D, plane: "plane:Datum", entities: [{ type: "point", id: "p", at: [0, 0], fixed: true }] })).toMatchObject({ ok: true, sketch: { plane: `feature:${(plane.feature as { id: string }).id}` } });
    const pinTab = ((await call("create_tab", { ...D, type: "part_studio", name: "Pin" })).tab as { id: string }).id;
    const pin = await call("create_sketch", { ...D, tab: pinTab, plane: "top", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 10, fixed: true }] });
    expect(await call("add_extrude", { ...D, tab: pinTab, profiles: [(pin.regions as { ref: string }[])[0].ref], depth: 30 })).toMatchObject({ ok: true });
    const body = ((await call("list_bodies", { ...D, tab: pinTab })).parts as { id: string }[])[0];
    expect(await call("set_part", { ...D, tab: pinTab, part: body.id, name: "Pin", material: "Steel" })).toMatchObject({ ok: true });
    expect(((await call("list_bodies", { ...D, tab: pinTab })).parts as { name: string }[])[0].name).toBe("Pin");

    const asm = ((await call("create_tab", { ...D, type: "assembly", name: "Asm" })).tab as { id: string }).id;
    const a = (await call("insert_instance", { ...D, tab: asm, part_studio: "Component 1" })).instance as { id: string };
    const b = (await call("insert_instance", { ...D, tab: asm, part_studio: "Pin" })).instance as { id: string };
    const top = ((await call("find_faces", { ...D, facing: "+Z", type: "plane", sort: "+Z", limit: 1 })).faces as { ref: string }[])[0].ref;
    const bottom = ((await call("find_faces", { ...D, tab: pinTab, facing: "-Z", type: "plane", limit: 1 })).faces as { ref: string }[])[0].ref;
    const mate = await call("add_mate", { ...D, tab: asm, kind: "revolute", name: "Turn", a: { instance: a.id, ref: top }, b: { instance: b.id, ref: bottom }, limits: { min: -90, max: 90 } });
    expect(mate).toMatchObject({ ok: true, mate: { status: "satisfied", values: { rz: 0 } }, solve: { dof: 1 } });
    expect(await call("drive_mate", { ...D, tab: asm, mate: "Turn", value: 30 })).toMatchObject({ ok: true });
    expect(await call("drive_mate", { ...D, tab: asm, mate: "Turn", value: 120 })).toMatchObject({ ok: false });
    expect(await call("check_interference", { ...D, tab: asm })).toMatchObject({ ok: true, interferences: [] });
    expect(await call("edit_mate", { ...D, tab: asm, mate: "Turn", offset: -5 })).toMatchObject({ ok: true });
    const clash = await call("check_interference", { ...D, tab: asm });
    expect((clash.interferences as { volume_mm3: number }[])[0].volume_mm3).toBeCloseTo(Math.PI * 25 * 5, 0);

    const bom = await call("create_bom", { ...D, assembly: "Asm" });
    expect((bom.rows as { name: string; qty: number }[]).map((r) => [r.name, r.qty])).toEqual([["Part 1", 1], ["Pin", 1]]);
    const drw = await call("create_drawing", { ...D, part_studio: "Component 1" });
    expect(drw).toMatchObject({ ok: true });
    expect(drw.dimensions as number).toBeGreaterThan(1);
    const dir = mkdtempSync(join(tmpdir(), "gc-mcp-live-"));
    const pdf = await call("export_drawing", { ...D, tab: (drw.tab as { id: string }).id, format: "pdf", path: join(dir, "block.pdf") });
    expect(readFileSync(join(dir, "block.pdf"), "latin1").slice(0, 5)).toBe("%PDF-");
    expect(pdf.ok).toBe(true);

    expect(await call("create_branch", { ...D, name: "taller" })).toMatchObject({ ok: true });
    expect(await call("set_variable", { ...D, branch: "taller", name: "h", value: 25 })).toMatchObject({ ok: true });
    const review = await call("request_review", { ...D, source: "taller", title: "Taller" });
    expect(review.ok).toBe(true);
    expect(await call("merge_review", { ...D, review_id: (review.review as { id: string }).id })).toMatchObject({ ok: true });
    expect(((await call("list_variables", D)).variables as { name: string }[]).map((v) => v.name)).toContain("h");
  });

  it("Round 5: a document variable drives a Component, a local one shadows it, and a change that breaks a feature is refused", async () => {
    const doc = await call("create_document", { name: "MCP smoke document variables" });
    const id = (doc.document as { id: string }).id;
    const D = { document_id: id };
    expect(await call("set_document_variable", { ...D, name: "pitch", value: 31 })).toMatchObject({ ok: true, variable: { expr: "31 mm" } });
    const sk = await call("create_sketch", { ...D, plane: "top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: "pitch", height: "pitch", fixed: true }] });
    expect(sk.ok).toBe(true);
    expect(await call("add_extrude", { ...D, profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 5 })).toMatchObject({ ok: true });
    const size = async () => ((await call("list_bodies", D)).parts as { size_mm: number[] }[])[0].size_mm;
    expect((await size())[0]).toBeCloseTo(31, 3);
    expect(await call("set_document_variable", { ...D, name: "pitch", value: 40 })).toMatchObject({ ok: true, rebuilt: ["Component 1"] });
    expect((await size())[0]).toBeCloseTo(40, 3);
    expect(await call("set_document_variable", { ...D, name: "pitch", value: 0 })).toMatchObject({ ok: false });
    expect((await size())[0]).toBeCloseTo(40, 3);
    expect(await call("set_variable", { ...D, name: "pitch", value: 20 })).toMatchObject({ ok: true });
    expect((await size())[0]).toBeCloseTo(20, 3);
    expect(await call("delete_document_variable", { ...D, name: "pitch" })).toMatchObject({ ok: true });
  });
});
