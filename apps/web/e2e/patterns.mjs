// E2E (server and local mode): Linear pattern, Circular pattern and Mirror,
// the way an engineer uses them (the user's Round 3 request: "double check
// if the linear pattern … is working as expected").
//
// Server mode works through the real dialogs and checks the kernel's result
// (volumes, part counts, statuses) through the regenerate API:
//   - a feature (a through cut) and a part; several targets at once;
//   - 1D and 2D linear patterns; Spacing and Extent;
//   - directions from the axis buttons, a straight model edge and a planar
//     face's normal; the Opposite toggle;
//   - count 1, a large count, instances that run off the part (warning),
//     all instances off (error);
//   - circular: 360° and less, unequal spacing, about an axis, a circular
//     edge and a cylinder's axis;
//   - mirror across an origin plane and across a model face;
//   - editing a pattern, rolling back and forward;
//   - the live preview: the instance count line and the direction arrow.
// Local mode: the three tools are visible, disabled with the reason.
// @e2e-modes: server local
// Usage: node e2e/patterns.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const { browser, page } = await launch();

step("new document");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
await page.locator(".studio-toolbar").first().waitFor({ timeout: 20000 });

if (mode === "local") {
  step("local mode: the pattern tools are there and say they need a server");
  for (const name of ["Linear pattern", "Circular pattern", "Mirror"]) {
    await ps.startFeature(page, name);
    const note = await page.locator(".feature-dialog .ps-dialog-issue").innerText().catch(() => "");
    assert(/Requires a Thrivima server/.test(note), `${name} opens and says up front that it needs a server`, note);
    const done = page.locator(".feature-dialog").getByRole("button", { name: "Done", exact: true });
    assert((await done.getAttribute("aria-disabled")) === "true", `${name}: Done stays off`, await done.getAttribute("aria-disabled"));
    await ps.dialogCancel(page);
  }
  await finish(browser);
}

await shell.waitLive(page);

// ------------------------------------------------------------------ set-up
// The base model goes in through the API (the sketcher has its own suite);
// every pattern below goes through its dialog.
const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const tab = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio")?.id;
const op = (o) => api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { tab, ...o } });
const rect = (x0, y0, x1, y1) => ({
  points: [{ id: "a", x: x0, y: y0 }, { id: "b", x: x1, y: y0 }, { id: "c", x: x1, y: y1 }, { id: "d", x: x0, y: y1 }],
  entities: [
    { type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" },
    { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" },
  ],
  constraints: [],
});
const circle = (x, y, r) => ({ points: [{ id: "k", x, y }], entities: [{ type: "circle", id: "c1", center: "k", r }], constraints: [] });
let order = 0;
const key = () => String.fromCharCode(66 + order++);
async function add(id, name, kind, params) {
  await op({ op: "add_feature", feature: { id, name, kind, order: key(), suppressed: false, params } });
}
const refs = (...v) => ({ t: "refs", v });
const expr = (v) => ({ t: "expr", v });
const choice = (v) => ({ t: "choice", v });
const json = (v) => ({ t: "json", v });

step("set-up: a 40 × 20 × 10 plate with a Ø4 through cut, and a Ø30 disc with a Ø4 cut");
await add("sk", "Sketch 1", "sketch", { plane: refs("plane:top"), geometry: json(rect(0, 0, 40, 20)) });
await add("ex", "Extrude 1", "extrude", { profiles: refs("region:sk:l1+l2+l3+l4"), operation: choice("new"), end: choice("blind"), depth: expr("10 mm") });
await add("sh", "Sketch 2", "sketch", { plane: refs("plane:top"), geometry: json(circle(5, 5, 2)) });
await add("cut", "Cut", "extrude", { profiles: refs("region:sh:c1"), operation: choice("remove"), end: choice("through_all"), flip: { t: "bool", v: true } });
await add("sd", "Sketch 3", "sketch", { plane: refs("plane:top"), geometry: json(circle(80, 10, 15)) });
await add("disc", "Disc", "extrude", { profiles: refs("region:sd:c1"), operation: choice("new"), end: choice("blind"), depth: expr("10 mm") });
await add("sdh", "Sketch 4", "sketch", { plane: refs("plane:top"), geometry: json(circle(90, 10, 2)) });
await add("dcut", "Disc cut", "extrude", { profiles: refs("region:sdh:c1"), operation: choice("remove"), end: choice("through_all"), flip: { t: "bool", v: true } });
await ps.waitIdle(page);
await waitUntil(async () => (await ps.treeFeatures(page)).includes("Disc cut"), { timeout: 15000, message: "the set-up in the tree" });

const PLATE = 8000;
const DISC = Math.PI * 225 * 10;
const HOLE = Math.PI * 4 * 10;

/** The kernel's view of the document now: parts, volumes and each feature's status. */
async function model() {
  const r = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tab });
  const parts = r.bodies.map((b) => ({ id: b.id, volume: b.mass?.volume ?? 0 }));
  return { parts, volume: parts.reduce((s, p) => s + p.volume, 0), features: r.features };
}
const near = (a, b, tol = 0.5) => Math.abs(a - b) <= tol;
const base = await model();
assert(near(base.volume, PLATE - HOLE + DISC - HOLE), "the set-up builds", base.volume);

