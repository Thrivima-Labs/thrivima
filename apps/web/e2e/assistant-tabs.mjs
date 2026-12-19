// @e2e-modes: local
// E2E: one continuous Assistant conversation across the whole document. Switching from Component 1 to
// Component 2 keeps the same chat history and running request, and the Assistant can model in Component 2
// from Component 1 using work_in_component.
// Usage: node e2e/assistant-tabs.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page } = await launch();
const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
const replies = () => panel.locator(".ai-msg--assistant:not(.ai-live)").allInnerTexts();
const users = () => panel.locator(".ai-msg--user").allInnerTexts();
const aiMark = (name) => page.locator(".tab").filter({ hasText: name }).locator(".sh-etab-chip.is-ai");
const openAssistant = async () => {
  await page.waitForTimeout(800);
  if (await composer.isVisible().catch(() => false)) return;
  const button = page.getByRole("button", { name: "Assistant", exact: true }).first();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await composer.waitFor();
};

step("Component 1: a finished chat");
await shell.start(page, url);
await page.evaluate(() => localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "http://127.0.0.1:9", model: "mock-model", apiKey: "sk-e2e" })));
await shell.newDocument(page);
await page.evaluate(() => { window.__gcAssistantScript = [{ say: "Hello from Component 1." }]; });
await openAssistant();
await composer.fill("hi one");
await composer.press("Control+Enter");
await waitUntil(async () => (await replies()).some((t) => /Component 1/.test(t)), { timeout: 20000, message: "the reply in Component 1" });

step("Component 1: a slow request still thinking");
await page.evaluate(() => { window.__gcAssistantScript = [{ wait: 6000, say: "Continued reply across tabs." }]; });
await composer.fill("think across tabs");
await composer.press("Control+Enter");
await panel.locator(".ai-live").waitFor({ timeout: 5000 });
await shot(page, "c1-thinking");

step("Component 2: same continuous chat and live run stay visible");
await shell.addTab(page, "Component");
await page.locator(".tab", { hasText: "Component 2" }).first().waitFor();
await openAssistant();
const live2 = await panel.locator(".ai-live").count();
const u2 = await users();
const r2 = await replies();
const marked1 = await aiMark("Component 1").count();
await shot(page, "c2-continuous");
assert(u2.some((t) => /hi one/.test(t)), "Component 2 sees Component 1's user messages", u2);
assert(r2.some((t) => /Hello from Component 1/.test(t)), "Component 2 sees Component 1's replies", r2);
assert(live2 === 1, "the running request remains live across tab switches", live2);
assert(marked1 > 0, "Component 1's tab stays marked while its request runs", marked1);
await waitUntil(async () => (await replies()).some((t) => /Continued reply across tabs/.test(t)), { timeout: 15000, message: "the continued reply" });

step("from Component 1: work_in_component models in Component 2 without switching tabs");
await shell.openElementTab(page, "Component 1");
await openAssistant();
await page.evaluate(() => {
  window.__gcAssistantScript = [
    { calls: [{ name: "work_in_component", args: { component: "Component 2" } }] },
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Cross tab sketch", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 30, height: 20, fixed: true }] } }] },
    { say: "Sketched in Component 2 from Component 1." },
  ];
});
await composer.fill("sketch a rectangle in Component 2");
await composer.press("Control+Enter");
await waitUntil(async () => (await replies()).some((t) => /Sketched in Component 2/.test(t)), { timeout: 20000, message: "cross-tab reply" });
const tree1 = await ps.treeFeatures(page);
assert(!tree1.includes("Cross tab sketch"), "Component 1 is left alone", tree1);
await shell.openElementTab(page, "Component 2");
await waitUntil(async () => (await ps.treeFeatures(page)).includes("Cross tab sketch"), { timeout: 10000, message: "sketch in Component 2" });
const tree2 = await ps.treeFeatures(page);
await shot(page, "c2-cross-tab-sketch");
assert(tree2.includes("Cross tab sketch"), "the sketch landed in Component 2", tree2);

await finish(browser, { u2, r2, tree1, tree2 });
