// @e2e-modes: server
// E2E: Part Studio dialogs while drawing a CAD book's exercises (book survey,
// slices 3d-a..3d-d). Finish sketch keeps the sketch's view, so its regions and
// lines are clicked where they were drawn; a ring sketch's Extrude starts with
// the ring, and unticking it in the list removes it; region rows say which
// region they are and light it while pointed at; Revolve's Axis list offers
// sketch lines, edges and round faces, and a sketch line clicked in the view is
// taken; Mirror's plane list has Plane features; a double-click on a Plane row
// sketches on it; Hole's Axis (sketch or surface normal) is in the main fields;
// an edge list ticks several edges without closing.
// Usage: node e2e/book-3dui.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);

const studio = async (id) => {
  const doc = (await api(page, "GET", `/documents/${id}/branches/main`)).doc;
  return Object.values(doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
};
const featureNamed = async (id, name) => Object.values((await studio(id))?.kind?.features ?? {}).find((f) => f.name === name);
const regen = async (id) => api(page, "POST", `/documents/${id}/branches/main/regenerate`, { tab_id: (await studio(id)).id });
const volume = (r) => r.bodies.reduce((a, b) => a + (b.mass?.volume ?? 0), 0);
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 20 });
  await page.waitForTimeout(80);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
};
const circle = async (d, x, y) => {
  await page.keyboard.type(String(d));
  await page.keyboard.press("Tab");
  await page.keyboard.type(String(x));
  await page.keyboard.press("Tab");
  await page.keyboard.type(String(y));
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
};
const orientation = () => page.locator('[aria-label^="Orientation:"]').first().getAttribute("aria-label");
const listRows = () => page.getByRole("menuitemcheckbox");
const openList = async (key) => {
  if (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)) return;
  await page.locator(`#fp-${key} .ui-ref-more`).first().click();
  await page.locator(".ui-ref-list").first().waitFor({ timeout: 8000 });
  await page.waitForTimeout(250);
};
const closeList = async () => {
  for (let i = 0; i < 3 && (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)); i++) {
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
  }
};
const chips = (key) => page.locator(`#fp-${key} .ui-ref-chip-label`).allInnerTexts();
/** Sketch → screen, read from the line tool's X/Y readout with Shift held (no snapping), as the book survey does. */
async function calibrate() {
  const c = await canvasCenter(page);
  const read = async (x, y) => {
    for (let i = 0; i < 6; i++) {
      await page.mouse.move(x + i, y + i, { steps: 2 });
      await page.waitForTimeout(200);
      const t = await page.locator(".sk-hud .sk-hud-readout").first().innerText({ timeout: 800 }).catch(() => "");
      const n = [...t.replace(/−/g, "-").matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
      if (n.length >= 2) return [n[0], n[1], x + i, y + i];
    }
    throw new Error("no X/Y readout");
  };
  await page.keyboard.press("l");
  await page.keyboard.down("Shift");
  const a = await read(c.x - 200, c.y + 150);
  const b = await read(c.x + 200, c.y - 150);
  await page.keyboard.up("Shift");
  await page.keyboard.press("Escape");
  const sx = (b[2] - a[2]) / (b[0] - a[0]), sy = (b[3] - a[3]) / (b[1] - a[1]);
  return (x, y) => [a[2] + (x - a[0]) * sx, a[3] + (y - a[1]) * sy];
}

await page.getByRole("button", { name: "New document" }).first().click();
const docId = await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
await page.locator(".tree").getByText("Front", { exact: true }).first().waitFor({ timeout: 30000 });
await shell.waitLive(page).catch(() => {});
await page.waitForTimeout(800);

// ---------------------------------------------------------------- ring: preselect, list untick, labels
step("A ring sketch: Finish keeps the sketch's view");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await page.keyboard.press("c");
await circle(70, 0, 105);
await circle(60, 0, 105);
await page.keyboard.press("Escape");
await page.keyboard.press("f");
await page.waitForTimeout(700);
result.viewInSketch = await orientation();
await sk.finish(page);
await ps.waitIdle(page);
await page.waitForTimeout(900);
result.viewAfterFinish = await orientation();
assert(/looking at front/i.test(result.viewAfterFinish ?? "") && result.viewAfterFinish === result.viewInSketch, "Finish sketch leaves the camera on the sketch it drew", result);

step("Extrude starts with the ring; its list row says so; unticking it once removes it");
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
result.ringChips = await chips("profiles");
assert(result.ringChips.length === 1 && /with 1 hole/.test(result.ringChips[0]), "the preselected profile is the ring (the region with the hole), not the disk", result.ringChips);
await openList("profiles");
result.ringRows = (await listRows().allInnerTexts()).map((t) => t.trim());
// A point inside each region (book phase 3): the ring's is in its wall, the bore's disk reads "hole".
assert(result.ringRows.some((t) => /Ø70\.00 ring with 1 hole · 1,021 mm² · at \(0\.00, 74\.38\)/.test(t)) && result.ringRows.some((t) => /Ø60\.00 hole · 2,827 mm² · at \(0\.00, 105\.00\)/.test(t)), "region rows give shape, area and position", result.ringRows);
const ringRow = listRows().filter({ hasText: "with 1 hole" }).first();
await ringRow.hover();
await page.waitForTimeout(300);
await shot(page, "r1-ring-row-hover");
await ringRow.click();
await page.waitForTimeout(400);
result.afterUntick = await chips("profiles");
assert(result.afterUntick.length === 0, "one untick in the list removes the dialog's own preselection", result.afterUntick);
await ringRow.click();
await page.waitForTimeout(300);
await closeList();
await page.locator("#fp-depth").first().fill("10");
await ps.dialogDone(page);
await ps.waitIdle(page);
const ex1 = await featureNamed(docId, "Extrude 1");
result.extrudeProfiles = ex1?.params.profiles?.v;
assert(result.extrudeProfiles?.length === 1 && /c\d+-c\d+|-/.test(result.extrudeProfiles[0]), "Extrude 1 takes the ring alone", result.extrudeProfiles);

// ---------------------------------------------------------------- revolve about a sketch line
step("Revolve: the Axis list offers sketch lines and edges; a line clicked in the view is taken");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await page.keyboard.press("r");
await typed("40, 0");
await typed("60, 20");
await page.keyboard.press("Escape");
await page.keyboard.press("l");
await typed("0, -10");
await typed("0, 40");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("f");
await page.waitForTimeout(800);
const S = await calibrate();
await sk.finish(page);
await ps.waitIdle(page);
await page.waitForTimeout(900);
await ps.startFeature(page, "Revolve");
await page.locator("#fp-axis").first().click();
await openList("axis");
result.axisRows = (await listRows().allInnerTexts()).map((t) => t.trim());
assert(result.axisRows.some((t) => /^Sketch 2 · line 50 mm · \(0\.00, −10\.00\) → \(0\.00, 40\.00\)/.test(t)), "the sketch line is in the Axis list, by length and ends", result.axisRows.slice(0, 12));
assert(result.axisRows.some((t) => /^Edge of Extrude 1 · ⌀70\.00 mm/.test(t)) && result.axisRows.some((t) => /^Round face of Extrude 1 · ⌀60.00 mm/.test(t)), "circular edges (exact ⌀70.00) and round faces are listed too", result.axisRows.length);
await closeList();
await page.locator("#fp-axis").first().click();
const [ax, ay] = S(0, 30);
await page.mouse.click(ax, ay);
await page.waitForTimeout(500);
result.axisChip = await chips("axis");
assert(result.axisChip.length === 1 && /^Sketch 2 · line/.test(result.axisChip[0]), "a click on the sketch line in the view fills Axis", result.axisChip);
result.revolveProfile = await chips("profiles");
await ps.dialogDone(page);
await ps.waitIdle(page);
const r1 = await regen(docId);
result.revolveStatus = Object.values(r1.features).map((f) => f.status);
result.volume = +volume(r1).toFixed(1);
const ring = Math.PI * (35 ** 2 - 30 ** 2) * 10;
const rev = Math.PI * (60 ** 2 - 40 ** 2) * 20;
assert(Math.abs(result.volume - (ring + rev)) < 0.002 * (ring + rev), "the revolve turned the rectangle about the drawn line", { got: result.volume, want: +(ring + rev).toFixed(1) });

// ---------------------------------------------------------------- planes
step("Plane features: in Mirror's plane list; a double-click sketches on one");
await ps.startFeature(page, "Plane");
await page.locator("#fp-offset").first().fill("20");
await ps.dialogDone(page);
await ps.waitIdle(page);
await ps.startFeature(page, "Mirror");
const planeField = page.locator("#fp-plane, #fp-mirror_plane").first();
const key = (await planeField.getAttribute("id")).slice(3);
await planeField.click();
await openList(key);
result.mirrorPlanes = (await listRows().allInnerTexts()).map((t) => t.trim());
assert(result.mirrorPlanes.includes("Plane 1"), "Mirror's plane list has Plane 1", result.mirrorPlanes.slice(0, 8));
await closeList();
await ps.dialogCancel(page);
await page.locator(".tree .feat").filter({ hasText: "Plane 1" }).first().dblclick();
result.sketchOnPlane = await page.getByRole("button", { name: "Finish sketch" }).waitFor({ timeout: 8000 }).then(() => true, () => false);
assert(result.sketchOnPlane, "a double-click on the Plane 1 row starts a sketch on it", result.sketchOnPlane);
if (result.sketchOnPlane) {
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  const cancel = page.getByRole("button", { name: /^(Cancel sketch|Cancel)$/ }).first();
  if (await cancel.isVisible().catch(() => false)) await cancel.click();
  const discard = page.getByRole("button", { name: /Discard|Leave|Exit/ }).first();
  if (await discard.isVisible({ timeout: 1000 }).catch(() => false)) await discard.click();
  await page.getByRole("button", { name: "Finish sketch" }).waitFor({ state: "hidden", timeout: 8000 }).catch(() => {});
}

// ---------------------------------------------------------------- hole axis
step("Hole: Axis (sketch or surface normal) is a main field, laid out and clickable");
await ps.startFeature(page, "Hole");
const surface = page.locator("#fp-axis").getByRole("radio", { name: "Surface normal" }).first();
result.holeAxisBox = await surface.boundingBox();
assert(!!result.holeAxisBox && result.holeAxisBox.width > 0 && result.holeAxisBox.height > 0, "Surface normal is on screen without unfolding a section", result.holeAxisBox);
await surface.click();
result.holeAxis = await page.locator("#fp-axis [data-state=on], #fp-axis [aria-checked=true]").first().innerText().catch(() => "");
assert(/Surface normal/.test(result.holeAxis), "one click chooses Surface normal", result.holeAxis);
await ps.dialogCancel(page);

// ---------------------------------------------------------------- select all of a sketch
step("Two separate rectangles: \"Select all of Sketch N\" is the list's first row and a button under the empty field");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await page.keyboard.press("r");
await typed("100, 100");
await typed("120, 110");
await typed("140, 100");
await typed("160, 110");
await page.keyboard.press("Escape");
await sk.finish(page);
await ps.waitIdle(page);
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
const allButton = page.locator("#fp-profiles").locator("xpath=ancestor::div[contains(@class,'ps-ref')]").getByRole("button", { name: /^Select all of Sketch \d+ \(2\)$/ });
result.selectAllButton = await allButton.isVisible().catch(() => false);
await openList("profiles");
result.firstListItem = (await page.locator(".ui-ref-list [role^=menuitem]").first().innerText()).trim();
await closeList();
assert(/^Select all of Sketch \d+ \(2\)$/.test(result.firstListItem), "the list starts with Select all of the sketch just finished", result.firstListItem);
assert(result.selectAllButton, "the empty field offers the same as a button", result.selectAllButton);
if (result.selectAllButton) await allButton.click();
await page.waitForTimeout(300);
result.selectAllChips = (await chips("profiles")).length;
assert(result.selectAllChips === 2, "one click takes both rectangles", result.selectAllChips);
await ps.dialogCancel(page);

// ---------------------------------------------------------------- edge list keeps open
step("Fillet: the edge list ticks two edges without closing");
await ps.startFeature(page, "Fillet");
await page.locator("#fp-edges").first().click();
await openList("edges");
const edgeRows = listRows().filter({ hasText: /^Edge of Extrude 1/ });
await edgeRows.nth(0).click();
await page.waitForTimeout(300);
result.edgeListStaysOpen = await page.locator(".ui-ref-list").first().isVisible().catch(() => false);
if (result.edgeListStaysOpen) await edgeRows.nth(1).click();
await page.waitForTimeout(300);
await closeList();
result.edgeChips = await chips("edges");
assert(result.edgeListStaysOpen && result.edgeChips.length === 2, "two clicks in the edge list tick two edges", result);
await ps.dialogCancel(page);
await shot(page, "r9-end");

await finish(browser, result);
