// @e2e-modes: server local
// @e2e-timeout: 1500
// E2E (R8-A): the Hole wizard in the app, the same holes the MCP showcase
// (e2e/holes-mcp.mjs) makes through add_hole.
//   Server: a 20 mm plate sketched and extruded in the UI, then one Hole
//   feature per type through the dialog: clearance + counterbore (ISO 4762),
//   countersink (ISO 10642), spotface (ISO 4032 nut), tapped blind (a thread
//   deeper than the drill shows gc-core's message on Thread depth, then the
//   fix), tapped through with class 5H, tapered NPT, and a hole series
//   through the plate into a second plate under it (clearance, then tapped). Each: the dialog's callout
//   preview (gc-core's formatter) is asserted, Done, the tree rebuilds clean.
//   Clicks and seconds per hole go to holes-ui.json.
//   Local: the wizard's size list, class list, callout preview and the
//   validation messages work offline (the tables are WASM); Done says the
//   server is needed. The Thread dialog checks its designation live.
// Screenshots in both themes at 1440 and 1024 px.
// Usage: node e2e/holes.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";
import { axeScan } from "./lib/axe.mjs";

const { url, out } = args();
const { browser, page } = await launch();
const result = { holes: {} };
const { mode } = await shell.start(page, url);
const server = mode === "server";
result.mode = mode;
let clicks = 0;

const dialog = () => page.locator(".feature-dialog").first();
const callout = () => dialog().getByTestId("hole-callout");
const click = async (loc) => {
  clicks++;
  await loc.click();
};
/** A catalogue choice: a radio row (≤ 4 options) or a select (more). */
async function choose(key, label) {
  const radio = dialog().getByRole("radio", { name: label, exact: true });
  if (await radio.count()) return click(radio.first());
  await click(page.locator(`#fp-${key}`));
  await click(page.getByRole("option", { name: label, exact: true }).first());
}
async function fill(key, value) {
  clicks++;
  await page.locator(`#fp-${key}`).fill(String(value));
}
async function previewLines(want) {
  await waitUntil(async () => {
    const t = await callout().locator("li").evaluateAll((els) => els.map((e) => (e.textContent ?? "").trim())).catch(() => []);
    return want.every((w, i) => t[i] === w) && t.length === want.length;
  }, { timeout: 20000, message: `the callout preview ${JSON.stringify(want)}` }).catch(async (e) => {
    assert(false, `the callout preview reads ${JSON.stringify(want)}`, await callout().textContent().catch(() => dialog().innerText()));
    throw e;
  });
  assert(true, `the callout preview reads ${want.join(" · ")}`);
}
async function fieldError(key) {
  return page.locator(`[data-param="${key}"] .ui-field-error, [data-param="${key}"] [id$="error"]`).first().innerText().catch(() => "");
}

/** Shots in both themes and widths, with `focus` (default the callout preview) scrolled into the dialog's view. */
/**
 * axe (WCAG 2.2 AA) in both themes on the wizard's own parts (callout preview,
 * Size, Thread class); the whole dialog is scanned too and its findings kept
 * in the summary (the generic expression fields are not this stream's).
 */
async function axeDialog(name) {
  result.axe ??= {};
  const mine = [".hole-preview", '[data-param="size"]', '[data-param="thread_class"]', '[data-param="designation"]'];
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    const ax = await axeScan(page, `${name}-${theme}`, { include: mine });
    const whole = await axeScan(page, `${name}-${theme}-dialog`, { include: [".feature-dialog"] });
    const short = (v) => ({ id: v.id, nodes: v.nodes.length, target: v.nodes[0]?.target, summary: v.nodes[0]?.summary });
    result.axe[`${name}-${theme}`] = ax.violations.map(short);
    result.axe[`${name}-${theme}-whole-dialog`] = whole.violations.map(short);
    assert(!ax.violations.length, `the ${name} wizard parts have no WCAG 2.2 AA violations (${theme})`, result.axe[`${name}-${theme}`]);
  }
  await shell.chooseTheme(page, "dark");
}

async function themed(name, focus = page.locator(".hole-preview")) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(300);
      if (await focus.count()) await focus.first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(100);
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
}

step("1 a document");
await shell.newDocument(page);
if (server) await shell.waitLive(page);
await page.keyboard.press("Escape");

