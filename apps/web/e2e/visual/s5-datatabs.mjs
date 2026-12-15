// Visual set for S5 Data tabs (plan §4.9 screenshots), both themes.
//   server mode: 07 Drawing toolbar with each menu open (standard views,
//   export, zoom), 10 the Drawing at 1024x768, 05 the Assembly with Insert
//   open, 06 the BOM tab;
//   local mode: 01 the OpenSCAD tab (today's layout, the starting point for M4).
// Run it against both dev servers. It also runs against main's UI, for
// before-and-after sets: states that do not exist there are skipped.
//
//   node e2e/visual/s5-datatabs.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768] [--only drawing,assembly,bom]
import { capture, finishVisual, forEachTheme, launchVisual, setSize, SIZES, visualArgs } from "./common.mjs";
import { step, waitUntil } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as vp from "../lib/viewport.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as sk from "../lib/sketch.mjs";
import * as dt from "../lib/datatabs.mjs";

const { url, themes, sizes } = visualArgs();
const { browser, page } = await launchVisual({ size: sizes[0] });
const skipped = [];
// --only drawing,assembly,bom shoots just those server-mode areas (the part is always made).
const onlyArg = process.argv.slice(2).find((a, i, all) => a.startsWith("--only=") || all[i - 1] === "--only");
const ONLY = onlyArg ? onlyArg.replace(/^--only=/, "").split(",").map((x) => x.trim()) : null;
const want = (area) => !ONLY || ONLY.includes(area);
const settle = (ms = 400) => page.waitForTimeout(ms);
const closeMenus = async () => {
  for (let i = 0; i < 3 && (await page.locator("[role=menu], [role=dialog][data-state=open]").count()); i++) await page.keyboard.press("Escape");
  await settle(250);
};
// Away from every button, so no tooltip is in the picture.
const parkMouse = () => page.mouse.move(2, page.viewportSize().height - 2);

const { mode } = await shell.start(page, url);

/** Each requested size, then back to the first. */
async function atSizes(fn) {
  for (const size of sizes) {
    await setSize(page, size);
    await fn(size);
  }
  await setSize(page, sizes[0]);
}

