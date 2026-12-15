// Visual: S1 Viewport (plan §4.5 "Screenshots", M1 and M2 sets). Writes
//   $OUT/s1-viewport/NN-<name>-<theme>-<w>x<h>.png
// in Graphite and Paper:
//   01 sample enclosure, iso (local mode), and 01b a close-up at device pixel ratio 2
//   02 plate with a hole and a fillet, iso, grounded by the contact shadow (server mode; needs --server)
//   03 selection (plan §3.6, D-5): the sample's box selected in the app; a
//      CAD-satin box selected with its lid hovered (dev harness); a selected
//      and a hovered edge, cropped at DPR 2; M2 crops at DPR 3 of a hovered
//      face, a selected face and a selected edge; every highlight style and
//      connector triads (UX-F, dev harness)
//   06 empty Component with the origin planes and the grid
//   07 the grid at a grazing angle, and seen from below the ground (dev harness)
//   08 Top sketch with the corner triad (+X to the right)
//   09 extruded plate with its consumed sketch hidden, plus a passive sketch (server mode)
//   10 material swatches, every preset (dev harness)
//   13 the five display modes (crops; dev harness)
//   04 M3 view cube: an edge region hovered (crop), and the view after clicking a corner (OpenSCAD tab)
//   05 M3 Front view in "auto" projection: orthographic, no trapezoid (OpenSCAD tab)
//   15 M4 ambient occlusion off and on, idle (dev harness, forced on whatever the GPU)
//   16 M3 the Views menu open from the keyboard, and the orbit pivot dot mid-drag (OpenSCAD tab)
//   04, 05 and 16 are also taken at 1024 x 768.
//
//   node e2e/visual/s1-viewport.mjs <local-url> <out> [--server <url>] [--themes dark,light] [--only 01,10]
//
// The harness shots need this branch's src/viewport/dev/harness.tsx on the
// dev server; against an older build they are skipped, so the same script
// records the BEFORE set.
import { fileURLToPath } from "node:url";
import { evaluateSettled, newPage, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as vp from "../lib/viewport.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as sk from "../lib/sketch.mjs";
import * as dt from "../lib/datatabs.mjs";
import { capture, finishVisual, launchVisual, setSize, setTheme, SIZES, visualArgs } from "./common.mjs";

const { url, themes } = visualArgs({ stream: "s1-viewport" });
const flag = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
};
const serverUrl = flag("server");
const only = flag("only")?.split(",");
const want = (nn) => !only || only.includes(nn);
const root = fileURLToPath(new URL("../../../..", import.meta.url)).replace(/\/$/, "");
const STL = `/@fs${root}/docs/design/rendering-prototype/box.stl`;

const { browser, page } = await launchVisual();
const skipped = [];

/** Mounts the dev harness; false when this build has none (the BEFORE run). */
async function harness(opts) {
  try {
    await evaluateSettled(page, async (o) => {
      const h = await import("/src/viewport/dev/harness.tsx");
      await h.mount(document.body, o);
    }, { stlUrl: STL, ...opts });
    await page.waitForTimeout(1200);
    return true;
  } catch {
    return false;
  }
}
const harnessSet = (o) => page.evaluate(async (p) => (await import("/src/viewport/dev/harness.tsx")).harness().set(p), o);
const harnessUnmount = () => page.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness()?.unmount());

/** A fresh local document with the sample, in `theme`. */
async function sampleDocument(theme) {
  await shell.freshLocal(page, url);
  await setTheme(page, theme);
  await shell.newFromSample(page);
}

