// @e2e-modes: local server
// E2E: a running request survives leaving its document.
//   1. After the model says a sentence, the panel still shows that it is thinking.
//   2. Leaving the document mid-run and coming back: with a server the run finishes meanwhile and all of it is there,
//      as one history entry; in a browser-only document the steps that had finished are there.
//   3. Reloading the page mid-run keeps the finished steps.
// Usage: node e2e/assistant-leave.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page } = await launch();
const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
const openAssistant = async () => {
  await page.waitForTimeout(800);
  if (await composer.isVisible().catch(() => false)) return;
  const button = page.getByRole("button", { name: "Assistant", exact: true }).first();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await composer.waitFor();
};
const sketch = (name, x) => ({ name: "create_sketch", args: { plane: "plane:top", name, entities: [{ type: "circle", id: "c", center: [x, 0], diameter: 8, fixed: true }] } });
const ask = async (prompt, script) => {
  await page.evaluate((s) => { window.__gcAssistantScript = s; }, script);
  await composer.fill(prompt);
  await composer.press("Control+Enter");
};
const has = async (name) => (await ps.treeFeatures(page)).includes(name);

step("a sentence, then thinking");
const { mode } = await shell.start(page, url);
const server = mode === "server";
await page.evaluate(() => localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "http://127.0.0.1:9", model: "mock-model", apiKey: "sk-e2e" })));
const doc = await shell.newDocument(page);
if (server) await shell.waitLive(page);
await openAssistant();
await ask("Two circles", [
  { say: "First one circle, then the other.", calls: [sketch("Circle A", 0)] },
  { wait: 5000, calls: [sketch("Circle B", 30)] },
  { say: "Both circles are drawn." },
]);
await panel.locator(".ai-live .ai-step--ok").first().waitFor({ timeout: 20000 });
await page.waitForTimeout(2200);
const line = await panel.locator(".ai-live").innerText();
assert(/Thinking/.test(line), "the panel says it is thinking after the sentence", line);
await shot(page, "leave-thinking");

step("leave the document mid-run");
await page.evaluate(() => { location.hash = "#/"; });
await page.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 15000 });
await page.waitForTimeout(server ? 7000 : 500);
await shot(page, "leave-dashboard");
await shell.openDocument(page, url, doc);
await ps.waitIdle(page);
await waitUntil(() => has("Circle A"), { timeout: 15000, message: "the first circle" });
if (server) await waitUntil(() => has("Circle B"), { timeout: 15000, message: "the circle drawn while away" });
await openAssistant();
const chat = await panel.innerText();
assert(server ? /Both circles are drawn/.test(chat) : /steps that finished are kept/.test(chat), "the chat says how it ended", chat.slice(0, 600));
await shot(page, "leave-back");

step("back before it ends: the run is still going");
if (server) {
  await ask("Two more", [
    { calls: [sketch("Circle C", 60)] },
    { wait: 9000, calls: [sketch("Circle D", 90)] },
    { say: "Four now." },
  ]);
  await panel.locator(".ai-live .ai-step--ok").first().waitFor({ timeout: 20000 });
  await page.evaluate(() => { location.hash = "#/"; });
  await page.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 15000 });
  await shell.openDocument(page, url, doc);
  await openAssistant();
  assert((await panel.locator(".ai-live").count()) === 1, "the live run is in the panel again");
  await waitUntil(() => has("Circle D"), { timeout: 25000, message: "the last circle" });
  assert(await has("Circle C"), "with the one before it");
}

step("reload mid-run");
await ask("One more", [{ calls: [sketch("Circle E", 120)] }, { wait: 20000, say: "never" }]);
await panel.locator(".ai-live .ai-step--ok").first().waitFor({ timeout: 20000 });
await page.reload();
await ps.waitIdle(page);
await waitUntil(() => has("Circle E"), { timeout: 15000, message: "the finished step after the reload" });
await finish(browser);
