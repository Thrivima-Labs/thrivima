// E2E v2 (S4, plan section 4.8): the document shell in either mode.
// @e2e-modes: local server
//
// Usage: node e2e/shell.mjs [url] [outDir] [serverLog]
//
//   1 No sideways page scroll at 1024, 1280, 1366, 1440 and 1920 px with 8
//     tabs; the header is 44 px and nothing in it wraps or is cut off.
//   2 Element tabs: rename (menu and F2), duplicate, delete with Undo, move by
//     keyboard, by the context menu and by dragging; they keep `.tab`.
//   3 With a document panel open in the dock and a feature dialog open, the
//     point at the dialog's Done button hits that button.
//   6 The first paint is themed before JS loads; the splash is centred; a
//     missing document or address offers a way on.
//   Also: Preferences and Help from the header, the Export menu (C6), renaming
//   the document, and signing out without a request coming back 401.
//
// Round 2 (critics' findings and the UX addendum):
//   - Ctrl+K opens the palette on the home page and Learn; every row has a
//     glyph; 'fil' selects Fillet with its shortcut chip and Enter starts it;
//     no duplicate rows (Show history / Versions & history).
//   - Home: the Start row, cards with a menu, right-click / Shift+F10 menus on
//     cards, projects, tabs, the dock rail and the branch chip that open inside
//     the window and give focus back on Esc (UX-B); the 820x1180 layout keeps
//     the navigation one row; Learn and Team keep the signed-in header.
//   - Focus moves into the new tab's content; the header never clips (no
//     overflow) and Undo says what it reverts.
//   - The open dock panel survives a branch switch (server).
//   - The welcome dialog is a modal (focus stays inside, Esc closes it), and a
//     wrong password is a sentence on the field, with nothing moving (server).
//
// Round 3 (M3: first run, help and auth):
//   8 The welcome waits for a persona, moves nothing as it recommends, and
//     opens a lesson (server: made through the API; local: the sample's
//     lesson, never a Component one) with a coach mark on the real control;
//     steps tick, the mark moves on, a reload keeps the run.
//   5 The sample opens on its OpenSCAD tab, fitted to the view.
//   9 F1 opens help in the dock (a Component, a feature dialog, an OpenSCAD
//     tab), with search, Back and lesson links, in this window; the palette
//     finds the assistant, or says why not. Learn keeps the header, groups
//     tools under glyphs, resets scroll, links guides and commands, and shows
//     recorded lesson progress.
//  10 Sign-in: a brand panel, SSO as a quiet link, a password toggle.
//  11 The window title; following someone frames the view in their colour
//     with a "Following Bob · Esc to stop" chip (server, two users).
import { api, args, assert, finish, launch, newPage, shot, step, waitUntil, watch } from "./lib/common.mjs";
import * as co from "./lib/collab.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as shell from "./lib/shell.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";

const { url } = args();
const { browser, context, page } = await launch({ viewport: { width: 1440, height: 900 } });
const WIDTHS = [1024, 1280, 1366, 1440, 1920];
const result = {};

step("home: palette, Start row, menus (R2)");
const { mode, user } = await shell.start(page, url, { name: "Ada Lovelace", prefix: "shell" });
result.mode = mode;
await homeChecks();

step("a document with 8 tabs");
const docId = await shell.newDocument(page);
if (mode === "server") await shell.waitLive(page);
await page.locator(".tab, .sh-doc-element").first().waitFor({ timeout: 20000 });
// D-14: the new document opens with its name ready to type over.
const nameField = page.getByRole("textbox", { name: "Document name" });
assert(await nameField.isVisible().catch(() => false), "a new document opens with its name in edit mode");
await nameField.fill("Bracket assembly, rev B");
await page.keyboard.press("Enter");
await page.getByRole("button", { name: "Bracket assembly, rev B" }).first().waitFor();
// F20: a new document is one Component, so the OpenSCAD file comes from "Add tab" like the rest.
const kinds = mode === "server" ? ["OpenSCAD file", "Assembly", "Drawing", "Bill of materials", "Component", "OpenSCAD file", "Component"] : ["OpenSCAD file", "Component", "OpenSCAD file", "Component", "OpenSCAD file", "Component", "OpenSCAD file"];
for (const k of kinds) await shell.addTab(page, k);
let tabs = await shell.waitElementTabs(page, (t) => t.length === 8, { message: "8 tabs" });
assert(tabs.length === 8, "the document has 8 tabs", tabs);
// Usability R1: after Add tab, focus is in the new tab's content, not back on "+" or on <body>.
const focusAfterAdd = await waitUntil(() => page.evaluate(() => !!document.activeElement?.closest("[data-sh-main]")), { timeout: 3000, message: "focus in the new tab" }).catch(() => false);
assert(focusAfterAdd, "after Add tab, focus moves into the new tab's content", await page.evaluate(() => document.activeElement?.className ?? null));
if (mode === "local") {
  const add = await addMenuState();
  // R5-A adds "Import file…", off with its own reason (the server's geometry kernel). R6: drawings work locally (OpenSCAD tabs' meshes).
  assert(add.disabled.join() === "Assembly,Bill of materials,Import file…", 'local mode lists Assembly, BOM and Import file… disabled in "Add tab" (Drawing is on)', add);
  assert(add.reasons.slice(0, 2).every((r) => r.includes("Requires a Thrivima server")) && /needs the Thrivima server/.test(add.reasons[2] ?? ""), "each says it needs a Thrivima server", add.reasons);
}

step("1: no sideways scroll, a 44 px header, nothing wraps");
await shell.openElementTab(page, tabs[0]);
const widths = {};
for (const width of WIDTHS) {
  await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
  await page.waitForTimeout(350);
  const m = await measureLayout();
  widths[width] = m;
  assert(m.pageScrollX <= 0, `${width} px: the page does not scroll sideways`, m);
  assert(Math.abs(m.headerHeight - 44) < 0.5, `${width} px: the header is 44 px`, m.headerHeight);
  assert(m.wrapped.length === 0, `${width} px: nothing in the header wraps`, m.wrapped);
  assert(m.clipped.length === 0, `${width} px: nothing in the header is cut off`, m.clipped);
  assert(m.offscreen.length === 0, `${width} px: the header and tab controls are on screen`, m.offscreen);
}
result.widths = widths;
await shot(page, "1-header-1920");
await page.setViewportSize({ width: 1440, height: 900 });

step("2: rename, duplicate, delete with undo, reorder");
// The classic strip (Preferences, Layout) keeps its own behaviour while it is offered; the navigator is 2b.
await shell.setElementList(page, "strip");
if (mode === "server") await shell.waitLive(page);
await page.locator(".sh-etab").first().waitFor({ timeout: 20000 });
tabs = await shell.elementTabs(page);
await shell.renameElementTab(page, 1, "Bracket body");
tabs = await shell.waitElementTabs(page, (t) => t[1] === "Bracket body", { message: "the renamed tab" });
assert(tabs[1] === "Bracket body", "rename from the context menu", tabs);
await shell.renameElementTab(page, 2, "Cover plate", { via: "F2" });
tabs = await shell.waitElementTabs(page, (t) => t[2] === "Cover plate", { message: "the tab renamed with F2" });
assert(tabs[2] === "Cover plate", "rename with F2", tabs);
assert(await page.locator(".tab").nth(2).evaluate((el) => el === document.activeElement), "focus is back on the tab after renaming", null);

await shell.elementTabMenu(page, 1, "Duplicate");
tabs = await shell.waitElementTabs(page, (t) => t.length === 9, { message: "the duplicate" });
assert(tabs[2] === "Bracket body copy", "the copy sits right after its original", tabs);
assert((await shell.activeElementTab(page)) === "Bracket body copy", "the copy opens", await shell.activeElementTab(page));

