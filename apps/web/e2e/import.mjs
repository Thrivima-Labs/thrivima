// E2E: CAD import (R5-A). Server mode: a STEP part through "+" → Import
// file… (upload progress, analysis, one Component with the part, named and
// coloured as in the file), an assembly fixture as an Assembly (studios per
// part, every instance placed, folders, one undo step that removes it all),
// the import feature's panel (Replace file…, Download original), an IGES
// file dropped on the document, and Insert from file… in the Assembly.
// Local mode: every import command is visible, off, and says why.
// @e2e-modes: local server
// Usage: node e2e/import.mjs [url] [outDir] [serverLog]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as dt from "./lib/datatabs.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as shell from "./lib/shell.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, "../../../testdata/step");
const fixture = (name) => ({ name, mimeType: "application/octet-stream", buffer: readFileSync(join(fixtures, name)) });
const REASON = "Importing CAD files needs the Thrivima server (its geometry kernel)";

const { url } = args();
const server = await shell.serverMode(url);
const { browser, page } = await launch();
const result = { mode: server ? "server" : "local" };

const dialog = () => page.getByRole("dialog", { name: /Import file|Insert from file|Replace file/ });

/** "+" → Import file…, then the file into the dialog's file input. */
async function importViaMenu(file) {
  await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
  await page.getByRole("menuitem", { name: /Import file/ }).click();
  await dialog().waitFor();
  await dialog().locator('input[type="file"]').setInputFiles(fixture(file));
}

async function waitOptions() {
  await dialog().getByRole("button", { name: /^(Import|Insert)$/ }).waitFor({ timeout: 60000 });
}

async function finishImport() {
  await dialog().getByRole("button", { name: /^(Import|Insert)$/ }).click();
  await dialog().waitFor({ state: "detached", timeout: 120000 });
}

if (!server) {
  step("local mode: import commands are off with the reason");
  await shell.start(page, url);
  await shell.newFromSample(page).catch(async () => {
    await page.getByRole("button", { name: /New/ }).first().click();
  });
  await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
  const item = page.getByRole("menuitem", { name: /Import file/ });
  await item.waitFor();
  assert((await item.getAttribute("aria-disabled")) === "true", "Import file… is disabled in local mode");
  assert((await item.innerText()).includes(REASON), "the menu row says why", await item.innerText());
  await page.keyboard.press("Escape");
  await shell.openElementTab(page, "Component 1");
  const tool = page.locator(".ps-toolbar").getByRole("button", { name: "Import", exact: true });
  await tool.first().waitFor({ timeout: 15000 }).catch(() => {});
  assert((await tool.count()) > 0, "the Component toolbar shows Import");
  if (await tool.count()) {
    assert((await tool.first().getAttribute("aria-disabled")) === "true", "the Component's Import tool is off in local mode");
    await tool.first().hover();
    const tip = page.getByRole("tooltip").first();
    await tip.waitFor({ timeout: 5000 }).catch(() => {});
    const text = await tip.innerText().catch(() => "");
    assert(text.includes("geometry kernel"), "its tooltip says why", text);
  }
  await shot(page, "import-local-off");
  await page.goto(`${url}#/`);
  const dash = page.getByRole("button", { name: "Import", exact: true });
  await dash.waitFor({ timeout: 15000 });
  assert((await dash.getAttribute("aria-disabled")) === "true", "the dashboard's Import is off in local mode");
  await finish(browser, result);
}

step("register and open a document");
await shell.register(page, url);
const docId = await shell.newDocument(page);
await page.keyboard.press("Escape");
await shell.waitLive(page);

step("import a part through + → Import file…");
const t0 = Date.now();
await importViaMenu("WaveShare_Mounting_Plate_SO101.step");
await waitOptions();
const summary = await dialog().locator(".im-summary").innerText();
assert(/Parts\s*1/.test(summary), "the analysis finds one part", summary);
assert(/millimetres/.test(summary), "the unit is read", summary);
await shot(page, "import-dialog-part");
await finishImport();
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
const names = await ps.partNames(page);
assert(names.includes("WaveShare_Mounting_Plate_SO101"), "the part has its STEP name", names);
result.partMs = Date.now() - t0;
const tabs1 = await shell.elementTabs(page);
assert(tabs1.some((t) => /WaveShare/.test(t)), "a Component named after the part", tabs1);
await shot(page, "import-part");

