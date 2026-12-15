// @e2e-modes: server,local
// @e2e-timeout: 900
// E2E for R7-C weldments and design tables, through the UI (the MCP-only twin is weld-mcp.mjs):
//   Server: the 3D-printer frame of 2020 T-slot. Its 12 path lines are a 3D sketch put in through
//   the REST API (the 3D sketch dialog has its own suite, r6model.mjs); then Frame (4 uprights,
//   untrimmed), Frame (8 rails, untrimmed), Trim / extend (rails to the uprights), two Gussets from
//   a member's right-click menu, two End caps and a Weld bead, all through dialogs, menus and
//   lists. The Cut list panel lists 4 × 400 and 8 × 380, then the plates and the weld table; the
//   Profiles panel adds a library profile from a sketch region; a drawing gets the cut-list table.
//   Then a bracket (plate and pocket put in through the API) gets a five-row design table typed
//   into the grid: a variable column, a feature-parameter column and a suppression column; each
//   row rebuilds to its hand-computed volume, a bad cell shows its error on the cell, a pasted
//   block lands, and the CSV goes out and back in unchanged.
//   Local: the weldment commands are there and say they need a server; the design table still
//   edits configurations of variables.
// Prints clicks, keys and seconds per build as JSON (compare with weld-mcp.mjs's tool calls).
// Usage: node e2e/weld-ui.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { api, args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as dt from "./lib/datatabs.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
// Twelve members, five weldment features and a five-row table under a software GL take longer than 5 minutes.
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "870000";
const { browser, page } = await launch();
const result = { clicks: {}, keys: {}, seconds: {} };
// Screenshots in both themes at 1440 and 1024 of every new panel and menu (R7 rules): WELD_SHOTS=1.
const SHOTS = process.env.WELD_SHOTS === "1";

// ---------------------------------------------------------------- counting what a user does
let clicks = 0;
let keys = 0;
let since = Date.now();
const click = async (loc, opts) => {
  clicks++;
  await loc.click(opts);
};
const type = async (loc, text) => {
  keys += String(text).length;
  await loc.fill(String(text));
};
const press = async (key, loc) => {
  keys++;
  await (loc ?? page.keyboard).press(key);
};
const lap = (name) => {
  result.clicks[name] = clicks;
  result.keys[name] = keys;
  result.seconds[name] = +((Date.now() - since) / 1000).toFixed(1);
  clicks = 0;
  keys = 0;
  since = Date.now();
};

const dialog = () => page.locator(".feature-dialog").first();
const menuItem = (name) => page.getByRole("menuitem", { name, exact: true });
const panel = (id) => page.locator(`[data-dock-panel="${id}"]`);
const railButton = (name) => page.locator(".ui-dock-rail-btn").and(page.getByRole("button", { name, exact: true }));
const frameMenu = async () => {
  // The Frame group goes into More on narrower toolbars (priority 4), so open it from there when it has.
  const split = page.getByRole("button", { name: "Frame options", exact: true }).first();
  const more = page.getByRole("button", { name: "More", exact: true }).first();
  await split.or(more).first().waitFor({ timeout: 30000 });
  // In More, an overflowed group is a labelled section listing its items directly (toolbarLayout.ts).
  await click((await split.isVisible().catch(() => false)) ? split : more);
  await page.getByRole("menu").first().waitFor();
};