const before = await shell.elementTabs(page);
await shell.elementTabMenu(page, 2, "Delete");
tabs = await shell.waitElementTabs(page, (t) => t.length === 8, { message: "the deleted tab to go" });
assert(!tabs.includes("Bracket body copy"), "delete removes the tab at once", tabs);
await page.getByRole("button", { name: "Undo", exact: true }).last().click();
tabs = await shell.waitElementTabs(page, (t) => t.length === 9, { message: "Undo to bring the tab back" });
assert(JSON.stringify(tabs) === JSON.stringify(before), "Undo puts the tab back where it was", { before, tabs });

// Keyboard: Mod+Shift+→ moves the focused tab and keeps focus on it.
await page.locator(".tab").nth(0).focus();
await page.keyboard.press("ControlOrMeta+Shift+ArrowRight");
tabs = await shell.waitElementTabs(page, (t) => t[1] === before[0], { message: "the keyboard move" });
assert(tabs[1] === before[0] && tabs[0] === before[1], "Mod+Shift+→ moves a tab right", tabs);
assert(await page.locator(".tab").nth(1).evaluate((el) => el === document.activeElement), "the moved tab keeps focus", null);
await page.keyboard.press("ArrowLeft");
assert(await page.locator(".tab").nth(0).evaluate((el) => el === document.activeElement), "← moves focus to the previous tab", null);
await shell.elementTabMenu(page, 1, "Move left");
tabs = await shell.waitElementTabs(page, (t) => t[0] === before[0], { message: "Move left" });
assert(JSON.stringify(tabs) === JSON.stringify(before), "Move left from the context menu", tabs);

// Drag the second tab past the middle of the fifth.
const from = await page.locator(".tab").nth(1).boundingBox();
const to = await page.locator(".tab").nth(4).boundingBox();
await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
await page.mouse.down();
await page.mouse.move(from.x + from.width / 2 + 10, from.y + from.height / 2, { steps: 2 });
await page.mouse.move(to.x + to.width * 0.75, to.y + to.height / 2, { steps: 8 });
await page.mouse.up();
tabs = await shell.waitElementTabs(page, (t) => t[4] === before[1], { message: "the dragged tab" });
assert(tabs[4] === before[1] && tabs[1] === before[2], "dragging moves a tab", tabs);
assert((await page.locator(".tab").count()) === tabs.length, "every element tab keeps the class `tab`", tabs.length);

// Too many tabs for the strip: they scroll on request and stay where they were scrolled; All tabs lists them all.
await page.setViewportSize({ width: 820, height: 900 });
const scrollRight = page.getByRole("button", { name: "Scroll tabs right", exact: true });
for (let i = 0; i < 8 && (await scrollRight.getAttribute("aria-disabled")) !== "true"; i++) {
  // It can reach the end, and disable, between the check and the click.
  await scrollRight.click({ timeout: 2000 }).catch(() => {});
  await page.waitForTimeout(450);
}
// Anything else that re-renders the page (here the dock) must leave the strip where the user scrolled it.
await page.getByRole("button", { name: "Versions & history", exact: true }).click();
await page.getByRole("region", { name: "Versions & history", exact: true }).waitFor();
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
const end = await page.locator(".sh-etabs-list").evaluate((el) => ({ left: Math.round(el.scrollLeft), max: el.scrollWidth - el.clientWidth }));
assert(end.max > 0 && end.left >= end.max - 2, "Scroll tabs right reaches the strip's end and it stays there", end);
await page.getByRole("button", { name: "All tabs", exact: true }).click();
// All tabs is a list with a search field (IA.md section 4): each option holds the name, the kind and the state.
const listed = (await page.getByRole("listbox", { name: "Tabs" }).locator(".sh-tabnav-name").allInnerTexts()).map((t) => t.trim());
await page.keyboard.press("Escape");
await page.getByRole("listbox", { name: "Tabs" }).waitFor({ state: "hidden" });
assert(JSON.stringify(listed) === JSON.stringify(tabs), "All tabs lists every tab in order", listed);
await page.setViewportSize({ width: 1440, height: 900 });
await page.reload();
tabs = await shell.waitElementTabs(page, (t) => t.length === 9 && t[4] === before[1], { timeout: 20000, message: "the order after a reload" });
assert(tabs[4] === before[1], "the new order is saved", tabs);
await shot(page, "2-tabs");

step("2b: the Document navigator (the default)");
await shell.setElementList(page, "navigator");
if (mode === "server") await shell.waitLive(page);
// A Component, so the left dock (and the navigator at its top) is showing.
await page.locator(".sh-doc-element").click();
await page.getByRole("combobox", { name: "Find an element" }).fill("component");
await page.locator(".sh-tabnav-row").first().click();
await page.locator(".sh-docnav").waitFor({ timeout: 20000 });
assert((await page.locator(".sh-etabs").count()) === 0, "no strip of tabs along the bottom by default", null);
const groupNames = (await page.locator(".sh-docnav-group-name").allInnerTexts()).map((t) => t.trim());
const order = ["Components", "Assemblies", "Drawings", "Bills of materials", "Code", "Manufacture", "Imported", "Standard parts"];
assert(groupNames.includes("Components") && groupNames.includes("Code"), "the navigator groups elements by kind", groupNames);
assert(JSON.stringify(groupNames) === JSON.stringify(order.filter((g) => groupNames.includes(g))), "groups come in their fixed order", groupNames);
const openName = await shell.activeElementTab(page);
const activeRow = page.locator(".sh-docnav-row.is-active");
assert((await activeRow.count()) === 1 && (await activeRow.innerText()).trim() === openName, "the open element's row is marked, and the header names it", { openName });
assert((await activeRow.getAttribute("aria-selected")) === "true" && (await page.getByRole("tree", { name: "Elements" }).count()) === 1, "an ARIA tree with the open row selected", null);
// F2 renames in place.
await activeRow.focus();
await page.keyboard.press("F2");
const navField = page.getByRole("textbox", { name: "Element name" });
await navField.fill("Main body");
await page.keyboard.press("Enter");
await navField.waitFor({ state: "hidden" });
await waitUntil(async () => (await shell.activeElementTab(page)) === "Main body", { timeout: 5000, message: "the rename" }).catch(() => {});
assert((await shell.activeElementTab(page)) === "Main body", "F2 renames the element from the navigator", await shell.activeElementTab(page));
// Mod+Shift+↓ moves it down inside its group, and focus stays on it.
const compRows = () => page.locator('.sh-docnav-section[data-group="components"] .sh-docnav-row').allInnerTexts().then((a) => a.map((t) => t.trim()));
const compBefore = await compRows();
const at = compBefore.indexOf("Main body");
if (at >= 0 && at < compBefore.length - 1) {
  await page.locator(".sh-docnav-row", { hasText: "Main body" }).focus();
  await page.keyboard.press("ControlOrMeta+Shift+ArrowDown");
  await waitUntil(async () => (await compRows()).indexOf("Main body") === at + 1, { timeout: 5000, message: "the move" }).catch(() => {});
  const compAfter = await compRows();
  assert(compAfter.indexOf("Main body") === at + 1, "Mod+Shift+↓ moves an element down within its group", { compBefore, compAfter });
  assert(await page.locator(".sh-docnav-row", { hasText: "Main body" }).evaluate((el) => el === document.activeElement), "the moved row keeps focus", null);
}
// A folded group stays folded after a reload.
await page.locator('.sh-docnav-group[data-group="code"] .sh-docnav-group-head').click();
assert((await page.locator('.sh-docnav-section[data-group="code"] .sh-docnav-row').count()) === 0, "a group folds", null);
await page.reload();
if (mode === "server") await shell.waitLive(page);
await page.locator(".sh-docnav").waitFor({ timeout: 20000 });
assert((await page.locator('.sh-docnav-group[data-group="code"]').getAttribute("aria-expanded")) === "false", "a folded group stays folded after a reload", null);
await page.locator('.sh-docnav-group[data-group="code"] .sh-docnav-group-head').click();
// Alt+0 opens the header's switcher; it lists every element.
await page.locator(".sh-docnav-row.is-active").focus();
await page.keyboard.press("Alt+0");
const finder = page.getByRole("combobox", { name: "Find an element" });
assert(await finder.waitFor({ timeout: 3000 }).then(() => true, () => false), "Alt+0 opens the element switcher", null);
const switcherCount = await page.locator(".sh-tabnav-row").count();
await page.keyboard.press("Escape");
assert(switcherCount === (await shell.elementTabs(page)).length, "the switcher lists every element", switcherCount);
// The whole section folds to its heading, which then names the open element.
await page.locator(".sh-docnav-title").click();
assert((await page.locator(".sh-docnav-tree").count()) === 0 && (await page.locator(".sh-docnav-current-name").innerText()).trim() === "Main body", "the Document section folds to one row naming the open element", null);
await page.locator(".sh-docnav-title").click();
await shot(page, "2b-navigator");
// Later steps find the element by its first name.
await page.locator(".sh-docnav-row", { hasText: "Main body" }).focus();
await page.keyboard.press("F2");
await navField.fill(openName);
await page.keyboard.press("Enter");
await navField.waitFor({ state: "hidden" });

