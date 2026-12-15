// @e2e-modes: server
// E2E: a line drawn across a face splits it, and Extrude takes one half (fix/face-split-regions).
// A 20 mm cube; a sketch on its top face with one line from edge to edge; the region list
// offers both halves, a click in the view takes the half under it, and Add 10 mm on it
// makes cube + half-face × 10. Needs a gc-server with region_rule 2 (gc-features face_bounds).
// Usage: node e2e/face-split.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter, setView } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});

const key = async (k, wait = 150) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(wait);
};
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 25 });
  await page.waitForTimeout(80);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
};
const dlg = () => page.locator(".feature-dialog").first();
const studio = async () => Object.values((await api(page, "GET", `/documents/${docId}/branches/main`)).doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
const features = async () => Object.values((await studio())?.kind?.features ?? {}).sort((a, b) => (a.order < b.order ? -1 : 1));
const volume = async () => {
  const r = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: (await studio()).id });
  return r.bodies.reduce((a, b) => a + (b.mass?.volume ?? 0), 0);
};
const regionRows = async () => {
  await dlg().locator(".ui-ref-more").first().click();
  const list = page.locator(".ui-ref-list").first();
  await list.waitFor({ timeout: 5000 });
  const rows = (await list.innerText()).split("\n").filter((t) => /region/.test(t));
  await key("Escape", 300);
  return rows;
};

step("a 20 mm cube");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.tool(page, "rectangle");
await typed("0, 0");
await typed("20, 20");
await key("Escape");
await sk.finish(page);
await ps.waitIdle(page);
await ps.startFeature(page, "Extrude");
await ps.setParam(page, "depth", "20");
await page.waitForTimeout(300);
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });
result.cube = await volume();
assert(Math.abs(result.cube - 8000) < 1e-3, "the cube is 8000 mm³", result.cube);

step("a sketch on its top face, one line from edge to edge");
await setView(page, "Top");
const face = await ps.findFace(page, /face of|^Planar face/i, [0, 0], 200, 20);
assert(!!face, "the top face is under the pointer somewhere", face);
const c = await canvasCenter(page);
await page.mouse.click(c.x + face[0], c.y + face[1]);
await page.waitForTimeout(300);
await key("Shift+s", 300);
await sk.waitSketch(page);
await sk.tool(page, "line");
await typed("10, 0");
await typed("10, 20");
await key("Escape");
await key("Escape");
await sk.finish(page);
await ps.waitIdle(page);
const sketch = (await features()).filter((f) => f.kind === "sketch").at(-1);
result.sketch = { plane: sketch.params.plane?.v, regionRule: sketch.params.region_rule?.v };
assert(String(result.sketch.plane?.[0]).startsWith("face:"), "the sketch sits on the face", result.sketch);
assert(result.sketch.regionRule === 2, "a new sketch carries region_rule 2", result.sketch);

step("Extrude: both halves are regions of the sketch");
await setView(page, "Top");
await ps.startFeature(page, "Extrude");
await page.waitForTimeout(600);
result.rows = (await regionRows()).filter((t) => t.includes(sketch.name));
await shot(page, "regions");
assert(result.rows.length === 2 && result.rows.every((t) => /\b200(\.0+)? mm²/.test(t)), "the list offers two 200 mm² regions of the face sketch", result.rows);

step("a click on one half takes that half, not the face");
// A half is a region around (5, 10) or (15, 10): find one under the pointer (the dialog covers part of the view).
const half = /(?:around|at) \(1?5\.00, 10\.00\)/;
let at = null;
for (let r = 0; r <= 240 && !at; r += 15) {
  for (const [dx, dy] of r ? [[-r, 0], [r, 0], [0, r], [0, -r], [-r, r], [-r, -r], [r, r], [r, -r]] : [[0, 0]]) {
    await page.mouse.move(c.x + dx, c.y + dy);
    await page.waitForTimeout(60);
    if (half.test(await ps.statusSubject(page))) {
      at = [dx, dy];
      break;
    }
  }
}
result.halfAt = at;
assert(!!at, "hovering a half names it as a region", at);
if (at) await page.mouse.click(c.x + at[0], c.y + at[1]);
await page.waitForTimeout(500);
result.chips = await ps.chips(page);
assert(result.chips.length === 1 && half.test(result.chips[0]) && !/face/i.test(result.chips[0]), "one chip: the half's region, not the face", result.chips);

step("Add 10 mm on that half");
if (!at) throw new Error("no half to extrude");
await dlg().locator("#fp-operation").getByRole("radio", { name: /Add/ }).click();
await ps.setParam(page, "depth", "10");
await page.waitForTimeout(300);
await ps.dialogDone(page);
await ps.waitIdle(page);
const ext = (await features()).at(-1);
result.profiles = ext.params.profiles?.v;
assert(result.profiles?.length === 1 && result.profiles[0].startsWith(`region:${sketch.id}:`), "the extrude's profile is a region of the face sketch", result.profiles);
await waitUntil(async () => Math.abs((result.volume = await volume()) - 10000) < 1e-2, { timeout: 20000, message: "the volume to settle" }).catch(() => {});
await shot(page, "extruded");
assert(Math.abs(result.volume - (8000 + 200 * 10)) < 1e-2, "cube + half-face × 10 = 10000 mm³", result.volume);
result.status = await ps.status(page);
assert(!/error/i.test(result.status), "the rebuild has no feature error", result.status);

await finish(browser, result);
