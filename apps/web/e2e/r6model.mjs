// @e2e-modes: local server
// E2E for R6-C modelling, through the UI:
//   3D sketch (typed points, bend radius) and Pipe along it, picked from the
//   path field's list; Helix and a spring Pipe along it; Frame of 2020
//   extrusion on a rectangle's lines, mitred, with the Cut list panel and the
//   BOM tab's cut list; Split part and Combine parts from the part menu, and
//   a part colour; Derived parts in a second Component that follow their
//   source. Local mode: the new tools are there, open, and say they need a
//   server.
// Usage: node e2e/r6model.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
/** Closes a selection field's list if it is still open, by clicking the dialog's summary (a stray Esc would cancel the dialog). */
async function closeList() {
  await page.waitForTimeout(300);
  if (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)) {
    await page.locator(".feature-dialog .ps-dialog-summary").first().click({ force: true });
    await page.waitForTimeout(200);
  }
}
const { browser, page } = await launch();
const result = {};

const dialog = () => page.locator(".feature-dialog").first();
const field = (key) => page.locator(`#fp-${key}`).first();
/** Opens a selection field's list (↓) and ticks the items whose names match `re` (all, or the first `n`). */
async function pickFromList(key, re, n = Infinity) {
  await field(key).click();
  let count = 0;
  for (let guard = 0; guard < 20 && count < n; guard++) {
    // Choosing closes the list; the field's list button opens it again.
    if (!(await page.locator(".ui-ref-list").first().isVisible().catch(() => false))) await page.locator(`#fp-${key} .ui-ref-more`).first().click();
    const items = page.getByRole("menuitemcheckbox", { name: re });
    await items.first().waitFor({ timeout: 10000 });
    const states = await items.evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked")));
    const next = states.findIndex((s) => s !== "true");
    if (next < 0) {
      await closeList();
      break;
    }
    // The list animates in: wait for it to settle before the click.
    await page.waitForTimeout(250);
    await items.nth(next).click();
    count++;
    await page.waitForTimeout(150);
    await closeList();
  }
  return count;
}

step("new document");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page).catch(() => {});

if (mode !== "server") {
  step("local: the R6 tools are there and say they need a server");
  await ps.startFeature(page, "3D sketch");
  result.localNote = await dialog().innerText();
  assert(/Requires a Thrivima server/.test(result.localNote), "the 3D sketch dialog says it needs a server", result.localNote.slice(0, 200));
  const done = dialog().getByRole("button", { name: "Done", exact: true });
  assert((await done.getAttribute("aria-disabled")) === "true" || (await done.isDisabled()), "Done stays off in a local document");
  await shot(page, "r6m-local-3dsketch");
  await ps.dialogCancel(page);
  for (const tool of ["Pipe", "Frame", "Derived", "Split part", "Helix and spiral", "Composite curve"]) {
    await ps.startFeature(page, tool);
    await ps.dialogCancel(page);
  }
  result.localTools = "all open";
  await finish(browser, result);
  process.exit(0);
}

const studioOf = (doc) => Object.values(doc.tabs).find((t) => t.kind.type === "part_studio");
const stored = async () => (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const tabId = studioOf(await stored()).id;
const regen = (tab = tabId) => api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tab });
const volume = (r) => r.bodies.reduce((a, b) => a + (b.mass?.volume ?? 0), 0);

step("3D sketch: three typed points, a 10 mm bend");
await ps.startFeature(page, "3D sketch");
const typed = async (x, y, z) => {
  for (const [axis, v] of [["X", x], ["Y", y], ["Z", z]]) await page.getByLabel(`${axis} of a typed point`).fill(String(v));
  await page.getByRole("button", { name: "Add the typed point" }).click();
  await page.waitForTimeout(150);
};
await typed(0, 0, 0);
await typed(0, 0, 60);
await typed(60, 0, 60);
const bend = dialog().getByLabel("Bend radius", { exact: true }).first();
await bend.fill("10");
await bend.press("Tab");
await page.waitForTimeout(1200);
result.s3summary = await dialog().locator(".ps-r6-summary").innerText();
assert(result.s3summary === "3 points, 2 lines", "the panel counts 3 points and 2 lines", result.s3summary);
await shot(page, "r6m-01-3dsketch-dialog");
await ps.dialogDone(page);
await ps.waitIdle(page);

