// E2E: mobile bases through MCP (the stdio server against a real gc-server). For each drive type — differential
// (traction and pneumatic wheels), mecanum, 3- and 4-wheel omni, swerve and tank — create_mobile_base builds the base
// and every library part it uses rebuilds on the server without an error; the drive reads its wheelbase and track
// back from the parts. On the mecanum base, set_drive_velocity drives forward, sideways and round and read_odometry
// agrees with v·t; on the differential base a sideways command is dropped and said so.
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/drivetrain-mcp.mjs [url] [outDir]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, step } from "./lib/common.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import * as shell from "./lib/shell.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("drivetrain-mcp: skipped in local mode (library parts are built by the GraphiCAD server)");
  process.exit(0);
}
const result = { bases: {} };

step("an account and an MCP token");
const who = { name: "Robocon Bot", email: `drive${Date.now()}${Math.floor(Math.random() * 1e4)}@example.com`, password: shell.PASSWORD };
const reg = await fetch(new URL("api/auth/register", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(who) });
assert(reg.ok, "registered", reg.status);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

const BASES = [
  ["differential", { kind: "differential", wheel: "traction", wheel_diameter_mm: 100, wheelbase_mm: 400, track_width_mm: 450 }],
  ["pneumatic", { kind: "differential", wheel: "pneumatic", wheel_diameter_mm: 200, wheelbase_mm: 500, track_width_mm: 520, motor: "pg42", ratio: 27 }],
  ["mecanum", { kind: "mecanum", wheel_diameter_mm: 100, wheelbase_mm: 400, track_width_mm: 450 }],
  ["omni3", { kind: "omni", omni_wheels: 3, wheel_diameter_mm: 100, track_width_mm: 420 }],
  ["omni4", { kind: "omni", omni_wheels: 4, wheel_diameter_mm: 127, wheelbase_mm: 380, track_width_mm: 380 }],
  ["swerve", { kind: "swerve", wheel: "traction", wheel_diameter_mm: 100, wheelbase_mm: 450, track_width_mm: 450 }],
  ["tank", { kind: "tank", wheel_diameter_mm: 100, wheelbase_mm: 500, track_width_mm: 480, track_pitch_mm: 25 }],
  ["bldc", { kind: "mecanum", wheel_diameter_mm: 152, wheelbase_mm: 500, track_width_mm: 620, motor: "bldc57", ratio: 15 }],
];
const docs = {};
for (const [name, params] of BASES) {
  step(`create_mobile_base: ${name}`);
  const doc = await mcp.call("create_document", { name: `Base ${name}`, template: "blank" });
  const id = doc.document.id;
  docs[name] = id;
  const t0 = Date.now();
  const r = await mcp.call("create_mobile_base", { document_id: id, ...params });
  const broken = Array.isArray(r.rebuilt) ? r.rebuilt.filter((p) => p.errors) : [];
  assert(Array.isArray(r.rebuilt) && r.rebuilt.length > 0, `${name}: the server rebuilt the base's parts`, r.rebuilt);
  assert(broken.length === 0, `${name}: every library part rebuilds without an error`, broken);
  assert(r.rebuilt.every((p) => p.errors || p.parts === 1), `${name}: each library configuration makes one solid part`, r.rebuilt.filter((p) => p.parts !== 1));
  if (name !== "omni3" && name !== "tank") {
    assert(Math.abs(r.geometry.wheelbase_mm - params.wheelbase_mm) < 0.01, `${name}: wheelbase read back from the parts`, r.geometry);
    assert(Math.abs(r.geometry.track_width_mm - params.track_width_mm) < 0.01, `${name}: track width read back from the parts`, r.geometry);
  }
  result.bases[name] = { ms: Date.now() - t0, built: r.built, parts: r.rebuilt.length, notes: r.notes ?? [] };
}

step("mecanum: drive and read odometry");
const m = docs.mecanum;
const a = await mcp.call("set_drive_velocity", { document_id: m, vx: 0.4, duration_s: 2.5 });
assert(Math.abs(a.odometry.x_m - 1) <= 0.02, "forward 0.4 m/s × 2.5 s = 1 m (2 %)", a.odometry);
const b = await mcp.call("set_drive_velocity", { document_id: m, vy: -0.2, duration_s: 1 });
assert(Math.abs(b.odometry.y_m + 0.2) <= 0.004, "right 0.2 m/s × 1 s", b.odometry);
const c = await mcp.call("set_drive_velocity", { document_id: m, omega: Math.PI, duration_s: 0.5 });
assert(Math.abs(c.odometry.theta_deg - 90) <= 1.8, "a quarter turn", c.odometry);
const read = await mcp.call("read_odometry", { document_id: m });
assert(JSON.stringify(read.odometry) === JSON.stringify(c.odometry), "read_odometry returns what the last drive left", read.odometry);
result.mecanum = read.odometry;

step("differential: no sideways motion");
const d = await mcp.call("set_drive_velocity", { document_id: docs.differential, vx: 0.3, vy: 0.3, duration_s: 1 });
assert(/cannot move sideways/.test(d.note ?? "") && Math.abs(d.odometry.y_m) < 1e-9 && Math.abs(d.odometry.x_m - 0.3) < 0.006, "vy dropped, vx kept", d);

await mcp.close();
writeFileSync(join(out, "drivetrain-mcp-result.json"), JSON.stringify(result, null, 1));
await finish(null, result);
