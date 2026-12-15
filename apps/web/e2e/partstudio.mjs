// E2E (local and server mode): the Component, plan §4.6 acceptance criteria
// 1 to 8, and the Round 2 critic findings and addendum items (UX-B, UX-C, UX-E).
//   1. Typing "4.5 mm" into the Fillet radius and pressing Done adds exactly
//      one history entry; no preview is requested for "4.5 m".
//   2. The canvas keeps its box while feature dialogs open and close.
//   3. One click on a sketch region adds exactly one chip; a region under the
//      solid is never picked, and a used (hidden) sketch is not either.
//   4. A feature created while rolled back appears directly under the bar
//      position and rebuilds.
//   5. The toolbar never scrolls at 1024, 1280 and 1440 px, with and without a
//      dock, and the priority-1 tools stay visible.
//   6. Keyboard only: into the tree, ↓ to "Extrude 1", Enter edits, Esc
//      cancels, Delete removes, the Undo toast restores.
//   7. Context menus on a face, an edge, empty canvas, a feature row, a part
//      row, the rollback bar and a status item: items, inside the viewport,
//      Esc gives focus back (UX-B).
//   8. The status bar measures one face (area) and two parallel faces
//      (distance) (UX-E).
// Plus: the dialog's keys (Esc puts a changed field back first; Enter and Esc
// work from the canvas); local mode says up front that kernel tools need a
// server and never adds a feature that cannot build (critical); a part is
// renamed by double-click, F2 and the context menu, and an assembly inserts it
// by that name (critical); a rejected pick says why; Hole places a location
// where a flat face is clicked; a part exports from its menu (STL, STEP) and the
// sketch's Project tool (U) copies model edges into the sketch; the "Next step"
// chip and the selection mini-toolbar (UX-C).
// @e2e-modes: local server
// Usage: node e2e/partstudio.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { api, args, assert, download, evaluateSettled, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();

// Preview requests (C9), newest last, with the parameters they preview.
const previews = [];
page.on("request", (r) => {
  if (!/\/regenerate$/.test(new URL(r.url()).pathname)) return;
  try {
    const body = JSON.parse(r.postData() ?? "{}");
    if (body.preview) previews.push(JSON.stringify(body.preview));
  } catch {
    // Not JSON: not ours.
  }
});

step("new document");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page);
const server = mode === "server";

/** History entries of the document: the server's in server mode, the local session's records otherwise. */
async function historyLength() {
  if (server) return (await api(page, "GET", `/documents/${docId}/branches/main/history`)).ops.length;
  return evaluateSettled(page, (id) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("graphicad.local.") && k.endsWith(id)) ?? `graphicad.local.${id}`;
    return JSON.parse(localStorage.getItem(key) ?? "{}").records?.length ?? 0;
  }, docId);
}
/** Waits until the server holds `n` history entries (its echo lags the click a little). */
async function historyAtLeast(n) {
  await waitUntil(async () => (await historyLength()) >= n, { timeout: 10000, message: `${n} history entries` }).catch(() => {});
  return historyLength();
}
const doneButton = () => page.locator(".feature-dialog").first().getByRole("button", { name: "Done", exact: true });

step("acceptance 5: the toolbar never scrolls");
await page.locator(".studio-toolbar").first().waitFor();
for (const width of [1440, 1280, 1024]) {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(400);
  const fit = await ps.toolbarFit(page);
  assert(fit.scroll <= fit.client, `the toolbar does not scroll at ${width} px`, fit);
  assert(!fit.hidden.length, `the priority-1 tools are visible at ${width} px`, fit.hidden);
}
// A dock panel narrows the row: groups go into More, never off the edge.
await page.getByRole("button", { name: "Versions & history", exact: true }).click();
for (const width of [1440, 1280]) {
  await page.setViewportSize({ width, height: 900 });
  await page.waitForTimeout(400);
  const fit = await ps.toolbarFit(page);
  assert(fit.scroll <= fit.client, `with a dock open the toolbar does not scroll at ${width} px`, fit);
  assert(!fit.hidden.length, `with a dock open the priority-1 tools are visible at ${width} px`, fit.hidden);
}
await page.getByRole("button", { name: "Versions & history", exact: true }).click();
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(300);
assert(await page.locator(".ps-start").filter({ hasText: "Start your part" }).isVisible(), "the empty studio offers a start card");
await shot(page, "ps0-empty-studio");
// The card has a close button and remembers the choice per document.
await page.getByRole("button", { name: "Dismiss start card", exact: true }).click();
await page.locator(".ps-start").waitFor({ state: "detached", timeout: 3000 });
assert(true, "the start card closes from its own button");
assert(
  await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("graphicad.startCardDismissed.") && localStorage.getItem(k) === "1")),
  "dismissing the start card is remembered",
);

