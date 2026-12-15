// @e2e-modes: local server
// E2E for the advanced sketch tools (S3b, Round 3): polygon, centre and
// 3-point rectangles, slots, 3-point and tangent arcs, offset, extend,
// split, linear and circular patterns (made, then edited from the context
// menu), construction mode, and the Sketch settings panel. Each tool is
// drawn with the pointer (and typed values where it takes them); the sketch
// is finished and, in server mode, extruded, so the server accepts what the
// tools make.
//
// Round 4 adds the freeform curves in a second sketch: an ellipse with typed
// radii, a closed spline through points, a control-point spline (its control
// polygon shown while selected) and an elliptical arc. In server mode they
// are extruded through the ops API and the regenerate API's volume is
// checked against the regions gc-sketch finds (the WASM build, run here).
// Usage: node e2e/sketchtools.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import { initSync, sketch_regions } from "../../../packages/wasm/pkg/gc_wasm.js";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();

/** Regions the status bar counts. */
async function regions() {
  const t = await page.locator(".sketch-status .sk-status-regions").first().innerText().catch(() => "");
  const m = t.match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}
const dof = async () => {
  const t = await sk.sketchStatus(page);
  if (/Fully defined/.test(t)) return 0;
  const m = t.match(/(\d+) (?:DOF|degrees? of freedom)/);
  return m ? Number(m[1]) : null;
};
const statusText = () => sk.sketchStatus(page);
async function move(dx, dy) {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + dx, c.y + dy, { steps: 4 });
  await page.waitForTimeout(120);
}
async function key(k) {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
}
/** Typing into the readout: digits open it, Tab moves on, Enter applies. */
async function type(...values) {
  for (let i = 0; i < values.length; i++) {
    if (i) await page.keyboard.press("Tab");
    await page.keyboard.type(String(values[i]));
  }
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
}
const toolPressed = (label) => sk.toolbar(page).getByRole("button", { name: label, exact: true }).first().getAttribute("aria-pressed");

/** The local document's stored sketches (local mode keeps it in localStorage). */
async function storedSketch(docId) {
  return page.evaluate((id) => {
    const raw = localStorage.getItem(`graphicad.local.${id}`);
    const doc = raw ? JSON.parse(raw).doc : null;
    for (const tab of Object.values(doc?.tabs ?? {})) {
      for (const f of Object.values(tab.kind?.features ?? {})) {
        if (f.kind === "sketch") return { sketch: f.params.geometry?.v ?? null, construction: f.params.construction?.v ?? [] };
      }
    }
    return null;
  }, docId);
}

step("new document, sketch on Top");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);

// ---------------------------------------------------------------- toolbar
step("the toolbar holds the new tools in tidy groups");
const tb = sk.toolbar(page);
const splitMenus = await tb.getByRole("button", { name: /More .* tools/ }).count();
assert(splitMenus >= 4, "Rectangle, Arc, Slot and Pattern are split buttons with a list of their variants", splitMenus);
await shot(page, "st01-toolbar");
await tb.getByRole("button", { name: "More rectangle tools" }).first().click();
const rectMenu = await page.getByRole("menu").first().innerText();
assert(/Centre rectangle/.test(rectMenu) && /3-point rectangle/.test(rectMenu), "the Rectangle list offers the centre and 3-point rectangles", rectMenu);
await shot(page, "st02-rectangle-menu");
await page.keyboard.press("Escape");

// ---------------------------------------------------------------- polygon
step("polygon: a hexagon from its centre and a corner");
const r0 = await regions();
await key("g");
assert((await page.locator(".sk-tool-options").count()) === 1, "Polygon shows its options (sides, inscribed or circumscribed)");
await sk.click(page, [-400, -170]);
await move(-350, -170);
await shot(page, "st03-polygon-preview");
await sk.click(page, [-350, -170]);
assert((await regions()) === r0 + 1, "the hexagon makes one region", { before: r0, after: await regions() });

// ---------------------------------------------------------------- rectangles
step("centre rectangle, typed 16 × 10");
await key("Alt+r");
await sk.click(page, [-260, -170]);
await move(-230, -150);
await page.keyboard.type("16");
await shot(page, "st04-center-rect-typing");
await page.keyboard.press("Tab");
await page.keyboard.type("10");
await page.keyboard.press("Enter");
await page.waitForTimeout(300);
const dims = await sk.dimLabels(page);
assert(dims.some((d) => /^16(\.0+)? mm/.test(d)) && dims.some((d) => /^10(\.0+)? mm/.test(d)), "the typed width and height are driving dimensions", dims);
assert((await regions()) === r0 + 2, "the centre rectangle makes a region");

