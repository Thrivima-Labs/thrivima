// E2E: Deform (free-form control cage) in the Component, server mode.
//   A 40 × 40 × 20 cube gets a Deform on its top face (4 × 4 cage, centre four +6 mm, set up over REST), then
//   the dialog is opened from the tree and the cage is used as a person would: a handle is found by hovering
//   (the cursor turns to grab), dragged with Shift (normal only) and released — one change to the moves, the
//   kernel rebuild after it; a second drag is cancelled with Esc mid-way (nothing changes); the keyboard path
//   (focus "Cage handles", Tab, ArrowUp ×3) nudges a handle 0.3 mm. Done saves one op. Screenshots of the cage,
//   a drag in flight (draft surface, Δ readout) and the result, in both themes.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/deform.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 a cube with a Deform on its top face (REST)");
await shell.register(page, url);
const id = await shell.newDocument(page);
await page.locator(".ps-toolbar").waitFor({ timeout: 30000 });
const head = await api(page, "GET", `/documents/${id}/branches/main`);
const tab = Object.values(head.doc.tabs).find((t) => t.kind.type === "part_studio").id;
const op = (o) => api(page, "POST", `/documents/${id}/branches/main/ops`, { op: o });
await op({ op: "add_feature", tab, feature: { id: "cube", name: "Cube", order: "a", kind: "scad", suppressed: false, params: { source: { t: "text", v: "translate([-20,-20,0]) cube([40,40,20]);" }, operation: { t: "choice", v: "new" } } } });
const rg = await api(page, "POST", `/documents/${id}/branches/main/regenerate`, { tab_id: tab });
const top = rg.bodies[0].faces.find((f) => f.type === "plane" && f.normal?.[2] > 0.99).ref;
const centre = [1, 2].flatMap((u) => [1, 2].map((v) => ({ u, v, dn: 6 })));
await op({ op: "add_feature", tab, feature: { id: "def", name: "Deform 1", order: "b", kind: "deform", suppressed: false, params: { mode: { t: "choice", v: "face_cage" }, faces: { t: "refs", v: [top] }, grid: { t: "json", v: [4, 4] }, moves: { t: "json", v: centre }, continuity: { t: "choice", v: "g1" } } } });
const rg2 = await api(page, "POST", `/documents/${id}/branches/main/regenerate`, { tab_id: tab });
const st = rg2.features.def;
result.rest = { status: st.status, faces_changed: st.data?.faces_changed, max_deviation_mm: st.data?.max_deviation_mm, worst_border_gap_deg: st.data?.worst_border_gap_deg, ms: st.ms };
assert(st.status === "ok" && st.data?.faces_changed === 1, "the deform rebuilds over REST", st);
result.volume = rg2.bodies[0].mass?.volume;
assert(result.volume > 32000, "the cube grew where the face was pushed", result.volume);

const movesNow = async () => {
  const h = await api(page, "GET", `/documents/${id}/branches/main`);
  return h.doc.tabs[tab].kind.features.def.params.moves.v;
};
const opsCount = async () => (await api(page, "GET", `/documents/${id}/branches/main`)).seq;

step("2 open the Deform dialog: the cage is drawn");
await page.reload();
await page.locator(".ps-toolbar").waitFor({ timeout: 30000 });
await ps.waitIdle(page);
await page.keyboard.press("f");
await ps.editFeature(page, "Deform");
await ps.waitIdle(page);
await page.locator(".deform-panel").waitFor();
await page.locator(".deform-verdict").filter({ hasText: /Deviation/ }).waitFor({ timeout: 20000 });
result.verdict = await page.locator(".deform-verdict").innerText();
assert(/Good/.test(result.verdict), "the verdict pill is green with the numbers", result.verdict);
await page.waitForTimeout(400);
await shot(page, "deform-cage-dark");

step("3 find a handle by hovering and drag it with Shift (normal only)");
const canvas = page.locator(".studio-view canvas").first();
const box = await canvas.boundingBox();
const cursor = () => canvas.evaluate((c) => c.style.cursor);
let handle = null;
outer: for (let r = 0; r <= 260; r += 14) {
  for (let a = 0; a < (r ? 16 : 1); a++) {
    const x = box.x + box.width / 2 + r * Math.cos((a / 16) * Math.PI * 2);
    const y = box.y + box.height / 2 + r * Math.sin((a / 16) * Math.PI * 2);
    await page.mouse.move(x, y);
    await page.waitForTimeout(25);
    if ((await cursor()) === "grab") {
      handle = { x, y };
      break outer;
    }
  }
}
assert(!!handle, "a movable handle answers the hover with a grab cursor");
await shot(page, "deform-hover");
const before = JSON.stringify(await movesNow());
const seq0 = await opsCount();
await page.keyboard.down("Shift");
await page.mouse.down();
for (let k = 1; k <= 12; k++) {
  await page.mouse.move(handle.x, handle.y - k * 5);
  await page.waitForTimeout(16);
}
const hud = await page.locator(".deform-hud").innerText();
result.hud = hud;
assert(/Δn/.test(hud) && /normal/.test(hud), "the Δ readout beside the cursor says the normal offset", hud);
await shot(page, "deform-dragging");
await page.mouse.up();
await page.keyboard.up("Shift");
await ps.waitIdle(page);
await page.waitForTimeout(600);

