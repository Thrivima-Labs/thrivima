// Measures the layout the way docs/design/IA.md section 1 states it: what the tool strip holds and shows in each
// mode, how far the ten everyday commands are, what a feature row says, and what the element tabs do at 6 and 12
// tabs and at 1280 px. Numbers only; it changes nothing. Run it on any build to compare.
// @e2e-modes: server
// Usage: node e2e/visual/layout-diagnose.mjs <url> <out> [--label base]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, finish, launch, step } from "../lib/common.mjs";
import { ensureLayoutState } from "../lib/layoutDoc.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";

const argv = process.argv.slice(2);
const label = argv.includes("--label") ? argv[argv.indexOf("--label") + 1] : "base";
const { url, out } = args(argv.filter((a, i) => !a.startsWith("--") && !(argv[i - 1] ?? "").startsWith("--")));
const { browser, page } = await launch({ viewport: { width: 1600, height: 1000 } });
const state = await ensureLayoutState(page, url, out);
const facts = { label, at: new Date().toISOString(), viewport: "1600x1000" };

async function open(doc, { wait = true } = {}) {
  await shell.openDocument(page, url, doc);
  await page.reload();
  await shell.waitLive(page);
  if (wait) await ps.bodies(page, { atLeast: 1 });
  await ps.waitIdle(page);
  await page.getByRole("button", { name: "Close the colour key" }).click({ timeout: 1500 }).catch(() => undefined);
  await page.waitForTimeout(600);
}

/** Every stop of a toolbar as drawn now: name, whether its label shows, its group, where it is. */
const strip = (name) =>
  page.evaluate((name) => {
    const bar = [...document.querySelectorAll('[role="toolbar"]')].find((b) => b.getAttribute("aria-label") === name);
    if (!bar) return null;
    const r = bar.getBoundingClientRect();
    const stops = [...bar.querySelectorAll("[data-tb-stop]")].filter((el) => el.getClientRects().length && !el.closest(".ui-tb-measure"));
    const items = stops.map((el) => {
      const b = el.getBoundingClientRect();
      return {
        name: el.getAttribute("aria-label") ?? el.textContent.trim(),
        labelled: !!el.querySelector(".ui-tb-label") || (!el.querySelector("svg") && !!el.textContent.trim()),
        chevron: el.classList.contains("ui-tb-chevron"),
        group: el.closest('[role="group"]')?.getAttribute("aria-label") ?? (el.closest(".ui-tb-trailing") ? "(end)" : el.closest(".ui-tb-leading") ? "(start)" : ""),
        keys: el.getAttribute("aria-keyshortcuts"),
        disabled: el.getAttribute("aria-disabled") === "true",
        x: Math.round(b.left),
        w: Math.round(b.width),
      };
    });
    const tools = items.filter((i) => !i.chevron);
    return {
      width: Math.round(r.width),
      step: bar.getAttribute("data-step"),
      stops: items.length,
      tools: tools.length,
      labelled: tools.filter((i) => i.labelled).length,
      iconOnly: tools.filter((i) => !i.labelled).length,
      groups: [...new Set(tools.map((i) => i.group))],
      hasMore: tools.some((i) => i.name === "More"),
      items: tools.map((i) => `${i.labelled ? "" : "·"}${i.name}`),
      detail: tools,
    };
  }, name);

/** Opens a toolbar's More menu and counts what is in it (submenus opened one by one are counted by their rows). */
async function moreOf(name) {
  const bar = page.getByRole("toolbar", { name });
  const more = bar.getByRole("button", { name: "More", exact: true });
  if (!(await more.count())) return { count: 0, items: [] };
  await more.click();
  const items = await page.locator('[role="menu"] [role="menuitem"]').evaluateAll((els) => els.map((e) => ({ name: e.textContent.trim(), sub: e.getAttribute("aria-haspopup") === "menu" })));
  const labels = await page.locator('[role="menu"] .ui-menu-label').allInnerTexts().catch(() => []);
  await page.keyboard.press("Escape");
  return { count: items.length, submenus: items.filter((i) => i.sub).length, sections: labels, items: items.map((i) => `${i.name}${i.sub ? " ›" : ""}`) };
}

