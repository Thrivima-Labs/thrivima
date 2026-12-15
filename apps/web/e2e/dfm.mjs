// @e2e-modes: server local
// @e2e-timeout: 600
// E2E (R7-I): the Manufacturability panel through the UI (the twin of dfm-mcp.mjs, which works only through MCP).
// Server mode: the showcase (a moulded cover with 0° walls and a 0.6 mm shell, a milled plate with R1 pocket
// corners; lib/dfmShowcase.mjs) is built through MCP, then everything else happens in the app: the toolbar's
// "Check manufacturability" lists the issues streamed in (errors, warnings, passed) with the badge counting them;
// a row click zooms the camera to its faces; Accept… waives the sharp corners (greyed, not counted) and Restore
// brings them back; Fix all… previews the plans and applies them as one change, and the panel is clean; Undo
// brings the issues back; the release dialog warns with a DFM badge, then blocks once the gate is set to block.
// Local mode: the Component's panel says which checks need the server; an OpenSCAD tab's parts get the print
// checks from the mesh (a 300 mm bar is too big for the FDM build volume; a shelf overhangs).
// Screenshots in both themes at 1440 and 1024 px: the panel, the Fix all preview, the release dialog, local mode.
// Usage: node e2e/dfm.mjs [url] [outDir]
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, download, evaluateSettled, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as co from "./lib/collab.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { buildDfmShowcase } from "./lib/dfmShowcase.mjs";

const { url, out } = args();
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const { browser, page } = await launch();
const result = {};
const server = await shell.serverMode(url);
result.mode = server ? "server" : "local";

const panel = () => page.getByRole("region", { name: "Manufacturability", exact: true });
const summary = () => panel().locator(".ps-dfm-summary").innerText();
const camera = () => evaluateSettled(page, async () => (await import("/src/viewport/dev/probe.ts")).camera());
const toolButton = () => page.getByRole("toolbar", { name: "Component tools" }).getByRole("button", { name: "Check manufacturability", exact: true });

async function themed(name, { setup } = {}) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(450);
      if (setup) await setup();
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
}

/** Modal dialogs make the header inert: the theme is switched with the dialog closed, then it is opened for each shot. */
async function themedModal(name, open, close) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(400);
      await open();
      await page.waitForTimeout(300);
      await shot(page, `${name}-${theme}-${width}`);
      await close();
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(300);
}

async function openDfm() {
  if (!(await panel().isVisible().catch(() => false))) await toolButton().click();
  await panel().waitFor();
}

if (!server) {
  step("local: the Component's panel says what needs the server");
  await shell.freshLocal(page, url);
  await shell.newDocument(page);
  await page.keyboard.press("Escape");
  await toolButton().click();
  await panel().waitFor();
  await panel().getByText("Checks the browser runs on the displayed mesh").waitFor();
  await panel().getByText("Checks that need the exact model on a Thrivima server").click();
  const txt = await panel().innerText();
  assert(/Build volume \(3D print \(FDM\)\)/.test(txt) && /Overhangs/.test(txt), "local: the print checks run in the browser", txt.slice(0, 400));
  assert(/Injection moulding: Minimum draft|Injection moulding: every check/.test(txt) || /Injection moulding/.test(txt), "local: the server's checks are listed by process");
  assert(/No parts to check here/.test(txt), "local: a Component without a kernel has no parts and says where meshes are");
  await themed("dfm-local-studio");

  step("local: an OpenSCAD tab's parts get the mesh checks");
  await shell.addTab(page, "OpenSCAD");
  const editor = page.locator(".cm-content").first();
  await editor.waitFor();
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("cube([300, 20, 20]);\ntranslate([0, 40, 0]) { cube([20, 20, 30]); translate([0, 0, 20]) cube([20, 40, 10]); }\n");
  await page.waitForTimeout(2500);
  await shell.palette(page, "Check manufacturability");
  await panel().waitFor();
  await waitUntil(async () => /Too big: X 300 > 250 mm/.test(await panel().innerText()), { timeout: 30000, message: "the build-volume error" });
  const scad = await panel().innerText();
  result.local = { summary: await summary() };
  assert(/Too big: X 300 > 250 mm/.test(scad), "local: the 300 mm bar is too big for the FDM build volume", scad.slice(0, 600));
  assert(/Overhang 90° > 45°/.test(scad), "local: the shelf's underside overhangs 90° from vertical", scad.slice(0, 600));
  const row = panel().locator(".ps-dfm-row", { hasText: "Overhang" }).first();
  const c0 = await camera();
  await row.locator(".ps-dfm-row-main").click();
  await page.waitForTimeout(600);
  const c1 = await camera();
  assert(JSON.stringify(c0) !== JSON.stringify(c1), "local: a row click zooms the view to the overhang", { c0, c1 });
  await themed("dfm-local-scad");
  result.ok = true;
  writeFileSync(join(out, "dfm-ui.json"), JSON.stringify(result, null, 2));
  await finish(browser, result);
}

