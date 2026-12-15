// E2E (server mode): annotations are moved by hand on a drawing sheet
// (drawing/annotationDrag.ts). A dimension is dragged and comes back with one
// undo; a GD&T frame's leader arrow is dragged on its own while the frame
// stays; a datum's arrow (attached to an edge) is dragged to another spot of
// the view, and its body is dragged clear of the view.
// Usage: node e2e/drawing-drag.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as dt from "./lib/datatabs.mjs";
const { url } = args();
const { browser, page } = await launch();

step("a plate with a bore, and its drawing");
await shell.register(page, url);
await shell.newDocument(page);
await shell.waitLive(page);
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.circle(page, [0, 0], [40, 0]);
await sk.finish(page);
await ps.startFeature(page, "Extrude");
await vp.clickAt(page, -150, 0);
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });
await shell.addTab(page, "Drawing");
await dt.createDrawing(page);
await dt.selectDrawingView(page, "Front view");
const view = await dt.selBox(page);
await dt.autoDimension(page);
await dt.placeDatum(page, view);
await dt.placeGdt(page, view);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);

/** Every annotation group on the sheet with its text and screen box. */
const groups = () => page.evaluate(() => [...document.querySelectorAll(".drawing-tab .sheet-svg g[data-id]")].map((g) => {
  const r = g.getBoundingClientRect();
  return { id: g.getAttribute("data-id"), text: (g.textContent ?? "").replace(/\s+/g, " ").trim(), box: { x: r.x, y: r.y, w: r.width, h: r.height } };
}));
const groupOf = async (id) => (await groups()).find((g) => g.id === id);
const centre = (b) => [b.x + b.w / 2, b.y + b.h / 2];
const drag = async (from, to) => {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(from[0] + ((to[0] - from[0]) * k) / 8, from[1] + ((to[1] - from[1]) * k) / 8);
  await page.mouse.up();
  await page.waitForTimeout(400);
};
const handles = () => page.evaluate(() => [...document.querySelectorAll(".sheet-overlay .dt-handle")].map((h) => {
  const r = h.getBoundingClientRect();
  return { arrow: h.classList.contains("is-arrow"), at: [r.x + r.width / 2, r.y + r.height / 2] };
}));
const all = await groups();
await shot(page, "dd0-sheet");

step("drag a dimension, then undo it in one step");
// The bore's diameter: its text sits clear of the view's lines.
const dia = all.find((g) => /^⌀[\d.]+$/.test(g.text));
assert(!!dia, "the bore's diameter dimension is on the sheet", all.map((g) => g.text));
const diaText = page.locator(`.drawing-tab .sheet-svg g[data-id="${dia.id}"] text`).first();
const tb = await diaText.boundingBox();
await drag([tb.x + tb.width / 2, tb.y + tb.height / 2], [tb.x + tb.width / 2 + 60, tb.y + tb.height / 2 + 40]);
const tb2 = await diaText.boundingBox();
await shot(page, "dd1-dimension-moved");
assert(Math.hypot(tb2.x - tb.x, tb2.y - tb.y) > 20, "the dimension's text moved with the pointer", { before: tb, after: tb2 });
await page.keyboard.press("Control+z");
await page.waitForTimeout(500);
const tb3 = await diaText.boundingBox();
assert(Math.hypot(tb3.x - tb.x, tb3.y - tb.y) < 2, "one undo puts it back", { before: tb, undone: tb3 });

step("drag a GD&T frame's arrow on its own");
// The frame the GD&T tool placed reads its 0.05 flatness tolerance; click that text (a dimension may overlap the frame).
const gdt = (await groups()).find((g) => /0\.05/.test(g.text));
assert(!!gdt, "the GD&T frame is on the sheet", (await groups()).map((g) => g.text));
const tol = await page.locator(`.drawing-tab .sheet-svg g[data-id="${gdt.id}"] text`, { hasText: "0.05" }).first().boundingBox();
await page.mouse.click(tol.x + tol.width / 2, tol.y + tol.height / 2);
await page.waitForTimeout(300);
const gh = await handles();
await shot(page, "dd2-gdt-selected");
assert(gh.length >= 2 && gh.some((h) => h.arrow), "a selected frame shows its body handle and its arrow", gh);
const arrow = gh.find((h) => h.arrow);
await drag(arrow.at, [arrow.at[0] - 50, arrow.at[1] + 30]);
const gh2 = await handles();
const gAfter = await groupOf(gdt.id);
await shot(page, "dd3-gdt-arrow-moved");
const arrow2 = gh2.find((h) => h.arrow);
assert(!!arrow2 && Math.hypot(arrow2.at[0] - (arrow.at[0] - 50), arrow2.at[1] - (arrow.at[1] + 30)) < 6, "the arrow is where it was dropped", { arrow2, want: [arrow.at[0] - 50, arrow.at[1] + 30] });
const body = gh.find((h) => !h.arrow), body2 = gh2.find((h) => !h.arrow);
assert(Math.hypot(body2.at[0] - body.at[0], body2.at[1] - body.at[1]) < 2, "the frame itself stays", { body, body2, box: gAfter?.box });

step("re-attach a datum's arrow and drag the datum clear");
const datum = (await groups()).find((g) => /^[A-Z]$/.test(g.text));
assert(!!datum, "the datum is on the sheet", (await groups()).map((g) => g.text));
// Its letter: the box around it may sit under an ordinate dimension.
const letter = await page.locator(`.drawing-tab .sheet-svg g[data-id="${datum.id}"] text`).first().boundingBox();
await page.mouse.click(letter.x + letter.width / 2, letter.y + letter.height / 2);
await page.waitForTimeout(300);
const dh = await handles();
await shot(page, "dd4-datum-selected");
const tip = dh.find((h) => h.arrow);
assert(!!tip, "a datum shows an arrow handle where its triangle meets the part", dh);
// Down to the view's bottom-left corner region: the arrow snaps to the edge there.
const target = [view.x + view.width * 0.25, view.y + view.height - 2];
await drag(tip.at, target);
const dh2 = await handles();
const tip2 = dh2.find((h) => h.arrow);
await shot(page, "dd5-datum-reattached");
assert(!!tip2 && Math.hypot(tip2.at[0] - tip.at[0], tip2.at[1] - tip.at[1]) > 20, "the datum's arrow moved to the new spot", { tip, tip2, target });
const d1 = await groupOf(datum.id);
await drag(centre(d1.box), [centre(d1.box)[0] - 40, centre(d1.box)[1] + 60]);
const d2 = await groupOf(datum.id);
await shot(page, "dd6-datum-moved");
assert(Math.hypot(d2.box.x - d1.box.x, d2.box.y - d1.box.y) > 10 || Math.abs(d2.box.h - d1.box.h) > 10, "the datum moved", { d1: d1.box, d2: d2.box });

await finish(browser, { dimension: { before: tb, after: tb2, undone: tb3 }, gdt: { arrow, arrow2 }, datum: { tip, tip2 } });
