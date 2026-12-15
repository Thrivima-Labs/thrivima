// E2E (server mode): a part, then a Drawing tab with exact hidden-line views,
// auto-dimensions, a datum and a feature control frame, and PDF export.
// R5 (F28, F29): the plate (sketched on Top) has a centre bore and four
// counterbored M3 holes; Standard views show its face in the Front view, and
// Auto-dimension counts holes (not circle edges), locates them with ordinates
// and adds the hole callout.
// Usage: node e2e/drawing.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();

step("register and create a document");
await shell.register(page, url);
await shell.newDocument(page);
await shell.waitLive(page);

step("extruded plate with a centre bore");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.circle(page, [0, 0], [40, 0]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
// The plate's region, around the bore.
await vp.clickAt(page, -150, 0);
await ps.dialogDone(page);
const bodies = await ps.bodies(page, { atLeast: 1 });
await shot(page, "sv1-extrude");

step("four counterbored M3 holes");
await vp.setView(page, "Top");
await ps.startFeature(page, "Hole");
for (const [x, y] of [[-100, -60], [100, -60], [-100, 60], [100, 60]]) await vp.clickAt(page, x, y);
const holeDialog = page.locator(".feature-dialog");
// R8-A: Style has five choices (spotface, counterdrill), so it is a select.
await page.locator("#fp-style").click();
await page.getByRole("option", { name: "Counterbore", exact: true }).click();
// A choice field is radios while its options fit the dialog, else a select (R8-A added Tapered tapped, Up to face
// and Up to next): pick the option either way.
const choose = async (key, name) => {
  const radio = holeDialog.getByRole("radio", { name, exact: true });
  if (await radio.count()) return radio.click();
  await page.locator(`#fp-${key}`).click();
  await page.getByRole("option", { name, exact: true }).click();
};
await choose("type", "Clearance");
await page.locator("#fp-size").fill("M3");
await choose("end", "Through all");
await page.waitForTimeout(500);
await ps.dialogDone(page);
await ps.waitIdle(page);
const holeTree = await ps.treeRowStates(page);
await shot(page, "sv2-holes");
assert(holeTree.some((r) => r.name.includes("Hole 1") && !r.error), "the holes rebuild", holeTree);

step("drawing tab");
await shell.addTab(page, "Drawing");
await dt.createDrawing(page);
const viewList = await dt.drawingViewList(page);
const lines = await dt.drawingLineCount(page);
await shot(page, "dr1-views");
assert(viewList.some((v) => v.includes("Front view")), 'view list includes "Front view"', viewList);
assert(["Top view", "Right view"].every((n) => viewList.some((v) => v.includes(n))), "the projected views are named Top and Right by the glass box", viewList);
assert(lines > 50, "more than 50 lines", lines);

step("F29: the Front view of a plate sketched on Top shows its face");
await dt.selectDrawingView(page, "Front view");
const frontBox = await dt.selBox(page);
// The plate is 300 × 200 screen px in its sketch: face-on its view is about 3:2, edge-on it would be a sliver.
assert(frontBox.height > frontBox.width * 0.45 && frontBox.height < frontBox.width, "the Front view shows the plate's face (about 3:2), not its edge", { w: frontBox.width, h: frontBox.height });

step("F28: auto-dimension the front view");
await dt.autoDimension(page);
const status = await dt.drawingStatus(page);
await shot(page, "dr2-dims");
const sheetTexts = (await page.locator(".drawing-tab .sheet-svg svg text").allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());
const dias = sheetTexts.filter((t) => /⌀/.test(t));
// One bore: "⌀<d>" once, never "2× ⌀<d>" for its two rims; the four holes are one callout.
const bore = dias.filter((t) => /^⌀[\d.]+$/.test(t));
assert(bore.length === 1, "the bore is dimensioned once, without a count", dias);
assert(!dias.some((t) => /^\d+[×X] ⌀[\d.]+$/.test(t)), "no plain diameter counts circle edges", dias);
assert(sheetTexts.some((t) => /^4[×X] ⌀3\.4 THRU$/.test(t)), 'the hole callout reads "4× ⌀3.4 THRU"', dias);
assert(sheetTexts.some((t) => /^⌴ ⌀6\.5 [▽↧] [\d.]+$/.test(t)), "the callout's counterbore line", dias);
const zeros = sheetTexts.filter((t) => t === "0").length;
assert(zeros >= 2, "ordinate location dimensions start at 0 on both axes", sheetTexts);
// The holes were clicked by eye, so their x and y differ a little: at least the bore's and two per axis, plus the far edge.
const ordinals = sheetTexts.filter((t) => /^\d+\.\d+$/.test(t)).length;
assert(ordinals >= 2 * 3, "one ordinate per distinct hole x and y, and the far edge on each axis", sheetTexts);

step("F28/F29 screenshots: both themes at 1440 and 1024 px");
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  for (const width of [1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(400);
    await shot(page, `dr2-dims-${theme}-${width}`);
  }
}

step("F28: Hole callouts again replaces the callout, and Auto-dimension again does not stack");
await page.getByRole("toolbar", { name: "Drawing tools" }).getByRole("button", { name: "Hole callouts" }).click();
await page.waitForTimeout(600);
await dt.autoDimension(page);
const again = (await page.locator(".drawing-tab .sheet-svg svg text").allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());
const count = (arr, re) => arr.filter((t) => re.test(t)).length;
assert(count(again, /THRU$/) === 1 && count(again, /^⌀[\d.]+$/) === 1, "still one callout and one bore diameter", again.filter((t) => /⌀/.test(t)));
assert(count(again, /^\d+\.\d+$/) === ordinals, "the same ordinates", { before: ordinals, after: count(again, /^\d+\.\d+$/) });

step("datum and GD&T");
const box = await dt.selBox(page);
await dt.placeDatum(page, box);
await dt.placeGdt(page, box);
const gdtPanel = await dt.propsTitle(page);
const annotations = await dt.drawingTextCount(page);
await shot(page, "dr3-gdt");
assert(/Feature control frame|GD&T/i.test(gdtPanel), "the GD&T panel is shown", gdtPanel);

step("export PDF");
const pdf = await dt.drawingExport(page, "PDF", "drawing.pdf");
assert(pdf.bytes > 0, "PDF larger than 0 bytes", pdf.bytes);

await finish(browser, { bodies, holeTree, viewList, lines, frontBox, status, dias, zeros, ordinals, gdtPanel, annotations, pdf });
