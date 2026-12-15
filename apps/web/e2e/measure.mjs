// E2E: measure between any two picks, and planes that highlight when picked.
//   Server mode. Two blocks built through MCP: A at x 0..40, y 0..20, z 0..10 and B at x 60..80, y 30..50,
//   z 0..10, plus "Offset 120" (the Right plane offset to x = 120). In the app:
//   - A's top face, then B's with Shift: the Measure card gives the minimum (22.36 mm: ΔX 20, ΔY 10, ΔZ 0),
//     the maximum (94.34 mm) and centre to centre (58.31 mm), and the chip on the model follows the row picked.
//   - Two corners picked in the default Auto filter: vertices, 36.06 mm apart (ΔX 20, ΔY 30).
//   - Offset 120 picked in the feature list is highlighted in the view (its label too), and measured
//     against A's top face along its normal: minimum 80 mm, maximum 120 mm.
//   - Close hides the card; the selection stays.
//   Screenshots of each state.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/measure.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("measure: skipped (needs a server for solids)");
  await finish(browser, result);
}

step("1 setup through MCP: two blocks and an offset plane");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Measure" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs.find((t) => t.type === "part_studio")?.id ?? (await mcp.call("create_tab", on({ type: "part_studio", name: "Component 1" }))).tab.id;
const block = async (name, corner, w, h) => {
  const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", name: `${name} sketch`, entities: [{ type: "rectangle", id: "r", corner, width: w, height: h, fixed: true }] }));
  return mcp.call("add_extrude", on({ tab, profiles: sk.regions.map((r) => r.ref), depth: 10, name, operation: "new" }));
};
await block("Block A", [0, 0], 40, 20);
await block("Block B", [60, 30], 20, 20);
const pl = await mcp.call("add_plane", on({ tab, name: "Offset 120", reference: ["plane:right"], offset: 120 }));
assert(pl.ok !== false, "MCP: Offset 120 is made", pl);
const planeRef = `feature:${pl.feature?.id ?? pl.id}`;
const tops = (await mcp.call("find_faces", on({ tab, type: "plane", facing: "+Z" }))).faces ?? [];
assert(tops.length >= 2, "MCP: both top faces are found", tops);

await shell.openDocument(page, url, doc);
await ps.bodies(page, { atLeast: 2 });
await ps.waitIdle(page);

const probe = (name, ...a) => page.evaluate(async ([n, xs]) => (await import("/src/viewport/dev/probe.ts"))[n](...xs), [name, a]);
const box = await page.locator(".studio-view canvas").first().boundingBox();
/** Clicks the screen point of a world point, after checking that a click there picks what `want` matches. */
const clickAt = async (world, want, { shift = false } = {}) => {
  const [s] = await probe("project", [world]);
  const hit = await probe("pickAt", s.x, s.y);
  if (!want.test(hit?.ref ?? "")) return { ok: false, hit, s };
  if (shift) await page.keyboard.down("Shift");
  await page.mouse.click(box.x + s.x, box.y + s.y);
  if (shift) await page.keyboard.up("Shift");
  return { ok: true, hit, s };
};
const panel = page.locator(".ps-measure-panel");
const row = (k) => panel.locator(`.ps-measure-row[data-span="${k}"]`);
const value = async (k) => (await row(k).locator(".ps-measure-value").innerText()).trim();
const delta = async (k, axis) => (await row(k).locator(`[data-axis="${axis}"]`).innerText()).replace(/\s+/g, " ").trim();
const chipText = async () => ((await page.locator(".ps-measure").first().innerText().catch(() => "")) ?? "").trim();

