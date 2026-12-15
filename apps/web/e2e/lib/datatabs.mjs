// Data tab helpers (contract C10, owner S5): the OpenSCAD, Assembly, BOM and
// Drawing tabs, and their exports.
//
// Exports use real clicks only (DT-1), on the header Export menu (S4, D-17),
// which lists the export commands the active tab registers (C6).
import { inflateSync } from "node:zlib";
import { download, waitUntil } from "./common.mjs";

// ---------------------------------------------------------------- OpenSCAD

/**
 * Waits until the console shows "Up to date" and keeps showing it for 300 ms:
 * right after an edit the old "Up to date" is still on screen for a moment.
 */
export async function scadUpToDate(page, { timeout = 60000 } = {}) {
  const idle = page.getByText("Up to date", { exact: true }).first();
  let since = 0;
  await waitUntil(async () => {
    if (!(await idle.isVisible().catch(() => false))) {
      since = 0;
      return false;
    }
    since ||= Date.now();
    return Date.now() - since >= 300;
  }, { timeout, message: '"Up to date" in the OpenSCAD console' });
}

/** The Objects list's rows (M2: its own panel; before, the left column). */
const scadObjectRows = (page) => page.locator(".dt-scad-objects .list-row");

/** Number of rows in the Objects list. */
export async function scadObjects(page) {
  return scadObjectRows(page).count();
}

/** The console's timing text ("interpret 7 ms · geometry 39 ms"). */
export async function scadTimings(page) {
  return page.locator(".console-head .push-right").first().innerText();
}

/**
 * Shows a pane of the code side: "Code", "Customizer" or "Split" (M4: a
 * segmented control; before, Code and Customizer tabs). Already shown is a no-op.
 */
export async function scadPane(page, name) {
  // By CSS, not role: a menu closing a moment ago may still hide the page from the accessibility tree.
  await menusGone(page);
  const radio = page.locator(".dt-scad-panes-bar [role=radio]").filter({ hasText: new RegExp(`^${name}$`) });
  if (await radio.count()) {
    if ((await radio.first().getAttribute("aria-checked")) !== "true") await radio.first().click();
    return;
  }
  await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
}

/** Which pane the code side shows: "code", "customizer" or "split" (null before M4). */
export async function scadPaneMode(page) {
  const cls = await page.locator(".dt-scad-panes").first().getAttribute("class").catch(() => null);
  return cls?.match(/\bis-(code|customizer|split)\b/)?.[1] ?? null;
}

/** A Customizer parameter's number field, by name. */
export const customizerField = (page, name) => page.locator(".param").filter({ hasText: name }).locator("input.num").first();

/** Sets a Customizer number parameter by name and waits for the rebuild. */
export async function customizer(page, name, value) {
  if ((await scadPaneMode(page)) !== "split") await scadPane(page, "Customizer");
  await customizerField(page, name).fill(String(value));
  await scadUpToDate(page);
}

/** Toggles the visibility of the first object. */
export async function scadToggleFirst(page) {
  await scadObjectRows(page).locator(".eye").first().click();
  await page.waitForTimeout(200);
}

/** Shows every object again: the toolbar's Show all (M2), else the Objects panel's Show. */
export async function scadShowAll(page) {
  const all = page.getByRole("toolbar", { name: "OpenSCAD tools" }).getByRole("button", { name: "Show all", exact: true });
  if (await all.count()) return all.first().click();
  await page.getByRole("button", { name: "Show", exact: true }).click();
}

/** Types `text` at the end of the code. */
export async function scadCodeAppend(page, text) {
  if ((await scadPaneMode(page)) !== "split") await scadPane(page, "Code");
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+End");
  await page.keyboard.type(text);
}

/** Presses Backspace `n` times in the code editor. */
export async function scadCodeBackspace(page, n) {
  for (let i = 0; i < n; i++) await page.keyboard.press("Backspace");
}

/** Waits for the first error line in the console and returns it. */
export async function scadFirstError(page, { timeout = 10000 } = {}) {
  const line = page.locator(".console-body .line.error").first();
  await line.waitFor({ timeout });
  return line.innerText();
}

/** Exports the model ("STL", "3MF", "SCAD") to `<outDir>/<fileName>`; returns { path, bytes }. */
export async function scadExport(page, format, fileName) {
  return exportFrom(page, format, fileName);
}

/** The Objects list: each row's name, swatch colour (null for the default colour), and hover and hidden state (M4). */
export async function scadObjectList(page) {
  return scadObjectRows(page).evaluateAll((rows) =>
    rows.map((r) => {
      const sw = r.querySelector(".dt-scad-swatch");
      return {
        name: r.querySelector(".dt-row-main .ui-truncate")?.textContent?.trim() ?? "",
        swatch: sw && !sw.classList.contains("is-default") ? getComputedStyle(sw).backgroundColor : null,
        hovered: r.classList.contains("is-hovered"),
        hidden: r.classList.contains("is-hidden"),
      };
    }),
  );
}

/** A button of the OpenSCAD toolbar, by name (it may sit in the overflow menu at narrow widths). */
export async function scadToolbar(page, name) {
  const bar = page.getByRole("toolbar", { name: "OpenSCAD tools" });
  const button = bar.getByRole("button", { name, exact: true });
  if (await button.count()) return button.first().click();
  await bar.getByRole("button", { name: /^More/ }).first().click();
  await page.getByRole("menuitem", { name, exact: true }).first().click();
}

