/**
 * `deform` and `inspect_face_uv` through the MCP server (official SDK client,
 * in-memory transport) against the mocked REST layer: listing and schemas,
 * argument validation before anything reaches the server, the dry run
 * (preview ops on …/analysis, nothing saved), the saved feature with its
 * report, a G2 ask that comes back G1 with a warning, and editing.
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

async function call(name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as { type: string; text: string }[])[0].text;
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as Record<string, any> & { ok: boolean; isError: boolean };
}

let docId = "";
let top = "";

beforeAll(async () => {
  loadKernel();
  mock = mockServer();
  const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, buildTools(rest));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const doc = await call("create_document", { name: "Shell" });
  docId = (doc.document as { id: string }).id;
  const sk = await call("create_sketch", { document_id: docId, plane: "top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 20, height: 20, fixed: true }] });
  const ex = await call("add_extrude", { document_id: docId, profiles: [(sk.regions as { ref: string }[])[0].ref], depth: 10 });
  top = `face:${(ex.feature as { id: string }).id}.end`;
});

const centre = [{ u: 1, v: 1, dn: 5 }, { u: 2, v: 1, dn: 5 }, { u: 1, v: 2, dn: 5 }, { u: 2, v: 2, dn: 5 }];

describe("deform over MCP", () => {
  it("lists deform, inspect_face_uv and add_deform with worked examples", async () => {
    const { tools } = await client.listTools();
    const deform = tools.find((t) => t.name === "deform")!;
    expect(deform).toBeTruthy();
    expect(tools.some((t) => t.name === "inspect_face_uv")).toBe(true);
    expect(tools.some((t) => t.name === "add_deform")).toBe(true);
    const props = deform.inputSchema.properties as Record<string, any>;
    expect(Object.keys(props)).toEqual(expect.arrayContaining(["document_id", "faces", "grid", "moves", "continuity", "lock_border", "symmetry", "lattice", "lattice_moves", "refit_tolerance_mm", "dry_run"]));
    expect(props.moves.items.required).toEqual(["u", "v"]);
    expect(deform.description).toMatch(/Example: \{"faces"/);
    // The catalogue tool carries the example too (an opaque Data field is what makes models guess).
    const add = tools.find((t) => t.name === "add_deform")!;
    expect(JSON.stringify(add.inputSchema)).toMatch(/\\"dn\\": 5/);
  });

  it("refuses malformed moves before anything reaches the server", async () => {
    const before = mock.requests.length;
    const both = await call("deform", { document_id: docId, faces: [top], moves: [{ u: 1, v: 1 }] });
    expect(both.ok).toBe(false);
    expect(both.error).toMatch(/exactly one of dn .* or xyz/);
    const outside = await call("deform", { document_id: docId, faces: [top], grid: [3, 3], moves: [{ u: 3, v: 0, dn: 1 }] });
    expect(outside.error).toMatch(/outside the 3 × 3 grid/);
    const typo = await call("deform", { document_id: docId, faces: [top], movez: [] });
    expect(typo.isError).toBe(true);
    expect(typo.error).toMatch(/movez: is not a known argument/);
    const wrongMode = await call("deform", { document_id: docId, mode: "body_cage", moves: centre });
    expect(wrongMode.error).toMatch(/lattice_moves/);
    expect(mock.analyses.length).toBe(0);
    expect(mock.docs.get(docId)!.ops.length).toBe(2);
    expect(mock.requests.length).toBeGreaterThanOrEqual(before);
  });

  it("inspect_face_uv asks the kernel for the face's cage", async () => {
    const r = await call("inspect_face_uv", { document_id: docId, face: top, grid: [5, 4] });
    expect(r).toMatchObject({ ok: true, cage_ok: true, grid: [5, 4], u_runs_along: [1, 0, 0] });
    expect(mock.analyses.at(-1)).toMatchObject({ kind: "face_uv", face: top, grid: [5, 4] });
  });

  it("dry_run reports the measured deviation without saving", async () => {
    const ops = mock.docs.get(docId)!.ops.length;
    const r = await call("deform", { document_id: docId, faces: [top], moves: centre, dry_run: true });
    expect(r).toMatchObject({ ok: true, status: "dry_run", feature_status: "ok", report: { faces_changed: 1, max_deviation_mm: 0.0001, refit_ok: true } });
    // The report keeps numbers, not the cage's sample grid.
    expect(r.report.cages[0]).toEqual({ face: "face:box:1", grid: [4, 4], closed: [false, false], surface: "plane", moved_points: [{ u: 1, v: 1, offset_mm: [0, 0, 5] }] });
    const req = mock.analyses.at(-1)!;
    expect(req.kind).toBe("feature_status");
    const [op] = req.preview as { op: string; feature: { kind: string; id: string; params: Record<string, any> } }[];
    expect(op.op).toBe("add_feature");
    expect(op.feature.kind).toBe("deform");
    expect(req.feature).toBe(op.feature.id);
    expect(op.feature.params.moves).toEqual({ t: "json", v: centre });
    expect(op.feature.params.continuity).toEqual({ t: "choice", v: "g1" });
    expect(mock.docs.get(docId)!.ops.length).toBe(ops);
  });

  it("saves one Deform feature and returns its report and verdict", async () => {
    const r = await call("deform", { document_id: docId, faces: [top], moves: centre, falloff_mm: 4, symmetry: { plane: "plane:right" } });
    expect(r).toMatchObject({ ok: true, status: "ok", feature: { kind: "deform" }, report: { faces_changed: 1 } });
    expect(r.verdict).toBe("Deviation 0.000 mm · border gap 0.00°");
    const saved = mock.docs.get(docId)!.ops.at(-1) as { op: string; feature: { kind: string; name: string; params: Record<string, any> } };
    expect(saved.op).toBe("add_feature");
    expect(saved.feature.name).toBe("Deform 1");
    expect(saved.feature.params.falloff_mm).toEqual({ t: "expr", v: "4 mm" });
    expect(saved.feature.params.symmetry).toEqual({ t: "refs", v: ["plane:right"] });
  });

  it("a G2 ask beside a sharp edge comes back G1 with a warning, and edits keep one undo step", async () => {
    const r = await call("deform", { document_id: docId, feature: "Deform 1", faces: [top], moves: centre, continuity: "g2" });
    expect(r.status).toBe("warning");
    expect(r.message).toMatch(/G2/);
    expect(r.report.border_tangent_gap_deg[0]).toMatchObject({ requested: "g2", achieved: "g1" });
    const edit = mock.docs.get(docId)!.ops.at(-1) as { op: string; ops: { op: string; key: string }[] };
    expect(edit.op).toBe("batch");
    expect(edit.ops.every((o) => o.op === "set_param")).toBe(true);
    expect(edit.ops.map((o) => o.key)).toContain("continuity");
  });
});
