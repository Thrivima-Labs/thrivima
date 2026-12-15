// E2E: transparency from the right-click menu (Appearance submenu and dock panel).
//   Server mode. A 40 × 20 × 10 block; an Assembly with two instances of it, the second behind and to the right
//   of the first as seen from the front.
//   - Assembly: right-click the first instance → Appearance → Opacity and more…; type 30 %: the panel says so,
//     and the view behind the part shows through it (the pixel there darkens towards the background).
//   - Apply to "Every instance of this part" → Apply: both instances are at 30 % (MCP dry run says unchanged),
//     and the second one shows the background through it too. One Undo puts both back.
//   - Component: right-click the part → Appearance → 50 %: drawn translucent; Reset makes it opaque.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/appearance.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as vp from "./lib/viewport.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { pixelAt } from "./lib/datatabs.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("appearance: skipped (needs a server for solids)");
  await finish(browser, result);
}

step("1 setup through MCP: a block and an assembly of two of them");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Appearance" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs.find((t) => t.type === "part_studio")?.id ?? (await mcp.call("create_tab", on({ type: "part_studio", name: "Component 1" }))).tab.id;
const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", name: "Block sketch", entities: [{ type: "rectangle", id: "r", corner: [-20, -10], width: 40, height: 20, fixed: true }] }));
await mcp.call("add_extrude", on({ tab, profiles: sk.regions.map((r) => r.ref), depth: 10, name: "Block" }));
const asmTab = (await mcp.call("create_tab", on({ type: "assembly", name: "Pair" }))).tab.id;
const instA = (await mcp.call("insert_instance", on({ tab: asmTab, part_studio: tab, position: [0, 0, 0] }))).instance.id;
const instB = (await mcp.call("insert_instance", on({ tab: asmTab, part_studio: tab, position: [30, 60, 0], fixed: true }))).instance.id;
result.instances = [instA, instB];

await shell.openDocument(page, url, doc);
await ps.bodies(page, { atLeast: 1 });
await ps.waitIdle(page);

const canvasBox = async () => page.locator(".studio-view canvas").first().boundingBox();
const probe = (name, ...a) => page.evaluate(async ([n, xs]) => (await import("/src/viewport/dev/probe.ts"))[n](...xs), [name, a]);
const screenOf = async (p) => {
  const box = await canvasBox();
  const [s] = await probe("project", [p]);
  return { x: box.x + s.x, y: box.y + s.y };
};
const lum = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
const settle = () => page.waitForTimeout(600);
const panel = page.locator("[data-appearance-panel]");

step("2 assembly, front view: the first instance in front, the second behind and to the right");
await shell.openElementTab(page, "Pair");
await page.locator(`[data-instance="${instB}"]`).waitFor({ timeout: 20000 });
await page.waitForTimeout(1200);
await vp.setView(page, "front");
await settle();
const first = await screenOf([-12, -10, 5]);

step("3 right-click → Appearance → Opacity and more…; 30 %");
await page.mouse.click(first.x, first.y, { button: "right" });
await page.getByRole("menuitem", { name: "Appearance" }).hover();
await page.getByRole("menuitem", { name: "Opacity and more…" }).click();
await panel.waitFor({ timeout: 10000 });
assert((await panel.getAttribute("data-target")) === instA, "the panel acts on the right-clicked instance", await panel.getAttribute("data-target"));
/** Nothing selected or hovered, so what is sampled is the part's own colour, not a highlight. */
const unhighlight = async () => {
  const box = await canvasBox();
  await page.mouse.click(box.x + 12, box.y + box.height - 12);
  await page.mouse.move(box.x + 12, box.y + box.height - 12);
  await settle();
};
await unhighlight();
// The dock opened and the view narrowed: where things are now. On A where only the background is behind it, and on B clear of A.
const onA = await screenOf([-12, -10, 5]);
const onB = await screenOf([45, 50, 5]);
const aBefore = await pixelAt(page, onA);
const bBefore = await pixelAt(page, onB);
result.before = { aBefore, bBefore };
await shot(page, "app-01-before");
const field = panel.getByRole("textbox", { name: "Opacity (%)" }).or(panel.getByRole("spinbutton", { name: "Opacity (%)" }));
await field.fill("30");
await field.press("Enter");
await waitUntil(async () => ((await panel.getAttribute("data-opacity")) === "0.3" ? true : null), { timeout: 10000, message: "the panel at 30 %" });
const stateText = await panel.locator("[data-appearance-state]").innerText();
result.panelState = stateText;
assert(/30 %/.test(stateText), "the panel says the instance is 30 % opaque", stateText);
await settle();
const aAfter = await pixelAt(page, onA);
const bStill = await pixelAt(page, onB);
result.after30 = { aAfter, bStill };
assert(lum(aBefore) - lum(aAfter) > 40, "what is behind the first instance shows through it", { aBefore, aAfter });
assert(Math.abs(lum(bBefore) - lum(bStill)) < 8, "the second instance is unchanged", { bBefore, bStill });
await shot(page, "app-02-thirty-percent");