/** The console drawer as the user sees it: open, height, the filter and the shown lines. */
export async function scadConsole(page) {
  return page.locator(".dt-console").first().evaluate((c) => ({
    open: c.classList.contains("is-open"),
    height: Math.round(c.getBoundingClientRect().height),
    filter: c.querySelector(".dt-console-filter [role=radio][aria-checked=true]")?.textContent?.trim() ?? null,
    lines: [...c.querySelectorAll(".console-body .line")].map((l) => l.textContent?.trim() ?? ""),
    empty: c.querySelector(".console-body .dt-scad-note")?.textContent?.trim() ?? null,
  }));
}

/** Opens (true) or closes (false) the console drawer with its own toggle. */
export async function scadConsoleOpen(page, open) {
  const now = (await scadConsole(page)).open;
  if (now !== open) await page.locator(".dt-console .console-head").getByRole("button", { name: open ? "Show console" : "Hide console" }).click();
}

/** Picks a console filter: "All", "Errors", "Warnings" or "Echo". */
export async function scadConsoleFilter(page, name) {
  await page.locator(".dt-console-filter").getByRole("radio", { name: new RegExp(`^${name}\\b`) }).click();
}

/** The code editor's focused line number, or null when the editor does not have focus. */
export async function scadEditorLine(page) {
  return page.evaluate(() => {
    const ed = document.querySelector(".dt-scad .cm-editor");
    if (!ed || !ed.contains(document.activeElement)) return null;
    const g = ed.querySelector(".cm-activeLineGutter");
    return g ? Number(g.textContent) : null;
  });
}

/** Horizontal overflow of the page and of the OpenSCAD tab's toolbar, in px (0 when it fits). */
export async function scadOverflow(page) {
  return page.evaluate(() => {
    const doc = document.documentElement;
    const bar = document.querySelector('.dt-scad [role="toolbar"]');
    const tab = document.querySelector(".dt-scad");
    return {
      page: Math.max(0, doc.scrollWidth - window.innerWidth),
      toolbar: bar ? Math.max(0, bar.scrollWidth - bar.clientWidth) : 0,
      tab: tab ? Math.max(0, tab.scrollWidth - tab.clientWidth) : 0,
    };
  });
}

// ---------------------------------------------------------------- Drawing

const drawing = (page) => page.locator(".drawing-tab");

/** Creates the drawing from the new-drawing card and waits for the hidden-line views. */
export async function createDrawing(page) {
  const create = page.getByRole("button", { name: "Create drawing" });
  await create.waitFor({ timeout: 20000 });
  // The card fills its part list from a regeneration that starts on mount.
  await page.waitForTimeout(800);
  await create.click();
  await drawing(page).locator(".list-row", { hasText: "Front view" }).first().waitFor({ timeout: 30000 });
  await waitUntil(async () => !/Computing/.test(await drawingStatus(page).catch(() => "Computing")), { timeout: 30000, message: "hidden-line views" });
  await page.waitForTimeout(500);
}

/** Rows of the sheet's view list ("Front view\n2:1"…). */
export async function drawingViewList(page) {
  return drawing(page).locator(".dt-views .list-row").allInnerTexts();
}

export async function selectDrawingView(page, name) {
  await drawing(page).locator(".list-row", { hasText: name }).first().click();
}

/** Auto-dimension for the selected view (from its properties panel). */
export async function autoDimension(page) {
  await page.locator(".props-panel").getByRole("button", { name: "Auto-dimension" }).click();
  await page.waitForTimeout(600);
}

/** The selected view's frame on screen, plus the CSS px per sheet millimetre. */
export async function selBox(page) {
  const box = page.locator(".sheet-overlay .sel-box").first();
  const b = await box.boundingBox();
  return { ...b, mm: b.width / Number(await box.getAttribute("width")) };
}

/** Datum feature symbol on the left edge of the view framed by `box`, placed left of it. */
export async function placeDatum(page, box) {
  await page.getByRole("button", { name: "Datum", exact: true }).click();
  await page.mouse.click(box.x + box.mm, box.y + box.height / 2);
  await page.mouse.click(box.x - 12 * box.mm, box.y + box.height / 2);
}

/** Feature control frame on the top edge of the view framed by `box`, placed above it. */
export async function placeGdt(page, box) {
  await page.getByRole("button", { name: "GD&T", exact: true }).click();
  await page.mouse.click(box.x + box.width / 2, box.y + box.mm);
  await page.mouse.click(box.x + box.width / 2, box.y - 14 * box.mm);
  await page.waitForTimeout(400);
}

/** Heading of the properties panel ("Feature control frame" for a GD&T frame). */
export async function propsTitle(page) {
  return page.locator(".props-panel h3").first().innerText();
}

/** Text elements on the rendered sheet (dimensions, notes, title block). */
export async function drawingTextCount(page) {
  return page.locator(".sheet-svg svg text").count();
}

/** Line-like elements on the rendered sheet (lines, polylines, paths). */
export async function drawingLineCount(page) {
  return page.locator(".sheet-svg svg line, .sheet-svg svg polyline, .sheet-svg svg path").count();
}

/** Text of the drawing status bar. */
export async function drawingStatus(page) {
  return drawing(page).locator(".studio-status").first().innerText();
}

/** Exports the drawing ("PDF", "SVG", "DXF") to `<outDir>/<fileName>`; returns { path, bytes }. */
export async function drawingExport(page, format, fileName) {
  return exportFrom(page, format, fileName);
}