if (!server) {
  step("L1 the wizard offline: sizes, classes, callout, messages");
  await ps.startFeature(page, "Hole");
  const text = await dialog().innerText();
  assert(/Requires a GraphiCAD server/.test(text), "local mode says holes need a server");
  await waitUntil(async () => (await page.locator("datalist option").count()) > 100, { timeout: 20000, message: "the size list from the tables" });
  result.local_sizes = await page.locator("datalist option").count();
  assert(result.local_sizes > 100, "the ISO size list has every coarse and fine size", result.local_sizes);
  await fill("size", "M7x0.3");
  await waitUntil(async () => /nearest: M7x1, M7x0\.75/.test(await dialog().innerText()), { message: "the nearest-size message" });
  assert(/nearest: M7x1, M7x0\.75/.test(await page.locator('[data-param="size"]').innerText()), "the size field names the nearest ISO 261 sizes");
  await themed("holes-local-error", page.locator('[data-param="size"]'));
  await fill("size", "M8");
  await choose("type", "Tapped");
  await previewLines(["M8x1.25-6H THRU"]);
  await click(page.locator("#fp-thread_class"));
  const classes = await page.getByRole("option").allInnerTexts();
  assert(["Auto (6H)", "6H", "5H", "6G"].every((c) => classes.includes(c)), "the class list is ISO 965's", classes);
  await click(page.getByRole("option", { name: "5H", exact: true }));
  await previewLines(["M8x1.25-5H THRU"]);
  await choose("end", "Blind");
  await fill("depth", "10 mm");
  await fill("thread_depth", "12 mm");
  await waitUntil(async () => /deeper than the drill depth 10 mm/.test(await page.locator('[data-param="thread_depth"]').innerText()), { message: "the thread depth message on its field" });
  assert(true, "Thread depth carries gc-core's message offline");
  await fill("thread_depth", "8 mm");
  await previewLines(["M8x1.25-5H ↧ 8", "⌀6.8 ↧ 10"]);
  await themed("holes-local-tapped");
  await axeDialog("hole-local");
  const done = dialog().getByRole("button", { name: "Done", exact: true });
  const off = (await done.isDisabled().catch(() => false)) || (await done.getAttribute("aria-disabled")) === "true";
  assert(off, "Done stays off in local mode");
  await ps.dialogCancel(page);
  step("L2 the Thread dialog checks its designation");
  await ps.startFeature(page, "Cosmetic thread");
  await fill("designation", "1/4-30");
  await waitUntil(async () => /nearest: 1\/4-28 UNF/.test(await dialog().innerText()), { message: "the thread's nearest size" });
  assert(true, "the designation names the nearest unified size");
  await fill("designation", "M8x1-6g LH");
  await waitUntil(async () => /M8x1-6g-LH · ⌀8 mm, pitch 1 mm/.test(await dialog().innerText()), { message: "the parsed thread" });
  assert(true, "the parsed designation shows under the field");
  await themed("holes-local-thread", page.locator('[data-param="designation"]'));
  await ps.dialogCancel(page);
  await finish(browser, result);
  process.exit(0);
}

step("2 a 20 mm plate");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-260, -160], [260, 160]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
if (!/region 1/i.test(await dialog().innerText())) await vp.clickAt(page, 0, 0);
await ps.setParam(page, "depth", "20 mm");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
await vp.setView(page, "Top");
await page.waitForTimeout(500);

/** One Hole feature at a screen offset from the canvas centre, set up by `setup`. */
async function hole(name, at, setup, want) {
  step(`hole: ${name}`);
  const t0 = Date.now();
  clicks = 0;
  await ps.startFeature(page, "Hole");
  clicks++;
  await vp.clickAt(page, ...at);
  clicks++;
  await waitUntil(async () => (await ps.chips(page)).length > 0, { timeout: 20000, message: "the location chip" });
  await setup();
  await previewLines(want);
  await themed(`holes-${name}`);
  await ps.dialogDone(page);
  clicks++;
  await ps.waitIdle(page, { timeout: 60000 });
  const rows = await ps.treeRowStates(page);
  const row = rows.at(-1);
  assert(row && /Hole/.test(row.name) && !row.error, `${name} rebuilds clean`, rows.slice(-2));
  result.holes[name] = { clicks, seconds: Math.round((Date.now() - t0) / 100) / 10, callout: want };
}

