// @e2e-modes: server
// E2E for R6-C in-context design: the NEMA 17 arm's shoulder plate rebuilt
// top-down. A NEMA 17 motor (configured 40 and 48 mm long, mounting face at
// z = body length, 4 × M3 holes on a 31 mm square) sits in an assembly; from
// there "New part in context" opens a new Component with the motor around
// it. The plate is sketched on the motor's face, its 4 holes are referenced
// from the motor's hole rims (picked from the Locations list, captured into
// the studio), and the plate goes into the assembly. Then the motor goes
// from NEMA17-48 to NEMA17-40: the context says it is out of date, Update
// context re-captures, and the plate follows the face 8 mm down with its
// holes still on the motor's.
// Usage: node e2e/r6context.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";

const { url } = args();
/** Closes a selection field's list if it is still open, by clicking the dialog's summary (a stray Esc would cancel the dialog). */
async function closeList() {
  await page.waitForTimeout(300);
  if (await page.locator(".ui-ref-list").first().isVisible().catch(() => false)) {
    await page.locator(".feature-dialog .ps-dialog-summary").first().click({ force: true });
    await page.waitForTimeout(200);
  }
}
const { browser, page } = await launch();
const result = {};

step("a document with the NEMA 17 motor and an assembly (built through the API)");
const { mode } = await shell.start(page, url);
assert(mode === "server", "server mode", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
const post = (op) => api(page, "POST", `/documents/${docId}/branches/main/ops`, { op });
const stored = async () => (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const regen = (tab, configuration) => api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tab, configuration });
const refs = (...v) => ({ t: "refs", v });
const expr = (v) => ({ t: "expr", v });
const json = (v) => ({ t: "json", v });
const h = 21.15, pitch = 15.5;
const motorFeatures = {
  sk: { id: "sk", name: "Body sketch", order: "a", kind: "sketch", suppressed: false, params: { plane: refs("plane:top"), geometry: json({ points: [{ id: "a", x: -h, y: -h }, { id: "b", x: h, y: -h }, { id: "c", x: h, y: h }, { id: "d", x: -h, y: h }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }], constraints: [] }) } },
  ex: { id: "ex", name: "Body", order: "b", kind: "extrude", suppressed: false, params: { profiles: refs("region:sk:l1+l2+l3+l4"), operation: { t: "choice", v: "new" }, depth: expr("body_l") } },
  pl: { id: "pl", name: "Face plane", order: "c", kind: "plane", suppressed: false, params: { reference: refs("plane:top"), offset: expr("body_l") } },
  hs: { id: "hs", name: "M3 holes", order: "d", kind: "sketch", suppressed: false, params: { plane: refs("feature:pl"), geometry: json({ points: [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y], i) => ({ id: `k${i}`, x: x * pitch, y: y * pitch })), entities: [0, 1, 2, 3].map((i) => ({ type: "circle", id: `c${i}`, center: `k${i}`, r: 1.5 })), constraints: [] }) } },
};
const motor = { id: "motor", name: "NEMA 17", order: "a0", kind: { type: "part_studio", variables: { body_l: "48 mm" }, configurations: { "NEMA17-40": { body_l: "40 mm" }, "NEMA17-48": { body_l: "48 mm" } }, features: motorFeatures } };
await post({ op: "create_tab", tab: motor });
// Region ids are the sorted ids of their boundary's curves (gc-sketch regions.rs).
let mr;
const holesCut = { id: "hc", name: "M3 tapped", order: "e", kind: "extrude", suppressed: false, params: { profiles: refs(...[0, 1, 2, 3].map((i) => `region:hs:c${i}`)), operation: { t: "choice", v: "remove" }, depth: expr("4.5 mm") } };
await post({ op: "add_feature", tab: "motor", feature: holesCut });
mr = await regen("motor");
result.motorStatus = Object.fromEntries(Object.entries(mr.features).map(([k, v]) => [k, v.status]));
const motorVol = mr.bodies.reduce((a, b) => a + (b.mass?.volume ?? 0), 0);
result.motorVolume = Math.round(motorVol);
assert(Object.values(result.motorStatus).every((s) => s === "ok") && Math.abs(motorVol - (42.3 * 42.3 * 48 - 4 * Math.PI * 2.25 * 4.5)) < 1, "the motor rebuilds: 42.3² × 48 less four M3 holes", result);
const motorPart = mr.bodies[0].id;
await post({
  op: "create_tab",
  tab: { id: "asm", name: "Arm assembly", order: "a1", kind: { type: "assembly", collections: { instances: { m1: { id: "m1", name: "NEMA 17", kind: "part", source: { document: docId, tab: "motor", part: motorPart, configuration: "NEMA17-48" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: true, suppressed: false, hidden: false } } } } },
});

step("Assembly: New part in context");
await shell.openElementTab(page, "Arm assembly");
await page.waitForTimeout(2500);
await shell.palette(page, "New part in context");
const chip = page.locator(".ps-r6-ctx");
await chip.waitFor({ timeout: 30000 });
await waitUntil(async () => /up to date/.test(await chip.innerText()), { timeout: 30000, message: "the context to load" });
result.chip = (await chip.innerText()).replace(/\s+/g, " ");
assert(/In context of Arm assembly/.test(result.chip) && /1 other part/.test(result.chip), "the new Component is in the assembly's context", result.chip);
result.tabs = await shell.elementTabs(page);
const plateTab = Object.values((await stored()).tabs).find((t) => t.name.startsWith("Arm assembly part")).id;
await vp.setView(page, "Top");
await vp.fit(page);
await page.waitForTimeout(800);
await shot(page, "r6c-01-in-context");

step("Sketch on the motor's face (picked in the view) and draw the plate");
await page.getByRole("button", { name: "Sketch", exact: true }).first().click();
await page.waitForTimeout(400);
const box = await page.locator(".studio-view canvas").first().boundingBox();
await page.mouse.click(box.x + box.width / 2 + 4, box.y + box.height / 2 + 4);
await sk.waitSketch(page);
let doc = await stored();
const sketchF = Object.values(doc.tabs[plateTab].kind.features).find((f) => f.kind === "sketch");
result.sketchPlane = sketchF?.params.plane?.v?.[0];
result.contextRefs = Object.values(Object.values(doc.tabs[plateTab].kind.collections?.contexts ?? {})[0]?.refs ?? {}).map((r) => [r.ref, r.geom.type, r.geom.origin ?? r.geom.center]);
assert(/^ctx:/.test(result.sketchPlane ?? "") && result.contextRefs.length === 1 && result.contextRefs[0][2]?.[2] === 48, "the sketch sits on the captured face of the motor at z = 48", result);
await sk.rect(page, [-260, -260], [260, 260]);
await shot(page, "r6c-02-sketch-on-motor");
await sk.finish(page);
await ps.waitIdle(page);

step("Extrude the plate 5 mm off the motor face");
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles").click();
await page.keyboard.press("ArrowDown");
await page.getByRole("menuitemcheckbox", { name: /region/ }).first().click();
await ps.setParam(page, "depth", "5 mm");
await page.waitForTimeout(800);
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });

