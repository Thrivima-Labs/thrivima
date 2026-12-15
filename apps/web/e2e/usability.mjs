// @e2e-modes: server
// E2E: usability quick wins from an independent 100-exercise workbook run (fix/usability-quick-wins).
// Usage: node e2e/usability.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter, setView } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};
const only = new Set((process.env.ONLY ?? "").split(",").filter(Boolean));
const want = (n) => !only.size || only.has(String(n));

// Every page load after the first is a reload that loses work (report item 1, P0).
let loads = 0;
page.on("load", () => loads++);

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
const loadsAtStart = loads;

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
const studioOf = async () => {
  const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  return Object.values(doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
};
const opNow = () => dlg().locator("#fp-operation [aria-checked=true]").first().innerText().catch(() => null);
const featuresOf = async () => Object.values((await studioOf())?.kind?.features ?? {}).sort((a, b) => (a.order < b.order ? -1 : 1));

/** A typed rectangle on a plane, finished. */
async function rectSketch(plane, a, b) {
  await ps.sketchOnPlane(page, plane);
  await sk.waitSketch(page);
  await sk.tool(page, "rectangle");
  await typed(a);
  await typed(b);
  await key("Escape");
  await sk.finish(page);
  await ps.waitIdle(page);
}

step("base plate: 60 x 40 on Top, extruded 10");
await rectSketch("Top", "0, 0", "60, 40");
await ps.startFeature(page, "Extrude");
await page.waitForTimeout(500);
result.firstOp = await opNow();
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 1 });

if (want(1)) {
  // Esc backs out one level: an open list or menu first, then the dialog (report item 4 / brief item 1).
  for (const name of ["Extrude", "Linear pattern"]) {
    step(`1. Esc in the ${name} dialog closes its open list, not the dialog`);
    await ps.startFeature(page, name);
    await page.locator(".feature-dialog .ui-ref-more").first().click();
    const list = page.locator(".ui-ref-list").first();
    await list.waitFor({ timeout: 5000 });
    await key("Escape", 300);
    const r = { listOpen: await list.isVisible().catch(() => false), dialogOpen: await dlg().isVisible() };
    // A dropdown (Select) in the dialog: Esc closes it alone too.
    const combo = dlg().getByRole("combobox").first();
    if (await combo.isVisible().catch(() => false)) {
      await combo.click();
      await page.getByRole("listbox").first().waitFor({ timeout: 3000 });
      await key("Escape", 300);
      r.dropdownOpen = await page.getByRole("listbox").first().isVisible().catch(() => false);
      r.dialogAfterDropdown = await dlg().isVisible();
    }
    result[`esc ${name}`] = r;
    assert(!r.listOpen && r.dialogOpen, `${name}: Esc closed the list and left the dialog open`, r);
    if ("dropdownOpen" in r) assert(!r.dropdownOpen && r.dialogAfterDropdown, `${name}: Esc closed the dropdown and left the dialog open`, r);
    await ps.dialogCancel(page);
  }

  step("1b. the Restore toast of a cancelled dialog stays at least 10 s");
  await ps.startFeature(page, "Extrude");
  await page.locator("#fp-depth").fill("23");
  await page.waitForTimeout(300);
  // Leave the field (an Esc in it would put the old depth back), and keep the pointer off the toast: hovering it pauses its timer.
  await key("Tab", 200);
  const c = await canvasCenter(page);
  await page.mouse.move(c.x, c.y);
  await key("Escape", 100);
  result.cancelledByEsc = !(await dlg().isVisible().catch(() => false));
  const restore = page.getByRole("button", { name: "Restore" });
  await restore.waitFor({ timeout: 3000 });
  const t0 = Date.now();
  await page.waitForTimeout(9500);
  result.restoreAt9500 = await restore.isVisible().catch(() => false);
  await waitUntil(async () => !(await restore.isVisible().catch(() => false)), { timeout: 15000, message: "the toast to go" }).catch(() => {});
  result.restoreLifeMs = Date.now() - t0;
  assert(result.restoreAt9500, "Restore is still on screen 9.5 s after the cancel", result.restoreLifeMs);
}

