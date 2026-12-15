// E2E (feat/sketch-depth): one part built from the new sketch vocabulary, twice.
//   1. Over MCP (the hosted /api/mcp, the same server an agent uses): create a document, one sketch on Top with
//      a rounded rectangle, a 3-tangent circle inscribed in a construction triangle, an equation curve, a NACA
//      airfoil, a conic window, an inserted SVG star, a keyhole cut by trim_path, an inward offset broken from
//      its original, and auto_constrain after the constraints; then two extrudes, regenerate, and capture_view.
//      Asserts: every measured deviation within its tolerance, the regions, the DOF, the extrudes' volumes, a PNG.
//   2. In the app, the same sketch through the toolbar, the readout's typed values, the Insert curve panel, the
//      tangent-circle, trim, offset and break-offset gestures and the Auto-constrain button; then the same two
//      extrudes (through the app's ops API, as sketchtools.mjs does) and a screenshot. Asserts the entity count,
//      the constraints added, the DOF and the regions against the MCP sketch.
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/sketchdepth.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter, fit } from "./lib/viewport.mjs";
import { tokenFor } from "./lib/mcp.mjs";
import { initSync, sketch_regions, sketch_solve } from "../../../packages/wasm/pkg/gc_wasm.js";
import { readFileSync } from "node:fs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("sketchdepth: skipped in local mode (MCP needs a GraphiCAD server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
initSync({ module: readFileSync(new URL("../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
const result = { mcp: {}, app: {} };

// ---------------------------------------------------------------- the part, in mm

const STAR = '<svg xmlns="http://www.w3.org/2000/svg" width="20mm" height="20mm" viewBox="0 0 20 20"><path d="M10 1 L12.5 7.5 L19 7.5 L13.8 11.6 L15.8 18.5 L10 14.3 L4.2 18.5 L6.2 11.6 L1 7.5 L7.5 7.5 Z"/></svg>';
const TRI = [[-62, -32], [-28, -32], [-45, -2]];
const KEY = [[42, -32], [48, -32.04], [48.03, -14], [42, -14]];
const TRIM_PATH = [[45, -13], [41, -17], [49, -17], [45, -23]];
const EQ = { x: "(8+1.5*cos(5*t))*cos(t)", y: "(8+1.5*cos(5*t))*sin(t)", t0: 0, t1: 6.283185307179586, origin: [-45, 22] };
const FOIL = { naca: "2412", chord: 50, origin: [-15, 15], angle: -5 };
const CONIC = { a: [-10, -30], b: [30, -30], apex: [10, -8], rho: 0.6 };
// A 30 × 20 mm plate outline (closed LWPOLYLINE) with a Ø10 hole, on two layers, in millimetres ($INSUNITS 4).
const DXF = ["0", "SECTION", "2", "HEADER", "9", "$INSUNITS", "70", "4", "0", "ENDSEC", "0", "SECTION", "2", "ENTITIES",
  "0", "LWPOLYLINE", "8", "OUTLINE", "90", "4", "70", "1", "10", "0", "20", "0", "10", "30", "20", "0", "10", "30", "20", "20", "10", "0", "20", "20",
  "0", "CIRCLE", "8", "HOLES", "10", "15", "20", "10", "40", "5", "0", "ENDSEC", "0", "EOF", ""].join("\n");

// ---------------------------------------------------------------- MCP client that keeps image content

const SDK = new URL("../../../packages/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/", import.meta.url);
async function remoteMcp(base, token) {
  const { Client } = await import(new URL("index.js", SDK).href);
  const { StreamableHTTPClientTransport } = await import(new URL("streamableHttp.js", SDK).href);
  const transport = new StreamableHTTPClientTransport(new URL("api/mcp", base.endsWith("/") ? base : `${base}/`), { requestInit: { headers: { authorization: `Bearer ${token}` } } });
  const client = new Client({ name: "e2e-sketchdepth", version: "1" });
  await client.connect(transport);
  let calls = 0;
  async function call(name, a = {}, { allowFail = false } = {}) {
    calls++;
    const r = await client.callTool({ name, arguments: a });
    const text = (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n");
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = { ok: false, error: text };
    }
    data.__images = (r.content ?? []).filter((c) => c.type === "image");
    if ((r.isError || data.ok === false) && !allowFail) throw new Error(`${name}: ${String(data.error ?? text).slice(0, 1500)}`);
    return data;
  }
  return { call, calls: () => calls, close: () => client.close() };
}

const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("0 register, token, hosted MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await remoteMcp(url, token);

// ---------------------------------------------------------------- 1. over MCP

step("1 MCP: sketch_vocabulary has a worked example for each new tool");
const vocab = await mcp.call("sketch_vocabulary", {});
assert(vocab.shapes.length >= 15 && vocab.operations.length >= 16, "sketch_vocabulary lists the new shapes and operations", { shapes: vocab.shapes.length, operations: vocab.operations.length });
const help = await mcp.call("sketch_vocabulary", { topic: "tangent_circle" });
assert(help.example?.tool === "create_sketch" && /tangent/.test(help.help), "a topic carries help and a worked example", help.example);

step("1 MCP: the document and the sketch");
const doc = (await mcp.call("create_document", { name: "Sketch depth plate" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("get_document", on())).tabs?.find((t) => t.type === "part_studio")?.id ?? undefined;
const sketchArgs = {
  plane: "plane:top",
  name: "Plate sketch",
  entities: [
    { type: "rounded_rectangle", id: "plate", center: [0, 0], width: 140, height: 80, radius: 10, fixed: true },
    { type: "polyline", id: "tri", points: TRI, closed: true, construction: true, fixed: true },
    { type: "tangent_circle", id: "boss", to: ["tri.e1", "tri.e2", "tri.e3"], near: [-45, -22] },
    { type: "equation_curve", id: "flower", x: EQ.x, y: EQ.y, t_start: EQ.t0, t_end: EQ.t1, origin: EQ.origin, tolerance: 0.01 },
    { type: "airfoil", id: "wing", naca: FOIL.naca, chord: FOIL.chord, origin: FOIL.origin, angle: FOIL.angle, tolerance: 0.01 },
    { type: "line", id: "sill", from: CONIC.a, to: CONIC.b, fixed: true },
    { type: "conic", id: "arch", start: "sill.start", end: "sill.end", apex: CONIC.apex, rho: CONIC.rho, tolerance: 0.005 },
    { type: "svg", id: "star", svg: STAR, at: [52, 20] },
    { type: "circle", id: "keyc", center: [45, -16], diameter: 12, fixed: true },
    { type: "polyline", id: "keyr", points: KEY, closed: true },
  ],
  operations: [
    { type: "trim_path", path: TRIM_PATH },
    { type: "offset", id: "rim", of: ["plate"], distance: 5, side: "inside" },
    { type: "break_offset", of: "rim" },
    { type: "auto_constrain", tolerance: 0.01, angle_tolerance: 0.5 },
  ],
};
const sk1 = await mcp.call("create_sketch", on({ ...(tab ? { tab } : {}), ...sketchArgs }));
const m = Object.fromEntries((sk1.measured ?? []).map((x) => [x.entity ?? x.operation, x]));
result.mcp.measured = sk1.measured;
assert(m.flower?.deviation_mm <= 0.01 && m.wing?.deviation_mm <= 0.01 && m.arch?.deviation_mm <= 0.005, "equation curve, airfoil and conic within their tolerances (measured)", { flower: m.flower?.deviation_mm, wing: m.wing?.deviation_mm, arch: m.arch?.deviation_mm });
assert(m.star?.entities?.line === 10, "the SVG star is 10 lines", m.star);
assert(m.trim_path?.removed >= 1 && m.break_offset?.copies === 8, "trim_path cut the keyhole; break_offset detached the 8-piece rim", { trim: m.trim_path, brk: m.break_offset });
const ac = m.auto_constrain;
assert(ac && Object.values(ac.added).reduce((a, b) => a + b, 0) >= 1 && ac.dof_after < ac.dof_before, "auto_constrain added constraints and lowered the DOF", ac);
const regions = sk1.regions;
result.mcp.solve = sk1.solve;
result.mcp.regions = regions.map((r) => ({ ref: r.ref, area: r.area_mm2, holes: r.holes }));
const ring = regions.find((r) => r.holes === 1 && Math.abs(r.area_mm2 - (140 * 80 - (4 - Math.PI) * 100 - (130 * 70 - (4 - Math.PI) * 25))) < 1);
const inner = [...regions].sort((a, b) => b.holes - a.holes)[0];
assert(!!ring && inner.holes >= 6, "regions: the rim ring and the inner field with its six cut-outs", result.mcp.regions);

step("1 MCP: extrude, regenerate, capture_view");
await mcp.call("add_extrude", on({ ...(tab ? { tab } : {}), profiles: [ring.ref, inner.ref], depth: 6, operation: "new" }));
await mcp.call("add_extrude", on({ ...(tab ? { tab } : {}), profiles: [inner.ref], depth: 2, operation: "remove" }));
const regen = await mcp.call("regenerate", on(tab ? { tab } : {}));
const parts = regen.parts ?? regen.bodies ?? [];
result.mcp.parts = parts.map((p) => ({ name: p.name, volume: p.volume_mm3 ?? p.volume, bbox: p.bbox ?? p.size_mm }));
result.mcp.features = regen.features ?? regen.status;
const volume = parts.reduce((a, p) => a + (p.volume_mm3 ?? p.volume ?? 0), 0);
result.mcp.volume_mm3 = volume;
const plateArea = ring.area_mm2 + inner.area_mm2;
assert(Math.abs(volume - (plateArea * 6 - inner.area_mm2 * 2)) / volume < 0.002, "the solid's volume is the regions' areas × depths (within 0.2 %)", { volume, expected: plateArea * 6 - inner.area_mm2 * 2 });
const cap = await mcp.call("capture_view", on({ ...(tab ? { tab } : {}), view: "iso", width: 1200, height: 800 }));
const png = cap.__images?.[0];
assert(png?.mimeType === "image/png" && png.data.length > 4000, "capture_view returns a PNG", png?.mimeType);
const mcpShot = join(out, "sketchdepth-mcp.png");
writeFileSync(mcpShot, Buffer.from(png.data, "base64"));
result.mcp.screenshot = mcpShot;
step("1 MCP: a DXF into a second sketch (the server's DXF reader)");
await mcp.call("create_sketch", on({ ...(tab ? { tab } : {}), plane: "plane:front", name: "DXF sketch", entities: [{ type: "point", id: "o", at: [0, 0], fixed: true }] }));
const dxfIn = await mcp.call("insert_dxf_into_sketch", on({ ...(tab ? { tab } : {}), sketch: "DXF sketch", dxf: DXF, at: [0, 30], anchor: "center" }));
result.mcp.dxf = { dxf: dxfIn.dxf, measured: dxfIn.measured, regions: dxfIn.regions?.map((r) => r.area_mm2) };
const dxAreas = (dxfIn.regions ?? []).map((r) => r.area_mm2).sort((a, b) => b - a);
assert(dxfIn.dxf?.unit === "mm" && dxfIn.dxf.layers.length === 2 && Math.abs(dxAreas[0] - (600 - Math.PI * 25)) < 0.01 && Math.abs(dxAreas[1] - Math.PI * 25) < 0.01, "insert_dxf_into_sketch: two layers in mm; the plate region less its Ø10 hole, and the hole", { unit: dxfIn.dxf?.unit, layers: dxfIn.dxf?.layers, areas: dxAreas });
result.mcp.calls = mcp.calls();

if (process.env.SKETCHDEPTH_MCP_ONLY) {
  await mcp.close();
  await finish(browser, result);
}

// ---------------------------------------------------------------- 2. in the app

// The readout shows the pointer's sketch X and Y while a drawing tool waits for its first click: two readings
// with Shift held (no snapping) give the sketch → screen map, so gestures can click real geometry.
async function readXY() {
  const t = await page.locator(".sk-hud .sk-hud-readout").first().innerText({ timeout: 5000 });
  const nums = [...t.replace(/−/g, "-").matchAll(/-?\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
  return [nums[0], nums[1]];
}
async function calibrate() {
  await page.keyboard.press("Alt+Digit2"); // 2-point circle: a drawing tool whose readout shows X, Y
  const c = await canvasCenter(page);
  await page.keyboard.down("Shift");
  await page.mouse.move(c.x - 200, c.y + 150, { steps: 3 });
  await page.waitForTimeout(200);
  const a = await readXY();
  await page.mouse.move(c.x + 200, c.y - 150, { steps: 3 });
  await page.waitForTimeout(200);
  const b = await readXY();
  await page.keyboard.up("Shift");
  await page.keyboard.press("Escape");
  await page.keyboard.press("s");
  const sx = 400 / (b[0] - a[0]), sy = -300 / (b[1] - a[1]);
  return (x, y) => ({ x: c.x - 200 + (x - a[0]) * sx, y: c.y + 150 + (y - a[1]) * sy });
}
let toScreen;
const DEBUG = !!process.env.SKETCHDEPTH_DEBUG;
/** The open sketch as the session keeps it (its draft in localStorage), for debugging steps. */
async function draftKeyhole(label) {
  if (!DEBUG) return;
  const g = await page.evaluate(() => {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith("graphicad.sketchDraft.")) {
        try {
          const v = JSON.parse(localStorage.getItem(k));
          return v.sketch ?? v.state?.sketch ?? v;
        } catch {}
      }
    }
    return null;
  });
  if (!g?.points) return console.log(`  <${label}> no draft`);
  const P0 = new Map(g.points.map((q) => [q.id, [+q.x.toFixed(3), +q.y.toFixed(3)]]));
  const inBox = new Set(g.points.filter((q) => q.x > 38 && q.x < 52 && q.y > -34 && q.y < -8).map((q) => q.id));
  const near = g.points.filter((q) => inBox.has(q.id)).map((q) => `${q.id}(${q.x.toFixed(2)},${q.y.toFixed(2)})`);
  const ents = g.entities.filter((e) => Object.values(e).some((v) => typeof v === "string" && inBox.has(v)) || (e.points ?? []).some((v) => inBox.has(v)));
  const eids = new Set(ents.map((e) => e.id));
  const cons = g.constraints.filter((k) => Object.values(k).some((v) => typeof v === "string" && (inBox.has(v) || eids.has(v)))).map((k) => `${k.type}(${Object.entries(k).filter(([kk, v]) => typeof v === "string" && kk !== "type").map(([, v]) => v).join(",")})`);
  console.log(`  <${label}> ${near.join(" ")}\n     ents: ${ents.map((e) => `${e.type}:${e.id}`).join(" ")}\n     cons: ${cons.join(" ")}`);
  void P0;
}
const statusLine = async () => (await page.locator(".sketch-status").first().innerText().catch(() => "")).replace(/\s+/g, " ").slice(0, 150);
const dbg = async (what) => DEBUG && console.log(`  [${what}] ${await statusLine()} || toasts: ${(await page.locator("[role=status], .ui-toast, [data-sonner-toast]").allInnerTexts().catch(() => [])).join(" / ").replace(/\s+/g, " ").slice(0, 200)}`);
const key = async (k) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
  // Esc with nothing left to back out of hands focus to the toolbar's primary button, where tool keys do not reach.
  if (k === "Escape") await blur();
  await dbg(k);
};
const clickAt = async (x, y, { shift = false } = {}) => {
  const p = toScreen(x, y);
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.move(p.x, p.y, { steps: 2 });
  await page.waitForTimeout(80);
  await page.mouse.click(p.x, p.y);
  if (shift) await page.keyboard.up("Shift");
  await page.waitForTimeout(250);
  await dbg(`click ${x.toFixed(2)},${y.toFixed(2)}`);
};
/** Leaves a panel or option field, so keys reach the canvas again. */
const blur = () => page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
async function option(value) {
  const el = page.locator(".sk-tool-options input").first();
  await el.fill(String(value));
  await el.press("Enter");
  await blur();
  await page.waitForTimeout(150);
}
async function typed(...values) {
  for (let i = 0; i < values.length; i++) {
    if (i) await page.keyboard.press("Tab");
    await page.keyboard.type(String(values[i]));
  }
  await page.keyboard.press("Enter");
  await page.waitForTimeout(350);
}
const toastText = async () => (await page.locator("[role=status], .ui-toast").allInnerTexts().catch(() => [])).join(" | ");
async function lastToast(re, timeout = 6000) {
  let text = "";
  await waitUntil(async () => re.test((text = await toastText())), { timeout, message: `a toast matching ${re}` });
  return text;
}
/** The stored sketch of the document (server mode: the branch head through the app's API). */
async function storedSketch(docId) {
  const h = await api(page, "GET", `/documents/${docId}/branches/main`);
  for (const t of Object.values(h.doc.tabs)) for (const f of Object.values(t.kind?.features ?? {})) if (f.kind === "sketch") return { id: f.id, tab: t.id, sketch: f.params.geometry.v, construction: f.params.construction?.v ?? [] };
  return null;
}
const dof = async () => {
  const t = await sk.sketchStatus(page);
  if (/Fully defined/.test(t)) return 0;
  const mm = t.match(/(\d+) (?:DOF|degrees? of freedom)/);
  return mm ? Number(mm[1]) : null;
};

step("2 app: a new document, a sketch on Top; settings for exact clicks");
await page.goto(`${url}#/`);
const appDoc = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
// Sketch settings, through the panel: no grid snap or alignment guides (clicks land where they are put), and no
// automatic horizontal/vertical (so Auto-constrain has the drawing's near-level lines to find).
{
  const tb = page.locator(".sketch-toolbar, [role=toolbar]").first();
  await page.getByRole("button", { name: "Sketch settings" }).first().click().catch(async () => {
    await tb.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menu").getByText("Sketch settings", { exact: true }).click();
  });
  const settings = page.getByRole("dialog", { name: "Sketch settings" });
  await settings.waitFor({ timeout: 5000 });
  const off = async (name) => {
    const el = settings.getByRole("switch", { name }).or(settings.getByRole("checkbox", { name })).first();
    if ((await el.getAttribute("aria-checked")) !== "false" && !(await el.isChecked().then((c) => !c).catch(() => false))) await el.click();
  };
  await off(/Snap to grid/);
  await off(/Alignment guides/);
  await off(/^On curve/);
  // Inferred relations would tie the keyhole's sides to other lines (perpendicular, equal) and move it: the MCP
  // sketch has none, so the comparison draws without them; Auto-constrain adds what the drawing shows instead.
  await off(/^Horizontal and vertical/);
  await off(/^Parallel and perpendicular/);
  await off(/^Equal/);
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem("graphicad.ui.sketch.prefs") ?? "{}"));
  assert(prefs.gridSnap === false && prefs.snapGuides === false && prefs.snapOnCurve === false && prefs.autoHV === false && prefs.autoParallel === false && prefs.autoEqual === false, "settings: grid snap, guides, on-curve snap and inferred H/V, parallel and equal off (persisted)", prefs);
  await settings.getByRole("button", { name: "Done", exact: true }).click();
  await settings.waitFor({ state: "hidden" });
}
// Look straight at the sketch plane, so screen and sketch axes line up for the calibration.
await page.keyboard.press("n");
await page.waitForTimeout(1200);

step("2 app: rounded rectangle (corner radius option, typed corner and size)");
await key("Alt+z");
await option(10);
await page.mouse.move((await canvasCenter(page)).x, (await canvasCenter(page)).y);
await typed("-70, -40");
await typed(140, 80);
await key("Escape");
await key("s");
await fit(page);
toScreen = await calibrate();
result.app.scale_px_per_mm = +(toScreen(1, 0).x - toScreen(0, 0).x).toFixed(3);

step("2 app: construction triangle (clicks), then a 3-tangent circle in it");
await key("q"); // construction mode on
await key("l");
for (const v of TRI) await clickAt(...v);
await clickAt(...TRI[0]);
await key("Escape");
await blur();
await key("s");
await key("q"); // construction mode off
await key("Alt+t");
await clickAt((TRI[0][0] + TRI[1][0]) / 2, (TRI[0][1] + TRI[1][1]) / 2);
await clickAt((TRI[1][0] + TRI[2][0]) / 2, (TRI[1][1] + TRI[2][1]) / 2);
await clickAt((TRI[2][0] + TRI[0][0]) / 2, (TRI[2][1] + TRI[0][1]) / 2);
result.app.tangent = await lastToast(/3-tangent circle/);

step("2 app: Insert curve: equation, airfoil, SVG");
async function insert(kind, fields) {
  await key("s");
  await key("Alt+v");
  const panel = page.locator(".sk-insert-panel");
  await panel.waitFor({ timeout: 10000 });
  await panel.getByRole("radio", { name: kind }).click().catch(async () => panel.getByText(kind, { exact: true }).click());
  for (const [field, value] of Object.entries(fields)) {
    const el = panel.locator(`[data-field="${field}"]`).first();
    await el.fill(String(value));
    await el.press("Tab");
  }
  await page.waitForTimeout(400);
  const facts = await panel.getByTestId("insert-facts").innerText();
  await panel.getByRole("button", { name: "Done" }).click();
  await page.waitForTimeout(500);
  await blur();
  return facts;
}
result.app.equation = await insert("Equation", { x: EQ.x, y: EQ.y, t0: EQ.t0, t1: EQ.t1, ox: EQ.origin[0], oy: EQ.origin[1], tol: 0.01 });
assert(/Deviation 0\.0\d* mm \(tolerance 0\.01 mm\)/.test(result.app.equation) && /Closed/.test(result.app.equation), "Insert › Equation measures its deviation within 0.01 mm", result.app.equation);
result.app.airfoil = await insert("Airfoil", { naca: FOIL.naca, chord: FOIL.chord, x: FOIL.origin[0], y: FOIL.origin[1], angle: FOIL.angle, tol: 0.01 });
assert(/Deviation 0\.0\d* mm/.test(result.app.airfoil) && /Thickest 6\.0\d* mm at 30 % chord/.test(result.app.airfoil), "Insert › Airfoil: deviation and thickness (12 % of 50 mm at 30 %)", result.app.airfoil);
result.app.svg = await insert("SVG", { svg: STAR, x: 52, y: 20 });
assert(/10 lines/.test(result.app.svg), "Insert › SVG: the star is 10 lines", result.app.svg);

step("2 app: the sill and a conic on its ends (rho option, typed apex)");
await key("s");
await key("l");
await clickAt(...CONIC.a);
await clickAt(...CONIC.b);
await key("Escape");
await blur();
await key("Alt+d");
await option(CONIC.rho);
await clickAt(...CONIC.a);
await clickAt(...CONIC.b);
const dx = CONIC.apex[0] - CONIC.a[0], dy = CONIC.apex[1] - CONIC.a[1];
await page.mouse.move(toScreen(...CONIC.apex).x, toScreen(...CONIC.apex).y, { steps: 2 });
await typed(Math.hypot(dx, dy).toFixed(6), ((Math.atan2(dy, dx) * 180) / Math.PI).toFixed(6));

await draftKeyhole("before keyhole");
step("2 app: the keyhole: circle, rectangle, trim to path (power trim)");
await key("s");
await key("c");
await typed(12, 45, -16);
await key("s");
await key("l");
for (const v of KEY) await clickAt(...v);
await clickAt(...KEY[0]);
await key("Escape");
await blur();
await draftKeyhole("before trim");
await key("t");
{
  const pts = TRIM_PATH.map(([x, y]) => toScreen(x, y));
  await page.mouse.move(pts[0].x, pts[0].y);
  await page.mouse.down();
  for (const p of pts.slice(1)) await page.mouse.move(p.x, p.y, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(500);
}

await draftKeyhole("after trim");
step("2 app: offset the rounded rectangle inward 5 mm, then break the offset");
await key("s");
await key("Shift+O");
await clickAt(0, -40);
// The pointer sets the distance, snapped to a step that suits the zoom (0.2 mm here): a click 5 mm in is 5.
// (x = 30, clear of the constraint symbols the plate's bottom edge carries near x = 0.)
await clickAt(30, -35);
await key("Alt+b");
await clickAt(30, -35);
result.app.breakOffset = await lastToast(/Break offset/);

await draftKeyhole("after break offset");
step("2 app: Auto-constrain");
await key("s");
const before = await dof();
await key("Alt+u");
result.app.auto = await lastToast(/Auto-constrain/);
const after = await dof();
await draftKeyhole("after auto-constrain");
const added = Number(result.app.auto.match(/Auto-constrain: (\d+) added/)?.[1] ?? 0);
assert(added >= 1 && after < before, "Auto-constrain added constraints and the status bar's DOF dropped", { before, after, toast: result.app.auto });
result.app.dof = after;

step("2 app: what the sketch holds, against the MCP sketch");
await sk.finish(page);
await ps.waitIdle(page).catch(() => {});
const appSk = await storedSketch(appDoc);
// The keyhole in both sketches (entities with a point within the keyhole's box), for a side-by-side reading.
const keyholeOf = (g) => {
  const P0 = new Map(g.points.map((q) => [q.id, [+q.x.toFixed(3), +q.y.toFixed(3)]]));
  const inBox = (id) => {
    const q = P0.get(id);
    return q && q[0] > 38 && q[0] < 52 && q[1] > -34 && q[1] < -8;
  };
  const pts = (e) => (e.type === "line" ? [e.p1, e.p2] : e.type === "arc" ? [e.center, e.start, e.end] : e.type === "circle" ? [e.center] : []);
  return g.entities.filter((e) => pts(e).some(inBox) && !(g.helpers ?? []).some((h) => h.id === e.id)).map((e) => ({ type: e.type, at: pts(e).map((x) => P0.get(x)), ...(e.type === "circle" ? { r: e.r } : {}) }));
};
result.app.keyhole = keyholeOf(appSk.sketch);
{
  const f = await mcp.call("get_feature", on({ ...(tab ? { tab } : {}), feature: "Plate sketch" }), { allowFail: true });
  const g = f.feature?.params?.geometry?.v ?? f.geometry ?? null;
  if (g) result.mcp.keyhole = keyholeOf(g);
}
const hidden = new Set((appSk.sketch.helpers ?? []).map((h) => h.id));
const visible = appSk.sketch.entities.filter((e) => !hidden.has(e.id) && !e.id.startsWith("ref-"));
result.app.entities = visible.length;
result.app.constraints = appSk.sketch.constraints.length;
const appRegions = JSON.parse(sketch_regions(JSON.stringify(appSk.sketch), JSON.stringify([...appSk.construction, ...hidden])));
const areas = (rs) => rs.map((r) => Math.abs(r.area ?? r.area_mm2)).sort((a, b) => b - a);
const appAreas = areas(appRegions), mcpAreas = areas(regions);
result.app.regions = appAreas.map((a) => +a.toFixed(3));
assert(appAreas.length === mcpAreas.length && appAreas.every((a, i) => Math.abs(a - mcpAreas[i]) / mcpAreas[i] < 0.003), "the app's regions match the MCP sketch's (count and areas within 0.3 %)", { app: result.app.regions, mcp: mcpAreas.map((a) => +a.toFixed(3)) });
const solved = JSON.parse(sketch_solve(JSON.stringify(appSk.sketch)));
assert(solved.status !== "conflicting" && solved.dof === result.app.dof, "the stored sketch solves with the DOF the status bar showed", { status: solved.status, dof: solved.dof, shown: result.app.dof });
assert(visible.length >= 40, "the app sketch holds the whole vocabulary (entities)", visible.length);

step("2 app: the two extrudes (ops API), the part, a screenshot");
const ringApp = appRegions.find((r) => r.holes?.length === 1 && Math.abs(Math.abs(r.area) - ring.area_mm2) / ring.area_mm2 < 0.003);
const innerApp = [...appRegions].sort((a, b) => (b.holes?.length ?? 0) - (a.holes?.length ?? 0))[0];
const regionRef = (r) => `region:${appSk.id}:${r.id}`;
const ex = (id, name, profiles, depth, operation, order) => ({ tab: appSk.tab, op: "add_feature", feature: { id, name, order, kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: profiles }, operation: { t: "choice", v: operation }, end: { t: "choice", v: "blind" }, depth: { t: "expr", v: `${depth} mm` }, flip_rule: { t: "json", v: 2 } } } });
await api(page, "POST", `/documents/${appDoc}/branches/main/ops`, { op: { op: "batch", ops: [ex("ex1", "Plate", [regionRef(ringApp), regionRef(innerApp)], 6, "new", "zz"), ex("ex2", "Recess", [regionRef(innerApp)], 2, "remove", "zzz")] } });
const regenApp = await api(page, "POST", `/documents/${appDoc}/branches/main/regenerate`, { tab_id: appSk.tab });
const appVolume = (regenApp.bodies ?? []).reduce((a, b) => a + (b.mass?.volume ?? 0), 0);
result.app.volume_mm3 = appVolume;
assert(regenApp.features?.ex1?.status === "ok" && regenApp.features?.ex2?.status === "ok", "the server builds both extrudes of the app's sketch", regenApp.features);
assert(Math.abs(appVolume - volume) / volume < 0.005, "the app's part has the MCP part's volume (within 0.5 %)", { app: appVolume, mcp: volume });
await ps.bodies(page, { atLeast: 1, timeout: 60000 }).catch(() => {});
await ps.waitIdle(page).catch(() => {});
await key("Shift+Digit7").catch(() => {});
await page.waitForTimeout(1500);
const appShot = await shot(page, "sketchdepth-app");
result.app.screenshot = appShot;

step("2 app: Insert curve › DXF into a sketch on Front (the server's DXF reader)");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await key("Alt+v");
{
  const panel = page.locator(".sk-insert-panel");
  await panel.waitFor({ timeout: 10000 });
  await panel.getByRole("radio", { name: "DXF" }).click().catch(async () => panel.getByText("DXF", { exact: true }).click());
  await panel.locator('[data-field="dxf"]').setInputFiles({ name: "plate.dxf", mimeType: "application/dxf", buffer: Buffer.from(DXF) });
  await waitUntil(async () => /curves from 2 layers/.test(await panel.getByTestId("insert-facts").innerText()), { timeout: 15000, message: "the DXF read" });
  result.app.dxf = await panel.getByTestId("insert-facts").innerText();
  await panel.getByRole("button", { name: "Done" }).click();
  await blur();
}
assert(/5 curves from 2 layers/.test(result.app.dxf) && /Read in mm/.test(result.app.dxf) && /30 mm × 20 mm/.test(result.app.dxf), "Insert › DXF: 5 curves from 2 layers, read in mm, 30 × 20 mm", result.app.dxf);
await sk.finish(page);

await mcp.close();
await finish(browser, result);
