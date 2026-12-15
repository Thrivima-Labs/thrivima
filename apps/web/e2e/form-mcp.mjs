// E2E (R7-E): form features built only through MCP, then opened in the app and checked against it.
//   1. Through MCP: a bottle with embossed text on its body and debossed text on its shoulder (a cone); a ribbed
//      motor mount (an L-bracket, motor bore and screw holes, two gussets from two section sketches, drafted ribs
//      on a housing floor from one sketch); a rib whose profile stops short of the part, refused with the gap
//      named; a coil; spring_properties for k = 2 N/mm, then a compression spring with ground ends from the
//      library's "spring for a rate" at exactly that rate.
//   2. In the app: each Component's feature tree and statuses are the agent's, and the server's part volumes
//      are the ones MCP reported; screenshots of each showcase.
// @e2e-modes: server
// Usage: node e2e/form-mcp.mjs [url] [outDir] [serverLog]
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { api, args, assert, finish, launch, shot, step } from "./lib/common.mjs";
import * as shell from "./lib/shell.mjs";
import * as ps from "./lib/partstudio.mjs";
import { connectMcp, tokenFor } from "./lib/mcp.mjs";

const { url, out } = args();
if (!(await shell.serverMode(url))) {
  console.log("form-mcp: skipped in local mode (the MCP server needs a Thrivima server)");
  process.exit(0);
}
process.env.E2E_SCRIPT_TIMEOUT_MS ??= "600000";
const result = {};
const { browser, page } = await launch({ viewport: { width: 1440, height: 900 } });

step("1 register, token, MCP");
const who = await shell.register(page, url);
const { token } = await tokenFor(url, who);
const mcp = await connectMcp(url, token);
const t0 = Date.now();

step("2 MCP: a bottle with embossed and debossed text");
const doc = (await mcp.call("create_document", { name: "Form features" })).document.id;
const on = (a = {}) => ({ document_id: doc, ...a });
const bottle = (await mcp.call("list_tabs", on())).tabs[0].id;
await mcp.call("rename_tab", on({ tab: bottle, name: "Bottle" }));
let sk = await mcp.call("create_sketch", on({ tab: bottle, plane: "plane:front", name: "Bottle profile", entities: [
  { type: "polyline", id: "p", points: [[0, 0], [30, 0], [30, 90], [12, 110], [12, 130], [0, 130]], closed: true, fixed: true },
] }));
await mcp.call("add_revolve", on({ tab: bottle, profiles: [sk.regions[0].ref], axis: "axis:z", name: "Body" }));
const cyl = (await mcp.call("find_faces", on({ tab: bottle, type: "cylinder" }))).faces[0].ref;
const cone = (await mcp.call("find_faces", on({ tab: bottle, type: "cone" }))).faces[0].ref;
const before = (await mcp.call("list_bodies", on({ tab: bottle }))).parts[0].volume_mm3;
const label = await mcp.call("add_wrap", on({ tab: bottle, source: "text", text: "Thrivima", size: 10, y: 45, face: [cyl], mode: "emboss", depth: 0.8, name: "Label" }));
assert(label.feature.status === "ok", "the label is embossed", JSON.stringify(label.feature));
const shoulder = await mcp.call("add_emboss", on({ tab: bottle, source: "text", text: "250 ml", size: 4, y: 100, face: [cone], mode: "deboss", depth: 0.4, name: "Volume mark" }));
assert(shoulder.feature.status === "ok", "the shoulder text is debossed on the cone", JSON.stringify(shoulder.feature));
const bottleParts = (await mcp.call("list_bodies", on({ tab: bottle }))).parts;
const raised = bottleParts[0].volume_mm3 - before;
assert(bottleParts.length === 1 && raised > 50 && raised < 400, "the text adds material to the one bottle part", `${raised} mm³`);
result.bottle = { volume_mm3: bottleParts[0].volume_mm3, text_mm3: raised };

