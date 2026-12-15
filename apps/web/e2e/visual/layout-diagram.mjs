// Renders docs/design/ia-diagram.svg to a PNG at twice its size, for the screenshot set (docs/design/IA.md).
// Usage: node e2e/visual/layout-diagram.mjs <out>
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const out = resolve(process.argv[2] ?? "e2e-out");
const svg = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../../docs/design/ia-diagram.svg"), "utf8");
const w = Number(/width="(\d+)"/.exec(svg)[1]);
const h = Number(/height="(\d+)"/.exec(svg)[1]);
const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
await page.setContent(`<!doctype html><html><body style="margin:0">${svg}</body></html>`);
await page.screenshot({ path: join(out, "ia-diagram.png"), clip: { x: 0, y: 0, width: w, height: h } });
await browser.close();
console.log(join(out, "ia-diagram.png"));
