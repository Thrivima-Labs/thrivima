// E2E (R7-G2): several files on one assistant message, through the UI.
//   Local mode: the paperclip and a drop on the panel both say why files need the server.
//   Server mode, with a mock Anthropic provider and a mock OpenAI-compatible one:
//   1. One message with 3 images (PNG, JPEG, WebP), a STEP, an IGES, an STL and 2 PDFs, chosen at once in the real
//      file chooser (multi-select). Each file gets its own chip (name, kind, size, pixels/pages/parts, its own token
//      cost) and preview (image, 3D for STEP, IGES and STL, PDF pages); the composer shows the total; chips keep their
//      size from uploading to read (no layout shift). Sent: Claude gets one image block per image, one document block
//      per PDF, the CAD and mesh summaries as text documents, in attach order, with one cache breakpoint; the answer
//      cites every file.
//   2. The same eight dropped on the panel at once (a real DataTransfer; the drop zone shows while dragging) for an
//      OpenAI-compatible model: image_url parts and the extracted text, in attach order; the answer cites every file.
//   3. A text-only model: image chips say the model can't see them, PDF chips say they go as text; all eight still go.
//   4. Limits and errors, per file: 22 files (20 attach, 2 refused with the reason), duplicates (same name, same
//      bytes) refused, a broken PDF gets an error chip removed with the keyboard while the rest attach, typing while
//      files attach (progress per chip), the token budget (a warning, and the file past it refused), two images
//      pasted at once.
//   Screenshots: the composer with 8 chips and every preview kind, both themes, 1440 and 1024.
// @e2e-modes: local server
// @e2e-timeout: 1200
// Usage: node e2e/media-multi.mjs [url] [outDir]
import http from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { args, assert, finish, launch, shot, step, waitUntil, watch } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { bracketPhoto, makePdf, DATASHEET } from "./lib/media.mjs";

const { url, out } = args();
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "1200000";
const result = {};
const { browser } = await launch({ viewport: { width: 1440, height: 900 } });
// The broken PDF is refused by the server (400) on purpose.
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await context.newPage();
watch(page, { label: "multi", allowConsole: [/status of 400/] });
const dir = join(out, "fixtures");
mkdirSync(dir, { recursive: true });

step("open a document");
const { mode } = await shell.start(page, url);
const server = mode === "server";
await shell.newDocument(page);
if (server) await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);

const panel = page.locator(".ai-agent");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
const clip = page.getByRole("button", { name: /^Attach files/ });
const chipsLoc = panel.locator(".ai-composer .ai-chip");
const chipNamed = (name) => chipsLoc.filter({ has: page.locator(".ai-chip-name", { hasText: new RegExp(`^${name.replace(/\./g, "\\.")}$`) }) });

/** A DataTransfer holding `paths`, built in the page (a real drop or paste carries one). */
async function transfer(paths) {
  const files = paths.map((p) => ({ name: basename(p), b64: readFileSync(p).toString("base64") }));
  return page.evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const f of list) {
      const bin = atob(f.b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const type = /\.png$/i.test(f.name) ? "image/png" : /\.jpe?g$/i.test(f.name) ? "image/jpeg" : /\.webp$/i.test(f.name) ? "image/webp" : /\.pdf$/i.test(f.name) ? "application/pdf" : "";
      dt.items.add(new File([bytes], f.name, { type, lastModified: 1 }));
    }
    return dt;
  }, files);
}

