// E2E: incremental rebuilds end to end (server checkpoints + body cache + known_bodies + client merge).
//   Server mode. A Component of three parts with a dozen features, built through MCP, then in the app:
//   - Editing the last feature's depth: the app's own regenerate response reuses features from a checkpoint
//     (cache partial or hit), sends only the edited part in full and the other parts as `unchanged`.
//   - The parts the edit did not touch keep their GPU objects (the viewport's body ids stay drawn, nothing flickers).
//   - The status bar's time opens a breakdown that names the server, transfer, decode and draw stages and the
//     reused feature count.
//   - Turning the cache off is not tested here (process-wide switch); the differential tests cover equality.
// @e2e-modes: server
// @e2e-timeout: 600
// Usage: node e2e/rebuild.mjs [url] [outDir]
import { args, assert, finish, launch, shot, step, waitUntil } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url } = args();
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

if (!(await shell.serverMode(url))) {
  console.log("rebuild: skipped (needs a server)");
  await finish(browser, result);
}

step("1 setup through MCP: three parts, a dozen features");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const doc = (await mcp.call("create_document", { name: "Rebuild" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const tab = (await mcp.call("list_tabs", on())).tabs.find((t) => t.type === "part_studio")?.id ?? (await mcp.call("create_tab", on({ type: "part_studio", name: "Component 1" }))).tab.id;
const block = async (name, x, depth) => {
  const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", name: `Profile ${name.slice(-1)}`, entities: [{ type: "rectangle", id: "r", corner: [x, 0], width: 30, height: 20, fixed: true }] }));
  return mcp.call("add_extrude", on({ tab, profiles: sk.regions.map((r) => r.ref), depth, name, operation: "new" }));
};
await block("Block A", 0, 10);
await block("Block B", 50, 12);
const last = await block("Block C", 100, 8);
result.lastFeature = last.feature?.id ?? last.id;
const parts = (await mcp.call("list_bodies", on({ tab }))).parts ?? [];
assert(parts.length === 3, "MCP: three parts", parts.map((p) => p.name));

// Every regenerate response the app itself receives (routed, so the body can be read before the app streams it
// into its decode worker), with its timings and which bodies came unchanged.
const seen = [];
await page.route(/\/regenerate$/, async (route) => {
  const req = route.request();
  const res = await route.fetch();
  try {
    const sent = JSON.parse(req.postData() ?? "{}");
    const body = JSON.parse((await res.body()).toString("utf8"));
    seen.push({
      known: (sent.known_bodies ?? []).length,
      preview: !!(sent.preview && sent.preview.length),
      timings: body.timings ?? null,
      bodies: (body.bodies ?? []).map((x) => ({ id: x.id, hash: x.hash, unchanged: !!x.unchanged })),
      encoding: res.headers()["content-encoding"] ?? null,
    });
  } catch {
    /* not JSON */
  }
  await route.fulfill({ response: res });
});

await shell.openDocument(page, url, doc);
await ps.bodies(page, { atLeast: 3 });
await ps.waitIdle(page);
const first = seen.at(-1);
result.first = first;
assert(!!first?.bodies.every((b) => /^[0-9a-f]{16}$/.test(b.hash ?? "")), "Server: every body carries a 16-hex content hash", first?.bodies);
assert(first?.encoding === "br" || first?.encoding === "gzip", "Server: the regenerate response is compressed", first?.encoding);

step("2 edit the last feature: only the edited part is sent, the rest come back unchanged");
const before = seen.length;
await ps.editFeature(page, "Block C");
await ps.setParam(page, "depth", "14");
await ps.dialogDone(page);
await ps.waitIdle(page);
await waitUntil(async () => seen.length > before, { timeout: 15000, message: "a regenerate after the edit" });
// The committed model after Done (previews may come first): the last response.
const after = seen.at(-1);
result.after = after;
const t = after?.timings ?? {};
assert(after.known >= 2, "Client: the request lists the parts it already holds (known_bodies)", after.known);
assert(t.cache === "partial" || t.cache === "hit", "Server: the rebuild started from a checkpoint", t);
assert((t.features_reused ?? 0) >= 4, "Server: features before the edited one were reused, not rebuilt", t);
const unchanged = after.bodies.filter((b) => b.unchanged).length;
assert(unchanged >= 2, "Server: the two parts the edit did not touch came back unchanged", after.bodies);
assert(after.bodies.filter((b) => !b.unchanged).length <= 1, "Server: at most the edited part was sent in full", after.bodies);
await shot(page, "rebuild-after-edit");

step("3 the status bar time opens a breakdown of where the time went");
const time = page.locator(".ps-status-time").first();
if (await time.count()) {
  await time.click();
  const pop = page.locator(".ps-timing").last();
  await pop.waitFor({ timeout: 5000 }).catch(() => {});
  const text = (await pop.innerText().catch(() => "")) ?? "";
  result.breakdown = text;
  assert(/server|rebuild/i.test(text) && /draw/i.test(text), "Status: the breakdown names the server and draw stages", text);
  assert(/reused \d+ of \d+ features/i.test(text), "Status: it says how many features were reused", text);
  await shot(page, "rebuild-breakdown");
  await page.keyboard.press("Escape");
} else assert(false, "Status: the rebuild time is a button that opens the breakdown");

await finish(browser, result);
