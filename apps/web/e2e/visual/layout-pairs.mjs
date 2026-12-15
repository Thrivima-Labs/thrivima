// Before/after pairs for the layout pass (docs/design/IA.md): the tool strip, the feature list and the bottom
// strip, shot from two running builds that open the very same documents (the shared layout fixture, kept in
// <out>/state.json), in the same 1600 x 1000 window, the same theme, the same view (Isometric from the Views menu)
// and the same crop. Each pair is the two crops, labelled, composed by the browser into one picture.
// Usage: node e2e/visual/layout-pairs.mjs <before-url> <after-url> <out> [before-label] [after-label]
// @e2e-modes: server
// @e2e-timeout: 900
import { join } from "node:path";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { args, finish, launch, newPage, step } from "../lib/common.mjs";
import * as shell from "../lib/shell.mjs";
import * as ps from "../lib/partstudio.mjs";
import * as vp from "../lib/viewport.mjs";
import { ensureLayoutState } from "../lib/layoutDoc.mjs";

const [beforeArg, afterArg, outArg, beforeLabel = "Before", afterLabel = "After"] = process.argv.slice(2);
const slash = (u) => (u.endsWith("/") ? u : `${u}/`);
const before = slash(beforeArg);
const { url: after, out } = args([afterArg, outArg]);
const raw = join(out, "pairs-raw");
mkdirSync(raw, { recursive: true });
const W = 1600, H = 1000;
const { browser, page: afterPage } = await launch({ viewport: { width: W, height: H }, label: "after" });
const beforePage = await newPage(browser, { viewport: { width: W, height: H }, label: "before", url: before });

/** The same crops on both sides, so a difference in the picture is a difference in the build. */
const CROPS = {
  toolbar: { x: 0, y: 44, width: W, height: 60 },
  bottom: { x: 0, y: 930, width: W, height: 70 },
  tree: { x: 0, y: 44, width: 340, height: 924 },
};

/** Opens a document as layout-shots.mjs does, then puts the camera on the standard isometric view. */
async function open(p, url, doc) {
  await p.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), ["graphicad.pref.theme", "dark"]);
  await shell.openDocument(p, url, doc);
  await p.reload();
  await shell.waitLive(p);
  await ps.bodies(p, { atLeast: 1 }).catch(() => undefined);
  await ps.waitIdle(p).catch(() => undefined);
  await p.getByRole("button", { name: "Close the colour key" }).click({ timeout: 1200 }).catch(() => undefined);
  await vp.setView(p, "Iso").catch((e) => process.stderr.write(`  iso view: ${e.message}\n`));
  // Nothing selected on either side: a click on empty stage below the model, then Esc. (A click in the
  // list would land on a different row in each build, because the rows are not in the same places.)
  await p.mouse.click(700, 930);
  await p.keyboard.press("Escape");
  await p.waitForTimeout(1200);
}

const facts = {};
async function side(p, url, tag) {
  const state = await ensureLayoutState(p, url, out);
  for (const [key, doc] of [["six", state.docs.six.doc], ["failed", state.docs.failed.doc]]) {
    await open(p, url, doc);
    await p.screenshot({ path: join(raw, `${tag}-${key}-full.png`) });
    facts[`${tag}-${key}`] = await p.evaluate(() => {
      const box = (s) => { const e = document.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.width), Math.round(b.height)]; };
      return { canvas: box(".studio-view canvas"), etabs: box(".sh-etabs"), dock: box(".ui-dock-host .ui-dock-frame") };
    });
    for (const [name, clip] of Object.entries(CROPS)) {
      if (key === "failed" && name !== "tree") continue;
      await p.screenshot({ path: join(raw, `${tag}-${key}-${name}.png`), clip });
    }
  }
}

step(`before: ${before}`);
await side(beforePage, before, "before");
step(`after: ${after}`);
await side(afterPage, after, "after");

step("compose the pairs");
const png = (f) => `data:image/png;base64,${readFileSync(join(raw, f)).toString("base64")}`;
const compose = async (file, a, b, layout, title) => {
  const cell = (src, label) => `<figure><figcaption>${label}</figcaption><img src="${src}"></figure>`;
  const html = `<!doctype html><html><head><style>
    body{margin:0;background:#0d0f10;color:#e8eaeb;font:13px/1.4 ui-sans-serif,system-ui,sans-serif}
    main{display:flex;flex-direction:${layout === "row" ? "row" : "column"};gap:16px;padding:16px}
    h1{font-size:14px;font-weight:600;margin:16px 16px 0}
    figure{margin:0} figcaption{margin:0 0 6px;color:#aab0b4} img{display:block;border:1px solid #2a2f33}
  </style></head><body><h1>${title}</h1><main>${cell(png(a), beforeLabel)}${cell(png(b), afterLabel)}</main></body></html>`;
  const p = await browser.newPage({ viewport: { width: 400, height: 200 } });
  await p.setContent(html);
  await p.waitForLoadState("load");
  const size = await p.evaluate(() => ({ width: Math.ceil(document.documentElement.scrollWidth), height: Math.ceil(document.documentElement.scrollHeight) }));
  await p.setViewportSize(size);
  await p.screenshot({ path: join(out, file), fullPage: true });
  await p.close();
  process.stderr.write(`  ${file}\n`);
};
await compose("pair-toolbar.png", "before-six-toolbar.png", "after-six-toolbar.png", "column", "The tool strip, Shelf bracket, 1600 × 1000");
await compose("pair-tree.png", "before-six-tree.png", "after-six-tree.png", "row", "The feature list, Shelf bracket, 1600 × 1000");
await compose("pair-tree-failed.png", "before-failed-tree.png", "after-failed-tree.png", "row", "The feature list, Shelf bracket with two broken features, 1600 × 1000");
await compose("pair-bottom.png", "before-six-bottom.png", "after-six-bottom.png", "column", "The bottom strip, six elements, 1600 × 1000");
writeFileSync(join(out, "pairs-facts.json"), JSON.stringify(facts, null, 1));
process.stderr.write(`${JSON.stringify(facts)}\n`);
await finish(browser);
