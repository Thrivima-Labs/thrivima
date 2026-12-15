// @e2e-modes: local server
// E2E for R5-C1 (the robot-arm test designer's sketch and Hole findings):
//   F2  a new sketch finished empty is not kept;
//   F3  the drawing readout takes #variables and expressions, and letters
//       typed after the first click go to it, not to tool shortcuts;
//   F8  Horizontal between two points is a symbol, not a "0" dimension, and
//       the Dimension tool then asks where the value goes;
//   F1  unfinished sketch work survives a reload (the header says
//       "Unsaved sketch", the tab asks before it closes) and resumes;
//   F4  new sketches store the projected-origin rule;
// and in server mode, through the UI and the regenerate API:
//   F6  a slot drawn ~48 mm long and dimensioned to 200 mm keeps its caps
//       outward (volume 200·44 + π·22², × 24 mm);
//   F11/F12 Hole on "All points of Sketch …" from the Locations list drills
//       both slot centres, the one on the world origin included;
//   F5  Use (U) on a face links its edges: fixed, and they follow the model
//       when the slot gets longer.
// Usage: node e2e/r5sketch.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const move = async (dx, dy) => {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + dx, c.y + dy, { steps: 4 });
  await page.waitForTimeout(150);
};
const sketches = async () => (await ps.treeFeatures(page)).filter((n) => /^Sketch \d+$/.test(n));
const vol = (r) => (r?.bodies ?? []).reduce((a, b) => a + (b.mass?.volume ?? 0), 0);

