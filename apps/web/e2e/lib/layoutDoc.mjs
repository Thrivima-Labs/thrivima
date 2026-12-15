// The layout pass's document (docs/design/IA.md), built through MCP: an L-shaped shelf bracket made the way a person
// would make one, so the feature list has something to say about every stage. Base (profile, extrude), stiffening
// (a mid plane, a line, a rib), cuts (two screw holes), one sketch that feeds two features (a boss and the hole
// through it), and finishing (three fillets and a chamfer). `tabs` adds the other elements of the document.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { connectMcp, tokenFor } from "./mcp.mjs";
import * as shell from "./shell.mjs";

const near = (a, b, tol = 0.6) => Math.abs(a - b) <= tol;
const through = (e, x, z) => near(e.start_mm[0], x) && near(e.start_mm[2], z) && near(e.end_mm[0], x) && near(e.end_mm[2], z);

/** Builds the bracket in `tab` of `doc`; `call` is an MCP call. Returns feature ids by role. */
export async function buildLayoutBracket(call, doc, tab) {
  const on = (a = {}) => ({ document_id: doc, tab, ...a });
  const id = (r) => r.feature.id;
  // The front plane draws X across and Z up; the extrude runs to Y = -40.
  const profile = await call("create_sketch", on({ plane: "plane:front", name: "Bracket profile", entities: [{ type: "polyline", id: "p", points: [[0, 0], [70, 0], [70, 10], [10, 10], [10, 70], [0, 70]], closed: true, fixed: true }] }));
  const base = await call("add_extrude", on({ profiles: [profile.regions[0].ref], depth: 40, name: "Bracket" }));

  const mid = await call("add_plane", on({ method: "offset", reference: ["plane:front"], offset: 20, name: "Mid plane" }));
  const line = await call("create_sketch", on({ plane: `feature:${id(mid)}`, name: "Gusset line", entities: [{ type: "line", id: "g", from: [48, 10], to: [10, 40], fixed: true }] }));
  const rib = await call("add_rib", on({ profiles: [`sline:${id(line)}:g`], thickness: 6, name: "Gusset" }));

  const holes = await call("create_sketch", on({ plane: "plane:top", name: "Screw holes", entities: [0, 1].map((i) => ({ type: "circle", id: `h${i}`, center: [60, i ? -31 : -9], diameter: 5.5, fixed: true })) }));
  const screws = await call("add_extrude", on({ profiles: holes.regions.map((r) => r.ref), operation: "remove", end: "symmetric", depth: 200, name: "Screw holes" }));

  // One sketch, two features: the ring and the disc make the boss, the disc alone is cut through it.
  const hook = await call("create_sketch", on({ plane: "plane:right", name: "Hook mount", entities: [{ type: "circle", id: "o", center: [-20, 56], diameter: 18, fixed: true }, { type: "circle", id: "i", center: [-20, 56], diameter: 6, fixed: true }] }));
  const disc = hook.regions.find((r) => r.holes === 0).ref;
  const boss = await call("add_extrude", on({ profiles: hook.regions.map((r) => r.ref), operation: "add", depth: 6, flip: true, name: "Hook boss" }));
  const bore = await call("add_extrude", on({ profiles: [disc], operation: "remove", end: "symmetric", depth: 40, name: "Hook hole" }));

  const along = (await call("find_edges", on({ shape: "line", along: "y", limit: 80 }))).edges.filter((e) => near(e.length_mm, 40));
  const pick = (x, z) => {
    const e = along.find((c) => through(c, x, z));
    if (!e) throw new Error(`no 40 mm edge at x ${x}, z ${z}: ${JSON.stringify(along.map((c) => c.start_mm))}`);
    return e.ref;
  };
  const nose = await call("add_fillet", on({ edges: [pick(70, 10)], radius: 3, name: "Nose round" }));
  const top = await call("add_fillet", on({ edges: [pick(10, 70), pick(0, 70)], radius: 3, name: "Top round" }));
  const heel = await call("add_fillet", on({ edges: [pick(0, 0)], radius: 4, name: "Heel round" }));
  const rims = (await call("find_edges", on({ feature: id(screws), shape: "circle", limit: 20 }))).edges.filter((e) => near(e.start_mm[2], 10));
  const sink = await call("add_chamfer", on({ edges: rims.map((e) => e.ref), distance: 1, name: "Countersinks" }));

  return {
    profile: id(profile), base: id(base), mid: id(mid), line: id(line), rib: id(rib), holes: id(holes), screws: id(screws),
    hook: id(hook), boss: id(boss), bore: id(bore), nose: id(nose), top: id(top), heel: id(heel), sink: id(sink),
  };
}

