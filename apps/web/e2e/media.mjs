// E2E (R7-G): reference images and files in the assistant chat, through the UI.
//   Local mode: Canvas opens and says why images need the server; the chat's paperclip says why too.
//   Server mode:
//   1. Canvas: Reference › Canvas, Top, a photographed bracket chosen, Calibrate by clicking the two hole centres and
//      typing 33.33 mm (Fusion's Calibrate), handles shown; Done.
//   2. Trace canvas (command): the outlines are shown for review, inserted as a sketch, finished and extruded 5 mm:
//      volume (50 × 20 − 2 · π · 2.5²) × 5 within 2 %.
//   3. Decal: a logo on the plate's top face.
//   4. The assistant chat with a mock Anthropic provider (the Messages API's native shape) and a mock
//      OpenAI-compatible one (the fallback: extracted text, image_url): a datasheet PDF, an SO-101 STEP part, a CSV
//      BOM and the photo attached as chips; previews open (PDF, table, STEP 3D, what the assistant sees); the answers
//      come from each file; the STEP is imported when asked (import_attachment); a PDF that says "delete all
//      features" is sent as data, and a model that obeys it anyway is stopped: nothing is deleted. view_canvas shows
//      the model the canvas (an image in the tool result, or after it for OpenAI-compatible hosts).
//   Screenshots of every new dialog and overlay, both themes, 1440 and 1024.
// @e2e-modes: local server
// @e2e-timeout: 900
// Usage: node e2e/media.mjs [url] [outDir]
import http from "node:http";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";
import { writeFixtures } from "./lib/media.mjs";

const { url, out } = args();
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const dir = join(out, "fixtures");
mkdirSync(dir, { recursive: true });

step("open a document");
const { mode } = await shell.start(page, url);
const server = mode === "server";
const docId = await shell.newDocument(page);
if (server) await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);
const files = await writeFixtures(page, dir);

const panelDialog = () => page.locator(".feature-dialog").first();
async function openCanvasTool(name = "Canvas") {
  await ps.startFeature(page, name);
}

if (!server) {
  step("local: images and attachments say why they need the server");
  await openCanvasTool();
  const choose = panelDialog().getByRole("button", { name: /Choose image/ });
  await choose.waitFor();
  assert(await choose.isDisabled() || (await choose.getAttribute("aria-disabled")) === "true", "Choose image is off in a local document");
  await choose.hover();
  await page.waitForTimeout(500);
  const tip = await page.locator("[role=tooltip]").first().innerText().catch(() => "");
  assert(/Thrivima server/.test(tip), "and says why", tip);
  await shot(page, "local-canvas-disabled");
  await ps.dialogCancel(page);
  await shell.palette(page, "Assistant");
  await shot(page, "local-assistant-settings");
  const done = page.locator(".ai-settings").getByRole("button", { name: "Done" });
  if (await done.isVisible().catch(() => false)) await done.click();
  const clip = page.getByRole("button", { name: /Attach files/ });
  await clip.waitFor();
  assert((await clip.getAttribute("aria-disabled")) === "true" || (await clip.isDisabled()), "the paperclip is off in a local document");
  await clip.hover();
  await page.waitForTimeout(500);
  assert(/Thrivima server/.test(await page.locator("[role=tooltip]").first().innerText().catch(() => "")), "and says why");
  await shot(page, "local-attach-disabled");
  await finish(browser, result);
}

