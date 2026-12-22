// E2E (local and server mode): the AI assistant drives the Component
// through its validated, verified tool engine, with a scripted model in
// place of an LLM (the dev-only `window.__gcAssistantScript` hook).
//   1. "A 60×40×10 plate with 4 M5 holes 6 mm from the corners": one change
//      card, one history entry; server mode checks volume and bounding box.
//   2. Undo on the change card takes the whole request back in one step.
//   3. "A 3×2 linear pattern of a pocket" (server): volume drops by 6 pockets.
//   4. "Make the width a variable and change it to 80" (server): bbox 80 wide.
//   5. "A sketch with a slot, fully constrained": the tree shows no
//      under-defined mark.
//   6. Recovery: a failing step (kernel error in server mode, a validation
//      error in local mode) is reported, repaired, and only the repair kept.
//   7. Stop mid-request: the finished steps are kept as one undo step.
//   8. Deleting needs the user's go-ahead (quick replies).
//   9. Local mode: solids are refused with the reason; sketches and
//      variables work.
//  10. Round 4: History names an assistant commit as its change card does
//      (both modes); in server mode a real (mock) model's answer streams
//      through /api/ai/chat token by token.
//  11. Round 4 sketch engine: "an elliptical boss 40×20 mm, 10 mm tall",
//      "a flange: 80 mm disc with 6 M6 holes on a 60 mm bolt circle",
//      "a 50×20 slot cut through the plate", "a spline profile extruded
//      5 mm". Server mode checks each one's volume and bounding box through
//      regenerate; local mode draws the sketches (fully defined) and stops
//      short of the solids.
//  12. Round 5 (server): beyond the Component, an assembly of two parts
//      mated face to face and a BOM, as one change card and history entry.
// Screenshots: the panel at 1440 and 1024, dark and light.
// @e2e-modes: local server
// Usage: node e2e/assistant.mjs [url] [outDir]
import http from "node:http";
import { api, args, assert, evaluateSettled, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as co from "./lib/collab.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as vp from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();

step("new document, open the assistant");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
const server = mode === "server";
if (server) await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);

const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });

/** Hands the next request a scripted model, then sends `prompt` with Ctrl+Enter. */
async function ask(prompt, script, { wait = true } = {}) {
  await page.evaluate((s) => { window.__gcAssistantScript = s; }, script);
  const before = await panel.locator(".ai-msg--assistant:not(.ai-live)").count();
  await composer.fill(prompt);
  await composer.press("Control+Enter");
  if (!wait) return null;
  await waitUntil(async () => (await panel.locator(".ai-msg--assistant:not(.ai-live)").count()) > before && !(await panel.locator(".ai-live").count()), { timeout: 90000, message: "the assistant to answer" });
  await ps.waitIdle(page);
  return panel.locator(".ai-msg--assistant:not(.ai-live)").last();
}

async function historyLength() {
  if (server) return (await api(page, "GET", `/documents/${docId}/branches/main/history`)).ops.length;
  return evaluateSettled(page, (id) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("graphicad.local.") && k.endsWith(id)) ?? `graphicad.local.${id}`;
    return JSON.parse(localStorage.getItem(key) ?? "{}").records?.length ?? 0;
  }, docId);
}

/** What history calls the newest entry. */
async function lastSummary() {
  if (server) return (await api(page, "GET", `/documents/${docId}/branches/main/history?limit=1`)).ops[0]?.summary;
  return evaluateSettled(page, (id) => {
    const key = Object.keys(localStorage).find((k) => k.startsWith("graphicad.local.") && k.endsWith(id)) ?? `graphicad.local.${id}`;
    return JSON.parse(localStorage.getItem(key) ?? "{}").records?.at(-1)?.summary ?? null;
  }, docId);
}

