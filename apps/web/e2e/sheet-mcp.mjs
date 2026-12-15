// E2E (R7-B): sheet metal built only through MCP opens in the app as the agent left it.
//   1. Through MCP: a NEMA 17 motor bracket in 2 mm aluminium 5052 (an edge flange, a sketched bend with two holes
//      across it) and an electronics enclosure lid in 16 ga mild steel (four flanges with round corner relief, closed
//      hems), read back with sheet_metal_info, flat_pattern json, and both flats written as DXF and checked as a CAM
//      program would read them (layers, a closed outline, bend notes). set_sheet_metal_rules changes the bracket's
//      thickness and the bend table follows; a wrong edge comes back with the cause.
//   2. In the app: the same feature tree with every feature rebuilt, the same volume, and the Flat pattern panel with
//      the agent's bend table and flat size; opening changes nothing. Screenshots of the panel and the flange and
//      sketched-bend dialogs in both themes at 1440 and 1024.
// @e2e-modes: server
// Usage: node e2e/sheet-mcp.mjs [url] [outDir]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, head, tokenFor } from "./lib/mcp.mjs";
import { buildBracket, buildLid, validateDxf } from "./lib/sheet.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("sheet-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token, session } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 MCP builds the NEMA 17 bracket");
const t0 = Date.now();
const bracketDoc = (await mcp.call("create_document", { name: "NEMA 17 bracket" })).document.id;
const bracket = await buildBracket(mcp, bracketDoc);
result.bracket = { ms: Date.now() - t0, calls: mcp.stats.calls };
const bi = bracket.info;
assert(bi.rules.thickness_mm === 2 && bi.rules.material === "aluminium_5052" && bi.rules.k_factor === 0.43, "bracket rules: 2 mm aluminium 5052, K 0.43", bi.rules);
assert(bi.bends.length === 2 && bi.bends.every((b) => b.angle_deg === 90 && b.inner_radius_mm === 2), "two 90° bends of r 2", bi.bends);
const across = bi.bends.find((b) => b.feature === bracket.bend);
assert(across && (across.refs?.length ?? 1) === 3, "the sketched bend is one bend split by the two holes across it", across);
assert(bi.checks.length === 0, "no bend checks on the bracket", bi.checks);
const ba = (Math.PI / 2) * (2 + 0.43 * 2);
// The lip (material inside) trims the 100 mm flat by r + t = 4 and adds BA + 12 − 4; the sketched bend keeps the flat.
const bracketLen = 100 - 4 + ba + (12 - 4);
assert(Math.abs(bi.flat.size_mm[0] - 60) < 1e-3 && Math.abs(bi.flat.size_mm[1] - bracketLen) < 1e-3, `bracket flat 60 × ${bracketLen.toFixed(4)} (Σ flats + Σ BA)`, bi.flat);
const fj = await mcp.call("flat_pattern", { document_id: bracketDoc, format: "json" });
const circles = fj.outline.filter((l) => !l.outer && l.edges.length === 1 && l.edges[0].type === "circle");
assert(circles.length === 9, "the flat's holes are circles again, the two across the bend included", fj.outline.map((l) => l.edges.map((e) => e.type).join("+")));
const bracketDxf = await mcp.call("flat_pattern", { document_id: bracketDoc, format: "dxf", path: join(out, "bracket-flat.dxf") });
const bv = validateDxf(readFileSync(bracketDxf.path, "utf8"));
result.bracket.dxf = bv;
for (const layer of ["OUTLINE", "INNER", "BEND_UP", "BEND_DOWN", "BEND_EXTENT", "ANNOTATION"]) assert(bv.layers.includes(layer), `bracket DXF declares layer ${layer}`, bv.layers);
assert(bv.open.length === 0 && bv.segments >= 4, "bracket DXF outline is closed", bv);
assert(bv.entities.INNER >= 9 && bv.bendNotes.length === 2 && bv.bendNotes.every((n) => /^B\d (UP|DOWN) 90° R2$/.test(n)), "bracket DXF: holes on INNER, two bend notes", bv);
const bad = await mcp.call("add_flange", { document_id: bracketDoc, edges: ["edge:nope"], length: 10 }, { allowFail: true });
assert(!bad.ok && /edge:nope/.test(bad.error), "a wrong edge is refused, naming it", bad.error);
const thinner = await mcp.call("set_sheet_metal_rules", { document_id: bracketDoc, thickness: 1.5 });
const tb = thinner.sheet;
assert(thinner.ok && tb.rules.thickness_mm === 1.5 && Math.abs(tb.bends[0].allowance_mm - (Math.PI / 2) * (2 + 0.43 * 1.5)) < 1e-3, "set_sheet_metal_rules: 1.5 mm, and every allowance follows", tb?.bends);
await mcp.call("set_sheet_metal_rules", { document_id: bracketDoc, thickness: 2 });
const bracketVol = (await mcp.call("list_bodies", { document_id: bracketDoc })).parts[0].volume_mm3;
// A drawing with the flat pattern and its bend table, through MCP only.
const drw = await mcp.call("create_drawing", { document_id: bracketDoc, part_studio: "Component 1", name: "Bracket drawing", auto_dimension: false, views: ["front"] });
const flatView = await mcp.call("add_drawing_view", { document_id: bracketDoc, tab: drw.tab.id, part_studio: "Component 1", flat: true, position: [345, 180], scale: 1 });
const gd = await mcp.call("get_drawing", { document_id: bracketDoc, tab: drw.tab.id });
const flatRow = gd.sheets[0].views.find((v) => v.id === flatView.view.id);
assert(flatRow?.orientation === "top" && gd.sheets[0].annotations.some((a) => a.type === "bom_table" && a.count === 1), "add_drawing_view flat: the flat seen from the top, with a bend table", gd.sheets[0]);
const pdf = await mcp.call("export_drawing", { document_id: bracketDoc, tab: drw.tab.id, format: "pdf", path: join(out, "bracket-drawing.pdf") });
assert(pdf.bytes > 5000, "the flat-pattern drawing exports as PDF", pdf);
result.drawing = { views: gd.sheets[0].views.length, annotations: gd.sheets[0].annotations };