step("acceptance 9: Sketch with nothing selected asks for a plane");
await page.locator(".studio-toolbar").getByRole("button", { name: "Sketch", exact: true }).first().click();
const planePrompt = page.getByRole("region", { name: "Pick a sketch plane" });
await planePrompt.waitFor({ timeout: 4000 });
assert(await planePrompt.getByRole("button", { name: "Front", exact: true }).isVisible(), "the prompt offers Top, Front and Right", await planePrompt.innerText());
await waitUntil(async () => (await page.evaluate(() => document.activeElement?.textContent)) === "Top", { timeout: 3000, message: "focus on Top" }).catch(() => {});
assert((await page.evaluate(() => document.activeElement?.textContent)) === "Top", "focus waits on Top, so Enter sketches there", await page.evaluate(() => document.activeElement?.textContent));
assert(!(await page.locator(".ps-start").count()), "the start card steps aside for the prompt");
await shot(page, "ps0b-plane-pick");
await page.keyboard.press("Escape");
await planePrompt.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
assert(!(await planePrompt.count()), "Esc gives up without a sketch", await ps.treeFeatures(page));
assert(!(await ps.treeFeatures(page)).length, "and adds nothing to the tree", await ps.treeFeatures(page));

step("local mode: kernel tools say they need a server");
if (!server) {
  await ps.startFeature(page, "Fillet");
  const note = await page.locator(".feature-dialog .ps-dialog-issue").innerText().catch(() => "");
  assert(/Requires a Thrivima server/.test(note), "a kernel tool's dialog says up front that it needs a server", note);
  assert((await doneButton().getAttribute("aria-disabled")) === "true", "its Done is off", await doneButton().getAttribute("aria-disabled"));
  await ps.dialogCancel(page);
}

step("plate with a hole on Top");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-200, -120], [200, 120]);
await sk.circle(page, [0, 0], [60, 0]);
await sk.finish(page);
await ps.waitIdle(page);
if (server) {
  const next = await page.locator(".ps-next").innerText().catch(() => "");
  assert(/Extrude Sketch 1/.test(next), 'after a sketch the "Next step" chip offers to extrude it (UX-C)', next);
}

step("acceptance 3: one click, one region");
await ps.startFeature(page, "Extrude");
// Between the rectangle and the circle: the plate region.
await vp.clickAt(page, -150, 0);
let chips = await ps.chips(page);
assert(chips.length === 1, "one click on a sketch region adds exactly one chip", chips);
assert(/Sketch 1 · region/.test(chips[0] ?? ""), "the chip names the sketch and the region", chips);

step("acceptance 1, draft: the depth commits with Done only");
const h1 = await historyLength();
const depth = page.locator("#fp-depth");
await depth.click();
await depth.fill("");
await depth.pressSequentially("20 m", { delay: 50 });
const typedAt = previews.length;
await page.waitForTimeout(900);
assert(!previews.slice(typedAt).some((p) => p.includes('"20 m"')), 'no preview is requested for "20 m" on its way to "20 mm"', previews.slice(typedAt));
await depth.pressSequentially("m", { delay: 50 });
if (server) {
  await waitUntil(() => previews.some((p) => p.includes('"20 mm"')), { timeout: 8000, message: 'a preview of "20 mm"' }).catch(() => {});
  assert(previews.some((p) => p.includes('"20 mm"')), 'a preview of "20 mm" is requested', previews.length);
  await page.waitForTimeout(600);
  const label = await page.locator(".ps-labels .ps-value-chip").first().innerText().catch(() => "");
  assert(/20\.00 mm/.test(label), "the preview labels the depth on the model (UX-E)", label);
  await shot(page, "ps2-extrude-preview");
}
assert((await historyLength()) === h1, "typing in a dialog writes nothing to the history", { before: h1, after: await historyLength() });
if (server) {
  await ps.dialogDone(page);
  const h2 = await historyAtLeast(h1 + 1);
  assert(h2 === h1 + 1, "Done adds exactly one history entry", { before: h1, after: h2 });
  const tree = await ps.treeFeatures(page);
  assert(tree.some((t) => t.includes("Extrude 1")), 'the tree shows "Extrude 1"', tree);
  const bodies = await ps.bodies(page, { atLeast: 1 });
  assert(bodies.length === 1, "the extrude makes one part", bodies);
} else {
  // Local: Done stays off with its reason, and nothing that cannot build is added (critical finding).
  // Done is aria-disabled (it stays focusable for its reason): a real click on it must do nothing.
  await doneButton().click({ force: true });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  assert((await page.locator(".feature-dialog").count()) === 1 && (await historyLength()) === h1, "in a local document Done adds nothing and the dialog stays", { open: await page.locator(".feature-dialog").count(), before: h1, after: await historyLength() });
  await ps.dialogCancel(page);
}

