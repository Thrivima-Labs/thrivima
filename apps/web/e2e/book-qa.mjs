// @e2e-modes: server
// E2E: the book QA pass after the data-loss merge.
// 1. Esc closes a toolbar split menu and Ctrl+K pressed at once, while the menu still plays its closing
//    animation, opens the command palette (the closing menu used to swallow the key).
// 2. Fillet on two curves where a typed polar point left a construction line along the drawn radial line
//    (book 2d-34): the pick takes the drawn line, the radius box opens and the R5 is stored. Which of the
//    two a click took was a rounding-error coin toss, so this flow can pass without the fix; the
//    tie-break itself is pinned by hitTest.test.ts.
// Usage: node e2e/book-qa.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { calibrate, hideDims, hideGlyphs } from "./lib/bookDraw.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};
const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);
const docId = await shell.newDocument(page);
await shell.waitLive(page).catch(() => {});
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);

const key = async (k) => {
  await page.keyboard.press(k);
  await page.waitForTimeout(150);
};
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 20 });
  await page.waitForTimeout(80);
  await key("Enter");
};

step("1. Esc on a split menu, then Ctrl+K at once");
// The palette's code arrives while the app is idle: let it, so only the menu can be in the way.
await page.waitForTimeout(3000);
await sk.toolbar(page).getByRole("button", { name: "More fillet tools" }).click();
await page.getByRole("menu").first().waitFor();
await page.keyboard.press("Escape");
result.menuClosing = await page.evaluate(() => document.activeElement?.closest?.("[role=menu]")?.getAttribute("data-state") ?? null);
await page.keyboard.press("Control+k");
result.palette = await page.getByRole("combobox").first().waitFor({ timeout: 3000 }).then(() => true, () => false);
assert(result.palette, "Ctrl+K right after Esc closed a menu opens the command palette", result);
await key("Escape");

step("2. fillet beside a polar point's construction line");
const ui = { click: (l) => l.click(), tap: (l) => l.click() };
await hideDims(ui, page);
await hideGlyphs(ui, page);
let m = await calibrate(page);
const c0 = await canvasCenter(page);
const pol = (r, a) => {
  const q = m(r * Math.cos((a * Math.PI) / 180), r * Math.sin((a * Math.PI) / 180));
  return [c0.x + q[0], c0.y + q[1]];
};
// The 2d-34 corner: the radial end of a band, typed in polar, and the band's outer arc ending on it.
await key("l");
await typed("44.55<210");
await typed("74.6<210");
await key("Escape");
await key("Escape");
await key("Alt+a");
// The pointer on the bulge side of the chord (its middle is at R37.3), inside the default view.
await page.mouse.move(...pol(60, 150), { steps: 3 });
await typed("74.6<90");
await typed("74.6<210");
await typed("74.6");
await key("Escape");
await key("Escape");
// Fit (F), as the survey did: the band is larger than the default view.
await key("f");
await page.waitForTimeout(500);
m = await calibrate(page);
// A click on the radial line, where the construction line from the origin lies too, then on the arc.
await key("Shift+F");
await page.mouse.click(...pol(68, 210));
await page.waitForTimeout(200);
await page.mouse.click(...pol(74.6, 206));
const box = page.locator(".sk-fillet-box input");
result.filletBox = await box.waitFor({ timeout: 3000 }).then(() => true, () => false);
result.status = (await sk.sketchStatus(page)).replace(/\n/g, " | ");
if (!result.filletBox) await shot(page, "qa-fillet-miss");
assert(result.filletBox, "the line and the arc open the radius box", { status: result.status, at: [pol(68, 210), pol(74.6, 206)] });
if (result.filletBox) {
  await page.keyboard.type("5", { delay: 20 });
  await key("Enter");
}
await key("Escape");
await key("Control+Enter");
await page.getByRole("button", { name: "Finish sketch" }).first().waitFor({ state: "hidden", timeout: 15000 });
const doc = (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const studio = Object.values(doc.tabs).find((t) => t.kind?.type === "part_studio");
const f = Object.values(studio.kind.features).find((x) => x.kind === "sketch");
const S = f.params.geometry.v;
const P = Object.fromEntries(S.points.map((q) => [q.id, [q.x, q.y]]));
const radius = (e) => Math.hypot(P[e.start][0] - P[e.center][0], P[e.start][1] - P[e.center][1]);
result.arcs = S.entities.filter((e) => e.type === "arc").map((e) => +radius(e).toFixed(3));
assert(result.arcs.some((r) => Math.abs(r - 5) < 1e-6), "the R5 between the radial line and the arc is stored", result.arcs);

await finish(browser, page, result);
