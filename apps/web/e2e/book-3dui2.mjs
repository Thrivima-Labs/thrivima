// @e2e-modes: server
// E2E: Part Studio lists and dialogs, second round (book phase 3, slices p3-3d1/p3-3d2).
//   1. Profile lists: the sketch in play first, grouped by sketch; regions another feature used come after it,
//      quiet, "used by Extrude 1"; a ring reads "ring with 1 hole" at a point in its wall (not in the bore), the
//      bore's disk reads "hole"; pointing at a row names it in the status bar (3D-18, 3D-23).
//   2. Sweep path list: no construction curves (the tangent arc's radius line); Alt+click on a row takes the
//      whole chain; the sweep along it is right (3D-15).
//   3. Esc Esc in a Fillet edge list (a double tap) closes the list and keeps the dialog and its pick; a later
//      Esc closes it (3D-39).
//   4. Helix: its start is marked "Start" with an arrow, in the Helix dialog and in a Sweep along it; a section
//      on a plane the helix does not start on gets a warning, one on the start plane none (3D-33).
//   5. Sketch on a slanted face: click it, then "Sketch on this face" (right-click) or the Sketch button; the
//      sketch lies on the face (3D-14).
// Usage: node e2e/book-3dui2.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter, setView, fit } from "./lib/viewport.mjs";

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
const dlg = page.locator(".feature-dialog").first();
const list = page.locator(".ui-ref-list").first();
const listRows = () => list.locator("[role=menuitemcheckbox]");
const openList = async (key) => {
  if (await list.isVisible().catch(() => false)) return;
  await page.locator(`#fp-${key} .ui-ref-more`).first().click();
  await list.waitFor({ timeout: 8000 });
  await page.waitForTimeout(250);
};
const closeList = async () => {
  // Esc, then wait out the list's close: an Esc right after it is taken as a double tap.
  if (await list.isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await list.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(350);
};
const chips = (key) => page.locator(`#fp-${key} .ui-ref-chip-label`).allInnerTexts();
const finishSketch = async () => {
  await sk.finish(page);
  await ps.waitIdle(page);
  await page.waitForTimeout(700);
};
const num = (s) => Number(s.replace(/−/g, "-").replace(/,/g, ""));
const atOf = (t) => {
  const m = /· at \(([^,]+), ([^)]+)\)/.exec(t);
  return m ? [num(m[1]), num(m[2])] : null;
};

await page.getByRole("button", { name: "New document" }).first().click();
const docId = await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
await page.locator(".tree").getByText("Front", { exact: true }).first().waitFor({ timeout: 30000 });
await shell.waitLive(page).catch(() => {});
await page.waitForTimeout(800);

// ---------------------------------------------------------------- 1. profile lists
step("1. A ring, extruded; then a second sketch: its regions come first, the used ring after, quiet");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await page.keyboard.press("c");
await circle(70, 0, 105);
await circle(60, 0, 105);
await page.keyboard.press("Escape");
await finishSketch();
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
result.ringChip = await chips("profiles");
assert(result.ringChip.length === 1 && /ring with 1 hole/.test(result.ringChip[0]), "the ring is preselected and reads as a ring", result.ringChip);
await page.locator("#fp-depth").first().fill("10");
await ps.dialogDone(page);
await ps.waitIdle(page);

