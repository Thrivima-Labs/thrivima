// E2E (ui/mobile, mobile-chat): the CAD workspace on phones and tablets
// (docs/mobile-audit.md, docs/design/mobile-chat.md). Playwright's device
// descriptors (iPhone 13: 390×664 visible, 750×342 on its side; iPad Mini) in
// Chrome with touch:
//   1. no sideways overflow on every surface on the phone and the tablet, every
//      visible control at least 44 px under the finger on the phone, and the
//      phone's chat bar in the state each surface calls for;
//   2. the viewport by touch: one finger orbits, two pan, pinch zooms, a tap
//      selects a face, a long press opens the context menu, a double tap fits,
//      and turning the phone keeps the selection; a sketch hides the chat bar;
//   3. a panel opened from the bar's Tools sheet is a sheet with a handle (half,
//      full, peek; pulled down it closes) above the chat bar, the model stays
//      in view, and the tree and the panel take turns; the phone has no rail;
//   4. the BOM is cards at 390 px; numeric fields bring the keypad and hide the
//      chat bar; a modal dialog fills the screen with its close button in view;
//   5. light and dark screenshots of every surface, phone and tablet, portrait
//      and landscape; the desktop keeps its rail and side panel, and neither the
//      desktop nor the tablet has the phone's chat bar.
// @e2e-modes: server
// About 80 surface loads for the screenshots, on top of the checks: about 7 minutes.
// @e2e-timeout: 900
// Usage: node e2e/mobile.mjs [url] [outDir] [serverLog]   (MOBILE_SKIP_SHOTS=1: checks only)
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, newPage, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as m from "./lib/mobile.mjs";
import * as pc from "./lib/phoneChat.mjs";

const { url, out } = args();
const { browser, page, context } = await launch();
const result = { surfaces: {}, gestures: {}, sheet: {}, bom: {}, keypad: {}, dialog: {}, shots: [] };

step("a document with a part, an assembly, a BOM, a drawing and a Manufacture tab (built on a desktop)");
await shell.register(page, url);
const made = await m.buildDocument(page);
const storageState = await context.storageState();
await context.close();

const open = (size, extra = {}) => newPage(browser, { ...m.contextFor(size), storageState, label: size, ...extra });

// What the phone's chat bar is on each surface (mobile-chat §2, §4.1, §4.7): none on the
// dashboard; collapsed on a Component, under a panel's sheet and on an Assembly (its own
// Assistant); expanded for the Assistant; stepped aside in a sketch; and on the elements
// without an Assistant, a button that asks in a Component.
const BAR_ON = { dashboard: "none", partstudio: "bar", sketch: "suppressed", dfm: "bar", assistant: "expanded", versions: "bar", assembly: "bar", bom: "ask", drawing: "ask", cam: "ask" };

/**
 * The bar's state on a surface. "bar" and "expanded" need AgentPanel's own message box: the quiet row
 * before an element registers its Assistant, the chunk's stand-in and the crash fallback read as
 * "pending", "loading" and "failed" (pc.barContent), so a missing Assistant never passes as a bar.
 */
async function barOn(p) {
  const content = await pc.waitContent(p);
  const s = await pc.barState(p);
  if (!s) return "none";
  if (s.suppressed) return "suppressed";
  return content === "chat" ? s.state : content;
}

