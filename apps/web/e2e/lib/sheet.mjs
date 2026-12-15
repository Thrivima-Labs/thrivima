// R7-B: the sheet-metal showcase parts, built only through MCP tools (the agent's view of the product).
// Shared by e2e/sheet-mcp.mjs (server mode) and the UI comparison in e2e/sheet.mjs.

/** NEMA 17 motor bracket in 2 mm aluminium 5052: a stiffening lip (edge flange), a sketched bend with two holes across it. */
export async function buildBracket(mcp, doc, tab) {
  const on = (a = {}) => ({ document_id: doc, ...(tab ? { tab } : {}), ...a });
  const nema = [[-15.5, -15.5], [15.5, -15.5], [15.5, 15.5], [-15.5, 15.5]];
  const sk = await mcp.call("create_sketch", on({ plane: "plane:top", name: "Bracket flat", entities: [
    { type: "rectangle", id: "plate", corner: [0, 0], width: 60, height: 100, fixed: true },
    { type: "circle", id: "boss", center: [30, 70], diameter: 22.5, fixed: true },
    ...nema.map(([dx, dy], i) => ({ type: "circle", id: `m${i}`, center: [30 + dx, 70 + dy], diameter: 3.4, fixed: true })),
    { type: "circle", id: "foot1", center: [15, 15], diameter: 5.5, fixed: true },
    { type: "circle", id: "foot2", center: [45, 15], diameter: 5.5, fixed: true },
    // Across the bend line (y = 40): they fold with the bend.
    { type: "circle", id: "x1", center: [20, 40], diameter: 6, fixed: true },
    { type: "circle", id: "x2", center: [40, 40], diameter: 6, fixed: true },
  ] }));
  const base = await mcp.call("add_sheet_metal", on({ name: "Bracket", profiles: [sk.regions[0].ref], material: "aluminium_5052", thickness: 2, bend_radius: 2, k_factor: 0.43 }));
  const baseId = base.feature.id;
  let info = await mcp.call("sheet_metal_info", on());
  const lipEdge = info.parts[0].flange_edges.find((e) => e.side === "a" && e.outline && Math.abs(e.mid_mm[1] - 100) < 1e-6);
  if (!lipEdge) throw new Error(`no top edge at y = 100: ${JSON.stringify(info.parts[0].flange_edges)}`);
  const lip = await mcp.call("add_flange", on({ name: "Stiffening lip", edges: [lipEdge.ref], length: 12, position: "material_inside" }));
  const line = await mcp.call("create_sketch", on({ plane: `face:${baseId}.end`, name: "Bend line", entities: [{ type: "line", id: "bl", from: [-5, 40], to: [65, 40], fixed: true }] }));
  const lineRef = `sline:${line.sketch.id}:bl`;
  const bend = await mcp.call("add_sketched_bend", on({ name: "Foot bend", line: lineRef, angle: 90, position: "centerline" }));
  info = await mcp.call("sheet_metal_info", on());
  return { base: baseId, lip: lip.feature.id, bend: bend.feature.id, info: info.parts[0] };
}

/** Electronics enclosure lid in 16 ga mild steel: four flanges down with round corner reliefs, closed hems on the long sides, vents and screw holes. */
export async function buildLid(mcp, doc, tab) {
  const on = (a = {}) => ({ document_id: doc, ...(tab ? { tab } : {}), ...a });
  const sk = await mcp.call("create_sketch", on({ plane: "plane:top", name: "Lid flat", entities: [
    { type: "rectangle", id: "lid", corner: [0, 0], width: 120, height: 80, fixed: true },
    ...[[10, 10], [110, 10], [110, 70], [10, 70]].map((c, i) => ({ type: "circle", id: `s${i}`, center: c, diameter: 3.4, fixed: true })),
    ...[30, 40, 50].map((y, i) => ({ type: "slot", id: `v${i}`, center: [60, y], length: 50, width: 4, fixed: true })),
  ] }));
  const base = await mcp.call("add_sheet_metal", on({ name: "Lid", profiles: [sk.regions[0].ref], material: "mild_steel", gauge: "16", corner_relief: "round" }));
  const baseId = base.feature.id;
  let info = await mcp.call("sheet_metal_info", on());
  const top = info.parts[0].flange_edges.filter((e) => e.side === "a" && e.outline);
  if (top.length !== 4) throw new Error(`expected the lid's 4 top edges: ${JSON.stringify(top)}`);
  const walls = await mcp.call("add_flange", on({ name: "Walls", edges: top.map((e) => e.ref), length: 15, flip: true, corner: "open" }));
  info = await mcp.call("sheet_metal_info", on());
  // The long walls' bottom edges on their inner faces: the hems fold inwards.
  const tips = info.parts[0].flange_edges.filter((e) => e.side === "flange" && e.outline && e.mid_mm[2] < -10 && Math.abs(e.along[0]) > 0.99);
  const inner = tips.filter((e) => (e.mid_mm[1] > 40 ? e.mid_mm[1] < 79 : e.mid_mm[1] > 1));
  if (inner.length !== 2) throw new Error(`expected two inner tip edges: ${JSON.stringify(tips)}`);
  const hem = await mcp.call("add_hem", on({ name: "Hems", edges: inner.map((e) => e.ref), length: 6, gap: 0 }));
  info = await mcp.call("sheet_metal_info", on());
  return { base: baseId, walls: walls.feature.id, hem: hem.feature.id, info: info.parts[0] };
}

