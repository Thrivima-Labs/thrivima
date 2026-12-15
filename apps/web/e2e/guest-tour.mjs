// E2E (server mode): the guest tour. "Continue as guest", Walk me through: a
// new document, variables, the desk organizer built as a feature tree (sketches,
// extrudes, fillet, shell), the width changed (Do it for me, as Talk would), the
// AI images (or their refusal
// on a server without a Gemini key), the RD-12 robot dog trotting in its
// published assembly, and a new document at the end.
// Usage: node e2e/guest-tour.mjs [url] [outDir]   (TOUR_ROBOT=<doc>/<tab> points at a test server's copy)
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
const { url } = args();
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const card = page.locator(".tour-card");
const done = () => page.locator(".tour-dots li[data-state='done']").count();
const failed = () => page.locator(".tour-dots li[data-state='failed']").count();
const waitStep = async (n, timeout = 120000) => waitUntil(async () => (await done()) + (await failed()) >= n, { timeout, message: `${n} tour steps finished` });
const nextBtn = () => card.locator(".tour-foot button").first();

step("continue as a guest and choose the walk-through");
await page.goto(`${url}#/`);
if (process.env.TOUR_ROBOT) await page.evaluate((v) => localStorage.setItem("graphicad.tour.robot", v), process.env.TOUR_ROBOT);
// A dev server without a Gemini key: the Assistant's fake image model (the reference picture, at once).
if (process.env.TOUR_AD_FAKE) await page.addInitScript(() => { window.__gcAdFake = true; });
await page.reload();
await page.getByRole("button", { name: "Continue as guest" }).click();
await page.getByRole("dialog", { name: "Welcome to Thrivima" }).waitFor({ timeout: 15000 });
await shot(page, "t0-welcome");
await page.getByRole("button", { name: /Walk me through/ }).click();

step("build the organizer one feature step at a time");
await waitStep(1);
const titles = [];
for (let n = 2; n <= 9; n++) {
  await nextBtn().click();
  await waitStep(n);
  titles.push(await card.locator(".tour-title").innerText());
  await shot(page, `t${n}-${titles.at(-1).toLowerCase().replace(/\W+/g, "-")}`);
}
assert((await failed()) === 0, "every build step finished", titles);
const parts = await page.locator(".ps-parts .ps-part").allInnerTexts();
assert(parts.length === 1, "the organizer is one part", parts);
const features = await page.locator(".ps-feat-name").allInnerTexts();
assert(features.length >= 12, "a feature tree of sketches, extrudes, fillet and shell", features);
await shot(page, "t9-tree");

step("change the width (as Talk would)");
await nextBtn().click();
await card.getByText("Change it by voice").waitFor();
await card.getByRole("button", { name: "Do it for me" }).click();
await waitStep(10);
const width = await card.locator(".tour-note strong").first().innerText();
assert(width === "200 mm", "the width variable is 200 mm", width);
assert((await failed()) === 0, "every feature rebuilt at 200 mm", await failed());
await shot(page, "t10-width-200");

step("the Google AI images (the Assistant's Generate images), or why there are none");
await nextBtn().click();
await card.getByText("Generate images with Google AI").waitFor();
await waitStep(11, 300000);
const pictures = await page.locator(".ai-ad .ai-ad-tile.is-done").count();
const rendered = pictures;
await shot(page, "t11-pictures");
if (process.env.TOUR_AD_FAKE) assert(pictures === 4, "four pictures", pictures);

step("the RD-12 robot dog trots in its published assembly");
await nextBtn().click();
await waitStep(12, 300000);
await page.waitForTimeout(4000);
const a = await page.screenshot();
await page.waitForTimeout(600);
const b = await page.screenshot();
let diff = 0;
for (let i = 0; i < Math.min(a.length, b.length); i += 97) if (a[i] !== b[i]) diff++;
await shot(page, "t12-robot");
assert(/#\/p\//.test(page.url()), "the robot's document is open as a published document", page.url());
assert(diff > 50, "the view changes from frame to frame: the robot is moving", diff);

step("a new document to finish");
await nextBtn().click();
await card.getByText("Your turn").waitFor();
await shot(page, "t13-finish");
await card.getByRole("button", { name: "Create a new document" }).click();
await page.waitForURL(/#\/d\//, { timeout: 15000 });
assert((await card.count()) === 0, "the tour has closed", await card.count());

await finish(browser, { titles, parts, features, width, rendered, diff });
