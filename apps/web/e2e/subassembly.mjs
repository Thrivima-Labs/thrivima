// @e2e-modes: server
// @e2e-timeout: 420
// E2E for sub-assemblies: a Leg assembly (a block and a pin, the pin carrying a
// connector) goes into a Robot assembly as one instance through Insert ›
// Sub-assemblies; the Leg can't take the Robot back (it would contain itself).
// The sub-assembly opens in the Instances list with its children (one hidden
// in this use only), is mated by its pin's own connector, and moves as one
// body. The BOM lists it as a tree (quantities per sub-assembly), flattens to
// totals, and exports JSON that keeps the tree. An explode step moves it out.
// Usage: node e2e/subassembly.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

step("a document with two parts, a Leg assembly and a Robot assembly (through the API)");
const { mode } = await shell.start(page, url);
assert(mode === "server", "server mode", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
const post = (op) => api(page, "POST", `/documents/${docId}/branches/main/ops`, { op });
const stored = async () => (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const regen = (tab) => api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tab });
const refs = (...v) => ({ t: "refs", v });
const expr = (v) => ({ t: "expr", v });
const json = (v) => ({ t: "json", v });
const square = (h) => json({
  points: [{ id: "a", x: -h, y: -h }, { id: "b", x: h, y: -h }, { id: "c", x: h, y: h }, { id: "d", x: -h, y: h }],
  entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }],
  constraints: [],
});
const studio = (id, name, order, h, depth) => ({
  id, name, order, kind: {
    type: "part_studio", variables: {}, features: {
      sk: { id: "sk", name: "Sketch 1", order: "a", kind: "sketch", suppressed: false, params: { plane: refs("plane:top"), geometry: square(h) } },
      ex: { id: "ex", name: "Extrude 1", order: "b", kind: "extrude", suppressed: false, params: { profiles: refs("region:sk:l1+l2+l3+l4"), operation: { t: "choice", v: "new" }, depth: expr(`${depth} mm`) } },
    },
  },
});
await post({ op: "create_tab", tab: studio("block", "Block", "a0", 20, 20) });
await post({ op: "create_tab", tab: studio("pin", "Pin", "a1", 5, 30) });
const blockPart = (await regen("block")).bodies[0].id;
const pinPart = (await regen("pin")).bodies[0].id;
const I = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
const inst = (id, name, tab, part, t, fixed = false) => ({ id, name, kind: "part", source: { document: docId, tab, part }, transform: t, fixed, suppressed: false, hidden: false });
await post({
  op: "create_tab",
  tab: {
    id: "leg", name: "Leg", order: "a2", kind: {
      type: "assembly", collections: {
        instances: { lb: inst("lb", "Leg block", "block", blockPart, I(0, 0, 0), true), lp: inst("lp", "Leg pin", "pin", pinPart, I(0, 0, 20)) },
        // The pin's top: what a parent mates the Leg by.
        connectors: { pc: { id: "pc", instance: "lp", origin: [0, 0, 30], x_axis: [1, 0, 0], z_axis: [0, 0, 1] } },
      },
    },
  },
});
await post({
  op: "create_tab",
  tab: { id: "robot", name: "Robot", order: "a3", kind: { type: "assembly", collections: { instances: { rb: inst("rb", "Base", "block", blockPart, I(0, 0, 0), true) } } } },
});

step("Insert › Sub-assemblies puts the Leg into the Robot as one instance");
await shell.openElementTab(page, "Robot");
await page.locator(".dt-instances .list-row").first().waitFor({ timeout: 30000 });
await page.waitForTimeout(1500);
await page.getByRole("button", { name: "Insert", exact: true }).first().click();
const legChoice = page.locator('[data-subassembly="leg"]');
await legChoice.waitFor({ timeout: 15000 });
await shot(page, "subasm-01-insert-popover");
await legChoice.click();
const subRow = page.locator(".dt-instances .list-row.is-subassembly").first();
await subRow.waitFor({ timeout: 20000 });
const s0 = await stored();
const robotInstances = Object.values(s0.tabs.robot.kind.collections.instances);
const sub = robotInstances.find((i) => i.kind === "assembly");
result.inserted = sub && { name: sub.name, kind: sub.kind, source: sub.source };
assert(!!sub && sub.source.tab === "leg" && sub.source.part === "", "one instance of kind assembly whose source is the Leg tab", result.inserted);
assert(robotInstances.length === 2, "the Robot holds the base and the Leg", robotInstances.map((i) => i.name));
// The merged body is drawn: its row has a world box once its parts load.
await waitUntil(async () => !!(await subRow.getAttribute("data-box")), { timeout: 30000, message: "the sub-assembly's parts to load" });
result.legBox = (await subRow.getAttribute("data-box")).split(",").map(Number);
assert(result.legBox[5] - result.legBox[2] > 49, "the Leg is drawn as its block and pin together (50 mm tall)", result.legBox);
await shot(page, "subasm-02-inserted");

