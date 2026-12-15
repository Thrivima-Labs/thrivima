// @e2e-modes: local server
// @e2e-timeout: 900
// E2E for R7-A surface modelling through the UI (the MCP twin is surfaces-mcp.mjs):
//   Server: the computer-mouse showcase. Its sketches come from MCP (lib/mouse.mjs); every surface step is
//   done in the app's dialogs: Boundary surface twice (curves ticked in the field lists), Trim surface
//   (Each other, a piece picked on the model with Pick on model and one ticked in the Pieces list), Fill
//   (Use on the open loop), Knit (Form a solid), Fillet and Shell. The part must have the volume of the
//   same tree built through MCP; clicks and time are recorded against the MCP call count.
//   Screenshots of the Trim, Fill and Knit dialogs in both themes at 1440 and 1024.
//   Local: the seven surface tools are in the Surface menu, open, and say they need a server.
// Usage: node e2e/surfaces.mjs [url] [outDir]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { mouseSketches, mouseSurfacesMcp } from "./lib/mouse.mjs";

const { url, out } = args();
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const result = {};
const TOOLS = ["Boundary surface", "Fill", "Offset surface", "Knit", "Trim surface", "Extend surface", "Surface fillet"];
const dialog = () => page.locator(".feature-dialog").first();
let clicks = 0;
const tap = async (loc) => {
  clicks++;
  await loc.click();
};