step("Pipe along the 3D sketch, picked from the path field's list");
await ps.startFeature(page, "Pipe");
result.pipePath = await pickFromList("path", /^3D sketch 1/);
await ps.setParam(page, "diameter", "6 mm");
await page.waitForTimeout(800);
await shot(page, "r6m-02-pipe-dialog");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });
let r = await regen();
const want = Math.PI * 9 * (50 + 50 + (Math.PI * 10) / 2);
result.pipeVolume = Math.round(volume(r));
assert(Math.abs(volume(r) - want) / want < 0.01, "the pipe's volume is the section times the bent path's length", { got: volume(r), want });

step("Helix and a spring along it");
await ps.startFeature(page, "Helix and spiral");
await ps.setParam(page, "radius", "12 mm");
await ps.setParam(page, "pitch", "6 mm");
await ps.setParam(page, "turns", "3");
await page.waitForTimeout(500);
await ps.dialogDone(page);
await ps.startFeature(page, "Pipe");
await pickFromList("path", /^Helix and spiral 1/);
await ps.setParam(page, "diameter", "2 mm");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 2 });
r = await regen();
result.curves = (r.curves ?? []).map((c) => c.ref.replace(/^curve:[^:]+/, "curve"));
assert(r.bodies.length === 2 && (r.curves ?? []).length >= 4, "two pipes, and the helix and 3D sketch curves drawn", { bodies: r.bodies.length, curves: result.curves });
await page.keyboard.press("Escape");
await page.locator(".studio-view canvas").first().click({ position: { x: 5, y: 5 } }).catch(() => {});
await page.keyboard.press("f");
await page.waitForTimeout(800);
await shot(page, "r6m-03-pipes");

step("Frame: 2020 extrusion on a 300 × 200 rectangle, mitred");
const rect = { points: [{ id: "a", x: 100, y: 0 }, { id: "b", x: 400, y: 0 }, { id: "c", x: 400, y: 200 }, { id: "d", x: 100, y: 200 }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }], constraints: [] };
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "add_feature", tab: tabId, feature: { id: "frsk", name: "Frame sketch", order: "zz", kind: "sketch", params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: rect } }, suppressed: false } } });
await ps.waitIdle(page);
await ps.startFeature(page, "Frame");
result.frameLines = await pickFromList("path", /^Frame sketch · line/);
await page.waitForTimeout(1500);
await shot(page, "r6m-04-frame-dialog");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 6 });
r = await regen();
result.members = Object.values(r.members ?? {}).map((m) => [m.label, m.length, m.angles]);
assert(result.members.length === 4 && result.members.every((m) => m[0] === "2020 extrusion" && m[2][0] === 45), "four 2020 members mitred at 45°", result.members);
assert(result.members.map((m) => m[1]).sort((a, b) => a - b).join() === "220,220,320,320", "cut lengths 320 and 220 tip to tip", result.members);

step("Cut list panel");
await shell.palette(page, "Cut list");
const panel = page.locator(".ps-r6-cutpanel");
await panel.waitFor({ timeout: 10000 });
result.cutRows = await panel.locator("tbody tr").allInnerTexts();
assert(result.cutRows.length === 2 && /320 mm/.test(result.cutRows[0]) && /\t2\t/.test(result.cutRows[0]), "two rows: 2 × 320 mm and 2 × 220 mm, 45° / 45°", result.cutRows);
await shot(page, "r6m-05-cut-list");
await panel.getByRole("button", { name: "Done", exact: true }).click();

