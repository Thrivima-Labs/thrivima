// E2E v2 (S1b sketch WebGL, plan §3.11 and §4.5 M5 tasks 20 to 22): constraint
// state in colour, round points, the sketch-plane grid and the dimmed model,
// 3:1 contrast on a face, screen-constant dashes, joins without beads,
// passive sketches depth-tested without corner points, pickable passive
// sketches, theme recolouring without new geometry, no drawing while idle,
// the 8 ms drag budget, and the Sketcher's picking under the cursor (UX-B).
// The app part runs the real Sketcher; the rest mounts the dev harness
// (src/viewport/sketch/dev/harness.ts) over the page, a real <Viewport>.
// @e2e-modes: local
// Usage: node e2e/sketchgl.mjs [url] [outDir]
import { args, assert, evaluateSettled, finish, launch, newPage, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();

// Draw calls, for "a settled view draws nothing" (§3.14 check 5).
const countDraws = (p) =>
  p.addInitScript(() => {
    let draws = 0;
    for (const proto of [WebGL2RenderingContext.prototype, WebGLRenderingContext.prototype]) {
      for (const fn of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements"]) {
        const orig = proto[fn];
        if (orig) proto[fn] = function (...a) { draws++; return orig.apply(this, a); };
      }
    }
    window.__glDraws = () => draws;
  });
await countDraws(page);

const HARNESS = "/src/viewport/sketch/dev/harness.ts";
/** Calls an export of the dev harness in `p`. */
const call = (p, name, ...a) => evaluateSettled(p, async ([h, n, x]) => (await import(h))[n](...x), [HARNESS, name, a]);
const mountIn = (p, o) => evaluateSettled(p, async ([h, opts]) => {
  const m = await import(h);
  await m.mount(document.body, opts);
  return m.stats();
}, [HARNESS, o]);
const hueOf = ([r, g, b]) => {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return (h * 60 + 360) % 360;
};
const near = (a, b, tol) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

// ---------------------------------------------------------------- the app

step("the Sketcher draws constraint state in colour");
await shell.start(page, url);
await shell.newDocument(page);
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-200, -120], [200, 120]);
await sk.circle(page, [0, 0], [60, 0]);
await sk.tool(page, "select");
const app1 = await call(page, "appStats");
const editing = app1.find((l) => l.featureId === null && l.points > 0);
assert(!!editing, "the sketch being edited is drawn by a SketchLayer", app1);
// Under-defined: blue, on the top edge away from the grid's axis line.
const c0 = await vp.canvasCenter(page);
const edgePx = await call(page, "appPixel", c0.x + 50, c0.y - 120);
assert(hueOf(edgePx) > 200 && hueOf(edgePx) < 235 && edgePx[2] > 180, "an under-defined edge is drawn blue (--sk-under, REN-10/SK-19)", { edgePx, hue: hueOf(edgePx) });
await shot(page, "app-01-under-defined");

step("the Sketcher's picking finds what is under the cursor (UX-B)");
const onEdge = await call(page, "appPick", c0.x + 50, c0.y - 120);
const onCorner = await call(page, "appPick", c0.x + 200, c0.y + 120);
const inside = await call(page, "appPick", c0.x - 150, c0.y + 40, true);
assert(onEdge?.kind === "entity", "the top edge is hit as an entity under the cursor", onEdge);
assert(onCorner?.kind === "point", "a corner is hit as a point under the cursor", onCorner);
assert(inside?.kind === "region", "inside the profile a region is hit", inside);

step("a drag stays inside the 8 ms budget");
await call(page, "startTiming");
await page.mouse.move(c0.x + 200, c0.y - 120);
await page.mouse.down();
for (let i = 1; i <= 60; i++) await page.mouse.move(c0.x + 200 + i, c0.y - 120 - i * 0.6);
await page.mouse.up();
await page.waitForTimeout(400);
const appDrag = await call(page, "stopTimingCalls");
assert(appDrag.calls >= 20, "the drag redrew the sketch", appDrag);
assert(appDrag.median < 2 && appDrag.p95 < 8, "SketchLayer update during a real drag: median < 2 ms, p95 < 8 ms", appDrag);
await shot(page, "app-02-after-drag");

step("finished sketches do not dim the model");
await sk.finish(page);
await page.waitForTimeout(400);
const app2 = await call(page, "appStats");
assert(app2.length >= 1 && app2.every((l) => !l.plane || (!l.plane.veil && !l.plane.grid)), "no veil or sketch grid outside sketch mode", app2);
await shot(page, "app-03-finished");