/** Ticks list items whose names match `re` in a selection field, opening its list with ↓ each time. */
async function pickFromList(key, re, n = Infinity) {
  const list = page.locator(".ui-ref-list").first();
  const open = async () => {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await list.isVisible().catch(() => false)) return;
      await page.locator(`#fp-${key}`).first().focus();
      await press("ArrowDown");
      if (await list.waitFor({ timeout: 2000 }).then(() => true, () => false)) return;
    }
  };
  await click(page.locator(`#fp-${key}`).first());
  let count = 0;
  for (let guard = 0; guard < 40 && count < n; guard++) {
    await open();
    const items = page.getByRole("menuitemcheckbox", { name: re });
    await items.first().waitFor({ timeout: 10000 }).catch(async (e) => {
      await shot(page, `pick-list-${key}`);
      throw e;
    });
    const states = await items.evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked")));
    const next = states.findIndex((s) => s !== "true");
    if (next < 0) break;
    await page.waitForTimeout(150);
    await items.nth(next).scrollIntoViewIfNeeded().catch(() => {});
    // One choice per click: the list closes, and ↓ opens it again (Shift-click keeps it open for a person,
    // but the closing animation races a script's next click).
    await click(items.nth(next), { timeout: 5000 }).catch(async (e) => {
      await shot(page, `pick-fail-${key}`);
      throw e;
    });
    count++;
    await list.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
    await page.waitForTimeout(150);
  }
  if (await list.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
  return count;
}

/** A choice field of the feature dialog: its Select, then the option. */
async function choose(key, label) {
  await click(page.locator(`#fp-${key}`).first());
  await click(page.getByRole("option", { name: label, exact: true }));
}

async function done() {
  await click(dialog().getByRole("button", { name: "Done", exact: true }));
  await dialog().getByRole("button", { name: "Done", exact: true }).waitFor({ state: "hidden", timeout: 60000 });
}

/** Screenshots in both themes at 1440 and 1024; `open` brings back what a theme switch closed. */
async function themed(name, open) {
  if (!SHOTS) return;
  const t0 = Date.now();
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(250);
      // At 1024 the left dock is a rail and the toolbar folds into More: what can't be reached there is noted, not fatal.
      if (open) await open().catch((e) => (result.shotNotes ??= []).push(`${name} ${theme} ${width}: ${String(e.message ?? e).split("\n")[0]}`));
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(200);
  // Screenshot time is not the user's.
  since += Date.now() - t0;
}

step("new document");
const { mode } = await shell.start(page, url, { prefix: "weld" });
result.mode = mode;
await shell.newDocument(page);
const server = mode === "server";
if (server) await shell.waitLive(page).catch(() => {});

// ---------------------------------------------------------------- local mode
if (!server) {
  step("local: the weldment commands are there and say they need a server");
  await frameMenu();
  for (const name of ["Trim / extend", "End cap", "Gusset", "Weld bead"]) {
    const item = menuItem(name);
    assert((await item.getAttribute("aria-disabled")) === "true", `${name} is disabled in a local document`, await item.getAttribute("aria-disabled"));
  }
  await menuItem("Gusset").hover();
  const tip = page.getByRole("tooltip").filter({ hasText: "Requires a Thrivima server" });
  assert(await tip.first().waitFor({ timeout: 3000 }).then(() => true, () => false), "the disabled row says Requires a Thrivima server", null);
  assert((await menuItem("Profiles…").getAttribute("aria-disabled")) !== "true", "Profiles… opens in a local document", null);
  await shot(page, "weld-local-frame-menu");
  await click(menuItem("Profiles…"));
  await page.locator(".ps-weld-profiles").waitFor();
  result.localProfiles = await page.locator(".ps-weld-profiles").innerText();
  assert(/Standard/.test(result.localProfiles) && /This Component/.test(result.localProfiles), "the Profiles panel lists the standard families and the studio's own", result.localProfiles.slice(0, 200));
  await shot(page, "weld-local-profiles");
  await click(page.locator(".ps-weld-profiles").getByRole("button", { name: "Cancel", exact: true }));
  lap("local weldment menu");

  step("local: the design table edits configurations of variables");
  await click(railButton("Variables"));
  const vp = panel("variables");
  await vp.waitFor();
  for (const [n, e] of [["width", "60 mm"], ["thick", "5 mm"]]) {
    await type(vp.getByLabel("New variable name"), n);
    await type(vp.getByLabel("New variable expression"), e);
    await press("Enter", vp.getByLabel("New variable expression"));
    await vp.locator("tbody th").filter({ hasText: n }).first().waitFor({ timeout: 10000 });
  }
  await click(railButton("Configurations"));
  const cp = panel("configurations");
  await cp.waitFor();
  for (const c of ["Small", "Large"]) {
    await click(cp.getByRole("button", { name: "Add configuration" }));
    await type(cp.getByLabel("Configuration name"), c);
    await press("Enter", cp.getByLabel("Configuration name"));
    await cp.locator("tbody th").filter({ hasText: c }).first().waitFor({ timeout: 10000 });
  }
  // Typing on a cell starts editing it with that character, as a spreadsheet does.
  await click(cp.locator('button.ps-dt-val[aria-label^="width in Large:"]'));
  await page.keyboard.type("90");
  keys += 2;
  await press("Enter");
  await cp.locator('button.ps-dt-val[aria-label="width in Large: 90 mm"]').waitFor({ timeout: 10000 });
  result.localConfigs = await cp.locator("tbody tr").allInnerTexts();
  await click(cp.locator('button.ps-dt-val[aria-label^="thick in Small:"]'));
  await press("Enter");
  await type(cp.locator("input.ps-dt-edit"), "3 deg");
  await press("Enter", cp.locator("input.ps-dt-edit"));
  const err = cp.locator(".ps-dt-err").first();
  await err.waitFor({ timeout: 5000 });
  result.localBadCell = await err.innerText();
  assert(/unit mismatch/.test(result.localBadCell), "a bad cell says why on the cell", result.localBadCell);
  assert((await cp.locator("input.ps-dt-edit").getAttribute("aria-invalid")) === "true", "the cell is marked invalid", null);
  await shot(page, "weld-local-design-table");
  await press("Escape", cp.locator("input.ps-dt-edit"));
  assert(await cp.locator('button.ps-dt-val[aria-label="thick in Small: Default (5 mm)"]').isVisible(), "Esc leaves the cell as it was", null);
  lap("local design table");
  await finish(browser, result);
  process.exit(0);
}