/** The pattern dialog's result line ("4 instances"), once the preview has settled. */
async function summary() {
  const note = page.locator(".feature-dialog .ps-pattern-note");
  await waitUntil(async () => !/Updating/.test(await note.innerText().catch(() => "Updating")), { timeout: 20000, message: "the preview" });
  await page.waitForTimeout(150);
  return note.innerText();
}
/** Arrows the preview draws on the model (UX-E labels). */
async function arrows() {
  return page.locator(".ps-labels .ps-value-chip").allInnerTexts().catch(() => []);
}
/** Activates a selection field of the open dialog by its parameter key. */
async function field(key) {
  await page.locator(`#fp-${key}`).click();
  await page.waitForTimeout(150);
}
/** Adds a feature from the tree to the active field (a click on its row). */
async function pickRow(name) {
  await page.locator(".tree .feat").filter({ hasText: name }).first().click();
  await page.waitForTimeout(200);
}
async function quick(key, label) {
  await page.locator(`#fp-${key}`).locator("xpath=ancestor::div[contains(@class,'ps-ref')]").getByRole("button", { name: label, exact: true }).click();
}
async function flip(key) {
  await page.locator(`#fp-${key}`).click();
}
const issue = () => page.locator(".feature-dialog .ps-dialog-issue").innerText().catch(() => "");

/** The newest feature in the document, as the server holds it. */
async function newest() {
  const d = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const fs = Object.values(d.tabs[tab].kind.features).sort((a, b) => (a.order < b.order ? -1 : 1));
  return fs.at(-1);
}
/** Deletes a feature through the API, so the next case starts from the set-up. */
async function remove(f) {
  await op({ op: "delete_feature", feature: f.id });
  await waitUntil(async () => !(await ps.treeFeatures(page)).includes(f.name), { timeout: 10000, message: `${f.name} to go` });
  await ps.waitIdle(page);
}
/** Where on the canvas (offset from its centre) the status bar names something matching `re`: scans `points`. */
async function find(points, re) {
  const c = await vp.canvasCenter(page);
  for (const [x, y] of points) {
    await page.mouse.move(c.x + x, c.y + y);
    await page.waitForTimeout(40);
    if (re.test(await ps.statusSubject(page))) return [x, y];
  }
  return null;
}
const column = (x, y0, y1, stepPx = 2) => Array.from({ length: Math.floor(Math.abs(y1 - y0) / stepPx) + 1 }, (_, i) => [x, y0 + Math.sign(y1 - y0) * i * stepPx]);
const row = (y, x0, x1, stepPx = 6) => Array.from({ length: Math.floor(Math.abs(x1 - x0) / stepPx) + 1 }, (_, i) => [x0 + Math.sign(x1 - x0) * i * stepPx, y]);

