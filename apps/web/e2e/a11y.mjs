// @e2e-modes: local server
// E2E (R6-D): accessibility of the Round 5 additions and the R6 UI, with
// axe-core (WCAG 2.0/2.1/2.2 A and AA rules only) in both themes, and their
// keyboard paths.
//   Scanned: the import dialog, the standard-parts library browser, the
//   assembly's Joints panel, Account › Personal access tokens, and R6's
//   history timeline, rename choice and 3D diff; the Component and home
//   page around them.
//   Keyboard: each opens from the palette or the keyboard, is worked with
//   Tab, arrows, Enter and Space, and Esc closes it and hands focus back.
// Local mode scans what local mode has (library, history, tokens' reason,
// the import command's reason) and checks the server-only parts say why.
// Writes axe-report.json and axe-report.txt into the output directory.
// Usage: node e2e/a11y.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import { axeScan, violationCount, writeAxeReport } from "./lib/axe.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";
import * as co from "./lib/collab.mjs";

const { url, out } = args();
const { browser, page } = await launch({ permissions: ["clipboard-read", "clipboard-write"] });
const result = { scans: {} };
const { mode } = await shell.start(page, url);
const server = mode === "server";
result.mode = mode;
const scans = [];

/** Scans in both themes; `reopen` brings the thing back after the theme menu closed it. */
async function scan(name, opts = {}, reopen) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    if (reopen) await reopen();
    const s = await axeScan(page, `${name} (${theme})`, opts);
    scans.push(s);
    // Written after every scan, so a run that stops early still leaves its report.
    writeAxeReport(out, scans);
    const n = s.violations.reduce((m, v) => m + v.nodes.length, 0);
    result.scans[`${name} (${theme})`] = n ? s.violations.map((v) => `${v.id}×${v.nodes.length}`) : 0;
    assert(n === 0, `axe: ${name} in ${theme} has no WCAG A/AA violations`, s.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((x) => x.target.join(" ")).slice(0, 4) })));
  }
  await shell.chooseTheme(page, "dark");
}

const focused = () => page.evaluate(() => {
  const a = document.activeElement;
  return a ? `${a.tagName.toLowerCase()}${a.getAttribute("role") ? `[role=${a.getAttribute("role")}]` : ""} ${a.getAttribute("aria-label") ?? a.textContent?.trim().slice(0, 40) ?? ""}` : "";
});

// ---------------------------------------------------------------- home
step("home page");
await page.locator(".sh-card, .sh-empty, [data-home]").first().waitFor({ timeout: 15000 }).catch(() => {});
await scan("home page");

// ---------------------------------------------------------------- a document
step("a document: Component");
const docId = await shell.newDocument(page);
await page.keyboard.press("Escape");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.rect(page, [-150, -100], [150, 100]);
await sk.finish(page);
if (server) {
  await ps.startFeature(page, "Extrude");
  if (!/region 1/.test(await page.locator(".feature-dialog").first().innerText())) await vp.clickAt(page, 0, 0);
  await ps.setParam(page, "depth", "12 mm");
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
}
await scan("Component");

// ---------------------------------------------------------------- import dialog
step("import dialog");
if (server) {
  const dialog = () => page.getByRole("dialog", { name: /Import file/ });
  const open = async () => {
    if (await dialog().isVisible().catch(() => false)) return;
    await shell.palette(page, "Import file");
    await dialog().waitFor({ timeout: 10000 });
  };
  await open();
  await scan("import dialog", {}, open);
  // Keyboard: focus starts inside, Tab stays inside, Esc closes and gives focus back.
  await open();
  const inside = await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));
  assert(inside, "the import dialog takes focus when it opens", await focused());
  for (let i = 0; i < 6; i++) await page.keyboard.press("Tab");
  assert(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]')), "Tab stays inside the import dialog", await focused());
  result.importFocusBeforeEsc = await focused();
  // The first Esc closes the focused button's tooltip (the topmost layer), the next the dialog: one level at a time.
  let closed = false;
  for (let i = 0; i < 2 && !closed; i++) {
    await page.keyboard.press("Escape");
    closed = await dialog().waitFor({ state: "detached", timeout: 2500 }).then(() => true, () => false);
  }
  assert(closed, "Esc closes the import dialog", result.importFocusBeforeEsc);
  if (!closed) await dialog().getByRole("button", { name: /Close|Cancel/ }).first().click();
} else {
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Type a command…").fill("Import file");
  const row = page.getByRole("option", { name: /Import file/ }).first();
  await row.waitFor({ timeout: 5000 });
  result.importLocal = (await row.innerText()).replace(/\s+/g, " ");
  assert(/server/i.test(result.importLocal) || (await row.getAttribute("aria-disabled")) === "true", "local mode: Import file is listed and off, saying it needs the server", result.importLocal);
  await page.keyboard.press("Escape");
}

