// @e2e-modes: server
// E2E: the sketch leftovers of the CAD book survey (slice 2d-c), drawn in one sketch as a person does it:
// 1. Mirror is on the sketch toolbar at 1440 px (with the patterns in its split); Chamfer sits under
//    Fillet and in the command palette.
// 2. Enter never finishes a sketch: not with Select, not after a stray value, not after the Esc
//    ladder; Ctrl+Enter does (2d-c-06).
// 3. The Rounded rectangle's Corner radius field hands the keyboard back on Enter (2d-c-10).
// 4. A circle smaller than its centre's pick radius is picked on its rim (2d-c-05).
// 5. A line on the Y axis is picked, not the axis; a double-click after Offset takes the original
//    outline only, not the copy (2d-c-11).
// 6. A fillet of R equal to the short side's 2.5 is applied (2d-c-16).
// 7. A centre rectangle's corner, where its construction diagonals and a circle's centre also sit,
//    takes a corner fillet (2d-c-08).
// 8. Two lines picked near their shared corner round that corner and keep their long sides (2d-c-09).
// 9. Chamfer (V): equal distances, two distances (Tab), a distance and an angle (Tab, Tab), and
//    two lines picked one by one; the stored sketch has the four bevels and the right area (2d-c-13).
// 10. Esc in the Extrude region list closes the list, not the dialog (2d-c-17).
// Usage: node e2e/book-leftovers.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { calibrate, hideDims, hideGlyphs, pan, regionsOf, wheel } from "./lib/bookDraw.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};
const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);

const key = async (k) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
};
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 20 });
  await page.waitForTimeout(80);
  await key("Enter");
  await page.waitForTimeout(150);
};
const status = async () => (await sk.sketchStatus(page)).replace(/\n/g, " | ");
const sketching = () => sk.isSketching(page);
const focusIsInput = () => page.evaluate(() => document.activeElement?.tagName === "INPUT");

step("1. Mirror on the toolbar at 1440 px; Chamfer under Fillet and in the palette");
const bar = sk.toolbar(page);
result.mirrorOnRow = await sk.toolButton(page, "Mirror").isVisible();
assert(result.mirrorOnRow, "Mirror is on the sketch toolbar at 1440 px, not in More", result.mirrorOnRow);
await bar.getByRole("button", { name: "More mirror and pattern tools" }).click();
result.mirrorMenu = (await page.getByRole("menu").first().getByRole("menuitem").allInnerTexts()).map((t) => t.split("\n")[0]);
await key("Escape");
assert(["Mirror", "Linear pattern", "Circular pattern"].every((n) => result.mirrorMenu.includes(n)), "Mirror's split holds the patterns", result.mirrorMenu);
await bar.getByRole("button", { name: "More fillet tools" }).click();
result.filletMenu = (await page.getByRole("menu").first().getByRole("menuitem").allInnerTexts()).map((t) => t.split("\n")[0]);
await key("Escape");
assert(result.filletMenu.includes("Chamfer"), "Chamfer is under Fillet", result.filletMenu);
await page.keyboard.press("Control+k");
const palette = page.getByRole("combobox").first();
await palette.waitFor({ timeout: 5000 });
await palette.fill("Chamfer");
await page.waitForTimeout(300);
result.palette = await page.getByRole("option").allInnerTexts();
await key("Escape");
assert(result.palette.some((t) => /Chamfer/.test(t) && /corner|bevel|lines/i.test(t)), "the command palette offers the sketch Chamfer", result.palette.slice(0, 4));

