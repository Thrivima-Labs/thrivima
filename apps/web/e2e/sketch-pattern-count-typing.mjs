// E2E: the sketch Linear pattern's Count typed key by key (sketchtools.mjs fills it in one go).
// @e2e-modes: server local
// Usage: node e2e/sketch-pattern-count-typing.mjs [url] [outDir]
import { args, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const { browser, page } = await launch();
const regions = async () => Number((await page.locator(".sketch-status .sk-status-regions").first().innerText().catch(() => "")).match(/(\d+)/)?.[1] ?? 0);
const key = async (k) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
};

step("new document, sketch on Top");
const { mode } = await shell.start(page, url);
await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);

step("a circle, then Linear pattern");
await sk.circle(page, [150, 150], [166, 150]);
await key("s");
await sk.click(page, [166, 150]);
await key("i");
const panel = page.getByRole("dialog", { name: "Linear pattern" });
await panel.waitFor({ timeout: 5000 });
const count = panel.getByRole("textbox", { name: "Direction count" });
const spacing = panel.getByRole("textbox", { name: "Direction spacing" });
await spacing.fill("40");
console.log("count at open:", JSON.stringify(await count.inputValue()), "| regions:", await regions());

async function typeInto(box, text, how) {
  await box.click();
  if (how === "select") await page.keyboard.press("Control+A");
  else for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
  for (const ch of text) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(400);
}
await typeInto(count, "4", "select");
console.log("select-all + 4:", JSON.stringify(await count.inputValue()), "| focused:", await count.evaluate((e) => e === document.activeElement), "| active:", await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName));
await shot(page, "skc-01");
await typeInto(count, "5", "backspace");
console.log("backspace×4 + 5:", JSON.stringify(await count.inputValue()), "| active:", await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName));
await typeInto(count, "12", "select");
console.log("select-all + 12:", JSON.stringify(await count.inputValue()));
await shot(page, "skc-02");
const problem = await panel.locator(".sk-pattern-error, .sk-pattern-hint").innerText().catch(() => "");
console.log("panel line:", problem);
await typeInto(count, "3", "select");
await panel.getByRole("button", { name: "Done", exact: true }).click();
await panel.waitFor({ state: "hidden" });
await page.waitForTimeout(500);
console.log("after Done regions:", await regions());

step("edit the pattern: type a new count");
const c = await (await import("./lib/viewport.mjs")).canvasCenter(page);
await key("s");
await page.mouse.click(c.x + 166, c.y + 150, { button: "right" });
const menu = page.getByRole("menu").first();
await menu.waitFor();
console.log("menu:", (await menu.innerText()).replace(/\n/g, " | "));
await menu.getByRole("menuitem", { name: /Edit pattern/ }).click();
const edit = page.getByRole("dialog", { name: "Edit linear pattern" });
await edit.waitFor({ timeout: 5000 });
const ecount = edit.getByRole("textbox", { name: "Direction count" });
console.log("edit opens with:", JSON.stringify(await ecount.inputValue()));
await typeInto(ecount, "5", "select");
console.log("edit select-all + 5:", JSON.stringify(await ecount.inputValue()));
await typeInto(ecount, "6", "backspace");
console.log("edit backspace×4 + 6:", JSON.stringify(await ecount.inputValue()));
await shot(page, "skc-03-edit");
await edit.getByRole("button", { name: "Done", exact: true }).click();
await edit.waitFor({ state: "hidden" });
await page.waitForTimeout(500);
console.log("after edit Done regions:", await regions());
await finish(browser);
