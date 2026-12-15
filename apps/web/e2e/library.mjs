// E2E: the standard parts library (R5-E). Server mode: "Standard parts…" in
// the assembly's Insert opens the browser; a NEMA 17 (48 mm) and a 608 go in
// as instances of library Components (a second 608 reuses its tab and
// configuration); smart fastener insertion fills a plate's four M3 holes on
// the motor with ISO 4762 M3×10 screws (5.5 mm grip + 4.5 mm thread), held by
// fastened mates; the BOM lists the hardware as purchased lines with their
// standard designations and counts; a GT2 pulley goes into a Component as
// features. R6: smart insertion with ISO 7089 washers under the heads; a
// toothed GT2 belt placed round two selected pulleys (exact path, Belt
// relation between their revolute mates); a part linked from a shared
// library document, pinned to V1, then updated to V2, and a user who cannot
// read the library told so. Local mode: the browser previews parts and adds
// one as an OpenSCAD tab, and says why the server-only targets are missing.
// R6-G: the library Components share one Standard parts tab; the STS3215 is the reference servo with its eight
// pilots; pan heads, thread-forming screws and spacers are in the library; the fasteners join the plate's rigid group
// (no fastened mates); Servo mount cuts a horn plate into a bracket on a selected face (off in local mode, with why).
// @e2e-modes: local server
// Usage: node e2e/library.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil, watch } from "./lib/common.mjs";
import * as dt from "./lib/datatabs.mjs";
import * as shell from "./lib/shell.mjs";

const LOCAL_REASON = "Library parts are exact solids built by the Thrivima server";

const { url } = args();
const server = await shell.serverMode(url);
const { browser, page } = await launch();
const result = { mode: server ? "server" : "local" };

const browserDialog = () => page.getByRole("dialog", { name: /Standard parts|Fasteners for holes/ });
const designation = () => browserDialog().locator(".lib-designation").first().innerText();
/** The open family's picker `label`: choose `value`. */
async function pickOption(label, value) {
  await browserDialog().getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
}
async function previewDrawn() {
  await browserDialog().locator(".lib-preview img").waitFor({ timeout: 60000 });
}
/** Switches the theme and waits until the page has it (the header menu can miss a click while a toast or menu settles). */
async function theme(name) {
  for (let k = 0; k < 3; k++) {
    await page.keyboard.press("Escape");
    await shell.chooseTheme(page, name);
    if (await waitUntil(async () => (await page.evaluate(() => document.documentElement.dataset.theme)) === name, { timeout: 3000 }).then(() => true, () => false)) return;
  }
  assert(false, `the ${name} theme is on`, await page.evaluate(() => document.documentElement.dataset.theme));
}
/** The same view at 1024 px wide too. */
async function shotBoth(name) {
  await shot(page, name);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.waitForTimeout(400);
  await shot(page, `${name}-1024`);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(200);
}
async function family(name) {
  await browserDialog().getByRole("button", { name: new RegExp(`^${name}`) }).first().click();
}

if (!server) {
  step("local mode: browse, preview, and add a part as an OpenSCAD tab");
  await shell.freshLocal(page, url);
  await shell.newFromSample(page);
  await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
  await page.getByRole("menuitem", { name: /Standard part/ }).click();
  await browserDialog().waitFor();
  await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("nema");
  await waitUntil(async () => /NEMA 17 stepper motor \(48 mm\)/.test(await designation()), { timeout: 10000, message: "the NEMA 17 to show" });
  await previewDrawn();
  const target = browserDialog().getByRole("combobox", { name: "Insert into" });
  assert((await target.innerText()).includes("OpenSCAD"), "the only target is an OpenSCAD tab", await target.innerText());
  await target.click();
  const opts = await page.getByRole("option").allInnerTexts();
  assert(opts.length === 1 && /OpenSCAD/.test(opts[0]), "assemblies and Components are not offered without a server", opts);
  await page.keyboard.press("Escape");
  const hint = await browserDialog().locator(".lib-target").innerText();
  assert(hint.includes(LOCAL_REASON), "the target says why", hint);
  await shot(page, "library-local-browser");
  await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
  await shell.waitElementTabs(page, (t) => t.some((x) => x.includes("NEMA 17 stepper motor (48 mm)")), { timeout: 15000, message: "the OpenSCAD tab" });
  await dt.scadUpToDate(page, { timeout: 60000 });
  const objects = await dt.scadObjects(page).catch(() => -1);
  result.scadObjects = objects;
  assert(/NEMA 17/.test(await shell.activeElementTab(page)), "the new OpenSCAD tab is open", await shell.activeElementTab(page));
  await shot(page, "library-local-scad");
  step("local mode: the Component's Standard part tool opens the browser");
  await shell.openElementTab(page, "Component 1");
  const tool = page.locator(".ps-toolbar").getByRole("button", { name: "Standard part", exact: true });
  await tool.first().waitFor({ timeout: 15000 });
  assert((await tool.first().getAttribute("aria-disabled")) !== "true", "Standard part is on in local mode (OpenSCAD tabs)");
  await tool.first().click();
  await browserDialog().waitFor();
  await page.keyboard.press("Escape");
  // Assemblies themselves are off in local mode (the Add tab menu says why), so the belt and linked-document commands,
  // which also say why they are off there, are covered by assemblySource.test.ts.
  step("local mode: Servo mount is off, and says why");
  await page.keyboard.press("Control+k");
  await page.getByPlaceholder("Type a command…").fill("Servo mount");
  const mountCmd = page.getByRole("option", { name: /Servo mount/ }).first();
  await mountCmd.waitFor({ timeout: 5000 });
  const mountText = await mountCmd.innerText();
  assert((await mountCmd.getAttribute("aria-disabled")) === "true" && /server/i.test(mountText), "Servo mount is disabled in local mode with the reason", mountText);
  await page.keyboard.press("Escape");
  await finish(browser, result);
}