step("import an assembly: studios per part and an Assembly");
await importViaMenu("assembly_mm.step");
await waitOptions();
const s2 = await dialog().locator(".im-summary").innerText();
assert(/Parts\s*2/.test(s2) && /Instances\s*3/.test(s2), "2 parts, 3 instances", s2);
await dialog().getByRole("radio", { name: /Assembly/ }).check();
await shot(page, "import-dialog-assembly");
await finishImport();
await waitUntil(async () => /assembly_mm/.test(await shell.activeElementTab(page)), { timeout: 30000, message: "the assembly to open" });
const tabs2 = await shell.elementTabs(page);
assert(["Plate", "Pin", "assembly_mm"].every((n) => tabs2.some((t) => t.includes(n))), "tabs for each part and the assembly", tabs2);
const rows = page.locator(".dt-instances [data-instance]");
await waitUntil(async () => (await page.getByText("Pin (2)").count()) > 0, { timeout: 30000, message: "the instances to list" });
await page.waitForTimeout(1500);
await shot(page, "import-assembly");
result.tabs = tabs2;

step("undo removes the whole import in one step");
await page.locator("body").click({ position: { x: 5, y: 300 } }).catch(() => {});
await page.keyboard.press("Control+z");
await waitUntil(async () => !(await shell.elementTabs(page)).some((t) => /assembly_mm/.test(t)), { timeout: 15000, message: "undo to remove the import" });
const tabs3 = await shell.elementTabs(page);
assert(!tabs3.some((t) => t === "Plate" || t === "Pin"), "the components went too", tabs3);
await page.keyboard.press("Control+Shift+z");
await waitUntil(async () => (await shell.elementTabs(page)).some((t) => /assembly_mm/.test(t)), { timeout: 15000, message: "redo" });

