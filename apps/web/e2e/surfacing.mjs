// @e2e-modes: local server
// @e2e-timeout: 900
// E2E for surfacing in the app (the MCP twin is surfacing-mcp.mjs):
//   Server: the blended surface body. Its 3D sketches come from MCP (lib/surfacing.mjs); every surface step is done
//   in the app's dialogs with the keyboard (↓ opens a field's list, Shift+Enter ticks an item): Boundary surface on
//   four curves, a loft, Match surface G2, Blend surface G2, Knit (stitch) and Thicken. Each dialog's Measured
//   readout is asserted (the seam's tangent and curvature ratio, the stitch counts), one Match gesture is one undo
//   step, the part has the volume of the same tree built through MCP, and the matched seam is shown with zebra on.
//   Local: the six new tools are in the Surface menu, open, and say they need a server.
// Usage: node e2e/surfacing.mjs [url] [outDir]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { ANALYTIC_PATCH_AREA, blendedBody, blendedCurves, thickenShell } from "./lib/surfacing.mjs";

const { url, out } = args();
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const result = {};
const NEW_TOOLS = ["Match surface", "Blend surface", "Fair surface", "Untrim surface", "Unstitch", "Reverse normal"];
const dialog = () => page.locator(".feature-dialog").first();
const readout = () => dialog().locator("[data-testid=surfacing-readout]");

async function openSurfaceMenu() {
  const group = page.getByRole("button", { name: "Surface", exact: true }).first();
  const more = page.getByRole("button", { name: "More", exact: true }).first();
  await group.or(more).first().waitFor({ timeout: 30000 });
  if (await group.isVisible().catch(() => false)) await group.click();
  else {
    await more.click();
    await page.getByRole("menuitem", { name: "Surface", exact: true }).first().click();
  }
}
async function surfaceTool(name) {
  await openSurfaceMenu();
  await page.getByRole("menuitem", { name, exact: true }).first().click();
  await dialog().getByRole("button", { name: "Done", exact: true }).waitFor();
  await page.waitForTimeout(200);
}
async function waitPreview() {
  await page.waitForTimeout(400);
  await waitUntil(async () => !(await dialog().locator(".ps-dialog-note").filter({ hasText: /Updating/ }).count()), { timeout: 60000, message: "the preview" });
}
async function closeList() {
  await page.waitForTimeout(300);
  if (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
}
/** Ticks up to `n` items of a field's list matching `re`, in list order, with the keyboard only. */
async function pickFromList(key, re, n = Infinity) {
  const box = page.locator(`#fp-${key}`).first();
  const chips = page.locator(`#fp-${key} .chip`);
  const items = page.getByRole("menuitemcheckbox", { name: re });
  let count = 0;
  for (let guard = 0; guard < 40 && count < n; guard++) {
    for (let tries = 0; tries < 4 && !(await items.first().isVisible().catch(() => false)); tries++) {
      await box.focus();
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(400);
    }
    await items.first().waitFor({ timeout: 15000 });
    const states = await items.evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked")));
    const next = states.findIndex((st) => st !== "true");
    if (next < 0) break;
    const had = await chips.count();
    await items.nth(next).focus();
    await page.keyboard.press("Shift+Enter");
    count++;
    await waitUntil(async () => (await chips.count()) > had, { timeout: 10000, message: `${key}: the new chip` });
    await waitPreview();
    await page.waitForTimeout(300);
  }
  await closeList();
  await page.waitForTimeout(300);
  return count;
}
async function selectOption(label, option) {
  await dialog().getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option }).first().click();
}
async function done() {
  await ps.dialogDone(page);
  await ps.waitIdle(page, { timeout: 60000 });
}
/** The readout's rows as { label: value }, and which rows are flagged over their limit. */
async function readRows() {
  await readout().waitFor({ timeout: 60000 });
  const rows = await readout().locator("dl > div").evaluateAll((els) => els.map((e) => ({ k: e.querySelector("dt")?.textContent ?? "", v: e.querySelector("dd")?.textContent ?? "", miss: e.dataset.miss === "true" })));
  return { map: Object.fromEntries(rows.map((r) => [r.k, r.v])), misses: rows.filter((r) => r.miss).map((r) => r.k) };
}
const firstNumber = (s) => Number((/-?\d+(\.\d+)?(e-?\d+)?/i.exec(s ?? "") ?? [NaN])[0]);

