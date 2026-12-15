// E2E (R7-D): the direct-editing tools through the UI, compared with the same edits through MCP.
//   Server mode: the SO-101 Rotation_Pitch bracket and wrist motor holder, and a Ø40 disc, imported twice (setup
//   through MCP). Document A is edited through MCP, document B through the app: the Recognised features panel
//   widens the M3 clearance holes to Ø3.4 and removes the r0.1 fillets, a right-click on the disc's top face
//   domes it by 10, and a right-click on a bracket face offsets it (Direct edit ▸ Offset face). Volumes must match
//   A to the cubic millimetre; clicks and time are logged for both. Screenshots of the panel and the dialogs in both
//   themes at 1440 and 1024.
//   Local mode: the tools are there, marked as needing a server, and say why they are off.
// @e2e-modes: local server
// @e2e-timeout: 900
// Usage: node e2e/direct-ui.mjs [url] [outDir]
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as vp from "./lib/viewport.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  step("local: the direct-edit tools need a server and say so");
  await shell.freshLocal(page, url);
  await shell.newDocument(page);
  await page.locator(".ps-toolbar").waitFor({ timeout: 30000 });
  const tool = page.getByRole("button", { name: "Direct edit" }).first();
  if (await tool.isVisible().catch(() => false)) {
    assert(/ps-tool-server/.test((await tool.getAttribute("class")) ?? ""), "the Direct edit menu carries the server mark");
    await tool.click();
    const items = await page.getByRole("menuitem").allInnerTexts();
    assert(["Offset face", "Move face", "Delete face", "Replace face"].every((n) => items.some((t) => t.includes(n))), "the menu lists the four direct edits", items);
    await page.keyboard.press("Escape");
  }
  await page.locator(".ps-tree").click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Type a command…").fill("Recognised features");
  const row = page.getByRole("option", { name: /Recognised features/ }).first();
  await row.waitFor({ timeout: 5000 });
  const text = (await row.innerText()) + " " + ((await row.getAttribute("aria-disabled")) ?? "");
  result.localPalette = text;
  assert(/server|true/i.test(text), "the palette shows Recognised features as needing a server", text);
  await page.keyboard.press("Escape");
  await shot(page, "direct-ui-local");
  await finish(browser, result);
}

const STEP_DIR = process.env.SO101_STEP_DIR ?? fileURLToPath(new URL("../../../testdata/step/so101", import.meta.url));
if (!existsSync(join(STEP_DIR, "Rotation_Pitch_SO101.step"))) {
  console.log(`direct-ui: skipped (no SO-101 STEP files in ${STEP_DIR})`);
  await finish(browser, result);
}

step("1 setup through MCP: two identical documents");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
async function setup(name) {
  const doc = (await mcp.call("create_document", { name })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  const bracket = (await mcp.call("import_file", on({ path: join(STEP_DIR, "Rotation_Pitch_SO101.step"), mode: "part" }))).part_studios[0];
  const holder = (await mcp.call("import_file", on({ path: join(STEP_DIR, "Motor_holder_SO101_Wrist.step"), mode: "part" }))).part_studios[0];
  const disc = (await mcp.call("create_tab", on({ type: "part_studio", name: "Disc" }))).tab.id;
  const sk = await mcp.call("create_sketch", on({ tab: disc, plane: "plane:top", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 40, fixed: true }] }));
  await mcp.call("add_extrude", on({ tab: disc, profiles: [sk.regions[0].ref], depth: 5, name: "Disc" }));
  return { doc, on, bracket, holder, disc };
}
const A = await setup("Direct edit A (MCP)");
const B = await setup("Direct edit B (UI)");
const volume = async (X, tab) => (await mcp.call("list_bodies", X.on({ tab }))).parts.reduce((s, p) => s + (p.volume_mm3 ?? 0), 0);

step("2 document A through MCP");
let t0 = Date.now();
const callsBefore = mcp.stats.calls;
await mcp.call("set_hole_diameter", A.on({ tab: A.bracket, min_diameter: 3.15, max_diameter: 3.25, to: 3.4 }));
await mcp.call("remove_features", A.on({ tab: A.holder, kind: "fillet", max_radius: 0.15 }));
const top = (await mcp.call("find_faces", A.on({ tab: A.disc, facing: "+Z", type: "plane", limit: 1 }))).faces[0].ref;
await mcp.call("add_dome", A.on({ tab: A.disc, face: [top], height: 10 }));
result.mcp = { calls: mcp.stats.calls - callsBefore, seconds: (Date.now() - t0) / 1000 };

