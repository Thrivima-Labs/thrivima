// E2E (R7-H): the hosted MCP endpoint. An MCP client with only a URL and a personal access token builds a part
// on the server, and the app opens it as built.
//   1. The official SDK's Streamable HTTP client connects to <url>/api/mcp with a gcp_ token; its tool list equals
//      the stdio server's (graphicad-mcp spawned locally), tool for tool.
//   2. Through /api/mcp only: a domed disc (R7-D) and a sheet-metal lid with four flanges (R7-B), volumes checked by
//      hand (dome: πr²t + πh(3r² + h²)/6) and every feature ok.
//   3. In the app: both tabs show the agent's feature tree, the app's rebuild has the agent's volumes, the tool calls
//      are in the org's audit log with the user and tool.
//   4. Refusals: a second user without access cannot see the document (not listed, get_document fails), a viewer
//      cannot change it, a bad token is refused at connect, and a revoked token stops working at once.
// @e2e-modes: server
// Usage: node e2e/mcp-remote.mjs [url] [outDir]
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, connectRemoteMcp, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
void out;
if (!(await shell.serverMode(url))) {
  console.log("mcp-remote: skipped in local mode (the hosted MCP endpoint is part of a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });
const near = (a, b, rel) => Math.abs(a - b) <= rel * Math.abs(b);

/** Register through the API (the page stays signed in as the first user) and return a token. */
async function otherUser(prefix) {
  const who = { name: prefix, email: `${prefix}${Date.now()}${Math.floor(Math.random() * 1e4)}@example.com`, password: "correct horse battery" };
  const r = await fetch(new URL("api/auth/register", url), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(who) });
  if (!r.ok) throw new Error(`register ${prefix}: ${r.status}`);
  return { who, ...(await tokenFor(url, who)) };
}

step("1 register, token, connect to /api/mcp; the tool list is the stdio server's");
const owner = await shell.register(page, url);
const { token } = await tokenFor(url, owner);
const t0 = Date.now();
const mcp = await connectRemoteMcp(url, token);
result.connectMs = Date.now() - t0;
assert(/^[0-9a-f-]{36}$/.test(mcp.session() ?? ""), "the endpoint gives the client an Mcp-Session-Id", mcp.session());
const remoteTools = await mcp.tools();
const stdio = await connectMcp(url, token);
const stdioTools = await stdio.tools();
await stdio.close();
result.tools = { remote: remoteTools.length, stdio: stdioTools.length };
assert(remoteTools.length > 150 && remoteTools.length === stdioTools.length, "as many tools over /api/mcp as over stdio", result.tools);
assert(JSON.stringify(remoteTools) === JSON.stringify(stdioTools), "the same tools, schemas and annotations on both paths", remoteTools.map((t) => t.name).filter((n, i) => n !== stdioTools[i]?.name));

step("2 build through /api/mcp: a domed disc and a sheet-metal lid");
const t1 = Date.now();
const doc = (await mcp.call("create_document", { name: "Remote MCP showcase" })).document.id;
const on = (tab, a = {}) => ({ document_id: doc, tab, ...a });
const volume = async (tab) => (await mcp.call("list_bodies", on(tab))).parts.reduce((s, p) => s + (p.volume_mm3 ?? 0), 0);
const dome = (await mcp.call("create_tab", { document_id: doc, type: "part_studio", name: "Domed disc" })).tab.id;
const disc = await mcp.call("create_sketch", on(dome, { plane: "plane:top", entities: [{ type: "circle", id: "c", center: [0, 0], diameter: 40, fixed: true }] }));
await mcp.call("add_extrude", on(dome, { profiles: [disc.regions[0].ref], depth: 5, name: "Disc" }));
const top = (await mcp.call("find_faces", on(dome, { facing: "+Z", type: "plane", limit: 1 }))).faces[0].ref;
await mcp.call("add_dome", on(dome, { face: [top], height: 10, name: "Dome" }));
const lid = (await mcp.call("create_tab", { document_id: doc, type: "part_studio", name: "Lid" })).tab.id;
const rect = await mcp.call("create_sketch", on(lid, { plane: "plane:top", entities: [{ type: "rectangle", id: "r", center: [0, 0], width: 120, height: 80, fixed: true }] }));
const base = await mcp.call("add_sheet_metal", on(lid, { profiles: [rect.regions[0].ref], thickness: 1.5, bend_radius: 1.5, name: "Lid base" }));
await mcp.call("add_flange", on(lid, { edges: [`face:${base.feature.id}.end`], length: 15, name: "Flanges" }));
const sheet = (await mcp.call("sheet_metal_info", on(lid))).parts[0];
result.mcp = { calls: mcp.stats.calls, seconds: +((Date.now() - t1) / 1000).toFixed(1) };
result.dome = { volume: await volume(dome), expected: Math.PI * 400 * 5 + (Math.PI * 10 * (3 * 400 + 100)) / 6 };
result.lid = { volume: await volume(lid), bends: sheet.bends.length, flat: sheet.flat.size_mm };
assert(near(result.dome.volume, result.dome.expected, 1e-4), "dome volume = πr²t + πh(3r² + h²)/6", result.dome);
assert(sheet.bends.length === 4 && sheet.bends.every((b) => b.angle_deg === 90), "the lid has four 90° bends", sheet.bends);
const trees = {};
for (const [tab, name] of [[dome, "Domed disc"], [lid, "Lid"]]) {
  trees[name] = (await mcp.call("list_features", on(tab))).features;
  assert(trees[name].every((f) => f.status === "ok"), `every ${name} feature rebuilds`, trees[name]);
}
result.trees = Object.fromEntries(Object.entries(trees).map(([k, v]) => [k, v.map((f) => f.name)]));

step("3 the app opens the document as the agent built it");
await shell.openDocument(page, url, doc);
await shell.waitLive(page).catch(() => {});
const tabs = (await api(page, "GET", `/documents/${doc}/branches/main`)).doc.tabs;
for (const [tabId, name] of [[dome, "Domed disc"], [lid, "Lid"]]) {
  await shell.openElementTab(page, name);
  await ps.bodies(page, { atLeast: 1, timeout: 60000 });
  const names = await ps.treeFeatures(page);
  for (const f of trees[name]) assert(names.includes(f.name), `the ${name} tree shows ${f.name}`, names);
  assert(!/error/i.test(await ps.status(page)), `${name}: the status bar has no errors`, await ps.status(page));
  const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: tabId });
  const appVolume = regen.bodies.reduce((s, b) => s + (b.mass?.volume ?? 0), 0);
  const agent = name === "Lid" ? result.lid.volume : result.dome.volume;
  assert(tabs[tabId] && near(appVolume, agent, 1e-6), `${name}: the app's rebuild has the agent's volume`, { app: appVolume, agent });
  await shot(page, `mcp-remote-${name === "Lid" ? "lid" : "dome"}`);
}
const me = await api(page, "GET", "/auth/me");
const audit = await api(page, "GET", `/orgs/${me.orgs[0].id}/audit?action=mcp.tool_call&limit=500`);
const rows = (Array.isArray(audit) ? audit : audit.entries ?? audit.items ?? []).filter((e) => e.action === "mcp.tool_call");
result.auditRows = rows.length;
assert(rows.length >= 10 && rows.some((e) => (e.details?.tool ?? JSON.parse(e.details ?? "{}").tool) === "add_dome"), "the org's audit log has the tool calls, by tool", rows.slice(0, 3));

