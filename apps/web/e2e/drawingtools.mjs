// E2E (R6-D drawings): a flange with a ⌀24 bore and six ⌀6.6 holes on a ⌀70
// bolt circle. Auto-dimension locates the holes by the pitch diameter and
// angles ("6× 60°", 30° from the horizontal) with a bolt-circle centre line
// instead of ordinates; notes dropped on top of the dimensions and a view
// overlap until Arrange annotations moves them clear (one undoable change);
// stepped and aligned section views are drawn corner by corner.
// Server mode builds the flange in a Component (exact OCCT views). Local
// mode writes it in an OpenSCAD tab and draws it from the mesh: Add tab →
// Drawing is on, the Component is listed off with its reason, and the
// status bar says the views are mesh views.
// @e2e-modes: local server
// Usage: node e2e/drawingtools.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};
const { mode } = await shell.start(page, url);
result.mode = mode;

const FLANGE_SCAD = `$fn = 64;
difference() {
  cylinder(d = 100, h = 12);
  translate([0, 0, -1]) cylinder(d = 24, h = 14);
  for (a = [30 : 60 : 330]) rotate(a) translate([35, 0, -1]) cylinder(d = 6.6, h = 14, $fn = 32);
}
`;

const docId = await shell.newDocument(page);
if (mode === "server") {
  await shell.waitLive(page);
  step("flange in a Component (through the API): ⌀100 × 12, ⌀24 bore, 6× M6 clearance on a ⌀70 bolt circle");
  const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const tab = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio")?.id;
  const op = (o) => api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { tab, ...o } });
  let order = 0;
  const add = (id, name, kind, params) => op({ op: "add_feature", feature: { id, name, kind, order: String.fromCharCode(66 + order++), suppressed: false, params } });
  const refs = (...v) => ({ t: "refs", v });
  const circles = (list) => ({ t: "json", v: { points: list.map(([x, y], i) => ({ id: `k${i}`, x, y })), entities: list.map(([, , r], i) => ({ type: "circle", id: `c${i}`, center: `k${i}`, r })), constraints: [] } });
  await add("sd", "Disc sketch", "sketch", { plane: refs("plane:top"), geometry: circles([[0, 0, 50]]) });
  await add("disc", "Disc", "extrude", { profiles: refs("region:sd:c0"), operation: { t: "choice", v: "new" }, end: { t: "choice", v: "blind" }, depth: { t: "expr", v: "12 mm" } });
  await add("sb", "Bore sketch", "sketch", { plane: refs("plane:top"), geometry: circles([[0, 0, 12]]) });
  await add("bore", "Bore", "extrude", { profiles: refs("region:sb:c0"), operation: { t: "choice", v: "remove" }, end: { t: "choice", v: "through_all" }, flip: { t: "bool", v: true } });
  const pcd = [...Array(6)].map((_, i) => [35 * Math.cos(((30 + 60 * i) * Math.PI) / 180), 35 * Math.sin(((30 + 60 * i) * Math.PI) / 180), 1]);
  await add("sh", "Hole points", "sketch", { plane: refs("plane:top"), geometry: circles(pcd) });
  await add("holes", "Hole 1", "hole", {
    points: refs("feature:sh"), standard: { t: "choice", v: "iso" }, type: { t: "choice", v: "clearance" }, size: { t: "text", v: "M6" },
    fit: { t: "choice", v: "normal" }, end: { t: "choice", v: "through_all" }, style: { t: "choice", v: "simple" },
  });
  await ps.waitIdle(page);
  await waitUntil(async () => (await ps.treeFeatures(page)).includes("Hole 1"), { timeout: 20000, message: "the flange in the tree" });
} else {
  step("flange in an OpenSCAD tab (local mode)");
  await page.locator(".tab, .sh-doc-element").first().waitFor({ timeout: 20000 });
  await page.keyboard.press("Escape");
  await shell.addTab(page, "OpenSCAD file");
  await dt.scadUpToDate(page);
  if ((await dt.scadPaneMode(page)) !== "split") await dt.scadPane(page, "Code");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+A");
  await page.keyboard.insertText(FLANGE_SCAD);
  await page.waitForTimeout(500);
  await dt.scadUpToDate(page);
  await shot(page, "flange-scad");

  step("local mode: Add tab → Drawing is on");
  await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
  const drawingItem = page.getByRole("menuitem", { name: "Drawing" }).first();
  result.addDrawingDisabled = await drawingItem.getAttribute("aria-disabled");
  await page.keyboard.press("Escape");
  assert(result.addDrawingDisabled !== "true", "local mode offers Drawing in Add tab", result.addDrawingDisabled);
}

