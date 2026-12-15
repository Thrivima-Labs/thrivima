// E2E: "Ask AI about this item" and "Capture window as context".
//   Server mode, with a mock OpenAI-compatible model host behind gc-server's chat proxy, so the test sees exactly
//   what the model is sent.
//   - Privacy: nothing is captured or uploaded before an explicit action.
//   - Right-click a face → Ask AI about this item → Explain this: the Assistant opens with a PNG chip of the view
//     (named with the tab and the time, with its token cost) and a Model context chip (its token cost), and the
//     request carries both the image and the <model_context> block (the face picked, labelled, kind "face").
//   - The camera button attaches the same without sending; Improve performance adds the rebuild profile.
//   - Shift+F10 on the canvas reaches the same menu item.
//   - An assembly instance gets the same item, and its context says "assembly".
//   - MCP capture_view returns a PNG and the same context.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/askai.mjs [url] [outDir]
import http from "node:http";
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("askai: skipped (needs a server: attachments are kept in the document)");
  await finish(browser, result);
}

step("1 setup through MCP: a block, and an assembly with it");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Ask AI" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab, name: "Bracket" }));
await mcp.call("set_document_variable", on({ name: "wall", value: "3 mm" }));
const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", entities: [{ type: "rectangle", id: "r", corner: [-20, -10], width: 40, height: 20, fixed: true }] }));
await mcp.call("add_extrude", on({ tab, profiles: [sk.regions[0].ref], depth: 10, name: "Block" }));
await mcp.call("add_fillet", on({ tab, edges: (await mcp.call("find_edges", on({ tab, limit: 4 }))).edges.map((e) => e.ref), radius: 2, name: "Round" }), { allowFail: true });
const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Stand" }))).tab.id;
await mcp.call("insert_instance", on({ tab: asm, part_studio: tab, name: "Bracket" }));

step("2 MCP capture_view: a PNG and the model context");
const top = (await mcp.call("find_faces", on({ tab, facing: "+Z", type: "plane", limit: 1 }))).faces[0].ref;
const cap = await mcp.call("capture_view", on({ tab, view: "iso", refs: [top], perf: true, question: "explain" }));
result.mcp = { images: cap.images, tokens: cap.context_tokens, picked: cap.context.picked, slowest: cap.context.rebuild_profile?.slowest?.slice(0, 3) };
assert(cap.images?.length === 1 && cap.images[0].mimeType === "image/png" && cap.images[0].bytes > 2000, "capture_view returns one PNG", cap.images);
assert(cap.context.tab.kind === "part_studio" && cap.context.tab.name === "Bracket" && cap.context.picked[0].kind === "face" && /face/i.test(cap.context.picked[0].label), "with the picked face labelled, and the tab", cap.context);
assert(cap.context.variables.some((v) => v.name === "wall") && cap.context.features.some((f) => f.name === "Block") && cap.context.units === "mm" && cap.context.camera, "and the variables, feature tree, units and camera", cap.context);
assert(cap.context.rebuild_profile && cap.context.rebuild_profile.features_timed >= 1 && cap.context.rebuild_profile.slowest[0].ms >= 0, "perf adds the rebuild profile with per-feature ms", cap.context.rebuild_profile);
assert(/Explain what this is/.test(cap.prompt ?? ""), "a question preset comes back as its prompt", cap.prompt);

step("3 a mock model host behind the chat proxy");
const seen = [];
const host = http.createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    seen.push(JSON.parse(body || "{}"));
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "That is the top face of Block, the end face of the extrude." } }] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});
await new Promise((r) => host.listen(0, "127.0.0.1", r));
const port = host.address().port;

// Privacy: count every upload; none may happen before an explicit action.
const uploads = [];
page.on("request", (r) => {
  if (r.method() !== "GET" && /\/blobs|\/attachments|\/files/.test(new URL(r.url()).pathname)) uploads.push(r.url());
});

await shell.openDocument(page, url, doc);
await page.evaluate((base) => {
  localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: base, model: "gpt-4o-mock", apiKey: "sk-e2e", vision: "yes" }));
  window.__gcAssistantScript = null;
}, `http://127.0.0.1:${port}/v1`);
await page.reload();
await ps.bodies(page, { atLeast: 1 });
await ps.waitIdle(page);
await page.keyboard.press("Shift+Digit7");
await page.waitForTimeout(900);
await page.mouse.move(700, 300);
await page.waitForTimeout(1500);
assert(uploads.length === 0, "nothing is captured or uploaded before an explicit action", uploads);

