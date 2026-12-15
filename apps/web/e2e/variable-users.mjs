// E2E: a variable's Used count points at its features.
//   The Variables panel's Used count is a button: a click selects every
//   feature that reads the variable in the feature list and brings the first
//   into view. Rows whose values use a variable carry a mark naming it.
// @e2e-modes: local server
// Usage: node e2e/variable-users.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const panel = (id) => page.locator(`[data-dock-panel="${id}"]`);
const railButton = (name) => page.locator(".ui-dock-rail-btn").and(page.getByRole("button", { name, exact: true }));
async function openPanel(name, id) {
  if (await panel(id).isVisible().catch(() => false)) return;
  await railButton(name).click();
  await panel(id).waitFor({ timeout: 10000 });
}
const featRow = (name) => page.locator(".ps-tree li.ps-feat").filter({ has: page.locator(`.ps-feat-name:text-is("${name}")`) }).first();
// The extrude's name differs between builds ("Extrude 1" or similar): find it by its mark instead.
const extrudeRow = () => page.locator(".ps-tree li.ps-feat[data-type]").filter({ hasText: /Extrude/ }).first();

step("a Component with a variable and an extrude that reads it");
const { mode } = await shell.start(page, url, { prefix: "varusers" });
result.mode = mode;
await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page);
await page.keyboard.press("Escape").catch(() => {});
await openPanel("Variables", "variables");
const vars = panel("variables");
await vars.getByLabel("New variable name").fill("thick");
const e = vars.getByLabel("New variable expression");
await e.fill("12 mm");
await e.press("Enter");
await vars.locator("th", { hasText: "thick" }).first().waitFor({ timeout: 10000 });

await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
await vp.clickAt(page, 0, 0);
await ps.setParam(page, "depth", "thick");
await ps.dialogDone(page);
await extrudeRow().waitFor({ timeout: 20000 });

step("the extrude's row is marked with the variable it uses");
const label = (await extrudeRow().getAttribute("aria-label")) ?? "";
result.extrudeLabel = label;
assert(/uses variable thick/.test(label), "the row's name says it uses thick", label);
assert((await extrudeRow().locator(".ps-feat-vars").count()) === 1, "the row shows the variable mark", null);
const sketchLabel = (await featRow("Sketch 1").getAttribute("aria-label").catch(() => "")) ?? "";
assert(!/uses variable/.test(sketchLabel), "the sketch (no variable) has no mark", sketchLabel);

step("clicking Used selects the extrude in the feature list");
// Clear the selection first so the click is what selects it.
await vp.clickAt(page, 400, 300).catch(() => {});
await page.keyboard.press("Escape").catch(() => {});
await openPanel("Variables", "variables");
const used = vars.getByRole("button", { name: /^thick: used by 1 feature/ });
assert(await used.isVisible(), "the Used count is a button", await vars.innerText());
await used.click();
await waitUntil(async () => /is-selected/.test((await extrudeRow().getAttribute("class")) ?? ""), { timeout: 5000, message: "extrude selected" }).catch(() => {});
result.extrudeClass = await extrudeRow().getAttribute("class");
assert(/is-selected/.test(result.extrudeClass ?? ""), "the extrude row is selected", result.extrudeClass);
assert(!/is-selected/.test((await featRow("Sketch 1").getAttribute("class").catch(() => "")) ?? ""), "the sketch is not selected", null);
assert(await extrudeRow().isVisible(), "the extrude row is in view", null);
await shot(page, "variable-users-selected");

await finish(browser, result);
