// Visual set for the sketcher (S3), both themes (plan 4.7 screenshots):
//   01 sketch mode: toolbar in the row, Finish visible (1440, 1024 and 820 always)
//   02 a rectangle with dimensions and constraint symbols, none overlapping
//   03 the inline dimension editor
//   04 the drawing readout with its faint dimension lines (UX-E)
//   05 values typed into the readout (UX-E)
//   06 the Dimension tool's preview at the pointer
//   07 the trim preview, in red
//   08 the constraint bar beside a selection
//   09 a right-click menu with its Suggested group (UX-B, UX-C)
//   10 zoomed-out labels
//   11 the fillet radius box, sized by a drag
//   12 the Mirror panel with its live preview
//   13 a Front-plane sketch
//   14 a conflicting value refused (over-defined avoided)
//   15 "Exit sketch?", where the Esc ladder ends
//   Round 3: 16 an intersection snap with its glyph, 17 a tangent and 18 a
//   perpendicular preview, 19 Trim's red piece on a circle, 20 a power-trim
//   stroke, 21 a dimension to the X axis, 22 a typed angle, 23 the value
//   editor with Σ and variable completions
// Layout-sensitive states (01, 03, 04, 08, 09, 15) are shot at every size
// given; the rest at the first. It also runs against builds without the
// Round 2 features (the BEFORE set from main): each state is reached the old
// way, or shot as it is, when a control is missing.
//
//   node e2e/visual/s3-sketch.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768,820x1180]
import { step, waitUntil } from "../lib/common.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as shell from "../lib/shell.mjs";
import * as sk from "../lib/sketch.mjs";
import { canvasCenter } from "../lib/viewport.mjs";
import { capture, finishVisual, forEachSize, launchVisual, setTheme, SIZES, visualArgs } from "./common.mjs";

const { url, themes, sizes } = visualArgs();
const { browser, page } = await launchVisual({ size: SIZES.desktop });
const first = sizes[0] ?? SIZES.desktop;

/** Pointer to a quiet spot, so no hover highlight lands in a shot. */
async function park() {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(200);
}

const has = (locator, timeout = 1500) => locator.first().waitFor({ timeout }).then(() => true, () => false);

async function at(dx, dy) {
  const c = await canvasCenter(page);
  return { x: c.x + dx, y: c.y + dy };
}

/** Dimension tool on `on`, value placed at `place`, the measured value rounded to whole mm (so nothing moves enough to miss a later click). */
async function roundDimension(on, place) {
  await sk.tool(page, "dimension");
  await sk.click(page, on, place);
  const input = sk.dimEditor(page).locator("input");
  if (!(await has(input))) return;
  const v = Number.parseFloat(await input.inputValue());
  await input.fill(String(Math.round(v)));
  await page.keyboard.press("Enter");
  await sk.dimEditor(page).waitFor({ state: "detached" });
  await page.waitForTimeout(200);
}

/** Back to Select with nothing pending (a few Esc, never as far as "Exit sketch?"). */
async function idle() {
  for (let i = 0; i < 3; i++) {
    if (await sk.exitDialog(page).isVisible().catch(() => false)) break;
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
  }
  if (await sk.exitDialog(page).isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    // Its scrim fades out; a click before then lands on it.
    await sk.exitDialog(page).waitFor({ state: "hidden" }).catch(() => {});
    await page.waitForTimeout(250);
  }
  await sk.tool(page, "select");
  await page.waitForTimeout(150);
}

/** Shoots `fn`'s state at every size (layout-sensitive states) or only the first. */
async function shoot(nn, name, all, fn) {
  const list = all ? sizes : [first];
  for (const size of list) {
    await page.setViewportSize(size);
    await page.waitForTimeout(400);
    await fn?.();
    await capture(page, nn, name);
  }
  await page.setViewportSize(first);
  await page.waitForTimeout(300);
}

