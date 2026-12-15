// E2E: the section view (Section dock panel, viewport caps, picking under a section, MCP, persistence).
//   Server mode. A 40 × 20 × 10 block in a Component, and an Assembly with two instances of it 80 mm apart.
//   Component:
//   - Section panel → Show the section: the view changes, the badge shows, filled caps are drawn (stencil).
//   - MCP set_section_plane gives the caps a test colour (magenta): the colour appears on screen.
//   - Dragging the Offset slider moves the plane, and the cap moves on screen with it.
//   - Flip cuts the other half: the top face at x = +15 comes back, the one at x = -15 goes.
//   - A pick where the cut-away half was drawn passes through it (the hit is deeper than the removed face).
//   - Save section view / turn off / apply it back; reload: the section is still on.
//   Assembly:
//   - A section that cuts the second instance away entirely: clicking where it was does not select it.
//   Screenshots of each state.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/section.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";
import { decodePng } from "./lib/datatabs.mjs";
import * as vp from "./lib/viewport.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("section: skipped (needs a server for solids)");
  await finish(browser, result);
}

step("1 setup through MCP: a block, and an assembly of two of them 80 mm apart");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Section view" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs.find((t) => t.type === "part_studio")?.id ?? (await mcp.call("create_tab", on({ type: "part_studio", name: "Component 1" }))).tab.id;
const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", name: "Block sketch", entities: [{ type: "rectangle", id: "r", corner: [-20, -10], width: 40, height: 20, fixed: true }] }));
await mcp.call("add_extrude", on({ tab, profiles: sk.regions.map((r) => r.ref), depth: 10, name: "Block" }));
const asmTab = (await mcp.call("create_tab", on({ type: "assembly", name: "Pair" }))).tab.id;
const instA = (await mcp.call("insert_instance", on({ tab: asmTab, part_studio: tab, position: [0, 0, 0] }))).instance.id;
const instB = (await mcp.call("insert_instance", on({ tab: asmTab, part_studio: tab, position: [80, 0, 0], fixed: true }))).instance.id;
result.instances = [instA, instB];

await shell.openDocument(page, url, doc);
await ps.bodies(page, { atLeast: 1 });
await ps.waitIdle(page);

// ---------------------------------------------------------------- helpers
const canvasBox = async () => page.locator(".studio-view canvas").first().boundingBox();
const probe = (name, ...a) => page.evaluate(async ([n, xs]) => (await import("/src/viewport/dev/probe.ts"))[n](...xs), [name, a]);
/** Client px of world points through the active view's own projection. */
const screenOf = async (p) => {
  const box = await canvasBox();
  const [s] = await probe("project", [p]);
  return { x: box.x + s.x, y: box.y + s.y, local: s };
};
/** The canvas as pixels, from a screenshot (what the user sees). */
const grab = async () => {
  const box = await canvasBox();
  const img = decodePng(await page.screenshot({ clip: box }));
  return { ...img, box };
};
const changed = (a, b) => {
  let n = 0;
  for (let i = 0; i < a.width * a.height; i++) {
    const k = i * a.channels, j = i * b.channels;
    if (Math.max(Math.abs(a.data[k] - b.data[j]), Math.abs(a.data[k + 1] - b.data[j + 1]), Math.abs(a.data[k + 2] - b.data[j + 2])) > 24) n++;
  }
  return n;
};
/** Pixels of the test cap colour (magenta), and where they are on screen (canvas px, CSS). */
const magenta = (img) => {
  let n = 0, sx = 0, sy = 0;
  const scale = img.width / img.box.width;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const k = (y * img.width + x) * img.channels;
    if (img.data[k] > 200 && img.data[k + 1] < 70 && img.data[k + 2] > 200) {
      n++;
      sx += x;
      sy += y;
    }
  }
  return { n, x: n ? sx / n / scale : null, y: n ? sy / n / scale : null };
};
const state = async (t = tab) => mcp.call("read_section_state", on({ tab: t }));
const settle = () => page.waitForTimeout(500);

