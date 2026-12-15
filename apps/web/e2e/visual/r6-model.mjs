// Visual set for R6-C modelling, both themes, 1440 and 1024 (server mode):
//   01 toolbar with the Curve and Frame groups, and the Curve menu open
//   02 3D sketch dialog with points (one tied to a vertex)
//   03 Pipe and spring along a 3D sketch and a helix; curves drawn
//   04 Frame dialog over a mitred 2020 frame
//   05 Cut list panel
//   06 part menu with Colour, Split part and Combine
//   07 Derived dialog in a second Component
//   08 in-context island and the motor ghost; 09 the same out of date
//   10 BOM tab with the cut list
//
//   node e2e/visual/r6-model.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768]
import { api, step } from "../lib/common.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as shell from "../lib/shell.mjs";
import { fit, setView } from "../lib/viewport.mjs";
import { capture, finishVisual, forEachSize, launchVisual, setTheme, SIZES, visualArgs } from "./common.mjs";

const { url, themes, sizes } = visualArgs();
const { browser, page } = await launchVisual({ size: SIZES.desktop });
const allSizes = sizes.length > 1 ? sizes : [SIZES.desktop, SIZES.compact];
const refs = (...v) => ({ t: "refs", v });
const expr = (v) => ({ t: "expr", v });
const json = (v) => ({ t: "json", v });
const ch = (v) => ({ t: "choice", v });
const rect = (x0, y0, x1, y1) => ({ points: [{ id: "a", x: x0, y: y0 }, { id: "b", x: x1, y: y0 }, { id: "c", x: x1, y: y1 }, { id: "d", x: x0, y: y1 }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }], constraints: [] });