// ---------------------------------------------------------------- server: the printer frame
const docId = shell.docId(page);
const doc0 = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const tabId = Object.values(doc0.tabs).find((t) => t.kind.type === "part_studio").id;
const regen = (configuration) => api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tabId, ...(configuration ? { configuration } : {}) });

step("seed: the frame's 12 lines as a 3D sketch (REST)");
{
  const pts = [];
  const ents = [];
  [[0, 0], [400, 0], [400, 400], [0, 400]].forEach(([x, y], i) => pts.push({ id: `b${i}`, x, y, z: 0 }, { id: `t${i}`, x, y, z: 400 }, { id: `l${i}`, x, y, z: 20 }, { id: `h${i}`, x, y, z: 380 }));
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    ents.push({ id: `u${i}`, type: "line", points: [`b${i}`, `t${i}`] }, { id: `rl${i}`, type: "line", points: [`l${i}`, `l${j}`] }, { id: `rh${i}`, type: "line", points: [`h${i}`, `h${j}`] });
  }
  await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "add_feature", tab: tabId, feature: { id: "lines", name: "Frame lines", order: "a0", kind: "sketch3d", params: { geometry: { t: "json", v: { points: pts, entities: ents, constraints: [] } } }, suppressed: false } } });
  await ps.waitIdle(page);
}
since = Date.now();

