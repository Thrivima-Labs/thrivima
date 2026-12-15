// The generative-design bracket, built through MCP: a shelf bracket design space (base 70 × 40 × 10 mm, upright
// 10 mm thick and 70 mm tall, solid gusset between them: a pentagonal prism), two Ø5.5 screw holes through the
// base and a Ø6 load hole through the top of the upright. Returns the face refs a study needs.

/** Builds it in `tab` of `doc`; `call` is an MCP call. */
export async function buildBracket(call, doc, tab) {
  const on = (a = {}) => ({ document_id: doc, tab, ...a });
  const profile = await call("create_sketch", on({ plane: "plane:front", name: "Bracket profile", entities: [{ type: "polyline", id: "p", points: [[0, 0], [70, 0], [70, 10], [10, 70], [0, 70]], closed: true, fixed: true }] }));
  await call("add_extrude", on({ profiles: [profile.regions[0].ref], depth: 40, name: "Bracket" }));
  const box = (await call("list_bodies", on())).parts[0];
  // The front-plane extrude goes along ±Y; find where the body sits.
  const bb = box.bbox_mm;
  if (!bb) throw new Error(`list_bodies gave no bbox_mm: ${JSON.stringify(box)}`);
  const y0 = bb.min?.[1] ?? bb[0][1];
  const y1 = bb.max?.[1] ?? bb[1][1];
  const yc = [y0 + 11, y1 - 11];
  const ym = (y0 + y1) / 2;
  const holes = await call("create_sketch", on({ plane: "plane:top", name: "Screw holes", entities: yc.map((y, i) => ({ type: "circle", id: `h${i}`, center: [56, y], diameter: 5.5, fixed: true })) }));
  await call("add_extrude", on({ profiles: holes.regions.map((r) => r.ref), operation: "remove", end: "symmetric", depth: 200, name: "Screw holes" }));
  const load = await call("create_sketch", on({ plane: "plane:right", name: "Load hole", entities: [{ type: "circle", id: "l", center: [ym, 62], diameter: 6, fixed: true }] }));
  await call("add_extrude", on({ profiles: [load.regions[0].ref], operation: "remove", end: "symmetric", depth: 200, name: "Load hole" }));
  const faces = (await call("find_faces", on({ type: "cylinder" }))).faces;
  const centre = (f) => f.center_mm ?? f.center ?? f.origin;
  const screw = faces.filter((f) => centre(f)[2] < 15).map((f) => f.ref);
  const loadFace = faces.filter((f) => centre(f)[2] > 40).map((f) => f.ref);
  const body = (await call("list_bodies", on())).parts[0];
  return { screw, load: loadFace, body, profile: profile.feature?.id };
}