step("Hole: the four locations are the motor's M3 hole rims, from the Locations list");
await ps.startFeature(page, "Hole");
for (let guard = 0; guard < 10; guard++) {
  if (!(await page.locator(".ui-ref-list").first().isVisible().catch(() => false))) await page.locator("#fp-points .ui-ref-more").first().click();
  const items = page.getByRole("menuitemcheckbox", { name: /circle Ø3 at .*, 48\)$/ });
  await items.first().waitFor({ timeout: 10000 });
  await page.waitForTimeout(250);
  const states = await items.evaluateAll((els) => els.map((e) => e.getAttribute("aria-checked")));
  const next = states.findIndex((x) => x !== "true");
  // Each pick is captured; the list then shows it ticked under its captured name.
  if (next < 0) {
    await closeList();
    break;
  }
  await items.nth(next).click();
  await page.waitForTimeout(300);
  await closeList();
}
result.holeChips = await ps.chips(page);
result.staleAfterHoles = await chip.getAttribute("data-stale");
await page.waitForTimeout(1000);
await shot(page, "r6c-03-hole-from-motor");
await ps.dialogDone(page);
await ps.waitIdle(page);
let pr = await regen(plateTab);
const zr = (r) => {
  let lo = Infinity, hi = -Infinity;
  for (const b of r.bodies) {
    const p = Uint8Array.from(atob(b.positions), (c) => c.charCodeAt(0));
    const f = new Float32Array(p.buffer);
    for (let i = 2; i < f.length; i += 3) {
      lo = Math.min(lo, f[i]);
      hi = Math.max(hi, f[i]);
    }
  }
  return [Math.round(lo * 100) / 100, Math.round(hi * 100) / 100];
};
result.before = { z: zr(pr), holes: (pr.holes ?? []).map((x) => x.point.map((v) => Math.round(v * 100) / 100)) };
assert(result.before.z[0] === 48 && result.before.z[1] === 53 && result.before.holes.length === 4 && result.before.holes.every((p) => Math.abs(Math.abs(p[0]) - pitch) < 1e-6 && p[2] === 48), "the plate sits on the 48 mm motor's face with its holes on the motor's", result.before);

