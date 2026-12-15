// E2E: plane features are drawn where the kernel puts them, and a mirror across one is exact.
//   Server mode. A 40 × 20 × 10 block at x 0..40, built through MCP:
//   - "Offset 60": the Right plane offset 60 mm (x = 60).
//   - "Mid plane": midway between the block's +X face (x = 40) and Offset 60, so x = 50.
//   - Mirror of the block across Mid plane: the copy spans x 60..100, the model 0..100 (symmetric about 50).
//   In the app:
//   - Both planes are drawn with their names, and a click on Mid plane's square picks it.
//   - A new plane from the Plane tool shows while its dialog is open (the preview), stays after Done,
//     and its eye in the feature list hides and shows it.
//   Screenshots of each state.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/planes.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("planes: skipped (needs a server for solids)");
  await finish(browser, result);
}

step("1 setup through MCP: a block, an offset plane, a mid plane and a mirror across it");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Planes" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs.find((t) => t.type === "part_studio")?.id ?? (await mcp.call("create_tab", on({ type: "part_studio", name: "Component 1" }))).tab.id;
const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", name: "Block sketch", entities: [{ type: "rectangle", id: "r", corner: [0, 0], width: 40, height: 20, fixed: true }] }));
const ex = await mcp.call("add_extrude", on({ tab, profiles: sk.regions.map((r) => r.ref), depth: 10, name: "Block" }));
result.extrude = ex.ok ?? ex;
const p60 = await mcp.call("add_plane", on({ tab, name: "Offset 60", reference: ["plane:right"], offset: 60 }));
assert(p60.ok !== false, "MCP: Offset 60 is made", p60);
const pid60 = p60.feature?.id ?? p60.id;
const faces = await mcp.call("find_faces", on({ tab, type: "plane", facing: "+X" }));
const plusX = (faces.faces ?? [])[0]?.ref;
assert(!!plusX, "MCP: the block's +X face is found", faces);
const mid = await mcp.call("add_plane", on({ tab, name: "Mid plane", method: "mid", sides: [plusX, `feature:${pid60}`] }));
assert(mid.ok !== false, "MCP: Mid plane is made", mid);
const midId = mid.feature?.id ?? mid.id;
const parts = (await mcp.call("list_bodies", on({ tab }))).parts ?? [];
const mi = await mcp.call("add_mirror", on({ tab, name: "Mirror", targets: [`body:${parts[0]?.id}`], plane: [`feature:${midId}`] }));
assert(mi.ok !== false, "MCP: Mirror across Mid plane is made", mi);
result.ids = { pid60, midId, plusX, part: parts[0]?.id };

await shell.openDocument(page, url, doc);
await ps.bodies(page, { atLeast: 2 });
await ps.waitIdle(page);

const probe = (name, ...a) => page.evaluate(async ([n, xs]) => (await import("/src/viewport/dev/probe.ts"))[n](...xs), [name, a]);
const canvasBox = async () => page.locator(".studio-view canvas").first().boundingBox();

step("2 the mirrored copy is symmetric about Mid plane (x = 50): the model spans x 0..100");
const b = await probe("modelBounds");
result.bounds = b;
const near = (a, e) => Math.abs(a - e) < 0.05;
assert(!!b && near(b.min[0], 0) && near(b.max[0], 100), "Mirror: the model spans x 0..100, the copy as far past x = 50 as the block is before it", b);

step("3 both planes are drawn with their names");
await waitUntil(async () => (await probe("planeLabels")).includes("Mid plane"), { timeout: 10000, message: "Mid plane's label" }).catch(() => {});
const labels = await probe("planeLabels");
result.labels = labels;
assert(labels.includes("Offset 60") && labels.includes("Mid plane"), "Planes: Offset 60 and Mid plane are drawn and labelled", labels);
await shot(page, "planes-drawn");

step("4 a click on Mid plane's square picks it (it is drawn where the kernel has it)");
// From the +X side Offset 60 (x = 60) is in front of Mid plane along the same ray: hide it with its eye first.
const eyeRow = (name) => page.locator(".ps-feat", { hasText: name }).first();
await eyeRow("Offset 60").hover();
await eyeRow("Offset 60").getByRole("button", { name: "Hide Offset 60" }).click();
await waitUntil(async () => !(await probe("planeLabels")).includes("Offset 60"), { timeout: 5000, message: "Offset 60 to hide" }).catch(() => {});
// Mid plane passes through x = 50 with its origin at the +X face's centre (50, 10, 5); (50, -12, 5) is on its square, off every part.
const [s] = await probe("project", [[50, -12, 5]]);
const hit = await probe("pickAt", s.x, s.y);
result.pick = hit;
assert(hit?.ref === `feature:${midId}`, "Planes: the point (50, -12, 5) picks Mid plane", hit);
await eyeRow("Offset 60").getByRole("button", { name: "Show Offset 60" }).click();

step("5 a new plane from the Plane tool shows while its dialog is open, and stays after Done");
await page.keyboard.press("Escape");
await ps.startFeature(page, "Plane");
await ps.setParam(page, "offset", "25");
await waitUntil(async () => (await probe("planeLabels")).some((l) => /^Plane \d+$/.test(l)), { timeout: 15000, message: "the new plane in the preview" }).catch(() => {});
const during = await probe("planeLabels");
result.during = during;
const newName = during.find((l) => /^Plane \d+$/.test(l));
assert(!!newName, "Plane tool: the plane being made is drawn while the dialog is open", during);
await shot(page, "planes-new-preview");
await ps.dialogDone(page);
await ps.waitIdle(page);
const after = await probe("planeLabels");
assert(!!newName && after.includes(newName), "Plane tool: the new plane stays drawn after Done", after);
await shot(page, "planes-new-done");

step("6 the eye in the feature list hides and shows a plane");
const row = page.locator(".ps-feat", { hasText: newName ?? "Plane" }).first();
await row.hover();
await row.getByRole("button", { name: `Hide ${newName}` }).click();
await waitUntil(async () => !(await probe("planeLabels")).includes(newName), { timeout: 5000, message: "the plane to hide" }).catch(() => {});
assert(!(await probe("planeLabels")).includes(newName), "Eye: Hide takes the plane out of the view", await probe("planeLabels"));
await row.getByRole("button", { name: `Show ${newName}` }).click();
await waitUntil(async () => (await probe("planeLabels")).includes(newName), { timeout: 5000, message: "the plane to show" }).catch(() => {});
assert((await probe("planeLabels")).includes(newName), "Eye: Show draws it again", await probe("planeLabels"));
await shot(page, "planes-eye");

await finish(browser, result);