for (const theme of themes) {
  step(`${theme}: a dimensioned sketch on Top`);
  // Server mode signs up once; the next theme starts from the dashboard, still signed in.
  if (theme === themes[0]) await shell.start(page, url);
  else await page.goto(`${url}#/`);
  await setTheme(page, theme);
  await shell.newDocument(page);
  await page.setViewportSize(first);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-200, -120], [200, 120]);
  await sk.circle(page, [0, 0], [50, 0]);
  await roundDimension([-100, 120], [-60, 175]);
  await roundDimension([200, 60], [255, 60]);
  await idle();
  await park();

  step(`${theme}: 01 sketch mode, 02 dimensions and symbols`);
  await forEachSize(page, [SIZES.desktop, SIZES.compact, SIZES.tablet], async () => {
    await park();
    await capture(page, 1, "sketch-mode");
  });
  await page.setViewportSize(first);
  await shoot(2, "dimensions-and-symbols", false, park);

  step(`${theme}: 03 inline dimension editor`);
  await shoot(3, "dimension-editor", true, async () => {
    await idle();
    const label = page.locator(".sk-dim").first();
    if (await has(label)) await label.click();
    await sk.dimEditor(page).locator("input").waitFor({ timeout: 3000 }).catch(() => {});
    await page.keyboard.type("90");
    await page.waitForTimeout(200);
  });
  await idle();

  step(`${theme}: 04 the drawing readout, 05 typed values`);
  await shoot(4, "drawing-readout", true, async () => {
    await idle();
    await sk.tool(page, "rectangle");
    const a = await at(-320, 190);
    await page.mouse.click(a.x, a.y);
    const b = await at(-250, 240);
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.waitForTimeout(250);
  });
  {
    await sk.tool(page, "rectangle");
    const a = await at(-320, 190);
    await page.mouse.click(a.x, a.y);
    const b = await at(-250, 240);
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.waitForTimeout(200);
    const typed = await has(page.locator(".sk-hud"), 800);
    if (typed) {
      await page.keyboard.type("30");
      await page.keyboard.press("Tab");
      await page.keyboard.type("20");
      await page.waitForTimeout(200);
    }
    await capture(page, 5, "typed-values");
    if (typed) await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await idle();
  }

  step(`${theme}: 06 Dimension preview, 07 trim preview`);
  {
    await sk.tool(page, "dimension");
    const a = await at(-200, -40);
    await page.mouse.click(a.x, a.y); // the left edge, clear of its symbol
    const b = await at(-270, 0);
    await page.mouse.move(b.x, b.y, { steps: 6 });
    await page.waitForTimeout(250);
    await capture(page, 6, "dimension-preview");
    await idle();
    // A line across the rectangle's top edge, then Trim over the part inside.
    await sk.tool(page, "line");
    await sk.click(page, [120, -180], [120, 60]);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
    await sk.tool(page, "trim");
    const t = await at(120, -150);
    await page.mouse.move(t.x, t.y, { steps: 4 });
    await page.waitForTimeout(250);
    await capture(page, 7, "trim-preview");
    await idle();
  }

  step(`${theme}: 08 constraint bar, 09 context menu`);
  await shoot(8, "constraint-bar", true, async () => {
    await idle();
    const e = await at(-200, -40);
    await page.mouse.click(e.x, e.y);
    const f = await at(-60, -120);
    await page.mouse.click(f.x, f.y, { modifiers: ["Shift"] });
    await park();
  });
  await shoot(9, "context-menu", true, async () => {
    await idle();
    const e = await at(-60, -120);
    await page.mouse.click(e.x, e.y, { button: "right" });
    await has(page.getByRole("menu"), 1500);
    await page.waitForTimeout(250);
  });
  await page.keyboard.press("Escape");
  await idle();

  step(`${theme}: 10 zoomed-out labels`);
  {
    const c = await canvasCenter(page);
    await page.mouse.move(c.x, c.y);
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, 240);
      await page.waitForTimeout(80);
    }
    await park();
    await page.waitForTimeout(300);
    await capture(page, 10, "zoomed-out-labels");
    await page.mouse.move(c.x, c.y);
    for (let i = 0; i < 3; i++) {
      await page.mouse.wheel(0, -240);
      await page.waitForTimeout(80);
    }
    await page.waitForTimeout(300);
  }

  step(`${theme}: 11 fillet radius box`);
  {
    await idle();
    const fillet = sk.toolButton(page, "Fillet");
    if (await fillet.isVisible().catch(() => false)) await fillet.click();
    const a = await at(200, -120);
    const b = await at(184, -104);
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(300);
    await park();
    await capture(page, 11, "fillet-radius");
    await idle();
  }

  step(`${theme}: finish with Enter, 12 a mirror on Front, 13 the Front sketch`);
  await idle();
  await page.keyboard.press("Escape");
  if (await sk.exitDialog(page).isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  if (await sk.isSketching(page)) await sk.finish(page);
  await page.getByRole("button", { name: "Finish sketch" }).first().waitFor({ state: "hidden" });
  await ps.sketchOnPlane(page, "Front");
  await sk.waitSketch(page);
  await sk.tool(page, "line");
  await sk.click(page, [0, -150], [0, 150]); // the mirror line
  await page.keyboard.press("Escape");
  // Half a profile, from the axis's top end round to its bottom end.
  await sk.click(page, [0, -150], [-150, -150], [-150, -50], [-80, 0], [-80, 150], [0, 150]);
  await page.keyboard.press("Escape");
  await idle();
  const halves = [[-75, -150], [-150, -100], [-115, -25], [-80, 75], [-40, 150]];
  {
    const mirrorButton = sk.toolButton(page, "Mirror");
    if (await mirrorButton.isEnabled().catch(() => false)) await mirrorButton.click();
    if (await has(sk.mirrorPopover(page))) {
      await sk.click(page, [0, 60], ...halves);
      await park();
      await waitUntil(async () => (await sk.mirrorPopover(page).locator(".chip").count()) === 6, { message: "six chips" }).catch(() => {});
      await capture(page, 12, "mirror-panel");
      await sk.mirrorPopover(page).getByRole("button", { name: "Mirror", exact: true }).click().catch(() => {});
      await sk.mirrorPopover(page).waitFor({ state: "hidden" }).catch(() => {});
    } else {
      await capture(page, 12, "mirror-panel");
    }
    await page.waitForTimeout(300);
    await idle();
    await park();
    await capture(page, 13, "front-sketch");
  }

  step(`${theme}: 14 a conflicting value refused`);
  {
    await sk.tool(page, "rectangle");
    await sk.click(page, [200, -100], [380, 40]);
    await roundDimension([250, 40], [250, 90]);
    // The same edge again, at a length it can't have.
    await sk.tool(page, "dimension");
    await sk.click(page, [330, 40], [330, 110]);
    const input = sk.dimEditor(page).locator("input");
    if (await has(input)) {
      await input.fill("500");
      await page.keyboard.press("Enter");
      await page.waitForTimeout(300);
    }
    await capture(page, 14, "conflict-refused");
    await idle();
  }

  step(`${theme}: 15 Exit sketch?`);
  for (let i = 0; i < 4 && !(await sk.exitDialog(page).isVisible()); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
  await has(sk.exitDialog(page));
  await park();
  await shoot(15, "exit-sketch", true);
  if (await sk.exitDialog(page).isVisible()) await page.keyboard.press("Escape");

  step(`${theme}: Round 3: 16 intersection snap, 17 tangent preview, 18 perpendicular preview`);
  if (await sk.exitDialog(page).isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await page.keyboard.press("Enter");
  if (await sk.isSketching(page)) await sk.finish(page).catch(() => {});
  // Back to the dashboard (signed in still, in server mode) for a clean document.
  await page.goto(`${url}#/`);
  await shell.newDocument(page);
  await page.setViewportSize(first);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  {
    const free = async (dx, dy) => {
      const p = await at(dx, dy);
      await page.keyboard.down("Shift");
      await page.mouse.move(p.x, p.y, { steps: 2 });
      await page.mouse.click(p.x, p.y);
      await page.keyboard.up("Shift");
      await page.waitForTimeout(100);
    };
    const hover = async (dx, dy) => {
      const p = await at(dx, dy);
      await page.mouse.move(p.x, p.y, { steps: 6 });
      await page.waitForTimeout(300);
    };
    // Two slanted lines crossing at (60, 110), a circle and a vertical line through it.
    await sk.tool(page, "line");
    await free(-40, 80);
    await free(260, 170);
    await page.keyboard.press("Escape");
    await free(-40, 150);
    await free(260, 30);
    await page.keyboard.press("Escape");
    await sk.tool(page, "circle");
    await free(-220, -120);
    await free(-150, -120);
    await sk.tool(page, "line");
    await free(-220, -230);
    await free(-220, 20);
    await page.keyboard.press("Escape");
    await free(20, 230);
    await hover(62, 111);
    await capture(page, 16, "intersection-snap");
    await page.keyboard.press("Escape");
    // From (-60, 60) to the circle's tangent point.
    await free(-60, 40);
    {
      const C = [-220, -120], S = [-60, 40], r = 70;
      const a = Math.atan2(S[1] - C[1], S[0] - C[0]), half = Math.acos(r / Math.hypot(S[0] - C[0], S[1] - C[1]));
      await hover(C[0] + r * Math.cos(a + half) + 2, C[1] + r * Math.sin(a + half) - 1);
    }
    await capture(page, 17, "tangent-preview");
    await page.keyboard.press("Escape");
    // From the first line's end, square to it.
    {
      const u = [300 / Math.hypot(300, 90), 90 / Math.hypot(300, 90)];
      const B = await at(260, 170);
      await page.mouse.move(B.x, B.y, { steps: 3 });
      await page.mouse.click(B.x, B.y);
      await hover(260 + u[1] * 110 + u[0] * 3, 170 - u[0] * 110 + u[1] * 3);
    }
    await capture(page, 18, "perpendicular-preview");
    await idle();
  }

  step(`${theme}: 19 Trim on a circle, 20 a power-trim stroke`);
  {
    await sk.tool(page, "trim");
    const t = await at(-290, -120);
    await page.mouse.move(t.x, t.y, { steps: 4 });
    await page.waitForTimeout(300);
    await capture(page, 19, "trim-circle-preview");
    const a = await at(0, 40), b = await at(0, 200);
    await page.mouse.move(a.x, a.y, { steps: 2 });
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 12 });
    await page.waitForTimeout(200);
    await capture(page, 20, "power-trim");
    await page.mouse.up();
    await page.waitForTimeout(300);
    await idle();
  }

  step(`${theme}: 21 a dimension to an axis, 22 a typed angle, 23 the value editor with a variable`);
  {
    await sk.tool(page, "dimension");
    const ax = await at(380, 0);
    const o = await canvasCenter(page);
    // The X axis through the sketch origin: find it from the overlay.
    const y0 = await page.evaluate(() => {
      const l = document.querySelector('.sk-origin-axis[data-ref="ref-x"]');
      const r = document.querySelector(".sk-annot-svg")?.getBoundingClientRect();
      return l && r ? r.top + Number(l.getAttribute("y1")) : null;
    });
    const onAxis = { x: ax.x, y: y0 ?? o.y };
    await page.mouse.move(onAxis.x, onAxis.y, { steps: 3 });
    await page.mouse.click(onAxis.x, onAxis.y);
    const p = await at(260, 170);
    await page.mouse.move(p.x, p.y, { steps: 3 });
    await page.mouse.click(p.x, p.y);
    await page.mouse.move(p.x + 70, p.y - 40, { steps: 4 });
    await page.waitForTimeout(250);
    await capture(page, 21, "dimension-to-axis");
    await page.mouse.click(p.x + 70, p.y - 40);
    const input = sk.dimEditor(page).locator("input");
    if (await has(input)) await input.press("Enter");
    await idle();
    await sk.tool(page, "line");
    const s0 = await at(200, -200);
    await page.keyboard.down("Shift");
    await page.mouse.click(s0.x, s0.y);
    await page.keyboard.up("Shift");
    await page.keyboard.type("40");
    await page.keyboard.press("Tab");
    await page.keyboard.type("30");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    await idle();
    await park();
    await capture(page, 22, "typed-angle");
    const vars = page.getByRole("button", { name: "Variables", exact: true }).first();
    if (await vars.isVisible().catch(() => false)) {
      await vars.click();
      const name = page.getByLabel("New variable name");
      if (await has(name)) {
        await name.fill("wall");
        await page.getByLabel("New variable expression").fill("12 mm");
        await page.getByLabel("New variable expression").press("Enter");
        await page.waitForTimeout(300);
      }
      await vars.click().catch(() => {});
    }
    await shoot(23, "value-editor-variable", true, async () => {
      await idle();
      const label = page.locator(".sk-dim", { hasText: "40.00 mm" }).first();
      if (await has(label)) await label.click();
      const field = sk.dimEditor(page).locator("input");
      await field.waitFor({ timeout: 3000 }).catch(() => {});
      await field.fill("");
      await field.type("#wall * 3 + #");
      await page.waitForTimeout(250);
    });
    await idle();
  }
  await page.setViewportSize(SIZES.desktop);
}

await finishVisual(browser);
