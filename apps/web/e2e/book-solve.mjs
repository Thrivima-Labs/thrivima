// @e2e-modes: server
// E2E: sketch solving and regions for the CAD book exercises (book survey, fix/book-solve).
// - A line typed with 3-decimal coordinates to end on an edge splits the region (2D-44, 2d-d-01):
//   the region finder joins ends within 2e-3 of a curve.
// - A circular pattern of 36 teeth whose copies land on the tooth's typed ends applies in
//   seconds, not minutes (2D-26, 2db-08): copies are not welded, and the commit reuses the
//   verdict's solve.
// - An arm with typed ends a hair inside a hub circle, patterned 3x, then the hub trimmed
//   inside each arm: no conflicts, and the outline is a region (2D-50, 2d-d-03).
// Usage: node e2e/book-solve.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const result = {};

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);

/** Types into the readout as a user does: the first key opens it; Tab between values; Enter places. */
const typed = async (...values) => {
  for (let i = 0; i < values.length; i++) {
    if (i) await page.keyboard.press("Tab");
    await page.keyboard.type(String(values[i]), { delay: 20 });
  }
  await page.waitForTimeout(80);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
};
const status = async () => (await sk.sketchStatus(page)).replace(/\s+/g, " ");
const regionCount = async () => Number((/(\d+) regions?/.exec(await status()) ?? [, "0"])[1]);
const clean = (s) => !/redundant|conflict|over-defined/i.test(s);
const toSelect = async () => {
  for (let i = 0; i < 3 && !/Click to select/.test(await status()); i++) await page.keyboard.press("Escape");
};

/** Sketch → screen, read from the pointer readout at two spots (Shift: no snapping). */
async function calibrate() {
  const c = await canvasCenter(page);
  const read = async () => {
    const t = await page.locator(".sk-hud .sk-hud-readout").first().innerText({ timeout: 5000 });
    const n = [...t.replace(/−/g, "-").matchAll(/-?\d+(?:\.\d+)?/g)].map((x) => Number(x[0]));
    return [n[0], n[1]];
  };
  await page.keyboard.press("Alt+Digit2");
  await page.keyboard.down("Shift");
  await page.mouse.move(c.x - 200, c.y + 150, { steps: 3 });
  await page.waitForTimeout(250);
  const a = await read();
  await page.mouse.move(c.x + 200, c.y - 150, { steps: 3 });
  await page.waitForTimeout(250);
  const b = await read();
  await page.keyboard.up("Shift");
  await page.keyboard.press("Escape");
  await toSelect();
  const sx = 400 / (b[0] - a[0]), sy = -300 / (b[1] - a[1]);
  assert(Number.isFinite(sx) && sx > 0 && Math.abs(sx + sy) / sx < 0.02, "the readout gives one scale for X and Y", { a, b });
  return (x, y) => ({ x: c.x - 200 + (x - a[0]) * sx, y: c.y + 150 + (y - a[1]) * sy });
}

/** Sketch settings: dimension labels off, so trim clicks land on curves, not on a label's editor. */
async function hideDimensions() {
  const direct = page.getByRole("button", { name: "Sketch settings" }).first();
  if (await direct.isVisible().catch(() => false)) await direct.click();
  else {
    await page.getByRole("toolbar", { name: "Sketch tools" }).getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("menu").getByText("Sketch settings", { exact: true }).click();
  }
  const dlg = page.getByRole("dialog", { name: "Sketch settings" });
  await dlg.waitFor({ timeout: 5000 });
  const el = dlg.getByRole("switch", { name: /^Dimensions/ }).or(dlg.getByRole("checkbox", { name: /^Dimensions/ })).first();
  if ((await el.getAttribute("aria-checked")) === "true" || (await el.isChecked().catch(() => false))) await el.click();
  await dlg.getByRole("button", { name: "Done", exact: true }).click();
  await dlg.waitFor({ state: "hidden" });
}

step("New document");
await page.getByRole("button", { name: "New document" }).first().click();
await page.keyboard.type("Book solve", { delay: 30 });
await page.keyboard.press("Enter");
await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
await page.locator(".tree").getByText("Top", { exact: true }).first().waitFor({ timeout: 30000 });
await shell.waitLive(page).catch(() => {});

