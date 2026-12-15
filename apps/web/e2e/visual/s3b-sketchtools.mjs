// Visual set for the advanced sketch tools (S3b, Round 3), both themes:
//   01 the sketch toolbar with the new split menus (every size)
//   02 the Rectangle split menu open
//   03 polygon preview with its options pill
//   04 centre rectangle, width and height typed
//   05 3-point rectangle preview
//   06 slot preview, width being typed
//   07 arc slot preview
//   08 3-point arc preview
//   09 tangent arc preview
//   10 offset preview with its options pill
//   11 extend preview
//   12 split preview
//   13 linear pattern panel with its live preview (every size)
//   14 circular pattern panel
//   15 a pattern's context menu
//   16 Sketch settings panel (every size)
//   17 everything drawn
//
//   node e2e/visual/s3b-sketchtools.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768]
import { step } from "../lib/common.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as shell from "../lib/shell.mjs";
import * as sk from "../lib/sketch.mjs";
import { canvasCenter } from "../lib/viewport.mjs";
import { capture, finishVisual, forEachSize, launchVisual, setTheme, SIZES, visualArgs } from "./common.mjs";

const { url, themes, sizes } = visualArgs();
const { browser, page } = await launchVisual({ size: SIZES.desktop });
const allSizes = sizes.length > 1 ? sizes : [SIZES.desktop, SIZES.compact];

async function move(dx, dy) {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + dx, c.y + dy, { steps: 4 });
  await page.waitForTimeout(150);
}
async function key(k) {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
}
async function park() {
  await page.mouse.move(5, 5);
  await page.waitForTimeout(150);
}

for (const theme of themes) {
  step(`theme ${theme}`);
  await shell.start(page, url);
  await setTheme(page, theme);
  await shell.newDocument(page);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);

  await park();
  await forEachSize(page, allSizes, async () => capture(page, 1, "toolbar"));

  await sk.toolbar(page).getByRole("button", { name: "More rectangle tools" }).first().click();
  await page.getByRole("menu").first().waitFor();
  await capture(page, 2, "rectangle-menu");
  await key("Escape");
  await page.getByRole("menu").first().waitFor({ state: "hidden" }).catch(() => {});
  await page.locator(".sk-overlay").first().focus().catch(() => {});

  await key("g");
  await sk.click(page, [-400, -170]);
  await move(-350, -170);
  await capture(page, 3, "polygon-preview");
  await sk.click(page, [-350, -170]);

  await key("Alt+r");
  await sk.click(page, [-260, -170]);
  await move(-230, -150);
  await page.keyboard.type("16");
  await page.keyboard.press("Tab");
  await page.keyboard.type("10");
  await capture(page, 4, "center-rect-typed");
  await page.keyboard.press("Enter");

  await key("Alt+Digit3");
  await sk.click(page, [-175, -195], [-115, -215]);
  await move(-105, -160);
  await capture(page, 5, "3pt-rect-preview");
  await sk.click(page, [-105, -160]);

  await key("k");
  await sk.click(page, [-30, -170], [60, -170]);
  await move(60, -150);
  await page.keyboard.type("8");
  await capture(page, 6, "slot-typing-width");
  await page.keyboard.press("Enter");

  await key("Alt+k");
  await sk.click(page, [250, -100], [320, -100], [250, -170]);
  await move(332, -100);
  await capture(page, 7, "arc-slot-preview");
  await sk.click(page, [332, -100]);

  await key("Alt+a");
  await sk.click(page, [-400, 20], [-330, 20]);
  await move(-365, -5);
  await capture(page, 8, "3pt-arc-preview");
  await sk.click(page, [-365, -5]);

  await sk.tool(page, "line");
  await sk.click(page, [-260, 40], [-200, 40]);
  await key("Escape");
  await key("j");
  await sk.click(page, [-200, 40]);
  await move(-160, 0);
  await capture(page, 9, "tangent-arc-preview");
  await sk.click(page, [-160, 0]);

  await key("Shift+O");
  await sk.click(page, [-400, -127]);
  await move(-400, -110);
  await capture(page, 10, "offset-preview");
  await sk.click(page, [-400, -110]);
  await key("Escape");

  await sk.tool(page, "line");
  await sk.click(page, [-60, 80], [-10, 80]);
  await key("Escape");
  await sk.click(page, [40, 30], [40, 130]);
  await key("Escape");
  await key("x");
  await move(-15, 80);
  await capture(page, 11, "extend-preview");
  await sk.click(page, [-15, 80]);
  await key("b");
  await move(40, 105);
  await capture(page, 12, "split-preview");
  await sk.click(page, [40, 105]);
  await key("Escape");

  await sk.circle(page, [150, 150], [166, 150]);
  await key("s");
  await sk.click(page, [166, 150]);
  await key("i");
  const lin = page.getByRole("dialog", { name: "Linear pattern" });
  await lin.waitFor();
  await lin.getByRole("textbox", { name: "Direction count" }).fill("5");
  await lin.getByRole("textbox", { name: "Direction spacing" }).fill("8");
  await page.waitForTimeout(300);
  await forEachSize(page, allSizes, async () => capture(page, 13, "linear-pattern-panel"));
  await lin.getByRole("button", { name: "Done", exact: true }).click();
  await lin.waitFor({ state: "hidden" });

  await sk.tool(page, "point");
  await sk.click(page, [-250, 250]);
  await sk.circle(page, [-250, 190], [-236, 190]);
  await key("s");
  await sk.click(page, [-236, 190]);
  await page.keyboard.down("Shift");
  await sk.click(page, [-250, 250]);
  await page.keyboard.up("Shift");
  await key("Alt+i");
  const circ = page.getByRole("dialog", { name: "Circular pattern" });
  await circ.waitFor();
  await circ.getByRole("textbox", { name: "Count" }).fill("6");
  await page.waitForTimeout(300);
  await capture(page, 14, "circular-pattern-panel");
  await circ.getByRole("button", { name: "Done", exact: true }).click();
  await circ.waitFor({ state: "hidden" });

  const c = await canvasCenter(page);
  await key("s");
  await page.mouse.click(c.x + 166, c.y + 150, { button: "right" });
  await page.getByRole("menu").first().waitFor();
  await capture(page, 15, "pattern-menu");
  await key("Escape");
  await key("Escape");

  await sk.toolbar(page).getByRole("button", { name: "Sketch settings" }).first().click();
  const settings = page.getByRole("dialog", { name: "Sketch settings" });
  await settings.waitFor();
  await park();
  await forEachSize(page, allSizes, async () => capture(page, 16, "settings-panel"));
  await settings.getByRole("button", { name: "Cancel", exact: true }).or(settings.getByRole("button", { name: "Close", exact: true })).first().click();

  await park();
  await capture(page, 17, "all-tools");
  await sk.toolbar(page).getByRole("button", { name: "Cancel", exact: true }).click();
  const discard = page.getByRole("button", { name: "Discard changes" });
  if (await discard.isVisible().catch(() => false)) await discard.click();
  await page.waitForTimeout(500);
}

await finishVisual(browser);