// ---------------------------------------------------------------- 1. overflow, targets and the chat bar
for (const size of ["phone", "tablet"]) {
  const p = await open(size);
  for (const [surface, visit] of Object.entries(m.SURFACES)) {
    step(`${size} ${surface}: overflow${size === "phone" ? ", targets and the chat bar" : ""}`);
    try {
      await visit(p, url, made);
    } catch (e) {
      assert(false, `${size} ${surface}: the surface opens`, String(e.message).split("\n")[0]);
      continue;
    }
    // An Assistant still on its way has fewer controls in the bar: let it arrive, so all of them are measured.
    if (size === "phone") await pc.waitContent(p);
    const v = await m.measure(p);
    result.surfaces[`${size}/${surface}`] = v;
    assert(v.docOverflowX <= 1 && v.wide === 0, `${size} ${surface}: nothing runs past the screen's edge`, { docOverflowX: v.docOverflowX, wide: v.wideList });
    if (size === "phone") {
      assert(v.under40 === 0, `phone ${surface}: every visible control is 40 px or more under the finger`, v.small);
      assert(v.under44 === 0, `phone ${surface}: every visible control is 44 px or more (the mobile target)`, v.near);
      v.chat = await barOn(p);
      assert(v.chat === BAR_ON[surface], `phone ${surface}: the chat bar is "${BAR_ON[surface]}"`, v.chat);
    } else {
      v.chat = await barOn(p);
      assert(v.chat === "none", `tablet ${surface}: no phone chat bar (tablets are unchanged)`, v.chat);
    }
    if (surface === "dashboard") {
      // The phone's dashboard leads with "What do you want to make?" (§4.8); the tablet keeps its Start row.
      v.make = await p.locator("section.sh-make").filter({ visible: true }).count();
      assert(size === "phone" ? v.make === 1 : v.make === 0, size === "phone" ? "phone dashboard: the 'What do you want to make?' card leads" : "tablet dashboard: no phone 'What do you want to make?' card", v.make);
    }
  }
  await p.context().close();
}