/** Server geometry of the Component: total volume (mm³) and bounding box. */
async function geometry() {
  const head = await api(page, "GET", `/documents/${docId}/branches/main`);
  const tab = Object.values(head.doc.tabs).find((t) => t.kind.type === "part_studio");
  const r = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: tab.id });
  let volume = 0;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const b of r.bodies ?? []) {
    volume += b.mass?.volume ?? 0;
    const buf = Buffer.from(b.positions, "base64");
    const p = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[i + k]);
      max[k] = Math.max(max[k], p[i + k]);
    }
  }
  const errors = Object.entries(r.features ?? {}).filter(([, s]) => s.status === "error");
  return { volume, min, max, bodies: (r.bodies ?? []).length, errors, parts: (r.bodies ?? []).map(bodyGeometry) };
}

/** One body's volume and bounding box. */
function bodyGeometry(b) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const buf = Buffer.from(b.positions, "base64");
  const p = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) {
    min[k] = Math.min(min[k], p[i + k]);
    max[k] = Math.max(max[k], p[i + k]);
  }
  return { id: b.id, name: b.name, volume: b.mass?.volume ?? 0, min, max };
}

/** The new body a request made: the one whose id was not there before. */
async function newPart(before) {
  const g = await geometry();
  assert(g.errors.length === 0, "no rebuild errors", g.errors);
  const ids = new Set(before.parts.map((b) => b.id));
  const made = g.parts.filter((b) => !ids.has(b.id));
  assert(made.length === 1, "the request made one new part", g.parts.map((b) => b.name));
  return made[0];
}

/** Whether every sketch named in `names` is in the tree and not marked under-defined. */
async function sketchesDefined(names) {
  for (const n of names) {
    const row = page.locator(".tree .feat").filter({ hasText: n }).first();
    await row.waitFor({ timeout: 10000 });
    const label = (await row.getAttribute("aria-label")) ?? "";
    assert(!/under-defined/.test(label), `${n} is fully defined in the tree`, label);
  }
}

const near = (a, b, tol) => Math.abs(a - b) <= tol;
const HOLE_D = 5.5; // ISO M5 clearance, normal fit
const holes = 4 * Math.PI * (HOLE_D / 2) ** 2 * 10;

const PLATE = [
  { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, 0], width: 60, height: 40, fixed: true }] } }] },
  { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Plate" } }] },
  { calls: [{ name: "create_sketch", args: { plane: "face:${1.feature.id}.end", name: "Hole centres", entities: [[-24, -14], [24, -14], [24, 14], [-24, 14]].map((at, i) => ({ type: "point", id: `h${i + 1}`, at, fixed: true })) } }] },
  { calls: [{ name: "add_hole", args: { points: ["${2.points.0.ref}", "${2.points.1.ref}", "${2.points.2.ref}", "${2.points.3.ref}"], size: "M5", type: "clearance", end: "through_all" } }] },
  { say: "Added **Plate** (60 × 40 × 10 mm) with four M5 clearance holes, 6 mm from each corner." },
];

await page.evaluate(() => { window.__gcAssistantScript = []; });
await shell.palette(page, "Assistant");
await composer.waitFor();
assert(await panel.locator(".ui-empty").isVisible(), "the panel opens on its empty state");
await shot(page, "empty");

