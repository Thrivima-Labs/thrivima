// E2E (server mode): the view cube under sketch tools, and Measure inside a sketch.
//   Setup: an 80 × 40 mm block with a 10 mm hole at (40, 20), extruded from Top.
//   1. View cube while drawing: with Line armed and a line under way, clicks on the
//      cube turn the view (top-front edge, Front, back to Top) and a drag on it orbits;
//      nothing joins the sketch, Line stays armed, and the next click continues the
//      chain. The same with Rectangle and Circle between their two clicks, and with
//      Select (no box, no deselection).
//   2. Measure in the sketch (M): pointing at a model edge reads its length; two edges
//      give the distance and the Measure card; the hole's edge reads its diameter and
//      the top face its area. The sketch is unchanged throughout, M returns to Line
//      where it left off, and the measurement stays on screen while drawing.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/sketch-viewcube-measure.mjs [url] [outDir]   (E2E_ONLY=cube: part 1 only)
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(45000);

if (!(await shell.serverMode(url))) {
  console.log("sketch-viewcube-measure: skipped (needs a server for solids)");
  await finish(browser, result);
}

const probe = (name, ...a) => page.evaluate(async ([n, xs]) => (await import("/src/viewport/dev/probe.ts"))[n](...xs), [name, a]);
const canvasBox = async () => page.locator(".studio-view canvas").first().boundingBox();
/** Page point of a world point (mm). */
const screen = async (w) => {
  const [s] = await probe("project", [w]);
  const b = await canvasBox();
  return { x: b.x + s.x, y: b.y + s.y, visible: s.visible };
};
const cam = async () => (await probe("camera")).state;
const angleDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
/** The camera looks along theta/phi (C1 state [tx, ty, tz, r, theta, phi]); at the poles theta is free. */
const looksAlong = (st, [theta, phi], tol = 0.03) => Math.abs(st[5] - phi) < tol && (phi < tol || phi > Math.PI - tol || angleDiff(st[4], theta) < tol);
const settle = () => page.waitForTimeout(700);
const dof = async () => {
  const t = await sk.sketchStatus(page);
  const m = /(\d+) degrees? of freedom/.exec(t);
  return m ? Number(m[1]) : /Fully defined/.test(t) ? 0 : NaN;
};
const pressed = async (label) => (await sk.toolButton(page, label).getAttribute("aria-pressed")) === "true";
const measuring = async () => /Measure:/.test(await sk.sketchStatus(page));

/**
 * A page point over the view cube region `axes` ([0,-1,0] the front face, [0,-1,1] the
 * top-front edge), found by moving the pointer over the cube and reading which region
 * the view says it is over; null when that region faces away.
 */
async function cubePoint(axes) {
  const slot = await page.locator(".vp-cube-slot").first().boundingBox();
  const cx = slot.x + slot.width / 2,
    cy = slot.y + slot.height / 2;
  const pts = [];
  for (let y = slot.y + 4; y < slot.y + slot.height - 4; y += 5) for (let x = slot.x + 4; x < slot.x + slot.width - 4; x += 5) pts.push({ x, y });
  pts.sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy));
  const want = JSON.stringify(axes);
  for (const p of pts) {
    await page.mouse.move(p.x, p.y);
    if (JSON.stringify((await probe("viewState")).cubeHover) === want) return p;
  }
  return null;
}
async function clickCube(axes, name) {
  const p = await cubePoint(axes);
  assert(!!p, `the cube shows ${name}`, axes);
  if (!p) return;
  await page.mouse.click(p.x, p.y);
  await settle();
}
/** From the sketch's Top view to Front and back, through the cube only. */
async function cubeRoundTrip(label) {
  await clickCube([0, -1, 1], "its top-front edge");
  assert(looksAlong(await cam(), [-Math.PI / 2, Math.PI / 4]), `${label}: the top-front edge turns the view to look along it`, (await cam()).slice(4));
  await clickCube([0, -1, 0], "its front face");
  assert(looksAlong(await cam(), [-Math.PI / 2, Math.PI / 2]), `${label}: the front face turns the view to Front`, (await cam()).slice(4));
  await clickCube([0, -1, 1], "its top-front edge again");
  await clickCube([0, 0, 1], "its top face");
  assert(looksAlong(await cam(), [0, 0]), `${label}: the top face turns the view back to Top`, (await cam()).slice(4));
}
/** A sketch click without snapping (Shift), so each new point adds exactly 2 degrees of freedom. */
async function freeClick(dx, dy) {
  const b = await canvasBox();
  await page.keyboard.down("Shift");
  await page.mouse.click(b.x + b.width / 2 + dx, b.y + b.height / 2 + dy);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(250);
}
async function typeValues(...vals) {
  for (const [i, v] of vals.entries()) {
    if (i) await page.keyboard.press("Tab");
    await page.keyboard.type(String(v));
  }
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
}

