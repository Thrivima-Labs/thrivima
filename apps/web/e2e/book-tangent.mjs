// @e2e-modes: server
// E2E: tangent blends for the CAD book's 2D exercises (fix/book-tangent). In one sketch, drawn as a person
// does it, no tangent point typed:
// A. Fillet: the radius box survives being emptied (3d-c-01), a corner on the origin rounds, and R20 + R10
//    that use up a 30 mm edge both apply (2d-d-07).
// B. Tangent line (Alt+N) twice between two bosses: Trim to blend leaves one closed outline.
// C. Circle, circle, fillet, fillet: two bosses joined by R60 notches, trimmed to the blends.
// D. A line chain goes on as a tangent arc with A, then as lines again.
// E. A fillet at a line–arc corner keeps the line's far side (2d-d-02).
// F. Tangent circle with a typed radius takes the side nearest the pointer, round both included (3da-04).
// G. Tangent arc (J) starts from a click beside a typed line's end (3d-c-08).
// Usage: node e2e/book-tangent.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { calibrate, hideDims, hideGlyphs, pan, regionsOf, wheel } from "./lib/bookDraw.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};
const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
// Frame x −10…270, y −45…135: zoom out, then bring (130, 45) to the middle.
await wheel(page, 520);
const m0 = await calibrate(page);
const mid = m0(130, 45);
await pan(page, -mid[0], -mid[1]);
const m = await calibrate(page);
const c0 = await canvasCenter(page);
const click = async (p, opts = {}) => {
  const q = m(p[0], p[1]);
  await page.mouse.click(c0.x + q[0] + (opts.dx ?? 0), c0.y + q[1] + (opts.dy ?? 0));
  await page.waitForTimeout(200);
};
const hover = async (p) => {
  const q = m(p[0], p[1]);
  await page.mouse.move(c0.x + q[0], c0.y + q[1], { steps: 3 });
  await page.waitForTimeout(120);
};
const key = async (k) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
};
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 20 });
  await page.waitForTimeout(80);
  await key("Enter");
  await page.waitForTimeout(150);
};
const status = async () => (await sk.sketchStatus(page)).replace(/\n/g, " | ");
// Display as the survey had it: typed points' labels and glyphs off, so clicks reach the curves.
const ui = { click: (l) => l.click(), tap: (l) => l.click() };
await hideDims(ui, page);
await hideGlyphs(ui, page);

step("A. fillet: emptied box, origin corner, an edge used up");
await key("l");
for (const p of ["0, 0", "40, 0", "40, 30", "0, 30", "0, 0"]) await typed(p);
await key("Escape");
await key("Shift+F");
const box = page.locator(".sk-fillet-box input");
const filletAt = async (p, r, empty = false) => {
  await click(p);
  const shown = await box.waitFor({ timeout: 4000 }).then(() => true, () => false);
  if (!shown) return false;
  if (empty) {
    await box.fill("");
    await page.waitForTimeout(150);
    assert(await box.isVisible(), "the fillet box stays open while it is empty (3d-c-01)");
  } else await box.selectText().catch(() => {});
  await page.keyboard.type(String(r), { delay: 20 });
  await page.waitForTimeout(150);
  const err = await page.locator(".sk-fillet-box .sk-island-error").innerText().catch(() => "");
  if (err) console.log("fillet", p, r, "refused:", err);
  await key("Enter");
  await page.waitForTimeout(250);
  return true;
};
assert(await filletAt([0, 0], 5, true), "a corner on the origin opens the radius box (2d-d-07)");
assert(await filletAt([40, 0], 20), "R20 at (40, 0)");
assert(await filletAt([40, 30], 10), "R10 at (40, 30), the rest of the 30 mm edge");
await key("Escape");
result.a = await status();

step("B. tangent lines between two bosses, trimmed to the blends");
await key("c");
await typed("100, 0"); await typed("30");
await typed("160, 0"); await typed("20");
await key("Escape");
await key("Alt+n");
await click([100, 15]); await click([160, 10]);
await click([100, -15]); await click([160, -10]);
await key("Escape");
result.b = await status();

step("C. circle, circle, fillet, fillet");
await key("c");
await typed("100, 80"); await typed("30");
await typed("160, 80"); await typed("20");
await key("Escape");
await key("Shift+F");
for (const [a, b] of [[[107, 93], [157, 89]], [[107, 67], [157, 71]]]) {
  await click(a); await click(b);
  assert(await box.waitFor({ timeout: 4000 }).then(() => true, () => false), "two circles open the fillet box");
  const trim = page.getByRole("switch", { name: "Trim to blend" });
  assert(await trim.isVisible(), "the box offers Trim to blend");
  assert((await trim.getAttribute("aria-checked")) === "true", "Trim to blend is on by default");
  await box.selectText().catch(() => {});
  await page.keyboard.type("60", { delay: 20 });
  await key("Enter");
}
await key("Escape");
result.c = await status();

step("D. a line chain goes on as a tangent arc (A), then as lines");
await key("l");
await typed("0, 60"); await typed("30, 60");
await hover([36, 55]);
await key("a");
assert(/back to lines/.test(await status()), "A switched the chain to a tangent arc", await status());
await page.keyboard.type("5", { delay: 20 }); await key("Tab"); await page.keyboard.type("180", { delay: 20 }); await key("Enter");
await page.waitForTimeout(300);
assert(/Line|next point/i.test(await status()), "back to Line after the arc", await status());
await typed("0, 50");
await key("Escape");
await key("Escape");