/** A flat plate with two holes: the second Component of the document. */
async function buildPlate(call, doc, tab) {
  const on = (a = {}) => ({ document_id: doc, tab, ...a });
  const s = await call("create_sketch", on({ plane: "plane:top", name: "Plate outline", entities: [{ type: "polyline", id: "p", points: [[0, 0], [90, 0], [90, 50], [0, 50]], closed: true, fixed: true }] }));
  await call("add_extrude", on({ profiles: [s.regions[0].ref], depth: 4, name: "Plate" }));
  const h = await call("create_sketch", on({ plane: "plane:top", name: "Fixing holes", entities: [20, 70].map((x, i) => ({ type: "circle", id: `h${i}`, center: [x, 25], diameter: 5.5, fixed: true })) }));
  await call("add_extrude", on({ profiles: h.regions.map((r) => r.ref), operation: "remove", end: "symmetric", depth: 40, name: "Fixing holes" }));
}

/**
 * The other elements. `count` 6 gives Bracket, Wall plate, Shelf assembly, Bracket drawing, Parts list and
 * Manufacture; 12 adds six more of mixed kinds. Returns the tab ids by name.
 */
export async function buildLayoutTabs(call, doc, bracketTab, count = 6) {
  const on = (a = {}) => ({ document_id: doc, ...a });
  const made = { Bracket: bracketTab };
  const tab = async (type, name, extra = {}) => {
    const r = await call("create_tab", on({ type, name, ...extra }));
    made[name] = r.tab?.id ?? r.id ?? (await call("list_tabs", on())).tabs.find((t) => t.name === name)?.id;
    return made[name];
  };
  const plate = await tab("part_studio", "Wall plate");
  await buildPlate(call, doc, plate);
  const asm = await tab("assembly", "Shelf assembly");
  await call("insert_instance", on({ tab: asm, part_studio: plate, name: "Wall plate", fixed: true }));
  await call("insert_instance", on({ tab: asm, part_studio: bracketTab, name: "Bracket", placement: "beside" }));
  const drawing = await call("create_drawing", on({ part_studio: bracketTab, name: "Bracket drawing" }));
  made["Bracket drawing"] = drawing.tab?.id ?? drawing.drawing?.tab ?? drawing.document?.tab;
  const bom = await call("create_bom", on({ assembly: asm, name: "Parts list" }));
  made["Parts list"] = bom.tab?.id ?? bom.document?.tab;
  const cam = await call("create_setup", on({ part_tab: plate, name: "Plate, side 1" }));
  made.Manufacture = cam.tab?.id ?? cam.document?.tab;
  if (count > 6) {
    const board = await tab("part_studio", "Shelf board");
    const s = await call("create_sketch", on({ tab: board, plane: "plane:top", name: "Board outline", entities: [{ type: "polyline", id: "p", points: [[0, 0], [400, 0], [400, 160], [0, 160]], closed: true, fixed: true }] }));
    await call("add_extrude", on({ tab: board, profiles: [s.regions[0].ref], depth: 18, name: "Board" }));
    await tab("part_studio", "Screw cover");
    const d2 = await call("create_drawing", on({ part_studio: plate, name: "Wall plate drawing" }));
    made["Wall plate drawing"] = d2.tab?.id ?? d2.document?.tab;
    const scad = await tab("scad", "Spacer");
    await call("set_scad_source", on({ tab: scad, source: "difference() {\n  cylinder(h = 6, d = 12, $fn = 48);\n  translate([0, 0, -1]) cylinder(h = 8, d = 5.5, $fn = 32);\n}\n" }));
    const kit = await tab("assembly", "Wall kit");
    await call("insert_instance", on({ tab: kit, part_studio: board, name: "Shelf board", fixed: true }));
    const b2 = await call("create_bom", on({ assembly: kit, name: "Wall kit parts" }));
    made["Wall kit parts"] = b2.tab?.id ?? b2.document?.tab;
  }
  return made;
}

