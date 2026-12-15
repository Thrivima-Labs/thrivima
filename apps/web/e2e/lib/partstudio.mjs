// Component helpers (contract C10, owner S2): feature tree, toolbar,
// feature dialog, parts list and status bar.
import { waitUntil } from "./common.mjs";

/** Double-clicks an origin plane in the feature tree ("Top", "Front", "Right"): a new sketch on it. */
export async function sketchOnPlane(page, plane = "Top") {
  const row = page.locator(".tree").getByText(plane, { exact: true }).first();
  await row.waitFor({ timeout: 20000 });
  await row.dblclick();
}

/**
 * Toolbar feature button by its label ("Extrude", "Fillet"…); waits for the
 * feature dialog. A tool that sits in a menu (OpenSCAD under Code) or in More
 * is found with the toolbar's Find tool (S2 M2).
 */
export async function startFeature(page, name) {
  const direct = page.getByRole("button", { name, exact: true }).first();
  if (await direct.isVisible().catch(() => false)) await direct.click();
  else {
    await page.getByRole("button", { name: "Find tool", exact: true }).first().click();
    await page.getByRole("combobox", { name: "Find a tool" }).fill(name);
    await page.keyboard.press("Enter");
  }
  await doneButton(page).waitFor();
  // The floating dialog leaves the canvas alone and only fades in.
  await page.waitForTimeout(200);
}

// The feature dialog: a floating card (`.feature-dialog`, a non-modal dialog)
// whose Done and Cancel are IconButtons named exactly "Done" and "Cancel".
const dialog = (page) => page.locator(".feature-dialog").first();

function doneButton(page) {
  return dialog(page).getByRole("button", { name: "Done", exact: true });
}

/** Commits the open feature dialog. */
export async function dialogDone(page) {
  const done = doneButton(page);
  await done.click();
  await done.waitFor({ state: "hidden", timeout: 20000 });
}

/** Cancels the open feature dialog. */
export async function dialogCancel(page) {
  await dialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
  await doneButton(page).waitFor({ state: "hidden" });
}

/**
 * Rows of the Parts list. With `atLeast`, waits for that many rows, then for
 * the rebuild to finish, so a count taken after it is final.
 */
export async function bodies(page, { atLeast = 0, timeout = 30000 } = {}) {
  const rows = page.locator(".ps-parts .ps-part");
  if (atLeast > 0) await waitUntil(async () => (await rows.count()) >= atLeast, { timeout, message: `${atLeast} part row(s)` });
  await waitIdle(page);
  return rows.allInnerTexts();
}

/** Waits until the status bar has stopped saying "Rebuilding…" for 300 ms. */
export async function waitIdle(page, { timeout = 30000 } = {}) {
  const s = page.locator(".studio-status").first();
  let since = 0;
  await waitUntil(async () => {
    if (/Rebuilding/.test(await s.innerText().catch(() => "Rebuilding"))) {
      since = 0;
      return false;
    }
    since ||= Date.now();
    return Date.now() - since >= 300;
  }, { timeout, message: "the Component rebuild" });
}

/** Text of the Component status bar ("Up to date", "1 feature error"…). */
export async function status(page) {
  return page.locator(".studio-status").first().innerText();
}

/** Text of each feature row in the tree, top to bottom. */
export async function treeFeatures(page) {
  // The feature's name only: S2 M2 rows also hold an error line and a "(−)" mark for under-defined sketches.
  return page.locator(".tree .feat").evaluateAll((rows) => rows.map((r) => (r.querySelector(".ps-feat-name")?.firstChild?.textContent ?? r.innerText).trim()));
}

/** Opens a feature's dialog from the tree; `name` is part of its label ("Extrude" matches "Extrude 1"). */
export async function editFeature(page, name) {
  await page.locator(".tree .feat").filter({ hasText: name }).first().dblclick();
  await doneButton(page).waitFor();
}

/** Types into a feature-dialog field by parameter key ("depth" fills #fp-depth). */
export async function setParam(page, key, value) {
  await page.locator(`#fp-${key}`).fill(String(value));
}

/** Chips in the dialog's selection fields. */
export async function chips(page) {
  return page.locator(".selbox .chip").allInnerTexts();
}

/**
 * Rolls the model back so it stops after the feature whose label contains
 * `name`, through the row's actions menu; waits for the rebuild.
 */
export async function rollbackTo(page, name) {
  const row = page.locator(".tree .feat").filter({ hasText: name }).first();
  await row.scrollIntoViewIfNeeded();
  // The row's context menu (S2 M2) is there whatever the row's state; the hover button needs the pointer to stay put.
  await row.click({ button: "right" });
  const item = page.getByRole("menuitem", { name: "Roll back to here" });
  if (!(await item.waitFor({ timeout: 2000 }).then(() => true, () => false))) {
    await page.keyboard.press("Escape");
    await row.hover();
    await row.getByRole("button", { name: /^Actions for / }).first().click();
    await page.getByRole("menuitem", { name: "Roll back to here" }).first().click();
  } else await item.click();
  await waitIdle(page);
}

/**
 * Where on the canvas (offset from its centre) the status bar names a face,
 * scanning outwards from `around`: a pick that is surely on the model, not on
 * an origin plane or a plane feature.
 */
