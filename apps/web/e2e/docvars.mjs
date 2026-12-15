// E2E (local and server mode): document variables (F18), the configuration
// table in the dock (F19) and new documents without OpenSCAD (F20), from the
// NEMA 17 arm report (scratchpad r5/arm/report.md).
//   F20 New document makes one Component; the Start row offers "New with
//       OpenSCAD" for both; server templates part_studio (default),
//       part_studio_scad, scad, blank and the old name default all work.
//   F18 The Document variables panel (dock, every tab, palette command):
//       add, evaluated value, change, rename (one batch), delete with its
//       users named and Undo, header Undo, survives a reload. A Component's
//       Variables panel lists them read-only with a link to edit them, its own
//       variables use them, and a same-named local variable shadows one.
//       Server mode: an extrude whose depth is a document variable rebuilds
//       when the variable changes, from the panel, with no other edit.
//   R6  Renaming a used document variable offers "Rename and update" (one
//       batch with every reader rewritten, one Undo) or "Rename only"; Esc
//       keeps the name.
//   F19 With 3 configurations the table scrolls inside the panel and the
//       variable names stay in view on the panel's background; the page never
//       scrolls sideways.
// Screenshots in both themes at 1440 and 1024 px.
// @e2e-modes: local server
// Usage: node e2e/docvars.mjs [url] [outDir]
import { api, args, assert, finish, launch, onRegenerate, regenBodies, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as vp from "./lib/viewport.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

// The Component's own rebuilds (not previews): the volume of the first body.
const rebuilds = [];
const seenBodies = new Map();
await onRegenerate(page, (json, req) => {
  const body = JSON.parse(req.postData() ?? "{}");
  const bodies = regenBodies(json, seenBodies);
  if (body.preview) return;
  rebuilds.push(bodies[0]?.mass?.volume ?? null);
});


const panel = (id) => page.locator(`[data-dock-panel="${id}"]`);
const docPanel = () => panel("doc-variables");
const row = (p, name) => p.locator(`tr[data-var="${name}"]`);
const rowText = async (p, name) => (await row(p, name).innerText().catch(() => "")).replace(/\s+/g, " ").trim();
const railButton = (name) => page.locator(".ui-dock-rail-btn").and(page.getByRole("button", { name, exact: true }));

async function openPanel(name, id) {
  if (await panel(id).isVisible().catch(() => false)) return;
  await railButton(name).click();
  await panel(id).waitFor({ timeout: 10000 });
}

async function addDocVar(name, expr) {
  const p = docPanel();
  await p.getByLabel("New document variable name").fill(name);
  const e = p.getByLabel("New document variable expression");
  await e.fill(expr);
  await e.press("Enter");
  await row(p, name).waitFor({ timeout: 10000 });
}

async function setDocVar(name, expr) {
  const input = docPanel().getByLabel(`${name} expression`);
  await input.fill(expr);
  await input.press("Enter");
}

async function addLocalVar(name, expr) {
  const p = panel("variables");
  await p.getByLabel("New variable name").fill(name);
  const e = p.getByLabel("New variable expression");
  await e.fill(expr);
  await e.press("Enter");
  await localRow(name).waitFor({ timeout: 10000 });
}

/** A row of the studio's own variables (not the inherited list under them). */
const localRow = (name) => panel("variables").locator("table.ps-vars-table:not(.dv-inherited-table) tbody tr").filter({ has: page.locator(`th:text-is("${name}")`) }).first();
const localRowText = async (name) => (await localRow(name).innerText().catch(() => "")).replace(/\s+/g, " ").trim();

async function themed(name, fn) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(300);
      if (fn) await fn(theme, width);
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
}

// ---------------------------------------------------------------- F20
step("F20: the Start row offers OpenSCAD as a choice");
const { mode } = await shell.start(page, url, { prefix: "docvars" });
result.mode = mode;
const server = mode === "server";
const both = page.getByRole("button", { name: "New with OpenSCAD" }).first();
assert(await both.isVisible(), 'the Start row offers "New with OpenSCAD"', null);
for (const name of ["New Component", "New OpenSCAD script", "New from sample"]) assert(await page.getByRole("button", { name }).first().isVisible(), `the Start row still offers "${name}"`, null);
await themed("f20-home");

