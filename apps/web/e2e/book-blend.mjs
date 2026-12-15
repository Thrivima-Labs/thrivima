// @e2e-modes: server
// E2E: Trim to blend, origin-axis picks and Arc to circle for the CAD book (fix/book-blend). Each part is its own
// Top sketch, drawn as a person does it (typed points, clicks near where things touch), then read back stored:
// A. 3D-31: one top edge under a boss takes both R14 line–circle fillets; the boss is trimmed to its top arc.
// B. 3D-37: two R5 wall blends trim a boss even with a centre line across it; the fillet box's Trim to blend
//    switch is for one fillet only (the next fillet has it back on).
// C. 3D-45: tangent lines across three circles in a row: the middle circle waits until both sides are drawn,
//    so the bottom tangents still find it; one closed outline.
// D. 3D-15: Ø70 boss, two overlapping Ø30 lobes, four Tangent lines and the Ø12/Ø26 holes in one sketch: the
//    lobes and boss trim across each other, and the regions are the flange plus three holes.
// E. Origin axes: Trim on a circle's bottom lying on the Y axis cuts the circle; Select there picks the arc.
// F. Arc to circle (W): point, circle, typed radius; tangent, through the point, no Tangent constraint by hand.
// Usage: node e2e/book-blend.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { calibrate, hideDims, hideGlyphs, regionsOf } from "./lib/bookDraw.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};
const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});

let m = null, c0 = null;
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
const px = (p) => {
  const q = m(p[0], p[1]);
  return [c0.x + q[0], c0.y + q[1]];
};
const click = async (p) => {
  await page.mouse.click(...px(p));
  await page.waitForTimeout(220);
};
const hover = async (p) => {
  await page.mouse.move(...px(p), { steps: 3 });
  await page.waitForTimeout(150);
};
const on = (c, r, deg) => [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)];
const status = async () => (await sk.sketchStatus(page)).replace(/\n/g, " | ");
const ui = { click: (l) => l.click(), tap: (l) => l.click() };
let first = true;
/** A new sketch on Top; `draw` types its geometry, then the view is fitted and mapped. */
const sketch = async (draw) => {
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  if (first) {
    // Display as the survey had it: labels and glyphs off, so clicks reach the curves.
    await hideDims(ui, page);
    await hideGlyphs(ui, page);
    first = false;
  }
  await draw();
  await key("Escape");
  await key("f");
  await page.waitForTimeout(600);
  m = await calibrate(page);
  c0 = await canvasCenter(page);
};
const circles = async (list) => {
  await key("c");
  for (const [x, y, d] of list) {
    await typed(`${x}, ${y}`);
    await typed(`${d}`);
  }
  await key("Escape");
};
const chain = async (pts) => {
  await key("l");
  for (const p of pts) await typed(p);
  await key("Escape");
  await key("Escape");
};
const box = page.locator(".sk-fillet-box input");
const fillet = async (a, b, r) => {
  await click(a);
  await click(b);
  const shown = await box.waitFor({ timeout: 4000 }).then(() => true, () => false);
  if (!shown) return false;
  await box.selectText().catch(() => {});
  await page.keyboard.type(String(r), { delay: 20 });
  await page.waitForTimeout(150);
  await key("Enter");
  await page.waitForTimeout(250);
  return true;
};
/** Every sketch of the Part Studio as stored, in the order they were made. */
const stored = async () => {
  const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const studio = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio");
  const order = studio.kind.order ?? Object.keys(studio.kind.features);
  return order.map((id) => studio.kind.features[id]).filter((f) => f?.kind === "sketch").map((f) => ({ sketch: f.params.geometry.v, construction: f.params.construction?.v ?? [] }));
};
const view = (st) => {
  const S = st.sketch;
  const P = Object.fromEntries(S.points.map((q) => [q.id, [q.x, q.y]]));
  const hidden = new Set((S.helpers ?? []).map((x) => x.id));
  const own = S.entities.filter((e) => !e.id.startsWith("ref") && !hidden.has(e.id));
  const radius = (e) => (e.type === "circle" ? e.r : Math.hypot(P[e.start][0] - P[e.center][0], P[e.start][1] - P[e.center][1]));
  const centredAt = (e, c, tol = 1e-3) => (e.type === "arc" || e.type === "circle") && Math.hypot(P[e.center][0] - c[0], P[e.center][1] - c[1]) < tol;
  return { S, P, own, radius, centredAt };
};
const finishSketch = async () => {
  await key("Escape");
  await sk.finish(page);
  await page.waitForTimeout(900);
};

