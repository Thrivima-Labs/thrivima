// S0 visual script (plan section 4.4, steps 9 and 12): every section of the
// dev-only UI gallery (#/__ui) in both themes, plus the overlays opened for
// real. Run it against a dev server; production builds have no gallery.
//
//   node e2e/visual/s0-gallery.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,…|all]
//
// Writes <out>/s0/NN-<section>-<theme>-<w>x<h>.png, where NN is the section's
// place in the gallery so both themes pair up. A section taller than the
// window continues as NN-<section>-p2, -p3. Buttons and Overlays add their
// interactive states as NN-<section>-<state>: tooltips on hover and keyboard
// focus, a menu and its submenu, a disabled item's reason, a context menu,
// a popover, toasts, dialogs (one with a Select list open inside it) and a
// confirmation with its error.
import { assert, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import { capture, finishVisual, launchVisual, setSize, setTheme, visualArgs } from "./common.mjs";

const { url, themes, sizes } = visualArgs({ stream: "s0" });
const { browser, page } = await launchVisual({ size: sizes[0], label: "gallery" });

// The Icon coverage page lists the commands registered while the tab was open:
// walk a document first (local mode: the sample's OpenSCAD tab and Component).
if (!(await shell.serverMode(url))) {
  step("walk a document for the Icon coverage page");
  await shell.freshLocal(page, url);
  await shell.newFromSample(page);
  await page.waitForTimeout(1500);
  await shell.openElementTab(page, /Component/);
  await page.waitForTimeout(2500);
}

step("open the gallery");
await page.goto(`${url}#/__ui`);
await page.getByTestId("ui-gallery").waitFor({ timeout: 30000 });
const sections = await page.$$eval(".ui-gallery-section", (els) =>
  els.map((el) => ({ id: el.id.replace(/^gallery-/, ""), title: el.querySelector("h2")?.textContent?.trim() ?? "" })),
);
assert(sections.length > 0, "the gallery lists sections", sections.length);

for (const theme of themes) {
  step(`theme ${theme}`);
  await setTheme(page, theme);
  await page.getByTestId("ui-gallery").waitFor();
  for (const size of sizes) {
    await setSize(page, size);
    for (const [i, section] of sections.entries()) {
      const nn = i + 1;
      step(`${theme} ${size.width}x${size.height}: ${section.id}`);
      await showSection(section);
      await capturePages(nn, section.id);
      if (section.id === "buttons") await buttonStates(nn);
      if (section.id === "overlays") await overlayStates(nn);
      if (section.id === "suggestions") await suggestionStates(nn);
      if (section.id === "islands") await islandStates(nn);
      if (section.id === "coverage") await coverageChecks();
      if (section.id === "dock") await dockChecks();
    }
  }
}

await finishVisual(browser, { sections: sections.map((s) => s.id) });

// ---------------------------------------------------------------- helpers

// Function declarations, not consts: the top-level flow above runs before a const here would exist.
function gallery() {
  return page.locator(".ui-gallery");
}
function pause(ms) {
  return page.waitForTimeout(ms);
}

/** Shows one section through the gallery's own navigation, scrolled to the top. */
async function showSection({ id, title }) {
  await page.getByRole("navigation", { name: "Gallery sections" }).getByRole("button", { name: title, exact: true }).click();
  await page.locator(`#gallery-${id}`).waitFor();
  await page.mouse.move(2, 2);
  await gallery().evaluate((el) => el.scrollTo(0, 0));
  // Fonts, pinned overlays (they follow their anchors) and entry animations settle.
  await page.evaluate(() => document.fonts.ready);
  await pause(450);
}

/** One screenshot per window-full of the section, overlapping a little. */
async function capturePages(nn, id) {
  const { scrollHeight, clientHeight, head } = await gallery().evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
    head: el.querySelector(".ui-gallery-head")?.offsetHeight ?? 0,
  }));
  const stride = Math.max(200, clientHeight - head - 48);
  const pages = Math.min(8, 1 + Math.ceil(Math.max(0, scrollHeight - clientHeight) / stride));
  for (let p = 0; p < pages; p++) {
    await gallery().evaluate((el, top) => el.scrollTo(0, top), p * stride);
    await pause(p ? 300 : 0);
    await capture(page, nn, p ? `${id}-p${p + 1}` : id);
  }
  await gallery().evaluate((el) => el.scrollTo(0, 0));
  await pause(200);
}

/** Keyboard modality first, so focus behaves (and tooltips open) as for a keyboard user. */
async function keyboardFocus(locator) {
  await page.keyboard.press("Shift");
  await locator.focus();
}

