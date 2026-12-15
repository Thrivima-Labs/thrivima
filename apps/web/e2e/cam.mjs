// E2E: the Manufacture (CAM) tab (R6-A).
//
// Server mode: a 6061 NEMA 17 motor plate (60 × 60 × 6 mm, R5 corners,
// Ø22 pilot bore, four Ø3.4 holes on the 31 mm pattern, 0.5 mm top chamfer)
// is programmed through the UI: a setup with 5 mm stock around it, then
// Facing, 2D adaptive clearing of the bore, a peck-drilling cycle, a 2D
// contour with tabs and a finishing pass, and a 2D chamfer. The toolpaths
// have no gouge warnings, the simulation finds no collisions or gouges, the
// program is posted to GRBL and LinuxCNC (downloaded), read back and
// simulated again to compare the finished stock with the part. The setup
// sheet opens. Changing the bore in the Component marks the bore's
// toolpath Changed, and Accept clears it (associativity).
//
// Local mode: a dome in an OpenSCAD tab gets 3D parallel and waterline
// finishing on its mesh, a simulation and a GRBL post; Component sources
// are off with the reason.
// @e2e-modes: local server
// Usage: node e2e/cam.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { api, args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const server = await shell.serverMode(url);
// CAM_THEME=light and CAM_WIDTH=1024 re-run the walkthrough for the visual review (both themes, two widths).
const theme = process.env.CAM_THEME ?? "dark";
const width = Number(process.env.CAM_WIDTH ?? 1440);
const { browser, page } = await launch({ viewport: { width, height: 900 } });
const result = { mode: server ? "server" : "local", theme, width, timings: {} };
const themed = async () => {
  if (theme !== "dark") await shell.chooseTheme(page, theme);
};

const canvas = () => page.locator(".cam-canvas");
const toolbar = () => page.getByRole("toolbar", { name: "Manufacture tools" });
const dialog = (name) => page.getByRole("dialog", { name });
const attr = (name) => canvas().getAttribute(name);

/** Below 1280 px the browser is a rail: open its flyout before reading or clicking rows. */
async function showBrowser() {
  if (await page.locator(".cam-row").first().isVisible().catch(() => false)) return;
  await page.getByRole("button", { name: "Show Setups and operations" }).first().click();
  await page.locator(".cam-row").first().waitFor();
}

/** Clicks a toolbar command, through More when it has overflowed. */
async function tool(name) {
  const b = toolbar().getByRole("button", { name, exact: true });
  if (await b.count()) return b.first().click();
  await toolbar().getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name }).first().click();
}

async function selectOption(scope, label, option) {
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option }).first().click();
}

async function setNumber(scope, label, value) {
  const f = scope.getByRole("textbox", { name: label, exact: true }).or(scope.getByRole("spinbutton", { name: label, exact: true })).first();
  await f.fill(String(value));
  await f.press("Tab");
}

/** Waits for the toolpaths of `n` operations to be generated and current. */
async function generated(n, timeout = 120000) {
  await waitUntil(async () => Number(await attr("data-cam-generated")) === n, { timeout, message: `${n} toolpaths` });
}

async function opDone(name) {
  const d = dialog(name);
  await waitUntil(async () => /moves/.test(await d.locator(".cam-op-status").innerText()), { timeout: 120000, message: `${name}'s preview` });
  const st = await d.locator(".cam-op-status").innerText();
  await d.getByRole("button", { name: "Done", exact: true }).click();
  await d.waitFor({ state: "detached" });
  return st;
}

/** Runs the simulation to the end, compares with the part and returns the report text. */
async function simulate() {
  await tool("Simulate");
  const island = page.getByRole("group", { name: "Simulation" });
  await island.waitFor({ timeout: 60000 });
  await island.getByRole("button", { name: "Compare with part" }).click();
  await waitUntil(async () => /Compared with the part/.test(await island.locator(".cam-sim-report").innerText()), { timeout: 180000, message: "the comparison" });
  return island.locator(".cam-sim-report").innerText();
}

