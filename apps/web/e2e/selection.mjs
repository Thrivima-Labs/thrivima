// E2E (sketch and selection UX pass): picking sketches after the solid is made.
//   Server mode. A 40 × 20 block extruded from a sketch with a dividing line, and a loose Ø16 circle beside it.
//   - Select other: a repeated click on the same spot steps through what is under the pointer, and the label
//     beside the pointer names each candidate ("2 of N"); the right-click menu lists them too.
//   - Pick-through: from above, Alt-click on the dividing line (under the solid, hidden) selects it, and the
//     sketch draws ghosted while Alt is held.
//   - Show sketches in the view header shows the used sketch; double-click the circle opens its sketch; Enter
//     on a selected sketch does too.
//   - In the sketcher, the constraint palette follows the selection: a line offers Horizontal, Vertical and
//     Length; a circle Radius and Diameter.
//   Screenshots of each state.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/selection.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("selection: skipped (needs a server for solids)");
  await finish(browser, result);
}

step("1 setup through MCP: a block over its sketch, and a loose circle");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Selection UX" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs.find((t) => t.type === "part_studio")?.id ?? (await mcp.call("create_tab", on({ type: "part_studio", name: "Component 1" }))).tab.id;
const sk1 = await mcp.call("create_sketch", on({
  tab, plane: "plane:top", name: "Block sketch",
  entities: [
    { type: "rectangle", id: "r", corner: [-20, -10], width: 40, height: 20, fixed: true },
    { type: "line", id: "div", from: [5, -10], to: [5, 10] },
  ],
}));
await mcp.call("add_extrude", on({ tab, profiles: sk1.regions.map((r) => r.ref), depth: 10, name: "Block" }));
// The loose circle as a raw sketch op, with no dimension, so the palette has Radius and Diameter to offer.
const loose = { points: [{ id: "c0", x: 45, y: 0 }], entities: [{ type: "circle", id: "c1", center: "c0", r: 8 }], constraints: [] };
await page.goto(url);
await api(page, "POST", `/documents/${doc}/branches/main/ops`, { op: { op: "add_feature", tab, feature: { id: "loosesk", name: "Loose circle", order: "zz", kind: "sketch", params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: loose } }, suppressed: false } } });
result.regions = sk1.regions.length;

await shell.openDocument(page, url, doc);
await ps.bodies(page, { atLeast: 1 });
await ps.waitIdle(page);

const canvasBox = async () => page.locator(".studio-view canvas").first().boundingBox();
/** Client px of world point p through the active view's own projection. */
const screenOf = async (p) => {
  const box = await canvasBox();
  const s = await page.evaluate(async (w) => (await import("/src/viewport/active.ts")).getActiveViewport().overlay().project(w), p);
  return { x: box.x + s.x, y: box.y + s.y };
};
const label = async () => {
  const l = page.locator(".ps-pick-label");
  if (!(await l.isVisible().catch(() => false))) return null;
  return { title: await l.locator(".ps-pick-label-title").innerText(), detail: await l.locator(".ps-pick-label-detail").innerText() };
};
/** Click and wait past the double-click window, so the next click on the spot is a repeat, not a double-click. */
const click = async (at) => {
  await page.mouse.click(at.x, at.y);
  await page.waitForTimeout(450);
};

step("2 top view: the used sketch is hidden; Select other steps through what is under the pointer");
await page.keyboard.press("Shift+Digit5");
await page.waitForTimeout(900);
const onDivider = await screenOf([5, 4, 0]);
// Just inside the top face's back edge: the face, its edge and the edge under it all lie within reach.
const nearEdge = await screenOf([-8, 9.6, 10]);
await page.mouse.move(nearEdge.x, nearEdge.y);
await page.waitForTimeout(700);
result.hoverLabel = await label();
assert(result.hoverLabel && /of \d+ here/.test(result.hoverLabel.detail), "resting on the block, a label names what a click takes and how many things are there", result.hoverLabel);
await shot(page, "sel-01-hover-label");
await click(nearEdge);
const first = await label();
await click(nearEdge);
const second = await label();
await click(nearEdge);
const third = await label();
result.cycle = [first, second, third];
assert(first && second && third, "each click on the same spot shows the cycle label at once", result.cycle);
assert(/^1 of \d+/.test(first.detail) && /^2 of \d+/.test(second.detail) && /^3 of \d+/.test(third.detail), "repeated clicks step 1 → 2 → 3", result.cycle);
assert(new Set([first.title, second.title, third.title]).size === 3, "each step names a different thing (edges by length and faces)", result.cycle);
await shot(page, "sel-02-cycle-step");
// No sketch line reachable without Alt: the used sketch is hidden under the solid.
assert(!result.cycle.some((c) => /Block sketch – Line/.test(c.title)), "without Alt the hidden sketch is not in the cycle", result.cycle);

step("3 right-click lists the candidates as Select other");
await page.mouse.click(nearEdge.x, nearEdge.y, { button: "right" });
const other = page.getByRole("menuitem", { name: "Select other" });
await other.waitFor({ timeout: 5000 });
await other.hover();
await page.waitForTimeout(300);
result.selectOther = await page.getByRole("menuitemradio").allInnerTexts();
assert(result.selectOther.length >= 2, "the submenu lists everything under the pointer", result.selectOther);
await shot(page, "sel-03-select-other-menu");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.mouse.move(5, 5);

