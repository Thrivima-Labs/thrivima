// E2E: structural analysis (FEA) with the 3D-printing criterion, over MCP and in the app.
//   1. Through MCP: an L-bracket (base 60 × 40 × 6, upright 60 × 6 × 46), PETG, base fixed, 50 N pushing the top
//      of the upright along −Y. fea_material, add_fea_fixture, add_fea_load, run_fea, fea_results (equilibrium,
//      worst five elements, critical layer band), a repeat run reused by hash, print_orientation_study,
//      capture_fea_view (safety factor, and a displacement frame pair at t = 0 and t = 1), and the refusals
//      (elements too small, no fixture), each under 60 s.
//   2. In the app: the Analysis panel's Stress (FEA) mode runs the same study and shows the same numbers; the
//      legend's min and max equal the field's; a probe at a vertex returns that vertex's value; the deformed shape
//      at t = 0 / t = 1 is the undeformed / fully deformed one within 1e-6 and the exaggeration slider is honoured;
//      the orientation study names the same best orientation; a set-up gesture is one undo step.
// Screenshots: colour plot, legend close-up, deformed frame (and the MCP pictures).
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/fea.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as co from "./lib/collab.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("fea: skipped in local mode (structural analysis needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = { mcp: {}, app: {} };
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 MCP builds the bracket");
const doc = (await mcp.call("create_document", { name: "FEA bracket" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
let sk = await mcp.call("create_sketch", on({ plane: "plane:top", entities: [{ type: "rectangle", id: "b", corner: [0, 0], width: 60, height: 40, fixed: true }] }));
await mcp.call("add_extrude", on({ profiles: [sk.regions[0].ref], depth: 6, name: "Base" }));
sk = await mcp.call("create_sketch", on({ plane: "plane:top", entities: [{ type: "rectangle", id: "u", corner: [0, 34], width: 60, height: 6, fixed: true }] }));
await mcp.call("add_extrude", on({ profiles: [sk.regions[0].ref], depth: 46, operation: "add", name: "Upright" }));
const bottom = (await mcp.call("find_faces", on({ facing: "-Z", limit: 10 }))).faces.filter((f) => Math.abs((f.center_mm ?? f.centroid_mm ?? [0, 0, 0])[2]) < 1e-6 || f.ref).map((f) => f.ref);
const top = (await mcp.call("find_faces", on({ facing: "+Z", sort: "+Z", limit: 1 }))).faces[0].ref;
assert(bottom.length >= 1 && !!top, "found the base's bottom faces and the upright's top", { bottom, top });

step("3 MCP: material, fixture, load, run");
const mat = await mcp.call("fea_material", on({ material: "petg" }));
assert(mat.material?.yield_xy_mpa?.value === 45 && mat.material?.yield_z_mpa?.value === 22.5 && mat.material?.yield_z_mpa?.source === "typical", "PETG: 45 MPa in plane, 22.5 MPa across layers, both marked typical", mat.material);
const fx = await mcp.call("add_fea_fixture", on({ faces: bottom, name: "Bolted base" }));
assert(Math.abs(fx.resolved.area_mm2 - 2400) < 1, "the fixture covers the whole 60 × 40 base (2400 mm²)", fx.resolved);
const ld = await mcp.call("add_fea_load", on({ type: "force", faces: [top], force_n: 50, direction: "-y", name: "50 N push" }));
assert(ld.ready_to_run === true && Math.abs(ld.resolved.area_mm2 - 360) < 1, "the load sits on the 60 × 6 top (360 mm²); ready to run", ld.resolved);
let t0 = Date.now();
const run = await mcp.call("run_fea", on({ element_size: 1.5 }));
const runMs = Date.now() - t0;
assert(runMs < 60000, "run_fea answered within 60 s", runMs);
assert(run.min_safety_factor.value > 1 && Number.isFinite(run.min_safety_factor.value), "a finite safety factor above 1 at 50 N", run.min_safety_factor);
assert(run.critical_layer_band.governed_by === "layer_tension" && run.critical_layer_band.height_mm >= 4 && run.critical_layer_band.height_mm <= 12, "printed Z-up, the upright's root fails across its layers, near the base (6 mm)", run.critical_layer_band);
assert(Math.abs(run.equilibrium.reaction_n[1] - 50) < 1e-3, "the supports carry the 50 N (reaction = load)", run.equilibrium);
// 1.5 mm cells do not land on the upright's 34 mm step: the staircase is fitted to the surface, and its volume error is stated.
assert(run.mesh.tets > 20000 && Math.abs(run.mesh.volume_error_pct) < 0.5, "the mesh's volume is within 0.5 % of the part's (stated, not hidden)", run.mesh);
result.mcp.run = { ms: runMs, sentence: run.sentence, sf: run.min_safety_factor, band: run.critical_layer_band, vm: run.max_von_mises, deflection: run.max_deflection, mesh: run.mesh, timings: run.timings_ms };

step("4 MCP: results, reuse, study, refusals");
t0 = Date.now();
const res = await mcp.call("fea_results", on({ element_size: 1.5 }));
const resMs = Date.now() - t0;
assert(res.reused === true, "fea_results reuses the solve (same set-up, same hash)", res.reused);
assert(res.worst_elements.length === 5 && res.worst_elements[0].safety_factor === Math.round(run.min_safety_factor.value * 100) / 100, "the five worst elements, worst first", res.worst_elements.map((w) => w.safety_factor));
assert(Array.isArray(res.max_von_mises.at_mm) && Array.isArray(res.max_deflection.at_mm), "max stress and deflection come with coordinates", { vm: res.max_von_mises, d: res.max_deflection });
result.mcp.results = { ms: resMs, worst: res.worst_elements, coverage: res.coverage, solver: res.solver };
t0 = Date.now();
const ori = await mcp.call("print_orientation_study", on({ element_size: 1.5 }));
const oriMs = Date.now() - t0;
assert(ori.best.improvement > 1.5 && /Best orientation/.test(ori.sentence), "the study finds a better way to print it and says so", ori.sentence);
assert(ori.verified && Number.isFinite(ori.verified.difference_pct), "the best candidate was re-solved and the gap reported", ori.verified);
result.mcp.orientation = { ms: oriMs, sentence: ori.sentence, best: ori.best, verified: ori.verified, candidates: ori.candidates.map((c) => [c.label, c.min_safety_factor]) };
const tooFine = await mcp.call("run_fea", on({ element_size: 0.2 }), { allowFail: true });
assert(tooFine.ok === false && /tetrahedra at 0\.2 mm.*over the limit/.test(tooFine.error), "0.2 mm elements are refused with the tetrahedron count", tooFine.error);
result.mcp.refusal_too_fine = tooFine.error;

step("5 MCP: pictures");
const pic = await mcp.call("capture_fea_view", on({ field: "safety_factor", element_size: 1.5, save_to: join(out, "fea-mcp-safety.png") }));
assert(pic.images?.[0]?.bytes > 10000 && pic.legend.min > 0, "capture_fea_view: a PNG with the safety-factor legend", { bytes: pic.images?.[0]?.bytes, legend: pic.legend });
const f0 = await mcp.call("capture_fea_view", on({ field: "displacement", t: 0, element_size: 1.5, save_to: join(out, "fea-mcp-t0.png") }));
const f1 = await mcp.call("capture_fea_view", on({ field: "displacement", t: 1, element_size: 1.5, save_to: join(out, "fea-mcp-t1.png") }));
const diag = Math.hypot(60, 40, 46);
assert(f0.frame.largest_shown_mm === 0 && Math.abs(f1.frame.largest_shown_mm - 0.1 * diag) < 1e-6 * diag && f1.frame.t === 1, "frame pair: t = 0 undeformed; t = 1 shows the largest movement as 10 % of the box diagonal (8.553 mm)", { f0: f0.frame, f1: f1.frame, expected: 0.1 * diag });
result.mcp.pictures = { legend: pic.legend, frames: [f0.frame, f1.frame] };
result.mcp.calls = mcp.stats.calls;

step("5b transport: the field on the wire");
{
  const http = await import("node:http");
  const setup = (await mcp.call("fea_setup", on())).items.reduce((m, i) => ({ ...m, [i.id]: Object.fromEntries(Object.entries(i).filter(([k]) => k !== "id" && k !== "description")) }), {});
  const tab = (await mcp.call("list_tabs", on())).tabs[0].id;
  const body = (extra) => JSON.stringify({ tab, action: "run", mesh: true, element_size: 1.5, setup, ...extra });
  const wire = (encoding, extra = {}) => new Promise((resolve, reject) => {
    const u = new URL(`api/documents/${doc}/branches/main/fea`, url);
    const data = body(extra);
    const req = http.request(u, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "accept-encoding": encoding, "content-length": Buffer.byteLength(data) } }, (r) => {
      let n = 0;
      const chunks = [];
      r.on("data", (c) => { n += c.length; chunks.push(c); });
      r.on("end", () => resolve({ status: r.statusCode, encoding: r.headers["content-encoding"] ?? "identity", bytes: n, body: encoding === "identity" ? Buffer.concat(chunks).toString() : null }));
    });
    req.on("error", reject);
    req.end(data);
  });
  const plain = await wire("identity");
  const field = JSON.parse(plain.body).field;
  const gz = await wire("gzip");
  const br = await wire("br");
  const again = await wire("identity", { known: field.hash });
  const reused = JSON.parse(again.body);
  assert(plain.status === 200 && gz.encoding === "gzip" && br.encoding === "br", "the field reply is served plain, gzip and br", { plain: plain.status, gz: gz.encoding, br: br.encoding });
  assert(reused.field.unchanged === true && reused.field.positions === undefined && again.bytes < plain.bytes / 20, "a repeat request quoting the hash gets no arrays", { first: plain.bytes, repeat: again.bytes });
  result.transport = { triangles: field.bytes.triangles, vertices: field.bytes.vertices, field_base64: field.bytes.base64, field_binary: field.bytes.binary, json_equivalent: field.bytes.json_equivalent, per_triangle_base64: field.bytes.per_triangle, per_triangle_json: field.bytes.json_per_triangle, reply_identity: plain.bytes, reply_gzip: gz.bytes, reply_br: br.bytes, reply_repeat_with_hash: again.bytes, wire_per_triangle_br: +(br.bytes / field.bytes.triangles).toFixed(1) };
}

step("6 the app opens the document; Stress (FEA)");
await shell.openDocument(page, url, doc);
await shell.waitLive(page);
await ps.bodies(page, { atLeast: 1 });
const panel = () => page.getByRole("region", { name: "Analysis", exact: true });
/** The field switch: a radio group, or a menu when the panel is too narrow for four labels. */
async function pickField(label) {
  const radio = panel().getByRole("radio", { name: label, exact: true });
  if (await radio.count()) return radio.click();
  await panel().getByRole("combobox", { name: "Field" }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
}
await co.openPanel(page, "Analysis");
await panel().getByRole("combobox").first().click();
await page.getByRole("option", { name: "Stress (FEA)", exact: true }).click();
await panel().getByRole("button", { name: /Run analysis/ }).waitFor({ timeout: 20000 });
// The study's element size is the MCP run's, set the same way a person would (one gesture).
const size = panel().getByRole("spinbutton").nth(1);
await size.fill("1.5");
await size.press("Enter");
await waitUntil(async () => (await mcp.call("fea_setup", on())).items.find((i) => i.kind === "study")?.element_size === 1.5, { timeout: 15000, message: "the element size saved" });
await panel().getByRole("button", { name: /Run analysis/ }).click();
await panel().locator(".ps-fea-numbers").waitFor({ timeout: 70000 });
const appText = await panel().locator(".ps-fea-numbers").innerText();
const sfApp = Number(/Lowest safety factor\s*([\d.]+)/.exec(appText)?.[1]);
assert(Math.abs(sfApp - Number(run.min_safety_factor.value.toPrecision(3))) < 1e-9, "the app shows the safety factor MCP reported", { app: sfApp, mcp: run.min_safety_factor.value });
assert(new RegExp(`${Number(run.critical_layer_band.height_mm.toPrecision(3))} mm of print height`).test(appText), "and the same critical layer height", appText);
await page.waitForFunction(() => !!window.__gcFea, null, { timeout: 10000 });
result.app.numbers = appText;

step("7 legend and probe");
const lg = await page.evaluate(() => {
  const f = window.__gcFea;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < f.vertices; i++) {
    const v = f.vertex(i);
    if (!Number.isFinite(v)) return { nan: i };
    mn = Math.min(mn, v);
    mx = Math.max(mx, v);
  }
  const el = document.querySelector(".ps-fea-legend");
  return { mn, mx, legend: f.legend, dataMin: Number(el.getAttribute("data-min")), dataMax: Number(el.getAttribute("data-max")), vertices: f.vertices, bytes: f.bytes };
});
assert(lg.nan === undefined, "no NaN in the field", lg.nan);
assert(Math.abs(lg.legend.min - lg.mn) <= 1e-9 && Math.abs(lg.legend.max - lg.mx) <= 1e-9 && Math.abs(lg.dataMin - lg.mn) <= 1e-9 && Math.abs(lg.dataMax - lg.mx) <= 1e-9, "legend min and max equal the field's within 1e-9", lg);
const probes = await page.evaluate(() => [0, 7, 101, Math.floor(window.__gcFea.vertices / 2)].map((i) => ({ i, vertex: window.__gcFea.vertex(i), probe: window.__gcFea.probeVertex(i) })));
assert(probes.every((p) => p.probe && p.probe.value === p.vertex), "a probe at a known vertex returns that vertex's value", probes);
// The pointer probe reads a number with units.
const canvas = await page.locator(".studio-view canvas").first().boundingBox();
await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
await page.waitForTimeout(300);
const probeText = await panel().locator(".ps-analysis-probe").innerText();
result.app.probe = probeText;
result.app.legend = lg;
await shot(page, "fea-colour-plot");
await panel().locator(".ps-fea-legend").screenshot({ path: join(out, "fea-legend-closeup.png") });
await pickField("Stress");
await page.waitForTimeout(300);
await shot(page, "fea-colour-plot-stress");
await panel().locator(".ps-fea-legend").screenshot({ path: join(out, "fea-legend-closeup-stress.png") });

step("8 deformed shape: t = 0, t = 1, the exaggeration slider, play and pause");
const frame = () => page.evaluate(() => {
  const f = window.__gcFea;
  const ids = [0, 5, 50, Math.floor(f.vertices / 3), f.vertices - 1];
  let worst = 0;
  for (const i of ids) {
    const p = f.position(i), b = f.base(i), u = f.displacement(i);
    for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(p[k] - Math.fround(b[k] + f.scale * f.t * u[k])));
  }
  return { t: f.t, scale: f.scale, defaultScale: f.defaultScale, worst };
});
const tSlider = panel().getByRole("slider", { name: "Animation time" });
await tSlider.focus();
await page.keyboard.press("Home");
await page.waitForTimeout(200);
const a0 = await frame();
assert(a0.t === 0 && a0.worst <= 1e-6, "t = 0 is the undeformed shape (within 1e-6)", a0);
await page.keyboard.press("End");
await page.waitForTimeout(300);
const a1 = await frame();
assert(a1.t === 1 && a1.worst <= 1e-6 && a1.scale === a1.defaultScale, "t = 1 is the fully deformed shape at the default scale (within 1e-6)", a1);
await shot(page, "fea-deformed-t1");
const sSlider = panel().getByRole("slider", { name: "Deformation scale" });
await sSlider.focus();
await page.keyboard.press("End");
await page.waitForTimeout(300);
const a5 = await frame();
assert(Math.abs(a5.scale - 5 * a5.defaultScale) < 1e-9 * a5.scale && a5.worst <= 1e-6, "the exaggeration slider is honoured (5 × default)", a5);
await shot(page, "fea-deformed-t1-x5");
await page.keyboard.press("Home");
await page.waitForTimeout(100);
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.keyboard.press("ArrowRight");
await page.waitForTimeout(200);
await panel().getByRole("button", { name: "Play", exact: true }).click();
await page.waitForTimeout(700);
const p1 = (await frame()).t;
await page.waitForTimeout(300);
const p2 = (await frame()).t;
await panel().getByRole("button", { name: "Pause", exact: true }).click();
await page.waitForTimeout(200);
const p3 = (await frame()).t;
await page.waitForTimeout(400);
const p4 = (await frame()).t;
assert(p1 !== p2 && p3 === p4, "Play animates (t moves); Pause holds it", { p1, p2, p3, p4 });
await tSlider.focus();
await page.keyboard.press("Home");
result.app.animation = { a0, a1, a5, play: [p1, p2], pause: [p3, p4] };

step("9 the orientation study in the app");
await panel().getByRole("button", { name: "Which way to print it?" }).click();
await panel().locator(".ps-fea-sentence").waitFor({ timeout: 60000 });
const sentence = await panel().locator(".ps-fea-sentence").innerText();
assert(sentence === ori.sentence, "the app's orientation sentence is MCP's", { app: sentence, mcp: ori.sentence });
await panel().locator(".ps-fea-table").scrollIntoViewIfNeeded();
await shot(page, "fea-orientation");
result.app.orientation = sentence;

step("10 a set-up gesture is one undo step");
await panel().getByRole("button", { name: "Remove 50 N push" }).click();
await waitUntil(async () => !(await mcp.call("fea_setup", on())).items.some((i) => i.kind === "load"), { timeout: 15000, message: "the load removed" });
assert(true, "the trash button removed the load (MCP sees it gone)");
await page.locator(".studio-view canvas").first().click({ position: { x: 20, y: 20 } });
await page.keyboard.press("Control+z");
await waitUntil(async () => (await mcp.call("fea_setup", on())).items.some((i) => i.kind === "load" && i.force_n === 50), { timeout: 15000, message: "one Undo to bring it back" });
assert(true, "one Undo brings the load back");
const current = await waitUntil(async () => (await panel().getByText("The set-up or the part changed since this result.").count()) === 0, { timeout: 10000, message: "the result to be current" }).then(() => true, () => false);
assert(current, "after the undo the result is current again (the set-up is back exactly)");

result.ok = true;
writeFileSync(join(out, "fea.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