const filterNow = () => page.locator(".ps-filter [role=radio][aria-checked=true]").first().getAttribute("aria-label").catch(() => null)
  .then(async (l) => l ?? (await page.locator(".ps-filter [role=radio][aria-checked=true]").first().innerText().catch(() => null)));

if (want(2)) {
  step("2. coordinates typed outside a sketch run no shortcuts and say they went nowhere");
  const c = await canvasCenter(page);
  await page.mouse.click(c.x + 300, c.y + 250);
  await key("1", 400);
  result.filterBefore = await filterNow();
  // Push to talk ignores a Space someone already handled: count the ones that arrive unhandled.
  await page.evaluate(() => {
    window.__freeSpaces = 0;
    window.addEventListener("keydown", (e) => { if (e.key === " " && !e.defaultPrevented) window.__freeSpaces++; });
  });
  await page.keyboard.type("30, 20", { delay: 40 });
  await key("Enter", 300);
  result.filterAfterTyping = await filterNow();
  result.freeSpaces = await page.evaluate(() => window.__freeSpaces);
  result.nowhereToast = await page.getByText(/went nowhere/).first().waitFor({ timeout: 2000 }).then(() => true, () => false);
  assert(result.filterAfterTyping === result.filterBefore, "typing 30, 20 outside a sketch leaves the selection filter alone", { before: result.filterBefore, after: result.filterAfterTyping });
  assert(result.freeSpaces === 0, "the space in it is typing: push to talk never sees it", result.freeSpaces);
  assert(result.nowhereToast, "a toast says the typed text went nowhere", result.nowhereToast);
  // A digit alone is still its shortcut.
  await key("4", 500);
  result.filterAfterFour = await filterNow();
  assert(/Face/i.test(result.filterAfterFour ?? ""), "4 alone still chooses the Face filter", result.filterAfterFour);
  await key("1", 400);
}

if (want(6)) {
  step("6. the selection filter stays where the user set it, across an operation");
  await page.locator(".ps-filter").getByRole("radio", { name: /Face/ }).click();
  await page.waitForTimeout(200);
  result.filterSet = await filterNow();
  await rectSketch("Top", "-30, 0", "-20, 10");
  await ps.startFeature(page, "Extrude");
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  await page.waitForTimeout(500);
  result.filterAfterOp = await filterNow();
  assert(result.filterAfterOp === result.filterSet, "a sketch and an Extrude later the filter is still Face", { set: result.filterSet, after: result.filterAfterOp });
  await page.locator(".ps-filter").getByRole("radio", { name: /Auto/ }).click();
}

