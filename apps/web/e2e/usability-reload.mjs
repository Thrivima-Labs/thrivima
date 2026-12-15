// @e2e-modes: server
// E2E (usability run, P0 item 1): the actions the workbook run saw end in a full "Loading Thrivima…"
// reload, done back to back with no settling waits: Finish sketch, open Extrude at once, Symmetric,
// Opposite direction, a second region ticked, Enter, the first toolbar click straight after, Esc, a
// fast Fillet click, Delete, Undo, Tab in a pattern's Count, Discard. Counts page loads (after the
// first), renderer crashes, and the JS heap per round, so a leak that would end in a crashed or
// discarded tab shows too.
// Usage: node e2e/usability-reload.mjs [url] [outDir]   (ROUNDS=n, default 8)
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const rounds = Number(process.env.ROUNDS ?? 8);
const { browser, page } = await launch();
const result = { rounds, loads: 0, crashes: 0, navigations: [], heapMB: [], errors: [] };
page.on("load", () => result.loads++);
page.on("crash", () => result.crashes++);
page.on("framenavigated", (f) => {
  if (f === page.mainFrame()) result.navigations.push(f.url());
});

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
const loads0 = result.loads;
const navs0 = result.navigations.length;

const heap = async () => page.evaluate(() => (performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : -1)).catch(() => -1);
const press = (k) => page.keyboard.press(k).catch(() => {});
const typedFast = async (t) => {
  await page.keyboard.type(t, { delay: 10 });
  await press("Enter");
};
const kinds = async () => {
  const d = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
  const st = Object.values(d?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
  return Object.values(st?.kind?.features ?? {}).map((f) => f.kind).join(",");
};
result.trace = [];
const tryStep = async (name, fn) => {
  try {
    await fn();
  } catch (e) {
    result.errors.push(`${name}: ${String(e).split("\n")[0]}`);
  }
  if (process.env.TRACE) {
    await page.waitForTimeout(800);
    result.trace.push(`${name}: ${await kinds()}`);
    await shot(page, `trace-${result.trace.length}-${name}`);
  }
};

for (let r = 0; r < rounds; r++) {
  step(`round ${r + 1}`);
  const c = await canvasCenter(page);
  await tryStep("sketch", async () => {
    await ps.sketchOnPlane(page, "Top");
    await sk.waitSketch(page);
    await press("r");
    await typedFast(`${r * 50}, 0`);
    await typedFast(`${r * 50 + 30}, 20`);
    await press("r");
    await typedFast(`${r * 50 + 5}, 25`);
    await typedFast(`${r * 50 + 25}, 35`);
    await press("Escape");
    // Finish, and Extrude at once: no wait for the regenerate.
    await press("Control+Enter");
    await press("Shift+E");
  });
  await tryStep("extrude", async () => {
    await page.locator(".feature-dialog").first().waitFor({ timeout: 8000 });
    const end = page.locator(".feature-dialog").getByRole("combobox").first();
    await end.click({ timeout: 3000 });
    await page.getByRole("option", { name: "Symmetric", exact: true }).click({ timeout: 3000 });
    await page.locator(".feature-dialog").getByText("Opposite direction").click({ timeout: 3000 });
    await page.locator(".feature-dialog .ui-ref-more").first().click({ timeout: 3000 });
    const rows = page.locator(".ui-ref-list").getByRole("menuitemcheckbox");
    await rows.nth(1).click({ timeout: 3000 });
    await press("Escape");
    await press("Enter");
  });
  // The first toolbar click straight after the regenerate, then Esc, then a fast fillet click.
  await tryStep("toolbar", async () => {
    await page.getByRole("button", { name: "Fillet", exact: true }).first().click({ timeout: 5000 });
    await press("Escape");
    await page.getByRole("button", { name: "Fillet", exact: true }).first().click({ timeout: 5000 });
    await page.mouse.click(c.x + 20, c.y - 20);
    await page.mouse.click(c.x + 40, c.y - 10);
    await press("Escape");
  });
  // Delete the newest feature from the tree, then Undo.
  await tryStep("delete", async () => {
    const rows = page.locator(".tree [role=treeitem]").filter({ hasText: /^\s*\d*\s*Extrude \d+/ });
    await rows.last().click({ timeout: 3000 });
    await press("Delete");
    await press("Control+z");
  });
  // A linear pattern: Tab out of Count, then cancel (Discard).
  await tryStep("pattern", async () => {
    await page.getByRole("button", { name: "Find tool", exact: true }).first().click({ timeout: 3000 });
    await page.getByRole("combobox", { name: "Find a tool" }).fill("Linear pattern");
    await press("Enter");
    const count = page.locator("#fp-count");
    await count.click({ timeout: 5000 });
    await page.keyboard.type("4");
    await press("Tab");
    await press("Escape");
    await press("Escape");
  });
  result.heapMB.push(await heap());
}
await ps.waitIdle(page).catch(() => {});
const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const studio = Object.values(doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
result.features = {};
for (const f of Object.values(studio?.kind?.features ?? {})) result.features[`${f.kind}${f.kind === "extrude" ? `:${f.params.end?.v}${f.params.flip?.v ? ":flip" : ""}` : ""}`] = (result.features[`${f.kind}${f.kind === "extrude" ? `:${f.params.end?.v}${f.params.flip?.v ? ":flip" : ""}` : ""}`] ?? 0) + 1;
// After a forced collection where the browser allows it: what the session really keeps.
await page.evaluate(() => (globalThis.gc ? globalThis.gc() : undefined)).catch(() => {});
result.heapEndMB = await heap();
result.reloads = result.loads - loads0;
result.newNavigations = result.navigations.slice(navs0);
assert(result.crashes === 0, "the page never crashed", result.crashes);
assert(result.reloads === 0, "no full page reload across the rounds", { reloads: result.reloads, navigations: result.newNavigations });
await finish(browser, result);