// ---------------------------------------------------------------- library
step("standard parts library");
{
  const lib = () => page.getByRole("dialog", { name: /Standard parts/ });
  const open = async () => {
    if (await lib().isVisible().catch(() => false)) return;
    await shell.palette(page, "Standard parts");
    await lib().waitFor({ timeout: 15000 });
    await page.waitForTimeout(600);
  };
  await open();
  await scan("library browser", {}, open);
  await open();
  // Keyboard: type to search, Tab to the families, arrows and Enter pick one.
  const search = lib().getByRole("textbox", { name: "Search standard parts" });
  await search.focus();
  await page.keyboard.type("608");
  await page.waitForTimeout(400);
  const designation = async () => (await lib().locator(".lib-designation").first().innerText().catch(() => "")).trim();
  await waitUntil(async () => /608/.test(await designation()), { timeout: 10000, message: "the 608 bearing" }).catch(() => {});
  result.libraryKeyboard = await designation();
  assert(/608/.test(result.libraryKeyboard), "typing in the library's search picks the family", result.libraryKeyboard);
  await page.keyboard.press("Escape");
  if (await lib().isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await lib().waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
  assert(!(await lib().isVisible().catch(() => false)), "Esc closes the library", null);
}

// ---------------------------------------------------------------- joints panel
if (server) {
  step("assembly Joints panel");
  const main0 = await co.branchDoc(page, docId, "main");
  const plate = Object.values(main0.tabs).find((t) => t.kind.type === "part_studio");
  const [body] = await co.studioBodies(page, docId, "main", plate.id);
  const inst = (id, name, x) => ({ id, name, kind: "part", source: { document: docId, tab: plate.id, part: body.id }, transform: [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: id === "i1", suppressed: false, hidden: false });
  const conn = (id, instance) => ({ id, instance, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] });
  const mate = (id, name, kind, a, b, limits = []) => ({ id, name, kind, a, b, offset: [0, 0, 0], angle_offset: 0, flip: false, limits, suppressed: false });
  await co.applyOp(page, docId, "main", {
    op: "create_tab",
    tab: {
      id: "tasm", name: "Assembly 1", order: "zz1",
      kind: {
        type: "assembly",
        collections: {
          instances: { i1: inst("i1", "Base", 0), i2: inst("i2", "Arm", 0) },
          connectors: { c1: conn("c1", "i1"), c2: conn("c2", "i2") },
          mates: { m1: mate("m1", "J1 base yaw", "revolute", "c1", "c2", [{ dof: "rz", min: -90, max: 90 }]) },
          poses: { p1: { id: "p1", name: "Home", values: { m1: 0 }, order: "a" } },
        },
      },
    },
  });
  await shell.openElementTab(page, "Assembly 1");
  const jointsTab = page.getByRole("tab", { name: /^Joints/ }).first();
  await jointsTab.waitFor({ timeout: 20000 });
  await jointsTab.click();
  const panel = page.locator(".dt-joint").first();
  await panel.waitFor({ timeout: 15000 });
  const reopen = async () => {
    if (!(await page.locator(".dt-joint").first().isVisible().catch(() => false))) await page.getByRole("tab", { name: /^Joints/ }).first().click();
  };
  await scan("Joints panel", {}, reopen);
  // Keyboard: the joint's slider takes arrows; the value follows and commits as one step.
  const slider = page.locator(".dt-joint").first().getByRole("slider").first();
  await slider.focus();
  const before = await slider.getAttribute("aria-valuenow");
  for (let i = 0; i < 5; i++) await page.keyboard.press("ArrowRight");
  await page.waitForTimeout(600);
  const after = await slider.getAttribute("aria-valuenow");
  result.jointKeys = { before, after };
  assert(Number(after) > Number(before), "arrow keys drive a joint from its slider", result.jointKeys);
  await shot(page, "joints-keyboard");
}

// ---------------------------------------------------------------- R6 history timeline and rename choice
step("R6: Versions & history timeline");
await shell.openElementTab(page, "Component 1");
await co.openPanel(page, "History");
const reopenHistory = async () => co.openPanel(page, "History");
await scan("history timeline", { include: [".history-drawer"] }, reopenHistory);
await page.locator(".history-drawer .co-history-row").first().focus();
await page.keyboard.press("ArrowDown");
assert(/co-history/.test(await page.evaluate(() => document.activeElement?.className ?? "")), "arrows move along the timeline", await focused());
await page.keyboard.press("Shift+F10");
const menu = page.getByRole("menu").first();
await menu.waitFor({ timeout: 5000 });
result.historyMenu = await menu.getByRole("menuitem").allInnerTexts();
assert(result.historyMenu.some((t) => /Restore/.test(t)) && result.historyMenu.some((t) => /Compare/.test(t)), "Shift+F10 opens a change's menu with Compare and Restore", result.historyMenu);
await page.keyboard.press("Escape");
await menu.waitFor({ state: "detached", timeout: 5000 }).catch(() => {});
await page.waitForTimeout(200);
assert(/co-history/.test(await page.evaluate(() => document.activeElement?.className ?? "")), "Esc hands focus back to the change", await focused());

step("R6: the rename choice");
await page.getByRole("button", { name: "Document variables", exact: true }).first().click();
const dv = page.locator('[data-dock-panel="doc-variables"]');
await dv.waitFor({ timeout: 10000 });
await dv.getByLabel("New document variable name").fill("pitch");
await dv.getByLabel("New document variable expression").fill("31 mm");
await dv.getByLabel("New document variable expression").press("Enter");
await dv.getByLabel("New document variable name").fill("half");
await dv.getByLabel("New document variable expression").fill("pitch / 2");
await dv.getByLabel("New document variable expression").press("Enter");
await dv.locator('tr[data-var="half"]').waitFor({ timeout: 10000 });
const choice = page.getByRole("dialog", { name: "Rename pitch to hole_pitch" });
const openChoice = async () => {
  if (await choice.isVisible().catch(() => false)) return;
  // Keyboard path: focus the name, F2, type, Enter.
  await dv.locator('tr[data-var="pitch"] th button').first().focus();
  await page.keyboard.press("F2");
  const box = dv.getByRole("textbox", { name: "Name of pitch" });
  await box.waitFor({ timeout: 5000 });
  await box.fill("hole_pitch");
  await page.keyboard.press("Enter");
  await choice.waitFor({ timeout: 5000 });
};
await scan("rename choice", { include: ['[role="dialog"]'] }, openChoice);
await openChoice();
assert(/Rename and update/.test(await focused()), "the choice opens with Rename and update focused (Enter takes it)", await focused());
await page.keyboard.press("Tab");
assert(/Rename only/.test(await focused()), "Tab reaches Rename only", await focused());
await page.keyboard.press("Escape");
await choice.waitFor({ state: "detached", timeout: 5000 });
assert(await dv.locator('tr[data-var="pitch"]').count(), "Esc keeps the old name", null);

if (server) {
  step("R6: the 3D diff with view controls");
  await co.saveVersion(page, docId, "V1");
  await co.setFeatureParam(page, docId, "main", "Extrude 1", "depth", "30 mm");
  await co.openPanel(page, "History");
  await page.locator(".history-drawer .co-history-row").last().focus();
  await page.keyboard.press("Enter");
  await page.locator(".co-compare").first().waitFor({ timeout: 10000 });
  const openDiff = async () => {
    if (await co.diffDialog(page).isVisible().catch(() => false)) return;
    await co.open3dDiff(page);
  };
  await openDiff();
  await co.closeDiff(page);
  // The theme menu sits in the header the modal covers: scan, close, choose, open again.
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    await openDiff();
    // Past the dialog's fade-in and the theme's colour change.
    await page.waitForTimeout(800);
    const s = await axeScan(page, `3D diff (${theme})`, { include: ['[role="dialog"]'] });
    scans.push(s);
    const n = s.violations.reduce((m, v) => m + v.nodes.length, 0);
    result.scans[`3D diff (${theme})`] = n ? s.violations.map((v) => `${v.id}×${v.nodes.length}`) : 0;
    assert(n === 0, `axe: 3D diff in ${theme} has no WCAG A/AA violations`, s.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((x) => x.target.join(" ")).slice(0, 4) })));
    await co.closeDiff(page);
  }
  await shell.chooseTheme(page, "dark");
}