if (want(4)) {
  step("4. Done, Cancel and the fields stay put while warnings and chips come and go");
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.tool(page, "rectangle");
  for (const t of ["5, 5", "15, 15", "25, 5", "35, 15"]) await typed(t);
  await key("Escape");
  await sk.finish(page);
  await ps.waitIdle(page);
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(600);
  const where = async () => {
    const box = async (l) => {
      const b = await l.boundingBox();
      return b ? [Math.round(b.x), Math.round(b.y)] : null;
    };
    return {
      done: await box(dlg().getByRole("button", { name: "Done", exact: true })),
      cancel: await box(dlg().getByRole("button", { name: "Cancel", exact: true })),
      remove: await box(dlg().locator("#fp-operation").getByRole("radio", { name: /Remove/ })),
      depth: await box(page.locator("#fp-depth")),
    };
  };
  const before = await where();
  // Tick both regions from the list: two chips, then the preview's "added no material" warning (the bosses lie inside the plate).
  await page.locator(".feature-dialog .ui-ref-more").first().click();
  const rows = page.locator(".ui-ref-list").getByRole("menuitemcheckbox");
  await rows.first().waitFor({ timeout: 5000 });
  const n = await rows.count();
  for (let i = 0; i < n; i++) if ((await rows.nth(i).getAttribute("aria-checked")) !== "true") await rows.nth(i).click();
  await key("Escape", 300);
  await ps.waitIdle(page);
  await page.waitForTimeout(800);
  const after = await where();
  result.layout = { before, after, chips: await page.locator("#fp-profiles .chip").count(), warning: await dlg().locator(".ps-dialog-issue").allInnerTexts() };
  await shot(page, "u4-layout");
  const moved = Object.keys(before).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  assert(result.layout.chips >= 2 && result.layout.warning.length > 0, "the scenario has two chips and a warning", result.layout);
  assert(moved.length === 0, "Done, Cancel, Remove and Depth did not move", { moved, ...result.layout });
  const gap = after.cancel[0] - after.done[0];
  const doneW = (await dlg().getByRole("button", { name: "Done", exact: true }).boundingBox()).width;
  result.layout.doneToCancelGap = Math.round(gap - doneW);
  assert(result.layout.doneToCancelGap >= 8, "Cancel stands at least 8 px clear of Done", result.layout.doneToCancelGap);
  result.layout.doneText = (await dlg().getByRole("button", { name: "Done", exact: true }).innerText()).trim();
  assert(result.layout.doneText === "Done", "Done is labelled in words, not only a tick", result.layout.doneText);
  await ps.dialogCancel(page);
}

if (want(7)) {
  step("7. in Extrude a click on a region under a plate takes the region, not the plate's face");
  // A plate round the origin, so the canvas centre of a Top sketch lies on it.
  await rectSketch("Top", "-50, -50", "50, 50");
  await ps.startFeature(page, "Extrude");
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await sk.circle(page, [0, 0], [40, 0]);
  await key("Escape");
  await sk.finish(page);
  await ps.waitIdle(page);
  // Another sketch since: the circle's is no longer the one just finished (that one's regions already won, F13).
  await rectSketch("Top", "20, 20", "25, 25");
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(500);
  // Start from an empty field (the sketch's one region may come preselected).
  for (let i = 0; i < 5 && (await page.locator("#fp-profiles .ui-ref-chip-remove").count()); i++) await page.locator("#fp-profiles .ui-ref-chip-remove").first().click();
  await page.locator("#fp-profiles").click();
  const c = await canvasCenter(page);
  await page.mouse.move(c.x + 3, c.y + 3);
  await page.waitForTimeout(300);
  await page.mouse.click(c.x + 3, c.y + 3);
  await page.waitForTimeout(500);
  result.canvasPick = await page.locator("#fp-profiles .chip").allInnerTexts();
  await shot(page, "u7-region-pick");
  assert(result.canvasPick.length === 1 && /^Sketch \d+ · region/.test(result.canvasPick[0]) && /Ø/.test(result.canvasPick[0]), "the click took the circle's region (an older sketch), not the plate's face", result.canvasPick);

  step("7b. pointing at a row in the region list lights that region on the canvas, through the plate");
  await page.locator("#fp-profiles .ui-ref-chip-remove").first().click();
  await page.waitForTimeout(300);
  await page.locator(".feature-dialog .ui-ref-more").first().click();
  const row = page.locator(".ui-ref-list").getByRole("menuitemcheckbox", { name: /Ø/ }).first();
  await row.waitFor({ timeout: 5000 });
  const px = async () => (await page.screenshot({ clip: { x: c.x + 6, y: c.y + 6, width: 8, height: 8 } })).toString("base64");
  await page.mouse.move(c.x + 400, c.y + 300);
  await page.waitForTimeout(300);
  const unlit = await px();
  await row.hover();
  await page.waitForTimeout(400);
  const lit = await px();
  result.rowHoverChanged = unlit !== lit;
  await shot(page, "u7-row-hover");
  assert(result.rowHoverChanged, "the region under the canvas centre changes colour while its row is pointed at", result.rowHoverChanged);
  await key("Escape", 300);
  await ps.dialogCancel(page);
}