/** Standard views of a part through the toolbar menu ("All parts" or a part's name). */
export async function insertStandardViews(page, part = "All parts") {
  await menusGone(page);
  await drawing(page).getByRole("button", { name: "Standard views", exact: true }).click();
  const item = page.getByRole("menuitem", { name: part, exact: true }).first();
  // Parts are listed once the menu has regenerated the Component.
  await item.waitFor({ timeout: 20000 });
  await item.click();
}

/** Adds a sheet from the Sheets panel and waits for it to be the open one. */
export async function addDrawingSheet(page) {
  const before = await drawing(page).locator(".dt-sheets .list-row").count();
  await drawing(page).getByRole("button", { name: "Add sheet", exact: true }).click();
  await waitUntil(async () => (await drawing(page).locator(".dt-sheets .list-row").count()) > before, { message: "a new sheet" });
}

// ---------------------------------------------------------------- drawing canvas

/** The paper on screen (CSS px). */
export async function sheetBox(page) {
  return drawing(page).locator(".sheet-svg svg").first().boundingBox();
}

/** The drawing canvas (the desk the paper sits on) on screen. */
export async function drawingCanvasBox(page) {
  return drawing(page).locator(".dt-canvas").first().boundingBox();
}

/** The zoom level shown in the toolbar, in percent. */
export async function drawingZoom(page) {
  return Number((await drawing(page).locator(".dt-zoom-level").first().innerText()).replace(/[^\d.]/g, ""));
}

/** Picks a level ("100%", "Fit sheet") from the zoom menu. */
export async function drawingZoomTo(page, level) {
  await menusGone(page);
  await drawing(page).locator("button.dt-zoom-level").first().click();
  await page.getByRole("menuitemradio", { name: level, exact: true }).or(page.getByRole("menuitem", { name: level, exact: true })).first().click();
}

/** Places a note at a point of the screen and types its text; the note stays selected. */
export async function drawingAddNote(page, at, text) {
  await drawing(page).getByRole("button", { name: "Note", exact: true }).click();
  await page.mouse.click(at.x, at.y);
  // The note is typed where it goes, Enter places it, and Esc puts the armed tool down.
  const field = drawing(page).locator(".dt-note-editor");
  await field.waitFor();
  await field.fill(text);
  await page.keyboard.press("Enter");
  await field.waitFor({ state: "detached" });
  // Local mode commits the note asynchronously; an Esc in the same instant can be lost (follow-up logged at the R6 merge).
  await page.waitForTimeout(150);
  await page.keyboard.press("Escape");
}

/** How many text elements on the sheet read exactly `text`. */
export async function drawingTextMatches(page, text) {
  const all = await drawing(page).locator(".sheet-svg svg text").allTextContents();
  return all.filter((t) => t.trim() === text).length;
}