// ---------------------------------------------------------------- harness: the sketch being edited

step("a sketch on a face: grid, veil, and 3:1 contrast (SK-6, SK-13)");
const results = {};
for (const theme of ["dark", "light"]) {
  const st = await mountIn(page, { setup: "face", theme });
  assert(st.active.plane?.grid && st.active.plane?.veil, `${theme}: the plane grid and the veil are drawn`, st.active);
  const c = await evaluateSettled(page, async (h) => {
    const m = await import(h);
    return {
      under: m.curveContrast("active", [-14.5, 20], [0, 1], 1, "--sk-under"),
      full: m.curveContrast("active", [-14.5, -20], [0, -1], 1, "--sk-full"),
      construction: m.curveContrast("active", [-30, 13.33], [0.5547, 0.8321], 1, "--sk-construction"),
    };
  }, HARNESS);
  results[theme] = c;
  assert(c.under.vsFace >= 3 && c.full.vsFace >= 3, `${theme}: under- and fully-defined curves reach 3:1 against the dimmed face`, c);
  assert(Object.values(c).every((x) => x.vsHalo >= 3), `${theme}: every curve reaches 3:1 against what lies beside it`, c);
  await shot(page, `h-01-face-${theme}`);
}

step("points are round");
const marker = await evaluateSettled(page, async (h) => {
  const m = await import(h);
  await m.mount(document.body, { setup: "face", theme: "dark" });
  // Corner "a" (-40, -20) is constrained: a filled --sk-full disc of 8 px.
  const [p] = m.planeToClient("active", [[-40, -20]]);
  return { centre: m.pixelAt(p.x, p.y), diagonal: m.pixelAt(p.x + 3.2, p.y - 3.2), face: m.pixelAt(p.x + 9, p.y - 9) };
}, HARNESS);
assert(near(marker.centre.slice(0, 3), [230, 234, 240], 24), "a constrained point's centre is --sk-full", marker);
assert(!near(marker.diagonal.slice(0, 3), [230, 234, 240], 60), "a point's box corner is not filled: the marker is round, not square", marker);

step("dashes stay 6 + 4 px at any zoom (SK-14)");
const dashes = await evaluateSettled(page, async (h) => {
  const m = await import(h);
  await m.mount(document.body, { setup: "states", theme: "dark" });
  const out = [m.dashPeriod(19, -44, -6)];
  await m.zoom(0.5);
  out.push(m.dashPeriod(19, -44, -6));
  await m.zoom(4);
  out.push(m.dashPeriod(19, -44, -6));
  return out;
}, HARNESS);
assert(dashes.every((d) => Math.abs(d.period - 10) <= 0.6 && d.dashes >= 5), "construction dashes repeat every 10 CSS px at three zooms", dashes);
await shot(page, "h-02-states");

step("a theme change recolours without new geometry");
const themeSwap = await evaluateSettled(page, async (h) => {
  const m = await import(h);
  await m.mount(document.body, { setup: "face", theme: "dark" });
  const layer = m.harness().layers[0].layer;
  const objs = () => layer.group.children.map((o) => o.geometry?.uuid ?? o.uuid);
  const before = { objs: objs(), stats: layer.stats() };
  await m.setTheme("light");
  const after = { objs: objs(), stats: layer.stats() };
  return { same: JSON.stringify(before.objs) === JSON.stringify(after.objs), segments: [before.stats.segments, after.stats.segments] };
}, HARNESS);
assert(themeSwap.same && themeSwap.segments[0] === themeSwap.segments[1], "Graphite → Paper keeps every buffer and object", themeSwap);

step("a settled view with sketches draws nothing");
await mountIn(page, { setup: "passive", theme: "dark" });
await page.waitForTimeout(800);
const d0 = await page.evaluate(() => window.__glDraws());
await page.waitForTimeout(1000);
const idleDraws = (await page.evaluate(() => window.__glDraws())) - d0;
assert(idleDraws === 0, "0 draw calls over 1 s with three passive sketches shown", idleDraws);

// ---------------------------------------------------------------- harness: passive sketches