/** Closes a selection field's list if it is still open, by clicking the dialog's summary (Esc would cancel). */
async function closeList() {
  await page.waitForTimeout(300);
  // Esc closes the list only (the dialog stays); focus goes back to the field.
  if (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
}
/**
 * Ticks every item of a selection field's list whose name matches `re`, in list order, the keyboard's way:
 * ↓ on the field opens its list, and Shift+Enter on an item chooses it and keeps the list open for the next.
 */
async function pickFromList(key, re, n = Infinity) {
  const box = page.locator(`#fp-${key}`).first();
  const chips = page.locator(`#fp-${key} .chip`);
  const items = page.getByRole("menuitemcheckbox", { name: re });
  let count = 0;
  for (let guard = 0; guard < 40 && count < n; guard++) {
    for (let tries = 0; tries < 4 && !(await items.first().isVisible().catch(() => false)); tries++) {
      await box.focus();
      await page.keyboard.press("ArrowDown");
      clicks++;
      await page.waitForTimeout(400);
    }
    await items.first().waitFor({ timeout: 15000 });
    const states = await items.evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked")));
    const next = states.findIndex((st) => st !== "true");
    if (next < 0) break;
    const had = await chips.count();
    await items.nth(next).focus();
    await page.keyboard.press("Shift+Enter");
    clicks++;
    count++;
    // One choice at a time: the next waits for this chip, so nothing is chosen from a stale list.
    await waitUntil(async () => (await chips.count()) > had, { timeout: 10000, message: `${key}: the new chip` });
    // Each choice rebuilds a preview; its message comes and goes above the field, so let it settle.
    await waitPreview();
    await page.waitForTimeout(300);
    if (process.env.E2E_DEBUG) console.log("tick", key, String(re), had, "->", await chips.count());
  }
  await closeList();
  await page.waitForTimeout(300);
  if (process.env.E2E_DEBUG) console.log("closed", key, await chips.count());
  return count;
}

/** A surface tool from the toolbar's Surface menu (Find tool would also match "Boundary / loft surface"). */
async function surfaceTool(name) {
  const group = page.getByRole("button", { name: "Surface", exact: true }).first();
  const more = page.getByRole("button", { name: "More", exact: true }).first();
  // The toolbar may still be laying out: wait until one of the two is there before choosing.
  await group.or(more).first().waitFor({ timeout: 30000 });
  if (await group.isVisible().catch(() => false)) await tap(group);
  else {
    // A narrow toolbar (or the local "Sketches only" chip) puts the Surface menu in More.
    await tap(more);
    await tap(page.getByRole("menuitem", { name: "Surface", exact: true }).first());
  }
  await tap(page.getByRole("menuitem", { name, exact: true }).first());
  await dialog().getByRole("button", { name: "Done", exact: true }).waitFor();
  await page.waitForTimeout(200);
}
async function selectOption(label, option) {
  await tap(dialog().getByRole("combobox", { name: label, exact: true }));
  await tap(page.getByRole("option", { name: option }).first());
}
async function waitPreview() {
  await page.waitForTimeout(400);
  await waitUntil(async () => !(await dialog().locator(".ps-dialog-note").filter({ hasText: /Updating/ }).count()), { timeout: 60000, message: "the preview" });
}
async function done() {
  clicks++;
  await ps.dialogDone(page);
  await ps.waitIdle(page, { timeout: 60000 });
}
/** Screenshots of the open dialog in both themes at 1440 and 1024 wide. */
async function themedShots(name) {
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const theme of ["light", "dark"]) {
      if (await shell.chooseTheme(page, theme)) await page.waitForTimeout(400);
      await shot(page, `${name}-${width}-${theme}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

if (!(await shell.serverMode(url))) {
  step("local: the surface tools open and say they need a server");
  await shell.start(page, url);
  await shell.newDocument(page);
  for (const tool of TOOLS) {
    await surfaceTool(tool);
    const text = await dialog().innerText();
    assert(/Requires a Thrivima server/.test(text), `${tool} says it needs a server`, text.slice(0, 160));
    const doneBtn = dialog().getByRole("button", { name: "Done", exact: true });
    assert((await doneBtn.getAttribute("aria-disabled")) === "true" || (await doneBtn.isDisabled()), `${tool}: Done stays off`);
    if (tool === "Trim surface") await themedShots("surf-local-trim");
    await ps.dialogCancel(page);
  }
  await finish(browser, result);
  process.exit(0);
}

step("1 register; MCP draws the sketches; the twin is built through MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const twin = (await mcp.call("create_document", { name: "Mouse (MCP)" })).document.id;
const onTwin = (a = {}) => ({ document_id: twin, ...a });
const before = mcp.stats.calls;
const tm0 = Date.now();
result.mcpVolume = await mouseSurfacesMcp(mcp, onTwin, await mouseSketches(mcp, onTwin));
result.mcpSurfaceCalls = mcp.stats.calls - before - 7; // the sketches and planes are not surface work
result.mcpSeconds = +((Date.now() - tm0) / 1000).toFixed(1);
const doc = (await mcp.call("create_document", { name: "Mouse (UI)" })).document.id;
await mouseSketches(mcp, (a = {}) => ({ document_id: doc, ...a }));
await shell.openDocument(page, url, doc);
await shell.waitLive(page).catch(() => {});
await ps.waitIdle(page, { timeout: 60000 });
// The Surface group overflows into More on narrower toolbars (priority 4), like surfaceTool() handles.
const surfaceGroup = page.getByRole("button", { name: "Surface", exact: true }).first();
if (await surfaceGroup.isVisible().catch(() => false)) await surfaceGroup.click().catch(() => {});
else {
  await page.getByRole("button", { name: "More", exact: true }).first().click().catch(() => {});
  await page.getByRole("menuitem", { name: "Surface", exact: true }).first().click().catch(() => {});
}
await page.waitForTimeout(300);
const menuItems = await page.getByRole("menuitem").allInnerTexts().catch(() => []);
await page.keyboard.press("Escape");
result.surfaceMenu = menuItems;
for (const tool of TOOLS) assert(menuItems.some((m) => m.includes(tool)), `the Surface menu has ${tool}`, menuItems);
const t0 = Date.now();
clicks = 0;

step("2 UI: walls and top as boundary surfaces");
await surfaceTool("Boundary surface");
await pickFromList("direction1", /^Outline · /, 8);
await pickFromList("direction1", /^Outline top · /, 8);
assert((await ps.chips(page)).length === 16, "the walls' 16 curves are in Direction 1", await ps.chips(page));
await waitPreview();
await done();
const stored = async () => Object.values((await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs).find((t) => t.kind.type === "part_studio").kind.features;
const wallsF = Object.values(await stored()).find((f) => f.kind === "boundary_surface");
result.wallRefs = wallsF?.params.direction1?.v;
await surfaceTool("Boundary surface");
for (const s of ["Back", "Middle", "Front"]) await pickFromList("direction1", new RegExp(`^${s} section · `), 1);
await waitPreview();
await done();
assert((await ps.bodies(page, { atLeast: 2 })).length === 2, "two surfaces", await ps.bodies(page));

step("3 UI: trim them against each other");
await surfaceTool("Trim surface");
await pickFromList("surfaces", /^Surface \d$/);
await selectOption("Trim with", "Each other");
await selectOption("Keep", "Pieces at points");
await waitPreview();
const rows = page.locator(".ps-r7s-list li");
await waitUntil(async () => (await rows.count()) === 4, { timeout: 60000, message: "four pieces in the Pieces list" });
// Pick on model: a click on the top's middle keeps that piece.
await tap(dialog().getByRole("switch", { name: "Pick on model" }).or(dialog().getByRole("checkbox", { name: "Pick on model" })).first());
const canvas = page.locator("canvas").first();
const box = await canvas.boundingBox();
await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
clicks++;
await waitPreview();
const labels = async () => rows.evaluateAll((els) => els.map((e) => ({ text: e.innerText, on: !!e.querySelector("[aria-checked=true], input:checked") })));
await waitUntil(async () => (await labels()).some((l) => l.on), { timeout: 30000, message: "a piece kept by the click" });
result.afterClick = await labels();
assert(result.afterClick.some((l) => l.on && /of Surface 2/.test(l.text)), "the click on the model kept a piece of the top", result.afterClick);
await tap(dialog().getByRole("switch", { name: "Pick on model" }).or(dialog().getByRole("checkbox", { name: "Pick on model" })).first());
// The walls' larger piece (the lower band), ticked in the list.
const area = (t) => Number((/· ([\d,]+) mm²/.exec(t)?.[1] ?? "0").replace(/,/g, ""));
const wallRows = (await labels()).map((l, i) => ({ ...l, i })).filter((l) => /of Surface 1/.test(l.text));
const lower = wallRows.reduce((a, b) => (area(b.text) > area(a.text) ? b : a));
await tap(rows.nth(lower.i).getByRole("checkbox"));
await waitPreview();
await themedShots("surf-trim");
await done();
assert((await ps.bodies(page, { atLeast: 1 })).length === 1, "one trimmed surface", await ps.bodies(page));

step("4 UI: fill the open bottom");
await surfaceTool("Fill");
const use = dialog().getByRole("button", { name: "Use", exact: true }).first();
await use.waitFor({ timeout: 30000 });
await tap(use);
await selectOption("Continuity", "Contact (G0)");
await waitPreview();
await themedShots("surf-fill");
await done();

step("5 UI: knit into a solid, round the seam and shell");
await surfaceTool("Knit");
await pickFromList("surfaces", /^Surface \d$/);
await tap(dialog().getByRole("checkbox", { name: "Form a solid" }));
await waitPreview();
await themedShots("surf-knit");
await done();
// Round the seam before the shell: a shell keeps a constant wall only where the skin is smooth.
await ps.startFeature(page, "Fillet");
clicks++;
await pickFromList("edges", /^Edge of Boundary surface 2/);
await ps.setParam(page, "radius", "3");
clicks++;
await waitPreview();
await done();
await ps.startFeature(page, "Shell");
clicks++;
await pickFromList("faces", /^Face of Fill/);
await ps.setParam(page, "thickness", "2");
clicks++;
await waitPreview();
await done();
result.ui = { clicks, seconds: +((Date.now() - t0) / 1000).toFixed(1) };

step("6 the UI part matches the MCP part");
const studio = Object.values((await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs).find((t) => t.kind.type === "part_studio");
const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: studio.id });
const bad = Object.entries(regen.features).filter(([, s]) => s.status !== "ok");
assert(!bad.length, "every feature rebuilds", bad);
result.uiVolume = regen.bodies[0]?.mass?.volume;
assert(regen.bodies.length === 1 && Math.abs(result.uiVolume - result.mcpVolume) < 1e-6 * result.mcpVolume, "the UI-built mouse has the MCP-built volume", { ui: result.uiVolume, mcp: result.mcpVolume });
assert(regen.bodies[0]?.name === "Part 1", "the knitted solid is a part", regen.bodies[0]?.name);
await shot(page, "surf-ui-mouse");

writeFileSync(join(out, "surfaces-ui.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