if (server) {
  step("register; a motor plate Component from the API (sketch, extrude, chamfer)");
  await shell.register(page, url);
  const docId = await shell.newDocument(page);
  await page.keyboard.press("Escape");
  await shell.waitLive(page);
  await themed();
  const gc = await import(new URL("../../../packages/wasm/pkg/gc_wasm.js", import.meta.url).href);
  gc.initSync({ module: readFileSync(new URL("../../../packages/wasm/pkg/gc_wasm_bg.wasm", import.meta.url)) });
  const pts = { a: [-25, -30], b: [25, -30], c: [30, -25], d: [30, 25], e: [25, 30], f: [-25, 30], g: [-30, 25], h: [-30, -25], k1: [25, -25], k2: [25, 25], k3: [-25, 25], k4: [-25, -25], o: [0, 0], q1: [15.5, 15.5], q2: [-15.5, 15.5], q3: [-15.5, -15.5], q4: [15.5, -15.5] };
  const sketch = (bore) => ({
    points: Object.entries(pts).map(([id, [x, y]]) => ({ id, x, y, fixed: true })),
    entities: [
      { type: "line", id: "l1", p1: "a", p2: "b" }, { type: "arc", id: "a1", center: "k1", start: "b", end: "c" },
      { type: "line", id: "l2", p1: "c", p2: "d" }, { type: "arc", id: "a2", center: "k2", start: "d", end: "e" },
      { type: "line", id: "l3", p1: "e", p2: "f" }, { type: "arc", id: "a3", center: "k3", start: "f", end: "g" },
      { type: "line", id: "l4", p1: "g", p2: "h" }, { type: "arc", id: "a4", center: "k4", start: "h", end: "a" },
      { type: "circle", id: "bore", center: "o", r: bore },
      ...["q1", "q2", "q3", "q4"].map((q, i) => ({ type: "circle", id: `m${i + 1}`, center: q, r: 1.7 })),
    ],
    constraints: [],
  });
  const construction = ["k1", "k2", "k3", "k4"];
  const regionOf = (g) => {
    const rs = JSON.parse(gc.sketch_regions(JSON.stringify(g), JSON.stringify(construction)));
    return rs.sort((x, y) => y.area - x.area)[0];
  };
  const plate = regionOf(sketch(11));
  assert(Math.abs(plate.area - (3600 - 25 * (4 - Math.PI) - Math.PI * 121 - 4 * Math.PI * 1.7 * 1.7)) < 0.5, "the plate's region is the outline less the bore and holes", plate.area);
  const tabId = "psplate";
  await api(page, "POST", `/documents/${docId}/branches/main/ops`, {
    op: {
      op: "create_tab",
      tab: {
        id: tabId, name: "Motor plate", order: "Y",
        kind: {
          type: "part_studio", variables: {},
          features: {
            fsk: { id: "fsk", name: "Plate sketch", order: "V", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: sketch(11) }, construction: { t: "json", v: construction } } },
            fex: { id: "fex", name: "Plate", order: "W", kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: [`region:fsk:${plate.id}`] }, operation: { t: "choice", v: "new" }, end: { t: "choice", v: "blind" }, depth: { t: "expr", v: "6 mm" } } },
          },
          collections: { parts: { fex: { name: "Motor plate", material: "Aluminium 6061" } } },
        },
      },
    },
  });
  let regen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tabId });
  assert(regen.features?.fex?.status === "ok", "the plate extrudes", regen.features?.fex);
  const f32 = (b64) => new Float32Array(Uint8Array.from(Buffer.from(b64, "base64")).buffer);
  const top = regen.bodies[0].edges.filter((e) => {
    const p = f32(e.points);
    let maxR = 0;
    for (let i = 0; i < p.length; i += 3) {
      if (Math.abs(p[i + 2] - 6) > 1e-4) return false;
      maxR = Math.max(maxR, Math.hypot(p[i], p[i + 1]));
    }
    return maxR > 25;
  }).map((e) => e.ref);
  assert(top.length === 8, "eight top outer edges (four lines and four corner arcs)", top.length);
  await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "add_feature", tab: tabId, feature: { id: "fch", name: "Chamfer 1", order: "X", kind: "chamfer", suppressed: false, params: { edges: { t: "refs", v: top }, distance: { t: "expr", v: "0.5 mm" } } } } });
  regen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tabId });
  assert(regen.features?.fch?.status === "ok", "the top edge is chamfered 0.5 mm", regen.features?.fch);
  const volume = regen.bodies[0].mass?.volume;
  result.plateVolume = volume;

  step("a Manufacture tab and a setup: the plate in 6061 with 5 mm of stock around it");
  await shell.addTab(page, "Manufacture");
  await toolbar().waitFor({ timeout: 30000 });
  await shot(page, "cam-empty");
  await tool("New setup");
  const setup = dialog("Setup");
  await setup.waitFor();
  await selectOption(setup, "Part from", "Motor plate");
  await selectOption(setup, "Material", "Aluminium 6061-T6");
  await setNumber(setup, "Sides", 5);
  await setup.getByRole("button", { name: "Done", exact: true }).click();
  await waitUntil(async () => (await attr("data-cam-state")) === "ready", { timeout: 60000, message: "the part to load" });
  const exact = Number(await attr("data-cam-exact"));
  assert(exact > 10, "2D operations get exact sections from the server's kernel", exact);
  result.exactSections = exact;

  step("Facing: the 25 mm face mill takes the 1 mm of stock off the top");
  await tool("Facing");
  let d = dialog("Facing");
  await selectOption(d, "Tool", /Ø25 mm flat end mill/);
  result.facing = await opDone("Facing");

  step("2D adaptive clearing of the Ø22 bore (picked from the list)");
  await tool("2D adaptive clearing");
  d = dialog("2D adaptive clearing");
  await d.getByRole("button", { name: "Choose from a list" }).click();
  await page.getByRole("menuitemcheckbox", { name: /Through Ø22 at X0 Y0/ }).click();
  // The list stays open for more picks (a modal menu hides the dialog from role queries meanwhile).
  if (await page.locator("[role=menu]").count()) await page.keyboard.press("Escape");
  await page.locator("[role=menu]").waitFor({ state: "detached" }).catch(() => {});
  await waitUntil(async () => /moves/.test(await d.locator(".cam-op-status").innerText()), { timeout: 120000, message: "the adaptive preview" });
  await page.waitForTimeout(300);
  await shot(page, "cam-adaptive-preview");
  result.adaptive = await opDone("2D adaptive clearing");

  step("Drill: a peck cycle at the four Ø3.4 holes");
  await tool("Drill");
  d = dialog("Drill");
  await selectOption(d, "Cycle", "Deep peck (G83)");
  result.drill = await opDone("Drill");

  step("2D contour: the outer profile with tabs, a lead-in and a finishing pass");
  await tool("2D contour");
  d = dialog("2D contour");
  await d.getByRole("checkbox", { name: /Tabs/ }).check();
  await setNumber(d, "Finishing passes", 1);
  result.contour = await opDone("2D contour");

  step("2D chamfer: the top outer edge with the 90° chamfer mill");
  await tool("2D chamfer");
  d = dialog("2D chamfer");
  result.chamfer = await opDone("2D chamfer");
  await generated(5);
  const timings = JSON.parse((await attr("data-cam-timings")) ?? "{}");
  result.timings.toolpaths = timings;
  for (const [name, t] of Object.entries(timings.ops ?? {})) assert(!t.warnings.includes("gouge") && !t.warnings.includes("collision") && !t.warnings.includes("holder"), `${name}: no gouge or collision`, t.warnings);
  await showBrowser();
  const rows = await page.locator(".cam-row-op .cam-row-name").allInnerTexts();
  assert(rows.join() === "Facing 1,2D adaptive clearing 1,Drill 1,2D contour 1,2D chamfer 1", "the browser lists the operations in order", rows);
  await page.locator(".cam-row-op").filter({ hasText: "2D contour 1" }).click();
  await page.waitForTimeout(400);
  await shot(page, "cam-toolpaths");

  if (width >= 1280) {
  step("drag Drill below the contour, then back (reorder), and suppress the chamfer from its menu");
  const drillRow = page.locator(".cam-row-op").filter({ hasText: "Drill 1" });
  const contourRow = page.locator(".cam-row-op").filter({ hasText: "2D chamfer 1" });
  await drillRow.dragTo(contourRow);
  await waitUntil(async () => (await page.locator(".cam-row-op .cam-row-name").allInnerTexts()).indexOf("Drill 1") === 3, { timeout: 5000, message: "Drill to move" });
  await drillRow.focus();
  await page.keyboard.press("Alt+ArrowUp");
  await waitUntil(async () => (await page.locator(".cam-row-op .cam-row-name").allInnerTexts()).indexOf("Drill 1") === 2, { timeout: 5000, message: "Drill to move back up" });
  await page.locator(".cam-row-op").filter({ hasText: "2D chamfer 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Suppress" }).click();
  assert(await page.locator(".cam-row-op.is-suppressed").count() === 1, "the chamfer is suppressed");
  await page.locator(".cam-row-op").filter({ hasText: "2D chamfer 1" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Unsuppress" }).click();
  await generated(5);
  }

  step("simulate: stock removal with no collisions or gouges, compared with the part");
  const t0 = Date.now();
  const report = await simulate();
  result.timings.simulateToEndMs = Date.now() - t0;
  result.simReport = report;
  assert(/No collisions or gouges/.test(report), "the simulation finds no collisions or gouges", report);
  await shot(page, "cam-simulation");
  await page.getByRole("group", { name: "Simulation" }).getByRole("button", { name: "Stop simulation" }).click();

  step("post to GRBL and LinuxCNC, read each program back and simulate it against the part");
  await tool("Post process");
  const post = dialog("Post process");
  await post.waitFor();
  for (const [name, file] of [["GRBL 1.1", "grbl"], ["LinuxCNC", "linuxcnc"]]) {
    await selectOption(post, "Post-processor", name);
    await waitUntil(async () => /lines/.test(await post.locator(".cam-op-note[role=status]").innerText().catch(() => "")), { timeout: 60000, message: `the ${name} program` });
    const saved = await download(page, () => post.getByRole("button", { name: /^Download / }).click(), `${file}.nc`);
    result[`${file}File`] = saved;
    const text = readFileSync(saved.path, "utf8");
    if (file === "grbl") assert(!/G8[1-3]/.test(text) && /\bG[23]\b/.test(text) && /\bM0\b/.test(text), "GRBL: cycles expanded, arcs kept, manual tool change pauses");
    else assert(/\bG83\b/.test(text) && /\bM6\b/.test(text) && /G43 H/.test(text), "LinuxCNC: peck cycle, tool changes with length offsets");
    await post.getByRole("button", { name: "Check the program" }).click();
    await waitUntil(async () => /read back/.test(await post.locator(".cam-post-check").innerText().catch(() => "")), { timeout: 180000, message: `the ${name} check` });
    const check = await post.locator(".cam-post-check").innerText();
    result[`${file}Check`] = check;
    assert(/No collisions or gouges/.test(check), `${name}: the program read back has no collisions or gouges`, check);
    const m = /within ([\d.]+) mm \(gouge ([\d.]+) mm\); walls within ([\d.]+) mm/.exec(check);
    assert(!!m && Number(m[2]) <= 0.05 && Number(m[3]) <= 0.05, `${name}: the finished stock matches the part (floors, gouges and walls within 0.05 mm)`, check);
    await shot(page, `cam-post-${file}`);
  }
  await page.keyboard.press("Escape");
  await post.waitFor({ state: "detached" });

  step("setup sheet");
  await tool("Setup sheet");
  const sheet = dialog("Setup sheet");
  await sheet.locator("iframe").waitFor({ timeout: 30000 });
  const sheetText = await sheet.frameLocator("iframe").locator("body").innerText();
  assert(/T1\b|T15/.test(sheetText) && /2D adaptive clearing 1/.test(sheetText) && /Cycle time/.test(sheetText), "the sheet lists tools, operations and the cycle time");
  await shot(page, "cam-setup-sheet");
  // Focus is in the sheet's frame, where Escape belongs to the page in it: close with the button.
  await sheet.getByRole("button", { name: "Close" }).first().click();
  await sheet.waitFor({ state: "detached" });

  step("associativity: a 23 mm bore marks the adaptive toolpath Changed; Accept clears it");
  const plate2 = regionOf(sketch(11.5));
  const ops = [
    { op: "set_param", tab: tabId, feature: "fsk", key: "geometry", value: { t: "json", v: sketch(11.5) } },
    { op: "set_param", tab: tabId, feature: "fex", key: "profiles", value: { t: "refs", v: [`region:fsk:${plate2.id}`] } },
  ];
  await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "batch", ops } });
  await showBrowser();
  await waitUntil(async () => (await page.locator(".cam-row-op").filter({ hasText: "2D adaptive clearing 1" }).getByText("Changed").count()) === 1, { timeout: 120000, message: "the bore's toolpath to show Changed" });
  await shot(page, "cam-changed");
  await page.getByRole("button", { name: /1 changed/ }).click();
  await waitUntil(async () => (await page.locator(".cam-row-op").getByText("Changed").count()) === 0, { timeout: 30000, message: "Changed to clear" });
  await finish(browser, result);
}

