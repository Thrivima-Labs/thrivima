// The design-system screenshot set (docs/design/DESIGN-SYSTEM.md): the shell, the orientation block, the Analysis
// panel, the Generative dialog and the token sheet, from the built app served by gc-server with a real document.
// Run it once with --phase before on the build to compare against and once with --phase ship on the new one: both
// open the same document (kept in <out>/state.json) with the same camera, so the pairs line up.
// @e2e-modes: server
// @e2e-timeout: 1500
// Usage: node e2e/visual/design-shots.mjs <url> <out> [--phase before|ship] [--only hero,block,analysis,light,narrow,gen,sheet,axe]
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, finish, launch, newPage, step, waitUntil } from "../lib/common.mjs";
import { axeScan, violationCount, writeAxeReport } from "../lib/axe.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as co from "../lib/collab.mjs";
import { buildBracket } from "../lib/genBracket.mjs";
import { connectMcp, tokenFor } from "../lib/mcp.mjs";

const argv = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i < 0 ? fallback : argv[i + 1];
};
const phase = flag("phase", "ship");
const only = flag("only", "") ? new Set(flag("only", "").split(",")) : null;
const want = (k) => !only || only.has(k);
const { url, out } = args(argv.filter((a, i) => !a.startsWith("--") && !(argv[i - 1] ?? "").startsWith("--")));
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "1500000";
const THEME = "graphicad.pref.theme";
const statePath = join(out, "state.json");
const manifest = [];
const facts = { phase, axe: {} };

const { browser, page } = await launch({ viewport: { width: 1600, height: 1000 } });

async function capture(p, name, note, opts = {}) {
  const file = `${phase}-${name}.png`;
  await p.screenshot({ path: join(out, file), ...opts });
  manifest.push({ file, note });
  process.stderr.write(`  shot ${file}\n`);
}
const setTheme = (p, theme) => p.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [THEME, theme]);