step("F20: New document is one Component");
const docId = await shell.newDocument(page);
if (server) await shell.waitLive(page);
await page.locator(".tab, .sh-doc-element").first().waitFor({ timeout: 20000 });
await page.keyboard.press("Escape").catch(() => {});
const tabs = await shell.elementTabs(page);
result.newDocumentTabs = tabs;
assert(tabs.length === 1 && /Component 1/.test(tabs[0]), "a new document has only Component 1 (no main.scad)", tabs);

if (server) {
  step("F20: server templates");
  const projects = await api(page, "GET", "/projects");
  const kindsOf = async (template) => {
    const body = { project_id: projects[0].id, name: `t-${template ?? "none"}` };
    if (template) body.template = template;
    const d = await api(page, "POST", "/documents", body);
    const head = await api(page, "GET", `/documents/${d.id}/branches/main`);
    return Object.values(head.doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1)).map((t) => t.kind.type);
  };
  result.templates = {};
  for (const t of [undefined, "part_studio", "part_studio_scad", "default", "scad", "blank"]) result.templates[t ?? "(none)"] = (await kindsOf(t)).join("+");
  assert(result.templates["(none)"] === "part_studio", "without a template the server makes one Component", result.templates);
  assert(result.templates.part_studio_scad === "part_studio+scad" && result.templates.default === "part_studio+scad", "part_studio_scad and the old name default make a Component and main.scad", result.templates);
  assert(result.templates.scad === "scad" && result.templates.blank === "" && result.templates.part_studio === "part_studio", "scad, blank and part_studio keep working", result.templates);
}

// ---------------------------------------------------------------- F18
step("F18: the Document variables panel from the palette");
await shell.palette(page, "Document variables");
await docPanel().waitFor({ timeout: 10000 });
assert(await docPanel().getByText("No document variables yet").isVisible(), "an empty panel says what document variables are for", null);
await addDocVar("pitch", "31 mm");
await addDocVar("half", "pitch / 2");
result.docRows = { pitch: await rowText(docPanel(), "pitch"), half: await rowText(docPanel(), "half") };
assert(/31\s*mm/.test(result.docRows.pitch), "pitch shows 31 mm", result.docRows);
assert(/15\.5\s*mm/.test(result.docRows.half), "half = pitch / 2 shows 15.5 mm", result.docRows);
const badge = await railButton("Document variables").innerText().catch(() => "");
assert(/2/.test(badge), "the rail button counts 2 document variables", badge);

step("F18: header Undo takes a document variable back");
await addDocVar("wall", "2 mm");
await sk.headerUndo(page);
await waitUntil(async () => !(await row(docPanel(), "wall").count()), { timeout: 10000, message: "wall to go" }).catch(() => {});
assert(!(await row(docPanel(), "wall").count()), "Undo removes the variable just added", await docPanel().innerText());

step("F18: the Component's Variables panel lists them and its own use them");
await openPanel("Variables", "variables");
const inherited = panel("variables").locator(".dv-inherited");
await inherited.waitFor({ timeout: 10000 });
result.inherited = (await inherited.innerText()).replace(/\s+/g, " ");
assert(/pitch/.test(result.inherited) && /half/.test(result.inherited) && /15\.5/.test(result.inherited), "the studio's Variables panel lists the document's, with values", result.inherited);
await addLocalVar("plate", "pitch * 2");
result.plate = await localRowText("plate");
assert(/62/.test(result.plate), "a studio variable uses a document variable (plate = pitch * 2 = 62 mm)", result.plate);
await themed("f18-studio-variables");

step("F18: a change to a document variable reaches the studio");
await openPanel("Document variables", "doc-variables");
await setDocVar("pitch", "40 mm");
await waitUntil(async () => /40\s*mm/.test(await rowText(docPanel(), "pitch")), { timeout: 10000, message: "pitch = 40 mm" }).catch(() => {});
assert(/20\s*mm/.test(await rowText(docPanel(), "half")), "half follows pitch (20 mm)", await rowText(docPanel(), "half"));
await openPanel("Variables", "variables");
await waitUntil(async () => /80/.test(await localRowText("plate")), { timeout: 10000, message: "plate = 80" }).catch(() => {});
result.plateAfter = await localRowText("plate");
assert(/80/.test(result.plateAfter), "the studio's plate follows the document's pitch (80 mm)", result.plateAfter);

