#!/usr/bin/env node
/**
 * The geometry digest's acceptance demo: an agent builds a ribbed bracket
 * blind — no pictures, only inspect_geometry after each step — through the
 * real graphicad-mcp against a real gc-server, and every tool reply's cost
 * (its text / 4 characters, the digest's own estimator) is logged. A 3 mm
 * fillet on the ribs is refused with the measured limit; the agent applies
 * the nearest legal value the refusal taught it.
 *
 * Then: the digest against the measuring tools (mass_properties,
 * recognize_features, thickness_analysis), and the "Ask AI about this item"
 * context on the standard L-bracket (tools/render-shots.mjs) before and
 * after the digest.
 *
 *   gc-server --bind 127.0.0.1:8380 --db /tmp/digest.db &
 *   GC_URL=http://127.0.0.1:8380 node tools/digest-demo.mjs /tmp/digest-demo.md
 */
import { writeFileSync } from "node:fs";
import { createRequire, register } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
register(pathToFileURL(join(root, "packages/mcp/src/resolve-hook.mjs")).href);
const req = createRequire(join(root, "packages/mcp/package.json"));
const { Client } = await import(pathToFileURL(req.resolve("@modelcontextprotocol/sdk/client/index.js")).href);
const { StdioClientTransport } = await import(pathToFileURL(req.resolve("@modelcontextprotocol/sdk/client/stdio.js")).href);
const { buildViewContext, presetMessage } = await import(pathToFileURL(join(root, "packages/ai-core/src/viewContext.ts")).href);

const URL_ = process.env.GC_URL ?? "http://127.0.0.1:8380";
const OUT = process.argv[2] ?? "/tmp/digest-demo.md";
const lines = [];
const md = (s = "") => {
  lines.push(s);
  console.log(s);
};

// ------------------------------------------------------------------ MCP

const email = `digest-demo-${Date.now()}@example.com`;
const reg = await fetch(`${URL_}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Digest demo", email, password: "digest-demo-password" }) });
if (reg.status !== 201) throw new Error(`register: ${reg.status} ${await reg.text()}`);
const session = (await reg.json()).token;
const tok = await fetch(`${URL_}/api/auth/tokens`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ name: "digest demo", expires_in_days: 1 }) });
const token = (await tok.json()).secret;
const client = new Client({ name: "digest-demo", version: "1" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, "packages/mcp/bin/graphicad-mcp.mjs")], env: { ...process.env, GC_URL: URL_, GC_TOKEN: token }, stderr: "inherit" }));

const log = [];
/** Call a tool; the reply text as the client reads it, and its cost. */
async function call(name, args, { section = "build", expectFail = false } = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
  const images = r.content.filter((c) => c.type === "image").length;
  const out = JSON.parse(text);
  const tokens = Math.ceil(text.length / 4);
  log.push({ section, name: name === "inspect_geometry" && args.refs ? "inspect_geometry (refs)" : name, tokens, chars: text.length, images });
  if (out.ok === false && !expectFail) throw new Error(`${name} ${JSON.stringify(args).slice(0, 300)} → ${out.error}`);
  return { out, text, tokens };
}

const short = (s, n = 400) => (s.length > n ? `${s.slice(0, n)}…` : s);

// ------------------------------------------------------------------ 1. the blind build

const doc = (await call("create_document", { name: "Ribbed bracket", template: "part_studio" })).out.document.id;
const t = { document_id: doc };
md("# Ribbed bracket, built blind from digests");
md();
md(`Server ${URL_}, graphicad-mcp over stdio. Every reply's cost is its text / 4 characters (the digest's own estimator). No capture_view, no image content: the agent sees only these replies.`);
md();

async function step(title, fn) {
  md(`## ${title}`);
  md();
  await fn();
  md();
}
async function inspect(args = {}) {
  const r = await call("inspect_geometry", { ...t, ...args });
  md(`inspect_geometry${Object.keys(args).length ? ` ${JSON.stringify(args)}` : ""} → **${r.tokens} tokens**`);
  md("```json");
  md(r.text);
  md("```");
  return r.out;
}
async function act(name, args, label) {
  const r = await call(name, { ...t, ...args });
  md(`${name} ${label ?? ""} → ${r.tokens} tokens (${r.out.summary ?? (r.out.ok ? "ok" : r.out.error)})`);
  return r.out;
}

let L = {};
const remember = (d) => Object.assign(L, d.L ?? {}, d.new ?? {}, d.mv ?? {});
const ribFaces = [];