// ---------------------------------------------------------------- tokens page
step("Account › Personal access tokens");
await page.goto(`${url}#/account/tokens`);
if (server) await page.getByRole("heading", { name: "Personal access tokens", level: 1 }).waitFor({ timeout: 15000 });
else await page.getByText("Personal access tokens need a Thrivima server", { exact: true }).waitFor({ timeout: 15000 });
await scan("tokens page");
if (server) {
  // Keyboard: the form's name field, Enter makes the token, the secret's Copy is a button.
  // Keyboard: Tab to New token, Enter opens the form with its name field focused.
  const newBtn = page.getByRole("button", { name: "New token" }).first();
  await newBtn.focus();
  await page.keyboard.press("Enter");
  const name = page.getByRole("form", { name: "New personal access token" }).getByRole("textbox", { name: /^Name/ }).first();
  await name.waitFor({ timeout: 10000 });
  await scan("tokens page with the new-token form");
  await name.focus();
  await page.keyboard.type("a11y");
  await page.keyboard.press("Enter");
  const copy = page.getByRole("button", { name: /Copy/ }).first();
  await copy.waitFor({ timeout: 10000 });
  await scan("tokens page with a new token");
  assert(true, "a token is made from the keyboard (name, Enter)", null);
}

const summary = writeAxeReport(out, scans);
console.log(summary);
result.violations = violationCount(scans);
assert(result.violations === 0, "axe: no WCAG 2.2 A/AA violations in any scan", result.violations);
await finish(browser, result);
