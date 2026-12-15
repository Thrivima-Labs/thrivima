// E2E (design in context, ADR 0012): iterations of a part tried on in the assembly, kept and undone; assembly variants
// saved, switched, blinked and managed. Editing in place and neighbour references are R6's Edit in context (r6.mjs).
//   Server mode. MCP builds a 40 × 20 × 10 "Bracket" and a 40 × 20 × 5 "Lid", and an assembly with the lid 2 mm above
//   the bracket.
//   - The Iterations & variants panel (I) shows the selected part's Original in use.
//   - New iteration forks the Component ("Bracket · B") and switches the instance to it; MCP makes B 15 mm deep.
//   - Hovering Original tries it on (a #was outline, a "Fits" badge, a picture); hovering B says it clashes and both
//     parts glow red. Click keeps one; Ctrl+Z goes back.
//   - Variants: save "Tall" (B) and "Short" (Original); the panel says when the parts differ from the active one;
//     switching is one Undo step; holding B blinks to the other variant with the differing part outlined; the
//     matrix lists both. A reload keeps the active variant.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/incontext.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
if (!(await shell.serverMode(url))) {
  console.log("incontext: skipped in local mode (parts need the server's kernel)");
  process.exit(0);
}
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

const panel = () => page.getByRole("region", { name: "Iterations & variants", exact: true });
const railButton = () => page.locator(".ui-dock-rail-btn").and(page.getByRole("button", { name: "Iterations & variants", exact: true }));
const cards = () => panel().getByRole("option");
const card = (label) => cards().filter({ has: page.locator(".dt-card-label", { hasText: new RegExp(`^${label}$`) }) }).first();
const cardInfo = () => cards().evaluateAll((els) => els.map((e) => ({
  label: e.querySelector(".dt-card-label")?.textContent, current: e.getAttribute("aria-selected") === "true", foot: e.querySelector(".dt-card-foot")?.textContent?.trim(), thumb: !!e.querySelector(".dt-card-thumb img"),
})));
const canvas = () => page.locator(".dt-asm-canvas");
const highlights = async () => (await canvas().getAttribute("data-highlights")) ?? "";
const selectRow = (name) => page.locator(".dt-row .dt-row-main").filter({ hasText: name }).first().click();
const activeVariant = () => panel().getByRole("combobox", { name: "Active variant" });
const waitCurrent = (label, message) => waitUntil(async () => (await cardInfo()).find((c) => c.label === label)?.current, { timeout: 20000, message });