step("passive sketches: depth-tested, dimmed, no corner points, pickable");
const passive = await evaluateSettled(page, async (h) => {
  const m = await import(h);
  await m.mount(document.body, { setup: "passive", theme: "dark" });
  const st = m.stats();
  // The face sketch's bottom edge (y = -20 on the top face) and its hovered region; the Top sketch under the plate.
  const [edge, region, under] = m.planeToClient("sk-face", [[0, -20], [0, 10]]).concat(m.planeToClient("sk-under", [[10, -20]]));
  return {
    st,
    edgePick: m.passivePick(edge.x, edge.y),
    regionPick: m.passivePick(region.x, region.y, ["sketch-region"]),
    hiddenPixel: m.pixelAt(under.x, under.y),
    nearHidden: m.pixelAt(under.x, under.y - 6),
  };
}, HARNESS);
for (const id of ["sk-face", "sk-front", "sk-under"]) {
  const s = passive.st[id];
  assert(s.passive && s.plane === null, `${id}: drawn passive, with no plane, grid or veil`, s);
}
// Corners are not marked; standalone points (the circle centre, a lone point) are.
assert(passive.st["sk-face"].points === 2, "sk-face: only its 2 standalone points are marked", passive.st["sk-face"]);
assert(passive.edgePick.some((x) => x.ref === "sline:sk-face:bottom" && x.kind === "sketch-curve"), "a passive edge is picked as sline:<feature>:<id>", passive.edgePick);
assert(passive.regionPick[0]?.ref === "region:sk-face:r1", "a passive region is picked as region:<feature>:<id>", passive.regionPick);
// Under the plate, the Top sketch is hidden by the top face: the pixel is the face's (no white line).
assert(near(passive.hiddenPixel.slice(0, 3), passive.nearHidden.slice(0, 3), 40), "a passive sketch under the solid is hidden by it (depth-tested)", passive);
await shot(page, "h-03-passive");

step("a right-click reaches passive sketch entities through the view's one ray cast (UX-B)");
const spots = await evaluateSettled(page, async (h) => {
  const m = await import(h);
  const at = (layer, p) => m.planeToClient(layer, [p])[0];
  return {
    edge: at("sk-face", [0, -20]),
    region: at("sk-face", [0, 10]),
    point: at("sk-face", [32, 10]),
    hidden: at("sk-under", [10, -20]),
  };
}, HARNESS);
for (const p of Object.values(spots)) {
  await page.mouse.click(p.x, p.y, { button: "right" });
  await page.waitForTimeout(150);
}
const menus = (await evaluateSettled(page, async (h) => (await import(h)).viewportLog(), HARNESS)).contextMenus.slice(-4).map((x) => x?.ref ?? null);
assert(menus[0] === "sline:sk-face:bottom", "right-click on a passive edge: sline:<feature>:<id>", menus);
assert(menus[1] === "region:sk-face:r1", "right-click inside a passive profile: its region", menus);
assert(menus[2] === "spoint:sk-face:pt", "right-click on a standalone point: spoint:<feature>:<id>", menus);
assert(!!menus[3]?.startsWith("face:plate:"), "right-click over a sketch the solid hides: the face in front, not the hidden sketch", menus);

step("the drag budget at 50 and 200 entities");
const budget = await evaluateSettled(page, async (h) => {
  const m = await import(h);
  await m.mount(document.body, { setup: "top", theme: "dark" });
  await m.dragBudget(50, 30);
  return [await m.dragBudget(50, 150, "update"), await m.dragBudget(200, 150, "update"), await m.dragBudget(200, 150, "render")];
}, HARNESS);
assert(budget[0].median < 2 && budget[0].p95 < 8, "50 entities: update median < 2 ms, p95 < 8 ms", budget[0]);
assert(budget[2].median < 2, "200 entities: render(scene) median < 2 ms (plan §3.11)", budget[2]);

// ---------------------------------------------------------------- joins at DPR 2

step("translucent curves have no beads at DPR 2");
const hi = await newPage(browser, { viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2, label: "dpr2" });
await hi.goto(url);
await hi.waitForLoadState("load");
const beads = await evaluateSettled(hi, async (h) => {
  const m = await import(h);
  await m.mount(document.body, { setup: "empty", theme: "dark" });
  await m.lookAtPlane([0, 0, 0], [0, 0, 1], [0, 1, 0]);
  return m.beadProbe();
}, HARNESS);
assert(beads.mitred.spread < 0.08 && beads.mitred.spread < beads.roundCaps.spread / 2, "a translucent ring varies < 8 % around (round caps: beads)", beads);
await hi.close();

await finish(browser, { appDrag, results, marker, dashes, themeSwap, idleDraws, passive: { picks: [passive.edgePick, passive.regionPick], menus }, budget, beads });
