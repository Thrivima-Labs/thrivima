// E2E: an assembly instance's source and switching its version (Source submenu and dock panel, MCP).
//   Server mode. A library document with a 40 × 20 block: version A (10 mm tall), version B (25 mm), version C
//   (the block suppressed: no part), and its workspace at 40 mm. An assembly in a second document links the
//   block at version A.
//   - The instance row shows "Update available" (B is newer than A).
//   - Right-click → Source → Switch version…: the Source panel names the document, Component and part and says
//     "Pinned to version A". Use B: the instance's box becomes 25 mm tall.
//   - Update to latest (C): the part is not in C, so nothing changes and the panel says why.
//   - Follow the workspace: the box becomes 40 mm tall and the panel says it follows the workspace.
//   - MCP list_instance_versions and set_instance_version (dry run) agree with the panel.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/instance-source.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("instance-source: skipped (needs a server)");
  await finish(browser, result);
}

step("1 setup through MCP: a library block at versions A (10), B (25), C (none) and a 40 mm workspace");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const lib = (await mcp.call("create_document", { name: "Block library" })).document.id;
const onLib = (a = {}) => ({ document_id: lib, ...a });
const libTab = (await mcp.call("list_tabs", onLib())).tabs.find((t) => t.type === "part_studio")?.id ?? (await mcp.call("create_tab", onLib({ type: "part_studio", name: "Component 1" }))).tab.id;
const sk = await mcp.call("create_sketch", onLib({ tab: libTab, plane: "plane:top", name: "Block sketch", entities: [{ type: "rectangle", id: "r", corner: [-20, -10], width: 40, height: 20, fixed: true }] }));
const ext = await mcp.call("add_extrude", onLib({ tab: libTab, profiles: sk.regions.map((r) => r.ref), depth: 10, name: "Block" }));
const extId = ext.feature?.id ?? ext.id ?? "Block";
const part = (await mcp.call("list_bodies", onLib({ tab: libTab }))).parts[0].id;
const vA = (await mcp.call("create_version", onLib({ name: "A" }))).version;
await mcp.call("edit_feature", onLib({ tab: libTab, feature: extId, params: { depth: 25 } }));
const vB = (await mcp.call("create_version", onLib({ name: "B" }))).version;
await mcp.call("edit_feature", onLib({ tab: libTab, feature: extId, suppressed: true }));
const vC = (await mcp.call("create_version", onLib({ name: "C" }))).version;
await mcp.call("edit_feature", onLib({ tab: libTab, feature: extId, suppressed: false, params: { depth: 40 } }));
result.library = { lib, part, versions: [vA.id, vB.id, vC.id] };

step("2 the assembly links the block at version A");
const asmDoc = (await mcp.call("create_document", { name: "Linked assembly" })).document.id;
const asmTab = (await mcp.call("create_tab", { document_id: asmDoc, type: "assembly", name: "Assembly" })).tab.id;
await page.goto(url);
const inst = "ilinked1";
const value = { id: inst, name: "Block", kind: "part", source: { document: lib, tab: libTab, part, configuration: null, version: vA.id, document_name: "Block library" }, transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], fixed: true, suppressed: false, hidden: false };
await api(page, "POST", `/documents/${asmDoc}/branches/main/ops`, { op: { op: "set_entry", tab: asmTab, collection: "instances", id: inst, value } });
await shell.openDocument(page, url, asmDoc);
await shell.openElementTab(page, "Assembly");
const row = page.locator(`[data-instance="${inst}"]`);
await row.waitFor({ timeout: 20000 });
/** The instance's world box height (mm), from the list row's contract attribute. */
const height = async () => {
  const b = await row.getAttribute("data-box");
  if (!b) return null;
  const v = b.split(",").map(Number);
  return Math.round((v[5] - v[2]) * 100) / 100;
};
await waitUntil(async () => ((await height()) === 10 ? true : null), { timeout: 30000, message: "the block at version A (10 mm)" });
result.heightA = await height();

step("3 the row says an update is available");
await row.locator("[data-update-available]").waitFor({ timeout: 15000 });
await shot(page, "src-01-update-available");