step("acceptance 2: dialogs float over the canvas");
const box = () => vp.canvas(page).boundingBox();
const before = await box();
const h0 = await historyLength();
for (const tool of ["Extrude", "Revolve", "Fillet", "Chamfer", "Hole", "Plane", "OpenSCAD"]) {
  await ps.startFeature(page, tool);
  const open = await box();
  if (tool === "Extrude") await shot(page, "ps1-extrude-dialog");
  await ps.dialogCancel(page);
  const after = await box();
  assert(JSON.stringify(open) === JSON.stringify(before) && JSON.stringify(after) === JSON.stringify(before), `the canvas keeps its box with the ${tool} dialog open and after`, { before, open, after });
}
assert((await historyLength()) === h0, "opening and cancelling dialogs writes nothing", { before: h0, after: await historyLength() });

step("acceptance 7: context menus (UX-B)");
const c = await vp.canvasCenter(page);
// Empty canvas, far from the part.
let items = await ps.contextMenuCheck(page, () => page.mouse.click(c.x + c.width / 2 - 40, c.y + c.height / 2 - 70, { button: "right" }), "empty canvas");
assert(items.some((t) => /^Fit/.test(t)), "the canvas menu offers Fit", items);
const sketchRow = page.locator(".tree .feat").filter({ hasText: "Sketch 1" }).first();
items = await ps.contextMenuCheck(page, () => sketchRow.click({ button: "right" }), "a feature row", { focusAfter: await sketchRow.elementHandle() });
assert(items.some((t) => /^Rename/.test(t)) && items.some((t) => /^Delete/.test(t)), "a row's menu has Rename and Delete", items);
// From the keyboard: Shift+F10 on the focused row.
await sketchRow.focus();
items = await ps.contextMenuCheck(page, () => page.keyboard.press("Shift+F10"), "a feature row by Shift+F10", { focusAfter: await sketchRow.elementHandle() });
const bar = page.getByRole("separator", { name: "Rollback bar" });
items = await ps.contextMenuCheck(page, () => bar.click({ button: "right" }), "the rollback bar", { focusAfter: await bar.elementHandle() });
assert(items.some((t) => /Roll back to the start/.test(t)), "the bar's menu moves the bar", items);
// A press on status text (not a control) leaves focus nowhere, and that is where it goes back.
items = await ps.contextMenuCheck(page, () => page.locator(".ps-status .ps-status-slot").first().click({ button: "right" }), "a status item", { focusAfter: await page.evaluateHandle(() => document.body) });