step("3-point rectangle at an angle");
await key("Alt+Digit3");
await sk.click(page, [-175, -195], [-115, -215]);
await move(-105, -160);
await shot(page, "st05-3pt-rect-preview");
await sk.click(page, [-105, -160]);
assert((await regions()) === r0 + 3, "the 3-point rectangle makes a region");

// ---------------------------------------------------------------- slots
step("slot: two centres, then a typed width");
await key("k");
await sk.click(page, [-30, -170], [60, -170]);
await move(60, -150);
await shot(page, "st06-slot-preview");
await type(8);
assert((await regions()) === r0 + 4, "the slot makes a region");

step("arc slot: centre, start, end, width");
await key("Alt+k");
await sk.click(page, [250, -100], [320, -100], [250, -170]);
await move(330, -100);
await shot(page, "st07-arc-slot-preview");
await sk.click(page, [332, -100]);
assert((await regions()) === r0 + 5, "the arc slot makes a region");
const st1 = await statusText();
assert(!/[Oo]ver-defined|redundant|conflict/.test(st1), "nothing is over-defined or redundant after the shapes", st1);

// ---------------------------------------------------------------- arcs
step("3-point arc, its direction following the pointer");
await key("Alt+a");
await sk.click(page, [-400, 20], [-330, 20]);
await move(-365, -5);
await shot(page, "st08-3pt-arc-preview");
await sk.click(page, [-365, -5]);

step("tangent arc off the end of a line");
await sk.tool(page, "line");
await sk.click(page, [-260, 40], [-200, 40]);
await key("Escape");
await key("j");
await sk.click(page, [-200, 40]);
await move(-160, 0);
await shot(page, "st09-tangent-arc-preview");
await sk.click(page, [-160, 0]);
const st2 = await statusText();
assert(!/redundant|[Oo]ver-defined/.test(st2), "the tangent arc is not flagged redundant", st2);
assert((await sk.glyphCount(page, "Tangent")) >= 1, "a Tangent symbol shows where the arc leaves the line");

// ---------------------------------------------------------------- extend and split
step("extend a line to a wall");
await sk.tool(page, "line");
await sk.click(page, [-60, 80], [-10, 80]);
await key("Escape");
await sk.click(page, [40, 30], [40, 130]);
await key("Escape");
await key("x");
await move(-15, 80);
await shot(page, "st10-extend-preview");
await sk.click(page, [-15, 80]);
const afterExtend = await regions();

step("split the wall where the line meets it");
const dofSplit = await dof();
await key("b");
await move(40, 80);
await shot(page, "st11-split-preview");
await sk.click(page, [40, 80]);
const dofAfter = await dof();
// The extended line's end already sits on the wall: the two pieces meet there (a T-junction), so nothing new is free.
assert(dofAfter === dofSplit, "splitting where a line ends on the wall makes a T-junction at that point, with no new freedom", { before: dofSplit, after: dofAfter });
assert(!/redundant|[Oo]ver-defined/.test(await statusText()), "the split is not redundant");
await key("Escape");

// ---------------------------------------------------------------- offset
step("offset the hexagon outwards");
const rOff = await regions();
await key("Shift+O");
// Pick the hexagon's lower edge, then set the distance with the pointer.
await sk.click(page, [-400, -127]);
await move(-400, -110);
await shot(page, "st12-offset-preview");
await sk.click(page, [-400, -110]);
assert((await regions()) >= rOff + 1, "the offset makes a new region (the ring round the hexagon)", { before: rOff, after: await regions() });
await key("Escape");

// ---------------------------------------------------------------- patterns
step("linear pattern of a circle");
await sk.circle(page, [150, 150], [166, 150]);
await key("s");
await sk.click(page, [166, 150]);
await key("i");
const panel = page.getByRole("dialog", { name: "Linear pattern" });
await panel.waitFor({ timeout: 5000 });
await panel.getByRole("textbox", { name: "Direction count" }).fill("4");
await panel.getByRole("textbox", { name: "Direction spacing" }).fill("8");
await page.waitForTimeout(300);
await shot(page, "st13-linear-pattern-panel");
await panel.getByRole("button", { name: "Done", exact: true }).click();
await panel.waitFor({ state: "hidden" });
const rPat = await regions();
assert(rPat >= afterExtend + 4, "the pattern made 3 copies (4 circles)", { regions: rPat });
const spacingDim = (await sk.dimLabels(page)).length;
assert(spacingDim > 0, "the spacing shows as a dimension");