step("4 refusals: no access, viewer, bad and revoked tokens");
const stranger = await otherUser("stranger");
const theirs = await connectRemoteMcp(url, stranger.token);
const listed = (await theirs.call("list_documents", {})).documents.map((d) => d.id);
assert(!listed.includes(doc), "the document is not listed for a user without access", listed);
const peek = await theirs.call("get_document", { document_id: doc }, { allowFail: true });
assert(peek.ok === false && /not found|404/i.test(peek.error), "get_document is refused for a user without access", peek.error);
const write = await theirs.call("set_variable", { document_id: doc, name: "w", value: 5 }, { allowFail: true });
assert(write.ok === false, "a user without access cannot change it", write.error);
await theirs.close();

const viewer = await otherUser("viewer");
await api(page, "PUT", `/documents/${doc}/permissions`, { email: viewer.who.email, role: "viewer" });
const vm = await connectRemoteMcp(url, viewer.token);
const seen = await vm.call("list_features", { document_id: doc, tab: dome });
assert(seen.ok && seen.features.length === trees["Domed disc"].length, "a viewer can read the tree", seen.features?.length);
const vw = await vm.call("set_variable", { document_id: doc, name: "w", value: 5 }, { allowFail: true });
assert(vw.ok === false && /viewer/i.test(vw.error), "a viewer cannot change the document", vw.error);
await vm.close();
const headAfter = await api(page, "GET", `/documents/${doc}/branches/main`);
assert(!headAfter.doc.variables?.w, "nothing the refused users tried was saved", headAfter.doc.variables);

let refused = null;
try {
  await connectRemoteMcp(url, "gcp_not_a_token");
} catch (e) {
  refused = String(e?.message ?? e);
}
assert(refused && /401|unauthori[sz]ed|invalid/i.test(refused), "a bad token is refused at connect", refused);

const tokens = await (await fetch(new URL("api/auth/tokens", url), { headers: { authorization: `Bearer ${viewer.session}` } })).json();
const late = await connectRemoteMcp(url, viewer.token);
await fetch(new URL(`api/auth/tokens/${tokens[0].id}`, url), { method: "DELETE", headers: { authorization: `Bearer ${viewer.session}` } });
let revoked = null;
try {
  await late.call("list_documents", {});
} catch (e) {
  revoked = String(e?.message ?? e);
}
assert(revoked && /401|unauthori[sz]ed|invalid/i.test(revoked), "a revoked token stops working mid-session", revoked);

await mcp.close();
await finish(browser, result);
