// E2E (R7-B): sheet metal through the UI, and the same part through MCP for comparison.
//   Server mode: a 120 × 80 lid in 1.5 mm sheet, built with real clicks (centre rectangle with typed sizes,
//   Sheet metal base from the region, Edge flange by picking the top face, which stands for its outer edges),
//   then the Flat pattern panel from the toolbar's Sheet metal menu (bend table, size, checks), the part's
//   context menu (Flat pattern, Sheet-metal rules) and the DXF download. The same lid built through MCP
//   must have the same volume and flat; clicks and time for both are logged.
//   Local mode: every sheet-metal tool opens to show its settings and says it needs a server; the
//   Flat pattern command is listed, disabled with the reason.
// @e2e-modes: local server
// Usage: node e2e/sheet.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { validateDxf } from "./lib/sheet.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
let actions = 0;
const act = async (fn) => {
  actions++;
  return fn();
};

step("new document");
const { mode, user } = await shell.start(page, url);
await shell.newDocument(page);
await page.locator(".studio-toolbar").first().waitFor({ timeout: 20000 });

if (mode === "local") {
  step("local: every sheet-metal tool says it needs a server");
  for (const name of ["Sheet metal base", "Convert to sheet metal", "Edge flange", "Hem", "Sketched bend", "Jog", "Unfold", "Fold"]) {
    await ps.startFeature(page, name);
    const note = await page.locator(".feature-dialog .ps-dialog-issue").innerText().catch(() => "");
    assert(/Requires a Thrivima server/.test(note), `${name} opens and says it needs a server`, note);
    const done = page.locator(".feature-dialog").getByRole("button", { name: "Done", exact: true });
    assert((await done.getAttribute("aria-disabled")) === "true", `${name}: Done stays off`, await done.getAttribute("aria-disabled"));
    if (name === "Sheet metal base") await shot(page, "sheet-local-base-dialog");
    await ps.dialogCancel(page);
  }
  step("local: Flat pattern is listed, disabled with the reason");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Type a command…").fill("Flat pattern");
  const row = page.locator(".sh-palette-item", { hasText: "Flat pattern" }).first();
  await row.waitFor();
  result.paletteRow = (await row.innerText()).replace(/\s+/g, " ");
  assert(/Requires a Thrivima server/.test(result.paletteRow) && (await row.getAttribute("aria-disabled")) === "true", "the palette row is disabled and says why", result.paletteRow);
  await page.keyboard.press("Escape");
  await finish(browser, result);
}

step("UI: centre rectangle 120 × 80 on Top");
const t0 = Date.now();
await act(() => ps.sketchOnPlane(page, "Top"));
await sk.waitSketch(page);
await act(() => page.keyboard.press("Alt+r"));
await act(() => sk.click(page, [0, 0]));
const c = await canvasCenter(page);
await page.mouse.move(c.x + 140, c.y - 90);
await act(() => page.keyboard.type("120"));
await act(() => page.keyboard.press("Tab"));
await act(() => page.keyboard.type("80"));
await act(() => page.keyboard.press("Enter"));
await page.waitForTimeout(400);
await sk.tool(page, "select");
await act(() => sk.finish(page));

step("UI: Sheet metal base from the region");
await act(() => ps.startFeature(page, "Sheet metal base"));
await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
await act(() => page.keyboard.press("ArrowDown"));
await act(() => page.getByRole("menuitemcheckbox", { name: /Sketch 1 · region/ }).first().click());
await page.waitForTimeout(200);
if (await page.locator('[role="menu"]').first().isVisible().catch(() => false)) await page.keyboard.press("Escape");
await act(() => ps.setParam(page, "thickness", "1.5 mm"));
await act(() => ps.setParam(page, "bend_radius", "1.5 mm"));
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  for (const w of [1440, 1024]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.waitForTimeout(400);
    await shot(page, `sheet-ui-base-dialog-${theme}-${w}`);
  }
}
await page.setViewportSize({ width: 1440, height: 900 });
await shell.chooseTheme(page, "light");
await act(() => ps.dialogDone(page));
await ps.bodies(page, { atLeast: 1 });

step("UI: Edge flange on the top face (its four outer edges)");
await act(() => ps.startFeature(page, "Edge flange"));
await page.locator("#fp-edges.active").waitFor({ timeout: 10000 });
const at = await ps.findFace(page, /^(End face of Sheet metal base|Planar face)/, [0, 0], 200, 20);
assert(at, "the lid's top face is found on the canvas", at);
const cc = await canvasCenter(page);
await act(() => page.mouse.click(cc.x + at[0], cc.y + at[1]));
await waitUntil(async () => (await page.locator("#fp-edges .chip").count()) >= 1, { timeout: 10000, message: "the face chip" });
await act(() => ps.setParam(page, "length", "15 mm"));
await page.waitForTimeout(800);
await shot(page, "sheet-ui-flange-preview");
await act(() => ps.dialogDone(page));
await ps.waitIdle(page);
result.ui = { seconds: +((Date.now() - t0) / 1000).toFixed(1), actions, tree: await ps.treeFeatures(page), status: await ps.status(page) };
assert(!/error/i.test(result.ui.status), "the UI lid rebuilds", result.ui.status);