// ------------------------------------------------------------------ linear
step("linear: a cut along X, 4 × 10 mm, from the tree and the X button");
await ps.startFeature(page, "Linear pattern");
assert(/Pick what to repeat/.test(await page.locator(".feature-dialog .ps-pattern-note").innerText()), "an empty pattern says what to do first", await page.locator(".feature-dialog .ps-pattern-note").innerText());
await field("targets");
await pickRow("Cut");
let chips = await ps.chips(page);
assert(chips.includes("Cut"), "the targets field shows the picked feature by name", chips);
await quick("direction", "X axis");
await ps.setParam(page, "count", "4");
await ps.setParam(page, "spacing", "10 mm");
let line = await summary();
assert(line === "4 instances", "the dialog says how many instances the preview made", line);
let labels = await arrows();
assert(labels.some((t) => /^4 × 10(\.00)? mm$/.test(t)), "the direction is drawn as an arrow labelled with count and spacing", labels);
await shot(page, "pattern-01-linear-preview");
await ps.dialogDone(page);
await ps.waitIdle(page);
let m = await model();
assert(near(m.volume, base.volume - 3 * HOLE), "Done cuts three more holes", m.volume);
const lp1 = await newest();
assert(lp1.kind === "linear_pattern" && m.features[lp1.id]?.status === "ok", "the pattern rebuilds without a warning", m.features[lp1.id]);

step("linear: edit the pattern, roll back before it and forward again");
const plateVolume = async () => (await ps.bodies(page)).find((t) => /Part 1/.test(t)) ?? "";
const fourHoles = await plateVolume();
await ps.editFeature(page, lp1.name);
await ps.setParam(page, "count", "2");
assert((await summary()) === "2 instances", "the edited count previews", await summary());
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume - HOLE), "the edit leaves one extra hole", m.volume);
const twoHoles = await plateVolume();
assert(twoHoles !== fourHoles, "the parts list follows the edit", [fourHoles, twoHoles]);
await ps.rollbackTo(page, "Disc cut");
const states = await ps.treeRowStates(page);
assert(states.find((r) => r.name.startsWith(lp1.name))?.rolledBack, "rolled back, the pattern row is greyed", states);
const rolled = await plateVolume();
assert(rolled !== twoHoles, "rolled back, the plate has its one hole again", [rolled, twoHoles]);
await ps.rollbackTo(page, lp1.name);
assert((await plateVolume()) === twoHoles, "rolled forward, the pattern is back", await plateVolume());
await remove(lp1);

step("linear: 2D, 3 × 10 mm along X and 2 × 10 mm along Y");
await ps.startFeature(page, "Linear pattern");
await field("targets");
await pickRow("Cut");
await quick("direction", "X axis");
await ps.setParam(page, "count", "3");
await ps.setParam(page, "spacing", "10 mm");
const section = page.locator(".feature-dialog .ps-dialog-section").getByRole("button", { name: /Second direction/ });
assert((await section.getAttribute("aria-expanded")) === "false", "the second direction starts folded", await section.getAttribute("aria-expanded"));
await section.click();
await quick("direction2", "Y axis");
await ps.setParam(page, "count2", "2");
await ps.setParam(page, "spacing2", "10 mm");
line = await summary();
assert(line === "6 instances (3 × 2)", "a grid says its shape", line);
labels = await arrows();
assert(labels.length === 2, "one arrow per direction", labels);
await shot(page, "pattern-02-grid-preview");
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume - 5 * HOLE), "the grid cuts five more holes", m.volume);
await remove(await newest());

step("linear: Extent and a large count: 7 × 3 over 30 × 10 mm");
await ps.startFeature(page, "Linear pattern");
await field("targets");
await pickRow("Cut");
await quick("direction", "X axis");
await page.locator("#fp-distance_type").getByRole("radio", { name: "Extent" }).click();
await ps.setParam(page, "count", "7");
await ps.setParam(page, "extent", "30 mm");
await page.locator(".feature-dialog .ps-dialog-section").getByRole("button", { name: /Second direction/ }).click();
await quick("direction2", "Y axis");
await ps.setParam(page, "count2", "3");
await ps.setParam(page, "extent2", "10 mm");
const t0 = Date.now();
line = await summary();
const took = Date.now() - t0;
assert(line === "21 instances (7 × 3)", "21 instances preview", line);
assert(took < 15000, "a 21-instance preview takes seconds, not minutes", took);
labels = await arrows();
assert(labels.includes("7 over 30.00 mm") && labels.includes("3 over 10.00 mm"), "Extent arrows say the total length", labels);
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume - 20 * HOLE, 1), "20 more holes", m.volume);
await remove(await newest());