const box = async () => page.locator(".studio-view canvas").first().boundingBox();
const screenOf = async (p) => {
  const b = await box();
  const s = await page.evaluate(async (w) => (await import("/src/viewport/active.ts")).getActiveViewport().overlay().project(w), p);
  return { x: b.x + s.x, y: b.y + s.y };
};
const panel = page.locator(".ai-panel").first();
const lastUser = () => {
  const msgs = seen.at(-1)?.messages ?? [];
  return [...msgs].reverse().find((m) => m.role === "user");
};
const partsOf = (m) => (typeof m?.content === "string" ? [{ type: "text", text: m.content }] : m?.content ?? []);

step("4 right-click the top face → Ask AI about this item → Explain this");
const onTop = await screenOf([0, 0, 10]);
await page.mouse.click(onTop.x, onTop.y, { button: "right" });
const askItem = page.getByRole("menuitem", { name: "Ask AI about this item" });
await askItem.waitFor({ timeout: 5000 });
await askItem.hover();
await page.waitForTimeout(300);
result.presets = await page.getByRole("menu").last().getByRole("menuitem").allInnerTexts();
assert(["Explain this", "Improve this", "Why is this slow", "Suggest DFM fixes"].every((p) => result.presets.some((t) => t.includes(p))), "the four presets are offered", result.presets);
await shot(page, "askai-01-menu");
await page.getByRole("menuitem", { name: "Explain this" }).click();
await panel.waitFor({ timeout: 10000 });
const imgChip = panel.locator(".ai-chip").filter({ hasText: /^View · Bracket · \d\d:\d\d\.png/ }).first();
await imgChip.waitFor({ timeout: 20000 });
await waitUntil(async () => /≈[\d.]+k? tokens/.test(await imgChip.innerText()), { timeout: 20000, message: "the picture chip's token cost" });
result.imageChip = (await imgChip.innerText()).replace(/\s+/g, " ");
const ctxChip = panel.locator(".ai-chip--context").first();
result.contextChip = (await ctxChip.innerText()).replace(/\s+/g, " ");
assert(/View · Bracket · \d\d:\d\d\.png/.test(result.imageChip) && /≈[\d.]+k? tokens/.test(result.imageChip), "a PNG chip named with the tab and the time, with its token cost", result.imageChip);
assert(/Model context/.test(result.contextChip) && /≈\d+ tokens/.test(result.contextChip), "a Model context chip with its token cost", result.contextChip);
await shot(page, "askai-02-chips");
await waitUntil(() => seen.length >= 1, { timeout: 30000, message: "the preset to send itself" });
await waitUntil(async () => /top face of Block/.test(await panel.locator(".ai-msg--assistant").last().innerText().catch(() => "")), { timeout: 20000, message: "the reply" });
const u1 = lastUser();
const p1 = partsOf(u1);
const text1 = p1.filter((p) => p.type === "text").map((p) => p.text).join("\n");
const ctxJson = JSON.parse(text1.slice(text1.indexOf("<model_context>\n") + 16, text1.indexOf("\n</model_context>")));
result.request = { parts: p1.map((p) => p.type), picked: ctxJson.picked, question: ctxJson.question, tab: ctxJson.tab };
assert(p1.some((p) => p.type === "image_url" || p.type === "image"), "the request carries the image", result.request);
assert(/Explain what this is/.test(text1) && ctxJson.question === "explain", "and the question with the context block", result.request);
assert(ctxJson.picked.length === 1 && ctxJson.picked[0].kind === "face" && /face of Block/i.test(ctxJson.picked[0].label) && ctxJson.tab.kind === "part_studio", "the context names the right-clicked face", ctxJson.picked);
assert(ctxJson.features.some((f) => f.name === "Block") && ctxJson.variables.some((v) => v.name === "wall") && ctxJson.camera?.position?.length === 3, "with the tree, variables and camera", Object.keys(ctxJson));
await shot(page, "askai-03-answered");

