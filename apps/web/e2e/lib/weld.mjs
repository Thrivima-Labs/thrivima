// R7-C showcase parts built only through MCP (weldments and a design table), with the numbers they must
// produce, hand-computed (crates/gc-features/tests/weld.rs checks the same parts in the kernel).
//   - A 3D-printer frame of 2020 T-slot: 4 uprights × 400, 8 rails trimmed to the uprights (400 − 2 × 10 = 380),
//     4 corner brackets as gussets (30 × 30 × 3) and 4 end caps (20 × 20 × 3).
//   - A welded steel table of SHS 40×40×3: a mitred 800 × 500 apron, legs trimmed up to it (700 − 20 = 680), a
//     stretcher coped between two legs (800 − 2 × (20 − 6) = 772), fillet welds, the cut list on a drawing.
//   - A bracket with a five-row design table (a variable, a feature parameter, a suppression), CSV round trip.

export const A2020 = (() => {
  const slot = [[3.1, 10], [3.1, 8.2], [5.65, 8.2], [5.65, 6.4], [3, 3.75], [-3, 3.75], [-5.65, 6.4], [-5.65, 8.2], [-3.1, 8.2], [-3.1, 10]];
  let a = 0;
  for (let i = 0; i < slot.length; i++) {
    const [p, q] = [slot[i], slot[(i + 1) % slot.length]];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return 400 - 4 * Math.abs(a / 2) - Math.PI * 2.1 * 2.1;
})();
/** EN 10219 SHS 40×40×3: outside radius 2t, inside t. */
export const ASHS = 40 * 40 - 34 * 34 - (4 - Math.PI) * (36 - 9);

function sketch3d(points, lines) {
  return {
    points: Object.entries(points).map(([id, [x, y, z]]) => ({ id, x, y, z })),
    entities: lines.map(([id, a, b]) => ({ id, type: "line", points: [a, b] })),
    constraints: [],
  };
}

const near = (a, b, tol = 1e-3) => Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));

