// E2E: Mate in the Component (gc-features regen/mate.rs, the assembly's mate types and solver).
//   1. Two blocks from sketches made through the API and extruded in the app.
//   2. Toolbar Mate ▸ Fastened: the top of A, then the bottom of B, both picked from the fields' lists; B lands on A.
//   3. Edit it to Revolute with Turn 90°: B turns about the mate's axis; the tree shows the revolute glyph.
//   4. Flip turns the part over; Undo puts it back.
// @e2e-modes: server
// Usage: node e2e/psmate.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const dialog = () => page.locator(".feature-dialog").first();
const field = (key) => page.locator(`#fp-${key}`).first();
/** Closes a field's list by clicking the dialog's own summary (Escape would cancel the dialog). */
async function closeList() {
  if (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)) {
    await page.locator(".feature-dialog .ps-dialog-summary").first().click({ force: true });
    await page.waitForTimeout(200);
  }
}
/** Opens a selection field's list and ticks the first item whose name matches `re`. */
async function pickFromList(key, re) {
  await field(key).click();
  if (!(await page.locator(".ui-ref-list").first().isVisible().catch(() => false))) await page.locator(`#fp-${key} .ui-ref-more`).first().click();
  const items = page.getByRole("menuitemcheckbox", { name: re });
  await items.first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(250);
  const name = (await items.first().innerText()).trim();
  await items.first().click();
  await page.waitForTimeout(150);
  await closeList();
  return name;
}
async function listNames(key) {
  await field(key).click();
  if (!(await page.locator(".ui-ref-list").first().isVisible().catch(() => false))) await page.locator(`#fp-${key} .ui-ref-more`).first().click();
  await page.getByRole("menuitemcheckbox").first().waitFor({ timeout: 10000 });
  const names = await page.getByRole("menuitemcheckbox").allInnerTexts();
  await closeList();
  return names.map((n) => n.trim());
}

step("setup: two blocks");
assert(await shell.serverMode(url), "needs a server");
await shell.register(page, url, { prefix: "psmate" });
const docId = await shell.newDocument(page);
await shell.waitLive(page);
await page.keyboard.press("Escape");
const doc = async () => (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const tabId = Object.values((await doc()).tabs).find((t) => t.kind.type === "part_studio").id;
const rect = (x0, y0, x1, y1) => ({
  points: [{ id: "a", x: x0, y: y0 }, { id: "b", x: x1, y: y0 }, { id: "c", x: x1, y: y1 }, { id: "d", x: x0, y: y1 }],
  entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }],
  constraints: [],
});
const sketch = (id, name, order, g) => ({ op: "add_feature", tab: tabId, feature: { id, name, order, kind: "sketch", params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: g } }, suppressed: false } });
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "batch", ops: [sketch("ska", "Base sketch", "b", rect(0, 0, 40, 30)), sketch("skb", "Block sketch", "c", rect(100, 50, 120, 60))] } });
await ps.waitIdle(page);
for (const [name, depth] of [["Base sketch", "10 mm"], ["Block sketch", "20 mm"]]) {
  await ps.startFeature(page, "Extrude");
  await pickFromList("profiles", new RegExp(`^${name}`));
  await ps.setParam(page, "depth", depth);
  await ps.dialogDone(page);
}
await ps.bodies(page, { atLeast: 2 });
const regen = async () => api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tabId });
// For a box, the extremes of its faces' centroids are its bounding box.
const boxOf = (r, i) => {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const f of r.bodies[i].faces ?? []) for (let a = 0; a < 3; a++) { lo[a] = Math.min(lo[a], f.origin[a]); hi[a] = Math.max(hi[a], f.origin[a]); }
  return [lo.map((v) => Math.round(v * 1000) / 1000), hi.map((v) => Math.round(v * 1000) / 1000)];
};

step("Mate ▸ Fastened from the toolbar");
await page.getByRole("button", { name: "Mate types" }).first().click();
await page.getByRole("menuitem", { name: "Fastened" }).click();
await dialog().waitFor();
result.firstChoices = (await listNames("first")).slice(0, 20);
await shot(page, "psmate-01-dialog");
result.first = await pickFromList("first", /^End face of Extrude 1$/);
result.second = await pickFromList("second", /^Start face of Extrude 2$/);
await page.waitForTimeout(1500);
await shot(page, "psmate-02-preview");
await ps.dialogDone(page);
await ps.waitIdle(page);
let r = await regen();
result.fastened = boxOf(r, 1);
assert(Math.abs(result.fastened[0][2] - 10) < 1e-3 && Math.abs(result.fastened[1][2] - 30) < 1e-3, "B sits on A's top", result.fastened);
await shot(page, "psmate-03-fastened");

step("edit to Revolute, Turn 90°");
await ps.editFeature(page, "Mate 1");
await dialog().getByRole("combobox", { name: /Mate type/ }).click();
await page.getByRole("option", { name: "Revolute", exact: true }).click();
await ps.setParam(page, "turn", "90 deg");
await page.waitForTimeout(800);
await ps.dialogDone(page);
await ps.waitIdle(page);
r = await regen();
result.turned = boxOf(r, 1);
const w = (b) => [b[1][0] - b[0][0], b[1][1] - b[0][1]].map((v) => Math.round(v));
assert(w(result.turned).join() === "10,20", "the 20 × 10 block turned a quarter", result.turned);
await shot(page, "psmate-04-revolute");

step("flip, then undo");
await ps.editFeature(page, "Mate 1");
await dialog().getByRole("checkbox", { name: /Flip/ }).click();
await ps.dialogDone(page);
await ps.waitIdle(page);
r = await regen();
result.flipped = boxOf(r, 1);
assert(result.flipped[0][2] < 0, "flipped into A", result.flipped);
await page.keyboard.press("Control+z");
await waitUntil(async () => boxOf(await regen(), 1)[0][2] > 9, { timeout: 15000, message: "undo" });
result.tree = (await ps.treeFeatures(page)).slice(-1);
await finish(browser, result);