step("palette in a document: 'fil' starts Fillet (R2)");
await shell.openElementTab(page, tabs[0]);
await page.getByRole("button", { name: "Extrude", exact: true }).first().waitFor({ timeout: 20000 });
const browse = await paletteRows("");
const labels = browse.map((r) => r.label);
assert(browse.length > 5 && browse.every((r) => r.icon), "every palette row has a glyph", browse.filter((r) => !r.icon).map((r) => r.label));
assert(new Set(labels).size === labels.length, "no row is listed twice", labels.filter((l, i) => labels.indexOf(l) !== i));
assert(!labels.includes("Show history") && labels.filter((l) => l === "Versions & history").length === 1, "Versions & history is listed once, with no 'Show history' twin", labels);
const fil = await paletteRows("fil", { keepOpen: true });
result.paletteFil = fil.slice(0, 3);
assert(fil[0]?.label === "Fillet" && fil[0]?.selected, "'fil' ranks Fillet first and selects it", fil.slice(0, 3));
assert(/Shift/.test(fil[0]?.kbd ?? "") && /F/.test(fil[0]?.kbd ?? ""), "Fillet shows its shortcut chip", fil[0]);
await page.keyboard.press("Enter");
const filletDone = page.getByRole("button", { name: "Done", exact: true }).first();
const started = await filletDone.waitFor({ timeout: 10000 }).then(() => true, () => false);
assert(started, "Enter on Fillet starts the Fillet feature", null);
if (started) {
  await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
  await filletDone.waitFor({ state: "hidden" });
}

step("context menus open in the window and give focus back (UX-B)");
await contextMenuCheck(page.locator(".tab").nth(1), "element tab");
await contextMenuCheck(page.getByRole("button", { name: "Versions & history", exact: true }), "dock rail button", /Open Versions & history/);
if (mode === "server") await contextMenuCheck(page.getByRole("button", { name: /^Branch: / }), "branch chip", /Versions & history/);

step("the header never clips and Undo says what it reverts (R2)");
const headerOverflow = await page.locator("header.sh-header").evaluate((el) => getComputedStyle(el).overflow);
assert(!/hidden|clip/.test(headerOverflow), "the header does not clip what opens from it", headerOverflow);
// A tab without an Undo of its own (OpenSCAD) uses the document's, which names the step.
const scadTab = tabs.findIndex((t) => /\.scad$/.test(t));
if (scadTab >= 0) {
  await shell.openElementTab(page, tabs[scadTab]);
  const victim = tabs.findIndex((t, i) => i !== scadTab && i > 0);
  await shell.elementTabMenu(page, victim, "Delete");
  await shell.waitElementTabs(page, (t) => t.length === tabs.length - 1, { message: "the tab to go" });
  await page.mouse.move(10, 400);
  const undo = page.locator("header").getByRole("button", { name: "Undo", exact: true });
  await undo.hover();
  const tip = await page.getByRole("tooltip").first().innerText({ timeout: 3000 }).catch(() => "");
  result.undoTooltip = tip;
  assert(/Undo: Delete tab/.test(tip), "the header Undo's tooltip names the step it reverts", tip);
  await undo.click();
  tabs = await shell.waitElementTabs(page, (t) => t.length === 9, { message: "Undo to restore the tab" });
  await page.mouse.move(10, 400);
}

step("document name, Export, Help and Preferences");
assert(await page.getByRole("button", { name: "Bracket assembly, rev B" }).first().isVisible(), "the document's new name survives a reload", null);
await shell.openElementTab(page, tabs[0]);
const exportItems = await shell.headerExportItems(page);
result.exportItems = exportItems;
assert(["STEP (AP214)", "STL", "DXF (flat pattern)"].every((f) => exportItems.includes(f)), "Export lists the Component's formats", exportItems);
if (mode === "local") {
  await shell.headerExportButton(page).click();
  const disabled = await page.getByRole("menuitem", { name: "STEP (AP214)" }).getAttribute("aria-disabled");
  await page.keyboard.press("Escape");
  assert(disabled === "true", "local mode lists server exports disabled", disabled);
}
await page.getByRole("button", { name: "Help", exact: true }).click();
await page.getByRole("menuitem", { name: "Keyboard shortcuts" }).click();
const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" });
await sheet.waitFor();
assert((await sheet.innerText()).includes("Command palette"), "the shortcuts sheet lists the palette's shortcut", null);
await page.keyboard.press("Escape");
await sheet.waitFor({ state: "hidden" });
const account = page.getByRole("button", { name: mode === "server" ? "Account" : "Preferences", exact: true });
await account.click();
await shell.menuRadio(page, "Theme", "Paper (light)");
await waitUntil(() => page.evaluate(() => document.documentElement.dataset.theme === "light"), { message: "the light theme" });
await account.click();
await shell.menuRadio(page, "Mouse navigation", "Onshape");
const prefs = await page.evaluate(() => ({ theme: localStorage.getItem("graphicad.pref.theme"), nav: localStorage.getItem("graphicad.pref.nav") }));
assert(prefs.theme === '"light"' && prefs.nav === '"onshape"', "theme and mouse preset change from the header", prefs);
await account.click();
await shell.menuRadio(page, "Theme", "Graphite (dark)");
await account.click();
await shell.menuRadio(page, "Mouse navigation", "Thrivima");