step("2 iso view; the Section panel from the dock rail");
await vp.setView(page, "iso");
const before = await grab();
await shot(page, "sec-01-before");
await page.getByRole("button", { name: "Section", exact: true }).click();
const panel = page.locator("[data-section-panel]");
await panel.waitFor({ timeout: 10000 });

step("3 Show the section: X axis at 0, the +X half cut away; caps filled through the stencil");
await panel.getByRole("switch", { name: /Show the section/ }).click();
await page.locator("[data-section-badge]").waitFor({ timeout: 10000 });
await settle();
const vs = (await probe("viewState")).section;
result.viewState = vs;
assert(vs && vs.planes.length === 1 && vs.stencil === true && vs.caps >= 1, "the view draws one plane with a filled cap, on a context with a stencil buffer", vs);
const st1 = await state();
assert(st1.on && st1.active.plane.removes_along[0] === 1, "the document holds the section, on, removing +X", st1.active?.plane);
const cut = await grab();
result.changedOn = changed(before, cut);
assert(result.changedOn > 2000, "turning the section on changes what is on screen", result.changedOn);
await shot(page, "sec-02-section-on");

step("4 MCP: magenta caps; the cap colour appears");
await mcp.call("set_section_plane", on({ tab, cap_color: [1, 0, 1] }));
await waitUntil(async () => (magenta(await grab()).n > 200 ? true : null), { timeout: 10000, message: "magenta cap pixels" });
const cap1 = magenta(await grab());
result.cap1 = cap1;
assert(cap1.n > 200, "the filled cut face shows in its cap colour", cap1);
await shot(page, "sec-03-cap-colour");

step("5 drag the Offset slider: the plane and its cap move");
const thumb = page.getByRole("slider", { name: "Offset" });
const tb = await thumb.boundingBox();
await page.mouse.move(tb.x + tb.width / 2, tb.y + tb.height / 2);
await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(tb.x + tb.width / 2 + i * 4, tb.y + tb.height / 2);
await page.mouse.up();
await waitUntil(async () => ((await state()).active.offset > 1 ? true : null), { timeout: 10000, message: "the offset saved" });
const st2 = await state();
result.offset = st2.active.offset;
await settle();
const cap2 = magenta(await grab());
result.cap2 = cap2;
// The plane moved along +X: on screen the cap moved the way +X goes.
const o0 = await screenOf([0, 0, 5]), o1 = await screenOf([st2.active.offset, 0, 5]);
const want = [o1.local.x - o0.local.x, o1.local.y - o0.local.y];
const got = [cap2.x - cap1.x, cap2.y - cap1.y];
result.capMove = { want, got };
assert(cap2.n > 200 && Math.hypot(...got) > 5 && want[0] * got[0] + want[1] * got[1] > 0, "the cap moved on screen with the plane, along +X", result.capMove);
await shot(page, "sec-04-offset-dragged");

step("6 picks pass through the cut-away half");
const plusTop = await screenOf([15, 0, 10]);
const minusTop = await screenOf([-15, 0, 10]);
const hitCut = await probe("pickAt", plusTop.local.x, plusTop.local.y);
const surfPlus = await probe("surfaceUnder", plusTop.local.x, plusTop.local.y);
result.pickThroughCut = { hitCut, surfPlus };
assert(!surfPlus || Math.hypot(surfPlus[0] - 15, surfPlus[1], surfPlus[2] - 10) > 1, "the removed top face at x = +15 is not under the pointer any more", surfPlus);
await page.mouse.click(plusTop.x, plusTop.y);
await page.waitForTimeout(400);
result.selectedAfterCutClick = await page.locator(".ps-parts .ps-part.is-selected, .ps-selection-chip").allInnerTexts().catch(() => []);