// ---------------------------------------------------------------- 2. touch in the viewport
{
  const p = await open("phone");
  await m.SURFACES.partstudio(p, url, made);
  const box = await p.locator(".viewport canvas").first().boundingBox();
  const c = [box.x + box.width / 2, box.y + box.height / 2];
  const t = await m.touchscreen(p);
  const g = result.gestures;

  step("touch: one finger orbits");
  let before = await m.cameraState(p);
  await t.drag([c[0] - 70, c[1] + 40], [c[0] + 50, c[1] + 70]);
  let now = await m.cameraState(p);
  g.orbit = { before, now };
  assert(m.cameraMoved(before, now) && (before[4] !== now[4] || before[5] !== now[5]), "touch: a one-finger drag orbits (the view's angles change)", g.orbit);

  step("touch: pinch zooms");
  before = now;
  await t.two([c[0] - 30, c[1]], [c[0] + 30, c[1]], [c[0] - 100, c[1]], [c[0] + 100, c[1]]);
  now = await m.cameraState(p);
  g.pinch = { before: before[3], now: now[3] };
  assert(now[3] < before[3] * 0.9, "touch: fingers apart zoom in (the camera comes closer)", g.pinch);

  step("touch: two fingers pan");
  before = now;
  await t.two([c[0] - 40, c[1] - 20], [c[0] + 40, c[1] - 20], [c[0] - 40, c[1] + 50], [c[0] + 40, c[1] + 50]);
  now = await m.cameraState(p);
  g.pan = { before: before.slice(0, 3), now: now.slice(0, 3) };
  assert(m.cameraMoved(before.slice(0, 3), now.slice(0, 3)), "touch: two fingers moving together pan (the target moves)", g.pan);

  step("touch: a double tap fits the view");
  before = now;
  await t.doubleTap([c[0] + 4, c[1] + 4]);
  now = await m.cameraState(p);
  g.doubleTap = { before, now };
  assert(m.cameraMoved(before, now), "touch: a double tap fits (the camera moves to frame the model)", g.doubleTap);

  step("touch: a tap selects a face");
  await p.waitForTimeout(400);
  await t.tap(c);
  await waitUntil(async () => /face/i.test(await ps.statusSubject(p)), { timeout: 5000, message: "a face in the status chip" }).catch(() => {});
  g.tapped = await ps.statusSubject(p);
  assert(/face/i.test(g.tapped), "touch: a tap on the part selects a face", g.tapped);

  step("touch: turning the phone keeps the selection");
  const portrait = m.SIZES.phone.viewport;
  await p.setViewportSize(m.SIZES["phone-landscape"].viewport);
  await p.waitForTimeout(900);
  g.landscape = await ps.statusSubject(p);
  await p.setViewportSize(portrait);
  await p.waitForTimeout(900);
  g.portraitAgain = await ps.statusSubject(p);
  assert(/face/i.test(g.landscape) && /face/i.test(g.portraitAgain), "touch: the selection survives portrait → landscape → portrait", { landscape: g.landscape, portrait: g.portraitAgain });

  step("touch: a long press opens the context menu");
  const box2 = await p.locator(".viewport canvas").first().boundingBox();
  await t.hold([box2.x + box2.width / 2, box2.y + box2.height / 2], 800);
  const menu = p.getByRole("menu").first();
  g.longPress = await menu.isVisible().catch(() => false);
  g.menuItems = g.longPress ? (await menu.getByRole("menuitem").allInnerTexts()).slice(0, 6) : [];
  assert(g.longPress && g.menuItems.length > 0, "touch: holding still for 500 ms opens the same context menu as a right-click", g.menuItems);
  await p.keyboard.press("Escape");
  g.pageZoom = await p.evaluate(() => window.visualViewport?.scale ?? 1);
  assert(Math.abs(g.pageZoom - 1) < 0.01, "touch: the gestures moved the model, never the page (no page zoom)", g.pageZoom);
  await t.close();

  step("touch: in a sketch, the Line tool draws with two taps");
  await m.SURFACES.sketch(p, url, made);
  // The sketch has the bottom of the screen: the chat bar steps aside (and stays mounted).
  g.barInSketch = await pc.barState(p);
  assert(g.barInSketch?.suppressed === true, "touch: while sketching, the chat bar steps aside", g.barInSketch);
  // The tree's sheet opened the sketch; its button puts it away if it is still up.
  if (await p.locator(".ui-dock-sheet[aria-label='Features and parts']").isVisible().catch(() => false)) {
    await p.getByRole("button", { name: "Steps", exact: true }).first().click();
    await p.waitForTimeout(400);
  }
  const dof = async () => Number((await p.locator(".sketch-status").first().innerText().catch(() => "")).match(/(\d+) degrees? of freedom/)?.[1] ?? NaN);
  const dof0 = await dof();
  await p.getByRole("toolbar", { name: "Sketch tools" }).getByRole("button", { name: /^Line/ }).first().tap();
  // Two points on bare canvas (the islands move with the view), well apart.
  const [pa, pb] = await p.evaluate(() => {
    const cv = document.querySelector(".viewport canvas");
    const r = cv.getBoundingClientRect();
    const free = (fx, fy) => {
      const x = r.x + r.width * fx, y = r.y + r.height * fy;
      return document.elementFromPoint(x, y) === cv ? [x, y] : null;
    };
    const tries = [[0.2, 0.75], [0.15, 0.6], [0.3, 0.85], [0.25, 0.5]];
    const others = [[0.8, 0.8], [0.75, 0.9], [0.85, 0.65], [0.7, 0.75]];
    return [tries.map(([x, y]) => free(x, y)).find(Boolean), others.map(([x, y]) => free(x, y)).find(Boolean)];
  });
  const ts = await m.touchscreen(p);
  if (pa && pb) {
    await ts.tap(pa);
    await p.waitForTimeout(250);
    await ts.tap(pb);
    await p.waitForTimeout(400);
  }
  await p.keyboard.press("Escape");
  g.sketchLine = { before: dof0, after: await dof(), points: [pa, pb] };
  assert(g.sketchLine.after > g.sketchLine.before, "touch: two taps with the Line tool add a line (more degrees of freedom)", g.sketchLine);
  await p.screenshot({ path: join(out, "sketch-touch-phone.png") });
  await ts.close();
  // Leave the document as it was: cancel the sketch and discard the line.
  await p.getByRole("toolbar", { name: "Sketch tools" }).getByRole("button", { name: "Cancel", exact: true }).click();
  const discard = p.locator(".sk-exit-discard, [role=dialog] button").filter({ hasText: /Discard/ }).first();
  if (await discard.waitFor({ timeout: 2000 }).then(() => true, () => false)) await discard.click();
  g.barAfterSketch = await pc.waitSuppressed(p, false);
  assert(g.barAfterSketch, "touch: the sketch ended, the chat bar comes back", await pc.barState(p));
  await p.context().close();
}

