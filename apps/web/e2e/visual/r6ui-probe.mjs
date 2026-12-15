// Why r6ui step 2 fails at 1024 px: capture what is on screen at each click and whether anything new covers
// the canvas (the first-run card, the next-step bar). Diagnosis only; it changes nothing in the app.
// Usage: node e2e/visual/r6ui-probe.mjs <url> <out>
// @e2e-modes: server
// @e2e-timeout: 500
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { args, finish, launch, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as vp from "../lib/viewport.mjs";
import * as sk from "../lib/sketch.mjs";
import { ensureLayoutState } from "../lib/layoutDoc.mjs";

const { url, out } = args(process.argv.slice(2));
const { browser, page } = await launch({ viewport: { width: 1024, height: 768 } });
const facts = {};

step("fixture");
const state = await ensureLayoutState(page, url, out);
await shell.openDocument(page, url, state.docs.six.doc);
await page.reload();
await shell.waitLive(page);
await page.waitForTimeout(1200);
await page.screenshot({ path: join(out, "probe-1024-a-opened.png") });

const overlays = () =>
  page.evaluate(() => {
    const pick = [".ps-start", ".ps-start-card", ".ps-next", ".dock", ".sh-etabs", ".vp-cube-slot", ".vp-view-row", "canvas"];
    const r = {};
    for (const s of pick) {
      const el = document.querySelector(s);
      if (!el) { r[s] = null; continue; }
      const b = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      r[s] = { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height),
        shown: cs.display !== "none" && cs.visibility !== "hidden" && b.width > 0 };
    }
    return r;
  });

facts.opened = await overlays();
facts.canvasCenter = await vp.canvasCenter(page).catch((e) => ({ error: String(e).slice(0, 120) }));

step("enter a sketch");
await shell.palette(page, "Sketch on Top");
await sk.waitSketch(page);
await page.waitForTimeout(600);
await page.screenshot({ path: join(out, "probe-1024-b-sketch.png") });
facts.inSketch = await overlays();

step("draw the rectangle r6ui draws");
const c = await vp.canvasCenter(page);
const right = c.width / 2;
const top = c.height / 2;
try {
  await sk.rect(page, [right - 260, -top + 90], [right - 60, -top + 220]);
} catch (e) { facts.rectError = String(e).slice(0, 160); }
await page.waitForTimeout(500);
await page.screenshot({ path: join(out, "probe-1024-c-rect.png") });

step("the dimension clicks");
try { await sk.tool(page, "dimension"); } catch (e) { facts.toolError = String(e).slice(0, 160); }
await page.mouse.click(c.x + right - 160, c.y - top + 90);
await page.mouse.click(c.x + right - 100, c.y - top + 50);
await page.waitForTimeout(800);
facts.dimEditorVisible = await sk.dimEditor(page).isVisible().catch(() => false);
facts.dimEditorCount = await page.locator("[class*=dim-editor], .sk-dim-editor").count().catch(() => -1);
await page.screenshot({ path: join(out, "probe-1024-d-dimension.png") });

writeFileSync(join(out, "probe-1024.json"), JSON.stringify(facts, null, 1));
process.stderr.write(`${JSON.stringify(facts, null, 1)}\n`);
await finish(browser);