await hole("cbore", [-180, -90], async () => {
  await choose("style", "Counterbore");
  await choose("type", "Clearance");
  await fill("size", "M6");
}, ["⌀6.6 THRU", "⌴ ⌀11 ↧ 6.5"]);

await hole("csink", [-60, -90], async () => {
  await choose("style", "Countersink");
  await choose("type", "Clearance");
  await fill("size", "M6");
}, ["⌀6.6 THRU", "⌵ ⌀13.44 × 90°"]);

await hole("spotface", [60, -90], async () => {
  await choose("style", "Spotface");
  await choose("type", "Clearance");
  await fill("size", "M8");
}, ["⌀9 THRU", "SF ⌀17 ↧ 1"]);

await hole("tapped-blind", [180, -90], async () => {
  await choose("type", "Tapped");
  await fill("size", "M6");
  await choose("end", "Blind");
  await fill("depth", "10 mm");
  await fill("thread_depth", "12 mm");
  await waitUntil(async () => /deeper than the drill depth 10 mm/.test(await page.locator('[data-param="thread_depth"]').innerText()), { message: "the thread depth message on its field" });
  assert(/set thread depth to 10 mm or less/.test(await page.locator('[data-param="thread_depth"]').innerText()), "Thread depth names the fix");
  await themed("holes-tapped-error", page.locator('[data-param="thread_depth"]'));
  await axeDialog("hole-error");
  await fill("thread_depth", "8 mm");
}, ["M6x1-6H ↧ 8", "⌀5 ↧ 10"]);

await hole("tapped-through", [-180, 40], async () => {
  await choose("type", "Tapped");
  await fill("size", "M5");
  await click(page.locator("#fp-thread_class"));
  await click(page.getByRole("option", { name: "5H", exact: true }));
}, ["M5x0.8-5H THRU"]);

await hole("npt", [-60, 40], async () => {
  await choose("type", "Tapered tapped");
  await choose("standard", "NPT / NPTF pipe");
  await fill("size", "1/8");
  await choose("end", "Blind");
  await fill("depth", "15 mm");
  await fill("thread_depth", "auto");
}, ["1/8-27 NPT ↧ 6.703", "⌀8.611 ↧ 15"]);

step("3 a second plate under the first, for the hole series");
const tSeries = Date.now();
clicks = 0;
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [80, 0], [240, 140]);
await sk.finish(page);
clicks += 4;
await ps.startFeature(page, "Extrude");
if (!/region 1/i.test(await dialog().innerText())) await vp.clickAt(page, 160, 70);
await ps.setParam(page, "depth", "8 mm");
await choose("operation", "New");
// The direction follows the depth handle: drag it down through the sketch plane, then type the depth back.
{
  const handle = page.locator(".ps-labels .ps-value-chip.is-handle").first();
  await handle.waitFor({ timeout: 15000 });
  const b = await handle.boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + i * 30);
  await page.mouse.up();
  await ps.setParam(page, "depth", "8 mm");
}
await ps.dialogDone(page);
clicks += 5;
await ps.bodies(page, { atLeast: 2, timeout: 60000 });
await vp.setView(page, "Top");
await page.waitForTimeout(500);
const setupClicks = clicks;
const partsBefore = await ps.bodies(page);
await hole("series", [160, 70], async () => {
  await click(dialog().getByRole("checkbox", { name: "Hole series" }).first());
  await choose("type", "Tapped");
  await fill("size", "M5");
  await choose("end", "Blind");
  await fill("depth", "6 mm");
  await fill("thread_depth", "4 mm");
}, ["M5x0.8-6H ↧ 4", "⌀4.2 ↧ 6"]);
const partsAfter = await ps.bodies(page);
assert(partsBefore.length === 2 && partsAfter.every((p, i) => p !== partsBefore[i]), "the hole series cuts both parts", { partsBefore, partsAfter });
result.holes.series.plate_clicks = setupClicks;
result.holes.series.with_plate_seconds = Math.round((Date.now() - tSeries) / 100) / 10;
const st = await ps.status(page);
assert(!/error/i.test(st), "the Component rebuilds without errors", st);
await shot(page, "holes-ui-result");
writeFileSync(join(out, "holes-ui.json"), JSON.stringify(result, null, 2));
await finish(browser, result);