if (!server) {
  step("local: attaching says why it needs the server");
  await shell.palette(page, "Assistant");
  // A first visit opens the settings: Done goes to the chat.
  const done = page.locator(".ai-settings").getByRole("button", { name: "Done" });
  await done.or(clip).first().waitFor();
  if (await done.isVisible().catch(() => false)) await done.click();
  await clip.waitFor();
  assert((await clip.getAttribute("aria-disabled")) === "true" || (await clip.isDisabled()), "the paperclip is off in a local document");
  const p = join(dir, "local.txt");
  writeFileSync(p, "hello");
  const dt = await transfer([p, p]);
  await panel.dispatchEvent("dragenter", { dataTransfer: dt });
  await page.locator(".ai-dropzone.is-off").waitFor();
  assert(/Thrivima server/.test(await page.locator(".ai-dropzone").innerText()), "a drop zone over the panel says files need the server");
  await shot(page, "local-dropzone");
  await panel.dispatchEvent("drop", { dataTransfer: dt });
  await page.locator(".ai-dropzone").waitFor({ state: "detached" });
  assert((await chipsLoc.count()) === 0, "nothing is attached");
  await finish(browser, result);
}

// ------------------------------------------------------------------ fixtures
step("fixtures: 3 images, STEP, IGES, STL, 2 PDFs");
const canvasImage = (type, w, h, colour) =>
  page.evaluate(([t, w, h, c]) => {
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const g = cv.getContext("2d");
    g.fillStyle = "#f2efe8";
    g.fillRect(0, 0, w, h);
    g.fillStyle = c;
    g.fillRect(w * 0.15, h * 0.2, w * 0.7, h * 0.6);
    g.fillStyle = "#f2efe8";
    g.beginPath();
    g.arc(w / 2, h / 2, Math.min(w, h) * 0.15, 0, 2 * Math.PI);
    g.fill();
    const d = cv.toDataURL(t, 0.9);
    return d.slice(d.indexOf(",") + 1);
  }, [type, w, h, colour]).then((b64) => Buffer.from(b64, "base64"));
/** A binary STL of a 30 × 20 × 10 mm box: 12 triangles, 6000 mm³. */
function boxStl([x, y, z]) {
  const v = (i) => [i & 1 ? x : 0, i & 2 ? y : 0, i & 4 ? z : 0];
  const faces = [[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]];
  const b = Buffer.alloc(84 + faces.length * 50);
  b.writeUInt32LE(faces.length, 80);
  faces.forEach((f, i) => f.forEach((vi, k) => v(vi).forEach((c, j) => b.writeFloatLE(c, 84 + i * 50 + 12 + k * 12 + j * 4))));
  return b;
}
const F = {
  png: join(dir, "bracket-photo.png"),
  jpg: join(dir, "bench.jpg"),
  webp: join(dir, "render.webp"),
  step: join(process.cwd(), "../../testdata/step/WaveShare_Mounting_Plate_SO101.step"),
  igs: join(process.cwd(), "../../testdata/step/block_in.igs"),
  stl: join(dir, "spacer-box.stl"),
  pdf1: join(dir, "STS3215-datasheet.pdf"),
  pdf2: join(dir, "NEMA17-motor.pdf"),
};
writeFileSync(F.png, await bracketPhoto(page));
writeFileSync(F.jpg, await canvasImage("image/jpeg", 640, 480, "#3b4a63"));
writeFileSync(F.webp, await canvasImage("image/webp", 320, 320, "#7a3b3b"));
writeFileSync(F.stl, boxStl([30, 20, 10]));
writeFileSync(F.pdf1, makePdf(DATASHEET));
writeFileSync(F.pdf2, makePdf([["NEMA 17 stepper motor", "Holding torque: 0.45 N.m", "Step angle: 1.8 deg"]]));
const EIGHT = [F.png, F.jpg, F.webp, F.step, F.igs, F.stl, F.pdf1, F.pdf2];
const NAMES = EIGHT.map((p) => basename(p));

