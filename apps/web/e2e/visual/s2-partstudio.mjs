// S2 visual script (plan §4.6 screenshots): the Component's chrome and
// editing loop. Server mode: the preview and the solids need gc-server's kernel.
//
//   node e2e/visual/s2-partstudio.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768]
//
// Writes <out>/s2-partstudio/NN-<name>-<theme>-<w>x<h>.png:
//   01 empty-studio      the empty studio: start card, status bar
//   02 toolbar           the toolbar row at 1440, 1280 and 1024 (and More open at 1024)
//   03 extrude-preview   a new Extrude: a boss through the plate's hole, tinted as a preview
//   04 fillet-edges      a new Fillet with two picked edges highlighted on the model before it
//   05 menu-face, menu-row   context menus on a face and on a feature row
//   06 tree-rollback     glyph rows, a failing feature with its message, the rollback bar mid-list
//   07 parts             the Parts list with a renamed part, its size and volume
//   08 status-distance   two parallel faces selected: the status bar gives their distance
//   09 variables         the Variables dock panel
//   10 mini-toolbar      a picked face: suggested actions beside it, the selection filter island
//   01b plane-pick       Sketch with nothing selected: the plane prompt (R3 item 11)
//   11 linear-pattern    a Linear pattern previewing: arrow, count line, Opposite toggle (R3)
//   12 mass-properties   the Mass properties dock panel (R3 item 15)
// Helpers fall back to the pre-S2 UI, so the same script shoots the "before" set on
// main; states the old UI does not have are skipped and listed under "skipped".
import { step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as vp from "../lib/viewport.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as sk from "../lib/sketch.mjs";
import { capture, finishVisual, launchVisual, setSize, setTheme, visualArgs } from "./common.mjs";

const { url, themes, sizes } = visualArgs({ stream: "s2-partstudio" });
const { browser, page } = await launchVisual({ size: sizes[0], label: "partstudio" });
const pause = (ms) => page.waitForTimeout(ms);
const skipped = [];

/** One state; one the UI under test lacks is noted and skipped, so a "before" run still shoots the rest. */
async function attempt(name, fn) {
  step(name);
  try {
    await fn();
  } catch (e) {
    skipped.push(`${name}: ${String(e?.message ?? e).split("\n")[0]}`);
    await page.keyboard.press("Escape").catch(() => {});
    await page.keyboard.press("Escape").catch(() => {});
    // A dialog left open would spoil every later shot.
    if (await page.locator(".feature-dialog").count()) await ps.dialogCancel(page).catch(() => {});
    await setSize(page, sizes[0]);
  }
}

const isNew = async () => (await page.locator(".ps-studio").count()) > 0;
const dockButton = () => page.getByRole("button", { name: "Show Features and parts" });
/** Below 1280 px the feature list is a rail; its flyout shows the list for the shots that need it. */
async function showTree() {
  if (page.viewportSize().width >= 1280) return;
  const open = dockButton();
  await open.waitFor({ timeout: 3000 }).catch(() => {});
  if ((await open.isVisible().catch(() => false)) && (await open.getAttribute("aria-expanded")) !== "true") {
    await open.click();
    await page.locator(".ps-left .ps-tree").waitFor({ timeout: 3000 });
    await pause(250);
  }
}
async function hideTree() {
  const open = dockButton();
  if ((await open.isVisible().catch(() => false)) && (await open.getAttribute("aria-expanded")) === "true") await open.click();
}
const menuOpen = () => page.locator('[role="menu"]').last().waitFor({ timeout: 3000 });

step("register; an empty Component");
await shell.register(page, url);
const emptyDoc = await shell.newDocument(page);
await shell.waitLive(page);

for (const theme of themes) {
  await shell.openDocument(page, url, emptyDoc);
  await setTheme(page, theme);
  await shell.waitLive(page);
  await attempt(`${theme}: 01 empty studio`, async () => {
    for (const size of sizes) {
      await setSize(page, size);
      await page.mouse.move(2, 2);
      await pause(600);
      await capture(page, 1, "empty-studio");
    }
  });
  await attempt(`${theme}: 01b plane pick`, async () => {
    for (const size of sizes) {
      await setSize(page, size);
      await page.locator(".studio-toolbar").getByRole("button", { name: "Sketch", exact: true }).first().click();
      await page.getByRole("region", { name: "Pick a sketch plane" }).waitFor({ timeout: 3000 });
      await page.mouse.move(2, 2);
      await pause(500);
      await capture(page, 1, "plane-pick");
      await page.keyboard.press("Escape");
    }
    await setSize(page, sizes[0]);
  });
  await attempt(`${theme}: 02 toolbar`, async () => {
    for (const width of [1440, 1280, 1024]) {
      await setSize(page, { width, height: 900 });
      await page.mouse.move(2, 2);
      await pause(400);
      const bar = page.locator(".studio-toolbar").first();
      await capture(page, 2, "toolbar", { clip: await bar.boundingBox() });
      const more = bar.getByRole("button", { name: "More", exact: true });
      if (width === 1024 && (await more.isVisible().catch(() => false))) {
        await more.click();
        await menuOpen();
        await pause(250);
        const box = await bar.boundingBox();
        await capture(page, 2, "toolbar-more", { clip: { x: 0, y: box.y, width, height: 420 } });
        await page.keyboard.press("Escape");
      }
    }
    await setSize(page, sizes[0]);
  });
}

step("a plate with a hole, a failing chamfer, a fillet and a plane");
await setSize(page, sizes[0]);
await page.goto(`${url}#/`);
const docId = await shell.newDocument(page);
await shell.waitLive(page);
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-200, -120], [200, 120]);
await sk.circle(page, [0, 0], [60, 0]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
await vp.clickAt(page, -150, 0);
await ps.setParam(page, "depth", "20 mm");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });
await vp.setView(page, "Top");
// A chamfer far too large for the plate: it fails, and the list says why.
await ps.startFeature(page, "Chamfer");
await vp.clickAt(page, -120, -120);
await ps.setParam(page, "distance", "60 mm");
await ps.dialogDone(page);
await ps.waitIdle(page);
await ps.startFeature(page, "Fillet");
await vp.clickAt(page, -120, -120);
await ps.setParam(page, "radius", "3 mm");
await ps.dialogDone(page);
// One more feature, so the rollback bar can sit in the middle of the list: a plane 10 mm over Top.
await ps.startFeature(page, "Plane");
await ps.dialogDone(page);
await ps.waitIdle(page);
if (await isNew()) {
  // The part gets a name of its own (usability critic: parts could not be renamed).
  await page.locator(".ps-part").first().dblclick();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("Base plate");
  await page.keyboard.press("Enter");
  await ps.waitIdle(page);
}

