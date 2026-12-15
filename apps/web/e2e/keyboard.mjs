// E2E: the keyboard-only walkthrough (plan §4.11, §5.8 "every action has a
// keyboard path"). After setup (an account in server mode, empty storage in
// local mode) nothing touches the mouse: every step uses a path a user can
// discover, the command palette (Ctrl+K), the shortcuts it and the tooltips
// show, Tab, Enter and the arrow keys.
//   1. Create a document from the palette and name it.
//   2. Sketch a rectangle on Top: Shift+S, Enter for Top, R, then the width
//      and height typed into the sketch's fields.
//   3. Server: Extrude (Shift+E) with the region chosen from the field's list
//      (↓), Fillet (Shift+F) with "Select all" edges, and a comment from the
//      palette's Comments panel (Ctrl+Enter sends).
//   4. Export STL from the palette: the Component's STL in server mode, the
//      OpenSCAD tab's in local mode (a local Component has no solid).
// The page counts pointer events throughout: the run fails if there is one.
// @e2e-modes: local server
// Usage: node e2e/keyboard.mjs [url] [outDir]
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as pt from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const focused = () =>
  page.evaluate(() => {
    const a = document.activeElement;
    return { tag: a?.tagName.toLowerCase() ?? null, id: a?.id || null, role: a?.getAttribute("role") ?? null, name: (a?.getAttribute("aria-label") ?? a?.textContent ?? "").trim().slice(0, 60) };
  });
const press = async (...keys) => {
  for (const k of keys) {
    await page.keyboard.press(k);
    await page.waitForTimeout(120);
  }
};
/** Whether focus comes back to the element with this id within a moment (a closing menu returns it). */
const focusIn = (id) => waitUntil(async () => (await focused()).id === id, { timeout: 3000, message: `focus in #${id}` }).then(() => true, () => false);

/** Ctrl+K, the query typed at once (no pause: the palette keeps keys typed while it opens), Enter. */
async function palette(query) {
  await page.keyboard.press("Control+k");
  await page.keyboard.type(query, { delay: 20 });
  const input = page.getByPlaceholder("Type a command…");
  await waitUntil(async () => (await input.inputValue().catch(() => "")) === query, { timeout: 5000, message: `the palette to hold "${query}"` });
  await page.waitForTimeout(250);
  await page.keyboard.press("Enter");
  await input.waitFor({ state: "hidden" });
}

step("setup");
const { mode } = await shell.start(page, url);
result.mode = mode;
// From here on the mouse is off limits: count any pointer event that reaches the page.
await page.evaluate(() => {
  window.__pointerEvents = 0;
  // A key never makes a pointerdown or a wheel event (Enter on a button makes a click, which is fine).
  for (const t of ["pointerdown", "wheel"]) window.addEventListener(t, (e) => e.isTrusted && window.__pointerEvents++, true);
});

step("1: create a document from the palette and name it");
// F20: New document is one Component; local mode exports an OpenSCAD model in step 4, so it starts with both.
await palette(mode === "local" ? "new with openscad" : "new document");
await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
const nameField = page.getByRole("textbox", { name: "Document name" });
await nameField.waitFor({ timeout: 20000 });
await waitUntil(async () => (await focused()).name === "Document name" || (await nameField.evaluate((el) => el === document.activeElement)), { timeout: 5000, message: "the name field to take focus" });
await page.keyboard.press("Control+a");
await page.keyboard.type("Keyboard bracket", { delay: 10 });
await page.keyboard.press("Enter");
await nameField.waitFor({ state: "hidden" });
const title = (await page.locator("header").getByText("Keyboard bracket").count()) > 0;
assert(title, "the palette's New document opens a document, and Enter keeps the typed name", null);
await page.locator(".tree").getByText("Top", { exact: true }).first().waitFor({ timeout: 30000 });

step("2: sketch a rectangle on Top with typed sizes");
await press("Shift+S");
const top = page.getByRole("button", { name: "Top", exact: true });
await waitUntil(async () => (await focused()).name === "Top", { timeout: 5000, message: 'Sketch to offer the planes with focus on "Top"' }).catch(() => {});
result.planeFocus = await focused();
assert(result.planeFocus.name === "Top", "Shift+S offers the planes with Top focused", result.planeFocus);
await press("Enter");
await sk.waitSketch(page);
await press("r");
await page.keyboard.type("80", { delay: 20 });
result.widthField = await focused();
assert(result.widthField.role === "spinbutton" && /Width/.test(result.widthField.name), "R, then typing puts the width in the rectangle's Width field", result.widthField);
await press("Tab");
await page.keyboard.type("50", { delay: 20 });
await press("Enter");
await page.waitForTimeout(400);
result.dims = await sk.dimLabels(page);
assert(result.dims.some((t) => /80(\.0+)? mm/.test(t)) && result.dims.some((t) => /50(\.0+)? mm/.test(t)), "the rectangle is 80 × 50 mm, dimensioned", result.dims);
await shot(page, "01-rectangle");
await press("Escape");
await press("Control+Enter");
await page.getByRole("button", { name: "Finish sketch" }).waitFor({ state: "hidden", timeout: 15000 });
result.features = await pt.treeFeatures(page);
assert(result.features.includes("Sketch 1"), "Esc puts the tool down and Ctrl+Enter finishes the sketch", result.features);
assert(!(await top.count()), "the plane choice is gone", null);

