// E2E: feature folders in the Component's list (ai-core featureFolders.ts, FeatureTree).
//   1. Sketches and planes added through the API; Folders ▸ Group by type makes typed folders, rows grouped,
//      each member showing its rebuild step.
//   2. A sketch added later joins the Sketches folder.
//   3. A click on a folder selects its features; the folder menu suppresses them all, and back.
//   4. ←/→ close and open a folder; F2 renames it in place.
//   5. Move to folder ▸ New folder… from a feature's menu, then Ungroup keeps the features; Undo brings it back.
// @e2e-modes: server
// Usage: node e2e/folders.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const tree = () => page.getByRole("tree", { name: "Features" });
const folderRow = (name) => tree().locator(".ps-folder-row", { hasText: name }).first();
const featureNames = () => tree().locator("li.feat .ps-feat-name").allInnerTexts();
const folderNames = () => tree().locator(".ps-folder-row .ps-feat-name").allInnerTexts();
const menuItem = (name) => page.getByRole("menuitem", { name });

step("setup");
assert(await shell.serverMode(url), "needs a server");
await shell.register(page, url, { prefix: "folders" });
const docId = await shell.newDocument(page);
await shell.waitLive(page);
await page.keyboard.press("Escape");
await tree().waitFor();
const stored = async () => (await api(page, "GET", `/documents/${docId}/branches/main`)).doc;
const tabId = Object.values((await stored()).tabs).find((t) => t.kind.type === "part_studio").id;
const rect = (x, w) => ({ points: [{ id: "a", x, y: 0 }, { id: "b", x: x + w, y: 0 }, { id: "c", x: x + w, y: w }, { id: "d", x, y: w }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }], constraints: [] });
const sketch = (id, name, order, x) => ({ op: "add_feature", tab: tabId, feature: { id, name, order, kind: "sketch", params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: rect(x, 20) } }, suppressed: false } });
const plane = (id, name, order, d) => ({ op: "add_feature", tab: tabId, feature: { id, name, order, kind: "plane", params: { method: { t: "choice", v: "offset" }, reference: { t: "refs", v: ["plane:top"] }, offset: { t: "expr", v: `${d} mm` } }, suppressed: false } });
await api(page, "POST", `/documents/${docId}/branches/main/ops`, {
  op: { op: "batch", ops: [sketch("sk1", "Sketch 1", "b", 0), plane("pl1", "Plane 1", "c", 10), sketch("sk2", "Sketch 2", "d", 40), plane("pl2", "Plane 2", "e", 20), sketch("sk3", "Sketch 3", "f", 80)] },
});
await waitUntil(async () => (await featureNames()).length === 5, { message: "the five features" });
const before = (await featureNames()).map((s) => s.trim());
result.features = before;

step("group by type");
await shot(page, "folders-before");
await page.getByRole("button", { name: /Folders: new folder/ }).click();
await menuItem("Group by type").click();
await waitUntil(async () => (await folderNames()).length > 0, { message: "folders to appear" });
result.folders = (await folderNames()).map((s) => s.trim());
assert(result.folders.some((n) => /^Sketches/.test(n)), "a Sketches folder", result.folders);
// Folders group rows; the steps inside still count the rebuild order.
const steps = await tree().locator(".ps-folder-items .ps-feat-step").allInnerTexts();
assert(steps.length > 0 && steps.every((s) => /^\d+$/.test(s.trim())), "members show their rebuild step", steps);
await shot(page, "folders-grouped");

step("a new sketch joins its folder");
const sketchesBefore = Number(await folderRow("Sketches").locator(".ui-badge").innerText());
await api(page, "POST", `/documents/${docId}/branches/main/ops`, { op: sketch("sk4", "Sketch 4", "g", 120) });
await waitUntil(async () => Number(await folderRow("Sketches").locator(".ui-badge").innerText()) === sketchesBefore + 1, { timeout: 8000, message: "the Sketches count to grow" });
result.newSketchJoined = true;

step("select and suppress a folder");
const sk = folderRow("Sketches");
await sk.click({ position: { x: 80, y: 10 } });
const selected = await tree().locator("li.feat[aria-selected=true]").count();
assert(selected === Number(await sk.locator(".ui-badge").innerText()), "a click selects every member", selected);
await sk.click({ button: "right", position: { x: 80, y: 10 } });
await menuItem("Suppress all").click();
await waitUntil(async () => (await sk.getAttribute("class")).includes("suppressed"), { message: "the folder to read suppressed" });
assert((await tree().locator(".ps-folder-items li.feat.suppressed").count()) >= 1, "its members are suppressed");
await shot(page, "folders-suppressed");
await sk.click({ button: "right", position: { x: 80, y: 10 } });
await menuItem("Unsuppress all").click();
await waitUntil(async () => !(await sk.getAttribute("class")).includes("suppressed"), { message: "the folder to come back" });

step("keyboard: close, open, rename");
await sk.focus();
await page.keyboard.press("ArrowLeft");
await waitUntil(async () => (await sk.getAttribute("aria-expanded")) === "false", { message: "the folder to close" });
await page.keyboard.press("ArrowRight");
await waitUntil(async () => (await sk.getAttribute("aria-expanded")) === "true", { message: "the folder to open" });
await page.keyboard.press("F2");
const field = page.getByRole("textbox", { name: "Folder name" });
await field.waitFor();
await field.fill("Profiles");
await page.keyboard.press("Enter");
await waitUntil(async () => (await folderNames()).some((n) => n.trim() === "Profiles"), { message: "the rename" });

step("new folder from a feature's menu, ungroup, undo");
// Plane 2 is in the typed Planes folder: filing it by hand into a new folder takes it out.
const loose = tree().locator("li.feat", { hasText: "Plane 2" }).first();
const looseName = (await loose.locator(".ps-feat-name").innerText()).trim();
await loose.click({ button: "right" });
await menuItem("Move to folder").click();
await menuItem("New folder…").click();
const nf = page.getByRole("textbox", { name: "Folder name" });
await nf.waitFor();
await nf.fill("Base");
await page.keyboard.press("Enter");
await waitUntil(async () => (await folderNames()).some((n) => n.trim() === "Base"), { message: "the new folder" });
assert((await folderRow("Base").locator(".ui-badge").innerText()) === "1", "it holds the feature", looseName);
assert((await folderRow("Planes").locator(".ui-badge").innerText()) === "1", "and the Planes folder lets it go");
await shot(page, "folders-new-folder");
await folderRow("Base").click({ button: "right" });
await menuItem(/^Ungroup/).click();
await waitUntil(async () => !(await folderNames()).some((n) => n.trim() === "Base"), { message: "ungroup" });
assert((await featureNames()).map((s) => s.trim()).includes(looseName), "ungroup keeps the feature", looseName);
await page.keyboard.press("Control+z");
await waitUntil(async () => (await folderNames()).some((n) => n.trim() === "Base"), { message: "undo brings the folder back" });

const after = (await featureNames()).map((s) => s.trim());
assert(after.length >= before.length, "no feature lost", { before, after });
await shot(page, "folders-final");
result.foldersAtEnd = (await folderNames()).map((s) => s.trim());
await finish(browser, result);
