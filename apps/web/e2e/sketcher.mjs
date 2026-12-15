// @e2e-modes: local server
// E2E v2 for the sketcher (plan §4.7). Round 1, "safety": a dimension commits
// only when its value is confirmed and is one undo step; the header Undo
// undoes sketch steps and never the sketch itself; Mirror makes symmetric
// copies that solve; a fillet keeps the rectangle's dimensions; Cancel asks
// before throwing work away; Esc backs out one level at a time and ends at
// "Exit sketch?"; Ctrl+Enter finishes (plain Enter never does). Round 2: the toolbar and status sit in the
// Component's row and status bar and never scroll; the sketch opens with
// Select; values are edited by a click or double-click whatever the tool;
// the Dimension tool previews at the pointer; Ctrl+Enter after Mirror finishes;
// right-click menus on every sketch object (UX-B); the drawing readout and
// typed values (UX-E); box selection; Shift+F for the fillet (D-18); no
// dimension text under a constraint symbol, labels steady through a zoom
// (acceptance 4); a conflicting value is refused (acceptance 9). Merged
// from main: origin and midpoint snaps, Enter places, a double-click ends a
// chain, a right-click mid-step backs out. Round 3: intersection,
// perpendicular and tangent inference before the click; Trim's red preview,
// power trim as one step, Trim on a circle, DOF never rising; dimensions to
// the origin and an axis; a typed angle as a driving dimension; Σ and #var
// completion in the value editor.
// Usage: node e2e/sketcher.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";
// Mid-step the HUD reads the shape (Length, Angle); between steps it reads at most the pointer's X and Y (R6-F typed coordinates).
// At rest the readout shows only where the next point goes: X and Y, named for that point ("Start X", "Centre Y").
const midStep = async () => (await page.locator(".sk-hud abbr").evaluateAll((els) => els.map((e) => e.getAttribute("title")))).some((t) => !/^(\w+ )?[XY]$/.test(t ?? ""));

const { url } = args();
const { browser, page } = await launch();

/**
 * The stored sketch features of the document: local mode keeps it in
 * localStorage, server mode at the head of the branch (the API the app uses).
 */
async function storedSketches(id) {
  return page.evaluate(async ([docId, server]) => {
    let doc = null;
    if (server) {
      const r = await fetch(`/api/documents/${encodeURIComponent(docId)}/branches/main`, { credentials: "include" });
      doc = r.ok ? (await r.json()).doc : null;
    } else {
      const raw = localStorage.getItem(`graphicad.local.${docId}`);
      doc = raw ? JSON.parse(raw).doc : null;
    }
    const out = [];
    for (const tab of Object.values(doc?.tabs ?? {})) {
      for (const f of Object.values(tab.kind?.features ?? {})) {
        if (f.kind === "sketch") out.push({ name: f.name, sketch: f.params.geometry?.v ?? null, construction: f.params.construction?.v ?? [] });
      }
    }
    return out;
  }, [id, mode === "server"]);
}

/**
 * Polls `read` until `ok` holds or 5 s pass, and returns the last value: the
 * canvas labels reach the DOM with the next rendered frame, which a loaded
 * machine can delay.
 */
async function settled(read, ok) {
  let v = await read();
  const end = Date.now() + 5000;
  while (!ok(v) && Date.now() < end) {
    await page.waitForTimeout(100);
    v = await read();
  }
  return v;
}

const refsOf = (c) => Object.entries(c).filter(([k, v]) => !["type", "expr"].includes(k) && typeof v === "string").map(([, v]) => v);
const pointsOf = (e) => (e.type === "line" ? [e.p1, e.p2] : e.type === "circle" ? [e.center] : [e.center, e.start, e.end]);
/** "Under-defined · 6 degrees of freedom" → 6; null when the status names no count. */
const dofOf = (status) => {
  const m = status.match(/(\d+) degrees? of freedom/);
  return m ? Number(m[1]) : null;
};

/** The element that has focus, as a selector-like string, to compare before and after a menu. */
const focused = () =>
  page.evaluate(() => {
    const a = document.activeElement;
    if (!a || a === document.body) return "body";
    return `${a.tagName.toLowerCase()}${a.id ? `#${a.id}` : ""}.${[...a.classList].join(".")}[${a.getAttribute("aria-label") ?? ""}]`;
  });

/**
 * Right-clicks at canvas offset `at` (or on `locator`) and checks the menu:
 * at least one item, inside the window, and Esc gives focus back.
 */
async function menuCheck(name, { at, locator }) {
  const before = await focused();
  if (locator) await locator.click({ button: "right" });
  else {
    const c = await canvasCenter(page);
    await page.mouse.click(c.x + at[0], c.y + at[1], { button: "right" });
  }
  const menu = page.getByRole("menu").first();
  const opened = await menu.waitFor({ timeout: 3000 }).then(() => true, () => false);
  const items = opened ? await menu.getByRole("menuitem").or(menu.getByRole("menuitemcheckbox")).allInnerTexts() : [];
  const box = opened ? await menu.boundingBox() : null;
  const vp = page.viewportSize();
  const inside = !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height;
  const text = opened ? await menu.innerText() : "";
  await shot(page, `menu-${name.replace(/\s+/g, "-")}`);
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  const after = await focused();
  assert(opened && items.length >= 1, `right-click on ${name} opens a menu with items`, { items });
  assert(inside, `the ${name} menu lies inside the window`, { box, vp });
  assert(after === before, `Esc closes the ${name} menu and focus goes back where it was`, { before, after });
  return text;
}

/** Bounding boxes of the dimension values and constraint symbols. */
const labelBoxes = () =>
  page.evaluate(() => {
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { x0: r.left, y0: r.top, x1: r.right, y1: r.bottom, text: el.textContent };
    };
    return { dims: [...document.querySelectorAll(".sk-dim")].map(box), glyphs: [...document.querySelectorAll(".sk-glyph")].map(box) };
  });
const overlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

step("new document, sketch on Top");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);

// ---------------------------------------------------------------- Round 2: structure
step("the sketch toolbar and status sit in the Component's row and status bar");
const selectOnEntry = await sk.toolButton(page, "Select").getAttribute("aria-pressed");
const layout = async () =>
  page.evaluate(() => {
    const r = (el) => el && el.getBoundingClientRect().toJSON();
    const bar = document.querySelector('[role=toolbar][aria-label="Sketch tools"]');
    const row = document.querySelector(".studio-toolbar");
    const status = document.querySelector(".sketch-status");
    const statusRow = document.querySelector(".studio-status");
    const canvas = document.querySelector(".studio-view canvas");
    return {
      bar: r(bar),
      row: r(row),
      status: r(status),
      statusRow: r(statusRow),
      canvas: r(canvas),
      scroll: bar ? { sw: bar.scrollWidth, cw: bar.clientWidth } : null,
      hosted: !!status?.classList.contains("sk-hosted"),
      oldBars: document.querySelectorAll(".sketch-constraints, .sk-toolbar-tools").length,
      pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    };
  });