step("register and open a document");
await shell.register(page, url);
const docId = await shell.newDocument(page);
await page.keyboard.press("Escape");
await shell.waitLive(page);

step("a plate with four M3 clearance holes on the NEMA 17 pattern (through the API)");
const PLATE = `const params = [];
function feature(p) {
  return difference(translate([-25, -25, -5.5], cube([50, 50, 5.5])), translate([0, 0, -7], cylinder({ d: 23, h: 8 })));
}`;
const plateTab = {
  id: "psplate", name: "Motor plate", order: "Y",
  kind: {
    type: "part_studio", variables: {},
    features: {
      fplate: { id: "fplate", name: "Plate", order: "V", kind: "script", suppressed: false, params: { source: { t: "text", v: PLATE }, values: { t: "json", v: {} }, operation: { t: "choice", v: "new" } } },
      fpts: {
        id: "fpts", name: "Hole centres", order: "W", kind: "sketch", suppressed: false,
        params: {
          plane: { t: "refs", v: ["plane:top"] },
          geometry: { t: "json", v: { points: [[15.5, 15.5], [-15.5, 15.5], [-15.5, -15.5], [15.5, -15.5]].map(([x, y], i) => ({ id: `p${i + 1}`, x, y, fixed: true })), entities: [], constraints: [] } },
          construction: { t: "json", v: [] },
        },
      },
      fhole: {
        id: "fhole", name: "Hole 1", order: "X", kind: "hole", suppressed: false,
        params: { points: { t: "refs", v: ["spoint:fpts:p1", "spoint:fpts:p2", "spoint:fpts:p3", "spoint:fpts:p4"] }, type: { t: "choice", v: "clearance" }, size: { t: "text", v: "M3" }, fit: { t: "choice", v: "normal" }, end: { t: "choice", v: "through_all" } },
      },
    },
    collections: { parts: { fplate: { name: "Motor plate", material: "Aluminium 6061" } } },
  },
};
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "create_tab", tab: plateTab } });
await shell.addTab(page, "Assembly");
await waitUntil(async () => /Assembly/.test(await shell.activeElementTab(page)), { timeout: 15000, message: "the assembly to open" });

step("Insert → Standard parts… → NEMA 17 (48 mm)");
const insertPanel = page.locator(".dt-insert");
// An empty assembly opens Insert by itself as the tab appears: a click on Insert then would close it (as dt.assemblyInsert waits).
if (!(await insertPanel.first().waitFor({ timeout: 2000 }).then(() => true, () => false))) await page.getByRole("toolbar").getByRole("button", { name: "Insert", exact: true }).first().click();
await insertPanel.getByRole("button", { name: "Standard parts…" }).click();
await browserDialog().waitFor();
const cats = await browserDialog().getByRole("navigation", { name: "Library categories" }).getByRole("button").allInnerTexts();
assert(["Motors and servos", "Bearings", "Fasteners", "Pulleys, belts and gears", "Shafts and extrusions"].every((c) => cats.some((x) => x.startsWith(c))), "the browser lists the categories", cats);
const families = await browserDialog().getByRole("list", { name: "Part families" }).getByRole("button").count();
assert(families >= 16, "every family is listed", families);
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("nema 17");
await waitUntil(async () => /NEMA 17 stepper motor \(48 mm\)/.test(await designation()), { timeout: 10000, message: "the NEMA 17 (48 mm) default" });
await pickOption("Length", "34 mm");
assert(/NEMA 17 stepper motor \(34 mm\)/.test(await designation()), "the length picker changes the part", await designation());
await pickOption("Length", "48 mm");
await previewDrawn();
await page.waitForTimeout(500);
await shot(page, "library-browser-motor");
const target = await browserDialog().getByRole("combobox", { name: "Insert into" }).innerText();
assert(/Assembly 1, as an instance/.test(target), "it inserts into the open assembly", target);
await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
await waitUntil(async () => /Inserted NEMA 17/.test(await browserDialog().locator(".lib-last").innerText()), { timeout: 20000, message: "the motor to go in" });

