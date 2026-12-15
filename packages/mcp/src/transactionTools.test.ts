/**
 * The transactional tools through the MCP SDK client, against the mocked
 * REST layer (mockServer.ts keeps gc-server's undo/redo rules): schemas,
 * batch with expect and rollback, refusals, undo/redo, try_variables (and
 * its revert when the branch moved), and document archives.
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadKernel } from "./kernel";
import { mockServer, type MockServer } from "./mockServer";
import { Rest } from "./rest";
import { createServer } from "./server";
import { buildTools } from "./tools";
import { checkExpect, getPath, MAX_STEPS } from "./transactionTools";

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

beforeEach(() => {
  mock.afterOp = null;
});

const branch = (id: string) => mock.docs.get(id)!.branches.get("main")!;
const features = (id: string) => branch(id).doc.tabs.ps1.kind.type === "part_studio" ? (branch(id).doc.tabs.ps1.kind as { features: Record<string, unknown> }).features : {};

/** A document with a sketched 40×20 plate region; returns its id and the region ref. */
async function plateDoc(name: string): Promise<{ id: string; region: string }> {
  const d = await call("create_document", { name });
  const id = (d.document as { id: string }).id;
  const sk = await call("create_sketch", { document_id: id, plane: "top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 40, height: 20, fixed: true }] });
  expect(sk.ok).toBe(true);
  expect(await call("set_variable", { document_id: id, name: "depth", value: 10 })).toMatchObject({ ok: true });
  return { id, region: (sk.regions as { ref: string }[])[0].ref };
}

describe("expect", () => {
  const result = { ok: true, feature: { name: "Plate", status: "ok" }, rebuild: { verified: true, parts: [{ name: "Part 1", volume_mm3: 4000 }, { name: "Part 2", volume_mm3: 1500.5 }] } };
  it("reads dotted and bracket paths", () => {
    expect(getPath(result, "rebuild.parts[1].volume_mm3")).toBe(1500.5);
    expect(getPath(result, "$.rebuild.parts.0.name")).toBe("Part 1");
    expect(getPath(result, "rebuild.nope.x")).toBeUndefined();
  });
  it("compares values and operators, and derives part_count and body_volume_mm3", () => {
    expect(checkExpect(result, { part_count: 2, body_volume_mm3: { gt: 5000, lt: 5501 }, "feature.status": "ok" })).toEqual([]);
    expect(checkExpect(result, { "rebuild.parts": { length: 2 }, "feature.name": { contains: "Pla", matches: "^P" }, "rebuild.verified": { eq: true }, missing: { exists: false } })).toEqual([]);
    expect(checkExpect(result, { body_volume_mm3: { approx: 5500, tol: 1 } })).toEqual([]);
    const bad = checkExpect(result, { part_count: 3, body_volume_mm3: { gt: 6000 }, "feature.status": { ne: "ok" }, absent: 1 });
    expect(bad).toEqual(["part_count: wanted 3, got 2", "body_volume_mm3: wanted gt 6000, got 5500.5", 'feature.status: should not be "ok"', "absent: wanted 1, got nothing (no such field)"]);
    expect(checkExpect(result, { "feature.name": { gt: 1 } })[0]).toMatch(/needs a number/);
    expect(checkExpect(result, { "feature.name": { matches: "[unclosed" } })[0]).toMatch(/invalid regex/);
  });
});

describe("transactional tools (mocked REST)", () => {
  it("publishes the tools with their schemas and hints", async () => {
    const { tools } = await client.listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const n of ["undo", "redo", "batch", "try_variables", "export_document_archive", "import_document_archive"]) expect(by[n], n).toBeDefined();
    const steps = (by.batch.inputSchema.properties as Record<string, { maxItems?: number; minItems?: number; items?: { required?: string[]; properties?: Record<string, unknown> } }>).steps;
    expect(by.batch.inputSchema.required).toEqual(["document_id", "steps"]);
    expect(steps).toMatchObject({ minItems: 1, maxItems: MAX_STEPS, items: { required: ["tool"] } });
    expect(Object.keys(steps.items!.properties!)).toEqual(["as", "tool", "args", "expect"]);
    expect(Object.keys(by.undo.inputSchema.properties as object)).toEqual(["document_id", "branch", "count", "to_seq"]);
    expect(Object.keys(by.redo.inputSchema.properties as object)).toEqual(["document_id", "branch", "count"]);
    expect(by.try_variables.inputSchema.required).toEqual(["document_id", "variables"]);
    expect(by.try_variables.description).toMatch(/NOTHING IS KEPT/);
    expect(by.export_document_archive.inputSchema.required).toEqual(["document_id", "path"]);
    expect(by.import_document_archive.inputSchema.required).toEqual(["path"]);
    expect(by.export_document_archive.annotations?.readOnlyHint).toBe(true);
    for (const n of ["undo", "redo", "batch", "try_variables", "import_document_archive"]) expect(by[n].annotations?.readOnlyHint, n).toBe(false);
  });

  it("batch: runs steps in order and keeps them when every expectation holds", async () => {
    const { id, region } = await plateDoc("Batch ok");
    const seq = branch(id).seq;
    const r = await call("batch", {
      document_id: id,
      steps: [
        { tool: "add_extrude", args: { profiles: [region], depth: "depth", name: "Plate" }, expect: { part_count: 1, "feature.status": "ok" } },
        { tool: "list_features", expect: { "features": { length: 2 } } },
        { tool: "set_variable", args: { name: "depth", value: 12 }, expect: { "variable.value": 12 } },
      ],
    });
    expect(r).toMatchObject({ ok: true, changes: 2, from_seq: seq, head_seq: seq + 2 });
    expect((r.steps as { ok: boolean; ms: number }[]).every((s) => s.ok && typeof s.ms === "number")).toBe(true);
    expect(Object.keys(features(id))).toHaveLength(2);
  });

  it("batch: step 3 fails its expect → every change of the batch is undone, the document is as before", async () => {
    const { id, region } = await plateDoc("Batch rollback");
    const before = structuredClone(branch(id).doc);
    const seq = branch(id).seq;
    const r = await call("batch", {
      document_id: id,
      steps: [
        { tool: "add_extrude", args: { profiles: [region], depth: 10, name: "Plate" }, expect: { part_count: 1 } },
        { tool: "set_variable", args: { name: "depth", value: 15 } },
        { tool: "add_extrude", args: { profiles: [region], depth: 5, name: "Boss", operation: "new" }, expect: { part_count: 3, body_volume_mm3: { gt: 5000 } } },
        { tool: "set_variable", args: { name: "depth", value: 99 } },
      ],
    });
    expect(r).toMatchObject({ ok: false, failed_step: 2, tool: "add_extrude", rolled_back: 3, from_seq: seq });
    expect(r.reason).toMatch(/^expectation failed: part_count: wanted 3, got 2/);
    expect((r.steps as unknown[]).length).toBe(3);
    expect(branch(id).doc).toEqual(before);
    expect(Object.keys(features(id))).toHaveLength(1);
    // History is append-only: 3 steps, then their 3 undos.
    expect(branch(id).seq).toBe(seq + 6);
    expect(r.head_seq).toBe(seq + 6);
  });

  it("batch: invalid regex in expect.matches returns a structured failure and rolls back earlier edits", async () => {
    const { id, region } = await plateDoc("Batch bad regex");
    const before = structuredClone(branch(id).doc);
    const r = await call("batch", {
      document_id: id,
      steps: [
        { tool: "add_extrude", args: { profiles: [region], depth: 10, name: "Plate" } },
        { tool: "list_features", expect: { "features.0.name": { matches: "[unclosed" } } },
      ],
    });
    expect(r).toMatchObject({ ok: false, failed_step: 1, rolled_back: 1 });
    expect(r.reason).toMatch(/invalid regex/);
    expect(branch(id).doc).toEqual(before);
  });

  it("linkTools: list_instance_versions and set_instance_version accept branch and work inside batch on a non-main branch", async () => {
    const { tools } = await client.listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(by.list_instance_versions.inputSchema.properties).toHaveProperty("branch");
    expect(by.set_instance_version.inputSchema.properties).toHaveProperty("branch");

    // Source part document with two versions.
    const src = await plateDoc("Linked part");
    const ex = await call("add_extrude", { document_id: src.id, profiles: [src.region], depth: 10, name: "Block" });
    expect(ex.ok).toBe(true);
    const partId = (ex.feature as { id: string }).id;
    const v1 = await call("create_version", { document_id: src.id, name: "v1" });
    const v2 = await call("create_version", { document_id: src.id, name: "v2" });
    const v1Id = (v1.version as { id: string }).id;
    const v2Id = (v2.version as { id: string }).id;

    // Assembly document with a linked instance pinned to v1 on main, branched to "dev".
    const asm = await call("create_document", { name: "Asm doc" });
    const asmId = (asm.document as { id: string }).id;
    const asmTab = await call("create_tab", { document_id: asmId, type: "assembly", name: "Assembly 1" });
    expect(asmTab.ok).toBe(true);
    const asmTabId = (asmTab.tab as { id: string }).id;
    const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
    await rest.postOp(asmId, "main", {
      op: "set_entry",
      tab: asmTabId,
      collection: "instances",
      id: "inst1",
      value: { id: "inst1", name: "Block 1", source: { document: src.id, tab: "ps1", part: partId, version: v1Id } },
    } as never);
    await call("create_branch", { document_id: asmId, name: "dev" });

    // Switch pin to v2 on "dev" inside a batch (branch auto-injected by batch), leaving main on v1.
    const br = await call("batch", {
      document_id: asmId,
      branch: "dev",
      steps: [
        { tool: "list_instance_versions", args: { instance: "inst1" }, expect: { follows: "version v1", update_available: true } },
        { tool: "set_instance_version", args: { instance: "inst1", version: v2Id }, expect: { status: "applied" } },
        { tool: "list_instance_versions", args: { instance: "inst1" }, expect: { follows: "version v2", update_available: false } },
      ],
    });
    expect(br).toMatchObject({ ok: true, changes: 1 });

    // Verify main is untouched and still pinned to v1, while dev is on v2.
    const onMain = await call("list_instance_versions", { document_id: asmId, branch: "main", instance: "inst1" });
    const onDev = await call("list_instance_versions", { document_id: asmId, branch: "dev", instance: "inst1" });
    expect(onMain).toMatchObject({ ok: true, follows: "version v1" });
    expect(onDev).toMatchObject({ ok: true, follows: "version v2" });
  });

  it("batch: a failing step is rolled back too; reads are never rolled back; rollback: false keeps the earlier steps", async () => {
    const { id, region } = await plateDoc("Batch step error");
    const before = structuredClone(branch(id).doc);
    const r = await call("batch", {
      document_id: id,
      steps: [
        { tool: "get_document" },
        { tool: "add_extrude", args: { profiles: [region], depth: 10, name: "Plate" } },
        { tool: "delete_feature", args: { features: ["No such feature"], confirmed: true } },
      ],
    });
    expect(r).toMatchObject({ ok: false, failed_step: 2, rolled_back: 1 });
    expect(r.reason).toMatch(/^delete_feature failed: /);
    expect(branch(id).doc).toEqual(before);
    // Nothing changed before the failure → nothing to roll back.
    const n = branch(id).seq;
    const r2 = await call("batch", { document_id: id, steps: [{ tool: "list_features", expect: { "features": { length: 5 } } }] });
    expect(r2).toMatchObject({ ok: false, failed_step: 0, rolled_back: 0 });
    expect(branch(id).seq).toBe(n);
    const kept = await call("batch", { document_id: id, rollback: false, steps: [{ tool: "add_extrude", args: { profiles: [region], depth: 10, name: "Plate" } }, { tool: "list_features", expect: { "features": { length: 9 } } }] });
    expect(kept).toMatchObject({ ok: false, rolled_back: 0, kept: 1 });
    expect(Object.keys(features(id))).toHaveLength(2);
  });

  it("batch: refuses mixed documents and branches, nesting, non-document tools and too many steps, before running anything", async () => {
    const { id } = await plateDoc("Batch refusals");
    const n = branch(id).seq;
    const other = await plateDoc("Other");
    const cases: [Record<string, unknown>[], RegExp][] = [
      [[{ tool: "set_variable", args: { name: "depth", value: 3 } }, { tool: "set_variable", args: { document_id: other.id, name: "depth", value: 3 } }], /a batch is one document/],
      [[{ tool: "set_variable", args: { branch: "elsewhere", name: "depth", value: 3 } }], /a batch is one branch/],
      [[{ tool: "batch", args: { steps: [] } }], /batches do not nest/],
      [[{ tool: "create_document", args: { name: "x" } }], /cannot be a batch step/],
      [[{ tool: "create_branch", args: { name: "x" } }], /cannot be a batch step/],
      [[{ tool: "frobnicate" }], /There is no tool "frobnicate"/],
    ];
    for (const [steps, why] of cases) {
      const r = await call("batch", { document_id: id, steps });
      expect(r, JSON.stringify(steps)).toMatchObject({ ok: false, rolled_back: 0 });
      expect(r.reason).toMatch(why);
      expect(r.reason).toMatch(/Nothing was run/);
    }
    const tooMany = await call("batch", { document_id: id, steps: Array.from({ length: MAX_STEPS + 1 }, () => ({ tool: "list_features" })) });
    expect(tooMany.ok).toBe(false);
    expect(String(tooMany.error)).toMatch(/at most 32/);
    expect(branch(id).seq).toBe(n);
  });

  it("batch: when someone else edits during the batch, rollback is refused instead of undoing their work", async () => {
    const { id, region } = await plateDoc("Batch contested");
    mock.afterOp = (doc, b) => {
      mock.afterOp = null;
      mock.foreignOp(doc, b, { op: "set_variable", tab: "ps1", name: "theirs", expr: "1 mm" });
    };
    const r = await call("batch", {
      document_id: id,
      steps: [
        { tool: "add_extrude", args: { profiles: [region], depth: 10, name: "Plate" } },
        { tool: "list_features", expect: { "features": { length: 7 } } },
      ],
    });
    expect(r).toMatchObject({ ok: false, failed_step: 1, rolled_back: 0 });
    expect(r.rollback_error).toMatch(/someone else changed the branch/);
    expect((branch(id).doc.tabs.ps1.kind as { variables: Record<string, string> }).variables.theirs).toBe("1 mm");
  });

  it("undo and redo: counts, to_seq, and nothing to undo", async () => {
    const { id } = await plateDoc("Undo");
    const at = () => (branch(id).doc.tabs.ps1.kind as { variables: Record<string, string> }).variables.depth;
    for (const v of [11, 12, 13]) await call("set_variable", { document_id: id, name: "depth", value: v });
    const u = await call("undo", { document_id: id, count: 2 });
    expect(u).toMatchObject({ ok: true, undone: 2 });
    expect((u.ops as { of: number }[]).map((o) => o.of)).toEqual([branch(id).seq - 2, branch(id).seq - 3].map((x) => x));
    expect(at()).toBe("11 mm");
    expect(await call("redo", { document_id: id })).toMatchObject({ ok: true, redone: 1 });
    expect(at()).toBe("12 mm");
    const tooMany = await call("redo", { document_id: id, count: 5 });
    expect(tooMany).toMatchObject({ ok: false, nothing_changed: true });
    expect(tooMany.error).toMatch(/only 1 of yours/);
    expect(await call("undo", { document_id: id, count: 1, to_seq: 1 })).toMatchObject({ ok: false, error: "Pass count or to_seq, not both." });
    const empty = (await call("create_document", { name: "Empty" })).document as { id: string };
    expect(await call("undo", { document_id: empty.id })).toMatchObject({ ok: false, error: expect.stringMatching(/nothing to undo/) });
  });

  it("try_variables: measures with the trial values, then reverts; nothing is kept", async () => {
    const { id, region } = await plateDoc("What if");
    await call("add_extrude", { document_id: id, profiles: [region], depth: "depth", name: "Plate" });
    const before = structuredClone(branch(id).doc);
    const seq = branch(id).seq;
    const r = await call("try_variables", { document_id: id, variables: { depth: 25 } });
    expect(r).toMatchObject({ ok: true, reverted: true, variables: { depth: { from: "10 mm", to: "25 mm", scope: "Component 1" } }, measurements: { part_count: 1, tab: { id: "ps1" } } });
    expect((r.measurements as { parts: unknown[] }).parts).toHaveLength(1);
    expect(branch(id).doc).toEqual(before);
    expect(branch(id).seq).toBe(seq + 2);
    // Unknown variable: refused before anything is written.
    const bad = await call("try_variables", { document_id: id, variables: { nope: 1 } });
    expect(bad).toMatchObject({ ok: false });
    expect(bad.error).toMatch(/no variable "nope".*Nothing was changed/);
    expect(branch(id).seq).toBe(seq + 2);
  });

  it("try_variables: if the branch moved meanwhile, puts the old values back as a new edit", async () => {
    const { id } = await plateDoc("What if, contested");
    mock.afterOp = (doc, b) => {
      mock.afterOp = null;
      mock.foreignOp(doc, b, { op: "set_variable", tab: "ps1", name: "theirs", expr: "2 mm" });
    };
    const r = await call("try_variables", { document_id: id, variables: { depth: "3 * 7 mm" } });
    expect(r).toMatchObject({ ok: true, reverted: true, reverted_by: expect.stringMatching(/undo was refused/) });
    const vars = (branch(id).doc.tabs.ps1.kind as { variables: Record<string, string> }).variables;
    expect(vars).toMatchObject({ depth: "10 mm", theirs: "2 mm" });
  });

  it("document archives: export writes the ZIP here, import makes a new document from it", async () => {
    const { id } = await plateDoc("Archive me");
    const dir = mkdtempSync(join(tmpdir(), "gc-mcp-archive-"));
    const path = join(dir, "plate.thrivima.zip");
    const ex = await call("export_document_archive", { document_id: id, path });
    expect(ex).toMatchObject({ ok: true, path, server_filename: "Archive me.thrivima.zip" });
    expect(ex.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(path).subarray(0, 2).toString()).toBe("PK");
    const im = await call("import_document_archive", { path, name: "Restored" });
    expect(im).toMatchObject({ ok: true, verified: true, name: "Restored", ops: 3, file: "plate.thrivima.zip" });
    expect(mock.docs.has(String(im.document_id))).toBe(true);
    expect(Buffer.from(mock.imports.at(-1)!).equals(readFileSync(path))).toBe(true);
    writeFileSync(join(dir, "junk.zip"), "not a zip");
    const bad = await call("import_document_archive", { path: join(dir, "junk.zip") });
    expect(bad.ok).toBe(false);
    expect(String(bad.error)).toMatch(/not a ZIP/);
  });
});