if (want(8)) {
  step("8. sketch toolbar: fixed labels, variants in the menu, shortcuts shown, Slot and Arc slot on the row");
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  const bar = sk.toolbar(page);
  await bar.getByRole("button", { name: "More rectangle tools" }).click();
  await page.getByRole("menuitem", { name: /Centre rectangle/ }).first().click();
  await page.waitForTimeout(300);
  result.armedCentre = await bar.locator("[aria-pressed=true]").first().getAttribute("aria-label").catch(() => null);
  await key("Escape");
  result.rectLabels = await bar.locator(".ui-tb-split-main").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  result.rectKeys = await bar.getByRole("button", { name: "Rectangle", exact: true }).getAttribute("aria-keyshortcuts").catch(() => null);
  result.slotOnRow = await bar.getByRole("button", { name: "Slot", exact: true }).isVisible().catch(() => false);
  result.arcSlotOnRow = await bar.getByRole("button", { name: "Arc slot", exact: true }).isVisible().catch(() => false);
  result.arcSlotKeys = await bar.getByRole("button", { name: "Arc slot", exact: true }).getAttribute("aria-keyshortcuts").catch(() => null);
  result.rowButtons = await bar.locator("button:visible").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")).filter((l) => l && !/^More .* tools$|options$/.test(l)));
  await shot(page, "u8-toolbar");
  assert(result.rectLabels.includes("Rectangle") && !result.rectLabels.includes("Centre rectangle"), "after using Centre rectangle the button still says Rectangle", result.rectLabels);
  assert(/R/i.test(result.rectKeys ?? ""), "Rectangle carries its shortcut (R)", result.rectKeys);
  assert(result.slotOnRow && result.arcSlotOnRow, "Slot and Arc slot are both buttons on the row", { slot: result.slotOnRow, arc: result.arcSlotOnRow });
  assert(/Alt\+K/i.test(result.arcSlotKeys ?? ""), "Arc slot carries its shortcut (Alt+K)", result.arcSlotKeys);
  assert(["Trim", "Fillet", "Mirror", "Dimension", "Constraints"].every((l) => result.rowButtons.includes(l)), "Trim, Fillet, Mirror, Dimension and Constraints keep their place on the row (1440 px, Assistant open)", result.rowButtons);
  await sk.finish(page).catch(() => {});
  await ps.waitIdle(page);
}