await step("1. Base: 60 × 40 × 6 plate", async () => {
  const sk = await act("create_sketch", { plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "base", center: [30, 0], width: 60, height: 40, fixed: true }] }, "(60 × 40 rectangle on Top)");
  await act("add_extrude", { profiles: [sk.regions[0].ref], depth: 6, name: "Base" }, "(6 mm)");
  remember(await inspect());
});

await step("2. Upright: 6 × 40 × 50 at the back edge (x 0…6)", async () => {
  const sk = await act("create_sketch", { plane: "plane:top", name: "Upright sketch", entities: [{ type: "rectangle", id: "up", center: [3, 0], width: 6, height: 40, fixed: true }] }, "(6 × 40 rectangle on Top)");
  await act("add_extrude", { profiles: [sk.regions[0].ref], depth: 50, operation: "add", name: "Upright" }, "(50 mm, add)");
  const d = await inspect();
  remember(d);
  md(`The agent reads: bbox ${JSON.stringify(d.chg?.bbox)} — the upright stands 50 tall; vol grew ${d.chg?.vol} mm³ (6 × 40 × 44 = 10560).`);
});

await step("3. Two Ø6 through holes in the base at x = 50, y = ±10", async () => {
  const sk = await act("create_sketch", { plane: "plane:top", name: "Hole sketch", entities: [{ type: "circle", id: "a", center: [50, -10], diameter: 6, fixed: true }, { type: "circle", id: "b", center: [50, 10], diameter: 6, fixed: true }] }, "(two Ø6 circles)");
  await act("add_extrude", { profiles: sk.regions.map((r) => r.ref), operation: "remove", end: "through_all", name: "Holes" }, "(through all, remove)");
  remember(await inspect());
});

for (const [n, off] of [[1, 12], [2, -12]]) {
  await step(`${3 + n}. Rib ${n}: a 4.7 mm gusset ${off > 0 ? "in front of" : "behind"} the Front plane (y = ${-off})`, async () => {
    const pl = await act("add_plane", { method: "offset", reference: "plane:front", offset: off, name: `Rib plane ${n}` }, `(Front offset ${off})`);
    const planeRef = `feature:${pl.feature?.id ?? pl.id}`;
    const sk = await act("create_sketch", { plane: planeRef, name: `Rib sketch ${n}`, entities: [{ type: "line", id: "r", from: [40, 6], to: [6, 40] }] }, "(diagonal from base to upright)");
    await act("add_rib", { profiles: [`feature:${sk.feature?.id ?? sk.id}`], thickness: 4.7, name: `Rib ${n}` }, "(4.7 thick)");
    const d = await inspect();
    remember(d);
    ribFaces.push(Object.keys(d.new ?? {}));
  });
}

let taught = null;
await step("6. Round the rib tops: 3 mm first, refused; the taught value next", async () => {
  // Each rib's delta named its three new faces: the slope ("slope +x+z 45° y…") and its two sides. The top
  // edges are where the slope meets a side: asked for by the two keys, as edge refs the fillet takes.
  const pairs = ribFaces.flatMap((keys) => {
    const slope = keys.find((k) => L[k]?.startsWith("slope"));
    return keys.filter((k) => k !== slope).map((k) => `${slope}|${k}`);
  });
  md(`From the rib deltas: ${ribFaces.map((ks) => ks.map((k) => `${k} ${JSON.stringify(L[k])}`).join(", ")).join("; ")}.`);
  const refs = (await inspect({ refs: pairs })).refs;
  const edges = pairs.map((p) => refs[p]);
  const r = await call("add_fillet", { ...t, edges, radius: 3, name: "Rib fillets" }, { expectFail: true });
  const msg = r.out.error ?? JSON.stringify(r.out);
  md(`add_fillet radius 3 on the ${edges.length} rib-top edges → ${r.tokens} tokens, refused:`);
  md();
  md(`> ${msg}`);
  md();
  const m = /Nearest legal: ([\d.]+) mm/.exec(msg);
  if (!m) throw new Error(`no nearest legal value in: ${msg}`);
  taught = Number(m[1]);
  await act("add_fillet", { edges, radius: taught, name: "Rib fillets" }, `(radius ${taught}, as taught)`);
  remember(await inspect());
});

