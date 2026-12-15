// The blended surface body the surfacing e2e scripts build: its curves (3D sketches, made through MCP) and, for the
// MCP script, every surface step. Shared so the app script builds the same thing in its dialogs.
//
// Geometry (mm): a patch x 0..40, y 0..30 between two arcs sagging 4 mm (R 52) and two lines; a loft through lines
// along y at (43, 2), (55, 10), (62, 25); the loft's near edge matched G2 onto the patch's x = 40 edge; a G2 blend
// from the loft's far edge back to the patch's x = 0 edge; stitched, then thickened 2 mm.

export const ANALYTIC_PATCH_AREA = 30 * 52 * 2 * Math.asin(20 / 52);

const g3 = (pts, ents) => ({
  geometry: {
    points: pts.map(([id, [x, y, z]]) => ({ id, x, y, z })),
    entities: ents.map(([id, type, points]) => ({ id, type, points })),
    constraints: [],
  },
});

/** The 3D sketches: the patch's four curves (one per sketch, so each is its own section) and the loft's three lines. */
export async function blendedCurves(call, on, { gap = 0 } = {}) {
  const arc = (name, y) => call("add_sketch3d", on({ name, ...g3([["a", [0, y, 0]], ["m", [20, y, -4]], ["b", [40, y, 0]]], [["c", "arc", ["a", "m", "b"]]]) }));
  const line = (name, x, y0 = 0) => call("add_sketch3d", on({ name, ...g3([["a", [x, y0, 0]], ["b", [x, 30, 0]]], [["c", "line", ["a", "b"]]]) }));
  const pa = await arc("Front arc", 0);
  const pb = await arc("Back arc", 30);
  const pc = await line("Left line", 0, gap);
  const pd = await line("Right line", 40);
  const ls = await call(
    "add_sketch3d",
    on({
      name: "Loft lines",
      ...g3(
        [["a1", [43, 0, 2]], ["b1", [43, 30, 2]], ["a2", [55, 0, 10]], ["b2", [55, 30, 10]], ["a3", [62, 0, 25]], ["b3", [62, 30, 25]]],
        [["s1", "line", ["a1", "b1"]], ["s2", "line", ["a2", "b2"]], ["s3", "line", ["a3", "b3"]]],
      ),
    }),
  );
  const id = (r) => r.feature.id;
  return {
    direction1: [`curve:${id(pa)}:c`, `curve:${id(pb)}:c`],
    direction2: [`curve:${id(pc)}:c`, `curve:${id(pd)}:c`],
    loft: ["s1", "s2", "s3"].map((s) => `curve:${id(ls)}:${s}`),
    sketches: [pa, pb, pc, pd, ls].map(id),
  };
}

const mid = (e) => (e.start_mm && e.end_mm ? e.start_mm.map((v, i) => (v + e.end_mm[i]) / 2) : e.mid_mm);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The edge of a part nearest a point (find_edges; `free` true for open edges only). */
export async function edgeNear(call, on, body, p, { free = true } = {}) {
  const r = await call("find_edges", on({ body, ...(free === undefined ? {} : { free }), limit: 300 }));
  const best = r.edges.filter((e) => mid(e)).sort((a, b) => dist(mid(a), p) - dist(mid(b), p))[0];
  if (!best) throw new Error(`no edge of ${body} near ${p}`);
  return best.ref;
}