/**
 * Opens a DXF as a CAM program would: reads the LAYER table and the entities, and checks the cut outline
 * closes. Returns { layers, entities (per layer), loops (closed chains on OUTLINE), open (dangling ends),
 * bendNotes }.
 */
export function validateDxf(text) {
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i].trim()), lines[i + 1]]);
  const layers = [];
  const entities = [];
  let section = null;
  let cur = null;
  for (let i = 0; i < pairs.length; i++) {
    const [code, value] = pairs[i];
    if (code === 0 && value === "SECTION") section = pairs[i + 1]?.[1];
    if (code === 0 && value === "LAYER" && section === "TABLES") layers.push(pairs[i + 1]?.[0] === 2 ? pairs[i + 1][1] : pairs.slice(i + 1).find((p) => p[0] === 2)?.[1]);
    if (section !== "ENTITIES") continue;
    if (code === 0) {
      if (cur) entities.push(cur);
      cur = ["LINE", "ARC", "CIRCLE", "POLYLINE", "VERTEX", "TEXT"].includes(value) ? { type: value, g: {} } : null;
    } else if (cur) {
      (cur.g[code] ??= []).push(value);
    }
  }
  if (cur) entities.push(cur);
  const num = (e, c, k = 0) => Number(e.g[c]?.[k]);
  const byLayer = {};
  for (const e of entities) byLayer[e.g[8]?.[0] ?? "?"] = (byLayer[e.g[8]?.[0] ?? "?"] ?? 0) + 1;
  // Chain OUTLINE segments end to end.
  const segs = [];
  let poly = null;
  for (const e of entities) {
    const layer = e.g[8]?.[0];
    if (e.type === "POLYLINE") { poly = layer === "OUTLINE" ? [] : null; continue; }
    if (e.type === "VERTEX") { if (poly) poly.push([num(e, 10), num(e, 20)]); continue; }
    if (poly && poly.length > 1) { segs.push([poly[0], poly[poly.length - 1]]); }
    poly = null;
    if (layer !== "OUTLINE") continue;
    if (e.type === "LINE") segs.push([[num(e, 10), num(e, 20)], [num(e, 11), num(e, 21)]]);
    if (e.type === "ARC") {
      const [cx, cy, r, a0, a1] = [num(e, 10), num(e, 20), num(e, 40), num(e, 50) * Math.PI / 180, num(e, 51) * Math.PI / 180];
      segs.push([[cx + r * Math.cos(a0), cy + r * Math.sin(a0)], [cx + r * Math.cos(a1), cy + r * Math.sin(a1)]]);
    }
  }
  const key = (p) => `${p[0].toFixed(4)},${p[1].toFixed(4)}`;
  const degree = new Map();
  for (const [a, b] of segs) for (const p of [a, b]) degree.set(key(p), (degree.get(key(p)) ?? 0) + 1);
  const open = [...degree.entries()].filter(([, d]) => d % 2 !== 0).map(([k]) => k);
  const bendNotes = entities.filter((e) => e.type === "TEXT").map((e) => e.g[1]?.[0]);
  return { layers, entities: byLayer, segments: segs.length, open, bendNotes };
}