step("3: the dock beside a feature dialog");
const panel = mode === "server" ? "Comments" : "Versions & history";
for (const width of [1440, 1280]) {
  await page.setViewportSize({ width, height: 900 });
  await shell.openElementTab(page, tabs[0]);
  const mainBefore = await page.locator(".sh-doc-main").evaluate((el) => el.getBoundingClientRect().width);
  const rail = page.getByRole("button", { name: panel, exact: true });
  await rail.click();
  await page.getByRole("region", { name: panel, exact: true }).waitFor();
  assert((await rail.getAttribute("aria-expanded")) === "true", `${width} px: the rail button says the panel is open`, null);
  const focused = await page.evaluate(() => document.activeElement?.textContent ?? "");
  assert(focused === panel, `${width} px: focus moves to the panel`, focused);
  const mainAfter = await page.locator(".sh-doc-main").evaluate((el) => el.getBoundingClientRect().width);
  assert(mainAfter < mainBefore - 200, `${width} px: the dock pushes the canvas`, { mainBefore, mainAfter });
  await page.getByRole("button", { name: "Extrude", exact: true }).first().click();
  const done = page.getByRole("button", { name: "Done", exact: true }).first();
  await done.waitFor();
  await page.waitForTimeout(400);
  const hit = await done.evaluate(hitsItself);
  assert(hit.hits, `${width} px: elementFromPoint at Done returns Done`, hit);
  if (width === 1440) await shot(page, "3-dock-and-dialog");
  // Esc in the panel closes it and hands focus back to the rail.
  await page.getByRole("region", { name: panel, exact: true }).locator(".ui-dock-panel-title").focus();
  await page.keyboard.press("Escape");
  await page.getByRole("region", { name: panel, exact: true }).waitFor({ state: "hidden" });
  assert(await rail.evaluate((el) => el === document.activeElement), `${width} px: Esc closes the panel and focus returns to the rail`, null);
  await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
  await done.waitFor({ state: "hidden" });
}
// Below 1280 px the dock overlays the canvas and leaves its size alone (D-9).
await page.setViewportSize({ width: 1024, height: 768 });
await page.waitForTimeout(300);
const narrowBefore = await page.locator(".sh-doc-main").evaluate((el) => el.getBoundingClientRect().width);
await page.getByRole("button", { name: panel, exact: true }).click();
await page.getByRole("region", { name: panel, exact: true }).waitFor();
const narrowAfter = await page.locator(".sh-doc-main").evaluate((el) => el.getBoundingClientRect().width);
assert(narrowAfter === narrowBefore, "1024 px: the dock overlays the canvas without resizing it", { narrowBefore, narrowAfter });
// The floating feature dialog (S2, D-9) sits top-left, clear of the overlaid dock.
await page.getByRole("button", { name: "Extrude", exact: true }).first().click();
const narrowDone = page.getByRole("button", { name: "Done", exact: true }).first();
await narrowDone.waitFor({ state: "attached" });
await page.waitForTimeout(400);
assert(await narrowDone.evaluate((el) => !!el.closest(".ui-floating")), "1024 px: the feature dialog floats");
const hit = await narrowDone.evaluate(hitsItself);
assert(hit.hits, "1024 px: with the dock over the canvas, elementFromPoint at the floating dialog's Done returns Done", hit);
await page.getByRole("region", { name: panel, exact: true }).locator(".ui-dock-panel-title").focus();
await page.keyboard.press("Escape");
await page.getByRole("region", { name: panel, exact: true }).waitFor({ state: "hidden" });
await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
await narrowDone.waitFor({ state: "hidden" });
await page.setViewportSize({ width: 1440, height: 900 });

step("6: themed first paint, centred splash, recovery pages");
result.splash = await splashChecks();
await notFoundCheck("document", `${url}#/d/${mode === "server" ? "00000000-0000-4000-8000-000000000000" : "local-missing"}`, mode === "server" ? "This document can't be opened" : "This document isn't in this browser");
await notFoundCheck("address", `${url}#/no-such-page`, "There's nothing at this address");

// ---------------------------------------------------------------- M3: first run, help and auth
{
step("M3 11: the window title names the document and the tab");
await shell.openDocument(page, url, docId);
if (mode === "server") await shell.waitLive(page);
await page.locator(".tab, .sh-doc-element").first().waitFor({ timeout: 20000 });
await shell.openElementTab(page, tabs[0]);
const docTitle = await waitUntil(async () => {
  const t = await page.title();
  return /^Bracket assembly, rev B – .+ – Thrivima$/.test(t) ? t : null;
}, { message: "the document's window title" }).catch(() => page.title());
result.docTitle = docTitle;
assert(/^Bracket assembly, rev B – .+ – Thrivima$/.test(docTitle), "document.title reads ${doc} – ${tab} – Thrivima", docTitle);

step("M3 9: Help opens beside the work: F1, search, Back, links");
await shell.openElementTab(page, tabs[0]);
await page.keyboard.press("Escape");
await page.locator("body").press("F1");
const firstHelp = await shell.helpHeading(page);
result.f1PartStudio = firstHelp;
assert(firstHelp === "Thrivima in 5 minutes", "F1 in a Component opens its help in the dock", firstHelp);
assert(context.pages().length === 1, "help stays in this window (no new browser tab)", context.pages().length);
const helpSearch = shell.helpPanel(page).getByRole("textbox", { name: "Search help" });
await helpSearch.fill("fillet");
await helpSearch.press("Enter");
const filletHelp = await shell.helpHeading(page, "Fillet");
assert(filletHelp === "Fillet", "searching the panel opens the tool's page", filletHelp);
await shell.helpPanel(page).getByRole("button", { name: "Back", exact: true }).click();
await shell.helpHeading(page, "Thrivima in 5 minutes");
const lessonLink = shell.helpPanel(page).getByRole("link", { name: "Your first part" });
assert((await lessonLink.getAttribute("href")) === "#/learn/lesson:first-part", "a guide's reference to a lesson is a link", await lessonLink.getAttribute("href"));
await lessonLink.click();
await shell.helpHeading(page, "Your first part");
assert(await shell.helpPanel(page).getByRole("button", { name: "Follow here" }).isVisible(), "a lesson's page in the panel can run it over this document", null);
await shot(page, "m3-help-panel");
if (mode === "server") {
  // F1 inside a feature dialog is that tool's help, and the dialog keeps its draft.
  await ps.startFeature(page, "Fillet");
  await page.keyboard.press("F1");
  const dialogHelp = await shell.helpHeading(page, "Fillet");
  assert(dialogHelp === "Fillet", "F1 in the Fillet dialog opens Fillet's help", dialogHelp);
  assert(await page.getByRole("dialog", { name: /Fillet/ }).first().isVisible(), "the feature dialog stays open beside its help", null);
  await ps.dialogCancel(page);
}
// The palette finds the assistant: in a Component, and in an OpenSCAD tab (its own, for the code).
const assistantRows = await paletteTexts("assistant");
result.paletteAssistant = assistantRows.slice(0, 3);
assert(/Assistant/.test(assistantRows[0] ?? ""), "the palette finds the assistant", assistantRows.slice(0, 3));
const helpScadTab = tabs.find((t) => /\.scad|OpenSCAD/.test(t));
if (helpScadTab) {
  await shell.openElementTab(page, helpScadTab);
  await page.waitForTimeout(500);
  await page.locator("body").press("F1");
  const scadHelp = await shell.helpHeading(page, "OpenSCAD file");
  assert(scadHelp === "OpenSCAD file", "F1 in an OpenSCAD tab opens the OpenSCAD help", { heading: scadHelp, tab: await shell.activeElementTab(page), focus: await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 100)) });
  const off = await paletteTexts("assistant");
  // OpenSCAD tabs have their own assistant (it edits the code), so it runs here too.
  assert(off.some((r) => /^Assistant/.test(r) && /OpenSCAD code/.test(r)), "in an OpenSCAD tab the palette opens the OpenSCAD assistant", off.slice(0, 3));
}
await shell.helpPanel(page).getByRole("heading", { level: 2, name: "Help topics" }).focus().catch(() => {});
await page.keyboard.press("Escape");
await shell.helpPanel(page).waitFor({ state: "detached", timeout: 3000 }).catch(() => {});