step("a revolute mate between two imported pins snaps on the axis");
await waitUntil(async () => /assembly_mm/.test(await shell.activeElementTab(page)), { timeout: 15000, message: "the assembly after redo" });
await waitUntil(async () => (await rows.count()) >= 3, { timeout: 30000, message: "the instance rows after redo" });
await page.waitForTimeout(1000);
const ids = await dt.instanceIds(page);
const A = ids["Pin"], B = ids["Pin (2)"];
assert(A && B, "both pins are listed", ids);
const before = await dt.instancePose(page, "Pin (2)");
await dt.startMate(page);
await dt.mateType(page, "Revolute");
const hits = await dt.assemblyHits(page, { kind: "face", step: 0.03 });
const pick = async (hitsOf) => {
  // The pin's round side: hover until the hint says so.
  const byRef = new Map();
  for (const h of hitsOf) byRef.set(h.ref, [...(byRef.get(h.ref) ?? []), h]);
  for (const [, pts] of [...byRef.entries()].sort((a, b) => b[1].length - a[1].length)) {
    const at = pts[Math.floor(pts.length / 2)];
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(250);
    const hint = await page.locator(".dt-pick-hint").innerText().catch(() => "");
    if (/Cylindrical face/.test(hint)) return { at, hint };
  }
  return null;
};
const pa = await pick(hits[A] ?? []);
assert(pa, "the first pin's cylindrical face can be picked", Object.keys(hits));
result.hintA = pa?.hint;
await page.mouse.click(pa.at.x, pa.at.y);
const pb = await pick(hits[B] ?? []);
assert(pb, "the second pin's cylindrical face can be picked");
await page.mouse.click(pb.at.x, pb.at.y);
await page.waitForTimeout(800);
const chips = await dt.mateChips(page);
assert(chips[0] === "Cylindrical face of Pin" && chips[1] === "Cylindrical face of Pin (2)", "the chips name the imported faces", chips);
const res = await dt.mateResult(page);
assert(/1 rotation left/.test(res), "a revolute leaves one rotation", res);
await shot(page, "import-mate-preview");
await dt.mateDone(page);
await waitUntil(async () => (await dt.mateRows(page)).length === 1, { timeout: 15000, message: "the mate row" });
await page.waitForTimeout(800);
const after = await dt.instancePose(page, "Pin (2)");
const first = await dt.instancePose(page, "Pin");
// Both pins are free, so the solver may move either: what must hold is that their axes (local z through the origin) coincide.
const axis = (m) => ({ p: [m[3], m[7], m[11]], d: [m[2], m[6], m[10]] });
const a1 = axis(first), a2 = axis(after);
const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
const off = cross(a1.d, a2.p.map((v, i) => v - a1.p[i]));
result.pins = { pin: a1, pin2: a2, before: [before[3], before[7], before[11]] };
assert(Math.hypot(...cross(a1.d, a2.d)) < 1e-3 && Math.hypot(...off) < 0.01, "the two imported pins end up coaxial", result.pins);
step("a second revolute puts the pins in a hole of the fixed, imported plate");
await page.locator(".dt-instances").click({ position: { x: 4, y: 4 } }).catch(() => {});
await page.keyboard.press("Escape");
const P = ids["Plate"];
await dt.startMate(page);
await dt.mateType(page, "Revolute");
const hits2 = await dt.assemblyHits(page, { kind: "face", step: 0.02, from: [0.3, 0.3], to: [0.9, 0.85] });
const hole = await pick(hits2[P] ?? []);
assert(hole, "a hole in the plate can be picked (a cylindrical face)", Object.keys(hits2));
await page.mouse.click(hole.at.x, hole.at.y);
const pin2 = await pick(hits2[B] ?? []);
assert(pin2, "the second pin's face can be picked again");
await page.mouse.click(pin2.at.x, pin2.at.y);
await page.waitForTimeout(800);
const chips2 = await dt.mateChips(page);
assert(chips2[0] === "Cylindrical face of Plate", "the first chip is the plate's hole", chips2);
await dt.mateDone(page);
await waitUntil(async () => (await dt.mateRows(page)).length === 2, { timeout: 15000, message: "the second mate row" });
await page.waitForTimeout(800);
const inHole = axis(await dt.instancePose(page, "Pin (2)"));
result.inHole = inHole;
const holeX = [10, 30].find((x) => Math.abs(inHole.p[0] - x) < 0.01 || Math.abs(inHole.p[0] - x) < 0.01);
assert(Math.abs(Math.abs(inHole.d[2]) - 1) < 1e-6 && holeX != null && Math.abs(inHole.p[1] - 10) < 0.01, "the pin stands upright in a hole of the plate (its axis on the hole's centre)", inHole);
await shot(page, "import-mate-hole");
const head = await api(page, "GET", `/documents/${docId}/branches/main`);
const asm = Object.values(head.doc.tabs).find((t) => t.kind.type === "assembly" && t.name === "assembly_mm");
const conns = Object.values(asm.kind.collections.connectors ?? {});
result.connectors = conns.map((c) => ({ origin: c.origin.map((v) => Math.round(v * 1000) / 1000), z: c.z_axis.map((v) => Math.round(v * 1000) / 1000) }));
const onAxis = (c, x, y) => Math.hypot(c.origin[0] - x, c.origin[1] - y) < 1e-6 && Math.abs(Math.abs(c.z_axis[2]) - 1) < 1e-6;
assert(conns.length === 4 && conns.filter((c) => onAxis(c, 0, 0)).length === 3 && conns.some((c) => onAxis(c, 10, 10) || onAxis(c, 30, 10)), "every connector sits on a pin's or a hole's axis, pointing along it", result.connectors);
await shot(page, "import-mate");