if (server) {
  step("1. plate with 4 M5 holes: one change card, one history entry, geometry");
  const h0 = await historyLength();
  const reply = await ask("A 60×40×10 plate with 4 M5 holes 6 mm from the corners", PLATE);
  const card = reply.locator(".ai-change");
  assert(await card.isVisible(), "a change card is shown");
  const title = await card.locator(".ai-change-title").innerText();
  assert(title === "Assistant: added 2 sketches, an extrude and 4 holes", "the card titles the request", title);
  assert((await card.locator(".ai-change-row").count()) === 4, "the card lists the four features");
  assert((await ps.treeFeatures(page)).join(",") === "Plate sketch,Plate,Hole centres,Hole 1", "the tree has the features", await ps.treeFeatures(page));
  await waitUntil(async () => (await historyLength()) === h0 + 1, { message: "one history entry", timeout: 15000 });
  assert((await historyLength()) === h0 + 1, "the request is one history entry");
  assert((await lastSummary()) === title, "history names the request as the card does", await lastSummary());
  const g = await geometry();
  assert(g.bodies === 1 && g.errors.length === 0, "one part, no rebuild errors", g);
  assert(near(g.volume, 60 * 40 * 10 - holes, 1), "volume is the plate minus four Ø5.5 holes", g.volume);
  assert(near(g.min[0], -30, 0.01) && near(g.max[0], 30, 0.01) && near(g.min[1], -20, 0.01) && near(g.max[1], 20, 0.01) && near(g.min[2], 0, 0.01) && near(g.max[2], 10, 0.01), "bounding box is 60 × 40 × 10", g);
  await shot(page, "plate-card");

  step("2. Undo on the card takes the whole request back");
  await card.getByRole("button", { name: "Undo" }).click();
  await waitUntil(async () => (await ps.treeFeatures(page)).length === 0, { message: "the features to go", timeout: 15000 });
  assert(await card.getByText("Undone").isVisible(), "the card says Undone");
  assert(await card.getByRole("button", { name: "Undo" }).isDisabled().catch(() => true) || (await card.getByRole("button", { name: "Undo" }).getAttribute("aria-disabled")) === "true", "Undo is now disabled");
  await ps.waitIdle(page);

  step("again, then 3. a 3×2 linear pattern of a pocket");
  await ask("A 60×40×10 plate with 4 M5 holes 6 mm from the corners", PLATE);
  const tree = await ps.treeFeatures(page);
  const POCKET = [
    { calls: [{ name: "find_faces", args: { facing: "+Z", type: "plane", sort: "area", limit: 1 } }] },
    { calls: [{ name: "create_sketch", args: { plane: "${0.faces.0.ref}", name: "Pocket sketch", entities: [{ type: "rectangle", id: "pocket", center: [-15, -6], width: 6, height: 6, fixed: true }] } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${1.regions.0.ref}"], operation: "remove", end: "blind", depth: 3, name: "Pocket" } }] },
    { calls: [{ name: "add_linear_pattern", args: { targets: ["${2.feature.id}"], direction: "x", count: 3, spacing: 15, direction2: "y", count2: 2, spacing2: 12, name: "Pocket grid" } }] },
    { say: "Patterned the 6 × 6 × 3 mm pocket 3 × 2." },
  ];
  const before = await geometry();
  const r3 = await ask("Add a 3×2 linear pattern of a 6 mm square, 3 mm deep pocket", POCKET);
  assert(await r3.locator(".ai-change").isVisible(), "the pattern request commits", await r3.innerText());
  const g3 = await geometry();
  assert(g3.errors.length === 0, "no rebuild errors after the pattern", g3.errors);
  assert(near(before.volume - g3.volume, 6 * 6 * 6 * 3, 1), "six pockets of 108 mm³ were cut", before.volume - g3.volume);
  assert((await ps.treeFeatures(page)).length === tree.length + 3, "pocket sketch, pocket and pattern were added", await ps.treeFeatures(page));

  step("4. make the width a variable and change it to 80");
  const VAR = [
    { calls: [{ name: "set_variable", args: { name: "width", value: 60 } }] },
    { calls: [{ name: "edit_sketch", args: { sketch: "Plate sketch", set_dimensions: [{ name: "plate.width", value: "width" }] } }] },
    { calls: [{ name: "set_variable", args: { name: "width", value: "80 mm" } }] },
    { say: "**width** is now a variable driving the plate, set to 80 mm." },
  ];
  const r4 = await ask("Make the width a variable and change it to 80", VAR);
  const t4 = await r4.locator(".ai-change-title").innerText();
  assert(/changed Plate sketch and set width = 80 mm/.test(t4), "the card names the sketch and the variable", t4);
  const g4 = await geometry();
  assert(near(g4.min[0], -40, 0.01) && near(g4.max[0], 40, 0.01), "the plate is 80 mm wide", g4);
  assert(near(g4.volume, 80 * 40 * 10 - holes - 6 * 108, 2), "volume follows the new width", g4.volume);
  const vars = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const psTab = Object.values(vars.tabs).find((t) => t.kind.type === "part_studio");
  assert(psTab.kind.variables.width === "80 mm", "the variable is in the document", psTab.kind.variables);
}

step("5. a sketch with a slot, fully constrained");
const SLOT = [
  { calls: [{ name: "create_sketch", args: { plane: "plane:front", name: "Slot sketch", entities: [{ type: "slot", id: "slot", center: [0, 30], length: 40, width: 10, fixed: true }] } }] },
  { say: "Slot sketch: fully defined (0 degrees of freedom)." },
];
const r5 = await ask("A sketch with a slot, fully constrained", SLOT);
assert(await r5.locator(".ai-change").isVisible(), "the slot sketch is committed");
const slotRow = page.locator(".tree .feat").filter({ hasText: "Slot sketch" }).first();
await slotRow.waitFor();
const slotLabel = await slotRow.getAttribute("aria-label");
assert(!/under-defined/.test(slotLabel ?? ""), "the tree does not mark the slot sketch under-defined", slotLabel);

step("10. History names the commit as the change card does");
const slotTitle = await r5.locator(".ai-change-title").innerText();
await waitUntil(async () => (await lastSummary()) === slotTitle, { timeout: 10000, message: "the labelled history entry" }).catch(() => {});
assert((await lastSummary()) === slotTitle, "the history entry is the card's title", { history: await lastSummary(), card: slotTitle });
await co.openPanel(page, "History");
const named = await page
  .locator(".co-history-summary", { hasText: slotTitle })
  .first()
  .waitFor({ timeout: 10000 })
  .then(() => true)
  .catch(() => false);
assert(named, "the History panel shows the card's title, not 'N changes'", slotTitle);
await shot(page, "history-label");
// Back to the assistant, as the steps below expect.
await page.evaluate(() => { window.__gcAssistantScript = []; });
await shell.palette(page, "Assistant");
await composer.waitFor();

step("11. Round 4 sketch shapes: ellipse, bolt circle, slot, spline");
const BOSS_SKETCH = { name: "create_sketch", args: { plane: "plane:top", name: "Boss sketch", entities: [{ type: "ellipse", id: "boss", center: [120, 0], major_radius: 20, minor_radius: 10, fixed: true }] } };
const FLANGE_SKETCH = { name: "create_sketch", args: { plane: "plane:top", name: "Flange sketch", entities: [{ type: "circle", id: "disc", center: [0, 120], diameter: 80, fixed: true }, { type: "bolt_circle", id: "bolt", center: [0, 120], pitch_diameter: 60, count: 6, hole_diameter: 6.6, fixed: true }] } };
const SPLINE_SKETCH = { name: "create_sketch", args: { plane: "plane:top", name: "Spline sketch", entities: [{ type: "spline", id: "outline", points: [[100, -100], [130, -110], [150, -90], [125, -70], [95, -80]], closed: true, fixed: true }] } };
if (server) {
  step("11a. an elliptical boss 40×20 mm, 10 mm tall");
  let before = await geometry();
  const rb = await ask("An elliptical boss 40×20 mm, 10 mm tall", [
    { calls: [BOSS_SKETCH] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Boss" } }] },
    { say: "Added **Boss**, an elliptical boss 40 × 20 × 10 mm." },
  ]);
  assert(await rb.locator(".ai-change").isVisible(), "the boss request commits", await rb.innerText());
  const boss = await newPart(before);
  assert(near(boss.volume, Math.PI * 20 * 10 * 10, 1), "the boss is π·20·10·10 mm³", boss.volume);
  assert(near(boss.min[0], 100, 0.05) && near(boss.max[0], 140, 0.05) && near(boss.min[1], -10, 0.05) && near(boss.max[1], 10, 0.05) && near(boss.min[2], 0, 0.01) && near(boss.max[2], 10, 0.01), "the boss's box is 40 × 20 × 10", boss);

  step("11b. a flange: 80 mm disc with 6 M6 holes on a 60 mm bolt circle");
  before = await geometry();
  const rf = await ask("A flange: 80 mm disc with 6 M6 holes on a 60 mm bolt circle", [
    { calls: [FLANGE_SKETCH] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Flange" } }] },
    { say: "Added **Flange**: Ø80 × 10 mm with six Ø6.6 (M6 clearance) holes on a Ø60 bolt circle." },
  ]);
  assert(await rf.locator(".ai-change").isVisible(), "the flange request commits", await rf.innerText());
  const flange = await newPart(before);
  assert(near(flange.volume, (Math.PI * 40 * 40 - 6 * Math.PI * 3.3 * 3.3) * 10, 2), "the flange is the disc minus six Ø6.6 holes", flange.volume);
  assert(near(flange.min[0], -40, 0.05) && near(flange.max[0], 40, 0.05) && near(flange.min[1], 80, 0.05) && near(flange.max[1], 160, 0.05) && near(flange.max[2], 10, 0.01), "the flange's box is 80 × 80 × 10", flange);

  step("11c. a 50×20 slot cut through the plate");
  before = await geometry();
  const rs = await ask("A 50×20 slot cut through the plate", [
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Slotted plate sketch", entities: [{ type: "rectangle", id: "plate", center: [0, -120], width: 80, height: 40, fixed: true }] } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Slotted plate" } }] },
    // Face sketches use the projected origin (R6): the plate's centre is at (0, -120) on its top face too.
    { calls: [{ name: "create_sketch", args: { plane: "face:${1.feature.id}.end", name: "Slot cut sketch", entities: [{ type: "slot", id: "slot", center: [0, -120], length: 30, width: 20, fixed: true }] } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${2.regions.0.ref}"], operation: "remove", end: "through_all", name: "Slot cut" } }] },
    { say: "Cut a 50 × 20 mm slot through **Slotted plate**." },
  ]);
  assert(await rs.locator(".ai-change").isVisible(), "the slot request commits", await rs.innerText());
  const slotted = await newPart(before);
  assert(near(slotted.volume, 80 * 40 * 10 - (30 * 20 + Math.PI * 100) * 10, 2), "the plate lost a 50 × 20 slot through its 10 mm", slotted.volume);
  assert(near(slotted.min[0], -40, 0.05) && near(slotted.max[0], 40, 0.05) && near(slotted.min[1], -140, 0.05) && near(slotted.max[1], -100, 0.05), "the slotted plate's box is 80 × 40", slotted);

  step("11d. a spline profile extruded 5 mm");
  before = await geometry();
  // The extrude's name carries the region's area from the sketch result, so the volume can be checked against it.
  const rp = await ask("A spline profile extruded 5 mm", [
    { calls: [SPLINE_SKETCH] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 5, name: "Spline part ${0.regions.0.area_mm2}" } }] },
    { say: "Extruded the spline profile 5 mm." },
  ]);
  assert(await rp.locator(".ai-change").isVisible(), "the spline request commits", await rp.innerText());
  const sp = await newPart(before);
  const area = Number((await ps.treeFeatures(page)).find((n) => n.startsWith("Spline part "))?.slice("Spline part ".length));
  assert(area > 1000, "the spline region has an area", area);
  assert(Math.abs(sp.volume - area * 5) <= area * 5 * 0.005, "the kernel's solid is the solver's region, 5 mm deep", { volume: sp.volume, region: area * 5 });
  assert(near(sp.min[2], 0, 0.01) && near(sp.max[2], 5, 0.01) && sp.min[0] > 85 && sp.max[0] < 160, "the spline part is 5 mm tall where it was drawn", sp);
  await sketchesDefined(["Boss sketch", "Flange sketch", "Slot cut sketch", "Spline sketch"]);
  await vp.fit(page);
  await page.waitForTimeout(400);
  await shot(page, "round4-shapes");
} else {
  // No kernel: the sketches are drawn and solved; solids would be refused (step 9).
  const r11 = await ask("Sketch an elliptical boss outline, a flange with 6 holes on a bolt circle and a spline profile", [
    { calls: [BOSS_SKETCH, FLANGE_SKETCH, SPLINE_SKETCH] },
    { say: "Drew the three sketches; extruding them needs a Thrivima server." },
  ]);
  assert(await r11.locator(".ai-change").isVisible(), "the sketches are committed", await r11.innerText());
  await sketchesDefined(["Boss sketch", "Flange sketch", "Spline sketch"]);
  await vp.fit(page);
  await page.waitForTimeout(400);
  await shot(page, "round4-sketches");
}

step("12. Round 5: beyond the Component: an assembly of two mated parts and a BOM, one change card");
if (server) {
  const head = await api(page, "GET", `/documents/${docId}/branches/main`);
  const studio = Object.values(head.doc.tabs).find((t) => t.kind.type === "part_studio");
  const entries = await historyLength();
  const ra = await ask("Put two of the spline part in an assembly, one on top of the other, and make a BOM", [
    { calls: [{ name: "list_bodies", args: {} }] },
    { calls: [{ name: "find_faces", args: { body: "${0.parts.0.id}", facing: "+Z", limit: 1 } }, { name: "find_faces", args: { body: "${0.parts.0.id}", facing: "-Z", limit: 1 } }] },
    { calls: [{ name: "create_tab", args: { type: "assembly", name: "Assistant assembly" } }] },
    { calls: [{ name: "insert_instance", args: { tab: "Assistant assembly", part_studio: studio.id, part: "${0.parts.0.id}" } }] },
    { calls: [{ name: "insert_instance", args: { tab: "Assistant assembly", part_studio: studio.id, part: "${0.parts.0.id}" } }] },
    { calls: [{ name: "add_mate", args: { tab: "Assistant assembly", kind: "fastened", name: "Stacked", a: { instance: "${4.instance.id}", ref: "${1.faces.0.ref}" }, b: { instance: "${5.instance.id}", ref: "${2.faces.0.ref}" } } }] },
    { calls: [{ name: "create_bom", args: { assembly: "Assistant assembly" } }] },
    { say: "Made **Assistant assembly** with two parts stacked by a fastened mate, and a BOM." },
  ]);
  assert(await ra.locator(".ai-change").isVisible(), "the assembly request commits", await ra.innerText());
  const after = await api(page, "GET", `/documents/${docId}/branches/main`);
  const asmTab = Object.values(after.doc.tabs).find((t) => t.name === "Assistant assembly");
  assert(asmTab?.kind.type === "assembly", "an assembly tab was made", Object.values(after.doc.tabs).map((t) => t.name));
  const c = asmTab.kind.collections;
  assert(Object.keys(c.instances ?? {}).length === 2 && Object.keys(c.mates ?? {}).length === 1, "two instances and one mate", c);
  assert(Object.values(after.doc.tabs).some((t) => t.kind.type === "bom"), "a BOM tab was made");
  assert((await historyLength()) === entries + 1, "the whole request is one history entry", { before: entries, after: await historyLength() });
  await shot(page, "round5-assembly-card");
}

step("6. recovery from a failing step");
if (server) {
  const FIX = [
    { calls: [{ name: "find_faces", args: { facing: "+Z", sort: "+Z", limit: 1 } }] },
    { calls: [{ name: "add_fillet", args: { edges: ["${0.faces.0.ref}"], radius: 50, name: "Top round" } }] },
    { calls: [{ name: "add_fillet", args: { edges: ["${0.faces.0.ref}"], radius: 1, name: "Top round" } }] },
    { say: "Rounded the top edges with a 1 mm fillet (50 mm did not fit)." },
  ];
  const r6 = await ask("Round the top edges", FIX);
  await r6.locator(".ai-steps-box").getByRole("button").first().click();
  const statuses = await r6.locator(".ai-step").evaluateAll((els) => els.map((e) => [...e.classList].find((c) => c.startsWith("ai-step--"))));
  assert(statuses.join(",") === "ai-step--ok,ai-step--error,ai-step--ok", "the failed step is shown, then the repair", statuses);
  const failed = await r6.locator(".ai-step--error .ai-step-detail").innerText();
  assert(/rebuild failed|was not kept/i.test(failed), "the failure says the change was not kept", failed);
  assert((await ps.treeFeatures(page)).filter((n) => n === "Top round").length === 1, "only the repaired fillet is in the tree");
  const g6 = await geometry();
  assert(g6.errors.length === 0, "the model rebuilds cleanly", g6.errors);
  await shot(page, "recovery");
} else {
  const FIX = [
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Ring", entities: [{ type: "ring", id: "r", center: [0, 0] }] } }] },
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Ring", entities: [{ type: "circle", id: "outer", center: [0, 0], diameter: 30, fixed: true }, { type: "circle", id: "inner", center: [0, 0], diameter: 12 }], constraints: [{ type: "concentric", a: "inner", b: "outer" }] } }] },
    { say: "Drew a ring (Ø30 / Ø12)." },
  ];
  const r6 = await ask("Sketch a ring", FIX);
  await r6.locator(".ai-steps-box").getByRole("button").first().click();
  const statuses = await r6.locator(".ai-step").evaluateAll((els) => els.map((e) => [...e.classList].find((c) => c.startsWith("ai-step--"))));
  assert(statuses.join(",") === "ai-step--error,ai-step--ok", "the invalid call is shown, then the repair", statuses);
  assert(/Nothing was changed/.test(await r6.locator(".ai-step--error .ai-step-detail").innerText()), "the validation error says nothing changed");
  assert((await ps.treeFeatures(page)).filter((n) => n === "Ring").length === 1, "only the repaired sketch is in the tree");

  step("9. local mode: solids are refused with the reason");
  const SOLID = [
    { calls: [{ name: "add_extrude", args: { profiles: ["region:none:x"], depth: 5 } }] },
    { calls: [{ name: "set_variable", args: { name: "thickness", value: 4 } }] },
    { say: "Extrudes need a Thrivima server; I set **thickness** = 4 mm for when you have one." },
  ];
  const r9 = await ask("Extrude the ring 5 mm and add a thickness variable", SOLID);
  await r9.locator(".ai-steps-box").getByRole("button").first().click();
  assert(/needs the geometry kernel/.test(await r9.locator(".ai-step--error .ai-step-detail").innerText()), "the extrude step says it needs the kernel");
  assert(await page.locator(".ai-banner").filter({ hasText: "Solids need a Thrivima server" }).isVisible(), "the panel says up front that solids need a server");
  assert(!(await ps.treeFeatures(page)).some((n) => /Extrude/.test(n)), "no extrude was added");
}

step("7. Stop mid-request keeps the finished steps as one undo step");
const h7 = await historyLength();
const features7 = await ps.treeFeatures(page);
await ask("Sketch two circles", [
  { calls: [{ name: "create_sketch", args: { plane: "plane:right", name: "Circle sketch", entities: [{ type: "circle", id: "c", center: [0, 50], diameter: 8, fixed: true }] } }] },
  { wait: 8000, calls: [{ name: "list_features" }] },
  { say: "never" },
], { wait: false });
await panel.locator(".ai-live .ai-step--ok").first().waitFor({ timeout: 20000 });
await shot(page, "working");
await panel.getByRole("button", { name: "Stop" }).click();
await panel.getByText(/Stopped\. The steps that finished are kept/).waitFor({ timeout: 10000 });
await ps.waitIdle(page);
assert((await ps.treeFeatures(page)).includes("Circle sketch"), "the finished sketch is kept");
assert((await historyLength()) === h7 + 1, "as one history entry");
await panel.locator(".ai-msg--assistant").last().getByRole("button", { name: "Undo" }).click();
await waitUntil(async () => (await ps.treeFeatures(page)).join(",") === features7.join(","), { message: "Undo to take it away", timeout: 20000 });

step("8. deleting needs the user's go-ahead");
const victim = features7.at(-1);
await ask("Tidy up the tree", [
  { calls: [{ name: "delete_feature", args: { features: [victim], confirmed: true } }] },
  { say: `Delete **${victim}**? Say go ahead to confirm.` },
]);
const quick = page.getByRole("group", { name: "Answer the assistant" });
assert(await quick.isVisible(), "quick replies are offered");
assert((await ps.treeFeatures(page)).includes(victim), "nothing was deleted without the go-ahead");
await page.evaluate((v) => { window.__gcAssistantScript = [{ calls: [{ name: "delete_feature", args: { features: [v] } }] }, { say: `Deleted **${v}**.` }]; }, victim);
await quick.getByRole("button", { name: "Go ahead" }).click();
await waitUntil(async () => !(await ps.treeFeatures(page)).includes(victim), { message: "the deletion after the go-ahead", timeout: 20000 });
const del = panel.locator(".ai-msg--assistant:not(.ai-live)").last();
await del.locator(".ai-change").waitFor();
assert(/deleted/.test(await del.locator(".ai-change-title").innerText()), "the card says what was deleted");

step("keyboard: Show in tree selects the features");
const prevCard = panel.locator(".ai-change").filter({ hasNotText: "deleted" }).last();
const show = prevCard.getByRole("button", { name: "Show in tree" });
if (await show.isEnabled()) {
  await show.focus();
  await page.keyboard.press("Enter");
  await waitUntil(async () => (await page.locator(".tree .feat.is-selected").count()) > 0, { message: "a selected tree row", timeout: 5000 });
}

step("context menu on a reply");
await del.click({ button: "right" });
const menu = page.getByRole("menu");
await menu.waitFor();
assert(await menu.getByRole("menuitem", { name: "Copy reply" }).isVisible(), "the reply has a context menu with Copy reply");
await page.keyboard.press("Escape");

step("conversation survives closing and reopening the panel");
const count = await panel.locator(".ai-msg").count();
await page.getByRole("button", { name: "Close panel" }).first().click();
await panel.waitFor({ state: "detached" });
// Without a configured model the panel opens on its settings; a pending script stands in for one.
await page.evaluate(() => { window.__gcAssistantScript = []; });
await shell.palette(page, "Assistant");
await composer.waitFor();
assert((await panel.locator(".ai-msg").count()) === count, "the messages are still there", count);

step("screenshots: dark and light, 1440 and 1024");
for (const theme of ["dark", "light"]) {
  await shell.chooseTheme(page, theme);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(250);
    await shot(page, `panel-${theme}-${width}`);
  }
}
await page.setViewportSize({ width: 1440, height: 900 });
await panel.getByRole("button", { name: "Settings", exact: true }).click();
await panel.getByRole("region", { name: "Typing" }).waitFor();
await shot(page, "settings");

