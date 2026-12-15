// @e2e-modes: server
// 2D-14 Vase redrawn with the tangency tools (fix/book-tangent), against the survey's typed-coordinate run
// (e2e/book/2d-14.mjs on the book worktree: 56 actions, KLM 99.1 s, five computed tangent points typed).
// Same reading of the drawing (survey/2d-b/geo/g14.py): neck half-width 15, R12 centre (27, 124.3), R16 centre
// (52, 81.4), R9 centre (36.65, 21.7), V from (0, 34.1) at 30°, R124.8 through the V/R16 junction and tangent to R9,
// flare tip (45, 0) rounded R5. What the person types are the drawing's numbers; the tangent points come from the
// tools: the chain's R5 lip is a tangent arc (A), the shoulder a Tangent line between the R12 and R16 circles, the
// flare a Tangent line from the tip to the R9 circle, the V/R16 junction an intersection, and R124.8 (through that
// junction, tangent to R9) a 3-point arc ended on R9 plus a Tangent constraint.
// Expected: outline area 12679.361 mm² (mirrored, all regions).
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { args, finish, shot } from "./lib/common.mjs";
import * as B from "./lib/bookDraw.mjs";
const { sk } = B;
const { url, out } = args();
const { browser, page, h, docId } = await B.setup("2d-14-tangent", "2D-14 Vase (tangent tools)", out, url);
await B.wheel(page, 250);
await B.pan(page, -150, 300);
const m = await B.calibrate(page);
const at = (p, what) => h.at(...m(p[0], p[1]), what);
const st = async (label) => console.log(label, (await sk.sketchStatus(page)).split("\n").slice(0, 2).join(" | "));
await B.hideDims(h, page);
// The glyphs too: the Tangent symbols sit right on the blends' ends, where Trim and Fillet click.
await B.hideGlyphs(h, page);
const polar = (c, r, deg) => [c[0] + r * Math.cos((deg * Math.PI) / 180), c[1] + r * Math.sin((deg * Math.PI) / 180)];
const F = [27, 124.3], C = [52, 81.4], C9 = [36.65, 21.7];

// Top, lip and neck as one chain: A turns the chain into a tangent arc (R5, 180°), then it goes on as lines.
await h.tool("l", "line");
await B.typePt(h, 0, 160); await B.typePt(h, 30, 160);
await h.hover(...m(36, 155));
await h.tool("a", "A: tangent arc");
await h.type("5"); await h.key("Tab"); await h.type("180"); await h.key("Enter"); await h.wait(300);
await B.typePt(h, 15, 150); await B.typePt(h, 15, 124.3); await h.key("Escape");
await st("chain");
// The three bosses, from the drawing's centres and sizes.
await h.tool("c", "circle");
for (const [c, d] of [[F, 24], [C, 32], [C9, 18]]) { await B.typePt(h, ...c); await h.type(String(d)); await h.key("Enter"); await h.wait(150); }
await h.key("Escape");
// Base, and the V (overshooting the R16 boss; Trim cuts it at the junction).
await h.tool("l", "line");
await B.typePt(h, 0, 0); await B.typePt(h, 45, 0); await h.key("Escape");
await B.typePt(h, 0, 34.1); await h.type("@80<30"); await h.key("Enter"); await h.wait(150); await h.key("Escape");
// Shoulder: the line tangent to R12 and R16, clicked near where it touches each. Flare: from the tip to R9.
await h.tool("Alt+n", "tangent line");
await at(polar(F, 12, -110), "R12 near the shoulder"); await at(polar(C, 16, 75), "R16 near the shoulder");
await at([45, 0], "flare tip"); await at(polar(C9, 9, 225), "R9 below");
await h.key("Escape");
await st("tangent lines");
await shot(page, "t14-a-tangents");
// R124.8 from where the V leaves R16 (an intersection snap) to a click on R9, bulging away from the axis;
// then Tangent between it and R9 slides its end to the tangent point (no computed P9).
await h.tool("Alt+a", "3-point arc");
await at(polar(C, 16, -39.27), "start where the V leaves R16"); await at(polar(C9, 9, 135), "end on R9"); await h.hover(...m(53, 45));
await h.type("124.8"); await h.key("Enter"); await h.wait(250); await h.key("Escape");
await h.tool("s", "select");
await at(polar([-48.169, 125.180], 124.8, -38), "the R124.8 arc");
await page.keyboard.down("Shift");
await at(polar(C9, 9, 170), "Shift+click R9");
await page.keyboard.up("Shift");
await h.tap(page.locator(".sk-constraint-bar").getByRole("button", { name: /^Tangent/ }).first(), "Tangent");
await h.wait(300);
await h.key("Escape");
// Trim: the V's overshoot, then each boss's unused pieces (R16's is cut in two where the V enters it).
await h.tool("t", "trim");
const trims = [[polar([0, 34.1], 77.5, 30), "V overshoot"], [polar(F, 12, 45), "R12 outer piece"], [polar(C9, 9, 0), "R9 inner piece"], [polar(C, 16, 180), "R16 inner piece"], [polar(C, 16, -60), "R16 piece under the V"]];
for (const [p, what] of trims) {
  if (process.env.DEBUG) { await h.hover(...m(...p)); await shot(page, `t14-trim-${what.replace(/ /g, "-")}`); }
  await at(p, what);
}
await h.key("Escape");
await st("trimmed");
// Fillets: R5 at the flare tip, R12 under the lip.
await h.tool("Shift+F", "fillet");
for (const [p, r] of [[[45, 0], 5], [[15, 150], 12]]) { await at(p, "corner"); await h.wait(250); await h.type(String(r)); await h.key("Enter"); await h.wait(300); }
await h.key("Escape");
await st("half");
await shot(page, "t14-b-half");
// Mirror as the survey did: crossing-select the half, Shift+click the Y axis last, More › Mirror.
await h.tool("s", "select");
await h.drag(m(80, -8), m(1.5, 166), "crossing-select the half");
await page.keyboard.down("Shift");
await h.at(...m(0, 60), "Shift+click the Y axis");
await page.keyboard.up("Shift");
await h.click(sk.toolbar(page).getByRole("button", { name: "More", exact: true }).first(), "More");
await h.tap(page.getByRole("menu").getByText("Mirror", { exact: true }).first(), "Mirror");
const pop = sk.mirrorPopover(page);
await pop.waitFor({ timeout: 5000 });
await h.tap(pop.getByRole("button", { name: "Mirror", exact: true }), "apply Mirror");
await h.wait(500);
await st("mirrored");
await shot(page, "t14-c-done");
const status = await sk.sketchStatus(page);
await sk.finish(page);
const r = h.report({ status });
console.log("KLM", r.klmSeconds, "actions", r.actions, JSON.stringify(r.counts));
await page.waitForTimeout(1500);
const stored = await B.storedSketch(page, docId);
writeFileSync(join(out, "2d-14-tangent.sketch.json"), JSON.stringify(stored, null, 1));
const areas = await B.regionsOf(stored);
const total = areas.reduce((a, b) => a + b, 0);
console.log("regions", areas.map((a) => +a.toFixed(3)), "total", +total.toFixed(3), "expected 12679.361");
await finish(browser, { klm: r.klmSeconds, actions: r.actions, docId, total, ok: Math.abs(total - 12679.361) < 0.5 });