step("Insert from file… adds a file's instances to this assembly");
const countBefore = await rows.count();
await page.locator(".dt-instances").click({ position: { x: 4, y: 4 } }).catch(() => {});
await page.keyboard.press("Escape");
await page.locator(".dt-toolbar, .studio-toolbar").getByRole("button", { name: "Insert", exact: true }).first().click();
await page.locator(".dt-insert").getByRole("button", { name: /Insert from file/ }).click();
const ins = page.getByRole("dialog", { name: /Insert from file/ });
await ins.waitFor();
await ins.locator('input[type="file"]').setInputFiles(fixture("assembly_mm.step"));
await ins.getByRole("button", { name: /^Insert$/ }).waitFor({ timeout: 60000 });
await shot(page, "import-insert-from-file");
await ins.getByRole("button", { name: /^Insert$/ }).click();
await ins.waitFor({ state: "detached", timeout: 120000 });
await waitUntil(async () => (await rows.count()) === countBefore + 3, { timeout: 30000, message: "three more instances" });
const names3 = await page.locator(".dt-instances [data-instance] .dt-row-main").allInnerTexts();
assert(names3.includes("Plate (2)") && names3.includes("Pin (4)"), "the inserted instances are numbered after the existing ones", names3);

step("imported parts keep the file's colour in the Parts list");
await shell.openElementTab(page, /^\s*Plate\s*$/);
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
const swatch = await page.locator(".ps-parts .ps-part .ps-swatch").first().evaluate((e) => getComputedStyle(e).backgroundColor);
result.plateSwatch = swatch;
assert(/rgb\(204, 51, 51\)/.test(swatch), "the Plate's swatch is the file's red", swatch);

step("Replace file… swaps the file under the feature");
await shell.openElementTab(page, /^\s*Pin\s*$/);
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
await page.locator(".tree .feat").filter({ hasText: "Import" }).first().dblclick();
const panel = page.locator(".im-panel");
await panel.waitFor({ timeout: 15000 });
assert(/assembly_mm\.step/.test(await panel.innerText()), "the panel names the file", await panel.innerText());
await shot(page, "import-feature-panel");
await panel.getByRole("button", { name: /Replace file/ }).click();
const rep = page.getByRole("dialog", { name: /Replace file/ });
await rep.waitFor();
await rep.locator('input[type="file"]').setInputFiles(fixture("block_in.step"));
await rep.waitFor({ state: "detached", timeout: 60000 });
await waitUntil(async () => /block_in\.step/.test(await panel.innerText()), { timeout: 15000, message: "the panel to name the new file" });
// The pin's product id is not in the new file: the whole file then (a product the file lacks is an error).
await panel.getByRole("combobox", { name: "Product" }).click();
await page.getByRole("option", { name: /Whole file/ }).click();
await ps.dialogDone(page);
await waitUntil(async () => (await ps.partNames(page)).includes("Block"), { timeout: 60000, message: "the replaced part" });
result.replaced = await ps.partNames(page);

step("an IGES file dropped on the document imports as a part");
const igs = readFileSync(join(fixtures, "block_in.igs")).toString("base64");
await page.evaluate((b64) => {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const dt = new DataTransfer();
  dt.items.add(new File([bytes], "block_in.igs"));
  const target = document.querySelector(".sh-doc");
  for (const type of ["dragenter", "dragover", "drop"]) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
}, igs);
await dialog().waitFor();
await waitOptions();
const s4 = await dialog().locator(".im-summary").innerText();
assert(/inches/.test(s4) && /10\.0 × 20\.0 × 30\.0 mm/.test(s4), "the IGES file reads in inches and sizes in millimetres", s4);
await finishImport();
await waitUntil(async () => (await shell.elementTabs(page)).some((t) => /^block_in/.test(t)), { timeout: 30000, message: "the IGES part's tab" });
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
const igesNames = await ps.partNames(page);
assert(igesNames.includes("block_in"), "an IGES part (no names in the file) is named after the file", igesNames);

result.ok = true;
await finish(browser, result);
