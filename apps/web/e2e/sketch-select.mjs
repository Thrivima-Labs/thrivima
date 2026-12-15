// @e2e-modes: local server
// E2E: selecting in a sketch. A click selects a line; Shift-click on a circle where it crosses
// an axis takes the circle (not the axis); the status bar says what is selected; a double-click
// on a rectangle's side takes all four sides; Esc clears. Screenshots show the selected glow.
// Usage: node e2e/sketch-select.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const hint = async () => (await sk.sketchStatus(page)).split("\n")[1] ?? "";
const away = async (C) => { await page.mouse.move(C.x + 300, C.y + 250); await page.waitForTimeout(250); };

step("a rectangle, a circle on the X axis and a line");
await shell.start(page, url);
await shell.newDocument(page);
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
const C = await canvasCenter(page);
await sk.rect(page, [-250, -120], [-50, 80]);
await sk.circle(page, [100, 0], [160, 0]);
await sk.tool(page, "line");
await sk.click(page, [-20, 120], [200, 120]);
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await sk.tool(page, "select");

step("click a line, Shift-click the circle where it crosses the X axis");
await page.mouse.click(C.x - 150, C.y - 120);
await page.waitForTimeout(250);
await page.keyboard.down("Shift");
await page.mouse.click(C.x + 160, C.y);
await page.keyboard.up("Shift");
await away(C);
const two = await hint();
await shot(page, "select-1-line-and-circle");
assert(/^2 selected: 1 line, 1 circle/.test(two), "the status bar says what is selected, and the circle (not the axis) was taken", two);

step("double-click a side: the whole rectangle");
await page.mouse.click(C.x + 330, C.y - 250);
await page.mouse.dblclick(C.x - 250, C.y - 20);
await away(C);
const four = await hint();
await shot(page, "select-2-outline");
assert(/^4 selected: 4 lines/.test(four), "a double-click on a side selects all four sides", four);

step("Esc clears");
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
const none = await hint();
assert(/^Click to select/.test(none), "Esc clears the selection", none);
await finish(browser, { two, four, none });