step("7 Flip: the other half is cut");
await panel.locator("[data-section-flip]").click();
await waitUntil(async () => ((await state()).active.flip ? true : null), { timeout: 10000, message: "flip saved" });
await settle();
const st3 = await state();
result.flipped = st3.active.plane;
assert(st3.active.plane.removes_along[0] === -1, "flipped, the plane removes -X", st3.active.plane);
const surfPlus2 = await probe("surfaceUnder", plusTop.local.x, plusTop.local.y);
const surfMinus2 = await probe("surfaceUnder", minusTop.local.x, minusTop.local.y);
result.afterFlip = { surfPlus2, surfMinus2 };
assert(surfPlus2 && Math.hypot(surfPlus2[0] - 15, surfPlus2[1], surfPlus2[2] - 10) < 1, "the top face at x = +15 is back", surfPlus2);
assert(!surfMinus2 || Math.hypot(surfMinus2[0] + 15, surfMinus2[1], surfMinus2[2] - 10) > 1, "the top face at x = -15 is cut away", surfMinus2);
await shot(page, "sec-05-flipped");

step("8 hatch, ghost, named section view: save, off, apply");
await panel.getByRole("switch", { name: /^Hatch/ }).click();
await panel.getByRole("switch", { name: /Ghost the cut-away half/ }).click();
await waitUntil(async () => ((await state()).active.ghost.on ? true : null), { timeout: 10000, message: "ghost saved" });
await settle();
const vg = (await probe("viewState")).section;
assert(vg.ghosts >= 1, "the cut-away half is ghosted", vg);
await shot(page, "sec-06-hatch-ghost");
await panel.getByRole("textbox", { name: "Section view name" }).fill("Flipped mid");
await panel.getByRole("button", { name: "Save section view" }).click();
await panel.locator('[data-section-view="Flipped mid"]').waitFor({ timeout: 10000 });
await page.locator("[data-section-badge]").getByRole("button", { name: "Turn the section view off" }).click();
await page.locator("[data-section-badge]").waitFor({ state: "detached", timeout: 10000 });
assert(!(await state()).on, "the badge's button turns the section off", null);
await panel.getByRole("button", { name: "Apply Flipped mid" }).click();
await page.locator("[data-section-badge]").waitFor({ timeout: 10000 });
const st4 = await state();
result.named = st4.named.map((n) => n.name);
assert(st4.on && st4.active.flip && st4.named.length === 1, "applying the named view brings it back", st4);
await shot(page, "sec-07-named-applied");

step("9 reload: the section is saved with the document");
await page.reload();
await ps.bodies(page, { atLeast: 1 });
await ps.waitIdle(page);
await page.locator("[data-section-badge]").waitFor({ timeout: 15000 });
await settle();
const vr = (await probe("viewState")).section;
result.afterReload = vr;
assert(vr && vr.planes[0].normal[0] === -1 && vr.caps >= 1, "after a reload the view is cut the same way", vr);
await shot(page, "sec-08-after-reload");

step("10 assembly: an instance the section removes cannot be selected");
await shell.openElementTab(page, "Pair");
await page.locator(`[data-instance="${instB}"]`).waitFor({ timeout: 20000 });
await page.waitForTimeout(1500);
await vp.setView(page, "iso");
const bAt = await screenOf([80, 0, 10]);
const pickedBefore = await probe("pickAt", bAt.local.x, bAt.local.y);
result.asmPickBefore = pickedBefore;
await mcp.call("create_section_view", on({ tab: asmTab, axis: "x", offset: 10, cap_color: [1, 0, 1] }));
await page.locator("[data-section-badge]").waitFor({ timeout: 10000 });
await settle();
const pickedAfter = await probe("pickAt", bAt.local.x, bAt.local.y);
result.asmPickAfter = pickedAfter;
assert(pickedBefore?.ref && pickedBefore.ref.startsWith(instB), "without the section the second instance is under the pointer", pickedBefore);
assert(!pickedAfter?.ref || !pickedAfter.ref.startsWith(instB), "with the section, nothing of the cut-away instance is", pickedAfter);
await page.mouse.click(bAt.x, bAt.y);
await page.waitForTimeout(400);
const bSelected = await page.locator(`[data-instance="${instB}"].is-selected`).count();
assert(bSelected === 0, "clicking where it was does not select it", bSelected);
const aCap = magenta(await grab());
result.asmCap = aCap.n;
assert(aCap.n > 100, "the first instance is cut and capped", aCap);
await shot(page, "sec-09-assembly");

await mcp.close();
await finish(browser, result);