// ------------------------------------------------------------------ local mode
step("local mode: a dome in an OpenSCAD tab");
await shell.freshLocal(page, url);
await shell.newDocument(page);
await page.keyboard.press("Escape");
await themed();
await shell.addTab(page, "OpenSCAD file");
await page.locator(".cm-content").waitFor({ timeout: 30000 });
await page.locator(".cm-content").click();
await page.keyboard.press("Control+a");
await page.keyboard.type("intersection() { translate([-25, -25, 0]) cube([50, 50, 14]); translate([0, 0, -16]) sphere(r = 30, $fn = 96); }\n");
await page.waitForTimeout(1500);
await shell.addTab(page, "Manufacture");
await toolbar().waitFor({ timeout: 30000 });
await tool("New setup");
const setup = dialog("Setup");
await setup.waitFor();
await setup.getByRole("combobox", { name: "Part from", exact: true }).click();
const studio = page.getByRole("option", { name: /Component 1/ });
assert((await studio.getAttribute("aria-disabled")) === "true" || (await studio.getAttribute("data-disabled")) != null, "Components are off in local mode", await studio.innerText());
await page.getByRole("option", { name: /model1\.scad/ }).click();
await selectOption(setup, "Material", "Hardwood (oak, maple)");
await setup.getByRole("button", { name: "Done", exact: true }).click();
await waitUntil(async () => (await attr("data-cam-state")) === "ready", { timeout: 90000, message: "the dome to load" });
assert(Number(await attr("data-cam-exact")) === 0, "local mode slices the mesh (no exact kernel)");

