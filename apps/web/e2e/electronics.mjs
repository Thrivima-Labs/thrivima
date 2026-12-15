// @e2e-modes: server
// @e2e-timeout: 300
// E2E (electronics): a PCB into the mechanical design, through the UI.
// Server mode: in a new document with an Assembly tab, the "Board & enclosure" panel imports the synthetic board
// (outline DXF + JSON sidecar: 60 x 40 mm, four mounting holes, four connectors), generates the enclosure (an
// ordinary Component of planes, sketches and extrudes), and the script asserts the part count (board + base + lid),
// that every connector got an aperture (each on the wall it faces), that the clearance checks are clean and the
// assembly's interference check finds nothing; then the lid and the west wall go out as DXF with a cut list, which the
// script parses. A newer file of the same name makes the board's source show as moved.
// Screenshots: the panel at each step, the enclosure in the 3D view, and the lid and west-wall DXFs drawn.
// Usage: node e2e/electronics.mjs [url] [outDir]
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { api, args, assert, evaluateSettled, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url, out } = args();
const { browser, page } = await launch();
const result = {};
const server = await shell.serverMode(url);
result.mode = server ? "server" : "local";
if (!server) {
  assert(true, "needs a server: nothing to run in local mode");
  await finish(browser, result);
}

const here = dirname(fileURLToPath(import.meta.url));

/** The synthetic board's outline as ASCII DXF: a 60 x 40 rectangle and four 3.2 mm circles (the mounting holes). */
function outlineDxf(w = 60, h = 40) {
  const pair = (c, v) => `${c}\n${v}\n`;
  const line = (a, b) => pair(0, "LINE") + pair(8, "0") + pair(10, a[0]) + pair(20, a[1]) + pair(11, b[0]) + pair(21, b[1]);
  const circle = (c, r) => pair(0, "CIRCLE") + pair(8, "0") + pair(10, c[0]) + pair(20, c[1]) + pair(40, r);
  const pts = [[0, 0], [w, 0], [w, h], [0, h]];
  let e = pts.map((p, i) => line(p, pts[(i + 1) % 4])).join("");
  for (const c of [[3.5, 3.5], [w - 3.5, 3.5], [3.5, h - 3.5], [w - 3.5, h - 3.5]]) e += circle(c, 1.6);
  return pair(0, "SECTION") + pair(2, "ENTITIES") + e + pair(0, "ENDSEC") + pair(0, "EOF");
}

const sidecar = JSON.parse(readFileSync(join(here, "../../../crates/gc-electronics/tests/synthetic-board.json"), "utf8"));
// The outline and the mounting holes come from the DXF; the sidecar keeps the connectors and the heights.
delete sidecar.outline;
delete sidecar.mounting_holes;
const dxfPath = join(out, "synthetic-board.dxf");
const jsonPath = join(out, "synthetic-board.json");
writeFileSync(dxfPath, outlineDxf());
writeFileSync(jsonPath, JSON.stringify(sidecar, null, 2));

step("a document with an assembly");
await shell.register(page, url, { prefix: "electronics" });
const doc = await shell.newDocument(page);
await shell.waitLive(page);
await shell.addTab(page, "Assembly");
await page.getByRole("region", { name: /Assembly/ }).first().waitFor({ timeout: 20000 }).catch(() => {});

const panel = () => page.getByTestId("enclosure-panel");
const section = async (name) => {
  await panel().getByRole("radio", { name, exact: true }).click();
};

// The empty assembly offers "Insert part" first; close it, then open the panel from the toolbar.
await page.keyboard.press("Escape");
const openPanel = async () => {
  if (await panel().isVisible().catch(() => false)) return;
  await page.getByRole("button", { name: "Board & enclosure", exact: true }).click();
  await panel().waitFor({ timeout: 20000 });
};
step("open Board & enclosure");
await openPanel();
await panel().waitFor({ timeout: 20000 });
await shot(page, "01-panel-empty");

step("import the board: outline DXF + sidecar");
await panel().getByLabel("Outline DXF").setInputFiles(dxfPath);
await panel().getByLabel("Sidecar JSON").setInputFiles(jsonPath);
await panel().getByLabel("Board name").fill("Synthetic board");
await panel().getByRole("button", { name: "Check", exact: true }).click();
await panel().getByTestId("import-result").waitFor();
assert((await panel().getByTestId("import-result").innerText()).includes("Checked (nothing saved)"), "the dry run saves nothing", await panel().getByTestId("import-result").innerText());
await panel().getByRole("button", { name: "Import board" }).click();
const row = panel().locator("[data-board]");
await row.waitFor({ timeout: 30000 });
const rowText = await row.innerText();
assert(/4 connectors/.test(rowText) && /4 mounting holes/.test(rowText), "the board is listed with 4 connectors and 4 mounting holes", rowText);
assert(/60 mm × 40 mm × 1.6 mm/.test(rowText), "its size is the outline's", rowText);
await shot(page, "02-board-imported");