step("1 the document");
let state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, "utf8")) : null;
if (!state) {
  const who = await shell.register(page, url, { name: "Ada Lin", prefix: "design" });
  const { token } = await tokenFor(url, who);
  const mcp = await connectMcp(url, token);
  const doc = (await mcp.call("create_document", { name: "Shelf bracket" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  const tab = (await mcp.call("list_tabs", on())).tabs[0].id;
  await mcp.call("rename_tab", on({ tab, name: "Bracket" }));
  const b = await buildBracket(mcp.call, doc, tab);
  await mcp.call("fea_material", on({ material: "petg" }));
  await mcp.call("add_fea_fixture", on({ faces: b.screw, name: "Screwed to the wall" }));
  await mcp.call("add_fea_load", on({ type: "force", faces: b.load, force_n: 50, direction: "-z", name: "50 N on the hook" }));
  await mcp.close();
  state = { ...who, doc };
  writeFileSync(statePath, JSON.stringify(state, null, 2));
} else {
  await page.goto(`${url}#/`);
  await page.evaluate(() => localStorage.setItem("graphicad.onboarded", "1")).catch(() => undefined);
  await shell.signIn(page, state.email, state.password);
}

/** Opens the document in `theme` and waits for the model to be drawn and still. */
async function open(p, theme) {
  await setTheme(p, theme);
  await shell.openDocument(p, url, state.doc);
  await p.reload();
  await shell.waitLive(p);
  await ps.bodies(p, { atLeast: 1 });
  await ps.waitIdle(p);
  await p.getByRole("button", { name: "Close the colour key" }).click({ timeout: 1500 }).catch(() => undefined);
  // A press on an empty part of the feature list: the page is then in pointer mode, as it is for someone using a mouse,
  // and the open tab's keyboard focus ring is not in the picture.
  await p.mouse.click(130, 640);
  await p.waitForTimeout(1200);
}
const panel = () => page.getByRole("region", { name: "Analysis", exact: true });
async function runAnalysis() {
  await co.openPanel(page, "Analysis");
  await panel().getByRole("combobox").first().click();
  await page.getByRole("option", { name: "Stress (FEA)", exact: true }).click();
  await panel().getByRole("button", { name: /Run analysis/ }).waitFor({ timeout: 20000 });
  await panel().getByRole("button", { name: /Run analysis/ }).click();
  await panel().locator(".ps-fea-numbers").waitFor({ timeout: 120000 });
  await page.waitForTimeout(800);
}
const closePanel = async () => {
  const b = page.getByRole("button", { name: "Analysis", exact: true }).first();
  if ((await b.getAttribute("aria-expanded")) === "true") await b.click();
  await page.waitForTimeout(400);
};

await open(page, "dark");

if (want("hero")) {
  step("2 shell, dark");
  await capture(page, "shell-dark-1600x1000", "Part Studio shell, dark theme, the bracket at the home view");
}

if (want("block")) {
  step("3 orientation block close-ups (2x)");
  const hi = await newPage(browser, { viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2, label: "2x" });
  await hi.goto(`${url}#/`);
  await hi.evaluate(() => localStorage.setItem("graphicad.onboarded", "1")).catch(() => undefined);
  await shell.signIn(hi, state.email, state.password);
  await open(hi, "dark");
  const slot = hi.locator("[data-orientation-block], .vp-controls").first();
  const box = await slot.boundingBox();
  const pad = 20;
  const clip = { x: Math.max(0, box.x - pad), y: Math.max(0, box.y - pad), width: Math.min(box.width + 2 * pad, 1600 - box.x + pad), height: box.height + 2 * pad };
  await hi.mouse.move(200, 600);
  await hi.waitForTimeout(400);
  await capture(hi, "orientation-block-idle", "The orientation control at rest, 2x", { clip });
  // The cube is drawn in the canvas: aim at the middle of its square, a little up, where the top face sits at the home view.
  const cube = await hi.locator("[data-orientation-cube], .vp-cube-slot").first().boundingBox();
  const cx = cube.x + cube.width / 2, cy = cube.y + cube.height / 2;
  await hi.mouse.move(cx, cy - cube.height * 0.2);
  await hi.waitForTimeout(700);
  await capture(hi, "orientation-block-hover", "Pointer over the top face: what a click would do", { clip });
  await hi.mouse.move(cx + cube.width * 0.18, cy + cube.height * 0.12);
  await hi.mouse.down();
  await hi.mouse.move(cx + cube.width * 0.18 - 46, cy + cube.height * 0.12 + 22, { steps: 8 });
  await hi.waitForTimeout(300);
  await capture(hi, "orientation-block-orbiting", "Mid-drag: the block orbits the view", { clip });
  facts.orbiting = await hi.evaluate(() => document.querySelector("[data-orientation-block]")?.getAttribute("data-looking") ?? null);
  await hi.mouse.up();
  await hi.context().close();
}

if (want("analysis") || want("narrow") || (want("hero") && phase === "ship")) {
  step("4 Analysis: Stress (FEA)");
  await runAnalysis();
  if (want("analysis")) await capture(page, "analysis-1600x1000", "Analysis panel after a Stress (FEA) run on the bracket");
  if (want("axe") && phase === "ship") facts.axe.analysis = await axeScan(page, "analysis");
  if (want("narrow")) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForTimeout(900);
    await capture(page, "narrow-1280x800", "A 1280 x 800 laptop, comfortable density, with the feature list and the Analysis panel open");
    if (phase === "ship") {
      // Compact is a person's choice (Preferences, Layout, Density): set it the way that control does.
      await page.evaluate(() => {
        localStorage.setItem("graphicad.pref.density", JSON.stringify("compact"));
        document.documentElement.dataset.density = "compact";
      });
      await page.waitForTimeout(900);
      await capture(page, "narrow-compact-1280x800", "The same laptop at compact density: every bar and row gives back 4 to 8 px");
      await page.evaluate(() => {
        localStorage.removeItem("graphicad.pref.density");
        delete document.documentElement.dataset.density;
      });
    }
    await page.setViewportSize({ width: 1600, height: 1000 });
    await page.waitForTimeout(600);
  }
  await closePanel();
  if (want("hero") && phase === "ship") {
    await page.mouse.move(300, 560);
    await page.waitForTimeout(600);
    await capture(page, "hero-1600x1000", "Part Studio: mode rail, orientation block, verdict band, the bracket after its strength check");
    facts.band = await page.evaluate(() => document.querySelector(".sh-verdict")?.innerText ?? null);
    facts.looking = await page.evaluate(() => document.querySelector("[data-orientation-block]")?.getAttribute("data-looking") ?? null);
    if (want("axe")) facts.axe.shell = await axeScan(page, "shell");
  }
}

if (want("light")) {
  step("5 shell, light");
  await open(page, "light");
  await capture(page, "shell-light-1600x1000", "Part Studio shell, light theme");
  if (want("axe") && phase === "ship") facts.axe.shellLight = await axeScan(page, "shell-light");
  if (want("block") && phase === "ship") {
    const slot = await page.locator("[data-orientation-block]").first().boundingBox();
    if (slot) await capture(page, "orientation-block-light", "The orientation block on the light theme", { clip: { x: slot.x - 16, y: slot.y - 16, width: slot.width + 32, height: slot.height + 32 } });
  }
  await setTheme(page, "dark");
}

if (want("gen")) {
  step("6 Generative design");
  await open(page, "dark");
  await shell.palette(page, "Generative design");
  const dialog = page.getByTestId("gen-dialog");
  await dialog.waitFor({ timeout: 30000 });
  await waitUntil(async () => (await page.locator(".gen-face-row").count()) >= 3, { timeout: 30000, message: "the part's faces to list" });
  if (phase === "ship") {
    // The Shape study's set-up first: the study kind can only be chosen before a run.
    await page.getByRole("radio", { name: "Shape (deform)" }).click();
    await page.waitForTimeout(800);
    await capture(page, "shape-1600x1000", "The same dialog set up for a Shape (deform) study, before a run");
    if (want("axe")) facts.axe.shape = await axeScan(page, "shape");
    await page.getByRole("radio", { name: "Topology and ribs" }).click();
    await page.waitForTimeout(400);
  }
  await page.getByLabel("Voxel size (blank: about 14,000 voxels)").fill("3");
  await page.getByTestId("gen-run").click();
  await page.getByTestId("gen-grid").waitFor({ timeout: 600000 });
  const n = await page.locator(".gen-card").count();
  await waitUntil(async () => (await page.locator(".gen-thumb img").count()) === n, { timeout: 120000, message: "every thumbnail to draw" });
  await page.locator(".gen-grid").scrollIntoViewIfNeeded();
  await page.mouse.move(60, 500);
  await page.waitForTimeout(600);
  await capture(page, "generative-1600x1000", "Generative design dialog with a finished study's candidates");
  if (want("axe") && phase === "ship") facts.axe.generative = await axeScan(page, "generative");
  await page.keyboard.press("Escape");
}

if (want("sheet") && phase === "ship") {
  step("7 the token sheet");
  for (const theme of ["dark", "light"]) {
    await setTheme(page, theme);
    await page.setViewportSize({ width: 1600, height: 1200 });
    await page.goto(`${url}design-system.html`);
    await page.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 15000 });
    await page.waitForTimeout(500);
    await capture(page, theme === "dark" ? "system-sheet-1600x1200" : "system-sheet-light-1600x1200", `The tokens as a sheet (${theme}), drawn from the built CSS custom properties`);
  }
  await setTheme(page, "dark");
}

const scans = Object.values(facts.axe).filter(Boolean);
if (scans.length) {
  writeAxeReport(join(out, `axe-${phase}`), scans, { title: "Design system: axe-core WCAG 2.2 A/AA" });
  facts.axeViolations = violationCount(scans);
  facts.axe = Object.fromEntries(Object.entries(facts.axe).map(([k, s]) => [k, s ? s.violations.reduce((m, v) => m + v.nodes.length, 0) : null]));
}
const previous = existsSync(join(out, `manifest-${phase}.json`)) && only ? JSON.parse(readFileSync(join(out, `manifest-${phase}.json`), "utf8")) : [];
const merged = [...previous.filter((p) => !manifest.some((m) => m.file === p.file)), ...manifest];
writeFileSync(join(out, `manifest-${phase}.json`), JSON.stringify(merged, null, 2));
writeFileSync(join(out, `facts-${phase}${only ? `-${[...only].join("-")}` : ""}.json`), JSON.stringify(facts, null, 2));
console.log(merged.map((m) => `${m.file}  ${m.note}`).join("\n"));
await finish(browser, facts);
