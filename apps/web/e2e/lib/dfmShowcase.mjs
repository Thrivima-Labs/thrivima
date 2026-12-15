// R7-I showcase, built only through MCP tools: one Component with two parts and known manufacturability issues.
//   Housing (injection moulding, ABS): a 40 × 30 × 20 cover, 0° walls, shelled 0.6 mm open at the bottom.
//     Draft < 0.5° on 8 walls (errors), wall 0.6 mm < ABS's 1.143 mm (errors), 8 sharp inside corners (warnings).
//   Plate (CNC milling, aluminium): 60 × 40 × 20 with a 30 × 20 × 6 pocket whose vertical corners are R1:
//     4 inside corners R1 < the Ø6 cutter's R3 (errors).
// Returns the ids and the first run_dfm result for the e2e scripts to check in the app.

export async function buildDfmShowcase(mcp, check) {
  const doc = (await mcp.call("create_document", { name: "R7-I manufacturability" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  const tab = (await mcp.call("list_tabs", on())).tabs[0].id;
  await mcp.call("rename_tab", on({ tab, name: "DFM showcase" }));

  // ---- Housing
  let sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", entities: [{ type: "rectangle", id: "r", corner: [0, 0], width: 40, height: 30, fixed: true }] }));
  await mcp.call("add_extrude", on({ tab, profiles: [sk.regions[0].ref], depth: 20, draft: "0 deg", name: "Housing block" }));
  const bottom = (await mcp.call("find_faces", on({ tab, facing: "-Z", sort: "-Z", limit: 1 }))).faces[0].ref;
  await mcp.call("add_shell", on({ tab, faces: [bottom], thickness: 0.6, name: "Shell" }));

  // ---- Plate, beside it
  sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", entities: [{ type: "rectangle", id: "p", corner: [70, 0], width: 60, height: 40, fixed: true }] }));
  await mcp.call("add_extrude", on({ tab, profiles: [sk.regions[0].ref], depth: 20, operation: "new", name: "Plate block" }));
  const ptop = (await mcp.call("find_faces", on({ tab, facing: "+Z", sort: "+Z", limit: 4 }))).faces.find((f) => (f.center_mm?.[0] ?? 0) > 60) ?? null;
  check(!!ptop, "the plate's top face", ptop);
  sk = await mcp.call("create_sketch", on({ tab, plane: ptop.ref, entities: [{ type: "rectangle", id: "k", center: ptop.sketch_center ?? [0, 0], width: 30, height: 20, fixed: true }] }));
  await mcp.call("add_extrude", on({ tab, profiles: [sk.regions[0].ref], depth: 6, operation: "remove", name: "Pocket" }));
  const corners = (await mcp.call("find_edges", on({ tab, along: "z", limit: 200 }))).edges.filter((e) => {
    const p = e.start_mm ?? e.mid_mm;
    return p && p[0] > 85 - 1e-6 && p[0] < 115 + 1e-6 && p[1] > 10 - 1e-6 && p[1] < 30 + 1e-6 && Math.max(e.start_mm?.[2] ?? 0, e.end_mm?.[2] ?? 0) <= 20 + 1e-6 && Math.min(e.start_mm?.[2] ?? 20, e.end_mm?.[2] ?? 20) >= 14 - 1e-6;
  });
  check(corners.length === 4, "the pocket's four vertical corners", corners.map((e) => e.ref));
  await mcp.call("add_fillet", on({ tab, edges: corners.map((e) => e.ref), radius: 1, name: "Pocket corners R1" }));

  // ---- Processes: each part declares how it is made
  const parts = (await mcp.call("list_bodies", on({ tab }))).parts;
  check(parts.length === 2, "two parts", parts);
  const housing = parts.find((p) => (p.bbox_mm?.max?.[0] ?? 0) < 60) ?? parts[0];
  const plate = parts.find((p) => p.id !== housing.id);
  await mcp.call("set_part", on({ tab, part: housing.id, name: "Housing", material: "ABS" }));
  await mcp.call("set_part", on({ tab, part: plate.id, name: "Plate", material: "Aluminium 6061" }));
  const prof = await mcp.call("set_dfm_profile", on({ tab, processes: { [housing.id]: "injection_molding", [plate.id]: "cnc_milling" } }));
  check(prof.gate === "warn", "declaring processes turns the release gate on (warn)", prof);
  return { doc, tab, on, housing: housing.id, plate: plate.id };
}

/** Counts of a run_dfm result by check id (open issues only). */
export function byCheck(r) {
  const out = {};
  for (const i of r.issues) if (!i.waived) out[i.check] = (out[i.check] ?? 0) + 1;
  return out;
}