/** Selects the annotation whose text on the sheet reads `text`, with a click near the start of it. */
export async function selectDrawingText(page, text) {
  const exact = new RegExp(`^\\s*${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
  const b = await drawing(page).locator(".sheet-svg svg text").filter({ hasText: exact }).first().boundingBox();
  await page.mouse.click(b.x + Math.min(8, b.width / 4), b.y + b.height / 2);
}

// ---------------------------------------------------------------- drawing tools (M3)

/** Arms a drawing tool from the toolbar, or from its More menu when the toolbar has folded it away. */
export async function drawingTool(page, name) {
  await menusGone(page);
  const bar = page.getByRole("toolbar", { name: "Drawing tools" });
  const button = bar.getByRole("button", { name, exact: true });
  if (await button.count()) return button.first().click();
  await bar.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name, exact: true }).or(page.getByRole("menuitemcheckbox", { name, exact: true })).first().click();
}

/**
 * The frame of view `name` on screen, as `selBox` gives it ({ x, y, width,
 * height, mm }), selecting it from the views list. Where the list is folded
 * into the dock's rail (1024 px), the first view drawn on the sheet stands in:
 * a new drawing's front view.
 */
export async function drawingViewBox(page, name = "Front view") {
  const row = drawing(page).locator(".dt-views .list-row", { hasText: name }).first();
  if (await row.isVisible().catch(() => false)) {
    await row.click();
    return selBox(page);
  }
  return drawing(page).locator(".sheet-svg svg").first().evaluate((svg) => {
    const r = svg.getBoundingClientRect();
    const mm = r.width / svg.viewBox.baseVal.width;
    const g = [...svg.querySelectorAll("g[data-id]")].find((x) => x.getAttribute("data-id") !== "frame");
    const b = g.getBoundingClientRect();
    return { x: b.x - mm, y: b.y - mm, width: b.width + 2 * mm, height: b.height + 2 * mm, mm };
  });
}

/** The armed tool's chip over the canvas ("Dimension"), or null when no tool is armed. */
export async function drawingArmedTool(page) {
  const chip = drawing(page).locator(".dt-tool-chip");
  return (await chip.count()) ? (await chip.locator(".dt-tool-chip-label").innerText()).trim() : null;
}

/**
 * What the canvas overlay draws now: the entity a tool would pick (hover),
 * the picks, the live preview's texts and whether its text is turned (a
 * vertical dimension), a cutting line and whether it snapped, ghost boxes and
 * views outlined as out of the frame.
 */
export async function drawingOverlay(page) {
  return drawing(page).locator(".sheet-overlay").first().evaluate((svg) => ({
    hover: svg.querySelectorAll(".dt-hover").length,
    picks: svg.querySelectorAll(".dt-pick").length,
    preview: [...svg.querySelectorAll(".dt-preview text")].map((t) => ({ text: t.textContent ?? "", turned: /rotate\(-?9\d/.test(t.getAttribute("transform") ?? "") })),
    previewLines: svg.querySelectorAll(".dt-preview line, .dt-preview polyline, .dt-preview path").length,
    line: svg.querySelector(".pick-line") ? { snapped: svg.querySelector(".pick-line").classList.contains("is-snapped") } : null,
    ghost: svg.querySelectorAll(".dt-ghost-box").length,
    hoverBox: svg.querySelectorAll(".dt-hover-box").length,
    problems: svg.querySelectorAll(".dt-problem-box").length,
  }));
}

/** The middle of the status bar: the hovered entity, a balloon's number, or the sheet's warnings. */
export async function drawingStatusCenter(page) {
  const slot = drawing(page).locator(".ui-statusbar-center").first();
  return (await slot.count()) ? (await slot.innerText()).trim() : "";
}

// ---------------------------------------------------------------- toasts

/** Clicks Undo on the newest toast that reads `title` (S0 Toast). */
export async function toastUndo(page, title) {
  await page.locator(".ui-toast").filter({ hasText: title }).last().getByRole("button", { name: "Undo", exact: true }).click();
}

// ---------------------------------------------------------------- assembly

const assembly = (page) => page.locator(".dt-assembly, .studio").filter({ has: page.getByRole("toolbar", { name: "Assembly tools" }) }).first();

/** Inserts `part` from the Insert panel; returns the number of instances afterwards. */
export async function assemblyInsert(page, part = "Part 1") {
  const before = await assemblyInstances(page);
  // An empty assembly opens Insert by itself (plan 4.9 task 8): a click on Insert then would close it.
  const panel = page.locator(".insert-panel, .dt-insert");
  const open = before === 0 && (await panel.first().waitFor({ timeout: 2000 }).then(() => true, () => false));
  if (!open) await assembly(page).getByRole("button", { name: "Insert", exact: true }).first().click();
  const pick = panel.getByRole("button", { name: part, exact: true }).first();
  await pick.waitFor({ timeout: 20000 });
  await pick.click();
  await waitUntil(async () => (await assemblyInstances(page)) > before, { message: `an instance of ${part}` });
  const close = page.locator(".insert-panel, .dt-insert").getByRole("button", { name: "Close", exact: true });
  if (await close.count()) await close.first().click();
  return assemblyInstances(page);
}

/** Rows of the Instances list. */
export async function assemblyInstances(page) {
  return page.locator(".dt-instances .list-row, .studio-tree .panel:first-child .list-row").count();
}

/** Selects the instance row that reads `name`. */
export async function selectInstance(page, name) {
  await page.locator(".dt-instances .list-row, .studio-tree .panel:first-child .list-row").filter({ hasText: name }).first().click();
}

/** Whether the assembly is adding a mate: its mate dialog is open (M2), or Add mate is pressed (M1). */
export async function inMateMode(page) {
  if (await page.locator(".dt-mate-dialog").count()) return true;
  if (await page.locator(".dt-asm-canvas").count()) return false;
  const b = assembly(page).getByRole("button", { name: /^(Add mate|Pick face)/ }).first();
  const pressed = await b.getAttribute("aria-pressed");
  if (pressed != null) return pressed === "true";
  return /Pick face/.test(await b.innerText());
}

// ---------------------------------------------------------------- menus

/**
 * Waits until no menu is on the page. A menu still animating out returns focus
 * to its trigger when it unmounts, which closes a menu opened in that moment.
 */
async function menusGone(page) {
  await waitUntil(async () => (await page.locator("[role=menu]").count()) === 0, { timeout: 5000, message: "open menus to close" });
}

// ---------------------------------------------------------------- exports (C6)

/** The header Export menu (S4, D-17): a menu button in the page `<header>`, as S4's `headerExportButton` finds it. */
function headerExportButton(page) {
  return page.locator("header").getByRole("button", { name: /^Export\b/ }).and(page.locator('[aria-haspopup="menu"]')).first();
}

/** Opens the header Export menu once no other menu is closing (a closing one hides the page from the accessibility tree). */
async function openExportMenu(page) {
  await menusGone(page);
  await headerExportButton(page).click();
}

/** A menu item for `format`: "PDF" finds "PDF (all sheets)", "SCAD" finds "OpenSCAD source (.scad)". */
const formatName = (format) => new RegExp(`(^|[^A-Za-z0-9])${format.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9]|$)`, "i");

/** Exports `format` from the active tab through the header Export menu. Saves to `<outDir>/<fileName>`; returns { path, bytes }. */
export async function exportFrom(page, format, fileName) {
  return download(page, async () => {
    await openExportMenu(page);
    await page.getByRole("menuitem", { name: formatName(format) }).first().click();
  }, fileName);
}

/** The formats the header Export menu offers for the active tab, as labels; the menu is closed again. */
export async function exportFormats(page) {
  await openExportMenu(page);
  const menu = page.getByRole("menu").last();
  await menu.waitFor();
  const formats = (await menu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim()).filter(Boolean);
  await page.keyboard.press("Escape");
  await menusGone(page);
  return { source: "header menu", formats };
}

/** Whether the Export menu offers `format` switched off (aria-disabled); the menu is closed again. */
export async function exportItemDisabled(page, format) {
  await openExportMenu(page);
  const item = page.getByRole("menuitem", { name: formatName(format) }).first();
  await item.waitFor();
  const off = (await item.getAttribute("aria-disabled")) === "true";
  await page.keyboard.press("Escape");
  await menusGone(page);
  return off;
}

/**
 * The export commands registered right now (C6), read from the app's command
 * registry through the dev server: { id, label, enabled, reason }.
 */
export async function registeredExports(page) {
  return page.evaluate(async () => {
    // tabs/exports.ts exposes the list in dev builds; the import is the fallback.
    if (window.__gcExportCommands) return window.__gcExportCommands();
    const { registry } = await import("/src/ui/commands/registry.ts");
    return registry.list((c) => c.group === "export").map((c) => ({
      id: c.id,
      label: c.label,
      enabled: c.enabled ? c.enabled() : true,
      reason: c.disabledReason ? c.disabledReason() : null,
    }));
  });
}

/** Exports the BOM ("CSV") to `<outDir>/<fileName>`. */
export async function bomExport(page, format, fileName) {
  return exportFrom(page, format, fileName);
}

// ---------------------------------------------------------------- BOM grid (M4)

/** The BOM cell of column `col` ("name", "cost", "mass"…) in body row `row` (from 1). */
export const bomCell = (page, row, col) => page.locator(`.bom-table tbody tr:nth-child(${row}) [data-col="${col}"]`).first();
/** The BOM's header cell of column `col`. */
export const bomHeader = (page, col) => page.locator(`.bom-table thead th[data-col="${col}"]`).first();

/** The focused grid cell: its column, its "row:col" and whether an edit field has focus. */
export async function bomActive(page) {
  // The grid moves focus in an effect after the key's render: read it once two frames have passed.
  return page.evaluate(async () => {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const a = document.activeElement;
    const cell = a?.closest?.("[data-cell]");
    return { col: cell?.getAttribute("data-col") ?? null, cell: cell?.getAttribute("data-cell") ?? null, editing: a?.tagName === "INPUT" && a.type !== "checkbox", tag: a?.tagName ?? null };
  });
}

/** The visible text of a BOM cell, without the words kept for screen readers. */
export async function bomCellText(page, row, col) {
  return bomCell(page, row, col).evaluate((td) => {
    const c = td.cloneNode(true);
    c.querySelectorAll(".ui-sr-only").forEach((e) => e.remove());
    return (c.textContent ?? "").trim();
  });
}

/** Chooses `label` in the BOM toolbar's Columns menu (a column's checkbox or "Show all columns"). */
export async function bomColumnsMenu(page, label) {
  await page.getByRole("toolbar", { name: "Bill of materials tools" }).getByRole("button", { name: /^Columns/ }).first().click();
  const menu = page.getByRole("menu").last();
  await menu.getByRole("menuitemcheckbox", { name: label, exact: true }).or(menu.getByRole("menuitem", { name: label, exact: true })).first().click();
  await page.waitForTimeout(200);
  if (await page.getByRole("menu").count()) await page.keyboard.press("Escape");
}

/** Exports the assembly ("STL", "3MF") to `<outDir>/<fileName>`. */
export async function assemblyExport(page, format, fileName) {
  return exportFrom(page, format, fileName);
}

// ---------------------------------------------------------------- mates (UX-F)

const asmCanvas = (page) => page.locator(".dt-asm-canvas").first();
const toolbarButton = (page, name) => page.getByRole("toolbar", { name: "Assembly tools" }).getByRole("button", { name, exact: true }).first();

/** The assembly canvas on screen. */
export async function assemblyCanvasBox(page) {
  return asmCanvas(page).boundingBox();
}

/**
 * What the assembly view shows, as the tab reports it on its canvas: the mate
 * step ("first", "second", "preview", "error"), the pre-highlighted ref, each
 * highlight as { style, ref } and the connector triads as { key, style }.
 */
export async function assemblyView(page) {
  const a = await asmCanvas(page).evaluate((el) => ({ step: el.dataset.mateStep ?? null, hover: el.dataset.hover ?? null, highlights: el.dataset.highlights ?? "", triads: el.dataset.triads ?? "" }));
  const pairs = (s) => s.split(" ").filter(Boolean).map((p) => {
    const i = p.indexOf(":");
    return [p.slice(0, i), p.slice(i + 1)];
  });
  return { step: a.step, hover: a.hover, highlights: pairs(a.highlights).map(([style, ref]) => ({ style, ref })), triads: pairs(a.triads).map(([key, style]) => ({ key, style })) };
}

/** Instance ids by row name ("Part 1 (2)" → id). */
export async function instanceIds(page) {
  return Object.fromEntries(await page.locator(".dt-instances .list-row").evaluateAll((rows) => rows.map((r) => [r.querySelector(".dt-row-main")?.textContent?.trim() ?? "", r.dataset.instance ?? ""])));
}

/** The pose an instance is drawn in (row-major 4x4), read from its row. */
export async function instancePose(page, name) {
  const row = page.locator(".dt-instances .list-row").filter({ has: page.locator(".dt-row-main", { hasText: new RegExp(`^\\s*${escapeRe(name)}\\s*$`) }) }).first();
  return (await row.getAttribute("data-pose")).split(",").map(Number);
}

/** The degrees-of-freedom badge of an instance row ("Fixed", "1 DOF", "Fully defined", or ""). */
export async function instanceBadge(page, name) {
  const row = page.locator(".dt-instances .list-row").filter({ has: page.locator(".dt-row-main", { hasText: new RegExp(`^\\s*${escapeRe(name)}\\s*$`) }) }).first();
  const b = row.locator(".dt-dof");
  return (await b.count()) ? (await b.innerText()).trim() : "";
}

/**
 * Hovers a grid of points over the assembly canvas and returns, per instance
 * id, what each point hovers: { [instance]: [{ x, y, ref }] }. Only faces
 * while a mate field waits for a pick (`kind: "face"`), or any part of the
 * instance (`kind: "body"`) outside the mate dialog.
 */
export async function assemblyHits(page, { kind = "face", from = [0.15, 0.2], to = [0.95, 0.9], step = 0.05 } = {}) {
  const box = await assemblyCanvasBox(page);
  const out = {};
  for (let fy = from[1]; fy <= to[1] + 1e-9; fy += step) {
    for (let fx = from[0]; fx <= to[0] + 1e-9; fx += step) {
      const x = box.x + box.width * fx, y = box.y + box.height * fy;
      await page.mouse.move(x, y);
      await page.waitForTimeout(30);
      const ref = await asmCanvas(page).getAttribute("data-hover");
      if (!ref) continue;
      const body = ref.startsWith("body:") ? ref.slice(5) : ref.split("/")[0];
      if (kind === "face" && !/\/face:/.test(ref)) continue;
      (out[body] ??= []).push({ x, y, ref });
    }
  }
  return out;
}

/** Of the hits on one instance, the face hovered most often (the largest one in view) and the hit nearest its middle. */
export function biggestFace(hits) {
  const byRef = new Map();
  for (const h of hits) byRef.set(h.ref, [...(byRef.get(h.ref) ?? []), h]);
  const [ref, pts] = [...byRef.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length, cy = pts.reduce((s, p) => s + p.y, 0) / pts.length;
  const at = pts.slice().sort((a, b) => Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy))[0];
  return { ref, x: at.x, y: at.y };
}

/** Opens the mate dialog from the toolbar's Add mate; returns the dialog. */
export async function startMate(page) {
  await menusGone(page);
  await toolbarButton(page, "Add mate").click();
  const dialog = mateDialog(page);
  await dialog.waitFor();
  // A dialog that opens over the parts frames them in the room it leaves (a 300 ms camera move): let it land before picking.
  await page.waitForTimeout(500);
  return dialog;
}

export function mateDialog(page) {
  return page.locator(".dt-mate-dialog").first();
}

/** Chooses a mate type in the dialog ("Revolute"). */
export async function mateType(page, label) {
  await mateDialog(page).getByRole("radio", { name: label, exact: true }).click();
}

/** The dialog's chips, in field order (["Face of Part 1", "Face of Part 1 (2)"]). */
export async function mateChips(page) {
  return Promise.all([0, 1].map(async (k) => {
    const chip = mateDialog(page).locator(".dt-mate-ref").nth(k).locator(".chip");
    return (await chip.count()) ? (await chip.first().innerText()).replace(/\s+/g, " ").trim() : "";
  }));
}

/** The dialog's result line: what the preview leaves free, or why the mate cannot be made. */
export async function mateResult(page) {
  return (await mateDialog(page).locator(".dt-mate-result").first().innerText()).replace(/\s+/g, " ").trim();
}

/** Done in the mate dialog. */
export async function mateDone(page) {
  await mateDialog(page).getByRole("button", { name: "Done", exact: true }).click();
}

/** Rows of the Mates list: { name, parts, state }. */
export async function mateRows(page) {
  await dockTab(page, "Mates");
  return page.locator(".dt-mates .list-row.mate").evaluateAll((rows) => rows.map((r) => ({
    name: r.querySelector(".dt-mate-name")?.textContent?.trim() ?? "",
    parts: r.querySelector(".dt-mate-parts")?.textContent?.trim() ?? "",
    state: r.querySelector(".dt-mate-state")?.textContent?.trim() ?? "",
    glyph: !!r.querySelector(".dt-row-glyph"),
    selected: r.classList.contains("is-selected"),
  })));
}

export function mateRow(page, name) {
  return page.locator(".dt-mates .list-row.mate").filter({ has: page.locator(".dt-mate-name", { hasText: name }) }).first();
}

/** Selects instance rows and presses a toolbar button ("Fix", "Unfix"). */
export async function assemblyToolbar(page, name) {
  await menusGone(page);
  await toolbarButton(page, name).click();
}

/**
 * The mean colour (sRGB 0-255) of the screen around a point, read from a
 * screenshot: what the user sees there, highlights and all.
 */
export async function pixelAt(page, at, radius = 3) {
  const png = await page.screenshot({ clip: { x: Math.round(at.x) - radius, y: Math.round(at.y) - radius, width: 2 * radius + 1, height: 2 * radius + 1 } });
  const { width, height, data, channels } = decodePng(png);
  const sum = [0, 0, 0];
  for (let i = 0; i < width * height; i++) for (let c = 0; c < 3; c++) sum[c] += data[i * channels + c];
  return sum.map((v) => Math.round(v / (width * height)));
}

/** Distance between two colours (largest channel difference). */
export const colourDistance = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));

/** A colour token of the page's theme as [r, g, b] (hex or rgb()). */
export async function tokenColour(page, name) {
  return page.evaluate((n) => {
    const el = document.createElement("span");
    el.style.color = `var(${n})`;
    document.body.append(el);
    const c = getComputedStyle(el).color;
    el.remove();
    return c.match(/[\d.]+/g).slice(0, 3).map(Number);
  }, name);
}

/** Minimal PNG decoder (8-bit RGB or RGBA, not interlaced): what Chrome's screenshots are. */
export function decodePng(buf) {
  let pos = 8;
  let width = 0, height = 0, type = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const name = buf.toString("ascii", pos + 4, pos + 8);
    const body = buf.subarray(pos + 8, pos + 8 + len);
    if (name === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      if (body[8] !== 8 || body[12] !== 0) throw new Error("decodePng: only 8-bit, non-interlaced images");
      type = body[9];
    } else if (name === "IDAT") idat.push(body);
    else if (name === "IEND") break;
    pos += 12 + len;
  }
  const channels = type === 6 ? 4 : type === 2 ? 3 : 0;
  if (!channels) throw new Error(`decodePng: colour type ${type}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const data = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    const row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? data[y * stride + x - channels] : 0;
      const b = y ? data[(y - 1) * stride + x] : 0;
      const c = x >= channels && y ? data[(y - 1) * stride + x - channels] : 0;
      const p = a + b - c;
      const pr = Math.abs(p - a) <= Math.abs(p - b) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - b) <= Math.abs(p - c) ? b : c;
      const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? pr : 0;
      data[y * stride + x] = (row[x] + pred) & 255;
    }
  }
  return { width, height, channels, data };
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------- context menus (UX-B)