if (mode === "local") {
  step("OpenSCAD sample");
  await shell.newFromSample(page);
  await shell.openElementTab(page, /enclosure\.scad/);
  await dt.scadUpToDate(page);
  // M4: Split mode, a changed Customizer value and console messages to show (before it, today's layout).
  const splitMode = (await page.locator(".dt-scad-panes-bar").count()) > 0;
  if (splitMode) {
    await dt.scadCodeAppend(page, '\necho("enclosure", width, depth, height);\necho(str("wall ", wall, " mm"));');
    await dt.scadUpToDate(page);
    await dt.scadPane(page, "Split");
    await dt.customizer(page, "depth", 50);
    // The tab's Fit view (F): it frames the model and keeps it framed as the panes change size.
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await page.keyboard.press("f");
  } else skipped.push("01 split mode and console drawer (none before M4)");
  await forEachTheme(page, themes, async () => {
    await shell.openElementTab(page, /enclosure\.scad/);
    await dt.scadUpToDate(page);
    await parkMouse();
    await atSizes(async () => {
      if (!splitMode) {
        await settle(600);
        await capture(page, 1, "scad");
        return;
      }
      // The toolbar's Split also opens a folded or floating code pane (tablet width).
      await dt.scadToolbar(page, "Split");
      await dt.scadConsoleOpen(page, false);
      await parkMouse();
      await settle(700);
      await capture(page, 1, "scad-split-console-collapsed");
      await dt.scadConsoleOpen(page, true);
      await parkMouse();
      await settle(500);
      await capture(page, 1, "scad-split-console-expanded");
      await dt.scadConsoleOpen(page, false);
    });
  });
} else {
  step("a part");
  await shell.newDocument(page);
  await shell.waitLive(page);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.rect(page, [-150, -100], [150, 100]);
  await sk.finish(page);
  await ps.startFeature(page, "Extrude");
  await vp.clickAt(page, 0, 0);
  await ps.dialogDone(page);
  await ps.bodies(page, { atLeast: 1 });

  if (want("drawing")) {
    step("a drawing with dimensions, an empty Component, and a second drawing left on its new-drawing card");
    await shell.addTab(page, "Component");
    await shell.addTab(page, "Drawing");
    await dt.createDrawing(page);
    await dt.selectDrawingView(page, "Front view");
    await dt.autoDimension(page);
    await shell.addTab(page, "Drawing");
    await page.locator(".dt-new-card").waitFor({ timeout: 20000 });
  }

  if (want("assembly") || want("bom")) {
    step("an assembly");
    await shell.addTab(page, "Assembly");
    await dt.assemblyInsert(page, "Part 1");
    await dt.assemblyInsert(page, "Part 1");
  }
  if (want("bom")) {
    step("a BOM with a material, a part number, a description and a cost");
    await shell.addTab(page, "Bill of materials");
    await page.locator(".bom-table tbody tr").first().waitFor({ timeout: 20000 });
    await page.getByRole("combobox", { name: /^Material of / }).first().click();
    await page.getByRole("option", { name: "Aluminium 6061", exact: true }).click();
    for (const [col, text] of [["part_number", "BP-100"], ["description", "Base plate, 6 mm"], ["vendor", "In-house"], ["cost", "12.5"]]) {
      await dt.bomCell(page, 1, col).click();
      await page.keyboard.type(text);
      await page.keyboard.press("Enter");
    }
    await page.locator(".bom-table .dt-bom-computed").first().waitFor({ timeout: 20000 }).catch(() => {});
    step("an empty BOM: a second assembly with no parts");
    await shell.addTab(page, "Assembly");
    await settle(800);
    await shell.addTab(page, "Bill of materials");
    await page.locator(".bom-page").getByRole("combobox", { name: "Assembly" }).click();
    await page.getByRole("option", { name: "Assembly 2", exact: true }).click();
    await page.locator(".bom-page .ui-empty").first().waitFor({ timeout: 10000 });
  }

  const drawingReady = async () => {
    await shell.openElementTab(page, "Drawing 1");
    // At 1024 px the views list is behind the left dock's rail; the sheet is always there.
    await page.locator(".drawing-tab .sheet-svg svg").first().waitFor({ timeout: 30000 });
    await waitUntil(async () => (await dt.drawingLineCount(page)) > 50, { timeout: 30000, message: "the sheet's lines" });
    await waitUntil(async () => !/Computing/.test(await dt.drawingStatus(page).catch(() => "Computing")), { timeout: 30000, message: "hidden-line views" });
    await closeMenus();
    await parkMouse();
    await settle(600);
  };

  await forEachTheme(page, themes, async () => {
    await shell.waitLive(page);

    if (want("drawing")) {
      step("07 drawing toolbar menus");
      await drawingReady();
      // The redesigned toolbar has a zoom menu; before it, Export opened on hover inside the tab.
      const redesigned = (await page.locator(".drawing-tab button.dt-zoom-level").count()) > 0;
      await atSizes(async () => {
        await drawingReady();
        if (redesigned) {
          await page.locator(".drawing-tab").getByRole("button", { name: "Standard views", exact: true }).click();
          await page.getByRole("menuitem", { name: "All parts" }).first().waitFor();
          await page.getByRole("menuitem", { name: "Part 1" }).first().waitFor({ timeout: 20000 }).catch(() => {});
          await settle();
          await capture(page, 7, "drawing-standard-views-menu");
          await closeMenus();
          // The drawing's formats are in the header Export menu (C6, D-17).
          await page.locator("header").getByRole("button", { name: "Export", exact: true }).and(page.locator("[aria-haspopup]")).first().click();
          await page.getByRole("menu").waitFor();
          await settle();
          await capture(page, 7, "drawing-export-menu");
          await closeMenus();
          await page.locator(".drawing-tab button.dt-zoom-level").click();
          await page.getByRole("menu").waitFor();
          await settle();
          await capture(page, 7, "drawing-zoom-menu");
          await closeMenus();
        } else {
          // Before the redesign: Standard views opens a panel the toolbar clips, Export opens on hover.
          await page.locator(".drawing-tab").getByRole("button", { name: "Standard views", exact: true }).click();
          await settle();
          await capture(page, 7, "drawing-standard-views-menu");
          await page.locator(".drawing-tab").getByRole("button", { name: "Standard views", exact: true }).click();
          await page.locator(".drawing-tab .menu", { hasText: "Export" }).locator("button").first().hover();
          await settle();
          await capture(page, 7, "drawing-export-menu");
          skipped.push("drawing zoom menu (none before the redesign)");
        }
        await parkMouse();
      });

      step("08 drawing tools: hover, dimension preview, cutting line, note typed in place, the armed tool's menu");
      await atSizes(async () => {
        await drawingReady();
        await page.keyboard.press("Escape");
        const fv = await dt.drawingViewBox(page, "Front view");
        await page.keyboard.press("Escape");
        await dt.drawingTool(page, "Dimension");
        await page.mouse.move(fv.x + fv.width / 2, fv.y + fv.height - fv.mm);
        await settle(300);
        await capture(page, 8, "drawing-hover");
        await page.mouse.click(fv.x + fv.mm, fv.y + fv.height - fv.mm);
        await page.mouse.click(fv.x + fv.width - fv.mm, fv.y + fv.mm);
        await page.mouse.move(fv.x + fv.width + 14 * fv.mm, fv.y + fv.height / 2, { steps: 4 });
        await settle(300);
        await capture(page, 8, "drawing-dimension-preview");
        await page.mouse.click(fv.x + fv.width / 2, fv.y + fv.height / 2, { button: "right" });
        await page.getByRole("menu").waitFor();
        await settle();
        await capture(page, 8, "drawing-tool-menu");
        await closeMenus();
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await dt.drawingTool(page, "Section");
        await page.mouse.click(fv.x - 8 * fv.mm, fv.y + fv.height / 2);
        await page.mouse.move(fv.x + fv.width + 8 * fv.mm, fv.y + fv.height / 2 - 2, { steps: 4 });
        await settle(300);
        await capture(page, 8, "drawing-section-line");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await dt.drawingTool(page, "Note");
        const paper = await dt.sheetBox(page);
        await page.mouse.click(paper.x + paper.width * 0.12, paper.y + paper.height * 0.72);
        await page.locator(".dt-note-editor").waitFor();
        await page.keyboard.type("MATERIAL: {{material}}");
        await parkMouse();
        await settle(300);
        await capture(page, 8, "drawing-note-edit");
        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await parkMouse();
      });

      step("09 new drawing: an empty Component is off and says why");
      await atSizes(async () => {
        await shell.openElementTab(page, "Drawing 2");
        await page.locator(".dt-new-card").waitFor({ timeout: 20000 });
        await waitUntil(async () => !/Finding parts/.test(await page.locator(".dt-new-card").innerText()), { timeout: 30000, message: "the Components' parts" });
        await parkMouse();
        await settle(400);
        await capture(page, 9, "new-drawing");
      });

      step("10 drawing at 1024");
      await setSize(page, SIZES.compact);
      await drawingReady();
      await capture(page, 10, "drawing");
      await setSize(page, sizes[0]);
    }

    if (want("assembly")) {
      await shell.openElementTab(page, "Assembly 1");
      await settle(1500);
      const redesigned = (await page.locator(".dt-asm-canvas").count()) > 0;
      // Read while the list is on screen: below 1280 px it is behind the dock's rail.
      const ids = redesigned ? await dt.instanceIds(page) : {};
      // Clicks a face of each part, the way a user does: hover a moment, then click.
      // `beforeSecond` runs with the first face picked and the second hovered: its connector, the hint and the landing ghost.
      const pickBoth = async (beforeSecond) => {
        const hits = await dt.assemblyHits(page, { kind: "face" });
        const faces = [dt.biggestFace(hits[ids["Part 1"]] ?? []), dt.biggestFace(hits[ids["Part 1 (2)"]] ?? [])];
        for (const [k, f] of faces.entries()) {
          await page.mouse.move(f.x, f.y);
          await settle(k ? 700 : 350);
          if (k && beforeSecond) await beforeSecond();
          await page.mouse.click(f.x, f.y);
          await settle(350);
        }
        await waitUntil(async () => (await dt.assemblyView(page)).step === "preview", { timeout: 5000, message: "the mate's preview" }).catch(() => {});
        // Off the parts, so the hover hint is not in the picture; the preview glides in.
        await page.mouse.move(2, page.viewportSize().height - 2);
        await settle(900);
      };
      const cancelDialog = async () => {
        await dt.mateDialog(page).getByRole("button", { name: "Cancel", exact: true }).click();
        await dt.mateDialog(page).waitFor({ state: "detached" });
      };
      // Below 1280 px the list dock starts as a rail: open its flyout to reach the rows.
      const showDock = async () => {
        const b = page.getByRole("button", { name: "Show Instances and mates", exact: true });
        if ((await b.count()) && (await b.first().getAttribute("aria-expanded")) === "false") {
          await b.first().click();
          await settle(300);
        }
      };
      // Opens the mate's edit from the keyboard (Enter on its row), so a click never toggles its selection on the way.
      const editMate = async () => {
        await showDock();
        const row = dt.mateRow(page, "Revolute 1").locator(".dt-row-main");
        await row.waitFor({ state: "visible" });
        await row.focus();
        await page.keyboard.press("Enter");
      };

      if (redesigned) {
        step("02 mate dialog with both picks highlighted, their triads and the preview");
        await atSizes(async () => {
          await dt.startMate(page);
          await dt.mateType(page, "Revolute");
          await pickBoth(() => capture(page, 2, "assembly-mate-picks"));
          await capture(page, 2, "assembly-mate-dialog");
          await cancelDialog();
        });
        // The mate the next states edit and explode.
        await dt.startMate(page);
        await dt.mateType(page, "Revolute");
        await pickBoth();
        await dt.mateDone(page);
        await dt.mateDialog(page).waitFor({ state: "detached" });
        await settle(800);

        step("03 mates list: a mate being edited, and an edit that cannot be met");
        await atSizes(async () => {
          await editMate();
          await dt.mateDialog(page).waitFor();
          await parkMouse();
          await settle(700);
          await capture(page, 3, "assembly-mate-editing");
          await cancelDialog();
        });
        await dt.selectInstance(page, "Part 1 (2)");
        await dt.assemblyToolbar(page, "Fix");
        await atSizes(async () => {
          await editMate();
          await dt.mateDialog(page).waitFor();
          await parkMouse();
          await settle(700);
          await capture(page, 3, "assembly-mate-edit-error");
          await cancelDialog();
        });
        await dt.selectInstance(page, "Part 1 (2)");
        await dt.assemblyToolbar(page, "Unfix");

        step("04 Explode panel: a step shown, and a step edited in place");
        await dt.selectInstance(page, "Part 1 (2)");
        await dt.assemblyToolbar(page, "Add explode step");
        const add = page.getByRole("dialog", { name: "Add explode step" });
        await add.waitFor();
        await add.getByRole("radio", { name: "Z", exact: true }).click();
        await add.locator("input").last().fill("40");
        await add.getByRole("button", { name: "Add step", exact: true }).click();
        await add.waitFor({ state: "detached" });
        await atSizes(async () => {
          await showDock();
          await dt.explodeStepRow(page, "Step 1").locator(".dt-row-main").click();
          await parkMouse();
          await settle(900);
          await capture(page, 4, "assembly-explode");
          await dt.explodeStepRow(page, "Step 1").getByRole("button", { name: "Edit step 1" }).click();
          await page.getByRole("form", { name: "Edit step 1" }).waitFor();
          await parkMouse();
          await settle(400);
          await capture(page, 4, "assembly-explode-edit");
          await page.getByRole("form", { name: "Edit step 1" }).getByRole("button", { name: "Cancel", exact: true }).click();
        });

        step("reset: Ctrl+Z takes back the step, Unfix, Fix and the mate");
        await page.locator(".dt-instances").first().click({ position: { x: 4, y: 4 } }).catch(() => {});
        await page.keyboard.press("Escape");
        for (let i = 0; i < 4; i++) await page.keyboard.press("Control+z");
        await waitUntil(async () => (await dt.mateRows(page)).length === 0 && (await dt.explodeSteps(page)).length === 0, { timeout: 8000, message: "the assembly as it was" })
          .catch(() => skipped.push("assembly reset after 02 to 04"));
        await settle(800);
      } else {
        skipped.push("02 to 04 assembly mate states (none before the redesign)");
      }

      step("05 assembly with Insert open");
      await atSizes(async () => {
        // The states above zoomed in on the mate; back to the whole assembly, as a user would before inserting.
        const home = page.locator(".dt-asm-canvas").getByRole("button", { name: "Home view", exact: true });
        if (await home.count()) {
          await home.first().click();
          await settle(600);
        }
        const insert = page.getByRole("toolbar", { name: "Assembly tools" }).getByRole("button", { name: "Insert", exact: true });
        await insert.first().click();
        await page.locator(".dt-insert, .insert-panel").getByRole("button", { name: "Part 1", exact: true }).first().waitFor({ timeout: 20000 }).catch(() => {});
        // The part pictures paint just after the list shows.
        await page.locator('.dt-insert-thumb[data-thumb="picture"]').first().waitFor({ timeout: 10000 }).catch(() => {});
        await parkMouse();
        await settle(800);
        await capture(page, 5, "assembly-insert");
        await closeMenus();
        const close = page.locator(".insert-panel").getByRole("button", { name: "Close" });
        if (await close.count()) await close.first().click();
      });
    }

    if (want("bom")) {
      step("06 BOM grid with computed mass, and a cell being edited");
      await shell.openElementTab(page, "BOM 1");
      await page.locator(".bom-table tbody tr, .bom-page").first().waitFor({ timeout: 20000 });
      await parkMouse();
      await atSizes(async () => {
        await settle(600);
        await capture(page, 6, "bom");
        // An entered mass: its pencil glyph and the reset to the computed one.
        await dt.bomCell(page, 1, "mass").click();
        await page.keyboard.type("60 g");
        await page.keyboard.press("Enter");
        await parkMouse();
        await settle(400);
        await capture(page, 6, "bom-mass-entered");
        await dt.bomCell(page, 1, "mass").click();
        await page.keyboard.press("Delete");
        await dt.bomCell(page, 1, "name").click();
        await page.keyboard.press("F2");
        await parkMouse();
        await settle(300);
        await capture(page, 6, "bom-editing");
        await page.keyboard.press("Escape");
        await page.keyboard.press("ArrowUp");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("ArrowRight");
        await page.keyboard.press("Enter");
        await settle(300);
        await capture(page, 6, "bom-sorted-header-focus");
        await page.keyboard.press("Enter");
        await page.keyboard.press("Enter");
      });

      step("09 empty BOM");
      if (await page.locator(".tab").filter({ hasText: "BOM 2" }).count()) {
        await shell.openElementTab(page, "BOM 2");
        await page.locator(".bom-page .ui-empty").first().waitFor({ timeout: 10000 });
        await parkMouse();
        await atSizes(async () => {
          await settle(500);
          await capture(page, 9, "bom-empty");
        });
      } else skipped.push("09 empty BOM (no second BOM tab)");
    }

  });
}

await finishVisual(browser, { mode, skipped });