step("4 Esc mid-drag puts the handle back");
const draftMoves = await page.locator(".deform-table td.is-moved").count();
await page.mouse.move(handle.x, handle.y - 60);
await page.waitForTimeout(100);
// The handle moved up with the drag: find it again near where it went.
let again = null;
for (let dy = -90; dy <= 10 && !again; dy += 6) {
  await page.mouse.move(handle.x, handle.y + dy);
  await page.waitForTimeout(25);
  if ((await cursor()) === "grab") again = { x: handle.x, y: handle.y + dy };
}
if (again) {
  await page.mouse.down();
  for (let k = 1; k <= 8; k++) await page.mouse.move(again.x + k * 6, again.y + k * 3);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert(await page.locator(".feature-dialog").isVisible(), "Esc cancels the drag, not the dialog");
  assert((await page.locator(".deform-table td.is-moved").count()) === draftMoves, "Esc restores the handles");
}

step("5 keyboard: Tab to a handle, arrows nudge 0.1 mm");
await page.locator(".deform-cage-keys").focus();
await page.keyboard.press("Tab");
const spoken0 = await page.locator(".deform-cage-keys").innerText();
for (let k = 0; k < 3; k++) await page.keyboard.press("ArrowUp");
await page.waitForTimeout(700);
const spoken1 = await page.locator(".deform-cage-keys").innerText();
result.keyboard = [spoken0, spoken1];
assert(/u \d of 4, v \d of 4, offset/.test(spoken1) && spoken0 !== spoken1, "the focused handle is announced and nudged", result.keyboard);
await ps.waitIdle(page);
await shot(page, "deform-keyboard");

step("6 Done saves one change");
await ps.dialogDone(page);
await ps.waitIdle(page);
const after = JSON.stringify(await movesNow());
const seq1 = await opsCount();
result.moves = { before: JSON.parse(before), after: JSON.parse(after), ops: seq1 - seq0 };
assert(before !== after, "the drag and the nudges changed the moves", result.moves);
assert(seq1 - seq0 === 1, "the whole session is one undoable change", result.moves);
const rg3 = await api(page, "POST", `/documents/${id}/branches/main/regenerate`, { tab_id: tab });
result.final = { status: rg3.features.def.status, max_deviation_mm: rg3.features.def.data?.max_deviation_mm, worst_border_gap_deg: rg3.features.def.data?.worst_border_gap_deg, volume: rg3.bodies[0].mass?.volume };
await shot(page, "deform-applied-dark");

step("7 light theme");
await shell.chooseTheme(page, "light").catch(() => {});
await ps.editFeature(page, "Deform");
await ps.waitIdle(page);
await page.waitForTimeout(400);
await shot(page, "deform-cage-light");
await ps.dialogCancel(page);

step("8 tablet width, touch: one finger drags a handle instead of orbiting");
// The tree folds away at this width: the dialog is opened first, then the window narrows.
await ps.editFeature(page, "Deform");
await page.setViewportSize({ width: 820, height: 1180 });
await page.waitForTimeout(600);
await ps.waitIdle(page);
const tbox = await canvas.boundingBox();
let touchAt = null;
for (let r = 0; r <= 300 && !touchAt; r += 12) {
  for (let a = 0; a < (r ? 16 : 1) && !touchAt; a++) {
    const x = tbox.x + tbox.width / 2 + r * Math.cos((a / 16) * Math.PI * 2);
    const y = tbox.y + tbox.height / 2 + r * Math.sin((a / 16) * Math.PI * 2);
    await page.mouse.move(x, y);
    await page.waitForTimeout(20);
    if ((await cursor()) === "grab") touchAt = { x, y };
  }
}
assert(!!touchAt, "a handle is found at tablet width");
if (touchAt) {
  const cdp = await page.context().newCDPSession(page);
  const cellsBefore = await page.locator(".deform-table td input").evaluateAll((els) => els.map((e) => e.value));
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y, radiusX: 6, radiusY: 6, force: 1, id: 1 }] });
  await touch("touchStart", touchAt.x, touchAt.y);
  for (let k = 1; k <= 10; k++) {
    await touch("touchMove", touchAt.x, touchAt.y - k * 6);
    await page.waitForTimeout(16);
  }
  await shot(page, "deform-tablet-touch-drag");
  await touch("touchEnd", 0, 0);
  await page.waitForTimeout(500);
  const cellsAfter = await page.locator(".deform-table td input").evaluateAll((els) => els.map((e) => e.value));
  result.touch = { before: cellsBefore, after: cellsAfter };
  assert(JSON.stringify(cellsBefore) !== JSON.stringify(cellsAfter), "a one-finger drag moved the handle (the view did not orbit)", result.touch);
}
await ps.waitIdle(page);
await shot(page, "deform-tablet");
await ps.dialogCancel(page);
await finish(browser, result);
