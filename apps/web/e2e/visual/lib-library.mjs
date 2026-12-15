// Visual set for R5-E, the standard parts library, both themes:
//   01 the browser on a NEMA 17 (48 mm), inserting into an assembly,
//   02 the browser on fasteners: a plate's four M3 holes on the motor,
//   03 the assembly with the motor, two 608s, the plate and its four M3×10,
//   04 the BOM's hardware lines,
//   05 (with --local <url>) the browser in local mode, adding an OpenSCAD tab.
//
//   node e2e/visual/lib-library.mjs <server url> <out> [--local <url>] [--themes dark,light] [--sizes 1440x900,1024x768]
import { api, step, waitUntil } from "../lib/common.mjs";
import * as dt from "../lib/datatabs.mjs";
import * as shell from "../lib/shell.mjs";
import { capture, finishVisual, forEachSize, forEachTheme, launchVisual, visualArgs } from "./common.mjs";

const argv = process.argv.slice(2);
const li = argv.indexOf("--local");
const localUrl = li >= 0 ? argv[li + 1] : null;
const rest = argv.filter((a, i) => a !== "--local" && argv[i - 1] !== "--local");
const { url, themes, sizes } = visualArgs({}, rest);
const { browser, page } = await launchVisual({ size: sizes[0] });
const settle = (ms = 400) => page.waitForTimeout(ms);
const dialog = () => page.getByRole("dialog", { name: /Standard parts|Fasteners for holes/ });
const away = async () => {
  await page.mouse.move(5, page.viewportSize().height / 2);
  await settle(300);
};
const shot = (nn, name) => capture(page, nn, name, { timeout: 120000 });
const exactly = (name) => new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);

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
      fpts: { id: "fpts", name: "Hole centres", order: "W", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: { points: [[15.5, 15.5], [-15.5, 15.5], [-15.5, -15.5], [15.5, -15.5]].map(([x, y], i) => ({ id: `p${i + 1}`, x, y, fixed: true })), entities: [], constraints: [] } }, construction: { t: "json", v: [] } } },
      fhole: { id: "fhole", name: "Hole 1", order: "X", kind: "hole", suppressed: false, params: { points: { t: "refs", v: ["spoint:fpts:p1", "spoint:fpts:p2", "spoint:fpts:p3", "spoint:fpts:p4"] }, type: { t: "choice", v: "clearance" }, size: { t: "text", v: "M3" }, end: { t: "choice", v: "through_all" } } },
    },
    collections: { parts: { fplate: { name: "Motor plate", material: "Aluminium 6061" } } },
  },
};

async function openParts() {
  const panel = page.locator(".dt-insert");
  // An empty assembly opens Insert by itself as the tab appears: a click on Insert then would close it.
  if (!(await panel.first().waitFor({ timeout: 2000 }).then(() => true, () => false))) await page.getByRole("toolbar").getByRole("button", { name: "Insert", exact: true }).first().click();
  await panel.getByRole("button", { name: "Standard parts…" }).click();
  await dialog().waitFor();
}
async function insertNamed(query, wanted) {
  await dialog().getByRole("textbox", { name: "Search standard parts" }).fill(query);
  await waitUntil(async () => (await dialog().locator(".lib-designation").innerText()) === wanted, { timeout: 15000, message: wanted });
  await dialog().getByRole("button", { name: "Insert", exact: true }).click();
  await waitUntil(async () => (await dialog().locator(".lib-last").innerText()).startsWith("Inserted"), { timeout: 20000, message: `${wanted} inserted` });
}