step("4 right-click → Source → Switch version…: the Source panel");
await row.click({ button: "right" });
await page.getByRole("menuitem", { name: /^Source/ }).hover();
await page.getByRole("menuitem", { name: "Switch version…" }).click();
const panel = page.locator("[data-source-panel]");
await panel.waitFor({ timeout: 10000 });
await panel.getByRole("button", { name: "Use B" }).waitFor({ timeout: 15000 });
result.panelBefore = { doc: await panel.locator("[data-source-doc]").innerText(), state: await panel.locator("[data-source-state]").innerText() };
assert(/Block library/.test(result.panelBefore.doc), "the panel names the source document", result.panelBefore);
assert(/Pinned to version A/.test(result.panelBefore.state) && /Update available/.test(result.panelBefore.state), "pinned to A, with an update available", result.panelBefore);
await shot(page, "src-02-panel");

step("5 Use B: the box follows B (25 mm)");
await panel.getByRole("button", { name: "Use B" }).click();
await waitUntil(async () => ((await height()) === 25 ? true : null), { timeout: 30000, message: "the block at version B (25 mm)" });
result.heightB = await height();
await waitUntil(async () => (/Pinned to version B/.test(await panel.locator("[data-source-state]").innerText()) ? true : null), { timeout: 10000, message: "the panel at B" });
// C was made after B, so B is not the latest: the badge stays.
assert((await row.locator("[data-update-available]").count()) === 1, "C is newer than B, so the row still offers an update", null);
await panel.locator("[data-source-report]").waitFor({ timeout: 10000 });
result.report = await panel.locator("[data-source-report]").innerText();
assert(/changed size/.test(result.report) && /40 × 20 × 10 mm → 40 × 20 × 25 mm/.test(result.report), "the panel says the part changed size", result.report);
const listed = await mcp.call("list_instance_versions", { document_id: asmDoc, instance: inst });
result.listed = { follows: listed.follows, update: listed.update_available, versions: listed.versions.map((v) => `${v.name}${v.current ? "*" : ""}${v.latest ? "^" : ""}`) };
assert(listed.follows === "version B" && listed.update_available === true && result.listed.versions.join(" ") === "C^ B* A", "MCP agrees: on B, C is the latest", result.listed);
await shot(page, "src-03-version-b");

step("6 Update to latest (C): the part is not in C, so nothing changes and the panel says why");
await panel.locator("[data-source-update]").click();
await panel.locator("[data-source-problem]").waitFor({ timeout: 30000 });
result.problem = await panel.locator("[data-source-problem]").innerText();
assert(/not in C/.test(result.problem) && /Nothing was changed/.test(result.problem), "a version without the part is refused with a reason", result.problem);
assert((await panel.getAttribute("data-source-version")) === vB.id && (await height()) === 25, "the instance still follows B", await panel.getAttribute("data-source-version"));
await shot(page, "src-04-missing-part");

step("7 Follow the workspace: the box follows it (40 mm)");
await panel.getByRole("button", { name: "Follow Workspace" }).click();
await waitUntil(async () => ((await height()) === 40 ? true : null), { timeout: 30000, message: "the block at the workspace (40 mm)" });
result.heightWorkspace = await height();
result.stateWorkspace = await panel.locator("[data-source-state]").innerText();
assert(/Following the workspace/.test(result.stateWorkspace) && (await panel.getAttribute("data-source-version")) === "workspace", "the panel says it follows the workspace", result.stateWorkspace);
await shot(page, "src-05-workspace");

step("8 MCP set_instance_version: a dry run to A resolves at 10 mm and changes nothing; C does not resolve");
const dry = await mcp.call("set_instance_version", { document_id: asmDoc, instance: inst, version: "A", dry_run: true });
result.dry = { status: dry.status, resolves: dry.resolves, size_after: dry.size_after, source: dry.source?.version };
assert(dry.status === "dry_run" && dry.resolves && dry.size_after[2] === 10 && dry.source.version === vA.id, "the dry run reports the PartRef at A and its size", result.dry);
const gone = await mcp.call("set_instance_version", { document_id: asmDoc, instance: inst, version: "C", dry_run: true }, { allowFail: true });
result.goneMcp = { ok: gone.ok, resolves: gone.resolves, reason: gone.reason };
assert(gone.ok === false && gone.resolves === false, "C does not resolve over MCP either", result.goneMcp);
await page.waitForTimeout(500);
assert((await height()) === 40, "nothing changed in the view", await height());

await mcp.close();
await finish(browser, result);