step("A. 3D-31: one top edge, an R35 boss, two R14 line–circle fillets");
await sketch(async () => {
  await chain(["0, 0", "140, 0", "140, 56", "0, 56", "0, 0"]);
  await circles([[70, 70, 70], [70, 70, 40]]);
});
await key("Shift+F");
assert(await fillet([8, 56], on([70, 70], 35, 135), 14), "A: the left R14 opens the radius box");
assert(await fillet([132, 56], on([70, 70], 35, 45), 14), "A: the right R14 still finds its line (3D-31)");
await key("Escape");
await shot(page, "blend-a");
result.a = await status();
await finishSketch();

step("B. 3D-37: a boss in a pocket corner, two R5 wall blends, a centre line across it");
await sketch(async () => {
  await circles([[0, 0, 30]]);
  await chain(["-15, 0", "-15, 50"]);
  await chain(["0, -15", "50, -15"]);
  await chain(["-30, -30", "30, 30"]);
});
await key("Shift+F");
await click([-15, 40]);
await click(on([0, 0], 15, 110));
await box.waitFor({ timeout: 4000 });
const trimSwitch = page.getByRole("switch", { name: "Trim to blend" });
assert((await trimSwitch.getAttribute("aria-checked")) === "true", "B: Trim to blend is on by default");
await trimSwitch.click();
assert((await trimSwitch.getAttribute("aria-checked")) === "false", "B: the switch turns off for this fillet");
// Back on before Enter: this one only shows the switch is per fillet; the next box must open with it on again.
await trimSwitch.click();
await box.selectText().catch(() => {});
await page.keyboard.type("5", { delay: 20 });
await key("Enter");
await page.waitForTimeout(250);
await click([40, -15]);
await click(on([0, 0], 15, -20));
await box.waitFor({ timeout: 4000 });
assert((await trimSwitch.getAttribute("aria-checked")) === "true", "B: the next fillet starts from the setting again");
// The red preview: what the fillet would cut away is drawn before Enter.
await box.selectText().catch(() => {});
await page.keyboard.type("5", { delay: 20 });
await page.waitForTimeout(250);
await shot(page, "blend-b-preview");
await key("Enter");
await page.waitForTimeout(250);
await key("Escape");
await shot(page, "blend-b");
await finishSketch();

step("C. 3D-45: tangent lines across R20, R30, R20 in a row");
await sketch(async () => {
  await circles([[-110, 0, 40], [0, 0, 60], [110, 0, 40]]);
});
await key("Alt+n");
for (const [a, b] of [[on([-110, 0], 20, 75), on([0, 0], 30, 105)], [on([0, 0], 30, 75), on([110, 0], 20, 105)], [on([-110, 0], 20, -75), on([0, 0], 30, -105)], [on([0, 0], 30, -75), on([110, 0], 20, -105)]]) {
  await click(a);
  await click(b);
}
await key("Escape");
await shot(page, "blend-c");
result.c = await status();
await finishSketch();

step("D. 3D-15 foot: boss, overlapping lobes, four Tangent lines and the holes in one sketch");
await sketch(async () => {
  await circles([[88, 0, 70], [59, 0, 30], [117, 0, 30], [88, 0, 26], [59, 0, 12], [117, 0, 12]]);
});
const phi = (Math.acos(20 / 29) * 180) / Math.PI;
await key("Alt+n");
for (const [lobe, a] of [[59, 180 - phi], [59, 180 + phi], [117, phi], [117, -phi]]) {
  await click(on([88, 0], 35, a));
  await click(on([lobe, 0], 15, a));
}
await key("Escape");
await shot(page, "blend-d");
result.d = await status();
await finishSketch();