step("3D parallel finishing with a 6 mm ball end mill, then waterline");
await tool("3D parallel");
let d = dialog("3D parallel");
await setNumber(d, "Stepover", 0.6);
result.parallel = await opDone("3D parallel");
await tool("3D waterline");
d = dialog("3D waterline");
await setNumber(d, "Step down", 1);
result.waterline = await opDone("3D waterline");
await generated(2);
result.timings.toolpaths = JSON.parse((await attr("data-cam-timings")) ?? "{}");
for (const [name, t] of Object.entries(result.timings.toolpaths.ops ?? {})) assert(!t.warnings.includes("gouge"), `${name}: no gouge`, t.warnings);
await page.waitForTimeout(400);
await shot(page, "cam-local-3d");

step("simulate and post to GRBL");
const t0 = Date.now();
result.simReport = await simulate();
result.timings.simulateToEndMs = Date.now() - t0;
assert(/No collisions or gouges/.test(result.simReport), "the 3D simulation finds no collisions or gouges", result.simReport);
await shot(page, "cam-local-simulation");
await page.getByRole("group", { name: "Simulation" }).getByRole("button", { name: "Stop simulation" }).click();
await tool("Post process");
const post = dialog("Post process");
await waitUntil(async () => /lines/.test(await post.locator(".cam-op-note[role=status]").innerText().catch(() => "")), { timeout: 60000, message: "the GRBL program" });
result.grblFile = await download(page, () => post.getByRole("button", { name: /^Download / }).click(), "dome.nc");
await finish(browser, result);