export async function findFace(page, re = /^Planar face/, around = [0, 0], radius = 160, stepPx = 20) {
  const box = await page.locator(".studio-view canvas").first().boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (let r = 0; r <= radius; r += stepPx) {
    for (const [dx, dy] of r ? [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]] : [[0, 0]]) {
      const at = [around[0] + dx, around[1] + dy];
      await page.mouse.move(cx + at[0], cy + at[1]);
      await page.waitForTimeout(40);
      if (re.test(await statusSubject(page))) return at;
    }
  }
  return null;
}

/** Where the rollback bar sits: "After Sketch 1", "After the last feature"… (S2 M1). */
export async function rollbackPosition(page) {
  return page.getByRole("separator", { name: "Rollback bar" }).first().getAttribute("aria-valuetext");
}

/** Shows or hides a sketch in the view with its eye toggle in the feature list. */
export async function toggleSketch(page, name) {
  const row = page.locator(".tree .feat").filter({ hasText: name }).first();
  await row.hover();
  await row.getByRole("button", { name: new RegExp(`^(Show|Hide) ${name}$`) }).first().click();
}

/** Class names of the feature rows, top to bottom: `rolled-back`, `has-error`… */
export async function treeRowStates(page) {
  return page.locator(".tree .feat").evaluateAll((rows) => rows.map((r) => ({ name: r.innerText.trim(), rolledBack: r.classList.contains("rolled-back"), error: r.classList.contains("has-error") })));
}


// ---------------------------------------------------------------- S2 M2: toolbar, menus, parts, status

const PRIORITY_1 = ["Sketch", "Extrude", "Revolve", "Fillet", "Chamfer", "Hole"];

/**
 * The toolbar row at the current width: whether it scrolls, and which
 * priority-1 tools are not visible (plan §4.6 acceptance 5).
 */
export async function toolbarFit(page) {
  const bar = page.locator(".studio-toolbar").first();
  const { scroll, client } = await bar.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  const hidden = [];
  for (const name of PRIORITY_1) {
    const b = bar.getByRole("button", { name, exact: true }).first();
    if (!(await b.isVisible().catch(() => false))) hidden.push(name);
  }
  return { scroll, client, hidden };
}

/**
 * Opens a context menu with `open` (a right-click or a key), then checks the
 * addendum's UX-B rules: items, inside the viewport, and Esc gives focus back
 * to `focusAfter` (an element handle; default: whatever had focus before).
 * Returns the item labels.
 */
export async function contextMenuCheck(page, open, label, { focusAfter } = {}) {
  const { assert } = await import("./common.mjs");
  const before = focusAfter ?? (await page.evaluateHandle(() => document.activeElement));
  await open();
  const menu = page.locator('[role="menu"]').last();
  await menu.waitFor({ timeout: 4000 });
  await page.waitForTimeout(150);
  const items = await menu.locator('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]').evaluateAll((els) => els.map((e) => (e.querySelector(".ui-menu-label")?.textContent ?? e.textContent ?? "").trim()));
  const box = await menu.boundingBox();
  const vp = page.viewportSize();
  assert(items.length >= 1, `${label}: a context menu with items opens`, items);
  assert(!!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height, `${label}: the menu lies inside the viewport`, box);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  await page.waitForTimeout(100);
  const back = await page.evaluate(([a]) => a === document.activeElement || (a instanceof Element && a.contains(document.activeElement)), [before]);
  assert(back, `${label}: Esc closes it and focus goes back`, await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.tagName));
  return items;
}

/** The Parts list rows' names (S2 M2). */
export async function partNames(page) {
  return page.locator(".ps-parts .ps-part .ps-part-name").allInnerTexts();
}

/** Renames the part row that reads `from`: by double-click (default), "F2" or "menu" (context menu → Rename part). */
export async function renamePart(page, from, to, how = "dblclick") {
  const row = page.locator(".ps-parts .ps-part").filter({ hasText: from }).first();
  if (how === "F2") {
    await row.click();
    await row.press("F2");
  } else if (how === "menu") {
    await row.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename part" }).click();
  } else await row.dblclick();
  const input = page.getByRole("textbox", { name: "Part name" });
  await input.waitFor({ timeout: 3000 });
  await input.fill(to);
  await input.press("Enter");
  await waitUntil(async () => (await partNames(page)).includes(to), { timeout: 10000, message: `a part named "${to}"` });
}

/** What the status bar says about the selection or the hovered thing (S2 M2), "" when nothing. */
export async function statusSubject(page) {
  const s = page.locator(".ps-status-subject").first();
  return (await s.count()) ? s.innerText() : "";
}

/**
 * Walks the pointer from `from` (canvas-centre offsets) along `dir` until the
 * status bar names an edge under it; returns the offset, or null.
 */
export async function findEdge(page, from, dir, length, stepPx = 2) {
  const box = await page.locator(".studio-view canvas").first().boundingBox();
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  for (let t = 0; t <= length; t += stepPx) {
    const at = [from[0] + dir[0] * t, from[1] + dir[1] * t];
    await page.mouse.move(cx + at[0], cy + at[1]);
    await page.waitForTimeout(40);
    if (/^Edge/.test(await statusSubject(page))) return at;
  }
  return null;
}