step("Put the plate in the assembly, then make the motor a NEMA17-40");
doc = await stored();
const plateBody = pr.bodies[0].id;
await post({ op: "set_entry", tab: "asm", collection: "instances", id: "p1", value: { id: "p1", name: "Shoulder plate", kind: "part", source: { document: docId, tab: plateTab, part: plateBody }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: true, suppressed: false, hidden: false } });
await shell.openElementTab(page, "Arm assembly");
await page.waitForTimeout(3000);
await shot(page, "r6c-04-assembly-48");
const motorRow = page.locator(".dt-instances .list-row").filter({ hasText: "NEMA 17" }).first();
await motorRow.click({ button: "right" });
await page.getByRole("menuitem", { name: "Configuration" }).click();
await page.getByRole("menuitemradio", { name: "NEMA17-40" }).click();
await page.waitForTimeout(3000);
await shot(page, "r6c-05-assembly-40-before-update");

step("Back in the plate's studio: the context is out of date; Update context");
await shell.openElementTab(page, "Arm assembly part");
await chip.waitFor({ timeout: 30000 });
await waitUntil(async () => /out of date/.test(await chip.innerText()), { timeout: 30000, message: "the context to say it is out of date" });
result.stale = (await chip.innerText()).replace(/\s+/g, " ");
await shot(page, "r6c-06-out-of-date");
await chip.getByRole("button", { name: /Update context/ }).click();
await waitUntil(async () => /up to date/.test(await chip.innerText()), { timeout: 30000, message: "the context to be up to date again" });
await ps.waitIdle(page);
pr = await regen(plateTab);
result.after = { z: zr(pr), holes: (pr.holes ?? []).map((x) => x.point.map((v) => Math.round(v * 100) / 100)) };
assert(result.after.z[0] === 40 && result.after.z[1] === 45 && result.after.holes.every((p) => p[2] === 40), "after Update context the plate follows the 40 mm motor's face, 8 mm down, holes still on the motor's", result.after);
await page.keyboard.press("Shift+7").catch(() => {});
await page.keyboard.press("f");
await page.waitForTimeout(1000);
await shot(page, "r6c-07-updated");
await shell.openElementTab(page, "Arm assembly");
await page.waitForTimeout(3000);
await shot(page, "r6c-08-assembly-40-after-update");

await finish(browser, result);