step("a 608, twice: one library tab, one configuration");
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("");
await browserDialog().getByRole("navigation", { name: "Library categories" }).getByRole("button", { name: /^Bearings/ }).click();
await family("Ball bearing");
await waitUntil(async () => (await designation()) === "608-2RS", { timeout: 10000, message: "the 608 default" });
await previewDrawn();
await shot(page, "library-browser-bearing");
await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
await waitUntil(async () => /Inserted 608-2RS$/.test(await browserDialog().locator(".lib-last").innerText()), { timeout: 20000, message: "the first 608" });
await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
await waitUntil(async () => /Inserted 608-2RS <2>/.test(await browserDialog().locator(".lib-last").innerText()), { timeout: 20000, message: "the second 608" });
await browserDialog().getByRole("button", { name: "Done", exact: true }).click();
// R5F-26: library Components share one "Standard parts" tab; its menu lists them.
const tabs = await shell.elementTabs(page);
assert(tabs.filter((t) => t.startsWith("Standard parts")).length === 1 && !tabs.some((t) => t.includes("Deep-groove ball bearing")), "the library tabs are one Standard parts tab", tabs);
await page.locator('.tab[data-group="Standard parts"]').click();
const members = await page.getByRole("menuitem").allInnerTexts();
await page.keyboard.press("Escape");
assert(members.filter((t) => t.includes("Deep-groove ball bearing")).length === 1 && members.some((t) => t.includes("NEMA 17 stepper motor")), "one library Component per part, in the group's menu", members);
result.standardParts = members;
let head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const bearingTab = Object.values(head.tabs).find((t) => t.name === "Deep-groove ball bearing");
assert(Object.keys(bearingTab.kind.configurations ?? {}).join() === "608", "the 608 configuration is made once", bearingTab.kind.configurations);

step("the plate, on the motor's face");
await dt.assemblyInsert(page, "Motor plate");
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const asmTab = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const insts = Object.values(asmTab.kind.collections.instances);
const plate = insts.find((i) => i.name.startsWith("Motor plate"));
const motor = insts.find((i) => i.name.startsWith("NEMA 17"));
assert(motor && motor.fixed && motor.source.configuration === "48 mm", "the motor is the fixed first instance, 48 mm", motor);
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "set_entry", tab: asmTab.id, collection: "instances", id: plate.id, value: { ...plate, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 5.5, 0, 0, 0, 1] } } });
await page.waitForTimeout(1500);

step("smart fasteners: a hole's right-click menu, then all four holes from the palette");
await dt.selectInstance(page, "Motor plate");
const hits = await dt.assemblyHits(page, { kind: "body", step: 0.02, from: [0.3, 0.3], to: [0.7, 0.7] }).catch(() => ({}));
const holeHit = Object.values(hits).flat().find((h) => /\.hole\./.test(h.ref) && h.ref.startsWith(plate.id));
if (holeHit) {
  await page.mouse.click(holeHit.x, holeHit.y, { button: "right" });
  const item = page.getByRole("menuitem", { name: /Insert M3 screw in this hole/ });
  assert(await item.waitFor({ timeout: 3000 }).then(() => true, () => false), "a hole's right-click menu offers an M3 screw");
  await page.keyboard.press("Escape");
}
result.holeMenuChecked = !!holeHit;
await dt.selectInstance(page, "Motor plate");
await shell.palette(page, "Insert fasteners in holes");
await page.getByRole("dialog", { name: "Fasteners for holes" }).waitFor();
const holeRow = browserDialog().getByRole("button", { name: /Motor plate · Hole 1/ });
await holeRow.waitFor({ timeout: 20000 });
assert((await holeRow.getAttribute("aria-pressed")) === "true", "the selected plate's holes come first");
assert(/4× M3 clearance → ISO 4762 M3×10/.test(await holeRow.innerText()), "four M3 clearance holes, M3×10 suggested", await holeRow.innerText());
// The motor's tapped holes are threads, not holes to fill with a nut: the plate's screws go into them.
const rowsText = await browserDialog().getByRole("list", { name: "Holes" }).innerText();
assert(!/nut/i.test(rowsText), "no nuts: the screws go into the motor's threads", rowsText);
const why = await browserDialog().locator(".lib-desc").first().innerText();
assert(/5\.5 mm grip \+ 4\.5 mm thread = 10 mm → M3×10/.test(why), "the length comes from the stack", why);
assert((await designation()) === "4× ISO 4762 M3×10", "four ISO 4762 M3×10", await designation());
await shot(page, "library-fasteners");
await browserDialog().getByRole("button", { name: "Insert 4 screws" }).click();
await waitUntil(async () => (await dt.assemblyInstances(page)) >= 8, { timeout: 30000, message: "four screws" });
await waitUntil(async () => /filled/.test(await holeRow.innerText()), { timeout: 10000, message: "the holes to read filled" });
await browserDialog().getByRole("button", { name: "Done", exact: true }).click();
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const asm2 = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const screws = Object.values(asm2.kind.collections.instances).filter((i) => i.name.startsWith("ISO 4762 M3×10"));
assert(screws.length === 4 && screws.every((s) => s.source.configuration === "M3×10"), "4 instances of M3×10", screws.map((s) => s.name));
assert(screws.every((s) => Math.abs(s.transform[11] - 5.5) < 1e-6 && Math.abs(Math.abs(s.transform[3]) - 15.5) < 1e-6 && Math.abs(Math.abs(s.transform[7]) - 15.5) < 1e-6), "heads seated on the plate, on the hole axes", screws.map((s) => s.transform));
// R5F-24: the screws join the plate's link (a rigid group), not a fastened mate each.
const mates = Object.values(asm2.kind.collections.mates ?? {}).filter((m) => m.kind === "fastened");
assert(mates.length === 0, "no fastened mate per screw", mates.length);
const link = Object.values(asm2.kind.collections.groups ?? {}).find((g) => g.instances.includes(plate.id));
assert(link && screws.every((s) => link.instances.includes(s.id)), "the screws join the plate's rigid group", link);
const status = await page.locator(".dt-status, [role=status]").allInnerTexts().catch(() => []);
result.statusAfterScrews = status.filter((t) => /DOF|defined/.test(t));
await page.waitForTimeout(1500);
await shot(page, "library-assembly");
result.instances = await dt.assemblyInstances(page);

