// E2E: @ mentions in the Assistant (ai/agent/mentions.ts).
//   1. Two blocks; "fillet @" opens the list (Parts, Features, Planes); arrows and Enter pick Part 2.
//   2. The chip shows it; the scripted model receives a <references> block with Part 2's exact ref.
//   3. A feature selected in the tree comes first in the list (Selected).
//   4. The feature row's "Ask assistant" puts "@<feature>" in the message.
// @e2e-modes: server
// Usage: node e2e/mentions.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

step("setup: two blocks");
assert(await shell.serverMode(url), "needs a server");
await shell.register(page, url, { prefix: "mentions" });
const docId = await shell.newDocument(page);
await shell.waitLive(page);
await page.keyboard.press("Escape");
const tabId = Object.values((await api(page, "GET", `/documents/${docId}/branches/main`)).doc.tabs).find((t) => t.kind.type === "part_studio").id;
const rect = (x0, y0, x1, y1) => ({
  points: [{ id: "a", x: x0, y: y0 }, { id: "b", x: x1, y: y0 }, { id: "c", x: x1, y: y1 }, { id: "d", x: x0, y: y1 }],
  entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }],
  constraints: [],
});
const sketch = (id, name, order, g) => ({ op: "add_feature", tab: tabId, feature: { id, name, order, kind: "sketch", params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: g } }, suppressed: false } });
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "batch", ops: [sketch("ska", "Base sketch", "b", rect(0, 0, 40, 30)), sketch("skb", "Block sketch", "c", rect(60, 0, 80, 20))] } });
await ps.waitIdle(page);
for (const [name, depth] of [["Base sketch", "10 mm"], ["Block sketch", "20 mm"]]) {
  await ps.startFeature(page, "Extrude");
  const f = page.locator("#fp-profiles").first();
  await f.click();
  if (!(await page.locator(".ui-ref-list").first().isVisible().catch(() => false))) await page.locator("#fp-profiles .ui-ref-more").first().click();
  await page.getByRole("menuitemcheckbox", { name: new RegExp(`^${name}`) }).first().click();
  await page.waitForTimeout(300);
  if (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)) await page.locator(".feature-dialog .ps-dialog-summary").first().click({ force: true });
  await ps.setParam(page, "depth", depth);
  await ps.dialogDone(page);
}
await ps.bodies(page, { atLeast: 2 });

step("@ in the message box");
// A scripted model stands in for an LLM (dev-only hook), so the panel opens on the chat.
await page.evaluate(() => { window.__gcAssistantScript = []; });
await shell.palette(page, "Assistant");
const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
await composer.waitFor();
await composer.click();
await composer.pressSequentially("fillet the top edges of @");
const list = page.getByRole("listbox", { name: "Refer to" });
await list.waitFor();
result.listAtEmpty = (await list.getByRole("option").allInnerTexts()).map((s) => s.replace(/\s+/g, " ").trim());
await shot(page, "mentions-01-list");
await composer.pressSequentially("Part");
await waitUntil(async () => (await list.getByRole("option").count()) === 2, { message: "two parts listed" });
await composer.press("ArrowDown");
await composer.press("Enter");
await composer.pressSequentially("only");
result.text = await composer.inputValue();
assert(result.text === "fillet the top edges of @Part 2 only", "Part 2 inserted", result.text);
const chips = page.locator(".ai-at-chip");
assert((await chips.count()) === 1 && /Part 2/.test(await chips.first().innerText()), "the chip shows the reference");
await shot(page, "mentions-02-chip");

step("the model gets the exact ref");
await page.evaluate(() => { window.__gcAssistantScript = [{ say: "Which radius?" }]; window.__gcAssistantSeen = []; });
await composer.press("Control+Enter");
await waitUntil(async () => (await page.evaluate(() => window.__gcAssistantSeen?.length ?? 0)) > 0, { message: "the request" });
const seen = await page.evaluate(() => window.__gcAssistantSeen.at(-1));
result.seen = seen;
assert(/<references>[\s\S]*@Part 2 = body:[^\s]+ \(part\)[\s\S]*<\/references>/.test(seen), "a <references> block with Part 2's ref", seen);
await waitUntil(async () => !(await panel.locator(".ai-live").count()), { timeout: 30000, message: "the reply" });

step("a feature selected in the tree comes first");
await page.locator(".tree li.feat", { hasText: "Extrude 1" }).first().click();
await composer.click();
await composer.pressSequentially("@");
await list.waitFor();
const first = (await list.getByRole("option").first().innerText()).replace(/\s+/g, " ").trim();
result.selectedFirst = first;
assert(/^Extrude 1/.test(first), "the selected feature leads the list", first);
await composer.press("Escape");
assert(!(await list.isVisible().catch(() => false)), "Escape closes the list, not the panel");
await composer.fill("");

step("Ask assistant on a feature row names it with @");
await page.locator(".tree li.feat", { hasText: "Extrude 2" }).first().click({ button: "right" });
await page.getByRole("menuitem", { name: /^Ask assistant/ }).click().catch(async () => {
  await page.getByRole("menuitem", { name: /Ask AI about this item/ }).hover();
  await page.getByRole("menuitem", { name: /Ask your own question/ }).click();
});
await waitUntil(async () => /@Extrude 2/.test(await composer.inputValue()), { message: "@Extrude 2 in the message" });
result.asked = await composer.inputValue();
assert(result.asked.trim() === "@Extrude 2", "the feature by its own name", result.asked);
await shot(page, "mentions-03-ask");
await finish(browser, result);
