// @e2e-modes: server
// E2E: drawing a CAD book's exercises in the least time (book survey). A new
// document's name typed at once is kept; a line chain typed as coordinates
// (`@50, 0` adds one constraint, not a redundant pair) closes when its start is
// typed again; Fillet stays on for the next corner; Slot takes typed points
// without the pointer ever on the canvas (`@dx, dy` for its second centre);
// Extrude starts with a sketch's one obvious profile, its region list stays
// open while ticking, and "Select all" means the sketch in play.
// F (and the viewport's Fit button) frame the sketch and hand focus back to it.
// Usage: node e2e/book-input.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);

const sketchesOf = async (id) => {
  const doc = (await api(page, "GET", `/documents/${id}/branches/main`)).doc;
  const studio = Object.values(doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
  const own = (s) => ({ points: (s?.points ?? []).filter((p) => !p.id.startsWith("ref")), entities: (s?.entities ?? []).filter((e) => !e.id.startsWith("ref")) });
  return Object.values(studio?.kind?.features ?? {}).filter((f) => f.kind === "sketch").sort((a, b) => (a.order < b.order ? -1 : 1)).map((f) => ({ name: f.name, ...own(f.params.geometry?.v) }));
};
/** Types into the readout as a user does: the first key opens it, the rest go into its field; Enter places. */
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 25 });
  await page.waitForTimeout(80);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
};
const clean = (s) => !/redundant|conflict|over-defined/i.test(s);
const chips = () => page.locator("#fp-profiles .chip");
const rows = page.getByRole("menuitemcheckbox", { name: /region/ });

// ---------------------------------------------------------------- item 7
step("New document: the name typed at once is kept");
await page.getByRole("button", { name: "New document" }).first().click();
await page.keyboard.type("Book part", { delay: 30 });
await page.keyboard.press("Enter");
const docId = await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
await page.locator(".tree").getByText("Top", { exact: true }).first().waitFor({ timeout: 30000 });
await shell.waitLive(page).catch(() => {});
await waitUntil(async () => (await page.locator(".sh-doc-name .ui-inline-edit-text").first().innerText()).trim() === "Book part", { timeout: 10000, message: "the typed name" }).catch(() => {});
result.title = (await page.locator(".sh-doc-name .ui-inline-edit-text").first().innerText()).trim();
assert(result.title === "Book part", "every character typed before the name field opened is in the name", result.title);

// ---------------------------------------------------------------- items 1, 2, 6c
step("Line chain typed as coordinates; typing the start again closes it");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.tool(page, "line");
for (const t of ["0, 0", "@50, 0", "@0, 30", "@-50, 0", "0, 0"]) await typed(t);
await page.waitForTimeout(300);
result.chainStatus = await sk.sketchStatus(page);
await shot(page, "b1-chain");
assert(clean(result.chainStatus), "typed @50, 0 and @0, 30 segments add no redundant constraint", result.chainStatus);
await page.keyboard.press("Escape");
await sk.finish(page);
await ps.waitIdle(page);
const [s1] = await sketchesOf(docId);
result.sketch1 = { points: s1.points.length, lines: s1.entities.length };
assert(s1.points.length === 4 && s1.entities.length === 4, "typing the start point again closes the chain on it: 4 points, 4 lines", result.sketch1);

step("Extrude starts with the closed chain's region");
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
result.preselected = await chips().allInnerTexts();
assert(result.preselected.length === 1 && /Sketch 1/.test(result.preselected[0]), "the sketch's only region is in the field already", result.preselected);
await ps.dialogCancel(page);

// ---------------------------------------------------------------- item 4
step("Fillet stays on for the next corner");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await sk.rect(page, [-320, -200], [-140, -60]);
await page.keyboard.press("Escape");
await page.keyboard.press("Shift+F");
const C = await canvasCenter(page);
const filletAt = async ([dx, dy], r) => {
  await page.mouse.click(C.x + dx, C.y + dy);
  const box = page.locator(".sk-fillet-box input");
  if (!(await box.waitFor({ timeout: 3000 }).then(() => true, () => false))) return false;
  await box.fill(String(r));
  await page.keyboard.press("Enter");
  await box.waitFor({ state: "hidden" });
  await page.waitForTimeout(300);
  return true;
};
result.fillet1 = await filletAt([-320, -200], 5);
result.filletStillOn = await sk.toolButton(page, "Fillet").getAttribute("aria-pressed");
result.fillet2 = await filletAt([-140, -60], 5);
await shot(page, "b2-two-fillets");
await page.keyboard.press("Escape");
result.selectAfterEsc = await sk.toolButton(page, "Select").getAttribute("aria-pressed");
assert(result.fillet1 && result.filletStillOn === "true", "after a fillet the Fillet tool is still on", { fillet1: result.fillet1, on: result.filletStillOn });
assert(result.fillet2, "the next corner is filleted without picking the tool again", result.fillet2);
assert(result.selectAfterEsc === "true", "Esc puts the Fillet tool down", result.selectAfterEsc);