step("4 Alt-click picks through the solid to the dividing line, drawn ghosted while Alt is held");
await page.mouse.move(onDivider.x, onDivider.y);
await page.keyboard.down("Alt");
await page.mouse.move(onDivider.x + 1, onDivider.y);
await page.waitForTimeout(400);
await page.mouse.click(onDivider.x, onDivider.y);
await page.waitForTimeout(300);
result.ghosted = await page.evaluate(async () => {
  const { getActiveViewport } = await import("/src/viewport/active.ts");
  const { sketchLayerOf } = await import("/src/viewport/sketch/SketchLayer.ts");
  return getActiveViewport().overlay().scene.children.map((o) => sketchLayerOf(o)).filter(Boolean).map((l) => ({ id: l.featureId, ghost: l.ghost }));
});
await shot(page, "sel-04-alt-pick-through");
await page.keyboard.up("Alt");
result.throughPick = await label();
assert(result.ghosted.length >= 2 && result.ghosted.every((l) => l.ghost), "with Alt held, every sketch shows ghosted, the used one included", result.ghosted);
assert(result.throughPick && /^Block sketch – Line/.test(result.throughPick.title), "Alt-click selects the sketch line under the solid", result.throughPick);
// The selection keeps the sketch ghosted after Alt is released.
await page.waitForTimeout(300);
result.ghostAfter = await page.evaluate(async () => {
  const { getActiveViewport } = await import("/src/viewport/active.ts");
  const { sketchLayerOf } = await import("/src/viewport/sketch/SketchLayer.ts");
  return getActiveViewport().overlay().scene.children.map((o) => sketchLayerOf(o)).filter(Boolean).map((l) => ({ id: l.featureId, ghost: l.ghost }));
});
assert(result.ghostAfter.some((l) => l.ghost), "the selected sketch stays shown, ghosted", result.ghostAfter);
await shot(page, "sel-05-selected-sketch-ghosted");
await page.keyboard.press("Escape");

step("5 Show sketches in the view header shows the used sketch");
const toggle = page.getByRole("button", { name: "Show sketches" });
assert((await toggle.getAttribute("aria-pressed")) === "false", "Show sketches starts off (used sketches hide)");
await toggle.click();
await page.waitForTimeout(500);
assert((await toggle.getAttribute("aria-pressed")) === "true", "Show sketches turns on");
result.layersShown = await page.evaluate(async () => {
  const { getActiveViewport } = await import("/src/viewport/active.ts");
  const { sketchLayerOf } = await import("/src/viewport/sketch/SketchLayer.ts");
  return getActiveViewport().overlay().scene.children.map((o) => sketchLayerOf(o)).filter(Boolean).length;
});
assert(result.layersShown >= 2, "both sketches show", result.layersShown);
await page.keyboard.press("Shift+Digit7");
await page.waitForTimeout(900);
await shot(page, "sel-06-show-sketches");

step("6 double-click the loose circle opens its sketch");
await page.keyboard.press("Shift+Digit5");
await page.waitForTimeout(900);
const onCircle = await screenOf([53, 0, 0]);
await page.mouse.dblclick(onCircle.x + 4, onCircle.y);
const finishBtn = page.getByRole("button", { name: /^Finish/ }).first();
await finishBtn.waitFor({ timeout: 10000 });
result.dblclickOpened = true;
await shot(page, "sel-07-dblclick-opens-sketch");

step("7 in the sketcher, the constraint palette follows the selection");
const bar = page.locator(".sk-constraint-bar");
const barLabels = async () => bar.locator("button").evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
// The top of the circle: its right-most point lies on the X axis, and in the sketcher a line beats a curve.
await page.waitForTimeout(800);
const circleAt = await screenOf([45, 8, 0]);
await page.mouse.click(circleAt.x, circleAt.y);
await bar.waitFor({ timeout: 5000 });
result.circleBar = await barLabels();
assert(result.circleBar.includes("Radius") && result.circleBar.includes("Diameter"), "a circle offers Radius and Diameter", result.circleBar);
await shot(page, "sel-08-palette-circle");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
// Leave without changes, then open the block's sketch with Enter.
// Escape twice clears the selection, then leaves the unchanged sketch; finish it if it is still open.
const exitBtn = page.getByRole("button", { name: "Exit sketch" });
if (await exitBtn.isVisible().catch(() => false)) await exitBtn.click();
else if (await finishBtn.isVisible().catch(() => false)) await finishBtn.click();
await finishBtn.waitFor({ state: "hidden", timeout: 10000 });
await page.waitForTimeout(800);

step("8 Enter on a selected sketch opens it; a line offers Horizontal, Vertical and Length");
await page.locator(".tree .feat").filter({ hasText: "Block sketch" }).first().click();
await page.locator(".studio-view canvas").first().focus().catch(() => {});
await page.mouse.move(onCircle.x + 200, onCircle.y + 200);
await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
await page.keyboard.press("Enter");
await finishBtn.waitFor({ timeout: 10000 });
result.enterOpened = true;
await page.waitForTimeout(800);
const lineAt = await screenOf([5, 4, 0]);
await page.mouse.click(lineAt.x, lineAt.y);
await bar.waitFor({ timeout: 5000 });
result.lineBar = await barLabels();
assert(["Horizontal", "Vertical", "Length"].every((x) => result.lineBar.includes(x)) || ["Vertical", "Length"].every((x) => result.lineBar.includes(x)), "a line offers Horizontal or Vertical, and Length", result.lineBar);
await shot(page, "sel-09-palette-line");
result.status = await page.locator(".sketch-status").first().innerText().catch(() => "");
assert(/defined|degree/i.test(result.status), "the solver status shows how defined the sketch is", result.status);
await shot(page, "sel-10-solver-status");

console.log(`screenshots in ${out}`);
await finish(browser, result);
