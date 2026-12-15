#!/usr/bin/env node
// Rebuild benchmark: hole patterns on a lofted, hollow body of ~200 faces (perf/hole-patterns).
//
// It starts the gc-server binary you name on its own database, builds the part through the MCP
// tools (graphicad-mcp over stdio, the path an agent's capture_view rebuild profile measures), then
// times cold rebuilds: the server is restarted before every run, so nothing comes from the
// regeneration cache. Per-feature ms are the regenerate response's (what capture_view's `perf` shows).
//
//   node examples/perf/hole-bench.mjs --server target/release/gc-server [--runs 3] [--json]
//        [--port 8197] [--db /tmp/perf/bench-db]   # reuse a built document: compare two binaries on it
//        [--out result.json] [--stl dir]           # write the result / the part's STL and snapshot
//
// The part, like a robot's belly pan: nine superellipse spline sections lofted along X, a second
// loft inset by the wall removed from it (a manual shell), end walls, the top cut off at the seam,
// floor bosses, columns and vents; then six Hole features of 8 to 24 holes each, blind and through.
import http from "node:http";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { Client } from "../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import { snapshot } from "./snapshot.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../..");
const argv = process.argv.slice(2);
const opt = (k, d) => {
  const i = argv.indexOf(`--${k}`);
  return i >= 0 ? argv[i + 1] : d;
};
const flag = (k) => argv.includes(`--${k}`);
const server = path.resolve(opt("server", path.join(process.env.CARGO_TARGET_DIR ?? path.join(root, "target"), "release/gc-server")));
const port = +opt("port", "8197");
const runs = +opt("runs", "3");
const json = flag("json");
const dbDir = path.resolve(opt("db", `/tmp/gc-hole-bench-${process.pid}`));
const url = `http://127.0.0.1:${port}`;
const log = (...a) => (json ? console.error(...a) : console.log(...a));
const r3 = (v) => Math.round(v * 1000) / 1000;

