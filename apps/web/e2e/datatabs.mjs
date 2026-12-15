// E2E v2 (S5 Data tabs, M1 "unblockers"; plan §4.9 acceptance 1 to 4).
// Local mode: the OpenSCAD tab's exports (STL, a zipped 3MF, .scad) and 3MF
// off with a reason when there is no 3D object. Server mode: a part, then a
// Drawing (standard views and exports through real clicks, the canvas's wheel
// zoom about the cursor, pan, fit and zoom menu, Ctrl+Z and the Undo toast
// restoring a deleted note), an Assembly (STL and 3MF from the instances, Delete, Esc out of mate
// mode) and a BOM (CSV with every column; hardware lines, R5-D F30). Each tab's Export offers only its
// own formats, read from the header menu once S4's lands.
// @e2e-modes: local server
// Four tabs through real clicks; about 230-270 s on a loaded machine, so more than the default.
// @e2e-timeout: 480
// Usage: node e2e/datatabs.mjs [url] [outDir] [serverLog]
import { strFromU8, unzipSync } from "fflate";
import { readFileSync } from "node:fs";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();
// Warnings too: a passive wheel listener that calls preventDefault logs one.
const consoleText = [];
page.on("console", (m) => consoleText.push(`${m.type()}: ${m.text()}`));

// DT_ONLY=drawing,assembly,bom runs only those server-mode areas (the part is always made; BOM needs the assembly's instances).
const ONLY = process.env.DT_ONLY ? process.env.DT_ONLY.split(",").map((x) => x.trim()) : null;
const want = (area) => !ONLY || ONLY.includes(area);
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const result = {};

/** A 3MF is a ZIP holding the model, the content types and the root relationship. */
function check3mf(file, label, objects) {
  let names = [];
  let model = "";
  try {
    const files = unzipSync(readFileSync(file.path));
    names = Object.keys(files).sort();
    model = files["3D/3dmodel.model"] ? strFromU8(files["3D/3dmodel.model"]) : "";
  } catch (e) {
    names = [`not a ZIP: ${e.message}`];
  }
  assert(["3D/3dmodel.model", "[Content_Types].xml", "_rels/.rels"].every((n) => names.includes(n)), `${label}: the 3MF is a ZIP with 3D/3dmodel.model, [Content_Types].xml and _rels/.rels`, names);
  assert(/<model[\s>]/.test(model) && /<triangle /.test(model), `${label}: the 3MF model has triangles`, model.slice(0, 160));
  const count = (model.match(/<object /g) ?? []).length;
  if (objects != null) assert(count === objects, `${label}: the 3MF has ${objects} objects`, count);
  return { bytes: file.bytes, entries: names, objects: count };
}

/**
 * UX-F: adding a revolute mate between the two instances shows feedback at
 * every step, read from the page and from the pixels on screen: the hover
 * pre-highlight with its connector and hint, the first pick in select and the
 * second in select-2, the moving part's preview pose before Done, the flash,
 * toast, list row and DOF badge after it, a mate that cannot be made in the
 * error colour, and a mate row's hover and context menu. Ctrl+Z puts it all
 * back, so the light theme repeats the same steps.
 */
/**
 * Two free parts: the first pick moves to the second, which stays exactly where it was (the
 * solver alone would move both half way). Undo puts the assembly back for the flows after it.
 */
async function freeMateFlow() {
  const r = (result.freeMate = {});
  step("Mate between two free parts: the first pick moves, the second stays");
  await dt.selectInstance(page, "Part 1");
  await dt.assemblyToolbar(page, "Unfix");
  await waitUntil(async () => (await dt.instanceBadge(page, "Part 1")) !== "Fixed", { timeout: 3000, message: "Part 1 to be unfixed" });
  const ids = await dt.instanceIds(page);
  const A = ids["Part 1"], B = ids["Part 1 (2)"];
  const beforeA = await dt.instancePose(page, "Part 1"), beforeB = await dt.instancePose(page, "Part 1 (2)");
  await dt.startMate(page);
  await dt.mateType(page, "Fastened");
  const hits = await dt.assemblyHits(page, { kind: "face" });
  const fa = dt.biggestFace(hits[A] ?? []), fb = dt.biggestFace(hits[B] ?? []);
  // Hover, then click, as a person does: the pick is the face the hover found.
  await page.mouse.move(fa.x, fa.y);
  await page.waitForTimeout(350);
  await page.mouse.click(fa.x, fa.y);
  await page.waitForTimeout(350);
  await page.mouse.move(fb.x, fb.y);
  await page.waitForTimeout(350);
  await page.mouse.click(fb.x, fb.y);
  await page.waitForTimeout(800);
  r.chips = await dt.mateChips(page);
  const res = await dt.mateResult(page);
  await shot(page, "mate-free-preview");
  await dt.mateDone(page);
  await page.waitForTimeout(600);
  const afterA = await dt.instancePose(page, "Part 1"), afterB = await dt.instancePose(page, "Part 1 (2)");
  const moved = (x, y) => x.some((v, i) => Math.abs(v - y[i]) > 1e-6);
  r.poses = { beforeA, afterA, beforeB, afterB, result: res };
  assert(/Part 1 moves into place/.test(res), "free mate: the dialog names the first pick as the part that moves", res);
  assert(moved(afterA, beforeA) && !moved(afterB, beforeB), "free mate: the first pick moved and the second stayed exactly where it was", r.poses);
  await shot(page, "mate-free-done");
  // The mate, then the unfix.
  await page.keyboard.press("Control+z");
  await page.waitForTimeout(300);
  await page.keyboard.press("Control+z");
  await waitUntil(async () => (await dt.instanceBadge(page, "Part 1")) === "Fixed", { timeout: 3000, message: "Undo to fix Part 1 again" });
  assert((await dt.mateRows(page)).length === 0 && !moved(await dt.instancePose(page, "Part 1"), beforeA), "free mate: Undo puts the parts and the mates back", await dt.mateRows(page));
}