if (want(9)) {
  step("9. Polygon Sides and the rounded rectangle's corner radius take typing");
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  const C = await canvasCenter(page);
  // The typed fields say what they place and measure.
  const hudLabels = async () => page.locator(".sk-hud .sk-hud-label").allInnerTexts().catch(() => []);
  await page.mouse.move(C.x + 100, C.y + 100);
  await key("r", 200);
  await page.keyboard.type("1", { delay: 40 });
  await page.waitForTimeout(300);
  result.rectHud = await hudLabels();
  await key("Escape", 200);
  await key("Escape", 200);
  await key("c", 200);
  await page.keyboard.type("1", { delay: 40 });
  await page.waitForTimeout(300);
  result.circleHud = await hudLabels();
  await key("Escape", 200);
  await key("Escape", 200);
  assert(result.rectHud.includes("Corner X") && result.rectHud.includes("Corner Y"), "a rectangle's typed start says it is a corner", result.rectHud);
  assert(result.circleHud.some((l) => /Diameter ⌀/.test(l)) && result.circleHud.includes("Centre X"), "a circle's fields say Diameter ⌀ and Centre X", result.circleHud);
  // Polygon (G): type 12 sides, then click a centre and a corner.
  await key("g", 300);
  const sides = page.getByRole("spinbutton", { name: "Number of sides" }).or(page.getByLabel("Number of sides")).first();
  await sides.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("12", { delay: 60 });
  await key("Enter", 300);
  result.sidesField = await sides.inputValue().catch(() => null);
  await page.mouse.click(C.x - 200, C.y);
  await page.mouse.click(C.x - 140, C.y);
  await page.waitForTimeout(400);
  await key("Escape");
  // Rounded rectangle (Alt+Z): corner radius 7.5 typed, then two corners.
  await key("Alt+z", 300);
  const radius = page.getByLabel("Corner radius").first();
  await radius.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("7.5", { delay: 60 });
  await key("Enter", 300);
  result.radiusField = await radius.inputValue().catch(() => null);
  await page.mouse.click(C.x + 60, C.y - 60);
  await page.mouse.click(C.x + 260, C.y + 80);
  await page.waitForTimeout(400);
  await key("Escape");
  await sk.finish(page).catch(() => sk.finishAnyway(page));
  await ps.waitIdle(page);
  const sketches = (await featuresOf()).filter((f) => f.kind === "sketch");
  const g = sketches.at(-1).params.geometry.v;
  const cons = new Set(sketches.at(-1).params.construction?.v ?? []);
  const own = g.entities.filter((e) => !e.id.startsWith("ref") && !cons.has(e.id));
  result.polyLines = own.filter((e) => e.type === "line").length;
  result.arcRadii = own.filter((e) => e.type === "arc").map((a) => {
    const c = g.points.find((p) => p.id === a.center), s = g.points.find((p) => p.id === a.start);
    return Math.round(Math.hypot(s.x - c.x, s.y - c.y) * 1000) / 1000;
  });
  assert(result.polyLines === 12 + 4, "a 12-sided polygon (12 lines) beside the rounded rectangle's 4", { lines: result.polyLines, sides: result.sidesField });
  assert(result.arcRadii.length === 4 && result.arcRadii.every((r) => Math.abs(r - 7.5) < 1e-3), "the rounded rectangle's 4 corners are R7.5", { radii: result.arcRadii, field: result.radiusField });
}

if (want(10)) {
  step("10. a typed chain closes on its start; one left open is named on Finish");
  await ps.sketchOnPlane(page, "Right");
  await sk.waitSketch(page);
  await sk.tool(page, "line");
  for (const t of ["0, 0", "@40, 0", "@0, 30", "@-40, 0", "0, 0"]) await typed(t);
  await key("Escape");
  await sk.finish(page);
  await ps.waitIdle(page);
  const closed = (await featuresOf()).filter((f) => f.kind === "sketch").at(-1).params.geometry.v;
  result.closedChain = { points: closed.points.filter((p) => !p.id.startsWith("ref")).length, lines: closed.entities.filter((e) => !e.id.startsWith("ref")).length };
  result.closedWarned = await page.getByText(/has an open outline/).first().isVisible().catch(() => false);
  assert(result.closedChain.points === 4 && result.closedChain.lines === 4 && !result.closedWarned, "typing the start again closes the chain (4 points, 4 lines) and Finish says nothing", result);
  await ps.sketchOnPlane(page, "Right");
  await sk.waitSketch(page);
  await sk.tool(page, "line");
  for (const t of ["100, 0", "@40, 0", "@0, 30"]) await typed(t);
  await key("Escape");
  await sk.finish(page);
  result.openWarning = await page.getByText(/has an open outline/).first().waitFor({ timeout: 3000 }).then(() => page.getByText(/has an open outline/).first().innerText(), () => null);
  assert(!!result.openWarning, "Finish with a chain left open warns that the outline is open", result.openWarning);
  await ps.waitIdle(page);
}

