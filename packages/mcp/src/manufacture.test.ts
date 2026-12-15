/**
 * The manufacturing tools through the MCP server against the mocked REST
 * layer: registered with document arguments, validated like the other tools,
 * and honest when the server has no meshes (the mock's bodies are boxes with
 * no triangles). The geometry behaviour is tested in ai-core (src/manufacture).
 */
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKernel } from "./kernel";
import { mockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer } from "./server";
import { buildTools } from "./tools";

let client: Client;
let docId: string;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Record<string, unknown> & { ok: boolean; isError: boolean };
}

beforeAll(async () => {
  loadKernel();
  const mock = mockServer();
  const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, buildTools(rest));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  docId = ((await call("create_document", { name: "Plate" })).document as { id: string }).id;
  const sk = await call("create_sketch", { document_id: docId, plane: "top", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] });
  await call("add_extrude", { document_id: docId, profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 10, name: "Plate" });
});

describe("manufacturing tools over MCP", () => {
  it("lists the five tools, once each, with document arguments and read-only annotations", async () => {
    const { tools } = await client.listTools();
    for (const n of ["cut_list", "nest_sheets", "frame_cut_list", "print_check", "instructions_pdf"]) {
      const t = tools.filter((x) => x.name === n);
      expect(t, n).toHaveLength(1);
      expect(t[0].inputSchema.required).toContain("document_id");
      expect(t[0].annotations?.readOnlyHint, n).toBe(true);
      expect(Object.keys(t[0].inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["document_id", "branch", "configuration"]));
    }
    const cut = tools.find((x) => x.name === "cut_list")!;
    expect(Object.keys(cut.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["kind", "tab", "path", "dry_run", "projection"]));
    expect(Object.keys(tools.find((x) => x.name === "nest_sheets")!.inputSchema.properties ?? {})).toEqual(expect.arrayContaining(["sheet", "stock", "dir", "dry_run", "layers"]));
  });

  it("validates like the other tools: document_id required, unknown names and bad values refused", async () => {
    expect(await call("nest_sheets", {})).toMatchObject({ ok: false, isError: true, error: expect.stringMatching(/document_id/) });
    expect(await call("nest_sheets", { document_id: docId, sheet: [1000] })).toMatchObject({ ok: false });
    expect(await call("print_check", { document_id: docId, printer: "nope" })).toMatchObject({ ok: false });
    expect(await call("cut_list", { document_id: docId, kind: "everything" })).toMatchObject({ ok: false });
    expect(await call("frame_cut_list", { document_id: docId, stock_length: -3 })).toMatchObject({ ok: false });
  });

  it("says what it cannot do when the server sends no triangles, and writes nothing in a dry run", async () => {
    const cut = await call("cut_list", { document_id: docId });
    expect(cut).toMatchObject({ ok: true, rows: [] });
    expect((cut.skipped as { reason: string }[])[0].reason).toMatch(/no mesh/);
    const dir = mkdtempSync(join(tmpdir(), "mfg-"));
    const nest = await call("nest_sheets", { document_id: docId, dir, dry_run: true });
    expect(nest).toMatchObject({ ok: true, dry_run: true });
    expect(readdirSync(dir)).toEqual([]);
    expect((nest.warnings as string[]).join(" ")).toMatch(/No flat parts/);
    expect(await call("print_check", { document_id: docId })).toMatchObject({ ok: true, parts: [], skipped: [{ reason: "no mesh" }] });
    expect(await call("frame_cut_list", { document_id: docId, path: join(dir, "f.csv"), dry_run: true })).toMatchObject({ ok: true, dry_run: true, would_write: join(dir, "f.csv") });
    expect(readdirSync(dir)).toEqual([]);
    expect(await call("instructions_pdf", { document_id: docId, dry_run: true })).toMatchObject({ ok: false, error: expect.stringMatching(/no assembly/) });
  });

  it("cut_list kind frame is the weldment cut list, unchanged", async () => {
    const r = await call("cut_list", { document_id: docId, kind: "frame" });
    expect(r).toMatchObject({ ok: true, kind: "frame", note: expect.stringMatching(/no frame members/) });
  });
});
