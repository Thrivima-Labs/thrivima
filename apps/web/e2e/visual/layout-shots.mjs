// The layout pass's screenshot set (docs/design/IA.md): the tool strip, the feature list in both views, the
// bottom element strip, the window at 1280 and 1600, the first-run state, and a document with failing features.
// Uses the shared layout fixture, so the same documents can be shot again after a change.
// Usage: node e2e/visual/layout-shots.mjs <url> <out>
// @e2e-modes: server
// @e2e-timeout: 1500
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { args, finish, launch, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";
import { ensureLayoutState } from "../lib/layoutDoc.mjs";

const { url, out } = args(process.argv.slice(2));
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "1500000";
const manifest = [];
const { browser, page } = await launch({ viewport: { width: 1600, height: 1000 } });

const capture = async (p, name, note, opts = {}) => {
  const file = `${name}.png`;
  await p.screenshot({ path: join(out, file), ...opts });
  manifest.push({ file, note });
  process.stderr.write(`  shot ${file}\n`);
};

step("0 the fixture");
const state = await ensureLayoutState(page, url, out);

/** Opens a document and waits until the model is drawn and the app is idle. */
async function open(p, doc, { theme = "dark" } = {}) {
  await p.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), ["graphicad.pref.theme", theme]);
  await shell.openDocument(p, url, doc);
  await p.reload();
  await shell.waitLive(p);
  await ps.bodies(p, { atLeast: 1 }).catch(() => undefined);
  await ps.waitIdle(p).catch(() => undefined);
  await p.getByRole("button", { name: "Close the colour key" }).click({ timeout: 1200 }).catch(() => undefined);
  await p.mouse.click(140, 700);
  await p.waitForTimeout(1200);
}

const tray = (p) => p.getByRole("region", { name: /Features|Feature list/ });
const setTreeView = async (p, label) => {
  const button = p.getByRole("button", { name: label, exact: true }).first();
  await button.click({ timeout: 4000 });
  await p.waitForTimeout(700);
};

step("1 the six-element document, Progress view");
await open(page, state.docs.six.doc);
await capture(page, "lay-hero-1600x1000", "Part Studio, tool strip, Progress feature list, verdict band");
await capture(page, "lay-strip-closeup", "The tool strip: five intent clusters, seven named tools",
  { clip: { x: 0, y: 44, width: 1600, height: 60 } });
await capture(page, "lay-bottom-closeup", "The bottom element strip: six elements with their state",
  { clip: { x: 0, y: 930, width: 1600, height: 70 } });

step("2 Build order view");
try {
  await setTreeView(page, "Build order");
  await capture(page, "lay-tree-buildorder-1600x1000", "The same document in Build order");
  await setTreeView(page, "Progress");
} catch (e) {
  process.stderr.write(`  build order view: ${e.message}\n`);
}

step("3 the twelve-element document");
await open(page, state.docs.twelve.doc);
await capture(page, "lay-twelve-1600x1000", "Twelve elements: state chips and the strip's compaction");
await capture(page, "lay-bottom-twelve-closeup", "Twelve elements in the bottom strip",
  { clip: { x: 0, y: 930, width: 1600, height: 70 } });

step("4 a document with failing features");
await open(page, state.docs.failed.doc);
await capture(page, "lay-failed-1600x1000", "Failing features: the reason, and what they hold up");

step("5 the first-run state");
await shell.openDocument(page, url, state.docs.empty.doc).catch(() => undefined);
await page.waitForTimeout(1500);
await capture(page, "lay-empty-1600x1000", "A document with nothing in it: what a new person sees");

step("6 a laptop, 1280 x 800");
await page.setViewportSize({ width: 1280, height: 800 });
await open(page, state.docs.six.doc);
await capture(page, "lay-narrow-1280x800", "1280 x 800");

writeFileSync(join(out, "manifest-lay.json"), JSON.stringify(manifest, null, 1));
process.stderr.write(`\n${manifest.length} shots\n`);
for (const m of manifest) process.stderr.write(`  ${m.file} — ${m.note}\n`);
await finish(browser);