/**
 * Opens the context menu of `target` (a locator, or { x, y } on the screen)
 * with a right-click; returns { items, inside } where `items` are the menu's
 * item labels and `inside` says the menu lies inside the window. The menu
 * stays open.
 */
export async function contextMenu(page, target) {
  await menusGone(page);
  if (typeof target?.click === "function") await target.click({ button: "right" });
  else await page.mouse.click(target.x, target.y, { button: "right" });
  const menu = page.getByRole("menu").last();
  await menu.waitFor();
  const box = await menu.boundingBox();
  const vp = page.viewportSize();
  const items = (await menu.locator('[role^="menuitem"]').allInnerTexts()).map((t) => t.split("\n")[0].trim()).filter(Boolean);
  return { items, inside: !!box && box.x >= 0 && box.y >= 0 && box.x + box.width <= vp.width && box.y + box.height <= vp.height, box };
}

/** Closes the open menu with Esc and returns what has focus afterwards (its aria-label or text). */
export async function closeMenu(page) {
  await page.keyboard.press("Escape");
  await menusGone(page);
  return page.evaluate(() => {
    const a = document.activeElement;
    return a ? a.getAttribute("aria-label") ?? a.textContent?.trim().slice(0, 40) ?? a.tagName : null;
  });
}

// ---------------------------------------------------------------- Assembly (Round 3)