// ---------------------------------------------------------------- 3. panels are sheets above the chat bar
{
  const p = await open("phone");
  await m.SURFACES.versions(p, url, made);
  const sheet = p.locator(".ui-sheet").filter({ has: p.locator("[data-dock-panel]") }).first();
  const handle = sheet.locator("[data-sheet-handle]");
  const s = result.sheet;

  step("sheet: a panel from Tools is a bottom sheet with a handle, at half height, the model above it and the chat bar under it");
  s.snap = await sheet.getAttribute("data-snap");
  s.handle = await handle.isVisible();
  const v = await m.measure(p);
  s.modelVisible = v.modelVisible;
  const sb = await sheet.boundingBox();
  const vh = p.viewportSize().height;
  s.box = sb;
  assert(s.handle && s.snap === "half", "sheet: the open panel is a sheet with a drag handle, at half height", s);
  assert(v.modelVisible >= 0.2 && sb.y > vh * 0.3, "sheet: the model stays in view above the sheet (a fifth of the screen or more)", { modelVisible: v.modelVisible, top: sb.y });
  assert(sb.x <= 1 && Math.abs(sb.width - p.viewportSize().width) <= 2, "sheet: it spans the phone's width", sb);
  s.chat = await pc.barState(p);
  assert(s.chat && s.chat.state === "bar" && !s.chat.suppressed && sb.y + sb.height <= s.chat.rect.top + 2, "sheet: the chat bar stays, collapsed, under the panel's sheet", { chat: s.chat, sheetBottom: sb.y + sb.height });

  step("sheet: drag the handle up to full height, tap it to peek, drag it down to close");
  const hb = await handle.boundingBox();
  const t = await m.touchscreen(p);
  await t.drag([hb.x + hb.width / 2, hb.y + hb.height / 2], [hb.x + hb.width / 2, 80], 10);
  await p.waitForTimeout(400);
  s.afterUp = await sheet.getAttribute("data-snap");
  await handle.tap();
  await p.waitForTimeout(300);
  s.afterTap = await sheet.getAttribute("data-snap");
  assert(s.afterUp === "full" && s.afterTap === "peek", "sheet: dragging up snaps to full; a tap on the handle steps round to peek", { up: s.afterUp, tap: s.afterTap });
  const hb2 = await handle.boundingBox();
  // Pulled down to just above the chat bar: a sheet ends where the bar begins.
  const floor = (s.chat?.rect.top ?? vh) - 4;
  await t.drag([hb2.x + hb2.width / 2, hb2.y + hb2.height / 2], [hb2.x + hb2.width / 2, floor], 6);
  await p.waitForTimeout(500);
  s.closed = (await p.locator("[data-dock-panel]").count()) === 0;
  assert(s.closed, "sheet: pulled down from peek, the panel closes", s.closed);
  s.chatAfterClose = await pc.barState(p);
  assert(s.chatAfterClose?.state === "bar" && !s.chatAfterClose.suppressed, "sheet: the chat bar is still there once the panel closes", s.chatAfterClose);

  step("sheet: the feature tree is a sheet too, and opening it closes the panel");
  await m.openPanel(p, "Versions & history", "Versions");
  await p.getByRole("button", { name: "Steps", exact: true }).first().click();
  await p.waitForTimeout(500);
  s.treeSheet = await p.locator(".ui-dock-sheet[aria-label='Features and parts']").isVisible().catch(() => false);
  s.panelAfterTree = await p.locator("[data-dock-panel]").count();
  assert(s.treeSheet && s.panelAfterTree === 0, "sheet: the tree opens as a sheet and the panel gives way (one at a time)", s);

  step("sheet: the phone's bottom row is the chat bar, not a rail");
  s.rail = await p.locator(".ui-dock-rail").filter({ visible: true }).count();
  s.bar = await pc.barTargets(p);
  const names = (s.bar ?? []).map((b) => b.name);
  assert(s.rail === 0, "sheet: no dock rail on the phone (panels are in Tools)", s.rail);
  assert(!!s.bar && names.includes("Tools") && names.includes("Show chat") && s.bar.every((b) => b.w >= 44 && b.h >= 44), "sheet: the chat bar is a row of labelled controls, each 44 px or more (Tools, the message box, Show chat…)", s.bar);
  await t.close();
  await p.screenshot({ path: join(out, "sheet-tree-phone.png") });
  await p.context().close();
}