step("edit the pattern from the context menu: 6 copies");
const c = await canvasCenter(page);
await key("s");
await page.mouse.click(c.x + 166, c.y + 150, { button: "right" });
const menu = page.getByRole("menu").first();
await menu.waitFor();
const menuText = await menu.innerText();
assert(/Edit pattern/.test(menuText) && /Linear pattern · 4 ×/.test(menuText), "a pattern's original offers Edit pattern, with a summary", menuText);
await shot(page, "st14-pattern-menu");
await menu.getByRole("menuitem", { name: /Edit pattern/ }).click();
const edit = page.getByRole("dialog", { name: "Edit linear pattern" });
await edit.waitFor({ timeout: 5000 });
await edit.getByRole("textbox", { name: "Direction count" }).fill("6");
await page.waitForTimeout(300);
await shot(page, "st15-pattern-edit");
await edit.getByRole("button", { name: "Done", exact: true }).click();
await edit.waitFor({ state: "hidden" });
await waitUntil(async () => (await regions()) === rPat + 2, { timeout: 5000, message: "two more circles" }).catch(() => {});
assert((await regions()) === rPat + 2, "the pattern was made again with 6 circles", { before: rPat, after: await regions() });

step("circular pattern round a point");
const angleDimsBefore = (await sk.dimLabels(page)).filter((d) => /°/.test(d)).length;
await sk.tool(page, "point");
await sk.click(page, [-250, 250]);
await sk.circle(page, [-250, 190], [-236, 190]);
await key("s");
await sk.click(page, [-236, 190]);
await page.keyboard.down("Shift");
await sk.click(page, [-250, 250]);
await page.keyboard.up("Shift");
await key("Alt+i");
const circ = page.getByRole("dialog", { name: "Circular pattern" });
await circ.waitFor({ timeout: 5000 });
await circ.getByRole("textbox", { name: "Count" }).fill("5");
await page.waitForTimeout(300);
await shot(page, "st16-circular-pattern");
const rCirc = await regions();
await circ.getByRole("button", { name: "Done", exact: true }).click();
await circ.waitFor({ state: "hidden" });
assert((await regions()) === rCirc + 4, "the circular pattern made 4 copies", { before: rCirc, after: await regions() });
const angleDims = (await sk.dimLabels(page)).filter((d) => /°/.test(d));
assert(angleDims.length === angleDimsBefore + 1 && angleDims.some((d) => /^72(\.0+)?°/.test(d)), "the pattern's step shows as one angle dimension (72°), editable in place", angleDims);
await shot(page, "st16b-circular-pattern-angle");
const st3 = await statusText();
assert(!/redundant|[Oo]ver-defined|conflict/.test(st3), "the patterns add no redundancy or conflict", st3);

// ---------------------------------------------------------------- construction mode
step("construction mode: Q with nothing selected");
await key("Escape");
await key("Escape");
await key("q");
assert((await toolPressed("Construction")) === "true", "Q with nothing selected turns construction mode on (the button shows it)");
const rCons = await regions();
await sk.rect(page, [-60, 230], [0, 270]);
assert((await regions()) === rCons, "a rectangle drawn in construction mode makes no region");
await key("Escape");
await key("q");
assert((await toolPressed("Construction")) !== "true", "Q again turns it off");

// ---------------------------------------------------------------- settings
step("Sketch settings: grid, snaps, precision, persisted");
await tb.getByRole("button", { name: "Sketch settings" }).first().click().catch(async () => {
  await tb.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sketch settings" }).click();
});
const settings = page.getByRole("dialog", { name: "Sketch settings" });
await settings.waitFor({ timeout: 5000 });
await shot(page, "st17-settings");
await settings.getByRole("switch", { name: /Show grid/ }).click();
await settings.getByRole("checkbox", { name: "Midpoints" }).click();
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("graphicad.ui.sketch.prefs") ?? "{}"));
assert(stored.grid === false && stored.snapMid === false, "settings persist per viewer", stored);
await settings.getByRole("button", { name: "Done", exact: true }).click();
await settings.waitFor({ state: "hidden" });
// Put the grid back by the command agents use (the palette runs registered commands, as agents do).
await page.keyboard.press("Control+k");
const pal = page.getByPlaceholder("Type a command…").or(page.locator("[cmdk-input]")).first();
await pal.fill("Turn on: show grid");
await page.waitForTimeout(300);
await shot(page, "st17b-palette-setting");
await page.keyboard.press("Enter");
await pal.waitFor({ state: "hidden" });
// The palette runs the command once it has closed.
const prefsNow = () => page.evaluate(() => JSON.parse(localStorage.getItem("graphicad.ui.sketch.prefs") ?? "{}"));
await waitUntil(async () => (await prefsNow()).grid === true, { timeout: 3000, message: "the grid setting" }).catch(() => {});
const back = await prefsNow();
assert(back.grid === true, "every setting is a command too (palette: Turn on: show grid)", back);
await shell.palette(page, "Restore default sketch settings");