/** The document as stored: the server's copy, or the local one in localStorage. */
async function storedDoc(mode, docId) {
  if (mode === "server") return (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  return page.evaluate((id) => JSON.parse(localStorage.getItem(`graphicad.local.${id}`) ?? "null")?.doc ?? null, docId);
}
const studio = (doc) => Object.values(doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
const featuresOf = (doc) => Object.values(studio(doc)?.kind?.features ?? {});

step("new document with a variable body_w = 42.3 mm");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page).catch(() => {});
const varsButton = page.getByRole("button", { name: "Variables", exact: true }).first();
await varsButton.click();
await page.getByLabel("New variable name").fill("body_w");
await page.getByLabel("New variable expression").fill("42.3 mm");
await page.getByLabel("New variable expression").press("Enter");
await page.waitForTimeout(400);
await varsButton.click().catch(() => {});

step("F2: a new sketch finished empty is not kept");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await sk.finish(page);
await page.waitForTimeout(600);
result.afterEmpty = await sketches();
assert(result.afterEmpty.length === 0, "an empty new sketch leaves nothing in the tree", result.afterEmpty);

step("F3: a rectangle typed as #body_w × 20 mm + 3, letters going to the readout");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.tool(page, "rectangle");
await sk.click(page, [0, 0]);
await move(120, -80);
await page.keyboard.type("#body_w");
const hudOpen = await page.locator(".sk-hud input").first().isVisible().catch(() => false);
const typedSoFar = await page.locator(".sk-hud input").first().inputValue().catch(() => "");
assert(hudOpen && typedSoFar === "#body_w", "letters after the first click go to the readout, not to tool shortcuts", { hudOpen, typedSoFar });
await page.keyboard.press("Tab");
await page.keyboard.type("20 mm + 3");
await page.keyboard.press("Enter");
await page.waitForTimeout(500);
result.rectDims = await sk.dimLabels(page);
assert(result.rectDims.some((t) => t.includes("42.30")) && result.rectDims.some((t) => t.includes("23.00")), "the rectangle is 42.30 × 23.00 mm", result.rectDims);
await sk.tool(page, "select");
await page.locator(".sk-dim", { hasText: "42.30" }).first().dblclick();
const dimInput = sk.dimEditor(page).locator("input");
await dimInput.waitFor({ timeout: 5000 });
result.widthText = await dimInput.inputValue();
assert(/body_w/.test(result.widthText), "the width dimension keeps the variable, so it follows it", result.widthText);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
await shot(page, "r5-01-typed-variable");

step("F8: Horizontal between a point and the origin is a symbol; Dimension asks where the value goes");
await sk.tool(page, "point");
await sk.click(page, [-110, -45]);
await sk.tool(page, "select");
const dimsBefore = (await sk.dimLabels(page)).length;
const horizBefore = await sk.glyphCount(page, "Horizontal");
await sk.click(page, [-110, -45]);
await page.keyboard.down("Shift");
await sk.click(page, [0, 0]);
await page.keyboard.up("Shift");
await page.getByRole("button", { name: "Constraints" }).first().click();
await page.getByRole("menuitem", { name: /^Horizontal/ }).first().click();
await page.waitForTimeout(400);
result.horizontal = { glyphs: (await sk.glyphCount(page, "Horizontal")) - horizBefore, dims: (await sk.dimLabels(page)).length - dimsBefore };
assert(result.horizontal.glyphs >= 1 && result.horizontal.dims === 0, "the alignment shows the Horizontal symbol and no 0 dimension", result.horizontal);
result.focusAfterMenu = await page.evaluate(() => {
  const a = document.activeElement;
  return { onSketch: !!a?.closest(".sk-overlay"), what: a ? `${a.tagName}.${a.className}` : null };
});
assert(result.focusAfterMenu.onSketch, "after the Constraints menu, keys go to the sketch again (F9)", result.focusAfterMenu);
await sk.click(page, [60, 160]);
await sk.tool(page, "dimension");
await sk.click(page, [-110, 0]);
await sk.click(page, [0, 0]);
result.boxAtOnce = await sk.dimEditor(page).isVisible().catch(() => false);
assert(!result.boxAtOnce, "two points picked: the value box waits for the placement click", result.boxAtOnce);
await sk.click(page, [-55, -50]);
await dimInput.waitFor({ timeout: 5000 });
await dimInput.fill("30");
await page.keyboard.press("Enter");
await page.waitForTimeout(400);
result.afterDim = { horizontal: (await sk.glyphCount(page, "Horizontal")) - horizBefore, dims: await sk.dimLabels(page) };
assert(result.afterDim.horizontal >= 1 && result.afterDim.dims.some((t) => t.includes("30.00")), "placed above, it is a horizontal distance of 30 mm and the alignment stays", result.afterDim);
await sk.tool(page, "select");

step("F1: unfinished work survives a reload and resumes");
const chip = page.locator(".sh-conn").first();
result.chip = (await chip.innerText().catch(() => "")).trim();
assert(/Unsaved sketch/.test(result.chip), 'the header says "Unsaved sketch", not "Saved"', result.chip);
let prompted = false;
const onDialog = (d) => {
  if (d.type() === "beforeunload") prompted = true;
};
page.on("dialog", onDialog);
await page.waitForTimeout(500);
await page.reload();
page.off("dialog", onDialog);
result.prompted = prompted;
assert(prompted, "leaving the page with an open, changed sketch asks first", prompted);
if (mode === "server") await shell.waitLive(page).catch(() => {});
// The sketch open at the reload opens again by itself, with its work (book survey 2D-12); older drafts are offered.
const resume = page.getByRole("button", { name: "Resume editing" }).first();
await waitUntil(async () => (await sk.isSketching(page)) || (await resume.isVisible().catch(() => false)), { timeout: 20000, message: "the sketch back, or the offer to resume it" });
if (!(await sk.isSketching(page))) await resume.click();
await sk.waitSketch(page);
result.resumedDims = await sk.dimLabels(page);
assert(result.resumedDims.some((t) => t.includes("42.30")) && result.resumedDims.some((t) => t.includes("30.00")), "the resumed sketch has the rectangle and the dimension", result.resumedDims);
await shot(page, "r5-02-resumed");
await sk.finish(page);
await page.waitForTimeout(800);
const doc1 = await storedDoc(mode, docId);
const sketch1 = featuresOf(doc1).find((f) => f.kind === "sketch");
const cons = sketch1?.params.geometry?.v?.constraints ?? [];
result.stored = { origin: sketch1?.params.origin, exprs: cons.filter((c) => c.expr).map((c) => c.expr), align: cons.filter((c) => c.align).length };
assert(result.stored.exprs.includes("body_w"), "Finish stores the width with its variable", result.stored);
assert(result.stored.align === 1, "the point's Horizontal is stored", result.stored);
assert(result.stored.origin?.v === "projected", "a new sketch stores the projected-origin rule (F4)", result.stored.origin);
result.chipAfter = (await chip.innerText().catch(() => "")).trim();
assert(!/Unsaved/.test(result.chipAfter), "after Finish the header no longer says Unsaved", result.chipAfter);

if (mode === "server") {
  step("F6: a slot drawn ~48 mm long, dimensioned to 200 mm, keeps its caps outward");
  await page.goto(`${url}#/`);
  const doc2 = await shell.newDocument(page);
  await shell.waitLive(page).catch(() => {});
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await page.keyboard.press("k");
  await sk.click(page, [0, 0]);
  await move(150, 0);
  const readout = await page.locator(".sk-hud").innerText().catch(() => "");
  const drawnMm = Number(/([\d.]+)\s*mm/.exec(readout)?.[1] ?? NaN);
  const pxPerMm = 150 / drawnMm;
  result.slotDrawn = { readout, drawnMm };
  assert(Number.isFinite(pxPerMm) && pxPerMm > 0, "the readout gives the drawn length", readout);
  await sk.click(page, [150, 0]);
  await page.keyboard.type("44");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  const side = -22 * pxPerMm;
  await sk.dimension(page, [75, side], [75, side - 40], 200);
  await page.waitForTimeout(400);
  await shot(page, "r5-03-slot-200");
  await sk.finish(page);
  await page.waitForTimeout(800);
  const d2 = await storedDoc(mode, doc2);
  const tab2 = studio(d2);
  const slotSketch = featuresOf(d2).find((f) => f.kind === "sketch");
  const before = await api(page, "POST", `/documents/${doc2}/branches/main/regenerate`, { tab_id: tab2.id });
  assert(Object.keys(before.sketch_frames ?? {}).length === 1, "the regenerate API reports the sketch's frame (sketch_frames)", before.sketch_frames);
  await ps.startFeature(page, "Extrude");
  await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
  await page.keyboard.press("ArrowDown");
  await page.getByRole("menuitemcheckbox", { name: /Sketch 1 · region/ }).first().waitFor({ timeout: 5000 });
  await page.getByRole("menuitem", { name: /^Select all/ }).first().click().catch(async () => {
    await page.getByRole("menuitemcheckbox", { name: /Sketch 1 · region/ }).first().click();
  });
  await ps.setParam(page, "depth", "24 mm").catch(() => {});
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
  const regen = await api(page, "POST", `/documents/${doc2}/branches/main/regenerate`, { tab_id: tab2.id });
  const ex = featuresOf(await storedDoc(mode, doc2)).find((f) => f.kind === "extrude");
  const depth = Number(/([\d.]+)/.exec(ex?.params.depth?.v ?? "")?.[1] ?? 24);
  const expected = (200 * 44 + Math.PI * 22 * 22) * depth;
  result.slotVolume = { got: vol(regen), expected, depth };
  assert(Math.abs(vol(regen) - expected) <= expected * 0.005, "the slot's volume is 200 × 44 + π·22², times the depth: its caps bulge outward", result.slotVolume);
  void slotSketch;

  step("F11/F12: Hole on all the slot sketch's points, from the Locations list");
  await ps.startFeature(page, "Hole");
  await page.locator("#fp-points.active").waitFor({ timeout: 10000 });
  await page.keyboard.press("ArrowDown");
  const whole = page.getByRole("menuitemcheckbox", { name: /^All points of Sketch 1/ }).first();
  await whole.waitFor({ timeout: 5000 });
  result.holeOptions = await page.getByRole("menuitemcheckbox").allInnerTexts();
  await whole.click();
  await page.waitForTimeout(300);
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  const regenH = await api(page, "POST", `/documents/${doc2}/branches/main/regenerate`, { tab_id: tab2.id });
  const hole = Object.entries(regenH.features ?? {}).find(([id]) => (regenH.holes ?? []).some((h) => h.feature === id));
  const holes = regenH.holes ?? [];
  result.holes = { count: holes.length, at: holes.map((h) => h.point.map((v) => Math.round(v * 100) / 100)), status: hole?.[1]?.status };
  assert(holes.length === 2, "the hole goes on both slot centres", result.holes);
  assert(holes.some((h) => Math.hypot(h.point[0], h.point[1]) < 1e-6), "one of them is on the world origin", result.holes);
  const removed = vol(regen) - vol(regenH);
  const drill = holes[0]?.spec?.diameter ?? 5.5;
  result.holeRemoved = { removed, expected: 2 * Math.PI * (drill / 2) ** 2 * depth };
  assert(Math.abs(removed - result.holeRemoved.expected) <= result.holeRemoved.expected * 0.02, "both holes cut, the one at the origin too (F12)", result.holeRemoved);
  assert(hole?.[1]?.status === "ok", "the hole reports ok", hole?.[1]);
  await shot(page, "r5-04-holes");

  step("F5: Use on the top face links its edges, which follow the slot when it gets longer");
  const at = await ps.findFace(page, /^Planar face|face/i, [Math.round(100 * pxPerMm * 0.3), 0], 200, 20);
  assert(!!at, "a planar face of the slot is under the pointer", at);
  const c = await canvasCenter(page);
  await page.mouse.click(c.x + at[0], c.y + at[1]);
  await page.waitForTimeout(300);
  await page.keyboard.press("Shift+S");
  await sk.waitSketch(page);
  await page.keyboard.press("u");
  await page.waitForTimeout(200);
  await sk.click(page, [Math.round(60 * pxPerMm), 0]);
  await page.waitForTimeout(500);
  result.useStatus = await sk.sketchStatus(page);
  await page.keyboard.press("Escape");
  await sk.finish(page);
  await ps.waitIdle(page);
  const d3 = await storedDoc(mode, doc2);
  const faceSketch = featuresOf(d3).find((f) => f.kind === "sketch" && f.params.plane?.v?.[0]?.startsWith("face:"));
  const links = faceSketch?.params.geometry?.v?.projections ?? [];
  result.links = links.length;
  assert(links.length >= 2, "Use linked the face's edges to the sketch", { links: links.slice(0, 4), status: result.useStatus });
  assert(!/\b[1-9]\d* (DOF|degrees? of freedom)/.test(result.useStatus), "projected geometry adds no degrees of freedom: it is fixed", result.useStatus);
  const r1 = await api(page, "POST", `/documents/${doc2}/branches/main/regenerate`, { tab_id: tab2.id });
  const pts1 = r1.projections?.[faceSketch.id]?.points ?? {};
  const g = structuredClone(slotSketch.params.geometry.v);
  for (const k of g.constraints) if (k.d === 200) k.d = 230;
  await api(page, "POST", `/documents/${doc2}/branches/main/ops`, { op: { tab: tab2.id, op: "set_param", feature: slotSketch.id, key: "geometry", value: { t: "json", v: g } } });
  const r2 = await api(page, "POST", `/documents/${doc2}/branches/main/regenerate`, { tab_id: tab2.id });
  const pts2 = r2.projections?.[faceSketch.id]?.points ?? {};
  const xs1 = Object.values(pts1).map((p) => p[0]), xs2 = Object.values(pts2).map((p) => p[0]);
  result.follow = { before: Math.max(...xs1), after: Math.max(...xs2), missing: r2.projections?.[faceSketch.id]?.missing };
  assert(Math.abs(result.follow.after - result.follow.before - 30) < 0.05, "the projected edges moved 30 mm with the slot's end", result.follow);
}

await finish(browser, { docId, mode, result });