if (server) {
  step("F18 (server): an extrude driven by a document variable rebuilds when it changes");
  await page.keyboard.press("Escape");
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-150, -100], [150, 100]);
  await sk.finish(page);
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  await ps.setParam(page, "depth", "half");
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
  const v20 = await waitUntil(() => rebuilds.at(-1), { timeout: 30000, message: "a rebuild with a body" });
  const status = await ps.status(page);
  assert(!/error/i.test(status), "the extrude whose depth is a document variable builds", status);
  const n = rebuilds.length;
  await openPanel("Document variables", "doc-variables");
  await setDocVar("pitch", "31 mm");
  const v155 = await waitUntil(() => rebuilds.length > n && rebuilds.at(-1) && Math.abs(rebuilds.at(-1) / v20 - 15.5 / 20) < 1e-3 && rebuilds.at(-1), { timeout: 30000, message: "the rebuild after pitch changed" }).catch(() => null);
  result.volumes = { half20: v20, half155: v155, rebuilds: rebuilds.length - n };
  assert(v155 != null, "changing only the document variable rebuilds the studio (volume × 15.5/20)", result.volumes);

  step("F18 (server): a studio variable shadows the document's");
  await openPanel("Variables", "variables");
  await addLocalVar("half", "5 mm");
  const v5 = await waitUntil(() => rebuilds.at(-1) && Math.abs(rebuilds.at(-1) / v20 - 5 / 20) < 1e-3 && rebuilds.at(-1), { timeout: 30000, message: "the rebuild with the local half" }).catch(() => null);
  result.volumes.half5 = v5;
  assert(v5 != null, "a local half = 5 mm shadows the document's half", result.volumes);
  const shadowRow = panel("variables").locator('.dv-inherited tr[data-var="half"]');
  assert(/is-shadowed/.test((await shadowRow.getAttribute("class")) ?? "") && /this studio's half/.test(await shadowRow.innerText()), "the inherited list says the studio's own half is used", await shadowRow.innerText());
  const regen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: Object.keys((await api(page, "GET", `/documents/${docId}/branches/main`)).doc.tabs)[0] });
  assert(Math.abs(regen.bodies[0].mass.volume / v20 - 0.25) < 1e-3, "the server's rebuild agrees", regen.bodies[0].mass.volume);
  // Back to the document's half for the rest.
  await panel("variables").getByRole("button", { name: "Delete half" }).first().click();
}