step("5 the camera button attaches without sending; Improve performance adds the rebuild profile");
const before = seen.length;
await panel.getByRole("button", { name: "Capture window as context" }).click();
await panel.locator(".ai-chips--composer .ai-chip").filter({ hasText: /\.png/ }).first().waitFor({ timeout: 20000 });
await page.waitForTimeout(1000);
assert(seen.length === before, "the camera button attaches but does not send", { before, after: seen.length });
await shot(page, "askai-04-camera");
for (const x of await panel.locator(".ai-chips--composer").getByRole("button", { name: /^Remove / }).all()) await x.click().catch(() => {});
await shell.palette(page, "Improve performance");
await panel.locator(".ai-chip--context").filter({ hasText: "rebuild profile" }).first().waitFor({ timeout: 10000 });
await panel.locator(".ai-chips--composer .ai-chip").filter({ hasText: /\.png/ }).first().waitFor({ timeout: 20000 });
await waitUntil(async () => !(await panel.getByRole("button", { name: "Send" }).isDisabled().catch(() => true)), { timeout: 20000, message: "Send to be ready" }).catch(() => undefined);
await panel.getByRole("textbox", { name: "Message the assistant" }).press("Control+Enter");
await waitUntil(() => seen.length > before, { timeout: 30000, message: "the performance request" });
const t2 = partsOf(lastUser()).filter((p) => p.type === "text").map((p) => p.text).join("\n");
const prof = JSON.parse(t2.slice(t2.indexOf("<model_context>\n") + 16, t2.indexOf("\n</model_context>"))).rebuild_profile;
result.profile = prof;
assert(prof && prof.features_timed >= 1 && prof.slowest.length >= 1 && typeof prof.slowest[0].ms === "number" && prof.bodies >= 1 && prof.faces >= 6, "Improve performance sends the rebuild profile: per-feature ms, slowest first, body and face counts", prof);
await shot(page, "askai-05-perf");

step("6 Shift+F10 on the canvas reaches the same item");
await page.mouse.click(onTop.x, onTop.y);
await page.locator(".studio-view canvas").first().focus().catch(() => {});
await page.evaluate(() => (document.activeElement instanceof HTMLElement && !document.activeElement.closest(".viewport-frame") ? document.activeElement.blur() : undefined));
await page.keyboard.press("Shift+F10");
await page.getByRole("menuitem", { name: "Ask AI about this item" }).waitFor({ timeout: 5000 });
result.keyboard = true;
await shot(page, "askai-06-keyboard");
await page.keyboard.press("Escape");

step("7 an assembly instance: the same item, with assembly context");
await shell.openElementTab(page, "Stand");
await page.waitForTimeout(2500);
const row = page.locator(".dt-row-main").filter({ hasText: "Bracket" }).first();
await row.waitFor({ timeout: 15000 });
await row.click({ button: "right" });
const asmAsk = page.getByRole("menuitem", { name: "Ask AI about this item" });
await asmAsk.waitFor({ timeout: 5000 });
await asmAsk.hover();
await page.waitForTimeout(300);
const before3 = seen.length;
await page.getByRole("menuitem", { name: "Suggest DFM fixes" }).click();
const asmPanel = page.locator(".ai-panel").first();
await asmPanel.locator(".ai-chip").filter({ hasText: /^View · Stand · / }).first().waitFor({ timeout: 20000 });
await waitUntil(() => seen.length > before3, { timeout: 30000, message: "the assembly request" });
const t3 = partsOf(lastUser()).filter((p) => p.type === "text").map((p) => p.text).join("\n");
const c3 = JSON.parse(t3.slice(t3.indexOf("<model_context>\n") + 16, t3.indexOf("\n</model_context>")));
result.assembly = { tab: c3.tab, picked: c3.picked, question: c3.question };
assert(c3.tab.kind === "assembly" && c3.picked[0].kind === "instance" && /Bracket/.test(c3.picked[0].label) && c3.question === "dfm", "an instance asks with assembly context", result.assembly);
assert(partsOf(lastUser()).some((p) => p.type === "image_url" || p.type === "image"), "and with the picture", partsOf(lastUser()).map((p) => p.type));
await shot(page, "askai-07-assembly");

host.close();
await mcp.close();
await finish(browser, result);