step("E. a circle lying across the Y axis: Trim and Select right on the axis");
await sketch(async () => {
  await circles([[0, 44, 40]]);
  await chain(["-30, 30", "30, 30"]);
});
await key("t");
await click([0, 24]);
const trimHint = await status();
assert(!/axes can't be trimmed/.test(trimHint), "E: a Trim click on the axis cuts the circle there, not the axis", trimHint);
await key("Escape");
await click([0, 64]);
const sel = await status();
assert(/1 selected: 1 arc/.test(sel), "E: Select on the axis picks the arc", sel);
await key("Escape");
await finishSketch();

step("F. Arc to circle: point, circle, radius 15");
await sketch(async () => {
  await circles([[0, 0, 20]]);
  await key("p");
  await typed("30, 30");
  await key("Escape");
});
// Found in the palette by its name.
await shell.palette(page, "Arc to circle");
await page.waitForTimeout(200);
assert(/Arc to circle: click the point/.test(await status()), "F: the command palette arms Arc to circle", await status());
await key("Escape");
await key("Escape");
await key("w");
assert(/Arc to circle: click the point/.test(await status()), "F: W arms Arc to circle with a hint", await status());
await click([30, 30]);
assert(/circle or arc the arc touches/.test(await status()), "F: then it asks for the circle", await status());
await click(on([0, 0], 10, 60));
assert(/type its radius/.test(await status()), "F: then the pointer or a typed radius places it", await status());
await hover([12, 18]);
await page.keyboard.type("20", { delay: 20 });
await page.waitForTimeout(150);
assert((await page.getByLabel("Arc radius").first().inputValue().catch(() => "")) === "20", "F: digits on the canvas go to the Radius field");
await key("Enter");
await page.waitForTimeout(300);
await key("Escape");
await shot(page, "blend-f");
result.f = await status();
assert(!/conflict/i.test(result.f), "F: no conflicts", result.f);
await finishSketch();

step("read the stored sketches back");
const all = await stored();
assert(all.length === 6, "six sketches stored", all.length);
// A
{
  const { P, own, centredAt } = view(all[0]);
  const top = own.filter((e) => e.type === "line" && Math.abs(P[e.p1][1] - 56) < 1e-6 && Math.abs(P[e.p2][1] - 56) < 1e-6).map((e) => [Math.min(P[e.p1][0], P[e.p2][0]), Math.max(P[e.p1][0], P[e.p2][0])]).sort((x, y) => x[0] - y[0]);
  assert(top.length === 2 && Math.abs(top[0][0]) < 1e-6 && Math.abs(top[0][1] - 21) < 1e-3 && Math.abs(top[1][0] - 119) < 1e-3 && Math.abs(top[1][1] - 140) < 1e-6, "A: the top edge keeps 0–21 and 119–140, nothing else (3D-31)", top);
  const boss = own.filter((e) => centredAt(e, [70, 70]) && Math.abs((e.type === "circle" ? e.r : Math.hypot(P[e.start][0] - 70, P[e.start][1] - 70)) - 35) < 1e-6);
  assert(boss.length === 1 && boss[0].type === "arc", "A: the boss is trimmed to the arc over the top", boss.map((e) => e.type));
  const areas = await regionsOf(all[0]);
  result.aRegions = areas.map((a) => +a.toFixed(1));
  assert(areas.length === 2, "A: two regions, the outline and the bore", result.aRegions);
}
// B
{
  const { own, centredAt, radius } = view(all[1]);
  const boss = own.filter((e) => centredAt(e, [0, 0]) && Math.abs(radius(e) - 15) < 1e-6);
  assert(boss.length === 1 && boss[0].type === "arc", "B: the boss is trimmed across the centre line (3D-37)", boss.map((e) => e.type));
}
// C
{
  const { own, centredAt } = view(all[2]);
  assert(own.filter((e) => centredAt(e, [0, 0])).length === 2 && own.filter((e) => centredAt(e, [0, 0])).every((e) => e.type === "arc"), "C: the middle circle keeps its top and bottom arcs (3D-45)");
  assert([-110, 110].every((x) => own.filter((e) => centredAt(e, [x, 0])).every((e) => e.type === "arc")), "C: the end circles are trimmed");
  const areas = await regionsOf(all[2]);
  result.cRegions = areas.map((a) => +a.toFixed(1));
  assert(areas.length === 1, "C: one closed outline", result.cRegions);
}
// D
{
  const areas = await regionsOf(all[3]);
  result.dRegions = areas.map((a) => +a.toFixed(1)).sort((x, y) => y - x);
  assert(areas.length === 4, "D: the flange and its three holes, no slivers (3D-15)", result.dRegions);
}
// F
{
  const { S, P, own, radius } = view(all[5]);
  const arc = own.find((e) => e.type === "arc" && Math.abs(radius(e) - 20) < 1e-6);
  assert(!!arc, "F: an R20 arc was made");
  if (arc) {
    const ends = [P[arc.start], P[arc.end]];
    assert(ends.some((q) => Math.hypot(q[0] - 30, q[1] - 30) < 1e-6), "F: it starts at the point");
    const t = ends.find((q) => Math.hypot(q[0] - 30, q[1] - 30) > 1e-6);
    const c = P[arc.center];
    assert(!!t && Math.abs(Math.hypot(t[0], t[1]) - 10) < 1e-6, "F: it ends on the circle", t);
    // Tangent: the touch point lies on the line through both centres.
    assert(!!t && Math.abs(c[0] * t[1] - c[1] * t[0]) < 1e-6 * Math.hypot(...c) * 10, "F: it is tangent there", { c, t });
    assert(S.constraints.some((k) => k.type === "radius" && k.circle === arc.id && Math.abs(k.r - 20) < 1e-9), "F: the typed radius is a dimension");
  }
}
await finish(browser, result);
