// @e2e-modes: server
// E2E: sketch work is never lost (book survey 2d-a). Trimming a circle between two typed tangent lines no
// longer over-defines the sketch; a Finish the server turns down keeps the sketch in this browser and says so;
// digits typed into a tool's own field (Tangent circle radius, pattern Count) go to that field; typed steps of
// the 3-point arc and the arc slot work with the pointer off the canvas; Enter on the canvas applies a pattern;
// a sketch open at a reload opens again with its work, also when the server was unreachable for a while;
// a quick Esc double tap at rest never asks "Exit sketch?".
// Usage: node e2e/book-dataloss.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

// The server's answer to a Finish can be turned into a refusal, as a server that rejects the edit would send.
let refuseGeometry = false;
await page.routeWebSocket(/\/api\/ws\//, (ws) => {
  const server = ws.connectToServer();
  ws.onMessage((m) => {
    const text = String(m);
    if (refuseGeometry && text.includes('"set_param"') && text.includes('"geometry"')) {
      const { cseq } = JSON.parse(text);
      ws.send(JSON.stringify({ t: "reject", cseq, error: "e2e: turned down" }));
      return;
    }
    server.send(m);
  });
});

const { mode } = await shell.start(page, url);
assert(mode === "server", "a gc-server answers behind the app", mode);

const sketchesOf = async (id) => {
  const doc = (await api(page, "GET", `/documents/${id}/branches/main`)).doc;
  const studio = Object.values(doc?.tabs ?? {}).find((t) => t.kind?.type === "part_studio");
  const own = (s) => (s?.entities ?? []).filter((e) => !e.id.startsWith("ref"));
  return Object.values(studio?.kind?.features ?? {})
    .filter((f) => f.kind === "sketch")
    .sort((a, b) => (a.order < b.order ? -1 : 1))
    .map((f) => ({ name: f.name, entities: own(f.params.geometry?.v) }));
};
const typed = async (text) => {
  await page.keyboard.type(text, { delay: 20 });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(250);
};
const status = async () => (await sk.sketchStatus(page)).replace(/\n/g, " | ");
/** Plane mm → page px, read from the Point tool's readout under the pointer (Shift: no snapping). */
async function calibrate() {
  const c = await canvasCenter(page);
  await page.keyboard.press("p");
  await page.waitForTimeout(150);
  const read = async (dx, dy) => {
    await page.mouse.move(c.x + dx, c.y + dy, { steps: 2 });
    await page.waitForTimeout(150);
    const t = await page.locator(".sk-hud .sk-hud-readout").first().innerText().catch(() => "");
    return (t.replace(/−/g, "-").match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
  };
  await page.keyboard.down("Shift");
  const a = await read(-200, 150);
  const b = await read(200, -150);
  await page.keyboard.up("Shift");
  await page.keyboard.press("Escape");
  if (a.length < 2 || b.length < 2) throw new Error(`no pointer readout to calibrate with: ${JSON.stringify({ a, b })}`);
  const k = 400 / (b[0] - a[0]), ky = 300 / (b[1] - a[1]);
  return (x, y) => [c.x - 200 + (x - a[0]) * k, c.y + 150 - (y - a[1]) * ky];
}
const parkPointer = async () => {
  const tree = await page.locator(".tree").first().boundingBox();
  await page.mouse.move(tree.x + 40, tree.y + 40);
};

step("A new document");
await page.getByRole("button", { name: "New document" }).first().click();
await page.keyboard.type("Data loss", { delay: 20 });
await page.keyboard.press("Enter");
const docId = await waitUntil(() => shell.docId(page), { timeout: 20000, message: "the new document" });
await page.locator(".tree").getByText("Top", { exact: true }).first().waitFor({ timeout: 30000 });
await shell.waitLive(page).catch(() => {});

// ---------------------------------------------------------------- item 1: trim beside typed tangent lines
step("Trim the lobe below two typed tangent lines: nothing conflicts");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await page.keyboard.press("c");
await page.keyboard.type("30", { delay: 20 });
await page.keyboard.press("Tab");
await typed("0,65");
await page.keyboard.press("Escape");
for (const s of [-1, 1]) {
  await page.keyboard.press("l");
  await typed(`${s * 24.754},31`);
  await typed(`${s * 14.478},68.923`);
  await page.keyboard.press("Escape");
}
await page.keyboard.press("f");
await page.waitForTimeout(600);
const px = await calibrate();
await page.keyboard.press("t");
const a = (235 * Math.PI) / 180;
await page.mouse.click(...px(15 * Math.cos(a), 65 + 15 * Math.sin(a)));
await page.waitForTimeout(500);
await page.keyboard.press("Escape");
result.trimStatus = await status();
await shot(page, "dl-1-trim");
assert(!/over-defined|conflict/i.test(result.trimStatus), "the trimmed lobe's new ends are not held on lines that only touch it", result.trimStatus);

step("A Finish the server turns down keeps the sketch in this browser and says so");
refuseGeometry = true;
await sk.finish(page);
const notSaved = page.getByText("Sketch 1 was not saved", { exact: true });
await notSaved.waitFor({ timeout: 15000 });
refuseGeometry = false;
result.refused = { stored: (await sketchesOf(docId))[0]?.entities.length ?? -1, drafts: await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("graphicad.sketchDraft.")).length) };
await shot(page, "dl-1-refused");
assert(result.refused.drafts === 1, "the refused sketch is kept in this browser", result.refused);
await page.getByRole("button", { name: "Resume editing" }).first().click();
await sk.waitSketch(page);
result.resumed = await status();
assert(!/^Empty sketch/.test(result.resumed), "Resume editing brings the drawn sketch back", result.resumed);
await sk.finish(page);
await waitUntil(async () => ((await sketchesOf(docId))[0]?.entities.length ?? 0) === 3, { timeout: 15000, message: "the sketch stored" }).catch(() => {});
result.stored1 = (await sketchesOf(docId))[0]?.entities.map((e) => e.type);
assert(result.stored1?.length === 3 && result.stored1.filter((t) => t === "arc").length === 1, "Finish stores what the editor showed: the lobe arc and the two lines", result.stored1);
await page.waitForTimeout(500);
result.draftsAfter = await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("graphicad.sketchDraft.")).length);
assert(result.draftsAfter === 0, "once the document holds it, the draft goes", result.draftsAfter);