// ---------------------------------------------------------------- finish
step("finish the sketch");
await shot(page, "st18-all-tools");
const before = await regions();
await sk.finish(page);
await page.waitForTimeout(500);
if (mode !== "server") {
  const s = await storedSketch(docId);
  const pats = s?.sketch?.patterns ?? [];
  assert(pats.length === 2, "both pattern definitions are stored with the sketch", pats.map((p) => p.id));
  assert(pats.some((p) => p.spec.kind === "linear" && p.spec.count === 6), "the edited linear pattern is stored with its new count", pats.map((p) => p.spec));
  assert((s?.sketch?.helpers ?? []).every((h) => s.construction.includes(h.id)), "hidden helpers are construction, so they make no region");
}

step("reopen the sketch: the patterns are still editable");
await page.locator(".tree .feat").filter({ hasText: "Sketch 1" }).first().dblclick();
await sk.waitSketch(page);
assert((await regions()) === before, "the sketch reopens with every region", { before, after: await regions() });
await page.locator(".sk-overlay").focus().catch(() => {});
await shell.palette(page, "Edit pattern");
const reopened = page.getByRole("dialog", { name: /Edit (linear|circular) pattern/ });
const editable = await reopened.waitFor({ timeout: 5000 }).then(() => true, () => false);
assert(editable, "Edit pattern still works after the sketch is closed and opened again");
if (editable) {
  await reopened.getByRole("button", { name: "Close", exact: true }).or(reopened.getByRole("button", { name: "Cancel", exact: true })).first().click();
  await reopened.waitFor({ state: "hidden" });
}
await sk.finish(page);
await page.waitForTimeout(500);

if (mode === "server") {
  step("extrude: the server accepts the geometry");
  // The server solves the whole sketch (helpers, patterns, offsets) to find these regions.
  await ps.startFeature(page, "Extrude");
  // In the restored isometric view: the first pattern circle and the hexagon.
  await vp.clickAt(page, 0, 201);
  await vp.clickAt(page, -169, -242);
  await shot(page, "st19a-extrude-picked");
  await ps.dialogDone(page);
  const bodies = await ps.bodies(page, { atLeast: 1 });
  const status = await ps.status(page);
  const tree = await ps.treeFeatures(page);
  await vp.setView(page, "Iso").catch(() => {});
  await shot(page, "st19-extruded");
  assert(bodies.length >= 1, "the extrude made a body", bodies);
  assert(!/error/i.test(status), "no feature error", status);
  assert(!/error/i.test(tree.join(" ")), "the sketch and the extrude rebuild without errors on the server", tree);
}

// ---------------------------------------------------------------- freeform curves (Round 4)
step("a second sketch: an ellipse from typed radii");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
const f0 = await regions();
await key("Alt+c");
assert(/Ellipse: click the centre/.test(await statusText()), "Alt+C arms the Ellipse (its hint shows)", await statusText());
await sk.click(page, [-220, 0]);
await move(-160, -10);
await type(20, 0);
await move(-200, -40);
await shot(page, "st20-ellipse-minor");
await type(10);
assert((await regions()) === f0 + 1, "the ellipse makes one region", { before: f0, after: await regions() });
const ellDims = await sk.dimLabels(page);
assert(ellDims.some((d) => /^R20(\.0+)? mm/.test(d)) && ellDims.some((d) => /^R10(\.0+)? mm/.test(d)), "the typed major and minor radii are driving dimensions", ellDims);