step("1 MCP: a bracket, a lid, and an assembly with the lid 2 mm above the bracket");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Design in context" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const bracket = (await mcp.call("list_tabs", on())).tabs.find((t) => t.type === "part_studio").id;
await mcp.call("rename_tab", on({ tab: bracket, name: "Bracket" }));
const skB = await mcp.call("create_sketch", on({ tab: bracket, plane: "plane:top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 40, height: 20, fixed: true }] }));
await mcp.call("add_extrude", on({ tab: bracket, profiles: [skB.regions[0].ref], depth: 10, name: "Block" }));
const lid = (await mcp.call("create_tab", on({ type: "part_studio", name: "Lid" }))).tab.id;
const skL = await mcp.call("create_sketch", on({ tab: lid, plane: "plane:top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 40, height: 20, fixed: true }] }));
await mcp.call("add_extrude", on({ tab: lid, profiles: [skL.regions[0].ref], depth: 5, name: "Plate" }));
const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Stack" }))).tab.id;
await mcp.call("insert_instance", on({ tab: asm, part_studio: bracket, name: "Bracket", fixed: true }));
await mcp.call("insert_instance", on({ tab: asm, part_studio: lid, name: "Lid", position: [0, 0, 12], fixed: true }));

await shell.openDocument(page, url, doc);
await shell.waitLive(page);
await shell.openElementTab(page, "Stack");
await waitUntil(async () => (await canvas().getAttribute("data-placed")) === "all", { timeout: 30000, message: "both parts placed" });

step("2 the panel shows the selected part's Original in use");
await selectRow("Bracket");
await page.locator(".dt-asm-canvas canvas").first().hover();
await page.keyboard.press("i");
await panel().waitFor({ timeout: 5000 });
await waitUntil(async () => (await cardInfo()).length > 0, { message: "the cards" });
let info = await cardInfo();
result.opened = info;
assert(info.length === 1 && info[0].label === "Original" && info[0].current, "I opens the panel with the original in use", info);
await shot(page, "1-panel");

step("3 New iteration forks the Component and switches the instance");
const tabsBefore = await shell.elementTabs(page);
await panel().getByRole("button", { name: /^New iteration/ }).click();
const tabsAfter = await shell.waitElementTabs(page, (t) => t.length === tabsBefore.length + 1, { message: "the iteration tab" });
result.tabs = tabsAfter;
assert(tabsAfter.includes("Bracket · B"), "a tab named after the iteration appears", tabsAfter);
await waitCurrent("Iteration B", "Iteration B in use");
info = await cardInfo();
assert(info.some((c) => c.label === "Original" && !c.current), "the original stays, no longer in use", info);
// Iteration B grows into the lid: 15 mm deep where the lid starts at 12 mm.
const fork = (await mcp.call("list_tabs", on())).tabs.find((t) => t.name === "Bracket · B").id;
await mcp.call("edit_feature", on({ tab: fork, feature: "Block", params: { depth: 15 } }));
const bracketId = await page.locator(".dt-row").filter({ hasText: "Bracket" }).first().getAttribute("data-instance");
const lidId = await page.locator(".dt-row").filter({ hasText: "Lid" }).first().getAttribute("data-instance");
await shot(page, "2-new-iteration");

step("4 hovering Original tries it on: an outline of B, a Fits badge, a picture");
await card("Original").hover();
await waitUntil(async () => !!(await panel().locator(".dt-cards").getAttribute("data-trying")), { message: "a card being tried" });
const fits = await waitUntil(async () => {
  const c = (await cardInfo()).find((x) => x.label === "Original");
  return c && /Fits|clash|mates hold/.test(c.foot ?? "") ? c.foot : null;
}, { timeout: 30000, message: "the fit badge" }).catch(() => null);
result.originalFit = fits;
assert(fits === "Fits", "the original fits under the lid", fits);
const pictured = await waitUntil(async () => (await cardInfo()).find((c) => c.label === "Original")?.thumb, { timeout: 8000, message: "the card's picture" }).then(() => true, () => false);
assert(pictured, "a tried card shows a picture of the part", pictured);
await shot(page, "3-try-on-original");

step("5 keep Original, then hover B: it clashes with the lid and both glow red");
await card("Original").click();
await waitCurrent("Original", "the original kept");
await card("Iteration B").hover();
const clash = await waitUntil(async () => {
  const c = (await cardInfo()).find((x) => x.label === "Iteration B");
  return c && /clash/.test(c.foot ?? "") ? c.foot : null;
}, { timeout: 30000, message: "B's clash badge" }).catch(() => null);
const red = await highlights();
result.bFit = { clash, red };
assert(clash === "1 clash", "Iteration B clashes with the lid", clash);
assert(red.includes(`error:body:${bracketId}`) && red.includes(`error:body:${lidId}`), "both clashing parts are highlighted in the error colour", red);
await shot(page, "4-try-on-clash");
await page.mouse.move(700, 450);
await waitUntil(async () => !(await highlights()).includes("error:"), { message: "the preview ends when the pointer leaves the cards" });

step("6 Ctrl+Z puts Iteration B back");
await page.locator(".dt-asm-canvas canvas").first().click({ position: { x: 20, y: 20 } });
await page.keyboard.press("Control+z");
// The click on empty canvas cleared the selection; the cards follow the selected part.
await selectRow("Bracket");
const undone = await waitCurrent("Iteration B", "back to B").then(() => true, () => false);
assert(undone, "Undo restores Iteration B", await cardInfo());

step("7 variants: save Tall (B), keep Original, the panel says the parts differ, save Short");
await selectRow("Bracket");
const save = async (name) => {
  await panel().getByRole("button", { name: "Save parts as a new variant" }).click();
  const dlg = page.getByRole("dialog", { name: "Save parts as a variant" });
  await dlg.getByLabel("Name").fill(name);
  await dlg.getByRole("button", { name: "Save variant" }).click();
  await waitUntil(async () => (await activeVariant().textContent().catch(() => ""))?.includes(name), { message: `variant ${name} active` });
};
await save("Tall");
await card("Original").click();
await waitCurrent("Original", "the original kept");
const differs = await panel().locator("[data-variant-modified]").innerText().catch(() => "");
result.modified = differs;
assert(/differ from Tall/.test(differs), "the panel says the parts differ from Tall", differs);
await save("Short");
await shot(page, "5-two-variants");

step("8 hold B over the view: Tall shows, the bracket is outlined, release returns");
await page.locator(".dt-asm-canvas canvas").first().hover();
await page.keyboard.down("b");
const blink = await page.locator(".dt-blink").textContent({ timeout: 5000 }).catch(() => null);
const outlined = await highlights();
await shot(page, "6-blink");
await page.keyboard.up("b");
await waitUntil(async () => (await page.locator(".dt-blink").count()) === 0, { message: "the blink ends" }).catch(() => null);
result.blink = { blink, outlined };
assert(/Tall/.test(blink ?? "") && /1 part differs/.test(blink ?? ""), "holding B shows Tall and says one part differs", blink);
assert(outlined.includes(`select-2:body:${bracketId}`), "the differing part is outlined", outlined);
assert((await page.locator(".dt-blink").count()) === 0, "releasing B returns");

step("9 switching to Tall brings Iteration B back in one undoable step");
await selectRow("Bracket");
await activeVariant().click();
await page.getByRole("option", { name: "Tall", exact: true }).click();
const inTall = await waitCurrent("Iteration B", "B in Tall").then(() => true, () => false);
assert(inTall, "Tall uses Iteration B", await cardInfo());
await page.locator(".dt-asm-canvas canvas").first().click({ position: { x: 20, y: 20 } });
await page.keyboard.press("Control+z");
await selectRow("Bracket");
const back = await waitCurrent("Original", "Undo back to Short's original").then(() => true, () => false);
assert(back, "one Undo returns to Short", await cardInfo());
await page.keyboard.press("Control+Shift+z");
await waitCurrent("Iteration B", "redo to Tall");

step("10 the matrix lists the variants");
await panel().getByRole("button", { name: "Manage variants" }).click();
const matrix = page.getByRole("dialog", { name: "Variants" });
await matrix.waitFor();
const heads = await matrix.locator("thead th input").evaluateAll((els) => els.map((e) => e.value));
const rows = await matrix.locator("tbody tr").count();
const tinted = await matrix.locator("td.is-different").count();
result.matrix = { heads, rows, tinted };
assert(heads.join(",") === "Tall,Short" && rows === 2 && tinted === 1, "two variant columns, a row per instance, the bracket's cell tinted", result.matrix);
await shot(page, "7-matrix");
await matrix.getByRole("button", { name: "Done" }).click();
await matrix.waitFor({ state: "hidden" });

step("11 a reload keeps the iteration tab and the active variant");
await page.reload();
await shell.waitLive(page);
await waitUntil(async () => (await canvas().getAttribute("data-placed")) === "all", { timeout: 30000, message: "both parts placed again" });
await selectRow("Bracket");
if (!(await panel().isVisible().catch(() => false))) await railButton().click();
await panel().waitFor();
const persisted = (await activeVariant().textContent()) ?? "";
await waitCurrent("Iteration B", "B after reload");
result.reload = persisted;
assert(/Tall/.test(persisted), "Tall is still the active variant", persisted);
await shot(page, "8-after-reload");

await mcp.close?.();
await finish(browser, result);
