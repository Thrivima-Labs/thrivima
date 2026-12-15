// R7-F showcase, built only through MCP tools: four Components that prove the analysis tools and 3D PMI.
//   Moulded box: a 40 × 30 × 20 block drafted 1° with an undrafted 10 × 10 × 8 boss (its walls are 0°).
//   Filleted block: 40 × 30 × 20 with an r 3 fillet (curvature min radius = 3).
//   Zebra pair: a line into a tangent arc (G1) beside a line into a spline whose first three poles are on the line (G2).
//   Bracket: 60 × 40 × 10 with two ⌀6 holes, an auto-dimensioned GD&T scheme plus finish and note, exported to AP242.
// Returns what the e2e scripts check in the app.

const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

export async function buildShowcase(mcp, check) {
  const doc = (await mcp.call("create_document", { name: "R7-F analysis and MBD" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  const tabs = (await mcp.call("list_tabs", on())).tabs;
  const box = tabs[0].id;
  await mcp.call("rename_tab", on({ tab: box, name: "Moulded box" }));
  const fil = (await mcp.call("create_tab", on({ type: "part_studio", name: "Filleted block" }))).tab.id;
  const zeb = (await mcp.call("create_tab", on({ type: "part_studio", name: "Zebra pair" }))).tab.id;
  const brk = (await mcp.call("create_tab", on({ type: "part_studio", name: "Bracket" }))).tab.id;
  const out = { doc, tabs: { box, fil, zeb, brk } };

  // ---- Moulded box
  let sk = await mcp.call("create_sketch", on({ tab: box, plane: "plane:top", entities: [{ type: "rectangle", id: "r", corner: [0, 0], width: 40, height: 30, fixed: true }] }));
  await mcp.call("add_extrude", on({ tab: box, profiles: [sk.regions[0].ref], depth: 20, draft: "1 deg", name: "Drafted block" }));
  const top = (await mcp.call("find_faces", on({ tab: box, facing: "+Z", sort: "+Z", limit: 1 }))).faces[0];
  sk = await mcp.call("create_sketch", on({ tab: box, plane: top.ref, entities: [{ type: "rectangle", id: "b", center: top.sketch_center, width: 10, height: 10, fixed: true }] }));
  await mcp.call("add_extrude", on({ tab: box, profiles: [sk.regions[0].ref], depth: 8, operation: "add", name: "Boss" }));
  const draft = await mcp.call("draft_analysis", on({ tab: box, direction: "plane:top", min_angle_deg: 1 }));
  out.draft = draft;
  const faces = draft.bodies[0].faces;
  const walls = faces.filter((f) => f.class === "requires_draft");
  check(walls.length === 4 && walls.every((f) => Math.abs(f.max_deg) < 1e-3 && Math.abs(f.min_deg) < 1e-3), "draft: the boss's four 0° walls need draft", walls);
  const drafted = faces.filter((f) => f.class === "positive" && near(f.min_deg, 1, 1e-3));
  check(drafted.length === 4, "draft: the four 1° walls pass at exactly 1°", faces);
  check(draft.summary.undercut_faces === 0, "draft: no undercut", draft.summary);

  // ---- Filleted block
  sk = await mcp.call("create_sketch", on({ tab: fil, plane: "plane:top", entities: [{ type: "rectangle", id: "r", corner: [0, 0], width: 40, height: 30, fixed: true }] }));
  await mcp.call("add_extrude", on({ tab: fil, profiles: [sk.regions[0].ref], depth: 20, name: "Block" }));
  const ftop = (await mcp.call("find_faces", on({ tab: fil, facing: "+Z", sort: "+Z", limit: 1 }))).faces[0].ref;
  const edges = (await mcp.call("find_edges", on({ tab: fil, face: ftop, along: "x" }))).edges;
  const front = edges.sort((a, b) => (a.start_mm?.[1] ?? a.mid_mm?.[1] ?? 0) - (b.start_mm?.[1] ?? b.mid_mm?.[1] ?? 0))[0];
  await mcp.call("add_fillet", on({ tab: fil, edges: [front.ref], radius: 3, name: "Fillet r3" }));
  const curv = await mcp.call("curvature_analysis", on({ tab: fil }));
  out.curvature = curv;
  check(near(curv.bodies[0].min_radius_mm, 3, 1e-6) && curv.bodies[0].min_radius_convex === true, "curvature: min radius = the fillet's 3 mm, convex", curv.bodies[0].min_radius_mm);

  // ---- Zebra pair: G1 at y 0..6, G2 at y 20..28
  const lines = (pts, idp) => pts.slice(0, -1).map((p, i) => ({ type: "line", id: `${idp}${i}`, from: p, to: pts[i + 1], fixed: true }));
  sk = await mcp.call("create_sketch", on({
    tab: zeb, plane: "plane:top",
    entities: [
      { type: "line", id: "a0", from: [0, 0], to: [10, 0], fixed: true },
      { type: "arc", id: "arc", center: [10, 6], radius: 6, start_angle: -90, end_angle: 0, fixed: true },
      ...lines([[16, 6], [0, 6], [0, 0]], "a"),
    ].map((e, i) => (i >= 2 ? { ...e, id: `a${i}` } : e)),
    constraints: [{ type: "coincident", a: "a0.end", b: "arc.start" }, { type: "coincident", a: "arc.end", b: "a2.start" }, { type: "coincident", a: "a2.end", b: "a3.start" }, { type: "coincident", a: "a3.end", b: "a0.start" }],
  }));
  await mcp.call("add_extrude", on({ tab: zeb, profiles: [sk.regions[0].ref], depth: 10, name: "G1 blend" }));
  sk = await mcp.call("create_sketch", on({
    tab: zeb, plane: "plane:top",
    entities: [
      { type: "line", id: "b0", from: [0, 20], to: [10, 20], fixed: true },
      { type: "spline", id: "sp", points: [[10, 20], [12, 20], [14, 20], [16, 23], [16, 28]], through: false, fixed: true },
      { type: "line", id: "b2", from: [16, 28], to: [0, 28], fixed: true },
      { type: "line", id: "b3", from: [0, 28], to: [0, 20], fixed: true },
    ],
    constraints: [{ type: "coincident", a: "b0.end", b: "sp.start" }, { type: "coincident", a: "sp.end", b: "b2.start" }, { type: "coincident", a: "b2.end", b: "b3.start" }, { type: "coincident", a: "b3.end", b: "b0.start" }],
  }));
  await mcp.call("add_extrude", on({ tab: zeb, profiles: [sk.regions[0].ref], depth: 10, name: "G2 blend", operation: "new" }));
  const zEdges = (await mcp.call("find_edges", on({ tab: zeb, along: "z", limit: 100 }))).edges;
  const at = (x, y) => zEdges.find((e) => { const p = e.start_mm ?? e.mid_mm; return p && near(p[0], x, 1e-3) && near(p[1], y, 1e-3); });
  const g1Edge = at(10, 0), g2Edge = at(10, 20);
  check(!!g1Edge && !!g2Edge, "continuity: found the blend edges", zEdges.slice(0, 4));
  const g1 = await mcp.call("edge_continuity", on({ tab: zeb, edge: g1Edge.ref }));
  const g2 = await mcp.call("edge_continuity", on({ tab: zeb, edge: g2Edge.ref }));
  out.continuity = { g1, g2 };
  check(g1.class === "G1" && g2.class === "G2", "continuity: arc blend G1, spline blend G2", { g1: g1.class, g2: g2.class });

  // ---- Bracket with GD&T
  sk = await mcp.call("create_sketch", on({ tab: brk, plane: "plane:top", entities: [
    { type: "rectangle", id: "plate", corner: [0, 0], width: 60, height: 40, fixed: true },
    { type: "circle", id: "h1", center: [15, 20], diameter: 6, fixed: true },
    { type: "circle", id: "h2", center: [45, 20], diameter: 6, fixed: true },
  ] }));
  await mcp.call("add_extrude", on({ tab: brk, profiles: [sk.regions[0].ref], depth: 10, name: "Plate" }));
  const proposal = await mcp.call("auto_pmi", on({ tab: brk }));
  check(proposal.proposals.filter((p) => p.item.type === "datum").length === 3, "auto_pmi: three datums proposed", proposal.proposals.map((p) => p.reason));
  const applied = await mcp.call("auto_pmi", on({ tab: brk, apply: true }));
  const topB = (await mcp.call("find_faces", on({ tab: brk, facing: "+Z", sort: "+Z", limit: 1 }))).faces[0].ref;
  await mcp.call("add_pmi", on({ tab: brk, type: "surface_finish", refs: topB, ra: 1.6 }));
  await mcp.call("add_pmi", on({ tab: brk, type: "note", text: "Break sharp edges 0.2", position: [60, 45, 10] }));
  const list = await mcp.call("list_pmi", on({ tab: brk }));
  out.pmi = list;
  check(list.items.length === applied.added.length + 2 && list.errors === 0, "list_pmi: every item checks against the model", list.items.map((i) => `${i.status} ${i.description}`));
  const size = list.items.filter((i) => i.dim === "linear").map((i) => i.measured).sort((a, b) => a - b);
  check(JSON.stringify(size) === "[10,40,60]", "auto_pmi: overall size 10 × 40 × 60", size);
  await mcp.call("capture_pmi_view", on({ tab: brk, name: "Iso" }));
  return { ...out, on };
}
