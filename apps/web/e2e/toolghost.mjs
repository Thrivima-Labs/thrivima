// E2E: the ghost of an extrude's tool while its dialog is open (AirPods-style build report, item 2).
//   A 60 × 20 × 10 block and a Remove extrude of a Ø10 circle on Top with a 20 mm start offset (so the tool
//   floats above the part and the cut removes nothing, which the preview alone would not show). The dialog is
//   opened: the ghost is drawn where the tool is; Opposite direction moves it (z 20..25 → 15..20) at once. The
//   part itself is the same in both (the cut misses both ways), so the pixels that change are the ghost's.
// @e2e-modes: server
// @e2e-timeout: 300
// Usage: node e2e/toolghost.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import { decodePng } from "./lib/datatabs.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 a block and a Remove extrude 20 mm above it (REST)");
await shell.register(page, url);
const id = await shell.newDocument(page);
await page.locator(".ps-toolbar").waitFor({ timeout: 30000 });
const head = await api(page, "GET", `/documents/${id}/branches/main`);
const tab = Object.values(head.doc.tabs).find((t) => t.kind.type === "part_studio").id;
const op = (o) => api(page, "POST", `/documents/${id}/branches/main/ops`, { op: o });
await op({ op: "add_feature", tab, feature: { id: "blk", name: "Block", order: "a", kind: "scad", suppressed: false, params: { source: { t: "text", v: "translate([0,-10,0]) cube([60,20,10]);" }, operation: { t: "choice", v: "new" } } } });
const circle = { points: [{ id: "k", x: 30, y: 0 }], entities: [{ type: "circle", id: "c", center: "k", r: 5 }], constraints: [] };
await op({ op: "add_feature", tab, feature: { id: "vs", name: "Grille sketch", order: "b", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: circle }, region_rule: { t: "json", v: 2 } } } });
await op({ op: "add_feature", tab, feature: { id: "vent", name: "Vent", order: "c", kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: ["region:vs:c"] }, operation: { t: "choice", v: "remove" }, end: { t: "choice", v: "blind" }, depth: { t: "expr", v: "5 mm" }, start_offset: { t: "expr", v: "20 mm" }, flip: { t: "bool", v: false }, flip_rule: { t: "json", v: 2 }, offset_rule: { t: "json", v: 2 } } } });

step("2 open the extrude: the ghost shows where the tool sits");
await page.reload();
await page.locator(".ps-toolbar").waitFor({ timeout: 30000 });
await ps.waitIdle(page);
await page.keyboard.press("f");
await ps.editFeature(page, "Vent");
await ps.waitIdle(page);
await page.waitForTimeout(600);
const canvas = page.locator(".studio-view canvas").first();
const dialog = await page.locator(".feature-dialog").boundingBox();
const box = await canvas.boundingBox();
// The canvas right of the dialog: the dialog's own text may change with the warning.
const clip = { x: dialog.x + dialog.width + 8, y: box.y, width: box.x + box.width - (dialog.x + dialog.width + 8), height: box.height };
const grab = async () => decodePng(await page.screenshot({ clip }));
const up = await grab();
await shot(page, "toolghost-offset-up");

step("3 Opposite direction: the ghost moves at once, the part does not");
await page.locator(".feature-dialog").getByText("Opposite direction", { exact: false }).first().click();
await page.waitForTimeout(150);
const flippedFast = await grab();
await ps.waitIdle(page);
await page.waitForTimeout(400);
const flipped = await grab();
await shot(page, "toolghost-flipped");
const diff = (a, b) => {
  let n = 0;
  for (let i = 0; i < a.data.length; i += a.channels) {
    const d = Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
    if (d > 30) n++;
  }
  return n;
};
result.changedPixels = { atOnce: diff(up, flippedFast), settled: diff(up, flipped), of: up.width * up.height };
assert(result.changedPixels.atOnce > 300, "the ghost moved before the rebuild answered", result.changedPixels);

step("4 the rebuild agrees: the tool missed");
const regen = await api(page, "POST", `/documents/${id}/branches/main/regenerate`, { tab_id: tab });
result.vent = regen.features.vent;
assert(regen.features.vent.status !== "ok" && /removed no material|does not touch any part/.test(regen.features.vent.message ?? ""), "the cut misses the part: the ghost is what shows where it went", regen.features.vent);
await ps.dialogCancel(page);

await finish(browser, result);