// ---------------------------------------------------------------- setup
step("setup: an 80 × 40 mm block with a 10 mm hole");
await shell.register(page, url, { name: "Sketch Cube" });
await shell.newDocument(page);
await shell.waitLive(page, { timeout: 90000 });
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.tool(page, "rectangle");
const o = await screen([0, 0, 0]);
await page.mouse.click(o.x, o.y);
const towards = await screen([60, 30, 0]);
await page.mouse.move(towards.x, towards.y);
await typeValues(80, 40);
await sk.tool(page, "circle");
await page.mouse.move(towards.x, towards.y);
await typeValues(10, 40, 20);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
await settle();
const plate = await screen([10, 8, 0]);
await page.mouse.click(plate.x, plate.y);
await page.waitForTimeout(500);
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });
await ps.waitIdle(page);
const bounds = await probe("modelBounds");
result.bounds = bounds;
assert(!!bounds && Math.abs(bounds.max[0] - bounds.min[0] - 80) < 0.01 && Math.abs(bounds.max[1] - bounds.min[1] - 40) < 0.01, "the block is 80 × 40 mm", bounds);
const H = bounds.max[2];
await shot(page, "vm0-block");

// ---------------------------------------------------------------- 1. the view cube while drawing
step("1a. Line armed, a line under way: the cube turns the view and the chain waits");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
assert(looksAlong(await cam(), [0, 0]), "the sketch opens looking at Top", (await cam()).slice(4));
await sk.tool(page, "line");
await freeClick(-260, -170);
await freeClick(-160, -110);
const dofLine = await dof();
result.dofLine = dofLine;
assert(dofLine === 4, "one free line: 4 degrees of freedom", dofLine);
await cubeRoundTrip("Line");
assert((await dof()) === dofLine, "clicking the cube added nothing to the sketch", await dof());
assert(await pressed("Line"), "Line is still the tool");
await shot(page, "vm1-line-after-cube");

step("1b. a drag on the cube orbits; the sketch is untouched");
const before = await cam();
const face = await cubePoint([0, 0, 1]);
await page.mouse.move(face.x, face.y);
await page.mouse.down();
await page.mouse.move(face.x + 30, face.y + 18, { steps: 6 });
await page.mouse.up();
await settle();
const orbited = await cam();
assert(Math.abs(orbited[5] - before[5]) > 0.1 || angleDiff(orbited[4], before[4]) > 0.1, "dragging on the cube orbits the view", { before: before.slice(4), after: orbited.slice(4) });
assert((await dof()) === dofLine, "the drag added nothing to the sketch", await dof());
await clickCube([0, 0, 1], "its top face");
assert(looksAlong(await cam(), [0, 0]), "back to Top through the cube", (await cam()).slice(4));

step("1c. the next click continues the chain from where it was");
await freeClick(-90, -170);
const dofChain = await dof();
assert(dofChain === dofLine + 2, "the chain went on: one new point, 2 more degrees of freedom", { before: dofLine, after: dofChain });
await page.keyboard.press("Escape");

step("1d. Rectangle between its clicks");
await sk.tool(page, "rectangle");
await freeClick(80, -170);
await cubeRoundTrip("Rectangle");
assert(/opposite corner/.test(await sk.sketchStatus(page)), "Rectangle still waits for its opposite corner", await sk.sketchStatus(page));
assert((await dof()) === dofChain, "the cube added nothing to the sketch", await dof());
await freeClick(200, -100);
const dofRect = await dof();
assert(dofRect === dofChain + 4, "the rectangle finished from its first corner: 4 more degrees of freedom", { before: dofChain, after: dofRect });

step("1e. Circle between its clicks");
await sk.tool(page, "circle");
await freeClick(230, 150);
await cubeRoundTrip("Circle");
assert(/point on the circle/.test(await sk.sketchStatus(page)), "Circle still waits for a point on the circle", await sk.sketchStatus(page));
await freeClick(270, 150);
const dofCircle = await dof();
assert(dofCircle === dofRect + 3, "the circle finished from its centre: 3 more degrees of freedom", { before: dofRect, after: dofCircle });
await shot(page, "vm2-shapes-after-cube");

step("1f. Select: the cube neither box-selects nor clears the selection");
await sk.tool(page, "select");
await clickCube([0, -1, 1], "its top-front edge (Select)");
assert(!(await page.locator(".sk-box").count()), "no selection box from a press on the cube");
assert((await dof()) === dofCircle, "the sketch is unchanged", await dof());
await clickCube([0, 0, 1], "its top face (Select)");

