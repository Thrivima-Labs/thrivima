// @e2e-modes: server
// E2E: the Assistant keeps every chat of a document item. New chat starts another; History lists them,
// reopens an old one and the user carries on in it; the list outlasts a reload and comes back from the
// account when this browser forgets it. @ also finds the user's other documents, and the assistant reads
// one (find_documents, read_document).
// Usage: node e2e/assistant-history.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page } = await launch();
const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
const replies = () => panel.locator(".ai-msg--assistant:not(.ai-live)").allInnerTexts();
const users = () => panel.locator(".ai-msg--user").allInnerTexts();
const historyButton = () => panel.getByRole("button", { name: "Chat history" });
const rows = () => page.locator(".ai-history-row");
const openAssistant = async () => {
  await page.waitForTimeout(800);
  if (await composer.isVisible().catch(() => false)) return;
  const button = page.getByRole("button", { name: "Assistant", exact: true }).first();
  if ((await button.getAttribute("aria-expanded")) !== "true") await button.click();
  await composer.waitFor();
};
const ask = async (text, script) => {
  await page.evaluate((s) => { window.__gcAssistantScript = s; }, script);
  await composer.fill(text);
  await composer.press("Control+Enter");
  const last = script.at(-1).say;
  await waitUntil(async () => (await replies()).some((t) => t.includes(last)), { timeout: 20000, message: `the reply "${last}"` });
};

step("an account with two documents");
await shell.register(page, url, { prefix: "hist" });
const me = await (await page.request.get(`${url}api/auth/me`)).json();
const project = await (await page.request.post(`${url}api/projects`, { data: { org_id: me.orgs[0].id, name: "My designs" } })).json();
const gear = await (await page.request.post(`${url}api/documents`, { data: { project_id: project.id, name: "Gearbox", template: "part_studio" } })).json();
const docId = await shell.newDocument(page);
await shell.waitLive(page);
await page.evaluate(() => localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "http://127.0.0.1:9", model: "mock-model", apiKey: "sk-e2e" })));
await openAssistant();
assert(await historyButton().isDisabled(), "History is off before the first chat", null);

step("two chats about the same Component");
await ask("first question", [{ say: "Answer one." }]);
await panel.getByRole("button", { name: "New chat" }).click();
await waitUntil(async () => (await users()).length === 0, { message: "a new, empty chat" });
await ask("second question", [{ say: "Answer two." }]);
await historyButton().click();
await rows().first().waitFor();
const listed = await rows().allInnerTexts();
await shot(page, "h1-history");
assert(listed.length === 2, "History lists both chats", listed);
assert(/second question/.test(listed[0]) && /open/.test(listed[0]) && /first question/.test(listed[1]), "newest first, the open one marked", listed);

step("reopen the first chat and carry on in it");
await rows().nth(1).locator(".ai-history-pick").click();
await waitUntil(async () => (await replies()).some((t) => t.includes("Answer one.")), { message: "the first chat shown" });
assert(!(await replies()).some((t) => t.includes("Answer two.")), "only the first chat's messages", await replies());
await ask("follow up on that", [{ say: "Follow-up answer." }]);
const u = await users();
assert(u.length === 2 && /first question/.test(u[0]) && /follow up/.test(u[1]), "the follow-up joins the first chat", u);

step("a reload opens the same chat");
await page.waitForTimeout(1600); // the account copy is saved a moment after the last change
await page.reload();
await shell.waitLive(page);
await openAssistant();
await waitUntil(async () => (await replies()).some((t) => t.includes("Follow-up answer.")), { message: "the open chat after a reload" });

step("another browser: the chats come back from the account");
await page.evaluate(() => {
  for (const k of Object.keys(localStorage)) if (k.startsWith("graphicad.ai.")) localStorage.removeItem(k);
});
await page.reload();
await shell.waitLive(page);
await openAssistant();
await historyButton().click();
await waitUntil(async () => (await rows().count()) === 2, { message: "both chats listed from the account" });
await rows().filter({ hasText: "first question" }).locator(".ai-history-pick").click();
await waitUntil(async () => (await replies()).some((t) => t.includes("Follow-up answer.")), { message: "the first chat fetched from the account" });
await shot(page, "h2-from-account");

step("@ finds another document's Components");
await composer.fill("");
await composer.pressSequentially("copy the hinge from @Gear");
const option = page.getByRole("option", { name: /Gearbox › Component 1/ });
await option.waitFor({ timeout: 10000 });
await shot(page, "h3-at-documents");
await option.click();
const draft = await composer.inputValue();
assert(draft.includes("@Gearbox › Component 1"), "the mention is in the message", draft);

step("the assistant finds and reads the other document");
await ask(draft, [
  { calls: [{ name: "find_documents", args: { query: "Gearbox" } }] },
  { calls: [{ name: "read_document", args: { document: "${0.documents.0.id}", tab: "Component 1" } }] },
  { say: "Gearbox has one Component." },
]);
const steps = await panel.locator(".ai-msg--assistant").last().innerText();
await shot(page, "h4-read-other");
assert(!/error|failed/i.test(steps), "both tools ran", steps);
assert(gear.id && gear.id !== docId, "two documents", { gear: gear.id, docId });

await finish(browser);