step("Frame: four uprights, 2020, untrimmed");
/** The Frame menu as a person finds it: the split button's options, or the Frame rows of More when the toolbar is narrow. */
async function showFrameMenu() {
  if (await page.getByRole("menuitem", { name: "Trim / extend", exact: true }).isVisible().catch(() => false)) return;
  const split = page.getByRole("button", { name: "Frame options", exact: true }).first();
  if (await split.isVisible().catch(() => false)) await split.click();
  else {
    // More lists a split button's family as rows under the group's label.
    await page.getByRole("button", { name: "More", exact: true }).first().click();
  }
  await page.getByRole("menuitem", { name: "Trim / extend", exact: true }).waitFor();
}
await themed("weld-frame-menu", showFrameMenu);
await page.keyboard.press("Escape");
await click(page.getByRole("button", { name: "Frame", exact: true }).first());
await dialog().waitFor();
result.uprights = await pickFromList("path", /· u\d$/);
await choose("corner", "Untrimmed");
await done();
step("Frame: eight rails between them");
await click(page.getByRole("button", { name: "Frame", exact: true }).first());
await dialog().waitFor();
result.rails = await pickFromList("path", /· r[lh]\d$/);
await choose("corner", "Untrimmed");
await done();
await ps.bodies(page, { atLeast: 12, timeout: 60000 });
let r = await regen();
assert(Object.keys(r.members ?? {}).length === 12, "12 frame members", Object.keys(r.members ?? {}).length);
const frames = Object.values((await api(page, "GET", `/documents/${docId}/branches/main`)).doc.tabs[tabId].kind.features).filter((f) => f.kind === "frame").sort((a, b) => (a.order < b.order ? -1 : 1));
result.frames = frames.map((f) => f.name);
// Members are "<frame> <n>" (gc-features since R7-C); an older server names them "2020 extrusion <n>" in both
// frames, so lists number the repeats "(1 of 2)" and "(2 of 2)" in tree order, the uprights' frame first.
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const [UP_F, RAIL_F] = result.frames;
const byFrame = r.bodies.some((b) => b.name === `${UP_F} 1`);
result.memberNames = byFrame ? "frame" : "profile";
const UPS = byFrame ? new RegExp(`^${esc(UP_F)} \\d+$`) : /^2020 extrusion [1-4] \(1 of 2\)$/;
const RAILS = byFrame ? new RegExp(`^${esc(RAIL_F)} \\d+$`) : /^2020 extrusion ([1-4] \(2 of 2\)|[5-8])$/;
const upItem = (n) => (byFrame ? new RegExp(`^${esc(UP_F)} ${n}$`) : new RegExp(`^2020 extrusion ${n} \\(1 of 2\\)$`));

step("Trim / extend: the rails to the uprights, from the Frame menu");
await frameMenu();
await click(menuItem("Trim / extend"));
await dialog().waitFor();
result.trimMembers = await pickFromList("members", RAILS);
result.trimBounds = await pickFromList("bodies", UPS);
await page.waitForTimeout(1500);
await themed("weld-trim-dialog");
await done();
await ps.waitIdle(page, { timeout: 60000 });

step("Gussets: a rail's right-click menu, then its upright");
/** A part row of the Parts list (with profile names, the uprights' "2020 extrusion <n>" is the first of two). */
const partRow = (n, rail) =>
  byFrame
    ? page.locator(".ps-parts .ps-part").filter({ has: page.getByText(`${rail ? RAIL_F : UP_F} ${n}`, { exact: true }) }).first()
    : page.locator(".ps-parts .ps-part").filter({ has: page.getByText(`2020 extrusion ${n}`, { exact: true }) }).nth(rail && n <= 4 ? 1 : 0);
const openPartMenu = async (row) => {
  await click(row, { button: "right" });
  await page.getByRole("menu").first().waitFor();
};
await themed("weld-member-menu", async () => {
  if (!(await page.getByRole("menu").first().isVisible().catch(() => false))) await partRow(1, true).click({ button: "right" });
  await page.getByRole("menu").first().waitFor();
});
await page.keyboard.press("Escape");
// Each bottom rail and the upright at its start (rails m0 and m2 start at uprights 1 and 2).
for (const [rail, up] of [[1, 1], [3, 2]]) {
  await openPartMenu(partRow(rail, true));
  result.memberMenu = await page.getByRole("menu").first().innerText();
  await click(menuItem("Gusset"));
  await dialog().waitFor();
  await pickFromList("members", upItem(up), 1);
  await page.waitForTimeout(800);
  if (rail === 1) await themed("weld-gusset-dialog");
  await done();
}
assert(/Trim \/ extend this member/.test(result.memberMenu) && /Gusset/.test(result.memberMenu) && /Weld bead/.test(result.memberMenu), "a member's menu offers Trim / extend, Gusset and Weld bead", result.memberMenu);