for (const theme of themes) {
  if (want("01")) {
    step(`01 sample enclosure (${theme})`);
    await sampleDocument(theme);
    await shell.openElementTab(page, /enclosure\.scad/);
    await dt.scadUpToDate(page);
    await vp.setView(page, "Iso");
    await page.mouse.move(2, 450);
    await capture(page, 1, "sample-enclosure-iso");

    // Edges, silhouettes and colour at DPR 2: the canvas only, on a second page.
    const hi = await newPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, label: `dpr2-${theme}` });
    await shell.freshLocal(hi, url);
    await setTheme(hi, theme);
    await shell.newFromSample(hi);
    await shell.openElementTab(hi, /enclosure\.scad/);
    await dt.scadUpToDate(hi);
    const c = await vp.canvasCenter(hi);
    // Zoom in toward the box's front corner.
    await hi.mouse.move(c.x - 120, c.y + 40);
    for (let i = 0; i < 6; i++) await hi.mouse.wheel(0, -120);
    await hi.waitForTimeout(600);
    await hi.mouse.move(2, 450);
    await capture(hi, 1, "b-close-dpr2", { clip: { x: c.x - c.width / 2, y: c.y - c.height / 2, width: c.width, height: c.height } });
    await hi.context().close();
  }

  if (want("03")) {
    step(`03 selection (${theme})`);
    await sampleDocument(theme);
    await shell.openElementTab(page, /enclosure\.scad/);
    await dt.scadUpToDate(page);
    await vp.setView(page, "Iso");
    // Click the box's front wall: the probe finds it on this branch, a fixed offset before it.
    const box = await vp.canvas(page).boundingBox();
    const wall = await page.evaluate(async () => (await import("/src/viewport/dev/probe.ts")).project([[32, 0, 13]])[0]).catch(() => null);
    if (wall) await page.mouse.click(box.x + wall.x, box.y + wall.y);
    else await vp.clickAt(page, -150, 120);
    await page.mouse.move(2, 450);
    await page.waitForTimeout(400);
    await capture(page, 3, "selection-body-scad");

    await shell.freshLocal(page, url);
    await setTheme(page, theme);
    if (!(await harness({ layout: "enclosure", theme, preset: "cad-satin", selected: ["body:box"], hover: "body:lid" }))) skipped.push(`03 (${theme}): no dev harness on this build`);
    else {
      await capture(page, 3, "selection-satin-body-hover-lid");
      await harnessUnmount();
      // Edges at DPR 2: the box's outer top rim selected, the lid's top rim hovered.
      const hi = await newPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, label: `dpr2-edges-${theme}` });
      await shell.freshLocal(hi, url);
      await setTheme(hi, theme);
      await evaluateSettled(hi, async (o) => {
        const h = await import("/src/viewport/dev/harness.tsx");
        await h.mount(document.body, o);
        const lines = h.harness().edgeLines();
        const rim = (body, z) => lines
          .filter((l) => l.body === body && l.points.every((v, i) => i % 3 !== 2 || Math.abs(v - z) < 1e-3))
          .sort((a, b) => Math.max(...b.points.filter((_, i) => i % 3 === 0)) - Math.max(...a.points.filter((_, i) => i % 3 === 0)))[0];
        h.harness().set({ selected: [rim("box", 27).ref], hover: rim("lid", 5).ref });
      }, { stlUrl: STL, layout: "enclosure", theme, edges: "brep" });
      await hi.waitForTimeout(1200);
      const [a] = await hi.evaluate(async () => (await import("/src/viewport/dev/probe.ts")).project([[48, 0, 27]]));
      await hi.mouse.move(2, 450);
      await capture(hi, 3, "selection-edges-dpr2", { clip: { x: a.x - 300, y: a.y - 200, width: 600, height: 400 } });
      await hi.context().close();
    }
  }

  if (want("03")) {
    step(`03 M2 highlight crops at DPR 3, styles and connectors (${theme})`);
    const hi = await newPage(browser, { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3, label: `dpr3-${theme}` });
    await shell.freshLocal(hi, url);
    await setTheme(hi, theme);
    const mounted = await evaluateSettled(hi, async (o) => {
      try {
        const h = await import("/src/viewport/dev/harness.tsx");
        await h.mount(document.body, o);
        h.harness().handle().setCamera([0, 0, 8, 330, -Math.PI / 4, Math.atan(Math.SQRT2)], false);
        return true;
      } catch {
        return false;
      }
    }, { stlUrl: "", layout: "plate", theme });
    if (!mounted) skipped.push(`03 M2 (${theme}): no dev harness on this build`);
    else {
      const crops = [
        ["face-hovered", { hover: "face:plate:top", selected: [] }],
        ["face-selected", { hover: null, selected: ["face:plate:top"] }],
        ["edge-selected", { hover: null, selected: ["edge:plate:0"] }],
      ];
      for (const [name, o] of crops) {
        await hi.evaluate(async (x) => (await import("/src/viewport/dev/harness.tsx")).harness().set(x), o);
        await hi.waitForTimeout(500);
        // The plate's front-left corner: the face, its outline and the front edge, at 3x.
        const [c] = await hi.evaluate(async () => (await import("/src/viewport/dev/probe.ts")).project([[-30, -30, 16]]));
        await capture(hi, 3, `m2-${name}-dpr3`, { clip: { x: c.x - 150, y: c.y - 110, width: 300, height: 220 } });
      }
      await hi.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().set({
        selected: [], hover: null,
        highlights: [
          { refs: ["face:plate:top"], style: "select" }, { refs: ["face:plate:front"], style: "select-2" },
          { refs: ["face:plate:right"], style: "error" }, { refs: ["face:plate:hole"], style: "preview-add" },
        ],
      }));
      await hi.waitForTimeout(500);
      await capture(hi, 3, "m2-styles", { clip: { x: 300, y: 150, width: 840, height: 600 } });
      // UX-F: a mate's first pick (amber) and second pick (magenta) with their connectors, and a hovered candidate.
      await hi.evaluate(async () => (await import("/src/viewport/dev/harness.tsx")).harness().set({
        highlights: [{ refs: ["face:plate:top"], style: "select" }, { refs: ["face:plate:hole"], style: "select-2" }],
        hover: "face:plate:front",
        connectors: [
          { id: "a", origin: [-25, 0, 16], z: [0, 0, 1], style: "select" },
          { id: "b", origin: [22, 0, 8], z: [0, 0, 1], style: "select-2" },
          { id: "c", origin: [-20, -30, 8], z: [0, -1, 0], style: "preselect" },
        ],
      }));
      await hi.waitForTimeout(500);
      await capture(hi, 3, "m2-mate-connectors", { clip: { x: 300, y: 150, width: 840, height: 600 } });
    }
    await hi.context().close();
  }

  if (want("07")) {
    step(`07 grid at a grazing angle and from below (${theme})`);
    await shell.freshLocal(page, url);
    await setTheme(page, theme);
    if (!(await harness({ layout: "plate", theme }))) skipped.push(`07 (${theme}): no dev harness on this build`);
    else {
      for (const [name, phi] of [["grid-grazing", 1.5], ["grid-below-ground", 2.0]]) {
        await page.evaluate(async (f) => (await import("/src/viewport/dev/harness.tsx")).harness().handle().setCamera([0, 0, 8, 420, -Math.PI / 4, f], false), phi);
        await page.waitForTimeout(600);
        await capture(page, 7, name);
      }
      await harnessUnmount();
    }
  }

  if (want("06") || want("08")) {
    step(`06 empty Component, 08 Top sketch (${theme})`);
    await shell.freshLocal(page, url);
    await setTheme(page, theme);
    await shell.newDocument(page);
    await vp.canvas(page).waitFor();
    await page.waitForTimeout(600);
    if (want("06")) await capture(page, 6, "empty-part-studio");
    if (want("08")) {
      await ps.sketchOnPlane(page, "Top");
      await sk.waitSketch(page);
      await sk.rect(page, [-180, -110], [140, 90]);
      await sk.circle(page, [-20, -10], [40, -10]);
      await page.mouse.move(2, 450);
      await page.waitForTimeout(300);
      await capture(page, 8, "top-sketch-triad");
    }
  }

  if (want("04") || want("05") || want("16")) {
    step(`04 view cube, 05 Front in auto, 16 Views menu and pivot (${theme})`);
    await sampleDocument(theme);
    await shell.openElementTab(page, /enclosure\.scad/);
    await dt.scadUpToDate(page);
    for (const size of [SIZES.desktop, SIZES.compact]) {
      await setSize(page, size);
      const box = await vp.canvas(page).boundingBox();
      const cube = { x: box.x + box.width - 12 - 60, y: box.y + 12 + 60 };
      if (want("04") || want("05")) {
        await vp.setView(page, "Front");
        await page.mouse.move(2, 450);
        await page.waitForTimeout(300);
        if (want("05")) await capture(page, 5, "front-auto-ortho");
        // Seen from the front, 26 px right of the cube's centre is its front-right edge.
        await page.mouse.move(cube.x + 26, cube.y, { steps: 3 });
        await page.waitForTimeout(300);
        if (want("04")) {
          await capture(page, 4, "cube-edge-hover", { clip: { x: cube.x - 120, y: cube.y - 70, width: 190, height: 200 } });
          // The front-right-top corner, from the front: up and to the right of the face.
          await page.mouse.click(cube.x + 26, cube.y - 26);
          await page.mouse.move(2, 450);
          await page.waitForTimeout(600);
          await capture(page, 4, "cube-corner-clicked");
        }
      }
      if (want("16")) {
        await vp.setView(page, "Iso");
        const views = page.getByRole("button", { name: "Views", exact: true }).first();
        await views.focus();
        await page.keyboard.press("Enter");
        await page.getByRole("menu").first().waitFor();
        await page.keyboard.press("ArrowDown");
        await page.waitForTimeout(300);
        await capture(page, 16, "views-menu");
        await page.keyboard.press("Escape");
        // Mid-orbit, the pivot dot sits where the drag began, on the box.
        const c = { x: box.x + box.width * 0.42, y: box.y + box.height * 0.55 };
        await page.mouse.move(c.x, c.y);
        await page.mouse.down({ button: "right" });
        await page.mouse.move(c.x + 60, c.y + 10, { steps: 8 });
        await page.waitForTimeout(200);
        await capture(page, 16, "orbit-pivot");
        await page.mouse.up({ button: "right" });
      }
    }
    await setSize(page, SIZES.desktop);
  }

  if (want("15")) {
    step(`15 ambient occlusion off and on (${theme})`);
    await shell.freshLocal(page, url);
    await setTheme(page, theme);
    if (!(await harness({ layout: "enclosure", theme, ao: false }))) skipped.push(`15 (${theme}): no dev harness on this build`);
    else {
      await capture(page, 15, "ao-off", { clip: { x: 300, y: 150, width: 840, height: 600 } });
      await harnessSet({ ao: true });
      // Software rendering: the occlusion pass takes a while, and fades in over three frames after it.
      await page.waitForFunction(async () => (await import("/src/viewport/dev/probe.ts")).viewState().aoLevel === 2, null, { timeout: 30000 }).catch(() => undefined);
      await page.waitForTimeout(300);
      await capture(page, 15, "ao-on", { clip: { x: 300, y: 150, width: 840, height: 600 } });
      await harnessUnmount();
    }
  }

  if (want("10") || want("13")) {
    step(`10 swatches, 13 display modes (${theme})`);
    // The dashboard, with onboarding done (it would cover the theme toggle).
    await shell.freshLocal(page, url);
    await setTheme(page, theme);
    // The board shows real transmission for polycarbonate, as a capable GPU draws it.
    if (!(await harness({ layout: "swatches", theme, tier: "high" }))) skipped.push(`10, 13 (${theme}): no dev harness on this build`);
    else {
      if (want("10")) await capture(page, 10, "material-swatches");
      if (want("13")) {
        await harnessSet({ layout: "enclosure", tier: null });
        for (const mode of ["shaded-edges", "shaded", "wireframe", "hidden-line", "xray"]) {
          await harnessSet({ displayMode: mode });
          await page.waitForTimeout(700);
          await capture(page, 13, `display-${mode}`, { clip: { x: 240, y: 110, width: 960, height: 680 } });
        }
      }
      await harnessUnmount();
    }
  }
}

