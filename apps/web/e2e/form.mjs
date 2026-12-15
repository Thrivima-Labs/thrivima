// @e2e-modes: local server
// E2E (R7-E): the form features in the app.
//   1 The toolbar's Form menu holds Rib, Wrap / emboss, Coil and Spring, each with its glyph; Find tool finds them.
//   2 Spring: the dialog shows its fields and the Spring properties readout. Local mode: the dialog opens to show
//     the settings, says it needs a server, and Done stays off.
//   3 Server: the same 2 N/mm compression spring the MCP showcase makes, typed into the dialog: the readout shows
//     the kernel's rate live, Done adds the part. A coil with defaults. Then a cylinder (sketch + extrude) with
//     "Thrivima" embossed on it through Wrap / emboss, picking the face in the viewport. Clicks and time are
//     logged against the MCP run (e2e/form-mcp.mjs).
// Screenshots in both themes at 1440 and 1024 px of the menu and each dialog.
// Usage: node e2e/form.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import * as vp from "./lib/viewport.mjs";

const { url, out } = args();
void out;
const { browser, page } = await launch();
const result = {};
const { mode } = await shell.start(page, url);
const server = mode === "server";
result.mode = mode;
let clicks = 0;
page.on("console", () => {});
const click = async (loc) => {
  clicks++;
  await loc.click();
};

async function themed(name) {
  for (const theme of ["dark", "light"]) {
    await shell.chooseTheme(page, theme);
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: width >= 1440 ? 900 : 768 });
      await page.waitForTimeout(300);
      await shot(page, `${name}-${theme}-${width}`);
    }
  }
  await shell.chooseTheme(page, "dark");
  await page.setViewportSize({ width: 1440, height: 900 });
}

const dialog = () => page.locator(".feature-dialog").first();

step("1 a document, the Form menu");
await shell.newDocument(page);
await page.keyboard.press("Escape");
const form = page.getByRole("button", { name: "Form", exact: true }).first();
await form.waitFor({ timeout: 20000 });
await form.click();
const items = await page.getByRole("menuitem").allInnerTexts();
for (const label of ["Rib", "Wrap / emboss", "Coil", "Spring"]) assert(items.some((t) => t.includes(label)), `the Form menu has ${label}`, items.join(" | "));
const glyphs = await page.getByRole("menuitem").evaluateAll((els) => els.map((e) => !!e.querySelector("svg")));
assert(glyphs.every(Boolean), "every Form item has its glyph");
await shot(page, "form-menu");
await page.keyboard.press("Escape");

step("2 the Spring dialog");
const t0 = Date.now();
clicks = 0;
await ps.startFeature(page, "Spring");
clicks += 3;
const text = await dialog().innerText();
for (const f of ["Wire diameter", "Mean diameter", "Active coils", "Free length", "Ends", "Material", "Spring properties"]) assert(text.includes(f), `the Spring dialog shows ${f}`);
if (!server) {
  assert(/Requires a Thrivima server/.test(text), "local mode says the spring needs a server");
  const done = dialog().getByRole("button", { name: "Done", exact: true });
  const off = (await done.isDisabled().catch(() => false)) || (await done.getAttribute("aria-disabled")) === "true";
  assert(off, "Done stays off in local mode");
  await themed("form-spring-local");
  await ps.dialogCancel(page);
  await ps.startFeature(page, "Wrap / emboss");
  assert(/Requires a Thrivima server/.test(await dialog().innerText()), "Wrap says it needs a server too");
  await themed("form-wrap-local");
  await ps.dialogCancel(page);
  await finish(browser, result);
  process.exit(0);
}
// 2 N/mm from music wire 1.2 on a 10 mm mean diameter: Nₐ = G d⁴ / (8 D³ k).
const na = (81_700 * 1.2 ** 4) / (8 * 1000 * 2);
for (const [k, v] of [["wire_d", "1.2 mm"], ["mean_d", "10 mm"], ["active_coils", String(na)], ["free_length", "35 mm"]]) {
  await ps.setParam(page, k, v);
  clicks++;
}
await waitUntil(async () => /Rate\s*2 N\/mm/.test(await dialog().innerText()), { timeout: 60000, message: "the readout's 2 N/mm" });
const readout = await page.locator(".ps-form-readout").innerText();
assert(/Solid height\s*15\.106 mm/.test(readout), "the readout's solid height is the kernel's", readout);
await page.locator(".ps-form-readout").scrollIntoViewIfNeeded();
await themed("form-spring-dialog");
await ps.dialogDone(page);
clicks++;
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
result.spring_ui = { clicks, seconds: Math.round((Date.now() - t0) / 100) / 10 };

step("3 a coil, with defaults");
await ps.startFeature(page, "Coil");
await waitUntil(async () => /Revolutions\s*5/.test(await page.locator(".ps-form-readout").innerText().catch(() => "")), { timeout: 60000, message: "the coil readout" });
await page.locator(".ps-form-readout").scrollIntoViewIfNeeded();
await themed("form-coil-dialog");
await ps.dialogDone(page);
await ps.bodies(page, { atLeast: 2, timeout: 60000 });

step("4 text embossed on a cylinder, picked in the viewport");
const t1 = Date.now();
clicks = 0;
// A fresh Component, so the cylinder sits alone at the origin.
await shell.addTab(page, "Component");
await shell.waitElementTabs(page, (tabs) => tabs.length === 2, { message: "the new Component tab" });
await page.waitForTimeout(800);
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
await sk.circle(page, [0, 0], [120, 0]);
await sk.finish(page);
clicks += 4;
await ps.startFeature(page, "Extrude");
if (!/region 1/i.test(await dialog().innerText())) await vp.clickAt(page, 0, 0);
await ps.setParam(page, "depth", "60 mm");
await ps.dialogDone(page);
clicks += 5;
await ps.bodies(page, { atLeast: 1, timeout: 60000 });
const before = await ps.bodies(page);
await vp.setView(page, "Front");
await ps.startFeature(page, "Wrap / emboss");
clicks += 3;
await click(dialog().getByRole("radio", { name: "Text", exact: true }).first());
await ps.setParam(page, "text", "Thrivima");
await ps.setParam(page, "size", "8 mm");
await ps.setParam(page, "y", "30 mm");
clicks += 3;
// Activate the Face field, then pick the cylinder's side in the viewport (it fills the middle of the Front view).
// Its label activates the Face field (focus, no list), so a click in the viewport fills it.
await click(dialog().locator(".ui-ref-label").filter({ hasText: /^Face/ }).first());
const at = await ps.findFace(page, /cylind/i, [0, 0], 200, 20);
assert(at, "the cylinder's side is under the pointer", await ps.statusSubject(page));
await vp.clickAt(page, ...(at ?? [0, 0]));
clicks++;
await waitUntil(async () => /cylind|face/i.test((await ps.chips(page)).join(" ")), { timeout: 20000, message: "the face chip" });
await waitUntil(async () => !/Updating the preview/.test(await dialog().innerText()), { timeout: 60000, message: "the preview" });
await themed("form-wrap-dialog");
await ps.dialogDone(page);
clicks++;
await ps.waitIdle(page, { timeout: 60000 });
const after = await ps.bodies(page);
const st = await ps.status(page);
assert(!/error/i.test(st), "the wrap rebuilds clean", st);
assert(after.length === before.length && after.join() !== before.join(), "the text changed the cylinder's volume", `${before} → ${after}`);
result.wrap_ui = { clicks, seconds: Math.round((Date.now() - t1) / 100) / 10 };
await shot(page, "form-ui-result");
await finish(browser, result);