const { mode } = await shell.start(page, url);
if (mode !== "server") throw new Error("r6-model visuals need server mode");
for (const theme of themes) {
  step(`theme ${theme}`);
  await page.goto(`${url}#/`);
  await setTheme(page, theme);
  const docId = await shell.newDocument(page);
  await shell.waitLive(page).catch(() => {});
  const post = (op) => api(page, "POST", `/documents/${docId}/branches/main/ops`, { op });
  const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const tab = Object.values(doc.tabs).find((t) => t.kind.type === "part_studio").id;
  const add = (id, name, order, kind, params) => post({ op: "add_feature", tab, feature: { id, name, order, kind, params, suppressed: false } });
  await add("s3", "3D sketch 1", "a", "sketch3d", { geometry: json({ points: [{ id: "p1", x: 0, y: 0, z: 0 }, { id: "p2", x: 0, y: 0, z: 60 }, { id: "p3", x: 60, y: 0, z: 60 }, { id: "p4", x: 60, y: 40, z: 90 }], entities: [{ id: "l1", type: "line", points: ["p1", "p2"] }, { id: "l2", type: "line", points: ["p2", "p3"] }, { id: "s1", type: "spline", points: ["p3", "p4"] }], constraints: [], bend_radius: 10 }) });
  await add("pp", "Pipe 1", "b", "pipe", { path: refs("curve:s3"), diameter: expr("6 mm") });
  await add("hx", "Helix 1", "c", "helix", { axis: refs("axis:z"), radius: expr("14 mm"), pitch: expr("7 mm"), turns: expr("4") });
  await add("sp", "Spring", "d", "pipe", { path: refs("curve:hx"), diameter: expr("2 mm") });
  await add("fs", "Frame sketch", "e", "sketch", { plane: refs("plane:top"), geometry: json(rect(80, -60, 260, 60)) });
  await add("fm", "Frame 1", "f", "frame", { path: refs("sline:fs:l1", "sline:fs:l2", "sline:fs:l3", "sline:fs:l4"), profile: ch("2020"), corner: ch("miter") });
  await page.waitForTimeout(2500);
  await ps.waitIdle(page);
  await fit(page);

  await forEachSize(page, allSizes, async () => {
    await fit(page);
    await page.getByRole("button", { name: "Curve" }).first().click().catch(() => {});
    await page.waitForTimeout(300);
    await capture(page, 1, "toolbar-curve-menu");
    await page.keyboard.press("Escape");
    await capture(page, 3, "pipes-frame");
  });

  await ps.editFeature(page, "3D sketch 1");
  await forEachSize(page, allSizes, async () => capture(page, 2, "3dsketch-dialog"));
  await ps.dialogCancel(page);

  await ps.editFeature(page, "Frame 1");
  await forEachSize(page, allSizes, async () => capture(page, 4, "frame-dialog"));
  await ps.dialogCancel(page);

  await shell.palette(page, "Cut list");
  await page.locator(".ps-r6-cutpanel").waitFor({ timeout: 10000 });
  await forEachSize(page, allSizes, async () => capture(page, 5, "cut-list"));
  await page.locator(".ps-r6-cutpanel").getByRole("button", { name: "Done", exact: true }).click();

  await forEachSize(page, allSizes, async () => {
    // Below 1280 px the Parts list is behind the rail's Parts button (a flyout).
    const row = page.locator(".ps-parts .ps-part").first();
    if (!(await row.isVisible())) await page.getByRole("button", { name: /^Parts \(\d+\)$/ }).click();
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Colour" }).hover();
    await page.waitForTimeout(300);
    await capture(page, 6, "part-menu");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  });

  // Motor, assembly and a part in context.
  const h = 21.15;
  await post({ op: "create_tab", tab: { id: "motor", name: "NEMA 17", order: "a0", kind: { type: "part_studio", variables: { body_l: "48 mm" }, configurations: { "NEMA17-40": { body_l: "40 mm" } }, features: {
    sk: { id: "sk", name: "Body sketch", order: "a", kind: "sketch", suppressed: false, params: { plane: refs("plane:top"), geometry: json(rect(-h, -h, h, h)) } },
    ex: { id: "ex", name: "Body", order: "b", kind: "extrude", suppressed: false, params: { profiles: refs("region:sk:l1+l2+l3+l4"), operation: ch("new"), depth: expr("body_l") } },
  } } } });
  await post({ op: "create_tab", tab: { id: "asm", name: "Arm assembly", order: "a1", kind: { type: "assembly", collections: { instances: { m1: { id: "m1", name: "NEMA 17", kind: "part", source: { document: docId, tab: "motor", part: "ex", configuration: null }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: true, suppressed: false, hidden: false } } } } } });
  await shell.openElementTab(page, "Arm assembly");
  await page.waitForTimeout(2000);
  await shell.palette(page, "New part in context");
  const chip = page.locator(".ps-r6-ctx");
  await chip.waitFor({ timeout: 30000 });
  await page.waitForTimeout(2500);
  await setView(page, "Isometric").catch(() => {});
  await fit(page);
  await forEachSize(page, allSizes, async () => capture(page, 8, "in-context"));
  await post({ op: "set_entry", tab: "asm", collection: "instances", id: "m1", value: { id: "m1", name: "NEMA 17", kind: "part", source: { document: docId, tab: "motor", part: "ex", configuration: "NEMA17-40" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: true, suppressed: false, hidden: false } });
  await page.waitForTimeout(3000);
  await forEachSize(page, allSizes, async () => capture(page, 9, "in-context-out-of-date"));

  await shell.openElementTab(page, "Component 1");
  await shell.addTab(page, "Component");
  await page.waitForTimeout(800);
  await ps.startFeature(page, "Derived");
  await page.locator(".feature-dialog").getByRole("combobox").filter({ hasText: /Choose a Component/ }).first().click();
  await page.getByRole("option", { name: "Component 1" }).click();
  await page.waitForTimeout(3000);
  await forEachSize(page, allSizes, async () => capture(page, 7, "derived-dialog"));
  await ps.dialogCancel(page);

  await shell.addTab(page, "Bill of materials");
  await page.locator(".dt-bom-cutlist").waitFor({ timeout: 30000 });
  await forEachSize(page, allSizes, async () => capture(page, 10, "bom-cut-list"));
}
await finishVisual(browser, {});
