// E2E (server): the Linear pattern's Count typed key by key, as a person does.
// patterns.mjs fills the field in one go (Playwright's fill), which never shows
// a field that drops or rewrites keystrokes; this one types, clears, steps with
// the arrow keys, and does it on a new pattern and while editing one.
// @e2e-modes: server
// Usage: node e2e/pattern-count-typing.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const { browser, page } = await launch();

step("new document");
await shell.start(page, url);
const docId = await shell.newDocument(page);
await page.locator(".studio-toolbar").first().waitFor({ timeout: 20000 });
await shell.waitLive(page);

const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const tab = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio")?.id;
const op = (o) => api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { tab, ...o } });
const refs = (...v) => ({ t: "refs", v });
const expr = (v) => ({ t: "expr", v });
const choice = (v) => ({ t: "choice", v });
const json = (v) => ({ t: "json", v });
const rect = (x0, y0, x1, y1) => ({
  points: [{ id: "a", x: x0, y: y0 }, { id: "b", x: x1, y: y0 }, { id: "c", x: x1, y: y1 }, { id: "d", x: x0, y: y1 }],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" },
    { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" },
  ],
  constraints: [],
});
await op({ op: "add_feature", feature: { id: "sk", name: "Sketch 1", kind: "sketch", order: "B", suppressed: false, params: { plane: refs("plane:top"), geometry: json(rect(0, 0, 10, 10)) } } });
await op({ op: "add_feature", feature: { id: "ex", name: "Extrude 1", kind: "extrude", order: "C", suppressed: false, params: { profiles: refs("region:sk:l1+l2+l3+l4"), operation: choice("new"), end: choice("blind"), depth: expr("10 mm") } } });
await ps.waitIdle(page);
await waitUntil(async () => (await ps.treeFeatures(page)).includes("Extrude 1"), { timeout: 15000, message: "the set-up in the tree" });

const count = () => page.locator("#fp-count");
const note = () => page.locator(".feature-dialog .ps-pattern-note").innerText().catch(() => "");
async function settled() {
  await waitUntil(async () => !/Updating/.test(await note()), { timeout: 20000, message: "the preview" });
  await page.waitForTimeout(300);
  return note();
}
/** Types into Count like a person: click, select all, keys one at a time with a short gap. */
async function typeCount(text, { clear = "select" } = {}) {
  await count().click();
  if (clear === "select") await page.keyboard.press("Control+A");
  else for (let i = 0; i < 4; i++) await page.keyboard.press("Backspace");
  for (const ch of text) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(120);
  }
}

step("new pattern: pick the extrude and X, then type a count");
await ps.startFeature(page, "Linear pattern");
await page.locator("#fp-targets").click();
await page.waitForTimeout(150);
await page.locator(".tree .feat").filter({ hasText: "Extrude 1" }).first().click();
await page.waitForTimeout(200);
await page.locator("#fp-direction").locator("xpath=ancestor::div[contains(@class,'ps-ref')]").getByRole("button", { name: "X axis", exact: true }).click();
await page.locator("#fp-spacing").fill("20 mm");
console.log("count before:", await count().inputValue(), "| note:", await settled());

await typeCount("5");
console.log("after select-all + 5:", JSON.stringify(await count().inputValue()), "| focused:", await count().evaluate((e) => e === document.activeElement), "| note:", await settled());
console.log("  after settle:", JSON.stringify(await count().inputValue()));
await shot(page, "count-01-typed-5");

await typeCount("12", { clear: "backspace" });
console.log("after backspace×4 + 12:", JSON.stringify(await count().inputValue()), "| note:", await settled());
console.log("  after settle:", JSON.stringify(await count().inputValue()));

await count().click();
await page.keyboard.press("ArrowUp");
await page.waitForTimeout(150);
await page.keyboard.press("ArrowUp");
console.log("after ArrowUp×2:", JSON.stringify(await count().inputValue()), "| note:", await settled());
await shot(page, "count-02-arrows");

// Typing then tabbing away (blur commits the field).
await typeCount("4");
await page.keyboard.press("Tab");
console.log("after 4 + Tab:", JSON.stringify(await count().inputValue()), "| note:", await settled());
await ps.dialogDone(page);
await ps.waitIdle(page);
let f = Object.values((await api(page, "GET", `/documents/${docId}/branches/main`)).doc.tabs[tab].kind.features).find((x) => x.kind === "linear_pattern");
console.log("saved count:", JSON.stringify(f?.params?.count));
assert(f?.params?.count?.v === "4", "Done saves the typed count", f?.params?.count);

step("edit the pattern: type a new count");
await ps.editFeature(page, f.name);
await page.waitForTimeout(500);
console.log("edit opens with:", JSON.stringify(await count().inputValue()), "| focused:", await count().evaluate((e) => e === document.activeElement), "| active el:", await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName));
await typeCount("7");
console.log("after select-all + 7:", JSON.stringify(await count().inputValue()), "| note:", await settled());
console.log("  after settle:", JSON.stringify(await count().inputValue()));
await shot(page, "count-03-edit-7");
await typeCount("3", { clear: "backspace" });
console.log("after backspace×4 + 3:", JSON.stringify(await count().inputValue()), "| note:", await settled());
// Typing without clicking: the edit dialog focuses the first value on open.
await ps.dialogDone(page);
await ps.waitIdle(page);
f = Object.values((await api(page, "GET", `/documents/${docId}/branches/main`)).doc.tabs[tab].kind.features).find((x) => x.kind === "linear_pattern");
console.log("saved count after edit:", JSON.stringify(f?.params?.count));
assert(f?.params?.count?.v === "3", "Done saves the edited count", f?.params?.count);

step("edit again: type straight away, without clicking the field");
await ps.editFeature(page, f.name);
await page.waitForTimeout(500);
console.log("focused on open:", await page.evaluate(() => document.activeElement?.id || document.activeElement?.tagName));
await page.keyboard.press("Control+A");
await page.keyboard.type("6", { delay: 120 });
console.log("after Ctrl+A 6 (no click):", JSON.stringify(await count().inputValue()), "| note:", await settled());
await shot(page, "count-04-edit-noclick");
await ps.dialogDone(page);
await ps.waitIdle(page);
f = Object.values((await api(page, "GET", `/documents/${docId}/branches/main`)).doc.tabs[tab].kind.features).find((x) => x.kind === "linear_pattern");
console.log("saved count after no-click edit:", JSON.stringify(f?.params?.count));

await finish(browser);