step("new drawing: the source card");
await shell.addTab(page, "Drawing");
const card = page.locator(".dt-new-card");
await card.waitFor({ timeout: 20000 });
await page.waitForTimeout(mode === "local" ? 2500 : 800);
// The "Views of" cards: each one's text and whether it is off.
result.sources = await card.locator(".dt-new-sources [role=radio], .dt-new-sources input[type=radio]").evaluateAll((els) =>
  els.map((e) => {
    const row = e.closest("label") ?? e.parentElement?.parentElement ?? e;
    return { name: row.textContent?.replace(/\s+/g, " ").trim(), disabled: e.disabled === true || e.getAttribute("aria-disabled") === "true" || e.hasAttribute("data-disabled") };
  }),
);
await shot(page, "new-drawing-card");
if (mode === "local") {
  const studio = result.sources.find((s) => /Component/.test(s.name ?? ""));
  const scad = result.sources.find((s) => /\.scad/.test(s.name ?? ""));
  assert(!!studio && studio.disabled && /server/i.test(studio.name ?? ""), "local mode: the Component is listed off and says it needs a server", result.sources);
  assert(!!scad && !scad.disabled, "local mode: the OpenSCAD tab can be drawn", result.sources);
}
await dt.createDrawing(page);
result.views = await dt.drawingViewList(page);
result.lines = await dt.drawingLineCount(page);
assert(result.views.some((v) => v.startsWith("Front view")) && result.lines > 40, "standard views with hidden-line geometry", { views: result.views, lines: result.lines });
if (mode === "local") {
  result.status = await page.locator(".drawing-tab .ui-statusbar").first().innerText();
  assert(/Mesh views/.test(result.status), "local mode: the status bar says the views come from the mesh", result.status);
}

/** The sheet, its views (ids, positions, scales) as stored in the document. */
async function sheetData() {
  if (mode === "server") {
    const d = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
    const tab = Object.values(d.tabs).find((t) => t.kind?.type === "drawing");
    return Object.values(tab.kind.collections.sheets)[0];
  }
  return page.evaluate((id) => {
    const d = JSON.parse(localStorage.getItem(`graphicad.local.${id}`) ?? "null")?.doc;
    const tab = d && Object.values(d.tabs).find((t) => t.kind?.type === "drawing");
    return tab ? Object.values(tab.kind.collections.sheets)[0] : null;
  }, docId);
}
// The face view of the flange: the base view's first unfolded neighbour (the plate is sketched on Top).
let sheet = await waitUntil(async () => (await sheetData())?.views?.length >= 4 && (await sheetData()), { timeout: 10000, message: "the sheet in the document" });
// The face view is the one Standard views names Top (the flange is sketched on Top); its centre on
// the paper is the flange's axis, found from the view's selection frame on screen.
let faceName = null;
let faceBox = null;
for (const name of result.views.map((r) => r.split("\n")[0]).filter((n) => !/Isometric/.test(n))) {
  const b = await dt.drawingViewBox(page, name);
  // The flange seen face-on is the round one; edge-on it is a thin strip.
  if (Math.abs(b.width / b.height - 1) < 0.15 && (!faceBox || b.width > faceBox.width)) [faceName, faceBox] = [name, b];
}
result.faceName = faceName;
assert(!!faceName, "one standard view shows the flange face-on", result.views);
const paper = await dt.sheetBox(page);
const [pw, ph] = await page.locator(".drawing-tab .sheet-svg svg").first().evaluate((svg) => [svg.viewBox.baseVal.width, svg.viewBox.baseVal.height]);
const faceCentre = [((faceBox.x + faceBox.width / 2 - paper.x) / paper.width) * pw, (1 - (faceBox.y + faceBox.height / 2 - paper.y) / paper.height) * ph];
const faceScale = sheet.views.find((v) => v.kind.type === "base")?.scale ?? 0.5;
const at = (x, y) => [faceCentre[0] + faceScale * x, faceCentre[1] + faceScale * y];
const click = async (mm) => {
  const p = await dt.sheetToScreen(page, mm);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(120);
};
const sheetTexts = async () => (await page.locator(".drawing-tab .sheet-svg svg text").allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());