/** Each instance's world bounding box at its committed pose, by row name: [minX, minY, minZ, maxX, maxY, maxZ]. */
export async function instanceBoxes(page) {
  return Object.fromEntries(await page.locator(".dt-instances .list-row").evaluateAll((rows) =>
    rows.filter((r) => r.dataset.box).map((r) => [r.querySelector(".dt-row-main")?.textContent?.trim() ?? "", r.dataset.box.split(",").map(Number)])));
}

/** Whether two boxes from instanceBoxes share no volume (touching faces count as apart). */
export function boxesDisjoint(a, b, eps = 1e-3) {
  return [0, 1, 2].some((k) => a[k + 3] <= b[k] + eps || b[k + 3] <= a[k] + eps);
}

/** Rows of the Explode panel: { name, summary, editing }. */
export async function explodeSteps(page) {
  await dockTab(page, "Explode");
  return page.locator(".dt-explode-steps > li").evaluateAll((rows) => rows.map((r) => ({
    name: r.querySelector(".dt-mate-name")?.textContent?.trim() ?? "",
    summary: r.querySelector(".dt-mate-parts")?.textContent?.trim() ?? "",
    editing: r.classList.contains("is-editing"),
  })));
}

/** The Explode panel's step row reading `name` ("Step 1"). */
export function explodeStepRow(page, name) {
  return page.locator(".dt-explode-steps > li").filter({ has: page.locator(".dt-mate-name", { hasText: name }) }).first();
}