if (mode === "server") {
  step("3a: extrude, choosing the region from the field's list");
  await press("Shift+E");
  await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
  result.extrudeFocus = await focused();
  assert(result.extrudeFocus.id === "fp-profiles", "Shift+E opens Extrude with focus in its regions field", result.extrudeFocus);
  // The sketch just finished has one region: the field starts with it (book survey).
  await waitUntil(async () => (await page.locator("#fp-profiles .chip").count()) === 1, { timeout: 5000, message: "the only region, preselected" });
  await press("ArrowDown");
  const region = page.getByRole("menuitemcheckbox", { name: /Sketch 1 · region/ }).first();
  await region.waitFor({ timeout: 5000 });
  assert(["menuitem", "menuitemcheckbox"].includes((await focused()).role) && (await region.getAttribute("aria-checked")) === "true", "↓ lists the regions, the preselected one ticked", await focused());
  await press("Escape");
  await waitUntil(async () => !(await region.isVisible().catch(() => false)), { timeout: 5000, message: "the list to close" });
  assert(await focusIn("fp-profiles") && (await page.locator("#fp-profiles .chip").count()) === 1, "Esc closes the list and focus is back in the field", await focused());
  await press("Enter");
  await pt.bodies(page, { atLeast: 1 });
  result.afterExtrude = await pt.treeFeatures(page);
  assert(result.afterExtrude.includes("Extrude 1"), "Enter in the field is Done: Extrude 1 builds a part", result.afterExtrude);
  await press("f");
  await page.waitForTimeout(500);
  await shot(page, "02-extruded");

  step("3b: fillet every edge from the list");
  await press("Shift+F");
  await page.locator("#fp-edges.active").waitFor({ timeout: 10000 });
  await press("ArrowDown");
  const all = page.getByRole("menuitem", { name: /^Select all \(\d+\)$/ });
  await all.waitFor({ timeout: 5000 });
  result.selectAll = (await all.innerText()).trim();
  assert(result.selectAll === "Select all (12)", "the edges list offers all 12 edges of the box", result.selectAll);
  const labels = await page.getByRole("menuitemcheckbox").allInnerTexts();
  assert(new Set(labels).size === labels.length, "each edge in the list has its own name", labels.slice(0, 3));
  await press("Enter");
  await waitUntil(async () => (await page.locator("#fp-edges .chip").count()) === 12, { timeout: 5000, message: "12 edge chips" });
  assert(await focusIn("fp-edges"), "focus is back in the edges field", await focused());
  await press("Enter");
  await page.locator(".tree .feat").filter({ hasText: "Fillet 1" }).first().waitFor({ timeout: 15000 });
  await pt.waitIdle(page);
  result.afterFillet = await pt.treeFeatures(page);
  const filletRow = page.locator(".tree .feat").filter({ hasText: "Fillet 1" });
  assert(result.afterFillet.includes("Fillet 1") && !(await filletRow.locator(".has-error, [data-status=error]").count()) && !/has-error/.test((await filletRow.getAttribute("class")) ?? ""), "Fillet 1 rounds the 12 edges", result.afterFillet);
  await shot(page, "03-filleted");

  step("3c: comment from the palette's Comments panel");
  await palette("comments");
  const panel = page.getByRole("region", { name: "Comments", exact: true });
  await panel.waitFor({ timeout: 10000 });
  const composer = panel.getByRole("textbox").first();
  await composer.waitFor();
  for (let i = 0; i < 6 && !(await composer.evaluate((el) => el === document.activeElement)); i++) await press("Tab");
  assert(await composer.evaluate((el) => el === document.activeElement), "Tab reaches the comment field from the panel's title", await focused());
  await page.keyboard.type("Fillets look right", { delay: 10 });
  await press("Control+Enter");
  await panel.getByText("Fillets look right").first().waitFor({ timeout: 10000 });
  assert(true, "Ctrl+Enter posts the comment", null);
  await shot(page, "04-commented");
  await press("Escape");

  step("4: export STL from the palette");
  const stl = await download(page, () => palette("export stl"), "keyboard.stl");
  result.stl = stl;
  assert(stl.bytes > 84 && /\.stl$/i.test(stl.suggested), "the palette's Export STL downloads the Component's STL", stl);
} else {
  step("3: (server only) extrude, fillet and comment");
  result.skipped = "extrude, fillet and comment need a Thrivima server";
  const extrude = page.getByRole("button", { name: "Extrude", exact: true }).first();
  assert(await extrude.isVisible(), "local mode keeps Extrude on the toolbar", null);

  step("4: export the OpenSCAD tab's STL from the palette");
  // The element tabs are one Tab stop with arrow keys; the document's second tab is its OpenSCAD file.
  await palette("model.scad");
  await dt.scadUpToDate(page);
  const stl = await download(page, () => palette("export stl"), "keyboard.stl");
  result.stl = stl;
  assert(stl.bytes > 84 && /\.stl$/i.test(stl.suggested), "the palette's Export STL downloads the OpenSCAD model's STL", stl);
}

step("no pointer");
result.pointerEvents = await page.evaluate(() => window.__pointerEvents);
assert(result.pointerEvents === 0, "no pointer event reached the page after setup", result.pointerEvents);
await shot(page, "05-end");
await finish(browser, result);