// ---------------------------------------------------------------- the documents every layout script shares

/**
 * The account and documents of the layout pass, made once and kept in `<out>/state.json`, so a "before" build and
 * the new one open the very same documents:
 *   six     the bracket and five more elements;        twelve  the same with twelve elements;
 *   failed  the bracket with two features broken;      empty   a new document, nothing in it;
 *   one     one sketch and one extrude.
 * Signs the page in either way.
 */
export async function ensureLayoutState(page, url, out) {
  const path = join(out, "state.json");
  if (existsSync(path)) {
    const state = JSON.parse(readFileSync(path, "utf8"));
    await page.goto(`${url}#/`);
    await page.evaluate(() => localStorage.setItem("graphicad.onboarded", "1")).catch(() => undefined);
    await shell.signIn(page, state.email, state.password);
    return state;
  }
  const who = await shell.register(page, url, { name: "Ada Lin", prefix: "layout" });
  const { token, session } = await tokenFor(url, who);
  const mcp = await connectMcp(url, token);
  const call = mcp.call;
  const rawOp = async (doc, op) => {
    const r = await fetch(new URL(`api/documents/${doc}/branches/main/ops`, url), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${session}` }, body: JSON.stringify({ op }) });
    if (!r.ok) throw new Error(`op ${op.op}: ${r.status} ${await r.text()}`);
  };
  const create = async (name) => {
    const doc = (await call("create_document", { name })).document.id;
    const tab = (await call("list_tabs", { document_id: doc })).tabs[0].id;
    await call("rename_tab", { document_id: doc, tab, name: "Bracket" });
    return { doc, tab };
  };
  const docs = {};
  for (const [key, name, count] of [["six", "Shelf bracket", 6], ["twelve", "Shelf kit", 12]]) {
    const d = await create(name);
    const ids = await buildLayoutBracket(call, d.doc, d.tab);
    const tabs = await buildLayoutTabs(call, d.doc, d.tab, count);
    await call("rename_tab", { document_id: d.doc, tab: tabs.Manufacture, name: "Manufacture" });
    // The twelve-element document has one failing fillet, so the strip has trouble to show: on the Component and on what draws from it.
    if (count > 6) await rawOp(d.doc, { op: "set_param", tab: d.tab, feature: ids.top, key: "radius", value: { t: "expr", v: "30 mm" } });
    docs[key] = { ...d, ids, tabs };
  }
  {
    // Saved through the document's own ops: the MCP tools refuse a change that breaks a feature.
    const d = await create("Shelf bracket, broken");
    const ids = await buildLayoutBracket(call, d.doc, d.tab);
    await rawOp(d.doc, { op: "set_param", tab: d.tab, feature: ids.top, key: "radius", value: { t: "expr", v: "30 mm" } });
    await rawOp(d.doc, { op: "set_param", tab: d.tab, feature: ids.screws, key: "profiles", value: { t: "refs", v: [`region:${ids.holes}:gone`] } });
    docs.failed = { ...d, ids };
  }
  {
    const d = await create("Untitled document");
    await call("rename_tab", { document_id: d.doc, tab: d.tab, name: "Component 1" });
    docs.empty = d;
  }
  {
    const d = await create("First part");
    await call("rename_tab", { document_id: d.doc, tab: d.tab, name: "Component 1" });
    const on = (a = {}) => ({ document_id: d.doc, tab: d.tab, ...a });
    const s = await call("create_sketch", on({ plane: "plane:top", name: "Sketch 1", entities: [{ type: "polyline", id: "p", points: [[0, 0], [60, 0], [60, 40], [0, 40]], closed: true, fixed: true }] }));
    await call("add_extrude", on({ profiles: [s.regions[0].ref], depth: 12, name: "Extrude 1" }));
    docs.one = { ...d, sketch: s.feature.id };
  }
  await mcp.close();
  const state = { ...who, docs };
  writeFileSync(path, JSON.stringify(state, null, 2));
  return state;
}
