// @e2e-modes: local server
// E2E (R6-D, UI follow-ups from earlier rounds):
//   1 ViewCube: every face label reads upright from its own view (Bottom was
//     mirrored, Back upside down, Left and Right on their sides). The shots
//     are the evidence; the label mapping itself is unit-tested.
//   2 At 1024 px the sketch value editor opened by the ViewCube moves clear of
//     the cube and the Views chip.
//   3 The home card's thumbnail has no backdrop (transparent corners, an
//     opaque model), so it reads right in both themes.
//   4 Versions & history is a timeline: change badges (Added, Changed, …),
//     the saved version on the rail at its change, Compare and Restore beside
//     a change; Restore is one step that Undo takes back; Enter on a change
//     compares it, and the 3D diff has the ViewCube and Views chip (server).
//     Local mode: the badges show, Compare and Restore say they need a server.
// Screenshots in both themes at 1440 and 1024 px.
// Usage: node e2e/r6ui.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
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

async function themed(name, fn) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(300);
      if (fn) await fn(theme, width);
      await shot(page, `${name}-${theme}-${width}`);
      if (await co.diffDialog(page).isVisible().catch(() => false)) await co.closeDiff(page);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
}

const overlaps = (a, b) => a && b && a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;

// ---------------------------------------------------------------- a part to work on
step("set-up: a new document with a sketch, and in server mode an extrude");
const docId = await shell.newDocument(page);
await page.keyboard.press("Escape");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);
if (server) {
  await ps.startFeature(page, "Extrude");
  // A sketch with one region may already be picked; a click would toggle it off.
  if (!/region 1/.test(await page.locator(".feature-dialog").first().innerText())) await vp.clickAt(page, 0, 0);
  await ps.setParam(page, "depth", "12 mm");
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
}

// ---------------------------------------------------------------- 1 ViewCube labels
step("1 ViewCube: labels upright from every side");
for (const v of ["Top", "Bottom", "Front", "Back", "Left", "Right"]) {
  await vp.setView(page, v);
  const box = await page.locator(".vp-cube-slot").first().boundingBox();
  await page.screenshot({ path: `${out}/cube-${v.toLowerCase()}.png`, clip: { x: box.x - 16, y: box.y - 8, width: box.width + 32, height: box.height + 16 } });
}
await vp.setView(page, "Iso");
assert(true, "cube shots taken from Top, Bottom, Front, Back, Left and Right (cube-*.png)", null);

// ---------------------------------------------------------------- 2 the value editor and the cube
step("2 at 1024 px the value editor keeps clear of the ViewCube and the Views chip");
await page.setViewportSize({ width: 1024, height: 768 });
await page.waitForTimeout(400);
await shell.palette(page, "Sketch on Top");
await sk.waitSketch(page);
{
  // The dimension is placed just left of the orientation block, so the editor would open over it. The
  // points were fixed offsets from the canvas's corner, sized for the 120 px cube; the block (4d6f56a)
  // is a 144 px bezel whose facets turn the view when clicked, and the Views chip sits lower. At the old
  // offsets the placing click landed on a facet (the view swung to "Top back" and the sketch moved
  // out from under the test) and the rectangle's far corner on the chip. Same shapes, measured from
  // the block instead: a 200 px edge 40 px under the placing point, which is 20 px left of the bezel.
  const c = await vp.canvasCenter(page);
  const ob = await page.locator(".vp-ob").first().boundingBox();
  const place = { x: ob.x - 20 - c.x, y: ob.y + 50 - c.y };
  await sk.rect(page, [place.x - 200, place.y + 40], [place.x, place.y + 170]);
  await sk.tool(page, "dimension");
  await page.mouse.click(c.x + place.x - 100, c.y + place.y + 40);
  await page.mouse.click(c.x + place.x, c.y + place.y);
  await sk.dimEditor(page).waitFor({ timeout: 5000 });
  await page.waitForTimeout(300);
  const editor = await sk.dimEditor(page).boundingBox();
  const cube = await page.locator(".vp-cube-slot").first().boundingBox();
  const views = await page.locator(".vp-view-row").first().boundingBox();
  result.island = { editor, cube, views };
  assert(!overlaps(editor, cube) && !overlaps(editor, views), "the value editor covers neither the ViewCube nor the Views chip", result.island);
  await shot(page, "value-editor-1024");
  // Esc backs out one level at a time and ends with "Exit sketch?": discard this sketch.
  for (let i = 0; i < 5 && !(await sk.exitDialog(page).isVisible().catch(() => false)); i++) {
    await page.keyboard.press("Escape");
    // Slower than a double tap, which never asks to leave.
    await page.waitForTimeout(650);
  }
  await sk.exitDialog(page).locator(".sk-exit-discard").click();
  await waitUntil(async () => !(await sk.isSketching(page)), { timeout: 10000, message: "the sketch to close" });
}
await page.setViewportSize({ width: 1440, height: 900 });

