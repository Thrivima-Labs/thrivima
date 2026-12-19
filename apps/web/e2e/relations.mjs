// @e2e-modes: server
// E2E for the Relationships view (relations/): a document with document
// variables, a Scaffold-style Component feeding a part Component through
// Derived, and an assembly with a part linked from another document pinned
// to V1 while V2 exists.
//   - Mod+Shift+G and the navigator button open it; the graph has every
//     element, the linked document and the links; the pinned link shows "V1"
//     in amber with "V2" as newer.
//   - Pan (drag the background) and zoom (wheel, buttons, 0 fits) move the
//     world; a node can be dragged.
//   - Editing a document variable in the graph sets it (one op, Undo), and
//     what it reaches pulses; picking it highlights its reach.
//   - Picking the link and "Update to V2" repins the instance (checked in
//     V2 first); the version Select puts it back to V1 and on to the main
//     branch.
//   - Mark as Scaffold stores the role and turns the top-down checks on.
//   - The source document lists this one under "uses this document" (the
//     server's used-by index); Esc closes.
// Usage: node e2e/relations.mjs [url] [outDir]
import { api, args, assert, finish, launch, newPage, shot, step, waitUntil } from "./lib/common.mjs";
import * as phone from "./lib/phoneChat.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};

const stored = async (d) => (await api(page, "GET", `/documents/${d}/branches/main`)).doc;
const post = (d, op) => api(page, "POST", `/documents/${d}/branches/main/ops`, { op });
const rect = (w, h = 10) => ({ points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: w, y: 0 }, { id: "c", x: w, y: h }, { id: "d", x: 0, y: h }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }], constraints: [] });
const sketch = (id, w, h, order) => ({ id, name: `Sketch ${id}`, order, kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: rect(w, h) } } });
const extrude = (id, sk, depth, order) => ({ id, name: `Extrude ${id}`, order, kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: [`region:${sk}:l1+l2+l3+l4`] }, operation: { t: "choice", v: "new" }, depth: { t: "expr", v: depth } } });
const I16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

step("a library document with V1 and V2");
await shell.start(page, url);
const lib = await shell.newDocument(page);
await api(page, "PATCH", `/documents/${lib}`, { name: "Fastener library" }).catch(() => {});
const libTab = Object.values((await stored(lib)).tabs).find((t) => t.kind.type === "part_studio").id;
await post(lib, { op: "set_doc_variable", name: "pitch", expr: "40 mm" });
await post(lib, { op: "add_feature", tab: libTab, feature: sketch("sk", 10, 10, "a") });
await post(lib, { op: "add_feature", tab: libTab, feature: extrude("ex", "sk", "10 mm", "b") });
const v1 = await api(page, "POST", `/documents/${lib}/versions`, { name: "V1", branch: "main" });
await post(lib, { op: "set_doc_variable", name: "pitch", expr: "45 mm" });
const v2 = await api(page, "POST", `/documents/${lib}/versions`, { name: "V2", branch: "main" });
const libPart = (await api(page, "POST", `/documents/${lib}/branches/main/regenerate`, { tab_id: libTab })).bodies[0].id;

step("a top-down document using it");
await page.goto(`${url}#/`);
const doc = await shell.newDocument(page);
const skel = Object.values((await stored(doc)).tabs).find((t) => t.kind.type === "part_studio").id;
await post(doc, { op: "rename_tab", tab: skel, name: "Skeleton" });
await post(doc, { op: "set_doc_variable", name: "width", expr: "80 mm" });
await post(doc, { op: "set_doc_variable", name: "height", expr: "width / 2" });
await post(doc, { op: "add_feature", tab: skel, feature: sketch("sk", 80, 40, "a") });
await post(doc, { op: "add_feature", tab: skel, feature: extrude("ex", "sk", "height / 4", "b") });
const bracket = "brk";
await post(doc, { op: "create_tab", tab: { id: bracket, name: "Bracket", order: "m", kind: { type: "part_studio", variables: { lip: "width / 10" }, features: {} } } });
await post(doc, { op: "add_feature", tab: bracket, feature: { id: "dv", name: "Derived 1", order: "a", kind: "derived", suppressed: false, params: { document: { t: "text", v: "" }, version: { t: "text", v: "" }, tab: { t: "text", v: skel } } } });
await post(doc, { op: "add_feature", tab: bracket, feature: { ...sketch("s2", 20, 20, "b") } });
await post(doc, { op: "add_feature", tab: bracket, feature: extrude("e2", "s2", "lip", "c") });
const asm = "asm";
await post(doc, { op: "create_tab", tab: { id: asm, name: "Assembly", order: "t", kind: { type: "assembly", collections: { instances: {} } } } });
const inst = { id: "i1", name: "Screw", kind: "part", source: { document: lib, tab: libTab, part: libPart, configuration: null, version: v1.id, document_name: "Fastener library" }, transform: I16, fixed: true, suppressed: false, hidden: false };
await post(doc, { op: "set_entry", tab: asm, collection: "instances", id: "i1", value: inst });
await post(doc, { op: "set_entry", tab: asm, collection: "instances", id: "i2", value: { ...inst, id: "i2", name: "Screw 2", fixed: false } });
const bracketPart = (await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: bracket })).bodies.find((b) => b.id.includes("e2"))?.id ?? "body:e2";
await post(doc, { op: "set_entry", tab: asm, collection: "instances", id: "i3", value: { id: "i3", name: "Bracket", kind: "part", source: { document: doc, tab: bracket, part: bracketPart }, transform: I16, fixed: false, suppressed: false, hidden: false } });

