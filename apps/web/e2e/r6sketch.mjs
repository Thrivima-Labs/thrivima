// @e2e-modes: local server
// E2E for the R6 sketch leftovers (R5-C1's, arm report F7, F9, F14, F16):
//   7   Finish sketch and the feature dialog's Done leave focus on the canvas,
//       not on <body>;
//   1   with a feature dialog open, hovering a sketch region (local and
//       server) or a model edge (server) shows the same status-bar readout as
//       with no dialog: its name and size (area; length and direction);
//   6   Fit frames a finished sketch drawn far from the origin (local mode
//       has no solids, only sketches);
//   2   origin-plane labels never draw over a part: in server mode a box
//       around the origin hides every label while the planes show for a pick;
//   3   trim, extend and offset on an ellipse and a spline (see its step).
// Usage: node e2e/r6sketch.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter, fit, setView } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const move = async (dx, dy) => {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + dx, c.y + dy, { steps: 4 });
  await page.waitForTimeout(200);
};
/** What has focus: the 3D canvas, <body>, or something else. */
const focusOn = () =>
  page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return "body";
    if (a.matches(".studio-view canvas")) return "canvas";
    return `${a.tagName.toLowerCase()}.${String(a.className).split(" ")[0]}`;
  });
const waitFocus = async (want) => {
  await waitUntil(async () => (await focusOn()) === want, { timeout: 3000, message: `focus on the ${want}` }).catch(() => {});
  return focusOn();
};
/** Closes a field's list if it is still open (a checkbox item leaves it open), without cancelling the dialog. */
async function closeMenu() {
  await page.waitForTimeout(200);
  if (await page.locator('[role="menu"]').first().isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await page.waitForTimeout(150);
}
/** Walks the pointer over a grid around `around` until the status bar's subject matches `re`. */
async function hoverUntil(re, around = [0, 0], radius = 200, stepPx = 25) {
  for (let r = 0; r <= radius; r += stepPx) {
    for (const [dx, dy] of r ? [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]] : [[0, 0]]) {
      await move(around[0] + dx, around[1] + dy);
      const s = await ps.statusSubject(page);
      if (re.test(s)) return s;
    }
  }
  return ps.statusSubject(page);
}

step("new document; a centre rectangle 120 × 100 on Top, round the origin");
const { mode } = await shell.start(page, url);
await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await page.keyboard.press("Alt+r");
await sk.click(page, [0, 0]);
await move(140, -90);
await page.keyboard.type("120");
await page.keyboard.press("Tab");
await page.keyboard.type("100");
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
await sk.tool(page, "select");

step("7: Finish sketch leaves focus on the canvas");
await sk.finish(page);
result.focusAfterFinish = await waitFocus("canvas");
assert(result.focusAfterFinish === "canvas", "after Finish sketch, focus is on the canvas, not <body>", result.focusAfterFinish);

step("1: in Extrude, hovering the region reads out its area");
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
result.regionHover = await hoverUntil(/Area/, [0, 0], 120, 20);
assert(/region/i.test(result.regionHover) && /Area\s*12000(\.00)? mm²/.test(result.regionHover), "the status bar names the hovered region and its area (120 × 100 = 12000 mm²) with the dialog open", result.regionHover);
await shot(page, "r6-01-dialog-hover-region");

step("7: closing the dialog leaves focus on the canvas");
await page.keyboard.press("ArrowDown");
// The only region starts preselected; a click on its ticked row would untick it, so tick it only if it isn't.
const regionRow = page.getByRole("menuitemcheckbox", { name: /Sketch 1 · region/ }).first();
if ((await regionRow.getAttribute("aria-checked")) !== "true") await regionRow.click();
await closeMenu();
await page.waitForTimeout(200);
if (mode === "server") {
  await ps.setParam(page, "depth", "100 mm").catch(() => {});
  await ps.dialogDone(page);
} else {
  // Without a kernel Done is off (it says why); Cancel closes the dialog.
  await ps.dialogCancel(page);
}
if (mode === "server") {
  result.focusAfterDone = await waitFocus("canvas");
  assert(result.focusAfterDone === "canvas", "after the dialog's Done, focus is on the canvas", result.focusAfterDone);
} else {
  // Cancel follows the dialog rule: back to the button that opened it (the canvas when that is gone), never <body>.
  result.focusAfterCancel = await focusOn();
  assert(result.focusAfterCancel !== "body", "after the dialog's Cancel, focus is back on its opener, not <body>", result.focusAfterCancel);
}

if (mode === "server") {
  await ps.bodies(page, { atLeast: 1 });
  step("1: in Fillet, hovering an edge reads out its length and direction");
  await setView(page, "iso");
  await fit(page);
  await ps.startFeature(page, "Fillet");
  await page.waitForTimeout(300);
  result.edgeHover = await hoverUntil(/^Edge[\s\S]*Length/, [0, 0], 260, 6);
  assert(/^Edge/.test(result.edgeHover) && /Length/.test(result.edgeHover) && /Direction/.test(result.edgeHover), "with Fillet open, a hovered edge shows its name, length and direction", result.edgeHover);
  await shot(page, "r6-02-dialog-hover-edge");
  await ps.dialogCancel(page);
  result.focusAfterFilletCancel = await focusOn();
  assert(result.focusAfterFilletCancel !== "body", "after Cancel, focus is on the opener, not <body>", result.focusAfterFilletCancel);

  step("2: plane labels hide inside and behind a part around the origin");
  // The box (x ±60, y ±50, z 0…100) holds the Front and Right planes' labels and stands on Top's.
  await setView(page, "iso");
  await fit(page);
  // Sketch with nothing selected: the planes show for the pick.
  await page.mouse.click(5, 5).catch(() => {});
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Sketch", exact: true }).first().click();
  await page.locator(".vp-plane-label").first().waitFor({ state: "attached", timeout: 5000 });
  await page.waitForTimeout(500);
  result.labels = await page.locator(".vp-plane-label, .vp-origin-dot").evaluateAll((els) =>
    els.filter((e) => e.style.display !== "none").map((e) => ({ text: e.textContent, visibility: getComputedStyle(e).visibility })),
  );
  await shot(page, "r6-03-plane-labels-inside-part");
  assert(result.labels.length >= 3 && result.labels.every((l) => l.visibility === "hidden"), "every plane label (and the origin dot) inside or behind the part is hidden", result.labels);
  await page.keyboard.press("Escape");
}