// Frame x −50…150, y −10…60 and hide what covers small picks, as the survey did.
const ui = { click: (l) => l.click(), tap: (l) => l.click() };
await hideDims(ui, page);
await hideGlyphs(ui, page);
await wheel(page, 150);
const m0 = await calibrate(page);
const mid = m0(50, 25);
await pan(page, -mid[0], -mid[1]);
const m = await calibrate(page);
const c0 = await canvasCenter(page);
const pxPerMm = Math.abs(m(10, 0)[0] - m(0, 0)[0]) / 10;
result.pxPerMm = pxPerMm;
const at = (p, d = [0, 0]) => {
  const q = m(p[0], p[1]);
  return [c0.x + q[0] + d[0], c0.y + q[1] + d[1]];
};
const click = async (p, o = {}) => {
  await page.mouse.click(...at(p, [o.dx ?? 0, o.dy ?? 0]), o.dbl ? { clickCount: 2 } : {});
  await page.waitForTimeout(220);
};
const hover = async (p) => {
  await page.mouse.move(...at(p), { steps: 3 });
  await page.waitForTimeout(120);
};
/** Select, by its key: an Esc too many would climb to "Exit sketch?". */
const toSelect = async () => {
  await key("Escape");
  await key("s");
};
const chain = async (pts) => {
  await key("l");
  for (const p of pts) await typed(p);
  await toSelect();
};

step("2. Enter never finishes the sketch; Ctrl+Enter does");
await key("s");
await hover([50, 50]);
await key("Enter");
result.enterIdle = await sketching();
await page.keyboard.type("12", { delay: 20 });
await key("Enter");
result.enterAfterStray = await sketching();
for (let i = 0; i < 4; i++) await key("Escape");
await key("Enter");
await page.waitForTimeout(300);
result.enterAfterLadder = await sketching();
assert(result.enterIdle && result.enterAfterStray && result.enterAfterLadder, "Enter alone, after a stray value, and after the Esc ladder keeps the sketch open", result);
result.finishTip = await sk.toolButton(page, "Finish sketch").getAttribute("aria-keyshortcuts");
assert(/Control\+Enter|Meta\+Enter/.test(result.finishTip ?? ""), "Finish sketch names Ctrl+Enter", result.finishTip);

step("3. the Rounded rectangle's Corner radius hands the keyboard back on Enter");
await key("Alt+z");
const radius = page.getByLabel("Corner radius").first();
await radius.click();
await radius.fill("3");
await key("Enter");
result.radiusFocus = await focusIsInput();
assert(!result.radiusFocus, "after Enter in Corner radius the keyboard is back on the sketch", result.radiusFocus);
await toSelect();

step("4. a circle smaller than its centre's pick radius is picked on its rim");
// 8 px in radius whatever the zoom: inside the centre point's 10 px.
const r = Math.round((8 / pxPerMm) * 1000) / 1000;
await key("c");
await typed("-40, 50");
await typed(String(2 * r));
await toSelect();
await click([-40 + r, 50]);
await shot(page, "left-4-small-circle");
result.smallCircle = await status();
assert(/1 selected/.test(result.smallCircle) && /circle/i.test(result.smallCircle), "a click on the small circle's rim selects the circle", result.smallCircle);
await key("Escape");

step("5. a line on the Y axis is picked; a double-click after Offset takes the original only");
await chain(["0, 10", "0, 40"]);
await click([0, 25]);
result.yLine = await status();
assert(/1 selected/.test(result.yLine) && /line/i.test(result.yLine), "a click on the line along the Y axis selects the line, not the axis", result.yLine);
await key("Escape");
await chain(["10, 10", "30, 10", "30, 40"]);
await click([20, 10], { dbl: true });
result.chainBefore = await status();
await key("Shift+O");
await hover([24, 22]);
await page.keyboard.type("2", { delay: 20 });
await key("Enter");
await page.waitForTimeout(300);
await toSelect();
await shot(page, "left-5-offset");
await click([20, 10], { dbl: true });
result.chainAfter = await status();
assert(/2 selected/.test(result.chainBefore) && /2 selected/.test(result.chainAfter), "a double-click takes the 2-line outline, before and after Offset", { before: result.chainBefore, after: result.chainAfter });
await key("Escape");

const box = page.locator(".sk-fillet-box input").first();
const boxOpen = () => box.waitFor({ timeout: 4000 }).then(() => true, () => false);
const boxError = () => page.locator(".sk-fillet-box .sk-island-error").innerText().catch(() => "");

step("6. a fillet of R equal to the room left is applied");
await chain(["40, 0", "60, 0", "60, 2.5", "40, 2.5", "40, 0"]);
await key("Shift+F");
await click([60, 2.5]);
assert(await boxOpen(), "the corner opens the radius box");
await box.selectText().catch(() => {});
await page.keyboard.type("2.5", { delay: 20 });
await page.waitForTimeout(200);
result.roomError = await boxError();
assert(!result.roomError, "R2.5 on a 2.5 side is accepted", result.roomError);
await key("Enter");
await key("s");

