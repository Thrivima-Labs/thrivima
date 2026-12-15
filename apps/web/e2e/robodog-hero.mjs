// Assembly proof-of-form shots: 3/4 hero, side silhouette, wireframe, plus the left panel (mates). Not a test.
//   DOC=<id> PREFIX=asm_ node e2e/robodog-hero.mjs http://127.0.0.1:5495/ /tmp/robotdog/shots
import { args, launch, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { join } from "node:path";

const { url, out } = args();
const doc = process.env.DOC, prefix = process.env.PREFIX ?? "asm_", tab = process.env.TAB ?? "dog_assembly";
const { browser, page } = await launch({ viewport: { width: 1600, height: 1000 } });
step("sign in");
await page.goto(`${url}#/`);
await page.evaluate(() => localStorage.setItem("graphicad.onboarded", "1"));
await page.reload();
await shell.signIn(page, "dogteam@test.local");
await shell.openDocument(page, url, doc);
await shell.waitLive(page, { timeout: 60000 });
await page.keyboard.press("Escape");
const t0 = Date.now();
await shell.openElementTab(page, tab);
await page.waitForTimeout(Number(process.env.SETTLE_MS ?? 12000));
console.log(JSON.stringify({ open_ms: Date.now() - t0 }));
const canvas = page.locator("[data-sh-main] canvas").first();
const snap = async (name) => { const p = join(out, `${prefix}${name}.png`); await page.screenshot({ path: p }); console.log(JSON.stringify({ shot: p })); };
await canvas.click({ position: { x: 900, y: 120 } }).catch(() => {});
await page.keyboard.press("Escape");
await page.keyboard.press("Shift+Digit7"); await page.waitForTimeout(1500); await snap("hero_iso");
await page.keyboard.press("Shift+Digit1"); await page.waitForTimeout(1500); await snap("side_silhouette");
await page.keyboard.press("Shift+Digit4"); await page.waitForTimeout(1500); await snap("front_view");
await page.keyboard.press("Shift+Digit7"); await page.waitForTimeout(800);
try {
  await page.getByRole("button", { name: "Views" }).first().click();
  await page.getByRole("menuitemradio", { name: /Wireframe/ }).or(page.getByRole("menuitem", { name: /Wireframe/ })).first().click();
  await page.waitForTimeout(1500); await snap("wireframe_iso");
  await page.getByRole("button", { name: "Views" }).first().click();
  await page.getByRole("menuitemradio", { name: /Hidden line/ }).or(page.getByRole("menuitem", { name: /Hidden line/ })).first().click();
  await page.waitForTimeout(1500); await snap("hiddenline_iso");
  await page.getByRole("button", { name: "Views" }).first().click();
  await page.getByRole("menuitemradio", { name: /Shaded with edges/ }).or(page.getByRole("menuitem", { name: /Shaded with edges/ })).first().click();
} catch (e) { console.log(JSON.stringify({ wireframe_error: String(e).slice(0, 300) })); }
// The mate list: open the Mates section in the left panel if there is one.
const mates = page.getByText(/^Mates/).first();
if (await mates.count()) { await mates.click().catch(() => {}); await page.waitForTimeout(800); }
await snap("mate_list");
await browser.close();
process.exit(0);
