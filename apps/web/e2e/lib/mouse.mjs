// R7-A's computer-mouse showcase: the sketches and planes (through MCP), shared by surfaces-mcp.mjs (which
// then builds the surfaces through MCP too) and surfaces.mjs (which builds them through the app's dialogs).
// The same tree is gc-features tests/surfaces.rs `computer_mouse_shell`.

/** A 120 × 64 outline with R20 corners: four lines and four arcs. */
export const OUTLINE = [
  { type: "line", id: "s", from: [-40, -32], to: [40, -32], fixed: true },
  { type: "arc", id: "c1", center: [40, -12], radius: 20, start_angle: -90, end_angle: 0, fixed: true },
  { type: "line", id: "e", from: [60, -12], to: [60, 12], fixed: true },
  { type: "arc", id: "c2", center: [40, 12], radius: 20, start_angle: 0, end_angle: 90, fixed: true },
  { type: "line", id: "n", from: [40, 32], to: [-40, 32], fixed: true },
  { type: "arc", id: "c3", center: [-40, 12], radius: 20, start_angle: 90, end_angle: 180, fixed: true },
  { type: "line", id: "w", from: [-60, 12], to: [-60, -12], fixed: true },
  { type: "arc", id: "c4", center: [-40, -12], radius: 20, start_angle: 180, end_angle: 270, fixed: true },
];

/** Back, middle and front sections of the top: [name, x, crown height, side height]. */
export const SECTIONS = [["Back", -70, 30, 10], ["Middle", 0, 40, 14], ["Front", 70, 22, 8]];

/**
 * Outline sketches at z = 0 and z = 50 and the three section splines, through MCP. Returns the curve refs:
 * `walls` (both outlines, one section each) and `top` (the three splines, in order).
 */
export async function mouseSketches(mcp, on) {
  const low = await mcp.call("create_sketch", on({ plane: "plane:top", name: "Outline", entities: OUTLINE }));
  const lid = (await mcp.call("add_plane", on({ method: "offset", reference: ["plane:top"], offset: 50, name: "Lid plane" }))).feature.id;
  const high = await mcp.call("create_sketch", on({ plane: `feature:${lid}`, name: "Outline top", entities: OUTLINE }));
  const top = [];
  for (const [name, at, crown, side] of SECTIONS) {
    const plane = at === 0 ? "plane:right" : `feature:${(await mcp.call("add_plane", on({ method: "offset", reference: ["plane:right"], offset: at, name: `${name} plane` }))).feature.id}`;
    const s = await mcp.call("create_sketch", on({ plane, name: `${name} section`, entities: [{ type: "spline", id: "s", points: [[-45, side], [0, crown], [45, side]], through: true }] }));
    top.push(...s.curves.map((c) => c.ref));
  }
  return { low, high, walls: [...low.curves, ...high.curves].map((c) => c.ref), top };
}

/** The surface steps through MCP (walls, top, mutual trim, fill, knit, 2 mm shell, 3 mm seam round); the part's volume. */
export async function mouseSurfacesMcp(mcp, on, refs) {
  const walls = (await mcp.call("add_boundary_surface", on({ name: "Walls", direction1: refs.walls }))).feature.id;
  const top = (await mcp.call("add_boundary_surface", on({ name: "Top", direction1: refs.top }))).feature.id;
  await mcp.call("add_trim", on({ name: "Trim", surfaces: [`body:${walls}`, `body:${top}`], tool_type: "mutual", keep: "points", points: [[0, -32, 1], [0, 0, 45]] }));
  const loop = (await mcp.call("surface_info", on())).surfaces[0].open_loops[0].edges;
  const base = (await mcp.call("add_fill", on({ name: "Base", edges: loop, continuity: "contact" }))).feature.id;
  await mcp.call("add_knit", on({ name: "Knit", surfaces: [`body:${walls}`, `body:${base}`], solid: true }));
  // Round the seam first: a shell keeps a constant wall only where the skin is smooth.
  await mcp.call("add_fillet", on({ name: "Seam round", edges: [`face:${top}.surf.0`], radius: 3 }));
  await mcp.call("add_shell", on({ name: "Shell", faces: [`face:${base}.patch`], thickness: 2 }));
  return (await mcp.call("list_bodies", on())).parts[0].volume_mm3;
}