step("M3 8: the welcome opens a lesson on the real controls");
await shell.reopenWelcome(page, url);
const welcome = page.getByRole("dialog", { name: "Welcome to Thrivima" });
const startButton = welcome.locator(".ui-dialog-footer button").last();
assert((await startButton.getAttribute("aria-disabled")) === "true", "Start waits for a choice of persona", await startButton.innerText());
const footerBefore = await welcome.locator(".ui-dialog-footer").boundingBox();
await welcome.locator('[data-persona="beginner"]').check();
const footerAfter = await welcome.locator(".ui-dialog-footer").boundingBox();
assert(footerBefore && footerAfter && Math.abs(footerBefore.y - footerAfter.y) < 1, "choosing a persona moves nothing in the dialog", { before: footerBefore?.y, after: footerAfter?.y });
const recText = await welcome.locator(".sh-welcome-rec").innerText();
result.welcome = recText.split("\n").slice(0, 3);
assert(mode === "server" ? /Your first part/.test(recText) : !/Your first part/.test(recText), mode === "server" ? "a beginner is offered the first-part lesson" : "local mode never offers a Component lesson", recText);
await shot(page, "m3-welcome");
await startButton.click();
await page.locator(".lesson").first().waitFor({ timeout: 30000 });
const lessonDoc = /#\/d\/([^/]+)/.exec(page.url())?.[1];
if (mode === "server") {
  await shell.waitLive(page);
  const made = await api(page, "GET", `/documents/${lessonDoc}`);
  assert(made?.name === "Lesson: Your first part", "the lesson's document was made through the API", made?.name);
} else {
  assert(/enclosure\.scad/.test(await shell.activeElementTab(page)), "the local lesson opens on the sample's OpenSCAD tab", await shell.activeElementTab(page));
  const framed = await waitUntil(async () => {
    const f = await shell.modelFramed(page);
    return f.framed ? f : null;
  }, { timeout: 15000, message: "the sample framed" }).catch(() => shell.modelFramed(page));
  result.sampleFramed = framed;
  assert(framed.framed, "the sample opens fitted to the view", framed);
}
const target = mode === "server" ? page.locator(".tree li", { hasText: /^\s*Top\s*$/ }).first() : page.getByRole("radio", { name: /^Customizer/ }).or(page.getByRole("tab", { name: /^Customizer/ })).first();
const mark = await shell.coachMark(page);
result.coach = mark;
assert(shell.ringAround(mark, await target.boundingBox()), "the coach mark rings the control the first step needs", { mark, box: await target.boundingBox() });
await shot(page, "m3-lesson-coach");
const before = await shell.lessonDoneCount(page);
if (mode === "server") {
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
} else {
  await target.click();
  await shell.lessonDoneCount(page, { atLeast: before + 1 });
  const width = page.locator('[data-param="width"] input').last();
  await width.fill("80");
  await width.press("Enter");
}
const want = mode === "server" ? 1 : 2;
const ticked = await shell.lessonDoneCount(page, { atLeast: want, timeout: 10000 });
assert(ticked >= want, "the lesson ticks steps as they are done", ticked);
const next = mode === "server" ? page.getByRole("button", { name: "Rectangle", exact: true }).first() : page.getByRole("radio", { name: /^Code/ }).or(page.getByRole("tab", { name: /^Code/ })).first();
const moved = await waitUntil(async () => shell.ringAround(await shell.coachMark(page, { timeout: 2000 }), await next.boundingBox()), { timeout: 6000, message: "the coach mark on the next control" }).catch(() => false);
assert(moved, "the coach mark moves on to the next step's control", await shell.coachMark(page, { timeout: 500 }));
await page.reload();
await page.locator(".lesson").first().waitFor({ timeout: 30000 });
const kept = await shell.lessonDoneCount(page, { atLeast: want });
assert(kept >= want, "a reload keeps the lesson and its ticks", kept);

step("M3 9: Learn: the shell's header, category glyphs, links, scroll, progress");
await page.goto(`${url}#/learn`);
await page.getByRole("heading", { name: "Learn Thrivima" }).waitFor({ timeout: 20000 });
assert(await page.locator("header").getByRole("button", { name: mode === "server" ? "Account" : "Preferences", exact: true }).isVisible(), "Learn keeps the header and the account menu", null);
const progressCard = page.locator(".sh-lesson-card", { hasText: mode === "server" ? "Your first part" : "OpenSCAD with the Customizer" });
const progressText = await progressCard.innerText();
result.learnProgress = progressText.split("\n").filter((l) => /steps|Completed/.test(l));
assert(new RegExp(`${want} of ${mode === "server" ? 5 : 4} steps`).test(progressText), "Learn shows the lesson's recorded progress", result.learnProgress);
if (mode === "server") {
  // Round 4: progress belongs to the account. The server holds it, and another browser shows it.
  const kept = await waitUntil(async () => ((await api(page, "GET", "/me/lessons"))?.["first-part"]?.done ?? 0) >= want, { timeout: 10000, message: "the server to hold the lesson's progress" }).then(() => true, () => false);
  assert(kept, "the server keeps the lesson's progress", await api(page, "GET", "/me/lessons"));
  const elsewhere = await newPage(browser, { label: "ada-elsewhere" });
  await elsewhere.goto(`${url}#/`);
  await elsewhere.evaluate(() => localStorage.setItem("graphicad.onboarded", "1"));
  await elsewhere.reload();
  await shell.signIn(elsewhere, user.email, user.password);
  await elsewhere.goto(`${url}#/learn`);
  const card = elsewhere.locator(".sh-lesson-card", { hasText: "Your first part" });
  const shown = await waitUntil(async () => new RegExp(`${want} of 5 steps`).test(await card.innerText()), { timeout: 15000, message: "the progress in another browser" }).then(() => true, () => false);
  assert(shown, "another browser signed in to the same account shows the progress", await card.innerText().catch(() => ""));
  result.progressElsewhere = shown;
  await elsewhere.context().close();
}
const cats = await page.locator(".learn-nav .sh-learn-navtitle").evaluateAll((els) => els.map((e) => ({ text: (e.textContent ?? "").trim(), glyph: !!e.querySelector("svg") })));
assert(cats.some((c) => c.text === "Solid") && cats.every((c) => c.glyph), "tool categories have glyphs", cats.map((c) => c.text));
await shell.learnOpenTool(page, "Hole");
await page.locator(".learn-main").evaluate((el) => el.scrollTo({ top: 5000 }));
await shell.learnOpenTool(page, "Fillet");
const scrollTop = await page.locator(".learn-main").evaluate((el) => el.scrollTop);
assert(scrollTop === 0, "a new topic starts at its top", scrollTop);
assert(/^Fillet – Learn – Thrivima$/.test(await page.title()), "Learn's window title names the topic", await page.title());
await page.goto(`${url}#/learn/guide:coming-from-solidworks`);
await page.getByRole("heading", { name: "Coming from SolidWorks", level: 1 }).waitFor();
await page.getByRole("button", { name: "Mouse navigation: SolidWorks" }).click();
const nav = await page.evaluate(() => localStorage.getItem("graphicad.pref.nav"));
assert(nav === '"solidworks"', "a guide's command link runs the command", nav);
await page.getByRole("link", { name: "Your first part" }).click();
await page.getByRole("heading", { name: "Your first part", level: 1 }).waitFor();
assert(page.url().endsWith("#/learn/lesson:first-part"), "a guide's lesson reference opens the lesson", page.url());
await page.locator("header").getByRole("button", { name: mode === "server" ? "Account" : "Preferences", exact: true }).click();
await shell.menuRadio(page, "Mouse navigation", "Thrivima");
await shot(page, "m3-learn");
}

