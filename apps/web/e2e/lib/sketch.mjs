// Sketcher helpers (contract C10, owner S3). Positions are [dx, dy] in CSS px
// from the canvas centre, so they keep working when panels resize the view.
import { canvasCenter } from "./viewport.mjs";

// Tool shortcuts from the keyboard map (plan §2.6); they are part of the contract.
const KEYS = { select: "s", line: "l", rectangle: "r", rect: "r", circle: "c", arc: "a", point: "p", dimension: "d", trim: "t", construction: "q", use: "u" };

const finishButton = (page) => page.getByRole("button", { name: "Finish sketch" });

/** Waits for sketch mode. */
export async function waitSketch(page) {
  await finishButton(page).waitFor({ timeout: 20000 });
  // The camera turns to the sketch plane first; clicks during the turn land elsewhere.
  await page.waitForTimeout(600);
}

/** Selects a tool by name ("rectangle", "circle", "dimension", "select"…) or by its key. */
export async function tool(page, name) {
  const key = KEYS[name.toLowerCase()] ?? name;
  if (key.length !== 1) throw new Error(`unknown sketch tool "${name}"`);
  await page.keyboard.press(key);
}

async function clicks(page, ...points) {
  const c = await canvasCenter(page);
  for (const [dx, dy] of points) await page.mouse.click(c.x + dx, c.y + dy);
  // The solver result and status line render after the last click.
  await page.waitForTimeout(300);
}

/** Two-corner rectangle. */
export async function rect(page, from, to) {
  await tool(page, "rectangle");
  await clicks(page, from, to);
}

/** Circle from its centre and a point on it. */
export async function circle(page, center, edge) {
  await tool(page, "circle");
  await clicks(page, center, edge);
}

/** Dimension tool: click an entity at `at`, place the label at `place`, type `value`, Enter. */
export async function dimension(page, at, place, value) {
  await tool(page, "dimension");
  await clicks(page, at, place);
  const input = page.locator(".dim-editor input");
  await input.waitFor();
  await input.fill(String(value));
  await page.keyboard.press("Enter");
  await input.waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
}

/** The sketch status line ("6 degrees of freedom · …"). */
export async function sketchStatus(page) {
  return page.locator(".sketch-status").first().innerText();
}

/** Texts of the dimension labels (HTML `.sk-dim` elements). */
export async function dimLabels(page) {
  return page.locator(".sk-dim").allInnerTexts();
}

/** Drags with the left button from `from` to `to`. */
export async function drag(page, from, to, { steps = 8 } = {}) {
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + from[0], c.y + from[1]);
  await page.mouse.down();
  await page.mouse.move(c.x + to[0], c.y + to[1], { steps });
  await page.mouse.up();
  await page.waitForTimeout(300);
}

/** Finish sketch; waits for sketch mode to end. */
export async function finish(page) {
  await finishButton(page).click();
  await finish0(page);
}

async function finish0(page) {
  // With conflicting constraints Finish asks first, and its modal hides the toolbar from the
  // accessibility tree: waiting for the role-based button to hide passed with nothing stored
  // (book survey 2D-05). Wait for the button to leave the screen, and fail on the question.
  const question = page.getByText("Finish with conflicting constraints?");
  const onScreen = page.locator("button:visible", { hasText: /^Finish sketch$/ });
  const until = Date.now() + 30000;
  for (;;) {
    if (await question.isVisible().catch(() => false)) throw new Error("Finish asks first: the sketch has conflicting constraints (answer the dialog with finishAnyway)");
    if (!(await onScreen.count())) return;
    if (Date.now() > until) throw new Error("the sketch did not close after Finish");
    await page.waitForTimeout(100);
  }
}

/** Finish, answering "Finish anyway" when the sketch has conflicting constraints. Returns whether it asked. */
export async function finishAnyway(page) {
  try {
    await finish(page);
    return false;
  } catch (e) {
    if (!/conflicting/.test(String(e))) throw e;
    await page.getByRole("button", { name: "Finish anyway" }).click();
    await finish0(page);
    return true;
  }
}

// ---------------------------------------------------------------- v2 helpers (S3)

/** The sketch toolbar, in the Component's toolbar row while a sketch is open. */
export function toolbar(page) {
  return page.getByRole("toolbar", { name: "Sketch tools" });
}

/** A sketch toolbar button by its label ("Fillet", "Mirror"…); the Component has a "Fillet" of its own. */
export function toolButton(page, label) {
  return toolbar(page).getByRole("button", { name: label, exact: true });
}

/** Clicks the canvas at offsets from its centre, like the shape helpers. */
export async function click(page, ...points) {
  await clicks(page, ...points);
}

/** The header's Undo/Redo: they act on the sketch while one is open (D-19). */
function headerButton(page, name) {
  return page.locator("header").getByRole("button", { name, exact: true }).first();
}
export async function headerUndo(page) {
  await headerButton(page, "Undo").click();
  await page.waitForTimeout(300);
}
export async function headerRedo(page) {
  await headerButton(page, "Redo").click();
  await page.waitForTimeout(300);
}
/** Whether the header Undo would do anything (disabled, or aria-disabled with a reason). */
export async function headerUndoEnabled(page) {
  const b = headerButton(page, "Undo");
  return (await b.isEnabled()) && (await b.getAttribute("aria-disabled")) !== "true";
}

/** The inline value box of the dimension tool (class dim-editor, contract). */
export function dimEditor(page) {
  return page.locator(".dim-editor");
}

/** Pending (not yet confirmed) dimension labels. */
export async function pendingDimCount(page) {
  return page.locator(".sk-dim.is-pending").count();
}

/** Constraint glyphs whose tooltip is `title` ("Symmetric", "Tangent"…). */
export async function glyphCount(page, title) {
  return page.locator(`.sk-glyph[title="${title}"]`).count();
}

/** The Mirror popover (a non-modal dialog named "Mirror"). */
export function mirrorPopover(page) {
  return page.getByRole("dialog", { name: "Mirror" });
}

/**
 * Mirror: opens the popover, picks the mirror line at `axisAt`, then each
 * entity at `entityAts` (canvas offsets), and applies. Returns the popover's
 * chip labels as picked, before applying.
 */
export async function mirror(page, axisAt, entityAts) {
  await toolButton(page, "Mirror").click();
  const pop = mirrorPopover(page);
  await pop.waitFor();
  await clicks(page, axisAt, ...entityAts);
  const chips = await pop.locator(".chip").allInnerTexts();
  await pop.getByRole("button", { name: "Mirror", exact: true }).click();
  await pop.waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
  return chips;
}

/** Sketch fillet: the Fillet tool, a press on the corner at `at`, the radius typed, Enter. */
export async function fillet(page, at, radius) {
  await toolButton(page, "Fillet").click();
  await clicks(page, at);
  const input = page.locator(".sk-fillet-box input");
  await input.waitFor();
  await input.fill(String(radius));
  await page.keyboard.press("Enter");
  await input.waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
}

/** The "Exit sketch?" dialog the Esc ladder ends with. */
export function exitDialog(page) {
  return page.getByRole("dialog", { name: "Exit sketch?" });
}

/** True while sketch mode is open. */
export async function isSketching(page) {
  return finishButton(page).first().isVisible();
}
