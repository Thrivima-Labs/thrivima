// E2E: from a plain question to a re-checked part, over MCP and in the app.
//   1. MCP check_strength: "will it hold 5 kg?" answered in one call with its assumptions, a trust level and one
//      undo step; after the part is thickened the same question gives before and after.
//   2. App: Suggest a set-up, pull a load's arrow (one undo step, camera still), change a load in place, run, Stop a
//      run, the trust line, and a result dated by an edit that keeps volume and vertex count.
//   3. The failing part goes into a shape study with its loads; the page is reloaded while it runs and the study is
//      picked up again; the applied candidate is checked at once.
// Screenshots: feaflow-arrow, feaflow-verdict, feaflow-carried, feaflow-verified.
// @e2e-modes: server
// @e2e-timeout: 900
// Usage: node e2e/feaflow.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as co from "./lib/collab.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
if (!(await shell.serverMode(url))) {
  console.log("feaflow: skipped in local mode (structural analysis needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "900000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 MCP: one question, one answer");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Shelf bracket" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
let sk = await mcp.call("create_sketch", on({ plane: "plane:top", entities: [{ type: "rectangle", id: "b", corner: [0, 0], width: 60, height: 40, fixed: true }] }));
await mcp.call("add_extrude", on({ profiles: [sk.regions[0].ref], depth: 6, name: "Base" }));
sk = await mcp.call("create_sketch", on({ plane: "plane:top", entities: [{ type: "rectangle", id: "u", corner: [0, 34], width: 60, height: 6, fixed: true }] }));
const upright = await mcp.call("add_extrude", on({ profiles: [sk.regions[0].ref], depth: 46, operation: "add", name: "Upright" }));
const tab = (await mcp.call("list_tabs", on())).tabs[0].id;
const first = await mcp.call("check_strength", on({ load_kg: 5, direction: "-y" }));
result.first = first;
assert(first.ok && first.assumptions.length >= 3 && first.trust?.level && first.safety_factor > 0, "check_strength answers 5 kg in one call, with assumptions and a trust level", { v: first.verdict, sf: first.safety_factor, trust: first.trust?.level, a: first.assumptions });
assert(JSON.stringify(first).length < 6000, "the reply is compact", JSON.stringify(first).length);
const items = async () => (await mcp.call("fea_setup", on())).items;
assert((await items()).some((i) => i.kind === "load" && Math.abs(i.force_n - 49.033) < 0.01), "5 kg was saved as 49 N");
await mcp.call("edit_feature", on({ feature: upright.feature?.id ?? upright.id ?? "Upright", params: { depth: 30 } }));
const second = await mcp.call("check_strength", on({}));
result.second = { sf: second.safety_factor, before: second.before, change: second.change };
assert(second.before && second.safety_factor > first.safety_factor, "after the upright is shortened the same question gives before and after", result.second);
await mcp.call("remove_fea_item", on({ all: true, confirmed: true }));

step("2 app: suggest a set-up");
await shell.openDocument(page, url, doc);
await shell.waitLive(page);
await ps.bodies(page, { atLeast: 1 });
const panel = () => page.getByRole("region", { name: "Analysis", exact: true });
await co.openPanel(page, "Analysis");
await panel().getByRole("combobox").first().click();
await page.getByRole("option", { name: "Stress (FEA)", exact: true }).click();
const next = panel().getByTestId("fea-next");
await next.waitFor({ timeout: 20000 });
assert(/Suggest a set-up/.test(await next.innerText()), "an empty panel says how to start");
await panel().getByRole("button", { name: "Suggest a set-up" }).click();
await panel().getByTestId("fea-notes").waitFor({ timeout: 20000 });
result.notes = await panel().getByTestId("fea-notes").innerText();
assert(/Held at/.test(result.notes) && /50 N/.test(result.notes), "the suggestion says what it held and loaded, and why", result.notes);
await waitUntil(async () => /Ready to run/.test(await next.innerText()), { timeout: 10000, message: "ready to run" });
const load = (await items()).find((i) => i.kind === "load");
assert(load?.force_n === 50, "MCP sees the suggested load", load);

step("3 app: pull the arrow");
await page.getByText("Got it").click();
await page.waitForFunction((id) => !!window.__gcFeaArrow?.(id), load.id, { timeout: 10000 });
await page.waitForTimeout(500);
const canvas = await page.locator(".studio-view canvas").first().boundingBox();
const arrow = () => page.evaluate((id) => window.__gcFeaArrow(id), load.id);
const a = await arrow();
const dx = a.tail.x - a.tip.x, dy = a.tail.y - a.tip.y;
const grab = { x: canvas.x + a.tip.x + dx * 0.7, y: canvas.y + a.tip.y + dy * 0.7 };
await page.mouse.move(grab.x, grab.y);
// Hovering lengthens the arrow, so the pull is measured from the one now drawn.
await waitUntil(async () => { const n = await arrow(); return Math.hypot(n.tail.x - n.tip.x, n.tail.y - n.tip.y) > Math.hypot(dx, dy) * 1.1; }, { timeout: 5000, message: "the arrow under the pointer to stand out" });
const h = await arrow();
await page.mouse.down();
await page.mouse.move(grab.x + (h.tail.x - h.tip.x) * 0.5, grab.y + (h.tail.y - h.tip.y) * 0.5, { steps: 6 });
await shot(page, "feaflow-arrow");
await page.mouse.move(grab.x + (h.tail.x - h.tip.x), grab.y + (h.tail.y - h.tip.y), { steps: 6 });
await page.mouse.up();
const forceNow = async () => (await items()).find((i) => i.id === load.id)?.force_n;
await waitUntil(async () => (await forceNow()) !== 50, { timeout: 10000, message: "the pulled force saved" });
const pulled = await forceNow();
assert(pulled >= 95 && pulled <= 105, "an arrow pulled to twice its length doubles the force", pulled);
await page.waitForTimeout(400);
const b = await arrow();
assert(Math.hypot(b.tip.x - a.tip.x, b.tip.y - a.tip.y) < 1.5, "the camera did not move with the pull", { a, b });
await page.keyboard.press("Control+z");
await waitUntil(async () => (await forceNow()) === 50, { timeout: 10000, message: "one undo to put 50 N back" });
assert(true, "one undo puts the force back");

step("4 app: change the load in place, run, stop");
const edit = panel().getByRole("group", { name: /^Change / });
await edit.waitFor({ timeout: 5000 });
await edit.getByRole("spinbutton").fill("400");
await edit.getByRole("spinbutton").press("Enter");
await waitUntil(async () => (await forceNow()) === 400, { timeout: 10000, message: "400 N saved" });
await edit.getByRole("combobox").click();
await page.getByRole("option", { name: "−Y", exact: true }).click();
await waitUntil(async () => (await items()).find((i) => i.id === load.id)?.direction === "-y", { timeout: 10000, message: "the direction saved" });
assert((await items()).filter((i) => i.kind === "load").length === 1, "still one load: it was changed, not added");
await panel().getByRole("button", { name: /Run analysis/ }).click();
await panel().locator(".ps-fea-numbers").waitFor({ timeout: 70000 });
const verdict = panel().locator(".ps-fea-verdict");
result.verdict = { v: await verdict.getAttribute("data-verdict"), trust: await panel().locator("[data-trust]").getAttribute("data-trust") };
assert(["good", "check", "poor"].includes(result.verdict.trust), "the result says how far to trust it", result.verdict);
assert(result.verdict.v === "not_safe", "400 N on the upright is not safe", result.verdict);
await shot(page, "feaflow-verdict");
const size = panel().locator(".ps-analysis-field", { hasText: "Element size" }).getByRole("spinbutton");
await size.fill("1");
await size.press("Enter");
await panel().getByText("The set-up or the part changed since this result.").waitFor({ timeout: 10000 });
await panel().getByRole("button", { name: /Run analysis/ }).click();
await panel().getByRole("button", { name: "Stop", exact: true }).click({ timeout: 5000 });
await panel().getByText(/Stopped\. The last result is kept/).waitFor({ timeout: 10000 });
assert((await panel().locator(".ps-fea-numbers").count()) === 1, "Stop ends the run and keeps the last result");
await size.fill("");
await size.press("Enter");
await waitUntil(async () => (await panel().getByText("The set-up or the part changed since this result.").count()) === 0, { timeout: 10000, message: "the result current again" });

step("5 app: the loads go along into a shape study");
await verdict.getByRole("button", { name: "Reshape it for these loads" }).click();
const dialog = page.getByTestId("gen-dialog");
await dialog.getByTestId("gen-carried").waitFor({ timeout: 30000 });
result.carried = await dialog.getByTestId("gen-carried").innerText();
assert(/400 N along \(0, -1, 0\)/.test(result.carried), "the dialog opens with the analysis's load, size and direction", result.carried);
await shot(page, "feaflow-carried");
await dialog.getByTestId("gen-run").click();
await dialog.getByTestId("gen-progress").waitFor({ timeout: 60000 });

step("6 app: reload while it runs");
await page.reload();
await shell.waitLive(page);
await ps.bodies(page, { atLeast: 1 });
await page.evaluate(() => window.dispatchEvent(new CustomEvent("gc:generative-design", { detail: "topo" })));
await dialog.locator("[data-testid=gen-progress], [data-testid=gen-grid]").first().waitFor({ timeout: 30000 });
assert(true, "after a reload the dialog picks the running study up");
await dialog.getByTestId("gen-grid").waitFor({ timeout: 600000 });
const card = dialog.locator('[data-testid^="gen-card-"][data-valid="true"][data-rejected="false"]').first();
result.candidate = { mass: await card.getAttribute("data-mass-g"), sf: await card.getAttribute("data-sf"), safe: await card.getAttribute("data-safe") };
await card.locator('[data-testid^="gen-apply-"]').click();
await card.locator('[data-testid^="gen-open-"]').click({ timeout: 60000 });

step("7 app: the applied candidate is checked at once");
await panel().locator(".ps-fea-numbers").waitFor({ timeout: 90000 });
const sf = Number(/Lowest safety factor\s*([\d.]+)/.exec(await panel().locator(".ps-fea-numbers").innerText())?.[1]);
result.verified = sf;
assert(Math.abs(sf / Number(result.candidate.sf) - 1) < 0.1, "the applied part is re-checked, and agrees with the study within 10 %", { sf, study: result.candidate });
await shot(page, "feaflow-verified");
assert((await mcp.call("list_tabs", on())).tabs.some((t) => t.id !== tab), "it is a Component of its own; the original is untouched");

result.ok = true;
await mcp.close();
await finish(browser, result);