if (server) {
  step("acceptance 3: a used sketch hides and is not picked");
  await vp.setView(page, "Top");
  await ps.startFeature(page, "Extrude");
  // Straight down through the hole: Sketch 1's disk region, but the sketch is hidden now.
  await vp.clickAt(page, 0, 0);
  chips = await ps.chips(page);
  assert(chips.length === 0, "a hidden sketch is not picked", chips);
  // A part's face is no region: the click says why instead of doing nothing (plan §2.6 rule 6).
  await vp.clickAt(page, -120, -120);
  await page.waitForTimeout(300);
  await ps.dialogCancel(page);

  step("acceptance 3: a region under the solid is never picked");
  await ps.toggleSketch(page, "Sketch 1");
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  chips = await ps.chips(page);
  assert(chips.length === 1 && /Sketch 1 · region/.test(chips[0]), "through the hole: the disk region", chips);
  // While the field still takes picks the preview shows as a ghost (usability critic: no preview for 4 s).
  await waitUntil(() => page.evaluate(() => !!document.querySelector(".feature-dialog")), { timeout: 2000 }).catch(() => {});
  // Over the plate: its top face is in front of the plate region, so the face is picked.
  // Diagonally off the hole, so it lands on the plate whichever way the Top view turns it (PS-1).
  await vp.clickAt(page, -120, -120);
  chips = await ps.chips(page);
  await shot(page, "ps3-face-over-region");
  assert(chips.length === 2, "one more click, one more chip", chips);
  assert(!/region/.test(chips[1] ?? "") && /face/i.test(chips[1] ?? ""), "the face in front is picked, not the region under it", chips);
  await ps.dialogCancel(page);

  step("acceptance 8 and UX-E: quick measure");
  await vp.clickAt(page, -120, -120);
  let subject = await ps.statusSubject(page);
  assert(/Area\s*[\d.]+ mm²/.test(subject), "one face: the status bar gives its area", subject);
  assert(await page.locator(".ps-mini").isVisible().catch(() => false), "a pick shows the suggested actions beside it (UX-C)");
  items = await ps.contextMenuCheck(page, () => page.mouse.click(c.x - 120, c.y - 120, { button: "right" }), "a face");
  assert(items.some((t) => /^Sketch on face/.test(t)), "a flat face's menu suggests a sketch on it", items);
  // The underside: the canvas menu's Views, Bottom, then Shift-click it.
  await page.mouse.click(c.x + c.width / 2 - 40, c.y + c.height / 2 - 70, { button: "right" });
  await page.getByRole("menuitem", { name: "Views" }).click();
  await page.getByRole("menuitem", { name: "Bottom", exact: true }).click();
  await page.waitForTimeout(600);
  await page.keyboard.down("Shift");
  await vp.clickAt(page, -120, 100);
  await page.keyboard.up("Shift");
  subject = await ps.statusSubject(page);
  assert(/Distance\s*20\.00 mm/.test(subject), "two parallel faces: the status bar gives their distance", subject);
  await shot(page, "ps6-two-face-distance");
  await page.keyboard.press("Escape");
  await vp.setView(page, "Iso");

  step("acceptance 7: an edge and a part row");
  // Walk in from below the part until the pointer is over an edge (the status bar names it).
  const edgeAt = await ps.findEdge(page, [0, 300], [0, -1], 300);
  assert(!!edgeAt, "an edge is found under the pointer", edgeAt);
  if (edgeAt) {
    items = await ps.contextMenuCheck(page, () => page.mouse.click(c.x + edgeAt[0], c.y + edgeAt[1], { button: "right" }), "an edge");
    assert(items.some((t) => /^Fillet/.test(t)), "an edge's menu suggests Fillet", items);
  }
  await page.keyboard.press("Escape");
  const partRow = page.locator(".ps-parts .ps-part").first();
  items = await ps.contextMenuCheck(page, () => partRow.click({ button: "right" }), "a part row", { focusAfter: await partRow.elementHandle() });
  assert(items.some((t) => /^Rename part/.test(t)), "a part row's menu has Rename part", items);

  step("rename a part (critical): double-click, F2 and the menu");
  const hR = await historyLength();
  await ps.renamePart(page, "Part 1", "Base plate");
  assert((await historyAtLeast(hR + 1)) === hR + 1, "a rename is one history entry", { before: hR, after: await historyLength() });
  await ps.renamePart(page, "Base plate", "Plate A", "F2");
  await ps.renamePart(page, "Plate A", "Base plate", "menu");
  assert((await ps.partNames(page)).join() === "Base plate", "the Parts list shows the new name", await ps.partNames(page));
  await shot(page, "ps7-renamed-part");

  step("acceptance 4: insert at the rollback bar");
  await ps.rollbackTo(page, "Sketch 1");
  assert((await ps.rollbackPosition(page)) === "After Sketch 1", "the bar sits under Sketch 1", await ps.rollbackPosition(page));
  const h3 = await historyLength();
  await vp.setView(page, "Top");
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  chips = await ps.chips(page);
  assert(chips.length === 1, "the disk region is picked", chips);
  await ps.dialogDone(page);
  await historyAtLeast(h3 + 1);
  await ps.waitIdle(page);
  let tree = await ps.treeFeatures(page);
  const rows = await ps.treeRowStates(page);
  await shot(page, "ps4-inserted-at-rollback");
  assert(tree.join(" / ") === "Sketch 1 / Extrude 2 / Extrude 1", "the new feature sits where the bar was", tree);
  assert((await ps.rollbackPosition(page)) === "After Extrude 2", "the bar moves down under it", await ps.rollbackPosition(page));
  const inserted = rows.find((r) => r.name.includes("Extrude 2"));
  assert(inserted && !inserted.rolledBack && !inserted.error, "it rebuilds", rows);
  assert(rows.find((r) => r.name.includes("Extrude 1"))?.rolledBack, "the features after the bar stay rolled back", rows);
  const rolledBodies = await ps.bodies(page, { atLeast: 1 });
  assert(rolledBodies.length === 1, "only the new part is built", rolledBodies);

  step("acceptance 1: Fillet radius 4.5 mm, one history entry");
  await page.getByRole("button", { name: "Roll to end" }).first().click();
  await ps.waitIdle(page);
  await ps.startFeature(page, "Fillet");
  // The plate's top face: every edge of it.
  await vp.clickAt(page, -120, -120);
  chips = await ps.chips(page);
  assert(chips.length === 1, "one click picks one face for the fillet", chips);
  const h4 = await historyLength();
  const radius = page.locator("#fp-radius");
  await radius.click();
  await radius.fill("");
  const from = previews.length;
  await radius.pressSequentially("4.5 m", { delay: 50 });
  await page.waitForTimeout(900);
  assert(!previews.slice(from).some((p) => p.includes('"4.5 m"')), 'no preview is requested for "4.5 m" (fillet)', previews.slice(from));
  await radius.pressSequentially("m", { delay: 50 });
  await waitUntil(() => previews.slice(from).some((p) => p.includes('"4.5 mm"')), { timeout: 8000, message: 'a fillet preview of "4.5 mm"' }).catch(() => {});
  await page.waitForTimeout(800);
  await shot(page, "ps5-fillet-preview");
  assert(previews.slice(from).some((p) => p.includes('"4.5 mm"')), 'a fillet preview of "4.5 mm" is requested', previews.length - from);
  const rLabel = await page.locator(".ps-labels .ps-value-chip").first().innerText().catch(() => "");
  assert(/^R4\.50 mm/.test(rLabel), "the preview labels the fillet radius on the model (UX-E)", rLabel);
  await ps.dialogDone(page);
  const h5 = await historyAtLeast(h4 + 1);
  assert(h5 === h4 + 1, "the fillet adds exactly one history entry", { before: h4, after: h5 });
  // The API lists the newest entry first.
  const last = (await api(page, "GET", `/documents/${docId}/branches/main/history`)).ops.reduce((a, b) => (b.seq > (a?.seq ?? -1) ? b : a), null);
  assert(last?.op?.op === "add_feature" && last.op.feature?.params?.radius?.v === "4.5 mm", "that entry adds the fillet with radius 4.5 mm", last?.op);
  await ps.waitIdle(page);
  const status = await ps.status(page);
  assert(/Up to date/.test(status), "the model rebuilds without errors", status);

  step("a rejected pick says why: Hole on empty canvas");
  await vp.setView(page, "Top");
  const hHole = await historyLength();
  await ps.startFeature(page, "Hole");
  await vp.clickAt(page, 300, 250);
  const hint = page.locator(".ps-hint");
  await hint.waitFor({ timeout: 3000 }).catch(() => {});
  const hintText = await hint.innerText().catch(() => "");
  assert(/Nothing to pick there/.test(hintText) && /click a face to place one/i.test(hintText), "a click on nothing in Hole says what Locations takes, a face among them", hintText);
  await shot(page, "ps8-hole-hint");

  step("Hole: a click on a flat face places a location there");
  await vp.clickAt(page, -120, -100);
  chips = await ps.chips(page);
  assert(chips.length === 1 && /^Sketch 2 · point/.test(chips[0] ?? ""), "one click on the plate's top face adds one location, on a new sketch", chips);
  assert(!(await page.locator(".ps-hint").isVisible().catch(() => false)), "the hint goes once the pick lands");
  await waitUntil(() => previews.some((p) => p.includes('"Sketch 2"')), { timeout: 8000, message: "a preview with the location sketch" }).catch(() => {});
  assert(previews.some((p) => p.includes('"Sketch 2"')), "the preview rebuilds the hole with its location sketch", previews.length);
  await page.waitForTimeout(600);
  await shot(page, "ps8b-hole-on-face");
  await ps.dialogDone(page);
  const hHole2 = await historyAtLeast(hHole + 1);
  assert(hHole2 === hHole + 1, "the hole and its location sketch are one history entry", { before: hHole, after: hHole2 });
  await ps.waitIdle(page);
  const holeTree = await ps.treeFeatures(page);
  assert(holeTree.indexOf("Sketch 2") >= 0 && holeTree.indexOf("Sketch 2") === holeTree.indexOf("Hole 1") - 1, "the location sketch sits just above Hole 1", holeTree);
  const holeRow = (await ps.treeRowStates(page)).find((r) => r.name.includes("Hole 1"));
  assert(holeRow && !holeRow.error, "the hole rebuilds", holeRow);

  step("acceptance 6: keyboard only");
  await page.locator(".ps-tree [tabindex='0']").first().focus();
  for (let i = 0; i < 12; i++) {
    const label = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
    if (label.startsWith("Extrude 1")) break;
    await page.keyboard.press("ArrowDown");
  }
  const focused = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? "");
  assert(focused.startsWith("Extrude 1"), "↓ walks the tree to Extrude 1", focused);
  await page.keyboard.press("Enter");
  await doneButton().waitFor({ timeout: 5000 }).catch(() => {});
  assert((await page.locator(".feature-dialog").count()) === 1, "Enter opens its dialog", await page.locator(".feature-dialog").count());
  await page.keyboard.press("Escape");
  await page.locator(".feature-dialog").waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  assert((await page.locator(".feature-dialog").count()) === 0, "Esc cancels it", await page.locator(".feature-dialog").count());
  await page.locator(".tree .feat").filter({ hasText: "Extrude 1" }).first().focus();
  await page.keyboard.press("Delete");
  await waitUntil(async () => !(await ps.treeFeatures(page)).includes("Extrude 1"), { timeout: 5000, message: "Extrude 1 deleted" }).catch(() => {});
  assert(!(await ps.treeFeatures(page)).includes("Extrude 1"), "Delete removes it", await ps.treeFeatures(page));
  await dt.toastUndo(page, "Deleted Extrude 1");
  await waitUntil(async () => (await ps.treeFeatures(page)).includes("Extrude 1"), { timeout: 5000, message: "Extrude 1 back" }).catch(() => {});
  assert((await ps.treeFeatures(page)).includes("Extrude 1"), "the Undo toast restores it", await ps.treeFeatures(page));
  await ps.waitIdle(page);

  step("the part's name reaches an assembly");
  await shell.addTab(page, "Assembly");
  const count = await dt.assemblyInsert(page, "Base plate").catch(() => 0);
  assert(count >= 1, 'the assembly inserts the part by its new name, "Base plate"', count);
  await shell.openElementTab(page, "Component");
  await ps.waitIdle(page);

  step("a part exports from its menus: STL from the Parts list, STEP from the canvas");
  const exportReqs = [];
  const onExport = (r) => {
    if (/\/export$/.test(new URL(r.url()).pathname)) exportReqs.push(JSON.parse(r.postData() ?? "{}"));
  };
  page.on("request", onExport);
  const plateRow = page.locator(".ps-parts .ps-part").filter({ hasText: "Base plate" }).first();
  const stl = await download(page, async () => {
    await plateRow.click({ button: "right" });
    await page.getByRole("menuitem", { name: /^Export/ }).first().click();
    const sub = page.locator('[role="menu"]').last();
    const labels = await sub.locator('[role="menuitem"]').evaluateAll((els) => els.map((e) => (e.querySelector(".ui-menu-label")?.textContent ?? e.textContent ?? "").trim()));
    assert(["STL", "STL (high quality)", "3MF", "STEP"].every((l) => labels.includes(l)), "the Export submenu offers STL, STL (high quality), 3MF and STEP", labels);
    assert((await sub.getByRole("menuitem", { name: "STEP", exact: true }).getAttribute("aria-disabled")) !== "true", "STEP is on with a server", labels);
    await shot(page, "ps9-part-export-menu");
    await sub.getByRole("menuitem", { name: "STL", exact: true }).click();
  }, "base-plate.stl");
  assert(stl.suggested === "Base plate.stl", "the STL is named after the part", stl.suggested);
  assert(stl.bytes > 84 && (stl.bytes - 84) % 50 === 0, "it is a binary STL", stl.bytes);
  assert(!exportReqs.length, "the STL comes from the view mesh, without a server round trip", [...exportReqs]);
  await vp.setView(page, "Top");
  const step_ = await download(page, async () => {
    await page.mouse.click(c.x + 120, c.y + 120, { button: "right" });
    await page.getByRole("menuitem", { name: /^Export/ }).first().click();
    await page.locator('[role="menu"]').last().getByRole("menuitem", { name: "STEP", exact: true }).click();
  }, "base-plate.step");
  assert(readFileSync(step_.path, "utf8").startsWith("ISO-10303-21"), "a face's menu exports its part as STEP", step_.bytes);
  assert(exportReqs.length === 1 && exportReqs[0].format === "step" && !!exportReqs[0].body_id, "the server exports that one part", exportReqs);
  page.off("request", onExport);

  step("the sketch's Project tool (U) copies model edges onto the sketch");
  const hP = await historyLength();
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.tool(page, "use");
  await page.waitForTimeout(200);
  // Project is a priority-2 tool: on a narrow row it waits in More.
  if (await sk.toolButton(page, "Project").isVisible().catch(() => false)) {
    assert((await sk.toolButton(page, "Project").getAttribute("aria-pressed")) === "true", "U arms Project", await sk.toolButton(page, "Project").getAttribute("aria-pressed"));
  }
  // The plate's top face, above the Top plane: its edges land on the sketch.
  await sk.click(page, [120, 120]);
  await page.waitForTimeout(400);
  await shot(page, "ps10-projected");
  await sk.finish(page);
  await historyAtLeast(hP + 2);
  const hist = (await api(page, "GET", `/documents/${docId}/branches/main/history`)).ops;
  const newest = hist.reduce((a, b) => (b.seq > (a?.seq ?? -1) ? b : a), null);
  const geom = (newest?.op?.ops ?? []).find((o) => o.key === "geometry")?.value?.v;
  assert((geom?.entities?.length ?? 0) >= 4, "the finished sketch holds the projected edges", { entities: geom?.entities?.length, op: newest?.op?.op });
  await ps.waitIdle(page);
}