step("linear: instances off the part are skipped and named");
await ps.startFeature(page, "Linear pattern");
await field("targets");
await pickRow("Cut");
await quick("direction", "X axis");
await ps.setParam(page, "count", "6");
await ps.setParam(page, "spacing", "10 mm");
line = await summary();
assert(line === "4 of 6 instances: 2 miss the part", "the count line says how many missed", line);
let warn = await issue();
assert(/Instances 5 and 6 don.t touch the part, so they were skipped/.test(warn), "the warning names the instances that miss", warn);
await shot(page, "pattern-03-off-the-part");
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
const off = await newest();
assert(m.features[off.id]?.status === "warning" && near(m.volume, base.volume - 3 * HOLE), "Done keeps the four that fit, with a warning", [m.features[off.id], m.volume]);
await remove(off);

step("linear: count 1 changes nothing");
await ps.startFeature(page, "Linear pattern");
await field("targets");
await pickRow("Cut");
await quick("direction", "X axis");
await ps.setParam(page, "count", "1");
line = await summary();
assert(line === "1 instance", "count 1 is one instance", line);
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume), "and the part is unchanged", m.volume);
await remove(await newest());

// Picks on the model: the Front view shows the plate's front face and top edge, and the disc's side and rim.
// Framed with a dialog open, so the model sits beside the dialog, not under it.
await ps.startFeature(page, "Linear pattern");
await vp.setView(page, "Front");
await vp.fit(page);
await ps.dialogCancel(page);
const c0 = await vp.canvasCenter(page);
// Well inside each face: near a boundary an edge wins the pick.
const inside = (p, dx) => p && [p[0] + dx, p[1]];
const plateFace = inside(await find(row(0, -c0.width / 2 + 20, c0.width / 2 - 20, 8), /^Planar face · Extrude 1/), 40);
const discFace = inside(await find(row(0, c0.width / 2 - 20, -c0.width / 2 + 20, 8), /^Cylindrical face · Disc/), -40);
assert(plateFace && discFace, "the Front view shows the plate's face and the disc's side", [plateFace, discFace]);
const plateEdge = plateFace && (await find(column(plateFace[0], 0, -c0.height / 3), /^Edge of Extrude 1/));
const discRim = discFace && (await find(column(discFace[0], 0, -c0.height / 3), /^Edge of Disc/));
assert(plateEdge && discRim, "and the plate's top edge and the disc's rim", [plateEdge, discRim]);
const at = async ([x, y]) => vp.clickAt(page, x, y);

step("linear: direction from a straight model edge, and the Opposite toggle");
await ps.startFeature(page, "Linear pattern");
await field("targets");
await pickRow("Cut");
await field("direction");
await at(plateEdge);
chips = await ps.chips(page);
// R5 (F14): the chip also says the edge's length and axis ("Edge of Extrude 1 · 40.00 mm along X").
assert(chips.some((c) => /^Edge of Extrude 1( · .+)?$/.test(c)), "the edge's chip reads like the copy rules", chips);
await ps.setParam(page, "count", "3");
await ps.setParam(page, "spacing", "10 mm");
const first = { line: await summary(), issue: await issue(), arrows: await arrows() };
await flip("opposite");
const flipped = await page.locator("#fp-opposite").getAttribute("aria-pressed");
assert(flipped === "true", "Opposite direction is a pressed toggle", flipped);
const second = { line: await summary(), issue: await issue(), arrows: await arrows() };
const [good, bad] = /3 instances/.test(first.line) ? [first, second] : [second, first];
assert(good.line === "3 instances" && /No instance touches a part/.test(bad.issue), "one way along the edge fits, the other says no instance touches the part", { first, second });
assert(bad.arrows.length === 1 && good.arrows.length === 1, "both ways draw the arrow, even the one that fails", { first, second });
if (/3 instances/.test(first.line)) await flip("opposite");
await summary();
await shot(page, "pattern-04-edge-direction");
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume - 2 * HOLE), "along the edge: two more holes", m.volume);
await remove(await newest());

step("linear: a part along a planar face's normal, picked on the model");
await ps.startFeature(page, "Linear pattern");
await field("targets");
await at(plateFace);
chips = await ps.chips(page);
assert(chips.length === 1 && /Part 1/.test(chips[0]), "a face of the feature that made the part picks the part", chips);
await field("direction");
await at(plateFace);
chips = await ps.chips(page);
assert(chips.some((c) => /Face of Extrude 1/.test(c)), "a flat face gives the direction", chips);
await ps.setParam(page, "count", "2");
await ps.setParam(page, "spacing", "30 mm");
assert((await summary()) === "2 instances", "two instances", await summary());
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(m.parts.length === base.parts.length + 1 && near(m.volume, base.volume + PLATE - HOLE, 1), "a copy of the plate, holes and all", [m.parts.length, m.volume]);
await remove(await newest());