step("1 the showcase, built through MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const s = await buildDfmShowcase(mcp, assert);
const ref = await mcp.call("run_dfm", s.on({ tab: s.tab }));
// An assembly of both parts and its BOM, for the roll-up (step 8).
const asm = (await mcp.call("create_tab", s.on({ type: "assembly", name: "Kit" }))).tab?.id ?? (await mcp.call("list_tabs", s.on())).tabs.find((t) => t.name === "Kit").id;
await mcp.call("insert_instance", s.on({ tab: asm, part_studio: s.tab, part: s.housing }));
await mcp.call("insert_instance", s.on({ tab: asm, part_studio: s.tab, part: s.plate, placement: "beside" }));
await mcp.call("create_bom", s.on({ assembly: asm, name: "Kit BOM" }));
await mcp.close();
result.reference = ref.summary;
await shell.openDocument(page, url, s.doc);
await shell.waitLive(page);
await ps.bodies(page, { atLeast: 2 });

step("2 Check manufacturability: rows stream in, the badge counts them");
const t0 = Date.now();
await toolButton().click();
await panel().waitFor();
await waitUntil(async () => /22 errors, 8 warnings/.test(await summary()), { timeout: 60000, message: "the full report" });
result.firstRunMs = Date.now() - t0;
const sum = await summary();
assert(sum.startsWith(`${ref.summary.errors} errors, ${ref.summary.warnings} warnings`), "the panel's counts are run_dfm's", { sum, ref: ref.summary });
const text = await panel().innerText();
assert(/Draft 0° < 0\.5° ×8/.test(text) && /Wall 0\.6 mm < 1\.143 mm/.test(text) && /Inside corner R1 < R3 ×4/.test(text) && /Sharp corner R0 < 0\.5 mm ×8/.test(text), "rows: draft, wall, inside corners, sharp corners", text.slice(0, 900));
assert(/Protolabs/.test(text), "each row says its guideline and source");
const badge = await page.locator(".ps-dfm-split .ps-dfm-badge").innerText();
assert(badge.trim() === "22", "the toolbar badge counts the errors (icon + number)", badge);
const desc = await toolButton().getAttribute("aria-describedby").then((id) => (id ? page.locator(`#${id}`).innerText().catch(() => "") : ""));
result.toolDescription = desc;
const partBadges = await page.locator(".ps-part .ps-dfm-badge").allInnerTexts();
assert(partBadges.length === 2, "each part in the Parts list has a badge", partBadges);

step("3 a row click zooms to its faces");
const c0 = await camera();
await panel().locator(".ps-dfm-row", { hasText: /Inside corner R1/ }).locator(".ps-dfm-row-main").click();
await page.waitForTimeout(700);
const c1 = await camera();
assert(JSON.stringify(c0) !== JSON.stringify(c1), "the camera moved to the inside corners", { c0, c1 });
const inst = panel().locator(".ps-dfm-row", { hasText: /Inside corner R1/ }).locator(".ps-dfm-instance");
assert((await inst.count()) === 4, "expanded: the four corners are listed", await inst.count());
await inst.nth(1).click();
await page.waitForTimeout(700);
assert(JSON.stringify(await camera()) !== JSON.stringify(c1), "an instance click zooms to that corner");
// Keyboard: arrows move between rows.
await panel().locator(".ps-dfm-row-main").first().focus();
await page.keyboard.press("ArrowDown");
assert(await page.evaluate(() => document.activeElement?.matches("[data-dfm-nav]")), "↓ moves to the next row");
await themed("dfm-panel");

step("3b export: CSV, and a PDF with a picture per issue saved to the attachments");
const exportItem = async (name) => {
  await panel().getByRole("button", { name: "Export report" }).click();
  await page.getByRole("menuitem", { name }).click();
};
const csv = await download(page, () => exportItem(/^CSV/), "dfm-report.csv");
const csvText = readFileSync(csv.path, "utf8");
assert(csvText.split("\n").filter(Boolean).length === 1 + ref.summary.errors + ref.summary.warnings, "the CSV has a line per issue", csvText.split("\n").length);
const pdf = await download(page, () => exportItem(/^PDF/), "dfm-report.pdf", { timeout: 120000 });
const pdfText = readFileSync(pdf.path, "latin1");
const pics = (pdfText.match(/\/Filter \/DCTDecode/g) ?? []).length;
assert(pdfText.startsWith("%PDF-1.4") && pics >= 4, "the PDF has a picture per issue row", { bytes: pdf.bytes, pics });
await waitUntil(async () => (await api(page, "GET", `/documents/${s.doc}/blobs`)).some((b) => /manufacturability\.pdf$/.test(b.name)), { timeout: 20000, message: "the PDF in the attachments" });
assert(true, "the PDF is saved to the document's attachments");
result.export = { csvLines: csvText.split("\n").filter(Boolean).length, pdfBytes: pdf.bytes, pictures: pics };

step("4 Accept… waives the sharp corners; Restore brings them back");
const sharp = panel().locator(".ps-dfm-row", { hasText: /Sharp corner R0/ }).first();
await sharp.locator(".ps-dfm-row-main").click();
await sharp.getByRole("button", { name: "Accept…" }).click();
await page.getByRole("dialog", { name: /^Accept / }).getByRole("textbox").fill("Polished corner, approved by tooling");
await page.getByRole("dialog", { name: /^Accept / }).getByRole("button", { name: /^Accept 8 issues/ }).click();
await waitUntil(async () => /22 errors · 8 waived/.test(await summary()), { timeout: 30000, message: "the waiver" });
assert(true, "waived: 8 warnings stop counting");
const waived = panel().locator(".ps-dfm-row.is-waived").first();
await waived.locator(".ps-dfm-row-main").click();
assert(/Polished corner, approved by tooling/.test(await waived.innerText()), "the waived row is greyed with its reason");
await waived.getByRole("button", { name: "Restore" }).click();
await waitUntil(async () => /22 errors, 8 warnings/.test(await summary()), { timeout: 30000, message: "the restore" });
assert(true, "Restore brings the warnings back");

step("5 Fix all… previews the plans and applies them as one change");
const fix = page.getByRole("dialog", { name: "Fix manufacturability issues" });
const openFix = async () => {
  await panel().getByRole("button", { name: "Fix all…" }).click();
  await fix.waitFor();
};
await themedModal("dfm-fixall", openFix, async () => {
  await fix.getByRole("button", { name: "Cancel" }).click();
  await fix.waitFor({ state: "hidden" });
});
await openFix();
const plans = await fix.locator(".ps-dfm-plans > li").count();
result.plans = await fix.locator(".ps-dfm-plans > li").allInnerTexts();
assert(plans >= 3, "a plan per fix with a checkbox", result.plans);
await fix.getByRole("button", { name: /^Apply \d+ fixes$/ }).click();
const done = page.getByRole("dialog", { name: "Fixes applied" });
await done.waitFor({ timeout: 120000 });
result.fixOutcome = await done.innerText();
await done.getByRole("button", { name: "Done" }).click();
await waitUntil(async () => /^No issues/.test(await summary()), { timeout: 60000, message: "a clean report" });
assert(true, "after the fixes the report is clean");

step("6 Undo brings the issues back");
await page.locator(".studio-view canvas").first().click({ position: { x: 30, y: 30 } });
await page.keyboard.press("Control+z");
await waitUntil(async () => /22 errors, 8 warnings/.test(await summary()), { timeout: 60000, message: "the issues after undo" });
assert(true, "one Undo restores every issue (one undo step)");

step("7 the release gate warns, then blocks once opted in");
await co.openPanel(page, "Releases");
const confirmDialog = () => page.getByRole("dialog", { name: "Confirm the release" });
async function reviewRelease(expect) {
  await page.getByRole("button", { name: "New release", exact: true }).first().click();
  const dialog = page.getByRole("dialog", { name: "New release" });
  await dialog.waitFor();
  await dialog.locator(".release-pick", { hasText: "DFM showcase" }).first().locator("input[type=checkbox]").check();
  await dialog.getByRole("button", { name: "Review release" }).click();
  await confirmDialog().waitFor();
  await confirmDialog().locator(".co-release-dfm").waitFor({ timeout: 60000 });
  await waitUntil(async () => expect.test(await confirmDialog().locator(".co-release-dfm").innerText()), { timeout: 60000, message: `the DFM badge ${expect}` });
}
const closeRelease = async () => {
  await page.keyboard.press("Escape");
  await confirmDialog().waitFor({ state: "hidden" });
};
await themedModal("dfm-release-warn", () => reviewRelease(/22 errors, 8 warnings/), closeRelease);
await reviewRelease(/22 errors, 8 warnings/);
let confirm = confirmDialog();
const warnText = await confirm.locator(".co-release-dfm").innerText();
assert(/22 errors, 8 warnings/.test(warnText), "warn: the dialog shows the DFM badge with the counts", warnText);
const create = confirm.getByRole("button", { name: /Create (version and )?release/ });
assert((await create.getAttribute("aria-disabled")) === "true", "warn: releasing waits for a confirmation");
await confirm.getByText(/Release with these manufacturability issues/).click();
await create.click();
await confirm.waitFor({ state: "hidden", timeout: 60000 });
await page.locator(".release").first().waitFor();
await waitUntil(async () => /DFM report/.test(await page.locator(".release").first().innerText()), { timeout: 15000, message: "the release's report link" });
assert(true, "warn: released, with the server's DFM report attached");
// Opt in to block.
await openDfm();
await panel().locator(".ps-dfm-gate").getByRole("combobox").click();
await page.getByRole("option", { name: "Block on errors" }).click();
await co.openPanel(page, "Releases");
await themedModal("dfm-release-block", () => reviewRelease(/block/i), closeRelease);
await reviewRelease(/block/i);
confirm = confirmDialog();
const blockText = await confirm.locator(".co-release-dfm").innerText();
assert(/22 errors block this release/.test(blockText), "block: the dialog explains why it can't release", blockText);
const create2 = confirm.getByRole("button", { name: /Create (version and )?release/ });
assert((await create2.getAttribute("aria-disabled")) === "true", "block: the release button is off");
await confirm.getByRole("button", { name: "Open Manufacturability" }).click();
await panel().waitFor();
assert(true, "block: the dialog links to the panel");

step("8 the BOM rolls manufacturability up per part");
await shell.openElementTab(page, "Kit BOM");
await page.getByRole("toolbar", { name: "Bill of materials tools" }).getByRole("button", { name: "Check manufacturability" }).click();
const roll = page.locator(".dt-bom-dfm");
await waitUntil(async () => /2 parts, 2 fail/.test(await roll.innerText().catch(() => "")), { timeout: 60000, message: "the roll-up" });
const rollText = await roll.innerText();
result.rollup = rollText;
assert(/Housing[\s\S]*Injection moulding[\s\S]*errors/.test(rollText) && /Plate[\s\S]*CNC milling[\s\S]*4 errors/.test(rollText), "the roll-up gives each made part its process and verdict", rollText);
await themed("dfm-bom-rollup");
await roll.getByRole("button", { name: "Open Plate in Manufacturability" }).click();
await panel().waitFor();
await waitUntil(async () => /Only Plate/.test(await panel().innerText()), { timeout: 30000, message: "the panel on the plate" });
assert(true, "a roll-up row opens the Component's panel on that part");

result.ok = true;
writeFileSync(join(out, "dfm-ui.json"), JSON.stringify(result, null, 2));
await finish(browser, result);