step("Enter and Esc reach the dialog from the canvas");
const dialogOpen = () => page.locator(".feature-dialog").count();
const hE = await historyLength();
await ps.startFeature(page, "Plane");
const offset = page.locator("#fp-offset");
const offsetBefore = await offset.inputValue();
await offset.click();
await offset.fill("25 mm");
await page.keyboard.press("Escape");
assert((await offset.inputValue()) === offsetBefore && (await dialogOpen()) === 1, "Esc first puts a changed field back and keeps the dialog", { value: await offset.inputValue(), offsetBefore });
// Empty canvas, away from the part: focus leaves the dialog, nothing is picked.
await vp.clickAt(page, 300, 250);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
assert((await dialogOpen()) === 0, "Esc with focus on the canvas cancels the dialog", await dialogOpen());
await ps.startFeature(page, "Plane");
await vp.clickAt(page, 300, 250);
// Tab from the canvas goes into the open dialog, not to the top of the page.
await page.keyboard.press("Tab");
const inDialog = await page.evaluate(() => !!document.activeElement?.closest(".feature-dialog"));
assert(inDialog, "Tab from the canvas goes into the dialog", await page.evaluate(() => document.activeElement?.tagName));
await vp.clickAt(page, 300, 250);
await page.keyboard.press("Enter");
if (server) {
  await page.locator(".feature-dialog").waitFor({ state: "hidden", timeout: 5000 }).catch(() => {});
  const hEnter = await historyAtLeast(hE + 1);
  assert((await dialogOpen()) === 0 && hEnter === hE + 1, "Enter with focus on the canvas commits the dialog as one entry", { open: await dialogOpen(), before: hE, after: hEnter });
  const tree = await ps.treeFeatures(page);
  assert(tree.some((t) => t.includes("Plane 1")), 'the tree shows "Plane 1"', tree);
} else {
  await page.waitForTimeout(400);
  assert((await dialogOpen()) === 1 && (await historyLength()) === hE, "in a local document Enter adds nothing that cannot build", { open: await dialogOpen(), before: hE, after: await historyLength() });
  await ps.dialogCancel(page);
}

await finish(browser, { mode, previews: previews.length });