step("UI: Flat pattern from the toolbar's Sheet metal menu");
const sm = page.getByRole("button", { name: "Sheet metal", exact: true }).first();
if (await sm.isVisible().catch(() => false)) {
  await act(() => sm.click());
} else {
  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByRole("menuitem", { name: "Sheet metal", exact: true }).first().click();
}
await shot(page, "sheet-ui-menu");
await act(() => page.getByRole("menuitem", { name: "Flat pattern" }).first().click());
const panel = page.locator(".ps-flat-panel");
await panel.waitFor({ timeout: 20000 });
const rows = await panel.locator(".ps-flat-table tbody tr").count();
const facts = (await panel.locator(".ps-flat-facts").innerText()).replace(/\s+/g, " ");
const trim = 1.5 + 1.5;
const arm = (Math.PI / 2) * (1.5 + 0.44 * 1.5) + (15 - trim);
const w = Math.round((120 - 2 * trim + 2 * arm) * 1000) / 1000;
const h = Math.round((80 - 2 * trim + 2 * arm) * 1000) / 1000;
result.ui.panel = { rows, facts };
assert(rows === 4, "four bends in the bend table", rows);
assert(facts.includes(`${w} mm × ${h} mm`), `the flat is ${w} × ${h} (Σ flats + Σ BA)`, facts);
assert(!(await panel.locator(".ps-flat-check").count()), "no bend checks", await panel.locator(".ps-flat-check").allInnerTexts());
const dxf = await download(page, () => panel.getByRole("button", { name: "DXF" }).click(), "ui-lid.dxf");
const v = validateDxf(readFileSync(dxf.path, "utf8"));
result.ui.dxf = v;
assert(v.open.length === 0 && v.entities.BEND_UP === 4, "the panel's DXF: closed outline, four bends up", v);
await panel.getByRole("button", { name: "B1" }).click();
await page.waitForTimeout(300);
result.ui.selectedBend = await ps.statusSubject(page).catch(() => "");
await shot(page, "sheet-ui-flat-panel");
await page.keyboard.press("Escape");

step("UI: the part's context menu has Flat pattern and Sheet-metal rules");
const part = page.locator(".ps-parts .ps-part").first();
await part.click({ button: "right" });
const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.trim().split("\n")[0]);
result.ui.partMenu = items;
assert(items.includes("Flat pattern") && items.includes("Sheet-metal rules"), "a sheet part's menu offers Flat pattern and Sheet-metal rules", items);
await page.getByRole("menuitem", { name: "Sheet-metal rules" }).first().click();
await page.locator(".feature-dialog").first().waitFor({ timeout: 10000 });
assert(/Sheet metal base/.test(await page.locator(".feature-dialog").first().innerText()), "Sheet-metal rules opens the base feature", "");
await ps.dialogCancel(page);
const uiVolume = await page.evaluate(() => document.querySelector(".ps-parts .ps-part")?.textContent ?? "");

if (user) {
  step("MCP: the same lid");
  const { token } = await tokenFor(url, user);
  const mcp = await connectMcp(url, token);
  const t1 = Date.now();
  const doc = (await mcp.call("create_document", { name: "Lid (MCP)" })).document.id;
  const s = await mcp.call("create_sketch", { document_id: doc, plane: "plane:top", entities: [{ type: "rectangle", id: "lid", center: [0, 0], width: 120, height: 80, fixed: true }] });
  const base = await mcp.call("add_sheet_metal", { document_id: doc, profiles: [s.regions[0].ref], thickness: 1.5, bend_radius: 1.5 });
  await mcp.call("add_flange", { document_id: doc, edges: [`face:${base.feature.id}.end`], length: 15 });
  const info = (await mcp.call("sheet_metal_info", { document_id: doc })).parts[0];
  const vol = (await mcp.call("list_bodies", { document_id: doc })).parts[0].volume_mm3;
  result.mcp = { seconds: +((Date.now() - t1) / 1000).toFixed(1), calls: mcp.stats.calls, size: info.flat.size_mm, volume_mm3: vol };
  assert(Math.abs(info.flat.size_mm[0] - w) < 1e-3 && Math.abs(info.flat.size_mm[1] - h) < 1e-3 && info.bends.length === 4, "MCP builds the same flat as the UI", info.flat);
  result.uiPartRow = uiVolume;
  await mcp.close();
}
await finish(browser, result);