/** What each list on a strip holds: every button with a caret and every split's list, opened one at a time. */
async function listsOf(name) {
  const bar = page.getByRole("toolbar", { name });
  const openers = await bar.locator(".ui-tb-btn.has-caret:not(.ui-tb-more), .ui-tb-btn.ui-tb-chevron").evaluateAll((els) => els.filter((e) => e.getClientRects().length && !e.closest(".ui-tb-measure") && e.getAttribute("aria-disabled") !== "true").map((e) => e.getAttribute("aria-label")));
  const out = {};
  for (const opener of openers) {
    await bar.getByRole("button", { name: opener, exact: true }).first().click();
    await page.locator('[role="menu"]').first().waitFor({ timeout: 3000 }).catch(() => undefined);
    out[opener] = await page.locator('[role="menu"] [role="menuitem"]').evaluateAll((els) => els.map((e) => `${e.textContent.trim().replace(/(Shift|Ctrl|Alt)\+.*$/, "")}${e.getAttribute("aria-haspopup") === "menu" ? " ›" : ""}`));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(150);
  }
  return out;
}

step("1 the tool strip, Model mode");
await open(state.docs.six.doc);
// A panel that is open when the document opens narrows the strip: measure with it, then without.
const openPanel = () => page.evaluate(() => document.querySelector('.ui-dock-rail button[aria-expanded="true"]')?.getAttribute("aria-label") ?? null);
facts.openOnArrival = await openPanel();
if (facts.openOnArrival) {
  facts.modelWithPanel = await strip("Component tools");
  facts.modelWithPanelMore = await moreOf("Component tools");
  await page.getByRole("button", { name: facts.openOnArrival, exact: true }).first().click();
  await page.waitForTimeout(700);
}
facts.model = await strip("Component tools");
facts.modelMore = await moreOf("Component tools");
facts.modelLists = await listsOf("Component tools");
await page.getByRole("button", { name: "Find tool", exact: true }).first().click();
facts.findTool = { rows: await page.locator(".ps-find-row").count() };
await page.keyboard.press("Escape");

step("2 the ten everyday commands");
const TEN = ["Sketch", "Extrude", "Revolve", "Fillet", "Chamfer", "Hole", "Shell", "Linear pattern", "Mirror", "Plane"];
facts.distance = TEN.map((name) => {
  const d = facts.model.detail.find((i) => i.name === name);
  const inMore = facts.modelMore.items.some((i) => i.replace(" ›", "") === name);
  const inList = Object.entries(facts.modelLists).find(([, items]) => items.includes(name))?.[0] ?? null;
  return {
    command: name,
    onStrip: !!d,
    labelled: !!d?.labelled,
    list: inList,
    clicks: d ? 1 : inList || inMore ? 2 : null,
    key: d?.keys ?? null,
    keystrokes: d?.keys ? d.keys.split("+").length : null,
    viaFind: `1 click + ${name.length} keys + Enter`,
    discover: d ? (d.labelled ? "named on the strip" : "icon only; the name is in a tooltip") : inList ? `named in the ${inList} list` : inMore ? "behind More" : "in a menu or Find tool only",
  };
});