step("linear: several targets at once");
await ps.startFeature(page, "Linear pattern");
await field("targets");
await pickRow("Cut");
await pickRow("Disc cut");
assert((await ps.chips(page)).length === 2, "two targets", await ps.chips(page));
await quick("direction", "Y axis");
await ps.setParam(page, "count", "2");
await ps.setParam(page, "spacing", "5 mm");
assert((await summary()) === "2 instances", "two instances of both", await summary());
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume - 2 * HOLE), "a hole more in the plate and in the disc", m.volume);
await remove(await newest());

// ------------------------------------------------------------------ circular
step("circular: about the disc's cylindrical face, 6 × 360°");
await ps.startFeature(page, "Circular pattern");
await field("targets");
await pickRow("Disc cut");
await field("axis");
await at(discFace);
await ps.setParam(page, "count", "6");
line = await summary();
assert(line === "6 instances", "six instances", line);
labels = await arrows();
assert(labels.includes("6 × 60°"), "the step is drawn on the model", labels);
await vp.setView(page, "Iso");
await shot(page, "pattern-05-circular-preview");
await vp.setView(page, "Front");
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume - 5 * HOLE), "five more holes round the disc", m.volume);
await remove(await newest());

step("circular: about the rim edge, 4 over 90°, then 45° apart");
await ps.startFeature(page, "Circular pattern");
await field("targets");
await pickRow("Disc cut");
await field("axis");
await at(discRim);
await ps.setParam(page, "count", "4");
await ps.setParam(page, "angle", "90");
await summary();
assert((await arrows()).includes("4 × 30°"), "a part turn puts the last at its end: 30° apart", await arrows());
await page.locator(".feature-dialog").getByRole("checkbox", { name: "Equal spacing" }).click();
await ps.setParam(page, "step", "45");
await summary();
assert((await arrows()).includes("4 × 45°"), "unequal spacing uses the angle between", await arrows());
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(near(m.volume, base.volume - 3 * HOLE), "three more holes", m.volume);
await remove(await newest());

step("circular: about the Z axis, the copy misses: a clear error");
await ps.startFeature(page, "Circular pattern");
await field("targets");
await pickRow("Cut");
await quick("axis", "Z axis");
await ps.setParam(page, "count", "2");
await summary();
warn = await issue();
assert(/No instance touches a part/.test(warn), "the error says what went wrong and what to check", warn);
await ps.dialogCancel(page);

// ------------------------------------------------------------------ mirror
step("mirror: a cut across the Right plane misses: a clear error");
await ps.startFeature(page, "Mirror");
await field("targets");
await pickRow("Cut");
await quick("plane", "Right plane");
await summary();
warn = await issue();
assert(/The mirrored copy doesn.t touch any part/.test(warn), "the mirror error names the cause", warn);
await ps.dialogCancel(page);

step("mirror: the disc across the Right plane, and the plate across its own front face");
await ps.startFeature(page, "Mirror");
await field("targets");
await pickRow("Disc");
await quick("plane", "Right plane");
assert((await summary()) === "Original and mirrored copy", "the mirror says what it makes", await summary());
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(m.parts.length === base.parts.length + 1 && near(m.volume, base.volume + DISC - HOLE, 1), "a mirrored disc", [m.parts.length, m.volume]);
await remove(await newest());
await ps.startFeature(page, "Mirror");
await field("targets");
await at(plateFace);
await field("plane");
await at(plateFace);
assert((await ps.chips(page)).some((c) => /Face of Extrude 1/.test(c)), "a model face as the mirror plane", await ps.chips(page));
await summary();
await vp.setView(page, "Iso");
await shot(page, "pattern-06-mirror-face");
await ps.dialogDone(page);
await ps.waitIdle(page);
m = await model();
assert(m.parts.length === base.parts.length + 1 && near(m.volume, base.volume + PLATE - HOLE, 1), "a mirrored plate", [m.parts.length, m.volume]);

await finish(browser);