step("open the view with the shortcut");
await shell.openDocument(page, url, doc);
await shell.waitLive(page);
// A new document opens with its title being edited: leave it first, the shortcut is not for text fields.
await page.evaluate(() => document.activeElement?.blur?.());
await page.keyboard.press("Control+Shift+G");
const view = page.locator(".rel-view");
await view.waitFor({ timeout: 15000 });
const node = (name) => view.locator(".rel-node").filter({ has: page.locator(".rel-node-name", { hasText: new RegExp(`^${name}$`) }) });
for (const n of ["Document variables", "Skeleton", "Bracket", "Assembly", "Fastener library"]) await node(n).waitFor({ timeout: 10000 });
result.nodes = await view.locator(".rel-node").count();
result.edges = await view.locator(".rel-edge").count();
assert(result.nodes >= 5 && result.edges >= 5, "elements and links drawn", result);
// The linked document's versions arrive from the server: the pinned link turns amber with V2 as newer.
const pill = view.locator(".rel-pill", { hasText: "V1" });
await waitUntil(async () => (await pill.getAttribute("class").catch(() => ""))?.includes("t-warn"), { timeout: 15000, message: "the V1 pill to turn amber" });
result.pill = (await pill.innerText()).replace(/\s+/g, " ").trim();
assert(/V1.*V2/.test(result.pill), "pinned link shows V1 with V2 newer", result.pill);
await shot(page, "rel1-graph");

step("pan, zoom, drag a node");
const world = view.locator(".rel-world");
const tf = async () => (await world.getAttribute("style")) ?? "";
const canvas = view.locator(".rel-canvas");
const cb = await canvas.boundingBox();
const before = await tf();
// Drag an empty corner of the canvas.
await page.mouse.move(cb.x + 30, cb.y + 30);
await page.mouse.down();
await page.mouse.move(cb.x + 180, cb.y + 110, { steps: 8 });
await page.mouse.up();
const panned = await tf();
assert(panned !== before, "dragging the background pans", { before, panned });
await page.mouse.move(cb.x + cb.width / 2, cb.y + cb.height / 2);
await page.mouse.wheel(0, -400);
await waitUntil(async () => (await tf()) !== panned, { message: "the wheel to zoom" });
const zoomed = await tf();
const scale = (s) => Number(/scale\(([\d.]+)\)/.exec(s)?.[1] ?? 1);
result.zoom = [scale(panned), scale(zoomed)];
assert(scale(zoomed) > scale(panned), "the wheel zooms in", result.zoom);
await view.getByRole("button", { name: "Zoom out (−)" }).click();
assert(scale(await tf()) < scale(zoomed), "Zoom out button", await tf());
await view.getByRole("button", { name: "Fit everything (0)" }).click();
const skelNode = node("Skeleton");
const nb = await skelNode.boundingBox();
await page.mouse.move(nb.x + nb.width / 2, nb.y + nb.height / 2);
await page.mouse.down();
await page.mouse.move(nb.x + nb.width / 2 + 120, nb.y + nb.height / 2 + 20, { steps: 6 });
await page.mouse.up();
const nb2 = await skelNode.boundingBox();
assert(nb2.x - nb.x > 60, "a node can be dragged", { from: nb.x, to: nb2.x });
await view.getByRole("button", { name: "Fit everything (0)" }).click();

step("expand and collapse the linked document node");
const libNode = node("Fastener library");
const expandBtn = libNode.getByRole("button", { name: /Expand Fastener library/ });
await expandBtn.click();
await waitUntil(async () => (await view.locator(`[data-node^="ext:${lib}:"]`).count()) >= 1, { timeout: 10000, message: "linked document expands to its child tab node" });
result.expandedChild = await view.locator(`[data-node^="ext:${lib}:"]`).count();
await libNode.getByRole("button", { name: /Collapse Fastener library/ }).click();
await waitUntil(async () => (await view.locator(`[data-node^="ext:${lib}:"]`).count()) === 0, { timeout: 10000, message: "linked document collapses again" });
await view.getByRole("button", { name: "Fit everything (0)" }).click();

step("edit a variable in the graph");
const expr = view.locator(".rel-vars").getByLabel("width expression");
await expr.click();
await expr.fill("90 mm");
await expr.press("Enter");
await waitUntil(async () => (await stored(doc)).variables?.width === "90 mm", { message: "width stored as 90 mm" });
result.widthStored = (await stored(doc)).variables.width;
result.pulsed = await view.locator(".rel-node.is-pulse").count();
assert(result.pulsed >= 2, "the nodes it reaches pulse", result.pulsed);
// Picked: its reach is highlighted and the inspector says what it rebuilds.
const reach = await view.locator(".rel-inspector .rel-reach").innerText();
result.reach = reach;
assert(/rebuilds/i.test(reach) && /Component/.test(reach), "the inspector names what it rebuilds", reach);
assert((await node("Bracket").getAttribute("class")).includes("hl-"), "Bracket is in its reach (reads width through lip and Derived)");
await view.locator(".rel-vars").getByText(/^90 mm$|^90$/).first().waitFor({ timeout: 5000 }).catch(() => {});
await shot(page, "rel2-variable");