step("End caps: two upright tops, from the Frame menu");
await frameMenu();
await click(menuItem("End cap"));
await dialog().waitFor();
// The list offers only the members' square ends, named by part (the uprights' ends are the first of two names).
result.caps = await pickFromList("faces", byFrame ? new RegExp(`^${esc(UP_F)} [12] · end$`) : /^2020 extrusion [12] · end \(1 of 2\)$/, 2);
result.capChips = await ps.chips(page);
await shot(page, "weld-endcap-dialog");
await page.waitForTimeout(800);
await done();

step("Weld bead: the first rail and its upright");
await click(partRow(1, true));
await click(partRow(1, false), { modifiers: ["Control"] });
await openPartMenu(partRow(1, false));
await click(menuItem("Weld 2 parts"));
await dialog().waitFor();
await page.waitForTimeout(800);
await done();
await ps.waitIdle(page, { timeout: 90000 });
lap("printer frame");

step("Cut list: 4 × 400, 8 × 380, then plates and welds");
await frameMenu();
await click(menuItem("Cut list"));
const cut = page.locator(".ps-r6-cutpanel");
await cut.waitFor({ timeout: 15000 });
result.cutRows = await cut.locator("table.ps-r6-cutlist:not(.ps-weld-plates):not(.ps-weld-table) tbody tr").allInnerTexts();
result.plateRows = await cut.locator("table.ps-weld-plates tbody tr").allInnerTexts();
result.weldRows = await cut.locator("table.ps-weld-table tbody tr").allInnerTexts();
assert(result.cutRows.length === 2 && /^2020 extrusion\t400 mm\tSquare\t4\t/.test(result.cutRows[0]) && /^2020 extrusion\t380 mm\tSquare\t8\t/.test(result.cutRows[1]), "4 × 400 mm and 8 × 380 mm, square cut", result.cutRows);
assert(result.plateRows.some((x) => /^End cap/.test(x) && /\t2\t/.test(x)) && result.plateRows.some((x) => /^Gusset/.test(x) && /\t2\t/.test(x)), "plates: 2 end caps and 2 gussets", result.plateRows);
assert(result.weldRows.length >= 1, "the weld table lists the welded pair", result.weldRows);
lap("cut list");
await themed("weld-cut-list", async () => {
  if (!(await cut.isVisible().catch(() => false))) {
    await showFrameMenu();
    await menuItem("Cut list").click();
    await cut.waitFor();
  }
});
if (!(await cut.isVisible().catch(() => false))) {
  await page.getByRole("button", { name: "Frame options", exact: true }).first().click();
  await menuItem("Cut list").click();
  await cut.waitFor();
}
const csv = await download(page, () => cut.getByRole("button", { name: "CSV", exact: true }).click(), "printer-cut-list.csv");
result.cutCsv = readFileSync(csv.path, "utf8").split("\n").slice(0, 3);
assert(result.cutCsv[0] === "Profile,Length (mm),Cut angles,Qty,Parts" && /^2020 extrusion,400,Square,4,/.test(result.cutCsv[1]), "the cut-list CSV is the cut_list tool's", result.cutCsv);
await cut.getByRole("button", { name: "Done", exact: true }).click();
since = Date.now();

