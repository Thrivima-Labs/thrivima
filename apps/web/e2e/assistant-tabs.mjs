// @e2e-modes: local
// E2E: each Component has its own Assistant. A new Component opens on an empty chat with no thinking from
// another; a request keeps running when its Component is left (marked on its tab), its reply lands in its own
// chat and never in another's, a notice says when it finished out of sight, and coming back mid-request shows
// it still working.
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
const notice = (text) => page.locator(".ui-toast").filter({ hasText: text });
// The rail's Assistant button (the palette's "Assistant" also finds the Learn guide of that name).
const openAssistant = async () => {
  await page.waitForTimeout(800);
  if (await composer.isVisible().catch(() => false)) return;
  const button = page.getByRole("button", { name: "Assistant", exact: true }).first();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await composer.waitFor();
};

step("Component 1: a finished chat");
await shell.start(page, url);
// A configured (never called) model keeps the message box; each request runs the pending script instead.
await page.evaluate(() => localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "http://127.0.0.1:9", model: "mock-model", apiKey: "sk-e2e" })));
await shell.newDocument(page);
await page.evaluate(() => { window.__gcAssistantScript = [{ say: "Hello from Component 1." }]; });
await openAssistant();
await composer.fill("hi one");
await composer.press("Control+Enter");
await waitUntil(async () => (await replies()).some((t) => /Component 1/.test(t)), { timeout: 20000, message: "the reply in Component 1" });

step("Component 1: a slow request still thinking");
await page.evaluate(() => { window.__gcAssistantScript = [{ wait: 8000, say: "Late reply for Component 1." }]; });
await composer.fill("think slowly");
await composer.press("Control+Enter");
await panel.locator(".ai-live").waitFor({ timeout: 5000 });
await shot(page, "c1-thinking");

step("Component 2: a new chat, nothing carried over, Component 1 still marked as working");
await shell.addTab(page, "Component");
await page.locator(".tab", { hasText: "Component 2" }).first().waitFor();
await openAssistant();
const live2 = await panel.locator(".ai-live").count();
const u2 = await users(), r2 = await replies();
const draft2 = await composer.inputValue();
const marked1 = await aiMark("Component 1").count();
await shot(page, "c2-fresh");
assert(live2 === 0, "Component 2 shows no thinking from Component 1", live2);
assert(u2.length === 0 && r2.length === 0, "Component 2 opens on an empty chat", { u2, r2 });
assert(draft2 === "", "Component 2's message box is empty", draft2);
assert(marked1 > 0, "Component 1's tab is marked while its request runs", marked1);

step("Component 2: its own chat while Component 1 keeps working");
await page.evaluate(() => { window.__gcAssistantScript = [{ say: "Hello from Component 2." }]; });
await composer.fill("hi two");
await composer.press("Control+Enter");
await waitUntil(async () => (await replies()).some((t) => /Component 2/.test(t)), { timeout: 20000, message: "the reply in Component 2" });
await notice("Assistant finished in Component 1").first().waitFor({ timeout: 15000 });
await shot(page, "c2-notice");
const r2b = await replies();
assert(!r2b.some((t) => /Late reply/.test(t)), "Component 1's request never lands in Component 2's chat", r2b);
await waitUntil(async () => (await aiMark("Component 1").count()) === 0, { timeout: 5000, message: "Component 1's mark goes when its request ends" });

step("back to Component 1: its own chat, with the reply that finished while it was away");
await shell.openElementTab(page, "Component 1");
await openAssistant();
const u1 = await users(), r1 = await replies();
await shot(page, "c1-back");
assert(u1.some((t) => /hi one/.test(t)) && u1.some((t) => /think slowly/.test(t)) && !u1.some((t) => /hi two/.test(t)), "Component 1 keeps its own messages", u1);
assert(r1.some((t) => /Late reply for Component 1/.test(t)), "the request kept running when Component 1 was left, and its reply is here", r1);
assert(!r1.some((t) => /Component 2/.test(t)), "Component 1 has none of Component 2's replies", r1);

step("leave Component 1 mid-request and come back: it is still working, then answers");
await page.evaluate(() => { window.__gcAssistantScript = [{ wait: 6000, say: "Second late reply." }]; });
await composer.fill("another slow one");
await composer.press("Control+Enter");
await panel.locator(".ai-live").waitFor({ timeout: 5000 });
await shell.openElementTab(page, "Component 2");
await openAssistant();
await shell.openElementTab(page, "Component 1");
await openAssistant();
const liveBack = await panel.locator(".ai-live").count();
await shot(page, "c1-still-working");
assert(liveBack === 1, "coming back mid-request shows it still working", liveBack);
await waitUntil(async () => (await replies()).some((t) => /Second late reply/.test(t)), { timeout: 15000, message: "the second reply in Component 1" });

step("a change made while its Component is closed goes into that Component, not the open one");
await page.evaluate(() => {
  window.__gcAssistantScript = [
    { wait: 5000, calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Background sketch", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 30, height: 20, fixed: true }] } }] },
    { say: "Sketched it while you were away." },
  ];
});
await composer.fill("sketch a rectangle on Top");
await composer.press("Control+Enter");
await panel.locator(".ai-live").waitFor({ timeout: 5000 });
await shell.openElementTab(page, "Component 2");
// Off the toasts: their timers pause under the pointer, and an older notice would linger.
await page.mouse.move(600, 400);
const endNotice = notice("Sketched it while you were away").last();
await endNotice.waitFor({ timeout: 20000 });
const noticeText = (await endNotice.innerText()).replace(/\s+/g, " ");
assert(/Assistant finished in Component 1/.test(noticeText), "the notice says Component 1 finished and what changed", noticeText);
const tree2 = await ps.treeFeatures(page);
await shot(page, "c2-after-background-change");
assert(!tree2.includes("Background sketch"), "the open Component is left alone", tree2);
await shell.openElementTab(page, "Component 1");
await waitUntil(async () => (await ps.treeFeatures(page)).includes("Background sketch"), { timeout: 10000, message: "the sketch in Component 1" });
const tree1 = await ps.treeFeatures(page);
await shot(page, "c1-background-change");
assert(tree1.includes("Background sketch"), "the sketch was made in Component 1", tree1);

await finish(browser, { u1, r1, u2, r2b, tree1, tree2, noticeText });