// ------------------------------------------------------------------ server
let proc = null;
async function startServer() {
  mkdirSync(dbDir, { recursive: true });
  proc = spawn(server, [], {
    cwd: dbDir,
    env: { ...process.env, GC_DB: path.join(dbDir, "bench.db"), GC_BIND: `127.0.0.1:${port}`, GC_DISABLE_MCP: "true", GC_REGEN_CACHE: "on" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  proc.stderr.on("data", (d) => (err = (err + d).slice(-4000)));
  for (let i = 0; i < 200; i++) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return;
    } catch {}
    if (proc.exitCode !== null) throw new Error(`gc-server exited: ${err}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`gc-server did not start on ${url}: ${err}`);
}
async function stopServer() {
  if (!proc) return;
  const p = proc;
  proc = null;
  const done = new Promise((r) => p.once("exit", r));
  p.kill("SIGTERM");
  await Promise.race([done, new Promise((r) => setTimeout(r, 5000))]);
  if (p.exitCode === null) p.kill("SIGKILL");
}

async function rest(pathname, body, token, cookie) {
  // node:http, not fetch: undici's default headers timeout is 300 s, and a cold rebuild of a few
  // hundred faces on the per-hole path takes longer than that — the run then reports
  // `Headers Timeout Error` instead of a number. This waits as long as the server needs.
  const payload = body ? JSON.stringify(body) : undefined;
  const req = http.request(`${url}/api${pathname}`, {
    method: body ? "POST" : "GET",
    headers: {
      ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
    },
    timeout: 0,
  });
  return await new Promise((resolve, reject) => {
    req.on("error", reject);
    req.on("response", (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        if (res.statusCode && res.statusCode >= 400) return reject(new Error(`${pathname}: ${res.statusCode} ${text.slice(0, 300)}`));
        let data;
        try { data = JSON.parse(text); } catch { return reject(new Error(`${pathname}: not JSON: ${text.slice(0, 200)}`)); }
        resolve({ data, cookie: res.headers["set-cookie"]?.split(";")[0] });
      });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

// ------------------------------------------------------------------ the part
function superellipse(cx, cy, a, b, n, N = 24) {
  return Array.from({ length: N }, (_, i) => {
    const t = (2 * Math.PI * i) / N;
    const c = Math.cos(t);
    const s = Math.sin(t);
    return [r3(cx + a * Math.sign(c) * Math.abs(c) ** (2 / n)), r3(cy + b * Math.sign(s) * Math.abs(s) ** (2 / n))];
  });
}
// [x, half width (Y), centre z, half height (Z), squareness]
const SKIN = [
  [-130, 26, 2, 20, 2.6], [-120, 38, 1, 30, 3], [-98, 46, 0, 38, 3.4], [-50, 48, 0, 40, 3.6], [0, 50, 0, 41, 3.6],
  [50, 48, 0, 40, 3.6], [98, 46, 0, 38, 3.4], [120, 38, 1, 30, 3], [130, 26, 2, 20, 2.6],
];
const WALL = 2.4;
const grid = (xs, ys) => xs.flatMap((x) => ys.map((y) => [x, y]));

async function build(call) {
  const doc = (await call("create_document", { name: "Hole pattern benchmark" })).document.id;
  const tab = (await call("create_tab", { document_id: doc, type: "part_studio", name: "bench_body" })).tab.id;
  const on = (a) => ({ document_id: doc, tab, ...a });
  const planes = {};
  const plane = async (axis, at) => {
    if (at === 0) return { X: "plane:right", Y: "plane:front", Z: "plane:top" }[axis];
    const key = `${axis}${at}`;
    if (!planes[key]) {
      const ref = { X: "plane:right", Y: "plane:front", Z: "plane:top" }[axis];
      const r = await call("add_plane", on({ method: "offset", reference: [ref], offset: r3(axis === "Y" ? -at : at), name: `${axis}=${at}` }));
      planes[key] = `feature:${r.feature.id}`;
    }
    return planes[key];
  };
  // Coordinates: X-plane (y, z) · Y-plane (x, z) · Z-plane (x, y).
  const sketch = async (axis, at, name, entities) => call("create_sketch", on({ plane: await plane(axis, at), name, entities }));
  const volume = async () => (await call("list_bodies", on({}))).parts.reduce((s, p) => s + (p.volume_mm3 ?? 0), 0);
  // Extrude along a world axis from `from` to `to` (remove goes against the plane normal by default).
  const block = async (axis, from, to, op, name, entities) => {
    const s = await sketch(axis, from, `${name} sketch`, entities);
    const dir = Math.sign(to - from) * (axis === "Y" ? -1 : 1);
    const against = op === "remove";
    return call("add_extrude", on({ profiles: s.regions.map((r) => r.ref), depth: r3(Math.abs(to - from)), operation: op, flip: against ? dir > 0 : dir < 0, name }));
  };
  const loft = async (name, op, inset) => {
    const regs = [];
    for (const [x, a, zc, b, n] of SKIN) {
      const xs = x - Math.sign(x) * inset;
      const s = await sketch("X", xs, `${name} @x${xs}`, [{ type: "spline", id: "s", points: superellipse(0, zc, a - inset, b - inset, n), closed: true }]);
      regs.push(s.regions[0].ref);
    }
    return call("add_loft", on({ profiles: regs, operation: op, name }));
  };
  // Holes drill toward the material: a plane that lands on the far side of the wall cuts nothing,
  // so a blind hole that changes no volume is re-made from the other side. `flip` is a feature
  // param that the add_hole tool does not expose, so the plane moves instead of the feature.
  const holes = async (axis, at, pts, diameter, name, depth) => {
    const drop = async () => {
      const bodies = (await call("list_bodies", on({}))).parts ?? [];
      return bodies.reduce((s, p) => s + (p.volume_mm3 ?? 0), 0);
    };
    const v0 = await drop();
    const near = depth ? depth + 6 : 40;
    // A through hole drills one way too: a plane on the outside with the axis pointing away cuts
    // nothing, so try the mirrored plane and then a pair of far offsets before giving up.
    const candidates = [at, -at, at + near, at - near, at + 80, at - 80].filter((v, i, a) => a.indexOf(v) === i);
    for (const [k, off] of candidates.entries()) {
      const label = `${name}${k ? ` (plane ${off})` : ""}`;
      const s = await sketch(axis, off, `${label} points`, pts.map((p, i) => ({ type: "point", id: `p${i}`, at: p.map(r3), fixed: true })));
      const refs = s.points.filter((p) => /^p\d+$/.test(p.handle)).map((p) => p.ref);
      const h = await call("add_hole", on({ points: refs, style: "simple", type: "drilled", diameter, end: depth ? "blind" : "through_all", ...(depth ? { depth } : {}), name: label }));
      if (Math.abs((await drop()) - v0) > 1e-3) return h;
    }
    throw new Error(`${name}: no direction cut material`);
  };

  await loft("Outer skin", "new", 0);
  await loft("Inner skin", "remove", WALL);
  for (const x of [-96, 96]) await block("X", x, x + Math.sign(x) * 2.4, "add", `End wall ${x}`, [{ type: "rectangle", id: "r", center: [0, 0], width: 120, height: 100 }]);
  // The seam: everything above z = 0 is the other half.
  await block("Z", 0, 60, "remove", "Seam cut", [{ type: "rectangle", id: "r", center: [0, 0], width: 300, height: 140 }]);
  // Floor: inner bottom is about z = -38.6; bosses and columns stand on it.
  const bossPts = grid([-75, -45, -15, 15, 45, 75], [-24, 24]);
  await block("Z", -40, -30, "add", "Floor bosses", bossPts.map(([x, y], i) => ({ type: "circle", id: `b${i}`, center: [x, y], diameter: 9 })));
  const colPts = [[-88, -38], [-88, 38], [88, -38], [88, 38], [-60, -40], [-60, 40], [60, -40], [60, 40], [-20, -42], [-20, 42], [20, -42], [20, 42]];
  await block("Z", -40, -4, "add", "Seam columns", colPts.map(([x, y], i) => ({ type: "circle", id: `c${i}`, center: [x, y], diameter: 8 })));
  await block("Z", -30, -45, "remove", "Belly vents", [-60, -36, -12, 12, 36, 60].map((x, i) => ({ type: "rectangle", id: `v${i}`, center: [x, 0], width: 6, height: 30 })));
  // Six hole features, 8 to 24 holes.
  await holes("Z", -30, bossPts.flatMap(([x, y]) => [[x - 2.2, y], [x + 2.2, y]]).slice(0, 24), 1.6, "Boss pin holes x24", 6);
  await holes("Z", -4, colPts, 4.2, "Seam inserts M3 x12", 6);
  await holes("Z", -4, colPts.slice(0, 8).map(([x, y]) => [x, y]), 2.5, "Seam screw holes M3 x8", 0);
  await holes("Y", -60, grid([-80, -50, -20, 10, 40, 70], [-24, -14]).concat(grid([-65, 55], [-19])), 3.2, "Side vents left x14", 0);
  await holes("Y", 60, grid([-70, -40, -10, 20, 50, 80], [-24, -14]).concat(grid([-35, 25, 65, -75], [-19])), 3.2, "Side vents right x16", 0);
  await holes("X", -110, grid([-20, -10, 0, 10, 20], [-28, -20]).concat(grid([-15, 15], [-12])), 3, "End wall holes x12", 0);
  return { doc, tab };
}

// ------------------------------------------------------------------ run
async function mcpConnect(token) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(root, "packages/mcp/bin/graphicad-mcp.mjs")],
    env: { ...process.env, GC_URL: url, GC_TOKEN: token },
    stderr: "inherit",
  });
  const client = new Client({ name: "hole-bench", version: "1.0.0" });
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 3_600_000 });
    const text = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { raw: text };
    }
    if (r.isError || data?.ok === false) throw new Error(`${name} ${args.name ?? ""} failed: ${text.slice(0, 2000)}`);
    return data;
  };
  return { call, close: () => client.close() };
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

async function main() {
  if (!existsSync(server)) throw new Error(`no gc-server at ${server}: build it with cargo build --release -p gc-server`);
  const meta = path.join(dbDir, "bench.json");
  await startServer();
  let cfg;
  if (existsSync(meta)) {
    cfg = JSON.parse(readFileSync(meta, "utf8"));
    log(`reusing the document in ${dbDir}`);
  } else {
    const reg = await rest("/auth/register", { email: "bench@example.com", password: "bench-password-1", name: "Bench" });
    const tok = await rest("/auth/tokens", { name: "hole bench" }, null, reg.cookie);
    const token = tok.data.secret;
    const m = await mcpConnect(token);
    const t0 = Date.now();
    const { doc, tab } = await build(m.call);
    await m.close();
    cfg = { token, doc, tab, build_s: (Date.now() - t0) / 1000, built_with: server };
    writeFileSync(meta, JSON.stringify(cfg, null, 1));
    log(`built in ${cfg.build_s.toFixed(1)} s`);
  }
  const head = (await rest(`/documents/${cfg.doc}/branches/main`, null, cfg.token)).data;
  const features = Object.values(head.doc.tabs[cfg.tab].kind.features).sort((a, b) => (a.order < b.order ? -1 : 1));
  const samples = [];
  for (let i = 0; i < runs; i++) {
    await stopServer();
    await startServer();
    const t0 = performance.now();
    const res = (await rest(`/documents/${cfg.doc}/branches/main/regenerate`, { tab_id: cfg.tab }, cfg.token)).data;
    const wall = performance.now() - t0;
    if (res.timings?.cache !== "miss") throw new Error(`run ${i + 1} was not cold: cache ${res.timings?.cache}`);
    const bad = Object.entries(res.features).filter(([, f]) => f.status === "error");
    if (bad.length) throw new Error(`features failed: ${JSON.stringify(bad)}`);
    samples.push({ wall, timings: res.timings, features: res.features, faces: res.bodies.reduce((s, b) => s + (b.faces?.length ?? 0), 0), volume: res.bodies.reduce((s, b) => s + (b.mass?.volume ?? 0), 0) });
    log(`run ${i + 1}: regen ${res.timings.regen_ms.toFixed(0)} ms, total ${res.timings.total_ms.toFixed(0)} ms`);
  }
  if (opt("stl")) await snapshot({ url, token: cfg.token, doc: cfg.doc, tabs: [cfg.tab], out: path.resolve(opt("stl")) });
  await stopServer();
  const per = features
    .map((f) => ({ name: f.name, kind: f.kind, ms: median(samples.map((s) => s.features[f.id]?.ms ?? 0)), runs: samples.map((s) => s.features[f.id]?.ms ?? 0) }))
    .filter((f) => f.kind !== "plane" && f.kind !== "sketch");
  const result = {
    server,
    runs,
    machine: { load: (await import("node:os")).loadavg().map((x) => +x.toFixed(2)), cpus: (await import("node:os")).cpus().length },
    faces: samples[0].faces,
    volume_mm3: samples[0].volume,
    regen_ms: median(samples.map((s) => s.timings.regen_ms)),
    total_ms: median(samples.map((s) => s.timings.total_ms)),
    output_ms: median(samples.map((s) => s.timings.output_ms)),
    wall_ms: median(samples.map((s) => s.wall)),
    holes_ms: per.filter((f) => f.kind === "hole").reduce((s, f) => s + f.ms, 0),
    features: per,
    regen_ms_runs: samples.map((s) => s.timings.regen_ms),
  };
  if (opt("out")) writeFileSync(opt("out"), JSON.stringify(result, null, 1));
  if (json) console.log(JSON.stringify(result, null, 1));
  else {
    console.log(`\n${result.faces} faces, ${result.volume_mm3.toFixed(1)} mm³; median of ${runs} cold rebuilds: regen ${(result.regen_ms / 1000).toFixed(2)} s, total ${(result.total_ms / 1000).toFixed(2)} s`);
    for (const f of per) console.log(`${(f.ms / 1000).toFixed(3).padStart(9)} s  ${f.kind.padEnd(8)} ${f.name}`);
  }
}

main().catch(async (e) => {
  await stopServer();
  console.error(e);
  process.exit(1);
});