step("the BOM: purchased hardware under its designations, grouped and counted");
await shell.addTab(page, "Bill of materials");
await page.locator(".bom-table").waitFor({ timeout: 20000 });
await waitUntil(async () => (await page.locator(".bom-table tbody tr").count()) >= 4, { timeout: 20000, message: "BOM rows" });
const rows = await page.locator(".bom-table tbody tr").evaluateAll((trs) => trs.map((tr) => ({
  // Hardware lines start with screen-reader text "Hardware:" (R5-D F30); the name is what follows.
  name: (tr.querySelector('[data-col="name"]')?.textContent?.trim() ?? "").replace(/^Hardware:\s*/, ""),
  qty: tr.querySelector('[data-col="qty"]')?.textContent?.trim() ?? "",
  purchased: !!tr.querySelector('[data-col="purchased"] input[type="checkbox"]:checked'),
})));
const row = (n) => rows.find((r) => r.name.startsWith(n));
assert(row("ISO 4762 M3×10")?.qty === "4" && row("ISO 4762 M3×10")?.purchased, "4 × ISO 4762 M3×10, purchased", rows);
assert(row("608-2RS")?.qty === "2" && row("608-2RS")?.purchased, "2 × 608-2RS, purchased", rows);
assert(row("NEMA 17 stepper motor (48 mm)")?.qty === "1" && row("NEMA 17 stepper motor (48 mm)")?.purchased, "1 × NEMA 17 (48 mm), purchased", rows);
assert(row("Motor plate") && !row("Motor plate").purchased, "the plate is made in-house", row("Motor plate"));
await shot(page, "library-bom");
result.bom = rows;

step("Component: a GT2 pulley as features from the toolbar");
await shell.openElementTab(page, "Component 1");
const tool = page.locator(".ps-toolbar").getByRole("button", { name: "Standard part", exact: true });
await tool.first().waitFor({ timeout: 20000 });
await tool.first().click();
await browserDialog().waitFor();
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("gt2 pulley");
await waitUntil(async () => /GT2 pulley 20T, 5 mm bore/.test(await designation()), { timeout: 10000, message: "the 20T pulley" });
assert(/Component 1, as features/.test(await browserDialog().getByRole("combobox", { name: "Insert into" }).innerText()), "it inserts into the open Component");
await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
await waitUntil(async () => /Added GT2 pulley/.test(await browserDialog().locator(".lib-last").innerText()), { timeout: 20000, message: "the pulley features" });
await browserDialog().getByRole("button", { name: "Done", exact: true }).click();
await waitUntil(async () => (await page.locator(".studio-tree").innerText()).includes("GT2 pulley 20T, 5 mm bore · Pulley"), { timeout: 20000, message: "the feature in the tree" });
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const ps1 = Object.values(head.tabs).find((t) => t.name === "Component 1");
const regen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: ps1.id });
const vol = regen.bodies?.[0]?.mass?.volume ?? 0;
assert(Math.abs(vol - 2192.52) < 2.2, "the pulley rebuilds exactly (2192.5 mm³)", vol);
await page.waitForTimeout(1000);
await shot(page, "library-partstudio");

