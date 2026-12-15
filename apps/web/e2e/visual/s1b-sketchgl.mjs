// Visual: S1b sketch WebGL (plan §3.11, §4.5 M5). Writes
//   $OUT/s1b-sketchgl/NN-<name>-<theme>-<w>x<h>.png
// in Graphite and Paper:
//   01 the sketch being edited on the plate's top face, head-on: the model at
//      25 % (Graphite) / 35 % (Paper), the plane grid, constraint colours,
//      round points, halos; 01b the same at DPR 2 (canvas crop)
//   02 a sketch on Top with no model (grid and axes)
//   03 a sketch on Front through the plate (red X across, blue Z up)
//   04 three passive sketches in Iso: on the top face (a region hovered), on
//      Front through the plate, on Top under it
//   05 every look side by side: curve styles and states, points, regions
//   06 DPR 2 crops of the look board: rings (mitred joins), points, dashes
//   07 the app: a rectangle and a circle while drawing (under-defined, blue)
//   08 the app: a line being drawn from a corner (the preview) and a selection
//   09 the app: the finished sketch with the Extrude dialog
//
//   node e2e/visual/s1b-sketchgl.mjs <local-url> <out> [--themes dark,light] [--only 01,05]
import { evaluateSettled, newPage, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as sk from "../lib/sketch.mjs";
import * as vp from "../lib/viewport.mjs";
import { capture, finishVisual, launchVisual, setTheme, visualArgs } from "./common.mjs";

const { url, themes } = visualArgs({ stream: "s1b-sketchgl" });
const flag = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
};
const only = flag("only")?.split(",");
const want = (nn) => !only || only.includes(nn);
const HARNESS = "/src/viewport/sketch/dev/harness.ts";

const { browser, page } = await launchVisual();
const skipped = [];

/** Mounts the sketch harness over the page; false when this build has none. */
async function harness(p, opts) {
  try {
    await evaluateSettled(p, async ([h, o]) => (await import(h)).mount(document.body, o).then(() => true), [HARNESS, opts]);
    await p.waitForTimeout(500);
    return true;
  } catch {
    return false;
  }
}

/** A fresh local page in `theme`, ready for the harness. */
async function fresh(p, theme) {
  await shell.freshLocal(p, url);
  await setTheme(p, theme);
}

for (const theme of themes) {
  const shots = [
    ["01", "face-head-on", { setup: "face" }],
    ["02", "top-no-model", { setup: "top" }],
    ["03", "front-through-plate", { setup: "front" }],
    ["04", "passive-iso", { setup: "passive" }],
    ["05", "looks", { setup: "states" }],
  ];
  for (const [nn, name, opts] of shots) {
    if (!want(nn)) continue;
    step(`${nn} ${name} (${theme})`);
    await fresh(page, theme);
    if (!(await harness(page, { ...opts, theme }))) {
      skipped.push(`${nn} (${theme}): no sketch harness on this build`);
      continue;
    }
    await page.mouse.move(2, 2);
    await capture(page, nn, name);
  }

  if (want("01") || want("06")) {
    step(`01b and 06: DPR 2 (${theme})`);
    const hi = await newPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, label: `dpr2-${theme}` });
    await fresh(hi, theme);
    if (await harness(hi, { setup: "face", theme })) {
      const [a] = await evaluateSettled(hi, async (h) => (await import(h)).planeToClient("active", [[-10, 0]]), HARNESS);
      if (want("01")) await capture(hi, 1, "b-face-dpr2", { clip: { x: a.x - 320, y: a.y - 200, width: 640, height: 400 } });
      await harness(hi, { setup: "states", theme });
      const at = (pts) => evaluateSettled(hi, async ([h, p]) => (await import(h)).planeToClient("active", p), [HARNESS, pts]);
      if (want("06")) {
        const [rings] = await at([[26, 6]]);
        await capture(hi, 6, "rings-dpr2", { clip: { x: rings.x - 230, y: rings.y - 210, width: 460, height: 420 } });
        const [pts] = await at([[26, 40]]);
        await capture(hi, 6, "b-points-dpr2", { clip: { x: pts.x - 170, y: pts.y - 40, width: 340, height: 80 } });
        const [dash] = await at([[-25, 19]]);
        await capture(hi, 6, "c-dashes-dpr2", { clip: { x: dash.x - 200, y: dash.y - 160, width: 400, height: 320 } });
      }
    } else skipped.push(`01b/06 (${theme}): no sketch harness on this build`);
    await hi.context().close();
  }

  if (want("07") || want("08") || want("09")) {
    step(`07-09 the app (${theme})`);
    await fresh(page, theme);
    await shell.newDocument(page);
    await ps.sketchOnPlane(page, "Top");
    await sk.waitSketch(page);
    await sk.rect(page, [-200, -120], [200, 120]);
    await sk.circle(page, [-60, 0], [-10, 0]);
    await page.mouse.move(150, 600);
    if (want("07")) await capture(page, 7, "app-rect-circle-under-defined");
    // A line from the top-right corner, with the pointer out in the open: the preview.
    await sk.tool(page, "line");
    const c = await vp.canvasCenter(page);
    await page.mouse.click(c.x + 200, c.y - 120);
    await page.mouse.move(c.x + 300, c.y - 220, { steps: 4 });
    await page.waitForTimeout(300);
    if (want("08")) await capture(page, 8, "app-line-preview");
    await page.keyboard.press("Escape");
    await sk.tool(page, "select");
    await page.mouse.click(c.x, c.y + 120);
    await page.mouse.move(c.x - 200, c.y + 40);
    await page.waitForTimeout(300);
    if (want("08")) await capture(page, 8, "b-app-selected-and-hover");
    await sk.finish(page);
    await ps.startFeature(page, "Extrude");
    await vp.clickAt(page, 120, 0);
    await page.mouse.move(150, 600);
    await page.waitForTimeout(500);
    if (want("09")) await capture(page, 9, "app-finished-extrude-dialog");
  }
}

await finishVisual(browser, { skipped });