// ---------------------------------------------------------------- 4 the history timeline
step("4 Versions & history: a timeline with change badges");
let extrudeSeq = null;
if (server) {
  await co.saveVersion(page, docId, "V1", "main", "Plate at 12 mm");
  await co.setFeatureParam(page, docId, "main", "Extrude 1", "depth", "30 mm");
  extrudeSeq = await co.branchHead(page, docId, "main");
}
await co.openPanel(page, "History");
await co.historyRows(page, { atLeast: server ? 3 : 2, timeout: 15000 });
const drawer = page.locator(".history-drawer").first();
const badges = await drawer.locator(".co-history-badge").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
result.badges = badges;
assert(badges.length >= 2 && badges.every((b) => ["Added", "Removed", "Changed", "Undo", "Redo", "Merge", "Restore"].includes(b)), "every change has a badge that says what kind it is", badges);
assert(badges.includes("Added"), "adding the sketch or extrude reads Added", badges);
if (server) {
  assert(badges[0] === "Changed", "the new depth reads Changed", badges);
  const order = await drawer.locator(".co-history > li").evaluateAll((els) => els.map((e) => (e.classList.contains("co-history-version") ? `version:${e.querySelector(".co-history-version-name")?.textContent}` : "changes")));
  result.timelineOrder = order;
  assert(order[0] === "changes" && order[1] === "version:V1" && order[2] === "changes", "V1 sits on the rail below the change made after it", order);
  assert(await drawer.locator(".co-history-now").count() === 1, "the newest change is marked Now", null);
}
await themed("history-timeline", async () => {
  await co.openPanel(page, "History");
  await drawer.locator(".co-history-row").nth(1).hover();
});