step("3 the tool strip in other modes");
// Analysis is a panel, not a mode: the strip is the same with it open.
await page.getByRole("button", { name: "Analysis", exact: true }).first().click();
await page.getByRole("region", { name: "Analysis", exact: true }).waitFor({ timeout: 15000 });
await page.waitForTimeout(800);
const withPanel = await strip("Component tools");
facts.analysis = { tools: withPanel.tools, labelled: withPanel.labelled, hasMore: withPanel.hasMore, width: withPanel.width, more: (await moreOf("Component tools")).count, sameSetAsWithAnyPanel: JSON.stringify(withPanel.items) === JSON.stringify((facts.modelWithPanel ?? facts.model).items), items: withPanel.items };
await page.getByRole("button", { name: "Analysis", exact: true }).first().click();
await page.waitForTimeout(400);
// Sketch: the strip is replaced by the sketch tools.
await page.locator(".tree .feat").filter({ hasText: "Bracket profile" }).first().dblclick();
await page.getByRole("toolbar", { name: "Sketch tools" }).waitFor({ timeout: 20000 });
await page.waitForTimeout(1200);
facts.sketch = await strip("Sketch tools");
facts.sketchMore = await moreOf("Sketch tools");
facts.sketchOtherBars = await page.evaluate(() => [...document.querySelectorAll('[role="toolbar"]')].filter((b) => b.getClientRects().length).map((b) => b.getAttribute("aria-label")));
await page.getByRole("toolbar", { name: "Sketch tools" }).getByRole("button", { name: "Cancel", exact: true }).click();
await page.getByRole("button", { name: "Exit sketch", exact: true }).click({ timeout: 3000 }).catch(() => undefined);
await page.getByRole("toolbar", { name: "Component tools" }).waitFor({ timeout: 20000 });
// Manufacture is another tab with its own strip.
await shell.openElementTab(page, "Manufacture");
await page.getByRole("toolbar", { name: "Manufacture tools" }).waitFor({ timeout: 30000 });
await page.waitForTimeout(1500);
facts.manufacture = await strip("Manufacture tools");
facts.manufactureMore = await moreOf("Manufacture tools");
for (const [tab, bar, key] of [["Shelf assembly", "Assembly tools", "assembly"], ["Bracket drawing", "Drawing tools", "drawing"]]) {
  await shell.openElementTab(page, tab);
  await page.getByRole("toolbar", { name: bar }).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  facts[key] = await strip(bar);
  facts[`${key}More`] = await moreOf(bar);
}

step("4 the strip at 1280 px");
await shell.openElementTab(page, "Bracket");
await page.getByRole("toolbar", { name: "Component tools" }).waitFor({ timeout: 20000 });
await page.setViewportSize({ width: 1280, height: 800 });
await page.waitForTimeout(900);
facts.model1280 = await strip("Component tools");
facts.model1280More = await moreOf("Component tools");
// A tool whose x differs between the two widths has moved under the pointer.
facts.moved = facts.model.detail.filter((a) => facts.model1280.detail.some((b) => b.name === a.name && b.x !== a.x)).map((a) => `${a.name}: ${a.x} → ${facts.model1280.detail.find((b) => b.name === a.name).x}`);
await page.setViewportSize({ width: 1600, height: 1000 });
await page.waitForTimeout(600);

step("5 the feature list");
const rows = () =>
  page.locator(".tree .feat").evaluateAll((els) =>
    els.map((r) => ({
      text: r.innerText.replace(/\s+/g, " ").trim(),
      aria: r.getAttribute("aria-label"),
      error: r.classList.contains("has-error"),
      h: Math.round(r.getBoundingClientRect().height),
    })),
  );
const treeWords = /used by|feeds|from |blocks|blocked|part \d/i;
facts.tree = { rows: await rows() };
facts.tree.says = {
  count: facts.tree.rows.length,
  namesAConsumer: facts.tree.rows.filter((r) => treeWords.test(r.text)).length,
  groups: await page.locator(".tree .ps-folder-row").count(),
  height: await page.locator(".tree").evaluate((t) => Math.round(t.getBoundingClientRect().height)),
  panelHeight: await page.locator(".ps-features-body").evaluate((t) => Math.round(t.getBoundingClientRect().height)),
};
await open(state.docs.failed.doc);
facts.treeFailed = { rows: (await rows()).filter((r) => r.error), status: await ps.status(page), namesWhatItBlocks: (await rows()).filter((r) => /blocks|blocked/i.test(r.text)).length };
facts.treeFailed.band = await page.evaluate(() => document.querySelector(".sh-verdict")?.innerText ?? null);