await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await page.keyboard.press("r");
await typed("100, 100");
await typed("120, 110");
await page.keyboard.press("Escape");
await finishSketch();
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles").first().click();
await openList("profiles");
const entries = await list.locator("[role=menuitemcheckbox], [role=group] > div, .ui-menu-label").allInnerTexts();
result.listEntries = entries.map((t) => t.trim()).filter(Boolean);
result.rows = (await listRows().allInnerTexts()).map((t) => t.trim());
result.muted = await listRows().evaluateAll((els) => els.map((e) => e.hasAttribute("data-muted")));
console.log(result.listEntries.join("\n"));
const firstS1 = result.rows.findIndex((t) => t.startsWith("Sketch 1"));
const lastS2 = result.rows.map((t) => t.startsWith("Sketch 2")).lastIndexOf(true);
assert(result.rows[0]?.startsWith("Sketch 2") && lastS2 < firstS1, "the sketch in play (Sketch 2) comes first, Sketch 1 after it", result.rows);
assert(result.listEntries.some((t) => /^Sketch 2 · in play$/.test(t)) && result.listEntries.some((t) => t === "Sketch 1"), "rows are grouped under their sketch", result.listEntries);
const ringIdx = result.rows.findIndex((t) => /^Sketch 1 .*ring with 1 hole/.test(t));
const ringRow = result.rows[ringIdx] ?? "";
assert(/used by Extrude 1$/.test(ringRow) && result.muted[ringIdx], "the used ring says by what, and is drawn quietly", { ringRow, muted: result.muted[ringIdx] });
const holeRow = result.rows.find((t) => /^Sketch 1 .*Ø60\.00 hole · 2,827 mm² · at \(0\.00, 105\.00\)/.test(t));
assert(!!holeRow, "the bore's disk reads as a hole, at its centre", result.rows);
const ringAt = atOf(ringRow);
result.ringAt = ringAt;
const rr = ringAt ? Math.hypot(ringAt[0], ringAt[1] - 105) : 0;
assert(rr > 30 && rr < 35, "the ring is placed by a point in its wall, not in the bore (3D-23)", { ringRow, r: rr });
// Pointing at a row lights it and names it in the status bar.
await listRows().nth(ringIdx).hover();
await page.waitForTimeout(400);
result.hoverSubject = await ps.statusSubject(page);
await shot(page, "1-ring-row-hover");
assert(/Sketch 1|region|ring/i.test(result.hoverSubject), "pointing at a row names its region in the status bar", result.hoverSubject);
await closeList();
await ps.dialogCancel(page);

// ---------------------------------------------------------------- 2. sweep path
step("2. Sweep path list: no construction line; Alt+click takes the whole chain");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await page.keyboard.press("l");
await typed("0, 158");
await typed("53, 158");
await page.keyboard.press("a");
await page.waitForTimeout(150);
await typed("88, 123");
await typed("88, 100");
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await finishSketch();
await ps.sketchOnPlane(page, "Right");
await sk.waitSketch(page);
await page.keyboard.press("c");
await circle(20, 0, 158);
await page.keyboard.press("Escape");
await finishSketch();
const path = await featureNamed(docId, "Sketch 3");
result.pathConstruction = path?.params.construction?.v ?? [];
assert(result.pathConstruction.length >= 1, "the tangent arc left a construction radius line in the path sketch", path?.params.construction);
await ps.startFeature(page, "Sweep");
result.sweepProfile = await chips("profiles");
if (!result.sweepProfile.length) {
  await page.locator("#fp-profiles").first().click();
  await openList("profiles");
  await listRows().filter({ hasText: /^Sketch 4 / }).first().click();
  await closeList();
}
await page.locator("#fp-path").first().click();
await openList("path");
result.pathRows = (await listRows().allInnerTexts()).map((t) => t.trim()).filter((t) => t.startsWith("Sketch 3"));
result.pathHint = (await list.innerText()).includes("Alt+click: whole chain");
assert(result.pathRows.length === 3 && !result.pathRows.some((t) => /construction/.test(t)), "the path list has the 3 drawn curves and no construction line", result.pathRows);
assert(result.pathHint, "the list says Alt+click takes the whole chain", result.pathHint);
await listRows().filter({ hasText: /^Sketch 3 · line/ }).first().click({ modifiers: ["Alt"] });
await page.waitForTimeout(400);
await closeList();
result.pathChips = await chips("path");
assert(result.pathChips.length === 3, "one Alt+click took the line, the arc and the other line", result.pathChips);
await page.getByRole("radio", { name: "Add", exact: true }).first().click().catch(() => {});
await ps.dialogDone(page);
await ps.waitIdle(page);
const r2 = await regen(docId);
const sweepId = (await featureNamed(docId, "Sweep 1"))?.id;
const sweep = r2.features[sweepId];
result.sweepStatus = sweep?.status;
const wantPipe = Math.PI * 100 * (53 + (Math.PI * 35) / 2 + 23);
const pipeBody = r2.bodies.map((b) => b.mass?.volume ?? 0);
result.volumes = pipeBody.map((v) => +v.toFixed(1));
assert(sweep?.status === "ok" && pipeBody.some((v) => Math.abs(v - wantPipe) < wantPipe * 0.002 || Math.abs(v - wantPipe - Math.PI * (35 ** 2 - 30 ** 2) * 10) < wantPipe * 0.002), "the sweep follows the whole chain", { status: sweep?.status, volumes: result.volumes, want: +wantPipe.toFixed(1) });