step("the Instances list: one node that opens to its children, each with its own eye");
await subRow.locator(".dt-disclosure").click();
const childRows = page.locator(".dt-instances .list-row.dt-subchild");
await childRows.first().waitFor({ timeout: 10000 });
result.children = await childRows.evaluateAll((rows) => rows.map((r) => r.dataset.subchild));
assert(result.children.join(",") === "lb,lp", "the Leg's children are listed under it", result.children);
// Hide the block in this use only: the Leg tab still has it, the Robot's instance records it.
await childRows.filter({ hasText: "Leg block" }).locator(".eye").click();
await waitUntil(async () => (Object.values((await stored()).tabs.robot.kind.collections.instances).find((i) => i.kind === "assembly")?.hidden_children ?? []).includes("lb"), { timeout: 10000, message: "the hidden child to be saved" });
const boxHidden = await waitUntil(async () => {
  const b = (await subRow.getAttribute("data-box"))?.split(",").map(Number);
  return b && b[5] - b[2] < 40 ? b : null;
}, { timeout: 10000, message: "the drawn Leg to lose its block" });
result.hiddenBox = boxHidden;
await shot(page, "subasm-03-tree-child-hidden");
await childRows.filter({ hasText: "Leg block" }).locator(".eye").click();
await waitUntil(async () => !((Object.values((await stored()).tabs.robot.kind.collections.instances).find((i) => i.kind === "assembly")?.hidden_children ?? []).includes("lb")), { timeout: 10000, message: "the block to show again" });

step("A in B in A is refused: the Leg's Insert offers the Robot disabled, with the reason");
await shell.openElementTab(page, "Leg");
await page.locator(".dt-instances .list-row").first().waitFor({ timeout: 30000 });
await page.waitForTimeout(800);
await page.getByRole("button", { name: "Insert", exact: true }).first().click();
const robotChoice = page.locator('[data-subassembly="robot"]');
await robotChoice.waitFor({ timeout: 15000 });
// Disabled controls say why in their tooltip.
await robotChoice.hover();
const tip = page.getByRole("tooltip").first();
await tip.waitFor({ timeout: 5000 }).catch(() => {});
result.cycle = {
  disabled: (await robotChoice.getAttribute("aria-disabled")) === "true" || (await robotChoice.isDisabled()),
  reason: (await tip.count()) ? (await tip.innerText()).replace(/\s+/g, " ").trim() : "",
};
await shot(page, "subasm-04-cycle-refused");
assert(result.cycle.disabled && /Leg → Robot → Leg/.test(result.cycle.reason), "Robot can't go into Leg, and the tooltip names the chain", result.cycle);
await page.keyboard.press("Escape");

step("a mate on the pin's own connector moves the whole Leg");
await shell.openElementTab(page, "Robot");
await subRow.waitFor({ timeout: 20000 });
await page.waitForTimeout(1000);
const poseBefore = (await subRow.getAttribute("data-pose")).split(",").map(Number);
if (!(await childRows.count())) await subRow.locator(".dt-disclosure").click();
await childRows.filter({ hasText: "Leg pin" }).click({ button: "right" });
await page.getByRole("menuitem", { name: /Mate to connector 1/ }).click();
const dialog = dt.mateDialog(page);
await dialog.waitFor({ timeout: 10000 });
// The second pick: the base, as a whole part, from its row.
await page.locator(".dt-instances .list-row").filter({ hasText: "Base" }).first().click();
await page.waitForTimeout(800);
await shot(page, "subasm-05-mate-preview");
await dt.mateDone(page);
await waitUntil(async () => Object.keys((await stored()).tabs.robot.kind.collections.mates ?? {}).length === 1, { timeout: 15000, message: "the mate to be saved" });
const s1 = await stored();
const conns = Object.values(s1.tabs.robot.kind.collections.connectors ?? {});
result.mateConnector = conns.find((c) => c.instance === sub.id);
assert(result.mateConnector?.attach?.ref === "subconn:lp:pc", "the mate holds the pin's connector through the sub-assembly", result.mateConnector);
const poseAfter = await waitUntil(async () => {
  const p = (await subRow.getAttribute("data-pose")).split(",").map(Number);
  return p.some((v, k) => Math.abs(v - poseBefore[k]) > 1e-3) ? p : null;
}, { timeout: 15000, message: "the Leg to move to its mate" });
result.pose = { before: poseBefore, after: poseAfter };
// Rigid: the whole Leg moved, its rotation part unchanged (a fastened mate on aligned frames only translates it).
assert([0, 1, 2, 4, 5, 6, 8, 9, 10].every((k) => Math.abs(poseAfter[k] - poseBefore[k]) < 1e-6), "the Leg moved to its mate as one rigid body", result.pose);
await shot(page, "subasm-06-mated");