step("7. a centre rectangle's corner with a circle's centre on it takes a fillet");
await key("Alt+r");
await click([80, 30]);
await page.keyboard.type("30", { delay: 20 });
await key("Tab");
await page.keyboard.type("20", { delay: 20 });
await key("Enter");
await toSelect();
await key("c");
await click([95, 40]);
await typed("6");
await toSelect();
await shot(page, "left-7-centre-rect");
await key("Shift+F");
await click([95, 40]);
result.centreCorner = await boxOpen();
result.centreCornerStatus = await status();
assert(result.centreCorner, "the corner under the diagonal and the circle's centre opens the radius box", result.centreCornerStatus);
await box.selectText().catch(() => {});
await page.keyboard.type("4", { delay: 20 });
await key("Enter");
await key("s");

step("8. two lines picked near their corner round that corner, keeping the long sides");
// Each pick 5 mm from the corner, between it and where an R10 touches: the stubs side (2d-c-09).
await chain(["-45, 0", "-5, 0", "-5, 30", "-45, 30", "-45, 0"]);
await key("Shift+F");
await click([-10, 0]);
result.firstPick = await status();
assert(/second curve/.test(result.firstPick) && /side you click/.test(result.firstPick), "after the first curve the status line says each curve keeps the side clicked", result.firstPick);
await click([-5, 5]);
assert(await boxOpen(), "two lines that share a corner open the radius box");
await box.selectText().catch(() => {});
await page.keyboard.type("10", { delay: 20 });
await key("Enter");
await key("s");

step("9. chamfer: equal, two distances, distance and angle, two lines");
await chain(["100, 0", "140, 0", "140, 30", "100, 30", "100, 0"]);
await key("v");
result.chamferHint = await status();
assert(/Chamfer: click a corner/.test(result.chamferHint), "V arms Chamfer and the status line says what to click", result.chamferHint);
await click([140, 0]);
assert(await boxOpen(), "a corner opens the chamfer box");
await box.selectText().catch(() => {});
await page.keyboard.type("5", { delay: 20 });
await key("Enter");
// The tool stays on: the next corner, 6 along the top edge and 3 down the side.
await click([140, 30], { dx: -3 });
assert(await boxOpen(), "Chamfer stays on for the next corner");
await box.selectText().catch(() => {});
await page.keyboard.type("6", { delay: 20 });
await key("Tab");
const second = page.getByLabel("Second distance").first();
assert(await second.isVisible(), "Tab opens the second distance", await status());
await second.fill("3");
await key("Enter");
// Distance and angle: 4 up the left edge at 30° to it.
await click([100, 30], { dy: 3 });
assert(await boxOpen(), "the third corner opens the box");
await box.selectText().catch(() => {});
await page.keyboard.type("4", { delay: 20 });
await key("Tab");
await key("Tab");
const angle = page.getByLabel("Chamfer angle").first();
assert(await angle.isVisible(), "Tab again switches to an angle", await status());
await angle.fill("30");
await page.waitForTimeout(150);
result.angleError = await boxError();
assert(!result.angleError, "4 × 30° fits", result.angleError);
await key("Enter");
// The last corner by its two lines; the box opens with the last sizes, back to equal 5.
await click([120, 0]);
await click([100, 15]);
assert(await boxOpen(), "two lines picked one after the other open the chamfer box at their corner");
await page.getByRole("radio", { name: "Equal" }).first().click();
await box.selectText().catch(() => {});
await page.keyboard.type("5", { delay: 20 });
await key("Enter");
await key("s");
await shot(page, "left-9-chamfers");
result.final = await status();
assert(!/conflict|over-defined/i.test(result.final), "the sketch is not over-defined", result.final);

