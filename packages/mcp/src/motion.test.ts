/**
 * Motion study tools over MCP (motionTools.ts) against the mocked REST layer: a two-joint arm with two timed motors,
 * schema and semantic validation, dry run (nothing written), a saved run read back (and marked stale after a change),
 * and the CSV export's columns. The mock has no geometry, so masses (and torques) are covered by the app's tests.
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
  return { isError: !!r.isError, ...(JSON.parse(text) as Record<string, unknown>) } as unknown as Record<string, any> & { ok: boolean };
}

const T = (x: number) => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const conn = (id: string, instance: string, origin: number[]) => ({ id, instance, origin, x_axis: [1, 0, 0], z_axis: [0, 1, 0] });
const rev = (id: string, name: string, a: string, b: string) => ({ id, name, kind: "revolute", a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false });
const inst = (id: string, name: string, x: number, fixed = false) => ({ id, name, kind: "part", source: { document: "", tab: "none", part: id }, transform: T(x), fixed, suppressed: false, hidden: false });

const ARM = {
  instances: { base: inst("base", "Base", 0, true), upper: inst("upper", "Upper arm", 0), fore: inst("fore", "Forearm", 200) },
  connectors: { c0: conn("c0", "base", [0, 0, 0]), c1: conn("c1", "upper", [0, 0, 0]), c2: conn("c2", "upper", [200, 0, 0]), c3: conn("c3", "fore", [0, 0, 0]) },
  mates: { j1: rev("j1", "Shoulder", "c0", "c1"), j2: rev("j2", "Elbow", "c2", "c3") },
};
const DEF = {
  name: "Reach",
  motors: [
    { name: "Shoulder motor", joint: "Shoulder", speed: 90, acceleration: 360, duration: 1, rated: 0.5 },
    { name: "Elbow motor", joint: "Elbow", speed: 120, acceleration: 600, duration: 0.75, after: "Shoulder motor", start: 0.25, direction: "negative" },
  ],
};

let doc = "";
beforeAll(async () => {
  loadKernel();
  mock = mockServer();
  const rest = new Rest({ url: "http://gc.test", token: "gcp_test", fetch: mock.fetch });
  const server = createServer({ url: "http://gc.test", token: "gcp_test" }, buildTools(rest));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  doc = (await call("create_document", { name: "Arm", template: "blank" })).document.id;
  const made = await call("apply_ops", { document_id: doc, ops: [{ op: "create_tab", tab: { id: "asm", name: "Arm assembly", order: "X", kind: { type: "assembly", collections: ARM } } }] });
  expect(made.ok).toBe(true);
});

const studies = async () => {
  const r = await mock.fetch(`http://gc.test/api/documents/${doc}/branches/main`, { headers: { authorization: "Bearer gcp_test" } });
  const head = (await r.json()) as { doc: { tabs: Record<string, { kind: { collections?: Record<string, Record<string, unknown>> } }> } };
  return head.doc.tabs.asm.kind.collections?.motion_studies ?? {};
};

describe("motion study tools", () => {
  it("are listed with their schemas", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name);
    for (const n of ["run_motion_study", "read_motion_results", "export_motion_csv"]) expect(names).toContain(n);
  });

  it("validate like every tool: the schema first, then the study", async () => {
    const bad = await call("run_motion_study", { document_id: doc, definition: { name: "X", motors: [{ name: "M", joint: "Shoulder", speed: 90, acceleration: 0, duration: 1 }] } });
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/was not run/);
    expect(bad.error).toMatch(/acceleration/);
    const noJoint = await call("run_motion_study", { document_id: doc, definition: { name: "X", motors: [{ name: "M", joint: "Wrist", speed: 90, acceleration: 100, duration: 1 }] } });
    expect(noJoint.error).toMatch(/no revolute or slider joint "Wrist"; joints: Shoulder, Elbow/);
    const overlap = await call("run_motion_study", { document_id: doc, definition: { name: "X", motors: [{ name: "A", joint: "Shoulder", speed: 90, acceleration: 100, duration: 1 }, { name: "B", joint: "Shoulder", speed: 90, acceleration: 100, duration: 1, start: 0.5 }] } });
    expect(overlap.error).toMatch(/at the same time/);
    expect(await studies()).toEqual({});
  });

  it("runs a dry run without writing anything", async () => {
    const r = await call("run_motion_study", { document_id: doc, definition: DEF, dry_run: true });
    expect(r.ok).toBe(true);
    expect(r.dry_run).toBe(true);
    expect(r.results.cycle_time_s).toBeCloseTo(2, 9);
    expect(r.results.motors.map((m: { name: string; start_s: number; end_s: number }) => [m.name, m.start_s, m.end_s])).toEqual([["Shoulder motor", 0, 1], ["Elbow motor", 1.25, 2]]);
    expect(r.results.warnings.join(" ")).toMatch(/No part has a mass/);
    expect(r.results.torque_formula).toMatch(/M\(q\)·q̈ \+ G\(q\)/);
    expect(await studies()).toEqual({});
  });

  it("saves the study with its results, reads them back, and marks them stale after a change", async () => {
    const r = await call("run_motion_study", { document_id: doc, tab: "Arm assembly", definition: DEF });
    expect(r.ok).toBe(true);
    expect(r.saved).toBe(true);
    const saved = Object.values(await studies()) as { name: string; motors: { after?: string; id: string; direction: number }[]; last_run?: { cycle_time: number } }[];
    expect(saved).toHaveLength(1);
    expect(saved[0].name).toBe("Reach");
    expect(saved[0].motors[1].after).toBe(saved[0].motors[0].id);
    expect(saved[0].motors[1].direction).toBe(-1);
    expect(saved[0].last_run?.cycle_time).toBeCloseTo(2, 9);
    const list = await call("read_motion_results", { document_id: doc });
    expect(list.studies).toEqual([expect.objectContaining({ name: "Reach", motors: 2, cycle_time_s: 2, stale: false })]);
    const one = await call("read_motion_results", { document_id: doc, study: "reach" });
    expect(one.stale).toBe(false);
    expect(one.study.motors[1]).toMatchObject({ name: "Elbow motor", joint: "Elbow", after: "Shoulder motor", direction: "negative" });
    expect(one.results.motors[0].peak_speed).toMatch(/^90 deg\/s$/);
    // Moving the arm's pose changes where the study starts: the saved results go stale.
    await call("apply_ops", { document_id: doc, ops: [{ op: "set_entry", tab: "asm", collection: "instances", id: "fore", value: { ...ARM.instances.fore, transform: T(200.5) } }] });
    expect((await call("read_motion_results", { document_id: doc, study: "Reach" })).stale).toBe(true);
    // Running it again by name replaces the results (one study, not two).
    expect((await call("run_motion_study", { document_id: doc, study: "Reach" })).ok).toBe(true);
    expect(Object.keys(await studies())).toHaveLength(1);
    expect((await call("read_motion_results", { document_id: doc, study: "Reach" })).stale).toBe(false);
  });

  it("exports the samples as CSV with the expected columns", async () => {
    const dir = mkdtempSync(join(tmpdir(), "gc-motion-"));
    const r = await call("export_motion_csv", { document_id: doc, study: "Reach", path: join(dir, "reach.csv") });
    expect(r.ok).toBe(true);
    expect(r.columns).toEqual(["time_s", "Shoulder_deg", "Shoulder_deg_s", "Elbow_deg", "Elbow_deg_s", "Shoulder_motor_accel_deg_s2", "Shoulder_motor_torque_Nm", "Elbow_motor_accel_deg_s2", "Elbow_motor_torque_Nm"]);
    const lines = readFileSync(r.path, "utf8").trim().split("\n");
    expect(lines).toHaveLength(1 + 121);
    expect(r.rows).toBe(121);
    expect((await call("export_motion_csv", { document_id: doc, study: "Nope", path: join(dir, "x.csv") })).error).toMatch(/No motion study "Nope"/);
  });
});