step("the BOM: a tree with quantities per sub-assembly, then flattened, and JSON that keeps the tree");
await post({ op: "create_tab", tab: { id: "bom", name: "BOM", order: "a4", kind: { type: "bom", collections: { settings: { main: { assembly: "robot", view: "structured" } } } } } });
await shell.openElementTab(page, "BOM");
const bomRows = page.locator(".bom-table tbody tr");
await bomRows.first().waitFor({ timeout: 30000 });
const readBom = () => page.locator(".bom-table tbody tr").evaluateAll((rows) => rows.map((r) => ({
  name: (r.querySelector('[data-col="name"]')?.textContent ?? "").replace(/^(Open|Close) [^ ]+/, "").trim(),
  qty: (r.querySelector('[data-col="qty"]')?.textContent ?? "").trim(),
  item: (r.querySelector('[data-col="item"]')?.textContent ?? "").trim(),
  group: r.classList.contains("dt-bom-group"),
})));
result.bomTree = await readBom();
assert(result.bomTree.some((r) => r.group && /Leg/.test(r.name)), "the Leg is a sub-assembly line", result.bomTree);
assert(result.bomTree.some((r) => /^\d+\.\d+$/.test(r.item)), "its parts are numbered under it (1.1, 1.2)", result.bomTree);
await shot(page, "subasm-07-bom-tree");
// Close the Leg: its lines go.
await page.locator(".dt-bom-disclosure").first().click();
await waitUntil(async () => (await bomRows.count()) < result.bomTree.length, { timeout: 5000, message: "the Leg's lines to close" });
result.bomCollapsed = (await readBom()).length;
await page.locator(".dt-bom-disclosure").first().click();
const jsonFile = await shell.headerExport(page, "JSON", "subasm-bom.json");
const tree = JSON.parse(readFileSync(jsonFile.path, "utf8"));
result.bomJson = tree.lines.map((l) => ({ key: l.key, kind: l.kind, qty: l.quantity, children: l.children.length }));
assert(tree.lines.some((l) => l.kind === "assembly" && l.children.length === 2), "the JSON keeps the Leg's two parts under it", result.bomJson);
await page.getByRole("button", { name: "Flatten" }).first().click();
await waitUntil(async () => !(await page.locator(".bom-table tbody tr.dt-bom-group").count()), { timeout: 10000, message: "the BOM to flatten" });
result.bomFlat = await readBom();
const blockLine = result.bomFlat.find((r) => /block/i.test(r.name) && r.qty === "2");
assert(result.bomFlat.length === 2 && !!blockLine, "flattened: two lines, the block twice (the base and the Leg's)", result.bomFlat);
await shot(page, "subasm-08-bom-flat");

step("an explode step moves the Leg out as one");
await post({ op: "set_entry", tab: "robot", collection: "explode_steps", id: "x1", value: { id: "x1", instances: [sub.id], translate: [0, 0, 80], order: "a" } });
await shell.openElementTab(page, "Robot");
await subRow.waitFor({ timeout: 20000 });
await page.waitForTimeout(1000);
const zBefore = (await subRow.getAttribute("data-pose")).split(",").map(Number)[11];
const slider = page.locator(".dt-explode [role=slider]").first();
await slider.focus();
await page.keyboard.press("End");
const zAfter = await waitUntil(async () => {
  const z = (await subRow.getAttribute("data-pose")).split(",").map(Number)[11];
  return Math.abs(z - zBefore - 80) < 0.5 ? z : null;
}, { timeout: 10000, message: "the Leg to explode 80 mm up" });
result.explode = { zBefore, zAfter };
assert(Math.abs(zAfter - zBefore - 80) < 0.5, "the explode step lifts the whole Leg 80 mm", result.explode);
await dt.dockTab(page, "Explode");
await shot(page, "subasm-09-exploded");

await finish(browser, result);
