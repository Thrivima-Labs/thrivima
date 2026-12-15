// OpenRouter on a key typed into this browser (local mode, no Thrivima server): the picker says the message
// goes through OpenRouter on whose key, the request goes to openrouter.ai with the key as a bearer token and
// the app's attribution, and the setup offers OpenRouter's model list. openrouter.ai is mocked: nothing
// leaves the machine and no real key is needed.
// Usage: node apps/web/e2e/openrouter.mjs <url> <out dir>  (Vite with no gc-server behind /api)
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const KEY = "sk-or-v1-e2e0123456789abcdef0123456789abcdef";
const { url } = args();
// openrouter.ai is answered by the route below, so requests to it are expected.
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 }, alsoHosts: ["openrouter.ai"] });

const chats = [];
const lists = [];
await page.route("https://openrouter.ai/**", async (route) => {
  const req = route.request();
  const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
  if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
  if (req.url().includes("/models")) {
    lists.push({ url: req.url(), headers: req.headers() });
    return route.fulfill({ status: 200, headers: { ...cors, "content-type": "application/json" }, body: JSON.stringify({ data: [{ id: "anthropic/claude-sonnet-5.5", name: "Anthropic: Claude Sonnet 5.5" }, { id: "openai/gpt-5.5", name: "OpenAI: GPT-5.5" }] }) });
  }
  chats.push({ url: req.url(), headers: req.headers(), body: req.postDataJSON() });
  const chunk = (o) => `data: ${JSON.stringify(o)}\n\n`;
  return route.fulfill({
    status: 200,
    headers: { ...cors, "content-type": "text/event-stream" },
    body: ": OPENROUTER PROCESSING\n\n" + chunk({ choices: [{ index: 0, delta: { content: "Hello from OpenRouter." } }] }) + chunk({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 4 } }) + "data: [DONE]\n\n",
  });
});

step("a document, with OpenRouter and a key in this browser");
const { mode } = await shell.start(page, url);
assert(mode === "local", "no Thrivima server: the browser calls OpenRouter itself", mode);
await page.evaluate((key) => {
  localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "https://openrouter.ai/api/v1", model: "openai/gpt-5.5", apiKey: key }));
}, KEY);
await shell.newDocument(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);
const picker = page.getByRole("combobox", { name: "Model the message goes to" });
if (!(await picker.isVisible().catch(() => false))) await shell.palette(page, "Assistant");
await picker.waitFor();
assert((await picker.innerText()).trim() === "openai/gpt-5.5 via OpenRouter · browser key", "the picker names the model, OpenRouter and whose key", await picker.innerText());
const tip = await page.locator(".ai-model-row").getAttribute("title");
assert(tip === "Messages go to openai/gpt-5.5, through OpenRouter, using the key typed into this browser.", "and the tooltip says so in full", tip);
await shot(page, "openrouter-picker", { clip: await page.locator(".ai-composer").boundingBox() });

step("a message goes to openrouter.ai with the key as a bearer token and the app's attribution");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
await composer.fill("Say hello");
await composer.press("Control+Enter");
await waitUntil(async () => chats.length > 0, { timeout: 60000, message: "a request to OpenRouter" });
await page.getByText("Hello from OpenRouter.").first().waitFor({ timeout: 30000 });
const c = chats[0];
assert(c.url === "https://openrouter.ai/api/v1/chat/completions", "the chat completions URL", c.url);
assert(!c.url.includes(KEY), "no key in the URL", c.url);
assert(c.headers.authorization === `Bearer ${KEY}`, "the key as a bearer token", c.headers.authorization?.slice(0, 16));
assert(c.headers["http-referer"] === new URL(url).origin, "HTTP-Referer is the app's origin", c.headers["http-referer"]);
assert(c.headers["x-title"] === "Thrivima" && c.headers["x-openrouter-title"] === "Thrivima", "the app's name", [c.headers["x-title"], c.headers["x-openrouter-title"]]);
assert(c.body.model === "openai/gpt-5.5" && c.body.stream === true && Array.isArray(c.body.tools) && c.body.tools.length > 0, "the model id, streaming and the tools", { model: c.body.model, stream: c.body.stream, tools: c.body.tools?.length });
await shot(page, "openrouter-answer");

step("the setup offers OpenRouter's models, fetched without the key");
await picker.click();
await page.getByRole("option", { name: "Set up another model…" }).click();
// An input with suggestions is a combobox.
const model = page.locator(".ai-setup").getByRole("combobox", { name: "Model" }).first();
await model.waitFor({ state: "attached" });
await model.scrollIntoViewIfNeeded();
assert((await model.inputValue()) === "openai/gpt-5.5", "the model field shows the model in use", await model.inputValue());
await waitUntil(async () => lists.length > 0, { timeout: 20000, message: "the model list" });
assert(lists[0].url === "https://openrouter.ai/api/v1/models?supported_parameters=tools", "only models that take tools", lists[0].url);
assert(!lists[0].headers.authorization, "no key with the list", lists[0].headers.authorization);
const options = await page.locator("datalist option").evaluateAll((os) => os.map((o) => o.value));
assert(options.includes("anthropic/claude-sonnet-5.5") && options.includes("openai/gpt-5.5"), "the list's ids are offered", options);
assert(await page.getByRole("link", { name: /Get a key at OpenRouter/ }).count() === 0, "no key link: a key is set", null);
await shot(page, "openrouter-setup");

await finish(browser);