step("update the pinned link to V2 from the graph");
await pill.click();
const inspector = view.locator(".rel-inspector");
await inspector.getByRole("button", { name: /Update to V2/ }).click();
const instVersion = async (id) => (await stored(doc)).tabs[asm].kind.collections.instances[id].source.version;
await waitUntil(async () => (await instVersion("i1")) === v2.id && (await instVersion("i2")) === v2.id, { timeout: 15000, message: "both instances repinned to V2" });
result.repinned = "V2";
await view.locator(".rel-pill", { hasText: "V2" }).waitFor({ timeout: 10000 });
await shot(page, "rel3-updated");

step("the version Select: back to V1, then the main branch");
await view.locator(".rel-pill", { hasText: "V2" }).click();
await inspector.getByRole("combobox", { name: "Version this link reads" }).click();
await page.getByRole("option", { name: /^V1/ }).click();
await waitUntil(async () => (await instVersion("i1")) === v1.id, { timeout: 15000, message: "repinned to V1 from the Select" });
await view.locator(".rel-pill", { hasText: "V1" }).click();
await inspector.getByRole("combobox", { name: "Version this link reads" }).click();
await page.getByRole("option", { name: /Main branch/ }).click();
await waitUntil(async () => (await instVersion("i1")) === null, { timeout: 15000, message: "following the main branch" });
result.select = "V1 then main";

step("mark the Skeleton as a Scaffold");
await skelNode.click();
await inspector.getByRole("button", { name: "Mark as Scaffold" }).click();
await waitUntil(async () => (await stored(doc)).tabs[skel].kind.collections?.relations?.role?.scaffold === true, { message: "the role stored" });
await waitUntil(async () => (await skelNode.getAttribute("class")).includes("is-scaffold"), { message: "the node drawn as a Scaffold" });
await page.keyboard.press("Escape"); // clears the selection
await inspector.getByText(/^On:/).waitFor({ timeout: 5000 });
result.scaffold = true;
await shot(page, "rel4-scaffold");

step("list view and Esc");
await view.getByRole("radio", { name: "List" }).click().catch(async () => view.getByRole("button", { name: "List" }).click());
result.rows = await view.locator(".rel-list tbody tr").count();
assert(result.rows >= 5, "the list has every link", result.rows);
await view.getByRole("radio", { name: "Graph" }).click().catch(async () => view.getByRole("button", { name: "Graph" }).click());
await page.keyboard.press("Escape");
await view.waitFor({ state: "hidden", timeout: 5000 });

step("the navigator button opens it; the library lists who uses it");
await shell.openDocument(page, url, lib);
await shell.waitLive(page);
await page.locator(".sh-docnav-rel-btn").click();
await view.waitFor({ timeout: 15000 });
const usedBy = await api(page, "GET", `/documents/${lib}/used-by`);
result.usedBy = usedBy.used_by.length;
assert(usedBy.used_by.some((r) => r.document === doc), "the server lists the using document", usedBy);
await view.locator(".rel-node.k-consumer").first().waitFor({ timeout: 10000 });
await shot(page, "rel5-used-by");
await page.keyboard.press("Escape");

step("on a phone the List is the view");
// A phone context (touch, small screen) signed in as the same user; no keyboard: Tools, the Links card, its button.
const phonePage = await newPage(browser, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, storageState: await page.context().storageState(), label: "phone", url });
await shell.openDocument(phonePage, url, doc);
await phone.waitBar(phonePage, { box: false });
await phone.runTool(phonePage, "Links");
await phonePage.getByRole("button", { name: "Open the Relationships graph" }).tap();
const pview = phonePage.locator(".rel-view");
await pview.waitFor({ timeout: 15000 });
await pview.locator(".rel-list tbody tr").first().waitFor({ timeout: 15000 });
result.phone = { list: await pview.locator(".rel-list").isVisible(), canvas: await pview.locator(".rel-canvas").count(), rows: await pview.locator(".rel-list tbody tr").count() };
assert(result.phone.list && result.phone.canvas === 0 && result.phone.rows >= 5, "a phone gets the List, not the graph", result.phone);
assert((await pview.locator(".rel-inspector").count()) === 0, "no details sheet until something is picked");
await shot(phonePage, "rel6-phone");
await pview.locator(".rel-list .rel-link").first().tap();
await pview.locator(".rel-inspector").waitFor({ timeout: 5000 });
await shot(phonePage, "rel7-phone-details");
await pview.getByRole("button", { name: "Close details" }).tap();
await pview.locator(".rel-inspector").waitFor({ state: "detached", timeout: 5000 });
result.phoneSheet = "opens on a pick, closes";

await finish(browser, result);
