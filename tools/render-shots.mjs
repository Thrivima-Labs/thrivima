#!/usr/bin/env node
/**
 * The pictures in docs/render: a bracket and a small multi-material assembly,
 * built on a real gc-server through graphicad-mcp (so the geometry is the
 * exact kernel's), then drawn with capture_view.
 *
 *   gc-server --bind 127.0.0.1:8237 --db /tmp/render.db &
 *   GC_URL=http://127.0.0.1:8237 node tools/render-shots.mjs build          # documents → $STATE
 *   GC_URL=http://127.0.0.1:8237 node tools/render-shots.mjs shoot after    # docs/render/after-*.png
 *   … shoot after-hero hero | shoot after-persp standard perspective
 *
 * STATE (default /tmp/render-shots.json) keeps the throwaway user's token and
 * the document ids between the two steps; it is never committed.
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const req = createRequire(join(root, "packages/mcp/package.json"));
const { Client } = await import(pathToFileURL(req.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const { StdioClientTransport } = await import(pathToFileURL(req.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href);

const URL_ = process.env.GC_URL ?? "http://127.0.0.1:8237";
const STATE = process.env.STATE ?? "/tmp/render-shots.json";
const OUT = join(root, "docs/render");
const [mode = "build", prefix = "after", quality, projection] = process.argv.slice(2);

async function connect(token) {
  const client = new Client({ name: "render-shots", version: "1" });
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [join(root, "packages/mcp/bin/graphicad-mcp.mjs")],
    env: { ...process.env, GC_URL: URL_, GC_TOKEN: token },
    stderr: "inherit",
  }));
  return client;
}

let client;
async function call(name, args) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.find((c) => c.type === "text")?.text ?? "{}";
  const out = JSON.parse(text);
  if (out.ok === false) throw new Error(`${name} ${JSON.stringify(args).slice(0, 300)} → ${out.error}`);
  out.__content = r.content;
  return out;
}

/** An L bracket: 60×40×6 base, 44 mm upright with a Ø16 bore and two M4 holes, two M5 holes in the base, filleted. */
async function bracket(doc, tab, material) {
  const t = { document_id: doc, tab };
  const base = await call("create_sketch", { ...t, plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "base", center: [0, 0], width: 60, height: 40, fixed: true }] });
  await call("add_extrude", { ...t, profiles: [base.regions[0].ref], depth: 6, name: "Base" });
  const top = (await call("find_faces", { ...t, facing: "+Z", sort: "+Z", limit: 1 })).faces[0];
  const up = await call("create_sketch", { ...t, plane: top.ref, name: "Upright sketch", entities: [{ type: "rectangle", id: "up", center: [0, 17], width: 60, height: 6, fixed: true }] });
  await call("add_extrude", { ...t, profiles: [up.regions[0].ref], depth: 44, operation: "add", name: "Upright" });
  const front = (await call("find_faces", { ...t, facing: "-Y", min_area: 1500, limit: 1 })).faces[0];
  const c = front.sketch_center;
  const bore = await call("create_sketch", { ...t, plane: front.ref, name: "Bore sketch", entities: [{ type: "circle", id: "bore", center: c, diameter: 16, fixed: true }] });
  await call("add_extrude", { ...t, profiles: [bore.regions.find((r) => r.area_mm2 == null || r.area_mm2 < 250)?.ref ?? bore.regions[0].ref], operation: "remove", end: "through_all", name: "Bore" });
  const pts = await call("create_sketch", { ...t, plane: front.ref, name: "Upright holes", entities: [{ type: "point", id: "a", at: [c[0] - 20, c[1]], fixed: true }, { type: "point", id: "b", at: [c[0] + 20, c[1]], fixed: true }] });
  await call("add_hole", { ...t, points: pts.points.map((p) => p.ref), size: "M4", type: "clearance", end: "through_all" });
  const baseTop = (await call("find_faces", { ...t, facing: "+Z", min_area: 1000, limit: 1 })).faces[0];
  const bp = await call("create_sketch", { ...t, plane: baseTop.ref, name: "Base holes", entities: [{ type: "point", id: "a", at: [-20, -6], fixed: true }, { type: "point", id: "b", at: [20, -6], fixed: true }] });
  await call("add_hole", { ...t, points: bp.points.map((p) => p.ref), size: "M5", type: "clearance", end: "through_all" });
  // The inside corner, then the outside vertical corners.
  const inner = (await call("find_edges", { ...t, face: front.ref, shape: "line", along: "x" })).edges;
  // The upright's bottom edge: on the base's top (z = 6), along X.
  const corner = inner.filter((e) => Math.abs(e.start_mm?.[2] - 6) < 1e-3 && Math.abs(e.end_mm?.[2] - 6) < 1e-3).slice(0, 1).map((e) => e.ref);
  if (corner.length) await call("add_fillet", { ...t, edges: corner, radius: 4, skip_failing: true, name: "Inside fillet" });
  const vert = (await call("find_edges", { ...t, shape: "line", along: "z" })).edges.map((e) => e.ref);
  await call("add_fillet", { ...t, edges: vert, radius: 3, skip_failing: true, name: "Corner fillets" });
  const part = (await call("list_bodies", { ...t })).parts[0];
  await call("set_part", { ...t, part: part.id ?? part.ref ?? part.name, name: "Bracket", material });
}

