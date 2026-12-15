// E2E (manufacturing hand-off): the cut list, nesting, instructions and print check on a document of sheet-metal parts.
//   1. Through MCP: a document with a NEMA 17 motor bracket (2 mm aluminium 5052, sheet metal) and a lid (16 ga mild
//      steel), a 5 mm base plate that is not sheet metal (its outline is a projection, and says so), and an assembly
//      with two brackets, the lid and the plate, with three explode steps. cut_list gives their rows with the
//      assembly's quantities; nest_sheets nests them, writes a DXF per sheet, a DXF per part, the CSV and the manifest
//      to a folder (and writes nothing in a dry run); print_check and frame_cut_list answer; instructions_pdf writes a
//      PDF with one page per step.
//   2. In the app: the same document through the palette's "Cut list and nesting…": the same CSV rows, the same sheet
//      count and utilisation as MCP, a downloaded job (.zip) holding the DXFs, and the instructions PDF with one page
//      per explode step. Screenshots of every tab, in both themes for the nest.
// @e2e-modes: server
// Usage: node e2e/manufacture.mjs [url] [outDir]
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { args, assert, download, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { buildBracket, buildLid } from "./lib/sheet.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("manufacture: skipped in local mode (flat patterns and meshes come from the server's kernel)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 }, url });

const pages = (bytes) => (Buffer.from(bytes).toString("latin1").match(/\/Type \/Page(?!s)/g) ?? []).length;
const layersOf = (dxf) => [...dxf.matchAll(/\n0\nLAYER\n2\n([A-Z0-9_]+)\n/g)].map((m) => m[1]);
// The account menu's theme radios are not in the server header; the root attribute is what they set (shell/prefs.ts).
const theme = (name) => page.evaluate((t) => { document.documentElement.dataset.theme = t; }, name);
const count = (dxf, kind, layer) => (dxf.match(new RegExp(`\\n0\\n${kind}\\n8\\n${layer}\\n`, "g")) ?? []).length;

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);

step("2 MCP builds the parts: two sheet-metal parts, a plate, an assembly with explode steps");
const doc = (await mcp.call("create_document", { name: "Robot chassis" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const firstTab = "Component 1";
await buildBracket(mcp, doc, firstTab);
const covers = (await mcp.call("create_tab", on({ type: "part_studio", name: "Covers" }))).tab.id;
await buildLid(mcp, doc, covers);
const plates = (await mcp.call("create_tab", on({ type: "part_studio", name: "Plates" }))).tab.id;
const sk = await mcp.call("create_sketch", on({ tab: plates, plane: "plane:top", entities: [
  { type: "rectangle", id: "plate", corner: [0, 0], width: 100, height: 60, fixed: true },
  { type: "circle", id: "h1", center: [20, 30], diameter: 8, fixed: true },
  { type: "circle", id: "h2", center: [80, 30], diameter: 8, fixed: true },
] }));
await mcp.call("add_extrude", on({ tab: plates, profiles: [sk.regions[0].ref], depth: 5, name: "Base plate" }));
const part = async (tab) => (await mcp.call("list_bodies", on({ tab }))).parts[0].id;
await mcp.call("set_part", on({ tab: firstTab, part: await part(firstTab), name: "Motor bracket" }));
await mcp.call("set_part", on({ tab: covers, part: await part(covers), name: "Lid", material: "Steel" }));
await mcp.call("set_part", on({ tab: plates, part: await part(plates), name: "Base plate", material: "Aluminium 6061" }));
const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Chassis assembly" }))).tab.id;
for (const [name, ps, p] of [["Base plate", plates, "Base plate"], ["Bracket L", firstTab, "Motor bracket"], ["Bracket R", firstTab, "Motor bracket"], ["Lid", covers, "Lid"]]) {
  await mcp.call("insert_instance", on({ tab: asm, part_studio: ps, part: p, name, placement: "beside" }));
}
await mcp.call("add_explode_step", on({ tab: asm, instances: ["Lid"], translate: [0, 0, 90] }));
await mcp.call("add_explode_step", on({ tab: asm, instances: ["Bracket L", "Bracket R"], translate: [0, 0, 45] }));
await mcp.call("add_explode_step", on({ tab: asm, instances: ["Base plate"], translate: [0, 0, -40] }));

step("3 MCP: the cut list");
const cut = await mcp.call("cut_list", on());
const row = (name) => cut.rows.find((r) => r.name === name);
assert(cut.rows.length === 3, "cut list: a bracket, a lid and a plate", cut.rows.map((r) => r.name));
assert(row("Motor bracket")?.quantity === 2 && row("Motor bracket").material === "Aluminium 5052" && row("Motor bracket").thickness === 2 && row("Motor bracket").source === "sheet_metal", "bracket: two, from the sheet rules (aluminium 5052, 2 mm), a flat pattern", row("Motor bracket"));
assert(Math.abs(row("Motor bracket").length - 108.5) < 0.06 && row("Motor bracket").width === 60 && row("Motor bracket").holes === 9 && row("Motor bracket").bends === 2, "bracket flat 108.5 × 60, nine holes, two bends", row("Motor bracket"));
assert(row("Lid")?.quantity === 1 && row("Lid").material === "Steel" && Math.abs(row("Lid").thickness - 1.519) < 1e-6 && row("Lid").bends === 6, "lid: one, steel from the part, 16 ga, six bends", row("Lid"));
assert(row("Base plate")?.source === "projection" && row("Base plate").quantity === 1 && row("Base plate").thickness === 5 && row("Base plate").holes === 2 && row("Base plate").length === 100 && row("Base plate").width === 60, "plate: a projection, 100 × 60 × 5 with two holes", row("Base plate"));
assert(row("Base plate").notes.join(" ").includes("not a flat pattern") && cut.warnings.some((w) => /Base plate.*projected/.test(w)), "the projection says so, in the row and in the warnings", { notes: row("Base plate").notes, warnings: cut.warnings });
assert(cut.totals.pieces === 4, "four pieces in all", cut.totals);
const csvLines = cut.csv.split("\n");
assert(csvLines[0] === "Item,Name,Material,Thickness (mm),Qty,Length (mm),Width (mm),Area (mm2),Holes,Bends,Mass each (kg),Source,Notes" && csvLines.length === 4, "CSV: header and three rows", csvLines);
assert(/^\d+,Motor bracket,Aluminium 5052,2,2,108\.5,60,/.test(csvLines.find((l) => l.includes("Motor bracket"))), "CSV bracket row", csvLines);
const csvFile = join(out, "cut-list-mcp.csv");
const wrote = await mcp.call("cut_list", on({ path: csvFile }));
assert(readFileSync(csvFile, "utf8") === cut.csv && wrote.written === csvFile, "path writes the CSV");
const dryCsv = await mcp.call("cut_list", on({ path: join(out, "never.csv"), dry_run: true }));
assert(dryCsv.dry_run === true && !existsSync(join(out, "never.csv")), "dry run writes nothing", dryCsv.would_write);
result.cutRows = cut.rows.map((r) => [r.name, r.quantity, r.material, r.thickness, r.source]);

step("4 MCP: nesting and the job's files");
const SHEET = [300, 250];
const nestOnly = await mcp.call("nest_sheets", on({ sheet: SHEET }));
assert(nestOnly.totals.sheets === 3 && nestOnly.totals.pieces === 4, "300 × 250 sheets: one per material and thickness, 3 sheets, 4 pieces", nestOnly.totals);
assert(!nestOnly.unplaced && nestOnly.note.includes("Nothing was written"), "nothing unplaced; nothing written without dir");
const al = nestOnly.sheets.find((s) => s.material === "Aluminium 5052");
const expectedAl = (2 * row("Motor bracket").area_mm2) / (SHEET[0] * SHEET[1]);
assert(al.parts === 2 && Math.abs(parseFloat(al.utilisation) / 100 - expectedAl) < 0.002, `bracket sheet: 2 parts, ${(expectedAl * 100).toFixed(1)} % used (net area)`, al);
const job = join(out, "job");
const dry = await mcp.call("nest_sheets", on({ sheet: SHEET, dir: job, dry_run: true }));
assert(dry.dry_run === true && dry.would_write.length === 3 + 3 + 2 && !existsSync(job), "dry run: lists 8 files, writes none", dry.would_write?.length);
const nest = await mcp.call("nest_sheets", on({ sheet: SHEET, dir: job }));
const written = readdirSync(job, { recursive: true }).filter((f) => statSync(join(job, f)).isFile()).map((f) => f.replaceAll("\\", "/")).sort();
assert(written.length === 8 && written.includes("manifest.json") && written.includes("cut-list.csv") && written.filter((f) => /^sheets\/.*\.dxf$/.test(f)).length === 3 && written.filter((f) => /^parts\/.*\.dxf$/.test(f)).length === 3, "8 files: 3 sheet DXFs, 3 part DXFs (one per distinct part), CSV, manifest", written);
assert(readFileSync(join(job, "cut-list.csv"), "utf8") === cut.csv, "the job's CSV is the cut list");
const manifest = JSON.parse(readFileSync(join(job, "manifest.json"), "utf8"));
assert(manifest.units === "mm" && manifest.sheets.length === 3 && manifest.sheets.every((s) => existsSync(join(job, s.file))) && manifest.parts.every((p) => existsSync(join(job, p.file))), "manifest: mm, three sheets, every file exists", { units: manifest.units, sheets: manifest.sheets.length });
const alFile = manifest.sheets.find((s) => s.material === "Aluminium 5052");
const dxf = readFileSync(join(job, alFile.file), "utf8");
const layers = layersOf(dxf);
assert(/\$INSUNITS\n70\n4\n/.test(dxf) && ["SHEET", "CUT_INNER", "CUT_OUTER", "LABEL"].every((l) => layers.includes(l)), "sheet DXF: millimetres, layers SHEET, CUT_INNER, CUT_OUTER, LABEL", layers);
assert(count(dxf, "CIRCLE", "CUT_INNER") === 18, "both brackets' 9 holes are circles on CUT_INNER", count(dxf, "CIRCLE", "CUT_INNER"));
assert(dxf.indexOf("\nCIRCLE\n") < dxf.indexOf("\n8\nCUT_OUTER\n"), "holes come before outlines in the file (cut order)");
const partDxf = readFileSync(join(job, "parts", "motor-bracket.dxf"), "utf8");
assert(layersOf(partDxf).some((l) => l.startsWith("BEND_")) && count(partDxf, "CIRCLE", "CUT_INNER") === 9, "the bracket's own DXF has its bend lines and nine holes", layersOf(partDxf));
const small = await mcp.call("nest_sheets", on({ sheet: [150, 125] }));
assert(small.unplaced?.some((u) => u.name === "Lid"), "a sheet too small for the lid reports it as unplaced instead of dropping it", small.unplaced);
assert(small.groups.find((g) => g.material === "Aluminium 5052")?.sheets === 1, "the two brackets still share one small sheet", small.groups);
const bad = await mcp.call("nest_sheets", on({ sheet: [100] }), { allowFail: true });
assert(bad.ok === false && /sheet/.test(bad.error), "a bad sheet is refused before anything runs", bad.error);
result.nest = { sheets: nest.totals.sheets, utilisation: nest.sheets.map((s) => s.utilisation) };

step("5 MCP: frames, print check, instructions");
const frames = await mcp.call("frame_cut_list", on());
assert(frames.ok && frames.rows.length === 0 && frames.hardware.recorded === false && frames.warnings.some((w) => /No frame members/.test(w)), "frame_cut_list: no frames here, and says the features record no hardware", frames.hardware);
const pc = await mcp.call("print_check", on({ printer: "mk4", infill: 20 }));
const plate = pc.parts.find((p) => p.name === "Base plate");
assert(plate && plate.fits && plate.orientation.up[2] !== 0 && plate.orientation.size[2] <= 5.01 && plate.mass_g > 15 && plate.mass_g < 25, "print_check: the 5 mm plate fits the MK4, lies flat, about 18 g at 20 % infill (29.5 cm3, 0.8 mm shell)", plate);
const smallBed = await mcp.call("print_check", on({ bed: [60, 60, 60], parts: ["Base plate"] }));
assert(smallBed.parts[0].fits === false && smallBed.parts[0].flags.some((f) => /Does not fit/.test(f)), "on a 60 mm bed the plate is flagged as not fitting, even on its edge on the diagonal", smallBed.parts[0].flags);
const stepsDry = await mcp.call("instructions_pdf", on({ dry_run: true }));
assert(stepsDry.pages === 3 && stepsDry.steps[0].title === "Install Base plate" && stepsDry.steps[1].title === "Install 2 × Motor bracket" && stepsDry.steps[2].title === "Install Lid", "instructions: three steps, the explode steps backwards, the brackets as 2 ×", stepsDry.steps.map((s) => s.title));
const pdfPath = join(out, "instructions-mcp.pdf");
const ins = await mcp.call("instructions_pdf", on({ path: pdfPath }));
assert(ins.pages === 3 && existsSync(pdfPath) && pages(readFileSync(pdfPath)) === 3 && readFileSync(pdfPath).subarray(0, 5).toString() === "%PDF-", "instructions_pdf: a PDF with one page per step", { pages: ins.pages, pdfPages: existsSync(pdfPath) ? pages(readFileSync(pdfPath)) : null });
result.pdfBytes = statSync(pdfPath).size;

step("6 the app: the same document through the palette");
await shell.openDocument(page, url, doc);
await shell.waitLive(page);
await theme("light");
await shell.palette(page, "Cut list and nesting");
const dlg = page.locator('[data-testid="mfg-dialog"][data-ready="true"]');
await dlg.waitFor({ timeout: 120000 });
await page.getByRole("dialog", { name: "Manufacturing hand-off" }).waitFor();
const rows = page.locator('[data-testid="mfg-cut-row"]');
await waitUntil(async () => (await rows.count()) === 3, { timeout: 20000, message: "three cut-list rows" });
const uiRows = await rows.evaluateAll((els) => els.map((e) => [e.getAttribute("data-name"), Number(e.getAttribute("data-qty"))]));
assert(JSON.stringify(uiRows) === JSON.stringify(cut.rows.map((r) => [r.name, r.quantity])), "the app's cut list has MCP's rows and quantities", uiRows);
await shot(page, "01-cut-list");
const csvDl = await download(page, () => page.getByTestId("mfg-cut-csv").click(), "cut-list-app.csv");
assert(readFileSync(csvDl.path, "utf8") === cut.csv, "the CSV the app downloads is the one MCP returns", csvDl);

step("7 the app: nesting");
await page.getByTestId("mfg-tab-nest").click();
await page.getByLabel("Sheet width").fill("300");
await page.getByLabel("Sheet width").press("Enter");
await page.getByLabel("Sheet height").fill("250");
await page.getByLabel("Sheet height").press("Enter");
await page.getByTestId("mfg-nest-run").click();
const summary = page.getByTestId("mfg-nest-summary");
await summary.waitFor({ timeout: 30000 });
assert(Number(await summary.getAttribute("data-sheets")) === 3 && Number(await summary.getAttribute("data-pieces")) === 4, "the app nests the same: 3 sheets, 4 pieces", await summary.textContent());
const uiUtil = await page.getByTestId("mfg-sheet").evaluateAll((els) => els.map((e) => Number(e.getAttribute("data-utilisation"))));
const mcpUtil = nest.sheets.map((s) => parseFloat(s.utilisation) / 100);
assert(uiUtil.length === 3 && uiUtil.every((u, i) => Math.abs(u - mcpUtil[i]) < 0.001), "each sheet's utilisation matches MCP's", { uiUtil, mcpUtil });
assert(await page.locator('[data-testid="mfg-sheet"] svg path').count() >= 4, "the sheets are drawn");
await summary.scrollIntoViewIfNeeded();
await shot(page, "02-nesting-light");
const zip = await download(page, () => page.getByTestId("mfg-nest-zip").click(), "nest-job-app.zip");
const entries = unzipSync(new Uint8Array(readFileSync(zip.path)));
const names = Object.keys(entries).sort();
assert(names.length === 8 && names.filter((n) => n.endsWith(".dxf")).length === 6 && names.includes("manifest.json"), "the app's job zip has the same 8 files", names);
assert(strFromU8(entries["cut-list.csv"]) === cut.csv, "its CSV is the cut list");

step("8 the app: frames, 3D print, instructions");
await page.getByTestId("mfg-tab-frames").click();
await page.getByTestId("mfg-frames").waitFor();
assert(await page.getByTestId("mfg-frame-row").count() === 0 && (await page.getByTestId("mfg-frames").textContent()).includes("do not record hardware"), "frames: none here, and it says what the features record");
await shot(page, "04-frames");
await page.getByTestId("mfg-tab-print").click();
await page.getByTestId("mfg-print-run").click();
await page.getByTestId("mfg-print-summary").waitFor({ timeout: 30000 });
const printRows = await page.getByTestId("mfg-print-row").evaluateAll((els) => els.map((e) => [e.textContent.slice(0, 20), e.getAttribute("data-fits")]));
assert(printRows.length >= 1 && printRows.every(([, f]) => f === "true"), "print check in the app: the solid bodies fit the MK4", printRows);
await shot(page, "05-print");
await page.getByTestId("mfg-tab-instructions").click();
await page.getByTestId("mfg-instructions").waitFor();
assert(await page.getByTestId("mfg-step").count() === 3 && Number(await page.getByTestId("mfg-instructions").getAttribute("data-steps")) === 3, "instructions: three steps listed");
const titles = await page.getByTestId("mfg-step").evaluateAll((els) => els.map((e) => e.querySelector("strong").textContent));
assert(JSON.stringify(titles) === JSON.stringify(stepsDry.steps.map((s) => s.title)), "the app's steps are MCP's", titles);
await shot(page, "06-instructions");
const pdf = await download(page, () => page.getByTestId("mfg-pdf").click(), "instructions-app.pdf", { timeout: 120000 });
const pdfBytes = readFileSync(pdf.path);
assert(pdfBytes.subarray(0, 5).toString() === "%PDF-" && pages(pdfBytes) === 3, "the app's PDF exists with one page per step (3)", { bytes: pdf.bytes, pages: pages(pdfBytes) });
await page.getByTestId("mfg-pdf-done").waitFor();
assert(Number(await page.getByTestId("mfg-pdf-done").getAttribute("data-pages")) === 3, "the dialog reports 3 pages");
result.appPdf = { bytes: pdf.bytes, pages: pages(pdfBytes) };

step("9 the app, dark theme: nesting again");
await page.keyboard.press("Escape");
await page.getByRole("dialog", { name: "Manufacturing hand-off" }).waitFor({ state: "hidden" });
await theme("dark");
await shell.palette(page, "Nest on sheets");
await page.locator('[data-testid="mfg-dialog"][data-ready="true"]').waitFor({ timeout: 120000 });
await page.getByLabel("Sheet width").fill("300");
await page.getByLabel("Sheet width").press("Enter");
await page.getByLabel("Sheet height").fill("250");
await page.getByLabel("Sheet height").press("Enter");
await page.getByTestId("mfg-nest-run").click();
await page.getByTestId("mfg-nest-summary").waitFor({ timeout: 30000 });
await page.getByTestId("mfg-nest-summary").scrollIntoViewIfNeeded();
assert(await page.getByTestId("mfg-tab-nest").getAttribute("data-state") === "active", "the palette's \"Nest on sheets\" opens the Nesting tab");
await shot(page, "07-nesting-dark");
await page.setViewportSize({ width: 1024, height: 700 });
await shot(page, "08-nesting-narrow");

await mcp.close();
await finish(browser, result);
