// E2E (local mode): searching the document from the Document navigator.
// Element names and what is inside them (features by name or type, OpenSCAD
// modules), opening a match, the keys, and the query surviving the switch.
// Usage: node e2e/docsearch.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const field = page.getByRole("textbox", { name: "Search the document" });
const items = () =>
  page.locator(".sh-docnav-tree [role=treeitem]").evaluateAll((els) => els.map((e) => ({ level: Number(e.getAttribute("aria-level")), text: (e.getAttribute("aria-label") ?? e.textContent ?? "").trim() })));
const selectedFeatures = () => page.locator(".tree .feat.is-selected").allInnerTexts().then((a) => a.map((t) => t.split("\n").filter(Boolean)));

step("set-up: the desk organizer sample and a second, empty Component");
await shell.freshLocal(page, url);
await page.getByRole("button", { name: /Desk organizer/ }).first().click();
await page.locator(".sh-docnav").waitFor({ timeout: 20000 });
await page.locator(".tree .feat").first().waitFor({ timeout: 20000 });
await shell.addTab(page, "Component");
await page.waitForTimeout(800);
assert((await shell.activeElementTab(page)) !== "Desk organizer", "the new Component is open", await shell.activeElementTab(page));
assert(!(await field.isVisible()), "with few elements the search field starts hidden", null);

step("the magnifier opens the field, and a feature is found by its type");
await page.getByRole("button", { name: "Search the document", exact: true }).click();
await field.waitFor();
assert(await field.evaluate((el) => el === document.activeElement), "the field has focus", null);
await field.fill("fillet");
await page.waitForTimeout(300);
result.fillet = await items();
assert(
  JSON.stringify(result.fillet) === JSON.stringify([{ level: 1, text: "Components, 1" }, { level: 2, text: "Desk organizer" }, { level: 3, text: "Round corners, fillet in Desk organizer" }]),
  "'fillet' lists the element holding the Fillet named Round corners, and the feature under it",
  result.fillet,
);
assert((await page.locator(".sh-docnav-mark").count()) >= 1, "the matched words are marked", null);
assert(/1 element, 1 match inside/.test((await page.locator("#sh-docnav-search-status").textContent()) ?? ""), "a screen reader hears how many matched", await page.locator("#sh-docnav-search-status").textContent());
await shot(page, "ds1-fillet");

step("opening a feature match opens its element with the feature selected; the query stays");
await field.press("ArrowDown");
await page.keyboard.press("ArrowDown");
assert((await page.evaluate(() => document.activeElement?.getAttribute("data-nav-id") ?? "")).startsWith("hit:"), "↓ walks from the field to the element, then to the match", null);
await page.keyboard.press("Enter");
await page.locator(".tree .feat.is-selected").first().waitFor({ timeout: 10000 }).catch(() => {});
assert((await shell.activeElementTab(page)) === "Desk organizer", "the element holding the feature opens", await shell.activeElementTab(page));
result.selected = await selectedFeatures();
assert(result.selected.length === 1 && result.selected[0].includes("Round corners"), "the feature's row is selected", result.selected);
assert((await field.inputValue()) === "fillet", "the query is still there after the switch", await field.inputValue());
await shot(page, "ds2-opened");

step("the element's name narrows a query; a name alone lists the element only");
await field.fill("desk sketch");
await page.waitForTimeout(300);
const sketches = (await items()).filter((i) => i.level === 3);
assert(sketches.length >= 3 && sketches.every((i) => / sketch in Desk organizer$|more in Desk organizer$/.test(i.text)), "'desk sketch' lists the sketches in Desk organizer (capped, with N more)", sketches);
await field.fill("desk");
await page.waitForTimeout(300);
assert((await items()).every((i) => i.level < 3), "'desk' lists the element without every feature in it", await items());

step("Escape clears, then closes; nothing matching says so");
await field.fill("zzzz");
await page.waitForTimeout(200);
assert(/Nothing in this document matches "zzzz"/.test((await page.locator(".sh-docnav-none").textContent()) ?? ""), "no match says so", null);
await field.press("Escape");
assert((await field.inputValue()) === "", "Escape clears the query", await field.inputValue());
await field.press("Escape");
assert(!(await field.isVisible()), "a second Escape closes the field", null);
assert(await page.evaluate(() => !!document.activeElement?.closest(".sh-docnav-tree")), "focus goes back to the list", await page.evaluate(() => document.activeElement?.className ?? null));

step("keys: / in the list, and Mod+Shift+F from anywhere");
await page.locator(".sh-docnav-row.is-active").focus();
await page.keyboard.press("/");
await field.waitFor({ timeout: 2000 });
assert(await field.evaluate((el) => el === document.activeElement), "/ in the list opens the field with focus", null);
await field.press("Escape");
await page.locator(".sh-docnav-title").focus();
await page.keyboard.press("ControlOrMeta+Shift+F");
await field.waitFor({ timeout: 2000 });
assert(await field.evaluate((el) => el === document.activeElement), "Mod+Shift+F opens the field with focus", null);
await field.press("Escape");

step("OpenSCAD: modules are found inside the file");
await page.goto(`${url}#/`);
await shell.newFromSample(page);
await page.locator(".sh-docnav").waitFor({ timeout: 20000 });
await page.keyboard.press("ControlOrMeta+Shift+F");
await field.waitFor({ timeout: 3000 });
await field.fill("shell module");
await page.waitForTimeout(300);
result.scad = await items();
assert(result.scad.some((i) => i.level === 3 && i.text === "shell, module in enclosure.scad"), "'shell module' finds the module in enclosure.scad", result.scad);
await page.locator(".sh-docnav-hit").first().click();
await page.waitForTimeout(500);
assert((await shell.activeElementTab(page)) === "enclosure.scad", "opening it opens the file", await shell.activeElementTab(page));
await shot(page, "ds3-scad");

await finish(browser, result);
