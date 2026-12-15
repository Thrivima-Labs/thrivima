// E2E (mobile-chat): the chat-first phone layout (docs/design/mobile-chat.md §6).
// On Playwright's iPhone 13 (390×664 visible), 390×844, 360×640 and 750×342 on its side:
//   a. at rest the chat bar is one row at the bottom (a pill at the bottom right
//      in landscape), every control 44 px or more, nothing off the screen, the
//      canvas 60% of the height or more (280 px in landscape), and expanding or
//      collapsing the chat never resizes the canvas;
//   b. a scripted request typed in the bar (Enter sends) builds a plate that the
//      canvas shows above the bar while the bar stays a bar and the canvas keeps
//      its size; c. Show chat / Hide chat; d. a draft survives both;
//   e. Tools lists Sketch, Extrude, Measure and Variables, filters, and Extrude
//      opens its dialog with the bar stepped aside; f. View has Fit, and there is
//      no orientation block; g. the header's Undo undoes the Assistant;
//   h. switching elements; a Drawing asks in a Component; i. a simulated system
//      keyboard (html[data-kb], --ui-kb-h: device keyboards are unverified);
//   j. without a model (the server's list forced empty, its Gemini key hidden):
//      while the list is slow the message box shows and "Connect a model"
//      never does; then Send keeps the words and opens the setup;
//   k. the 1440 px desktop and the iPad Mini have no chat bar and keep the dock.
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/mobile-chat.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, newPage, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as m from "./lib/mobile.mjs";
import * as pc from "./lib/phoneChat.mjs";

const { url, out } = args();
const { browser, page, context } = await launch();
const result = { sizes: {} };

const slug = (s) => s.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 60);

/** One part of the check. A crash in it is a failed assertion (with a screenshot) and the next part still runs. */
async function part(name, fn, p) {
  step(name);
  try {
    await fn();
  } catch (e) {
    assert(false, `${name}: runs to the end`, String(e?.message ?? e).split("\n")[0]);
    if (p && !p.isClosed()) await shot(p, `FAIL-${slug(name)}`).catch(() => {});
  }
}

