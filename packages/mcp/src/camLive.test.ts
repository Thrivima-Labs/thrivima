/**
 * Live CAM test (R6-A): the MCP server's CAM tools on a real gc-server
 * (GC_LIVE_URL, default http://127.0.0.1:8080) with a throwaway user. A
 * NEMA 17 motor plate is modelled with the sketch and feature tools, then
 * create_setup, add_cam_operation (facing, adaptive bore, drill, contour
 * with tabs), generate_toolpaths, simulate and post_gcode. Skipped when no
 * server answers.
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

describe.skipIf(!up)("live: CAM tools against gc-server", () => {
  beforeAll(async () => {
    const email = `mcp-cam-${Date.now()}${Math.floor(Math.random() * 1e4)}@example.com`;
    const reg = await fetch(`${URL_}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "MCP CAM", email, password: "mcp-cam-password" }) });
    const session = ((await reg.json()) as { token: string }).token;
    const tok = await fetch(`${URL_}/api/auth/tokens`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "mcp cam", expires_in_days: 1 }) });
    const token = ((await tok.json()) as { secret: string }).secret;
    const bin = fileURLToPath(new URL("../bin/graphicad-mcp.mjs", import.meta.url));
    client = new Client({ name: "cam", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: { ...process.env, GC_URL: URL_, GC_TOKEN: token } as Record<string, string>, stderr: "ignore" }));
  });
  afterAll(async () => {
    await client?.close();
  });

  it("programs a NEMA 17 plate: setup, operations, toolpaths, simulation and GRBL G-code", { timeout: 240000 }, async () => {
    const doc = await call("create_document", { name: "MCP CAM plate" });
    const id = (doc.document as { id: string }).id;
    const sk = await call("create_sketch", {
      document_id: id, plane: "plane:top", name: "Plate",
      entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 60, fixed: true }, { type: "circle", id: "bore", center: [0, 0], diameter: 22, fixed: true }],
    });
    expect(sk.ok).toBe(true);
    const regions = sk.regions as { ref: string; area_mm2: number; holes: number }[];
    const plate = regions.find((r) => r.holes === 1)!;
    expect(plate.area_mm2).toBeCloseTo(3600 - Math.PI * 121, 0);
    expect(await call("add_extrude", { document_id: id, profiles: [plate.ref], depth: 6, name: "Plate" })).toMatchObject({ ok: true });
    const top = await call("find_faces", { document_id: id, facing: "+Z", sort: "+Z", limit: 1 });
    const face = (top.faces as { ref: string }[])[0];
    const pts = await call("create_sketch", { document_id: id, plane: face.ref, name: "Holes", entities: [[15.5, 15.5], [-15.5, 15.5], [-15.5, -15.5], [15.5, -15.5]].map((at, i) => ({ type: "point", id: `h${i + 1}`, at, fixed: true })) });
    expect(await call("add_hole", { document_id: id, points: (pts.points as { ref: string }[]).map((p) => p.ref), size: "M3", type: "clearance", end: "through_all" })).toMatchObject({ ok: true });

    const setup = await call("create_setup", { document_id: id, part_tab: "Component 1", material: "aluminium-6061", stock_side: 5, stock_top: 1 });
    expect(setup).toMatchObject({ ok: true });
    expect((setup.stock_mm as { max: number[] }).max[2]).toBeCloseTo(0);
    for (const [kind, tool, extra] of [
      ["facing", "std-face-25", {}],
      ["adaptive", "6 mm flat", { geometry: [{ type: "point", point: [0, 0] }] }],
      ["drill", "std-drill-34", { params: { cycle: "peck" } }],
      ["contour", "6 mm flat", { params: { tabs: { count: 4, width: 4, height: 1 }, lead_radius: 1, stepdown: 3 } }],
    ] as const) {
      const r = await call("add_cam_operation", { document_id: id, kind, tool, ...extra });
      expect(r, kind).toMatchObject({ ok: true });
    }
    const gen = await call("generate_toolpaths", { document_id: id });
    expect(gen.ok).toBe(true);
    expect(gen.exact_sections as number).toBeGreaterThan(10);
    const ops = gen.operations as { name: string; moves: number; warnings: string[] }[];
    expect(ops.map((o) => o.name)).toEqual(["Facing 1", "2D adaptive clearing 1", "Drill 1", "2D contour 1"]);
    for (const o of ops) {
      expect(o.moves, o.name).toBeGreaterThan(3);
      expect(o.warnings.some((w) => /cuts into the part|hits/.test(w)), `${o.name}: ${o.warnings.join("; ")}`).toBe(false);
    }
    expect((gen.holes as { diameter: number }[]).filter((h) => Math.abs(h.diameter - 3.4) < 0.05).length).toBe(4);
    const sim = await call("simulate", { document_id: id, cell: 0.1 });
    expect(sim.ok).toBe(true);
    expect(sim.events).toEqual([]);
    const dev = sim.deviation as { max_gouge_mm: number; wall_max_mm: number };
    expect(dev.max_gouge_mm).toBeLessThan(0.05);
    expect(dev.wall_max_mm).toBeLessThan(0.06);
    const dir = mkdtempSync(join(tmpdir(), "gc-cam-"));
    const post = await call("post_gcode", { document_id: id, post: "grbl", path: join(dir, "plate.nc") });
    expect(post).toMatchObject({ ok: true, post: "grbl" });
    const text = readFileSync(post.path as string, "utf8");
    expect(text).toMatch(/\bG2|\bG3/);
    expect(text).not.toMatch(/\bG8[1-3]\b/);
    const lin = await call("post_gcode", { document_id: id, post: "linuxcnc" });
    expect(lin.head as string).toMatch(/G21/);
  });
});