if (!(await shell.serverMode(url))) {
  step("local: the new surface tools open and say they need a server");
  await shell.start(page, url);
  await shell.newDocument(page);
  for (const tool of NEW_TOOLS) {
    await surfaceTool(tool);
    const text = await dialog().innerText();
    assert(/Requires a Thrivima server/.test(text), `${tool} says it needs a server`, text.slice(0, 160));
    await ps.dialogCancel(page);
  }
  await finish(browser, result);
  process.exit(0);
}

step("1 register; MCP draws the 3D sketches; the twin is built through MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const twin = (await mcp.call("create_document", { name: "Blended body (MCP twin)" })).document.id;
const onTwin = (a = {}) => ({ document_id: twin, ...a });
const silent = () => true;
const tb = await blendedBody(mcp.call, onTwin, { assert: silent });
const tt = await thickenShell(mcp.call, onTwin, tb.shellId, { assert: silent });
result.twinVolume = tt.result.solid?.volume_mm3;
const doc = (await mcp.call("create_document", { name: "Blended body (UI)" })).document.id;
await blendedCurves(mcp.call, (a = {}) => ({ document_id: doc, ...a }));
await shell.openDocument(page, url, doc);
await shell.waitLive(page).catch(() => {});
await ps.waitIdle(page, { timeout: 60000 });
await openSurfaceMenu();
await page.waitForTimeout(300);
const menuItems = await page.getByRole("menuitem").allInnerTexts().catch(() => []);
await page.keyboard.press("Escape");
for (const tool of NEW_TOOLS) assert(menuItems.some((m) => m.trim() === tool), `the Surface menu has ${tool}`, menuItems);
const t0 = Date.now();

step("2 UI: Boundary surface on the four curves is an exact Coons patch");
await surfaceTool("Boundary surface");
await pickFromList("direction1", /^Front arc/, 1);
await pickFromList("direction1", /^Back arc/, 1);
await pickFromList("direction2", /^Left line/, 1);
await pickFromList("direction2", /^Right line/, 1);
await waitPreview();
let r = await readRows();
result.boundary = r.map;
assert(r.map.Patch === "exact Coons", "the readout says exact Coons", r.map);
const area = firstNumber(r.map.Area);
assert(Math.abs(area - ANALYTIC_PATCH_AREA) / ANALYTIC_PATCH_AREA < 0.005, "the readout's area is the analytic Coons area within 0.5 %", { area, analytic: ANALYTIC_PATCH_AREA });
await done();

step("3 UI: the loft through the three lines");
await openSurfaceMenu();
await page.getByRole("menuitem", { name: "Boundary / loft surface", exact: true }).first().click();
await dialog().getByRole("button", { name: "Done", exact: true }).waitFor();
await pickFromList("curves", /^Loft lines/, 3);
await waitPreview();
await done();
assert((await ps.bodies(page, { atLeast: 2 })).length === 2, "two surfaces", await ps.bodies(page));

step("4 UI: Match surface G2, the loft's near edge onto the patch");
const featuresNow = async () => Object.values(Object.values((await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs).find((t) => t.kind.type === "part_studio").kind.features);
await surfaceTool("Match surface");
await pickFromList("edge", /at \(43\.0, 15\.0, 2\.0\)/, 1);
await pickFromList("target", /at \(40\.0, 15\.0, 0\)/, 1);
assert((await dialog().getByRole("combobox", { name: "Continuity", exact: true }).innerText()).includes("Curvature (G2)"), "G2 is the default continuity");
await waitPreview();
r = await readRows();
result.match = r.map;
assert(r.misses.length === 0, "no readout row is over its limit", r);
assert(firstNumber(r.map["Seam tangent"]) < 0.1, "readout: seam tangent < 0.1°", r.map["Seam tangent"]);
assert(/\(0 % off|\((\d\.\d+|[0-4](\.\d+)?) % off/.test(r.map["Seam curvature ratio"] ?? ""), "readout: curvature ratio within 5 %", r.map["Seam curvature ratio"]);
await shot(page, "surfacing-app-match-dialog");
const before = (await featuresNow()).length;
await done();
const after = (await featuresNow()).length;
assert(after === before + 1, "Done adds one feature", { before, after });
await page.keyboard.press("Control+z");
await waitUntil(async () => (await featuresNow()).length === before, { timeout: 20000, message: "one undo removes the match" });
assert(true, "one Ctrl+Z undoes the whole Match gesture");
await page.keyboard.press("Control+Shift+z");
await waitUntil(async () => (await featuresNow()).length === after, { timeout: 20000, message: "redo brings it back" });
await ps.waitIdle(page, { timeout: 60000 });

step("5 UI: Blend surface G2 from the loft's far edge back to the patch");
await surfaceTool("Blend surface");
await pickFromList("edge1", /at \(62\.0, 15\.0, 25\.0\)/, 1);
await pickFromList("edge2", /at \(0, 15\.0, 0\)/, 1);
await waitPreview();
r = await readRows();
result.blend = r.map;
assert(r.misses.length === 0, "no blend readout row is over its limit", r);
for (const side of ["First side", "Second side"]) assert(firstNumber(r.map[`${side} tangent`]) < 0.1, `readout: ${side.toLowerCase()} tangent < 0.1°`, r.map[`${side} tangent`]);
await done();

step("6 UI: Knit stitches the three into one shell");
await surfaceTool("Knit");
await pickFromList("surfaces", /^Surface \d$/, 3);
await waitPreview();
r = await readRows();
result.stitch = r.map;
assert(r.map["Open edges"] === "12 → 6" && r.map["Seams stitched"] === "3", "readout: 12 → 6 open edges, 3 seams stitched", r.map);
await shot(page, "surfacing-app-knit-dialog");
await done();

step("7 the matched seam with zebra on");
await shell.palette(page, "Zebra stripes");
// Fit the shell (F), then look from below at the patch and the matched seam.
await page.locator("canvas").first().click({ position: { x: 5, y: 5 } }).catch(() => {});
await shell.palette(page, "Fit");
await page.waitForTimeout(800);
const zebraOn = await page.getByRole("checkbox", { name: "Show on model" }).isChecked().catch(() => false);
assert(zebraOn && /Zebra stripes/.test(await page.getByRole("combobox").filter({ hasText: "Zebra" }).first().innerText().catch(() => "")), "zebra stripes are on", zebraOn);
await page.waitForTimeout(1200);
await shot(page, "surfacing-app-zebra");

step("8 UI: Thicken 2 mm; the part has the MCP twin's volume");
await shell.palette(page, "Thicken");
await dialog().getByRole("button", { name: "Done", exact: true }).waitFor();
await pickFromList("faces", /./, 3);
await dialog().getByRole("textbox", { name: "Thickness" }).fill("2 mm").catch(() => {});
await waitPreview();
await done();
const studio = Object.values((await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs).find((t) => t.kind.type === "part_studio");
const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: studio.id });
const solid = regen.bodies.find((b) => b.kind !== "surface" && b.mass?.volume > 0);
result.appVolume = solid?.mass?.volume;
assert(solid && Math.abs(solid.mass.volume - result.twinVolume) < 1e-6 * result.twinVolume, "the app's solid has the MCP twin's volume", { app: solid?.mass?.volume, mcp: result.twinVolume });
const feats = await featuresNow();
result.tree = feats.map((f) => f.kind);
assert(regen.features ? Object.values(regen.features).every((s) => s.status === "ok") : true, "every feature rebuilds", regen.features);
result.seconds = +((Date.now() - t0) / 1000).toFixed(1);
await shot(page, "surfacing-app-solid");

writeFileSync(join(out, "surfacing.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
