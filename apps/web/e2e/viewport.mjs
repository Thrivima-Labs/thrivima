// E2E v2 (S1 Viewport; plan §3.14, §4.5).
// Local mode, M1: colour management, the lighting rig, Top view and Top
// sketch orientation, the corner triad clear of the sketch status, exact
// camera round trips, no drawing while idle, one canvas per view, one WebGL
// context across element-tab switches, theme repaint, selection lit amber
// (D-5), selected edges in --select at DPR 1 and 2, curved edges without
// beads, no transmission targets left behind, hover cleared on leave.
// Local mode, M2 (dev harness): a top-lit default part, the contact shadow,
// the backdrop grid, highlight styles that read apart (UX-F), a lit and
// outlined selected face, the selected-edge width probe (check 4), the
// dashed hidden pass, one hit per click and Alt+click candidates in depth
// order, pickable sources, right-click and right-drag (UX-B), box
// selection, occlusion-aware project (UX-E), connector triads (UX-F)
// and the origin planes.
// Server mode, M2 in the app: the first Extrude preview leaves the camera
// alone, the preview is shaded, a part picked in the Parts list lights up,
// hover and selection read apart, a right click leaves the camera alone.
// @e2e-modes: local server
// Usage: node e2e/viewport.mjs [url] [outDir]
import { args, assert, evaluateSettled, finish, launch, newPage, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();

// Every WebGL context the page creates, so live ones can be counted (§3.14 check 6).
await page.addInitScript(() => {
  const made = [];
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const ctx = get.call(this, type, ...rest);
    if (ctx && /^(webgl|webgl2|experimental-webgl)$/.test(type) && !made.includes(ctx)) made.push(ctx);
    return ctx;
  };
  window.__glContexts = () => ({ created: made.length, live: made.filter((c) => !c.isContextLost()).length });
  // Draw calls, for "a settled view draws nothing" (§3.14 check 5).
  let draws = 0;
  for (const proto of [WebGL2RenderingContext.prototype, WebGLRenderingContext.prototype]) {
    for (const fn of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced", "drawRangeElements"]) {
      const orig = proto[fn];
      if (orig) proto[fn] = function (...a) { draws++; return orig.apply(this, a); };
    }
  }
  window.__glDraws = () => draws;
});

const server = await shell.serverMode(url);
/** Results for the summary. */
const R = { mode: server ? "server" : "local" };

