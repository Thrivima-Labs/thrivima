// @e2e-modes: server
// E2E for R6-C Derived across documents, through the server: a consumer pinned to the
// source document's V1 gets V1's part, moving the pin to V2 (what "Update to latest"
// writes) gets V2's, and a user who cannot open the source gets "not available".
// Usage: node e2e/r6derived.mjs [url] [outDir]
import { api, args, assert, finish, launch, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";

const { url } = args();
const { browser, page } = await launch();
const result = {};
step("two documents");
await shell.start(page, url);
const src = await shell.newDocument(page);
const stored = async (d) => (await api(page, "GET", `/documents/${d}/branches/main`)).doc;
const post = (d, op) => api(page, "POST", `/documents/${d}/branches/main/ops`, { op });
const srcTab = Object.values((await stored(src)).tabs).find((t) => t.kind.type === "part_studio").id;
const rect = (w) => ({ points: [{ id: "a", x: 0, y: 0 }, { id: "b", x: w, y: 0 }, { id: "c", x: w, y: 10 }, { id: "d", x: 0, y: 10 }], entities: [{ type: "line", id: "l1", p1: "a", p2: "b" }, { type: "line", id: "l2", p1: "b", p2: "c" }, { type: "line", id: "l3", p1: "c", p2: "d" }, { type: "line", id: "l4", p1: "d", p2: "a" }], constraints: [] });
await post(src, { op: "add_feature", tab: srcTab, feature: { id: "sk", name: "Sketch 1", order: "a", kind: "sketch", suppressed: false, params: { plane: { t: "refs", v: ["plane:top"] }, geometry: { t: "json", v: rect(10) } } } });
await post(src, { op: "add_feature", tab: srcTab, feature: { id: "ex", name: "Extrude 1", order: "b", kind: "extrude", suppressed: false, params: { profiles: { t: "refs", v: ["region:sk:l1+l2+l3+l4"] }, operation: { t: "choice", v: "new" }, depth: { t: "expr", v: "10 mm" } } } });
const v1 = await api(page, "POST", `/documents/${src}/versions`, { name: "V1", branch: "main" });
result.v1 = v1.id;
await post(src, { op: "set_param", tab: srcTab, feature: "sk", key: "geometry", value: { t: "json", v: rect(20) } });
const v2 = await api(page, "POST", `/documents/${src}/versions`, { name: "V2", branch: "main" });
await page.goto(`${url}#/`);
const use = await shell.newDocument(page);
const useTab = Object.values((await stored(use)).tabs).find((t) => t.kind.type === "part_studio").id;
await post(use, { op: "add_feature", tab: useTab, feature: { id: "dv", name: "Derived 1", order: "a", kind: "derived", suppressed: false, params: { document: { t: "text", v: src }, version: { t: "text", v: v1.id }, tab: { t: "text", v: srcTab } } } });
const vol = (r) => r.bodies.reduce((a, b) => a + (b.mass?.volume ?? 0), 0);
let r = await api(page, "POST", `/documents/${use}/branches/main/regenerate`, { tab_id: useTab });
result.pinnedV1 = Math.round(vol(r));
assert(result.pinnedV1 === 1000 && r.features.dv.status === "ok", "pinned to V1: the 10 mm wide block", r.features.dv);
await post(use, { op: "set_param", tab: useTab, feature: "dv", key: "version", value: { t: "text", v: v2.id } });
r = await api(page, "POST", `/documents/${use}/branches/main/regenerate`, { tab_id: useTab });
result.updatedV2 = Math.round(vol(r));
assert(result.updatedV2 === 2000, "updated to V2: the 20 mm wide block", result);
step("a user who cannot open the source gets 'not available'");
await shell.signOut(page, url).catch(() => {});
await shell.register(page, url, { prefix: "xdoc2" });
await page.goto(`${url}#/`);
const other = await shell.newDocument(page);
const otherTab = Object.values((await stored(other)).tabs).find((t) => t.kind.type === "part_studio").id;
await post(other, { op: "add_feature", tab: otherTab, feature: { id: "dv", name: "Derived 1", order: "a", kind: "derived", suppressed: false, params: { document: { t: "text", v: src }, version: { t: "text", v: v1.id }, tab: { t: "text", v: srcTab } } } });
r = await api(page, "POST", `/documents/${other}/branches/main/regenerate`, { tab_id: otherTab });
result.noAccess = r.features.dv;
assert(r.features.dv.status === "error" && /not available/.test(r.features.dv.message), "another user's document is not available", r.features.dv);
await finish(browser, result);