step("2 two faces: minimum, maximum and centre to centre, with ΔX, ΔY and ΔZ");
const a = await clickAt([20, 10, 10], /^face:/);
const b = await clickAt([70, 40, 10], /^face:/, { shift: true });
result.faces = { a: a.hit?.ref, b: b.hit?.ref };
assert(a.ok && b.ok && a.hit.ref !== b.hit.ref, "Pick: the two top faces", result.faces);
await panel.waitFor({ timeout: 10000 }).catch(() => {});
assert(await panel.isVisible(), "Measure: the card shows for two picks");
result.min = await value("min");
result.max = await value("max");
result.center = await value("center");
assert(result.min === "22.36 mm", "Measure: minimum 22.36 mm between the top faces", result.min);
assert((await delta("min", "X")) === "ΔX 20.00" && (await delta("min", "Y")) === "ΔY 10.00" && (await delta("min", "Z")) === "ΔZ 0.00", "Measure: the minimum is ΔX 20, ΔY 10, ΔZ 0", [await delta("min", "X"), await delta("min", "Y"), await delta("min", "Z")]);
assert(result.max === "94.34 mm", "Measure: maximum 94.34 mm, corner to far corner", result.max);
assert(result.center === "58.31 mm", "Measure: centre to centre 58.31 mm", result.center);
assert((await chipText()) === "22.36 mm", "Chip: the model shows the minimum", await chipText());
const status = (await ps.statusSubject(page)).replace(/\s+/g, " ");
result.status = status;
assert(/Minimum 22\.36 mm/.test(status) && /Normal distance 0\.00 mm/.test(status), "Status: the minimum first, then the gap between the faces' planes", status);
await shot(page, "measure-faces-min");
await row("max").locator(".ps-measure-pick").click();
await waitUntil(async () => (await chipText()) === "94.34 mm", { timeout: 5000, message: "the chip to show the maximum" }).catch(() => {});
assert((await chipText()) === "94.34 mm", "Chip: picking Maximum shows it on the model", await chipText());
assert((await row("max").locator(".ps-measure-pick").getAttribute("aria-pressed")) === "true", "Measure: Maximum is the row shown");
await shot(page, "measure-faces-max");
await row("min").locator(".ps-measure-pick").click();

step("3 two corners in the Auto filter are vertices");
await page.keyboard.press("Escape");
const v1 = await clickAt([40, 0, 10], /^vertex:/);
const v2 = await clickAt([60, 30, 10], /^vertex:/, { shift: true });
result.vertices = { a: v1.hit?.ref, b: v2.hit?.ref };
assert(v1.ok && v2.ok, "Pick: a corner picks its vertex in Auto", result.vertices);
await waitUntil(async () => (await value("min").catch(() => "")) === "36.06 mm", { timeout: 5000, message: "the corners' distance" }).catch(() => {});
assert((await value("min")) === "36.06 mm", "Measure: the corners are 36.06 mm apart", await value("min"));
assert((await delta("min", "X")) === "ΔX 20.00" && (await delta("min", "Y")) === "ΔY 30.00", "Measure: ΔX 20, ΔY 30", [await delta("min", "X"), await delta("min", "Y")]);
await shot(page, "measure-vertices");

step("4 a plane feature picked in the list is highlighted, and measures along its normal");
await page.keyboard.press("Escape");
await page.locator(".ps-feat", { hasText: "Offset 120" }).first().click();
await waitUntil(async () => (await page.locator(".vp-plane-label.is-highlighted", { hasText: "Offset 120" }).count()) > 0, { timeout: 5000, message: "Offset 120 highlighted" }).catch(() => {});
assert((await page.locator(".vp-plane-label.is-highlighted", { hasText: "Offset 120" }).count()) > 0, "Planes: Offset 120 is highlighted in the view when picked in the list");
await shot(page, "measure-plane-selected");
const f = await clickAt([20, 10, 10], /^face:/, { shift: true });
assert(f.ok, "Pick: A's top face added with Shift", f.hit);
await waitUntil(async () => (await value("min").catch(() => "")) === "80.00 mm", { timeout: 5000, message: "the plane distance" }).catch(() => {});
result.plane = { min: await value("min").catch(() => ""), max: await value("max").catch(() => "") };
assert(result.plane.min === "80.00 mm" && result.plane.max === "120.00 mm", "Measure: Offset 120 to A's top face is 80 mm nearest, 120 mm farthest", result.plane);
assert(/normal/i.test(await panel.locator(".ps-measure-note").innerText().catch(() => "")), "Measure: it says the distance is along the plane's normal");
await shot(page, "measure-plane-face");
const planeStatus = (await ps.statusSubject(page)).replace(/\s+/g, " ");
assert(/Minimum 80\.00 mm/.test(planeStatus) && !/Area/.test(planeStatus), "Status: a plane and a face give their distance, not the face's area", planeStatus);

step("5 Close hides the card and keeps the selection");
await panel.getByRole("button", { name: "Close measure" }).click();
assert(!(await panel.isVisible()), "Measure: Close hides the card");
assert((await page.locator(".vp-plane-label.is-highlighted", { hasText: "Offset 120" }).count()) > 0, "Selection: the plane stays selected");
result.planeRef = planeRef;

await finish(browser, result);