if (mode === "server") {
  step("7: Shared with me lists a document another user shared");
  const bob = await newPage(browser, { label: "bob" });
  const bobUser = await shell.register(bob, url, { name: "Bob Builder", prefix: "shellbob" });
  await api(page, "PUT", `/documents/${docId}/permissions`, { email: bobUser.email, role: "viewer" });
  await bob.goto(`${url}#/`);
  await bob.getByRole("button", { name: "Shared with me" }).click();
  const shared = bob.locator(".sh-card-title, .sh-row-link", { hasText: "Bracket assembly, rev B" }).first();
  const listed = await shared.waitFor({ timeout: 15000 }).then(() => true, () => false);
  assert(listed, "Shared with me lists the document Ada shared with Bob", null);
  if (listed) {
    const meta = await bob.locator(".sh-card", { hasText: "Bracket assembly, rev B" }).first().innerText();
    assert(/Ada Lovelace/.test(meta) && /Can view/.test(meta), "its card says who shared it and Bob's access", meta);
  }

  step("M3 11: following someone frames the view in their colour");
  await bob.goto(`${url}#/d/${docId}/main`);
  await shell.waitLive(bob);
  await shell.openDocument(page, url, docId);
  await shell.waitLive(page);
  await co.followFirst(page);
  const chip = page.locator(".sh-follow-chip");
  await chip.waitFor({ timeout: 10000 });
  const chipText = (await chip.innerText()).replace(/\s+/g, " ").trim();
  result.followChip = chipText;
  // The chip reads "Following Bob · Esc to stop" (the key chip also carries "Escape" for screen readers).
  assert(/Following Bob · (Escape )?Esc to stop/.test(chipText), "a chip says whose view it is and how to stop", chipText);
  const colours = await page.evaluate(() => {
    const frame = document.querySelector(".sh-follow-frame");
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent-text").trim();
    return { frame: frame ? getComputedStyle(frame).borderTopColor : null, chip: getComputedStyle(document.querySelector(".sh-follow-chip")).borderTopColor, accent };
  });
  result.followColours = colours;
  assert(!!colours.frame && colours.frame === colours.chip, "the view is framed in the leader's colour", colours);
  const framePointer = await page.locator(".sh-follow-frame").evaluate((el) => getComputedStyle(el).pointerEvents);
  assert(framePointer === "none", "the frame never takes a click", framePointer);
  await shot(page, "m3-follow");
  await page.locator("[data-sh-main]").first().focus().catch(() => {});
  await page.keyboard.press("Escape");
  await chip.waitFor({ state: "detached", timeout: 3000 }).catch(() => {});
  assert(!(await chip.isVisible().catch(() => false)), "Esc stops following", null);
  await bob.context().close();

  step("UX-C: the palette suggests what fits the selection");
  await shell.openDocument(page, url, docId);
  await shell.waitLive(page);
  await shell.openElementTab(page, tabs[0]);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-150, -100], [150, 100]);
  await sk.finish(page);
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });
  await vp.setView(page, "Iso");
  await page.waitForTimeout(1000);
  await vp.clickAt(page, 0, 0);
  await page.waitForTimeout(600);
  await page.keyboard.press("Control+k");
  await page.locator("[cmdk-input]").waitFor();
  const groups = await page.locator("[cmdk-group-heading]").allInnerTexts();
  const suggested = await page.locator("[cmdk-group]").first().locator("[cmdk-item]").allInnerTexts();
  result.suggested = { groups: groups.slice(0, 3), suggested };
  assert(/^Suggested/.test(groups[0] ?? "") && suggested.length >= 1 && suggested.length <= 3, "with a face selected, the palette opens on up to 3 suggestions", result.suggested);
  await page.keyboard.press("Escape");

  step("the dock panel stays open across a branch switch (R2)");
  await shell.openDocument(page, url, docId);
  await shell.waitLive(page);
  await page.getByRole("button", { name: "Versions & history", exact: true }).click();
  const region = page.getByRole("region", { name: "Versions & history", exact: true });
  await region.waitFor();
  await api(page, "POST", `/documents/${docId}/branches`, { name: "thicker-plate" });
  await page.reload();
  await shell.waitLive(page);
  await page.getByRole("button", { name: "Versions & history", exact: true }).click();
  await region.waitFor();
  await page.getByRole("button", { name: /^Branch: / }).click();
  await page.getByRole("menuitemradio", { name: "thicker-plate" }).click();
  await waitUntil(() => page.url().includes("/thicker-plate"), { message: "the branch switch" });
  await shell.waitLive(page);
  await page.waitForTimeout(500);
  if (!(await region.isVisible())) await shot(page, "branch-switch-dock");
  assert(await region.isVisible(), "Versions & history stays open after switching branch", page.url());
  await page.getByRole("button", { name: /^Branch: / }).click();
  await page.getByRole("menuitemradio", { name: "main" }).click();
  await waitUntil(() => /\/main(\/|$)/.test(page.url()), { message: "back on main" });
  await page.waitForTimeout(500);
  assert(await region.isVisible(), "and after switching back to main", page.url());

  step("sign out from a document without a 401");
  await shell.openDocument(page, url, docId);
  await shell.waitLive(page);
  await page.getByRole("button", { name: "Account", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await page.getByRole("button", { name: "Forgot password?" }).waitFor();
  // A request still in flight would come back now; the watcher fails the run on a 401.
  await page.waitForTimeout(1500);
  assert(true, "signed out to the sign-in page", null);

  step("sign-in: a wrong password is a sentence on its field, and nothing moves (R2)");
  // A context of its own with no session; the wrong password's 401 is the point here.
  const signInContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await signInContext.newPage();
  watch(p, { label: "sign-in-error", allowConsole: [/status of 401/] });
  await p.goto(`${url}#/`);
  await p.getByRole("button", { name: "Forgot password?" }).waitFor({ timeout: 15000 });
  const form = p.locator(".sh-auth-form");
  const formTop = await form.evaluate((el) => el.getBoundingClientRect().top).catch(() => null);
  await p.getByLabel("Email", { exact: true }).fill("nobody@example.com");
  await p.getByLabel("Password", { exact: true }).fill("not the password");
  await p.getByRole("button", { name: "Sign in", exact: true }).click();
  const message = p.getByText("No Thrivima account uses this email");
  await message.first().waitFor({ timeout: 10000 }).catch(() => {});
  const after = await form.evaluate((el) => el.getBoundingClientRect().top).catch(() => null);
  const invalid = await p.evaluate(() => [...document.querySelectorAll("input[type=email], input[autocomplete=current-password]")].map((i) => i.getAttribute("aria-invalid")));
  assert(await message.first().isVisible().catch(() => false), "an unknown email says no account uses it", null);
  assert(invalid.length === 2 && invalid[0] === "true" && invalid[1] !== "true", "only the email field is marked invalid", invalid);
  assert(formTop != null && after != null && Math.abs(after - formTop) < 1, "the sign-in form does not move", { formTop, after });
  assert(await p.getByRole("button", { name: "Show password" }).isVisible(), "the password has a show/hide toggle", null);
  assert((await p.locator(".sh-auth-sso-line").count()) === 1 && (await p.locator(".sh-auth-brand").isVisible()), "a brand panel, and single sign-on as a quiet link", null);
  await shot(p, "m3-sign-in-error");
  await signInContext.close();
}

if (mode === "local") {
  step("the welcome dialog is a modal (R2)");
  await shell.freshLocal(page, url, { onboarded: false });
  const welcome = page.getByRole("dialog", { name: "Welcome to Thrivima" });
  await welcome.waitFor({ timeout: 20000 });
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  const inside = await welcome.evaluate((el) => el.contains(document.activeElement));
  assert(inside, "Tab keeps focus inside the welcome dialog", await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
  assert((await welcome.getByRole("button", { name: "Close", exact: true }).count()) === 1, "the welcome dialog has a close button", null);
  // The first Esc may close the tooltip of the focused control (one level at a time); the next one the dialog.
  for (let i = 0; i < 2 && (await welcome.isVisible().catch(() => false)); i++) {
    await page.keyboard.press("Escape");
    await welcome.waitFor({ state: "hidden", timeout: 1500 }).catch(() => {});
  }
  assert(!(await welcome.isVisible().catch(() => false)), "Esc closes the welcome dialog", null);
  await page.getByRole("button", { name: "New from sample" }).click();
  await page.locator(".tab, .sh-doc-element").first().waitFor({ timeout: 20000 });
  const sampleFocus = await waitUntil(() => page.evaluate(() => !!document.activeElement?.closest("[data-sh-main]")), { timeout: 4000, message: "focus in the sample" }).catch(() => false);
  assert(sampleFocus, "opening the sample puts focus in its content", await page.evaluate(() => document.activeElement?.className ?? null));
}

await finish(browser, result);

// ---------------------------------------------------------------- helpers

/** Home page checks (R2): Ctrl+K on home and Learn, the Start row, card and project menus, the tablet layout, the shared header on Learn and Team. */
async function homeChecks() {
  await page.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 20000 });
  for (const name of ["New Component", "New OpenSCAD script", "New from sample"]) {
    assert(await page.getByRole("button", { name }).first().isVisible(), `the Start row offers "${name}"`, null);
  }
  const homeRows = await paletteRows("");
  assert(homeRows.length > 0, "Ctrl+K opens the palette on the home page", homeRows.length);
  assert(homeRows.every((r) => r.icon), "every palette row on the home page has a glyph", homeRows.filter((r) => !r.icon).map((r) => r.label));
  // A document to act on: the sample, then back home.
  await page.getByRole("button", { name: "New from sample" }).first().click();
  await page.locator(".tab, .sh-doc-element").first().waitFor({ timeout: 20000 });
  if (mode === "server") await shell.waitLive(page);
  await page.goto(`${url}#/`);
  const card = page.locator(".sh-card").first();
  await card.waitFor({ timeout: 15000 });
  await card.hover();
  const more = card.getByRole("button", { name: /^Actions for / });
  assert(await more.isVisible(), "a card shows its '…' menu on hover", null);
  await more.click();
  const items = (await page.getByRole("menuitem").allInnerTexts()).map((t) => t.split("\n")[0].trim());
  await page.keyboard.press("Escape");
  await page.getByRole("menu").first().waitFor({ state: "hidden" }).catch(() => {});
  result.cardMenu = items;
  assert(["Open", "Open in new tab", "Rename", "Duplicate", "Move to project", "Share…", "Copy link", "Move to trash"].every((i) => items.includes(i)), "the card menu has Open, Open in new tab, Rename, Duplicate, Move, Share, Copy link and Trash", items);
  // Right-click with the mouse, then the keyboard (Shift+F10).
  const box = await card.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + 40, { button: "right" });
  const menu = page.getByRole("menu").first();
  assert(await menu.waitFor({ timeout: 3000 }).then(() => true, () => false), "right-click on a card opens its menu", null);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" }).catch(() => {});
  await contextMenuCheck(card.locator(".ui-card-link"), "document card", /Duplicate/);
  if (mode === "server") await contextMenuCheck(page.locator(".sh-home-nav").getByRole("button", { name: /My designs/ }), "project", /New document here/);
  // F2 renames the card in place.
  await card.locator(".ui-card-link").focus();
  await page.keyboard.press("F2");
  const field = page.getByRole("textbox", { name: "Document name" });
  if (await field.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
    await field.fill("Enclosure, renamed");
    await page.keyboard.press("Enter");
    await page.locator(".sh-card-title", { hasText: "Enclosure, renamed" }).first().waitFor({ timeout: 5000 }).catch(() => {});
    assert(await page.locator(".sh-card-title", { hasText: "Enclosure, renamed" }).first().isVisible(), "F2 renames a card in place", null);
  } else assert(false, "F2 opens the card's name for typing", null);

  // 820x1180: the navigation is one row at the top, and the cards start near the top (R1 critic: a 450 px block).
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.waitForTimeout(400);
  const tablet = await page.evaluate(() => ({
    nav: document.querySelector(".sh-home-nav")?.getBoundingClientRect().height ?? -1,
    title: document.querySelector(".sh-home-title")?.getBoundingClientRect().top ?? -1,
    scrollX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  }));
  result.tablet = tablet;
  assert(tablet.nav > 0 && tablet.nav <= 64, "820 px: the home navigation is one row", tablet);
  assert(tablet.title > 0 && tablet.title < 160, "820 px: the content starts near the top", tablet);
  assert(tablet.scrollX <= 0, "820 px: no sideways scroll", tablet);
  await page.setViewportSize({ width: 1440, height: 900 });

  // Learn (and Team in server mode) keep the same header, and Ctrl+K works there too.
  await page.goto(`${url}#/learn`);
  await page.getByRole("heading", { name: "Learn Thrivima" }).waitFor({ timeout: 15000 });
  const learnHeader = await page.locator("header.sh-header").count();
  assert(learnHeader === 1, "Learn uses the shared header", learnHeader);
  if (mode === "server") assert(await page.locator("header").getByRole("button", { name: "Account", exact: true }).isVisible(), "Learn keeps the account menu in server mode", null);
  assert((await paletteRows("")).length > 0, "Ctrl+K opens the palette on Learn", null);
  if (mode === "server") {
    await page.goto(`${url}#/team`);
    await page.locator("header.sh-header").getByRole("link", { name: "Team" }).waitFor({ timeout: 15000 });
    // A page banner is a <header> outside main and sectioning content; Team's own section headers don't count.
    const team = await page.evaluate(() => ({ headers: [...document.querySelectorAll("header")].filter((h) => h.getClientRects().length && !h.closest("main, article, aside, nav, section")).length, current: document.querySelector('header.sh-header a[aria-current="page"]')?.textContent }));
    assert(team.headers === 1 && team.current === "Team", "Team sits under the shared header, marked current", team);
    assert((await paletteRows("")).length > 0, "Ctrl+K opens the palette on Team", null);
  }
  await page.goto(`${url}#/`);
  await page.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 15000 });
}