step("generate the enclosure");
await section("Enclosure");
await panel().getByRole("button", { name: "Generate enclosure" }).click();
await panel().getByTestId("generate-summary").waitFor({ timeout: 60000 });
const summary = await panel().getByTestId("generate-summary").innerText();
assert(/^Built: 2 parts, \d+ features, 4 openings cut\./.test(summary), "two parts and four openings are built", summary);
const apertures = panel().locator("[data-aperture]");
assert((await apertures.count()) === 4, "every connector (4) got an aperture", await apertures.count());
assert((await panel().locator('[data-aperture][data-status="ok"]').count()) === 4, "none is blocked or off the board");
const walls = await apertures.evaluateAll((els) => els.map((e) => [e.getAttribute("data-aperture"), e.querySelector(".enc-item-sub")?.textContent?.split(" · ")[0]]));
assert(JSON.stringify(walls) === JSON.stringify([["usb", "west wall"], ["rj45", "east wall"], ["dc", "south wall"], ["led", "north wall"]]), "each opening is on the wall its connector faces", walls);
await panel().getByText("Features created").click();
const features = await panel().getByTestId("feature-table").locator("tbody tr").allInnerTexts();
assert(features.length > 20 && features.some((f) => /Pilot holes/.test(f)) && features.some((f) => /Screw bosses/.test(f)), "the feature list says what was created", features.length);
assert(features.every((f) => /\((plane|sketch|extrude)\)/.test(f)), "only planes, sketches and extrudes: an ordinary feature tree");
await shot(page, "03-enclosure-generated");

step("the document: a Component of ordinary features, three instances, two parts");
const head = await api(page, "GET", `/documents/${doc}/branches/main`);
const tabs = Object.values(head.doc.tabs);
const studio = tabs.find((t) => t.id === "enclosure");
assert(studio?.kind.type === "part_studio" && Object.keys(studio.kind.features).length > 20, "an Enclosure Component exists");
assert(Object.values(studio.kind.features).every((f) => ["plane", "sketch", "extrude"].includes(f.kind)), "its features are all planes, sketches and extrudes");
const asm = tabs.find((t) => t.kind.type === "assembly");
const instances = Object.values(asm.kind.collections.instances);
assert(instances.length === 3, "the assembly has the board, the base and the lid", instances.map((i) => i.name));
const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: "enclosure" });
assert(regen.bodies.length === 2, "the enclosure Component rebuilds to two parts", regen.bodies.length);
assert(Object.values(regen.features).every((f) => f.status === "ok"), "every feature rebuilds");

step("checks: clearances and interference");
await section("Checks");
await panel().getByRole("button", { name: "Check clearances" }).click();
await panel().getByTestId("check-result").waitFor();
assert((await panel().getByTestId("check-result").innerText()).includes("No clearance violations"), "no component is too close to a wall or the lid", await panel().getByTestId("check-result").innerText());
await shot(page, "04-checks");
await panel().getByRole("button", { name: "Check interference" }).click();
const clash = page.getByRole("dialog", { name: "Interference" });
await clash.waitFor({ timeout: 30000 });
await clash.getByText(/No clashes/).waitFor({ timeout: 60000 });
assert(true, "the board does not interfere with the enclosure (the assembly's interference check)");
await shot(page, "05-interference");
await clash.getByRole("button", { name: /Cancel|Close/ }).first().click().catch(() => {});

step("panel export: the lid");
await openPanel();
await section("Panel");
const downloads = [];
page.on("download", async (d) => {
  const path = join(out, d.suggestedFilename());
  await d.saveAs(path);
  downloads.push(path);
});
await panel().getByLabel("Panel", { exact: true }).selectOption("lid");
await panel().getByRole("button", { name: "Download DXF and cut list" }).click();
await waitUntil(() => downloads.length >= 2, { message: "the DXF and the cut list to download" });
const lidDxf = downloads.find((f) => f.endsWith("lid.dxf"));
const lidCsv = downloads.find((f) => f.endsWith("lid-cut-list.csv"));
const dxfText = readFileSync(lidDxf, "utf8");
const countOf = (t, kind) => (t.match(new RegExp(`^0\\n${kind}$`, "gm")) ?? []).length;
assert(countOf(dxfText, "CIRCLE") === 4, "the lid DXF has four screw holes", countOf(dxfText, "CIRCLE"));
assert(countOf(dxfText, "LINE") === 4 && dxfText.includes("EOF"), "and the outline as four lines", countOf(dxfText, "LINE"));
const csv = readFileSync(lidCsv, "utf8").trim().split("\n");
assert(csv[0].startsWith("panel,item,feature") && csv.length === 6 && csv.slice(1).some((r) => r.includes("hole 1")), "the cut list names the outline and the four holes", csv);
await panel().getByTestId("panel-result").waitFor();
await shot(page, "06-panel-lid");