step("3 MCP: a ribbed motor mount");
const mount = (await mcp.call("create_tab", on({ type: "part_studio", name: "Motor mount" }))).tab.id;
const m = (a) => on({ tab: mount, ...a });
sk = await mcp.call("create_sketch", m({ plane: "plane:front", name: "L section", entities: [
  { type: "polyline", id: "l", points: [[0, 0], [60, 0], [60, 5], [5, 5], [5, 55], [0, 55]], closed: true, fixed: true },
] }));
await mcp.call("add_extrude", m({ profiles: [sk.regions[0].ref], end: "symmetric", depth: 50, name: "Bracket" }));
sk = await mcp.call("create_sketch", m({ plane: "plane:right", name: "Motor holes", entities: [
  { type: "circle", id: "bore", center: [0, 32], diameter: 22, fixed: true },
  ...[[-15.5, 16.5], [15.5, 16.5], [-15.5, 47.5], [15.5, 47.5]].map((c, i) => ({ type: "circle", id: `s${i}`, center: c, diameter: 3.4, fixed: true })),
] }));
await mcp.call("add_extrude", m({ profiles: sk.regions.filter((r) => r.ref).map((r) => r.ref).slice(0, 5), operation: "remove", end: "through_all", name: "Motor bore and screws" }));
const solidBefore = (await mcp.call("list_bodies", m({}))).parts[0].volume_mm3;
const gusset = [];
for (const [i, off] of [[1, 22], [2, -22]]) {
  const plane = (await mcp.call("add_plane", m({ method: "offset", reference: ["plane:front"], offset: off, name: `Gusset plane ${i}` }))).feature.id;
  const g = await mcp.call("create_sketch", m({ plane: `feature:${plane}`, name: `Gusset ${i}`, entities: [{ type: "line", id: "g", from: [5, 45], to: [50, 5] }] }));
  gusset.push(`feature:${g.sketch.id}`);
}
const ribs = await mcp.call("add_rib", m({ profiles: gusset, thickness: 4, name: "Gussets" }));
assert(ribs.feature.status === "ok", "two gussets from two section sketches", JSON.stringify(ribs.feature));
// Floor ribs from one sketch, normal to its plane, drafted 1°.
const top = (await mcp.call("add_plane", m({ method: "offset", reference: ["plane:top"], offset: 20, name: "Rib plane" }))).feature.id;
const floor = await mcp.call("create_sketch", m({ plane: `feature:${top}`, name: "Floor ribs", entities: [
  { type: "line", id: "a", from: [20, -10], to: [55, -10] },
  { type: "line", id: "b", from: [20, 10], to: [55, 10] },
] }));
const floorRibs = await mcp.call("add_rib", m({ profiles: [`feature:${floor.sketch.id}`], thickness: 2, direction: "normal", extend: false, draft: 1, name: "Floor ribs" }));
assert(floorRibs.feature.status === "ok", "two drafted floor ribs from one sketch", JSON.stringify(floorRibs.feature));
const mountParts = (await mcp.call("list_bodies", m({}))).parts;
const gussetV = 2 * 0.5 * 45 * 40 * 4;
assert(mountParts.length === 1, "the ribs merge into the one bracket");
assert(mountParts[0].volume_mm3 > solidBefore + gussetV, "gussets and floor ribs add their material", `${mountParts[0].volume_mm3} vs ${solidBefore} + ${gussetV}`);
// A profile drawn short of the part, with Extend to part off, is refused and the gap is named.
const shortPlane = (await mcp.call("add_plane", m({ method: "offset", reference: ["plane:front"], offset: 0, name: "Mid plane" }))).feature.id;
const short = await mcp.call("create_sketch", m({ plane: `feature:${shortPlane}`, name: "Short gusset", entities: [{ type: "line", id: "g", from: [12, 40], to: [40, 12] }] }));
const refused = await mcp.call("add_rib", m({ profiles: [`sline:${short.sketch.id}:g`], thickness: 4, extend: false }), { allowFail: true });
assert(refused.ok === false && /mm from the part/.test(refused.error) && /Extend to part/.test(refused.error), "a short profile is refused with the gap named", refused.error);
result.mount = { volume_mm3: mountParts[0].volume_mm3, refused: refused.error.slice(0, 240) };