/**
 * Opens the palette with Ctrl+K, types `query`, and returns its rows: label,
 * whether it has a glyph and a shortcut chip, and which is selected. Closes
 * it again unless `keepOpen`.
 */
async function paletteRows(query, { keepOpen = false } = {}) {
  await page.keyboard.press("Control+k");
  const input = page.locator("[cmdk-input]");
  if (!(await input.waitFor({ timeout: 5000 }).then(() => true, () => false))) return [];
  if (query) {
    await input.fill(query);
    await page.waitForTimeout(250);
  }
  const rows = await page.locator("[cmdk-item]").evaluateAll((els) =>
    els.map((el) => ({
      label: el.querySelector(".sh-palette-item-label")?.textContent ?? el.textContent,
      icon: !!el.querySelector("svg"),
      kbd: el.querySelector("kbd, .ui-kbd")?.textContent ?? null,
      selected: el.getAttribute("data-selected") === "true",
    })),
  );
  if (!keepOpen) {
    await page.keyboard.press("Escape");
    await input.waitFor({ state: "hidden" }).catch(() => {});
  }
  return rows;
}

/** The palette's rows for `query` as their visible text (label and description or reason). */
async function paletteTexts(query) {
  await page.keyboard.press("Control+k");
  const input = page.locator("[cmdk-input]");
  if (!(await input.waitFor({ timeout: 5000 }).then(() => true, () => false))) return [];
  await input.fill(query);
  await page.waitForTimeout(300);
  const rows = (await page.locator("[cmdk-item]").allInnerTexts()).map((t) => t.replace(/\s+/g, " ").trim());
  await page.keyboard.press("Escape");
  await input.waitFor({ state: "hidden" }).catch(() => {});
  return rows;
}