await shot(page, "tangent-d");
step("E. line–arc corner fillet keeps the line's far side");
await key("a");
await typed("40, 120"); await typed("0, 120"); await typed("11.715729, 91.715729");
await key("Escape");
await key("l");
await typed("0, 120"); await typed("20, 120");
await key("Escape");
await shot(page, "tangent-e0");
await key("Shift+F");
assert(await filletAt([0, 120], 5), "a line–arc corner opens the radius box");
await shot(page, "tangent-e1");
await key("Escape");

step("G. tangent arc from a click beside a typed line's end");
await key("l");
await typed("0, -40"); await typed("30, -40");
await key("Escape"); await key("Escape");
await key("j");
await click([30, -40], { dx: 5, dy: 4 });
assert(!/Start a tangent arc at the free end/.test(await status()), "J took the end beside the click", await status());
await hover([35, -45]);
await page.keyboard.type("5", { delay: 20 }); await key("Tab"); await page.keyboard.type("90", { delay: 20 }); await key("Enter");
await key("Escape");
step("F. tangent circle with a typed radius, round both");
await key("c");
await typed("210, -60"); await typed("30");
await typed("260, -60"); await typed("20");
await key("Escape");
await key("Alt+t");
await click([210, -45]); await click([260, -50]);
await hover([234, -38]);
await shot(page, "tangent-f0");
await page.keyboard.type("80", { delay: 20 });
await page.waitForTimeout(150);
assert((await page.getByLabel("Radius (2 curves)").first().inputValue().catch(() => "")) === "80", "digits on the canvas go to the Radius field");
await key("Enter");
await key("Escape");

await shot(page, "tangent-all");
result.final = await status();
await sk.finish(page);
await page.waitForTimeout(1200);

step("read the stored sketch back");
const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const studio = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio");
const f = Object.values(studio.kind.features).find((x) => x.kind === "sketch");
const S = f.params.geometry.v;
const P = Object.fromEntries(S.points.map((q) => [q.id, [q.x, q.y]]));
const hidden = new Set((S.helpers ?? []).map((x) => x.id));
const own = S.entities.filter((e) => !e.id.startsWith("ref") && !hidden.has(e.id));
const radius = (e) => (e.type === "circle" ? e.r : Math.hypot(P[e.start][0] - P[e.center][0], P[e.start][1] - P[e.center][1]));
const near = (a, b, tol = 1e-3) => Math.hypot(a[0] - b[0], a[1] - b[1]) < tol;
const round = (e) => e.type === "arc" || e.type === "circle";
const at = (e) => P[e.center];
const inBox = (e, x0, x1, y0, y1) => round(e) && at(e)[0] >= x0 && at(e)[0] <= x1 && at(e)[1] >= y0 && at(e)[1] <= y1;
// A
const aArcs = own.filter((e) => e.type === "arc" && inBox(e, -5, 45, -5, 35));
assert(aArcs.length === 3, "A: three fillet arcs (origin R5, R20, R10)", aArcs.map(radius));
assert([5, 10, 20].every((r) => aArcs.some((e) => Math.abs(radius(e) - r) < 1e-6)), "A: radii 5, 10, 20");
// B: both bosses became arcs, joined by two lines
const bRounds = own.filter((e) => inBox(e, 95, 165, -5, 5));
assert(bRounds.length === 2 && bRounds.every((e) => e.type === "arc"), "B: Trim to blend made both bosses arcs", bRounds.map((e) => e.type));
// C: both bosses arcs plus two R60 notches
const cRounds = own.filter((e) => inBox(e, 95, 165, 75, 85));
assert(cRounds.length === 2 && cRounds.every((e) => e.type === "arc"), "C: the bosses are trimmed to the notches", cRounds.map((e) => e.type));
assert(own.filter((e) => e.type === "arc" && Math.abs(radius(e) - 60) < 1e-6).length === 2, "C: two R60 notches");
// D: the R5 lip arc about (30, 55) and a line from (30, 50) to (0, 50)
assert(own.some((e) => e.type === "arc" && near(at(e), [30, 55]) && Math.abs(radius(e) - 5) < 1e-6), "D: the chain's tangent arc R5 about (30, 55)");
assert(own.some((e) => e.type === "line" && ((near(P[e.p1], [30, 50]) && near(P[e.p2], [0, 50])) || (near(P[e.p2], [30, 50]) && near(P[e.p1], [0, 50])))), "D: the chain went on as a line from the arc's end");
// E: the line keeps (20, 120) and starts at the fillet's tangent point, right of the corner
const eLine = own.find((e) => e.type === "line" && (near(P[e.p1], [20, 120]) || near(P[e.p2], [20, 120])));
const eOther = eLine && (near(P[eLine.p1], [20, 120]) ? P[eLine.p2] : P[eLine.p1]);
assert(!!eOther && eOther[0] > 1 && Math.abs(eOther[1] - 120) < 1e-6, "E: the line keeps its far side (2d-d-02)", eOther);
// F: the R80 circle wraps both bosses from above: its centre is below them
const fCircle = own.find((e) => e.type === "circle" && Math.abs(e.r - 80) < 1e-6);
assert(!!fCircle && at(fCircle)[1] < -100, "F: R80 round both, nearest the pointer (3da-04)", fCircle && at(fCircle));
// G: the J arc starts at (30, -40)
const gArc = own.find((e) => e.type === "arc" && Math.abs(radius(e) - 5) < 1e-6 && (near(P[e.start], [30, -40]) || near(P[e.end], [30, -40])));
assert(!!gArc, "G: the tangent arc starts at the typed line's end (3d-c-08)");
const areas = await regionsOf({ sketch: S, construction: f.params.construction?.v ?? [] });
result.regions = areas.map((a) => +a.toFixed(2));
assert(!/conflict|over-defined/i.test(result.final), "no conflicts", result.final);
await finish(browser, result);
