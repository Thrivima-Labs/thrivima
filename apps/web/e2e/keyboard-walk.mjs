// E2E: ↑/↓ walk the document and the parts.
//   - Document list: the arrows move along the elements and open the one they rest on; focus stays in
//     the list, so the next arrow keeps walking; a held key skims past without opening each element.
//   - Parts list: the arrows select the part they land on (lit in the view), Shift+arrow extends.
// @e2e-modes: server
// Usage: node e2e/keyboard-walk.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";

const { url } = args();
const { browser, page } = await launch();
const activeName = () => page.locator(".sh-docnav-row.active").first().innerText().catch(() => "");
const focusedNav = () => page.evaluate(() => document.activeElement?.closest("[data-nav-id]")?.textContent?.trim() ?? null);

step("a document with three Components; two parts in the first");
const { mode } = await shell.start(page, url);
assert(mode === "server", "this check needs a server (solids)", mode);
// A configured (never called) model keeps the message box; each request runs the pending script instead.
await page.evaluate(() => localStorage.setItem("graphicad.pref.ai", JSON.stringify({ baseUrl: "http://127.0.0.1:9", model: "mock-model", apiKey: "sk-e2e" })));
await shell.newDocument(page);
await shell.waitLive(page);
await page.locator(".ps-studio").first().waitFor();
await ps.waitIdle(page);
await shell.palette(page, "Assistant");
const composer = page.getByRole("textbox", { name: "Message the assistant" });
await composer.waitFor();
await page.evaluate(() => {
  window.__gcAssistantScript = [
    { calls: [{ name: "create_sketch", args: { plane: "plane:top", name: "Blocks", entities: [
      { type: "rectangle", id: "a", center: [0, 0], width: 20, height: 20, fixed: true },
      { type: "rectangle", id: "b", center: [60, 0], width: 20, height: 20, fixed: true },
    ] } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], depth: 10, name: "Block A" } }] },
    { calls: [{ name: "add_extrude", args: { profiles: ["${0.regions.1.ref}"], depth: 10, name: "Block B", operation: "new" } }] },
    { say: "Two blocks." },
  ];
});
await composer.fill("two blocks");
await composer.press("Control+Enter");
const rows = await ps.bodies(page, { atLeast: 2, timeout: 60000 });
assert(rows.length === 2, "two parts", rows);
await shell.addTab(page, "Component");
await page.locator(".tab", { hasText: "Component 2" }).first().waitFor();
await shell.addTab(page, "Component");
await page.locator(".tab", { hasText: "Component 3" }).first().waitFor();

step("Document list: ↓ from Component 1 opens Component 2, focus stays for the next key");
await page.locator(".sh-docnav-row", { hasText: "Component 1" }).first().click();
await waitUntil(async () => /Component 1/.test(await activeName()), { message: "Component 1 open" });
await page.waitForTimeout(500);
await page.keyboard.press("ArrowDown");
await waitUntil(async () => /Component 2/.test(await activeName()), { timeout: 5000, message: "Component 2 opened by ↓" });
await page.waitForTimeout(1200);
assert(/Component 2/.test((await focusedNav()) ?? ""), "the keys are still in the list after the open", await focusedNav());
await page.keyboard.press("ArrowDown");
await waitUntil(async () => /Component 3/.test(await activeName()), { timeout: 5000, message: "Component 3 opened by the next ↓" });
await page.waitForTimeout(800);
await shot(page, "walked-to-3");

step("a held key skims: only where it stops opens");
await page.keyboard.press("ArrowUp");
await page.waitForTimeout(80);
await page.keyboard.press("ArrowUp");
await page.waitForTimeout(80);
assert(/Component 3/.test(await activeName()), "nothing opened while the keys moved on", await activeName());
await waitUntil(async () => /Component 1/.test(await activeName()), { timeout: 5000, message: "Component 1 opened where the keys stopped" });

step("Parts list: the arrows select the parts");
await ps.waitIdle(page);
const parts = page.locator(".ps-parts .ps-part");
await parts.first().click();
await waitUntil(async () => (await page.locator(".ps-parts .ps-part.is-selected").count()) === 1, { message: "the first part selected" });
const firstName = await page.locator(".ps-parts .ps-part.is-selected").innerText();
await page.keyboard.press("ArrowDown");
await waitUntil(async () => {
  const sel = page.locator(".ps-parts .ps-part.is-selected");
  return (await sel.count()) === 1 && (await sel.innerText()) !== firstName;
}, { timeout: 5000, message: "↓ selects the next part alone" });
await shot(page, "part-2-selected");
await page.keyboard.press("Shift+ArrowUp");
await waitUntil(async () => (await page.locator(".ps-parts .ps-part.is-selected").count()) === 2, { timeout: 5000, message: "Shift+↑ extends to both parts" });

await finish(browser);