async function mateFlow(theme) {
  const T = (s) => `${s} (${theme})`;
  await shell.chooseTheme(page, theme);
  const away = async () => {
    const r = await page.locator(".dt-instances").boundingBox();
    await page.mouse.move(r.x + r.width / 2, r.y + r.height - 4);
    await page.waitForTimeout(250);
  };
  const ids = await dt.instanceIds(page);
  const A = ids["Part 1"], B = ids["Part 1 (2)"];
  const r = (result.mates[theme] = {});

  step(T("UX-F 1: the mate dialog"));
  await dt.startMate(page);
  await dt.mateType(page, "Revolute");
  const dialog = dt.mateDialog(page);
  const checked = await dialog.getByRole("radio", { checked: true }).innerText();
  const desc = await dialog.locator(".dt-mate-desc").innerText();
  const glyphs = await dialog.locator(".dt-mate-type svg").count();
  const prompts = await dialog.locator(".ui-ref-prompt").allInnerTexts();
  r.dialog = { checked, desc, glyphs, prompts };
  assert(/Revolute/.test(checked) && /one axis/.test(desc) && glyphs >= 8, T("UX-F 1: each mate type has its glyph; Revolute is chosen and described"), r.dialog);
  assert(prompts.some((p) => /Pick a face or edge on the part that moves/.test(p)) && prompts.some((p) => /on the part that stays/.test(p)), T("UX-F 1: the selection field prompts in words"), prompts);
  await away();
  await shot(page, `mate-1-dialog-${theme}`);

  step(T("UX-F 2: hovering pre-highlights the face, with a connector and a hint"));
  const hits = await dt.assemblyHits(page, { kind: "face" });
  const fa = dt.biggestFace(hits[A] ?? []), fb = dt.biggestFace(hits[B] ?? []);
  await away();
  const baseA = await dt.pixelAt(page, fa);
  const baseB = await dt.pixelAt(page, fb);
  await page.mouse.move(fa.x, fa.y);
  await page.waitForTimeout(350);
  let v = await dt.assemblyView(page);
  const hint = await page.locator(".dt-pick-hint").innerText().catch(() => "");
  const hovA = await dt.pixelAt(page, fa);
  const pre = await dt.tokenColour(page, "--preselect");
  r.hover = { ref: fa.ref, view: v, hint, base: baseA, hovered: hovA, token: pre };
  assert(v.hover === fa.ref && v.triads.some((t) => t.key === "hover" && t.style === "preselect"), T("UX-F 2: the face under the cursor pre-highlights, with a connector triad"), r.hover);
  assert(/^Planar face · Part 1( · (center|edge|corner|circle))?$/.test(hint.trim()), T("UX-F 2: the cursor hint names the entity"), hint);
  assert(dt.colourDistance(hovA, pre) < dt.colourDistance(baseA, pre) - 6, T("UX-F 2: the pre-highlight is drawn (the face moves toward --preselect)"), r.hover);
  await shot(page, `mate-2-hover-${theme}`);

  step(T("UX-F 3: the first pick stays highlighted in the select colour"));
  await page.mouse.click(fa.x, fa.y);
  await page.waitForTimeout(350);
  await away();
  v = await dt.assemblyView(page);
  const chips1 = await dt.mateChips(page);
  const selA = await dt.pixelAt(page, fa);
  const sel = await dt.tokenColour(page, "--select");
  r.first = { view: v, chips: chips1, pixel: selA, token: sel };
  assert(v.step === "second" && v.highlights.some((h) => h.style === "select" && h.ref === fa.ref) && v.triads.some((t) => t.key === "pick-0" && t.style === "select"), T("UX-F 3: the picked face is highlighted in select with its connector"), r.first);
  assert(chips1[0] === "Face of Part 1", T("UX-F 3: its chip reads 'Face of Part 1'"), chips1);
  assert(dt.colourDistance(selA, sel) < dt.colourDistance(baseA, sel) - 10, T("UX-F 3: the select colour is drawn on the face"), r.first);
  await shot(page, `mate-3-first-pick-${theme}`);

  step(T("UX-F 4: the second pick, in select-2"));
  await page.mouse.move(fb.x, fb.y);
  await page.waitForTimeout(350);
  v = await dt.assemblyView(page);
  assert(v.hover === fb.ref, T("UX-F 4: the second part's face pre-highlights"), v);
  await shot(page, `mate-4-hover-second-${theme}`);
  const before = await dt.instancePose(page, "Part 1 (2)");
  await page.mouse.click(fb.x, fb.y);
  v = await dt.assemblyView(page);
  const chips2 = await dt.mateChips(page);
  r.second = { view: v, chips: chips2 };
  assert(v.highlights.some((h) => h.style === "select-2" && h.ref === fb.ref) && v.highlights.some((h) => h.style === "select" && h.ref === fa.ref), T("UX-F 4: the second face is highlighted in select-2, the first keeps select"), r.second);
  assert(chips2[1] === "Face of Part 1 (2)", T("UX-F 4: its chip reads 'Face of Part 1 (2)'"), chips2);

  step(T("UX-F 5: the moving part glides into its mated pose before Done"));
  await page.waitForTimeout(500);
  await away();
  v = await dt.assemblyView(page);
  const during = await dt.instancePose(page, "Part 1 (2)");
  const res = await dt.mateResult(page);
  const mates0 = await dt.mateRows(page);
  r.preview = { step: v.step, triads: v.triads, before, during, result: res, mates: mates0.length };
  assert(v.step === "preview" && during.some((x, i) => Math.abs(x - before[i]) > 1e-3), T("UX-F 5: the instance's pose changes before Done (preview)"), r.preview);
  assert(mates0.length === 0, T("UX-F 5: nothing is committed before Done"), mates0);
  assert(v.triads.some((t) => t.key === "pick-0") && v.triads.some((t) => t.key === "pick-1"), T("UX-F 5: both connectors are drawn"), v.triads);
  assert(/1 rotation left/.test(res) && /Part 1 \(2\) moves into place/.test(res), T("UX-F 5: the DOF left are shown ('1 rotation left')"), res);
  await shot(page, `mate-5-preview-${theme}`);

  step(T("UX-F 6: Done adds the mate, flashes both parts and offers Undo"));
  await dt.mateDone(page);
  v = await dt.assemblyView(page);
  r.flash = v.highlights;
  assert(v.highlights.some((h) => h.style === "select" && h.ref === `body:${A}`) && v.highlights.some((h) => h.style === "select-2" && h.ref === `body:${B}`), T("UX-F 6: both parts flash their highlight"), v.highlights);
  await shot(page, `mate-6-commit-${theme}`);
  const toastText = (await page.locator(".ui-toast").filter({ hasText: "mate added" }).last().innerText()).replace(/\s+/g, " ");
  const hasUndo = await page.locator(".ui-toast").filter({ hasText: "mate added" }).last().getByRole("button", { name: "Undo", exact: true }).count();
  r.toast = toastText;
  assert(/Revolute mate added · Part 1 ↔ Part 1 \(2\)/.test(toastText) && hasUndo === 1, T("UX-F 6: a toast 'Revolute mate added · Part 1 ↔ Part 1 (2)' with Undo"), toastText);
  const mates = await dt.mateRows(page);
  const badge = await dt.instanceBadge(page, "Part 1 (2)");
  r.mates = mates;
  r.badge = badge;
  assert(mates.length === 1 && mates[0].name === "Revolute 1" && mates[0].parts === "Part 1 ↔ Part 1 (2)" && mates[0].glyph, T("UX-F 6: the mate is listed with its type glyph"), mates);
  assert(badge === "1 DOF", T("UX-F 6: the instance's DOF badge reads '1 DOF'"), badge);
  await page.waitForTimeout(700);
  v = await dt.assemblyView(page);
  const kept = await dt.mateRows(page);
  // The new mate stays selected (main's mate frames), so its parts keep their pick colours once the flash is over.
  assert(kept[0]?.selected && v.highlights.length === 2 && v.highlights.some((h) => h.style === "select" && h.ref === `body:${A}`)
    && v.highlights.some((h) => h.style === "select-2" && h.ref === `body:${B}`), T("UX-F 6: after the flash the new mate stays selected, its parts in their pick colours"), { highlights: v.highlights, rows: kept });
  await page.keyboard.press("Escape");
  await waitUntil(async () => !(await dt.assemblyView(page)).highlights.length, { timeout: 3000, message: "Esc clears the mate selection" }).catch(() => {});
  v = await dt.assemblyView(page);
  assert(!v.highlights.length && !(await dt.mateRows(page))[0]?.selected, T("UX-F 6: Esc clears the mate selection"), v.highlights);

  step(T("UX-F 8: hovering a mate row highlights both parts and the connectors"));
  const bodyHits = await dt.assemblyHits(page, { kind: "body" });
  const pa = dt.biggestFace(bodyHits[A] ?? []), pb = dt.biggestFace(bodyHits[B] ?? []);
  await away();
  const plainB = await dt.pixelAt(page, pb);
  await dt.mateRow(page, "Revolute 1").hover();
  await page.waitForTimeout(350);
  v = await dt.assemblyView(page);
  const hovB = await dt.pixelAt(page, pb);
  const sel2 = await dt.tokenColour(page, "--select-2");
  r.rowHover = { view: v, plainB, hovB, token: sel2 };
  assert(v.highlights.some((h) => h.style === "select" && h.ref === `body:${A}`) && v.highlights.some((h) => h.style === "select-2" && h.ref === `body:${B}`)
    && v.triads.some((t) => t.key === "mate-a") && v.triads.some((t) => t.key === "mate-b"), T("UX-F 8: the mate row's hover highlights both parts and both connectors"), v);
  assert(dt.colourDistance(hovB, sel2) < dt.colourDistance(plainB, sel2) - 10, T("UX-F 8: the select-2 colour is drawn on the moving part"), r.rowHover);
  await shot(page, `mate-8-row-hover-${theme}`);
  const menu = await dt.contextMenu(page, dt.mateRow(page, "Revolute 1"));
  r.rowMenu = menu.items;
  assert(menu.inside && ["Edit", "Flip", "Suppress", "Delete"].every((n) => menu.items.includes(n)), T("UX-F 8: right-click a mate offers Edit, Flip, Suppress and Delete"), menu);
  await shot(page, `mate-8-row-menu-${theme}`);
  const focus = await dt.closeMenu(page);
  r.focusAfterMenu = focus;

  step(T("UX-F 7: a mate that cannot be made turns the picks red and says why"));
  await dt.selectInstance(page, "Part 1 (2)");
  await dt.assemblyToolbar(page, "Fix");
  await dt.startMate(page);
  // The mate moved Part 1 (2): find both parts' faces again.
  const hits7 = await dt.assemblyHits(page, { kind: "face" });
  const ea = dt.biggestFace(hits7[A] ?? []), eb = dt.biggestFace(hits7[B] ?? []);
  await page.mouse.move(ea.x, ea.y);
  await page.mouse.click(ea.x, ea.y);
  await page.mouse.move(eb.x, eb.y);
  await page.mouse.click(eb.x, eb.y);
  await page.waitForTimeout(350);
  await away();
  v = await dt.assemblyView(page);
  const why = await dt.mateResult(page);
  const doneOff = await dt.mateDialog(page).getByRole("button", { name: "Done", exact: true }).evaluate((b) => b.disabled || b.getAttribute("aria-disabled") === "true");
  r.error = { view: v, why, doneOff };
  assert(v.step === "error" && v.highlights.filter((h) => h.style === "error").length >= 2 && v.highlights.every((h) => h.style === "error") && v.triads.every((t) => t.style === "error"),
    T("UX-F 7: both picks and their connectors turn the error colour"), r.error);
  assert(/both fixed/.test(why) && doneOff, T("UX-F 7: the dialog says why in plain words and Done is off"), r.error);
  await shot(page, `mate-7-error-${theme}`);
  await dt.mateDialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await dt.mateDialog(page).waitFor({ state: "detached" });
  assert((await dt.mateRows(page)).length === 1, T("UX-F 7: nothing is committed"), await dt.mateRows(page));

  step(T("editing a mate into one that cannot be met says so on its row"));
  await dt.mateRow(page, "Revolute 1").locator(".dt-row-main").dblclick();
  await dt.mateDialog(page).waitFor();
  await away();
  const editRow = dt.mateRow(page, "Revolute 1");
  await waitUntil(async () => /Can't be met/.test(await editRow.innerText()), { timeout: 3000, message: "the row to show the edit's error" }).catch(() => {});
  const rowText = (await editRow.innerText()).replace(/\s+/g, " ").trim();
  const rowProblem = await editRow.getAttribute("data-problem");
  const rowGlyph = await editRow.locator(".dt-mate-state--bad svg").count();
  r.editError = { rowText, rowProblem, rowGlyph };
  assert(/Can't be met/.test(rowText) && /both fixed/.test(rowProblem ?? "") && rowText.includes(rowProblem ?? "\u0000") && rowGlyph === 1,
    T("editing a mate: the row shows the dialog's error in words, with a glyph"), r.editError);
  await shot(page, `mate-9-edit-error-${theme}`);
  await dt.mateDialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await dt.mateDialog(page).waitFor({ state: "detached" });
  const calm = (await dt.mateRows(page))[0];
  assert(calm && !/Can't be met|Editing/.test(calm.state) && /Part 1/.test(calm.parts), T("editing a mate: Cancel puts the row back as it was"), calm);

  await dt.selectInstance(page, "Part 1 (2)");
  await dt.assemblyToolbar(page, "Unfix");

  step(T("reset: Ctrl+Z takes the mate and its move back"));
  await away();
  await page.locator(".dt-instances .panel-head, .dt-instances").first().click({ position: { x: 4, y: 4 } }).catch(() => {});
  await page.keyboard.press("Escape");
  // Unfix, Fix, then the mate and the move it made (one step).
  for (let i = 0; i < 3; i++) await page.keyboard.press("Control+z");
  await waitUntil(async () => (await dt.mateRows(page)).length === 0, { timeout: 5000, message: "the mate undone" }).catch(() => {});
  const after = await dt.instancePose(page, "Part 1 (2)");
  r.undo = { mates: (await dt.mateRows(page)).length, back: after.every((x, i) => Math.abs(x - before[i]) < 1e-3) };
  assert(r.undo.mates === 0 && r.undo.back, T("Ctrl+Z takes the mate and its move back in one step"), r.undo);
}

/**
 * Plan 4.9 task 9 and acceptance 7: Cancel and Esc on a relation, an explode
 * step or an edit of one create nothing; Esc stops a mate's animation and
 * leaves the parts where they were. The Explode panel lists, edits, reorders
 * and deletes steps.
 */
/**
 * F22 (R5-D): a mate's connectors are attached to the faces they were picked
 * on, so a design change carries the mated part along. The revolute from
 * motionFlow sits on Part 1's top face; a deeper extrude lifts that face, and
 * Part 1 (2) has to follow it without anyone touching the mate.
 */
async function followFlow() {
  const ids = await dt.instanceIds(page);
  const B = ids["Part 1 (2)"];
  const boxOf = async () => (await page.locator(`.dt-instances [data-instance="${B}"]`).getAttribute("data-box")).split(",").map(Number);
  step("F22: a connector attached to a face follows a deeper extrude");
  const before = await boxOf();
  const asmTab = await shell.activeElementTab(page);
  await shell.openElementTab(page, "Component 1");
  await ps.editFeature(page, "Extrude");
  const depth = Number((await page.locator("#fp-depth").inputValue()).replace(/[^0-9.\-]/g, ""));
  await ps.setParam(page, "depth", depth + 10);
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  await shell.openElementTab(page, asmTab);
  const t0 = Date.now();
  const seen = [];
  const moved = await waitUntil(async () => {
    const row = page.locator(`.dt-instances [data-instance="${B}"]`);
    const raw = await row.getAttribute("data-box");
    if (seen.at(-1)?.box !== raw) seen.push({ s: (Date.now() - t0) / 1000, box: raw, pose: await row.getAttribute("data-pose") });
    const b = raw?.split(",").map(Number);
    return !!b && (Math.abs(b[2] - before[2] - 10) < 0.05 || Math.abs(b[5] - before[5] - 10) < 0.05);
  }, { timeout: 90000, interval: 250, message: "Part 1 (2) to follow the face" }).then(() => true, () => false);
  const after = (await page.locator(`.dt-instances [data-instance="${B}"]`).getAttribute("data-box"))?.split(",").map(Number) ?? null;
  const mates = await dt.mateRows(page);
  result.follow = { depth, before, after, mates, seen };
  assert(moved, "F22: Part 1 (2) moves 10 mm with the face its mate is attached to", result.follow);
  assert(mates.every((m) => !/Not met|Invalid/.test(m.state ?? "")), "F22: the mate is still met after the design change", mates);
  await shot(page, "assembly-follow");
}

async function motionFlow() {
  const r = (result.motion = {});
  const popover = (name) => page.getByRole("dialog", { name });
  const closeWith = async (name, how) => {
    if (how === "Cancel") await popover(name).getByRole("button", { name: "Cancel", exact: true }).click();
    else await page.keyboard.press("Escape");
    await popover(name).waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  };
  const ids = await dt.instanceIds(page);
  const B = ids["Part 1 (2)"];

  step("a revolute mate to drive");
  await dt.startMate(page);
  await dt.mateType(page, "Revolute");
  const hits = await dt.assemblyHits(page, { kind: "face" });
  const fa = dt.biggestFace(hits[ids["Part 1"]] ?? []), fb = dt.biggestFace(hits[B] ?? []);
  // As a user does: each pick is hovered a moment before the click.
  for (const f of [fa, fb]) {
    await page.mouse.move(f.x, f.y);
    await page.waitForTimeout(350);
    await page.mouse.click(f.x, f.y);
    await page.waitForTimeout(350);
  }
  await waitUntil(async () => (await dt.assemblyView(page)).step === "preview", { timeout: 5000, message: "the mate's preview" }).catch(() => {});
  await dt.mateDone(page);
  await dt.mateDialog(page).waitFor({ state: "detached" });
  const mates0 = await dt.mateRows(page);
  assert(mates0.length === 1, "Assembly: a revolute mate to drive", mates0);

  step("Acceptance 7: Cancel and Esc on a relation create nothing");
  for (const how of ["Cancel", "Escape"]) {
    await dt.assemblyToolbar(page, "Relation");
    await popover("Add relation").waitFor();
    await closeWith("Add relation", how);
  }
  r.relations = await dt.relationRows(page);
  assert(r.relations === 0 && (await dt.mateRows(page)).length === 1, "Acceptance 7: Cancel and Esc on the Relation dialog create nothing", r);

  step("Acceptance 7: Esc stops a mate's animation and nothing moves for good");
  // A new mate stays selected after Done; a click on a selected row would clear it.
  if (!(await dt.mateRows(page))[0]?.selected) await dt.mateRow(page, mates0[0].name).locator(".dt-row-main").click();
  const pose0 = await dt.instancePose(page, "Part 1 (2)");
  await page.locator(".dt-drive").getByRole("button", { name: `Animate ${mates0[0].name}` }).click();
  await page.waitForTimeout(700);
  const moving = await dt.instancePose(page, "Part 1 (2)");
  await page.keyboard.press("Escape");
  await page.waitForTimeout(300);
  const stopped = await dt.instancePose(page, "Part 1 (2)");
  const status = await page.locator('[aria-label="Assembly status"]').innerText().catch(() => "");
  const near = (a, b) => a.every((x, i) => Math.abs(x - b[i]) < 1e-3);
  r.animate = { moved: !near(moving, pose0), back: near(stopped, pose0), status };
  assert(r.animate.moved && r.animate.back && !/Animating/.test(status), "Acceptance 7: Animate moves the part and Esc puts it back where it was", r.animate);

  step("Acceptance 7: Cancel and Esc on an explode step create nothing");
  await dt.selectInstance(page, "Part 1 (2)");
  for (const how of ["Cancel", "Escape"]) {
    await dt.assemblyToolbar(page, "Add explode step");
    await popover("Add explode step").waitFor();
    await closeWith("Add explode step", how);
  }
  r.cancelled = (await dt.explodeSteps(page)).length;
  assert(r.cancelled === 0, "Acceptance 7: Cancel and Esc on Add explode step create nothing", r);

  step("the Explode panel lists the steps in words");
  const addStep = async (axis, mm) => {
    await dt.assemblyToolbar(page, "Add explode step");
    const p = popover("Add explode step");
    await p.waitFor();
    await p.getByRole("radio", { name: axis, exact: true }).click();
    await p.getByRole("spinbutton").or(p.locator("input")).last().fill(String(mm));
    await p.getByRole("button", { name: "Add step", exact: true }).click();
    await p.waitFor({ state: "detached" });
  };
  await addStep("Z", 40);
  await dt.selectInstance(page, "Part 1");
  await addStep("X", 30);
  const listed = await dt.explodeSteps(page);
  r.listed = listed;
  assert(listed.length === 2 && listed[0].summary === "Part 1 (2) · 40 mm along +Z" && listed[1].summary === "Part 1 · 30 mm along +X",
    "Explode panel: each step reads what moves, how far and which way", listed);
  // A new step is shown at once: the view explodes up to it.
  const shown = Number(await page.locator(".dt-explode [role=slider]").first().getAttribute("aria-valuenow"));
  // Part 1 was inserted where its Component put it, so its exploded pose is the step's 30 mm along X.
  const exploded = await dt.instancePose(page, "Part 1");
  r.shownAfterAdd = { shown, x: exploded[3] };
  assert(shown === 2 && Math.abs(exploded[3] - 30) < 0.01, "Explode panel: adding a step shows the view exploded up to it", r.shownAfterAdd);

  step("Explode panel: Cancel and Esc on an edit change nothing; Done does");
  for (const how of ["Cancel", "Escape"]) {
    await dt.explodeStepRow(page, "Step 1").getByRole("button", { name: "Edit step 1" }).click();
    const edit = page.getByRole("form", { name: "Edit step 1" });
    await edit.waitFor();
    await edit.getByRole("spinbutton").or(edit.locator("input")).last().fill("75");
    if (how === "Cancel") await edit.getByRole("button", { name: "Cancel", exact: true }).click();
    else {
      // The first Esc reverts the typed value (kit fields own Esc while edited); the next leaves the editor.
      await page.keyboard.press("Escape");
      if (await edit.count()) await page.keyboard.press("Escape");
    }
    await edit.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  }
  const unchanged = (await dt.explodeSteps(page))[0];
  await dt.explodeStepRow(page, "Step 1").getByRole("button", { name: "Edit step 1" }).click();
  const edit = page.getByRole("form", { name: "Edit step 1" });
  await edit.getByRole("radio", { name: "Y", exact: true }).click();
  await edit.getByRole("spinbutton").or(edit.locator("input")).last().fill("-20");
  await edit.getByRole("button", { name: "Done", exact: true }).click();
  await edit.waitFor({ state: "detached" });
  const edited = (await dt.explodeSteps(page))[0];
  r.edit = { unchanged, edited };
  assert(unchanged.summary === listed[0].summary && edited.summary === "Part 1 (2) · 20 mm along −Y", "Explode panel: Cancel and Esc keep the step; Done changes it", r.edit);

  step("Explode panel: Move up reorders; Delete removes with Undo");
  const menu = await dt.contextMenu(page, dt.explodeStepRow(page, "Step 2"));
  r.menu = menu.items;
  assert(menu.inside && ["Show this step", "Edit", "Move up", "Move down", "Delete"].every((n) => menu.items.includes(n)), "Explode panel: a step's menu shows, edits, moves and deletes it", menu.items);
  await page.getByRole("menuitem", { name: "Move up" }).click();
  await waitUntil(async () => (await dt.explodeSteps(page))[0]?.summary.startsWith("Part 1 ·"), { timeout: 3000, message: "the step moved up" }).catch(() => {});
  const reordered = (await dt.explodeSteps(page)).map((s) => s.summary);
  await dt.explodeStepRow(page, "Step 1").locator(".dt-row-main").focus();
  await page.keyboard.press("Delete");
  await waitUntil(async () => (await dt.explodeSteps(page)).length === 1, { timeout: 3000, message: "a step deleted" }).catch(() => {});
  const left = (await dt.explodeSteps(page)).length;
  await dt.toastUndo(page, "Deleted step 1");
  await waitUntil(async () => (await dt.explodeSteps(page)).length === 2, { timeout: 3000, message: "the step back" }).catch(() => {});
  const back = (await dt.explodeSteps(page)).map((s) => s.summary);
  r.order = { reordered, left, back };
  assert(reordered[0] === "Part 1 · 30 mm along +X" && left === 1 && back.length === 2 && back[0] === reordered[0], "Explode panel: Move up reorders, Delete removes, Undo puts it back in place", r.order);
  await dt.explodeStepRow(page, "Step 2").locator(".dt-row-main").click();
  await page.waitForTimeout(400);
  await shot(page, "assembly-explode-panel");
}

const { mode } = await shell.start(page, url);
result.mode = mode;

if (mode === "local") {
  // ---------------------------------------------------------------- OpenSCAD (local mode)
  step("open the sample");
  await shell.newFromSample(page);
  await shell.openElementTab(page, /enclosure\.scad/);
  await dt.scadUpToDate(page);

  step("OpenSCAD: Export offers its own formats");
  const fm = await dt.exportFormats(page);
  result.scadFormats = fm;
  assert(same(fm.formats, ["STL", "3MF", "OpenSCAD source (.scad)"]), "OpenSCAD: Export lists STL, 3MF and .scad only", fm);

  step("OpenSCAD: each format downloads");
  const stl = await dt.scadExport(page, "STL", "scad.stl");
  assert(stl.bytes > 84 && (stl.bytes - 84) % 50 === 0, "OpenSCAD: the STL is a non-empty binary STL", stl.bytes);
  const mf = await dt.scadExport(page, "3MF", "scad.3mf");
  assert(/\.3mf$/.test(mf.suggested), "OpenSCAD: the 3MF file ends in .3mf", mf.suggested);
  result.scad3mf = check3mf(mf, "OpenSCAD");
  const scad = await dt.scadExport(page, "SCAD", "scad.scad");
  const source = readFileSync(scad.path, "utf8");
  assert(scad.bytes > 0 && /\b(module|cube|difference)\b/.test(source), "OpenSCAD: the .scad download holds the source", scad.bytes);
  result.scadDownloads = { stl: stl.bytes, threeMf: mf.bytes, scad: scad.bytes };

  step("OpenSCAD: objects are named by module, each with a colour swatch (DT-11)");
  const objs = await dt.scadObjectList(page);
  result.scadObjects = objs;
  assert(same(objs.map((o) => o.name), ["shell", "lid_part"]) && objs.every((o) => /^rgb/.test(o.swatch ?? "")), "OpenSCAD: the objects are named shell and lid_part, each with its colour swatch", objs);

  step("OpenSCAD: hover links the view and the Objects list (REN-7)");
  const scadHover = () => page.locator(".dt-scad-view").first().getAttribute("data-hover");
  const cc = await vp.canvasCenter(page);
  let viewHover = null;
  for (const [fx, fy] of [[0, 0], [-0.15, 0], [0.15, 0], [0, -0.15], [0, 0.15], [-0.25, 0.1], [0.25, -0.1]]) {
    await page.mouse.move(cc.x + fx * cc.width, cc.y + fy * cc.height);
    await page.waitForTimeout(250);
    viewHover = await scadHover();
    if (viewHover) break;
  }
  const rowsWhileViewHover = await dt.scadObjectList(page);
  await page.locator(".dt-scad-objects .list-row").filter({ hasText: "lid_part" }).hover();
  await page.waitForTimeout(150);
  const rowHover = await scadHover();
  result.scadHover = { viewHover, rows: rowsWhileViewHover.map((r) => r.hovered), rowHover };
  assert(!!viewHover && rowsWhileViewHover.some((r) => r.hovered), "OpenSCAD: hovering the model marks its object's row", result.scadHover);
  assert(rowHover === "obj1", "OpenSCAD: hovering a row pre-highlights its object in the view", result.scadHover);
  await page.mouse.move(2, 2);

  step("OpenSCAD: Hide all and Show all");
  const showAllOff = await page.getByRole("toolbar", { name: "OpenSCAD tools" }).getByRole("button", { name: "Show all", exact: true }).isDisabled();
  await dt.scadToolbar(page, "Hide all");
  const allHidden = (await dt.scadObjectList(page)).every((o) => o.hidden);
  await dt.scadToolbar(page, "Show all");
  const allShown = (await dt.scadObjectList(page)).every((o) => !o.hidden);
  result.scadHideShow = { showAllOff, allHidden, allShown };
  assert(showAllOff && allHidden && allShown, "OpenSCAD: Hide all hides every object, Show all brings them back; Show all is off while all are shown", result.scadHideShow);

  step("OpenSCAD: Split shows the code and the Customizer together");
  await dt.scadPane(page, "Split");
  const splitSeen = await page.evaluate(() => [".dt-scad-code .cm-editor", ".dt-scad-customizer .dt-customizer"].map((s) => {
    const r = document.querySelector(s)?.getBoundingClientRect();
    return r ? Math.round(r.height) : 0;
  }));
  const splitter = page.getByRole("separator", { name: "Code and Customizer split" });
  const split0 = Number(await splitter.getAttribute("aria-valuenow"));
  await splitter.focus();
  await page.keyboard.press("ArrowDown");
  const split1 = Number(await splitter.getAttribute("aria-valuenow"));
  await page.keyboard.press("Enter");
  result.scadSplit = { mode: await dt.scadPaneMode(page), heights: splitSeen, split0, split1 };
  assert(result.scadSplit.mode === "split" && splitSeen.every((hgt) => hgt > 80), "OpenSCAD: Split shows the code above the Customizer", result.scadSplit);
  assert(split1 === split0 + 5, "OpenSCAD: the split moves with the arrow keys", result.scadSplit);
  await shot(page, "scad-split");

  step("OpenSCAD: Customizer values survive a tab switch (plan 4.9 acceptance 9)");
  await dt.customizer(page, "width", 80);
  await shell.openElementTab(page, "Component 1");
  await page.waitForTimeout(500);
  await shell.openElementTab(page, /enclosure\.scad/);
  await dt.scadUpToDate(page);
  const kept = await dt.customizerField(page, "width").inputValue();
  const keptMark = await page.locator(".param").filter({ hasText: "Width" }).first().locator(".dt-param-changed").count();
  result.scadOverrides = { kept, keptMark, mode: await dt.scadPaneMode(page) };
  assert(kept === "80" && keptMark === 1, "OpenSCAD: the changed width is still 80 after visiting another tab", result.scadOverrides);

  step("OpenSCAD: Apply to code writes the values into the source (plan 4.9 acceptance 9)");
  await page.locator(".dt-customizer").getByRole("button", { name: "Apply to code", exact: true }).click();
  const applyToast = await page.locator(".ui-toast").filter({ hasText: "into the code" }).first().waitFor({ timeout: 5000 }).then(() => true, () => false);
  await dt.scadUpToDate(page);
  const applied = readFileSync((await dt.scadExport(page, "SCAD", "applied.scad")).path, "utf8");
  const afterApply = { field: await dt.customizerField(page, "width").inputValue(), marks: await page.locator(".dt-param-changed").count(), applyOff: await page.locator(".dt-customizer").getByRole("button", { name: "Apply to code", exact: true }).isDisabled() };
  await shell.openElementTab(page, "Component 1");
  await page.waitForTimeout(300);
  await shell.openElementTab(page, /enclosure\.scad/);
  await dt.scadUpToDate(page);
  const stored = readFileSync((await dt.scadExport(page, "SCAD", "stored.scad")).path, "utf8");
  result.scadApply = { applyToast, line: applied.split("\n").find((l) => /^width\s*=/.test(l)), stored: stored.split("\n").find((l) => /^width\s*=/.test(l)), ...afterApply };
  assert(/^width = 80; \/\/ \[30:2:120\]$/.test(result.scadApply.line ?? "") && result.scadApply.stored === result.scadApply.line, "OpenSCAD: the source now reads width = 80, its slider comment kept, and the document holds it", result.scadApply);
  assert(applyToast && afterApply.field === "80" && afterApply.marks === 0 && afterApply.applyOff, "OpenSCAD: after Apply the value is the code's default, nothing is marked changed, and a toast says so", result.scadApply);
  await dt.scadPane(page, "Code");

  step("OpenSCAD: no horizontal overflow at 1024 px and at tablet width");
  const overflow = {};
  for (const [w, h] of [[1024, 768], [820, 1180]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(500);
    overflow[`${w}x${h}`] = await dt.scadOverflow(page);
    await shot(page, `scad-${w}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
  result.scadOverflow = overflow;
  assert(Object.values(overflow).every((o) => o.page === 0 && o.toolbar === 0 && o.tab === 0), "OpenSCAD: nothing overflows sideways at 1024x768 and 820x1180", overflow);

  step("OpenSCAD: 3MF is off, with a reason, without a 3D object");
  await shell.addTab(page, "OpenSCAD file");
  await dt.scadUpToDate(page);
  await dt.scadCodeAppend(page, "\nsquare(10);");
  await dt.scadUpToDate(page);
  const flat = (await dt.registeredExports(page)).find((c) => c.id === "export.3mf");
  // The header Export menu lists the format, switched off (D-17).
  const disabled = await dt.exportItemDisabled(page, "3MF");
  result.flat3mf = { ...flat, menuItemOff: disabled };
  assert(flat && !flat.enabled && /3D/.test(flat.reason ?? "") && disabled, "OpenSCAD: 3MF export is off and says why when the model is 2D", result.flat3mf);
  await shot(page, "scad-2d");

  step("OpenSCAD: the console drawer opens, filters and clears (DT-13)");
  await dt.scadCodeAppend(page, '\necho("e2e one");\necho("e2e two");');
  await dt.scadUpToDate(page);
  await dt.scadConsoleOpen(page, true);
  const all = await dt.scadConsole(page);
  await dt.scadConsoleFilter(page, "Errors");
  const errorsOnly = await dt.scadConsole(page);
  await dt.scadConsoleFilter(page, "Echo");
  const query = page.locator(".dt-console").getByRole("searchbox", { name: "Filter messages" });
  await query.fill("two");
  const echoTwo = await dt.scadConsole(page);
  await query.fill("");
  await dt.scadConsoleFilter(page, "All");
  const handle = page.getByRole("separator", { name: "Console height" });
  await handle.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  const taller = await dt.scadConsole(page);
  await page.keyboard.press("Enter");
  await page.locator(".dt-console").getByRole("button", { name: "Clear the console" }).click();
  const clearedNow = await dt.scadConsole(page);
  result.scadConsole = { all: all.lines, errorsOnly: errorsOnly.empty, echoTwo: echoTwo.lines, height: [all.height, taller.height], cleared: clearedNow.lines.length };
  assert(all.open && all.lines.filter((l) => /^ECHO: "e2e (one|two)"/.test(l)).length === 2, "OpenSCAD: the open console lists the echoes", result.scadConsole);
  assert(errorsOnly.lines.length === 0 && /match the filter/.test(errorsOnly.empty ?? "") && echoTwo.lines.length === 1 && /e2e two/.test(echoTwo.lines[0]), "OpenSCAD: the console filters by kind and by text", result.scadConsole);
  assert(taller.height === all.height + 32, "OpenSCAD: the console resizes from its top edge with the arrow keys", result.scadConsole);
  assert(clearedNow.lines.length === 0, "OpenSCAD: Clear empties the console", result.scadConsole);
  await shot(page, "scad-console");

  step("OpenSCAD: an error line jumps to the code");
  await dt.scadCodeAppend(page, "\ncube(");
  await dt.scadFirstError(page);
  const errLine = page.locator(".console-body .line.error").first();
  const errText = await errLine.innerText();
  const want = Number((errText.match(/line (\d+)/) ?? [])[1]);
  await page.locator(".dt-scad .cm-content").evaluate((el) => el.blur());
  await errLine.click();
  await page.waitForTimeout(200);
  const at = await dt.scadEditorLine(page);
  result.scadJump = { errText, want, at };
  assert(want > 0 && at === want, "OpenSCAD: clicking an error line puts the cursor on that line of the code", result.scadJump);
  await page.keyboard.press("Control+End");
  await dt.scadCodeBackspace(page, 6);
  await dt.scadUpToDate(page);

  step("OpenSCAD: the console folds away");
  await dt.scadConsoleOpen(page, false);
  const folded = await dt.scadConsole(page);
  result.scadConsoleFolded = folded;
  assert(!folded.open && folded.lines.length === 0 && folded.height <= 34, "OpenSCAD: closed, the console is just its head", folded);
} else {
  // ---------------------------------------------------------------- a part (server mode)
  step("a document with a part");
  await shell.newDocument(page);
  await shell.waitLive(page);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-150, -100], [150, 100]);
  await sk.finish(page);
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });

  // ---------------------------------------------------------------- Drawing
  if (want("drawing")) {
    step("Drawing: the new-drawing card is centred; a Component without solids is off and says why (task 12)");
    await shell.addTab(page, "Component");
    await shell.addTab(page, "Drawing");
    const card = page.locator(".dt-new-card");
    await card.waitFor({ timeout: 20000 });
    const studios = card.locator('input[type=radio][data-kind="part-studio"]');
    await waitUntil(async () => (await studios.count()) === 2 && !/Finding parts/.test(await card.innerText()), { timeout: 30000, message: "the Components' parts" });
    const radios = await studios.evaluateAll((els) => els.map((e) => ({ disabled: e.disabled, checked: e.checked, text: e.closest("label")?.innerText.replace(/\s+/g, " ").trim() ?? "" })));
    const cb = await card.boundingBox();
    const area = await page.locator(".dt-new").first().boundingBox();
    const off = { dx: +Math.abs(cb.x + cb.width / 2 - (area.x + area.width / 2)).toFixed(1), dy: +Math.abs(cb.y + cb.height / 2 - (area.y + area.height / 2)).toFixed(1) };
    result.newDrawing = { radios, off };
    assert(radios[0]?.checked && !radios[0].disabled && /1 part/.test(radios[0].text), "Drawing: the Component with a part is chosen", result.newDrawing);
    assert(radios[1]?.disabled && /No solid parts yet/.test(radios[1].text), "Drawing: the empty Component is off, with the reason", result.newDrawing);
    assert(off.dx <= 2 && off.dy <= 2, "Drawing: the card is centred in the tab (no 100vh splash)", off);
    await shot(page, "drawing-0-new");

    step("drawing");
    await dt.createDrawing(page);
    await shot(page, "drawing-1-created");

    step("Drawing: the sheet fits the canvas when it opens");
    const fitted = async () => {
      const c = await dt.drawingCanvasBox(page);
      const p = await dt.sheetBox(page);
      const left = p.x - c.x, right = c.x + c.width - (p.x + p.width), top = p.y - c.y, bottom = c.y + c.height - (p.y + p.height);
      const ok = left >= 23 && right >= 23 && top >= 23 && bottom >= 23 && Math.abs(left - right) <= 2 && Math.abs(top - bottom) <= 2 && Math.min(left, top) <= 25;
      return { ok, canvas: c, paper: p, margins: [left, right, top, bottom].map((m) => +m.toFixed(1)) };
    };
    const open = await fitted();
    assert(open.ok, "Drawing: fitted on open (centred, 24 px margin on the tighter side)", open.margins);

    step("Drawing: a plain wheel zooms about the cursor");
    let paper = await dt.sheetBox(page);
    const at = { x: paper.x + paper.width * 0.3, y: paper.y + paper.height * 0.4 };
    const u = (at.x - paper.x) / paper.width;
    const v = (at.y - paper.y) / paper.height;
    const z0 = await dt.drawingZoom(page);
    await page.mouse.move(at.x, at.y);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(300);
    paper = await dt.sheetBox(page);
    const z1 = await dt.drawingZoom(page);
    const drift = Math.hypot(paper.x + u * paper.width - at.x, paper.y + v * paper.height - at.y);
    result.wheelZoom = { from: z0, to: z1, drift: +drift.toFixed(2) };
    assert(z1 > z0, "Drawing: the wheel zooms the sheet in", result.wheelZoom);
    assert(drift <= 2, "Drawing: the point under the cursor stays within 2 px", result.wheelZoom);

    step("Drawing: Ctrl+wheel zooms the sheet, not the page");
    await page.evaluate(() => {
      window.__dtWheel = [];
      window.addEventListener("wheel", (e) => window.__dtWheel.push(e.defaultPrevented), { passive: true });
    });
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 100);
    await page.keyboard.up("Control");
    await page.waitForTimeout(300);
    const z2 = await dt.drawingZoom(page);
    const wheel = await page.evaluate(() => ({ prevented: window.__dtWheel, scale: window.visualViewport ? window.visualViewport.scale : 1 }));
    result.ctrlWheel = { from: z1, to: z2, ...wheel };
    assert(wheel.prevented.length > 0 && wheel.prevented.every(Boolean), "Drawing: the canvas takes Ctrl+wheel (default prevented)", result.ctrlWheel);
    assert(z2 < z1 && z2 > z1 * 0.5 && wheel.scale === 1, "Drawing: Ctrl+wheel zooms the sheet out one step; the page stays at 100 %", result.ctrlWheel);

    step("Drawing: pan with the middle button and with Space+drag");
    const canvas = await dt.drawingCanvasBox(page);
    const mid = { x: canvas.x + canvas.width / 2, y: canvas.y + canvas.height / 2 };
    paper = await dt.sheetBox(page);
    await page.mouse.move(mid.x, mid.y);
    await page.mouse.down({ button: "middle" });
    await page.mouse.move(mid.x + 60, mid.y + 40, { steps: 5 });
    await page.mouse.up({ button: "middle" });
    let moved = await dt.sheetBox(page);
    const middle = { dx: +(moved.x - paper.x).toFixed(1), dy: +(moved.y - paper.y).toFixed(1) };
    assert(Math.abs(middle.dx - 60) <= 1 && Math.abs(middle.dy - 40) <= 1, "Drawing: the middle button pans", middle);
    // Space is the hand tool only while the pointer is over the canvas and nothing editable has focus.
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    paper = moved;
    await page.keyboard.down("Space");
    await page.mouse.down();
    await page.mouse.move(mid.x + 60 - 80, mid.y + 40 - 30, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up("Space");
    moved = await dt.sheetBox(page);
    const space = { dx: +(moved.x - paper.x).toFixed(1), dy: +(moved.y - paper.y).toFixed(1) };
    assert(Math.abs(space.dx + 80) <= 1 && Math.abs(space.dy + 30) <= 1, "Drawing: Space+drag pans", space);
    result.pan = { middle, space };

    step("Drawing: the zoom menu, and a refit when the paper size changes");
    await dt.drawingZoomTo(page, "100%");
    const z100 = await dt.drawingZoom(page);
    assert(z100 === 100, "Drawing: the zoom menu sets 100 %", z100);
    await page.keyboard.press("Escape");
    await page.locator(".props-panel").getByRole("combobox", { name: "Size" }).click();
    await page.getByRole("option", { name: "A4", exact: true }).click();
    await waitUntil(async () => (await dt.drawingStatus(page)).length > 0 && (await fitted()).ok, { timeout: 15000, message: "the A4 sheet to fit" }).catch(() => {});
    const a4 = await fitted();
    result.fit = { open: open.margins, a4: a4.margins };
    assert(a4.ok && Math.abs(a4.paper.width / a4.paper.height - 297 / 210) < 0.01, "Drawing: an A4 sheet is fitted again", { margins: a4.margins, ratio: a4.paper.width / a4.paper.height });
    await shot(page, "drawing-2-a4");

    step("Drawing: Standard views through the toolbar menu");
    await dt.addDrawingSheet(page);
    await dt.insertStandardViews(page, "All parts");
    await waitUntil(async () => (await dt.drawingViewList(page)).some((r) => r.includes("Front view")), { timeout: 30000, message: "standard views on the new sheet" });
    await waitUntil(async () => !/Computing/.test(await dt.drawingStatus(page)), { timeout: 30000, message: "hidden-line views" });
    const views = await dt.drawingViewList(page);
    result.standardViews = views;
    assert(views.length >= 3 && views.some((r) => r.includes("Front view")), "Drawing: Standard views inserts views on the new sheet", views);
    await shot(page, "drawing-3-sheet2");

    step("Drawing: Standard views again never stack a second set (Round 1 usability finding)");
    const sheetsBefore = await page.locator(".drawing-tab .dt-sheets .list-row").count();
    const viewsBefore = (await dt.drawingViewList(page)).length;
    await dt.insertStandardViews(page, "Part 1");
    const toastSeen = await page.locator(".ui-toast").filter({ hasText: "Added standard views of Part 1" }).first().waitFor({ timeout: 30000 }).then(() => true, () => false);
    await waitUntil(async () => (await page.locator(".drawing-tab .dt-sheets .list-row").count()) > sheetsBefore, { timeout: 30000, message: "a new sheet" }).catch(() => {});
    await waitUntil(async () => (await dt.drawingViewList(page)).length >= 3, { timeout: 30000, message: "views on the new sheet" }).catch(() => {});
    const sheetsAfter = await page.locator(".drawing-tab .dt-sheets .list-row").count();
    await page.locator(".drawing-tab .dt-sheets .list-row").nth(sheetsBefore - 1).click();
    const viewsKept = (await dt.drawingViewList(page)).length;
    result.standardAgain = { sheetsBefore, sheetsAfter, viewsBefore, viewsKept, toastSeen };
    assert(sheetsAfter === sheetsBefore + 1 && viewsKept === viewsBefore && toastSeen, "Drawing: Standard views on a sheet with views go on a new sheet, with a toast", result.standardAgain);
    await page.locator(".drawing-tab .dt-sheets .list-row").last().click();

    step("Drawing: views, the sheet and sheet rows have context menus (UX-B)");
    const viewRow = page.locator(".drawing-tab .dt-views .list-row").first();
    const vMenu = await dt.contextMenu(page, viewRow);
    const vFocus = await dt.closeMenu(page);
    const sb = await dt.sheetBox(page);
    const blank = await dt.contextMenu(page, { x: sb.x + sb.width * 0.5, y: sb.y + 6 });
    await dt.closeMenu(page);
    const sMenu = await dt.contextMenu(page, page.locator(".drawing-tab .dt-sheets .list-row").first());
    await dt.closeMenu(page);
    result.drawingMenus = { view: vMenu.items, viewFocus: vFocus, sheet: blank.items, sheetRow: sMenu.items };
    assert(vMenu.inside && vMenu.items.includes("Add dimensions") && vMenu.items.includes("Delete"), "Drawing: a view without dimensions suggests Add dimensions (UX-C) and can be deleted", result.drawingMenus);
    assert(blank.inside && blank.items.includes("Fit sheet") && blank.items.includes("Add a note here"), "Drawing: the empty sheet has a menu", result.drawingMenus);
    assert(sMenu.inside && sMenu.items.includes("Duplicate sheet") && sMenu.items.includes("Rename"), "Drawing: a sheet row has a menu", result.drawingMenus);
    await shot(page, "drawing-5-new-sheet");

    step("Drawing: Export offers its formats and each downloads");
    const fd = await dt.exportFormats(page);
    result.drawingFormats = fd;
    assert(same(fd.formats, ["PDF (all sheets)", "SVG (this sheet)", "DXF R12"]), "Drawing: Export lists PDF, SVG and DXF only", fd);
    const pdf = await dt.drawingExport(page, "PDF", "drawing.pdf");
    const svg = await dt.drawingExport(page, "SVG", "sheet.svg");
    const dxf = await dt.drawingExport(page, "DXF", "sheet.dxf");
    assert(pdf.bytes > 0 && readFileSync(pdf.path).subarray(0, 5).toString() === "%PDF-", "Drawing: the PDF downloads", pdf.bytes);
    assert(svg.bytes > 0 && /<svg[\s>]/.test(readFileSync(svg.path, "utf8")), "Drawing: the SVG downloads", svg.bytes);
    assert(dxf.bytes > 0 && /SECTION/.test(readFileSync(dxf.path, "utf8")), "Drawing: the DXF downloads", dxf.bytes);
    result.drawingDownloads = { pdf: pdf.bytes, svg: svg.bytes, dxf: dxf.bytes };

    step("Drawing: Delete removes a note and Ctrl+Z brings it back");
    await page.keyboard.press("Escape");
    await dt.drawingZoomTo(page, "Fit sheet");
    paper = await dt.sheetBox(page);
    const NOTE = "E2E NOTE 42";
    await dt.drawingAddNote(page, { x: paper.x + paper.width * 0.16, y: paper.y + paper.height * 0.86 }, NOTE);
    await waitUntil(async () => (await dt.drawingTextMatches(page, NOTE)) === 1, { message: "the note on the sheet" });
    await page.keyboard.press("Delete");
    const gone = await waitUntil(async () => (await dt.drawingTextMatches(page, NOTE)) === 0, { message: "the note to go" }).then(() => true, () => false);
    await page.keyboard.press("Control+z");
    const back = await waitUntil(async () => (await dt.drawingTextMatches(page, NOTE)) === 1, { message: "the note to come back" }).then(() => true, () => false);
    result.noteUndo = { gone, back };
    assert(gone && back, "Drawing: Delete removes the selected note and Ctrl+Z restores it", result.noteUndo);
    await shot(page, "drawing-4-note");

    step("Drawing: the Undo toast brings a deleted note back");
    await dt.selectDrawingText(page, NOTE);
    const picked = await waitUntil(async () => (await dt.propsTitle(page).catch(() => "")) === "Note", { message: "the note selected" }).then(() => true, () => false);
    await page.keyboard.press("Delete");
    const gone2 = await waitUntil(async () => (await dt.drawingTextMatches(page, NOTE)) === 0, { message: "the note to go" }).then(() => true, () => false);
    await dt.toastUndo(page, "Deleted note");
    const back2 = await waitUntil(async () => (await dt.drawingTextMatches(page, NOTE)) === 1, { message: "the note to come back" }).then(() => true, () => false);
    result.noteToastUndo = { picked, gone: gone2, back: back2 };
    assert(picked && gone2 && back2, "Drawing: the Undo toast restores a deleted note", result.noteToastUndo);

    step("Drawing: a note has a context menu (UX-B)");
    const noteText = page.locator(".drawing-tab .sheet-svg svg text").filter({ hasText: NOTE }).first();
    const nb = await noteText.boundingBox();
    const nMenu = await dt.contextMenu(page, { x: nb.x + Math.min(8, nb.width / 4), y: nb.y + nb.height / 2 });
    await dt.closeMenu(page);
    result.noteMenu = nMenu.items;
    assert(nMenu.inside && nMenu.items.includes("Copy text") && nMenu.items.includes("Delete"), "Drawing: right-clicking a note offers Copy text and Delete", nMenu.items);

    // ---------------------------------------------------------------- Drawing M3: tools (plan §4.9 task 11)
    result.m3 = {};
    step("Drawing M3: the Dimension tool pre-highlights what it would pick and names it");
    await page.keyboard.press("Escape");
    await dt.drawingZoomTo(page, "Fit sheet");
    await dt.selectDrawingView(page, "Front view");
    const fv = await dt.selBox(page);
    await page.keyboard.press("Escape");
    await dt.drawingTool(page, "Dimension");
    // The frame is padded 1 mm round the view: its edges and corners lie 1 mm inside.
    const topMid = { x: fv.x + fv.width / 2, y: fv.y + fv.mm };
    await page.mouse.move(topMid.x, topMid.y);
    await page.waitForTimeout(250);
    const hov = { overlay: await dt.drawingOverlay(page), named: await dt.drawingStatusCenter(page), armed: await dt.drawingArmedTool(page) };
    result.m3.hover = hov;
    assert(hov.overlay.hover >= 1 && /^Edge [\d.]+ mm · Front view$/.test(hov.named), "Drawing M3: hovering an edge pre-highlights it and the status bar names it", hov);
    await shot(page, "drawing-m3-1-hover");

    step("Drawing M3: a live preview follows the cursor's orientation; the dimension placed is selected and the tool stays armed");
    const corner0 = { x: fv.x + fv.mm, y: fv.y + fv.height - fv.mm };
    const corner1 = { x: fv.x + fv.width - fv.mm, y: fv.y + fv.mm };
    await page.mouse.click(corner0.x, corner0.y);
    await page.mouse.click(corner1.x, corner1.y);
    await page.mouse.move(fv.x + fv.width / 2, fv.y - 12 * fv.mm, { steps: 4 });
    await page.waitForTimeout(250);
    const above = await dt.drawingOverlay(page);
    await page.mouse.move(fv.x + fv.width + 12 * fv.mm, fv.y + fv.height / 2, { steps: 4 });
    await page.waitForTimeout(250);
    const beside = await dt.drawingOverlay(page);
    await shot(page, "drawing-m3-2-preview");
    await page.mouse.move(fv.x + fv.width / 2, fv.y - 12 * fv.mm, { steps: 4 });
    await page.mouse.click(fv.x + fv.width / 2, fv.y - 12 * fv.mm);
    await page.waitForTimeout(400);
    const placed = { title: await dt.propsTitle(page).catch(() => ""), armed: await dt.drawingArmedTool(page) };
    result.m3.preview = { above: above.preview, beside: beside.preview, picks: above.picks, placed };
    assert(above.picks === 2 && above.previewLines > 0 && above.preview.some((t) => /\d/.test(t.text) && !t.turned), "Drawing M3: above the span the preview measures horizontally, with both picks highlighted", result.m3.preview);
    assert(beside.preview.some((t) => /\d/.test(t.text) && t.turned), "Drawing M3: beside it the preview turns vertical", result.m3.preview);
    assert(placed.title === "Dimension" && placed.armed === "Dimension", "Drawing M3: the new dimension is selected and Dimension stays armed", placed);

    step("Drawing M3: right-click while a tool is armed offers Done");
    const toolMenuItems = await dt.contextMenu(page, { x: fv.x + fv.width / 2, y: fv.y + fv.height / 2 });
    await page.getByRole("menuitem", { name: "Done", exact: true }).click();
    const doneArmed = await dt.drawingArmedTool(page);
    result.m3.done = { items: toolMenuItems.items, after: doneArmed };
    assert(toolMenuItems.items.includes("Done") && doneArmed === null, "Drawing M3: right-click → Done puts the tool down", result.m3.done);

    step("Drawing M3: a cutting line starts and ends outside the view, snaps level, and makes a section");
    const viewsBeforeSection = (await dt.drawingViewList(page)).length;
    await dt.drawingTool(page, "Section");
    const cy = fv.y + fv.height / 2;
    await page.mouse.click(fv.x - 10 * fv.mm, cy);
    await page.mouse.move(fv.x + fv.width + 10 * fv.mm, cy - 2, { steps: 5 });
    await page.waitForTimeout(250);
    const cut = await dt.drawingOverlay(page);
    await page.mouse.click(fv.x + fv.width + 10 * fv.mm, cy - 2);
    const paperNow = await dt.sheetBox(page);
    await page.mouse.move(paperNow.x + paperNow.width * 0.45, paperNow.y + paperNow.height * 0.5, { steps: 3 });
    await page.waitForTimeout(200);
    const landing = await dt.drawingOverlay(page);
    await shot(page, "drawing-m3-3-section");
    await page.mouse.click(paperNow.x + paperNow.width * 0.45, paperNow.y + paperNow.height * 0.5);
    await waitUntil(async () => (await dt.drawingViewList(page)).some((r) => r.startsWith("Section A-A")), { timeout: 15000, message: "the section view" }).catch(() => {});
    const afterSection = await dt.drawingViewList(page);
    const sectionArmed = await dt.drawingArmedTool(page);
    result.m3.section = { line: cut.line, ghost: landing.ghost, views: afterSection, armed: sectionArmed };
    assert(cut.line?.snapped && landing.ghost === 1, "Drawing M3: the cutting line snaps level and the view's landing place is shown", result.m3.section);
    assert(afterSection.length === viewsBeforeSection + 1 && afterSection.some((r) => r.startsWith("Section A-A")) && sectionArmed === "Section", "Drawing M3: Section A-A is made from a line drawn outside the view; Section stays armed", result.m3.section);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
    await waitUntil(async () => (await dt.drawingViewList(page)).length === viewsBeforeSection, { timeout: 5000, message: "the section undone" }).catch(() => {});

    step("Drawing M3: a view dragged out of the frame is flagged in its row, properties and status; Undo puts it back");
    await page.keyboard.press("Escape");
    await page.mouse.move(fv.x + fv.width / 2, fv.y + fv.height / 2);
    await page.mouse.down();
    await page.mouse.move(paperNow.x + paperNow.width + 40, fv.y + fv.height / 2, { steps: 10 });
    await page.mouse.up();
    await page.waitForTimeout(500);
    const outRows = await dt.drawingViewList(page);
    const outStatus = await dt.drawingStatusCenter(page);
    const outProps = await page.locator(".props-panel .dt-props-warning").innerText().catch(() => "");
    const outOverlay = await dt.drawingOverlay(page);
    await shot(page, "drawing-m3-4-out-of-frame");
    await page.keyboard.press("Control+z");
    await page.waitForTimeout(500);
    const backRows = await dt.drawingViewList(page);
    result.m3.frame = { outRows, outStatus, outProps, problems: outOverlay.problems, backRows };
    assert(outRows.some((r) => /^Front view\n.*leaves the frame/.test(r)) && /^Front view leaves the frame/.test(outStatus) && /leaves the frame/.test(outProps) && outOverlay.problems >= 1, "Drawing M3: the view out of the frame is outlined and said in its row, its properties and the status bar", result.m3.frame);
    assert(backRows.length === outRows.length && !backRows.some((r) => /leaves the frame/.test(r)), "Drawing M3: Ctrl+Z puts it back, keeping every view", result.m3.frame);

    step("Drawing M3: Esc on a new note leaves nothing behind");
    await page.keyboard.press("Escape");
    await dt.drawingTool(page, "Note");
    await page.mouse.click(paperNow.x + paperNow.width * 0.2, paperNow.y + paperNow.height * 0.7);
    const editor = page.locator(".drawing-tab .dt-note-editor");
    const editorShown = await editor.waitFor({ timeout: 3000 }).then(() => true, () => false);
    await page.waitForTimeout(100);
    const focused = await editor.evaluate((e) => e === document.activeElement).catch(() => false);
    await page.keyboard.type("TEMP NOTE 7");
    await page.keyboard.press("Escape");
    const leftover = await dt.drawingTextMatches(page, "TEMP NOTE 7");
    const noteArmed = await dt.drawingArmedTool(page);
    result.m3.noteCancel = { editorShown, focused, leftover, noteArmed };
    assert(editorShown && focused && leftover === 0 && noteArmed === "Note", "Drawing M3: a note is typed in place, and Esc cancels it without a trace", result.m3.noteCancel);
    // With Note still armed, a click elsewhere places the note being typed and starts the next one.
    await page.mouse.click(paperNow.x + paperNow.width * 0.2, paperNow.y + paperNow.height * 0.62);
    await editor.waitFor();
    await page.waitForTimeout(100);
    await page.keyboard.type("KEPT NOTE 8");
    await page.mouse.click(paperNow.x + paperNow.width * 0.2, paperNow.y + paperNow.height * 0.7);
    await page.waitForTimeout(150);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    const kept = await dt.drawingTextMatches(page, "KEPT NOTE 8");
    result.m3.noteKept = kept;
    assert(kept === 1, "Drawing M3: a click elsewhere places the note being typed", kept);
    await dt.selectDrawingText(page, "KEPT NOTE 8");
    await page.keyboard.press("Delete");

    step("Drawing M3: one GD&T frame has a single heading and no second box (DT-23)");
    await dt.selectDrawingView(page, "Front view");
    const fv2 = await dt.selBox(page);
    await dt.placeGdt(page, fv2);
    const gdt = { title: await dt.propsTitle(page), headings: await page.locator(".props-panel h3, .props-panel legend:visible").count(), single: await page.locator(".props-panel .gdt-frame.is-single").count() };
    result.m3.gdt = gdt;
    assert(gdt.title === "Feature control frame" && gdt.headings === 1 && gdt.single === 1, "Drawing M3: the GD&T panel has one heading", gdt);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Delete");
  } // drawing

  // ---------------------------------------------------------------- Assembly
  if (want("assembly") || want("bom")) {
    step("assembly with two instances");
    await shell.addTab(page, "Assembly");
    const autoInsert = await page.locator(".dt-insert").first().waitFor({ timeout: 5000 }).then(() => true, () => false);
    assert(autoInsert, "Assembly: a new, empty assembly opens Insert by itself (plan 4.9 task 8)", autoInsert);
    await dt.assemblyInsert(page, "Part 1");
    const two = await dt.assemblyInsert(page, "Part 1");
    assert(two === 2, "Assembly: two instances inserted", two);
    // The mesh exports wait for the parts' meshes; the robot exports (URDF, MJCF) also need a joint, which this assembly does not have yet.
    await waitUntil(async () => (await dt.registeredExports(page)).filter((c) => c.id !== "export.urdf" && c.id !== "export.mjcf").every((c) => c.enabled), { timeout: 20000, message: "the parts' meshes" });
    await shot(page, "assembly-1");

  } // assembly setup

  if (want("assembly")) {
    step("Acceptance 6: a second inserted copy never overlaps the first");
    const boxes = await dt.instanceBoxes(page);
    result.insertBoxes = boxes;
    assert(boxes["Part 1"] && boxes["Part 1 (2)"] && dt.boxesDisjoint(boxes["Part 1"], boxes["Part 1 (2)"]), "Acceptance 6: the two copies' bounding boxes are disjoint", boxes);

    step("Assembly: Insert shows a picture of each part");
    const thumbs = await dt.insertThumbnails(page);
    result.insertThumbnails = thumbs;
    assert(thumbs.pictures >= 1 && thumbs.natural[0] >= 32, "Assembly: Insert shows a picture of the part", thumbs);
    await shot(page, "assembly-insert-thumbnails");
    await page.locator(".dt-insert").getByRole("button", { name: "Close", exact: true }).click();

    step("Assembly: Export offers STL, 3MF, URDF, MJCF and STEP");
    const fa = await dt.exportFormats(page);
    result.assemblyFormats = fa;
    // R6-B: the robot also goes out as MJCF, and the assembly as STEP with its product structure (server only; listed, disabled with the reason, in local mode).
    assert(same(fa.formats, ["STL", "3MF", "URDF (robot)", "MJCF (MuJoCo robot)", "STEP (assembly)"]), "Assembly: Export lists STL, 3MF, URDF, MJCF and STEP (R6-B)", fa);
    const astl = await dt.assemblyExport(page, "STL", "assembly.stl");
    assert(astl.bytes > 84 && (astl.bytes - 84) % 50 === 0, "Assembly: the STL is a non-empty binary STL", astl.bytes);
    const a3mf = await dt.assemblyExport(page, "3MF", "assembly.3mf");
    result.assembly3mf = check3mf(a3mf, "Assembly", 2);

    step("Assembly: Delete removes the selected instance");
    await dt.selectInstance(page, "Part 1 (2)");
    await page.keyboard.press("Delete");
    const one = await waitUntil(async () => (await dt.assemblyInstances(page)) === 1, { message: "one instance left" }).then(() => 1, async () => dt.assemblyInstances(page));
    assert(one === 1, "Assembly: Delete removes the selected instance", one);
    await dt.toastUndo(page, "Deleted Part 1 (2)");
    const restored = await waitUntil(async () => (await dt.assemblyInstances(page)) === 2, { message: "the instance back" }).then(() => 2, async () => dt.assemblyInstances(page));
    assert(restored === 2, "Assembly: the Undo toast puts the instance back", restored);

    step("Assembly: Esc leaves mate mode");
    await page.getByRole("toolbar", { name: "Assembly tools" }).getByRole("button", { name: "Add mate", exact: true }).click();
    const entered = await dt.inMateMode(page);
    // The view controls step aside from the mate dialog (Viewport insets), so the cube and the triads never sit under it.
    await page.waitForTimeout(300);
    const dc = await dt.mateDialogAndCube(page);
    const overlaps = (a, b) => !!a && !!b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
    result.mateInsets = { ...dc, overlap: overlaps(dc.dialog, dc.cube) };
    assert(dc.dialog && dc.cube && !result.mateInsets.overlap, "Assembly: the mate dialog never covers the view cube (insets)", result.mateInsets);
    // Away from the button, so its tooltip is not what Esc closes.
    const canvas = await dt.assemblyCanvasBox(page);
    await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
    // Tooltips and layers still animating out take the first Esc (S0 Radix layers), as they would a user's.
    await waitUntil(async () => (await page.locator("[role=tooltip], [role=menu], .ui-popover").count()) === 0, { timeout: 3000, message: "overlays to close" }).catch(() => {});
    await page.waitForTimeout(200);
    const before = await page.evaluate(() => ({ tooltips: document.querySelectorAll("[role=tooltip]").length, focus: document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName }));
    await page.keyboard.press("Escape");
    const left = await waitUntil(async () => !(await dt.inMateMode(page)), { timeout: 2000, message: "mate mode to end" }).then(() => true, () => false);
    result.mateMode = { entered, left, before };
    assert(entered && left, "Assembly: Esc leaves mate mode", result.mateMode);

    // ---------------------------------------------------------------- Assembly: adding a mate (UX-F), both themes
    result.mates = {};
    for (const theme of ["dark", "light"]) await mateFlow(theme);
    await shell.chooseTheme(page, "dark");
    await freeMateFlow();
    await motionFlow();
    if (mode === "server") await followFlow();
  } // assembly

  // ---------------------------------------------------------------- BOM
  if (want("bom")) {
    step("BOM: Export offers CSV with every column, Purchased included, and JSON with the sub-assembly structure");
    await shell.addTab(page, "Bill of materials");
    await page.locator(".bom-table tbody tr").first().waitFor({ timeout: 20000 });
    const fb = await dt.exportFormats(page);
    result.bomFormats = fb;
    assert(same(fb.formats, ["CSV", "JSON"]), "BOM: Export lists CSV and JSON", fb);
    const csv = await dt.bomExport(page, "CSV", "bom.csv");
    const header = readFileSync(csv.path, "utf8").split(/\r?\n/)[0].split(",");
    const shown = (await page.locator(".bom-table thead th").allInnerTexts()).map((t) => t.trim());
    result.bomCsv = { bytes: csv.bytes, header, shown };
    // The CSV's plain numbers carry their unit in the header ("Mass (kg)"); the table's cells carry it themselves.
    const unitless = header.map((h) => h.replace(/ \((kg|g)\)$/, ""));
    assert(csv.bytes > 0 && same(unitless, shown) && header.includes("Purchased"), "BOM: the CSV has every visible column, Purchased included", result.bomCsv);
    await shot(page, "bom");

    step("BOM: a grid of text cells, not a form (Round 1 design finding)");
    const nativeControls = await page.locator(".bom-table select, .bom-table input:not([type=checkbox])").count();
    const kitSelects = await page.locator(".bom-table [role=combobox]").count();
    result.bomGrid = { nativeControls, kitSelects };
    assert(nativeControls === 0 && kitSelects >= 1, "BOM: cells are text with the kit's Select for material; no native selects or inputs", result.bomGrid);

    step("BOM: mass = volume × density (plan 4.9 acceptance 8)");
    await page.getByRole("combobox", { name: /^Material of / }).first().click();
    await page.getByRole("option", { name: "Aluminium 6061", exact: true }).click();
    const computed = page.locator(".bom-table tbody tr").first().locator(".dt-bom-computed");
    await computed.waitFor({ timeout: 20000 }).catch(() => {});
    const massCell = await computed.evaluate((e) => ({ text: e.textContent ?? "", title: e.getAttribute("title") ?? "" })).catch(() => ({ text: "", title: "" }));
    const cm3 = Number((massCell.title.match(/([\d.]+) cm³/) ?? [])[1]);
    const grams = Number((massCell.text.match(/([\d.]+) g/) ?? [])[1]);
    result.bomMass = { ...massCell, cm3, grams, expected: +(cm3 * 2.7).toFixed(1) };
    assert(cm3 > 0 && Math.abs(grams - cm3 * 2.7) <= 0.15, "BOM: Aluminium 6061 gives mass = volume × 2.7 g/cm³", result.bomMass);

    step("BOM: rows and column headers have context menus (UX-B)");
    const cellForMenu = page.locator(".bom-table tbody tr").first().locator("td").nth(2);
    await cellForMenu.click();
    const rowMenu = await dt.contextMenu(page, cellForMenu);
    const rowFocus = await dt.closeMenu(page);
    const headMenu = await dt.contextMenu(page, page.locator(".bom-table thead th").nth(1));
    await dt.closeMenu(page);
    result.bomMenus = { row: rowMenu.items, head: headMenu.items, rowFocus };
    assert(rowMenu.inside && rowMenu.items.includes("Copy row") && rowMenu.items.includes("How this tool works"), "BOM: a row's context menu opens inside the window", result.bomMenus);
    assert(headMenu.inside && headMenu.items.includes("Sort ascending") && headMenu.items.some((t) => /^Hide /.test(t)), "BOM: a column header's context menu sorts and hides columns", result.bomMenus);
    await shot(page, "bom-material");

    step("BOM: an ARIA grid with one cell in the tab order");
    const grid = await page.locator(".bom-table").evaluate((t) => ({
      role: t.getAttribute("role"),
      tabStops: t.querySelectorAll('[tabindex="0"]').length,
      cells: t.querySelectorAll('tbody [role="gridcell"][aria-colindex]').length,
      rows: t.querySelectorAll("tr[aria-rowindex]").length,
    }));
    result.bomAria = grid;
    assert(grid.role === "grid" && grid.tabStops === 1 && grid.cells > 0 && grid.rows >= 3, "BOM: role=grid, gridcells with aria-colindex, rows with aria-rowindex, one tab stop", grid);

    step("BOM: arrows move, Enter edits and keeps, Esc puts the value back");
    await dt.bomCell(page, 1, "name").click();
    const k = { start: await dt.bomActive(page) };
    await page.keyboard.press("ArrowLeft");
    k.left = await dt.bomActive(page);
    await page.keyboard.press("Enter");
    k.enter = await dt.bomActive(page);
    await page.keyboard.type("PN-100");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    k.kept = { text: await dt.bomCellText(page, 1, "part_number"), focus: await dt.bomActive(page) };
    await page.keyboard.press("ArrowUp");
    k.up = await dt.bomActive(page);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("End");
    k.end = await dt.bomActive(page);
    await page.keyboard.press("Home");
    k.home = await dt.bomActive(page);
    result.bomKeys = k;
    assert(k.start.col === "name" && k.left.col === "part_number" && k.enter.editing, "BOM: ArrowLeft moves to the next cell and Enter opens its field", k);
    assert(k.kept.text === "PN-100" && !k.kept.focus.editing && k.kept.focus.col === "part_number", "BOM: Enter keeps the value and focus returns to the grid", k.kept);
    assert(k.up.cell?.startsWith("0:") && k.end.col === "purchased" && k.home.col === "item", "BOM: ArrowUp reaches the header row; End and Home go to the row's ends", k);

    step("BOM: typing starts an edit, Tab keeps it and moves on");
    await dt.bomCell(page, 1, "description").click();
    await page.keyboard.type("Base plate");
    const typing = await dt.bomActive(page);
    await page.keyboard.press("Tab");
    await page.waitForTimeout(250);
    const afterTab = await dt.bomActive(page);
    const desc = await dt.bomCellText(page, 1, "description");
    await page.keyboard.press("Shift+Tab");
    const back = await dt.bomActive(page);
    result.bomTyping = { typing, afterTab, desc, back };
    assert(typing.editing && desc === "Base plate" && afterTab.col === "qty" && !afterTab.editing && back.col === "description", "BOM: typing edits the cell, Tab keeps it and moves right, Shift+Tab moves back", result.bomTyping);

    step("BOM: Esc cancels an edit");
    await dt.bomCell(page, 1, "vendor").click();
    await page.keyboard.press("F2");
    await page.keyboard.type("ACME");
    await page.keyboard.press("Escape");
    await page.waitForTimeout(200);
    const esc = { text: await dt.bomCellText(page, 1, "vendor"), focus: await dt.bomActive(page) };
    result.bomEsc = esc;
    assert(esc.text === "" && esc.focus.col === "vendor" && !esc.focus.editing, "BOM: Esc leaves the vendor empty and keeps focus on its cell", esc);

    step("BOM: costs are money, right-aligned; a bad number keeps the field open and says why");
    await dt.bomCell(page, 1, "cost").click();
    await page.keyboard.type("abc");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(200);
    const bad = {
      open: (await dt.bomActive(page)).editing,
      invalid: await page.locator('.bom-table td.is-editing input[aria-invalid="true"]').count(),
      status: await page.getByRole("status").filter({ hasText: "is not an amount" }).count(),
    };
    await page.keyboard.press("Escape");
    await page.keyboard.type("12.5");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    const money = {
      cost: await dt.bomCellText(page, 1, "cost"),
      ext: await dt.bomCellText(page, 1, "ext_cost"),
      align: await dt.bomCell(page, 1, "cost").evaluate((e) => getComputedStyle(e).textAlign),
      qtyAlign: await dt.bomCell(page, 1, "qty").evaluate((e) => getComputedStyle(e).textAlign),
      tabular: await dt.bomCell(page, 1, "cost").evaluate((e) => getComputedStyle(e).fontVariantNumeric),
    };
    result.bomMoney = { bad, ...money };
    assert(bad.open && bad.invalid === 1 && bad.status > 0, "BOM: 'abc' in Unit cost keeps the field open, marked invalid, with the reason in the status bar", bad);
    assert(money.cost === "$12.50" && money.ext === "$25.00" && money.align === "right" && money.qtyAlign === "right" && /tabular-nums/.test(money.tabular), "BOM: 12.5 reads $12.50, extended $25.00 for two; numbers right-aligned in tabular figures", money);

    step("BOM: an entered mass overrides the computed one, and Delete computes it again");
    const massBefore = await dt.bomCellText(page, 1, "mass");
    await dt.bomCell(page, 1, "mass").click();
    await page.keyboard.type("60 g");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    const entered = { text: await dt.bomCellText(page, 1, "mass"), marked: await dt.bomCell(page, 1, "mass").locator(".dt-bom-entered").count(), words: await dt.bomCell(page, 1, "mass").innerText() };
    await dt.bomCell(page, 1, "mass").click();
    await page.keyboard.press("Delete");
    await page.waitForTimeout(250);
    const cleared = { text: await dt.bomCellText(page, 1, "mass"), computed: await dt.bomCell(page, 1, "mass").locator(".dt-bom-computed").count() };
    result.bomOverride = { before: massBefore, entered, cleared };
    assert(entered.text === "60.0 g" && entered.marked === 1, "BOM: typing 60 g enters a mass, marked as entered (glyph and words)", result.bomOverride);
    assert(cleared.text === massBefore && cleared.computed === 1, "BOM: Delete clears the entered mass back to volume × density", result.bomOverride);

    step("BOM: headers sort by click and by keyboard (aria-sort)");
    const sortStates = [];
    for (let i = 0; i < 3; i++) {
      await dt.bomHeader(page, "name").click();
      sortStates.push(await dt.bomHeader(page, "name").getAttribute("aria-sort"));
    }
    await dt.bomCell(page, 1, "qty").click();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    const byKey = await dt.bomHeader(page, "qty").getAttribute("aria-sort");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    const cleared2 = await dt.bomHeader(page, "qty").getAttribute("aria-sort");
    result.bomSort = { clicks: sortStates, byKey, cleared: cleared2 };
    assert(same(sortStates, ["ascending", "descending", null]) && byKey === "ascending" && cleared2 === null, "BOM: a header click cycles ascending, descending, item order; Enter on a header does too", result.bomSort);

    step("BOM: the column chooser hides a column, and the CSV follows");
    await dt.bomColumnsMenu(page, "Vendor");
    await page.waitForTimeout(250);
    const hiddenHeads = (await page.locator(".bom-table thead th").allInnerTexts()).map((t) => t.trim());
    const csv2 = await dt.bomExport(page, "CSV", "bom-no-vendor.csv");
    const header2 = readFileSync(csv2.path, "utf8").split(/\r?\n/)[0].split(",");
    await dt.bomColumnsMenu(page, "Show all columns");
    await page.waitForTimeout(250);
    const allHeads = (await page.locator(".bom-table thead th").allInnerTexts()).map((t) => t.trim());
    result.bomColumns = { hidden: hiddenHeads, csv: header2, restored: allHeads };
    assert(!hiddenHeads.includes("Vendor") && !header2.includes("Vendor") && allHeads.includes("Vendor"), "BOM: hiding Vendor drops it from the table and the CSV; Show all columns brings it back", result.bomColumns);

    step("BOM: a part renamed in its Component shows its new name (S2 seam)");
    await shell.openElementTab(page, "Component 1");
    await ps.renamePart(page, "Part 1", "Bracket").catch((e) => (result.bomRenameError = String(e.message ?? e)));
    await shell.openElementTab(page, "BOM 1");
    await page.locator(".bom-table tbody tr").first().waitFor();
    const renamed = await waitUntil(async () => (await dt.bomCellText(page, 1, "name")) === "Bracket", { timeout: 10000, message: "the new name in the BOM" }).then(() => true, () => false);
    result.bomRename = { renamed, name: await dt.bomCellText(page, 1, "name") };
    assert(renamed, "BOM: the Component's rename reaches the BOM's Name", result.bomRename);
    await shot(page, "bom-grid");

    step("BOM: a part named like a DIN/ISO screw is a Hardware line, named by its standard, purchased (R5-D F30)");
    const SCREW = "Pan Head Screw DIN EN ISO 7045 - M3 x 6 - H Steel 4.6 Plain";
    await dt.bomCell(page, 1, "name").click();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+a");
    await page.keyboard.type(SCREW);
    await page.keyboard.press("Enter");
    const hwShown = await waitUntil(async () => (await dt.bomCellText(page, 1, "type")) === "Hardware", { timeout: 10000, message: "the Hardware type" }).then(() => true, () => false);
    const hw = { shown: hwShown, ...(await dt.bomHardwareRow(page, 1)) };
    const csvHw = await dt.bomExport(page, "CSV", "bom-hardware.csv");
    const csvRows = readFileSync(csvHw.path, "utf8").split(/\r?\n/);
    hw.csvHeader = csvRows[0];
    hw.csvRow = csvRows[1];
    result.bomHardware = hw;
    await shot(page, "bom-hardware");
    assert(hw.name === "M3 × 6 pan head screw" && hw.type === "Hardware" && hw.glyph === 1 && hw.title === `Hardware. In the file: ${SCREW}`, "F30: the screw reads 'M3 × 6 pan head screw', typed Hardware with the bolt glyph; the file's name is its tooltip", hw);
    assert(hw.purchased === "true" && hw.qty === "2", "F30: hardware is purchased by default, one line with both instances", hw);
    assert(hw.csvHeader.split(",").includes("Type") && /,Hardware,/.test(hw.csvRow) && hw.csvRow.includes("M3 × 6 pan head screw"), "F30: the CSV has the Type column and the hardware line", hw);

    step("BOM: Show › Hardware only and Parts without hardware (F30)");
    await dt.bomShow(page, "Hardware only");
    const onlyHw = await page.locator(".bom-table tbody tr").count();
    await dt.bomShow(page, "Parts without hardware");
    const noHwTitle = (await page.locator(".bom-page .ui-empty").first().innerText().catch(() => "")).split("\n")[0].trim();
    await dt.bomShow(page, "All parts");
    result.bomHardwareFilter = { onlyHw, noHwTitle };
    assert(onlyHw === 1 && /^No parts other than hardware/.test(noHwTitle), "F30: Hardware only lists the screw; Parts without hardware shows the empty state", result.bomHardwareFilter);

    step("BOM: the row menu marks a part as a made part, in one undo step; Space on Type marks it back (F30)");
    const menuItems = await dt.bomRowMenu(page, 1, "Mark as made part");
    const made = await waitUntil(async () => (await dt.bomCellText(page, 1, "type")) === "Part", { timeout: 5000, message: "Type Part" }).then(() => true, () => false);
    const asMade = await dt.bomHardwareRow(page, 1);
    await page.keyboard.press("Control+z");
    const undone = await waitUntil(async () => (await dt.bomCellText(page, 1, "type")) === "Hardware", { timeout: 5000, message: "Hardware again" }).then(() => true, () => false);
    await dt.bomCell(page, 1, "type").click();
    await page.keyboard.press("Space");
    const spaced = await waitUntil(async () => (await dt.bomCellText(page, 1, "type")) === "Part", { timeout: 5000, message: "Space to Part" }).then(() => true, () => false);
    // Back to as it was for the steps after: named Bracket (a made part's name is its Component's), then typed from its name.
    await dt.bomCell(page, 1, "name").click();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Control+a");
    await page.keyboard.type("Bracket");
    await page.keyboard.press("Enter");
    await dt.bomCell(page, 1, "type").click();
    await page.keyboard.press("Delete");
    const restoredName = await waitUntil(async () => (await dt.bomCellText(page, 1, "name")) === "Bracket" && (await dt.bomCellText(page, 1, "type")) === "Part", { timeout: 5000, message: "Bracket, a Part" }).then(() => true, () => false);
    result.bomHardwareMark = { menuItems, made, asMade, undone, spaced, restoredName };
    assert(menuItems.includes("Mark as made part") && made && asMade.name === SCREW && asMade.glyph === 0 && asMade.purchased === "false", "F30: Mark as made part types it Part, with its file name, not purchased", result.bomHardwareMark);
    assert(undone && spaced && restoredName, "F30: Ctrl+Z undoes it in one step; Space on the Type cell switches it; Delete types it from its name again", result.bomHardwareMark);

    step("BOM: an assembly with no parts shows a centred empty state with an action");
    await shell.addTab(page, "Assembly");
    await page.waitForTimeout(500);
    await shell.openElementTab(page, "BOM 1");
    await page.locator(".bom-page").getByRole("combobox", { name: "Assembly" }).click();
    await page.getByRole("option", { name: "Assembly 2", exact: true }).click();
    const empty = page.locator(".bom-page .ui-empty").first();
    await empty.waitFor({ timeout: 10000 });
    const eb = await empty.boundingBox();
    const body = await page.locator(".dt-bom-body").boundingBox();
    const action = empty.getByRole("button", { name: /Insert parts into Assembly 2/ });
    const emptyState = {
      title: (await empty.locator("h2, h3, .ui-empty-title").first().innerText().catch(() => "")).trim(),
      action: await action.count(),
      dx: Math.abs(eb.x + eb.width / 2 - (body.x + body.width / 2)),
      dy: Math.abs(eb.y + eb.height / 2 - (body.y + body.height / 2)),
      vh: await page.evaluate(() => [...document.querySelectorAll(".bom-page *")].some((e) => /100vh/.test(e.getAttribute("style") ?? ""))),
    };
    await shot(page, "bom-empty");
    await action.first().click();
    emptyState.opened = await waitUntil(async () => /Assembly 2/.test(await shell.activeElementTab(page)), { timeout: 5000, message: "Assembly 2 open" }).then(() => true, () => false);
    result.bomEmpty = emptyState;
    assert(/Assembly 2 has no parts yet/.test(emptyState.title) && emptyState.action === 1 && emptyState.dx <= 2 && emptyState.dy <= 2 && !emptyState.vh, "BOM: the empty state is centred and offers Insert parts", emptyState);
    assert(emptyState.opened, "BOM: its action opens the assembly", emptyState);

    if (want("drawing")) {
      step("Drawing ← BOM: a balloon takes its part's item number; the title block shows the BOM's material (tasks 11, 12)");
      await shell.openElementTab(page, "Drawing 1");
      await page.locator(".drawing-tab .sheet-svg svg").first().waitFor({ timeout: 30000 });
      // The last sheet: its views sit inside the frame (the first one went to A4 with A3 views).
      await page.locator(".drawing-tab .dt-sheets .list-row").last().click();
      await waitUntil(async () => !/Computing/.test(await dt.drawingStatus(page).catch(() => "Computing")), { timeout: 30000, message: "hidden-line views" });
      await dt.selectDrawingView(page, "Front view");
      const bv = await dt.selBox(page);
      await page.keyboard.press("Escape");
      await dt.drawingTool(page, "Balloon");
      const edge = { x: bv.x + bv.width * 0.7, y: bv.y + bv.height - bv.mm };
      await page.mouse.move(edge.x, edge.y);
      await page.waitForTimeout(250);
      const said = await dt.drawingStatusCenter(page);
      await page.mouse.click(edge.x, edge.y);
      await page.mouse.click(edge.x + 20 * bv.mm, edge.y + 18 * bv.mm);
      await page.waitForTimeout(400);
      const item = await page.locator(".props-panel").getByRole("textbox", { name: "Item" }).inputValue().catch(() => "");
      const bomItem = (await page.locator(".props-panel").innerText()).match(/is item (\d+) in the BOM/)?.[1] ?? null;
      const texts = await page.locator(".drawing-tab .sheet-svg svg text").allTextContents();
      await shot(page, "drawing-bom-balloon");
      await page.keyboard.press("Escape");
      result.drawingBom = { said, item, bomItem, material: texts.filter((t) => /Aluminium/.test(t)) };
      // The BOM steps renamed Part 1 ("Bracket"): the balloon names the part as it is called now.
      assert(/^Balloon 1 · \S.* \(from the BOM\)$/.test(said) && item === "1" && bomItem === "1", "Drawing: a balloon on the part is numbered 1, its BOM item, and says so", result.drawingBom);
      assert(texts.some((t) => t.trim() === "Aluminium 6061"), "Drawing: the title block's MATERIAL reads the material set in the BOM", result.drawingBom);
    }
  } // bom
}

const passive = consoleText.filter((t) => /passive event listener|treated as passive/i.test(t));
assert(!passive.length, "no passive-listener warnings", passive);

await finish(browser, result);