/** The Relation rows in the Mates list. */
export async function relationRows(page) {
  await dockTab(page, "Mates");
  return page.locator(".dt-mates .list-row.dt-relation").count();
}

/**
 * Opens Insert and waits for its part pictures; returns how many parts show
 * a picture and how many still show the glyph. The dialog stays open.
 */
export async function insertThumbnails(page, { timeout = 15000 } = {}) {
  await assembly(page).getByRole("button", { name: "Insert", exact: true }).first().click();
  const dialog = page.locator(".dt-insert").first();
  await dialog.locator(".dt-insert-part").first().waitFor({ timeout: 20000 });
  await waitUntil(async () => (await dialog.locator('.dt-insert-thumb[data-thumb="picture"] img').count()) > 0, { timeout, message: "a part picture in Insert" }).catch(() => {});
  return {
    pictures: await dialog.locator('.dt-insert-thumb[data-thumb="picture"] img').count(),
    glyphs: await dialog.locator('.dt-insert-thumb[data-thumb="glyph"]').count(),
    natural: await dialog.locator(".dt-insert-thumb img").first().evaluate((img) => [img.naturalWidth, img.naturalHeight]).catch(() => [0, 0]),
  };
}

/** Rectangles of the mate dialog and the view cube, to check the dialog never covers the cube (Viewport insets). */
export async function mateDialogAndCube(page) {
  const dialog = await mateDialog(page).boundingBox();
  const cube = await asmCanvas(page).locator(".vp-cube-slot").first().boundingBox().catch(() => null);
  return { dialog, cube };
}