step("6 the element tabs");
const tabs = async () =>
  page.evaluate(() => {
    const list = document.querySelector(".sh-etabs-list");
    const l = list.getBoundingClientRect();
    const all = [...list.querySelectorAll("[data-tab-id]")].map((t) => {
      const r = t.getBoundingClientRect();
      const name = t.querySelector(".sh-etab-name");
      return { name: name?.textContent ?? "", w: Math.round(r.width), inView: r.left >= l.left - 1 && r.right <= l.right + 1, cut: name ? name.scrollWidth > name.clientWidth + 1 : false, aria: t.getAttribute("aria-label"), chips: t.querySelectorAll(".sh-etab-chip, .ui-badge, .ui-status-dot").length };
    });
    return {
      tabs: all.length,
      inView: all.filter((t) => t.inView).length,
      cutShort: all.filter((t) => t.cut).length,
      withState: all.filter((t) => t.chips).length,
      stripWidth: Math.round(l.width),
      scrolls: list.scrollWidth > list.clientWidth + 1,
      scrollButtons: !!document.querySelector('[aria-label="Scroll tabs right"]'),
      names: all.map((t) => `${t.name}${t.inView ? "" : " (out of view)"}`),
      widths: all.map((t) => t.w),
    };
  });
await open(state.docs.six.doc);
facts.tabs6 = await tabs();
await open(state.docs.twelve.doc);
facts.tabs12 = await tabs();
await page.setViewportSize({ width: 1280, height: 800 });
await page.waitForTimeout(900);
facts.tabs12at1280 = await tabs();
await page.setViewportSize({ width: 1600, height: 1000 });
// Keys that switch tabs today.
await page.locator(".studio-view canvas").first().click({ position: { x: 300, y: 300 } }).catch(() => undefined);
const before = await shell.activeElementTab(page);
await page.keyboard.press("Control+Tab").catch(() => undefined);
await page.waitForTimeout(400);
const afterCtrlTab = await shell.activeElementTab(page);
await page.keyboard.press("Alt+2").catch(() => undefined);
await page.waitForTimeout(400);
facts.tabKeys = { ctrlTab: before !== afterCtrlTab, alt2: (await shell.activeElementTab(page)) !== afterCtrlTab };

step("7 the window");
await open(state.docs.six.doc);
facts.window = await page.evaluate(() => {
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const rail = document.querySelector(".ui-dock-rail");
  return {
    header: box(".sh-header, header"),
    toolbar: box(".studio-toolbar"),
    left: box(".studio-tree"),
    view: box(".studio-view"),
    rail: box(".ui-dock-rail"),
    railButtons: rail ? rail.querySelectorAll("button").length : 0,
    railNames: rail ? [...rail.querySelectorAll("button")].map((b) => b.getAttribute("aria-label")) : [],
    status: box(".studio-status"),
    tabs: box(".sh-etabs"),
    canvasShare: (() => {
      const v = document.querySelector(".studio-view")?.getBoundingClientRect();
      return v ? Math.round((v.width * v.height * 1000) / (innerWidth * innerHeight)) / 10 : null;
    })(),
  };
});

writeFileSync(join(out, `diagnosis-${label}.json`), JSON.stringify(facts, null, 2));
const short = { ...facts, modelWithPanel: facts.modelWithPanel && { ...facts.modelWithPanel, detail: undefined }, model: { ...facts.model, detail: undefined }, model1280: { ...facts.model1280, detail: undefined }, sketch: facts.sketch && { ...facts.sketch, detail: undefined }, manufacture: facts.manufacture && { ...facts.manufacture, detail: undefined }, assembly: facts.assembly && { ...facts.assembly, detail: undefined }, drawing: facts.drawing && { ...facts.drawing, detail: undefined } };
console.log(JSON.stringify(short, null, 1));
await finish(browser, {});
