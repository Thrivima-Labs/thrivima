/**
 * The drivetrain MCP tools through the SDK client against the mocked REST
 * layer: a mecanum base is created (ops checked with gc-wasm and saved as one
 * change), driven forward, sideways and round, and its odometry read back.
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

describe("mobile base MCP tools", () => {
  it("lists them with the right hints", async () => {
    const { tools } = await client.listTools();
    const get = (n: string) => tools.find((t) => t.name === n)!;
    expect(get("create_mobile_base").inputSchema.required).toEqual(["document_id", "kind"]);
    expect(get("set_drive_velocity").annotations?.readOnlyHint).toBe(false);
    expect(get("read_odometry").annotations?.readOnlyHint).toBe(true);
  });

  it("creates a mecanum base, drives it and reads odometry", async () => {
    const doc = await call("create_document", { name: "Robot", template: "blank" });
    const id = (doc.document as { id: string }).id;
    const before = mock.docs.get(id)!.ops.length;
    const made = await call("create_mobile_base", { document_id: id, kind: "mecanum", wheel_diameter_mm: 100, wheelbase_mm: 400, track_width_mm: 450 });
    expect(made.ok, made.error).toBe(true);
    expect(mock.docs.get(id)!.ops.length).toBe(before + 1);
    expect(made.assembly.name).toBe("Mobile base");
    expect(made.geometry).toMatchObject({ wheelbase_mm: 400, track_width_mm: 450 });
    expect(made.built).toMatchObject({ wheels: 4, joints: 4, instances: 61 });

    const fwd = await call("set_drive_velocity", { document_id: id, vx: 0.5, duration_s: 2 });
    expect(fwd.ok, fwd.error).toBe(true);
    expect(fwd.odometry.x_m).toBeCloseTo(1, 6);
    const side = await call("set_drive_velocity", { document_id: id, vy: -0.25, duration_s: 2 });
    expect(side.odometry.y_m).toBeCloseTo(-0.5, 6);
    const spin = await call("set_drive_velocity", { document_id: id, omega: -1, duration_s: 0.5 });
    expect(spin.odometry.theta_rad).toBeCloseTo(-0.5, 6);
    const read = await call("read_odometry", { document_id: id });
    expect(read).toMatchObject({ ok: true, odometry: { x_m: 1, y_m: -0.5, theta_rad: -0.5, time_s: 4.5 } });
    expect(mock.docs.get(id)!.ops.length).toBe(before + 4);
  });
});