/** A Component with one extruded profile (rectangle or circle), optional vertical-edge fillet, material. */
async function simplePart(doc, tab, { name, entity, depth, fillet, material, holes }) {
  const t = { document_id: doc, tab };
  const sk = await call("create_sketch", { ...t, plane: "plane:top", name: `${name} sketch`, entities: [{ ...entity, id: "p", fixed: true }] });
  await call("add_extrude", { ...t, profiles: [sk.regions[0].ref], depth, name });
  if (holes) {
    const top = (await call("find_faces", { ...t, facing: "+Z", sort: "+Z", limit: 1 })).faces[0];
    const pts = await call("create_sketch", { ...t, plane: top.ref, name: "Hole centres", entities: holes.map((at, i) => ({ type: "point", id: `h${i}`, at, fixed: true })) });
    await call("add_hole", { ...t, points: pts.points.map((p) => p.ref), size: "M5", type: "clearance", style: "counterbore", end: "through_all" });
  }
  if (fillet) {
    const vert = (await call("find_edges", { ...t, shape: "line", along: "z" })).edges.map((e) => e.ref);
    if (vert.length) await call("add_fillet", { ...t, edges: vert, radius: fillet, skip_failing: true });
  }
  const part = (await call("list_bodies", { ...t })).parts[0];
  await call("set_part", { ...t, part: part.id ?? part.name, name, material });
}

async function build() {
  const email = `render-shots-${Date.now()}@example.com`;
  const reg = await fetch(`${URL_}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Render shots", email, password: "render-shots-password" }) });
  if (reg.status !== 201) throw new Error(`register: ${reg.status} ${await reg.text()}`);
  const session = (await reg.json()).token;
  const tok = await fetch(`${URL_}/api/auth/tokens`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "render shots", expires_in_days: 7 }) });
  const token = (await tok.json()).secret;
  client = await connect(token);

  // 1. The bracket alone, in bare aluminium.
  const a = (await call("create_document", { name: "Bracket", template: "part_studio" })).document.id;
  const aTab = (await call("list_tabs", { document_id: a })).tabs.find((x) => x.type === "part_studio" || x.kind === "part_studio")?.id;
  await bracket(a, aTab, "Aluminium 6061");

  // 2. A motor mount: anodised plate on TPU feet, the bracket in PLA, a stainless shaft through it, an FR-4 board on brass standoffs.
  const b = (await call("create_document", { name: "Motor mount", template: "part_studio" })).document.id;
  const first = (await call("list_tabs", { document_id: b })).tabs[0];
  await call("rename_tab", { document_id: b, tab: first.id, name: "Bracket" });
  await bracket(b, "Bracket", "PLA");
  const studios = {
    Plate: { entity: { type: "rectangle", center: [0, 0], width: 120, height: 80 }, depth: 8, fillet: 6, material: "Anodised aluminium", holes: [[-52, -32], [52, -32], [52, 32], [-52, 32]] },
    Shaft: { entity: { type: "circle", center: [0, 0], diameter: 12 }, depth: 60, material: "Stainless steel 304" },
    Foot: { entity: { type: "circle", center: [0, 0], diameter: 14 }, depth: 4, material: "TPU 95A" },
    Standoff: { entity: { type: "circle", center: [0, 0], diameter: 6 }, depth: 8, material: "Brass" },
    Board: { entity: { type: "rectangle", center: [0, 0], width: 56, height: 42 }, depth: 1.6, fillet: 2, material: "FR-4 (PCB)" },
  };
  for (const [name, spec] of Object.entries(studios)) {
    await call("create_tab", { document_id: b, type: "part_studio", name });
    await simplePart(b, name, { name, ...spec });
  }
  await call("create_tab", { document_id: b, type: "assembly", name: "Motor mount" });
  const ins = (part_studio, extra) => call("insert_instance", { document_id: b, tab: "Motor mount", part_studio, ...extra });
  await ins("Plate", { position: [0, 0, 0], fixed: true });
  for (const [x, y] of [[-50, -30], [50, -30], [50, 30], [-50, 30]]) await ins("Foot", { position: [x, y, -4] });
  await ins("Bracket", { position: [-30, 0, 8] });
  await ins("Shaft", { position: [-30, -12, 36], rotate: [{ axis: "x", deg: -90 }] });
  for (const [x, y] of [[12, -15], [52, -15], [52, 15], [12, 15]]) await ins("Standoff", { position: [x, y, 8] });
  await ins("Board", { position: [32, 0, 16] });
  writeFileSync(STATE, JSON.stringify({ token, bracket: a, mount: b }, null, 2));
  console.log(`built: bracket ${a}, motor mount ${b} → ${STATE}`);
}

async function shoot() {
  const s = JSON.parse(readFileSync(STATE, "utf8"));
  client = await connect(s.token);
  mkdirSync(OUT, { recursive: true });
  const opts = { width: 1600, height: 1200, ...(quality ? { quality } : {}), ...(projection === "perspective" ? { perspective: true } : {}) };
  for (const [name, args] of [["bracket", { document_id: s.bracket }], ["assembly", { document_id: s.mount, tab: "Motor mount" }]]) {
    const t0 = performance.now();
    const r = await call("capture_view", { ...args, ...opts });
    const ms = Math.round(performance.now() - t0);
    const img = r.__content.find((c) => c.type === "image") ?? (r.image ? { data: r.image.data } : null);
    if (!img) throw new Error(`capture_view returned no image for ${name}`);
    const file = join(OUT, `${prefix}-${name}.png`);
    writeFileSync(file, Buffer.from(img.data, "base64"));
    console.log(`${file}: ${ms} ms round trip${r.picture?.render_ms != null ? `, render ${r.picture.render_ms} ms` : ""}${r.assembly ? `, ${r.assembly.instances?.filter?.((i) => i.drawn).length ?? "?"} instances drawn` : ""}`);
  }
}

try {
  await (mode === "build" ? build() : shoot());
} finally {
  await client?.close();
}
