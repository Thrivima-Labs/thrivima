// The tool strip's places do not depend on the next-step hint (docs/design/IA.md 2.2). With nothing selected the
// hint shows at the end of the strip; selecting a feature moves it to the status strip. Every tool on the strip
// must be in the same place, with the same width, either way, at 1600 px and at 1280 px, with the Assistant open.
// Usage: node e2e/visual/layout-strip-stable.mjs <url> <out>
// @e2e-modes: server
// @e2e-timeout: 600
import { join } from "node:path";
import { args, assert, finish, launch, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";
import { ensureLayoutState } from "../lib/layoutDoc.mjs";

const { url, out } = args(process.argv.slice(2));
const { browser, page } = await launch({ viewport: { width: 1600, height: 1000 } });
const result = {};
const state = await ensureLayoutState(page, url, out);

const places = () =>
  page.evaluate(() => {
    const bar = document.querySelector('[role="toolbar"][aria-label="Component tools"]');
    const main = bar?.querySelector(":scope > .ui-tb-main");
    const r = {};
    let i = 0;
    for (const el of main?.querySelectorAll(".ui-tb-btn, .ui-tb-split") ?? []) {
      if (el.closest(".ui-tb-split") && el.classList.contains("ui-tb-btn")) continue;
      // A split drawn as a glyph has no text of its own: its first button's name says which it is.
      const named = el.getAttribute("aria-label") || el.querySelector("[aria-label]")?.getAttribute("aria-label") || el.textContent || "";
      const name = `${i++} ${named.trim()}`;
      const b = el.getBoundingClientRect();
      r[name] = [Math.round(b.x), Math.round(b.width)];
    }
    const next = bar?.querySelector(".ps-next");
    return { tools: r, hint: next && !next.hidden ? { fit: next.dataset.fit, box: [Math.round(next.getBoundingClientRect().x), Math.round(next.getBoundingClientRect().width)] } : null };
  });

for (const [w, h] of [[1600, 1000], [1280, 800]]) {
  step(`${w} px: the strip with the hint and without it`);
  await page.setViewportSize({ width: w, height: h });
  await shell.openDocument(page, url, state.docs.six.doc);
  await page.reload();
  await shell.waitLive(page);
  await ps.bodies(page, { atLeast: 1 }).catch(() => undefined);
  await ps.waitIdle(page).catch(() => undefined);
  await page.keyboard.press("Escape");
  await page.waitForTimeout(800);
  const withHint = await places();
  await page.getByRole("treeitem", { name: /Bracket profile/ }).first().click();
  await page.waitForTimeout(800);
  const without = await places();
  await page.screenshot({ path: join(out, `strip-stable-${w}.png`), clip: { x: 0, y: 44, width: w, height: 60 } });
  result[w] = { withHint, without };
  const moved = Object.keys(withHint.tools).filter((k) => JSON.stringify(withHint.tools[k]) !== JSON.stringify(without.tools[k]));
  assert(withHint.hint !== null, `${w} px: with nothing selected the hint is on the strip`, withHint.hint);
  assert(without.hint === null, `${w} px: with a feature selected it is not`, without.hint);
  assert(Object.keys(withHint.tools).length >= 7 && moved.length === 0, `${w} px: no tool moves or changes width when the hint comes and goes`, { moved, withHint: withHint.tools, without: without.tools });
}
await finish(browser, result);