// ---------------------------------------------------------------- 4. BOM cards, keypad, dialogs
{
  const p = await open("phone");
  step("BOM: rows are cards at 390 px");
  await m.SURFACES.bom(p, url, made);
  const b = await p.locator(".bom-table").first().evaluate((t) => {
    const row = t.tBodies[0]?.rows[0];
    const cells = row ? [...row.cells] : [];
    return {
      cards: t.hasAttribute("data-cards"),
      display: row ? getComputedStyle(row).display : null,
      headerHidden: t.tHead ? t.tHead.getBoundingClientRect().width <= 2 : true,
      labels: cells.map((c) => getComputedStyle(c, "::before").content).filter((x) => x && x !== "none").slice(0, 6),
      rowWidth: row?.getBoundingClientRect().width ?? 0,
    };
  });
  result.bom = b;
  assert(b.cards && b.display === "grid" && b.headerHidden, "BOM: at 390 px each row is a card (grid), the header row hidden", b);
  assert(b.labels.some((l) => /Name/.test(l)) && b.rowWidth <= 390, "BOM: each value carries its column's name, and a card fits the screen", b);
  await p.screenshot({ path: join(out, "bom-cards-phone.png") });

  step("keypad: a feature dialog docks along the bottom and hides the chat bar; its value field brings the keypad");
  await m.SURFACES.partstudio(p, url, made);
  const row = m.treeRow(p, "Extrude 1");
  await m.showTree(p, row);
  await row.dblclick();
  const dialog = p.locator(".feature-dialog").first();
  await dialog.waitFor({ timeout: 15000 });
  await p.waitForTimeout(500);
  const k = result.keypad;
  k.chat = await pc.barState(p);
  assert(k.chat?.suppressed === true, "keypad: the chat bar steps aside while a feature dialog is open", k.chat);
  const db = await dialog.boundingBox();
  const canvas = await p.locator(".viewport").first().boundingBox();
  k.dialog = db;
  assert(Math.abs(db.x + db.width / 2 - (canvas.x + canvas.width / 2)) < 12 && db.y + db.height > canvas.y + canvas.height - 16, "keypad: the feature dialog is docked along the bottom of the canvas", { dialog: db, canvas });
  const field = dialog.locator('input[role="spinbutton"]').first();
  const fb = await field.boundingBox();
  const t = await m.touchscreen(p);
  await t.tap([fb.x + fb.width / 2, fb.y + fb.height / 2]);
  const pad = p.locator(".ui-keypad");
  k.shown = await pad.waitFor({ timeout: 3000 }).then(() => true, () => false);
  k.inputMode = await field.evaluate((el) => el.inputMode);
  k.fieldHeight = Math.round((await field.locator("xpath=ancestor::*[contains(@class,'ui-input')][1]").boundingBox().catch(() => fb))?.height ?? fb.height);
  assert(k.shown && k.inputMode === "none", "keypad: tapping a value field on the phone brings the keypad, not the phone's keyboard", k);
  assert(k.fieldHeight >= 44, "keypad: the value field is 44 px tall", k.fieldHeight);
  k.chatWithPad = await pc.barState(p);
  assert(k.chatWithPad?.suppressed === true, "keypad: the chat bar stays hidden while the keypad is up", k.chatWithPad);
  await field.evaluate((el) => el.setSelectionRange(0, el.value.length));
  for (const key of ["2", "5", "mm"]) await pad.getByRole("button", { name: key, exact: true }).click();
  k.value = await field.inputValue();
  assert(/^25\s*mm$/.test(k.value.trim()), "keypad: keys type at the caret (2, 5, mm → 25 mm)", k.value);
  await p.screenshot({ path: join(out, "keypad-phone.png") });
  await pad.getByRole("button", { name: "Letters (system keyboard)" }).click();
  await p.waitForTimeout(300);
  k.afterAbc = { keypad: await pad.isVisible().catch(() => false), inputMode: await field.evaluate((el) => el.inputMode) };
  assert(!k.afterAbc.keypad && k.afterAbc.inputMode === "text", "keypad: abc hands over to the system keyboard", k.afterAbc);
  await t.close();
  await ps.dialogCancel(p);
  k.chatAfter = await pc.waitSuppressed(p, false);
  assert(k.chatAfter, "keypad: the dialog closed, the chat bar comes back", await pc.barState(p));

  step("dialog: a modal dialog fills the phone's screen with its close button and footer in view");
  await p.getByRole("button", { name: "More actions", exact: true }).first().click();
  await p.locator("header").getByRole("button", { name: "Share", exact: true }).click();
  const d = p.getByRole("dialog").first();
  await d.waitFor();
  await p.waitForTimeout(400);
  const dbx = await d.boundingBox();
  const vp = p.viewportSize();
  const close = await d.getByRole("button", { name: /^Close/ }).first().boundingBox().catch(() => null);
  result.dialog = { box: dbx, close };
  assert(dbx.x <= 1 && dbx.y <= 1 && dbx.width >= vp.width - 2 && dbx.height >= vp.height - 2, "dialog: it is a full-screen sheet", dbx);
  assert(close && close.y >= 0 && close.y + close.height <= vp.height && close.width >= 40, "dialog: its close button is in view and finger-sized", close);
  await p.screenshot({ path: join(out, "dialog-phone.png") });
  await p.keyboard.press("Escape");
  await p.context().close();
}