const build = log.filter((x) => x.section === "build");
const total = build.reduce((s, x) => s + x.tokens, 0);
const digestCalls = build.filter((x) => x.name === "inspect_geometry");
const lookups = build.filter((x) => x.name === "inspect_geometry (refs)");
md("## Cost of the build");
md();
md("| # | tool | tokens |");
md("|---|---|---|");
build.forEach((x, i) => md(`| ${i + 1} | ${x.name} | ${x.tokens} |`));
md();
md(`**Total: ${total} tokens over ${build.length} tool replies.** Looking: ${digestCalls.length} digests cost ${digestCalls.reduce((s, x) => s + x.tokens, 0)} (the first ${digestCalls[0].tokens}, then deltas of ${digestCalls.slice(1).map((x) => x.tokens).join(", ")}), and ${lookups.length} key-to-ref lookup ${lookups.map((x) => x.tokens).join(", ")}; the rest is the building tools' own replies. Images received: ${build.reduce((s, x) => s + x.images, 0)}.`);
md(`Fillet limit learned from the refusal and applied: ${taught} mm.`);
md();

// ------------------------------------------------------------------ 2. accuracy

md("## Accuracy: the digest against the measuring tools");
md();
const full = (await call("inspect_geometry", { ...t, detail: "normal", fresh: true }, { section: "check" })).out;
const mp = (await call("mass_properties", { ...t }, { section: "check" })).out;
const volMp = mp.total?.volume_mm3 ?? mp.volume_mm3 ?? mp.parts?.[0]?.volume_mm3;
const massMp = mp.total?.mass_g ?? mp.mass_g ?? mp.parts?.[0]?.mass_g;
md(`- vol: digest ${full.vol} mm³, mass_properties ${volMp} mm³ → ${(Math.abs(full.vol - volMp) / volMp * 100).toExponential(2)} %`);
md(`- mass: digest ${full.mass} g, mass_properties ${massMp} g → ${(Math.abs(full.mass - massMp) / massMp * 100).toExponential(2)} %`);
const rf = (await call("recognize_features", { ...t }, { section: "check" })).out;
const holes = (rf.features ?? rf.holes ?? []).filter((f) => (f.kind ?? f.type) === "hole");
md(`- holes: digest ${JSON.stringify(full.holes.map((h) => [h.d, h.n, h.thru]))} (d, n, thru); recognize_features ${holes.length} holes, Ø ${[...new Set(holes.map((h) => h.diameter ?? h.params?.diameter))].join(", ")}, through ${holes.every((h) => (h.through ?? h.params?.through) === true)}`);
const th = (await call("thickness_analysis", { ...t }, { section: "check" })).out;
const b = th.bodies[0];
const dAt = Math.hypot(...b.at.map((v, i) => v - full.thin[1][i]));
md(`- thin: digest ${JSON.stringify(full.thin)}; thickness_analysis (what DFM's wall check reads) ${b.min_mm} mm at ${JSON.stringify(b.at)} → same value: ${b.min_mm === full.thin[0]}, ${dAt.toFixed(3)} mm apart`);
md();

// ------------------------------------------------------------------ 3. the Assistant's context on the standard L-bracket