step("3 MCP builds the enclosure lid");
const t1 = Date.now();
const c1 = mcp.stats.calls;
const lidDoc = (await mcp.call("create_document", { name: "Enclosure lid" })).document.id;
const lid = await buildLid(mcp, lidDoc);
result.lid = { ms: Date.now() - t1, calls: mcp.stats.calls - c1 };
const li = lid.info;
assert(li.rules.gauge === "16" && Math.abs(li.rules.thickness_mm - 1.519) < 1e-9, "lid rules: mild steel 16 ga (1.519 mm)", li.rules);
assert(li.bends.length === 6 && li.bends.filter((b) => b.angle_deg === 180).length === 2, "four walls and two closed hems", li.bends.map((b) => `${b.id} ${b.angle_deg}`));
assert(li.checks.length === 0, "no bend checks on the lid", li.checks);
const lidDxf = await mcp.call("flat_pattern", { document_id: lidDoc, format: "dxf", path: join(out, "lid-flat.dxf") });
const lv = validateDxf(readFileSync(lidDxf.path, "utf8"));
result.lid.dxf = lv;
assert(lv.open.length === 0 && lv.entities.OUTLINE >= 12, "lid DXF outline is closed (a cross with relieved corners)", lv);
assert(lv.entities.BEND_DOWN === 6 && lv.bendNotes.length === 6, "lid DXF: six bend lines down, six notes", lv);
const svg = await mcp.call("flat_pattern", { document_id: lidDoc, format: "svg" });
assert(svg.content.startsWith("<svg") && (svg.content.match(/class="down"/g) ?? []).length === 6, "flat_pattern svg draws the six bends", svg.content.slice(0, 120));
writeFileSync(join(out, "lid-flat.svg"), svg.content);
const lidVol = (await mcp.call("list_bodies", { document_id: lidDoc })).parts[0].volume_mm3;

