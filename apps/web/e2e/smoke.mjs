// E2E smoke (local mode): the sample enclosure in the OpenSCAD tab, the
// Customizer, views, hide and show, a syntax error, the command palette,
// history and STL export.
// Usage: node e2e/smoke.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as dt from "./lib/datatabs.mjs";
import * as co from "./lib/collab.mjs";

const { url } = args();
const { browser, page } = await launch();

step("open the sample");
const t0 = Date.now();
await shell.freshLocal(page, url);
await shell.newFromSample(page);
await shell.openElementTab(page, /enclosure\.scad/);
await dt.scadUpToDate(page);
const firstModelMs = Date.now() - t0;
await shot(page, "01-loaded");
const objects = await dt.scadObjects(page);
const timings = await dt.scadTimings(page);
assert(objects >= 1, "objects ≥ 1", objects);

step("customizer");
await dt.customizer(page, "width", 100);
await shot(page, "02-customized");

step("top view, hide and show");
await vp.setView(page, "Top");
await dt.scadToggleFirst(page);
await shot(page, "03-top-hidden");
await dt.scadShowAll(page);

step("syntax error");
await dt.scadCodeAppend(page, "\ncube(");
const errText = await dt.scadFirstError(page);
await dt.scadCodeBackspace(page, 5);
await dt.scadUpToDate(page);

step("palette opens history");
await shell.palette(page, "history");
await shot(page, "04-history");

step("export STL");
const stl = await dt.scadExport(page, "STL", "export.stl");
assert(stl.bytes > 0, "STL file larger than 0 bytes", stl.bytes);

step("keyboard context menu (UX-B)");
// Shift+F10 on a focused element tab opens its menu with the first item focused,
// inside the window; Esc closes it and gives focus back to the tab.
const kbdMenu = await keyboardContextMenu(page, page.locator(".tab").filter({ hasText: /enclosure\.scad/ }).first());
assert(kbdMenu.items >= 1, "Shift+F10 opens a context menu with items", kbdMenu);
assert(kbdMenu.inside, "the context menu lies inside the window", kbdMenu.box);
assert(kbdMenu.focusedItem, "the first menu item has focus", kbdMenu.active);
assert(kbdMenu.focusBack, "Esc returns focus to the tab", kbdMenu.after);

// The code edit reaches the document after the editor's debounce.
const history = await co.historyRows(page, { atLeast: 1 });
assert(history >= 1, "history rows ≥ 1", history);

await finish(browser, { firstModelMs, objects, timings, errText, history, stl });

/** Opens `target`'s context menu from the keyboard and closes it with Esc; reports what happened. */
async function keyboardContextMenu(page, target) {
  await target.focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.locator("[role=menu]").last();
  await menu.waitFor({ timeout: 5000 });
  await page.waitForTimeout(250);
  const box = await menu.boundingBox();
  const size = page.viewportSize();
  const items = await menu.locator("[role^=menuitem]").count();
  const active = await page.evaluate(() => ({ role: document.activeElement?.getAttribute("role"), text: document.activeElement?.textContent?.trim() }));
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(150);
  const after = await page.evaluate(() => ({ cls: document.activeElement?.className, text: document.activeElement?.textContent?.trim() }));
  return {
    items,
    box,
    inside: !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height,
    active,
    focusedItem: /^menuitem/.test(active.role ?? ""),
    after,
    focusBack: String(after.cls ?? "").split(" ").includes("tab") && /enclosure\.scad/.test(after.text ?? ""),
  };
}