step("a spline through points, closed on its first point");
await key("Escape");
await key("y");
assert((await page.locator(".sk-tool-options").count()) === 1, "Spline shows its options (through points or control points)");
await sk.click(page, [40, -90], [150, -110], [190, -10], [90, 30]);
await move(50, -30);
await shot(page, "st21-spline-preview");
await sk.click(page, [40, -90]);
assert((await regions()) === f0 + 2, "the closed spline makes a region", { before: f0, after: await regions() });

step("a control-point spline, its control polygon shown when selected");
await key("y");
await page.locator(".sk-tool-options").getByRole("radio", { name: "Control points" }).click();
await sk.click(page, [-60, 120], [20, 200], [100, 120]);
await key("Enter");
await key("Escape");
await key("s");
// The middle of a quadratic control polygon's curve: ¼ P0 + ½ P1 + ¼ P2.
await sk.click(page, [20, 160]);
await shot(page, "st22-control-spline-selected");
await key("Escape");

step("an elliptical arc: centre, major axis, start, end");
await key("Alt+e");
await sk.click(page, [-220, 170], [-160, 170], [-220, 140]);
await move(-275, 175);
await shot(page, "st22b-elliptical-arc-preview");
await sk.click(page, [-275, 175]);
const stF = await statusText();
assert(!/redundant|[Oo]ver-defined|conflict/.test(stF), "the freeform curves add no redundancy or conflict", stF);
await shot(page, "st23-freeform");
await sk.finish(page);
await page.waitForTimeout(500);

if (mode !== "server") {
  const kinds = await page.evaluate((id) => {
    const raw = localStorage.getItem(`graphicad.local.${id}`);
    const doc = raw ? JSON.parse(raw).doc : null;
    const out = [];
    for (const tab of Object.values(doc?.tabs ?? {}))
      for (const f of Object.values(tab.kind?.features ?? {})) if (f.kind === "sketch") out.push(...(f.params.geometry?.v?.entities ?? []).map((e) => e.type));
    return out;
  }, docId);
  for (const k of ["ellipse", "spline", "elliptical_arc"]) assert(kinds.includes(k), `the ${k} is stored with the sketch`, kinds);
} else {
  step("server: extrude the ellipse and the spline 5 mm; the regenerate API's volume matches the regions");
  initSync({ module: readFileSync(new URL("../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
  const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const tabEntry = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio");
  const feats = Object.values(tabEntry.kind.features ?? tabEntry.kind.part_studio?.features ?? {});
  const skf = feats.find((f) => f.kind === "sketch" && (f.params.geometry?.v?.entities ?? []).some((e) => e.type === "ellipse"));
  assert(!!skf, "the server has the sketch with the ellipse", feats.map((f) => f.name));
  const g = skf.params.geometry.v;
  const rs = JSON.parse(sketch_regions(JSON.stringify(g), JSON.stringify(skf.params.construction?.v ?? [])));
  const freeform = rs.filter((r) => r.outer.segs.some((x) => x.type === "ellipse" || x.type === "spline"));
  assert(freeform.length === 2, "gc-sketch finds the ellipse's and the spline's regions", rs.map((r) => r.id));
  const area = freeform.reduce((a, r) => a + r.area, 0);
  const vol = (r) => (r?.bodies ?? []).reduce((a, b) => a + (b.mass?.volume ?? 0), 0);
  const before = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tabEntry.id });
  await api(page, "POST", `/documents/${docId}/branches/main/ops`, {
    op: {
      tab: tabEntry.id,
      op: "add_feature",
      feature: {
        id: "exfree",
        name: "Extrude freeform",
        kind: "extrude",
        order: "zz",
        suppressed: false,
        params: {
          profiles: { t: "refs", v: freeform.map((r) => `region:${skf.id}:${r.id}`) },
          operation: { t: "choice", v: "new" },
          end: { t: "choice", v: "blind" },
          depth: { t: "expr", v: "5 mm" },
        },
      },
    },
  });
  const regen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tabEntry.id });
  assert(regen.features?.exfree?.status === "ok", "the server extrudes the ellipse and spline profiles", regen.features?.exfree);
  const added = vol(regen) - vol(before);
  assert(Math.abs(added - 5 * area) <= 1e-4 * 5 * area, "the extruded volume is the regions' area × 5 mm (π·20·10·5 for the ellipse, the spline's exact area)", { added, expected: 5 * area, ellipse: Math.PI * 200 });
  await page.waitForTimeout(1500);
  await vp.setView(page, "Iso").catch(() => {});
  await shot(page, "st24-freeform-extruded");
}

await finish(browser, { docId, mode, regions: before });