// ---------------------------------------------------------------- BOM hardware (R5-D F30)

/** Chooses `label` ("All parts", "Hardware only"…) in the BOM toolbar's Show control. */
export async function bomShow(page, label) {
  await page.locator(".bom-page").getByRole("combobox", { name: "Show" }).click();
  await page.getByRole("option", { name: label, exact: true }).click();
  await page.waitForTimeout(250);
}

/** Opens body row `row`'s context menu from the keyboard (Shift+F10 on its Name cell) and chooses `label`; returns the menu's items. */
export async function bomRowMenu(page, row, label) {
  await menusGone(page);
  await bomCell(page, row, "name").click();
  await page.keyboard.press("Shift+F10");
  const menu = page.getByRole("menu").last();
  await menu.waitFor();
  const items = (await menu.locator('[role^="menuitem"]').allInnerTexts()).map((t) => t.split("\n")[0].trim()).filter(Boolean);
  await menu.getByRole("menuitem", { name: label, exact: true }).click();
  await menusGone(page);
  return items;
}

/** What body row `row` says about hardware: its Name and Type cells, the bolt glyph and the Purchased box. */
export async function bomHardwareRow(page, row) {
  return {
    name: await bomCellText(page, row, "name"),
    type: await bomCellText(page, row, "type"),
    glyph: await bomCell(page, row, "name").locator(".dt-bom-hw-glyph").count(),
    title: await bomCell(page, row, "name").locator(".dt-bom-named").getAttribute("title").catch(() => null),
    purchased: await bomCell(page, row, "purchased").locator('[role="checkbox"], input[type="checkbox"]').first().evaluate((e) => e.getAttribute("aria-checked") ?? String(e.checked)).catch(() => null),
    qty: await bomCellText(page, row, "qty"),
  };
}

/**
 * Shows one of the assembly dock's lower tabs (R5-D, F21: Mates, Joints and
 * Explode share the space below the Instances list). No-op where there are no tabs.
 */
export async function dockTab(page, name) {
  const tab = page.locator(".dt-asm-tabs").getByRole("tab", { name: new RegExp(`^${name}`) });
  if (!(await tab.count())) return;
  if ((await tab.getAttribute("aria-selected")) !== "true") {
    await tab.click();
    await page.waitForTimeout(100);
  }
}

// ---------------------------------------------------------------- drawing layout (R6)

/**
 * Overlaps on the rendered sheet: annotation text boxes that overlap text of
 * another group (another annotation, a view label), and annotation text boxes
 * crossed by a view's visible lines. View groups are the ones that draw
 * visible (thick) lines; the frame is left out.
 */
export async function drawingOverlaps(page) {
  return drawing(page).locator(".sheet-svg svg").first().evaluate((svg) => {
    const groups = [...svg.querySelectorAll("g[data-id]")].filter((g) => g.getAttribute("data-id") !== "frame");
    const isView = (g) => !!g.querySelector(".visible");
    const shrink = (r, d = 0.5) => ({ x0: r.x + d, y0: r.y + d, x1: r.x + r.width - d, y1: r.y + r.height - d });
    const texts = groups.flatMap((g, gi) => [...g.querySelectorAll("text")].filter((t) => (t.textContent ?? "").trim()).map((t) => ({ gi, view: isView(g), id: g.getAttribute("data-id"), text: t.textContent.trim(), r: shrink(t.getBBox()) })));
    const hit = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
    const segs = [];
    for (const g of groups.filter(isView)) {
      for (const el of g.querySelectorAll(".visible")) {
        if (el.tagName === "line") segs.push([[+el.getAttribute("x1"), +el.getAttribute("y1")], [+el.getAttribute("x2"), +el.getAttribute("y2")]]);
        else if (el.tagName === "polyline" || el.tagName === "polygon") {
          const pts = el.getAttribute("points").trim().split(/\s+/).map((p) => p.split(",").map(Number));
          for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1], pts[i]]);
        }
      }
    }
    // Liang–Barsky: does segment a–b pass through box r?
    const crosses = ([a, b], r) => {
      const d = [b[0] - a[0], b[1] - a[1]];
      let t0 = 0, t1 = 1;
      for (const [p, q] of [[-d[0], a[0] - r.x0], [d[0], r.x1 - a[0]], [-d[1], a[1] - r.y0], [d[1], r.y1 - a[1]]]) {
        if (Math.abs(p) < 1e-12) { if (q < 0) return false; continue; }
        const t = q / p;
        if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
        if (t0 > t1) return false;
      }
      return true;
    };
    const found = [];
    texts.forEach((a, i) => {
      if (a.view) return;
      for (const b of texts.slice(i + 1)) if (b.gi !== a.gi && hit(a.r, b.r)) found.push(`${a.text} / ${b.text}`);
      if (segs.some((s) => crosses(s, a.r))) found.push(`${a.text} / a view's lines`);
    });
    return found;
  });
}

/** Screen point of a sheet point (mm, y up) on the paper. */
export async function sheetToScreen(page, mm) {
  const box = await sheetBox(page);
  const [w, h] = await drawing(page).locator(".sheet-svg svg").first().evaluate((svg) => [svg.viewBox.baseVal.width, svg.viewBox.baseVal.height]);
  return { x: box.x + (mm[0] / w) * box.width, y: box.y + (1 - mm[1] / h) * box.height };
}
