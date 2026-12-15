// axe-core (WCAG 2.2 A/AA) on what the layout pass changed (docs/design/IA.md), in both themes: the shell with the
// feature list in Progress, the same list in Build order, a document with failing features, the bottom strip's
// searchable list of elements, and the window at 1024 px with a panel open (the dock that now takes its width).
// Usage: node e2e/visual/layout-axe.mjs <url> <out>
// @e2e-modes: server
// @e2e-timeout: 900
import { args, assert, finish, launch, step } from "../lib/common.mjs";
import { axeScan, violationCount, writeAxeReport } from "../lib/axe.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";
import { ensureLayoutState } from "../lib/layoutDoc.mjs";

const { url, out } = args(process.argv.slice(2));
const { browser, page } = await launch({ viewport: { width: 1600, height: 1000 } });
const state = await ensureLayoutState(page, url, out);
const scans = [];

async function open(doc, theme) {
  await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), ["graphicad.pref.theme", theme]);
  await shell.openDocument(page, url, doc);
  await page.reload();
  await shell.waitLive(page);
  await ps.bodies(page, { atLeast: 1 }).catch(() => undefined);
  await ps.waitIdle(page).catch(() => undefined);
  await page.waitForTimeout(600);
}
const view = async (label) => {
  await page.getByRole("radio", { name: label, exact: true }).or(page.getByRole("button", { name: label, exact: true })).first().click();
  await page.waitForTimeout(500);
};

for (const theme of ["dark", "light"]) {
  step(`${theme}: Progress, Build order, failing features, the element list, 1024 px`);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await open(state.docs.six.doc, theme);
  scans.push(await axeScan(page, `${theme}: the shell, feature list in Progress`));
  await view("Build order");
  scans.push(await axeScan(page, `${theme}: the feature list in Build order`));
  await view("Progress");
  await open(state.docs.failed.doc, theme);
  scans.push(await axeScan(page, `${theme}: failing features (causes and what they hold up)`));
  await open(state.docs.twelve.doc, theme);
  await page.keyboard.press("Alt+0");
  await page.getByRole("listbox", { name: "Tabs" }).waitFor({ timeout: 5000 });
  scans.push(await axeScan(page, `${theme}: twelve elements, the searchable element list open`));
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1024, height: 768 });
  await open(state.docs.six.doc, theme);
  scans.push(await axeScan(page, `${theme}: 1024 px with a panel open`));
}
writeAxeReport(out, scans, { title: "Layout pass, axe-core WCAG 2.2 A/AA" });
const n = violationCount(scans);
assert(n === 0, `axe: 0 failing nodes across ${scans.length} scans in both themes`, scans.filter((s) => s.violations.length).map((s) => ({ name: s.name, v: s.violations.map((v) => `${v.id} ×${v.nodes.length}: ${v.nodes[0]?.target}`) })));
await finish(browser, { scans: scans.length, failingNodes: n });