md("## Ask AI about this item: the context before and after, on the standard L-bracket");
md();
const doc2 = (await call("create_document", { name: "Bracket", template: "part_studio" }, { section: "lbracket" })).out.document.id;
const t2 = { document_id: doc2 };
const c2 = (n, a) => call(n, { ...t2, ...a }, { section: "lbracket" }).then((r) => r.out);
// tools/render-shots.mjs bracket(): 60×40×6 base, 44 mm upright with a Ø16 bore and two M4 holes, two M5 holes, filleted.
{
  const base = await c2("create_sketch", { plane: "plane:top", name: "Base sketch", entities: [{ type: "rectangle", id: "base", center: [0, 0], width: 60, height: 40, fixed: true }] });
  await c2("add_extrude", { profiles: [base.regions[0].ref], depth: 6, name: "Base" });
  const top = (await c2("find_faces", { facing: "+Z", sort: "+Z", limit: 1 })).faces[0];
  const up = await c2("create_sketch", { plane: top.ref, name: "Upright sketch", entities: [{ type: "rectangle", id: "up", center: [0, 17], width: 60, height: 6, fixed: true }] });
  await c2("add_extrude", { profiles: [up.regions[0].ref], depth: 44, operation: "add", name: "Upright" });
  const front = (await c2("find_faces", { facing: "-Y", min_area: 1500, limit: 1 })).faces[0];
  const c = front.sketch_center;
  const bore = await c2("create_sketch", { plane: front.ref, name: "Bore sketch", entities: [{ type: "circle", id: "bore", center: c, diameter: 16, fixed: true }] });
  await c2("add_extrude", { profiles: [bore.regions.find((r) => r.area_mm2 == null || r.area_mm2 < 250)?.ref ?? bore.regions[0].ref], operation: "remove", end: "through_all", name: "Bore" });
  const pts = await c2("create_sketch", { plane: front.ref, name: "Upright holes", entities: [{ type: "point", id: "a", at: [c[0] - 20, c[1]], fixed: true }, { type: "point", id: "b", at: [c[0] + 20, c[1]], fixed: true }] });
  await c2("add_hole", { points: pts.points.map((p) => p.ref), size: "M4", type: "clearance", end: "through_all" });
  const baseTop = (await c2("find_faces", { facing: "+Z", min_area: 1000, limit: 1 })).faces[0];
  const bp = await c2("create_sketch", { plane: baseTop.ref, name: "Base holes", entities: [{ type: "point", id: "a", at: [-20, -6], fixed: true }, { type: "point", id: "b", at: [20, -6], fixed: true }] });
  await c2("add_hole", { points: bp.points.map((p) => p.ref), size: "M5", type: "clearance", end: "through_all" });
  const inner = (await c2("find_edges", { face: front.ref, shape: "line", along: "x" })).edges;
  const corner = inner.filter((e) => Math.abs(e.start_mm?.[2] - 6) < 1e-3 && Math.abs(e.end_mm?.[2] - 6) < 1e-3).slice(0, 1).map((e) => e.ref);
  if (corner.length) await c2("add_fillet", { edges: corner, radius: 4, skip_failing: true, name: "Inside fillet" });
  const vert = (await c2("find_edges", { shape: "line", along: "z" })).edges.map((e) => e.ref);
  await c2("add_fillet", { edges: vert, radius: 3, skip_failing: true, name: "Corner fillets" });
  const part = (await c2("list_bodies", {})).parts[0];
  await c2("set_part", { part: part.id ?? part.ref ?? part.name, name: "Bracket", material: "Aluminium 6061" });
}
// The context as capture_view (and the app's right-click) builds it: an "Explain this" on the bracket's front face.
const front2 = (await c2("find_faces", { facing: "-Y", min_area: 1000, limit: 1 })).faces[0];
const shot = await call("capture_view", { ...t2, refs: [front2.ref], question: "explain", quality: "draft" }, { section: "lbracket" });
const p = shot.out.context;
const input = {
  tab: p.tab, document: p.document, units: p.units,
  picked: p.picked.map((x) => ({ ref: x.ref, label: x.label })),
  variables: p.variables,
  features: p.features.map((f) => ({ name: f.name, kind: f.kind, suppressed: !!f.suppressed, status: f.status ?? "ok", ...(f.message ? { message: f.message } : {}) })),
  camera: p.camera,
};
const at = p.captured_at;
const before = buildViewContext(input, { preset: "explain", capturedAt: at });
const dg = (await call("inspect_geometry", { ...t2, fresh: true }, { section: "lbracket" })).out;
const after = buildViewContext({ ...input, digest: dg, camera: null }, { preset: "explain", capturedAt: at });
const prompt = presetMessage("explain", input.picked);
const turn = (ctx) => `${prompt}\n\n${ctx.text}`;
const pic = shot.out.picture;
const appPicture = Math.round((1568 * 882) / 750);
md(`Same feature tree, pick and camera as capture_view's context (${p.features.length} features; it matched capture_view's own payload: ${JSON.stringify(before.payload.features) === JSON.stringify(p.features)}).`);
md();
md("| | prompt characters (one turn: preset question + context) | estimated tokens (chars / 4) | picture |");
md("|---|---|---|---|");
md(`| before (no digest) | ${turn(before).length} | ${Math.ceil(turn(before).length / 4)} | yes: the app attaches the view, ≤ 1568 px on the long edge ≈ ${appPicture} tokens at 16:9 (w·h/750); capture_view's ${pic.width}×${pic.height} ≈ ${Math.round((pic.width * pic.height) / 750)} |`);
md(`| after (brief digest) | ${turn(after).length} | ${Math.ceil(turn(after).length / 4)} | none: the numbers stand in for it |`);
md();
md("Before:");
md("```");
md(turn(before));
md("```");
md("After:");
md("```");
md(turn(after));
md("```");

writeFileSync(OUT, `${lines.join("\n")}\n`);
writeFileSync("/tmp/digest/demo.json", JSON.stringify({ total, build, log, taught, before: { chars: turn(before).length }, after: { chars: turn(after).length } }, null, 1));
await client.close();
console.error(`wrote ${OUT}`);
