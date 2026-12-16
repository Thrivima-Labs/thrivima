/**
 * The MCP server through the official SDK client over an in-memory
 * transport, against a mocked REST layer: tool listing, schema validation,
 * catalogue tools, sketch → extrude → hole, verification (a change that
 * breaks a feature is not saved), destructive confirmation, export,
 * branches and versions, set_scad_source and apply_ops.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { loadKernel } from "./kernel";
import { mockServer, type MockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer } from "./server";
import { buildTools } from "./tools";

let mock: MockServer;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Record<string, unknown> & { ok: boolean; isError: boolean };
}

beforeAll(async () => {
  loadKernel();
  mock = mockServer();
  const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, buildTools(rest));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
});

describe("MCP server (mocked REST)", () => {
  it("lists document tools, engine tools and a tool per feature kind, with annotations", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ["list_projects", "list_documents", "create_document", "get_document", "get_feature_catalog", "add_feature", "edit_feature", "delete_feature", "create_sketch", "edit_sketch", "set_variable", "regenerate", "export", "set_scad_source", "create_branch", "create_version", "apply_ops", "analyze_file", "import_file", "add_import", "add_extrude", "add_linear_pattern", "add_mirror", "find_faces", "measure"]) {
      expect(names, n).toContain(n);
    }
    const sketch = tools.find((t) => t.name === "create_sketch")!;
    expect(sketch.inputSchema.required).toEqual(expect.arrayContaining(["document_id", "plane", "entities"]));
    expect(tools.find((t) => t.name === "delete_feature")!.annotations?.destructiveHint).toBe(true);
    expect(tools.find((t) => t.name === "list_bodies")!.annotations?.readOnlyHint).toBe(true);
  });

  it("builds a plate with holes, every step verified and saved", async () => {
    const doc = await call("create_document", { name: "Bracket" });
    expect(doc.ok).toBe(true);
    const id = (doc.document as { id: string }).id;
    const sk = await call("create_sketch", { document_id: id, plane: "top", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] });
    expect(sk).toMatchObject({ ok: true, solve: { status: "fully_defined" } });
    const ex = await call("add_extrude", { document_id: id, profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 10, name: "Plate" });
    expect(ex).toMatchObject({ ok: true, feature: { name: "Plate", status: "ok" }, rebuild: { verified: true } });
    const exId = (ex.feature as { id: string }).id;
    expect((ex.faces as { ref: string; tags: string[] }[]).find((f) => f.ref === `face:${exId}.end`)?.tags).toContain("top");
    const pts = await call("create_sketch", { document_id: id, plane: `face:${exId}.end`, entities: [{ type: "point", id: "a", at: [-24, -14], fixed: true }, { type: "point", id: "b", at: [24, 14], fixed: true }] });
    const hole = await call("add_hole", { document_id: id, points: (pts.points as { ref: string }[]).map((p) => p.ref), size: "M5" });
    expect(hole.ok).toBe(true);
    const saved = mock.docs.get(id)!;
    expect(saved.ops.map((o) => (o.op === "add_feature" ? o.feature.kind : o.op))).toEqual(["sketch", "extrude", "sketch", "hole"]);
    const got = await call("get_document", { document_id: id });
    expect((got.tabs as { features: { name: string; status: string }[] }[])[0].features.map((f) => f.status)).toEqual(["ok", "ok", "ok", "ok"]);
    // A headless run sees where the server's time went: here, waiting for a worker.
    const rg = await call("regenerate", { document_id: id });
    expect(rg.timings).toMatchObject({ total_ms: 1250, queued_ms: 1200, regen_ms: 30, workers: 6 });
  });

  it("validates arguments before anything reaches the server", async () => {
    const before = mock.requests.length;
    const bad = await call("add_extrude", { document_id: "d1", profiles: "nope", depht: 4 });
    expect(bad.isError).toBe(true);
    expect(bad.error).toMatch(/depht: is not a known argument; did you mean "depth"\?/);
    expect(mock.requests.length).toBe(before);
    const missing = await call("create_sketch", { plane: "top", entities: [] });
    expect(missing.error).toMatch(/document_id: is required/);
  });

  it("does not save a change that breaks a feature, and says why", async () => {
    const id = [...mock.docs.keys()][0];
    const opsBefore = mock.docs.get(id)!.ops.length;
    mock.failWhen = (f) => (f.kind === "fillet" ? "the radius is too large" : null);
    const extrude = mock.docs.get(id)!.ops.find((o) => o.op === "add_feature" && o.feature.kind === "extrude") as { feature: { id: string } };
    const r = await call("add_fillet", { document_id: id, edges: [`face:${extrude.feature.id}.end`], radius: 30 });
    mock.failWhen = null;
    expect(r).toMatchObject({ ok: false, isError: true, failures: [{ message: "the radius is too large" }] });
    expect(mock.docs.get(id)!.ops.length).toBe(opsBefore);
  });

  it("needs confirmed: true to delete", async () => {
    const id = [...mock.docs.keys()][0];
    const ask = await call("delete_feature", { document_id: id, features: ["Plate"] });
    expect(ask).toMatchObject({ ok: false, needs_confirmation: true });
    const go = await call("delete_feature", { document_id: id, features: ["Hole 1"], confirmed: true });
    expect(go).toMatchObject({ ok: true, deleted: [{ name: "Hole 1" }] });
  });

  it("variables, branches, versions, export, OpenSCAD source and raw ops", async () => {
    const id = [...mock.docs.keys()][0];
    expect(await call("set_variable", { document_id: id, name: "width", value: 60 })).toMatchObject({ ok: true, variable: { value: 60 } });
    expect(await call("create_branch", { document_id: id, name: "try-ribs" })).toMatchObject({ ok: true });
    const onBranch = await call("set_variable", { document_id: id, branch: "try-ribs", name: "width", value: 90 });
    expect(onBranch).toMatchObject({ ok: true, document: { branch: "try-ribs" } });
    expect(mock.docs.get(id)!.branches.get("main")!.doc.tabs.ps1.kind).toMatchObject({ variables: { width: "60 mm" } });
    expect(await call("create_version", { document_id: id, name: "v1" })).toMatchObject({ ok: true, version: { name: "v1" } });
    const dir = mkdtempSync(join(tmpdir(), "gc-mcp-"));
    const ex = await call("export", { document_id: id, format: "step", path: join(dir, "plate.step") });
    expect(ex).toMatchObject({ ok: true, format: "step" });
    expect(readFileSync(join(dir, "plate.step"), "utf8")).toMatch(/^ISO-10303-21/);
    const scadDoc = await call("create_document", { name: "Code", template: "default" });
    const scadId = (scadDoc.document as { id: string }).id;
    expect(await call("set_scad_source", { document_id: scadId, source: "cube(10);" })).toMatchObject({ ok: true });
    expect(mock.docs.get(scadId)!.branches.get("main")!.doc.tabs.sc1.kind).toMatchObject({ source: "cube(10);" });
    const raw = await call("apply_ops", { document_id: id, ops: [{ op: "set_variable", tab: "ps1", name: "height", expr: "40 mm" }] });
    expect(raw).toMatchObject({ ok: true });
    const badRaw = await call("apply_ops", { document_id: id, ops: [{ op: "delete_feature", tab: "ps1", feature: "nope" }] });
    expect(badRaw).toMatchObject({ ok: false });
    expect(badRaw.error).toMatch(/do not apply/);
  });

  it("describes the feature catalogue without a document", async () => {
    const r = await call("get_feature_catalog", { kind: "linear_pattern" });
    expect(r).toMatchObject({ ok: true, tool: "add_linear_pattern", parameters: { count: { type: ["integer", "string"] } } });
  });
  it("analyzes and imports a STEP file as an assembly in one change", async () => {
    const doc = await call("create_document", { name: "Imported" });
    const id = (doc.document as { id: string }).id;
    const path = new URL("../../../testdata/step/assembly_mm.step", import.meta.url).pathname;
    const an = await call("analyze_file", { document_id: id, path });
    expect(an).toMatchObject({ ok: true, summary: expect.stringContaining("2 parts, 3 instances"), parts: [{ name: "Plate" }, { name: "Pin", instances: 2 }] });
    const before = mock.docs.get(id)!.ops.length;
    const r = await call("import_file", { document_id: id, path });
    expect(r).toMatchObject({ ok: true, mode: "assembly", instances: 3 });
    expect((r.part_studios as string[]).length).toBe(2);
    const ops = mock.docs.get(id)!.ops;
    expect(ops.length).toBe(before + 1);
    expect(ops.at(-1)!.op).toBe("batch");
    const d = mock.docs.get(id)!.branches.get("main")!.doc;
    const asm = Object.values(d.tabs).find((t) => t.kind.type === "assembly")!;
    expect(asm.name).toBe("assembly_mm");
    expect(Object.keys((asm.kind as unknown as { collections: { instances: object } }).collections.instances)).toHaveLength(3);
    const bad = await call("import_file", { document_id: id, path: "/tmp/notes.txt" });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/not a STEP/);
  });

  it("R7-G2: lists, reads and imports stored files including STL attachments", async () => {
    const doc = await call("create_document", { name: "Attachments", template: "blank" });
    const id = (doc.document as { id: string }).id;
    const names = ["photo.png", "bracket.jpg", "render.webp", "plate.step", "block.igs", "case.stl", "servo.pdf", "motor.pdf"];
    for (const [i, name] of names.entries()) {
      await mock.fetch(`http://gc.test/api/documents/${id}/blobs`, { method: "POST", headers: { authorization: "Bearer gcp_test", "content-type": "application/octet-stream", "x-filename": encodeURIComponent(name) }, body: new Uint8Array([i, 1, 2, 3]) });
    }
    // The same bytes again are one file.
    await mock.fetch(`http://gc.test/api/documents/${id}/blobs`, { method: "POST", headers: { authorization: "Bearer gcp_test", "content-type": "application/octet-stream", "x-filename": "copy.png" }, body: new Uint8Array([0, 1, 2, 3]) });
    const list = await call("list_attachments", { document_id: id });
    expect(list.count).toBe(8);
    const files = list.files as { hash: string; name: string; kind: string; format: string }[];
    expect(files.map((f) => `${f.kind}/${f.format}`)).toEqual(["image/JPEG", "image/WEBP", "cad/STEP", "cad/IGES", "mesh/STL", "pdf/PDF", "pdf/PDF", "image/PNG"]);
    for (const f of files) expect(await call("read_attachment", { document_id: id, hash: f.hash })).toMatchObject({ ok: true, name: f.name });
    expect(await call("read_attachment", { document_id: id, hash: files.find((f) => f.name === "servo.pdf")!.hash, pages: "1-2" })).toMatchObject({ ok: true, kind: "pdf", range: "1-2" });
    const stl = await call("import_attachment", { document_id: id, hash: files.find((f) => f.kind === "mesh")!.hash });
    expect(stl.ok).toBe(true);
    const pdf = await call("import_attachment", { document_id: id, hash: files.find((f) => f.kind === "pdf")!.hash });
    expect(pdf.ok).toBe(false);
    expect(String(pdf.error)).toMatch(/not a STEP, IGES or STL file/);
  });
});