step("4 Compare and Restore beside a change");
const second = drawer.locator(".co-history-row").nth(1);
await second.hover();
const restoreBtn = second.getByRole("button", { name: "Restore to this change" });
const compareBtn = second.getByRole("button", { name: "Compare with current" });
await restoreBtn.waitFor({ timeout: 5000 });
if (!server) {
  // The kit gives a disabled control aria-disabled and keeps it focusable, so its reason can be read.
  const dis = await restoreBtn.evaluate((b) => b.getAttribute("aria-disabled") === "true" || b.disabled);
  assert(dis, "local mode: Restore is there but disabled (Needs a Thrivima server)", null);
  assert(await compareBtn.evaluate((b) => b.getAttribute("aria-disabled") === "true" || b.disabled), "local mode: Compare is disabled with a reason", null);
} else {
  const depth = async () => {
    const d = await co.branchDoc(page, docId, "main");
    for (const t of Object.values(d.tabs)) if (t.kind.type === "part_studio") for (const f of Object.values(t.kind.features)) if (f.name === "Extrude 1") return f.params.depth?.v;
    return null;
  };
  const before = await co.branchHead(page, docId, "main");
  await restoreBtn.click();
  await co.waitBranchHead(page, docId, "main", before + 1);
  assert((await depth()) === "12 mm", "Restore puts the depth back to 12 mm", await depth());
  await waitUntil(async () => (await drawer.locator(".co-history-badge").first().getAttribute("aria-label")) === "Restore", { timeout: 10000, message: "the restore at the top" }).catch(() => {});
  const top = (await drawer.locator(".co-history-summary").first().innerText()).trim();
  result.restoreTop = top;
  assert(/^Restored change \d+/.test(top) && (await drawer.locator(".co-history-badge").first().getAttribute("aria-label")) === "Restore", "the restore is one change, named and badged Restore", top);
  await sk.headerUndo(page);
  await co.waitBranchHead(page, docId, "main", before + 2);
  assert((await depth()) === "30 mm", "one Undo takes the restore back (30 mm)", await depth());

  step("4 keyboard: arrows move along the timeline, Enter compares, the 3D diff has view controls");
  await drawer.locator(".co-history-row").first().focus();
  await page.keyboard.press("ArrowDown");
  const moved = await page.evaluate(() => document.activeElement?.className ?? "");
  assert(/co-history-row|co-history-version/.test(moved), "arrow keys move focus along the timeline rows and version marks", moved);
  // End: the oldest change, which surely differs from now. Enter compares it.
  await page.keyboard.press("End");
  const focused = await page.evaluate(() => document.activeElement?.textContent ?? "");
  result.comparedWith = focused;
  await page.keyboard.press("Enter");
  const cmp = page.locator(".co-compare").first();
  await cmp.waitFor({ timeout: 10000 });
  result.compareTitle = await cmp.locator(".co-compare-title").innerText();
  assert(/→ main/.test(result.compareTitle), "Enter on a change compares it with now", result.compareTitle);
  await co.open3dDiff(page);
  const dlg = co.diffDialog(page);
  assert((await dlg.locator(".vp-cube-slot").count()) >= 1 && (await dlg.getByRole("button", { name: "Views", exact: true }).count()) >= 1, "the 3D diff has the ViewCube and the Views menu", null);
  await co.diffMode(page, "Side by side");
  await page.waitForTimeout(800);
  const cubes = await dlg.locator(".vp-cube-slot").count();
  result.diffCubes = cubes;
  assert(cubes === 2, "side by side, each pane has its view controls", cubes);
  // A Views command on one pane turns both (the cameras move together).
  const views = async () => {
    await dlg.getByRole("button", { name: "Views", exact: true }).first().click();
    await page.getByRole("menuitem", { name: "Isometric", exact: true }).first().click();
    await page.waitForTimeout(700);
  };
  await views();
  // The theme is chosen from the header, which the modal covers: close, choose, open again.
  await co.closeDiff(page);
  await themed("diff-3d-viewcontrols", async () => {
    await co.open3dDiff(page);
    await co.diffMode(page, "Side by side");
    await page.waitForTimeout(600);
    await views();
  });
  await co.closeDiff(page).catch(() => page.keyboard.press("Escape"));

  step("4 the version mark opens the version read-only");
  await co.openPanel(page, "History");
  const mark = drawer.locator(".co-history-version").first();
  await mark.focus();
  await page.keyboard.press("Enter");
  const view = page.getByRole("dialog", { name: /V1 · read-only/ });
  await view.waitFor({ timeout: 10000 });
  assert(true, "Enter on V1 opens it read-only", null);
  await page.keyboard.press("Escape");
}

// ---------------------------------------------------------------- 3 thumbnails without a backdrop
step("3 the home card's picture has no backdrop and reads in both themes");
if (!server) {
  // Local mode builds no extrude; the sample's OpenSCAD model gives the picture a body.
  await page.goto(`${url}#/`);
  await shell.newFromSample(page);
  await page.locator(".scad-tab canvas, .studio-view canvas").first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(16000);
} else {
  // The picture is taken about 2 s after the document settles, then every 12 s.
  await page.waitForTimeout(3000);
}
await page.goto(`${url}#/`);
const img = page.locator(".doc-thumb-img").first();
await img.waitFor({ timeout: 20000 });
result.thumbnail = await img.evaluate(async (el) => {
  await el.decode();
  const c = document.createElement("canvas");
  c.width = el.naturalWidth;
  c.height = el.naturalHeight;
  const g = c.getContext("2d");
  g.drawImage(el, 0, 0);
  const d = g.getImageData(0, 0, c.width, c.height).data;
  let opaque = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 250) opaque++;
  const corner = (x, y) => d[(y * c.width + x) * 4 + 3];
  return { w: c.width, h: c.height, corners: [corner(0, 0), corner(c.width - 1, 0), corner(0, c.height - 1), corner(c.width - 1, c.height - 1)], opaque };
});
assert(result.thumbnail.corners.every((a) => a === 0), "the picture's corners are transparent (no theme backdrop)", result.thumbnail);
assert(result.thumbnail.opaque > 500, "the model itself is opaque", result.thumbnail);
await themed("home-thumbnail");

if (server) {
  const me = await api(page, "GET", "/auth/me");
  result.user = me.user?.email;
}
await finish(browser, result);
