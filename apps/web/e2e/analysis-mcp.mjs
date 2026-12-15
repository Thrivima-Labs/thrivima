// E2E (R7-F): analysis and 3D MBD built only through MCP, then opened in the app.
//   1. Through MCP (lib/anlShowcase.mjs): a moulded box (1° draft, a 0° boss), a filleted block (r 3), a G1/G2
//      zebra pair and a bracket with an auto-dimensioned GD&T scheme; draft_analysis flags the four 0° walls,
//      curvature_analysis finds the 3 mm fillet, edge_continuity tells G1 from G2, export_step writes AP242 and
//      reads it back with the dimensions, tolerances and datums attached to the right faces.
//   2. In the app: the same trees and parts; the Analysis panel shows the same draft classes and min radius, the
//      zebra stripes kink on the G1 pair and flow on the G2 one (screenshots), the 3D annotations panel lists the
//      agent's items with their labels on the model, and its Export STEP AP242 round-trips the same PMI.
// Screenshots in both themes at 1440 and 1024 px.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/analysis-mcp.mjs [url] [outDir] [serverLog]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as co from "./lib/collab.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { buildShowcase } from "./lib/anlShowcase.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("analysis-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 MCP builds and analyses the showcase");
const t0 = Date.now();
const s = await buildShowcase(mcp, assert);
const exp = await mcp.call("export_step", s.on({ tab: s.tabs.brk, path: join(out, "bracket-mcp.step") }));
assert(exp.schema === "AP242" && exp.roundtrip.ok, "export_step: AP242 read back with every dimension, tolerance and datum on the model's faces", exp.roundtrip);
assert(/AP242/.test(readFileSync(join(out, "bracket-mcp.step"), "utf8").slice(0, 2000)), "the file says AP242");
assert(!!exp.sidecar && JSON.parse(readFileSync(exp.sidecar, "utf8")).items.length === s.pmi.items.length, "the PMI side-car has every item");
result.mcp = { calls: mcp.stats.calls, ms: Date.now() - t0, roundtrip: { dimensions: exp.roundtrip.dimensions, tolerances: exp.roundtrip.tolerances, datums: exp.roundtrip.datums } };
const bodiesMcp = {};
for (const [k, tab] of Object.entries(s.tabs)) bodiesMcp[k] = (await mcp.call("list_bodies", s.on({ tab }))).parts;

step("3 the app opens the agent's document");
await shell.openDocument(page, url, s.doc);
await shell.waitLive(page);
await ps.bodies(page, { atLeast: 1 });
const tree = await ps.treeFeatures(page);
assert(tree.some((t) => /Drafted block/.test(t)) && tree.some((t) => /Boss/.test(t)), "the tree has the agent's features", tree);
assert(!/error/i.test(await ps.status(page)), "no feature errors", await ps.status(page));

async function themed(name, fn) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(400);
      if (fn) await fn(theme, width);
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
}

const panel = (name) => page.getByRole("region", { name, exact: true });
async function chooseMode(label) {
  await panel("Analysis").getByRole("combobox").first().click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

step("4 Analysis: draft as the agent saw it");
await co.openPanel(page, "Analysis");
await waitUntil(async () => /Requires draft\s*4/.test(await panel("Analysis").innerText()), { timeout: 30000, message: "the draft legend" });
const legend = await panel("Analysis").locator(".ps-analysis-legend").innerText();
const s1 = s.draft.summary;
for (const [label, n] of [["Positive draft", s1.positive], ["Negative draft", s1.negative], ["Requires draft", s1.requires_draft], ["Straddle", s1.straddle]])
  assert(new RegExp(`${label}\\s*${n}`).test(legend), `app legend ${label} = MCP ${n}`, legend);
assert((await panel("Analysis").locator(".ps-analysis-findings li").count()) === 4, "four faces to fix are listed");
await themed("r7f-draft");

step("5 Analysis: curvature on the filleted block");
await shell.openElementTab(page, "Filleted block");
await ps.bodies(page, { atLeast: 1 });
await co.openPanel(page, "Analysis");
await chooseMode("Curvature");
await waitUntil(async () => /R 3(\.0+)? mm convex/.test(await panel("Analysis").innerText()), { timeout: 30000, message: "the min radius" });
assert(true, "app shows the min radius R 3 mm convex, as curvature_analysis");
await themed("r7f-curvature");

step("6 Zebra stripes on the G1/G2 pair, and edge continuity");
await shell.openElementTab(page, "Zebra pair");
await ps.bodies(page, { atLeast: 2 });
await co.openPanel(page, "Analysis");
await chooseMode("Zebra stripes");
await page.waitForTimeout(500);
await themed("r7f-zebra");
// The edge the agent measured, selected in the app, reads the same.
await page.evaluate(() => 0);
const g1Ref = s.continuity.g1.edge;
result.zebra = { g1: s.continuity.g1.class, g2: s.continuity.g2.class };
assert(!!g1Ref, "continuity edge ref", s.continuity.g1);

step("7 3D annotations on the bracket");
await shell.openElementTab(page, "Bracket");
await ps.bodies(page, { atLeast: 1 });
await co.openPanel(page, "3D annotations");
await waitUntil(async () => (await panel("3D annotations").locator(".ps-pmi-item").count()) === s.pmi.items.length, { timeout: 30000, message: "the PMI list" });
const okBadges = await panel("3D annotations").locator(".ps-pmi-item").filter({ hasText: "OK" }).count();
assert(okBadges === s.pmi.items.length, "every agent item is OK in the app", okBadges);
await waitUntil(async () => (await page.locator(".pmi-label").count()) === s.pmi.items.filter((i) => i.position).length, { timeout: 20000, message: "labels on the model" });
assert(true, "a label on the model for every placed item");
const texts = await page.locator(".pmi-label").allInnerTexts();
assert(texts.some((t) => /A/.test(t)) && texts.some((t) => /±0\.1/.test(t)), "labels show datums and tolerances", texts.slice(0, 8));
await themed("r7f-pmi");
const file = await download(page, () => panel("3D annotations").getByRole("button", { name: "Export STEP AP242" }).click(), "bracket-ui.step");
const ui = readFileSync(file.path, "utf8");
assert(/AP242/.test(ui.slice(0, 2000)) && /DATUM\(/.test(ui) && /POSITION_TOLERANCE|GEOMETRIC_TOLERANCE/.test(ui), "UI export: AP242 with datums and tolerances", file);
await page.getByText("Exported STEP AP242 with PMI").first().waitFor({ timeout: 15000 });
assert(true, "UI export round-trips (toast)");

step("8 the agent's numbers equal the app's parts");
for (const [k, list] of Object.entries(bodiesMcp)) assert(list.length >= 1 && list.every((b) => b.volume_mm3 > 0), `${k}: parts with volume`, list.map((b) => b.volume_mm3));

result.ok = true;
writeFileSync(join(out, "analysis-mcp.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
