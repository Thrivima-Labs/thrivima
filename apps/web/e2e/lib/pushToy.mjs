// A push toy built only through MCP: a frame on two axles, a gear train turned by the front one, and a wing flapped by
// a crank pin and a rod (a closed four-bar loop). For playscene.mjs.

export async function buildPushToy(mcp) {
  const doc = (await mcp.call("create_document", { name: "Push toy", template: "blank" })).document.id;
  const on = (a = {}) => ({ document_id: doc, ...a });
  const studio = {};
  const solid = async (name, color, entity, depth) => {
    const tab = (await mcp.call("create_tab", on({ type: "part_studio", name }))).tab.id;
    const sk = await mcp.call("create_sketch", on({ tab, plane: "plane:top", entities: [{ id: "p", fixed: true, center: [0, 0], ...entity }] }));
    await mcp.call("add_extrude", on({ tab, profiles: [sk.regions[0].ref], depth, name }));
    const part = (await mcp.call("list_bodies", on({ tab }))).parts?.[0]?.id;
    await mcp.call("set_part", on({ tab, part: part ?? name, name, material: "PLA", color }), { allowFail: true });
    studio[name] = tab;
  };
  const rect = (width, height) => ({ type: "rectangle", width, height });
  const disc = (radius) => ({ type: "circle", radius });
  await solid("Frame", "#f4f0ea", rect(160, 50), 30);
  await solid("Axle", "#8a8f98", disc(4), 90);
  await solid("Wheel", "#e8694a", disc(25), 10);
  await solid("Gear", "#f2b63c", disc(14), 6);
  await solid("Pinion", "#4f9bd9", disc(7), 6);
  await solid("Wing", "#b58ad6", rect(34, 4), 4);
  await solid("Rod", "#5fb878", rect(4, 3), 60);

  const asm = (await mcp.call("create_tab", on({ type: "assembly", name: "Toy" }))).tab.id;
  const at = (a = {}) => on({ tab: asm, ...a });
  // A disc's axis is its Z: laid along the world's Y.
  const across = { z_axis: [0, 1, 0], x_axis: [1, 0, 0] };
  const put = async (name, part, position, turned) => {
    await mcp.call("insert_instance", at({ part_studio: studio[part], name, position, fixed: name === "Frame", ...(turned ? across : {}) }));
  };
  await put("Frame", "Frame", [0, 0, 30]);
  for (const [end, x] of [["Front", 55], ["Back", -55]]) {
    await put(`${end} axle`, "Axle", [x, -45, 25], true);
    await put(`${end} left wheel`, "Wheel", [x, 30, 25], true);
    await put(`${end} right wheel`, "Wheel", [x, -40, 25], true);
  }
  await put("Gear", "Gear", [0, -34, 50], true);
  await put("Pinion", "Pinion", [21, -34, 50], true);
  await put("Wing", "Wing", [12, 47, 68]);
  // The rod runs from the crank pin (63, 25) to the wing's end (25, 70) in the XZ plane.
  const run = [25 - 63, 70 - 25], long = Math.hypot(...run);
  const up = [run[0] / long, 0, run[1] / long];
  await mcp.call("insert_instance", at({ part_studio: studio.Rod, name: "Rod", position: [63, 44, 25], z_axis: up, x_axis: [0, 1, 0], fixed: false }));

  const pivot = (instance, origin) => ({ instance, origin, z_axis: [0, 1, 0], x_axis: [1, 0, 0], world: true });
  const mate = (kind, name, a, b, p) => mcp.call("add_mate", at({ kind, name, a: pivot(a, p), b: pivot(b, p), as_built: true }));
  for (const [end, x] of [["Front", 55], ["Back", -55]]) {
    await mate("fastened", `${end} left hub`, `${end} axle`, `${end} left wheel`, [x, 30, 25]);
    await mate("fastened", `${end} right hub`, `${end} axle`, `${end} right wheel`, [x, -40, 25]);
    await mate("revolute", `${end} axle`, "Frame", `${end} axle`, [x, 0, 25]);
  }
  await mate("revolute", "Gear", "Frame", "Gear", [0, -34, 50]);
  await mate("revolute", "Pinion", "Frame", "Pinion", [21, -34, 50]);
  await mate("revolute", "Wing", "Frame", "Wing", [0, 47, 70]);
  await mate("revolute", "Crank pin", "Front axle", "Rod", [63, 44, 25]);
  await mate("revolute", "Rod end", "Rod", "Wing", [25, 44, 70]);
  await mcp.call("add_relation", at({ kind: "gear", mate_a: "Front axle", mate_b: "Gear", ratio: 0.5, reverse: true }));
  await mcp.call("add_relation", at({ kind: "gear", mate_a: "Gear", mate_b: "Pinion", ratio: 2, reverse: true }));
  return { doc, asm };
}