if (server) {
  step("10. a real model's answer streams through the server");
  // A model host on this machine (the proxy allows loopback hosts) that writes slowly.
  const seen = [];
  const host = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", async () => {
      seen.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body || "{}") });
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const w of ["Streaming ", "token ", "by ", "token ", "through ", "the ", "server."]) {
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: w } }] })}\n\n`);
        await new Promise((r) => setTimeout(r, 350));
      }
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise((r) => host.listen(0, "127.0.0.1", r));
  const port = host.address().port;
  await page.getByRole("button", { name: "Close panel" }).first().click();
  await panel.waitFor({ state: "detached" });
  await page.evaluate((base) => {
    localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: base, model: "mock-model", apiKey: "sk-e2e" }));
    window.__gcAssistantScript = null;
  }, `http://127.0.0.1:${port}/v1`);
  await shell.palette(page, "Assistant");
  await composer.waitFor();
  await composer.fill("Say something");
  await composer.press("Control+Enter");
  // Partial text on screen before the answer is complete.
  const partial = await waitUntil(async () => {
    const t = await panel.locator(".ai-live").innerText().catch(() => "");
    return /Streaming/.test(t) && !/server\./.test(t) ? t : false;
  }, { timeout: 20000, message: "partial streamed text" }).catch(() => null);
  assert(partial, "text appears token by token while the model writes", partial);
  await waitUntil(async () => /Streaming token by token through the server\./.test(await panel.locator(".ai-msg--assistant:not(.ai-live)").last().innerText().catch(() => "")), { timeout: 20000, message: "the whole answer" });
  assert(seen.length === 1 && seen[0].path === "/v1/chat/completions" && seen[0].body.stream === true && seen[0].auth === "Bearer sk-e2e", "the server asked the host to stream, with the user's key", seen.map((x) => ({ ...x, body: { stream: x.body.stream, model: x.body.model } })));
  await shot(page, "streamed");
  await page.evaluate(() => localStorage.removeItem("graphicad.pref.ai"));
  host.close();
}

await finish(browser, { mode });