step("auto-dimension the face view: a bolt circle, its pitch diameter and angles");
await dt.selectDrawingView(page, faceName);
await dt.autoDimension(page);
await waitUntil(async () => (await sheetTexts()).includes("⌀70"), { timeout: 10000, message: "the auto-dimensions" }).catch(() => {});
let texts = await sheetTexts();
result.dims = texts.filter((t) => /⌀|°/.test(t));
assert(texts.includes("⌀70"), "the pitch diameter reads ⌀70", result.dims);
assert(texts.some((t) => /^6[×X] 60°$/.test(t)), 'the equal spacing reads "6× 60°"', result.dims);
assert(texts.includes("30°"), "the first hole is located 30° from the horizontal", result.dims);
const centerLines = await page.locator(".drawing-tab .sheet-svg svg .center").count();
result.centerLines = centerLines;
assert(centerLines >= 7, "a chain pitch circle and a radial centre line per hole", centerLines);
if (mode === "server") assert(texts.some((t) => /^6[×X] ⌀6\.6 THRU$/.test(t)), 'the hole callout reads "6× ⌀6.6 THRU"', result.dims);
for (const v of result.views.map((r) => r.split("\n")[0]).filter((n) => n !== faceName && !/Isometric/.test(n))) {
  await dt.selectDrawingView(page, v);
  await dt.autoDimension(page);
}
await page.keyboard.press("Escape");
result.overlapsAfterAutoDim = await dt.drawingOverlaps(page);
assert(result.overlapsAfterAutoDim.length === 0, "auto-dimension leaves nothing overlapping (the layout pass runs on what it adds)", result.overlapsAfterAutoDim);
await shot(page, "auto-dimension");

step("notes dropped on a dimension and across a view overlap until Arrange annotations");
// The stored sheet once it holds the auto-dimensions (local mode saves to browser storage as it goes).
sheet = await waitUntil(async () => {
  const s = await sheetData();
  return s?.annotations?.some((a) => a.type === "dimension" && a.kind?.type === "diameter") ? s : null;
}, { timeout: 10000, message: "the auto-dimensions in the stored sheet" });
const dimAt = sheet.annotations.find((a) => a.type === "dimension" && a.kind?.type === "diameter")?.text_position;
await page.mouse.move(10, 10);
const front = sheet.views[0];
for (const [mm, text] of [[dimAt, "BREAK SHARP EDGES"], [[dimAt[0] + 2, dimAt[1] - 1], "DEBURR ALL HOLES"], [front.position, "ANODISE BLACK"]]) {
  const p = await dt.sheetToScreen(page, mm);
  await dt.drawingAddNote(page, p, text);
}
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
result.overlapsBefore = await dt.drawingOverlaps(page);
assert(result.overlapsBefore.length >= 2, "the dropped notes overlap a dimension, each other and a view", result.overlapsBefore);
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  await page.waitForTimeout(300);
  await shot(page, `arrange-before-${theme}`);
}
await dt.drawingTool(page, "Arrange annotations");
await page.waitForTimeout(600);
result.overlapsAfter = await dt.drawingOverlaps(page);
result.arrangeToast = await page.locator(".ui-toast").last().innerText().catch(() => "");
assert(result.overlapsAfter.length === 0, "after Arrange annotations nothing overlaps", result.overlapsAfter);
assert(/Moved \d+ annotations? clear/.test(result.arrangeToast), "a toast says what moved and offers Undo", result.arrangeToast);
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  await page.waitForTimeout(300);
  await shot(page, `arrange-after-${theme}`);
}
// The palette has it too, and with nothing overlapping it says so.
await shell.palette(page, "Arrange annotations");
await page.waitForTimeout(400);
result.arrangeAgain = await page.locator(".ui-toast").last().innerText().catch(() => "");
assert(/Nothing overlaps/.test(result.arrangeAgain), "Arrange again: nothing overlaps, nothing moves", result.arrangeAgain);

