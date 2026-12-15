/**
 * The electronics tools against a stand-in REST layer: argument validation,
 * what is sent to the server (dry run, files uploaded and pinned by hash,
 * mount), how failures read, and the panel files written for a local run.
 * The geometry itself is tested in crates/gc-electronics and the server's
 * tests/electronics.rs; apps/web/e2e/electronics.mjs runs the whole path.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { Rest } from "./rest";
import { buildTools } from "./tools";

const calls: { method: string; path: string; body?: unknown }[] = [];
let answer: (body: Record<string, unknown>) => { status: number; json: unknown } = () => ({ status: 200, json: { ok: true } });

const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  const path = url.pathname.replace(/^\/api/, "");
  const method = init?.method ?? "GET";
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const raw = headers["content-type"] === "application/octet-stream";
  const body = init?.body && !raw ? JSON.parse(String(init.body)) : undefined;
  calls.push({ method, path, body });
  const res = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
  if (method === "GET" && path === "/documents/d1") return res(200, { id: "d1", name: "Doc", default_branch: "main", branches: [{ id: "b", name: "main" }], role: "owner" });
  if (method === "POST" && path === "/documents/d1/blobs") return res(201, { hash: `hash-of-${headers["x-filename"]}`, size: 1, name: decodeURIComponent(headers["x-filename"]), mime: "x" });
  if (method === "POST" && path === "/documents/d1/branches/main/electronics") {
    const a = answer(body);
    return res(a.status, a.json);
  }
  return res(404, { error: { message: `unexpected ${method} ${path}` } });
}) as typeof fetch;

const tools = buildTools(new Rest({ url: "http://gc.test", token: "gcp_test", fetch: fake }));
const call = (name: string, args: Record<string, unknown>) => tools.call(name, args) as Promise<Record<string, unknown> & { ok: boolean }>;
const elec = () => calls.filter((c) => c.path.endsWith("/electronics")).map((c) => c.body as Record<string, unknown>);

beforeEach(() => {
  calls.length = 0;
  answer = () => ({ status: 200, json: { ok: true } });
});

describe("electronics tools", () => {
  it("are registered, with the read-only ones marked", () => {
    const by = new Map(tools.tools.map((t) => [t.name, t] as const));
    for (const n of ["import_board", "generate_enclosure", "list_apertures", "export_panel_dxf", "list_boards", "check_enclosure"]) expect(by.has(n), n).toBe(true);
    for (const n of ["import_board", "generate_enclosure"]) expect(by.get(n)!.mutates, n).toBe(true);
    for (const n of ["list_apertures", "export_panel_dxf", "list_boards", "check_enclosure"]) expect(by.get(n)!.mutates, n).toBeFalsy();
  });

  it("validate arguments before anything is sent", async () => {
    const bad = await call("generate_enclosure", { document_id: "d1", wall: 99 });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/wall/);
    const unknown = await call("generate_enclosure", { document_id: "d1", walll: 2 });
    expect(unknown.ok).toBe(false);
    expect(String(unknown.error)).toMatch(/walll/);
    const edge = await call("generate_enclosure", { document_id: "d1", cable_passes: [{ id: "c", edge: "up", position: 1, diameter: 5 }] });
    expect(edge.ok).toBe(false);
    const panel = await call("export_panel_dxf", { document_id: "d1", panel: "sideways" });
    expect(panel.ok).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("send dry_run and the parameters, and say what the server refused", async () => {
    answer = () => ({ status: 200, json: { ok: true, applied: false, dry_run: true, parts: 2 } });
    const r = await call("generate_enclosure", { document_id: "d1", board: "b1", wall: 2.5, vents: { count: 3 }, dry_run: true });
    expect(r).toMatchObject({ ok: true, applied: false, parts: 2 });
    expect(elec()[0]).toEqual({ action: "generate_enclosure", dry_run: true, board: "b1", params: { wall: 2.5, vents: { count: 3 } } });
    expect(calls.some((c) => c.path.endsWith("/ops"))).toBe(false);

    answer = () => ({ status: 400, json: { error: { code: "bad_request", message: "the enclosure does not rebuild (Openings, west wall: no part). Nothing was saved." } } });
    const refused = await call("generate_enclosure", { document_id: "d1" });
    expect(refused).toEqual({ ok: false, error: "the enclosure does not rebuild (Openings, west wall: no part). Nothing was saved." });
  });

  it("import_board uploads the files and passes their hashes, the sidecar and the mount", async () => {
    const dir = mkdtempSync(join(tmpdir(), "elec-"));
    const dxf = join(dir, "board.dxf");
    const sc = join(dir, "board.json");
    writeFileSync(dxf, "0\nEOF\n");
    writeFileSync(sc, "{}");
    answer = () => ({ status: 200, json: { ok: true, applied: true, board: "board" } });
    const r = await call("import_board", { document_id: "d1", dxf_path: dxf, sidecar_path: sc, origin: [100, 0, 5], normal: [1, 0, 0], offset: 2, anchor: "center" });
    expect(r.ok).toBe(true);
    expect(elec()[0]).toEqual({
      action: "import_board",
      dry_run: false,
      outline: { hash: "hash-of-board.dxf", name: "board.dxf" },
      sidecar_file: { hash: "hash-of-board.json", name: "board.json" },
      mount: { origin: [100, 0, 5], normal: [1, 0, 0], offset: 2, anchor: "center" },
    });
    // A wrong file type is refused before upload.
    calls.length = 0;
    const wrong = await call("import_board", { document_id: "d1", step_path: dxf });
    expect(wrong.ok).toBe(false);
    expect(String(wrong.error)).toMatch(/not a STEP/);
    expect(calls.filter((c) => c.path.endsWith("/blobs"))).toHaveLength(0);
    // Placement given twice is refused.
    const twice = await call("import_board", { document_id: "d1", sidecar: { size: [1, 1] }, mount_face: { instance: "i", face: "face:x" }, origin: [0, 0, 0] });
    expect(twice.ok).toBe(false);
  });

  it("export_panel_dxf writes the DXF and the cut list next to it, or returns them", async () => {
    answer = () => ({ status: 200, json: { ok: true, available: ["lid"], panel: { panel: "lid", dxf: "0\nSECTION\n0\nEOF\n", csv: "panel,item\nlid,Outline\n", cut_list: [{}], cut_length_mm: 10 } } });
    const dir = mkdtempSync(join(tmpdir(), "elec-"));
    const path = join(dir, "lid.dxf");
    const r = await call("export_panel_dxf", { document_id: "d1", path });
    expect(r.ok).toBe(true);
    expect(readFileSync(path, "utf8")).toContain("EOF");
    expect(readFileSync(join(dir, "lid.csv"), "utf8")).toContain("Outline");
    expect((r.panel as Record<string, unknown>).dxf).toBeUndefined();
    const inline = await call("export_panel_dxf", { document_id: "d1", panel: "lid" });
    expect((inline.panel as { dxf: string }).dxf).toContain("SECTION");
    expect(elec().at(-1)).toMatchObject({ action: "export_panel", panel: "lid" });
  });
});