const finishAndCancel = async () => ({
  finish: await sk.toolButton(page, "Finish sketch").isVisible(),
  cancel: await sk.toolButton(page, "Cancel").isVisible(),
  finishBox: await sk.toolButton(page, "Finish sketch").boundingBox(),
});
const wide = await layout();
const wideFC = await finishAndCancel();
await shot(page, "r2-toolbar-1440");
assert(selectOnEntry === "true", "the sketch opens with Select, not Line (usability R1)", selectOnEntry);
assert(wide.bar && wide.row && wide.bar.top >= wide.row.top - 1 && wide.bar.bottom <= wide.row.bottom + 1 && wide.bar.bottom <= wide.canvas.top + 1, "the sketch toolbar sits in the Component's toolbar row, not over the canvas", wide);
assert(wide.status && wide.statusRow && wide.status.top >= wide.statusRow.top - 2 && wide.status.bottom <= wide.statusRow.bottom + 2 && wide.hosted, "the sketch status sits in the status bar (.sk-hosted)", wide);
assert(wide.oldBars === 0, "the floating text bars are gone", wide.oldBars);
assert(wide.scroll && wide.scroll.sw <= wide.scroll.cw, "the sketch toolbar never scrolls (1440)", wide.scroll);
assert(wideFC.finish && wideFC.cancel, "Finish sketch and Cancel are visible at 1440", wideFC);
for (const size of [{ width: 1024, height: 768 }, { width: 820, height: 1180 }]) {
  await page.setViewportSize(size);
  await page.waitForTimeout(500);
  const l = await layout();
  const fc = await finishAndCancel();
  await shot(page, `r2-toolbar-${size.width}`);
  assert(l.scroll && l.scroll.sw <= l.scroll.cw && l.pageScroll <= 0, `the sketch toolbar never scrolls, nor the page (${size.width})`, { scroll: l.scroll, page: l.pageScroll });
  assert(fc.finish && fc.cancel && fc.finishBox.x + fc.finishBox.width <= size.width, `Finish sketch and Cancel are visible at ${size.width}x${size.height} (AX-3)`, fc);
}
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(500);
const chip = await page.locator(".sk-chip").innerText();
assert(/Sketch 1/.test(chip) && /Top/.test(chip) && /Normal to/.test(chip), 'the plane chip reads "Sketch 1 on Top plane" with Normal to (N)', chip);

// ---------------------------------------------------------------- acceptance 3
step("the Dimension tool previews at the pointer; Esc in its editor adds nothing");
await sk.rect(page, [-200, -120], [200, 120]);
const statusRect = await sk.sketchStatus(page);
await sk.tool(page, "dimension");
const c0 = await canvasCenter(page);
await page.mouse.click(c0.x - 100, c0.y + 120); // the bottom edge, clear of its symbol
const hintPicked = await sk.sketchStatus(page);
await page.mouse.move(c0.x - 60, c0.y + 175, { steps: 6 });
const preview = await settled(() => page.locator(".sk-dim-preview").allInnerTexts(), (t) => t.length === 1);
const previewBox1 = await page.locator(".sk-dim-preview").boundingBox();
await page.mouse.move(c0.x + 20, c0.y + 190, { steps: 6 });
await page.waitForTimeout(150);
const previewBox2 = await page.locator(".sk-dim-preview").boundingBox();
const hintPreview = await sk.sketchStatus(page);
await shot(page, "r2-dimension-preview");
assert(/Click where the dimension goes/.test(hintPicked) || /Click where the dimension goes/.test(hintPreview), "after the first pick the hint says to click where the dimension goes (usability R1)", { hintPicked, hintPreview });
assert(preview.length === 1 && /\d+\.\d\d mm/.test(preview[0]), "the Dimension tool previews its value at the pointer after the first pick", preview);
assert(previewBox1 && previewBox2 && Math.hypot(previewBox2.x - previewBox1.x, previewBox2.y - previewBox1.y) > 30, "the preview follows the pointer", { previewBox1, previewBox2 });
await page.mouse.click(c0.x + 20, c0.y + 180);
await sk.dimEditor(page).locator("input").waitFor();
const pending = await sk.pendingDimCount(page);
const editorValue = await sk.dimEditor(page).locator("input").inputValue();
await shot(page, "a3-dimension-editor");
await page.keyboard.press("Escape");
await sk.dimEditor(page).waitFor({ state: "detached" });
const dimsAfterEsc = await sk.dimLabels(page);
const statusAfterEsc = await sk.sketchStatus(page);
assert(pending === 1, "a pending dimension label shows while its value is typed", pending);
assert(/^\d+\.\d\d$/.test(editorValue), "the editor opens with the measured value, two decimals", editorValue);
assert(dimsAfterEsc.length === 0, "Esc in the dimension editor adds no dimension", dimsAfterEsc);
assert(dofOf(statusAfterEsc) === dofOf(statusRect) && dofOf(statusRect) != null, "Esc leaves the degrees of freedom as they were", { statusRect, statusAfterEsc });

step("Enter adds the dimension as one undo step");
await sk.dimension(page, [0, 120], [20, 180], "80");
const dims80 = await settled(() => sk.dimLabels(page), (d) => d.length === 1);
const status80 = await sk.sketchStatus(page);
assert(dims80.includes("80.00 mm"), 'the dimension shows two decimals and the unit ("80.00 mm")', dims80);

step("a click or a double-click on a value edits it, whatever the tool");
await sk.tool(page, "line");
{
  // With a tool armed the value lets presses through to geometry (book survey 2db-06); over empty
  // canvas it still opens. Clicked by position: the label itself takes no pointer events then.
  const b = await page.locator(".sk-dim").first().boundingBox();
  await page.mouse.dblclick(b.x + b.width / 2, b.y + b.height / 2);
  await page.waitForTimeout(200);
}
const editorOnDbl = await sk.dimEditor(page).isVisible();
const statusDbl = await sk.sketchStatus(page);
await shot(page, "r2-dblclick-edits");
await page.keyboard.press("Escape");
await sk.dimEditor(page).waitFor({ state: "detached" });
await sk.tool(page, "select");
await page.locator(".sk-dim").first().click();
const editorOnClick = await sk.dimEditor(page).isVisible();
await page.keyboard.press("Escape");
await sk.dimEditor(page).waitFor({ state: "detached" });
const dofDbl = dofOf(await sk.sketchStatus(page));
assert(editorOnDbl && !/Click the next point/.test(statusDbl), "a double-click on a value with Line armed opens the editor and draws no line (usability R1)", { editorOnDbl, statusDbl });
assert(editorOnClick, "a click on a value with Select opens the editor", editorOnClick);
assert(dofDbl === dofOf(status80), "the clicks on the value changed no geometry", { dofDbl, status80 });