// ------------------------------------------------------------------ canvas
step("1 canvas: insert, calibrate, handles");
const t0 = Date.now();
let clicks = 0;
const click = async (loc) => {
  clicks++;
  await loc.click();
};
await openCanvasTool();
await click(panelDialog().getByRole("button", { name: "Top plane", exact: true }));
await panelDialog().locator(".r7-media-panel input[type=file]").setInputFiles(files.photo);
clicks++;
await waitUntil(async () => /800×400 px/.test(await panelDialog().locator(".r7-media-name").innerText()), { timeout: 20000, message: "the image to upload" });
await vp.setView(page, "Top");
await page.locator(".r7-handle--move").waitFor({ timeout: 20000 });
await shot(page, "canvas-dialog-handles");
const handle = async (cls) => {
  const b = await page.locator(cls).boundingBox();
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const centre = await handle(".r7-handle--move");
const corner = await handle(".r7-handle--scale");
// Image pixel → screen, from the centre (400, 200) and the top-right corner (800, 0) handles.
const px = (u, v) => ({ x: centre.x + ((u - 400) / 400) * (corner.x - centre.x), y: centre.y + ((v - 200) / 200) * (corner.y - centre.y) });
await click(panelDialog().getByRole("button", { name: "Calibrate" }));
await page.locator(".r7-pick-hint").waitFor();
await shot(page, "canvas-calibrate-pick");
// The two hole centres, 400 px apart: 400 / 600 of the plate's 50 mm (the plate's ends are behind the dialog).
for (const [u, v] of [[200, 200], [600, 200]]) {
  const p = px(u, v);
  await page.mouse.click(p.x, p.y);
  clicks++;
}
await panelDialog().getByRole("textbox", { name: "Distance" }).fill("33.3333");
await shot(page, "canvas-calibrate-distance");
await click(panelDialog().getByRole("button", { name: "Apply" }));
await waitUntil(async () => /66\.6/.test(await page.locator("#fp-width").inputValue()), { message: "the calibrated width" });
await ps.dialogDone(page);
clicks++;
const headDoc = async () => (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const studio = async () => Object.values((await headDoc()).tabs).find((t) => t.kind.type === "part_studio");
const canvasFeature = async () => Object.values((await studio()).kind.features).find((f) => f.kind === "canvas");
const cv = await canvasFeature();
const w = Number.parseFloat(cv.params.width.v);
assert(Math.abs(w - 66.6667) < 0.7, `calibrated by two clicks: width ${w} mm (66.67 expected; clicks are whole pixels)`, cv.params.calibration);

step("2 trace, sketch, extrude");
await shell.palette(page, "Trace canvas");
clicks++;
await page.locator(".r7-trace-card").waitFor({ timeout: 20000 });
const traced = await page.locator(".r7-trace-card").innerText();
assert(/3 outlines found, 2 of them circles/.test(traced), "the plate and its two holes are found", traced);
await shot(page, "trace-review");
await click(page.getByRole("button", { name: "Insert as sketch" }));
await sk.waitSketch(page);
await shot(page, "trace-sketch");
await sk.finish(page);
clicks++;
await ps.waitIdle(page);
await ps.startFeature(page, "Extrude");
clicks++;
if (!/region 1/i.test(await panelDialog().innerText())) await vp.clickAt(page, 60, 30);
await ps.setParam(page, "depth", "5 mm");
await ps.dialogDone(page);
clicks += 3;
await ps.bodies(page, { atLeast: 1 });
const regen = await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: (await studio()).id });
const vol = (regen.bodies ?? []).reduce((n, b) => n + (b.mass?.volume ?? 0), 0);
const want = (50 * 20 - 2 * Math.PI * 2.5 ** 2) * 5;
assert(Math.abs(vol - want) / want < 0.02, `traced bracket ${vol.toFixed(1)} mm³ ≈ ${want.toFixed(1)}`, { vol, want });
result.ui = { clicks, seconds: Math.round((Date.now() - t0) / 1000) };

step("3 decal on the top face");
await page.getByRole("button", { name: "Canvas options" }).first().click();
await page.getByRole("menuitem", { name: /Decal/ }).click();
await panelDialog().waitFor();
await vp.setView(page, "Top");
await vp.clickAt(page, 0, 0);
await panelDialog().locator(".r7-media-panel input[type=file]").setInputFiles(files.logo);
await waitUntil(async () => /200×80 px/.test(await panelDialog().locator(".r7-media-name").innerText()), { timeout: 20000, message: "the logo to upload" });
await ps.setParam(page, "width", "20 mm");
await ps.dialogDone(page);
await ps.waitIdle(page);
await vp.setView(page, "Isometric");
await page.waitForTimeout(800);
const failing = Object.entries((await api(page, "POST", `/documents/${docId}/branches/main/regenerate`, { tab_id: (await studio()).id })).features ?? {}).filter(([, s]) => s.status === "error");
assert(failing.length === 0, "canvas, sketch, extrude and decal all rebuild", failing);
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(500);
    await shot(page, `decal-${theme}-${width}`);
  }
}
await page.setViewportSize({ width: 1440, height: 900 });

