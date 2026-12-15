// The model picker beside Send: it names the model and whose key a message uses, offers only models
// with a key, and switching providers keeps the key of the one left behind.
// Usage: node apps/web/e2e/model-picker.mjs <url> <out dir>
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("a document, with a DeepSeek key in use and an Anthropic key set aside");
const { mode } = await shell.start(page, url);
// Before the document opens: the Assistant panel reads its settings when it mounts.
await page.evaluate(() => {
  localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "https://api.deepseek.com", model: "deepseek-chat", apiKey: "sk-deep-test" }));
  localStorage.setItem("graphicad.pref.ai.keys", JSON.stringify({ anthropic: "sk-ant-test" }));
});
await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);
const picker = page.getByRole("combobox", { name: "Model the message goes to" });
if (!(await picker.isVisible().catch(() => false))) await shell.palette(page, "Assistant");
await picker.waitFor();
assert((await picker.innerText()).trim() === "DeepSeek · browser key", "the picker names the model and whose key it uses", await picker.innerText());
const tip = await page.locator(".ai-model-row").getAttribute("title");
assert(tip === "Messages go to deepseek-chat, using the key typed into this browser.", "and says whose key it uses", tip);
await shot(page, "picker-closed", { clip: await page.locator(".ai-composer").boundingBox() });

step("the list: models with a key, and a way to set up another");
await picker.click();
const options = await page.getByRole("option").allInnerTexts();
assert(options.includes("Claude Sonnet 5.5 · browser key"), "Claude is offered with the key set aside", options);
assert(!options.some((o) => o.startsWith("GPT-4o")), "OpenAI has no key, so it is not offered", options);
assert(options.at(-1) === "Set up another model…", "the last row sets up another", options);
await shot(page, "picker-open");

step("switch to Claude Sonnet: its key comes back, DeepSeek's is set aside");
await page.getByRole("option", { name: "Claude Sonnet 5.5 · browser key" }).click();
const stored = await page.evaluate(() => ({ ai: JSON.parse(localStorage.getItem("graphicad.pref.ai") ?? "{}"), keys: JSON.parse(localStorage.getItem("graphicad.pref.ai.keys") ?? "{}") }));
assert(stored.ai.model === "claude-sonnet-5-5" && stored.ai.apiKey === "sk-ant-test", "Claude runs with its own key", stored.ai);
assert(stored.keys.deepseek === "sk-deep-test" && !stored.keys.anthropic, "DeepSeek's key waits for it", stored.keys);
assert((await picker.innerText()).trim() === "Claude Sonnet 5.5 · browser key", "the picker shows the new model", await picker.innerText());
await shot(page, "picker-switched", { clip: await page.locator(".ai-composer").boundingBox() });

step("Set up another model opens the settings");
await picker.click();
await page.getByRole("option", { name: "Set up another model…" }).click();
await page.locator(".ai-settings").first().waitFor();
await shot(page, "picker-setup");

await finish(browser);