async function closeEverything() {
  // One Escape per layer, each after the previous layer's exit animation (--dur-2):
  // a closing layer still owns Escape until it unmounts.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Escape");
    await pause(200);
  }
  await page.mouse.move(2, 2);
  // Toasts outlive a section; dismiss them so the next screenshot is clean.
  // Only open ones: a closing toast is still in the DOM while it fades.
  const open = page.locator(".ui-toast-viewport .ui-toast[data-state=open]");
  for (let guard = 0; guard < 10 && (await open.count()); guard++) {
    await open.first().getByRole("button", { name: "Dismiss", exact: true }).click({ timeout: 3000 }).catch(() => {});
    await pause(250);
  }
  await pause(300);
}

async function buttonStates(nn) {
  const section = page.locator("#gallery-buttons");
  // A disabled button explains itself on hover.
  await section.getByRole("button", { name: "Delete branch", exact: true }).nth(4).hover();
  await pause(700);
  assert(await page.getByRole("tooltip").filter({ hasText: "Commit or discard" }).count(), "disabled reason tooltip on hover");
  await capture(page, nn, "buttons-disabled-reason");
  await page.mouse.move(2, 2);
  await pause(300);
  // Keyboard focus shows the ring and the shortcut tooltip.
  await keyboardFocus(section.getByRole("button", { name: "Redo", exact: true }));
  await pause(400);
  assert(await page.getByRole("tooltip").filter({ hasText: "Shift" }).count(), "shortcut tooltip on keyboard focus");
  await capture(page, nn, "buttons-focus-tooltip");
  await closeEverything();
}