// ---------------------------------------------------------------- items 2 and 4: tool fields, Enter applies a pattern
step("Digits typed into the Tangent circle's radius field stay in it");
await ps.sketchOnPlane(page, "Front");
await sk.waitSketch(page);
await page.keyboard.press("c");
await page.keyboard.type("10", { delay: 20 });
await page.keyboard.press("Tab");
await typed("0,0");
await page.keyboard.press("Escape");
await page.keyboard.press("Alt+t");
const radius = page.locator(".sk-opt-sides input").first();
await radius.click();
await page.keyboard.press("Control+a");
await page.keyboard.type("12", { delay: 30 });
result.tangentRadius = { value: await radius.inputValue(), status: await status() };
assert(result.tangentRadius.value === "12" && !/Nothing is waiting/.test(result.tangentRadius.status), "the radius field takes the digits", result.tangentRadius);
await page.locator(".sk-overlay").first().focus();
await page.keyboard.press("Escape");
await page.keyboard.press("Escape");
await page.keyboard.press("s");

step("Pattern: digits go to Count, and Enter on the canvas applies");
await page.keyboard.press("f");
await page.waitForTimeout(600);
const px2 = await calibrate();
await page.keyboard.press("i");
await page.waitForTimeout(200);
await page.mouse.click(...px2(5, 0));
await page.waitForTimeout(300);
const count = page.getByRole("textbox", { name: "Count" }).first();
await count.click();
await page.keyboard.press("Control+a");
await page.keyboard.type("4", { delay: 30 });
result.count = { value: await count.inputValue(), status: await status() };
assert(result.count.value === "4" && !/Nothing is waiting/.test(result.count.status), "the Count field takes the digit", result.count);
await page.locator(".sk-overlay").first().focus();
await page.keyboard.press("Enter");
await page.waitForTimeout(600);
result.patternPanelAfterEnter = await page.locator(".sk-pattern-panel").count();
await shot(page, "dl-2-pattern");
assert(result.patternPanelAfterEnter === 0, "Enter on the canvas applies the pattern, as its panel says", result.patternPanelAfterEnter);
await sk.finish(page);
await page.waitForTimeout(800);
result.stored2 = (await sketchesOf(docId))[1]?.entities.filter((e) => e.type === "circle").length;
assert(result.stored2 === 4, "four circles: the original and three copies", result.stored2);