step("Profiles: a library profile from a sketch region");
await api(page, "POST", `/documents/${docId}/branches/main/ops`, {
  op: { op: "add_feature", tab: tabId, feature: { id: "psk", name: "Rail section", order: "zz", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: { points: [{ id: "a", x: -10, y: -5 }, { id: "b", x: 10, y: -5 }, { id: "c", x: 10, y: 5 }, { id: "d", x: -10, y: 5 }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }], constraints: [] } } } } },
});
await ps.waitIdle(page);
since = Date.now();
await frameMenu();
await click(menuItem("Profiles…"));
const prof = page.locator(".ps-weld-profiles");
await prof.waitFor();
await click(prof.locator("#ps-weld-region"));
await click(page.getByRole("option").first());
await type(prof.getByLabel("Name"), "Rail 20x10");
await click(prof.getByRole("button", { name: "Add profile" }));
await prof.getByText("Rail 20x10", { exact: true }).waitFor({ timeout: 10000 });
const lib = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc.tabs[tabId].kind.collections?.weld_profiles ?? {};
result.library = Object.values(lib).map((p) => ({ name: p.name, region: p.region, loops: p.loops?.length }));
assert(result.library.length === 1 && result.library[0].region === "region:psk:l1+l2+l3+l4" && result.library[0].loops === 1, "the profile is stored as add_profile stores it, following its region", result.library);
lap("profile from a region");
await themed("weld-profiles", async () => {
  if (!(await prof.isVisible().catch(() => false))) {
    await showFrameMenu();
    await menuItem("Profiles…").click();
    await prof.waitFor();
  }
});
if (await prof.isVisible().catch(() => false)) await prof.getByRole("button", { name: "Cancel", exact: true }).click();

// ---------------------------------------------------------------- drawing: the cut-list table
step("Drawing: Insert cut list table");
await shell.addTab(page, "Drawing");
await dt.createDrawing(page);
since = Date.now();
await click(page.getByRole("button", { name: "Cut list table", exact: true }).first());
await waitUntil(async () => {
  const d = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const tab = Object.values(d.tabs).find((t) => t.kind.type === "drawing");
  const sheets = Object.values(tab?.kind.collections?.sheets ?? {});
  result.drawingTable = sheets.flatMap((s) => s.annotations ?? []).find((a) => a.id === "cut_list");
  return !!result.drawingTable;
}, { timeout: 15000, message: "the cut-list table on the sheet" });
const rowsOnSheet = result.drawingTable.rows.map((x) => x.slice(1, 4).join(" "));
result.drawingTable = { columns: result.drawingTable.columns.map((c) => c.header), rows: rowsOnSheet };
assert(rowsOnSheet[0] === "4 2020 extrusion 400" && rowsOnSheet[1] === "8 2020 extrusion 380", "the drawing's cut list lists 4 × 400 and 8 × 380", rowsOnSheet);
lap("drawing cut list");
await themed("weld-drawing-cut-list");