// ---------------------------------------------------------------- 5. the desktop and the tablet are unchanged
{
  step("desktop: the rail stays a column and panels stay at the side; no phone chat bar");
  const p = await open("desktop");
  await m.SURFACES.versions(p, url, made);
  const dsk = await p.evaluate(() => ({
    bar: !!document.querySelector(".ui-dock-rail.is-bar, .ui-dock-rail.is-phone"),
    sheet: !!document.querySelector(".ui-sheet"),
    frame: !!document.querySelector(".ui-dock-frame [data-dock-panel]"),
    header: !!document.querySelector(".sh-header.is-compact"),
    chat: !!document.querySelector(".phone-chat"),
  }));
  result.desktop = dsk;
  assert(!dsk.bar && !dsk.sheet && dsk.frame && !dsk.header && !dsk.chat, "desktop: no sheets, bars, chat bar or compact header at 1440 px", dsk);
  await p.context().close();
}
{
  step("tablet: no phone chat bar; the Assistant opens as a dock panel");
  const p = await open("tablet");
  await m.SURFACES.partstudio(p, url, made);
  await shell.palette(p, "Assistant");
  const panel = await p.locator('[data-dock-panel="assistant"]').waitFor({ timeout: 15000 }).then(() => true, () => false);
  const tab = { chat: await p.locator(".phone-chat").count(), panel, rail: await p.locator(".ui-dock-rail").count() };
  result.tablet = tab;
  assert(tab.chat === 0 && tab.panel && tab.rail > 0, "tablet (iPad Mini): no chat bar; panel.assistant opens [data-dock-panel=assistant]; the rail stays", tab);
  await p.screenshot({ path: join(out, "assistant-tablet-dock.png") });
  await p.context().close();
}

// ---------------------------------------------------------------- 6. screenshots
// MOBILE_SKIP_SHOTS=1 runs the checks without the 80 screenshots (iterating on a fix).
for (const theme of process.env.MOBILE_SKIP_SHOTS ? [] : ["dark", "light"]) {
  for (const size of ["phone", "phone-landscape", "tablet", "tablet-landscape"]) {
    const p = await open(size);
    await m.themed(theme)(p.context());
    for (const [surface, visit] of Object.entries(m.SURFACES)) {
      step(`screenshot ${surface} ${size} ${theme}`);
      try {
        await visit(p, url, made);
      } catch (e) {
        assert(false, `screenshot: ${surface} opens at ${size} (${theme})`, String(e.message).split("\n")[0]);
      }
      const name = `${surface}-${size.replace(/-landscape$/, "")}-${size.endsWith("landscape") ? "landscape" : "portrait"}-${theme}.png`;
      await p.screenshot({ path: join(out, name) });
      result.shots.push(name);
    }
    await p.context().close();
  }
}

writeFileSync(join(out, "mobile.json"), JSON.stringify(result, null, 2));
await finish(browser, result);