step("3 document B through the app");
let clicks = 0;
const click = async (loc, opts) => {
  clicks++;
  await loc.click(opts);
};
t0 = Date.now();
await shell.openDocument(page, url, B.doc);
const tabName = async (tab) => (await api(page, "GET", `/documents/${B.doc}/branches/main`)).doc.tabs[tab].name;
const openPanel = async () => {
  clicks += 2; // Ctrl+K, Enter
  await shell.palette(page, "Recognised features");
  const panel = page.locator(".ps-r7-recognized");
  await panel.waitFor({ timeout: 15000 });
  await waitUntil(async () => (await panel.locator(".ps-r7-row-label").count()) > 0, { timeout: 60000, message: "the recognised features" });
  return panel;
};
// Bracket: widen the Ø3.2 holes.
await shell.openElementTab(page, await tabName(B.bracket));
await ps.waitIdle(page, { timeout: 60000 });
let panel = await openPanel();
const row = panel.locator(".ps-r7-row").filter({ has: page.locator(".ps-r7-row-label", { hasText: /^Hole Ø3\.2 / }) });
const n32 = await row.count();
assert(n32 >= 1, "the panel lists the Ø3.2 holes", await panel.locator(".ps-r7-row-label").allTextContents());
for (let i = 0; i < n32; i++) {
  const r = panel.locator(".ps-r7-row").filter({ has: page.locator(".ps-r7-row-label", { hasText: /^Hole Ø3\.2 / }) }).first();
  await r.locator("input").first().fill("3.4");
  clicks++;
  await click(r.getByRole("button", { name: /Set Hole Ø3\.2/ }));
  await ps.waitIdle(page, { timeout: 60000 });
}
for (const theme of ["light", "dark"]) {
  for (const w of [1440, 1024]) {
    await page.setViewportSize({ width: w, height: 900 });
    await shell.chooseTheme(page, theme);
    await shot(page, `direct-ui-panel-${theme}-${w}`);
  }
}
await page.setViewportSize({ width: 1440, height: 900 });
await click(panel.getByRole("button", { name: "Done" }));
// Holder: remove the r0.1 fillets.
await shell.openElementTab(page, await tabName(B.holder));
await ps.waitIdle(page, { timeout: 60000 });
panel = await openPanel();
await click(panel.getByRole("button", { name: "Remove Fillet r0.1" }).first());
await ps.waitIdle(page, { timeout: 60000 });
await click(panel.getByRole("button", { name: "Done" }));
// Disc: right-click the top face, Direct edit ▸ Dome, height 10.
await shell.openElementTab(page, await tabName(B.disc));
await ps.waitIdle(page, { timeout: 60000 });
await vp.setView(page, "Top");
clicks++;
const box = await vp.canvas(page).boundingBox();
const c = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
clicks++;
await page.mouse.click(c.x + 20, c.y + 20, { button: "right" });
await click(page.getByRole("menuitem", { name: "Direct edit" }));
const menuItems = await page.getByRole("menuitem").allInnerTexts();
result.contextMenu = menuItems;
await shot(page, "direct-ui-context-menu");
await click(page.getByRole("menuitem", { name: "Dome" }));
await page.locator(".feature-dialog").waitFor({ timeout: 10000 });
clicks++;
await ps.setParam(page, "height", "10");
for (const theme of ["light", "dark"]) {
  for (const w of [1440, 1024]) {
    await page.setViewportSize({ width: w, height: 900 });
    await shell.chooseTheme(page, theme);
    await shot(page, `direct-ui-dome-${theme}-${w}`);
  }
}
await page.setViewportSize({ width: 1440, height: 900 });
clicks++;
await ps.dialogDone(page);
await ps.waitIdle(page, { timeout: 60000 });
result.ui = { clicks, seconds: (Date.now() - t0) / 1000 };

step("4 B matches A");
for (const [name, key] of [["bracket", "bracket"], ["holder", "holder"], ["disc", "disc"]]) {
  const a = await volume(A, A[key]);
  const b = await volume(B, B[key]);
  result[`volume_${name}`] = { mcp: a, ui: b };
  assert(Math.abs(a - b) < 0.01, `${name}: the app's edit gives the agent's volume`, { a, b });
  const feats = (await mcp.call("list_features", B.on({ tab: B[key] }))).features;
  assert(feats.every((f) => f.status !== "error"), `${name}: nothing fails`, feats);
}

step("5 Offset face from the context menu, with its dialog in both themes");
await shell.openElementTab(page, await tabName(B.bracket));
await ps.waitIdle(page, { timeout: 60000 });
const at = await ps.findFace(page, /^Planar face/, [0, 0], 200, 20);
assert(!!at, "a flat face of the bracket under the pointer", at);
if (at) {
  await page.mouse.click(c.x + at[0], c.y + at[1], { button: "right" });
  await page.getByRole("menuitem", { name: "Direct edit" }).click();
  await page.getByRole("menuitem", { name: "Offset face" }).click();
  await page.locator(".feature-dialog").waitFor({ timeout: 10000 });
  await ps.setParam(page, "distance", "0.5");
  await ps.waitIdle(page, { timeout: 60000 });
  for (const theme of ["light", "dark"]) {
    for (const w of [1440, 1024]) {
      await page.setViewportSize({ width: w, height: 900 });
      await shell.chooseTheme(page, theme);
      await shot(page, `direct-ui-offset-${theme}-${w}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await ps.dialogDone(page);
  await ps.waitIdle(page, { timeout: 60000 });
  const feats = (await mcp.call("list_features", B.on({ tab: B.bracket }))).features;
  assert(feats.some((f) => f.kind === "offset_face" && f.status !== "error"), "the Offset face from the menu rebuilds", feats.slice(-2));
}
writeFileSync(join(out, "direct-ui.json"), JSON.stringify(result, null, 2));
await mcp.close();
await finish(browser, result);
