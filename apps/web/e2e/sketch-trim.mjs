// @e2e-modes: local server
// E2E: Trim stays on the sketch toolbar with the Assistant dock open, and trims a line's
// overhangs past a circle: hover shows the piece in red, a click removes it, the ends land on the circle.
// Usage: node e2e/sketch-trim.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import * as sk from "./lib/sketch.mjs";
import { canvasCenter } from "./lib/viewport.mjs";
const { url } = args();
const { browser, page } = await launch();
const stored = (id) => page.evaluate((id) => {
  const doc = JSON.parse(localStorage.getItem(`graphicad.local.${id}`) ?? "{}").doc;
  for (const t of Object.values(doc?.tabs ?? {})) for (const f of Object.values(t.kind?.features ?? {})) if (f.kind === "sketch") return f.params.geometry?.v;
}, id);
await shell.start(page, url);
const docId = await shell.newDocument(page);
// New documents open with the Assistant dock showing, which is what squeezed the toolbar.
await ps.sketchOnPlane(page, "Top");
await sk.waitSketch(page);
step("the Trim button is on the sketch toolbar, not in More");
const trimBtn = sk.toolbar(page).getByRole("button", { name: "Trim", exact: true });
const visible = await trimBtn.isVisible().catch(() => false);
await shot(page, "t1-toolbar");
assert(visible, "Trim is visible on the sketch toolbar with the Assistant open", visible);
step("a circle and a line through it, past both sides");
const C = await canvasCenter(page);
await sk.circle(page, [-100, 60], [-30, 60]);
await page.keyboard.press("Escape");
await sk.tool(page, "line");
await sk.click(page, [-230, 20], [40, 100]);
await page.keyboard.press("Escape"); await page.keyboard.press("Escape");
const before = await stored(docId).catch(() => null);
step("Trim: hover the outer piece (red preview), click it; then the other one");
await trimBtn.click();
await page.mouse.move(C.x - 210, C.y + 26, { steps: 4 });
await page.waitForTimeout(250);
await shot(page, "t2-hover-outer");
await page.mouse.click(C.x - 210, C.y + 26);
await page.waitForTimeout(300);
await page.mouse.move(C.x + 25, C.y + 96, { steps: 4 });
await page.waitForTimeout(250);
await page.mouse.click(C.x + 25, C.y + 96);
await page.waitForTimeout(300);
await shot(page, "t3-trimmed");
const status = await sk.sketchStatus(page);
await sk.finish(page);
await page.waitForTimeout(500);
const s = await stored(docId);
const P = Object.fromEntries(s.points.map((p) => [p.id, p]));
const line = s.entities.find((e) => e.type === "line" && !e.id.startsWith("ref"));
const circ = s.entities.find((e) => e.type === "circle");
const r = (id) => Math.hypot(P[id].x - P[circ.center].x, P[id].y - P[circ.center].y);

assert(Math.abs(r(line.p1) - circ.r) < 1e-6 && Math.abs(r(line.p2) - circ.r) < 1e-6, "both ends of the line now sit on the circle (the outer pieces are gone)", { ends: [r(line.p1), r(line.p2)], R: circ.r });
await finish(browser, {});