for (const theme of themes) {
  step(`theme ${theme}`);
  await shell.openDocument(page, url, docId);
  await setTheme(page, theme);
  await shell.waitLive(page);
  await setSize(page, sizes[0]);
  await ps.waitIdle(page);

  await attempt(`${theme}: 03 extrude preview`, async () => {
    await vp.setView(page, "Top");
    await ps.toggleSketch(page, "Sketch 1").catch(() => {});
    await ps.startFeature(page, "Extrude");
    // Straight down the hole: Sketch 1's disk region.
    await vp.clickAt(page, 0, 0);
    await ps.setParam(page, "depth", "40 mm");
    await ps.toggleSketch(page, "Sketch 1").catch(() => {});
    await ps.waitIdle(page);
    await pause(1500);
    await vp.setView(page, "Iso");
    for (const size of sizes) {
      await setSize(page, size);
      await vp.fit(page);
      await page.mouse.move(2, 2);
      await pause(700);
      await capture(page, 3, "extrude-preview");
    }
    await setSize(page, sizes[0]);
    await ps.dialogCancel(page);
  });

  await attempt(`${theme}: 04 fillet with picked edges`, async () => {
    await ps.startFeature(page, "Fillet");
    await vp.setView(page, "Iso");
    await pickEdge([0, 420], [0, -1], 400);
    await pickEdge([560, 0], [-1, 0], 520);
    for (const size of sizes) {
      await setSize(page, size);
      await vp.fit(page);
      await page.mouse.move(2, 2);
      await pause(500);
      await capture(page, 4, "fillet-edges");
    }
    await setSize(page, sizes[0]);
    await ps.dialogCancel(page);
  });

  await attempt(`${theme}: 05 context menus`, async () => {
    for (const size of sizes) {
      await setSize(page, size);
      await vp.setView(page, "Iso");
      await vp.fit(page);
      const c = await vp.canvasCenter(page);
      // A face of the plate, found by what the status bar names, never the plane feature beside it.
      const face = (await ps.findFace(page)) ?? [-40, -30];
      await page.mouse.click(c.x + face[0], c.y + face[1], { button: "right" });
      await menuOpen();
      await pause(300);
      await capture(page, 5, "menu-face");
      await page.keyboard.press("Escape");
      await showTree();
      await page.locator(".tree .feat").filter({ hasText: "Extrude 1" }).first().click({ button: "right" });
      await menuOpen();
      await pause(300);
      await capture(page, 5, "menu-row");
      await page.keyboard.press("Escape");
      await hideTree();
    }
    await setSize(page, sizes[0]);
  });

  await attempt(`${theme}: 06 tree rolled back`, async () => {
    await ps.rollbackTo(page, "Chamfer 1");
    await page.mouse.move(2, 2);
    for (const size of sizes) {
      await setSize(page, size);
      await showTree();
      await pause(400);
      await capture(page, 6, "tree-rollback");
      await hideTree();
    }
    await setSize(page, sizes[0]);
    await showTree();
    // The button, not the bar: a click on the bar itself does nothing, and every later shot would stay rolled back.
    const end = page.getByRole("button", { name: "Roll to end" });
    if (await end.first().isVisible().catch(() => false)) await end.first().click();
    else if (await page.locator(".rollback-bar").first().isVisible().catch(() => false)) await page.locator(".rollback-bar").first().click();
    await ps.waitIdle(page);
  });

  await attempt(`${theme}: 07 parts`, async () => {
    if (!(await isNew())) throw new Error("no Parts list");
    for (const size of sizes) {
      await setSize(page, size);
      await showTree();
      await page.locator(".ps-part").first().click();
      await page.mouse.move(2, 2);
      await pause(400);
      await capture(page, 7, "parts");
      await page.keyboard.press("Escape");
      await hideTree();
    }
    await setSize(page, sizes[0]);
  });

  await attempt(`${theme}: 08 two-face distance`, async () => {
    if (!(await isNew())) throw new Error("no quick measure");
    for (const size of sizes) {
      await setSize(page, size);
      await vp.setView(page, "Top");
      await vp.clickAt(page, -120, -100);
      // The plate's underside: the canvas menu's Views, Bottom, then Shift-click it.
      const c = await vp.canvasCenter(page);
      await page.mouse.click(c.x + c.width / 2 - 30, c.y + c.height / 2 - 60, { button: "right" });
      await menuOpen();
      await page.getByRole("menuitem", { name: "Views" }).click();
      await page.getByRole("menuitem", { name: "Bottom", exact: true }).click();
      await pause(600);
      await page.keyboard.down("Shift");
      await vp.clickAt(page, -120, 100);
      await page.keyboard.up("Shift");
      await page.mouse.move(2, 2);
      await pause(400);
      await capture(page, 8, "status-distance");
      await page.keyboard.press("Escape");
    }
    await setSize(page, sizes[0]);
    await vp.setView(page, "Iso");
  });

  await attempt(`${theme}: 09 variables`, async () => {
    const rail = page.getByRole("button", { name: "Variables", exact: true });
    await rail.click();
    const name = page.getByLabel("New variable name");
    await name.waitFor({ timeout: 3000 });
    if (!(await page.getByLabel("width expression").count())) {
      await name.fill("width");
      await page.getByLabel("New variable expression").fill("80 mm");
      await page.getByRole("button", { name: "Add", exact: true }).click();
    }
    for (const size of sizes) {
      await setSize(page, size);
      await page.mouse.move(2, 2);
      await pause(400);
      await capture(page, 9, "variables");
    }
    await setSize(page, sizes[0]);
    await page.keyboard.press("Escape");
    if (await name.isVisible().catch(() => false)) await rail.click();
  });

  await attempt(`${theme}: 11 linear pattern`, async () => {
    for (const size of sizes) {
      await setSize(page, size);
      await ps.startFeature(page, "Linear pattern");
      // The field first: below 1280 px the list is a flyout that a click in the dialog would close.
      await page.locator("#fp-targets").click();
      await showTree();
      await page.locator(".tree .feat").filter({ hasText: "Extrude 1" }).first().click();
      await hideTree();
      await page.locator("#fp-direction").locator("xpath=ancestor::div[contains(@class,'ps-ref')]").getByRole("button", { name: "X axis", exact: true }).click();
      await ps.setParam(page, "count", "3");
      await ps.setParam(page, "spacing", "70 mm");
      await vp.setView(page, "Iso");
      await vp.fit(page);
      await page.mouse.move(2, 2);
      await page.locator(".feature-dialog .ps-pattern-note").filter({ hasText: /instances/ }).waitFor({ timeout: 20000 });
      await vp.fit(page);
      await pause(600);
      await capture(page, 11, "linear-pattern");
      await ps.dialogCancel(page);
    }
    await setSize(page, sizes[0]);
  });

  await attempt(`${theme}: 12 mass properties`, async () => {
    const rail = page.getByRole("button", { name: "Mass properties", exact: true });
    await rail.click();
    await page.locator(".ps-mass").waitFor({ timeout: 3000 });
    for (const size of sizes) {
      await setSize(page, size);
      await page.mouse.move(2, 2);
      await pause(400);
      await capture(page, 12, "mass-properties");
    }
    await setSize(page, sizes[0]);
    await rail.click();
  });

  await attempt(`${theme}: 10 mini-toolbar and filter`, async () => {
    if (!(await isNew())) throw new Error("no mini-toolbar");
    for (const size of sizes) {
      await setSize(page, size);
      await vp.setView(page, "Iso");
      await vp.fit(page);
      const face = (await ps.findFace(page)) ?? [-40, -30];
      await vp.clickAt(page, face[0], face[1]);
      await page.locator(".ps-mini").waitFor({ timeout: 3000 });
      await page.mouse.move(2, 2);
      await pause(400);
      await capture(page, 10, "mini-toolbar");
      await page.keyboard.press("Escape");
    }
    await setSize(page, sizes[0]);
  });
}

await finishVisual(browser, { docId, emptyDoc, skipped });

/**
 * Clicks along a line from `from` (canvas-centre offsets) in direction `dir`
 * until a click picks an edge; a face picked on the way is clicked off again.
 */
async function pickEdge(from, dir, length, stepPx = 3) {
  for (let t = 0; t <= length; t += stepPx) {
    const at = [from[0] + dir[0] * t, from[1] + dir[1] * t];
    const before = await ps.chips(page);
    await vp.clickAt(page, at[0], at[1]);
    const after = await ps.chips(page);
    if (after.length <= before.length) continue;
    const added = after.at(-1) ?? "";
    if (/^Edge/.test(added)) return added;
    // A face, or a pre-S2 chip: take it back (after the double-click guard) and keep walking.
    await pause(400);
    await vp.clickAt(page, at[0], at[1]);
    if (!/face/i.test(added)) return added;
  }
  return null;
}