if (want(12)) {
  step("12. every sketch names its +X and +Y, and they are where typed X and Y go, on a face seen from behind too");
  /** The Point tool's X, Y readout with the pointer on a label (Shift: no snapping). */
  const readAt = async (sel) => {
    const b = await page.locator(sel).first().boundingBox();
    if (!b) return null;
    await page.keyboard.down("Shift");
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 2 });
    await page.waitForTimeout(250);
    const t = await page.locator(".sk-hud").first().innerText().catch(() => "");
    await page.keyboard.up("Shift");
    return [...t.replace(/−/g, "-").matchAll(/(-?\d+(?:\.\d+)?)/g)].map((m) => Number(m[1])).slice(0, 2);
  };
  const check = async (label) => {
    await key("p", 200);
    const x = await readAt(".sk-axis-x");
    const y = await readAt(".sk-axis-y");
    await key("Escape", 200);
    result[`axes ${label}`] = { x, y };
    assert(!!x && !!y && x[0] > 1 && Math.abs(x[1]) < Math.abs(x[0]) / 4 && y[1] > 1 && Math.abs(y[0]) < Math.abs(y[1]) / 4, `${label}: +X lies on the sketch's positive X axis and +Y on its positive Y`, { x, y });
  };
  await ps.sketchOnPlane(page, "Top");
  await sk.waitSketch(page);
  await check("Top");
  await sk.finish(page).catch(() => {});
  await ps.waitIdle(page);
  // A side face of the parts seen from the Back view (the workbook's Ex57): its X runs the other way on screen.
  await setView(page, "Back");
  const face = await ps.findFace(page, /face of|^Planar face/i, [0, 0], 240, 20).catch(() => null);
  if (face) {
    const cc = await canvasCenter(page);
    await page.mouse.click(cc.x + face[0], cc.y + face[1]);
    await page.waitForTimeout(300);
    await page.keyboard.press("Shift+s");
    await sk.waitSketch(page).catch(() => {});
    if (await sk.isSketching(page)) {
      await shot(page, "u12-face");
      await check("face");
      await sk.finish(page).catch(() => {});
      await ps.waitIdle(page);
    }
  }
  assert(!!result["axes face"], "a face sketch was opened to check", { face });
}

if (want(14)) {
  step("14. an older draft never opens over a sketch that changed since: the newer one opens, the draft is offered");
  await rectSketch("Right", "0, 0", "30, 20");
  const sk14 = (await featuresOf()).filter((f) => f.kind === "sketch").at(-1);
  // Edit it and leave without finishing: the work stays in this browser as a draft.
  await page.locator(".tree").getByText(sk14.name, { exact: true }).first().dblclick();
  await sk.waitSketch(page);
  await sk.circle(page, [-200, -150], [-170, -150]);
  await page.waitForTimeout(800);
  await page.evaluate(() => (location.hash = "#/"));
  await page.waitForTimeout(1500);
  // Meanwhile the document moves on: the sketch is now two rectangles (another tab, a collaborator).
  const studio = await studioOf();
  const two = {
    points: [[0, 0], [30, 0], [30, 20], [0, 20], [40, 0], [60, 0], [60, 20], [40, 20]].map(([x, y], i) => ({ id: `q${i}`, x, y })),
    entities: [0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({ type: "line", id: `m${i}`, p1: `q${i}`, p2: `q${i % 4 === 3 ? i - 3 : i + 1}` })),
    constraints: [],
  };
  await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: { op: "set_param", tab: studio.id, feature: sk14.id, key: "geometry", value: { t: "json", v: two } } });
  await shell.openDocument(page, url, docId);
  await page.locator(".tree").getByText("Top", { exact: true }).first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(2500);
  await shot(page, "u14-reopened");
  result.autoReopened = await sk.isSketching(page);
  result.olderOffer = await page.getByText(/older draft/i).first().isVisible().catch(() => false);
  if (!result.autoReopened) {
    // The row may carry the under-defined mark: "Sketch 2(−)".
    await page.locator(".tree").getByText(new RegExp(`^${sk14.name}\\b`)).first().dblclick({ timeout: 8000 });
    await sk.waitSketch(page);
  }
  // Finish as it opened: the document must keep the newer two rectangles, not the older draft's rectangle and circle.
  await sk.finish(page).catch(() => sk.finishAnyway(page));
  await ps.waitIdle(page);
  await page.waitForTimeout(800);
  const after = (await featuresOf()).find((f) => f.id === sk14.id).params.geometry.v;
  result.afterEntities = after.entities.filter((e) => !e.id.startsWith("ref")).map((e) => e.type);
  assert(!result.autoReopened, "the older draft did not reopen by itself", result);
  assert(result.afterEntities.length === 8 && !result.afterEntities.includes("circle"), "Finish kept the newer sketch (8 lines), not the older draft", result.afterEntities);
  assert(result.olderOffer, "the older draft is offered, said to be older", result.olderOffer);
}