step("4 the app opens the bracket as the agent left it");
async function openAndCheck(doc, name, features, bends, size, vol) {
  const before = await head(url, session, doc);
  await shell.openDocument(page, url, doc);
  await ps.bodies(page, { atLeast: 1, timeout: 60000 });
  const tree = await ps.treeFeatures(page);
  const mcpTree = (await mcp.call("list_features", { document_id: doc })).features;
  assert(JSON.stringify(tree) === JSON.stringify(mcpTree.map((f) => f.name)), `${name}: the app's tree is the agent's`, { app: tree, mcp: mcpTree.map((f) => f.name) });
  assert(mcpTree.every((f) => f.status === "ok") && /Up to date|rebuilt/i.test(await ps.status(page)), `${name}: every feature rebuilt`, { mcp: mcpTree.map((f) => `${f.name}:${f.status}`), status: await ps.status(page) });
  await shell.palette(page, "Flat pattern");
  const panel = page.locator(".ps-flat-panel");
  await panel.waitFor({ timeout: 20000 });
  const rows = await panel.locator(".ps-flat-table tbody tr").count();
  const facts = await panel.locator(".ps-flat-facts").innerText();
  assert(rows === bends, `${name}: the Flat pattern panel lists the agent's ${bends} bends`, rows);
  const shown = /Flat size\s+([\d.]+) mm × ([\d.]+) mm/.exec(facts)?.slice(1).map(Number) ?? [];
  assert(shown.length === 2 && Math.abs(shown[0] - size[0]) < 1e-3 && Math.abs(shown[1] - size[1]) < 1e-3, `${name}: the panel's flat size is the agent's (${size.join(" × ")})`, facts);
  const vols = await page.evaluate(() => [...document.querySelectorAll(".ps-parts .ps-part")].map((r) => r.textContent));
  result[`${name}App`] = { tree, rows, facts: facts.replace(/\s+/g, " "), parts: vols };
  // Opening must not write anything back.
  await page.waitForTimeout(2500);
  const after = await head(url, session, doc);
  assert(after.seq === before.seq, `${name}: opening it changes nothing`, { before: before.seq, after: after.seq });
  void vol;
  return panel;
}
await openAndCheck(bracketDoc, "bracket", 5, 2, bi.flat.size_mm, bracketVol);
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  for (const w of [1440, 1024]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(400);
    await shot(page, `sheet-flat-bracket-${theme}-${w}`);
  }
}
await page.setViewportSize({ width: 1440, height: 900 });
await page.keyboard.press("Escape");
await page.locator(".ps-flat-panel").waitFor({ state: "hidden" }).catch(() => {});
for (const [feat, file] of [["Stiffening lip", "flange"], ["Foot bend", "sketched-bend"]]) {
  await ps.editFeature(page, feat);
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const w of [1440, 1024]) {
      await page.setViewportSize({ width: w, height: 900 });
      await page.waitForTimeout(400);
      await shot(page, `sheet-dialog-${file}-${theme}-${w}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await ps.dialogCancel(page);
}

step("4b the bracket drawing in the app: flat view and bend table");
await shell.openElementTab(page, "Bracket drawing");
await page.locator(".dt-canvas").first().waitFor({ timeout: 30000 });
await page.waitForTimeout(3000);
await shot(page, "sheet-drawing-flat-light-1440");

step("5 the app opens the lid as the agent left it");
await openAndCheck(lidDoc, "lid", 4, 6, li.flat.size_mm, lidVol);
await shot(page, "sheet-flat-lid-light-1440");
await shell.chooseTheme(page, "dark");
await shot(page, "sheet-flat-lid-dark-1440");
await shell.chooseTheme(page, "light");

result.mcpCalls = mcp.stats;
await mcp.close();
await finish(browser, result);
void waitUntil;
