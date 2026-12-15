// E2E: the canvas shows the Assistant's work while the request runs, not only when it ends,
// and still shows it after the Component is left and opened again mid-request (a request
// outlives the component it started in; its preview must not stay behind with that one).
// The part is light grey on a dark canvas: the share of light pixels says whether it is drawn.
// Also: scrolling the chat up while a request works stays where the reader put it.
// @e2e-modes: server
// Usage: node e2e/assistant-preview.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as vp from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
const staged = () => panel.locator(".ai-live .ai-step--ok").count();

/** Share of the canvas's pixels that are light grey (a part), from a screenshot. */
async function partShare() {
  const png = await vp.canvas(page).screenshot();
  return page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const d = g.getImageData(0, 0, c.width, c.height).data;
    let light = 0;
    for (let i = 0; i < d.length; i += 4) {
      const [r, gr, b] = [d[i], d[i + 1], d[i + 2]];
      if (r > 140 && gr > 140 && b > 140 && Math.max(r, gr, b) - Math.min(r, gr, b) < 60) light++;
    }
    return light / (d.length / 4);
  }, png.toString("base64"));
}

step("new document, the Assistant on a scripted model");
const { mode } = await shell.start(page, url);
assert(mode === "server", "this check needs a server (solids)", mode);
// A configured (never called) model keeps the message box; each request runs the pending script instead.
await page.evaluate(() => localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "http://127.0.0.1:9", model: "mock-model", apiKey: "sk-e2e" })));
await shell.newDocument(page);
await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);
await shell.palette(page, "Assistant");
await composer.waitFor();
const empty = await partShare();

step("a slow request: the plate shows while the Assistant still works");
await page.evaluate(() => {
  window.__gcAssistantScript = [
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } }] },
    { wait: 15000, say: "Added **Plate**." },
  ];
});
await composer.fill("a plate, slowly");
await composer.press("Control+Enter");
await waitUntil(async () => (await staged()) >= 2, { timeout: 60000, message: "the plate staged" });
await waitUntil(async () => (await partShare()) > empty + 0.03, { timeout: 10000, message: "the plate drawn mid-request" });
const during = await partShare();
await shot(page, "mid-request");
assert(await panel.locator(".ai-live").count(), "the request is still running");

step("leave the Component and come back mid-request: the plate is still drawn");
await shell.addTab(page, "Component");
await page.locator(".tab", { hasText: "Component 2" }).first().waitFor();
await page.waitForTimeout(800);
await page.locator(".tab", { hasText: "Component 1" }).first().click();
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);
await page.waitForTimeout(1500);
assert(await panel.locator(".ai-live").count(), "the request is still running after the round trip");
const back = await partShare();
await shot(page, "back-mid-request");
assert(back > empty + 0.03, "the preview survives leaving the Component", { empty, during, back });

step("the request ends: the committed plate replaces the preview");
await waitUntil(async () => !(await panel.locator(".ai-live").count()), { timeout: 60000, message: "the request to end" });
await ps.bodies(page, { atLeast: 1 });
assert((await partShare()) > empty + 0.03, "the plate stays on screen");
await shot(page, "done");

step("scrolled up while the Assistant works: the chat stays put");
const log = panel.locator(".ai-log");
const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1} of a long answer.`).join("\n\n");
await page.evaluate((text) => { window.__gcAssistantScript = [{ say: text }]; }, long);
await composer.fill("a long answer");
await composer.press("Control+Enter");
await waitUntil(async () => !(await panel.locator(".ai-live").count()) && (await log.evaluate((el) => el.scrollHeight > el.clientHeight + 200)), { timeout: 30000, message: "a chat long enough to scroll" });
await page.evaluate(() => {
  window.__gcAssistantScript = [
    { wait: 1500, calls: [{ name: "list_features" }] },
    { wait: 1500, calls: [{ name: "list_features" }] },
    { wait: 1500, say: "Done looking." },
  ];
});
await composer.fill("look around, slowly");
await composer.press("Control+Enter");
await panel.locator(".ai-live").waitFor({ timeout: 10000 });
await log.evaluate((el) => { el.scrollTop = 0; el.dispatchEvent(new Event("scroll")); });
await waitUntil(async () => (await panel.locator(".ai-live .ai-step").count()) >= 2, { timeout: 30000, message: "new steps while scrolled up" });
const top = await log.evaluate((el) => el.scrollTop);
assert(top < 40, "new steps do not pull the chat down while the reader is scrolled up", top);
await waitUntil(async () => !(await panel.locator(".ai-live").count()), { timeout: 30000, message: "the request to end" });
await composer.fill("hello");
await page.evaluate(() => { window.__gcAssistantScript = [{ say: "Hi." }]; });
await composer.press("Control+Enter");
await waitUntil(async () => (await log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)) < 40, { timeout: 15000, message: "a new message brings the chat to the bottom" });

await finish(browser);