// ---------------------------------------------------------------- server: the bracket design table
step("bracket: plate and pocket (REST), then a five-row design table typed into the grid");
await page.goto(`${url}#/`);
await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
const bDoc = shell.docId(page);
const bTab = Object.values((await api(page, "GET", `/documents/${bDoc}/branches/main`)).doc.tabs).find((t) => t.kind.type === "part_studio").id;
{
  const rect = (x0, y0, x1, y1, p) => ({
    points: [{ id: `${p}a`, x: x0, y: y0 }, { id: `${p}b`, x: x1, y: y0 }, { id: `${p}c`, x: x1, y: y1 }, { id: `${p}d`, x: x0, y: y1 }],
    entities: [{ type: "line", id: `${p}1`, p1: `${p}a`, p2: `${p}b` }, { type: "line", id: `${p}2`, p1: `${p}b`, p2: `${p}c` }, { type: "line", id: `${p}3`, p1: `${p}c`, p2: `${p}d` }, { type: "line", id: `${p}4`, p1: `${p}d`, p2: `${p}a` }],
    constraints: [],
  });
  const ops = [
    { op: "set_variable", tab: bTab, name: "t", expr: "5 mm" },
    { op: "add_feature", tab: bTab, feature: { id: "sk", name: "Outline", order: "a1", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: rect(-30, -20, 30, 20, "l") } } } },
    { op: "add_feature", tab: bTab, feature: { id: "plate", name: "Plate", order: "a2", kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: ["region:sk:l1+l2+l3+l4"] }, operation: { t: "choice", v: "new" }, end: { t: "choice", v: "blind" }, depth: { t: "expr", v: "t" } } } },
    { op: "add_feature", tab: bTab, feature: { id: "skp", name: "Pocket sketch", order: "a3", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: rect(-5, -5, 5, 5, "m") } } } },
    { op: "add_feature", tab: bTab, feature: { id: "pocket", name: "Pocket", order: "a4", kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: ["region:skp:m1+m2+m3+m4"] }, operation: { t: "choice", v: "remove" }, end: { t: "choice", v: "blind" }, depth: { t: "expr", v: "2 mm" } } } },
  ];
  await api(page, "POST", `/documents/${bDoc}/branches/main/ops`, { op: { op: "batch", ops } });
  await ps.bodies(page, { atLeast: 1 });
}
since = Date.now();
await click(railButton("Configurations"));
const cp = panel("configurations");
await cp.waitFor();
for (const c of ["XS", "S", "M", "L", "XL"]) {
  await click(cp.getByRole("button", { name: "Add configuration" }));
  await type(cp.getByLabel("Configuration name"), c);
  await press("Enter", cp.getByLabel("Configuration name"));
  await cp.locator("tbody th").filter({ hasText: new RegExp(`^${c}$`) }).first().waitFor({ timeout: 10000 });
}
for (const param of ["Depth", "Suppressed"]) {
  await click(cp.getByRole("button", { name: "Add column" }));
  await click(page.locator("#ps-dt-feature"));
  await click(page.getByRole("option", { name: "Pocket", exact: true }));
  await click(page.locator("#ps-dt-param"));
  await click(page.getByRole("option", { name: param, exact: true }));
  await click(page.locator(".ps-dt-pick").getByRole("button", { name: "Add column" }));
  await cp.locator("thead th").filter({ hasText: `Pocket.${param.toLowerCase()}` }).first().waitFor({ timeout: 10000 });
}
/** Types into a cell: click it, type (typing starts the edit), Enter. */
async function cell(column, row, value) {
  await click(cp.locator(`button.ps-dt-val[aria-label^="${column} in ${row}:"]`));
  await page.keyboard.type(String(value));
  keys += String(value).length;
  await press("Enter");
  await page.waitForTimeout(150);
}
const sizes = { XS: [3, 1], S: [4, 1.5], M: [5, null], L: [6, 3], XL: [8, null] };
for (const [name, [t, depth]] of Object.entries(sizes)) {
  await cell("t", name, t);
  if (depth != null) await cell("Pocket.depth", name, depth);
}
await cell("Pocket.suppressed", "XL", "suppressed");
lap("design table typed");
await themed("weld-design-table");
const stored = (await api(page, "GET", `/documents/${bDoc}/branches/main`)).doc.tabs[bTab].kind.configurations;
result.configurations = stored;
assert(stored.XL?.["@pocket.suppressed"] === "true" && stored.L?.["@pocket.depth"] === "3 mm" && stored.XS?.t === "3 mm", "the grid stored variable, parameter and suppression overrides", stored);
const want = { XS: 2400 * 3 - 100, S: 2400 * 4 - 150, M: 2400 * 5 - 200, L: 2400 * 6 - 300, XL: 2400 * 8 };
result.volumes = {};
for (const [name, v] of Object.entries(want)) {
  const rr = await api(page, "POST", `/documents/${bDoc}/branches/main/regenerate`, { tab_id: bTab, configuration: name });
  const vol = rr.bodies.reduce((n, b) => n + (b.mass?.volume ?? b.volume ?? 0), 0);
  result.volumes[name] = vol;
  assert(Math.abs(vol - v) < 1e-6 * v, `${name} rebuilds to ${v} mm³`, vol);
}