step("stepped section: through the bore, jogging onto the hole at 30°");
const viewsBefore = (await dt.drawingViewList(page)).length;
await dt.drawingTool(page, "Stepped section");
for (const [x, y] of [[-65, 0], [15, 0], [15, 35 * Math.sin(Math.PI / 6)], [65, 35 * Math.sin(Math.PI / 6)]]) await click(at(x, y));
result.finishHint = await dt.drawingStatus(page);
await page.keyboard.press("Enter");
await page.waitForTimeout(200);
await click([75, 95]);
await waitUntil(async () => (await dt.drawingViewList(page)).some((r) => r.startsWith("Stepped section")), { timeout: 30000, message: "the stepped section view" });
await waitUntil(async () => !/Computing/.test(await dt.drawingStatus(page).catch(() => "Computing")), { timeout: 30000, message: "the section geometry" });

step("aligned section: to the bore's centre, then turned through the hole at 30°");
await dt.drawingTool(page, "Aligned section");
for (const [x, y] of [[-65, 0], [0.5, 0.4], [60 * Math.cos(Math.PI / 6) + 1, 60 * Math.sin(Math.PI / 6) + 2]]) await click(at(x, y));
await click([75, 220]);
await waitUntil(async () => (await dt.drawingViewList(page)).some((r) => r.startsWith("Aligned section")), { timeout: 30000, message: "the aligned section view" });
await waitUntil(async () => !/Computing/.test(await dt.drawingStatus(page).catch(() => "Computing")), { timeout: 30000, message: "the section geometry" });
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
result.viewsAfterSections = await dt.drawingViewList(page);
assert(result.viewsAfterSections.length === viewsBefore + 2, "two section views were added", result.viewsAfterSections);
sheet = await sheetData();
const cuts = sheet.views.filter((v) => v.kind.type === "section").map((v) => ({ label: v.kind.label, corners: v.kind.path?.length ?? 2, aligned: !!v.kind.aligned, path: v.kind.path, parent: sheet.views.find((p) => p.id === v.kind.parent)?.kind }));
result.cuts = cuts;
assert(cuts.some((c) => c.corners === 4 && !c.aligned) && cuts.some((c) => c.corners === 3 && c.aligned), "a stepped line with 4 corners and an aligned one with 3", cuts);
const hatch = await page.locator(".drawing-tab .sheet-svg svg .hatch").count();
result.hatch = hatch;
assert(hatch > 20, "the section views are hatched", hatch);
texts = await sheetTexts();
assert(texts.includes("SECTION A-A") && texts.includes("SECTION B-B"), "both section views are labelled", texts.filter((t) => /SECTION/.test(t)));
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(500);
    await shot(page, `sections-${theme}-${width}`);
  }
}
await page.setViewportSize({ width: 1440, height: 900 });

step("export PDF");
const pdf = await dt.drawingExport(page, "PDF", "drawing.pdf");
result.pdf = pdf.bytes;
assert(pdf.bytes > 1000, "the PDF downloads", pdf.bytes);

await finish(browser, result);
