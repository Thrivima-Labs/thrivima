// E2E: Render PNG (local mode). The sample's OpenSCAD model, then the
// palette's "Render PNG" and "Render PNG (transparent background)": each
// downloads a PNG at twice the view's CSS size named after the document and
// tab; the transparent one has a see-through corner and an opaque model.
// Usage: node e2e/render.mjs [url] [outDir]
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as dt from "./lib/datatabs.mjs";

const { url, out } = args();
const { browser, page } = await launch();

step("open the sample");
await shell.freshLocal(page, url);
await shell.newFromSample(page);
await shell.openElementTab(page, /enclosure\.scad/);
await dt.scadUpToDate(page);
await shot(page, "01-view");
const canvas = await page.locator(".viewport canvas, canvas").first().boundingBox();

/** Runs a palette command and saves the PNG it downloads. */
async function render(query, file) {
  const [dl] = await Promise.all([page.waitForEvent("download", { timeout: 30000 }), shell.palette(page, query)]);
  const path = join(out, file);
  await dl.saveAs(path);
  const bytes = readFileSync(path);
  // Decode in the page: size, the corner's alpha, the middle's alpha.
  const info = await page.evaluate(async (b64) => {
    const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
    const bmp = await createImageBitmap(blob);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext("2d");
    g.drawImage(bmp, 0, 0);
    const corner = [...g.getImageData(2, 2, 1, 1).data];
    let opaque = 0;
    const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
    for (let i = 3; i < d.length; i += 4 * 97) if (d[i] === 255) opaque++;
    return { width: bmp.width, height: bmp.height, corner, opaque };
  }, bytes.toString("base64"));
  return { name: dl.suggestedFilename(), bytes: bytes.length, ...info };
}

step("Render PNG");
const t0 = Date.now();
const plain = await render("Render PNG", "render.png");
const plainMs = Date.now() - t0;
console.log("render", plain, `${plainMs} ms`);
assert(/^.+-\d{4}-\d{2}-\d{2}-\d{4}\.png$/.test(plain.name), "named <document>-<tab>-<date>-<time>.png", plain.name);
assert(/enclosure/i.test(plain.name), "the name has the tab", plain.name);
assert(Math.abs(plain.width - Math.round(canvas.width * 2)) <= 2 && Math.abs(plain.height - Math.round(canvas.height * 2)) <= 2, "twice the view's CSS size", { png: [plain.width, plain.height], view: [canvas.width, canvas.height] });
assert(plain.corner[3] === 255, "an opaque background by default", plain.corner);
await shot(page, "02-after-render");

step("Render PNG (transparent background)");
const clear = await render("Render PNG (transparent", "render-transparent.png");
console.log("transparent", clear);
assert(clear.corner[3] === 0, "the corner is see-through", clear.corner);
assert(clear.opaque > 50, "the model is opaque", clear.opaque);

step("the view is unchanged after rendering");
const after = await page.locator(".viewport canvas, canvas").first().boundingBox();
assert(after.width === canvas.width && after.height === canvas.height, "the canvas keeps its size", { before: canvas, after });

await finish(browser, { renderMs: plainMs });
