// Visual set for R5-A CAD import, both themes (server mode):
//   01 the import dialog with a file read (parts, instances, unit, size, choices),
//   02 the imported assembly (every instance placed, folders, colours),
//   03 the import feature's panel (file, product, Replace file…, Download original),
//   04 the drop overlay.
// The file defaults to testdata/step/assembly_mm.step; pass --step <path> for
// another (the SO-101 arm: SO101_Assembly.step), and --y-up when its Y axis is up.
//
//   node e2e/visual/imp-import.mjs <url> <out> [--themes dark,light] [--sizes 1440x900,1024x768] [--step file] [--y-up]
import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { capture, finishVisual, forEachSize, forEachTheme, launchVisual, visualArgs } from "./common.mjs";
import { step, waitUntil } from "../lib/common.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as shell from "../lib/shell.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const yUp = argv.includes("--y-up");
const stepPath = flag("step") ?? join(here, "../../../../testdata/step/assembly_mm.step");
const rest = argv.filter((a, i) => !["--step", "--y-up"].includes(a) && argv[i - 1] !== "--step");
const { url, themes, sizes } = visualArgs({}, rest);
const { browser, page } = await launchVisual({ size: sizes[0] });
const file = { name: basename(stepPath), mimeType: "application/octet-stream", buffer: readFileSync(stepPath) };
const settle = (ms = 400) => page.waitForTimeout(ms);
const dialog = () => page.getByRole("dialog", { name: /Import file/ });
const away = async () => {
  await page.mouse.move(5, page.viewportSize().height / 2);
  await settle(300);
};
const exactly = (name) => new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*$`);
const shot = (nn, name, opts) => capture(page, nn, name, { timeout: 300000, ...opts });

async function openDialog() {
  await page.getByRole("button", { name: /^Add (element|tab)$/ }).first().click();
  await page.getByRole("menuitem", { name: /Import file/ }).click();
  await dialog().waitFor();
  await dialog().locator('input[type="file"]').setInputFiles(file);
  await dialog().getByRole("button", { name: /^Import$/ }).waitFor({ timeout: 300000 });
}

step("register and import the file once");
await shell.register(page, url);
await shell.newDocument(page);
await page.keyboard.press("Escape");
await shell.waitLive(page);
await openDialog();
await dialog().getByRole("radio", { name: /Assembly/ }).check();
if (yUp) await dialog().getByRole("checkbox", { name: /Y axis points up/ }).check();
await dialog().getByRole("button", { name: /^Import$/ }).click();
await dialog().waitFor({ state: "detached", timeout: 600000 });
const rows = page.locator(".dt-instances [data-instance]");
await waitUntil(async () => (await rows.count()) > 0, { timeout: 120000, message: "instance rows" });
await waitUntil(async () => (await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-box") || ""))).every((b) => b.length > 0), { timeout: 600000, interval: 500, message: "every instance placed" });
const assemblyTab = await shell.activeElementTab(page);
const studioTab = (await shell.elementTabs(page)).find((t) => t !== assemblyTab && !/Component 1|main\.scad/.test(t));

await forEachTheme(page, themes, async () => {
  await forEachSize(page, sizes, async () => {
    step("01 the import dialog");
    await openDialog();
    await away();
    await shot(1, "import-dialog");
    await dialog().getByRole("button", { name: "Cancel" }).click();
    await dialog().waitFor({ state: "detached" });

    step("02 the imported assembly");
    await shell.openElementTab(page, exactly(assemblyTab));
    // Below 1280 px the Instances dock starts as a rail: no rows to read, so give the view time instead.
    if (page.viewportSize().width >= 1280) {
      await waitUntil(async () => (await rows.count()) > 0 && (await rows.evaluateAll((els) => els.map((e) => e.getAttribute("data-box") || ""))).every((b) => b.length > 0), { timeout: 600000, interval: 500, message: "the assembly placed" });
    } else {
      await settle(8000);
    }
    await page.locator(".dt-instances").first().click({ position: { x: 4, y: 4 }, timeout: 2000 }).catch(() => {});
    await page.keyboard.press("f").catch(() => {});
    await settle(1500);
    await away();
    await shot(2, "imported-assembly");

    step("03 the import feature's panel");
    if (studioTab) {
      await shell.openElementTab(page, exactly(studioTab));
      // Below 1280 px the feature tree starts as a rail: open it.
      const show = page.getByRole("button", { name: /^Show / }).first();
      const railed = await show.isVisible().catch(() => false);
      if (railed) await show.click();
      const row = page.locator(".tree .feat").filter({ hasText: "Import" }).first();
      await row.waitFor({ timeout: 60000 });
      await ps.waitIdle(page, { timeout: 600000 });
      await row.dblclick();
      await page.locator(".im-panel").waitFor({ timeout: 30000 });
      await ps.waitIdle(page, { timeout: 600000 });
      // The overlaid tree would cover the dialog: back to the rail.
      if (railed) await show.click();
      await settle(800);
      await away();
      await shot(3, "import-feature-panel");
      await page.keyboard.press("Escape");
      await settle(300);
    }

    step("04 the drop overlay");
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["x"], "bracket.step"));
      document.querySelector(".sh-doc")?.dispatchEvent(new DragEvent("dragenter", { bubbles: true, dataTransfer: dt }));
    });
    await page.locator(".im-drop").waitFor({ timeout: 5000 });
    await shot(4, "drop-overlay");
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.items.add(new File(["x"], "bracket.step"));
      document.querySelector(".sh-doc")?.dispatchEvent(new DragEvent("dragleave", { bubbles: true, dataTransfer: dt }));
    });
    await page.locator(".im-drop").waitFor({ state: "detached", timeout: 5000 });
  });
});

await finishVisual(browser, { step: basename(stepPath) });
