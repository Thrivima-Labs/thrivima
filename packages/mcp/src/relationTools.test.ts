/**
 * The relationship tools over MCP against the mocked REST layer: linked
 * documents' versions and the used-by index come from the server
 * (relationOptions.ts), a server without used-by (404) still answers, and the
 * two mutating tools post one op each.
 */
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
let rest: Rest;

type Result = Record<string, unknown> & { ok: boolean; isError: boolean };
async function call(name: string, args: Record<string, unknown> = {}): Promise<Result> {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Result;
}

beforeAll(async () => {
  loadKernel();
  mock = mockServer();
  rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, buildTools(rest));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
});

/** A bearing document with versions V1, V2, and a bench whose assembly pins the bearing at V1. */
async function bench(): Promise<{ bench: string; bearing: string; asm: string }> {
  const src = ((await call("create_document", { name: "Bearing 6204" })).document as { id: string }).id;
  const v1 = ((await call("create_version", { document_id: src, name: "V1" })).version as { id: string }).id;
  await call("create_version", { document_id: src, name: "V2" });
  const id = ((await call("create_document", { name: "Bench" })).document as { id: string }).id;
  expect(await call("set_document_variable", { document_id: id, name: "wheel_d", value: 400 })).toMatchObject({ ok: true });
  const asm = ((await call("create_tab", { document_id: id, type: "assembly", name: "Main assembly" })).tab as { id: string }).id;
  await rest.postOp(id, "main", { op: "set_entry", tab: asm, collection: "instances", id: "i1", value: { id: "i1", name: "Bearing", source: { document: src, tab: "ps1", part: "b1", version: v1 } } } as never);
  await rest.postOp(id, "main", { op: "set_entry", tab: asm, collection: "instances", id: "i2", value: { id: "i2", name: "Frame", source: { document: id, tab: "ps1", part: "b1" } } } as never);
  return { bench: id, bearing: src, asm };
}

describe("relationship tools over MCP", () => {
  it("lists the tools, reads linked versions and the used-by index, and answers without it", async () => {
    const { tools } = await client.listTools();
    const by = Object.fromEntries(tools.map((t) => [t.name, t]));
    for (const n of ["get_relationships", "mark_scaffold", "waive_relation_issue"]) expect(by[n]?.inputSchema.properties).toHaveProperty("document_id");
    expect(by.get_relationships.annotations?.readOnlyHint).toBe(true);
    expect(by.mark_scaffold.annotations?.readOnlyHint).toBe(false);
    expect(by.get_dependencies.inputSchema.properties).toHaveProperty("scope");

    const { bench: id, bearing, asm } = await bench();
    // No used-by index on this server yet (404): the graph still comes back.
    const r = await call("get_relationships", { document_id: id });
    expect(r).toMatchObject({ ok: true, rules: expect.stringMatching(/^off/) });
    const edges = r.edges as Record<string, unknown>[];
    expect(edges.find((e) => e.from === `doc:${bearing}`)).toMatchObject({ to: asm, version: "V1 (pinned)", status: "newer", note: "V2 is newer than V1", holders: ["Bearing"] });
    expect((r.nodes as Record<string, unknown>[]).find((n) => n.id === `doc:${bearing}`)).toMatchObject({ name: "Bearing 6204", kind: "external" });
    expect((r.issues as { rule: string; edge?: string }[]).find((i) => i.rule === "newer")?.edge).toMatch(new RegExp(`^instance:doc:${bearing}->${asm}@`));
    expect(mock.requests).toContain(`GET /documents/${id}/used-by`);

    mock.usedBy.set(id, { used_by: [{ document: "X", name: "Bench v2", source_tab: asm, consumer_tab: "a", kind: "subassembly", version: "" }], hidden: 2 });
    const r2 = await call("get_relationships", { document_id: id, tab: "Main assembly", depth: 1 });
    const names = (r2.nodes as { id: string; name: string }[]).map((n) => n.name);
    expect(names).toEqual(expect.arrayContaining(["Bench v2", "Main assembly", "Component 1", "Bearing 6204"]));
    expect((r2.edges as Record<string, unknown>[]).find((e) => e.to === "used:X")).toMatchObject({ kind: "uses_this", version: "main" });

    const deps = await call("get_dependencies", { document_id: id, scope: "document", target: "Main assembly" });
    expect(deps).toMatchObject({ ok: true, scope: "document", tab: { id: asm, kind: "assembly" } });
    expect((deps.upstream as { id: string }[]).map((u) => u.id).sort()).toEqual([`doc:${bearing}`, "ps1"].sort());
    const trace = await call("get_dependencies", { document_id: id, scope: "document", target: "#wheel_d" });
    expect(trace).toMatchObject({ ok: true, kind: "variable", trace: { name: "wheel_d", summary: "used nowhere yet" } });
  });

  it("marks a Scaffold and waives an issue with one op each", async () => {
    const { bench: id, asm } = await bench();
    const seq = () => mock.docs.get(id)!.branches.get("main")!.seq;
    const before = seq();
    const m = await call("mark_scaffold", { document_id: id, tab: "Component 1", scaffold: true });
    expect(m).toMatchObject({ ok: true, rules: "on", summary: "Marked Component 1 as a Scaffold" });
    expect(seq()).toBe(before + 1);
    const g = await call("get_relationships", { document_id: id });
    const newer = (g.issues as { rule: string; edge: string }[]).find((i) => i.rule === "newer")!;
    const w = await call("waive_relation_issue", { document_id: id, edge: newer.edge, reason: "V2 changes only the seal" });
    expect(w).toMatchObject({ ok: true, rule: "newer" });
    expect(seq()).toBe(before + 2);
    const doc = mock.docs.get(id)!.branches.get("main")!.doc;
    const relations = (doc.tabs[asm].kind as { collections: Record<string, Record<string, { reason: string }>> }).collections.relations;
    expect(relations[`waive:${newer.edge}`].reason).toBe("V2 changes only the seal");
    const bad = await call("waive_relation_issue", { document_id: id, edge: "derived:x->y", reason: "no" });
    expect(bad).toMatchObject({ ok: false, isError: true });
    expect(bad.error).toContain(newer.edge);
    expect(seq()).toBe(before + 2);
  });
});
