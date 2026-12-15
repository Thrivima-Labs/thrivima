/**
 * Live: the electronics tools over the real `graphicad-mcp` binary (stdio)
 * against a real gc-server (GC_LIVE_URL, default http://127.0.0.1:8080), on the
 * exact kernel. Skipped when no server answers. The synthetic board of
 * crates/gc-electronics/tests/synthetic-board.json goes in as an outline DXF
 * and a sidecar, gets an enclosure, and the panel comes out as DXF.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
const call = async (name: string, args: Record<string, unknown> = {}): Promise<Result> => {
  const r = await client.callTool({ name, arguments: args });
  return JSON.parse((r.content as { text: string }[])[0].text) as Result;
};

const dxf = (w: number, h: number) => {
  const p = (c: number, v: unknown) => `${c}\n${v}\n`;
  const line = (a: number[], b: number[]) => p(0, "LINE") + p(8, "0") + p(10, a[0]) + p(20, a[1]) + p(11, b[0]) + p(21, b[1]);
  const pts = [[0, 0], [w, 0], [w, h], [0, h]];
  let e = pts.map((a, i) => line(a, pts[(i + 1) % 4])).join("");
  for (const [x, y] of [[3.5, 3.5], [w - 3.5, 3.5], [3.5, h - 3.5], [w - 3.5, h - 3.5]]) e += p(0, "CIRCLE") + p(8, "0") + p(10, x) + p(20, y) + p(40, 1.6);
  return p(0, "SECTION") + p(2, "ENTITIES") + e + p(0, "ENDSEC") + p(0, "EOF");
};

describe.skipIf(!up)("live: electronics over MCP", () => {
  beforeAll(async () => {
    const email = `mcp-elec-${Date.now()}${Math.floor(Math.random() * 1e4)}@example.com`;
    const reg = await fetch(`${URL_}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "MCP electronics", email, password: "mcp-smoke-password" }) });
    const session = ((await reg.json()) as { token: string }).token;
    const tok = await fetch(`${URL_}/api/auth/tokens`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "mcp electronics", expires_in_days: 1 }) });
    const token = ((await tok.json()) as { secret: string }).secret;
    const bin = fileURLToPath(new URL("../bin/graphicad-mcp.mjs", import.meta.url));
    client = new Client({ name: "smoke", version: "1" });
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [bin], env: { ...process.env, GC_URL: URL_, GC_TOKEN: token } as Record<string, string>, stderr: "ignore" }));
  });
  afterAll(async () => {
    await client?.close();
  });

  it("imports a board, builds the enclosure, lists the apertures, checks it and exports the panel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "elec-live-"));
    const sidecar = JSON.parse(readFileSync(fileURLToPath(new URL("../../../crates/gc-electronics/tests/synthetic-board.json", import.meta.url)), "utf8"));
    delete sidecar.outline;
    delete sidecar.mounting_holes;
    writeFileSync(join(dir, "board.dxf"), dxf(60, 40));
    writeFileSync(join(dir, "board.json"), JSON.stringify(sidecar));

    const created = await call("create_document", { name: "MCP electronics" });
    const id = (created.document as { id: string }).id;
    await call("create_tab", { document_id: id, type: "assembly" });

    // Dry run first: nothing is saved.
    const dry = await call("import_board", { document_id: id, dxf_path: join(dir, "board.dxf"), sidecar_path: join(dir, "board.json"), dry_run: true });
    expect(dry).toMatchObject({ ok: true, applied: false, mounting_holes: 4 });
    expect((await call("list_boards", { document_id: id })).boards).toEqual([]);

    const imp = await call("import_board", { document_id: id, dxf_path: join(dir, "board.dxf"), sidecar_path: join(dir, "board.json"), name: "Synthetic board", origin: [100, 0, 0], normal: [0, 0, 1], offset: 5 });
    expect(imp).toMatchObject({ ok: true, applied: true, board: "synthetic_board", source: "dxf" });
    const boards = (await call("list_boards", { document_id: id })).boards as { id: string; source_moved: boolean; connectors: number }[];
    expect(boards).toMatchObject([{ id: "synthetic_board", source_moved: false, connectors: 4 }]);

    const aps = await call("list_apertures", { document_id: id, wall: 2.5 });
    expect((aps.apertures as { id: string; edge: string; status: string }[]).map((a) => [a.id, a.edge, a.status])).toEqual([["usb", "west", "ok"], ["rj45", "east", "ok"], ["dc", "south", "ok"], ["led", "north", "ok"]]);

    // A bad parameter is refused with the reason, and nothing is saved.
    const bad = await call("generate_enclosure", { document_id: id, pilot_diameter: 6, standoff_diameter: 6 });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/standoff_diameter/);

    const dryGen = await call("generate_enclosure", { document_id: id, dry_run: true });
    expect(dryGen).toMatchObject({ ok: true, applied: false, parts: 2, apertures_cut: 4 });
    const gen = await call("generate_enclosure", { document_id: id, wall: 2.5, vents: { count: 3 }, cable_passes: [{ id: "cable", edge: "north", position: 10, diameter: 5 }] });
    expect(gen).toMatchObject({ ok: true, applied: true, parts: 2, apertures_cut: 5 });
    expect((gen.interference as { checked: boolean; clashes: unknown[] }).checked).toBe(true);
    expect((gen.interference as { clashes: unknown[] }).clashes).toEqual([]);

    const chk = await call("check_enclosure", { document_id: id });
    expect(chk).toMatchObject({ ok: true, clearance_violations: [] });
    expect((chk.interference as { checked: boolean }).checked).toBe(true);

    const out = join(dir, "lid.dxf");
    const panel = await call("export_panel_dxf", { document_id: id, panel: "lid", path: out });
    expect(panel.ok).toBe(true);
    const text = readFileSync(out, "utf8");
    expect(text.match(/^CIRCLE$/gm)?.length).toBe(4);
    expect(readFileSync(join(dir, "lid.csv"), "utf8")).toContain("hole 1");
    const west = await call("export_panel_dxf", { document_id: id, panel: "west" });
    expect((west.panel as { dxf: string }).dxf).toContain("LINE");
  }, 120_000);
});