step("set up: a motor, two 608s and a holed plate on the motor");
await shell.register(page, url);
const docId = await shell.newDocument(page);
await page.keyboard.press("Escape");
await shell.waitLive(page);
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "create_tab", tab: plateTab } });
await shell.addTab(page, "Assembly");
await waitUntil(async () => /Assembly/.test(await shell.activeElementTab(page)), { timeout: 15000, message: "the assembly" });
await openParts();
await insertNamed("nema 17", "NEMA 17 stepper motor (48 mm)");
await insertNamed("608", "608-2RS");
await insertNamed("608", "608-2RS");
await dialog().getByRole("button", { name: "Done" }).click();
await dt.assemblyInsert(page, "Motor plate");
let head = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const asm = Object.values(head.tabs).find((t) => t.kind.type === "assembly");
const plate = Object.values(asm.kind.collections.instances).find((i) => i.name.startsWith("Motor plate"));
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "set_entry", tab: asm.id, collection: "instances", id: plate.id, value: { ...plate, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 5.5, 0, 0, 0, 1] } } });
await settle(1500);

await forEachTheme(page, themes, async () => {
  await forEachSize(page, sizes, async () => {
    step("01 the browser on a NEMA 17");
    await shell.openElementTab(page, "Assembly 1");
    await settle(800);
    await openParts();
    await dialog().getByRole("textbox", { name: "Search standard parts" }).fill("nema 17");
    await dialog().locator(".lib-preview img").waitFor({ timeout: 60000 });
    await away();
    await shot(1, "library-browser");
    await page.keyboard.press("Escape");

    step("02 fasteners for the plate's holes");
    await page.keyboard.press("Control+k");
    await page.getByPlaceholder("Type a command…").fill("Insert fasteners in holes");
    await page.keyboard.press("Enter");
    await dialog().getByRole("button", { name: /Motor plate · Hole 1/ }).waitFor({ timeout: 30000 });
    await away();
    await shot(2, "library-fasteners");
    await page.keyboard.press("Escape");
  });
});

step("the four screws, once");
await page.keyboard.press("Control+k");
await page.getByPlaceholder("Type a command…").fill("Insert fasteners in holes");
await page.keyboard.press("Enter");
await dialog().getByRole("button", { name: /Motor plate · Hole 1/ }).click();
await dialog().getByRole("button", { name: "Insert 4 screws" }).click();
await waitUntil(async () => /filled/.test(await dialog().getByRole("button", { name: /Motor plate · Hole 1/ }).innerText()), { timeout: 30000, message: "the screws" });
await dialog().getByRole("button", { name: "Done" }).click();
await shell.addTab(page, "Bill of materials");
await page.locator(".bom-table").waitFor({ timeout: 20000 });

await forEachTheme(page, themes, async () => {
  await forEachSize(page, sizes, async () => {
    step("03 the assembly with its hardware");
    await shell.openElementTab(page, exactly("Assembly 1"));
    await settle(2500);
    await page.locator(".dt-asm-canvas, .studio-view").first().click({ position: { x: 30, y: 30 } }).catch(() => {});
    await page.keyboard.press("f").catch(() => {});
    await settle(1200);
    await away();
    await shot(3, "library-assembly");
    step("04 the BOM");
    await shell.openElementTab(page, "BOM 1");
    await waitUntil(async () => (await page.locator(".bom-table tbody tr").count()) >= 4, { timeout: 20000, message: "BOM rows" });
    await away();
    await shot(4, "library-bom");
  });
});

if (localUrl) {
  step("05 local mode");
  await shell.freshLocal(page, localUrl);
  await shell.newFromSample(page);
  await forEachTheme(page, themes, async () => {
    await forEachSize(page, sizes, async () => {
      await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
      await page.getByRole("menuitem", { name: /Standard part/ }).click();
      await dialog().waitFor();
      await dialog().getByRole("navigation", { name: "Library categories" }).getByRole("button", { name: /^Pulleys/ }).click();
      await dialog().getByRole("button", { name: /^GT2 pulley/ }).click();
      await dialog().locator(".lib-preview img").waitFor({ timeout: 60000 });
      await away();
      await shot(5, "library-local");
      await page.keyboard.press("Escape");
    });
  });
}

await finishVisual(browser);