step("panel export: the west wall (the USB-C opening)");
await panel().getByLabel("Panel", { exact: true }).selectOption("west");
await panel().getByRole("button", { name: "Show cut list" }).click();
await panel().getByTestId("cut-list").getByText("USB-C").waitFor();
const westRows = await panel().getByTestId("cut-list").locator("tbody tr").allInnerTexts();
assert(westRows.length === 2 && /USB-C\s+rect/.test(westRows[1]), "the west wall panel is the outline and the USB-C opening", westRows);
await panel().getByRole("button", { name: "Download DXF and cut list" }).click();
await waitUntil(() => downloads.some((f) => f.endsWith("west.dxf")), { message: "the west wall DXF" });
const westDxf = readFileSync(downloads.find((f) => f.endsWith("west.dxf")), "utf8");
assert(countOf(westDxf, "LINE") === 8 && westDxf.includes("LABELS"), "the wall DXF is the outline and one opening, labelled", countOf(westDxf, "LINE"));
await shot(page, "07-panel-west");

step("the panels as drawn (from the DXF files)");
const svgOf = (dxf) => {
  const g = dxf.split("\n").map((s) => s.trim());
  const shapes = [];
  for (let i = 0; i < g.length - 1; i += 2) {
    if (g[i] !== "0") continue;
    const kind = g[i + 1];
    if (kind !== "LINE" && kind !== "CIRCLE") continue;
    const v = {};
    for (let j = i + 2; j < g.length - 1 && g[j] !== "0"; j += 2) v[g[j]] = parseFloat(g[j + 1]);
    shapes.push([kind, v]);
  }
  const xs = shapes.flatMap(([k, v]) => (k === "LINE" ? [v[10], v[11]] : [v[10] - v[40], v[10] + v[40]]));
  const ys = shapes.flatMap(([k, v]) => (k === "LINE" ? [v[20], v[21]] : [v[20] - v[40], v[20] + v[40]]));
  const [x0, x1, y0, y1] = [Math.min(...xs) - 4, Math.max(...xs) + 4, Math.min(...ys) - 4, Math.max(...ys) + 4];
  const body = shapes.map(([k, v]) => (k === "LINE" ? `<line x1="${v[10]}" y1="${-v[20]}" x2="${v[11]}" y2="${-v[21]}"/>` : `<circle cx="${v[10]}" cy="${-v[20]}" r="${v[40]}"/>`)).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${Math.round(720 * (y1 - y0) / (x1 - x0))}" viewBox="${x0} ${-y1} ${x1 - x0} ${y1 - y0}" style="background:#fff"><g fill="none" stroke="#c00" stroke-width="0.3">${body}</g></svg>`;
};
const draw = await browser.newPage({ viewport: { width: 760, height: 560 } });
for (const [name, text, title] of [["panel-lid-dxf", dxfText, "Lid, from above: outline and 4 screw holes (mm)"], ["panel-west-dxf", westDxf, "West wall, from outside: outline and the USB-C opening (mm)"]]) {
  await draw.setContent(`<body style="margin:10px;background:#fff;font:14px sans-serif;color:#333"><div style="margin-bottom:8px">${title}</div>${svgOf(text)}</body>`);
  await draw.screenshot({ path: join(out, `${name}.png`) });
}
await draw.close();

step("the enclosure in the 3D view");
await panel().getByRole("button", { name: /Cancel|Close/ }).first().click().catch(() => page.keyboard.press("Escape"));
await page.waitForTimeout(1200);
await page.keyboard.press("f").catch(() => {});
await page.waitForTimeout(1200);
await shot(page, "08-enclosure-3d");
// Lid hidden: the base with its openings, and the board inside.
await page.locator("li", { hasText: "Enclosure lid" }).first().getByRole("button").first().click().catch(() => {});
await page.waitForTimeout(800);
await shot(page, "08b-enclosure-lid-hidden");

step("a newer file of the same name: the board's source moved");
await page.evaluate(async ([d, text]) => {
  await fetch(`/api/documents/${d}/blobs`, { method: "POST", credentials: "include", headers: { "x-filename": "synthetic-board.dxf", "content-type": "application/octet-stream" }, body: text });
}, [doc, outlineDxf(62, 40)]);
await openPanel();
await section("Enclosure");
await section("Board");
await panel().getByTestId("source-moved").waitFor({ timeout: 15000 });
assert(/synthetic-board\.dxf has a newer version/.test(await panel().getByTestId("source-moved").innerText()), "the moved source is named", await panel().getByTestId("source-moved").innerText());
await shot(page, "09-source-moved");

await finish(browser, result);