/** UX-B: Shift+F10 on `target` opens a menu with items, inside the window; Esc closes it and focus is back on `target`. */
async function contextMenuCheck(target, name, expect = null) {
  await target.first().focus();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu").first();
  const opened = await menu.waitFor({ timeout: 3000 }).then(() => true, () => false);
  assert(opened, `${name}: Shift+F10 opens a context menu`, null);
  if (!opened) return;
  await page.waitForTimeout(200);
  const texts = (await menu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim());
  const box = await menu.boundingBox();
  const vp = page.viewportSize();
  const inside = !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width + 0.5 && box.y + box.height <= vp.height + 0.5;
  assert(texts.length >= 1 && inside, `${name}: the menu has items and lies inside the window`, { texts, box });
  if (expect) assert(texts.some((t) => expect.test(t)), `${name}: the menu offers ${expect}`, texts);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" }).catch(() => {});
  await page.waitForTimeout(150);
  const back = await target.first().evaluate((el) => el === document.activeElement || el.contains(document.activeElement));
  assert(back, `${name}: Esc gives focus back`, await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
}

/** In the page: whether the point at the middle of `el` hits `el` itself (nothing lies over it). */
function hitsItself(el) {
  const r = el.getBoundingClientRect();
  const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return { hits: !!at && (at === el || el.contains(at)), at: at ? `${at.tagName}.${at.className}` : null };
}

/** What "Add tab" offers: the disabled kinds and their reasons. */
async function addMenuState() {
  const add = page.getByRole("button", { name: /^Add (element|tab)$/ }).first();
  if (!(await add.isVisible().catch(() => false))) await page.locator(".sh-doc-element").click();
  await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
  const items = page.getByRole("menuitem");
  await items.first().waitFor();
  const all = await items.evaluateAll((els) =>
    els.map((el) => ({
      name: document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent ?? el.textContent,
      disabled: el.getAttribute("aria-disabled") === "true",
      reason: document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent ?? "",
    })),
  );
  await page.keyboard.press("Escape");
  // Opened from the header's switcher: close that too.
  if (await page.locator(".sh-tabnav").isVisible().catch(() => false)) await page.keyboard.press("Escape");
  await page.locator(".sh-tabnav").waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
  const disabled = all.filter((i) => i.disabled);
  return { disabled: disabled.map((i) => i.name), reasons: disabled.map((i) => i.reason), all };
}

/** Sideways overflow, the header's height, and any header text on two lines, cut off, or controls off screen. */
function measureLayout() {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const header = document.querySelector("header.sh-header") ?? document.querySelector("header");
    const hr = header.getBoundingClientRect();
    const wrapped = [];
    const walker = document.createTreeWalker(header, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      if (!n.textContent.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      const lines = new Set([...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)));
      if (lines.size > 1) wrapped.push(n.textContent.trim());
    }
    const clipped = [header, ...header.children].filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${el.className}: ${el.scrollWidth} > ${el.clientWidth}`);
    const controls = [...header.querySelectorAll("button, a, [role=button]"), ...document.querySelectorAll(".sh-etabs > button, .sh-etabs-end button")];
    const offscreen = controls
      .filter((el) => el.getClientRects().length)
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.left < -0.5 || r.right > vw + 0.5 || r.top < hr.top - 0.5 || (r.bottom > hr.bottom + 0.5 && r.top < hr.bottom))
      .map(({ el }) => el.getAttribute("aria-label") || el.textContent.trim());
    const root = document.getElementById("root");
    return {
      pageScrollX: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth, root.scrollWidth) - vw,
      headerHeight: hr.height,
      wrapped,
      clipped,
      offscreen,
    };
  });
}

/** The inline splash paints in the saved theme before any JS runs; the app's splash is centred and names its stage. */
async function splashChecks() {
  const out = {};
  for (const theme of ["light", "dark"]) {
    const p = await context.newPage();
    watch(p, { label: `splash-${theme}` });
    await p.goto(`${url}#/`);
    await p.evaluate((t) => localStorage.setItem("graphicad.pref.theme", JSON.stringify(t)), theme);
    let release;
    const held = new Promise((r) => (release = r));
    // No app JS at all: what shows is index.html alone.
    await p.route(/\/src\/main\.tsx|\/assets\/index-[^/]*\.js/, async (r) => {
      await held;
      await r.continue().catch(() => {});
    });
    await p.reload({ waitUntil: "commit" });
    await p.locator(".sh-splash").waitFor();
    const s = await p.evaluate(() => {
      const el = document.querySelector(".sh-splash-mark").getBoundingClientRect();
      return {
        theme: document.documentElement.dataset.theme,
        background: getComputedStyle(document.body).backgroundColor,
        dx: Math.round(el.left + el.width / 2 - innerWidth / 2),
        dy: Math.round(el.top + el.height / 2 - innerHeight / 2),
      };
    });
    out[theme] = s;
    const expected = theme === "light" ? "rgb(243, 244, 246)" : "rgb(21, 23, 27)";
    assert(s.theme === theme && s.background === expected, `the first paint is ${theme} before JS loads`, s);
    assert(Math.abs(s.dx) <= 2 && Math.abs(s.dy) <= 40, `the ${theme} splash is centred`, s);
    release();
    await p.close();
  }
  // The app's own splash names the stage it is waiting for. Only a document waits for the
  // geometry kernel (the dashboard paints without it), so this opens one.
  const p = await context.newPage();
  watch(p, { label: "splash-stage" });
  let release;
  const held = new Promise((r) => (release = r));
  await p.route((u) => /gc_wasm_bg[^/]*\.wasm$/.test(new URL(u).pathname) && !new URL(u).search, async (r) => {
    await held;
    await r.continue().catch(() => {});
  });
  await p.goto(`${url}#/d/kernel-stage`, { waitUntil: "commit" });
  const stage = p.getByText("Loading geometry kernel…");
  await stage.waitFor({ timeout: 20000 });
  const c = await p.evaluate(() => {
    const el = document.querySelector(".sh-splash-mark").getBoundingClientRect();
    return { dx: Math.round(el.left + el.width / 2 - innerWidth / 2), dy: Math.round(el.top + el.height / 2 - innerHeight / 2) };
  });
  out.stage = c;
  assert(Math.abs(c.dx) <= 2 && Math.abs(c.dy) <= 40, 'the app\'s splash is centred and says "Loading geometry kernel…"', c);
  // Closed before the kernel arrives: the made-up document is never asked for.
  await p.close();
  release();
  return out;
}

/** A missing document or address keeps the header and offers "Go to documents" (and "Request access" for a server document). */
async function notFoundCheck(name, address, title) {
  const p = await context.newPage();
  // The server answers 404 for a document it will not show; that one is expected here.
  watch(p, { label: `not-found-${name}`, allowConsole: [/status of 404/] });
  await p.goto(address);
  await p.getByText(title).waitFor({ timeout: 20000 });
  assert(await p.locator("header.sh-header").isVisible(), `${name} not found: the header stays`, null);
  if (name === "document" && mode === "server") {
    const request = p.getByRole("button", { name: "Request access" });
    assert(await request.isVisible(), 'a missing document offers "Request access"', null);
  }
  await p.getByRole("button", { name: "Go to documents" }).click();
  await p.getByRole("button", { name: "New document" }).first().waitFor({ timeout: 15000 });
  assert(true, `${name} not found: "Go to documents" leads home`, null);
  await p.close();
}