/** Every step through MCP, with the numbers each report gives asserted. */
export async function blendedBody(call, on, { assert }) {
  const result = {};
  // An open copy first: refused, with the gap named.
  const open = await blendedCurves(call, on, { gap: 0.5 });
  const refused = await call("add_boundary_surface", on({ name: "Open patch", direction1: open.direction1, direction2: open.direction2, tolerance: 0.01 }), { allowFail: true });
  const why = refused.error ?? refused.feature?.message ?? "";
  result.openBoundary = why;
  assert(/0\.500 mm gap/.test(why), "an open boundary is refused, naming the 0.500 mm gap", why);
  if (refused.feature?.id) await call("delete_feature", on({ features: [refused.feature.id], confirmed: true }));
  await call("delete_feature", on({ features: open.sketches, confirmed: true }), { allowFail: true });

  const c = await blendedCurves(call, on);
  const patch = await call("add_boundary_surface", on({ name: "Patch", direction1: c.direction1, direction2: c.direction2, tolerance: 0.01 }));
  const pr = patch.feature.report;
  result.boundary = pr;
  assert(pr?.mode === "coons", "four curves make an exact Coons patch", pr);
  const rel = Math.abs(pr.area_mm2 - ANALYTIC_PATCH_AREA) / ANALYTIC_PATCH_AREA;
  assert(rel < 0.005, "the patch's area is the analytic Coons area within 0.5 %", { area: pr.area_mm2, analytic: ANALYTIC_PATCH_AREA, rel });
  const patchId = patch.feature.id;

  const loft = await call("add_surface_loft", on({ name: "Loft", curves: c.loft }));
  assert(loft.feature.status === "ok", "the loft builds", loft.feature);
  const loftId = loft.feature.id;

  const near = await edgeNear(call, on, loftId, [43, 15, 2]);
  const seam = await edgeNear(call, on, patchId, [40, 15, 0]);
  const match = await call("add_match_surface", on({ name: "Match G2", edge: near, target: seam, continuity: "curvature", tolerance: 0.01 }));
  const ms = match.feature.report?.seam;
  result.match = match.feature.report;
  assert(match.feature.status === "ok", "the G2 match builds", match.feature);
  assert(ms?.tangent_deg < 0.1, "match: tangent deviation < 0.1°", ms);
  assert(ms?.curvature_deviation_pct <= 5, "match: curvature ratio within 5 %", ms);
  assert(Math.abs(Math.abs(ms?.k_per_mm?.[0]) - 1 / 52) < 1e-3, "match: the patch's curvature across the seam is 1/52 mm⁻¹", ms?.k_per_mm);

  const far = await edgeNear(call, on, loftId, [62, 15, 25]);
  const other = await edgeNear(call, on, patchId, [0, 15, 0]);
  const blend = await call("add_blend_surface", on({ name: "Blend G2", edge1: far, edge2: other, continuity: "curvature" }));
  const br = blend.feature.report;
  result.blend = br;
  for (const s of ["seam1", "seam2"]) {
    assert(br?.[s]?.tangent_deg < 0.1 && br?.[s]?.curvature_deviation_pct <= 5, `blend ${s}: tangent < 0.1° and curvature within 5 %`, br?.[s]);
  }

  const knit = await call("add_knit", on({ name: "Stitch", surfaces: [`body:${patchId}`, `body:${loftId}`, `body:${blend.feature.id}`], tolerance: 0.01 }));
  const kr = knit.feature.report;
  result.stitch = { before: kr?.open_edges_before, after: kr?.open_edges_after, seams: kr?.seams_stitched, gap: kr?.largest_gap_mm, shells: kr?.shells };
  assert(kr?.shells === 1 && kr?.seams_stitched === 3, "stitch: one shell, three seams stitched", result.stitch);
  assert(kr?.open_edges_before === 12 && kr?.open_edges_after === 6, "stitch: 12 open edges before, 6 after (the two open ends)", result.stitch);

  return { result, shellId: patchId, curves: c };
}

/** Thicken the stitched shell 2 mm into a new solid; the volume is asserted against the shell's area. */
export async function thickenShell(call, on, shellId, { assert }) {
  const result = {};
  const info = (await call("surface_info", on({ body: shellId }))).surfaces[0];
  const th = await call("add_thicken", on({ name: "Thicken", faces: info.face_refs, thickness: 2, operation: "new" }));
  assert(th.feature.status === "ok", "the shell thickens into a solid", th.feature);
  const parts = (await call("list_bodies", on())).parts;
  const solid = parts.find((p) => p.kind === "solid");
  result.solid = solid && { volume_mm3: solid.volume_mm3, area_shell_mm2: info.area_mm2 };
  assert(solid && Math.abs(solid.volume_mm3 - 2 * info.area_mm2) / (2 * info.area_mm2) < 0.05, "the solid's volume is the shell area × 2 mm within 5 %", result.solid);
  return { result, solidId: th.feature.id };
}