step("F18: rename is one step; delete names the users and Undo restores");
await openPanel("Document variables", "doc-variables");
await row(docPanel(), "half").locator("th button").first().click();
const nameBox = docPanel().getByRole("textbox", { name: "Name of half" });
await nameBox.fill("half_pitch");
await nameBox.press("Enter");
// Server mode's extrude reads half: the rename offers to update it in the same step.
const choice = page.getByRole("dialog", { name: "Rename half to half_pitch" });
if (server) {
  await choice.waitFor({ timeout: 5000 });
  result.renameChoice = (await choice.innerText()).replace(/\s+/g, " ");
  assert(/Extrude 1 · Component 1/.test(result.renameChoice), "the rename names what reads half", result.renameChoice);
  const reopen = async () => {
    if (await choice.isVisible().catch(() => false)) return;
    await row(docPanel(), "half").locator("th button").first().click();
    const box = docPanel().getByRole("textbox", { name: "Name of half" });
    await box.fill("half_pitch");
    await box.press("Enter");
    await choice.waitFor({ timeout: 5000 });
  };
  // The account menu closes the choice; each shot asks again.
  await page.keyboard.press("Escape");
  await themed("r6-rename-choice", reopen);
  await reopen();
  await choice.getByRole("button", { name: "Rename and update" }).click();
}
await row(docPanel(), "half_pitch").waitFor({ timeout: 10000 });
assert(!(await row(docPanel(), "half").count()), "half is renamed half_pitch", await docPanel().innerText());
const head = server ? (await api(page, "GET", `/documents/${docId}/branches/main`)).doc : null;
if (head) assert(head.variables?.half_pitch === "pitch / 2" && !("half" in head.variables), "the server holds the renamed variable", head.variables);
if (server) {
  const hist = await api(page, "GET", `/documents/${docId}/branches/main/history`);
  const last = hist.ops.reduce((a, b) => (b.seq > a.seq ? b : a));
  assert(last?.op?.op === "batch" && last.op.ops.length === 3, "the rename and the extrude's new depth are one batch (one history entry)", last);
  const extrude = Object.values(Object.values(head.tabs)[0].kind.features).find((f) => f.kind === "extrude");
  assert(extrude?.params?.depth?.v === "half_pitch", "the extrude now reads half_pitch", extrude?.params?.depth);
}
await docPanel().getByRole("button", { name: "Delete pitch" }).click();
const toastEl = page.locator(".ui-toast").filter({ hasText: "Deleted pitch" }).last();
await toastEl.waitFor({ timeout: 10000 });
result.deleteToast = (await toastEl.innerText()).replace(/\s+/g, " ");
assert(/variable half_pitch/.test(result.deleteToast) && /plate · Component 1/.test(result.deleteToast), "deleting pitch names what used it", result.deleteToast);
await toastEl.getByRole("button", { name: "Undo", exact: true }).click();
await row(docPanel(), "pitch").waitFor({ timeout: 10000 });
assert(true, "Undo in the toast brings pitch back", null);
await themed("f18-doc-panel");

step("F18: document variables survive a reload, in every tab");
await page.reload();
if (server) await shell.waitLive(page);
await railButton("Document variables").waitFor({ timeout: 20000 });
await openPanel("Document variables", "doc-variables");
await row(docPanel(), "pitch").waitFor({ timeout: 10000 });
// Server mode set it back to 31 mm for the extrude; local mode left it at 40 mm.
const kept = server ? /31\s*mm/ : /40\s*mm/;
assert(kept.test(await rowText(docPanel(), "pitch")), "pitch keeps its value after a reload", await rowText(docPanel(), "pitch"));
await page.keyboard.press("Escape");

step("R6: renaming a document variable can update what reads it, as one undo step");
{
  await openPanel("Document variables", "doc-variables");
  await row(docPanel(), "pitch").locator("th button").first().click();
  const box = docPanel().getByRole("textbox", { name: "Name of pitch" });
  await box.fill("hole_pitch");
  await box.press("Enter");
  const ask = page.getByRole("dialog", { name: "Rename pitch to hole_pitch" });
  await ask.waitFor({ timeout: 5000 });
  const asked = (await ask.innerText()).replace(/\s+/g, " ");
  assert(/variable half_pitch/.test(asked) && /plate · Component 1/.test(asked), "the choice lists the readers", asked);
  // Enter takes the default (Rename and update): the keyboard path.
  await page.keyboard.press("Enter");
  await row(docPanel(), "hole_pitch").waitFor({ timeout: 10000 });
  result.renameUpdate = await rowText(docPanel(), "half_pitch");
  assert(/hole_pitch \/ 2/.test(await docPanel().getByLabel("half_pitch expression").inputValue()), "half_pitch now reads hole_pitch", await docPanel().getByLabel("half_pitch expression").inputValue());
  await openPanel("Variables", "variables");
  const plateExpr = await panel("variables").getByLabel("plate expression").inputValue().catch(() => "");
  assert(/hole_pitch \* 2/.test(plateExpr), "the studio's plate now reads hole_pitch", plateExpr);
  await sk.headerUndo(page);
  await openPanel("Document variables", "doc-variables");
  await row(docPanel(), "pitch").waitFor({ timeout: 10000 });
  assert(/^pitch \/ 2$/.test(await docPanel().getByLabel("half_pitch expression").inputValue()), "one Undo puts the name and every reader back", await docPanel().getByLabel("half_pitch expression").inputValue());
  // Esc keeps the old name.
  await row(docPanel(), "pitch").locator("th button").first().click();
  const box2 = docPanel().getByRole("textbox", { name: "Name of pitch" });
  await box2.fill("p2");
  await box2.press("Enter");
  await page.getByRole("dialog", { name: "Rename pitch to p2" }).waitFor({ timeout: 5000 });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog", { name: "Rename pitch to p2" }).waitFor({ state: "detached", timeout: 5000 });
  assert(await row(docPanel(), "pitch").count(), "Esc in the choice keeps pitch", await docPanel().innerText());
  await page.keyboard.press("Escape");
}