if (want("02") || want("09")) {
  if (!serverUrl) skipped.push("02, 09: no --server URL");
  else {
    // The server document is built once, then shot in each theme.
    const sp = await newPage(browser, { viewport: { width: 1440, height: 900 }, label: "server", url: serverUrl });
    step("02 plate with a hole and a fillet");
    await shell.register(sp, serverUrl);
    await shell.newDocument(sp);
    await shell.waitLive(sp);
    await ps.sketchOnPlane(sp, "Top");
    await sk.waitSketch(sp);
    await sk.rect(sp, [-200, -120], [200, 120]);
    await sk.circle(sp, [0, 0], [60, 0]);
    await sk.finish(sp);
    await ps.startFeature(sp, "Extrude");
    await vp.clickAt(sp, -150, 0);
    await ps.dialogDone(sp);
    await ps.bodies(sp, { atLeast: 1 });
    await vp.setView(sp, "Iso");
    // Today the dialog still narrows the canvas (PS-6): find the edge after it opens.
    await ps.startFeature(sp, "Fillet");
    // The front top edge, from the part's bounds.
    const edge = await sp.evaluate(async () => {
      const p = await import("/src/viewport/dev/probe.ts").catch(() => null);
      const b = p?.modelBounds();
      if (!b) return null;
      return p.project([[b.min[0] + 0.3 * (b.max[0] - b.min[0]), b.min[1], b.max[2]]])[0];
    });
    const box = await vp.canvas(sp).boundingBox();
    if (edge) await sp.mouse.click(box.x + edge.x, box.y + edge.y);
    else skipped.push("02: no probe on this build, fillet skipped");
    await sp.waitForTimeout(400);
    await ps.dialogDone(sp);
    await ps.waitIdle(sp);
    for (const theme of themes) {
      await setTheme(sp, theme);
      await shell.waitLive(sp);
      await ps.waitIdle(sp);
      // The consumed sketch would draw over the part; switching theme reloads the page, which shows it again.
      await sp.getByTitle("Hide sketch").first().click().catch(() => undefined);
      await vp.setView(sp, "Iso");
      await sp.mouse.move(2, 450);
      if (want("02")) await capture(sp, 2, "plate-fillet-hole-iso");
    }
    if (want("09")) {
      step("09 extruded plate, consumed sketch hidden, a passive sketch shown");
      // A second sketch on Front, left visible: a passive sketch over and behind the part.
      await ps.sketchOnPlane(sp, "Front");
      await sk.waitSketch(sp);
      await sk.rect(sp, [-260, -60], [-40, 160]);
      await sk.finish(sp);
      await ps.waitIdle(sp);
      for (const theme of themes) {
        await setTheme(sp, theme);
        await shell.waitLive(sp);
        await ps.waitIdle(sp);
        // The Component hides a consumed sketch itself (PS-12); Sketch 2 is used by nothing and stays shown.
        await vp.setView(sp, "Iso");
        await sp.mouse.move(2, 450);
        await capture(sp, 9, "plate-passive-sketch");
      }
    }
  }
}

await finishVisual(browser, { skipped });
