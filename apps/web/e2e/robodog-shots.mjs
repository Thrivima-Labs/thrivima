// Screenshots for the robot-dog exercise: signs in as the build user, opens a document and photographs
// each named tab (feature tree visible). Not a test.
//   DOC=<id> TABS="dog_femur,dog_tibia" PREFIX=part node e2e/robodog-shots.mjs http://127.0.0.1:5495/ /tmp/robotdog/shots
import { args, launch, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { join } from "node:path";

const { url, out } = args();
const doc = process.env.DOC, tabs = (process.env.TABS ?? "").split(",").filter(Boolean), prefix = process.env.PREFIX ?? "";
const settle = Number(process.env.SETTLE_MS ?? 3500);
const { browser, page } = await launch({ viewport: { width: Number(process.env.W ?? 1600), height: Number(process.env.H ?? 1000) } });
step("sign in");
await page.goto(`${url}#/`);
await page.evaluate(() => localStorage.setItem("graphicad.onboarded", "1"));
await page.reload();
await shell.signIn(page, process.env.EMAIL ?? "dogteam@test.local");
await shell.openDocument(page, url, doc);
await shell.waitLive(page, { timeout: 60000 });
await page.keyboard.press("Escape");
const timings = {};
for (const t of tabs) {
  step(`tab ${t}`);
  const t0 = Date.now();
  await shell.openElementTab(page, t);
  await page.waitForTimeout(settle);
  if (process.env.FIT !== "0") { await page.keyboard.press("f").catch(() => {}); await page.waitForTimeout(600); }
  const path = join(out, `${prefix}${t}.png`);
  await page.screenshot({ path });
  timings[t] = Date.now() - t0;
  console.log(JSON.stringify({ tab: t, path, ms: timings[t] }));
}
await browser.close();
process.exit(0);