export async function printerFrame(mcp, assert) {
  const doc = (await mcp.call("create_document", { name: "Printer frame (MCP)" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  const pts = {};
  const lines = [];
  const c = [[0, 0], [400, 0], [400, 400], [0, 400]];
  c.forEach(([x, y], i) => Object.assign(pts, { [`b${i}`]: [x, y, 0], [`t${i}`]: [x, y, 400], [`l${i}`]: [x, y, 20], [`h${i}`]: [x, y, 380] }));
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    lines.push([`u${i}`, `b${i}`, `t${i}`], [`rl${i}`, `l${i}`, `l${j}`], [`rh${i}`, `h${i}`, `h${j}`]);
  }
  const s3 = (await mcp.call("add_sketch3d", on({ name: "Frame lines", geometry: sketch3d(pts, lines) }))).feature.id;
  const profiles = await mcp.call("list_profiles", on({ family: "2020" }));
  assert(profiles.families[0].profile === "2020", "list_profiles knows 2020");
  const ups = (await mcp.call("add_frame", on({ name: "Uprights", path: [0, 1, 2, 3].map((i) => `curve:${s3}:u${i}`), profile: "2020", corner: "none" }))).feature.id;
  const rails = (await mcp.call("add_frame", on({ name: "Rails", path: [0, 1, 2, 3].flatMap((i) => [`curve:${s3}:rl${i}`, `curve:${s3}:rh${i}`]), profile: "2020", corner: "none" }))).feature.id;
  const members = (await mcp.call("list_members", on())).members;
  assert(members.length === 12, `12 members, got ${members.length}`);
  // A member is named by its segment too.
  const byLine = (await mcp.call("list_members", on({ member: `curve:${s3}:rh2` }))).member;
  assert(byLine.ref === `body:${rails}.m5`, `rail by segment: ${byLine.ref}`);
  await mcp.call("add_trim_extend", on({ name: "Rails to uprights", members: [...Array(8).keys()].map((k) => `body:${rails}.m${k}`), bodies: [0, 1, 2, 3].map((k) => `body:${ups}.m${k}`) }));
  // Corner brackets: each bottom rail and the upright at its start.
  for (let i = 0; i < 4; i++) await mcp.call("add_gusset", on({ name: `Bracket ${i + 1}`, members: [`body:${rails}.m${2 * i}`, `body:${ups}.m${i}`], d1: 30, d2: 30, thickness: 3, chamfer: 0 }));
  await mcp.call("add_end_cap", on({ name: "Caps", faces: [0, 1, 2, 3].map((k) => `face:${ups}.m${k}.end`), thickness: 3 }));
  const cut = await mcp.call("cut_list", on());
  const rows = cut.rows.map((r) => [r.profile, r.length, r.quantity]);
  assert(JSON.stringify(rows) === JSON.stringify([["2020 extrusion", 400, 4], ["2020 extrusion", 380, 8], ["End cap", 20, 4], ["Gusset", 30, 4]]), `cut list ${JSON.stringify(rows)}`);
  const parts = (await mcp.call("list_bodies", on())).parts;
  const vol = (re) => parts.filter((p) => re.test(p.name)).map((p) => p.volume_mm3);
  for (const v of vol(/^Gusset/)) assert(near(v, 1350), `gusset ${v}`);
  for (const v of vol(/^End cap/)) assert(near(v, 1200), `cap ${v}`);
  const total = parts.reduce((n, p) => n + p.volume_mm3, 0);
  const want = A2020 * (4 * 400 + 8 * 380) + 4 * 1350 + 4 * 1200;
  assert(near(total, want, 1e-6), `frame volume ${total} vs ${want}`);
  return { doc, members: 12, parts: parts.length, volume_mm3: total, csv: cut.csv };
}

export async function weldedTable(mcp, assert) {
  const doc = (await mcp.call("create_document", { name: "Welded table (MCP)" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  const pts = {};
  const lines = [];
  [[0, 0], [800, 0], [800, 500], [0, 500]].forEach(([x, y], i) => Object.assign(pts, { [`a${i}`]: [x, y, 700], [`f${i}`]: [x, y, 0] }));
  for (let i = 0; i < 4; i++) lines.push([`ap${i}`, `a${i}`, `a${(i + 1) % 4}`], [`leg${i}`, `f${i}`, `a${i}`]);
  Object.assign(pts, { s0: [0, 0, 150], s1: [800, 0, 150] });
  lines.push(["st", "s0", "s1"]);
  const s3 = (await mcp.call("add_sketch3d", on({ name: "Table lines", geometry: sketch3d(pts, lines) }))).feature.id;
  const shs = { profile: "shs", shs_size: "40x40x3" };
  const apron = (await mcp.call("add_frame", on({ name: "Apron", path: [0, 1, 2, 3].map((i) => `curve:${s3}:ap${i}`), ...shs, corner: "miter" }))).feature.id;
  const legs = (await mcp.call("add_frame", on({ name: "Legs", path: [0, 1, 2, 3].map((i) => `curve:${s3}:leg${i}`), ...shs, corner: "none" }))).feature.id;
  const apronParts = [0, 1, 2, 3].map((k) => `body:${apron}.m${k}`);
  const legParts = [0, 1, 2, 3].map((k) => `body:${legs}.m${k}`);
  await mcp.call("add_trim_extend", on({ name: "Legs to apron", members: legParts, bodies: apronParts }));
  const st = (await mcp.call("add_frame", on({ name: "Stretcher", path: [`curve:${s3}:st`], ...shs, corner: "none" }))).feature.id;
  await mcp.call("add_trim_extend", on({ name: "Cope stretcher", members: [`body:${st}.m0`], type: "cope", bodies: [legParts[0], legParts[1]] }));
  await mcp.call("add_weld_bead", on({ name: "Welds", members: [...legParts, ...apronParts], size: 3 }));
  const cut = await mcp.call("cut_list", on());
  const rows = cut.rows.map((r) => [r.length, r.angles.join("/"), r.quantity]);
  assert(JSON.stringify(rows) === JSON.stringify([[840, "45/45", 2], [772, "0/0", 1], [680, "0/0", 4], [540, "45/45", 2]]), `table cut list ${JSON.stringify(rows)}`);
  assert(near(cut.totals.weld_length_mm, 336), `weld length ${cut.totals.weld_length_mm}`);
  const legVol = (await mcp.call("list_bodies", on())).parts.find((p) => p.id === `${legs}.m0`).volume_mm3;
  assert(near(legVol, ASHS * 680, 1e-6), `leg volume ${legVol}`);
  // The cut list on a drawing sheet.
  const drawing = (await mcp.call("create_drawing", on({ part_studio: (await mcp.call("list_tabs", on())).tabs[0].id, name: "Table drawing", auto_dimension: false }))).tab?.id;
  const table = await mcp.call("add_cut_list_table", on({ drawing: drawing ?? "Table drawing" }));
  assert(table.table.rows === 4, `drawing cut list rows ${table.table.rows}`);
  return { doc, weld_mm: cut.totals.weld_length_mm, rows: cut.rows.length, drawing };
}

export async function bracket(mcp, assert) {
  const doc = (await mcp.call("create_document", { name: "Bracket sizes (MCP)" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  await mcp.call("set_variable", on({ name: "t", value: 5 }));
  const sk = await mcp.call("create_sketch", on({ plane: "plane:top", name: "Outline", entities: [{ type: "rectangle", id: "p", center: [0, 0], width: 60, height: 40, fixed: true }, { type: "rectangle", id: "k", center: [0, 0], width: 10, height: 10, fixed: true }] }));
  const regions = sk.regions.map((r) => r.ref);
  await mcp.call("add_extrude", on({ name: "Plate", profiles: regions, depth: "t" }));
  await mcp.call("add_extrude", on({ name: "Pocket", profiles: [regions[regions.length - 1]], operation: "remove", depth: 2 }));
  const rows = { XS: { t: 3, "Pocket.depth": 1 }, S: { t: 4, "Pocket.depth": 1.5 }, M: { t: 5 }, L: { t: 6, "Pocket.depth": 3 }, XL: { t: 8, "Pocket.suppressed": "suppressed" } };
  const set = await mcp.call("set_design_table", on({ rows }));
  const want = { XS: 2400 * 3 - 100, S: 2400 * 4 - 150, M: 2400 * 5 - 200, L: 2400 * 6 - 300, XL: 2400 * 8 };
  for (const [name, v] of Object.entries(want)) assert(near(set.rebuilt[name].volume_mm3, v, 1e-9), `${name} rebuilt ${set.rebuilt[name].volume_mm3} vs ${v}`);
  for (const [name, v] of Object.entries(want)) {
    const a = await mcp.call("set_active_configuration", on({ name }));
    assert(near(a.volume_mm3, v, 1e-9), `${name} active ${a.volume_mm3} vs ${v}`);
    const listed = (await mcp.call("list_bodies", on())).parts.reduce((n, p) => n + p.volume_mm3, 0);
    assert(near(listed, v, 1e-9), `${name} list_bodies ${listed}`);
  }
  await mcp.call("set_active_configuration", on({ name: null }));
  // A bad cell names itself and saves nothing.
  const bad = await mcp.call("set_design_table", on({ rows: { M: { t: "5 deg" } } }), { allowFail: true });
  assert(bad.ok === false && bad.cell_errors?.[0]?.message.includes("unit mismatch"), `bad cell: ${JSON.stringify(bad).slice(0, 300)}`);
  // CSV round trip: export, delete every configuration, import, same table.
  const csv = (await mcp.call("export_design_table", on())).csv;
  await mcp.call("set_design_table", on({ rows: {}, replace: true }));
  assert((await mcp.call("get_design_table", on())).rows.length === 1, "only Default left");
  await mcp.call("import_design_table", on({ csv }));
  const again = (await mcp.call("export_design_table", on())).csv;
  assert(again === csv, `CSV round trip:\n${csv}\n---\n${again}`);
  return { doc, rows: Object.keys(want).length, csv };
}