// ---------------------------------------------------------------- item 5
step("Slot: typed centres and width, the pointer never on the canvas");
await page.mouse.move(5, 5);
const slotButton = sk.toolbar(page).getByRole("button", { name: "Slot", exact: true });
if (await slotButton.isVisible().catch(() => false)) await slotButton.click();
else await page.keyboard.press("k");
// The viewport's Fit button first: focus goes back to the sketch, so typed values (and their Enter) still land there.
await page.locator(".vp-fit").first().click();
await page.waitForTimeout(700);
await typed("400, 0");
await typed("@40, 0");
await typed("10");
await page.waitForTimeout(300);
result.slotStatus = await sk.sketchStatus(page);
await page.keyboard.press("Escape");
// F frames the whole sketch while sketching (the slot was drawn off to the side).
await page.keyboard.press("f");
await page.waitForTimeout(900);
await shot(page, "b3-slot-fit");
await sk.finish(page);
await ps.waitIdle(page);
const s2 = (await sketchesOf(docId))[1];
const near = (x, y) => s2.points.filter((p) => Math.hypot(p.x - x, p.y - y) < 1e-6).length;
result.sketch2 = { arcs: s2.entities.filter((e) => e.type === "arc").length, centres: [near(400, 0), near(440, 0)] };
assert(result.sketch2.arcs >= 4, "two fillets and the slot's two ends are arcs", result.sketch2);
assert(result.sketch2.centres.every((n) => n >= 1), "the slot's centres are at the typed 400, 0 and @40, 0", result.sketch2);
assert(clean(result.slotStatus), "the typed slot solves cleanly", result.slotStatus);

// ---------------------------------------------------------------- item 6
step("Regions list: two clicks tick two regions; Select all is the sketch in play");
await ps.startFeature(page, "Extrude");
await page.locator("#fp-profiles.active").waitFor({ timeout: 10000 });
result.preselected2 = await chips().count();
await page.keyboard.press("ArrowDown");
await rows.first().waitFor({ timeout: 5000 });
result.listed = await rows.count();
const mine = page.getByRole("menuitemcheckbox", { name: /Sketch 2/ });
await mine.nth(0).click();
await page.waitForTimeout(250);
result.openAfterTick = await mine.nth(1).isVisible().catch(() => false);
await shot(page, "b4-list");
if (result.openAfterTick) await mine.nth(1).click();
await page.waitForTimeout(250);
result.ticked = await chips().allInnerTexts();
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
assert(result.preselected2 === 0, "a rectangle and a slot: no region is chosen for the user", result.preselected2);
assert(result.openAfterTick && result.ticked.length === 2, "the list stays open: two clicks, two regions", { open: result.openAfterTick, chips: result.ticked });

await page.locator("#fp-profiles").click();
await page.keyboard.press("ArrowDown");
await page.getByRole("menuitem", { name: "Clear", exact: true }).click();
await waitUntil(async () => (await chips().count()) === 0, { timeout: 5000, message: "the field cleared" });
await ps.waitIdle(page);
const all = page.getByRole("menuitem", { name: /^Select all/ }).first();
for (let i = 0; i < 3 && !(await all.isVisible().catch(() => false)); i++) {
  await page.locator("#fp-profiles").focus();
  await page.keyboard.press("ArrowDown");
  await all.waitFor({ timeout: 3000 }).catch(() => {});
}
result.selectAll = (await all.innerText()).trim();
await all.click();
await page.waitForTimeout(300);
result.chipsAll = await chips().allInnerTexts();
assert(result.selectAll === "Select all of Sketch 2 (2)" && result.listed > 2, "Select all is Sketch 2's two regions, not every sketch's", { label: result.selectAll, listed: result.listed });
assert(result.chipsAll.length === 2 && result.chipsAll.every((c) => /Sketch 2/.test(c)), "the field holds Sketch 2's two regions", result.chipsAll);
await ps.setParam(page, "depth", "10 mm").catch(() => {});
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 2 });
const ex = page.locator(".tree .feat").filter({ hasText: "Extrude 1" }).first();
result.extrudeRow = (await ex.getAttribute("class")) ?? "";
await shot(page, "b5-extruded");
assert(!/has-error/.test(result.extrudeRow), "Extrude 1 builds the rectangle and the slot", result.extrudeRow);

await finish(browser, result);