step("Ctrl+Enter finishes; read the stored sketch back");
await key("Control+Enter");
await page.getByRole("button", { name: "Finish sketch" }).first().waitFor({ state: "hidden", timeout: 15000 });
const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const studio = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio");
const f = Object.values(studio.kind.features).find((x) => x.kind === "sketch");
const S = f.params.geometry.v;
const cons = new Set([...(f.params.construction?.v ?? []), ...(S.helpers ?? []).map((h) => h.id)]);
const P = Object.fromEntries(S.points.map((q) => [q.id, [q.x, q.y]]));
const own = S.entities.filter((e) => !e.id.startsWith("ref") && !cons.has(e.id));
const inX = (e, x0, x1, y0 = -5, y1 = 45) => (e.type === "line" ? [e.p1, e.p2] : [e.center]).every((id) => P[id][0] >= x0 && P[id][0] <= x1 && P[id][1] >= y0 && P[id][1] <= y1);
const len = (e) => Math.hypot(P[e.p2][0] - P[e.p1][0], P[e.p2][1] - P[e.p1][1]);
// 6: an arc of R2.5 in the 20 × 2.5 strip
const strip = own.filter((e) => inX(e, 39, 61, -1, 4));
result.strip = strip.map((e) => e.type);
assert(strip.some((e) => e.type === "arc" && Math.abs(Math.hypot(P[e.start][0] - P[e.center][0], P[e.start][1] - P[e.center][1]) - 2.5) < 1e-6), "the R2.5 fillet is stored", result.strip);
// 7: an arc at the centre rectangle's corner
assert(own.some((e) => e.type === "arc" && inX(e, 85, 96, 30, 41)), "the centre rectangle's corner is rounded", own.filter((e) => inX(e, 60, 100, 15, 45)).map((e) => e.type));
// 8: the bottom edge of the left box keeps its long side: from −45 to −15
const bottom = own.find((e) => e.type === "line" && inX(e, -46, -4, -1, 1));
result.bottom = bottom && [P[bottom.p1], P[bottom.p2]];
assert(bottom && Math.abs(len(bottom) - 30) < 1e-6, "the two-line fillet keeps the bottom edge's long side (30 of 40)", result.bottom);
// 9: four bevels and the area 1200 − 12.5 − 9 − ½·4·4·tan30° − 12.5
const bevels = own.filter((e) => e.type === "line" && inX(e, 99, 141, -1, 31) && Math.abs(P[e.p1][0] - P[e.p2][0]) > 1e-6 && Math.abs(P[e.p1][1] - P[e.p2][1]) > 1e-6);
result.bevels = bevels.map((e) => [P[e.p1], P[e.p2]]);
assert(bevels.length === 4, "four chamfer lines", result.bevels);
const areas = await regionsOf({ sketch: S, construction: [...cons] });
const want = 1200 - 12.5 - 9 - 0.5 * 4 * 4 * Math.tan(Math.PI / 6) - 12.5;
result.areas = areas.map((a) => Math.round(a * 1e4) / 1e4);
assert(areas.some((a) => Math.abs(a - want) < 1e-3), `the chamfered plate's region is ${want.toFixed(4)} mm²`, result.areas);

step("10. Esc in the Extrude region list closes the list, not the dialog");
await ps.startFeature(page, "Extrude");
const dlg = page.locator(".feature-dialog").first();
await page.locator(".ui-ref-more").first().click();
const list = page.locator(".ui-ref-list").first();
await list.waitFor({ timeout: 5000 });
// Tick a row, as the survey did: the list stays open for the next one.
await list.getByRole("menuitemcheckbox").last().click();
await page.waitForTimeout(300);
result.listStaysOpen = await list.isVisible();
await key("Escape");
await page.waitForTimeout(300);
result.listOpen = await list.isVisible().catch(() => false);
result.dialogOpen = await dlg.isVisible();
assert(!result.listOpen && result.dialogOpen, "Esc closed the list and left the Extrude dialog open", { list: result.listOpen, dialog: result.dialogOpen });
await key("Escape");
await page.waitForTimeout(300);
result.dialogAfterSecondEsc = await dlg.isVisible().catch(() => false);
assert(!result.dialogAfterSecondEsc, "a second Esc closes the dialog", result.dialogAfterSecondEsc);

await shot(page, "left-final");
await finish(browser, result);