step("4 Apply to every instance of this part");
await panel.getByRole("radio", { name: "Every instance of this part" }).click().catch(async () => panel.getByText("Every instance of this part").click());
await panel.getByRole("button", { name: "Apply", exact: true }).click();
await settle();
const both = await mcp.call("set_instance_appearance", on({ tab: asmTab, instance: instA, opacity: 0.3, apply_to: "part", dry_run: true }));
result.bothDry = both.status;
assert(both.status === "unchanged", "both instances are stored at 30 %", both);
const bAfter = await pixelAt(page, onB);
result.bAfter = bAfter;
assert(lum(bBefore) - lum(bAfter) > 40, "the second instance shows the background through it too", { bBefore, bAfter });
await shot(page, "app-03-both");

step("5 each change is one undo step: Undo takes back Apply (the second instance), then the 30 %");
const undo = page.getByRole("button", { name: /^Undo/ }).first();
await undo.click();
await settle();
const bOpaque = await mcp.call("set_instance_appearance", on({ tab: asmTab, instance: instB, reset: true, dry_run: true }));
const aStill = await mcp.call("set_instance_appearance", on({ tab: asmTab, instance: instA, opacity: 0.3, dry_run: true }));
result.afterUndo = [bOpaque.status, aStill.status];
assert(bOpaque.status === "unchanged" && aStill.status === "unchanged", "one Undo: the second instance is opaque again, the first still 30 %", result.afterUndo);
await undo.click();
await settle();
const aOpaque = await mcp.call("set_instance_appearance", on({ tab: asmTab, instance: instA, reset: true, dry_run: true }));
assert(aOpaque.status === "unchanged", "a second Undo: the first is opaque again", aOpaque.status);
const aUndone = await pixelAt(page, onA);
assert(Math.abs(lum(aBefore) - lum(aUndone)) < 8, "and drawn opaque", { aBefore, aUndone });

step("6 Component: right-click the part → Appearance → 50 %, then Reset");
await shell.openElementTab(page, "Component 1");
await ps.waitIdle(page);
await vp.setView(page, "front");
await settle();
const onPart = await screenOf([0, -10, 5]);
const pBefore = await pixelAt(page, onPart);
await page.mouse.click(onPart.x, onPart.y, { button: "right" });
await page.getByRole("menuitem", { name: "Appearance" }).hover();
await page.getByRole("menuitemradio", { name: "50 %" }).click();
await unhighlight();
const pHalf = await pixelAt(page, onPart);
result.part = { pBefore, pHalf };
assert(lum(pBefore) - lum(pHalf) > 25, "the part is drawn at 50 %", result.part);
await shot(page, "app-04-part-half");
await page.mouse.click(onPart.x, onPart.y, { button: "right" });
await page.getByRole("menuitem", { name: "Appearance" }).hover();
await page.getByRole("menuitem", { name: "Reset" }).click();
await unhighlight();
const pReset = await pixelAt(page, onPart);
assert(Math.abs(lum(pBefore) - lum(pReset)) < 8, "Reset makes it opaque again", { pBefore, pReset });

await mcp.close();
await finish(browser, result);
