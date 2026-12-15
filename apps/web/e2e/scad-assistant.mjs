// E2E (local and server mode): the assistant in an OpenSCAD tab, with a
// scripted model in place of an LLM (the dev-only `window.__gcAssistantScript`).
//   1. The Assistant panel opens in an OpenSCAD tab and names the program
//      ("N lines · 1 object").
//   2. "A 60×40×10 plate with four M5 holes": write_code replaces the
//      program; one change card, the code pane shows the new code, the view
//      one object; in server mode one history entry named as the card is.
//   3. An edit that breaks the program is refused with the interpreter's
//      error, and the repair after it is the only change kept.
//   4. Show in code, then Undo on the card takes the request back in one step.
//   5. Stop mid-request: nothing is kept and the preview goes away.
// Screenshots: working (preview), done, after Undo.
// @e2e-modes: local server
// Usage: node e2e/scad-assistant.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { scadUpToDate } from "./lib/datatabs.mjs";

const { url } = args();
const { browser, page } = await launch();

step("new document with an OpenSCAD tab, open the assistant");
const { mode } = await shell.start(page, url);
const docId = await shell.newDocument(page);
const server = mode === "server";
if (server) await shell.waitLive(page);
await shell.addTab(page, "OpenSCAD file");
await scadUpToDate(page);
const code = () => page.evaluate(() => [...document.querySelectorAll(".scad-tab .cm-content")].map((e) => e.innerText).join("\n"));
const original = await code();
await shell.palette(page, "Assistant");
const panel = page.locator(".ai-agent");
await panel.waitFor();
// No model is set up in a fresh browser: the panel offers its settings first.
const done = panel.getByRole("button", { name: "Done", exact: true });
if (await done.count()) await done.click();
const composer = page.getByRole("textbox", { name: "Message the assistant" });
await composer.waitFor();
// The new tab's template is a comment: lines, no objects yet.
assert(/^\d+ lines? · 0 objects$/.test(await panel.locator(".ai-context").innerText()), "the panel names the program", await panel.locator(".ai-context").innerText());

/** Hands the next request a scripted model, then sends `prompt` with Ctrl+Enter. */
async function ask(prompt, script, { wait = true } = {}) {
  await page.evaluate((s) => { window.__gcAssistantScript = s; }, script);
  const before = await panel.locator(".ai-msg--assistant:not(.ai-live)").count();
  await composer.fill(prompt);
  await composer.press("Control+Enter");
  if (!wait) return null;
  await waitUntil(async () => (await panel.locator(".ai-msg--assistant:not(.ai-live)").count()) > before && !(await panel.locator(".ai-live").count()), { timeout: 90000, message: "the assistant to answer" });
  await scadUpToDate(page);
  return panel.locator(".ai-msg--assistant:not(.ai-live)").last();
}

async function historyLength() {
  return server ? (await api(page, "GET", `/documents/${docId}/branches/main/history`)).ops.length : null;
}

const PLATE = [
  "width = 60; // [20:200] Plate width",
  "depth = 40;",
  "height = 10;",
  "",
  "difference() {",
  "  cube([width, depth, height]);",
  "  for (x = [6, width - 6], y = [6, depth - 6])",
  "    translate([x, y, -1]) cylinder(d = 5.5, h = height + 2, $fn = 32);",
  "}",
  "",
].join("\n");

step("2. write a program: one change card, the code and the view follow");
const history0 = await historyLength();
const reply = await ask("A 60 × 40 × 10 mm plate with four M5 holes 6 mm from the corners", [
  { calls: [{ name: "write_code", args: { code: PLATE } }] },
  { wait: 1500, calls: [{ name: "render" }] },
  { say: "Wrote a **60 × 40 × 10 mm** plate with four M5 clearance holes." },
]);
const card = reply.locator(".ai-change");
assert(await card.count() === 1, "one change card");
const title = await card.locator(".ai-change-title").innerText();
assert(/^Assistant: edited the OpenSCAD code \(\+\d+ −\d+ lines\)$/.test(title), "the card says what changed", title);
assert((await code()).includes("width = 60; // [20:200] Plate width"), "the code pane shows the new program");
// The Objects list folds to a rail while a side panel is open; the panel's context line counts the same objects.
assert(/· 1 object$/.test(await panel.locator(".ai-context").innerText()), "the view shows one object", await panel.locator(".ai-context").innerText());
if (server) {
  assert(await historyLength() === history0 + 1, "one history entry for the request", { before: history0, after: await historyLength() });
  const last = (await api(page, "GET", `/documents/${docId}/branches/main/history?limit=1`)).ops[0]?.summary;
  assert(last === title, "history names the commit as the card does", { last, title });
}
await shot(page, "scad-assistant-done");

step("3. a breaking edit is refused, the repair is kept");
const r2 = await ask("Make the plate 8 mm thick", [
  { calls: [{ name: "edit_code", args: { old_text: "cube([width, depth, height]);", new_text: "cube([width, depth, height];" } }] },
  { calls: [{ name: "edit_code", args: { old_text: "height = 10;", new_text: "height = 8;" } }] },
  { say: "The plate is **8 mm** thick now." },
]);
// A finished reply folds its steps: read them from the DOM, detail included.
const steps = await r2.locator(".ai-step").evaluateAll((els) => els.map((e) => `${e.textContent} ${e.getAttribute("title") ?? ""}`));
assert(steps.some((s) => /not kept: the program no longer renders/.test(s)), "the broken edit is reported with the interpreter's error", steps);
const after = await code();
assert(after.includes("height = 8;") && after.includes("cube([width, depth, height]);"), "only the repair is kept");
assert(/\(\+1 −1 lines\)/.test(await r2.locator(".ai-change-title").innerText()), "the card counts one changed line", await r2.locator(".ai-change-title").innerText());

step("4. Show in code, then Undo on the card");
await r2.locator(".ai-change").getByRole("button", { name: "Show in code" }).click();
await page.waitForTimeout(300);
await r2.locator(".ai-change").getByRole("button", { name: "Undo", exact: true }).click();
await waitUntil(async () => (await code()).includes("height = 10;"), { timeout: 10000, message: "the code to go back" });
assert(await r2.locator(".ai-change.is-undone").count() === 1, "the card says Undone");
await scadUpToDate(page);
await shot(page, "scad-assistant-undone");

step("5. Stop mid-request: nothing is kept, the preview goes away");
const kept = await code();
await ask("Make it 100 wide", [
  { calls: [{ name: "edit_code", args: { old_text: "width = 60;", new_text: "width = 100;" } }] },
  { wait: 30000, say: "unreachable" },
], { wait: false });
await waitUntil(async () => /Edit the code/.test(await panel.locator(".ai-live").innerText().catch(() => "")), { timeout: 30000, message: "the edit step" });
await shot(page, "scad-assistant-working");
await page.getByRole("button", { name: "Stop", exact: true }).click();
await waitUntil(async () => !(await panel.locator(".ai-live").count()), { timeout: 10000, message: "the request to stop" });
assert((await code()) === kept, "the code is unchanged after Stop");
assert(/Stopped\. Nothing was changed\./.test(await panel.locator(".ai-msg--assistant").last().innerText()), "the reply says nothing was changed");
await scadUpToDate(page);
assert(original !== kept, "sanity: the run changed the program from the template");

await finish(browser, { mode });