// ---------------------------------------------------------------- R6: washers in smart insertion
step("washers: a second plate with open holes, ISO 7089 washers under the heads");
await shell.openElementTab(page, "Assembly 1");
await page.locator(".dt-instances").waitFor({ timeout: 20000 });
await dt.assemblyInsert(page, "Motor plate");
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
let asmNow = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const plate2 = Object.values(asmNow.kind.collections.instances).find((i) => i.name === "Motor plate (2)");
assert(plate2, "a second plate", Object.values(asmNow.kind.collections.instances).map((i) => i.name));
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "set_entry", tab: asmNow.id, collection: "instances", id: plate2.id, value: { ...plate2, transform: [1, 0, 0, 100, 0, 1, 0, 0, 0, 0, 1, 60, 0, 0, 0, 1] } } });
await page.waitForTimeout(1500);
await theme("light");
await dt.selectInstance(page, "Motor plate (2)");
await shell.palette(page, "Insert fasteners in holes");
await page.getByRole("dialog", { name: "Fasteners for holes" }).waitFor();
const hole2 = browserDialog().getByRole("button", { name: /Motor plate \(2\) · Hole 1/ });
await hole2.waitFor({ timeout: 20000 });
await hole2.click();
const washerBox = browserDialog().getByRole("checkbox", { name: /ISO 7089 M3 washer under each head/ });
await washerBox.check();
await waitUntil(async () => /\+ 4× ISO 7089 M3/.test(await designation()), { timeout: 5000, message: "the washers in the designation" });
const why2 = await browserDialog().locator(".lib-desc").first().innerText();
assert(/5\.5 mm grip \+ 0\.5 mm washer \+ 2\.4 mm nut/.test(why2), "the washer is part of the stack", why2);
result.washer = { designation: await designation(), why: why2 };
await shotBoth("library-washers-light");
await browserDialog().getByRole("button", { name: "Insert 4 screws" }).click();
await waitUntil(async () => /filled/.test(await hole2.innerText()), { timeout: 30000, message: "the second plate's holes to read filled" });
await browserDialog().getByRole("button", { name: "Done", exact: true }).click();
await theme("dark");
await dt.selectInstance(page, "Motor plate (2)");
await shell.palette(page, "Insert fasteners in holes");
await hole2.waitFor({ timeout: 20000 });
await hole2.click();
await page.waitForTimeout(300);
await shotBoth("library-washers-dark");
await browserDialog().getByRole("button", { name: "Done", exact: true }).click();
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
asmNow = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const washers = Object.values(asmNow.kind.collections.instances).filter((i) => i.name.startsWith("ISO 7089 M3"));
assert(washers.length === 4 && washers.every((w) => Math.abs(w.transform[11] - 60) < 1e-6 && Math.abs(Math.abs(w.transform[3] - 100) - 15.5) < 1e-6), "four washers on the plate's face, on the hole axes", washers.map((w) => w.transform));
const screws2 = Object.values(asmNow.kind.collections.instances).filter((i) => i.name.startsWith("ISO 4762") && Math.abs(i.transform[11] - 60.5) < 1e-6);
assert(screws2.length === 4, "the heads sit on the washers (0.5 mm up)", screws2.length);