step("a value can be dragged to a new place, as one undo step (M3 task 10)");
{
  const lab = page.locator(".sk-dim").first();
  const b0 = await lab.boundingBox();
  await page.mouse.move(b0.x + b0.width / 2, b0.y + b0.height / 2);
  await page.mouse.down();
  await page.mouse.move(b0.x + b0.width / 2 + 60, b0.y + b0.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const b1 = await lab.boundingBox();
  const editorAfterDrag = await sk.dimEditor(page).isVisible();
  await shot(page, "r2-value-dragged");
  await sk.headerUndo(page);
  const b2 = await settled(() => lab.boundingBox(), (b) => !!b && Math.abs(b.x - b0.x) <= 2 && Math.abs(b.y - b0.y) <= 2);
  assert(Math.abs(b1.x - b0.x - 60) <= 3 && Math.abs(b1.y - b0.y - 40) <= 3, "a dimension value follows a drag and stays where it is dropped", { b0, b1 });
  assert(!editorAfterDrag, "dragging a value does not open its editor", editorAfterDrag);
  assert(b2 && Math.abs(b2.x - b0.x) <= 2 && Math.abs(b2.y - b0.y) <= 2, "one Undo puts the value back", { b0, b2 });
}

await sk.headerUndo(page);
const dimsUndone = await settled(() => sk.dimLabels(page), (d) => d.length === 0);
const statusUndone = await sk.sketchStatus(page);
assert(dimsUndone.length === 0, "one header Undo removes the dimension", dimsUndone);
assert(dofOf(statusUndone) === dofOf(statusRect) && /1 region/.test(statusUndone), "...and only the dimension: the rectangle stays", { statusRect, status80, statusUndone });
await sk.headerRedo(page);
const dimsRedone = await settled(() => sk.dimLabels(page), (d) => d.length === 1);
assert(dimsRedone.includes("80.00 mm"), "Redo puts the dimension back", dimsRedone);

// ---------------------------------------------------------------- acceptance 2
step("the header Undo never removes the sketch");
await sk.headerUndo(page); // the dimension
await sk.headerUndo(page); // the rectangle
const emptyStatus = await sk.sketchStatus(page);
const undoLeft = await sk.headerUndoEnabled(page);
await page.keyboard.press("Control+z");
await page.waitForTimeout(300);
const stillSketching = await sk.isSketching(page);
const treeAfterUndo = await ps.treeFeatures(page);
assert(/Empty sketch/.test(emptyStatus) && !/region/.test(emptyStatus), "two Undos take the sketch back to empty", emptyStatus);
assert(!undoLeft, "with no sketch steps left, the header Undo is disabled", undoLeft);
assert(stillSketching, "Ctrl+Z with nothing to undo keeps the sketch open", stillSketching);
assert(treeAfterUndo.some((t) => t.includes("Sketch 1")), "the Sketch 1 feature stays in the tree", treeAfterUndo);

// ---------------------------------------------------------------- acceptance 1
step("mirror two lines about a vertical line");
await sk.tool(page, "line");
// The mirror line, drawn straight up the screen (a vertical constraint is inferred).
await sk.click(page, [0, -160], [0, 160]);
await page.keyboard.press("Escape");
// Two separate slanted lines to its left.
// Below where the Mirror panel docks (top left of the canvas), so the pick reaches it.
await sk.click(page, [-260, -50], [-120, 20]);
await page.keyboard.press("Escape");
await sk.click(page, [-250, 50], [-100, 110]);
await page.keyboard.press("Escape");
const symmetricBefore = await sk.glyphCount(page, "Symmetric");
await sk.toolButton(page, "Mirror").click();
await sk.mirrorPopover(page).waitFor();
await sk.click(page, [0, 90], [-190, -15], [-175, 80]);
const chips = await sk.mirrorPopover(page).locator(".chip").allInnerTexts();
const mirrorEnabled = await sk.mirrorPopover(page).getByRole("button", { name: "Mirror", exact: true }).isEnabled();
await shot(page, "a1-mirror-popover");
await sk.mirrorPopover(page).getByRole("button", { name: "Mirror", exact: true }).click();
await sk.mirrorPopover(page).waitFor({ state: "hidden" });
await page.waitForTimeout(300);
const symmetricAfter = await settled(() => sk.glyphCount(page, "Symmetric"), (n) => n === 4);
const statusMirror = await sk.sketchStatus(page);
const afterMirror = { focus: await focused(), select: await sk.toolButton(page, "Select").getAttribute("aria-pressed"), mirror: await sk.toolButton(page, "Mirror").getAttribute("aria-pressed") };
await shot(page, "a1-mirrored");
assert(chips.length === 3, "the panel lists the mirror line and the two entities", chips);
assert(mirrorEnabled, "Mirror is enabled once both fields are filled and the copy solves", mirrorEnabled);
assert(symmetricBefore === 0 && symmetricAfter === 4, "4 symmetric constraints tie the copies' end points to the originals", { symmetricBefore, symmetricAfter });
assert(/degrees of freedom/.test(statusMirror) && !/Over-defined/.test(statusMirror), "the mirrored sketch solves", statusMirror);
assert(/sk-overlay/.test(afterMirror.focus) && afterMirror.select === "true" && afterMirror.mirror !== "true", "after Mirror the sketch has focus with Select, so keys reach the sketch rather than reopening Mirror (usability R1)", afterMirror);

// ---------------------------------------------------------------- fillet
step("a fillet keeps the rectangle's dimensions");
// Below the mirrored lines. Each dimension takes its measured value, so nothing moves.
await sk.rect(page, [-300, 180], [-100, 280]);
const acceptMeasured = async (at, place) => {
  await sk.tool(page, "dimension");
  await sk.click(page, at, place);
  await sk.dimEditor(page).locator("input").waitFor();
  await page.keyboard.press("Enter");
  await sk.dimEditor(page).waitFor({ state: "detached" });
};
await acceptMeasured([-250, 280], [-230, 320]);
await acceptMeasured([-100, 205], [-60, 230]);
const dimsBeforeFillet = await settled(() => sk.dimLabels(page), (d) => d.length === 2);
await sk.fillet(page, [-100, 280], "5");
const dimsFillet = await settled(() => sk.dimLabels(page), (d) => d.some((x) => x.startsWith("R")));
const statusFillet = await sk.sketchStatus(page);
// The tool stays on for the next corner (as Trim does); Esc goes back to Select.
const filletAfterFillet = await sk.toolButton(page, "Fillet").getAttribute("aria-pressed");
await page.keyboard.press("Escape");
const selectAfterFillet = await sk.toolButton(page, "Select").getAttribute("aria-pressed");
await shot(page, "fillet-done");
assert(dimsBeforeFillet.length === 2, "the rectangle has its two dimensions", dimsBeforeFillet);
assert(dimsFillet.includes("R5.00 mm") && dimsBeforeFillet.every((d) => dimsFillet.includes(d)), "the fillet adds R5.00 mm and both dimensions keep their values", { dimsBeforeFillet, dimsFillet });
assert(!/Over-defined/.test(statusFillet), "the filleted sketch solves", statusFillet);
assert(filletAfterFillet === "true" && selectAfterFillet === "true", "after a fillet the tool stays on for the next corner; Esc goes back to Select", { filletAfterFillet, selectAfterFillet });

// ---------------------------------------------------------------- acceptance 4
step("no dimension value under a constraint symbol; labels steady through a zoom");
await page.mouse.move(5, 5);
await page.waitForTimeout(200);
const boxes = await labelBoxes();
const hits = boxes.dims.flatMap((d) => boxes.glyphs.filter((g) => overlap(d, g)).map((g) => ({ d, g })));
assert(boxes.dims.length >= 3 && boxes.glyphs.length >= 4 && hits.length === 0, "no .sk-dim box overlaps a constraint symbol", { dims: boxes.dims.length, glyphs: boxes.glyphs.length, hits });
{
  const c = await canvasCenter(page);
  await page.mouse.move(c.x - 200, c.y + 230);
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(400);
  const zoomed = await labelBoxes();
  for (let i = 0; i < 4; i++) {
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(60);
  }
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
  const back = await labelBoxes();
  const drift = boxes.dims.map((d, i) => (back.dims[i] ? Math.max(Math.abs(back.dims[i].x0 - d.x0), Math.abs(back.dims[i].y0 - d.y0)) : Infinity));
  // Values that went off screen are hidden; the ones still shown keep their size.
  const sizes = zoomed.dims.map((d, i) => (d.y1 - d.y0 === 0 ? 0 : boxes.dims[i] ? Math.abs(d.y1 - d.y0 - (boxes.dims[i].y1 - boxes.dims[i].y0)) : Infinity));
  await shot(page, "a4-labels");
  assert(drift.every((d) => d <= 2), "after zooming in and out, every value is back within 2 px", drift);
  assert(sizes.length > 0 && sizes.every((d) => d <= 1), "values keep their size on screen while zoomed", sizes);
}

// ---------------------------------------------------------------- UX-B: right-click menus
step("right-click menus on every sketch object (UX-B)");
await sk.tool(page, "select");
await page.mouse.move(5, 5);
const entityMenu = await menuCheck("curve", { at: [-160, 180] });
await page.keyboard.press("Escape"); // the curve the right-click selected
const pointMenu = await menuCheck("point", { at: [-300, 180] });
await page.keyboard.press("Escape");
const regionMenu = await menuCheck("region", { at: [-250, 230] });
// Bottom right of the canvas: at 1440 px the Assistant takes the right of the window, where [420, −260] fell.
const canvasMenu = await menuCheck("empty canvas", { at: [250, 250] });
const dimMenu = await menuCheck("dimension", { locator: page.locator(".sk-dim").first() });
const glyphMenu = await menuCheck("constraint symbol", { locator: page.locator('.sk-glyph[title="Horizontal"]').first() });
assert(/Delete/.test(entityMenu) && /Dimension|construction/.test(entityMenu), "the curve menu offers its actions and Delete", entityMenu);
assert(/Point/.test(pointMenu), "the point menu names the point", pointMenu);
assert(/Region/.test(regionMenu) && /boundary/.test(regionMenu), "the region menu offers to select its boundary", regionMenu);
assert(/Suggested/.test(canvasMenu) && /Line/.test(canvasMenu) && /Select all/.test(canvasMenu), "the canvas menu has a Suggested group, the tools and Select all", canvasMenu);
assert(/Edit value/.test(dimMenu) && /Delete dimension/.test(dimMenu), "the dimension menu edits and deletes it", dimMenu);
assert(/Horizontal constraint/.test(glyphMenu) && /Delete constraint/.test(glyphMenu), "the symbol menu names its constraint", glyphMenu);
await page.keyboard.press("Escape"); // the symbol the last menu selected

step("box selection and the keyboard menu");
{
  const c = await canvasCenter(page);
  await page.mouse.move(c.x - 330, c.y + 150);
  await page.mouse.down();
  await page.mouse.move(c.x - 80, c.y + 310, { steps: 8 });
  const boxShown = await page.locator(".sk-box").isVisible();
  await shot(page, "r2-box-select");
  await page.mouse.up();
  await page.waitForTimeout(300);
  const bar = page.getByRole("toolbar", { name: "Constraints" });
  const barShown = await bar.isVisible();
  await shot(page, "r2-constraint-bar");
  await page.keyboard.press("Shift+F10");
  const kmenu = page.getByRole("menu").first();
  const kOpened = await kmenu.waitFor({ timeout: 3000 }).then(() => true, () => false);
  const kText = kOpened ? await kmenu.innerText() : "";
  await page.keyboard.press("Escape");
  await kmenu.waitFor({ state: "hidden", timeout: 3000 }).catch(() => {});
  assert(boxShown, "a drag on empty space draws the selection box", boxShown);
  assert(barShown, "the constraint bar appears beside the selection", barShown);
  assert(kOpened && /\d+ selected/.test(kText), "Shift+F10 opens the menu of the box-selected curves", kText);
  await page.keyboard.press("Escape"); // clear the selection
}

// ---------------------------------------------------------------- Esc ladder and Enter
step("the Esc ladder");
await sk.tool(page, "line");
await sk.click(page, [150, -180]);
const ladderStart = await sk.sketchStatus(page);
await page.keyboard.press("Escape"); // 1: the line in progress
const lineStillOn = await sk.toolButton(page, "Line").getAttribute("aria-pressed");
await page.keyboard.press("Escape"); // 2: the Line tool, back to Select
const selectOn = await sk.toolButton(page, "Select").getAttribute("aria-pressed");
await sk.click(page, [0, 0]); // the mirror line
const selectionMade = await page.getByRole("toolbar", { name: "Constraints" }).isVisible();
await page.keyboard.press("Escape"); // 3: the selection
const selectionCleared = !(await page.getByRole("toolbar", { name: "Constraints" }).isVisible());
await page.keyboard.press("Escape"); // 4: nothing to cancel: it only says how to leave
await page.waitForTimeout(650); // past a double tap
const noDialogYet = !(await sk.exitDialog(page).isVisible());
await page.keyboard.press("Escape"); // 5: "Exit sketch?"
await sk.exitDialog(page).waitFor();
const exitButtons = await sk.exitDialog(page).getByRole("button").allInnerTexts();
await shot(page, "ladder-exit-dialog");
await page.keyboard.press("Escape"); // the dialog closes: keep editing
await sk.exitDialog(page).waitFor({ state: "hidden" });
const keptEditing = await sk.isSketching(page);
assert(lineStillOn === "true" && /Click the next point/.test(ladderStart), "Esc 1 cancels the line in progress and keeps the Line tool", { lineStillOn, ladderStart });
assert(selectOn === "true", "Esc 2 leaves the tool for Select", selectOn);
assert(selectionMade && selectionCleared, "Esc 3 clears the selection", { selectionMade, selectionCleared });
assert(noDialogYet, "no exit question before the ladder's last step", noDialogYet);
assert(["Discard changes", "Keep editing", "Finish sketch"].every((b) => exitButtons.includes(b)), 'Esc 4 asks "Exit sketch?" with Finish, Keep editing and Discard', exitButtons);
assert(keptEditing, "Esc on the question keeps the sketch open", keptEditing);

step("Shift+F arms the sketch fillet; F does not (D-18)");
await page.keyboard.press("Shift+F");
const filletOn = await sk.toolButton(page, "Fillet").getAttribute("aria-pressed");
await page.keyboard.press("Escape");
await page.keyboard.press("f");
const filletAfterF = await sk.toolButton(page, "Fillet").getAttribute("aria-pressed");
// F is Fit in a sketch too now (book survey). Checked last: a Fit of the nearly empty sketch it once
// ran first in zoomed in so far that the later pixel-drawn rectangle was 0.6 mm wide.
await page.waitForTimeout(900);
assert(filletOn === "true" && filletAfterF !== "true", "Shift+F arms Fillet and F leaves it alone (F is Fit)", { filletOn, filletAfterF });

step("Ctrl+Enter finishes the sketch");
await page.keyboard.press("Control+Enter");
await page.getByRole("button", { name: "Finish sketch" }).first().waitFor({ state: "hidden" });
const tree = await ps.treeFeatures(page);
assert(tree.some((t) => t.includes("Sketch 1")), "after Ctrl+Enter the tree has Sketch 1", tree);
// What was stored: the mirrored copies with their constraints, nothing dangling.
const stored = await waitUntil(async () => {
  const s = (await storedSketches(docId)).find((x) => x.name === "Sketch 1");
  return s?.sketch?.entities?.length ? s : null;
}, { message: "the finished sketch to be saved" });
const sketch = stored.sketch;
const ids = new Set([...sketch.points.map((p) => p.id), ...sketch.entities.map((e) => e.id)]);
const dangling = [...sketch.entities.flatMap(pointsOf), ...sketch.constraints.flatMap(refsOf)].filter((r) => !ids.has(r));
const sym = sketch.constraints.filter((c) => c.type === "symmetric");
const axis = sketch.entities.find((e) => e.id === sym[0]?.line);
const axisDir = sketch.constraints.find((c) => (c.type === "vertical" || c.type === "horizontal") && c.line === axis?.id)?.type;
const P = new Map(sketch.points.map((p) => [p.id, p]));
const reflected = sym.every((c) => {
  const a = P.get(c.a), b = P.get(c.b), p1 = P.get(axis.p1), p2 = P.get(axis.p2);
  const d = [p2.x - p1.x, p2.y - p1.y];
  const mid = [(a.x + b.x) / 2 - p1.x, (a.y + b.y) / 2 - p1.y];
  const onAxis = Math.abs(d[0] * mid[1] - d[1] * mid[0]) / Math.hypot(...d) < 1e-6;
  const square = Math.abs(d[0] * (b.x - a.x) + d[1] * (b.y - a.y)) / Math.hypot(...d) < 1e-6;
  return onAxis && square;
});
assert(dangling.length === 0, "the stored sketch references only what it has (the SK-4 corruption is gone)", dangling);
assert(sym.length === 4 && !!axis && !!axisDir, "the copies are stored with 4 symmetric constraints about the straight mirror line", { sym: sym.length, axisDir });
assert(reflected, "each copied point is the mirror image of its original", reflected);

// ---------------------------------------------------------------- Cancel
step("Cancel asks before discarding work");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await sk.circle(page, [0, 0], [80, 0]);
await sk.toolButton(page, "Cancel").click();
const discard = page.getByRole("dialog", { name: /Discard changes/ });
await discard.waitFor();
const discardTitle = await discard.getByRole("heading").first().innerText().catch(() => "");
await discard.getByRole("button", { name: "Keep editing", exact: true }).click();
await discard.waitFor({ state: "hidden" });
const afterKeep = await sk.isSketching(page);
await sk.toolButton(page, "Cancel").click();
await discard.waitFor();
await discard.getByRole("button", { name: "Discard changes", exact: true }).click();
await page.getByRole("button", { name: "Finish sketch" }).first().waitFor({ state: "hidden" });
assert(/Discard changes to/.test(discardTitle), 'Cancel with a circle drawn asks "Discard changes to …?"', discardTitle);
assert(afterKeep, "Keep editing returns to the sketch", afterKeep);

// ---------------------------------------------------------------- UX-E: the readout and typed values
step("an 80 x 50 rectangle typed while drawing (UX-E, acceptance 7)");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await sk.tool(page, "rectangle");
{
  const c = await canvasCenter(page);
  await page.mouse.click(c.x - 200, c.y + 100);
  await page.mouse.move(c.x - 120, c.y + 40, { steps: 6 });
  await page.waitForTimeout(200);
  const readout = await page.locator(".sk-hud").innerText().catch(() => "");
  const temps = await page.locator(".sk-dimline.is-temp").count();
  await shot(page, "uxe-readout");
  await page.keyboard.type("80");
  await page.keyboard.press("Tab");
  await page.keyboard.type("50");
  const fields = await page.locator(".sk-hud input").evaluateAll((els) => els.map((e) => e.value));
  await shot(page, "uxe-typed");
  await page.keyboard.press("Enter");
  const dimsTyped = await settled(() => sk.dimLabels(page), (d) => d.length === 2);
  const leakedFocus = await page.evaluate(() => !!document.activeElement?.closest("header"));
  await page.mouse.move(5, 5);
  await shot(page, "uxe-typed-done");
  assert(/W\s*\d+\.\d\d mm/.test(readout) && /H\s*\d+\.\d\d mm/.test(readout), "while the rectangle is drawn, a readout shows W and H in mm at the pointer", readout);
  assert(temps >= 2, "faint dashed dimension lines show what typing would lock", temps);
  assert(fields.length === 2 && /^80/.test(fields[0]) && /^50/.test(fields[1]), "typing 80, Tab, 50 fills width and height", fields);
  assert(dimsTyped.includes("80.00 mm") && dimsTyped.includes("50.00 mm"), "Enter draws it with two driving dimensions, 80.00 mm and 50.00 mm", dimsTyped);
  assert(!leakedFocus, "the typed keys never reach the header (usability R1)", leakedFocus);
}

step("a conflicting value is refused (acceptance 9)");
{
  const before = await sk.dimLabels(page);
  // The bottom edge already measures 80 mm: 100 can't be met.
  await sk.tool(page, "dimension");
  await sk.click(page, [-180, 100], [-170, 140]);
  const input = sk.dimEditor(page).locator("input");
  const opened = await input.waitFor({ timeout: 3000 }).then(() => true, () => false);
  let error = "";
  let keepAnyway = false;
  if (opened) {
    await input.fill("100");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    error = await sk.dimEditor(page).locator(".sk-island-error").innerText().catch(() => "");
    keepAnyway = await sk.dimEditor(page).getByRole("button", { name: "Keep anyway" }).isVisible().catch(() => false);
    await shot(page, "a9-conflict-refused");
    await page.keyboard.press("Escape");
    await sk.dimEditor(page).waitFor({ state: "detached" });
  }
  const after = await sk.dimLabels(page);
  const status = await sk.sketchStatus(page);
  assert(opened && /conflict/i.test(error) && keepAnyway, "a value the sketch can't reach is refused with the reason and a Keep anyway choice", { opened, error, keepAnyway });
  assert(after.length === before.length && !/Over-defined/.test(status), "nothing was added and the profile keeps its shape", { before, after, status });
}

step("Ctrl+Enter right after Mirror finishes the sketch (usability R1)");
await page.keyboard.press("Escape"); // the Dimension tool
await sk.tool(page, "line");
// Right of centre: the Mirror panel docks over the canvas's top left.
await sk.click(page, [300, -140], [300, 150]);
await page.keyboard.press("Escape");
await sk.click(page, [340, -100], [370, 80]);
await page.keyboard.press("Escape");
await sk.toolButton(page, "Mirror").click();
await sk.mirrorPopover(page).waitFor();
await sk.click(page, [300, 0], [355, -10]);
await sk.mirrorPopover(page).getByRole("button", { name: "Mirror", exact: true }).click();
await sk.mirrorPopover(page).waitFor({ state: "hidden" });
await page.waitForTimeout(200);
await page.keyboard.press("Control+Enter");
const closed = await page.getByRole("button", { name: "Finish sketch" }).first().waitFor({ state: "hidden", timeout: 5000 }).then(() => true, () => false);
const mirrorReopened = await sk.mirrorPopover(page).isVisible().catch(() => false);
assert(closed && !mirrorReopened, "Ctrl+Enter after Mirror finishes the sketch instead of reopening Mirror", { closed, mirrorReopened });

// ---------------------------------------------------------------- inference (main's 6e076dd, ported into the session)
step("the origin and midpoints snap, guides show, Enter places and a double-click ends a chain");
await ps.sketchOnPlane(page, "Right");
await sk.waitSketch(page);
{
  // The sketch's axes cross at its origin, wherever the view put it.
  const o = await settled(
    () =>
      page.evaluate(() => {
        const ls = [...document.querySelectorAll(".sk-origin-axis")].map((l) => ["x1", "y1", "x2", "y2"].map((k) => Number(l.getAttribute(k))));
        if (ls.length !== 2) return null;
        const [[a, b, c, d], [e, f, g, h]] = ls;
        const den = (a - c) * (f - h) - (b - d) * (e - g);
        if (Math.abs(den) < 1e-9) return null;
        const t = ((a - e) * (f - h) - (b - f) * (e - g)) / den;
        const r = document.querySelector(".sk-annot-svg").getBoundingClientRect();
        return { x: r.left + a + t * (c - a), y: r.top + b + t * (d - b) };
      }),
    (v) => !!v,
  );
  assert(!!o, "the sketch shows its origin's axes", o);
  if (o) {
    const status0 = await sk.sketchStatus(page);
    await sk.tool(page, "line");
    const cursor = await page.evaluate(() => [...document.querySelectorAll("canvas")].map((c) => c.style.cursor).find(Boolean) ?? "");
    const lineHint = await sk.sketchStatus(page);
    await page.mouse.move(o.x + 5, o.y - 4, { steps: 4 });
    await page.mouse.click(o.x + 5, o.y - 4);
    await page.mouse.move(o.x + 160, o.y - 4, { steps: 8 });
    await page.waitForTimeout(200);
    const readout = await page.locator(".sk-hud").innerText().catch(() => "");
    await shot(page, "inference-horizontal");
    await page.keyboard.press("Enter");
    await page.mouse.move(o.x + 160, o.y - 120, { steps: 6 });
    await page.mouse.dblclick(o.x + 160, o.y - 120);
    await page.mouse.move(o.x + 220, o.y - 160, { steps: 4 });
    await page.waitForTimeout(200);
    const hudAfterDbl = (await midStep()) ? 1 : 0;
    // From the first line's midpoint, straight down.
    await page.mouse.move(o.x + 82, o.y + 3, { steps: 4 });
    await page.waitForTimeout(100);
    await page.mouse.click(o.x + 82, o.y + 3);
    await page.mouse.move(o.x + 82, o.y + 90, { steps: 6 });
    await page.waitForTimeout(150);
    const midReadout = await page.locator(".sk-hud").innerText().catch(() => "");
    await page.mouse.click(o.x + 82, o.y + 90);
    await page.mouse.click(o.x + 82, o.y + 90, { button: "right" });
    await page.waitForTimeout(200);
    const menuOpen = await page.getByRole("menu").first().isVisible().catch(() => false);
    const hudAfterRight = (await midStep()) ? 1 : 0;
    const fixes = await settled(() => sk.glyphCount(page, "Fix"), (n) => n >= 1);
    const mids = await settled(() => sk.glyphCount(page, "Midpoint"), (n) => n >= 1);
    await shot(page, "inference-done");
    await page.keyboard.press("Escape"); // the Line tool
    await sk.finish(page);
    const stored = (await settled(() => storedSketches(docId), (l) => (l.at(-1)?.sketch?.constraints ?? []).some((c) => c.type === "midpoint"))).at(-1)?.sketch;
    const P = new Map((stored?.points ?? []).map((p) => [p.id, p]));
    const fixedAtOrigin = (stored?.constraints ?? []).some((c) => c.type === "fix" && c.x === 0 && c.y === 0 && P.get(c.p)?.x === 0 && P.get(c.p)?.y === 0);
    const midpoint = (stored?.constraints ?? []).some((c) => c.type === "midpoint");
    assert(cursor === "crosshair", "a drawing tool shows a crosshair cursor", cursor);
    assert(/Shift turns off snapping/.test(lineHint), "the status says Shift turns off snapping", lineHint);
    assert(/Horizontal/.test(readout), "the readout reads a level line as Horizontal", readout);
    assert(/Midpoint/.test(midReadout) || mids >= 1, "a click near a line's middle snaps to its midpoint", { midReadout, mids });
    assert(hudAfterDbl === 0, "a double-click ends the line chain", hudAfterDbl);
    assert(!menuOpen && hudAfterRight === 0, "a right-click mid-step backs out instead of opening a menu", { menuOpen, hudAfterRight });
    assert(fixes >= 1 && mids >= 1, "the origin snap fixes its point and the midpoint snap adds a midpoint constraint", { fixes, mids, status0 });
    assert(fixedAtOrigin && midpoint, "the stored sketch has a point fixed at 0,0 and a midpoint constraint", stored?.constraints);
  }
}

// ---------------------------------------------------------------- Round 3 (plan 4.7 M3, M4)
/** Where the sketch's axes cross on screen: its origin. */
async function originOnScreen() {
  return settled(
    () =>
      page.evaluate(() => {
        const ls = [...document.querySelectorAll(".sk-origin-axis")].map((l) => ["x1", "y1", "x2", "y2"].map((k) => Number(l.getAttribute(k))));
        if (ls.length !== 2) return null;
        const [[a, b, c, d], [e, f, g, h]] = ls;
        const den = (a - c) * (f - h) - (b - d) * (e - g);
        if (Math.abs(den) < 1e-9) return null;
        const t = ((a - e) * (f - h) - (b - f) * (e - g)) / den;
        const r = document.querySelector(".sk-annot-svg").getBoundingClientRect();
        return { x: r.left + a + t * (c - a), y: r.top + b + t * (d - b) };
      }),
    (v) => !!v,
  );
}
const at = (p, dx, dy) => ({ x: p.x + dx, y: p.y + dy });
/** A click that snaps to nothing (Shift), so the geometry lands exactly there. */
async function freeClick(p) {
  await page.keyboard.down("Shift");
  await page.mouse.move(p.x, p.y, { steps: 2 });
  await page.mouse.click(p.x, p.y);
  await page.keyboard.up("Shift");
  await page.waitForTimeout(120);
}
async function hoverAt(p) {
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await page.waitForTimeout(250);
  return {
    hud: await page.locator(".sk-hud").innerText().catch(() => ""),
    badge: await page.locator(".sk-infer:not([hidden]) .sk-infer-glyph").evaluateAll((els) => els.map((e) => e.dataset.kind)),
  };
}
const unit = (x, y) => {
  const n = Math.hypot(x, y);
  return { x: x / n, y: y / n };
};

step("Round 3: intersection, perpendicular and tangent show before the click (M4 task 13)");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
const r3 = {};
{
  const O = await originOnScreen();
  assert(!!O, "the Round 3 sketch shows its origin", O);
  const P0 = at(O, 60, 110);
  // Two lines that cross at P0, a third of the way along each (so not at a midpoint).
  await sk.tool(page, "line");
  const A = at(P0, -100, -30), B = at(P0, 200, 60);
  await freeClick(A);
  await freeClick(B);
  await page.keyboard.press("Escape");
  const C2 = at(P0, -100, 40), E2 = at(P0, 200, -80);
  await freeClick(C2);
  await freeClick(E2);
  await page.keyboard.press("Escape");
  // A line from below to the crossing.
  const S1 = at(P0, -40, 150);
  await freeClick(S1);
  const onCurve0 = await sk.glyphCount(page, "On curve");
  r3.intersection = await hoverAt(at(P0, 3, 2));
  await shot(page, "r3-intersection");
  await page.mouse.click(P0.x + 3, P0.y + 2);
  await page.keyboard.press("Escape");
  r3.onCurve = await settled(() => sk.glyphCount(page, "On curve"), (n) => n >= onCurve0 + 2);
  assert(/Intersection/.test(r3.intersection.hud) && r3.intersection.badge.includes("on-curve"), "the readout and the pointer's glyph show an intersection snap before the click", r3.intersection);
  assert(r3.onCurve >= onCurve0 + 2, "a point placed on an intersection lies on both curves", { onCurve0, after: r3.onCurve });

  // From L1's end at right angles to it.
  const u = unit(B.x - A.x, B.y - A.y);
  const n = { x: u.y, y: -u.x };
  await page.mouse.move(B.x, B.y, { steps: 4 });
  await page.mouse.click(B.x, B.y);
  const perp0 = await sk.glyphCount(page, "Perpendicular");
  const T1 = at(B, n.x * 120 + u.x * 4, n.y * 120 + u.y * 4);
  r3.perpendicular = await hoverAt(T1);
  await shot(page, "r3-perpendicular");
  await page.mouse.click(T1.x, T1.y);
  await page.keyboard.press("Escape");
  r3.perpCount = await settled(() => sk.glyphCount(page, "Perpendicular"), (k) => k > perp0);
  assert(/Perpendicular/.test(r3.perpendicular.hud) && r3.perpendicular.badge.includes("perpendicular"), "leaving a line's end square to it previews Perpendicular before the click", r3.perpendicular);
  assert(r3.perpCount === perp0 + 1, "the click adds the perpendicular it previewed", { perp0, after: r3.perpCount });

  // A line from a free point that ends on a circle's tangent point.
  const K = at(O, -260, -140);
  await sk.tool(page, "circle");
  await freeClick(K);
  await freeClick(at(K, 50, 0));
  await sk.tool(page, "line");
  const S = at(O, -260, 60);
  await freeClick(S);
  const a = Math.atan2(S.y - K.y, S.x - K.x), half = Math.acos(50 / Math.hypot(S.x - K.x, S.y - K.y));
  const T = at(K, 50 * Math.cos(a - half), 50 * Math.sin(a - half));
  const tan0 = await sk.glyphCount(page, "Tangent");
  r3.tangent = await hoverAt(at(T, 2, -1));
  await shot(page, "r3-tangent");
  await page.mouse.click(T.x + 2, T.y - 1);
  await page.keyboard.press("Escape");
  r3.tanCount = await settled(() => sk.glyphCount(page, "Tangent"), (k) => k > tan0);
  assert(/Tangent/.test(r3.tangent.hud) && r3.tangent.badge.includes("tangent"), "ending on a circle's tangent point previews Tangent before the click", r3.tangent);
  assert(r3.tanCount === tan0 + 1, "the click makes the line tangent to the circle", { tan0, after: r3.tanCount });
  r3.status = await sk.sketchStatus(page);
  assert(!/Over-defined|conflict/i.test(r3.status), "the inferred constraints solve without conflicts", r3.status);

  // ---------------------------------------------------------------- Trim
  step("Round 3: Trim previews in red, power-trims with a drag as one step, works on circles, and the DOF never rises (acceptance 8)");
  const { pixelAt, colourDistance, tokenColour } = await import("./lib/datatabs.mjs");
  const danger = await tokenColour(page, "--danger");
  await sk.tool(page, "trim");
  // L1's piece from A to the crossing, under the pointer.
  const onPiece = at(A, (P0.x - A.x) * 0.45, (P0.y - A.y) * 0.45);
  await page.mouse.move(onPiece.x, onPiece.y, { steps: 4 });
  await page.waitForTimeout(250);
  const beside = at(A, (P0.x - A.x) * 0.25, (P0.y - A.y) * 0.25);
  r3.trimPixel = await pixelAt(page, beside, 1);
  await shot(page, "r3-trim-preview");
  assert(colourDistance(r3.trimPixel, danger) < 70, "Trim shows the piece it would remove in red before the click", { pixel: r3.trimPixel, danger });

  // A stroke down across L1's and L2's pieces left of the crossing: both go, as one undo step.
  const dof0 = dofOf(await sk.sketchStatus(page));
  const from = at(P0, -80, -70), to = at(P0, -80, 70);
  await page.mouse.move(from.x, from.y, { steps: 2 });
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
  await shot(page, "r3-power-trim");
  await page.mouse.up();
  await page.waitForTimeout(400);
  const dof1 = dofOf(await sk.sketchStatus(page));
  await sk.headerUndo(page);
  const dofUndone = dofOf(await sk.sketchStatus(page));
  await sk.headerRedo(page);
  const dofRedone = dofOf(await sk.sketchStatus(page));
  r3.powerTrim = { dof0, dof1, dofUndone, dofRedone };
  assert(dof1 != null && dof0 != null && dof1 <= dof0, "a power trim removes the pieces without raising the DOF", r3.powerTrim);
  assert(dofUndone === dof0 && dofRedone === dof1, "one Undo takes back the whole stroke, one Redo brings it back", r3.powerTrim);

  // The circle about K is crossed by nothing yet: a line across it, then trim its far side.
  await sk.tool(page, "line");
  await freeClick(at(K, -90, 20));
  await freeClick(at(K, 90, 20));
  await page.keyboard.press("Escape");
  await sk.tool(page, "trim");
  const dofC0 = dofOf(await sk.sketchStatus(page));
  await page.mouse.move(K.x, K.y - 50, { steps: 4 });
  await page.waitForTimeout(200);
  await page.mouse.click(K.x, K.y - 50);
  await page.waitForTimeout(400);
  const dofC1 = dofOf(await sk.sketchStatus(page));
  r3.circleTrim = { dofC0, dofC1 };
  assert(dofC1 != null && dofC0 != null && dofC1 <= dofC0, "trimming a circle leaves an arc and does not raise the DOF", r3.circleTrim);
  await shot(page, "r3-circle-trimmed");

  // ---------------------------------------------------------------- reference geometry
  step("Round 3: dimensions to the origin and the axes; a typed angle is a driving dimension (M3 task 12, M4 task 15)");
  await sk.tool(page, "dimension");
  // S1, the free start of the line to the crossing, to the origin.
  await page.mouse.move(S1.x, S1.y, { steps: 3 });
  await page.mouse.click(S1.x, S1.y);
  await page.mouse.move(O.x + 1, O.y + 1, { steps: 4 });
  await page.mouse.click(O.x + 1, O.y + 1);
  await page.mouse.move(S1.x - 30, S1.y + 30, { steps: 4 });
  await page.mouse.click(S1.x - 30, S1.y + 30);
  const toOrigin = await sk.dimEditor(page).innerText().catch(() => "");
  await sk.dimEditor(page).locator("input").press("Enter");
  await sk.dimEditor(page).waitFor({ state: "detached" }).catch(() => {});
  // The X axis, far from any geometry, to the same point.
  const onX = at(O, 330, 0);
  await page.mouse.move(onX.x, onX.y, { steps: 3 });
  r3.axisHover = await settled(() => page.locator('.sk-origin-axis.is-hover[data-ref="ref-x"]').count(), (k) => k === 1);
  await page.mouse.click(onX.x, onX.y);
  await page.mouse.move(S1.x, S1.y, { steps: 3 });
  await page.mouse.click(S1.x, S1.y);
  await page.mouse.move(S1.x + 60, S1.y - 20, { steps: 3 });
  await page.mouse.click(S1.x + 60, S1.y - 20);
  const toAxis = await sk.dimEditor(page).innerText().catch(() => "");
  await shot(page, "r3-dimension-to-axis");
  await sk.dimEditor(page).locator("input").press("Enter");
  await sk.dimEditor(page).waitFor({ state: "detached" }).catch(() => {});
  r3.refDims = { toOrigin, toAxis, axisHover: r3.axisHover };
  assert(/distance/i.test(toOrigin), "a point dimensions to the origin", toOrigin);
  assert(/Vertical distance/.test(toAxis) && r3.axisHover === 1, "the X axis lights up under the pointer and a point dimensions to it", r3.refDims);

  // A line typed as 30 mm at 40°.
  await sk.tool(page, "line");
  await freeClick(at(O, 250, -200));
  await page.keyboard.type("30");
  await page.keyboard.press("Tab");
  await page.keyboard.type("40");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  r3.angleLabels = await settled(() => sk.dimLabels(page), (l) => l.includes("40.00°"));
  assert(r3.angleLabels.includes("40.00°") && r3.angleLabels.includes("30.00 mm"), "a typed angle and length both become driving dimensions", r3.angleLabels);
  assert(r3.angleLabels.length >= 4, "both reference dimensions were added", r3.angleLabels);
  r3.statusRefs = await sk.sketchStatus(page);
  assert(!/Over-defined|conflict/i.test(r3.statusRefs), "dimensions to the origin and axes solve", r3.statusRefs);

  // ---------------------------------------------------------------- the value editor with variables
  step("Round 3: the value editor shows a variable with Σ and completes #names (M3 task 10)");
  const varsButton = page.getByRole("button", { name: "Variables", exact: true }).first();
  r3.vars = { opened: await varsButton.isVisible().catch(() => false) };
  if (r3.vars.opened) {
    await varsButton.click();
    const nameField = page.getByLabel("New variable name");
    if (await nameField.isVisible().catch(() => false)) {
      await nameField.fill("wall");
      await page.getByLabel("New variable expression").fill("12 mm");
      await page.getByLabel("New variable expression").press("Enter");
      await page.waitForTimeout(300);
      await varsButton.click().catch(() => {});
      await page.keyboard.press("Escape").catch(() => {});
    }
    const label = page.locator(".sk-dim", { hasText: "30.00 mm" }).first();
    await label.click();
    const input = sk.dimEditor(page).locator("input");
    await input.waitFor({ timeout: 3000 }).catch(() => {});
    await input.fill("");
    await input.type("#wa");
    await page.waitForTimeout(200);
    r3.vars.completions = await sk.dimEditor(page).locator(".sk-island-var-name").allInnerTexts();
    await page.keyboard.press("Tab");
    await page.keyboard.type(" * 2");
    await page.waitForTimeout(200);
    r3.vars.expr = await sk.dimEditor(page).locator(".sk-island-expr").innerText().catch(() => "");
    await shot(page, "r3-value-editor-variable");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);
    r3.vars.driven = await page.locator(".sk-dim.is-driven").count();
    r3.vars.labels = await sk.dimLabels(page);
    assert(r3.vars.completions.includes("#wall"), "typing #wa offers the variable wall", r3.vars);
    assert(/Σ/.test(r3.vars.expr) && /#wall/.test(r3.vars.expr) && /24\.00 mm/.test(r3.vars.expr), "the editor shows Σ #wall and what the expression evaluates to", r3.vars);
    assert(r3.vars.driven >= 1 && r3.vars.labels.includes("24.00 mm"), "the value follows the variable and is marked as driven", r3.vars);
  }

  await sk.finish(page);
  {
    // Server mode: the branch head catches up with the last ops a moment later.
    const stored = (await settled(() => storedSketches(docId), (l) => (l.at(-1)?.sketch?.points ?? []).some((p) => p.id === "ref-o"))).at(-1);
    const cons = stored?.sketch?.constraints ?? [];
    const pts = stored?.sketch?.points ?? [];
    r3.stored = {
      origin: pts.find((p) => p.id === "ref-o") ?? null,
      refConstraints: cons.filter((c) => refsOf(c).some((r) => r.startsWith("ref-"))),
      construction: stored?.construction ?? [],
      arcs: (stored?.sketch?.entities ?? []).filter((e) => e.type === "arc").length,
    };
    assert(r3.stored.origin?.fixed === true && r3.stored.origin.x === 0 && r3.stored.origin.y === 0, "the stored sketch holds the origin as a fixed point", r3.stored.origin);
    assert(r3.stored.refConstraints.some((c) => c.type === "angle" && c.a === "ref-x" && Math.abs(c.deg - 40) < 1e-9), "the typed angle is stored as an angle to the X axis", r3.stored.refConstraints);
    assert(["ref-x", "ref-y"].every((id) => r3.stored.construction.includes(id)), "the axes are stored as construction, so they make no region", r3.stored.construction);
    assert(r3.stored.arcs >= 1, "the trimmed circle is stored as an arc", r3.stored.arcs);
  }
}

await finish(browser, { mode, dims80, statusMirror, chips, dimsFillet, exitButtons, tree, r3 });