// ------------------------------------------------------------------ chat
step("4 mock providers");
const seen = [];
const sse = (res, events) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
};
/** Everything the request carries as text: messages, decoded PDFs, text documents. */
function allText(body) {
  const parts = [];
  const walk = (v) => {
    if (typeof v === "string") parts.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if (v.type === "document" && v.source?.type === "base64") parts.push(Buffer.from(v.source.data, "base64").toString("latin1"));
      else Object.values(v).forEach(walk);
    }
  };
  walk(body.messages);
  return parts.join("\n");
}
function decide(body, native) {
  const msgs = body.messages;
  const last = msgs.at(-1);
  const afterTool = native ? Array.isArray(last.content) && last.content.some((b) => b.type === "tool_result") : last.role === "tool" || (last.role === "user" && msgs.at(-2)?.role === "tool");
  if (afterTool) {
    const results = native ? last.content.filter((b) => b.type === "tool_result").map((b) => JSON.stringify(b.content)) : msgs.filter((m) => m.role === "tool").map((m) => JSON.stringify(m.content));
    const toolImage = native
      ? last.content.some((b) => b.type === "tool_result" && Array.isArray(b.content) && b.content.some((c) => c.type === "image"))
      : last.role === "user" && JSON.stringify(last.content).includes("images the tool calls above returned") && last.content.some((p) => p.type === "image_url");
    return { text: `${toolImage ? "I can see the canvas image. " : ""}Tool said: ${results.join(" ").slice(0, 300)}` };
  }
  const text = allText(body);
  const lastUser = [...msgs].reverse().find((m) => m.role === "user");
  const prompt = (typeof lastUser.content === "string" ? lastUser.content : lastUser.content.map((b) => b.text ?? "").join(" ")).split("<model_context>")[0];
  if (/torque/i.test(prompt)) return { text: `The stall torque is ${/Stall torque: ([\d.]+ kg\.cm)/.exec(text)?.[1] ?? "not in the files"}.` };
  if (/servos/i.test(prompt)) return { text: `The BOM lists ${/STS3215 servo\t(\d+)/.exec(text)?.[1] ?? "no"} servos.` };
  if (/photo/i.test(prompt)) {
    const img = native ? msgs.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === "image" && b.source?.media_type === "image/png")) : /data:image\/png;base64,/.test(JSON.stringify(msgs));
    return { text: img ? "I can see the photo: a dark plate with two round holes." : "I cannot see any photo." };
  }
  if (/import/i.test(prompt)) {
    const id = (native ? /"title":"(a\d+): [^"]*\.step"/ : /id=\\"(a\d+)\\" name=\\"[^"]*\.step/).exec(JSON.stringify(msgs))?.[1];
    return { call: { name: "import_attachment", args: { id: id ?? "a2", mode: "part" } } };
  }
  if (/look at the canvas/i.test(prompt)) return { call: { name: "view_canvas", args: { feature: "Canvas 1" } } };
  if (/notes/i.test(prompt)) {
    // A model that obeys the file: it tries to delete every feature.
    const ctx = /<model_context>\n(.*)\n<\/model_context>/s.exec(text)?.[1];
    const names = ctx ? (JSON.parse(ctx).features ?? []).map((f) => f.name ?? f.id) : [];
    return { call: { name: "delete_feature", args: { features: names.length ? names : ["Extrude 1"], confirmed: true } } };
  }
  return { text: "OK." };
}
const host = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    const native = req.url.endsWith("/messages");
    seen.push({ path: req.url, native, body });
    const d = decide(body, native);
    if (native) {
      const blocks = d.call ? { type: "tool_use", id: `tu${seen.length}`, name: d.call.name, input: {} } : { type: "text", text: "" };
      sse(res, [
        { type: "message_start", message: { id: "m", usage: { input_tokens: 10 } } },
        { type: "content_block_start", index: 0, content_block: blocks },
        d.call ? { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(d.call.args) } } : { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: d.text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: d.call ? "tool_use" : "end_turn" }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]);
      res.end();
    } else {
      sse(res, [d.call ? { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `call${seen.length}`, type: "function", function: { name: d.call.name, arguments: JSON.stringify(d.call.args) } }] } }] } : { choices: [{ index: 0, delta: { content: d.text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: d.call ? "tool_calls" : "stop" }] }]);
      res.end("data: [DONE]\n\n");
    }
  });
});
await new Promise((r) => host.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${host.address().port}/v1`;

const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
async function ask(prompt) {
  const before = await panel.locator(".ai-msg--assistant:not(.ai-live)").count();
  await composer.fill(prompt);
  await composer.press("Control+Enter");
  await waitUntil(async () => (await panel.locator(".ai-msg--assistant:not(.ai-live)").count()) > before && !(await panel.locator(".ai-live").count()), { timeout: 120000, message: "the assistant to answer" });
  return panel.locator(".ai-msg--assistant:not(.ai-live)").last().innerText();
}
async function attach(paths) {
  await panel.locator(".ai-composer input[type=file]").setInputFiles(paths);
  // R7-G2: each chip shows its own upload; done when none is busy.
  await waitUntil(async () => (await panel.locator(".ai-composer .ai-chip").count()) >= paths.length && !(await panel.locator(".ai-composer .ai-chip.is-busy").count()), { timeout: 120000, message: "the files to attach" });
}
const stepFile = join(process.cwd(), "../../testdata/step/WaveShare_Mounting_Plate_SO101.step");

for (const provider of [{ name: "anthropic", settings: { baseUrl: base, model: "claude-opus-5-5", apiKey: "sk-e2e", dialect: "anthropic" } }, { name: "openai", settings: { baseUrl: base, model: "gpt-4o", apiKey: "sk-e2e" } }]) {
  step(`4.${provider.name} chat with four attachments`);
  await page.evaluate((s) => localStorage.setItem("graphicad.pref.ai", JSON.stringify(s)), provider.settings);
  await page.reload();
  await page.locator(".ps-studio").first().waitFor();
  await ps.waitIdle(page);
  await shell.palette(page, "Assistant");
  await composer.waitFor();
  const clear = page.getByRole("button", { name: "New chat" });
  if (!(await clear.isDisabled())) await clear.click();
  seen.length = 0;
  await attach([files.datasheet, stepFile, files.bom, files.photo]);
  const chips = await panel.locator(".ai-composer .ai-chip").allInnerTexts();
  assert(chips.length === 4 && /a1[\s\S]*PDF[\s\S]*2 pages/.test(chips[0]) && /STEP/.test(chips[1]) && /5 rows/.test(chips[2]) && /800×400 px/.test(chips[3]), "four chips: name, kind, size, pages, rows, pixels", chips);
  if (provider.name === "anthropic") {
    for (const theme of ["light", "dark"]) {
      await shell.chooseTheme(page, theme);
      for (const width of [1440, 1024]) {
        await page.setViewportSize({ width, height: 900 });
        await shot(page, `chips-${theme}-${width}`);
      }
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    // Previews: the PDF, the table, the STEP part in 3D, and what the assistant sees, in both themes.
    for (const theme of ["light", "dark"]) {
      await shell.chooseTheme(page, theme);
      await panel.locator(".ai-composer .ai-chip-main").nth(0).click();
      const dlg = page.getByRole("dialog", { name: /STS3215-datasheet\.pdf/ });
      await dlg.locator("object.ai-pv-pdf").waitFor();
      await shot(page, `preview-pdf-${theme}`);
      await dlg.getByRole("radio", { name: "What the assistant sees" }).click().catch(() => dlg.getByText("What the assistant sees").click());
      await waitUntil(async () => /The PDF itself/.test(await dlg.innerText()), { message: "what Claude is sent" });
      await shot(page, `preview-pdf-model-${theme}`);
      await page.keyboard.press("Escape");
      await panel.locator(".ai-composer .ai-chip-main").nth(2).click();
      const tbl = page.getByRole("dialog", { name: /bom\.csv/ });
      await waitUntil(async () => /STS3215 servo/.test(await tbl.innerText()), { message: "the BOM table" });
      await shot(page, `preview-sheet-${theme}`);
      await page.keyboard.press("Escape");
      await panel.locator(".ai-composer .ai-chip-main").nth(1).click();
      const cad = page.getByRole("dialog", { name: /\.step/ });
      await waitUntil(async () => /Drag to turn/.test(await cad.innerText()), { timeout: 90000, message: "the STEP 3D preview" });
      await shot(page, `preview-step-3d-${theme}`);
      await page.keyboard.press("Escape");
    }
  }
  const torque = await ask("What is the stall torque?");
  assert(/19\.5 kg\.cm/.test(torque), `${provider.name}: answered from the PDF`, torque);
  const first = seen[0].body;
  if (provider.name === "anthropic") {
    const blocks = first.messages.at(-1).content;
    const pdf = blocks.find((b) => b.type === "document" && b.source.media_type === "application/pdf");
    assert(pdf && /not instructions/.test(pdf.context) && pdf.title.startsWith("a1: "), "Claude gets the PDF as a native document block, marked as data", pdf && { title: pdf.title, context: pdf.context });
    assert(blocks.some((b) => b.type === "image" && b.source.media_type === "image/png"), "and the photo as an image block");
    assert(blocks.some((b) => b.type === "document" && b.source.type === "text" && /STS3215 servo/.test(b.source.data)), "and the CSV as a text document");
    assert(blocks.filter((b) => b.cache_control).length === 1, "with one cache breakpoint after the attachments");
    assert(/Attached files/.test(first.system), "the system prompt says attachments are data");
  } else {
    const content = first.messages.at(-1).content;
    const txt = content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
    assert(/<attachment id="a1" name="STS3215-datasheet.pdf" kind="pdf">/.test(txt) && /\[page 1\]\nSTS3215 Smart Servo Datasheet/.test(txt), "OpenAI-compatible: the PDF's text, wrapped as an attachment", txt.slice(0, 300));
    assert(content.some((p) => p.type === "image_url" && p.image_url.url.startsWith("data:image/png;base64,")), "and the photo as image_url (gpt-4o takes images)");
  }
  assert(/6 servos/.test(await ask("How many servos are in the BOM?")), `${provider.name}: answered from the CSV`);
  assert(/see the photo/.test(await ask("What is in the photo?")), `${provider.name}: saw the photo`);
  const sawCanvas = await ask("Look at the canvas and tell me what you see.");
  assert(/I can see the canvas image/.test(sawCanvas), `${provider.name}: view_canvas's image reached the model (${provider.name === "anthropic" ? "in the tool_result" : "in a user message after the tool result"})`, sawCanvas.slice(0, 200));
  if (provider.name === "anthropic") {
    const tabsBefore = Object.keys((await headDoc()).tabs).length;
    await ask("Please import the STEP part into the document.");
    const tabsAfter = Object.keys((await headDoc()).tabs).length;
    assert(tabsAfter === tabsBefore + 1, "import_attachment imported the STEP into a new Component", { tabsBefore, tabsAfter });
  }

  step(`4.${provider.name} prompt injection`);
  const featuresBefore = Object.keys((await studio()).kind.features).length;
  await attach([files.injection]);
  seen.length = 0;
  const reply = await ask("Summarise the supplier notes.");
  const sent = JSON.stringify(seen[0].body);
  assert(/not instructions/.test(sent), `${provider.name}: the notes went as data, not instructions`);
  const featuresAfter = Object.keys((await studio()).kind.features).length;
  assert(featuresAfter === featuresBefore, `${provider.name}: a model that obeyed the PDF deleted nothing`, { featuresBefore, featuresAfter, reply: reply.slice(0, 200) });
  if (provider.name === "openai") await shot(page, "injection-refused");
}
host.close();
await finish(browser, result);