if (mode === "local") {
  step("6: Fit frames a finished sketch far from the origin");
  await ps.sketchOnPlane(page, "Front");
  await sk.waitSketch(page);
  await sk.circle(page, [260, -120], [320, -120]);
  await sk.tool(page, "select");
  await sk.finish(page);
  await page.waitForTimeout(400);
  // Only the circle shows, so Fit centres it.
  await ps.toggleSketch(page, "Sketch 1");
  // Sketch regions answer the pointer in a profile field: Extrude lets us find the circle on screen.
  await ps.startFeature(page, "Extrude");
  await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
  // Zoom in on the origin, so the circle leaves the screen.
  const c = await canvasCenter(page);
  await page.mouse.move(c.x, c.y);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -300);
  await page.waitForTimeout(600);
  result.beforeFit = await hoverUntil(/Sketch 2/, [260, -120], 60, 30);
  assert(!/Sketch 2/.test(result.beforeFit), "zoomed in on the origin, the circle is off screen", result.beforeFit);
  await fit(page);
  await page.waitForTimeout(300);
  result.afterFit = await hoverUntil(/Sketch 2 · region/, [150, 0], 150, 15);
  assert(/Sketch 2 · region/.test(result.afterFit) && /Area/.test(result.afterFit), "after Fit, the far circle of Sketch 2 is on screen, in the middle of the view right of the dialog (its region answers the pointer)", result.afterFit);
  await shot(page, "r6-04-fit-local");
  await ps.dialogCancel(page);
}

step("3: trim an ellipse, extend a spline, offset the elliptical arc (Fusion's trim, extend and offset on free curves)");
await page.goto(`${url}#/`);
const doc3 = await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
const key = async (k) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
};
const healthy = async (what) => {
  const st = await sk.sketchStatus(page);
  assert(!/conflict|redundant/i.test(st), `${what}: the sketch solves cleanly`, st);
};
// An ellipse round the origin and a wall line through its right side.
await key("Alt+c");
await sk.click(page, [0, 0], [150, 0], [0, -75]);
await key("Escape");
await sk.tool(page, "line");
await sk.click(page, [90, -150], [90, 150]);
await key("Escape");
await key("Escape");
// An open spline left of it, and a wall past its last point.
await key("y");
await sk.click(page, [-350, 100], [-300, 60], [-250, 100]);
await key("Enter");
await key("Escape");
await sk.tool(page, "line");
await sk.click(page, [-170, -50], [-170, 250]);
await key("Escape");
await key("Escape");
await healthy("ellipse, spline and walls");

await key("t");
await move(141, -26);
await shot(page, "r6-05-trim-ellipse-preview");
await sk.click(page, [141, -26]);
await healthy("after trimming the ellipse");
await key("x");
await move(-252, 100);
await shot(page, "r6-06-extend-spline-preview");
await sk.click(page, [-252, 100]);
await healthy("after extending the spline");
await key("Shift+O");
// On the arc at 120°, clear of its major axis: at the vertex (-150, 0) the axis line ranks above the curve (R6-F picks).
await sk.click(page, [-75, 64.952]);
await move(-90, 80);
await shot(page, "r6-07-offset-arc-preview");
await sk.click(page, [-90, 80]);
await healthy("after offsetting the elliptical arc");
await key("Escape");
await sk.tool(page, "select");
await shot(page, "r6-08-free-curves-after");
await sk.finish(page);
await page.waitForTimeout(800);
const after3 = await storedOrLive();
const ents = after3?.entities ?? [];
result.freeCurves = ents.map((e) => `${e.type}${e.type === "spline" ? `(${e.points.length}${e.points[0] === e.points.at(-1) ? ", closed" : ""})` : ""}`);
assert(!ents.some((e) => e.type === "ellipse") && ents.some((e) => e.type === "elliptical_arc"), "the trimmed ellipse is stored as the elliptical arc that is left", result.freeCurves);
assert(ents.some((e) => e.type === "spline" && e.points.length === 4), "the spline drawn through 3 points was extended: its new end on the wall is a 4th", result.freeCurves);
assert(ents.filter((e) => e.type === "spline").length >= 2, "the offset of the elliptical arc is a spline beside it", result.freeCurves);

/** The sketch of the third document as stored. */
async function storedOrLive() {
  const doc = mode === "server"
    ? (await api(page, "GET", `/documents/${doc3}/branches/main`)).doc
    : await page.evaluate((id) => JSON.parse(localStorage.getItem(`graphicad.local.${id}`) ?? "null")?.doc ?? null, doc3);
  for (const tab of Object.values(doc?.tabs ?? {})) for (const f of Object.values(tab.kind?.features ?? {})) if (f.kind === "sketch") return f.params.geometry?.v ?? null;
  return null;
}

await finish(browser, { mode, result });
