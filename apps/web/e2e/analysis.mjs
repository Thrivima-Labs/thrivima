// @e2e-modes: local server
// E2E (R7-F): analysis and 3D annotations built through the UI (the twin of analysis-mcp.mjs, which builds through
// MCP). Server mode: a 60 × 40 block extruded 15 mm with a 1° draft; the Analysis panel passes every wall at 1°
// and flags all four once the minimum is 2°; the probe reads a draft angle; zebra stripes toggle from the command
// palette; a datum and a note are added in the 3D annotations panel and labelled on the model; Auto-dimension
// proposes a scheme for review and adds it. Clicks and time are recorded for the MCP comparison.
// Local mode: both panels say they need a Thrivima server, and the commands are listed.
// Screenshots in both themes at 1440 and 1024 px.
// Usage: node e2e/analysis.mjs [url] [outDir]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";
import * as co from "./lib/collab.mjs";

const { url, out } = args();
const { browser, page } = await launch();
const result = {};
const { mode } = await shell.start(page, url);
const server = mode === "server";
result.mode = mode;
let clicks = 0;
page.on("console", () => {});
await page.exposeFunction("__r7click", () => clicks++).catch(() => {});
await page.evaluate(() => document.addEventListener("pointerdown", () => window.__r7click?.(), true));

async function themed(name) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(400);
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
}
const panel = (name) => page.getByRole("region", { name, exact: true });

step("1 a block with a 1° draft, through the UI");
const t0 = Date.now();
const c0 = clicks;
await shell.newDocument(page);
await page.keyboard.press("Escape");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);
if (server) {
  await ps.startFeature(page, "Extrude");
  if (!/region 1/.test(await page.locator(".feature-dialog").first().innerText())) await vp.clickAt(page, 0, 0);
  await ps.setParam(page, "depth", "15 mm");
  await ps.setParam(page, "draft", "1 deg");
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
}

step("2 Analysis panel");
await co.openPanel(page, "Analysis");
if (!server) {
  await panel("Analysis").getByText("Analysis needs a Thrivima server").waitFor();
  assert(true, "local: the Analysis panel says it needs a server");
  await co.openPanel(page, "3D annotations");
  await panel("3D annotations").getByText("3D annotations need a Thrivima server").waitFor();
  assert(true, "local: the 3D annotations panel says it needs a server");
  await themed("r7f-local");
  result.ok = true;
  await finish(browser, result);
}
await waitUntil(async () => /Requires draft\s*0/.test(await panel("Analysis").innerText()), { timeout: 30000, message: "the draft legend" });
assert(/Positive draft\s*5/.test(await panel("Analysis").innerText()), "1° draft: top and four walls positive");
const minDraft = panel("Analysis").locator(".ps-analysis-field", { hasText: "Min draft" }).locator("input").first();
await minDraft.fill("2");
await minDraft.press("Enter");
await waitUntil(async () => /Requires draft\s*4/.test(await panel("Analysis").innerText()), { timeout: 30000, message: "min draft 2°" });
assert(true, "min draft 2°: the four 1° walls need draft");
// Probe: hover the model.
const at = await ps.findFace(page, /face/i, [0, 0], 200);
await waitUntil(async () => /Draft -?\d+\.\d+°/.test(await panel("Analysis").locator(".ps-analysis-probe").innerText()), { timeout: 10000, message: "a probe reading" });
assert(true, "the probe reads the draft angle under the pointer", at);
await themed("r7f-ui-draft");

step("3 zebra from the command palette");
await shell.palette(page, "Zebra stripes");
await page.keyboard.press("Enter");
await waitUntil(async () => /Zebra stripes/.test(await panel("Analysis").locator("button[role=combobox]").first().innerText().catch(() => "")), { timeout: 10000, message: "zebra mode" });
assert(true, "Zebra stripes runs from the palette and switches the panel");

step("4 3D annotations: a datum, a note, auto-dimension");
await co.openPanel(page, "3D annotations");
await vp.setView(page, "Top");
const face = await ps.findFace(page, /face/i, [0, 0], 200);
await vp.clickAt(page, face[0], face[1]);
await panel("3D annotations").getByRole("button", { name: "Datum", exact: true }).click();
await panel("3D annotations").getByRole("button", { name: "Add", exact: true }).click();
await waitUntil(async () => (await panel("3D annotations").locator(".ps-pmi-item").count()) === 1, { timeout: 20000, message: "the datum" });
await panel("3D annotations").getByRole("button", { name: "Note", exact: true }).click();
await panel("3D annotations").getByLabel("Text").fill("Deburr");
await panel("3D annotations").getByRole("button", { name: "Add", exact: true }).click();
await waitUntil(async () => (await page.locator(".pmi-label").count()) === 2, { timeout: 20000, message: "two labels on the model" });
assert(true, "datum and note labelled on the model");
await panel("3D annotations").getByRole("button", { name: "Auto-dimension" }).click();
await panel("3D annotations").getByRole("region", { name: "Proposed annotations" }).waitFor();
await panel("3D annotations").getByRole("button", { name: "Add selected" }).click();
await waitUntil(async () => (await panel("3D annotations").locator(".ps-pmi-item").count()) > 4, { timeout: 20000, message: "the proposed scheme" });
const n = await panel("3D annotations").locator(".ps-pmi-item").count();
assert(n > 4, "auto-dimension added the reviewed scheme", n);
await vp.setView(page, "Iso");
await themed("r7f-ui-pmi");
result.ui = { clicks: clicks - c0, seconds: Math.round((Date.now() - t0) / 1000), items: n };
result.ok = true;
writeFileSync(join(out, "analysis-ui.json"), JSON.stringify(result, null, 2));
await finish(browser, result);