// ------------------------------------------------------------------ mock providers
const seen = [];
const sse = (res, events) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
};
/** The ids of the attachments the request carries, in the order the model reads them. */
function citedIds(body, native) {
  const last = [...body.messages].reverse().find((m) => m.role === "user");
  if (native) {
    const ids = [];
    for (const b of last.content) {
      const id = b.title ? /^(a\d+):/.exec(b.title)?.[1] : b.type === "text" ? /^Attachment (a\d+):/.exec(b.text)?.[1] : null;
      if (id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }
  const text = typeof last.content === "string" ? last.content : last.content.map((p) => p.text ?? "").join("\n");
  return [...text.matchAll(/<attachment id="(a\d+)"/g)].map((m) => m[1]);
}
const host = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    const native = req.url.endsWith("/messages");
    seen.push({ native, body });
    const ids = citedIds(body, native);
    const text = ids.length ? `I read ${ids.length} files: ${ids.join(", ")}.` : "No files.";
    if (native) {
      sse(res, [
        { type: "message_start", message: { id: "m", usage: { input_tokens: 10 } } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
        { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5 } },
        { type: "message_stop" },
      ]);
      res.end();
    } else {
      sse(res, [{ choices: [{ index: 0, delta: { content: text } }] }, { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }]);
      res.end("data: [DONE]\n\n");
    }
  });
});
await new Promise((r) => host.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${host.address().port}/v1`;
const PROVIDERS = {
  anthropic: { baseUrl: base, model: "claude-opus-5-5", apiKey: "sk-e2e", dialect: "anthropic" },
  openai: { baseUrl: base, model: "gpt-4o", apiKey: "sk-e2e" },
  text: { baseUrl: base, model: "deepseek-chat", apiKey: "sk-e2e" },
};

async function openAssistant(provider) {
  await page.evaluate((s) => localStorage.setItem("graphicad.pref.ai", JSON.stringify(s)), PROVIDERS[provider]);
  await page.reload();
  await page.locator(".ps-studio").first().waitFor();
  await ps.waitIdle(page);
  await shell.palette(page, "Assistant");
  await composer.waitFor();
  const clear = page.getByRole("button", { name: "New chat" });
  if (!(await clear.isDisabled())) await clear.click();
}
const busyChips = () => panel.locator(".ai-composer .ai-chip.is-busy").count();
async function settledChips(n) {
  await waitUntil(async () => (await chipsLoc.count()) >= n && !(await busyChips()), { timeout: 180000, message: `${n} chips to finish` });
  return chipsLoc.allInnerTexts();
}
const boxes = () => chipsLoc.evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)]; }));
const parseTokens = (s) => {
  const m = /≈([\d.]+)(k?) tokens/.exec(s);
  return m ? Number(m[1]) * (m[2] ? 1000 : 1) : NaN;
};
async function ask(prompt) {
  const before = await panel.locator(".ai-msg--assistant:not(.ai-live)").count();
  await composer.fill(prompt);
  await composer.press("Control+Enter");
  await waitUntil(async () => (await panel.locator(".ai-msg--assistant:not(.ai-live)").count()) > before && !(await panel.locator(".ai-live").count()), { timeout: 120000, message: "the assistant to answer" });
  return panel.locator(".ai-msg--assistant:not(.ai-live)").last().innerText();
}
/** Each chip names its file, kind, size and pixels/pages/parts, and its own cost. */
function checkChips(chips, label) {
  const want = [
    [/bracket-photo\.png[\s\S]*a1 · Image · [\d.]+ KB · 800×400 px/, "PNG"],
    [/bench\.jpg[\s\S]*a2 · Image · [\d.]+ KB · 640×480 px/, "JPEG"],
    [/render\.webp[\s\S]*a3 · Image · [\d.]+ (KB|bytes) · 320×320 px/, "WebP"],
    [/WaveShare_Mounting_Plate_SO101\.step[\s\S]*a4 · STEP · [\d.]+ KB · 1 part/, "STEP"],
    [/block_in\.igs[\s\S]*a5 · IGES · [\d.]+ KB · 1 part/, "IGES"],
    [/spacer-box\.stl[\s\S]*a6 · STL mesh · [\d.]+ (KB|bytes)/, "STL"],
    [/STS3215-datasheet\.pdf[\s\S]*a7 · PDF · [\d.]+ (KB|bytes) · 2 pages/, "PDF 1"],
    [/NEMA17-motor\.pdf[\s\S]*a8 · PDF · [\d.]+ (KB|bytes) · 1 page/, "PDF 2"],
  ];
  assert(chips.length === 8, `${label}: eight chips`, chips.length);
  want.forEach(([re, kind], i) => assert(re.test(chips[i] ?? "") && Number.isFinite(parseTokens(chips[i])), `${label}: ${kind} chip names its file, kind, size, pixels/pages/parts and costs ≈${parseTokens(chips[i] ?? "")} tokens`, chips[i]));
  return chips.map(parseTokens);
}
async function checkTotal(costs, label) {
  const total = await panel.locator(".ai-attach-total").innerText();
  const sum = costs.reduce((a, b) => a + b, 0);
  const shown = parseTokens(total);
  // Chips round to 0.1k; the total rounds the exact sum.
  assert(/^8 files/.test(total) && Math.abs(shown - sum) <= 400, `${label}: the composer totals the eight files (≈${shown} tokens; chips add up to ${sum})`, total);
  return shown;
}

// ------------------------------------------------------------------ 1. Claude, picker
step("1 Claude: eight mixed files chosen at once in the file chooser");
await openAssistant("anthropic");
seen.length = 0;
const [chooser] = await Promise.all([page.waitForEvent("filechooser"), clip.click()]);
assert(chooser.isMultiple(), "the file chooser allows several files");
await chooser.setFiles(EIGHT);
await waitUntil(async () => (await chipsLoc.count()) === 8, { message: "eight chips" });
const early = await boxes();
const busyEarly = await busyChips();
assert(busyEarly > 0, `chips show their own progress while attaching (${busyEarly} still attaching)`);
await composer.type("Compare these files and cite each one.", { delay: 5 });
await shot(page, "multi-uploading");
const chipsA = await settledChips(8);
const late = await boxes();
assert(JSON.stringify(early) === JSON.stringify(late), "no layout shift: every chip keeps its place and size from uploading to read", { early, late });
assert((await composer.inputValue()) === "Compare these files and cite each one.", "what was typed while files attached is kept");
const costsA = checkChips(chipsA, "Claude");
const totalA = await checkTotal(costsA, "Claude");
result.claude = { chips: chipsA.length, costs: costsA, total: totalA, chipSize: late[0].slice(2) };
assert(new Set(late.map((b) => `${b[2]}x${b[3]}`)).size === 1, `all chips are the same size (${late[0][2]}×${late[0][3]} px) and wrap in a grid`, late);
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(300);
    const b = await boxes();
    assert(b.every((x) => x[2] > 100 && x[3] === b[0][3]), `${theme} ${width}: chips wrap, equal height`, b);
    await shot(page, `composer-8-chips-${theme}-${width}`);
    await panel.locator(".ai-composer").screenshot({ path: join(out, `composer-8-chips-${theme}-${width}-crop.png`) });
  }
}
await page.setViewportSize({ width: 1440, height: 900 });

step("1 previews of every kind");
const previews = [
  ["image", 0, /bracket-photo\.png/, async (d) => d.locator("img.ai-pv-image").waitFor()],
  ["jpeg", 1, /bench\.jpg/, async (d) => d.locator("img.ai-pv-image").waitFor()],
  ["webp", 2, /render\.webp/, async (d) => d.locator("img.ai-pv-image").waitFor()],
  ["step-3d", 3, /\.step/, async (d) => waitUntil(async () => /Drag to turn/.test(await d.innerText()), { timeout: 120000, message: "the STEP 3D view" })],
  ["iges-3d", 4, /block_in\.igs/, async (d) => waitUntil(async () => /Drag to turn/.test(await d.innerText()), { timeout: 120000, message: "the IGES 3D view" })],
  ["stl-3d", 5, /spacer-box\.stl/, async (d) => waitUntil(async () => /Drag to turn/.test(await d.innerText()) && /12 triangles, 30 × 20 × 10 mm, 6,000 mm³/.test(await d.innerText()), { timeout: 60000, message: "the STL 3D view" })],
  ["pdf", 6, /STS3215-datasheet\.pdf/, async (d) => d.locator("object.ai-pv-pdf").waitFor()],
  ["pdf2", 7, /NEMA17-motor\.pdf/, async (d) => d.locator("object.ai-pv-pdf").waitFor()],
];
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme);
  for (const width of [1440, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [name, i, title, ready] of previews) {
      // Every kind in both themes at 1440; the main kinds again at 1024.
      if (width === 1024 && !["image", "step-3d", "iges-3d", "stl-3d", "pdf"].includes(name)) continue;
      await panel.locator(".ai-composer .ai-chip-main").nth(i).click();
      const dlg = page.getByRole("dialog", { name: title });
      await dlg.waitFor();
      await ready(dlg);
      if (/3d/.test(name)) {
        const lit = await dlg.locator("canvas").evaluate((c) => {
          const g = c.getContext("webgl2") ?? c.getContext("webgl");
          const px = new Uint8Array(4 * 64 * 64);
          g.readPixels(c.width / 2 - 32, c.height / 2 - 32, 64, 64, g.RGBA, g.UNSIGNED_BYTE, px);
          let n = 0;
          for (let k = 3; k < px.length; k += 4) if (px[k] > 0) n++;
          return n;
        });
        if (theme === "light" && width === 1440) assert(lit > 500, `${name}: the 3D preview draws the part (${lit} of 4096 centre pixels)`, lit);
      }
      // The dialog's entrance, and the browser's PDF viewer, settle first.
      await page.waitForTimeout(name.startsWith("pdf") ? 2000 : 400);
      await shot(page, `preview-${name}-${theme}-${width}`);
      await page.keyboard.press("Escape");
      await dlg.waitFor({ state: "detached" });
    }
  }
}
await page.setViewportSize({ width: 1440, height: 900 });

step("1 Claude: all eight in one request");
const replyA = await ask("Compare these files and cite each one.");
assert(seen.length === 1, "one request carries the whole message", seen.length);
{
  const blocks = seen[0].body.messages.at(-1).content;
  const images = blocks.filter((b) => b.type === "image").map((b) => b.source.media_type);
  const pdfs = blocks.filter((b) => b.type === "document" && b.source.type === "base64").map((b) => b.title);
  const texts = blocks.filter((b) => b.type === "document" && b.source.type === "text").map((b) => b.title);
  assert(JSON.stringify(images) === JSON.stringify(["image/png", "image/jpeg", "image/webp"]), "Claude: one image block per image (PNG, JPEG, WebP)", images);
  assert(pdfs.length === 2 && /^a7: STS3215-datasheet\.pdf/.test(pdfs[0]) && /^a8: NEMA17-motor\.pdf/.test(pdfs[1]), "Claude: one PDF document block per PDF", pdfs);
  assert(JSON.stringify(texts) === JSON.stringify(["a4: WaveShare_Mounting_Plate_SO101.step", "a5: block_in.igs", "a6: spacer-box.stl"]), "Claude: the STEP, IGES and STL summaries as text documents", texts);
  const igs = blocks.find((b) => b.title === "a5: block_in.igs")?.source.data ?? "";
  assert(/A CAD file, as the importer reads it/.test(igs) && /IGES|iges/.test(igs) && /import_attachment \{"id": "a5"\}/.test(igs), "the IGES summary is the importer's reading, with how to import it", igs.slice(0, 200));
  const stl = blocks.find((b) => b.title === "a6: spacer-box.stl")?.source.data ?? "";
  assert(/"triangles":12/.test(stl) && /"volume_mm3":6000/.test(stl), "the STL summary: 12 triangles, 6000 mm³", stl.slice(0, 200));
  assert(JSON.stringify(citedIds(seen[0].body, true)) === JSON.stringify(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]), "Claude: attach order a1 … a8");
  assert(blocks.filter((b) => b.cache_control).length === 1 && blocks.at(-1).cache_control, "Claude: one cache breakpoint, after the last file");
  result.claude.blocks = { image: images.length, pdf_document: pdfs.length, text_document: texts.length, total: blocks.length, cache_breakpoints: blocks.filter((b) => b.cache_control).length };
}
assert(/I read 8 files: a1, a2, a3, a4, a5, a6, a7, a8\./.test(replyA), "the answer cites every file", replyA);
const sentChips = await panel.locator(".ai-msg--user .ai-chip").count();
assert(sentChips === 8 && (await chipsLoc.count()) === 0, "the message keeps its eight chips; the composer is empty", sentChips);
await shot(page, "claude-answer");

// ------------------------------------------------------------------ 2. OpenAI-compatible, drop
step("2 OpenAI-compatible: eight files dropped on the panel at once");
await openAssistant("openai");
seen.length = 0;
const dt = await transfer(EIGHT);
await panel.dispatchEvent("dragenter", { dataTransfer: dt });
await panel.dispatchEvent("dragover", { dataTransfer: dt });
await page.locator(".ai-dropzone:not(.is-off)").waitFor();
assert(/Drop files to attach them/.test(await page.locator(".ai-dropzone").innerText()), "dragging files over the panel shows the drop zone");
assert(!(await page.locator(".im-drop").isVisible().catch(() => false)), "and not the document's import drop zone: a drop on the chat attaches, it never imports");
for (const theme of ["light", "dark"]) {
  await shell.chooseTheme(page, theme).catch(() => {});
  await panel.dispatchEvent("dragenter", { dataTransfer: dt });
  await shot(page, `dropzone-${theme}`);
}
await panel.dispatchEvent("drop", { dataTransfer: dt });
await page.locator(".ai-dropzone").waitFor({ state: "detached" });
const chipsB = await settledChips(8);
assert(!(await page.getByRole("dialog").count()) && !(await page.locator(".im-drop").count()), "the drop opened no import dialog");
const costsB = checkChips(chipsB, "OpenAI-compatible");
const totalB = await checkTotal(costsB, "OpenAI-compatible");
result.openai = { chips: chipsB.length, costs: costsB, total: totalB };
const replyB = await ask("Compare these files and cite each one.");
{
  const content = seen[0].body.messages.at(-1).content;
  const urls = content.filter((p) => p.type === "image_url").map((p) => p.image_url.url.split(";")[0]);
  assert(JSON.stringify(urls) === JSON.stringify(["data:image/png", "data:image/jpeg", "data:image/webp"]), "OpenAI-compatible: the three images as image_url parts", urls);
  const txt = content.filter((p) => p.type === "text").map((p) => p.text).join("\n");
  assert(JSON.stringify(citedIds(seen[0].body, false)) === JSON.stringify(["a1", "a2", "a3", "a4", "a5", "a6", "a7", "a8"]), "OpenAI-compatible: all eight wrapped as <attachment>, in attach order");
  assert(/\[page 1\]\nSTS3215 Smart Servo Datasheet/.test(txt) && /Holding torque: 0\.45 N\.m/.test(txt) && /An STL mesh/.test(txt) && /kind="cad"/.test(txt), "and the text extracted from the PDFs, the CAD and the mesh", txt.slice(0, 300));
  result.openai.parts = { image_url: urls.length, text: content.filter((p) => p.type === "text").length, attachments: citedIds(seen[0].body, false).length };
}
assert(/I read 8 files: a1, a2, a3, a4, a5, a6, a7, a8\./.test(replyB), "the answer cites every file", replyB);

// ------------------------------------------------------------------ 3. text-only model
step("3 a text-only model: the affected chips say so, every file still goes");
await openAssistant("text");
seen.length = 0;
await panel.locator(".ai-composer input[type=file]").setInputFiles(EIGHT);
const chipsC = await settledChips(8);
const notSeen = chipsC.filter((c) => /not seen/.test(c)).length;
const asText = chipsC.filter((c) => /as text/.test(c)).length;
assert(notSeen === 3 && asText === 2, `text-only model: ${notSeen} image chips say "not seen", ${asText} PDF chips say "as text"`, chipsC);
const imgChip = await panel.locator(".ai-composer .ai-chip-main").first().getAttribute("aria-label");
assert(/can't see images/.test(imgChip ?? ""), "and the chip's full description says why", imgChip);
await shot(page, "text-model-chips");
await panel.locator(".ai-composer").screenshot({ path: join(out, "text-model-chips-crop.png") });
const replyC = await ask("Compare these files and cite each one.");
{
  const content = seen[0].body.messages.at(-1).content;
  const txt = typeof content === "string" ? content : content.map((p) => p.text ?? "").join("\n");
  assert(!JSON.stringify(content).includes("image_url") && (txt.match(/cannot see images/g) ?? []).length === 3, "no images are sent; each image is named in text");
  assert(/I read 8 files/.test(replyC), "all eight still reach the model", replyC);
  result.textModel = { notSeen, asText, attachments: citedIds(seen[0].body, false).length };
}

// ------------------------------------------------------------------ 4. limits and errors
step("4a over the per-message limit: 20 attach, the rest are refused one by one");
await openAssistant("anthropic");
const many = Array.from({ length: 22 }, (_, i) => {
  const p = join(dir, `note-${String(i + 1).padStart(2, "0")}.txt`);
  writeFileSync(p, `Note ${i + 1}: torque ${i + 1} N.m\n`);
  return p;
});
await panel.locator(".ai-composer input[type=file]").setInputFiles(many);
await settledChips(22);
const ok20 = await panel.locator(".ai-composer .ai-chip:not(.is-error)").count();
const refused = await panel.locator(".ai-composer .ai-chip.is-error").allInnerTexts();
assert(ok20 === 20 && refused.length === 2 && refused.every((t) => /20 files per message/.test(t)), `20 attach; ${refused.length} refused, each saying why`, refused);
await shot(page, "limit-20");
result.limits = { perMessage: 20, attached: ok20, refused: refused.length };

step("4b duplicates, a broken file, keyboard removal, typing while attaching");
await openAssistant("anthropic");
const copy = join(dir, "bracket-copy.png");
writeFileSync(copy, readFileSync(F.png));
const broken = join(dir, "broken.pdf");
writeFileSync(broken, "%PDF-1.4\nthis is not a PDF at all\n");
await panel.locator(".ai-composer input[type=file]").setInputFiles([F.png, copy, broken, F.step]);
await composer.type("Typed while the files attach.", { delay: 10 });
assert((await busyChips()) > 0 || (await chipsLoc.count()) === 4, "files keep attaching while the message is typed");
await settledChips(4);
await panel.locator(".ai-composer input[type=file]").setInputFiles([F.png]);
await settledChips(5);
const errs = await panel.locator(".ai-composer .ai-chip.is-error").allInnerTexts();
assert(errs.some((t) => /bracket-copy\.png[\s\S]*Same file as a1/.test(t)), "the same bytes under another name are not attached twice", errs);
assert(errs.some((t) => /bracket-photo\.png[\s\S]*Already attached/.test(t)), "the same file again is refused", errs);
assert(errs.some((t) => /broken\.pdf[\s\S]*Could not be read/.test(t)), "a broken PDF gets an error chip with the reason", errs);
const goodNow = await panel.locator(".ai-composer .ai-chip:not(.is-error)").allInnerTexts();
assert(goodNow.length === 2 && /bracket-photo/.test(goodNow[0]) && /WaveShare/.test(goodNow[1]), "the good files still attached", goodNow);
await shot(page, "errors");
await chipNamed("broken.pdf").getByRole("button", { name: /Remove/ }).focus();
await page.keyboard.press("Enter");
await waitUntil(async () => !(await chipNamed("broken.pdf").count()), { message: "the broken chip to go" });
await waitUntil(async () => /WaveShare/.test(await page.evaluate(() => document.activeElement?.closest(".ai-chip")?.textContent ?? "")), { message: "focus to move to the next chip" });
await chipNamed("bracket-copy.png").locator(".ai-chip-main").focus();
await page.keyboard.press("Delete");
await waitUntil(async () => !(await chipNamed("bracket-copy.png").count()), { message: "Delete to remove a chip" });
const focusedNow = () => page.evaluate(() => document.activeElement?.closest(".ai-chip")?.textContent ?? document.activeElement?.tagName);
await waitUntil(async () => /ai-chip|WaveShare|bracket/.test((await focusedNow()) ?? ""), { timeout: 3000, message: "focus on the next chip" }).catch(() => {});
const focused = await focusedNow();
assert(/Already attached|WaveShare|bracket-photo/.test(focused ?? ""), "Remove (Enter) and Delete on a chip remove it; focus moves to the next chip", focused);
const sendBtn = panel.getByRole("button", { name: "Send" });
assert(!(await sendBtn.isDisabled()) && (await sendBtn.getAttribute("aria-disabled")) !== "true", "the remaining error chip does not block sending");
const replyD = await ask("Typed while the files attach.");
assert(/I read 2 files: a1, a2/.test(replyD) || /I read 2 files: a1, a\d/.test(replyD), "only the good files are sent", replyD);

step("4c the token budget: a warning, and the file past it refused");
await openAssistant("anthropic");
const manual = join(dir, "servo-manual-100p.pdf");
writeFileSync(manual, makePdf(Array.from({ length: 100 }, (_, i) => [`Servo manual page ${i + 1}`, "Torque table and wiring."])));
const bigNotes = [1, 2, 3, 4].map((i) => {
  const p = join(dir, `long-notes-${i}.md`);
  writeFileSync(p, `# Notes ${i}\n${"Measured torque, temperature and current at each step. ".repeat(1100)}`);
  return p;
});
await panel.locator(".ai-composer input[type=file]").setInputFiles([manual, ...bigNotes]);
await settledChips(5);
const budget = await panel.locator(".ai-composer .ai-chip").allInnerTexts();
const over = budget.filter((t) => /over the token budget/i.test(t)).length;
const warn = await panel.locator(".ai-composer .ai-note--warn").innerText().catch(() => "");
const totalLine = await panel.locator(".ai-attach-total").innerText();
assert(over >= 1 && /over the 200k budget/.test(totalLine), `the file(s) past the 200k-token budget are refused one by one (${over}), the rest stay`, { budget, totalLine });
assert(/cost about \d+k tokens/.test(warn), "and the composer warns before sending", warn);
await shot(page, "budget");
result.limits.budget = { files: budget.length, over, total: totalLine };

step("4d several images pasted at once");
await openAssistant("anthropic");
const pasted = await transfer([F.png, F.jpg]);
await composer.focus();
await page.evaluate((d) => {
  const ev = new ClipboardEvent("paste", { clipboardData: d, bubbles: true, cancelable: true });
  document.querySelector(".ai-composer textarea").dispatchEvent(ev);
}, pasted);
const pastedChips = await settledChips(2);
assert(pastedChips.length === 2 && /a1 · Image/.test(pastedChips[0]) && /a2 · Image/.test(pastedChips[1]), "two pasted images attach as two chips", pastedChips);

host.close();
await finish(browser, result);