// ---------------------------------------------------------------- F19
step("F19: the configuration table keeps the variable names in view");
await openPanel("Variables", "variables");
for (const [n, e] of [["plate_w", "80 mm"], ["plate_h", "50 mm"], ["boss_diameter", "12 mm"]]) await addLocalVar(n, e);
await openPanel("Configurations", "configurations");
const cp = panel("configurations");
for (const c of ["Small", "Medium", "Large"]) {
  await cp.getByRole("button", { name: "Add configuration" }).click();
  const field = cp.getByLabel("Configuration name");
  await field.fill(c);
  await field.press("Enter");
  // R7-C: the design table has a row per configuration (its name in the row header).
  await cp.locator("tbody th").filter({ hasText: c }).first().waitFor({ timeout: 10000 });
}
const measure = () =>
  page.evaluate(() => {
    const wrap = document.querySelector('[data-dock-panel="configurations"] .ui-table-wrap');
    const cell = wrap?.querySelector("tbody .ps-config-var");
    const headCell = wrap?.querySelector("thead th");
    if (!wrap || !cell || !headCell) return null;
    wrap.scrollLeft = wrap.scrollWidth;
    const w = wrap.getBoundingClientRect();
    const c = cell.getBoundingClientRect();
    // What shows behind the table: the first ancestor that paints a background.
    let el = wrap;
    while (el && /rgba\(0, 0, 0, 0\)|transparent/.test(getComputedStyle(el).backgroundColor)) el = el.parentElement;
    const panelBg = el ? getComputedStyle(el).backgroundColor : null;
    return {
      scrolls: wrap.scrollWidth > wrap.clientWidth + 1,
      scrollLeft: wrap.scrollLeft,
      cellLeft: Math.round(c.left - w.left),
      headLeft: Math.round(headCell.getBoundingClientRect().left - w.left),
      cellBg: getComputedStyle(cell).backgroundColor,
      panelBg,
      pageScroll: document.scrollingElement.scrollWidth - window.innerWidth,
    };
  });
result.configTable = {};
await themed("f19-configurations", async (theme, width) => {
  await page.waitForTimeout(200);
  const m = await measure();
  result.configTable[`${theme}-${width}`] = m;
  assert(m && m.cellLeft <= 1 && m.headLeft <= 1, `${theme} ${width}: the variable column stays at the left edge while the table scrolls`, m);
  assert(m && m.cellBg === m.panelBg, `${theme} ${width}: the sticky column has the panel's background`, m);
  assert(m && m.pageScroll <= 0, `${theme} ${width}: the page does not scroll sideways`, m);
});
assert(Object.values(result.configTable).some((m) => m?.scrolls && m.scrollLeft > 0), "with 3 configurations the table scrolls sideways inside the panel (at least at 1024 px)", result.configTable);

// ---------------------------------------------------------------- F20, the other way
step("F20: New with OpenSCAD gives both tabs");
await page.goto(`${url}#/`);
await both.waitFor({ timeout: 20000 });
await both.click();
await waitUntil(async () => (await shell.elementTabs(page)).length === 2, { timeout: 20000, message: "two tabs" }).catch(() => {});
result.bothTabs = await shell.elementTabs(page);
assert(result.bothTabs.length === 2 && /Component 1/.test(result.bothTabs[0]) && /\.scad$/.test(result.bothTabs[1]), "New with OpenSCAD makes Component 1 and an OpenSCAD file", result.bothTabs);

await finish(browser, result);
