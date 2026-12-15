// E2E: Generate image from the part's right-click menu, and pictures asked for in the chat (ai/ads).
//   Server mode: a solid needs the server. A block; right-click it → Generate image: the Assistant opens on a card
//   of four pictures. window.__gcAdFake makes each picture the part's own render, so no Gemini key and no network.
//   - All four arrive, each with its style's name.
//   - Clicking one opens it large in the chat; Download saves it as a PNG; "See all 4" goes back to the grid.
//   - A picture described under the card is one more card of one picture, titled with the description.
//   - The assistant's generate_image tool (a scripted model in place of an LLM) makes a card from the chat.
// @e2e-modes: server
// @e2e-timeout: 300
// Usage: node e2e/advertise.mjs [url] [outDir]
import { args, assert, download, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("advertise: skipped (needs a server for solids)");
  await finish(browser, result);
}

step("1 a block");
await shell.register(page, url);
await shell.newDocument(page);
await page.keyboard.press("Escape");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
if (!/region 1/.test(await page.locator(".feature-dialog").first().innerText())) await vp.clickAt(page, 0, 0);
await ps.setParam(page, "depth", "12 mm");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });
await ps.waitIdle(page);

step("2 right-click the part → Generate image: four pictures in the Assistant");
await page.evaluate(() => {
  window.__gcAdFake = true;
  // Step 5's scripted model, handed over before the panel opens so it shows the message box (no key here).
  window.__gcAssistantScript = [
    { calls: [{ name: "generate_image", args: { prompt: "in a sunny workshop" } }] },
    { say: "Your picture is coming in the chat." },
  ];
});
const box = await page.locator(".studio-view canvas").first().boundingBox();
// Inside the block, so the point on screen is on the part whichever way the camera looks.
const [s] = await page.evaluate(async (p) => (await import("/src/viewport/dev/probe.ts")).project([p]), [0, 0, 6]);
await page.mouse.click(box.x + s.x, box.y + s.y, { button: "right" });
await page.getByRole("menuitem", { name: "Generate image" }).click();
const card = page.locator("section.ai-ad").first();
await card.waitFor({ timeout: 20000 });
const picks = card.locator(".ai-ad-pick");
await picks.nth(3).waitFor({ timeout: 30000 });
result.head = await card.locator(".ai-ad-head").innerText();
result.labels = await card.locator(".ai-ad-tile-label").allInnerTexts();
result.pictures = await picks.count();
assert(result.pictures === 4, "four pictures arrive", result.pictures);
assert(result.labels.join("|") === "Main listing|Lifestyle|Close-up|Size and scale", "each picture has its style's name", result.labels);
await shot(page, "ad-01-four");

step("3 open one, download it, back to all four");
await card.getByRole("button", { name: "Open the Lifestyle image" }).click();
await card.locator("img.ai-ad-big").waitFor();
result.download = await download(page, () => card.getByRole("button", { name: "Download" }).click());
assert(/ - Lifestyle\.png$/.test(result.download.suggested) && result.download.bytes > 1000, "Download saves the picture as a PNG", result.download);
await shot(page, "ad-02-open");
await card.getByRole("button", { name: "See all 4" }).click();
await picks.nth(3).waitFor();
assert((await card.locator("img.ai-ad-big").count()) === 0, "See all 4 shows the grid again");

step("4 describe a picture under the card: one picture of that");
await card.getByRole("textbox", { name: /Describe a picture/ }).fill("on an oak desk at sunset");
await card.getByRole("button", { name: "Generate", exact: true }).click();
const custom = page.locator("section.ai-ad").nth(1);
await custom.locator(".ai-ad-pick").first().waitFor({ timeout: 30000 });
result.customHead = await custom.locator(".ai-ad-head").innerText();
result.customTiles = await custom.locator(".ai-ad-tile").count();
assert(/on an oak desk at sunset/.test(result.customHead) && result.customTiles === 1, "a described picture is one tile, titled with the words", result);
await shot(page, "ad-03-described");

step("5 ask for a picture in the chat: the assistant's generate_image tool");
const box2 = page.getByRole("textbox", { name: "Message the assistant" });
await box2.fill("Show it in a sunny workshop");
await box2.press("Control+Enter");
const fromChat = page.locator("section.ai-ad").nth(2);
await fromChat.locator(".ai-ad-pick").first().waitFor({ timeout: 60000 });
result.chatHead = await fromChat.locator(".ai-ad-head").innerText();
assert(/sunny workshop/.test(result.chatHead), "the tool's picture arrives in the chat", result.chatHead);
await shot(page, "ad-04-from-chat");

await finish(browser, result);
