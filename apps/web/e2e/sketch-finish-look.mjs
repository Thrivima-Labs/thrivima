// E2E: a finished sketch keeps its look until a feature uses it.
//   After Finish, a sketch no feature uses yet keeps its closed regions
//   filled and its curves in the sketch colour (--sk-ready), as while it was
//   drawn. Once an Extrude uses it, it is hidden as before.
// @e2e-modes: local server
// Usage: node e2e/sketch-finish-look.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import { colourDistance, pixelAt } from "./lib/datatabs.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

// Both points lie on the Top plane's fill; only `inside` is in the sketch's region.
const at = async (dx, dy) => {
  const c = await vp.canvasCenter(page);
  return pixelAt(page, { x: c.x + dx, y: c.y + dy }, 4);
};
const INSIDE = [-110, 50];
const OUTSIDE = [150, -130];

step("a rectangle with a hole on Top");
const { mode } = await shell.start(page, url, { prefix: "skfinish" });
result.mode = mode;
await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page);
await page.keyboard.press("Escape").catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-160, -100], [120, 90]);
await sk.circle(page, [-20, 0], [30, 0]);
await page.mouse.move(5, 5);
await page.waitForTimeout(300);
result.drawing = { inside: await at(...INSIDE), outside: await at(...OUTSIDE) };

step("after Finish the region stays filled");
await sk.finish(page);
await page.mouse.move(5, 5);
await page.waitForTimeout(800);
result.finished = { inside: await at(...INSIDE), outside: await at(...OUTSIDE) };
result.finished.distance = colourDistance(result.finished.inside, result.finished.outside);
await shot(page, "sketch-finished");
assert(result.finished.distance >= 6, "the finished sketch's region is tinted apart from the plane around it", result.finished);
// Blue-ish: the fill is the sketch colour, so blue gains most.
const gain = result.finished.inside.map((v, i) => v - result.finished.outside[i]);
assert(gain[2] >= 5 && gain[2] >= gain[0] && gain[2] >= gain[1], "the tint is the sketch colour (blue gains most)", gain);

step("once an Extrude uses it, the sketch hides");
if (mode === "server") {
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, ...INSIDE);
  await ps.setParam(page, "depth", "10 mm");
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
  const sketchRow = page.locator(".ps-tree li.ps-feat").filter({ has: page.locator('.ps-feat-name:text-is("Sketch 1")') }).first();
  const eye = sketchRow.locator(".ps-eye");
  result.usedEye = (await eye.getAttribute("aria-label").catch(() => null)) ?? "";
  assert(/^Show /.test(result.usedEye), "the used sketch is hidden (its eye offers Show)", result.usedEye);
}

await finish(browser, result);