/** Calls a dev probe (src/viewport/dev/probe.ts) in a page (default: the main one). */
const probeOn = (p, name, ...a) => evaluateSettled(p, async ([n, x]) => (await import("/src/viewport/dev/probe.ts"))[n](...x), [name, a]);
const probe = (name, ...a) => probeOn(page, name, ...a);
const near = (got, want, tol) => Array.isArray(got) && want.every((w, i) => Math.abs(got[i] - w) <= tol);
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Hue of sRGB bytes, degrees. */
function hue([r, g, b]) {
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  if (!d) return 0;
  const h = max === r ? (g - b) / d : max === g ? 2 + (b - r) / d : 4 + (r - g) / d;
  return (h * 60 + 360) % 360;
}
/** CIELAB (D65) of sRGB bytes. */
function lab(px) {
  const [r, g, b] = px.slice(0, 3).map((v) => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const xyz = [(0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, 0.2126 * r + 0.7152 * g + 0.0722 * b, (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883];
  const [x, y, z] = xyz.map((t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116));
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
/** CIE76 colour difference. */
const deltaE = (a, b) => Math.hypot(...lab(a).map((v, i) => v - lab(b)[i]));
/** Plan D-5: a lit face of a selected body reads amber (hue 20–45°) and clearly differs from unselected. */
const isAmberOf = (before, after) => hue(after) >= 20 && hue(after) <= 45 && deltaE(before, after) >= 20;
const currentTheme = (p = page) => p.evaluate(() => (document.documentElement.dataset.theme === "light" ? "light" : "dark"));
async function setAppTheme(theme) {
  if ((await currentTheme()) === theme) return;
  await shell.chooseTheme(page, theme);
  await waitUntil(async () => (await currentTheme()) === theme, { message: `the ${theme} theme` });
  await page.waitForTimeout(300);
}

/** Screen directions of world +X and +Y from the origin, in CSS px (y down). */
async function axesOnScreen() {
  const [o, x, y] = await probe("project", [[0, 0, 0], [10, 0, 0], [0, 10, 0]]);
  return { x: [x.x - o.x, x.y - o.y], y: [y.x - o.x, y.y - o.y] };
}

if (!server) {
  step("sample document, Component");
  await shell.freshLocal(page, url);
  await shell.newFromSample(page);
  await shell.openElementTab(page, "Component");
  await vp.canvas(page).waitFor();
  await page.waitForTimeout(500);
  const canvases = await page.locator(".studio-view canvas").count();
  assert(canvases === 1, "exactly one canvas in .studio-view", canvases);
  const triad = await page.locator(".studio-view .vp-triad-label").allInnerTexts();
  assert(triad.join() === "X,Y,Z", "corner triad labelled X, Y and Z", triad);

  step("colour management and lighting rig");
  const steelblue = await probe("steelblueReadback");
  assert(near(steelblue, [70, 130, 180], 2), "unlit steelblue quad reads back (70, 130, 180) ± 2", steelblue);
  const bg = await probe("backgroundReadback");
  // The in-scene gradient is not tone mapped: its ends are the tokens (Graphite).
  assert(near(bg.top, rgb("#2a313c"), 3) && near(bg.bottom, rgb("#14181e"), 3), "background gradient ends are --viewport-top and --viewport-bottom", bg);
  const cam = await probe("camera");
  assert(cam.type === "PerspectiveCamera" && cam.fov === 30, "perspective camera at FOV 30", cam);
  assert(cam.toneMapping === 7 && cam.outputColorSpace === "srgb" && cam.clearAlpha === 1, "NeutralToneMapping, sRGB output, opaque clear", cam);
  const rig = await probe("sceneInventory");
  assert(rig.kinds.DirectionalLight === 3 && rig.kinds.HemisphereLight == null && rig.kinds.AxesHelper == null && rig.kinds.GridHelper == null, "key, fill and rim: no hemisphere light, no axes or grid helper", rig.kinds);
  assert(rig.lightParents.every((p) => p === "PerspectiveCamera") && rig.targetParents.every((p) => p === "PerspectiveCamera"), "key, fill and rim ride with the camera", rig);
  assert(rig.environment && rig.background === "srgb", "IBL environment and sRGB background texture", rig);

  step("Top view orientation");
  await vp.setView(page, "Top");
  const topView = await axesOnScreen();
  assert(topView.x[0] > 5 && Math.abs(topView.x[1]) < 1, "Top view: +X points right", topView);
  assert(topView.y[1] < -5 && Math.abs(topView.y[0]) < 1, "Top view: +Y points up", topView);
  await shot(page, "v1-top-view");

  step("Top sketch orientation");
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  const topSketch = await axesOnScreen();
  assert(topSketch.x[0] > 5 && Math.abs(topSketch.x[1]) < 1, "Top sketch: +X points right (PS-1, SK-2)", topSketch);
  assert(topSketch.y[1] < -5 && Math.abs(topSketch.y[0]) < 1, "Top sketch: +Y points up", topSketch);
  await page.waitForTimeout(300);
  /** The triad's box and the floating sketch status's, CSS px. */
  const triadAndStatus = () => page.evaluate(() => {
    const box = (e) => (e ? (({ top, bottom, left, right }) => ({ top, bottom, left, right }))(e.getBoundingClientRect()) : null);
    return {
      triad: box(document.querySelector(".studio-view .vp-triad")),
      status: box(document.querySelector(".studio-view .sketch-status:not(.sk-hosted)")),
      canvas: box(document.querySelector(".studio-view canvas")),
    };
  });
  const sketching = await triadAndStatus();
  const crosses = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  assert(sketching.triad && (!sketching.status || !crosses(sketching.triad, sketching.status)), "the corner triad clears the floating sketch status", sketching);
  await shot(page, "v2-top-sketch");
  await sk.finish(page);
  await page.waitForTimeout(300);
  const finished = await triadAndStatus();
  assert(finished.triad && Math.abs(finished.canvas.bottom - finished.triad.bottom - 4) <= 1, "after the sketch the triad is back in its corner", finished);

  step("no drawing while idle");
  // Nothing moves (the pointer rests on the toolbar): the view must not draw.
  await page.waitForTimeout(500);
  // The document's thumbnail (every 12 s, S4) draws a frame on purpose: a window it falls in is measured again.
  let d0 = 0, idleDraws = -1, idleTries = 0;
  for (; idleTries < 3; idleTries++) {
    const shots0 = await probe("thumbnails");
    d0 = await page.evaluate(() => window.__glDraws());
    await page.waitForTimeout(1000);
    idleDraws = (await page.evaluate(() => window.__glDraws())) - d0;
    if ((await probe("thumbnails")) === shots0) break;
  }
  assert(idleDraws === 0, "0 draw calls in a settled view over 1 s", { idleDraws, idleTries });
  await probe("cameraRoundTrip", [0, 0, 0, 200, -Math.PI / 4, 1], false);
  await page.waitForTimeout(200);
  const movedDraws = (await page.evaluate(() => window.__glDraws())) - d0;
  assert(movedDraws > 0, "a camera change draws a frame", movedDraws);

  step("camera round trip");
  const state = [1.5, -2.25, 3.125, 321.5, 2.5 + 4 * Math.PI, 1.1];
  const jump = await probe("cameraRoundTrip", state, false);
  const tween = await probe("cameraRoundTrip", [0.1, 0.2, 0.3, 123.456, -3 * Math.PI + 0.1, 0.7], true);
  assert(JSON.stringify(jump) === JSON.stringify(state), "setCamera then getCamera is exact", jump);
  assert(JSON.stringify(tween) === JSON.stringify([0.1, 0.2, 0.3, 123.456, -3 * Math.PI + 0.1, 0.7]), "an animated setCamera lands exactly", tween);

  step("one WebGL context across 20 element-tab switches");
  const before = await page.evaluate(() => window.__glContexts());
  let memBefore = null;
  for (let i = 0; i < 10; i++) {
    await shell.openElementTab(page, /enclosure\.scad/);
    // Its parts are evaluated and drawn each visit, so each switch uploads and frees geometry.
    await dt.scadUpToDate(page);
    await page.waitForTimeout(100);
    await shell.openElementTab(page, "Component");
    await page.locator(".studio-view canvas").first().waitFor();
    // Counted after one round trip: the Top views above drew orthographic
    // ("auto", D-6), and three keeps those shader variants until their
    // materials go, which the first switch does. Later switches must add nothing.
    if (i === 0) {
      await page.waitForTimeout(300);
      memBefore = await probe("memory");
    }
  }
  const contexts = await page.evaluate(() => window.__glContexts());
  assert(contexts.live <= 2 && contexts.created <= 2, "at most 2 WebGL contexts after 20 tab switches", { before, after: contexts });
  assert((await page.locator(".studio-view canvas").count()) === 1, "still exactly one canvas in .studio-view", await page.locator(".studio-view canvas").count());
  // The shared renderer outlives the views: each one must hand back what it uploaded.
  await page.waitForTimeout(300);
  const memAfter = await probe("memory");
  assert(JSON.stringify(memAfter) === JSON.stringify(memBefore), "no GPU objects left behind by 18 more tab switches", { before: memBefore, after: memAfter });

  step("theme repaint");
  // Live, from the header's theme menu (S4 W1), so the page and its canvas are kept.
  await shell.chooseTheme(page, "light");
  await waitUntil(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === "light", { message: "the light theme" });
  await page.waitForTimeout(300);
  const lightBg = await probe("backgroundReadback");
  assert(near(lightBg.top, rgb("#f4f6fa"), 3) && near(lightBg.bottom, rgb("#d1d8e2"), 3), "Paper background after a live theme switch", lightBg);
  await shot(page, "v3-light");
  await shell.chooseTheme(page, "dark");

  step("a selected body is lit amber (D-5): OpenSCAD sample");
  await shell.openElementTab(page, /enclosure\.scad/);
  await dt.scadUpToDate(page);
  const scadAmber = {};
  for (const theme of ["dark", "light"]) {
    await setAppTheme(theme);
    await vp.setView(page, "Iso");
    const cv = await vp.canvas(page).boundingBox();
    // Empty background clears the selection; the pointer then rests off the canvas (no hover).
    await page.mouse.click(cv.x + 12, cv.y + 12);
    await page.mouse.move(2, 450);
    await page.waitForTimeout(300);
    // The box's lit front wall and the top of its rim (steelblue in the sample).
    const at = await probe("project", [[32, 0, 13], [32, 1, 27]]);
    const before = await probe("pixels", at);
    await page.mouse.click(cv.x + at[0].x, cv.y + at[0].y);
    await page.mouse.move(2, 450);
    await page.waitForTimeout(300);
    const after = await probe("pixels", at);
    scadAmber[theme] = before.map((b, i) => ({ before: b, after: after[i], hue: Math.round(hue(after[i])), deltaE: Math.round(deltaE(b, after[i])) }));
    assert(before.every((b, i) => isAmberOf(b, after[i])), `${theme}: the selected steelblue box is lit amber (hue 20–45°, ΔE ≥ 20)`, scadAmber[theme]);
  }
  await setAppTheme("dark");
  await shot(page, "v3b-scad-selected");

  step("M3: a trackpad is noticed once and offered its preset (plan §2.6)");
  const tpBox = await vp.canvas(page).boundingBox();
  await page.mouse.move(tpBox.x + tpBox.width / 2, tpBox.y + tpBox.height / 2);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 3.5);
  const offer = page.getByText("Looks like a trackpad: switch navigation?");
  await offer.first().waitFor({ timeout: 4000 });
  await page.getByRole("button", { name: "Use trackpad" }).first().click();
  const pref = await waitUntil(async () => {
    const v = await page.evaluate(() => localStorage.getItem("graphicad.pref.nav"));
    return v === '"trackpad"' ? v : null;
  }, { timeout: 4000, message: "the Trackpad preset" }).catch(() => null);
  await page.waitForTimeout(400);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, 2.5);
  await page.waitForTimeout(500);
  R.trackpad = { pref, offers: await offer.count() };
  assert(pref === '"trackpad"', "the toast's action switches to the Trackpad preset", R.trackpad);
  assert(R.trackpad.offers <= 1, "it is offered once", R.trackpad);
  await page.evaluate(async () => (await import("/src/ui/commands/index.ts")).runCommand("nav.preset.graphicad"));

  step("hover is cleared when the pointer leaves the view");
  // The C1 contract on a real <Viewport> with a part under the pointer: local
  // Components have no solids, so the dev harness mounts one (on the
  // dashboard, where it is the only, hence active, view).
  await page.goto(`${url}#/`);
  await page.getByRole("button", { name: "New from sample" }).waitFor();
  const root = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
  await evaluateSettled(page, async ([stl]) => {
    const h = await import("/src/viewport/dev/harness.tsx");
    await h.mount(document.body, { stlUrl: stl, layout: "enclosure", inset: 80 });
  }, [`/@fs${root}/docs/design/rendering-prototype/box.stl`]);
  const hovers = () => page.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().hovers.slice());
  const [onPart] = await probe("project", [[32, 22, 12]]);
  const harnessBox = await page.locator(".vp-dev-harness canvas").first().boundingBox();
  await page.mouse.move(harnessBox.x + onPart.x, harnessBox.y + onPart.y, { steps: 4 });
  const hovered = await waitUntil(async () => {
    const hv = await hovers();
    return hv.length && hv.at(-1) ? hv : null;
  }, { message: "a hover hit on the part", timeout: 5000 }).catch(() => null);
  assert(hovered, "hovering the part reports a hit", hovered);
  await shot(page, "v4-hover");
  await page.mouse.move(20, 20, { steps: 4 });
  await page.waitForTimeout(300);
  const afterLeave = await hovers();
  assert(afterLeave.length > 0 && afterLeave.at(-1) === null, "onHover(null) after the pointer leaves", afterLeave.slice(-3));

  /** Updates the mounted harness in page `p`. */
  const harnessSet = (o, p = page) => p.evaluate(async (x) => (await import("/src/viewport/dev/harness.tsx")).harness().set(x), o);
  const edgeLines = (p = page) => p.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().edgeLines());
  /** The box's outer top rim (z = 27, the widest closed loop there) among the harness's kernel-style edges. */
  const topRim = (lines) => lines
    .filter((l) => l.body === "box" && l.points.every((v, i) => i % 3 !== 2 || Math.abs(v - 27) < 1e-3))
    .sort((a, b) => Math.max(...b.points.filter((_, i) => i % 3 === 0)) - Math.max(...a.points.filter((_, i) => i % 3 === 0)))[0];

  step("a selected CAD-satin body is lit amber (D-5)");
  const satinAmber = {};
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme, preset: "cad-satin", selected: [], hover: null });
    const at = await probe("project", [[32, 0, 13], [32, 1, 27]]);
    const before = await probe("pixels", at);
    await harnessSet({ selected: ["body:box"] });
    const after = await probe("pixels", at);
    satinAmber[theme] = before.map((b, i) => ({ before: b, after: after[i], hue: Math.round(hue(after[i])), deltaE: Math.round(deltaE(b, after[i])) }));
    assert(before.every((b, i) => isAmberOf(b, after[i])), `${theme}: the selected CAD-satin box is lit amber (hue 20–45°, ΔE ≥ 20)`, satinAmber[theme]);
  }
  await shot(page, "v5-satin-selected");

  step("a selected edge is drawn in --select over the model edge (DPR 1 and 2)");
  await harnessSet({ preset: null, edges: "brep", selected: [] });
  const rim = topRim(await edgeLines());
  assert(rim, "the harness has the box's top rim as a kernel edge", rim?.ref);
  await harnessSet({ selected: [rim.ref] });
  const page2 = await newPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, label: "dpr2" });
  // Onboarded, so the welcome dialog (a real modal) does not hide the page behind it.
  await shell.freshLocal(page2, url);
  // The harness mounts over the page, so only the app's load matters, not what a modal hides.
  await page2.getByText("New from sample").first().waitFor({ state: "attached" });
  await evaluateSettled(page2, async ([stl, sel]) => {
    const h = await import("/src/viewport/dev/harness.tsx");
    await h.mount(document.body, { stlUrl: stl, layout: "enclosure", edges: "brep", selected: sel, inset: 80 });
  }, [`/@fs${root}/docs/design/rendering-prototype/box.stl`, [rim.ref]]);
  const edgeSelect = {};
  for (const [dpr, p] of [[1, page], [2, page2]]) {
    for (const theme of ["dark", "light"]) {
      await harnessSet({ theme }, p);
      const want = await probeOn(p, "token", theme, "--select");
      // The middle of the rim's front run, where it is a silhouette over the box's lit wall.
      const at = await probeOn(p, "project", [[32, 0, 27], [20, 0, 27]]);
      const got = await probeOn(p, "closestTo", want, at, 3);
      edgeSelect[`dpr${dpr}-${theme}`] = { want, got };
      assert(got.every((g) => g.diff <= 12), `DPR ${dpr}, ${theme}: the selected edge shows --select (±12)`, edgeSelect[`dpr${dpr}-${theme}`]);
    }
  }
  await shot(page2, "v6-edge-selected-dpr2");

  step("curved edges are not beaded at DPR 2");
  // A $fn=48 boss ring seen from above: at the joints between its segments the
  // edge must be about as dark as along them. Overlapping round caps, blended
  // twice, made every joint 45–70% darker: a string of beads. Flat joins leave
  // a sliver of overlap on the inside of each turn, which can catch one MSAA
  // sample (up to about 17% darker at 1.25 px), so a bead is a joint more than
  // 25% darker than the segments beside it.
  const beads = {};
  for (const edges of ["mesh", "brep"]) {
    for (const theme of ["dark", "light"]) {
      await harnessSet({ theme, edges, selected: [] }, page2);
      await page2.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().handle().setCamera([8, 36, 7, 70, -0.53, 0.5], false));
      const ring = Array.from({ length: 96 }, (_, k) => [8 + 3 * Math.cos((k * Math.PI) / 48), 36 + 3 * Math.sin((k * Math.PI) / 48), 7]);
      const dark = await probeOn(page2, "darkestNear", await probeOn(page2, "project", ring), 1);
      // Joints are the even samples (the ring's vertices); compare each with its two neighbours.
      const ratios = [];
      for (let k = 0; k < 96; k += 2) ratios.push(dark[k] / ((dark[(k + 95) % 96] + dark[(k + 1) % 96]) / 2));
      const median = [...ratios].sort((a, b) => a - b)[24];
      const beaded = ratios.filter((r) => r < 0.75).length;
      beads[`${edges}-${theme}`] = { beaded, worst: Math.min(...ratios).toFixed(2), median: median.toFixed(2), within15: ratios.filter((r) => r >= 0.85).length };
      assert(beaded === 0 && median >= 0.95, `${edges} edges, ${theme}: no beads along a $fn=48 ring (joints as dark as the segments)`, beads[`${edges}-${theme}`]);
    }
  }
  await shot(page2, "v7-ring-dpr2");
  await page2.context().close();

  step("polycarbonate leaves no transmission target behind");
  await page.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().unmount());
  // The material board on a "high" GPU draws polycarbonate with transmission, whose target three never frees.
  const txMemory = [];
  for (let i = 0; i < 5; i++) {
    await evaluateSettled(page, async (stl) => {
      const h = await import("/src/viewport/dev/harness.tsx");
      await h.mount(document.body, { stlUrl: stl, layout: "swatches", tier: "high" });
    }, `/@fs${root}/docs/design/rendering-prototype/box.stl`);
    await page.waitForTimeout(300);
    txMemory.push(await probe("memory"));
    await page.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().unmount());
  }
  assert(txMemory.every((m) => JSON.stringify(m) === JSON.stringify(txMemory[0])), "5 mounts of a transmissive view hold the same GPU memory", txMemory);

  Object.assign(R, {
    canvases, triad, steelblue, bg, cam, rig, topView, topSketch, sketching, finished, idleDraws, movedDraws, contexts, memBefore, memAfter, lightBg,
    scadAmber, satinAmber, edgeSelect, beads, txMemory,
  });

  // ---------------------------------------------------------------- S1 M2 (local, dev harness)
  /** Relative luminance (linear Y) of sRGB bytes. */
  const lum = (px) => {
    const [r, g, b] = px.slice(0, 3).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const harness = (o, p = page) => evaluateSettled(p, async (x) => {
    const h = await import("/src/viewport/dev/harness.tsx");
    await h.mount(document.body, x);
  }, { stlUrl: "", inset: 80, ...o });
  const log = (key, p = page) => p.evaluate(async (k) => (await import("/src/viewport/dev/harness.tsx")).harness()[k].slice(), key);
  const handleCall = (fn, a, p = page) => p.evaluate(async ([f, x]) => (await import("/src/viewport/dev/harness.tsx")).harness().handle()[f](...x), [fn, a]);
  const settle = (ms = 350) => page.waitForTimeout(ms);
  /** Page coordinates of world points in the harness view. */
  async function onScreen(points, p = page) {
    const box = await p.locator(".vp-dev-harness canvas").first().boundingBox();
    return (await probeOn(p, "project", points)).map((s) => ({ x: box.x + s.x, y: box.y + s.y }));
  }
  // The plate (100 x 60 x 16 mm, a 24 mm hole at x = 22) seen in Iso: points on
  // its top face, its lit front face and its shaded right face.
  const TOP = [-25, 0, 16], FRONT = [-20, -30, 8], RIGHT = [50, 10, 8];

  step("M2: the default part is top-lit (Round 1 realism regression)");
  await harness({ layout: "plate", theme: "dark" });
  const realism = {};
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme, selected: [], hover: null, highlights: [], platePreset: "cad-satin", plateTint: null });
    await handleCall("setCamera", [[0, 0, 8, 400, -Math.PI / 4, Math.atan(Math.SQRT2)], false]);
    await settle();
    const [top, front, right] = await probe("pixels", await probe("project", [TOP, FRONT, RIGHT]));
    realism[theme] = { top: top.slice(0, 3), front: front.slice(0, 3), right: right.slice(0, 3), topFront: +(lum(top) / lum(front)).toFixed(3), topRight: +(lum(top) / lum(right)).toFixed(3) };
    assert(realism[theme].topFront >= 1.3, `${theme}: CAD satin is top-lit: top/front luminance ≥ 1.3 (prototype 1.42; Round 1 measured 1.15)`, realism[theme]);
    assert(realism[theme].topRight > realism[theme].topFront, `${theme}: the right face is the darkest`, realism[theme]);
    // A SCAD color("steelblue") top keeps its colour: the prototype reads (103, 174, 235).
    await harnessSet({ platePreset: "scad-color", plateTint: [70 / 255, 130 / 255, 180 / 255] });
    await settle();
    const [steel] = await probe("pixels", await probe("project", [TOP]));
    realism[`${theme}-steelblue`] = steel.slice(0, 3);
    assert(near(steel, [103, 174, 235], 14), `${theme}: a steelblue top reads the prototype's (103, 174, 235) ± 14`, steel);
    await harnessSet({ platePreset: "cad-satin", plateTint: null });
  }
  await shot(page, "m2-01-realism");

  step("M2: a cached contact shadow grounds the part (plan §3.7)");
  const shadow = {};
  // Just outside the plate's front edge, between grid lines, with and without the plate.
  const FLOOR = [[5, -33, 0], [35, -33, 0], [52, 15, 0]];
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme, hidden: [] });
    await settle();
    const at = await probe("project", FLOOR);
    const withPart = await probe("pixels", at);
    await harnessSet({ hidden: ["body:plate"] });
    await settle();
    const without = await probe("pixels", at);
    await harnessSet({ hidden: [] });
    const ratios = withPart.map((p, i) => +(lum(p) / lum(without[i])).toFixed(3));
    shadow[theme] = { withPart: withPart.map((p) => p.slice(0, 3)), without: without.map((p) => p.slice(0, 3)), ratios };
    assert(ratios.every((r) => r < 0.92), `${theme}: the floor beside the part is darker with the part there (contact shadow)`, shadow[theme]);
  }
  // Draws nothing while settled: the shadow is cached, not redrawn per frame.
  await settle(600);
  const sd0 = await page.evaluate(() => window.__glDraws());
  await page.waitForTimeout(800);
  shadow.idleDraws = (await page.evaluate(() => window.__glDraws())) - sd0;
  assert(shadow.idleDraws === 0, "0 draw calls in a settled view with a contact shadow", shadow.idleDraws);
  await shot(page, "m2-02-contact-shadow");

  step("M2: the grid is backdrop (no lines through a face on the ground) and fades out (plan §3.8)");
  const grid = {};
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme });
    // From below, the plate's bottom face lies on the grid plane.
    await handleCall("setCamera", [[0, 0, 0, 300, -Math.PI / 2, 2.6], false]);
    await settle();
    const row = Array.from({ length: 37 }, (_, k) => [-45 + k * 2.5, -20, 0]);
    const ys = (await probe("pixels", await probe("project", row))).map(lum);
    grid[`${theme}-under`] = +(Math.max(...ys) / Math.min(...ys)).toFixed(3);
    assert(grid[`${theme}-under`] < 1.06, `${theme}: no grid lines on a face lying on the ground (luminance spread across it < 6%)`, grid[`${theme}-under`]);
    // Grazing: far floor fades into the background (no hard edge where the grid ends).
    await handleCall("setCamera", [[0, 0, 8, 400, -Math.PI / 4, 1.5], false]);
    await settle();
    const far = await probe("pixels", [{ x: 400, y: 300 }, { x: 900, y: 300 }]);
    grid[`${theme}-far`] = far.map((p) => p.slice(0, 3));
  }
  await handleCall("setCamera", [[0, 0, 8, 400, -Math.PI / 4, Math.atan(Math.SQRT2)], false]);
  await shot(page, "m2-03-grid");

  step("M2/UX-F: highlight styles read apart from each other and from the part");
  const styles = {};
  const STYLES = ["select", "preselect", "select-2", "error", "preview-add"];
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme, highlights: [], selected: [], hover: null });
    await settle();
    const at = await probe("project", [TOP, FRONT]);
    const [base, baseFront] = await probe("pixels", at);
    const got = {};
    for (const st of STYLES) {
      await harnessSet({ highlights: [{ refs: ["face:plate:top", "face:plate:front"], style: st }] });
      await settle(150);
      const [t, f] = await probe("pixels", at);
      got[st] = { top: t.slice(0, 3), front: f.slice(0, 3), hue: Math.round(hue(t)), vsBase: Math.round(deltaE(base, t)), frontVsBase: Math.round(deltaE(baseFront, f)) };
    }
    await harnessSet({ highlights: [] });
    const pairs = {};
    for (let i = 0; i < STYLES.length; i++) for (let j = i + 1; j < STYLES.length; j++) pairs[`${STYLES[i]}/${STYLES[j]}`] = Math.round(deltaE(got[STYLES[i]].top, got[STYLES[j]].top));
    styles[theme] = { base: base.slice(0, 3), got, pairs };
    assert(STYLES.every((s) => got[s].vsBase >= 25 && got[s].frontVsBase >= 25), `${theme}: every style differs from the bare part by ΔE ≥ 25 (top and front faces)`, Object.fromEntries(STYLES.map((s) => [s, [got[s].vsBase, got[s].frontVsBase]])));
    assert(Object.values(pairs).every((d) => d >= 15), `${theme}: the styles differ from each other by ΔE ≥ 15`, pairs);
    assert(got.select.hue >= 20 && got.select.hue <= 45, `${theme}: a selected face reads amber (hue 20–45°)`, got.select);
  }

  step("M2: a selected face is lit amber and outlined; hover is lighter (plan §3.6)");
  const faceSel = {};
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme, selected: [], hover: null });
    await settle();
    const at = await probe("project", [TOP]);
    const [before] = await probe("pixels", at);
    await harnessSet({ hover: "face:plate:top" });
    await settle(150);
    const [hovered] = await probe("pixels", at);
    await harnessSet({ hover: null, selected: ["face:plate:top"] });
    await settle(150);
    const [selected] = await probe("pixels", at);
    // The outline runs along the back edge of the top face.
    const want = await probe("token", theme, "--select");
    const [outline] = await probe("closestTo", want, await probe("project", [[0, 30, 16]]), 4);
    faceSel[theme] = { before: before.slice(0, 3), hovered: hovered.slice(0, 3), selected: selected.slice(0, 3), hoverVsBase: Math.round(deltaE(before, hovered)), selVsBase: Math.round(deltaE(before, selected)), selVsHover: Math.round(deltaE(hovered, selected)), outline };
    assert(isAmberOf(before, selected), `${theme}: the selected face is lit amber (hue 20–45°, ΔE ≥ 20)`, faceSel[theme]);
    assert(faceSel[theme].hoverVsBase >= 20 && faceSel[theme].selVsHover >= 15, `${theme}: hover reads (ΔE ≥ 20 from the part) and differs from selection (ΔE ≥ 15)`, faceSel[theme]);
    assert(outline.diff <= 24, `${theme}: the selected face is outlined in --select`, outline);
  }
  await harnessSet({ theme: "dark" });
  await shot(page, "m2-04-face-selected");

  step("M2: selected-edge width ≥ 2.5 CSS px at DPR 1 and 2 (plan §3.14 check 4)");
  const edgeWidth = {};
  const page3 = await newPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, label: "dpr2-m2" });
  // Onboarded, and only the app's load matters: the harness mounts over the page.
  await shell.freshLocal(page3, url);
  await page3.getByText("New from sample").first().waitFor({ state: "attached" });
  await harness({ layout: "plate", theme: "dark" }, page3);
  for (const [dpr, p] of [[1, page], [2, page3]]) {
    for (const theme of ["dark", "light"]) {
      await harnessSet({ theme, selected: ["edge:plate:0"], hover: null }, p);
      await p.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().handle().setCamera([0, 0, 8, 400, -Math.PI / 4, Math.atan(Math.SQRT2)], false));
      await p.waitForTimeout(350);
      const want = await probeOn(p, "token", theme, "--select");
      const w = await probeOn(p, "lineWidthAcross", [-50, -30, 16], [50, -30, 16], want, theme, 48);
      edgeWidth[`dpr${dpr}-${theme}`] = w;
      assert(w.width >= 2.5, `DPR ${dpr}, ${theme}: a selected edge is at least 2.5 CSS px wide`, w);
    }
  }
  await shot(page3, "m2-05-edge-dpr2");
  await page3.context().close();

  step("M2: a selected edge behind the part stays findable (dashed hidden pass)");
  const hiddenEdge = {};
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme, selected: [] });
    await settle();
    // The bottom back edge (y = 30, z = 0) runs behind the plate in Iso.
    const along = await probe("project", Array.from({ length: 24 }, (_, k) => [-40 + k * 3.5, 30, 0]));
    const before = await probe("pixels", along);
    await harnessSet({ selected: ["edge:plate:6"] });
    await settle();
    const after = await probe("pixels", along);
    const tinted = before.filter((b, i) => deltaE(b, after[i]) >= 6).length;
    hiddenEdge[theme] = { tinted, of: along.length };
    assert(tinted >= 4, `${theme}: a selected edge hidden by the part still shows through, dashed and faint`, hiddenEdge[theme]);
  }
  await harnessSet({ selected: [] });

  step("M2: one click gives exactly one hit; Alt+click lists the candidates in depth order (C1)");
  const picking = {};
  await harnessSet({ theme: "dark", selected: [], hover: null });
  await settle();
  const [topPt] = await onScreen([[-5, 5, 16]]);
  const picks0 = (await log("picks")).length;
  await page.mouse.click(topPt.x, topPt.y);
  await settle();
  const picks1 = await log("picks");
  picking.click = picks1.slice(picks0);
  assert(picking.click.length === 1 && picking.click[0] === "face:plate:top", "one click on the top face: exactly one hit, the face", picking.click);
  const [edgePt] = await onScreen([[0, -30, 16]]);
  await page.mouse.click(edgePt.x, edgePt.y);
  await settle();
  picking.edge = (await log("picks")).at(-1);
  assert(picking.edge === "edge:plate:0", "a click on an edge picks the edge over the faces it bounds", picking.edge);
  await harnessSet({ originPlanes: "always", pickFilter: ["face", "edge", "body", "plane", "sketch-point"] });
  await settle();
  await page.keyboard.down("Alt");
  await page.mouse.click(topPt.x, topPt.y);
  await page.keyboard.up("Alt");
  await settle();
  picking.candidates = (await log("candidates")).at(-1) ?? [];
  const depths = picking.candidates.map((c) => c.depth);
  const refs = picking.candidates.map((c) => c.ref);
  assert(refs.includes("face:plate:top") && refs.includes("plane:top") && depths.every((d, i) => i === 0 || d >= depths[i - 1]), "Alt+click lists the face and the planes under it, nearest first", picking.candidates);
  assert(refs.indexOf("face:plate:top") < refs.indexOf("plane:top"), "the Top plane, under the plate, comes after the top face", refs);
  // A (passive sketch) point on the face, from a pickable source: smaller things win at the same depth.
  // The planes are out of the filter now: they stand in front of the plate's middle in Iso.
  await harnessSet({ originPlanes: "auto", pickFilter: ["face", "edge", "body", "sketch-point"], pickablePoint: [-5, 5, 16.01] });
  await settle();
  await page.mouse.click(topPt.x, topPt.y);
  await settle();
  picking.sketchPoint = (await log("picks")).at(-1);
  assert(picking.sketchPoint === "spoint:test:p1", "a sketch point drawn on a face is picked over the face (pickable sources join the ray cast)", picking.sketchPoint);
  await harnessSet({ pickFilter: ["face", "edge", "body"], pickablePoint: null });

  step("UX-B: right-click reports the topmost hit; right-drag orbits and opens no menu; clicks never move the camera");
  await settle();
  const cam0 = await handleCall("getCamera", []);
  const menus0 = (await log("contextMenus")).length;
  await page.mouse.move(topPt.x, topPt.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(topPt.x + 2, topPt.y + 1);
  await page.mouse.up({ button: "right" });
  await settle();
  const menus = await log("contextMenus");
  picking.menu = menus.slice(menus0);
  const cam1 = await handleCall("getCamera", []);
  assert(picking.menu.length === 1 && picking.menu[0].hit?.ref === "face:plate:top" && Math.abs(picking.menu[0].at.x - (topPt.x + 2)) <= 1, "a right click reports the face under it with client coordinates", picking.menu);
  assert(JSON.stringify(cam1) === JSON.stringify(cam0), "a right click does not move the camera", { cam0, cam1 });
  await page.mouse.click(40 + 100, 40 + 60);
  await settle();
  assert(JSON.stringify(await handleCall("getCamera", [])) === JSON.stringify(cam0), "a left click on empty space does not move the camera", cam0);
  await page.mouse.move(topPt.x, topPt.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(topPt.x + 40, topPt.y + 10, { steps: 6 });
  await page.mouse.up({ button: "right" });
  await settle();
  const cam2 = await handleCall("getCamera", []);
  assert((await log("contextMenus")).length === menus0 + 1, "a right drag opens no menu", (await log("contextMenus")).length - menus0);
  assert(cam2[4] !== cam0[4], "a right drag past the slop still orbits", { cam0, cam2 });
  await handleCall("setCamera", [[0, 0, 8, 400, -Math.PI / 4, Math.atan(Math.SQRT2)], false]);
  // Touch has no right button: a long press opens the menu, and lifting the finger is not a tap.
  await settle();
  const [touchPt] = await onScreen([[-5, 5, 16]]);
  const beforeTouch = { menus: (await log("contextMenus")).length, picks: (await log("picks")).length };
  await page.evaluate(async ([x, y]) => {
    const c = document.querySelector(".vp-dev-harness canvas");
    const ev = (type) => new PointerEvent(type, { pointerType: "touch", pointerId: 7, isPrimary: true, button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y, bubbles: true });
    c.dispatchEvent(ev("pointerdown"));
    await new Promise((r) => setTimeout(r, 700));
    c.dispatchEvent(ev("pointerup"));
  }, [touchPt.x, touchPt.y]);
  await settle();
  const touchMenus = (await log("contextMenus")).slice(beforeTouch.menus);
  picking.longPress = { menus: touchMenus, picks: (await log("picks")).length - beforeTouch.picks };
  assert(touchMenus.length === 1 && touchMenus[0].hit?.ref === "face:plate:top" && picking.longPress.picks === 0, "a touch long press opens the context menu on the face and picks nothing", picking.longPress);

  step("C1 onBoxSelect: window rightwards, crossing leftwards");
  // The Component's selection filter: faces and edges (a box takes faces).
  await harnessSet({ pickFilter: ["face", "edge"] });
  await settle();
  const corners = await onScreen([[-50, -30, 0], [50, -30, 0], [50, 30, 0], [-50, 30, 0], [-50, -30, 16], [50, -30, 16], [50, 30, 16], [-50, 30, 16]]);
  const xs = corners.map((c) => c.x), ys = corners.map((c) => c.y);
  const [x0, x1, y0, y1] = [Math.min(...xs) - 12, Math.max(...xs) + 12, Math.min(...ys) - 12, Math.max(...ys) + 12];
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 8 });
  const boxShown = await page.locator(".vp-box").isVisible();
  await page.mouse.up();
  await settle();
  picking.window = (await log("boxSelects")).at(-1);
  assert(boxShown, "the box is drawn while dragging", boxShown);
  assert(picking.window?.mode === "window" && ["face:plate:top", "face:plate:front", "face:plate:right"].every((r) => picking.window.refs.includes(r)) && !picking.window.refs.includes("face:plate:bottom"), "a window around the plate selects the faces turned to the camera", picking.window);
  await page.mouse.move(topPt.x + 30, topPt.y + 20);
  await page.mouse.down();
  await page.mouse.move(topPt.x - 10, topPt.y - 10, { steps: 6 });
  await page.mouse.up();
  await settle();
  picking.crossing = (await log("boxSelects")).at(-1);
  assert(picking.crossing?.mode === "crossing" && picking.crossing.refs.includes("face:plate:top") && !picking.crossing.refs.includes("face:plate:front"), "a small crossing box on the top face selects the face it touches", picking.crossing);
  assert(JSON.stringify(await handleCall("getCamera", [])) === JSON.stringify([0, 0, 8, 400, -Math.PI / 4, Math.atan(Math.SQRT2)]), "box selection does not move the camera", await handleCall("getCamera", []));
  // With bodies allowed, a window takes the whole part.
  await harnessSet({ pickFilter: ["face", "edge", "body"] });
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move(x1, y1, { steps: 8 });
  await page.mouse.up();
  await settle();
  picking.windowBodies = (await log("boxSelects")).at(-1);
  assert(picking.windowBodies?.mode === "window" && JSON.stringify(picking.windowBodies.refs) === JSON.stringify(["body:plate"]), "with bodies in the filter, a window around the part selects the body", picking.windowBodies);

  step("UX-E: project() knows when a body hides a point");
  const occl = await probe("projectOccluded", [[0, -10, 16], [-10, -10, 0], [0, -48, 0]]);
  picking.occlusion = occl;
  assert(occl[0].visible && !occl[0].occluded, "a point on the visible top face is visible", occl[0]);
  assert(!occl[1].visible && occl[1].occluded, "a point under the plate is occluded", occl[1]);
  assert(occl[2].visible && !occl[2].occluded, "a point on the floor in front of the plate is visible", occl[2]);

  step("UX-F: connectors are drawn as triads in their pick colours (the assembly's layer)");
  const connectors = {};
  const mateTriad = (origin, role) => ({ frame: { origin, x: [1, 0, 0], z: [0, 0, 1] }, role, pending: false, selected: false, error: false, label: role === "a" ? "First" : "Second", nudge: 0 });
  for (const theme of ["dark", "light"]) {
    await harnessSet({ theme, mateTriads: [mateTriad([-25, 0, 16], "a"), mateTriad([22, 0, 8], "b")] });
    await settle();
    const at = await probe("project", [[-25, 0, 16], [22, 0, 8]]);
    const sel = await probe("closestTo", await probe("token", theme, "--select"), [at[0]], 16);
    const sel2 = await probe("closestTo", await probe("token", theme, "--select-2"), [at[1]], 16);
    connectors[theme] = { select: sel[0], select2: sel2[0] };
    assert(sel[0].diff <= 24 && sel2[0].diff <= 24, `${theme}: the first pick's connector is amber and the second's magenta`, connectors[theme]);
  }
  await shot(page, "m2-06-connectors");
  await harnessSet({ mateTriads: [] });

  step("M2: origin planes in an empty view: labels, hover, pick, double-click (plan §3.8)");
  const planes = {};
  await harness({ layout: "empty", theme: "dark", pickFilter: ["face", "edge", "body", "plane"] });
  await settle(600);
  planes.labels = (await probe("planeLabels")).sort();
  assert(JSON.stringify(planes.labels) === JSON.stringify(["Front", "Right", "Top"]), "an empty view shows the Top, Front and Right planes with labels", planes.labels);
  // Between the 1 mm grid lines, inside the Top square only.
  const [onTop] = await onScreen([[18.5, 22.5, 0]]);
  await page.mouse.move(onTop.x, onTop.y, { steps: 3 });
  planes.hover = await waitUntil(async () => ((await log("hovers")).at(-1) === "plane:top" ? "plane:top" : null), { timeout: 4000, message: "a hover on the Top plane" }).catch(() => (null));
  assert(planes.hover === "plane:top", "hovering the Top plane reports plane:top", planes.hover);
  const fillAt = await probe("project", [[18.5, 22.5, 0]]);
  const fill0 = (await probe("pixels", fillAt))[0];
  await harnessSet({ hover: "plane:top" });
  await settle(200);
  const fill1 = (await probe("pixels", fillAt))[0];
  planes.hoverTint = { before: fill0.slice(0, 3), after: fill1.slice(0, 3), dE: Math.round(deltaE(fill0, fill1)) };
  assert(planes.hoverTint.dE >= 3, "a hovered plane is drawn in --preselect", planes.hoverTint);
  await page.mouse.click(onTop.x, onTop.y);
  await settle();
  planes.pick = (await log("picks")).at(-1);
  assert(planes.pick === "plane:top", "clicking the Top plane picks plane:top", planes.pick);
  await page.mouse.dblclick(onTop.x, onTop.y);
  await page.waitForTimeout(700);
  planes.afterDouble = await handleCall("getCamera", []);
  assert(planes.afterDouble[5] < 0.01, "double-clicking the Top plane looks normal to it", planes.afterDouble);
  await harnessSet({ hover: null });
  await shot(page, "m2-07-origin-planes");
  await page.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().unmount());

  // ---------------------------------------------------------------- S1 M3 and M4 (local, dev harness)
  const VIEW_ANGLES = {
    front: [-Math.PI / 2, Math.PI / 2], back: [Math.PI / 2, Math.PI / 2], left: [Math.PI, Math.PI / 2], right: [0, Math.PI / 2],
    top: [-Math.PI / 2, 0], bottom: [-Math.PI / 2, Math.PI], iso: [-Math.PI / 4, Math.atan(Math.SQRT2)],
  };
  const angleDiff = (a, b) => {
    const d = Math.abs(a - b) % (2 * Math.PI);
    return Math.min(d, 2 * Math.PI - d);
  };
  /** The camera state is looking along these turntable angles (theta is free at the poles). */
  const looksAlong = (st, [theta, phi], tol = 0.02) => Math.abs(st[5] - phi) < tol && (phi < tol || phi > Math.PI - tol || angleDiff(st[4], theta) < tol);
  const camState = async () => (await probe("camera")).state;
  /** Camera position from a C1 state [tx, ty, tz, r, theta, phi]. */
  const eyeOf = (st) => [st[0] + st[3] * Math.sin(st[5]) * Math.cos(st[4]), st[1] + st[3] * Math.sin(st[5]) * Math.sin(st[4]), st[2] + st[3] * Math.cos(st[5])];
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const blur = () => page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  const ISO_STATE = [0, 0, 8, 400, -Math.PI / 4, Math.atan(Math.SQRT2)];
  const nav = {};

  step("M3: the Views menu works from the keyboard and lists every item (plan §3.10)");
  await harness({ layout: "plate", theme: "dark", showViewControls: true, stlUrl: `/@fs${root}/docs/design/rendering-prototype/box.stl` });
  await settle(600);
  const viewsButton = page.getByRole("button", { name: "Views", exact: true });
  await viewsButton.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menu").first().waitFor();
  const menuNames = await page.evaluate(() => [...document.querySelectorAll("[role=menu] [role^=menuitem]")].map((e) => (e.querySelector(".ui-menu-label")?.textContent ?? e.textContent ?? "").trim()));
  nav.menu = menuNames;
  const wantItems = ["Front", "Back", "Left", "Right", "Top", "Bottom", "Isometric", "Fit", "Zoom to selection", "Normal to", "Projection", "Display", "Ambient occlusion", "Grid"];
  assert(wantItems.every((w) => menuNames.some((n) => n.startsWith(w))), "the Views menu has the views, Fit, Zoom to selection, Normal to, Projection, Display, Ambient occlusion and Grid", menuNames);
  // Arrow down to Top and choose it with Enter.
  for (let i = 0; i < 12; i++) {
    const focused = await page.evaluate(() => (document.activeElement?.textContent ?? "").trim());
    if (focused.startsWith("Top")) break;
    await page.keyboard.press("ArrowDown");
    // Radix moves the focus on the next task.
    await page.waitForTimeout(120);
  }
  await page.keyboard.press("Enter");
  await settle(600);
  const topCam = await probe("camera");
  nav.menuTop = { type: topCam.type, state: topCam.state };
  assert(topCam.type === "OrthographicCamera" && topCam.state[5] < 0.01, "Views ▸ Top from the keyboard: orthographic (auto), looking straight down", nav.menuTop);
  await shot(page, "m3-01-views-top");

  step("M3: the view shortcuts Shift+1..7, F, Shift+Z, N and O (plan §2.6)");
  await blur();
  const shortcuts = {};
  const KEYS = [["Shift+Digit1", "front"], ["Shift+Digit2", "back"], ["Shift+Digit3", "left"], ["Shift+Digit4", "right"], ["Shift+Digit5", "top"], ["Shift+Digit6", "bottom"], ["Shift+Digit7", "iso"]];
  for (const [key, view] of KEYS) {
    await page.keyboard.press(key);
    await settle(450);
    const st = await camState();
    shortcuts[key] = st.slice(4).map((v) => +v.toFixed(3));
    assert(looksAlong(st, VIEW_ANGLES[view]), `${key} looks from the ${view}`, { got: st.slice(4), want: VIEW_ANGLES[view] });
  }
  const chip = page.locator(".vp-view-row button[aria-keyshortcuts=O]");
  const chips = [await chip.innerText()];
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("o");
    chips.push(await chip.innerText());
  }
  shortcuts.O = chips;
  assert(JSON.stringify(chips) === JSON.stringify(["Auto", "Persp", "Ortho", "Auto"]), "O cycles the projection chip Auto → Persp → Ortho → Auto", chips);
  await handleCall("setCamera", [[0, 0, 8, 3000, -Math.PI / 4, Math.atan(Math.SQRT2)], false]);
  await page.keyboard.press("f");
  await settle(500);
  const fitted = await camState();
  assert(fitted[3] < 600, "F fits the plate (the orbit closes from 3000 mm)", fitted);
  const navCam0 = await camState();
  await page.keyboard.press("n");
  await settle(450);
  assert(JSON.stringify(await camState()) === JSON.stringify(navCam0), "N with nothing selected leaves the camera alone (disabled: \"Select a face first\")", await camState());
  await harnessSet({ selected: ["face:plate:front"] });
  await page.keyboard.press("n");
  await settle(500);
  const normal = await camState();
  shortcuts.N = normal.slice(4);
  assert(looksAlong(normal, VIEW_ANGLES.front, 0.03), "N looks straight at the selected front face", normal);
  await page.keyboard.press("Shift+Digit7");
  await settle(450);
  await page.keyboard.press("Shift+z");
  await settle(500);
  const zoomed = await camState();
  shortcuts.shiftZ = zoomed;
  assert(zoomed[3] < fitted[3] && Math.abs(zoomed[1] + 30) < 12, "Shift+Z frames the selected face (closer than Fit, centred on the front)", { zoomed, fitted });
  await harnessSet({ selected: [] });
  nav.shortcuts = shortcuts;

  step("M3: the view cube: hover a region, click an edge, drag to orbit, Home and the roll arrows (plan §3.10)");
  const cubeR = {};
  await page.keyboard.press("Shift+Digit1");
  await settle(500);
  const hb = await page.locator(".vp-dev-harness canvas").first().boundingBox();
  const cubeCentre = { x: hb.x + hb.width - 12 - 60, y: hb.y + 12 + 60 };
  // Seen from the front, the FRONT face fills the middle third; 26 px right is its right edge band.
  await page.mouse.move(cubeCentre.x, cubeCentre.y, { steps: 3 });
  await settle(150);
  cubeR.hoverFace = (await probe("viewState")).cubeHover;
  await page.mouse.move(cubeCentre.x + 26, cubeCentre.y, { steps: 3 });
  await settle(150);
  cubeR.hoverEdge = (await probe("viewState")).cubeHover;
  assert(JSON.stringify(cubeR.hoverFace) === "[0,-1,0]" && JSON.stringify(cubeR.hoverEdge) === "[1,-1,0]", "hover names the region under the pointer: the front face, then the front-right edge", cubeR);
  cubeR.cursor = await page.locator(".vp-dev-harness canvas").first().evaluate((e) => e.style.cursor);
  assert(cubeR.cursor === "pointer", "the pointer turns into a hand over the cube", cubeR.cursor);
  await page.screenshot({ path: `${args().out}/m3-02-cube-hover.png`, clip: { x: cubeCentre.x - 90, y: cubeCentre.y - 70, width: 180, height: 180 } });
  const picksBefore = (await log("picks")).length;
  await page.mouse.click(cubeCentre.x + 26, cubeCentre.y);
  await settle(500);
  const edgeView = await camState();
  cubeR.edgeClick = edgeView.slice(4);
  assert(looksAlong(edgeView, [-Math.PI / 4, Math.PI / 2], 0.03), "clicking the front-right edge looks along it (theta −45°, level)", cubeR.edgeClick);
  const th0 = edgeView[4];
  await page.mouse.move(cubeCentre.x, cubeCentre.y);
  await page.mouse.down();
  await page.mouse.move(cubeCentre.x + 40, cubeCentre.y + 10, { steps: 6 });
  await page.mouse.up();
  await settle(300);
  const dragged = await camState();
  cubeR.drag = { before: th0, after: dragged[4] };
  assert(Math.abs(dragged[4] - th0) > 0.2, "dragging on the cube orbits the view", cubeR.drag);
  assert((await log("picks")).length === picksBefore, "the cube never picks the model", (await log("picks")).length - picksBefore);
  await page.locator(".vp-dev-harness .vp-home").click();
  await settle(500);
  assert(looksAlong(await camState(), VIEW_ANGLES.iso), "Home goes back to the isometric view", await camState());
  await page.keyboard.press("Shift+Digit5");
  await settle(500);
  const roll = page.locator(".vp-dev-harness .vp-roll-cw");
  await roll.waitFor({ timeout: 3000 });
  const beforeRoll = await camState();
  await roll.click();
  await settle(500);
  const afterRoll = await camState();
  cubeR.roll = { before: beforeRoll[4], after: afterRoll[4] };
  assert(Math.abs(angleDiff(afterRoll[4], beforeRoll[4]) - Math.PI / 2) < 0.02 && afterRoll[5] < 0.01, "in Top, a roll arrow turns the view 90° and stays on Top", cubeR.roll);
  nav.cube = cubeR;

  step("M3: zoom to the surface under the cursor stops short of it (plan §3.9)");
  await page.mouse.move(5, 5);
  await handleCall("setCamera", [ISO_STATE, false]);
  await settle(300);
  const [topOnPage] = await onScreen([TOP]);
  await page.mouse.move(topOnPage.x, topOnPage.y);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -100);
  await settle(250);
  const [stillUnder] = await onScreen([TOP]);
  const zoomIn = await camState();
  nav.zoom = { drift: +Math.hypot(stillUnder.x - topOnPage.x, stillUnder.y - topOnPage.y).toFixed(2), radius: zoomIn[3], gap: +dist(eyeOf(zoomIn), TOP).toFixed(3) };
  assert(nav.zoom.drift < 2 && zoomIn[3] < 400, "the point under the cursor stays under it while zooming in", nav.zoom);
  for (let i = 0; i < 120; i++) await page.mouse.wheel(0, -200);
  await settle(250);
  const close = await camState();
  // The point the wheel zooms toward: the face under the cursor (Chrome reports whole pixels).
  const hbz = await page.locator(".vp-dev-harness canvas").first().boundingBox();
  const under = await probe("surfaceUnder", Math.round(topOnPage.x) - hbz.x, Math.round(topOnPage.y) - hbz.y);
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, -200);
  await settle(150);
  const held = await camState();
  nav.zoom.closest = under ? +dist(eyeOf(close), under).toFixed(3) : null;
  nav.zoom.height = +(eyeOf(close)[2] - 16).toFixed(3);
  assert(nav.zoom.closest >= 0.499 && nav.zoom.height > 0, "zooming never passes through the face: the camera stops 0.5 mm short of it along the view", nav.zoom);
  assert(held.every((v, i) => Math.abs(v - close[i]) < 1e-9), "and further wheel steps hold it there", { close, held });

  step("M3: orbit about the point under the cursor, with the pivot dot (plan §3.9)");
  await handleCall("setCamera", [ISO_STATE, false]);
  await settle(300);
  const [rightOnPage] = await onScreen([RIGHT]);
  await page.mouse.move(rightOnPage.x, rightOnPage.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(rightOnPage.x + 30, rightOnPage.y + 6, { steps: 4 });
  await page.mouse.move(rightOnPage.x + 70, rightOnPage.y + 14, { steps: 4 });
  await settle(100);
  const midDrag = await probe("viewState");
  const pivotDot = await page.locator(".vp-dev-harness .vp-pivot").evaluate((e) => ({ hidden: e.hidden, box: e.getBoundingClientRect().toJSON() }));
  const pivotNow = midDrag.pivot ? (await onScreen([midDrag.pivot]))[0] : null;
  await page.mouse.up({ button: "right" });
  await settle(200);
  const dotAfter = await page.locator(".vp-dev-harness .vp-pivot").evaluate((e) => e.hidden);
  nav.pivot = { world: midDrag.pivot, onScreen: pivotNow, pressedAt: rightOnPage, dot: pivotDot };
  assert(midDrag.pivot && dist(midDrag.pivot, RIGHT) < 6, "the orbit pivots on the right face, where the drag began", nav.pivot);
  assert(pivotNow && Math.hypot(pivotNow.x - rightOnPage.x, pivotNow.y - rightOnPage.y) < 3, "the pivot stays under where the drag began while everything turns about it", nav.pivot);
  assert(!pivotDot.hidden && Math.abs(pivotDot.box.x + pivotDot.box.width / 2 - rightOnPage.x) < 3 && pivotDot.box.width === 8, "an 8 px pivot dot marks it during the orbit", pivotDot);
  assert(dotAfter === true, "the dot goes when the orbit ends", dotAfter);

  step("M3: Alt-drag orbits and Alt+Shift-drag pans; Alt+click still lists candidates (plan §2.6)");
  await handleCall("setCamera", [ISO_STATE, false]);
  await settle(300);
  const boxes0 = (await log("boxSelects")).length;
  const empty = { x: hb.x + 140, y: hb.y + hb.height - 120 };
  const alt = async (keys, dx) => {
    for (const k of keys) await page.keyboard.down(k);
    await page.mouse.move(empty.x, empty.y);
    await page.mouse.down();
    await page.mouse.move(empty.x + dx / 2, empty.y + 8, { steps: 4 });
    await page.mouse.move(empty.x + dx, empty.y + 16, { steps: 4 });
    await page.mouse.up();
    for (const k of [...keys].reverse()) await page.keyboard.up(k);
    await settle(200);
    return camState();
  };
  const orbited = await alt(["Alt"], 80);
  const panned = await alt(["Alt", "Shift"], 80);
  nav.alt = { orbited, panned, boxes: (await log("boxSelects")).length - boxes0 };
  assert(angleDiff(orbited[4], ISO_STATE[4]) > 0.2, "Alt+left-drag orbits", orbited);
  assert(angleDiff(panned[4], orbited[4]) < 1e-6 && dist(panned, orbited) > 1, "Alt+Shift+left-drag pans (same angles, target moved)", { orbited, panned });
  assert(nav.alt.boxes === 0, "neither starts a box selection", nav.alt.boxes);

  step("M3: the canvas takes the keyboard: arrows orbit, Shift for 90°, Ctrl pans, + zooms (plan §3.9)");
  await handleCall("setCamera", [ISO_STATE, false]);
  const canvasEl = page.locator(".vp-dev-harness canvas").first();
  const label = await canvasEl.getAttribute("aria-label");
  await canvasEl.focus();
  await page.keyboard.press("ArrowLeft");
  await settle(300);
  const k1 = await camState();
  await page.keyboard.press("Shift+ArrowDown");
  await settle(450);
  const k2 = await camState();
  await page.keyboard.press("Control+ArrowRight");
  await settle(100);
  const k3 = await camState();
  await page.keyboard.press("+");
  await settle(300);
  const k4 = await camState();
  nav.keys = { label, k1: k1.slice(3), k2: k2.slice(3), k3: k3.slice(0, 3), k4: k4[3], focusRing: await canvasEl.evaluate((e) => getComputedStyle(e).outlineStyle) };
  assert(/Arrow keys orbit/.test(label ?? "") && (await canvasEl.getAttribute("tabindex")) === "0", "the canvas is focusable and says how to use it", label);
  assert(Math.abs(angleDiff(k1[4], ISO_STATE[4]) - Math.PI / 12) < 1e-6, "ArrowLeft orbits 15°", nav.keys);
  assert(Math.abs(k2[5] - Math.min(Math.PI - 1e-4, k1[5] + Math.PI / 2)) < 1e-6, "Shift+ArrowDown orbits 90°", nav.keys);
  assert(dist(k3, k2) > 1 && k3[4] === k2[4], "Ctrl+ArrowRight pans", nav.keys);
  assert(Math.abs(k4[3] - k3[3] * 0.8) < 1e-6, "+ zooms in", nav.keys);
  assert(nav.keys.focusRing === "solid", "the focused canvas shows a focus ring", nav.keys.focusRing);
  await blur();

  step("M3: touch: one finger orbits, two pan and pinch, double-tap fits, a tap picks (plan §2.6)");
  await handleCall("setCamera", [ISO_STATE, false]);
  await settle(300);
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i + 1, radiusX: 2, radiusY: 2, force: 1 })) });
  const t0 = await camState();
  await touch("touchStart", [[empty.x, empty.y]]);
  for (let k = 1; k <= 6; k++) await touch("touchMove", [[empty.x + k * 12, empty.y]]);
  await touch("touchEnd", []);
  await settle(200);
  const t1 = await camState();
  const c2 = { x: hb.x + hb.width / 2, y: hb.y + hb.height / 2 };
  await touch("touchStart", [[c2.x - 40, c2.y], [c2.x + 40, c2.y]]);
  for (let k = 1; k <= 6; k++) await touch("touchMove", [[c2.x - 40 - k * 15, c2.y], [c2.x + 40 + k * 15, c2.y]]);
  for (let k = 1; k <= 4; k++) await touch("touchMove", [[c2.x - 130, c2.y + k * 10], [c2.x + 130, c2.y + k * 10]]);
  await touch("touchEnd", []);
  await settle(200);
  const t2 = await camState();
  const picksT = (await log("picks")).length;
  const [topTap] = await onScreen([TOP]);
  await touch("touchStart", [[topTap.x, topTap.y]]);
  await touch("touchEnd", []);
  await settle(400);
  const tapPick = (await log("picks")).slice(picksT);
  await handleCall("setCamera", [[0, 0, 8, 3000, -Math.PI / 4, Math.atan(Math.SQRT2)], false]);
  await settle(200);
  for (let i = 0; i < 2; i++) {
    await touch("touchStart", [[empty.x, empty.y]]);
    await touch("touchEnd", []);
    await page.waitForTimeout(80);
  }
  await settle(500);
  const t3 = await camState();
  nav.touch = { orbit: [t0[4], t1[4]], pinch: [t1[3], t2[3]], pan: dist(t2, t1), tap: tapPick, doubleTap: t3[3] };
  assert(angleDiff(t1[4], t0[4]) > 0.2, "one finger orbits", nav.touch);
  assert(t2[3] < t1[3] * 0.8, "two fingers spreading zoom in", nav.touch);
  assert(tapPick.length === 1 && tapPick[0] === "face:plate:top", "a tap picks what is under it", nav.touch);
  assert(t3[3] < 600, "a double-tap fits", nav.touch);
  await cdp.detach();

  step("M3: reduced motion makes camera moves cuts (plan §3.9)");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("Shift+Digit5");
  const cut = await camState();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.keyboard.press("Shift+Digit1");
  const tweenCam = await camState();
  await settle(500);
  nav.reducedMotion = { cut: cut.slice(4), midTween: tweenCam.slice(4) };
  assert(cut[5] < 0.01, "with reduced motion, Top lands at once", nav.reducedMotion);
  assert(!looksAlong(tweenCam, VIEW_ANGLES.front), "without it, the view animates", nav.reducedMotion);

  step("M4: FAST frames draw no AO; still, AO fades in over three frames, then nothing is drawn (plan §3.12)");
  const aoR = {};
  // The sample enclosure: a box (x 0..64, y 0..44, z 0..27, 2 mm walls) has concave creases inside.
  await harnessSet({ layout: "enclosure", ao: true });
  await handleCall("setCamera", [[32, 22, 8, 200, -Math.PI / 4, 0.9], false]);
  await waitUntil(async () => ((await probe("viewState")).aoLevel === 2 ? true : null), { timeout: 15000, message: "the AO fade" });
  // Where the inner floor meets the back wall, and the plain outer right wall (no vents), open to the sky.
  const holeWall = Array.from({ length: 10 }, (_, k) => [10 + (k % 5) * 8, 41.6, k < 5 ? 2.4 : 3.5]);
  const flat = [[64, 22, 13], [64, 28, 9]];
  const aoOn = await probe("framePixels", await probe("project", [...holeWall, ...flat]));
  await harnessSet({ ao: false });
  await settle(200);
  const aoOff = await probe("framePixels", await probe("project", [...holeWall, ...flat]));
  const ratios = aoOn.map((p, i) => lum(p) / Math.max(1e-4, lum(aoOff[i])));
  aoR.hole = +Math.min(...ratios.slice(0, holeWall.length)).toFixed(3);
  aoR.flat = ratios.slice(holeWall.length).map((r) => +r.toFixed(3));
  assert(aoR.hole < 0.85, "AO darkens the inside crease of the box (≥ 15% at its deepest)", aoR);
  assert(aoR.flat.every((r) => r > 0.96), "and leaves an open flat face alone (within 4%)", aoR);
  await harnessSet({ ao: true });
  await waitUntil(async () => ((await probe("viewState")).aoLevel === 2 ? true : null), { timeout: 15000, message: "the AO fade again" });
  await page.waitForTimeout(300);
  const ad0 = await page.evaluate(() => window.__glDraws());
  await page.waitForTimeout(1000);
  aoR.idleDraws = (await page.evaluate(() => window.__glDraws())) - ad0;
  assert(aoR.idleDraws === 0, "0 draw calls in the second after the AO fade", aoR.idleDraws);
  const [holeOnPage] = await onScreen([[32, 22, 8]]);
  await page.mouse.move(holeOnPage.x, holeOnPage.y);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(holeOnPage.x + 30, holeOnPage.y, { steps: 5 });
  aoR.whileMoving = (await probe("viewState")).aoLevel;
  await page.mouse.up({ button: "right" });
  assert(aoR.whileMoving === -1, "no AO while the view moves (FAST path)", aoR.whileMoving);
  await shot(page, "m4-01-ao");
  await harnessSet({ ao: null, layout: "plate" });
  nav.ao = aoR;

  step("M4: a lost WebGL context comes back with its light, shadow and model (plan §3.12)");
  await handleCall("setCamera", [ISO_STATE, false]);
  await settle(300);
  const ctxAt = await probe("project", [TOP, FRONT, RIGHT, [5, -33, 0]]);
  const beforeLoss = await probe("framePixels", ctxAt);
  const loss = await probe("loseAndRestoreContext", 300);
  await settle(600);
  const afterLoss = await probe("framePixels", ctxAt);
  nav.contextLoss = { loss, before: beforeLoss.map((p) => p.slice(0, 3)), after: afterLoss.map((p) => p.slice(0, 3)), state: (await probe("viewState")).contextLost };
  assert(loss.lost && loss.restored && !nav.contextLoss.state, "the context is lost and restored", nav.contextLoss);
  assert(beforeLoss.every((p, i) => near(afterLoss[i], p.slice(0, 3), 4)), "the part, its lighting and its contact shadow look the same afterwards (±4)", nav.contextLoss);

  step("M4: instances of one part share GPU geometry (geometryKey, plan §3.12)");
  await harnessSet({ plateCopies: 1 });
  await settle(300);
  const one = await probe("memory");
  await harnessSet({ plateCopies: 4 });
  await settle(400);
  const four = await probe("memory");
  const st4 = await probe("viewState");
  nav.instances = { one, four, meshGeometries: st4.meshGeometries, bodies: st4.bodies };
  assert(st4.bodies === 4 && st4.meshGeometries === 1, "four instances draw one mesh geometry", nav.instances);
  assert(four.geometries - one.geometries <= 1, "and add no geometry on the GPU", nav.instances);
  await harnessSet({ plateCopies: 1 });
  await settle(300);

  step("M4: a thumbnail compiles nothing, allocates nothing and leaves the view as it was");
  await handleCall("setCamera", [ISO_STATE, false]);
  await settle(400);
  const thumbAt = await probe("project", [TOP, FRONT]);
  const memT0 = await probe("memory");
  const pxT0 = await probe("framePixels", thumbAt);
  const sizes = await page.evaluate(async () => {
    const h = (await import("/src/viewport/dev/harness.tsx")).harness().handle();
    const out = [];
    for (let i = 0; i < 5; i++) out.push((await h.captureThumbnail(480, 300)).size);
    return out;
  });
  await settle(200);
  const memT1 = await probe("memory");
  const pxT1 = await probe("framePixels", thumbAt);
  nav.thumbnail = { sizes, memT0, memT1 };
  assert(sizes.every((n) => n > 3000), "five thumbnails come back as pictures", sizes);
  assert(JSON.stringify(memT0) === JSON.stringify(memT1), "no new shader programs, textures or geometries", nav.thumbnail);
  assert(pxT0.every((p, i) => near(pxT1[i], p.slice(0, 3), 1)), "and the view is drawn exactly as before", { pxT0, pxT1 });
  await page.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().unmount());

  step("M4: DPR policy and the 60 fps guard (plan §3.12)");
  const pageG = await newPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, label: "dpr2-guard" });
  await shell.freshLocal(pageG, url);
  await pageG.getByText("New from sample").first().waitFor({ state: "attached" });
  await harness({ layout: "plate", theme: "dark" }, pageG);
  await pageG.waitForTimeout(500);
  const g0 = await probeOn(pageG, "viewState");
  const [gp] = await onScreen([[0, 0, 8]], pageG);
  await pageG.mouse.move(gp.x, gp.y);
  await pageG.mouse.down({ button: "right" });
  for (let k = 0; k < 50; k++) await pageG.mouse.move(gp.x + k * 4, gp.y + (k % 10), { steps: 1 });
  const g1 = await probeOn(pageG, "viewState");
  await pageG.mouse.up({ button: "right" });
  await pageG.waitForTimeout(1500);
  const g2 = await probeOn(pageG, "viewState");
  nav.guard = { atRest: g0.pixelRatio, whileDragging: { degraded: g1.degraded, pixelRatio: g1.pixelRatio }, afterStill: { degraded: g2.degraded, pixelRatio: g2.pixelRatio } };
  assert(g0.pixelRatio === 2, "a 1440 x 900 view on a DPR 2 screen draws at DPR 2", nav.guard);
  assert(!g1.degraded || g1.pixelRatio === 1, "when the guard trips (median frame > 20 ms) the view draws at DPR 1", nav.guard);
  assert(!g2.degraded && g2.pixelRatio === 2, "after a second of stillness it is back at DPR 2", nav.guard);
  await pageG.context().close();

  step("the opening frame follows a first result that grows or a canvas that settles, then never moves (plan §2.1)");
  // A tab's first result can be stale or partial (S4's fitOnOpen worked around it): one plate, then three.
  await harness({ layout: "plate", theme: "dark", plateCopies: 1 });
  await settle(300);
  const open0 = (await probe("camera")).state;
  await harnessSet({ plateCopies: 3 });
  await settle(300);
  const open1 = (await probe("camera")).state;
  // The plates span x -50 .. 270 (100 mm wide, 110 mm apart), y -30 .. 30, z 0 .. 16.
  const plateEnds = await probe("project", [[-50, -30, 0], [-50, 30, 16], [270, -30, 0], [270, 30, 16]]);
  // Hiding a part shrinks the content: the camera stays.
  await harnessSet({ hidden: ["body:plate2"] });
  await settle(300);
  const open2 = (await probe("camera")).state;
  // Docks and panes settling: the canvas ends up narrower than tall, so the width limits the frame.
  await page.setViewportSize({ width: 800, height: 900 });
  await settle(400);
  const open3 = (await probe("camera")).state;
  const narrowEnds = await probe("project", [[-50, -30, 0], [160, 30, 16]]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await settle(400);
  // Once the user turns the view it is theirs: more content arriving moves nothing.
  await page.evaluate(async () => (await import("/src/viewport/active.ts")).getActiveViewport().overlay().nav.orbitBy(40, 0));
  await settle(200);
  const open4 = (await probe("camera")).state;
  await harnessSet({ hidden: [], plateCopies: 5 });
  await settle(300);
  const open5 = (await probe("camera")).state;
  const differs = (a, b) => a.some((v, i) => Math.abs(v - b[i]) > 1e-6);
  nav.openingFrame = { open0, open1, open2, open3, open4, open5, plateEnds: plateEnds.map((p) => p.visible), narrowEnds: narrowEnds.map((p) => p.visible) };
  assert(differs(open0, open1) && plateEnds.every((p) => p.visible), "content that outgrows the opening frame is framed again, all of it in view", nav.openingFrame);
  assert(!differs(open1, open2), "hiding a part while the document opens moves nothing", nav.openingFrame);
  assert(differs(open2, open3) && narrowEnds.every((p) => p.visible), "a canvas that settles narrower is framed again", nav.openingFrame);
  assert(!differs(open4, open5), "after the user turns the view, new content never moves the camera", nav.openingFrame);
  await harnessSet({ plateCopies: 1 });

  step("M4 stretch: above 200 k triangles, hover picks on the GPU and agrees with the click's ray cast (plan §3.12)");
  await harness({ layout: "stress", stlUrl: `/@fs${root}/docs/design/rendering-prototype/box.stl`, inset: 80 });
  await settle(1500);
  nav.gpuPick = await page.evaluate(async () => {
    const probe = await import("/src/viewport/dev/probe.ts");
    const r = [...document.querySelectorAll("canvas")].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0].getBoundingClientRect();
    const out = { points: 0, hits: 0, same: 0, differ: [], cpu: [], gpu: [] };
    for (let i = 1; i < 8; i++) for (let j = 1; j < 6; j++) {
      const x = (r.width * i) / 8, y = (r.height * j) / 6;
      probe.pickAt(x, y, true);
      const c = probe.pickAt(x, y, false), g = probe.pickAt(x, y, true);
      out.points++;
      if (c.ref) {
        out.hits++;
        out.cpu.push(+c.ms.toFixed(2));
        out.gpu.push(+g.ms.toFixed(2));
      }
      if (c.ref === g.ref && (c.depth == null || Math.abs(c.depth - g.depth) <= 1e-3 * c.depth + 1e-3)) out.same++;
      else out.differ.push({ x, y, c, g });
    }
    return out;
  });
  assert(nav.gpuPick.hits >= 3 && nav.gpuPick.same === nav.gpuPick.points, "GPU hover picks name the same body at the same depth as the ray cast, everywhere", nav.gpuPick);

  Object.assign(R, { realism, shadow, grid, styles, faceSel, edgeWidth, hiddenEdge, picking, connectors, planes, nav });
} else {
  // ---------------------------------------------------------------- S1 M2 in the app (server mode, OCCT parts)
  const lum = (px) => {
    const [r, g, b] = px.slice(0, 3).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const sameCamera = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 1e-6);

  step("server: a new document, a rectangle on Top");
  await shell.register(page, url);
  R.docId = await shell.newDocument(page);
  await shell.waitLive(page);
  await vp.canvas(page).waitFor();
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-160, -90], [160, 90]);
  await sk.finish(page);
  await page.waitForTimeout(600);

  step("server: the first Extrude preview does not move the camera (plan §2.1)");
  const cam0 = (await probe("camera")).state;
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  // The Component previews once a value changes (a region pick alone shows none yet, on main too).
  await page.waitForTimeout(800);
  await ps.setParam(page, "depth", "20 mm");
  // The preview arrives from the server as a body.
  await waitUntil(async () => !!(await probe("modelBounds")), { timeout: 30000, message: "the extrude preview" });
  await page.waitForTimeout(800);
  const cam1 = (await probe("camera")).state;
  R.previewCamera = { cam0, cam1 };
  assert(sameCamera(cam0, cam1), "the first preview leaves the camera where it was", R.previewCamera);
  await shot(page, "s1-extrude-preview");

  step("server: the preview is shaded, not flat (Round 1 critic)");
  await vp.setView(page, "Iso");
  await page.waitForTimeout(500);
  const camIso = (await probe("camera")).state;
  const pb = await probe("modelBounds");
  const mid = (a, b) => (a + b) / 2;
  const [pTop, pFront] = await probe("project", [[mid(pb.min[0], pb.max[0]) - 0.2 * (pb.max[0] - pb.min[0]), mid(pb.min[1], pb.max[1]), pb.max[2]], [mid(pb.min[0], pb.max[0]) - 0.2 * (pb.max[0] - pb.min[0]), pb.min[1], mid(pb.min[2], pb.max[2])]]);
  const [cTop, cFront] = await probe("pixels", [pTop, pFront]);
  R.previewShading = { top: cTop.slice(0, 3), front: cFront.slice(0, 3), ratio: +(lum(cTop) / lum(cFront)).toFixed(3), topHue: Math.round(hue(cTop)) };
  assert(R.previewShading.ratio >= 1.15, "the preview's top and side faces differ in light (lit, ΔY ≥ 15%)", R.previewShading);
  assert(R.previewShading.topHue >= 90 && R.previewShading.topHue <= 180, "the preview reads green", R.previewShading);
  await shot(page, "s2-preview-iso");
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
  await page.waitForTimeout(500);
  const cam2 = (await probe("camera")).state;
  await vp.setView(page, "Iso");
  await page.waitForTimeout(400);

  step("server: a part selected from the Parts list is lit amber (plan §4.5 acceptance)");
  const b = await probe("modelBounds");
  const onTop = [mid(b.min[0], b.max[0]) - 0.25 * (b.max[0] - b.min[0]), mid(b.min[1], b.max[1]), b.max[2]];
  const onFront = [mid(b.min[0], b.max[0]) - 0.25 * (b.max[0] - b.min[0]), b.min[1], mid(b.min[2], b.max[2])];
  const at = await probe("project", [onTop, onFront]);
  await page.mouse.move(5, 450);
  await page.waitForTimeout(300);
  const before = await probe("pixels", at);
  // The row's mass: on main the name stops the click (it is an inline rename field), so the row's centre does not select.
  // S2's Parts list (.ps-part) first, else the older Bodies panel.
  const partRow = page.locator(".ps-parts .ps-part").first();
  const rowMass = partRow.locator(".ps-part-meta, .mono").last();
  await ((await rowMass.count()) ? rowMass : partRow).click();
  await page.mouse.move(5, 450);
  await page.waitForTimeout(500);
  const after = await probe("pixels", at);
  R.partsList = before.map((x, i) => ({ before: x.slice(0, 3), after: after[i].slice(0, 3), hue: Math.round(hue(after[i])), dE: Math.round(deltaE(x, after[i])) }));
  assert(before.every((x, i) => isAmberOf(x, after[i])), "clicking the part's row lights the body amber in the view", R.partsList);
  await shot(page, "s3-part-selected");
  // Clear the selection: empty space.
  const box = await vp.canvas(page).boundingBox();
  await page.mouse.click(box.x + 12, box.y + box.height - 40);
  await page.waitForTimeout(300);

  step("server: hovering and selecting a face read apart in the app (plan §3.6)");
  const cv = await vp.canvas(page).boundingBox();
  await page.mouse.move(cv.x + at[0].x, cv.y + at[0].y, { steps: 3 });
  await page.waitForTimeout(500);
  const [hovered] = await probe("pixels", [at[0]]);
  await page.mouse.click(cv.x + at[0].x, cv.y + at[0].y);
  await page.mouse.move(5, 450);
  await page.waitForTimeout(500);
  const [selected] = await probe("pixels", [at[0]]);
  R.appFace = { base: before[0].slice(0, 3), hovered: hovered.slice(0, 3), selected: selected.slice(0, 3), hoverVsBase: Math.round(deltaE(before[0], hovered)), selVsHover: Math.round(deltaE(hovered, selected)), selHue: Math.round(hue(selected)) };
  assert(R.appFace.hoverVsBase >= 20, "a hovered face stands out from the part (ΔE ≥ 20; Round 1: 1.02:1)", R.appFace);
  assert(isAmberOf(before[0], selected) && R.appFace.selVsHover >= 15, "a selected face is amber and differs from hover", R.appFace);
  await shot(page, "s4-face-selected");

  step("server: right-click on the part reports it and leaves the camera alone (UX-B)");
  const camR = (await probe("camera")).state;
  await page.mouse.click(cv.x + at[1].x, cv.y + at[1].y, { button: "right" });
  await page.waitForTimeout(400);
  const camR2 = (await probe("camera")).state;
  R.rightClickCamera = { camR, camR2 };
  assert(sameCamera(camR, camR2), "a right click on the part does not move the camera", R.rightClickCamera);
  await page.keyboard.press("Escape");
  R.cameraAfterDone = { camIso, cam2 };
  assert(sameCamera(camIso, cam2), "committing the extrude leaves the camera where the user put it", R.cameraAfterDone);

  step("server: Views ▸ Top is orthographic in auto, and the view shortcuts work in the Component (plan §3.10)");
  await vp.setView(page, "Top");
  const topCam = await probe("camera");
  await page.mouse.move(5, 450);
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  await page.keyboard.press("Shift+Digit1");
  await page.waitForTimeout(500);
  const frontCam = await probe("camera");
  await page.keyboard.press("Shift+Digit7");
  await page.waitForTimeout(500);
  const isoCam = await probe("camera");
  R.serverViews = { top: [topCam.type, topCam.state[5]], front: [frontCam.type, frontCam.state.slice(4)], iso: [isoCam.type, isoCam.state.slice(4)] };
  assert(topCam.type === "OrthographicCamera" && topCam.state[5] < 0.01, "Views ▸ Top: orthographic, straight down", R.serverViews);
  assert(frontCam.type === "OrthographicCamera" && Math.abs(frontCam.state[5] - Math.PI / 2) < 0.01, "Shift+1: Front, orthographic", R.serverViews);
  assert(isoCam.type === "PerspectiveCamera" && Math.abs(isoCam.state[5] - Math.atan(Math.SQRT2)) < 0.01, "Shift+7: Isometric, perspective", R.serverViews);
  await shot(page, "s5-views");

  step("server: key 2 picks vertices: hover and click a corner, measure it, never a hidden one (C1)");
  await page.keyboard.press("Shift+Digit7");
  await page.waitForTimeout(500);
  const vb = await probe("modelBounds");
  // In Iso the camera looks from +X, -Y, +Z: the front-right top corner faces it, the back-left bottom one is behind the part.
  const corners = { front: [vb.max[0], vb.min[1], vb.max[2]], left: [vb.min[0], vb.min[1], vb.max[2]], hidden: [vb.min[0], vb.max[1], vb.min[2]] };
  const [cFrontPx, cLeftPx, cHiddenPx] = await probe("project", [corners.front, corners.left, corners.hidden]);
  const vcv = await vp.canvas(page).boundingBox();
  await page.mouse.move(5, 450);
  await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined));
  await page.keyboard.press("Digit2");
  await page.waitForTimeout(200);
  // Nothing selected, so the status bar speaks of what is under the pointer.
  await page.mouse.click(vcv.x + 12, vcv.y + vcv.height - 40);
  // A few px off the corner: vertices are picked within a screen radius.
  await page.mouse.move(vcv.x + cFrontPx.x - 4, vcv.y + cFrontPx.y + 3, { steps: 3 });
  await page.waitForTimeout(400);
  const hoverSubject = await ps.statusSubject(page);
  const [markerHover] = await probe("pixels", [cFrontPx]);
  await shot(page, "s6-vertex-hover");
  // The corner behind the part: nothing to pick there.
  await page.mouse.move(vcv.x + cHiddenPx.x, vcv.y + cHiddenPx.y, { steps: 3 });
  await page.waitForTimeout(400);
  const hiddenSubject = await ps.statusSubject(page);
  await page.mouse.click(vcv.x + cFrontPx.x - 4, vcv.y + cFrontPx.y + 3);
  await page.mouse.move(5, 450);
  await page.waitForTimeout(500);
  const selSubject = await ps.statusSubject(page);
  const [markerSel] = await probe("pixels", [cFrontPx]);
  await shot(page, "s7-vertex-selected");
  // A second vertex with Shift: the distance between them.
  await page.keyboard.down("Shift");
  await page.mouse.click(vcv.x + cLeftPx.x + 3, vcv.y + cLeftPx.y + 2);
  await page.keyboard.up("Shift");
  await page.mouse.move(5, 450);
  await page.waitForTimeout(500);
  const twoSubject = await ps.statusSubject(page);
  await shot(page, "s8-two-vertices");
  const selTok = await probe("token", await currentTheme(), "--select");
  R.vertexPick = { hoverSubject, selSubject, twoSubject, hiddenSubject, markerHover: markerHover.slice(0, 3), markerSel: markerSel.slice(0, 3), select: selTok };
  assert(/^Vertex of Extrude/.test(hoverSubject), "hovering near a corner under the Vertex filter names the vertex", R.vertexPick);
  assert(deltaE(markerHover, [...(await probe("token", await currentTheme(), "--preselect")), 255]) < 25, "the hovered vertex is marked in --preselect", R.vertexPick);
  assert(/X\s+[-\d.]+ mm/.test(selSubject) && /Z\s+[-\d.]+ mm/.test(selSubject), "a selected vertex says where it is (X, Y, Z)", R.vertexPick);
  assert(/Distance/.test(twoSubject), "two vertices measure the distance between them", R.vertexPick);
  assert(!/^Vertex/.test(hiddenSubject), "a corner the part hides is not picked", R.vertexPick);
  assert(deltaE(markerSel, [...selTok, 255]) < 25, "the selected vertex is marked in --select", R.vertexPick);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Digit1");
}

await finish(browser, R);