// ---------------------------------------------------------------- R6: a belt round two pulleys
step("belt: two GT2 pulleys on revolute joints, then Belt between pulleys");
await shell.palette(page, "Standard parts");
await browserDialog().waitFor();
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("gt2 pulley");
await waitUntil(async () => /GT2 pulley 20T, 5 mm bore/.test(await designation()), { timeout: 10000, message: "the 20T pulley" });
await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
await waitUntil(async () => /Inserted GT2 pulley 20T/.test(await browserDialog().locator(".lib-last").innerText()), { timeout: 20000, message: "the 20T pulley to go in" });
await pickOption("Teeth", "60T");
await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
await waitUntil(async () => /Inserted GT2 pulley 60T/.test(await browserDialog().locator(".lib-last").innerText()), { timeout: 20000, message: "the 60T pulley to go in" });
await browserDialog().getByRole("button", { name: "Done", exact: true }).click();
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
asmNow = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const pulleys = Object.values(asmNow.kind.collections.instances).filter((i) => i.name.startsWith("GT2 pulley"));
const p20 = pulleys.find((i) => i.name.includes("20T")), p60 = pulleys.find((i) => i.name.includes("60T"));
const motorNow = Object.values(asmNow.kind.collections.instances).find((i) => i.name.startsWith("NEMA 17"));
const place = (x) => [1, 0, 0, x, 0, 1, 0, 150, 0, 0, 1, 0, 0, 0, 0, 1];
const beltOps = [
  { op: "set_entry", tab: asmNow.id, collection: "instances", id: p20.id, value: { ...p20, transform: place(0) } },
  { op: "set_entry", tab: asmNow.id, collection: "instances", id: p60.id, value: { ...p60, transform: place(80) } },
];
// Each pulley turns on a revolute joint to the fixed motor, its connectors where the pulley is (nothing moves).
for (const [k, p, x] of [[1, p20, 0], [2, p60, 80]]) {
  beltOps.push(
    { op: "set_entry", tab: asmNow.id, collection: "connectors", id: `cbp${k}`, value: { id: `cbp${k}`, instance: p.id, origin: [0, 0, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
    { op: "set_entry", tab: asmNow.id, collection: "connectors", id: `cbm${k}`, value: { id: `cbm${k}`, instance: motorNow.id, origin: [x, 150, 0], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
    { op: "set_entry", tab: asmNow.id, collection: "mates", id: `mbelt${k}`, value: { id: `mbelt${k}`, name: `Pulley ${k} axle`, kind: "revolute", a: `cbm${k}`, b: `cbp${k}`, offset: [0, 0, 0], angle_offset: 0, flip: false, limits: [], suppressed: false } },
  );
}
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "batch", ops: beltOps } });
await page.waitForTimeout(1500);
const beltDlg = page.getByRole("dialog", { name: "Belt between pulleys" });
/** Selects both pulleys and opens Belt between pulleys from the palette. */
const openBelt = async () => {
  await dt.selectInstance(page, "GT2 pulley 20T");
  await page.locator(".dt-instances .list-row").filter({ hasText: "GT2 pulley 60T" }).first().click({ modifiers: ["Control"] });
  await shell.palette(page, "Belt between pulleys");
  await beltDlg.waitFor({ timeout: 10000 });
};
// The dialog in the light theme first (a modal covers the header's theme menu), then in dark, where the run goes on.
await theme("light");
await openBelt();
await beltDlg.getByRole("checkbox", { name: /Teeth on the inside/ }).check();
await waitUntil(() => beltDlg.getByRole("checkbox", { name: /Teeth on the inside/ }).isChecked(), { timeout: 3000, message: "teeth ticked" });
await page.waitForTimeout(300);
await shotBoth("library-belt-dialog-light");
await beltDlg.getByRole("button", { name: "Cancel" }).click();
await beltDlg.waitFor({ state: "detached" });
await theme("dark");
await openBelt();
const facts = (await beltDlg.locator(".lib-belt-facts").innerText()).replace(/\s+/g, " ");
assert(/Centres 80 mm/.test(facts) && /20T/.test(facts) && /60T/.test(facts), "the belt reads both pulleys and their centre distance", facts);
const beltLen = Number(await beltDlg.locator("[data-belt-length]").getAttribute("data-belt-length"));
// Open-belt pitch length round pitch radii 20/π and 60/π, 80 mm apart: 242.03 mm, so 242 mm (121 teeth).
const ra = 20 / Math.PI, rb = 60 / Math.PI, ang = Math.asin((rb - ra) / 80);
assert(beltLen === 2 * Math.round((2 * 80 * Math.cos(ang) + Math.PI * (ra + rb) + 2 * ang * (rb - ra)) / 2), "the length runs exactly round the pulleys, in whole teeth", beltLen);
assert(await beltDlg.getByRole("checkbox", { name: /Teeth on the inside/ }).isChecked(), "the teeth choice is remembered");
const together = beltDlg.getByRole("checkbox", { name: /The pulleys turn together/ });
assert(await together.isChecked() && await together.isEnabled(), "the pulleys' revolute joints can be coupled");
await page.waitForTimeout(300);
await shotBoth("library-belt-dialog-dark");
await beltDlg.getByRole("button", { name: "Insert belt" }).click();
await beltDlg.waitFor({ state: "detached", timeout: 10000 });
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
asmNow = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const belt = Object.values(asmNow.kind.collections.instances).find((i) => i.name.startsWith("GT2 closed belt"));
assert(belt && /80 mm centres · 20T\/60T · toothed/.test(belt.source.configuration), "a toothed belt with the exact centre distance", belt?.source);
assert(Math.abs(belt.transform[3]) < 1e-6 && Math.abs(belt.transform[7] - 150) < 1e-6 && Math.abs(belt.transform[11] - 8.5) < 1e-6, "on pulley 1's axis, 0.5 mm into its running section", belt.transform);
const rel = Object.values(asmNow.kind.collections.relations ?? {}).find((r) => r.kind.type === "belt");
assert(rel && rel.mate_a === "mbelt1" && rel.mate_b === "mbelt2" && rel.kind.teeth.join() === "20,60", "a Belt relation couples the pulleys by their teeth", rel);
await waitUntil(async () => !!(await page.locator(`.dt-instances [data-instance="${belt.id}"]`).getAttribute("data-box").catch(() => null)), { timeout: 90000, message: "the toothed belt to rebuild" }).catch(() => {});
result.belt = { configuration: belt.source.configuration, box: await page.locator(`.dt-instances [data-instance="${belt.id}"]`).getAttribute("data-box").catch(() => null), length: beltLen };
await dt.selectInstance(page, "GT2 closed belt");
await page.keyboard.press("f").catch(() => {});
await page.waitForTimeout(1200);
await shot(page, "library-belt-assembly");

// ---------------------------------------------------------------- R6: a part from a shared library document
step("linked: a shared library document, versions V1 and V2");
const detail = await api(page, "GET", `/documents/${docId}`);
const lib = await api(page, "POST", "/documents", { project_id: detail.project_id, name: "Shared library", template: "blank" });
const BLOCK = (x) => `const params = [];\nfunction feature(p) {\n  return cube([${x}, 10, 5]);\n}`;
const blockTab = {
  id: "psblock", name: "Spacers", order: "V",
  kind: {
    type: "part_studio", variables: {},
    features: { fblk: { id: "fblk", name: "Spacer", order: "V", kind: "script", suppressed: false, params: { source: { t: "text", v: BLOCK(20) }, values: { t: "json", v: {} }, operation: { t: "choice", v: "new" } } } },
    collections: { parts: { fblk: { name: "Spacer block" } } },
  },
};
await api(page, "POST", `/documents/${lib.id}/branches/main/ops`, { op: { op: "create_tab", tab: blockTab } });
const v1 = await api(page, "POST", `/documents/${lib.id}/versions`, { name: "V1" });
await api(page, "POST", `/documents/${lib.id}/branches/main/ops`, { op: { op: "set_param", tab: "psblock", feature: "fblk", key: "source", value: { t: "text", v: BLOCK(30) } } });
const v2 = await api(page, "POST", `/documents/${lib.id}/versions`, { name: "V2" });

step("linked: Insert from another document, pinned to V1");
await shell.palette(page, "Insert from another document");
const linkDlg = page.getByRole("dialog", { name: "Insert from another document" });
await linkDlg.waitFor({ timeout: 10000 });
await linkDlg.getByRole("button", { name: /Shared library/ }).first().click();
const verSel = linkDlg.getByRole("combobox", { name: "Version", exact: true });
await waitUntil(async () => /V2 \(latest\)/.test(await verSel.innerText()), { timeout: 15000, message: "the latest version chosen by default" });
await verSel.click();
await page.getByRole("option", { name: "V1", exact: true }).click();
const partBtn = linkDlg.getByRole("button", { name: /Spacer block/ }).first();
await partBtn.waitFor({ timeout: 60000 });
await partBtn.click();
await waitUntil(async () => /20 × 10 × 5 mm/.test(await linkDlg.locator(".lib-desc").first().innerText()), { timeout: 10000, message: "V1's 20 mm spacer" });
await linkDlg.getByRole("button", { name: "Insert", exact: true }).click();
const linkedRow = linkDlg.locator('[data-linked-doc="Shared library"]');
await linkedRow.waitFor({ timeout: 10000 });
assert((await linkedRow.getAttribute("data-linked-version")) === v1.id, "the instance pins V1", await linkedRow.getAttribute("data-linked-version"));
await page.waitForTimeout(300);
await shotBoth("library-linked-dialog-dark");
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
asmNow = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const spacer = Object.values(asmNow.kind.collections.instances).find((i) => i.name.startsWith("Spacer block"));
assert(spacer && spacer.source.document === lib.id && spacer.source.version === v1.id && spacer.source.document_name === "Shared library", "a linked instance: the library document, V1", spacer?.source);
const spacerBox = async () => (await page.locator(`.dt-instances [data-instance="${spacer.id}"]`).getAttribute("data-box").catch(() => null)) ?? "";
const spanX = (b) => { const v = b.split(",").map(Number); return Math.round((v[3] - v[0]) * 10) / 10; };
await waitUntil(async () => spanX(await spacerBox()) === 20, { timeout: 60000, message: "V1's spacer (20 mm) in the view" });

step("linked: Update to latest moves it to V2");
await linkedRow.getByRole("button", { name: "Update to latest" }).click();
await waitUntil(async () => (await linkedRow.getAttribute("data-linked-version")) === v2.id, { timeout: 10000, message: "V2 pinned" });
await waitUntil(async () => spanX(await spacerBox()) === 30, { timeout: 60000, message: "V2's spacer (30 mm) in the view" });
await page.waitForTimeout(300);
await shot(page, "library-linked-dialog-updated");
await linkDlg.getByRole("button", { name: "Done", exact: true }).click();
await theme("light");
await dt.selectInstance(page, "Spacer block");
await shell.palette(page, "Insert from another document");
await linkDlg.waitFor({ timeout: 10000 });
await linkDlg.getByRole("button", { name: /Shared library/ }).first().click();
await linkDlg.getByRole("button", { name: /Spacer block/ }).first().waitFor({ timeout: 60000 });
await page.waitForTimeout(300);
await shotBoth("library-linked-dialog-light");
await linkDlg.getByRole("button", { name: "Done", exact: true }).click();
await theme("dark");
result.linked = { v1: v1.id, v2: v2.id, box: await spacerBox() };
await dt.selectInstance(page, "Spacer block");
await page.waitForTimeout(800);
await shot(page, "library-linked-assembly");

step("linked: someone who can read the assembly but not the library is told, and the rest still shows");
// The library document answers Bob 404 (the server never says a document it hides exists); the browser logs that.
const bob = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
watch(bob, { label: "bob", allowConsole: [/status of 404/] });
const bobUser = await shell.register(bob, url, { name: "Bob Builder", prefix: "libbob" });
await api(page, "PUT", `/documents/${docId}/permissions`, { email: bobUser.email, role: "viewer" });
await shell.openDocument(bob, url, docId);
await shell.waitLive(bob);
await shell.openElementTab(bob, "Assembly 1");
const denied = bob.locator(".ui-toast, [role=status], [role=alert]").filter({ hasText: /You don't have access to “Shared library”/ }).first();
assert(await denied.waitFor({ timeout: 60000 }).then(() => true, () => false), "Bob is told he cannot read the library document");
await shot(bob, "library-linked-no-access");
// Every other instance is placed (the list renders the rows on screen; the canvas says when all but hidden ones are).
const others = Object.keys(asmNow.kind.collections.instances).length - 1;
await waitUntil(async () => (await bob.locator(".dt-instances [data-box]").count()) >= Math.min(others, await bob.locator(".dt-instances [data-instance]").count() - 1), { timeout: 120000, message: "the other parts placed for Bob" });
const bobSpacer = await bob.locator(`.dt-instances [data-instance="${spacer.id}"]`).getAttribute("data-box").catch(() => null);
assert(!bobSpacer, "the linked spacer is not shown to Bob", bobSpacer);
await bob.waitForTimeout(1500);
await shot(bob, "library-linked-no-access-placed");

step("the STS3215 as the reference servo: 45.4 × 24.8 × 39.6 mm, its holes, its horns");
await shell.openElementTab(page, "Assembly 1");
await shell.palette(page, "Standard parts");
await browserDialog().waitFor();
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("sts3215");
await waitUntil(async () => /Feetech STS3215 servo/.test(await designation()), { timeout: 10000, message: "the STS3215" });
await previewDrawn();
await shot(page, "library-sts3215");
await browserDialog().getByRole("button", { name: "Insert", exact: true }).click();
await waitUntil(async () => /Inserted Feetech STS3215/.test(await browserDialog().locator(".lib-last").innerText()), { timeout: 30000, message: "the servo to go in" });
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("pan head");
await waitUntil(async () => /ISO 7045 M3×6/.test(await designation()), { timeout: 10000, message: "the ISO 7045 M3×6 default" });
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("1-42");
await waitUntil(async () => /#1-42×3\/16"/.test(await designation()), { timeout: 10000, message: "the #1-42 thread-forming screw" });
await browserDialog().getByRole("textbox", { name: "Search standard parts" }).fill("hex spacer");
await waitUntil(async () => /Hex spacer M2\.5×6 FF/.test(await designation()), { timeout: 10000, message: "the M2.5 spacer" });
await browserDialog().getByRole("button", { name: "Done", exact: true }).click();
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const servoTab = Object.values(head.tabs).find((t) => t.kind.collections?.library?.meta?.family === "servo");
const sregen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: servoTab.id });
const pos = sregen.bodies?.[0]?.positions;
result.servoHoles = (sregen.holes ?? []).length;
assert((sregen.holes ?? []).length === 8 && Object.values(sregen.features ?? {}).every((f) => f.status === "ok"), "the servo's eight Ø1.5 screw pilots, every feature ok", sregen.holes?.length);
assert(servoTab.kind.collections.library.holes && Object.keys(servoTab.kind.collections.library.holes).length === 2, "its pilots are known thread-forming holes in the library tab", servoTab.kind.collections.library);
result.servoPositions = typeof pos;

step("Servo mount: a horn plate cut into a bracket on the selected face");
const BRACKET = `const params = [];
function feature(p) { return translate([-35, -25, -12], cube([70, 50, 12])); }`;
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "create_tab", tab: {
  id: "psbracket", name: "Bracket", order: "Z",
  kind: { type: "part_studio", variables: {}, features: { fblock: { id: "fblock", name: "Block", order: "V", kind: "script", suppressed: false, params: { source: { t: "text", v: BRACKET }, values: { t: "json", v: {} }, operation: { t: "choice", v: "new" } } } }, collections: { parts: { fblock: { name: "Bracket", material: "PLA" } } } },
} } });
await shell.openElementTab(page, "Bracket");
await page.locator(".studio-view canvas").first().waitFor({ timeout: 20000 });
await page.waitForTimeout(1500);
const ps = await import("./lib/partstudio.mjs");
const at = await ps.findFace(page, /^Planar face|face/i, [0, 0], 200, 20);
assert(at, "a face of the bracket under the pointer");
const cbox = await page.locator(".studio-view canvas").first().boundingBox();
await page.mouse.click(cbox.x + cbox.width / 2 + at[0], cbox.y + cbox.height / 2 + at[1]);
await page.waitForTimeout(300);
await shell.palette(page, "Servo mount");
const mountDlg = page.getByRole("dialog", { name: "Servo mount" });
await mountDlg.waitFor({ timeout: 10000 });
const picked = await mountDlg.locator(".lib-mount-picks").getAttribute("data-face");
assert(/^face:/.test(picked ?? ""), "the selected face is the mount's face", picked);
await mountDlg.getByRole("radio", { name: "Horn plate" }).click().catch(async () => mountDlg.getByRole("button", { name: "Horn plate" }).click());
await shot(page, "library-servo-mount");
await mountDlg.getByRole("button", { name: "Add mount" }).click();
await waitUntil(async () => (await page.locator(".tree").innerText()).includes("Servo mount (Feetech STS3215, horn plate)"), { timeout: 20000, message: "the mount feature in the tree" });
head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const bracket = Object.values(head.tabs).find((t) => t.name === "Bracket");
const mregen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: bracket.id });
const mountF = Object.values(bracket.kind.features).find((f) => f.name.startsWith("Servo mount"));
const mvol = mregen.bodies?.[0]?.mass?.volume ?? 0;
assert(mregen.features?.[mountF.id]?.status === "ok" && mvol < 70 * 50 * 12 - 100, "the mount cuts the bracket", { status: mregen.features?.[mountF.id], mvol });
result.mountVolume = mvol;
await page.waitForTimeout(1000);
await shot(page, "library-servo-mount-cut");

await finish(browser, result);
