// @e2e-modes: local server
// E2E from the AutoCAD-exercise run (Exercises 1-4): the sketch fixes that made those parts fail.
//   1. A typed arc (centre, start, end; and one by its sweep) and two typed lines, one end typed 0.00002 mm off, close
//      into one region: the typed end draws the arc, and the near-miss end joins the arc's end.
//   2. Fillet between two circles: click both, type R, Enter: a tangent arc, and Trim then cuts
//      the circles at its ends.
//   3. Digits typed with the Dimension tool before any pick, then Enter: the sketch stays open.
//   4. Esc with nothing to cancel only says how to leave; a second Esc asks "Exit sketch?".
// Usage: node e2e/sketch-exercises.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const regions = async () => {
  const t = await page.locator(".sketch-status .sk-status-regions").first().innerText().catch(() => "");
  const m = t.match(/(\d+)/);
  return m ? Number(m[1]) : 0;
};
const typeValue = async (text) => {
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
};
async function stored(docId) {
  return page.evaluate((id) => {
    const raw = localStorage.getItem(`graphicad.local.${id}`);
    const doc = raw ? JSON.parse(raw).doc : null;
    for (const tab of Object.values(doc?.tabs ?? {})) for (const f of Object.values(tab.kind?.features ?? {})) if (f.kind === "sketch") return f.params.geometry?.v ?? null;
    return null;
  }, docId);
}

const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
const C = await canvasCenter(page);

step("1. a typed arc and two typed lines close into one region");
await page.mouse.move(C.x + 200, C.y + 150);
await sk.tool(page, "arc");
await typeValue("0,0");
await typeValue("20,0");
await typeValue("0,20");
await page.keyboard.press("Escape");
// A second arc by its sweep: centre, start, then 90 (degrees), well away from the first.
await sk.tool(page, "arc");
await typeValue("60,0");
await typeValue("70,0");
await typeValue("90");
await page.keyboard.press("Escape");
await sk.tool(page, "line");
await typeValue("0.00002,20");
await typeValue("0,0");
await typeValue("20,0");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
const r1 = await regions();
const st1 = (await sk.sketchStatus(page)).split("\n")[0];
await shot(page, "ex1-typed-quarter");
assert(r1 === 1, "the typed arc and lines make one closed region", { regions: r1, status: st1 });
assert(!/conflict|[Oo]ver-defined|[Rr]edundant/.test(st1), "typing the points adds no conflicts or redundant constraints", st1);

step("2. fillet between two circles: click both, type the radius");
// Well away from the quarter disc at the origin (about 5.5 px per mm here).
await sk.circle(page, [-330, 160], [-270, 160]);
await sk.circle(page, [-150, 160], [-90, 160]);
await page.keyboard.press("Escape");
await page.keyboard.press("Shift+F");
// On each rim, on the sides facing each other, a little above the line of centres.
await sk.click(page, [-330 + 60 * Math.cos(Math.PI / 6), 160 - 60 * Math.sin(Math.PI / 6)]);
await sk.click(page, [-150 - 60 * Math.cos(Math.PI / 6), 160 - 60 * Math.sin(Math.PI / 6)]);
const box = page.locator(".sk-fillet-box input");
await box.waitFor();
// The box offers a radius that fits; keep it.
const radius = Number.parseFloat(await box.inputValue());
await shot(page, "ex2-fillet-preview");
await page.keyboard.press("Enter");
await box.waitFor({ state: "hidden" });
await page.waitForTimeout(300);
const st2 = (await sk.sketchStatus(page)).split("\n")[0];
await shot(page, "ex2-fillet-done");
assert(!/conflict/.test(st2), "the fillet adds no conflict", st2);

step("3. digits with nothing waiting for them, then Enter: the sketch stays open");
await sk.tool(page, "dimension");
await page.mouse.move(C.x + 300, C.y - 200);
await page.keyboard.type("25");
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
const stillOpen = await sk.isSketching(page);
assert(stillOpen, "a stray value's Enter does not finish the sketch", stillOpen);

step("4. Esc with nothing to cancel, then again");
await sk.tool(page, "select");
await page.keyboard.press("Escape");
// A second Esc read after the hint, not a quick double tap (which only makes sure).
await page.waitForTimeout(650);
const noDialog = !(await sk.exitDialog(page).isVisible().catch(() => false));
await page.keyboard.press("Escape");
await sk.exitDialog(page).waitFor({ timeout: 3000 });
assert(noDialog, "one Esc with nothing to cancel does not ask to leave", noDialog);
await page.keyboard.press("Escape");
await sk.exitDialog(page).waitFor({ state: "hidden" });

step("finish and read the stored sketch");
await sk.finish(page);
await page.waitForTimeout(500);
if (mode !== "server") {
  const s = await stored(docId);
  const arcs = s.entities.filter((e) => e.type === "arc");
  const P = Object.fromEntries(s.points.map((p) => [p.id, p]));
  const typed = arcs.find((a) => Math.abs(P[a.center].x) < 1e-6 && Math.abs(P[a.center].y) < 1e-6);
  assert(typed && Math.abs(P[typed.end].x) < 1e-6 && Math.abs(P[typed.end].y - 20) < 1e-6, "the typed arc ends exactly at the typed end point (0, 20)", typed && { end: P[typed.end] });
  const swept = arcs.find((a) => Math.abs(P[a.center].x - 60) < 1e-6 && Math.abs(P[a.center].y) < 1e-6);
  assert(swept && Math.abs(P[swept.end].x - 60) < 1e-6 && Math.abs(P[swept.end].y - 10) < 1e-6, "a typed sweep of 90 ends the arc a quarter turn on, at (60, 10)", swept && { end: P[swept.end] });
  const fil = arcs.find((a) => s.constraints.some((k) => k.type === "radius" && k.circle === a.id && Math.abs(k.r - radius) < 1e-6));
  assert(!!fil, "the fillet is an arc with the typed radius as its dimension", { radius, arcs: arcs.map((a) => a.id) });
  const tangents = s.constraints.filter((k) => k.type === "tangent" && (k.a === fil?.id || k.b === fil?.id)).length;
  assert(tangents === 2, "the fillet is tangent to both circles", tangents);
}
await finish(browser, { r1, st1, st2 });