step("Split part, Combine parts and a colour from the part menu");
const before = (await ps.bodies(page)).length;
const firstPart = page.locator(".ps-parts .ps-part").first();
await firstPart.click({ button: "right" });
await page.getByRole("menuitem", { name: "Split part" }).click();
await dialog().getByRole("button", { name: "Front", exact: true }).first().click().catch(async () => {
  await pickFromList("tool", /Front plane/, 1);
});
await page.waitForTimeout(800);
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: before + 1 });
result.afterSplit = (await ps.bodies(page)).length;
assert(result.afterSplit === before + 1, "Split part makes one more part", { before, after: result.afterSplit });
const rows = page.locator(".ps-parts .ps-part");
await rows.nth(0).click();
await rows.nth(1).click({ modifiers: ["Control"] });
await rows.nth(1).click({ button: "right" });
await page.getByRole("menuitem", { name: /^Combine 2 parts$/ }).click();
await page.waitForTimeout(800);
await ps.dialogDone(page);
await page.waitForTimeout(1500);
await ps.waitIdle(page);
result.afterCombine = (await ps.bodies(page)).length;
assert(result.afterCombine === before, "Combine parts merges two parts into one", { after: result.afterCombine });
await rows.nth(0).click({ button: "right" });
await page.getByRole("menuitem", { name: "Colour" }).click();
await page.getByRole("menuitem", { name: "Blue", exact: true }).click();
await page.waitForTimeout(600);
const partsColl = studioOf(await stored()).kind.collections?.parts ?? {};
result.coloured = Object.values(partsColl).filter((p) => Array.isArray(p.color)).length;
assert(result.coloured === 1, "the part's colour is stored with the part", partsColl);
await shot(page, "r6m-06-parts");

step("BOM tab lists the cut list");
await shell.addTab(page, "Bill of materials");
const bomCut = page.locator(".dt-bom-cutlist");
await bomCut.waitFor({ timeout: 30000 });
result.bomCut = await bomCut.locator("tbody tr").allInnerTexts();
assert(result.bomCut.length === 2, "the BOM tab's cut list has the two member lengths", result.bomCut);
await shot(page, "r6m-07-bom-cut-list");

step("Derived: a second Component brings the frame's parts and follows the source");
await shell.addTab(page, "Component");
await page.waitForTimeout(800);
await ps.startFeature(page, "Derived");
await dialog().getByRole("combobox").filter({ hasText: /Choose a Component/ }).first().click();
await page.getByRole("option", { name: "Component 1" }).click();
await page.waitForTimeout(2500);
result.derivedSummary = await dialog().locator(".ps-r6-derived .ps-r6-hint").last().innerText().catch(() => "");
await shot(page, "r6m-08-derived-dialog");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 6 });
const doc2 = await stored();
const derivedTab = Object.values(doc2.tabs).find((t) => t.kind.type === "part_studio" && t.id !== tabId).id;
const src = await regen();
let der = await regen(derivedTab);
result.derived = { source: Math.round(volume(src)), derived: Math.round(volume(der)) };
assert(Math.abs(volume(src) - volume(der)) < 1e-3 && der.bodies.every((b) => b.id.includes(".")), "the derived parts have the source's volume and their own ids", result.derived);
// Change the source: the pipe gets thicker.
const pipe = Object.values(studioOf(doc2).kind.features).find((f) => f.kind === "pipe" && f.params.diameter?.v === "6 mm");
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "set_param", tab: tabId, feature: pipe.id, key: "diameter", value: { t: "expr", v: "8 mm" } } });
der = await regen(derivedTab);
result.derivedAfter = Math.round(volume(der));
assert(result.derivedAfter > result.derived.derived, "after the source pipe grows, the derived parts grow with it", result);
await page.waitForTimeout(1500);
await shot(page, "r6m-09-derived");

await finish(browser, result);