// ---------------------------------------------------------------- 3. Esc in a Fillet list
step("3. Fillet: Esc Esc in the edge list keeps the dialog and its pick; a later Esc closes it");
await ps.startFeature(page, "Fillet");
await page.locator("#fp-edges").first().click();
await openList("edges");
await listRows().first().click();
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
await page.waitForTimeout(90);
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
result.escList = await list.isVisible().catch(() => false);
result.escDialog = await dlg.isVisible().catch(() => false);
result.escChips = (await chips("edges")).length;
assert(!result.escList && result.escDialog && result.escChips === 1, "a double Esc closed the list only; the pick is kept", { list: result.escList, dialog: result.escDialog, chips: result.escChips });
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
result.escThird = await dlg.isVisible().catch(() => false);
assert(!result.escThird, "the next Esc closes the dialog", result.escThird);

// ---------------------------------------------------------------- 4. helix start
step("4. Helix: its start is marked; a Sweep warns when the section is not at the start");
await ps.startFeature(page, "Helix and spiral");
await page.locator("#fp-radius").first().fill("5");
await page.locator("#fp-pitch").first().fill("26/3");
await page.locator("#fp-turns").first().fill("3");
await page.waitForTimeout(500);
const startChip = page.locator(".ps-value-chip").filter({ hasText: /^Start$/ }).first();
result.helixStartShown = await startChip.waitFor({ timeout: 20000 }).then(() => true, () => false);
await shot(page, "4-helix-start");
assert(result.helixStartShown, "the Helix dialog marks where the helix starts", result.helixStartShown);
result.helixArrow = await page.locator(".ps-arrow-line").count();
assert(result.helixArrow >= 1, "with an arrow the way it turns", result.helixArrow);
await ps.dialogDone(page);
await ps.waitIdle(page);
const hx = await featureNamed(docId, "Helix 1") ?? Object.values((await studio(docId)).kind.features).find((f) => f.kind === "helix");
const r4 = await regen(docId);
const curve = (r4.curves ?? []).find((c) => c.feature === hx?.id);
result.helixCurve = !!curve;
const sweepSection = async (plane, name) => {
  await ps.sketchOnPlane(page, plane);
  await sk.waitSketch(page);
  await page.keyboard.press("c");
  await circle(0.8, 5, 0);
  await page.keyboard.press("Escape");
  await finishSketch();
  await ps.startFeature(page, "Sweep");
  if (!(await chips("profiles")).length) {
    await page.locator("#fp-profiles").first().click();
    await openList("profiles");
    await listRows().filter({ hasText: new RegExp(`^${name} `) }).first().click();
    await closeList();
  }
  await page.locator("#fp-path").first().click();
  await openList("path");
  await listRows().filter({ hasText: /^Helix/ }).first().click();
  await closeList();
  await page.waitForTimeout(600);
  const note = await dlg.locator(".ps-dialog-pick-note").allInnerTexts();
  const start = await page.locator(".ps-value-chip").filter({ hasText: /^Start$/ }).count();
  await ps.dialogCancel(page);
  return { note: note.join(" | "), start };
};
result.sectionFront = await sweepSection("Front", "Sketch 5");
assert(/does not start at the section: its start is 5\.00 mm off the section's plane/.test(result.sectionFront.note), "a section on Front (the helix starts on Right) is called out", result.sectionFront);
assert(result.sectionFront.start === 1, "the Sweep marks the helix's start too", result.sectionFront);
result.sectionRight = await sweepSection("Right", "Sketch 6");
assert(!/does not start at the section/.test(result.sectionRight.note), "a section on Right, at the start, gets no warning", result.sectionRight);

// ---------------------------------------------------------------- 5. sketch on a slanted face
step("5. A slanted (45°) face: click it, Sketch on this face from the right-click menu");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await page.keyboard.press("l");
for (const p of ["200, 0", "260, 0", "260, 20", "240, 40", "200, 40", "200, 0"]) await typed(p);
await page.keyboard.press("Escape");
await finishSketch();
await ps.startFeature(page, "Extrude");
if (!(await chips("profiles")).length) {
  await page.locator("#fp-profiles").first().click();
  await openList("profiles");
  await listRows().filter({ hasText: /^Sketch 7 / }).first().click();
  await closeList();
}
await page.locator("#fp-depth").first().fill("30");
await ps.dialogDone(page);
await ps.waitIdle(page);
const wedgeId = (await featureNamed(docId, "Extrude 2"))?.id;
await setView(page, "Isometric");
await fit(page);
const c = await canvasCenter(page);
let spot = null;
let near = null;
const probe = async (x, y, re) => {
  await page.mouse.move(x, y);
  await page.waitForTimeout(30);
  return re.test(await ps.statusSubject(page));
};
// Somewhere on the wedge first, then a finer look around it for the slanted face.
for (let r = 0; r <= 300 && !near; r += 14) {
  for (const [dx, dy] of r ? [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]] : [[0, 0]]) {
    if (await probe(c.x + dx, c.y + dy, /Extrude 2/)) {
      near = [c.x + dx, c.y + dy];
      break;
    }
  }
}
for (let dy = -90; near && dy <= 90 && !spot; dy += 9) {
  for (let dx = -90; dx <= 90; dx += 9) {
    if (await probe(near[0] + dx, near[1] + dy, /^Planar face · Slanted face/)) {
      spot = [near[0] + dx, near[1] + dy];
      break;
    }
  }
}
result.slantedFound = !!spot;
assert(!!spot, "the slanted face is found under the pointer (the status bar says Slanted face)", { wedgeId });
await page.mouse.click(spot[0], spot[1]);
await page.waitForTimeout(400);
await page.mouse.click(spot[0], spot[1], { button: "right" });
const item = page.getByRole("menuitem", { name: /^Sketch on (this )?face$/ }).first();
result.contextSketch = await item.waitFor({ timeout: 5000 }).then(() => true, () => false);
await shot(page, "5-slanted-menu");
assert(result.contextSketch, "right-click on the slanted face offers Sketch on face, first under Suggested", result.contextSketch);
await item.click();
await sk.waitSketch(page);
await page.waitForTimeout(600);
result.slantedView = await page.locator('[aria-label^="Orientation:"]').first().getAttribute("aria-label").catch(() => null);
await page.keyboard.press("c");
await circle(10, 0, 0);
await page.keyboard.press("Escape");
await finishSketch();
const onFace = Object.values((await studio(docId)).kind.features).filter((f) => f.kind === "sketch").at(-1);
result.sketchPlane = onFace?.params.plane?.v;
assert(/^face:/.test(result.sketchPlane?.[0] ?? ""), "the sketch is on the face", result.sketchPlane);
// The sketch opens looking square at the face: 45° up, from +X.
assert(/elevation 45°/.test(result.slantedView ?? ""), "the sketch view looks straight at the 45° face", result.slantedView);
await shot(page, "5-slanted-sketch");

await finish(browser, result);
