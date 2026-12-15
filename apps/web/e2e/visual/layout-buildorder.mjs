// Follow-up: the feature list in Build order (the Progress/Build order switch is a Segmented, which collapses
// to icons or a Select at narrow widths, so try the control the way a person would find it).
// Usage: node e2e/visual/layout-buildorder.mjs <url> <out>
// @e2e-modes: server
// @e2e-timeout: 600
import { join } from "node:path";
import { args, finish, launch, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";
import { ensureLayoutState } from "../lib/layoutDoc.mjs";

const { url, out } = args(process.argv.slice(2));
const { browser, page } = await launch({ viewport: { width: 1600, height: 1000 } });
step("fixture");
const state = await ensureLayoutState(page, url, out);
await shell.openDocument(page, url, state.docs.six.doc);
await page.reload();
await shell.waitLive(page);
await ps.bodies(page, { atLeast: 1 }).catch(() => undefined);
await ps.waitIdle(page).catch(() => undefined);
await page.mouse.click(140, 700);
await page.waitForTimeout(1500);

const cands = await page.evaluate(() =>
  [...document.querySelectorAll("button,[role=radio],[role=tab],[role=option],select")].map((e) => ({
    tag: e.tagName.toLowerCase(),
    role: e.getAttribute("role"),
    label: (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 40),
    title: (e.getAttribute("title") || "").slice(0, 40),
  })).filter((c) => /progress|build order/i.test(`${c.label} ${c.title}`)),
);
process.stderr.write(`controls mentioning the view: ${JSON.stringify(cands)}\n`);

let clicked = false;
for (const attempt of [
  () => page.getByRole("radio", { name: "Build order" }).first().click({ timeout: 2500 }),
  () => page.getByText("Build order", { exact: true }).first().click({ timeout: 2500 }),
  () => page.locator('[title*="Build order" i]').first().click({ timeout: 2500 }),
  () => page.locator('button:has-text("Build order")').first().click({ timeout: 2500 }),
]) {
  try { await attempt(); clicked = true; break; } catch { /* next */ }
}
process.stderr.write(`clicked: ${clicked}\n`);
await page.waitForTimeout(1200);
await page.screenshot({ path: join(out, "lay-tree-buildorder-1600x1000.png") });
process.stderr.write("  shot lay-tree-buildorder-1600x1000.png\n");
await finish(browser);