step("4 MCP: a coil, and a 2 N/mm compression spring with ground ends");
const springs = (await mcp.call("create_tab", on({ type: "part_studio", name: "Springs" }))).tab.id;
const s = (a) => on({ tab: springs, ...a });
const coil = await mcp.call("add_coil", s({ diameter: 20, turns: 5, pitch: 5, section: "circle", section_size: 2, name: "Coil" }));
assert(coil.feature.status === "ok" && coil.feature.properties?.turns === 5, "a coil in one step", JSON.stringify(coil.feature));
const props = await mcp.call("spring_properties", { wire_d: 1.2, mean_d: 10, rate: 2, free_length: 35 });
assert(Math.abs(props.properties.rate_n_per_mm - 2) < 1e-3, "spring_properties solves the coils for 2 N/mm", JSON.stringify(props.properties));
const lib = await mcp.call("insert_standard_part", s({ family: "compression-spring", custom: { rate: 2, wire_d: 1.2, mean_d: 10, free_length: 35 }, target: "part_studio" }));
const sp = await mcp.call("list_features", s({}));
const springRow = sp.features.find((f) => f.kind === "spring");
assert(springRow?.status === "ok", "the library spring builds", JSON.stringify(springRow));
assert(Math.abs(springRow.properties.rate_n_per_mm - 2) < 1e-3, "its kernel rate is 2 N/mm", JSON.stringify(springRow.properties));
assert(Math.abs(springRow.properties.solid_height_mm - props.properties.solid_height_mm) < 1e-3, "kernel and spring_properties agree on solid height");
const springParts = (await mcp.call("list_bodies", s({}))).parts;
const springPart = springParts.find((p) => /Compression spring/.test(p.name));
assert(springPart && Math.abs(springPart.size_mm[2] - 35) < 0.01, "ground flat to the 35 mm free length", JSON.stringify(springPart));
const coilPart = springParts.find((p) => p !== springPart);
const want = (Math.PI ** 2 * 4 * 20 * 5) / 4;
assert(Math.abs(coilPart.volume_mm3 - want) / want < 0.005, "coil volume π² d² D n / 4 within 0.5 %", `${coilPart.volume_mm3} vs ${want}`);
result.spring = { rate: springRow.properties.rate_n_per_mm, solid_mm: springRow.properties.solid_height_mm, coils: props.solved_active_coils, note: lib.note };
result.mcp = { calls: mcp.stats.calls, seconds: Math.round((Date.now() - t0) / 100) / 10 };

step("5 the app opens what the agent built");
await shell.openDocument(page, url, doc);
for (const [name, tab, n] of [["Bottle", bottle, 4], ["Motor mount", mount, 0], ["Springs", springs, 0]]) {
  await shell.openElementTab(page, name);
  await ps.bodies(page, { atLeast: 1, timeout: 60000 });
  await ps.waitIdle(page, { timeout: 60000 });
  const feats = (await mcp.call("list_features", on({ tab }))).features;
  const tree = await ps.treeFeatures(page);
  for (const f of feats) assert(tree.some((t) => t.includes(f.name)), `${name}: the tree shows ${f.name}`, JSON.stringify(tree));
  const st = await ps.status(page);
  assert(!/error|fail/i.test(st ?? ""), `${name}: the studio rebuilds clean`, st);
  // The server rebuild the app shows (cookie session), against what MCP reported.
  const regen = await api(page, "POST", `/documents/${doc}/branches/main/regenerate`, { tab_id: tab });
  if (regen?.bodies) {
    const mine = (await mcp.call("list_bodies", on({ tab }))).parts.map((p) => p.volume_mm3).sort();
    const app = regen.bodies.map((b) => b.volume ?? b.mass?.volume).sort();
    assert(mine.every((v, i) => Math.abs(v - app[i]) < 1e-3 * Math.max(1, v)), `${name}: the app's part volumes are MCP's`, `${mine} vs ${app}`);
  }
  await shot(page, `form-mcp-${name.toLowerCase().replace(/\s+/g, "-")}`);
  void n;
}
await mcp.close();
writeFileSync(join(out, "form-mcp.json"), JSON.stringify(result, null, 2));
await finish(browser, result);