// ---------------------------------------------------------------- item 1
step("A line typed to 3 decimals onto the hypotenuse splits the triangle");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.tool(page, "line");
for (const t of ["0, 0", "100, 0", "0, 60", "0, 0"]) await typed(t);
await page.keyboard.press("Escape");
await sk.tool(page, "line");
// The hypotenuse is y = 60 − 0.6x: (33.333, 40) is 1.7e-4 off it.
for (const t of ["0, 30", "33.333, 40"]) await typed(t);
await toSelect();
await page.waitForTimeout(400);
result.split = { status: await status(), regions: await regionCount() };
await shot(page, "bs1-split");
assert(result.split.regions === 2, "the typed line splits the triangle into two regions", result.split);
assert(clean(result.split.status), "and over-defines nothing", result.split);
await sk.finish(page);
await ps.waitIdle(page);

// ---------------------------------------------------------------- item 2
step("A circular pattern of 36 saw-blade teeth applies in seconds");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await sk.tool(page, "line");
// Tip on R125 at 90°, root on R109.2 4° behind, the next tip 10° on (copy 35 lands on it).
for (const t of ["0, 125", "-7.617407, 108.933994", "21.706022, 123.100969"]) await typed(t);
await toSelect();
await page.keyboard.press("ControlOrMeta+a");
await page.waitForTimeout(200);
await page.keyboard.press("Alt+i");
const form = page.locator(".sk-pattern-form").first();
await form.waitFor({ timeout: 5000 });
await form.getByLabel("Count", { exact: true }).fill("36");
await page.waitForTimeout(300);
const t0 = Date.now();
await form.getByLabel("Count", { exact: true }).press("Enter");
await form.waitFor({ state: "detached", timeout: 120000 });
result.pattern36 = { ms: Date.now() - t0 };
await page.waitForTimeout(300);
result.pattern36.status = await status();
result.pattern36.regions = await regionCount();
await shot(page, "bs2-saw");
assert(result.pattern36.ms < 5000, "the pattern of 36 applies in under 5 s (241 s before)", result.pattern36);
assert(clean(result.pattern36.status), "with nothing over-defined", result.pattern36);
assert(result.pattern36.regions === 1, "the 36 teeth close one outline", result.pattern36);
await sk.finish(page);
await ps.waitIdle(page);

// ---------------------------------------------------------------- item 3
step("An arm patterned 3x round a hub, the hub trimmed inside each arm");
await ps.sketchOnPlane(page, "Right");
await sk.waitSketch(page);
await sk.tool(page, "line");
// 31.2249 is 7e-5 inside the Ø80 hub: the arm's sides cross it a hair from their typed ends.
for (const t of ["31.2249, 25", "90, 25", "90, -25", "31.2249, -25"]) await typed(t);
await toSelect();
await page.keyboard.press("ControlOrMeta+a");
await page.waitForTimeout(200);
await page.keyboard.press("Alt+i");
await form.waitFor({ timeout: 5000 });
await form.getByLabel("Count", { exact: true }).fill("3");
await page.waitForTimeout(300);
await form.getByLabel("Count", { exact: true }).press("Enter");
await form.waitFor({ state: "detached", timeout: 30000 });
await toSelect();
await sk.tool(page, "circle");
await typed(80, 0, 0);
await toSelect();
result.spiderSteps = [await status()];
await hideDimensions();
await page.mouse.click((await canvasCenter(page)).x + 300, (await canvasCenter(page)).y + 250);
await toSelect();
await page.keyboard.press("f");
await page.waitForTimeout(600);
const at = await calibrate();
await sk.tool(page, "trim");
for (const a of [0, 120, 240]) {
  const p = at(40 * Math.cos((a * Math.PI) / 180), 40 * Math.sin((a * Math.PI) / 180));
  await page.mouse.move(p.x, p.y, { steps: 2 });
  await page.waitForTimeout(150);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  result.spiderSteps.push(await status());
}
await toSelect();
await page.waitForTimeout(400);
result.spider = { status: await status(), regions: await regionCount() };
await shot(page, "bs3-spider");
assert(clean(result.spider.status), "trimming the hub inside the arms over-defines nothing (13 conflicts before)", result.spider);
assert(result.spider.regions === 1, "the hub arcs and the three arms are one outline", result.spider);
await sk.finish(page);
await ps.waitIdle(page);

await finish(browser, result);
