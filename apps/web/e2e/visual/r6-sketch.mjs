// Visual set for the R6 sketch leftovers, both themes, 1440 and 1024:
//   01 Extrude open, a sketch region hovered: the status bar reads its area (F14)
//   02 (server) Fillet open, an edge hovered: length and direction (F14)
//   03 (server) planes shown for a pick around a part: no label over it (F16)
//   04 (local) Fit with only a far sketch on show: it is framed (F7, local)
//   05–08 (both modes) trim, extend and offset previews on an ellipse and a spline, and the result
//
//   node e2e/visual/r6-sketch.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768]
import { step } from "../lib/common.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as shell from "../lib/shell.mjs";
import * as sk from "../lib/sketch.mjs";
import { canvasCenter, fit, setView } from "../lib/viewport.mjs";
import { capture, finishVisual, forEachSize, launchVisual, setSize, setTheme, SIZES, visualArgs } from "./common.mjs";

const { url, themes, sizes } = visualArgs();
const { browser, page } = await launchVisual({ size: SIZES.desktop });
const allSizes = sizes.length > 1 ? sizes : [SIZES.desktop, SIZES.compact];

async function move(dx, dy) {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + dx, c.y + dy, { steps: 3 });
  await page.waitForTimeout(150);
}
async function hoverUntil(re, around = [0, 0], radius = 200, stepPx = 20) {
  for (let r = 0; r <= radius; r += stepPx) {
    for (const [dx, dy] of r ? [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]] : [[0, 0]]) {
      await move(around[0] + dx, around[1] + dy);
      if (re.test(await ps.statusSubject(page))) return true;
    }
  }
  return false;
}

const { mode } = await shell.start(page, url);
for (const theme of themes) {
  step(`theme ${theme}`);
  await page.goto(`${url}#/`);
  await setTheme(page, theme);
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
  await sk.finish(page);

  await ps.startFeature(page, "Extrude");
  await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
  await forEachSize(page, allSizes, async () => {
    await hoverUntil(/Area/, [0, 0], 120, 20);
    await capture(page, 1, "dialog-hover-region");
  });

  if (mode === "server") {
    // Pick the region where the pointer finds it.
    await hoverUntil(/Area/, [0, 0], 120, 20);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(300);
    await ps.setParam(page, "depth", "100 mm").catch(() => {});
    await ps.dialogDone(page);
    await ps.bodies(page, { atLeast: 1 });
    await setView(page, "iso");
    await fit(page);
    await ps.startFeature(page, "Fillet");
    await forEachSize(page, allSizes, async () => {
      await fit(page);
      await hoverUntil(/^Edge[\s\S]*Direction/, [0, 0], 260, 6);
      await capture(page, 2, "dialog-hover-edge");
    });
    await ps.dialogCancel(page);
    await page.mouse.move(5, 5);
    await page.getByRole("button", { name: "Sketch", exact: true }).first().click();
    await page.locator(".vp-plane-label").first().waitFor({ state: "attached", timeout: 5000 });
    await forEachSize(page, allSizes, async () => {
      await fit(page);
      await page.waitForTimeout(300);
      await capture(page, 3, "plane-labels-around-part");
    });
    await page.keyboard.press("Escape");
  } else {
    await ps.dialogCancel(page);
    await ps.sketchOnPlane(page, "Front");
    await sk.waitSketch(page);
    await sk.circle(page, [260, -120], [320, -120]);
    await sk.tool(page, "select");
    await sk.finish(page);
    await ps.toggleSketch(page, "Sketch 1");
    await page.mouse.move(5, 5);
    await forEachSize(page, allSizes, async () => {
      const c = await canvasCenter(page);
      await page.mouse.move(c.x, c.y);
      for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -300);
      await page.waitForTimeout(300);
      await fit(page);
      await page.mouse.move(5, 5);
      await capture(page, 4, "fit-far-sketch-local");
    });
  }
}

// 05 trim preview on an ellipse, 06 extend preview on a spline, 07 offset preview of the elliptical arc, 08 the result.
// Drawn afresh at each size: the gestures are px from the canvas centre.
for (const theme of themes) {
  for (const size of allSizes) {
    step(`free curves, theme ${theme}, ${size.width}x${size.height}`);
    await setSize(page, size);
    await page.goto(`${url}#/`);
    await setTheme(page, theme);
    await shell.newDocument(page);
    // At 1024 the feature list is a rail: start from the toolbar's Sketch and the plane prompt.
    await page.getByRole("button", { name: "Sketch", exact: true }).first().click();
    await page.getByRole("button", { name: "Top", exact: true }).first().click();
    await sk.waitSketch(page);
    const key = async (k) => {
      await page.keyboard.press(k);
      await page.waitForTimeout(150);
    };
    await key("Alt+c");
    await sk.click(page, [0, 0], [150, 0], [0, -75]);
    await key("Escape");
    await sk.tool(page, "line");
    await sk.click(page, [90, -150], [90, 150]);
    await key("Escape");
    await key("Escape");
    await key("y");
    await sk.click(page, [-350, 100], [-300, 60], [-250, 100]);
    await key("Enter");
    await key("Escape");
    await sk.tool(page, "line");
    await sk.click(page, [-170, -50], [-170, 250]);
    await key("Escape");
    await key("Escape");
    await key("t");
    await move(141, -26);
    await capture(page, 5, "trim-ellipse-preview");
    await sk.click(page, [141, -26]);
    await key("x");
    await move(-252, 100);
    await capture(page, 6, "extend-spline-preview");
    await sk.click(page, [-252, 100]);
    await key("Shift+O");
    await sk.click(page, [-150, 0]);
    await move(-180, 0);
    await capture(page, 7, "offset-elliptical-arc-preview");
    await sk.click(page, [-180, 0]);
    await key("Escape");
    await sk.tool(page, "select");
    await page.mouse.move(5, 5);
    await page.waitForTimeout(200);
    await capture(page, 8, "free-curves-after");
    await sk.finish(page);
  }
}
await setSize(page, SIZES.desktop);

await finishVisual(browser);