// ---------------------------------------------------------------- item 3: typed steps with the pointer off the canvas
step("3-point arc and arc slot typed with the pointer off the canvas");
await ps.sketchOnPlane(page, "Right");
await sk.waitSketch(page);
await parkPointer();
const stray = [];
const note = async () => {
  const s = await status();
  if (/Nothing is waiting/.test(s)) stray.push(s);
};
await page.keyboard.press("Alt+a");
for (const t of ["0,0", "20,0", "12"]) {
  await typed(t);
  await note();
}
await page.keyboard.press("Escape");
await page.keyboard.press("Alt+k");
for (const t of ["40,0", "50,0", "90", "3"]) {
  await typed(t);
  await note();
}
await page.keyboard.press("Escape");
await page.keyboard.press("s");
await shot(page, "dl-3-typed");
await sk.finish(page);
await page.waitForTimeout(800);
result.stored3 = (await sketchesOf(docId))[2]?.entities.map((e) => e.type);
assert(!stray.length, "no typed value was refused as stray", stray);
assert((result.stored3?.filter((t) => t === "arc").length ?? 0) >= 3, "the 3-point arc and the arc slot (two sides, two caps) are drawn", result.stored3);

// ---------------------------------------------------------------- item 5: reload and an unreachable server
step("A sketch open at a reload opens again with its work");
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await page.keyboard.press("c");
for (const [d, c] of [["20", "0,0"], ["8", "40,0"]]) {
  await page.keyboard.type(d, { delay: 20 });
  await page.keyboard.press("Tab");
  await typed(c);
}
await page.keyboard.press("Escape");
await page.waitForTimeout(500);
result.beforeReload = await status();
await page.reload();
await shell.waitLive(page).catch(() => {});
await waitUntil(() => sk.isSketching(page), { timeout: 20000, message: "the sketch open again" }).catch(() => {});
result.afterReload = { open: await sk.isSketching(page), status: await status().catch(() => "") };
await shot(page, "dl-5-reloaded");
assert(result.afterReload.open && /2 regions/.test(result.afterReload.status), "after a reload the sketch is open with both circles", result.afterReload);

step("The server unreachable at a reload: the page waits for it, then opens the sketch again");
await page.route("**/api/health", (r) => r.fulfill({ status: 502, body: "Bad Gateway" }));
await page.reload();
const waiting = page.getByText("Can't reach the Thrivima server");
await waiting.waitFor({ timeout: 15000 }).catch(() => {});
result.waitingShown = await waiting.isVisible().catch(() => false);
result.notLocal = !(await page.getByText("This document isn't in this browser").isVisible().catch(() => false));
await shot(page, "dl-5-waiting");
await page.unroute("**/api/health");
await waitUntil(() => sk.isSketching(page), { timeout: 30000, message: "the sketch open again" }).catch(() => {});
result.afterOutage = { open: await sk.isSketching(page), status: await status().catch(() => "") };
assert(result.waitingShown && result.notLocal, "an unreachable server shows a wait, not local mode's 'not in this browser'", { waiting: result.waitingShown, notLocal: result.notLocal });
assert(result.afterOutage.open && /2 regions/.test(result.afterOutage.status), "when the server answers, the document and the sketch come back", result.afterOutage);

// ---------------------------------------------------------------- item 6: Esc at rest
step("A quick Esc double tap at rest does not ask to leave");
await page.keyboard.press("s");
await page.keyboard.press("Escape");
await page.waitForTimeout(120);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
result.doubleTapDialog = await sk.exitDialog(page).isVisible().catch(() => false);
await page.waitForTimeout(700);
await page.keyboard.press("Escape");
await sk.exitDialog(page).waitFor({ timeout: 3000 }).catch(() => {});
result.deliberateDialog = await sk.exitDialog(page).isVisible().catch(() => false);
assert(!result.doubleTapDialog && result.deliberateDialog, "a double tap only makes sure; an Esc after the hint asks Exit sketch?", { doubleTap: result.doubleTapDialog, deliberate: result.deliberateDialog });
await sk.exitDialog(page).getByRole("button", { name: "Finish sketch" }).click();
await page.waitForTimeout(800);
result.stored4 = (await sketchesOf(docId))[3]?.entities.length;
assert(result.stored4 === 2, "the reloaded sketch finishes with both circles", result.stored4);

await finish(browser, result);