step("the shown configuration XL suppresses the pocket; the tree says so");
await click(cp.locator("#ps-config-active"));
await click(page.getByRole("option", { name: "XL", exact: true }));
const pocketRow = page.locator(".tree .feat").filter({ hasText: /^Pocket$/ }).first();
await waitUntil(async () => /suppressed in XL/.test((await pocketRow.getAttribute("aria-label")) ?? ""), { timeout: 30000, message: "the Pocket row to read suppressed in XL" });
result.pocketRow = await pocketRow.getAttribute("aria-label");
await pocketRow.locator(".ps-feat-cfgoff").hover();
await page.getByRole("tooltip").filter({ hasText: "Suppressed in XL" }).first().waitFor({ timeout: 3000 }).catch(() => {});
await shot(page, "weld-tree-config-suppressed");
await click(cp.locator("#ps-config-active"));
await click(page.getByRole("option", { name: "Default", exact: true }));

step("a bad cell shows its error on the cell and saves nothing");
await click(cp.locator('button.ps-dt-val[aria-label^="t in M:"]'));
await press("Enter");
await page.locator("input.ps-dt-edit").fill("5 deg");
await press("Enter", page.locator("input.ps-dt-edit"));
const err = cp.locator(".ps-dt-err").first();
await err.waitFor({ timeout: 5000 });
result.badCell = await err.innerText();
assert(/unit mismatch/.test(result.badCell), "the bad cell says unit mismatch", result.badCell);
assert((await page.locator("input.ps-dt-edit").getAttribute("aria-invalid")) === "true", "the cell is aria-invalid", null);
await themed("weld-design-table-error", async () => {
  if (!(await page.locator("input.ps-dt-edit").isVisible().catch(() => false))) {
    await cp.locator('button.ps-dt-val[aria-label^="t in M:"]').click();
    await page.keyboard.press("Enter");
    await page.locator("input.ps-dt-edit").fill("5 deg");
    await page.keyboard.press("Enter");
  }
});
// Esc backs out of the edit (a theme switch for the screenshots may have closed it already).
if (await page.locator("input.ps-dt-edit").isVisible().catch(() => false)) await press("Escape", page.locator("input.ps-dt-edit"));
const after = (await api(page, "GET", `/documents/${bDoc}/branches/main`)).doc.tabs[bTab].kind.configurations;
assert(after.M?.t === "5 mm", "nothing was saved for the bad cell", after.M);

step("paste a block from a spreadsheet");
// Rows read in name order (L, M, S, XL, XS): the block lands on M and S.
await click(cp.locator('button.ps-dt-val[aria-label^="Pocket.depth in M:"]'));
await page.evaluate(() => {
  const data = new DataTransfer();
  data.setData("text/plain", "1.25\n1.75");
  document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
});
await waitUntil(async () => (await api(page, "GET", `/documents/${bDoc}/branches/main`)).doc.tabs[bTab].kind.configurations.S?.["@pocket.depth"] === "1.75 mm", { timeout: 10000, message: "the pasted block" });
assert(true, "a pasted TSV block fills M and S", null);

step("CSV export, delete every configuration, import, same table");
const exp = await download(page, () => click(cp.getByRole("button", { name: "Export CSV" })), "bracket-design-table.csv");
const csvText = readFileSync(exp.path, "utf8");
result.csv = csvText.split("\n");
assert(result.csv.length === 7 && result.csv[0] === "Configuration,t,Pocket.depth,Pocket.suppressed", "Default and five rows with three columns", result.csv);
for (const c of ["XS", "S", "M", "L", "XL"]) {
  await click(cp.getByRole("button", { name: `Actions for ${c}` }));
  await click(menuItem(`Delete ${c}`));
  await cp.locator("tbody th").filter({ hasText: new RegExp(`^${c}$`) }).first().waitFor({ state: "detached", timeout: 10000 });
}
await cp.locator('input[type="file"]').setInputFiles(exp.path);
await cp.locator("tbody th").filter({ hasText: /^XL$/ }).first().waitFor({ timeout: 30000 });
const again = await download(page, () => cp.getByRole("button", { name: "Export CSV" }).click(), "bracket-design-table-2.csv");
assert(readFileSync(again.path, "utf8") === csvText, "the CSV round trip gives the same table", readFileSync(again.path, "utf8"));
lap("design table round trip");

await finish(browser, result);