// ---------------------------------------------------------------- 2. Measure in the sketch
// E2E_ONLY=cube stops here (the view cube part alone, e.g. against a build without Measure).
if (process.env.E2E_ONLY === "cube") await finish(browser, result);
step("2a. Measure waits for a line under way; pointing at a model edge reads it");
// Measure from the toolbar (in Inspect, or under More when the row is narrow); M turns it off later.
await sk.tool(page, "line");
await freeClick(-300, 190);
const dofWaiting = await dof();
const tb = sk.toolbar(page);
const direct = tb.getByRole("button", { name: "Measure", exact: true });
if (await direct.count()) await direct.click();
else {
  await tb.getByRole("button", { name: "More", exact: true }).click();
  await page
    .getByRole("menuitemcheckbox", { name: /^Measure/ })
    .or(page.getByRole("menuitem", { name: /^Measure/ }))
    .first()
    .click();
}
await page.waitForTimeout(300);
assert(await measuring(), "the toolbar's Measure turns Measure on", await sk.sketchStatus(page));
assert(await pressed("Line"), "Line stays the armed tool while measuring");
const status = await sk.sketchStatus(page);
assert(/Measure:/.test(status) && /returns to Line, where you left off/.test(status), "the status says how to measure and how to get back", status);
const front = await screen([40, bounds.min[1], H]);
const hitFront = await probe("pickAt", front.x - (await canvasBox()).x, front.y - (await canvasBox()).y);
assert(/^edge:/.test(hitFront?.ref ?? ""), "the block's front top edge is under the pointer", hitFront);
await page.mouse.move(front.x, front.y, { steps: 4 });
const chip = page.locator(".ps-measure");
await waitUntil(async () => /Length\s+80(\.0+)?\s*mm/.test((await chip.textContent().catch(() => "")) ?? ""), { timeout: 5000, message: "the length chip" }).catch(() => undefined);
const hoverText = await chip.textContent().catch(() => null);
result.hover = hoverText;
assert(/Length\s+80(\.0+)?\s*mm/.test(hoverText ?? ""), "pointing at the 80 mm edge reads its length", hoverText);
await shot(page, "vm3-measure-hover");

step("2b. two edges: the distance, previewed then kept, with the Measure card");
await page.mouse.click(front.x, front.y);
await page.waitForTimeout(300);
const back = await screen([40, bounds.max[1], H]);
await page.mouse.move(back.x, back.y, { steps: 4 });
await page.waitForTimeout(300);
const preview = await chip.textContent().catch(() => null);
result.preview = preview;
assert(/40(\.0+)?\s*mm/.test(preview ?? ""), "pointing at the opposite edge previews the 40 mm between them", preview);
await page.mouse.click(back.x, back.y);
await page.waitForTimeout(400);
const card = page.locator(".ps-measure-panel, [aria-label='Measure']").first();
const cardText =
  (await card.innerText().catch(() => "")) ||
  (await page
    .getByRole("dialog", { name: /Measure/ })
    .innerText()
    .catch(() => ""));
result.card = cardText;
assert(/40(\.0+)?\s*mm/.test(cardText), "the Measure card gives the 40 mm minimum", cardText);
assert((await dof()) === dofWaiting, "measuring added nothing to the sketch", { before: dofWaiting, after: await dof() });
const chipBox = await page.locator(".sk-chip").first().boundingBox();
const cardBox = await page.locator(".ps-measure-panel").first().boundingBox();
assert(!!chipBox && !!cardBox && cardBox.y >= chipBox.y + chipBox.height, "the Measure card sits below the sketch's plane chip, its header in view", { chipBox, cardBox });
await shot(page, "vm4-measure-pair");

step("2c. Esc clears; the hole's edge reads its diameter, the top face its area");
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
assert(await measuring(), "the first Esc clears the picks and stays in Measure", await sk.sketchStatus(page));
const hole = await screen([45, 20, H]);
await page.mouse.move(hole.x, hole.y, { steps: 4 });
await page.waitForTimeout(300);
const holeText = await chip.textContent().catch(() => null);
result.hole = holeText;
assert(/Diameter\s+10(\.0+)?\s*mm/.test(holeText ?? ""), "the hole's edge reads its 10 mm diameter", holeText);
const top = await screen([12, 30, H]);
await page.mouse.move(top.x, top.y, { steps: 4 });
await page.waitForTimeout(300);
const topText = await chip.textContent().catch(() => null);
result.top = topText;
// 80 × 40 less the 10 mm hole: 3200 − 25π = 3121.46 mm².
assert(/Area\s+3[,.]?121(\.\d+)?\s*mm²/.test(topText ?? ""), "the top face reads its area (less the hole)", topText);
await page.mouse.click(hole.x, hole.y);
await page.waitForTimeout(300);
await shot(page, "vm5-measure-diameter");

step("2d. M returns to Line where it left off; the measurement stays while drawing");
await page.keyboard.press("m");
await page.waitForTimeout(300);
assert(!(await measuring()), "M turns Measure off", await sk.sketchStatus(page));
assert(await pressed("Line"), "Line is the tool again");
assert(/Diameter\s+10/.test((await chip.textContent().catch(() => "")) ?? ""), "the hole's diameter stays on screen while drawing");
await freeClick(-200, 230);
const dofAfter = await dof();
// Its first click was made before measuring: this second click draws the line (two new points).
// Had the click been lost, this one would only start a line and add nothing.
assert(dofAfter === dofWaiting + 4, "the line waiting since before Measure is drawn by the next click", { before: dofWaiting, after: dofAfter });
await shot(page, "vm6-line-after-measure");

await finish(browser, result);