if (want(5)) {
  step("5. Through all, both sides; Make symmetric keeps through-all; the arrow names its axis; a start offset");
  // A block symmetric about Front (y −12 … 12), clear of the other parts, and a bore sketched on Front.
  await rectSketch("Front", "200, 0", "260, 40");
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(500);
  await dlg().locator("#fp-operation").getByRole("radio", { name: /New/ }).click();
  await dlg().getByRole("combobox").first().click();
  await page.getByRole("option", { name: "Symmetric", exact: true }).click();
  await page.locator("#fp-depth").fill("24");
  await page.waitForTimeout(300);
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  const parts0 = await ps.bodies(page);
  await ps.sketchOnPlane(page, "Front");
  await sk.waitSketch(page);
  await sk.tool(page, "circle");
  // Ø10, then its centre in the next two fields.
  await page.keyboard.type("10", { delay: 25 });
  await key("Tab", 80);
  await page.keyboard.type("230", { delay: 25 });
  await key("Tab", 80);
  await page.keyboard.type("20", { delay: 25 });
  await key("Enter", 300);
  await key("Escape");
  await sk.finish(page);
  await ps.waitIdle(page);
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(500);
  await dlg().locator("#fp-operation").getByRole("radio", { name: /Remove/ }).click();
  await dlg().getByRole("combobox").first().click();
  result.endOptions = await page.getByRole("option").allInnerTexts();
  await page.getByRole("option", { name: "Through all", exact: true }).click();
  await ps.waitIdle(page);
  await page.waitForTimeout(1200);
  result.oneSidedLabel = await page.locator(".ps-labels .ps-value-chip").first().textContent().catch(() => null);
  const fix = dlg().getByRole("button", { name: "Make symmetric" });
  result.offeredSymmetric = await fix.isVisible().catch(() => false);
  if (result.offeredSymmetric) await fix.click();
  else {
    await dlg().getByRole("combobox").first().click();
    await page.getByRole("option", { name: "Through all, both sides", exact: true }).click();
  }
  await ps.waitIdle(page);
  await page.waitForTimeout(1200);
  result.endAfterFix = await dlg().getByRole("combobox").first().innerText().catch(() => null);
  result.bothLabel = await page.locator(".ps-labels .ps-value-chip").first().textContent().catch(() => null);
  await shot(page, "u5-through-both");
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  const cut = (await featuresOf()).filter((f) => f.kind === "extrude").at(-1);
  result.storedEnd = cut.params.end?.v;
  assert(result.endOptions.includes("Through all, both sides"), "End type offers Through all, both sides", result.endOptions);
  assert(result.offeredSymmetric && result.endAfterFix?.includes("Through all, both sides"), "Make symmetric on a one-sided Through all turns it into Through all, both sides (not a 10 mm Symmetric)", { offered: result.offeredSymmetric, end: result.endAfterFix });
  assert(/· [+−]Y$/.test(result.oneSidedLabel ?? "") && /Through all, both sides · ±Y/.test(result.bothLabel ?? ""), "the arrow says which world axis it goes along", { one: result.oneSidedLabel, both: result.bothLabel });
  assert(result.storedEnd === "through_all_both", "the cut is stored as through_all_both", result.storedEnd);
  // The bore goes through the whole 24 mm: the part loses π·5²·24.
  const vol = (rows) => rows.map((t) => Number((/([\d.,]+)\s*cm³/.exec(t)?.[1] ?? "0").replace(/,/g, ""))).reduce((a, b) => a + b, 0);
  result.removedCm3 = Math.round((vol(parts0) - vol(await ps.bodies(page))) * 100) / 100;
  // The Parts list rounds to 0.1 cm³: 1.9 both sides, 0.9 for one.
  assert(Math.abs(result.removedCm3 - (Math.PI * 25 * 24) / 1000) < 0.15, "the bore took material on both sides of Front (1.88 cm³)", result.removedCm3);

  step("5b. a start offset moves where the extrude starts");
  await rectSketch("Top", "300, 0", "310, 10");
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(500);
  await dlg().locator("#fp-operation").getByRole("radio", { name: /New/ }).click();
  await dlg().getByRole("button", { name: "Start offset" }).click();
  await page.locator("#fp-start_offset").fill("20");
  await page.waitForTimeout(300);
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  const off = (await featuresOf()).filter((f) => f.kind === "extrude").at(-1);
  result.startOffset = off.params.start_offset?.v;
  assert(/^20/.test(result.startOffset ?? ""), "the start offset is stored", result.startOffset);
}