// ---------------------------------------------------------------- setup (desktop)
step("a document with a part, an assembly, a BOM, a drawing, a Manufacture tab and an empty Component (built on a desktop)");
const { mode } = await shell.start(page, url);
assert(mode === "server", "this check needs a server (solids, assemblies, drawings)", mode);
if (mode !== "server") await finish(browser, result);
const made = await m.buildDocument(page);
await shell.addTab(page, "Component");
// The open element is in the URL (#/d/<doc>/<branch>/<tab>).
const openTabId = () => page.url().match(/#\/d\/[^/]+\/[^/]+\/([^/?#]+)/)?.[1] ?? null;
await waitUntil(async () => /^Component/.test(await shell.activeElementTab(page).catch(() => "")) && ![made.tabs.studio, made.tabs.cam, null].includes(openTabId()), { timeout: 20000, message: "the new Component" });
// Names from the row's name only: a row also holds state chips ("1 error", the Assistant at work).
const tabs = await page.locator(".tab[data-tab-id]").evaluateAll((els) => els.map((e) => ({ id: e.getAttribute("data-tab-id"), name: (e.querySelector(".sh-docnav-name")?.textContent ?? e.innerText).trim() })));
made.tabs.empty = openTabId();
made.names = Object.fromEntries(Object.entries(made.tabs).map(([k, id]) => [k, tabs.find((t) => t.id === id)?.name ?? null]));
made.names.empty ??= await shell.activeElementTab(page).catch(() => null);
result.made = made;
assert(made.tabs.empty && made.names.studio && made.names.drawing, "setup: the document has Component 1, an empty Component and a Drawing", made.names);
const storageState = await context.storageState();
await context.close();

const tabUrl = (id) => `${url}#/d/${made.doc}/main/${id}`;

/** A page sized as `size` (a descriptor of lib/mobile.mjs), signed in; with the scripted model's settings unless `mock` is false. */
async function phone(size, { viewport, mock = true, label = size } = {}) {
  const opts = { ...m.contextFor(size), storageState, label };
  if (viewport) Object.assign(opts, { viewport, screen: viewport });
  const p = await newPage(browser, opts);
  if (mock) await pc.mockModel(p.context());
  p.setDefaultTimeout(15000);
  return p;
}

/** A fresh load of a Component; resolves to whether the chat bar and its message box came. */
async function openStudio(p, id) {
  await m.load(p, tabUrl(id));
  await p.locator(".conn.live").first().waitFor({ timeout: 20000 }).catch(() => {});
  await m.studioReady(p);
  return pc.waitBar(p);
}

const sameBox = (a, b, eps = 2) => !!a && !!b && Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps && Math.abs(a.width - b.width) <= eps;

/** (a) The bar at rest on Component 1, then expanded and collapsed again. */
async function atRest(p, key, { landscape = false } = {}) {
  const r = (result.sizes[key] = {});
  const vp = p.viewportSize();
  r.bar = await pc.barState(p);
  assert(r.bar?.state === "bar" && !r.bar.suppressed, `${key}: the chat bar is there, collapsed, at rest`, r.bar);
  r.box = await pc.composer(p).first().boundingBox({ timeout: 3000 }).catch(() => null);
  r.tools = await pc.barButton(p, "Tools").boundingBox({ timeout: 3000 }).catch(() => null);
  if (landscape) {
    assert(r.box && r.tools && r.box.y + r.box.height >= vp.height - 64 && r.box.y + r.box.height <= vp.height + 1 && r.tools.x >= vp.width / 2 - 8, `${key}: the composer is a pill at the bottom right of the canvas`, { box: r.box, tools: r.tools, vp });
  } else {
    const b = r.bar?.rect;
    assert(b && Math.abs(b.bottom - vp.height) <= 2 && b.height >= 44 && b.height <= 72 && b.left <= 1 && b.right >= vp.width - 1, `${key}: the bar is one row across the bottom of the screen`, b);
    assert(r.box && b && r.box.y >= b.top - 1 && r.box.y + r.box.height <= vp.height + 1, `${key}: the message box sits in that row`, { box: r.box, bar: b });
  }
  r.targets = await pc.barTargets(p);
  const small = (r.targets ?? []).filter((t) => t.w < 44 || t.h < 44);
  assert(r.targets && r.targets.length >= 3 && !small.length, `${key}: every control in the bar is 44 px or more`, small.length ? small : r.targets);
  r.holds = {};
  for (const n of ["Tools", "Attach", "Show chat"]) r.holds[n] = await pc.barButton(p, n).isVisible().catch(() => false);
  r.holds["Message the assistant"] = await pc.composer(pc.bar(p)).filter({ visible: true }).count();
  assert(Object.values(r.holds).every(Boolean), `${key}: the bar holds Tools, the message box, Attach and Show chat`, r.holds);
  r.aria = {
    tools: await pc.barButton(p, "Tools").getAttribute("aria-haspopup", { timeout: 3000 }).catch(() => null),
    show: await pc.barButton(p, "Show chat").getAttribute("aria-expanded", { timeout: 3000 }).catch(() => null),
  };
  assert(r.aria.tools === "dialog" && r.aria.show === "false", `${key}: Tools says it opens a dialog; Show chat says it is collapsed`, r.aria);

  const v = await m.measure(p);
  r.measure = { docOverflowX: v.docOverflowX, wide: v.wideList, under44: v.near, under40: v.small, targets: v.targets, modelVisible: v.modelVisible };
  assert(v.docOverflowX <= 1 && v.wide === 0, `${key}: nothing runs past the screen's edge`, { docOverflowX: v.docOverflowX, wide: v.wideList });
  assert(v.under44 === 0, `${key}: every visible control is 44 px or more`, [...v.small, ...v.near]);
  r.canvas = await pc.canvasRect(p);
  if (landscape) assert(r.canvas && r.canvas.height >= 280, `${key}: the canvas is 280 px tall or more at rest`, r.canvas);
  else assert(r.canvas && r.canvas.height >= 0.6 * vp.height, `${key}: the canvas is 60% of the screen's height or more at rest`, { canvas: r.canvas, vh: vp.height });

  r.gone = await p.evaluate(() => {
    const shown = (sel) => [...document.querySelectorAll(sel)].some((el) => {
      const b = el.getBoundingClientRect();
      return b.width > 2 && b.height > 2 && getComputedStyle(el).visibility !== "hidden" && !el.closest("[hidden]");
    });
    return { rail: shown(".ui-dock-rail"), orientationBlock: shown(".vp-ob"), filterStrip: shown(".ps-filter:not(.is-picking)"), floatingTalk: shown(".ai-launcher") };
  });
  r.gone.toolRow = await p.getByRole("button", { name: "Extrude", exact: true }).filter({ visible: true }).count();
  assert(Object.values(r.gone).every((x) => !x), `${key}: no rail, tool row, orientation block, filter strip or floating Talk on the Component`, r.gone);
  r.canvasButtons = {
    view: await p.getByRole("button", { name: "View", exact: true }).filter({ visible: true }).count(),
    tree: await p.getByRole("button", { name: "Show Features and parts", exact: true }).filter({ visible: true }).count(),
  };
  assert(r.canvasButtons.view > 0 && r.canvasButtons.tree > 0, `${key}: the canvas carries View and Show Features and parts`, r.canvasButtons);
  await shot(p, `${key}-a-rest`);

  // Expanded and collapsed again: the canvas never moves, the message box stays where the bar had it.
  if (!(await pc.expand(p))) {
    assert(false, `${key}: Show chat expands the chat`, await pc.barState(p));
    return;
  }
  await p.waitForTimeout(400);
  const e = (r.expanded = {
    canvas: await pc.canvasRect(p),
    box: await pc.composer(p).first().boundingBox({ timeout: 3000 }).catch(() => null),
    log: await pc.visibleBox(p, ".ai-agent .ai-log"),
    snap: (await pc.barState(p))?.snap,
  });
  assert(!pc.rectMoved(r.canvas, e.canvas), `${key}: expanding the chat does not resize the canvas`, { rest: r.canvas, expanded: e.canvas });
  assert(sameBox(r.box, e.box), `${key}: expanded, the message box stays where the bar had it`, { rest: r.box, expanded: e.box });
  assert(!!e.log && ["half", "full"].includes(e.snap), `${key}: expanded, the chat shows its log at half or full height`, { log: e.log, snap: e.snap });
  if (landscape) assert(e.log && e.log.x >= vp.width / 2 - 8, `${key}: expanded in landscape, the chat is a sheet at the right`, e.log);
  const ve = await m.measure(p);
  e.under44 = ve.near;
  assert(ve.under44 === 0 && ve.docOverflowX <= 1, `${key}: expanded, every visible control is 44 px or more and nothing runs off the screen`, [...ve.small, ...ve.near]);
  await shot(p, `${key}-a-expanded`);
  const back = await pc.collapse(p);
  await p.waitForTimeout(300);
  r.collapsed = await pc.canvasRect(p);
  assert(back && !pc.rectMoved(r.canvas, r.collapsed), `${key}: Hide chat brings the bar back and the canvas is as it was`, { back, rest: r.canvas, collapsed: r.collapsed });
}

// ---------------------------------------------------------------- the iPhone 13 (390×664)
const p = await phone("phone", { label: "390x664" });

await part("390x664: (a) the chat bar at rest, expanded and collapsed (Component 1)", async () => {
  if (!(await openStudio(p, made.tabs.studio))) throw new Error("no chat bar with a message box");
  await atRest(p, "390x664");
}, p);

const run = (result.run = {});
await part("390x664: (b) a prompt in the bar builds a plate on the canvas while the bar stays a bar (empty Component)", async () => {
  if (!(await openStudio(p, made.tabs.empty))) throw new Error("no chat bar with a message box");
  run.boundsBefore = await pc.modelBounds(p);
  assert(run.boundsBefore === null, "run: the new Component starts empty", run.boundsBefore);
  const r0 = await pc.canvasRect(p);
  const replies0 = await p.locator(".ai-msg--assistant").count();
  // The reply waits 4 s so there is time to look at the working bar.
  await pc.setScript(p, pc.plateScript(4000));
  await pc.send(p, "A plate 60 × 40 × 10 mm");
  const looks = [];
  const t0 = Date.now();
  let live = false, quiet = 0;
  while (Date.now() - t0 < 90000) {
    const l = await pc.look(p);
    looks.push(l);
    if (l.live) (live = true), (quiet = 0);
    else if (live && ++quiet >= 3) break;
    else if (!live && Date.now() - t0 > 15000) break;
    if (l.live && l.body?.clear && !run.workingShot) {
      run.workingShot = true;
      await shot(p, "390x664-b-working");
    }
    await p.waitForTimeout(150);
  }
  await p.waitForTimeout(800);
  const end = await pc.look(p);
  looks.push(end);
  run.looks = looks.length;
  run.first = looks[0];
  run.end = end;
  const working = looks.filter((l) => l.live);
  run.workingStatus = working.map((l) => l.status).filter(Boolean).slice(0, 4);
  run.states = [...new Set(looks.map((l) => l.bar?.state ?? "none"))];
  run.canvasMoved = looks.filter((l) => pc.rectMoved(r0, l.canvas)).map((l) => l.canvas).slice(0, 3);
  const seen = looks.find((l) => l.body?.clear);
  run.bodyShown = seen ? { during: !!seen.live, body: seen.body } : { end: end.body };
  run.toast = looks.map((l) => l.toast).find(Boolean) ?? null;

  assert(live, "run: the request starts (the bar shows it working)", { looks: looks.length, first: looks[0] });
  assert(looks[0] && !looks[0].boxFocused, "run: Enter sends and the box lets go of focus (the keyboard drops)", looks[0]);
  assert(!looks.some((l) => l.boxFocused), "run: nothing puts focus back in the box during or after the run", looks.filter((l) => l.boxFocused).length);
  assert(looks.some((l) => l.statusFocused), "run: focus goes to the status line", looks.map((l) => l.statusFocused).slice(0, 5));
  assert(run.states.length === 1 && run.states[0] === "bar", "run: the chat stays a bar during and after the run", run.states);
  assert(working.some((l) => l.status && l.stop), "run: while it works, the status line shows the step and the bar has Stop", { status: run.workingStatus, stop: working.some((l) => l.stop) });
  assert(!run.canvasMoved.length, "run: the canvas keeps its size during the run", { before: r0, moved: run.canvasMoved });
  assert(!!seen, "run: the plate shows on the canvas, above the bar and uncovered, during or after the run", run.bodyShown);
  const size = [...(end.body?.size ?? [])].sort((a, b) => a - b);
  assert(size.length === 3 && Math.abs(size[0] - 10) < 0.5 && Math.abs(size[1] - 40) < 0.5 && Math.abs(size[2] - 60) < 0.5, "run: the plate is 60 × 40 × 10 mm", end.body);
  run.replies = (await p.locator(".ai-msg--assistant").count()) - replies0;
  run.seen = await p.evaluate(() => (window.__gcAssistantSeen ?? []).at(-1) ?? null);
  assert(run.replies >= 1 && /60 × 40 × 10/.test(run.seen ?? ""), "run: the Assistant got the words and answered", { replies: run.replies, seen: run.seen });
  run.statusRole = await p.locator(".ai-phone-status").first().getAttribute("role", { timeout: 3000 }).catch(() => null);
  assert(run.statusRole === "status", "run: the status line is a live status (role=status)", run.statusRole);
  run.undoInStatus = await p.locator(".ai-phone-status").getByRole("button", { name: /^Undo\b/ }).filter({ visible: true }).count();
  assert(!!end.status && run.undoInStatus > 0, "run: done, the status line names the change and offers Undo", { status: end.status, undo: run.undoInStatus });
  assert(!run.toast, "run: no 'Assistant finished' toast for the Component on screen", run.toast);
  await shot(p, "390x664-b-done");
}, p);

await part("390x664: (c) Show chat expands the conversation over the canvas; Hide chat brings the bar back", async () => {
  const c = (result.expand = {});
  const r0 = await pc.canvasRect(p);
  c.expanded = await pc.expand(p);
  await p.waitForTimeout(400);
  c.log = await pc.visibleBox(p, ".ai-agent .ai-log");
  c.replies = await p.locator(".ai-msg--assistant").filter({ visible: true }).count();
  c.canvas = await pc.canvasRect(p);
  c.focus = await p.evaluate(() => ({ tag: document.activeElement?.tagName ?? null, label: document.activeElement?.getAttribute?.("aria-label") ?? null }));
  assert(c.expanded && c.log && c.replies > 0, "expand: Show chat shows the log with the Assistant's reply", c);
  assert(!pc.rectMoved(r0, c.canvas), "expand: the canvas does not change size", { before: r0, after: c.canvas });
  assert(c.focus.tag !== "TEXTAREA", "expand: focus goes to the chat, not into the message box (no keyboard)", c.focus);
  await shot(p, "390x664-c-expanded");

  // The handle drags the chat to full height; the canvas still keeps its size.
  const handle = pc.bar(p).getByRole("button", { name: "Resize Assistant" }).filter({ visible: true }).first();
  const hb = await handle.boundingBox({ timeout: 3000 }).catch(() => null);
  if (hb) {
    const t = await m.touchscreen(p);
    await t.drag([hb.x + hb.width / 2, hb.y + hb.height / 2], [hb.x + hb.width / 2, 80], 10);
    await t.close();
    await p.waitForTimeout(400);
  }
  c.full = { handle: hb, snap: (await pc.barState(p))?.snap, canvas: await pc.canvasRect(p) };
  assert(hb && c.full.snap === "full" && !pc.rectMoved(r0, c.full.canvas), "expand: dragging the handle up gives the full-height chat, the canvas unchanged", c.full);
  await shot(p, "390x664-c-full");

  c.collapsed = await pc.collapse(p);
  await p.waitForTimeout(300);
  c.after = await pc.canvasRect(p);
  c.focusAfter = await p.evaluate(() => {
    const a = document.activeElement;
    return a ? a.getAttribute("aria-label") || a.textContent.trim() || a.tagName : null;
  });
  assert(c.collapsed && !pc.rectMoved(r0, c.after), "collapse: Hide chat returns to the bar, the canvas unchanged", { collapsed: c.collapsed, before: r0, after: c.after });
  assert(c.focusAfter === "Show chat", "collapse: focus goes back to Show chat", c.focusAfter);
}, p);

await part("390x664: (d) a draft in the box survives expand and collapse (the AgentPanel is never remounted)", async () => {
  const d = (result.draft = {});
  const box = pc.composer(p).first();
  const text = "a 5 mm hole in the middle";
  await box.tap();
  await box.fill(text);
  // A property on the element itself: a remounted panel has a new textarea without it.
  await box.evaluate((el) => {
    el.__e2eKeep = 1;
  });
  d.send = await pc.barButton(p, "Send").isVisible().catch(() => false);
  assert(d.send, "draft: with text in the box, the bar offers Send", d.send);
  d.expanded = await pc.expand(p);
  d.collapsed = await pc.collapse(p);
  d.after = await box.evaluate((el) => ({ kept: el.__e2eKeep === 1, value: el.value }));
  assert(d.expanded && d.collapsed && d.after.kept && d.after.value === text, "draft: the same message box keeps the text through expand and collapse", d);
  await box.fill("");
  await p.evaluate(() => document.activeElement?.blur?.());
}, p);

await part("390x664: (e) Tools lists Sketch, Extrude, Measure and Variables; Find a tool filters; Extrude opens its dialog and the bar steps aside", async () => {
  const t = (result.tools = {});
  const sheet = await pc.openTools(p);
  t.items = {};
  for (const n of ["Sketch", "Extrude", "Measure", "Variables"]) {
    const item = await pc.toolItem(sheet, n);
    t.items[n] = (await item.count()) > 0 && (await item.isVisible().catch(() => false));
  }
  assert(Object.values(t.items).every(Boolean), "tools: the sheet lists Sketch, Extrude, Measure and the Variables panel", t.items);
  const filter = pc.toolFilter(sheet);
  t.filterFocused = await filter.evaluate((el) => el === document.activeElement).catch(() => null);
  assert(t.filterFocused === false, "tools: Find a tool is there and not focused on open (no keyboard)", t.filterFocused);
  const v = await m.measure(p);
  t.under44 = v.near;
  assert(v.under44 === 0 && v.docOverflowX <= 1 && v.wide === 0, "tools: every cell is 44 px or more and nothing runs off the screen", [...v.small, ...v.near, ...v.wideList]);
  await shot(p, "390x664-e-tools");

  await filter.fill("extr");
  await p.waitForTimeout(300);
  const shownExact = (n) => sheet.getByRole("button", { name: n, exact: true }).or(sheet.getByRole("menuitem", { name: n, exact: true })).filter({ visible: true }).count();
  t.filtered = { extrude: await shownExact("Extrude"), sketch: await shownExact("Sketch"), variables: await shownExact("Variables") };
  assert(t.filtered.extrude > 0 && t.filtered.sketch === 0 && t.filtered.variables === 0, "tools: Find a tool filters the cells (extr: Extrude, no Sketch or Variables)", t.filtered);
  await shot(p, "390x664-e-tools-filtered");
  await filter.fill("");
  await p.waitForTimeout(200);

  const extrude = await pc.toolItem(sheet, "Extrude");
  await extrude.scrollIntoViewIfNeeded();
  await extrude.tap();
  t.sheetClosed = await sheet.waitFor({ state: "hidden", timeout: 5000 }).then(() => true, () => false);
  t.dialog = await p.locator(".feature-dialog").first().waitFor({ timeout: 10000 }).then(() => true, () => false);
  assert(t.sheetClosed && t.dialog, "tools: Extrude closes the sheet and opens its feature dialog", t);
  t.suppressed = await pc.waitSuppressed(p, true, { timeout: 4000 });
  t.boxWhileDialog = await pc.composer(p).first().isVisible().catch(() => false);
  assert(t.suppressed && !t.boxWhileDialog, "tools: while the dialog is open the chat bar steps aside (data-suppressed, no message box)", { state: await pc.barState(p), box: t.boxWhileDialog });
  await shot(p, "390x664-e-extrude-dialog");
  if (t.dialog) await ps.dialogCancel(p);
  t.back = await pc.waitSuppressed(p, false, { timeout: 5000 });
  t.boxAfter = await pc.composer(p).first().isVisible().catch(() => false);
  assert(t.back && t.boxAfter, "tools: after Cancel the chat bar comes back", { state: await pc.barState(p), box: t.boxAfter });
}, p);

await part("390x664: (f) View opens the view menu with Fit; there is no orientation block", async () => {
  const f = (result.view = {});
  const view = p.getByRole("button", { name: "View", exact: true }).filter({ visible: true }).first();
  f.button = await view.boundingBox({ timeout: 3000 }).catch(() => null);
  assert(f.button && f.button.width >= 44 && f.button.height >= 44, "view: a View button of 44 px on the canvas", f.button);
  await view.tap();
  const fit = p.getByRole("menuitem", { name: /^Fit\b/ }).filter({ visible: true }).first();
  f.fit = await fit.waitFor({ timeout: 5000 }).then(() => true, () => false);
  assert(f.fit, "view: its menu has Fit", f.fit);
  await shot(p, "390x664-f-view-menu");
  if (f.fit) {
    await fit.tap();
    f.closed = await fit.waitFor({ state: "hidden", timeout: 3000 }).then(() => true, () => false);
    assert(f.closed, "view: Fit closes the menu", f.closed);
  } else await p.keyboard.press("Escape");
  f.block = await pc.visibleBox(p, ".vp-ob");
  assert(!f.block, "view: no orientation block on the phone", f.block);
}, p);

await part("390x664: (g) Undo in the header undoes the Assistant's change in one tap", async () => {
  const g = (result.undo = {});
  g.before = await pc.modelBounds(p);
  assert(g.before !== null, "undo: the plate is there to undo", g.before);
  const undo = p.locator("header").getByRole("button", { name: "Undo", exact: true }).filter({ visible: true }).first();
  g.button = await undo.boundingBox({ timeout: 3000 }).catch(() => null);
  assert(g.button && g.button.width >= 44 && g.button.height >= 44, "undo: Undo is in the header (not under More), 44 px", g.button);
  await undo.tap();
  g.gone = await waitUntil(async () => (await pc.modelBounds(p)) === null, { timeout: 15000, message: "the plate to go" }).then(() => true, () => false);
  assert(g.gone, "undo: one tap on Undo takes the Assistant's plate away", await pc.modelBounds(p));
  await shot(p, "390x664-g-undone");
}, p);

await part("390x664: (i) simulated system keyboard: the bar sits on it and the header stays at the top (a simulation; device keyboards are unverified)", async () => {
  const k = (result.keyboard = { simulated: true });
  const box = pc.composer(p).first();
  await box.tap();
  await p.evaluate(() => {
    const r = document.documentElement;
    r.setAttribute("data-kb", "");
    r.style.setProperty("--ui-kb-h", "300px");
  });
  try {
    await p.waitForTimeout(500);
    const vh = p.viewportSize().height;
    k.bar = (await pc.barState(p))?.rect ?? null;
    k.header = await pc.visibleBox(p, "header");
    k.focused = await box.evaluate((el) => el === document.activeElement).catch(() => null);
    k.boxVisible = await box.isVisible().catch(() => false);
    assert(k.bar && Math.abs(k.bar.bottom - (vh - 300)) <= 2, "keyboard (simulated): the bar's bottom sits on the keyboard (viewport height − 300 px)", { bar: k.bar, expected: vh - 300 });
    assert(k.header && Math.abs(k.header.y) <= 1, "keyboard (simulated): the header stays at the top", k.header);
    assert(k.boxVisible && k.focused, "keyboard (simulated): the focused message box stays in view", { visible: k.boxVisible, focused: k.focused });
    await shot(p, "390x664-i-keyboard-simulated");
  } finally {
    await p.evaluate(() => {
      const r = document.documentElement;
      r.removeAttribute("data-kb");
      r.style.removeProperty("--ui-kb-h");
      document.activeElement?.blur?.();
    });
  }
}, p);

await part("390x664: (h) switching elements keeps the bar; a Drawing offers to ask in a Component", async () => {
  const h = (result.elements = {});
  const studio = made.names.studio ?? "Component 1", drawing = made.names.drawing ?? "Drawing 1";
  await shell.switchElement(p, studio);
  await waitUntil(async () => (await shell.activeElementTab(p).catch(() => "")) === studio, { timeout: 15000, message: studio });
  h.studioBar = (await pc.waitBar(p, { timeout: 20000 })) ? await pc.barState(p) : null;
  assert(h.studioBar?.state === "bar", `elements: on ${studio} the bar is there, collapsed`, h.studioBar);

  await shell.switchElement(p, drawing);
  await waitUntil(async () => (await shell.activeElementTab(p).catch(() => "")) === drawing, { timeout: 15000, message: drawing });
  const ask = pc.bar(p).getByRole("button", { name: /^Ask the assistant in / }).filter({ visible: true }).first();
  h.ask = await ask.waitFor({ timeout: 15000 }).then(() => true, () => false);
  h.askName = h.ask ? await ask.evaluate((el) => (el.getAttribute("aria-label") || el.textContent || "").trim()) : null;
  h.askBox = h.ask ? await ask.boundingBox() : null;
  h.boxes = await pc.composer(p).filter({ visible: true }).count();
  h.tools = await pc.barButton(p, "Tools").isVisible().catch(() => false);
  assert(h.ask && h.askBox.height >= 44 && h.tools && h.boxes === 0, "elements: a Drawing's bar is Tools and 'Ask the assistant in …' (no message box)", h);
  const v = await m.measure(p);
  assert(v.docOverflowX <= 1 && v.wide === 0 && v.under44 === 0, "elements: the Drawing has nothing off the screen and every control is 44 px or more", { docOverflowX: v.docOverflowX, wide: v.wideList, under44: [...v.small, ...v.near] });
  await shot(p, "390x664-h-drawing-ask");
  if (!h.ask) return;
  const target = h.askName.replace(/^Ask the assistant in\s*/, "").trim();
  await ask.tap();
  h.moved = await waitUntil(async () => (await shell.activeElementTab(p).catch(() => drawing)) !== drawing, { timeout: 15000, message: "a Component" }).then(() => true, () => false);
  h.expanded = await pc.waitState(p, "expanded", { timeout: 15000 });
  h.now = await shell.activeElementTab(p).catch(() => null);
  h.boxAfter = await pc.composer(p).first().isVisible().catch(() => false);
  assert(h.moved && h.expanded && h.now === target && h.boxAfter, "elements: 'Ask the assistant in …' opens that Component with its chat expanded", { target, now: h.now, expanded: h.expanded, box: h.boxAfter });
  await shot(p, "390x664-h-asked-in-component");
  await pc.collapse(p).catch(() => {});
}, p);
await p.context().close();

// ---------------------------------------------------------------- other phone sizes: (a) again
for (const [key, size, viewport, landscape] of [["390x844", "phone", { width: 390, height: 844 }], ["360x640", "phone", { width: 360, height: 640 }], ["750x342", "phone-landscape", null, true]]) {
  const q = await phone(size, { viewport, label: key });
  await part(`${key}: (a) the chat bar at rest, expanded and collapsed (Component 1)`, async () => {
    if (!(await openStudio(q, made.tabs.studio))) throw new Error("no chat bar with a message box");
    await atRest(q, key, { landscape });
  }, q);
  await q.context().close();
}

// ---------------------------------------------------------------- (j) no model, and a slow models list
{
  const q = await phone("phone", { mock: false, label: "no-model" });
  const nm = (result.noModel = { askedAt: 0, releasedAt: 0, answeredAt: 0, models: null, sightings: [], boxSeen: false, boxSeenAt: null });
  // No model whatever this server lends: an empty list from Thrivima's models, and no server Gemini key
  // (/api/health's `gemini`), so the Send case below always runs. The list comes 3 s late: until it does,
  // the chat must not say there is no model.
  await q.route(/\/api\/ai\/platform-models(\?|$)/, async (route) => {
    nm.askedAt ||= Date.now();
    await new Promise((r) => setTimeout(r, 3000));
    nm.releasedAt ||= Date.now();
    try {
      await route.fulfill({ status: 200, json: { models: [] } });
      nm.models = 0;
      nm.answeredAt = Date.now();
    } catch {
      // The page went away while the answer was held back.
    }
  });
  await q.route(/\/api\/health(\?|$)/, async (route) => {
    try {
      const res = await route.fetch();
      const json = await res.json();
      nm.serverGemini ??= json?.gemini === true;
      await route.fulfill({ response: res, json: { ...json, gemini: false } });
    } catch {
      await route.continue().catch(() => {});
    }
  });
  await part("no model: (j) while the platform's models load (3 s late) the bar never says 'Connect a model'", async () => {
    const t0 = Date.now();
    await m.load(q, tabUrl(made.tabs.studio));
    while (Date.now() - t0 < 30000 && !nm.answeredAt) {
      const now = await q.evaluate(({ sel, real }) => {
        // AgentPanel's own box: the Suspense stand-in shows a disabled one of the same name while the chunk loads.
        const box = document.querySelector(sel)?.querySelector(real);
        const r = box?.getBoundingClientRect();
        return { t: Date.now(), text: document.body.innerText, box: !!r && r.width > 2 && r.height > 2 && !box.closest("[hidden]") };
      }, { sel: pc.BAR, real: pc.BOX }).catch(() => ({ t: 0, text: "", box: false }));
      // Only what the page showed before the answer was let through counts (the clocks are the same machine's).
      const loading = nm.askedAt > 0 && now.t >= nm.askedAt && (!nm.releasedAt || now.t < nm.releasedAt);
      if (/Connect a model/i.test(now.text) && (!nm.releasedAt || now.t < nm.releasedAt)) nm.sightings.push(now.t - t0);
      if (now.box && loading && !nm.boxSeen) (nm.boxSeen = true), (nm.boxSeenAt = now.t - t0);
      await q.waitForTimeout(100);
    }
    assert(nm.askedAt > 0 && nm.answeredAt > 0 && nm.models === 0, "no model: the app asked for the platform's models and got the empty list late", nm);
    assert(!nm.sightings.length, "no model: no 'Connect a model' while the models are still loading", nm.sightings);
    assert(nm.boxSeen, "no model: the Assistant's own message box shows while the models load", { boxSeen: nm.boxSeen, askedAt: nm.askedAt && nm.askedAt - t0, releasedAt: nm.releasedAt && nm.releasedAt - t0 });
    await q.waitForTimeout(1500);
    await shot(q, "no-model-resolved");
    if (nm.models !== 0) {
      // Never silent: the forced empty list did not reach the page, so the case could not run.
      nm.sendSkipped = "the empty models list was never served";
      assert(false, "no model: Send with no model runs (the forced empty models list was served)", nm.sendSkipped);
      return;
    }
    const box = pc.composer(q).first();
    await box.tap();
    await box.fill("a bracket");
    await box.press("Enter");
    nm.expanded = await pc.waitState(q, "expanded", { timeout: 12000 });
    nm.kept = await box.inputValue().catch(() => null);
    assert(nm.expanded && nm.kept === "a bracket", "no model: Send with no model expands the chat into setup and keeps the words", { expanded: nm.expanded, kept: nm.kept });
    await shot(q, "no-model-send");
  }, q);
  await q.unrouteAll({ behavior: "ignoreErrors" }).catch(() => {});
  await q.context().close();
}

// ---------------------------------------------------------------- (k) desktop is unchanged; tablet gets the floating chat pill, compact header and collapsible toolbar
{
  const q = await newPage(browser, { ...m.contextFor("desktop"), storageState, label: "desktop" });
  await pc.mockModel(q.context());
  await part("desktop 1440: (k) unchanged: no chat bar, and the Assistant opens in the dock", async () => {
    const k = (result.desktop = {});
    await m.load(q, tabUrl(made.tabs.studio));
    await m.studioReady(q);
    k.chatAtLoad = await q.locator(".phone-chat").count();
    await shell.palette(q, "Assistant");
    k.panel = await q.locator('[data-dock-panel="assistant"]').waitFor({ timeout: 15000 }).then(() => true, () => false);
    await pc.composer(q).first().waitFor({ timeout: 30000 }).catch(() => {});
    k.boxes = await pc.composer(q).count();
    k.chat = await q.locator(".phone-chat").count();
    k.dom = await q.evaluate(() => ({
      frame: !!document.querySelector(".ui-dock-frame [data-dock-panel=assistant]"),
      sheet: !!document.querySelector(".ui-sheet"),
      compactHeader: !!document.querySelector(".sh-header.is-compact"),
      rail: !!document.querySelector(".ui-dock-rail"),
    }));
    assert(k.chatAtLoad === 0 && k.chat === 0, "desktop 1440: no .phone-chat at all", { atLoad: k.chatAtLoad, after: k.chat });
    assert(k.panel && k.boxes === 1, "desktop 1440: panel.assistant opens [data-dock-panel=assistant] in DockHost, with one message box", k);
    assert(k.dom.frame && !k.dom.sheet && !k.dom.compactHeader && k.dom.rail, "desktop 1440: the Assistant is in the side dock, no sheets, no compact header, the rail stays", k.dom);
    await shot(q, "k-desktop-assistant");
  }, q);
  await q.context().close();
}
{
  const q = await newPage(browser, { ...m.contextFor("tablet"), storageState, label: "tablet" });
  await pc.mockModel(q.context());
  await part("iPad Mini: (k) floating chat pill at rest, right-side drawer when opened, collapsible toolbar, rail stays", async () => {
    const k = (result.tablet = {});
    await m.load(q, tabUrl(made.tabs.studio));
    await m.studioReady(q);
    await pc.waitBar(q);
    k.rest = await pc.barState(q);
    k.compact = await q.locator(".phone-chat").getAttribute("data-compact");
    k.rail = await q.locator(".ui-dock-rail").isVisible().catch(() => false);
    assert(k.rest?.state === "bar" && k.compact === "tablet" && k.rail, "iPad Mini: floating tablet chat pill starts collapsed beside the rail", k);
    await shell.palette(q, "Assistant");
    k.expanded = await pc.waitState(q, "expanded", { timeout: 12000 });
    k.boxes = await pc.composer(q).count();
    assert(k.expanded && k.boxes === 1, "iPad Mini: panel.assistant expands the floating chat drawer with one message box", k);
    await pc.collapse(q);
    // Collapsible toolbar: Hide toolbar slides it away and Show toolbar brings it back.
    await q.getByRole("button", { name: "Hide toolbar", exact: true }).click();
    k.pullVisible = await q.getByRole("button", { name: "Show toolbar", exact: true }).isVisible().catch(() => false);
    assert(k.pullVisible, "iPad Mini: Hide toolbar retracts the toolbar and shows the slide-down pill", k);
    await q.getByRole("button", { name: "Show toolbar", exact: true }).click();
    await shot(q, "k-tablet-assistant");
  }, q);
  await q.context().close();
}

writeFileSync(join(out, "mobile-chat.json"), JSON.stringify(result, null, 2));
await finish(browser, result);