async function overlayStates(nn) {
  const section = page.locator("#gallery-overlays");
  const openMenus = () => page.locator(".ui-menu[data-state=open]").count();

  // Tooltip after the hover delay.
  await section.getByRole("button", { name: "Measure", exact: true }).hover();
  await pause(800);
  assert(await page.getByRole("tooltip").filter({ hasText: "Distance" }).count(), "icon button tooltip on hover");
  await capture(page, nn, "overlays-tooltip");
  await page.mouse.move(2, 2);
  await pause(300);

  // A menu, then its submenu by keyboard.
  await section.getByRole("button", { name: "View", exact: true }).click();
  await pause(350);
  assert((await openMenus()) >= 2, "View menu opens on click", await openMenus());
  await capture(page, nn, "overlays-menu");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await pause(350);
  assert((await openMenus()) >= 3, "submenu opens with ArrowRight", await openMenus());
  await capture(page, nn, "overlays-submenu");
  await closeEverything();

  // A disabled item's reason, in the pinned menu.
  await page.getByRole("menuitem", { name: "Paste", exact: true }).hover();
  await pause(800);
  assert(await page.getByRole("tooltip").filter({ hasText: "Copy a feature first" }).count(), "disabled menu item explains itself");
  await capture(page, nn, "overlays-disabled-reason");
  await page.mouse.move(2, 2);
  await pause(300);

  // Context menu at the pointer.
  const target = section.locator(".gx-ctx-target");
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();
  await page.mouse.click(box.x + box.width / 3, box.y + box.height / 3, { button: "right" });
  await pause(350);
  assert(await page.getByRole("menuitem", { name: "Suppress", exact: true }).count(), "context menu opens on right-click");
  await capture(page, nn, "overlays-context-menu");
  await closeEverything();

  // Popover with a field.
  await section.getByRole("button", { name: "main", exact: true }).click();
  await pause(300);
  await page.keyboard.type("fillet-experiments");
  assert(await page.getByRole("dialog", { name: "New branch" }).count(), "popover opens");
  await capture(page, nn, "overlays-popover");
  await closeEverything();

  // Toasts: an Undo, an error and a success.
  for (const name of ["With Undo", "Error", "Success"]) await section.getByRole("button", { name, exact: true }).click();
  await pause(500);
  assert((await page.locator(".ui-toast-viewport .ui-toast").count()) === 3, "three toasts show");
  await capture(page, nn, "overlays-toasts");
  await closeEverything();

  // Dialogs: a form (400), a settings dialog (560), and confirmations.
  await section.getByRole("button", { name: "Rename document…", exact: true }).click();
  await pause(400);
  assert(await page.getByRole("dialog", { name: "Rename document" }).count(), "dialog opens");
  await capture(page, nn, "overlays-dialog");
  await closeEverything();
  await section.getByRole("button", { name: "Document settings", exact: true }).click();
  await pause(400);
  await capture(page, nn, "overlays-dialog-560");
  // A list opened from inside a modal must render above it (Select, like Menu and Popover).
  await page.getByRole("dialog", { name: "Document settings" }).getByRole("combobox", { name: "Default material", exact: true }).click();
  await pause(350);
  const onTop = await page.evaluate(() => {
    const item = [...document.querySelectorAll("[role=option]")].find((e) => e.textContent?.trim() === "Steel 1018");
    const r = item?.getBoundingClientRect();
    return !!r && item.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  assert(onTop, "a Select list opened inside a dialog renders above it");
  await capture(page, nn, "overlays-dialog-select");
  await closeEverything();
  await keyboardFocus(section.getByRole("button", { name: "Delete branch…", exact: true }));
  await page.keyboard.press("Enter");
  await pause(400);
  assert((await page.evaluate(() => document.activeElement?.textContent)) === "Cancel", "a destructive confirmation focuses Cancel");
  await capture(page, nn, "overlays-confirm");
  await closeEverything();
  await section.getByRole("button", { name: "Close review…", exact: true }).click();
  await pause(300);
  await page.getByRole("button", { name: "Close review", exact: true }).click();
  await page.getByRole("alert").waitFor({ timeout: 5000 });
  await pause(200);
  await capture(page, nn, "overlays-confirm-error");
  await closeEverything();

  // Three answers: the quiet destructive one first, away from Cancel and the main action.
  await section.getByRole("button", { name: "Exit sketch… (three answers)", exact: true }).click();
  await pause(400);
  const answers = await page.getByRole("dialog", { name: "Exit sketch?" }).getByRole("button").allInnerTexts();
  assert(JSON.stringify(answers) === JSON.stringify(["Discard changes", "Keep editing", "Finish sketch"]), "a three-answer confirmation: Discard, Keep editing, Finish", answers);
  await capture(page, nn, "overlays-confirm-three");
  await closeEverything();

  // Esc in a dialog reverts a field's edit first; the next Esc closes the dialog.
  await section.getByRole("button", { name: "Document settings", exact: true }).click();
  await pause(400);
  const places = page.getByRole("spinbutton", { name: "Decimal places" });
  const before = await places.inputValue();
  await places.click();
  await page.keyboard.press("End");
  await page.keyboard.type("5");
  await page.keyboard.press("Escape");
  await pause(300);
  const settings = page.getByRole("dialog", { name: "Document settings" });
  assert((await settings.count()) === 1 && (await places.inputValue()) === before, "Esc reverts a field in a dialog before closing it", await places.inputValue().catch(() => "closed"));
  await page.keyboard.press("Escape");
  await pause(400);
  assert((await settings.count()) === 0, "a second Esc closes the dialog");
  await closeEverything();

  // A quick click on a menu trigger: no tooltip over the open menu, none when focus returns.
  const more = section.getByRole("button", { name: "More actions", exact: true });
  const mb = await more.boundingBox();
  await page.mouse.move(mb.x + mb.width / 2, mb.y + mb.height / 2);
  await pause(120);
  await page.mouse.down();
  await page.mouse.up();
  await pause(900);
  const tip = () => page.locator(".ui-tooltip").filter({ hasText: "More actions" }).count();
  assert((await page.locator(".ui-menu[data-state=open]").count()) >= 2 && (await tip()) === 0, "no tooltip over a menu opened by a quick click");
  await page.keyboard.press("Escape");
  await pause(700);
  assert((await tip()) === 0, "no tooltip when a closing menu gives focus back");
  await closeEverything();

  // Overlays opened from a header that clips its overflow show in full.
  const header = section.getByTestId("gx-clip-header");
  await header.scrollIntoViewIfNeeded();
  await header.getByRole("button", { name: /Notifications/ }).click();
  await pause(400);
  const shown = await page.evaluate(() => {
    const m = [...document.querySelectorAll(".ui-menu[data-state=open]")].at(-1);
    const r = m?.getBoundingClientRect();
    return !!r && [[r.left + 6, r.top + 6], [r.right - 6, r.bottom - 6]].every(([x, y]) => m.contains(document.elementFromPoint(x, y)));
  });
  assert(shown, "a menu opened from a clipping header shows in full");
  await capture(page, nn, "overlays-header-menu");
  await closeEverything();
}

async function dockChecks() {
  const widths = await page.locator("#gallery-dock .ui-dock-splitter").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().width)));
  assert(widths.length > 0 && widths.every((w) => w >= 24), "dock splitters are 24 px targets", widths);
}

/** The menu panel's box lies inside the window. */
async function insideWindow(locator) {
  const box = await locator.boundingBox();
  const size = page.viewportSize();
  return !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
}

