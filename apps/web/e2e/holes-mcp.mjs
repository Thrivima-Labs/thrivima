// E2E (R8-A): the Hole wizard and thread standards built only through MCP, then opened in the app.
//   1. Through MCP: one plate carrying every hole type (drilled, spotfaced, counterbored, countersunk, tapped
//      blind, tapped through, tapered NPT reamed); each hole's removed volume against the tables (hand
//      calculation from lookup_thread / list_hole_sizes rows) and its callout; refusals name the cause and fix
//      (M7x0.3 nearest sizes, thread deeper than the drill); a hole series through a three-part stack (per-part
//      volumes and segment callouts); a hole square to a shaft's curved face; cosmetic threads of each family
//      (M, UNF, G, R, NPT) with their notes.
//   2. A drawing of the plate (hole callouts) and of the threads (thread notes); AP242 export with every hole
//      callout and thread note read back on its face; run_dfm with the thread and hole checks.
//   3. In the app: each Component's tree and statuses are the agent's, the server's volumes are MCP's;
//      screenshots of the plate, the stack, the drawing callouts and thread notes, both themes.
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/holes-mcp.mjs [url] [outDir] [serverLog]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("holes-mcp: skipped in local mode (the MCP server needs a GraphiCAD server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const result = { holes: [], threads: [] };
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const PI = Math.PI;
const cyl = (d, h) => PI * (d / 2) ** 2 * h;
const cone = (d1, d2, h) => (PI * h / 3) * ((d1 / 2) ** 2 + (d1 / 2) * (d2 / 2) + (d2 / 2) ** 2);
const tip = (d, a = 118) => cone(d, 0, d / 2 / Math.tan((a * PI) / 360));

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const t0 = Date.now();

step("2 MCP: the tables");
const m8 = await mcp.call("lookup_thread", { designation: "M8x1.25-6H" });
assert(m8.thread.tap_drill === 6.8 && m8.thread.heads.iso4762.cbore_diameter === 14 && m8.thread.clearance[1] === 9, "lookup_thread M8: tap 6.8, ISO 4762 cbore 14, ISO 273 medium 9", m8.thread);
const npt = await mcp.call("lookup_thread", { designation: "1/8", standard: "npt" });
assert(npt.thread.designation === "1/8-27 NPT" && Math.abs(npt.thread.taper - 1 / 16) < 1e-12, "lookup_thread 1/8 (npt) is 1/8-27 NPT, taper 1:16", npt.thread);
const bad = await mcp.call("lookup_thread", { designation: "M7x0.3" }, { allowFail: true });
assert(bad.ok === false && bad.error === "M7x0.3 is not an ISO 261 thread; nearest: M7x1, M7x0.75", "an unknown pitch names the nearest", bad.error);
const unf = await mcp.call("lookup_thread", { designation: "1/4-30" }, { allowFail: true });
assert(unf.error === "1/4-30 is not UNC/UNF/UNEF; nearest: 1/4-28 UNF", "an unknown TPI names the nearest", unf.error);
const coarse = await mcp.call("list_hole_sizes", { standard: "iso", series: "coarse" });
assert(coarse.count === 33 && coarse.rows[0].hole_size === "M1" && coarse.rows.at(-1).hole_size === "M64", "list_hole_sizes: ISO coarse M1–M64", coarse.count);
const csk = await mcp.call("list_hole_sizes", { fastener: "iso10642" });
assert(csk.count >= 11, "list_hole_sizes by fastener", csk.count);
result.tables = { iso_coarse: coarse.count, iso10642_sizes: csk.count };

step("3 MCP: one plate with every hole type");
const doc = (await mcp.call("create_document", { name: "Hole wizard" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const plateTab = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab: plateTab, name: "Plate" }));
const P = (a) => on({ tab: plateTab, ...a });
const T = 12;
let sk = await mcp.call("create_sketch", P({ plane: "plane:top", name: "Plate outline", entities: [{ type: "rectangle", id: "r", corner: [0, 0], width: 180, height: 60, fixed: true }] }));
await mcp.call("add_extrude", P({ profiles: [sk.regions[0].ref], depth: T, name: "Plate" }));
const top = (await mcp.call("add_plane", P({ method: "offset", reference: ["plane:top"], offset: T, name: "Top face plane" }))).feature.id;
const xs = [15, 37, 59, 81, 103, 125, 150];
sk = await mcp.call("create_sketch", P({ plane: `feature:${top}`, name: "Hole points", entities: xs.map((x, i) => ({ type: "point", id: `p${i}`, at: [x, 30], fixed: true })) }));
const pts = xs.map((_, i) => `spoint:${sk.sketch.id}:p${i}`);
const vol = async () => (await mcp.call("list_bodies", P({}))).parts.reduce((s, p) => s + p.volume_mm3, 0);
let before = await vol();
const tapD = npt.thread.minor_internal;
const l2 = npt.thread.thread_length;
const holes = [
  ["Drilled", { type: "drilled", diameter: 5, end: "blind", depth: 8 }, cyl(5, 8) + tip(5), "⌀5 ↧ 8"],
  ["Spotfaced", { type: "clearance", size: "M8", style: "spotface", fastener: "iso4032", spotface_depth: 1.5 }, cyl(17, 1.5) + cyl(9, T - 1.5), "⌀9 THRU · SF ⌀17 ↧ 1.5"],
  ["Counterbored", { type: "clearance", size: "M6", style: "counterbore" }, cyl(11, 6.5) + cyl(6.6, T - 6.5), "⌀6.6 THRU · ⌴ ⌀11 ↧ 6.5"],
  ["Countersunk", { type: "clearance", size: "M6", style: "countersink" }, cone(13.44, 6.6, (13.44 - 6.6) / 2) + cyl(6.6, T - (13.44 - 6.6) / 2), "⌀6.6 THRU · ⌵ ⌀13.44 × 90°"],
  ["Tapped blind", { type: "tapped", size: "M8", end: "blind", depth: 10, thread_depth: 8 }, cyl(6.8, 10) + tip(6.8), "M8x1.25-6H ↧ 8 · ⌀6.8 ↧ 10"],
  ["Tapped through", { type: "tapped", size: "M6", thread_class: "5H" }, cyl(5, T), "M6x1-5H THRU"],
  ["Tapered NPT", { type: "tapered_tapped", standard: "npt", size: "1/8", end: "blind", depth: 10, thread_depth: "auto", taper_bore: "reamed", bottom: "flat" }, cone(tapD, tapD - l2 / 16, l2) + cyl(tapD - l2 / 16, 10 - l2), null],
];
for (const [i, [name, a, want, callout]] of holes.entries()) {
  const r = await mcp.call("add_hole", P({ points: [pts[i]], name, ...a }));
  assert(r.feature?.status === "ok", `${name}: builds`, JSON.stringify(r.feature));
  const now = await vol();
  const removed = before - now;
  const tol = name === "Countersunk" ? 0.3 : 1e-3 * Math.max(1, want);
  assert(Math.abs(removed - want) <= tol, `${name}: removes the tables' volume`, `${removed.toFixed(4)} vs ${want.toFixed(4)} mm³`);
  result.holes.push({ name, removed_mm3: +removed.toFixed(4), expected_mm3: +want.toFixed(4) });
  before = now;
  void callout;
}
const callouts = await mcp.call("get_hole_callouts", P({}));
for (const [i, [name, , , callout]] of holes.entries()) {
  const h = callouts.holes.find((x) => x.feature_name === name);
  if (callout) assert(h?.callout === callout, `${name}: callout ${callout}`, h?.callout);
  result.holes[i].callout = h?.callout;
}
assert(callouts.holes.find((h) => h.feature_name === "Tapered NPT").lines[0] === `1/8-27 NPT ↧ ${+l2.toFixed(3)}`, "NPT callout: thread over L2", callouts.holes.find((h) => h.feature_name === "Tapered NPT").lines);
const tappedNotes = callouts.threads.map((t) => t.note);
assert(["M8x1.25-6H ↧ 8", "M6x1-5H THRU"].every((n) => tappedNotes.includes(n)), "tapped holes register cosmetic threads", tappedNotes);
// Refusals: same messages as the dialog.
const extra = await mcp.call("create_sketch", P({ plane: `feature:${top}`, name: "Spare point", entities: [{ type: "point", id: "q", at: [170, 30], fixed: true }] }));
const spare = `spoint:${extra.sketch.id}:q`;
const r1 = await mcp.call("add_hole", P({ points: [spare], type: "tapped", size: "M7x0.3" }), { allowFail: true });
assert(r1.ok === false && r1.error.includes("M7x0.3 is not an ISO 261 thread; nearest: M7x1, M7x0.75"), "add_hole refuses M7x0.3 naming the nearest", r1.error);
const r2 = await mcp.call("add_hole", P({ points: [spare], type: "tapped", size: "M6", end: "blind", depth: 6, thread_depth: 8 }), { allowFail: true });
assert(r2.ok === false && r2.error.includes("thread depth 8 mm is deeper than the drill depth 6 mm: set thread depth to 6 mm or less, or drill deeper"), "thread deeper than the drill is refused with the fix", r2.error);
const r3 = await mcp.call("add_hole", P({ points: [spare], type: "tapped", size: "M6", thread_class: "6g" }), { allowFail: true });
assert(r3.ok === false && r3.error.includes("6g is an external (bolt) class"), "a bolt class on a tapped hole is refused", r3.error);
result.refusals = [r1.error, r2.error, r3.error].map((e) => e.slice(0, 200));

step("4 MCP: a hole series through three parts");
const stackTab = (await mcp.call("create_tab", on({ type: "part_studio", name: "Stack" }))).tab.id;
const S = (a) => on({ tab: stackTab, ...a });
const slab = async (z, h, name) => {
  const pl = (await mcp.call("add_plane", S({ method: "offset", reference: ["plane:top"], offset: z, name: `${name} plane` }))).feature.id;
  const s = await mcp.call("create_sketch", S({ plane: `feature:${pl}`, name: `${name} outline`, entities: [{ type: "rectangle", id: "r", corner: [0, 0], width: 40, height: 20, fixed: true }] }));
  await mcp.call("add_extrude", S({ profiles: [s.regions[0].ref], depth: h, operation: "new", name }));
};
await slab(0, 10, "Base");
await slab(12, 6, "Spacer");
await slab(20, 6, "Bracket");
const above = (await mcp.call("add_plane", S({ method: "offset", reference: ["plane:top"], offset: 36, name: "Above" }))).feature.id;
const sp = await mcp.call("create_sketch", S({ plane: `feature:${above}`, name: "Series point", entities: [{ type: "point", id: "p", at: [20, 10], fixed: true }] }));
const parts0 = (await mcp.call("list_bodies", S({}))).parts;
const series = await mcp.call("add_hole", S({ points: [`spoint:${sp.sketch.id}:p`], series: true, type: "tapped", size: "M5", style: "counterbore", end: "blind", depth: 8, thread_depth: 6, name: "Series" }));
assert(series.feature.status === "ok", "the hole series builds", JSON.stringify(series.feature));
const parts1 = (await mcp.call("list_bodies", S({}))).parts;
const lost = Object.fromEntries(parts1.map((p) => [p.id, parts0.find((q) => q.id === p.id).volume_mm3 - p.volume_mm3]));
// The three parts lose three different volumes: the head part, the spacer, the tapped base.
const wantSeries = { "Bracket (counterbore + clearance)": cyl(10, 5.4) + cyl(5.5, 0.6), "Spacer (clearance)": cyl(5.5, 6), "Base (tapped)": cyl(4.2, 8) + tip(4.2) };
const got = Object.values(lost).sort((a, b) => a - b);
const want = Object.values(wantSeries).sort((a, b) => a - b);
for (const [i, n] of Object.entries(wantSeries).sort((a, b) => a[1] - b[1]).map(([n]) => n).entries()) {
  assert(Math.abs(got[i] - want[i]) < 1e-3 * want[i], `series: ${n} loses its segment`, `${got[i]} vs ${want[i]}`);
}
const segs = (await mcp.call("get_hole_callouts", S({}))).holes.map((h) => h.callout);
assert(JSON.stringify(segs) === JSON.stringify(["⌀5.5 THRU · ⌴ ⌀10 ↧ 5.4", "⌀5.5 THRU", "M5x0.8-6H ↧ 6 · ⌀4.2 ↧ 8"]), "series: one callout per part", segs);
result.series = { removed: lost, callouts: segs };

step("5 MCP: a hole square to a curved face, and threads of every family");
const shaftTab = (await mcp.call("create_tab", on({ type: "part_studio", name: "Threads" }))).tab.id;
const H = (a) => on({ tab: shaftTab, ...a });
const shafts = [["M8x1 LH", 8, "M8x1-6g-LH ↧ 12"], ["1/4-28 UNF-2A", 6.35, "1/4-28 UNF-2A ↧ 12"], ["G1/4A", 13.157, "G1/4A ↧ 12"], ["R1/4", 13.157, "R1/4 ↧ 12"], ["1/8-27 NPT", npt.thread.major, "1/8-27 NPT ↧ 12"]];
let x = 0;
for (const [des, d, note] of shafts) {
  const s = await mcp.call("create_sketch", H({ plane: "plane:top", name: `${des} section`, entities: [{ type: "circle", id: "c", center: [x, 0], diameter: d, fixed: true }] }));
  const e = await mcp.call("add_extrude", H({ profiles: [s.regions[0].ref], depth: 30, operation: "new", name: `${des} shaft` }));
  const face = e.faces?.find((f) => f.type === "cylinder")?.ref ?? (await mcp.call("find_faces", H({ type: "cylinder", feature: e.feature.id }))).faces[0].ref;
  const th = await mcp.call("add_thread", H({ face: [face], designation: des, length: 12, class: "", name: `${des} thread` }));
  assert(th.feature.status === "ok", `${des}: cosmetic thread`, JSON.stringify(th.feature));
  result.threads.push({ designation: des, expected_note: note });
  x += 25;
}
const notes = (await mcp.call("get_hole_callouts", H({}))).threads.map((t) => t.note);
for (const r of result.threads) {
  assert(notes.includes(r.expected_note), `thread note ${r.expected_note}`, notes);
  r.note = r.expected_note;
}
const firstFace = (await mcp.call("find_faces", H({ type: "cylinder" }))).faces[0].ref;
const badThread = await mcp.call("add_thread", H({ face: [firstFace], designation: "M7x0.3" }), { allowFail: true });
assert(badThread.ok === false && /M7x0\.3/.test(badThread.error), "add_thread refuses sizes outside the tables", badThread.error);
// A Ø30 shaft along X, a spotface square to it where an off-centre axis meets it.
const ring = await mcp.call("create_sketch", H({ plane: "plane:right", name: "Round bar", entities: [{ type: "circle", id: "c", center: [0, 60], diameter: 30, fixed: true }] }));
await mcp.call("add_extrude", H({ profiles: [ring.regions[0].ref], depth: 40, operation: "new", name: "Round bar" }));
const hi = (await mcp.call("add_plane", H({ method: "offset", reference: ["plane:top"], offset: 100, name: "High" }))).feature.id;
const cp = await mcp.call("create_sketch", H({ plane: `feature:${hi}`, name: "Curved point", entities: [{ type: "point", id: "p", at: [20, 6], fixed: true }] }));
const curved = await mcp.call("add_hole", H({ points: [`spoint:${cp.sketch.id}:p`], type: "clearance", size: "M5", style: "spotface", spotface_depth: 2, axis: "surface", end: "blind", depth: 8, bottom: "flat", name: "On the curve" }));
assert(curved.feature.status === "ok", "a spotfaced hole square to the curved face", JSON.stringify(curved.feature));
const ch = (await mcp.call("get_hole_callouts", H({}))).holes.find((h) => h.feature_name === "On the curve");
assert(Math.abs(Math.hypot(ch.axis[1], ch.axis[2]) - 1) < 1e-6 && Math.abs(ch.axis[0]) < 1e-6 && Math.abs(Math.abs(ch.axis[1]) - 0.4) < 1e-3, "drills along the surface normal (not the sketch normal)", ch.axis);
result.curved = { axis: ch.axis, callout: ch.callout };

step("6 MCP: drawings, AP242 notes, DFM");
const drw = await mcp.call("create_drawing", on({ part_studio: "Plate", name: "Plate drawing", views: ["top", "front"] }));
const g1 = await mcp.call("get_drawing", on({ tab: drw.tab.id }));
const hc = g1.sheets[0].annotations.find((a) => a.type === "hole_callout");
assert(hc && hc.count >= 5, "the plate drawing has hole callouts", g1.sheets[0].annotations);
const drw2 = await mcp.call("create_drawing", on({ part_studio: "Threads", name: "Threads drawing", views: ["front"] }));
const g2 = await mcp.call("get_drawing", on({ tab: drw2.tab.id }));
assert(g2.sheets[0].annotations.some((a) => a.type === "note" && a.count >= 1), "the threads drawing has thread notes", g2.sheets[0].annotations);
result.drawings = { plate: g1.sheets[0].annotations, threads: g2.sheets[0].annotations };
const exp = await mcp.call("export_step", P({ path: join(out, "holes-plate.step") }));
const rtNotes = exp.roundtrip?.notes ?? [];
assert(exp.schema === "AP242" && exp.roundtrip.ok && rtNotes.length >= holes.length && rtNotes.every((n) => n.read_back), "AP242: every hole callout read back as a note on its face", exp.roundtrip);
assert(existsSync(exp.path) && readFileSync(exp.path, "latin1").includes("M8x1.25-6H"), "the note text is in the STEP file");
const exp2 = await mcp.call("export_step", H({ path: join(out, "holes-threads.step") }));
assert(exp2.roundtrip.ok && exp2.roundtrip.notes.filter((n) => n.source === "thread").length === shafts.length, "AP242: every cosmetic thread's note read back", exp2.roundtrip.notes);
result.ap242 = { plate_notes: rtNotes.map((n) => n.text), thread_notes: exp2.roundtrip.notes.map((n) => n.text) };
const dfm = await mcp.call("run_dfm", P({ processes: ["cnc_milling"] }));
const ids = [...new Set(dfm.checks.map((c) => c.check))];
const holeChecks = ids.filter((c) => /tap|thread|drill|head|hole/.test(c));
assert(holeChecks.length >= 3, "run_dfm runs the thread and hole checks", ids);
// 10 mm and a 118° point (2.04 mm) in a 12 mm plate: no floor left under the M8 tap drill.
assert(dfm.issues.some((i) => i.check === "cnc.drill_floor" && /M8/.test(i.title)), "run_dfm: the M8 drill point breaks through the floor", dfm.issues.map((i) => i.title));
result.dfm = { checks: holeChecks, issues: dfm.issues.filter((i) => holeChecks.includes(i.check)).map((i) => `${i.check}: ${i.title}`) };
result.mcp = { calls: mcp.stats.calls, seconds: Math.round((Date.now() - t0) / 100) / 10 };

step("7 the app opens what the agent built");
await shell.openDocument(page, url, doc);
for (const [name, tab] of [["Plate", plateTab], ["Stack", stackTab], ["Threads", shaftTab]]) {
  await shell.openElementTab(page, name);
  await ps.bodies(page, { atLeast: 1, timeout: 60000 });
  await ps.waitIdle(page, { timeout: 60000 });
  const feats = (await mcp.call("list_features", on({ tab }))).features;
  const tree = await ps.treeFeatures(page);
  for (const f of feats) assert(tree.some((t) => t.includes(f.name)), `${name}: the tree shows ${f.name}`, JSON.stringify(tree));
  const st = await ps.status(page);
  assert(!/error|fail/i.test(st ?? ""), `${name}: the studio rebuilds clean`, st);
  const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: tab });
  if (regen?.bodies) {
    const mine = (await mcp.call("list_bodies", on({ tab }))).parts.map((p) => p.volume_mm3).sort((a, b) => a - b);
    const app = regen.bodies.map((b) => b.volume ?? b.mass?.volume).sort((a, b) => a - b);
    assert(mine.every((v, i) => Math.abs(v - app[i]) < 1e-3 * Math.max(1, v)), `${name}: the app's part volumes are MCP's`, `${mine} vs ${app}`);
    if (name === "Plate") {
      const apph = (regen.holes ?? []).map((h) => h.callout);
      assert(holes.every(([, , , c]) => !c || apph.includes(c)), "the app's rebuild has the same callouts", apph);
    }
  }
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await shot(page, `holes-mcp-${name.toLowerCase()}-${theme}`);
  }
}
for (const name of ["Plate drawing", "Threads drawing"]) {
  await shell.openElementTab(page, name);
  await page.locator(".drawing-sheet, svg").first().waitFor({ timeout: 60000 });
  await waitUntil(async () => (await page.getByText(/Computing hidden-line views/).count()) === 0, { timeout: 90000, message: "the drawing's views" });
  await page.waitForTimeout(800);
  for (const theme of ["light", "dark"]) {
    await page.evaluate((t) => document.documentElement.setAttribute("data-theme", t), theme);
    await shot(page, `holes-mcp-${name.toLowerCase().replace(/\s+/g, "-")}-${theme}`);
  }
}
await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
await mcp.close();
writeFileSync(join(out, "holes-mcp.json"), JSON.stringify(result, null, 2));
await finish(browser, result);