if (want(11)) {
  step("11. a cut that splits the part says so in the dialog");
  // A plate of its own, clear of the other items' parts, then a slot right across it.
  await rectSketch("Top", "400, 0", "460, 40");
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(500);
  await dlg().locator("#fp-operation").getByRole("radio", { name: /New/ }).click();
  await ps.dialogDone(page);
  await ps.waitIdle(page);
  await rectSketch("Top", "428, -10", "432, 50");
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(500);
  await dlg().locator("#fp-operation").getByRole("radio", { name: /Remove/ }).click();
  await dlg().getByRole("combobox").first().click();
  await page.getByRole("option", { name: "Through all, both sides", exact: true }).click();
  await ps.waitIdle(page);
  await waitUntil(async () => (await dlg().locator(".ps-dialog-issue").count()) > 0, { timeout: 15000, message: "a warning" }).catch(() => {});
  result.splitWarning = (await dlg().locator(".ps-dialog-issue").allInnerTexts()).join(" | ");
  await shot(page, "u11-split");
  assert(/split Part \d+ into 2 separate solids/.test(result.splitWarning), "the dialog warns that the cut splits the part into 2 solids", result.splitWarning);
  await ps.dialogCancel(page);
}

if (want(3)) {
  step("3. a sketch on Top that the plate covers: Extrude starts on Add, not New");
  const partsBefore = (await ps.bodies(page)).length;
  await rectSketch("Top", "10, 10", "20, 20");
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(800);
  result.secondOp = await opNow();
  await shot(page, "u3-extrude-default");
  assert(result.firstOp === "New", "the first Extrude makes a new part", result.firstOp);
  assert(result.secondOp === "Add", "a profile the plate reaches starts on Add", result.secondOp);
  // A click on a segment leaves the keyboard on it; Enter there still means Done.
  await dlg().locator("#fp-operation").getByRole("radio", { name: /Add/ }).click();
  await key("Enter", 400);
  result.enterClosed = !(await dlg().isVisible().catch(() => false));
  assert(result.enterClosed, "Enter on the Operation segment confirms the dialog", result.enterClosed);
  result.partsAfterAdd = (await ps.bodies(page)).length;
  assert(result.partsAfterAdd === partsBefore, "the boss joined the plate: no new part", { before: partsBefore, after: result.partsAfterAdd });

  step("3b. a sketch clear of every part still starts on New");
  await rectSketch("Top", "100, 0", "110, 10");
  await ps.startFeature(page, "Extrude");
  await page.waitForTimeout(800);
  result.clearOp = await opNow();
  assert(result.clearOp === "New", "a profile no part reaches starts on New", result.clearOp);
  await ps.dialogCancel(page);
}

result.reloads = loads - loadsAtStart;
await finish(browser, result);