async function suggestionStates(nn) {
  const section = page.locator("#gallery-suggestions");
  const model = section.getByTestId("gs-model");
  const pick = (name) => section.getByRole("radiogroup", { name: "What is selected" }).getByRole("radio", { name, exact: true }).click();

  // Edges: Fillet first (primary), Chamfer; the menu heads with them, then own actions, then the generic block.
  await pick("2 edges");
  await model.scrollIntoViewIfNeeded();
  const box = await model.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: "right" });
  const menu = page.locator(".ui-context-menu").last();
  await menu.waitFor();
  await pause(350);
  const labels = await menu.locator("[role^=menuitem]").allInnerTexts();
  assert(/Fillet/.test(labels[0] ?? "") && /Chamfer/.test(labels[1] ?? ""), "suggested Fillet and Chamfer head the edge menu", labels.slice(0, 3));
  assert(labels.some((l) => /^Delete/.test(l)) && /Delete/.test(labels.at(-1) ?? ""), "Delete ends the menu", labels.at(-1));
  assert(await menu.getByText("Suggested", { exact: true }).count(), "the menu has a Suggested heading");
  assert(await insideWindow(menu), "the context menu lies inside the window");
  await capture(page, nn, "suggestions-context-menu");
  await closeEverything();

  // Keyboard: Shift+F10 on the focused model, first item focused, Esc back to the model.
  await keyboardFocus(model);
  await page.keyboard.press("Shift+F10");
  await menu.waitFor();
  await pause(300);
  assert((await page.evaluate(() => document.activeElement?.getAttribute("role"))) === "menuitem", "Shift+F10 focuses the first item");
  await page.keyboard.press("Escape");
  await pause(300);
  assert((await page.evaluate(() => document.activeElement?.getAttribute("data-testid"))) === "gs-model", "Esc returns focus to the model");

  // An empty studio suggests one thing: start the part.
  await pick("Empty studio");
  await pause(300);
  assert(await section.getByRole("button", { name: "Start your part: Sketch on Top" }).count(), "an empty studio suggests starting the part");
  assert(await section.locator(".ui-next-step").filter({ hasText: "Start your part" }).count(), "the Next step chip shows the suggestion");
  await capture(page, nn, "suggestions-empty-studio");
  // Dismissed, it stays away until the selection changes.
  await section.getByRole("button", { name: "Dismiss suggestion", exact: true }).click();
  await pause(200);
  assert(!(await section.locator(".ui-next-step").count()), "a dismissed Next step chip goes away");
  await pick("Closed profile");
  await pause(200);
  assert(await section.locator(".ui-next-step").filter({ hasText: "Extrude" }).count(), "a new selection brings the chip back with Extrude");
  await pick("2 edges");
  await closeEverything();
}

async function islandStates(nn) {
  const section = page.locator("#gallery-islands");
  const canvas = section.getByTestId("gi-canvas");
  await canvas.scrollIntoViewIfNeeded();
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + 380, box.y + 230);
  await page.mouse.move(box.x + 400, box.y + 250, { steps: 3 });
  await pause(250);
  const readout = page.locator(".ui-island--label").filter({ hasText: "mm" }).filter({ hasText: "°" });
  assert(await readout.count(), "a live readout follows the pointer");
  const r = await readout.first().boundingBox();
  assert(!!r && r.x >= box.x && r.y >= box.y && r.x + r.width <= box.x + box.width && r.y + r.height <= box.y + box.height, "the readout stays inside the canvas", r);
  // The editor island takes focus inside it and Esc closes it.
  assert(await page.getByRole("group", { name: "Length" }).count(), "the dimension editor island is open");
  await capture(page, nn, "islands-readout");
  // Near the bottom-right corner the readout flips to stay inside.
  await page.mouse.move(box.x + box.width - 6, box.y + box.height - 6, { steps: 3 });
  await pause(250);
  const c = await readout.first().boundingBox();
  assert(!!c && c.x + c.width <= box.x + box.width && c.y + c.height <= box.y + box.height, "at the corner the readout flips inside", c);
  await capture(page, nn, "islands-corner");
  await page.mouse.move(2, 2);
  await closeEverything();
}

async function coverageChecks() {
  const section = page.locator("#gallery-coverage");
  const rows = await section.locator("tbody tr[data-command]").count();
  if (!(await shell.serverMode(url))) assert(rows >= 10, "the Icon coverage page lists the commands the app registered", rows);
  assert(await section.locator(".gc-set").count(), "the Icon coverage page lists the CAD glyph sets");
}
