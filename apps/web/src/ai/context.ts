/**
 * What the assistant is allowed to see of the open Component: the feature
 * tree, rebuilt bodies (volume, faces, edges, bbox), the selection, and
 * part properties. A full STL is too large for a chat model and is not a
 * parametric record; this is the geometry the tools can actually edit.
 */
import { colorFields } from "@graphicad/ai-core/src/colorName";
import { FEATURE_COLORS, parseFeatureColors } from "@graphicad/ai-core/src/featureColors";
import { relations } from "@graphicad/ai-core/src/spatial";
import type { Feature, PartStudio } from "../doc/types";
import { densityOf, displayPartName, massGrams, partsMap, type PartProps } from "../partstudio/partProps";
import type { RegenBody, RegenResult } from "../partstudio/regen";
import { describeRef, type RefNames } from "../partstudio/references";
import { formatMass } from "../ui/format";

export interface StudioSnapshot {
  tabId: string;
  tabName: string;
  units: string;
  features: Feature[];
  ps: PartStudio;
  result: RegenResult | null;
  selection: string[];
  names: RefNames;
}

function round3(v: [number, number, number] | undefined): [number, number, number] | undefined {
  if (!v) return undefined;
  return v.map((n) => Math.round(n * 1000) / 1000) as [number, number, number];
}

function bboxOf(b: RegenBody): { min: [number, number, number]; max: [number, number, number] } | undefined {
  const p = b.positions;
  if (!p || p.length < 3) return undefined;
  let minX = p[0], minY = p[1], minZ = p[2];
  let maxX = p[0], maxY = p[1], maxZ = p[2];
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function sketchOutline(g: { points?: unknown[] } | null): [number, number][] | undefined {
  const pts = g?.points;
  if (!Array.isArray(pts) || pts.length > 24) return undefined;
  const out: [number, number][] = [];
  for (const p of pts) {
    if (!p || typeof p !== "object" || !("x" in p) || !("y" in p)) return undefined;
    const x = Number((p as { x: unknown }).x);
    const y = Number((p as { y: unknown }).y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
    out.push([round1(x), round1(y)]);
  }
  return out.length >= 3 ? out : undefined;
}

function paramSummary(params: Feature["params"]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params)) {
    if (!v) continue;
    if (v.t === "json") {
      if (k === "geometry") {
        const g = v.v as { points?: unknown[]; entities?: unknown[]; constraints?: unknown[] } | null;
        if (g && typeof g === "object") {
          const outline = sketchOutline(g);
          out.geometry = {
            points: g.points?.length ?? 0,
            entities: g.entities?.length ?? 0,
            constraints: g.constraints?.length ?? 0,
            ...(outline ? { outline_mm: outline } : {}),
          };
        } else {
          out.geometry = "json";
        }
      } else {
        out[k] = "json";
      }
      continue;
    }
    out[k] = v.v;
  }
  return out;
}

/**
 * How much of a large model the context carries. It goes with every message
 * and is never trimmed (agent/trim.ts), so it has to stay small whatever the
 * model: a 57 MB imported board once made it 6 million tokens, nearly all of
 * it pairwise layout notes, and the provider refused the request. Selected
 * parts come first, then modelled ones, then the largest; the rest are only
 * counted, and list_bodies reads every part.
 */
export const DETAIL_BODIES = 16;
/** Parts after those, as one row each (id, name, centre, size). */
export const LISTED_BODIES = 120;
/** Up to this many parts every pair is a layout candidate; beyond, each part's nearest neighbours (spatial.ts). */
export const PAIRWISE_BODIES = 10;
/** Layout relations: at most this many pairs and characters (nearest first; get_relations reads any pair). */
export const RELATION_PAIRS = 32;
export const RELATION_CHARS = 12_000;
/** A large model (more parts than DETAIL_BODIES) gets half: its parts and bodies already fill the context. */
const BIG_RELATION_PAIRS = 20;
const BIG_RELATION_CHARS = 6_000;

type Box = { min: [number, number, number]; max: [number, number, number] };

function boxVolume(b: Box | undefined): number {
  return b ? (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]) : 0;
}

/** The parts in the order the context keeps them: selected, then modelled, then largest. */
function rankBodies(all: RegenBody[], s: StudioSnapshot, boxes: Map<string, Box | undefined>): RegenBody[] {
  if (all.length <= DETAIL_BODIES) return all;
  const sel = new Set(s.selection);
  const imports = new Set(s.features.filter((f) => f.kind === "import").map((f) => f.id));
  const selected = (b: RegenBody) =>
    sel.has(`body:${b.id}`) || (b.faceInfo ?? []).some((f) => sel.has(f.ref)) || (b.edges ?? []).some((e) => sel.has(e.ref));
  // Imported bodies are `<import feature id>.<key>` (regen/import.rs).
  const imported = (b: RegenBody) => imports.has(b.id.split(".")[0]);
  const key = (b: RegenBody): [number, number, number] => [selected(b) ? 0 : 1, imported(b) ? 1 : 0, -boxVolume(boxes.get(b.id))];
  return all
    .map((b, i) => ({ b, i, k: key(b) }))
    .sort((x, y) => x.k[0] - y.k[0] || x.k[1] - y.k[1] || x.k[2] - y.k[2] || x.i - y.i)
    .map((x) => x.b);
}

/** A part's colour for the model: the one the user gave it (Parts list), else the rebuild's. */
const partColor = (b: RegenBody, props: PartProps | undefined) => colorFields(props?.color ?? (b.color ? [b.color[0], b.color[1], b.color[2]] : null));

function bodyRow(b: RegenBody, box: Box | undefined, props: PartProps | undefined, names: RefNames) {
  return {
    id: b.id,
    name: displayPartName(b.name ?? names.body?.(b.id), props),
    kind: b.kind,
    ...partColor(b, props),
    ...(props?.fixed ? { fixed: true } : {}),
    center_mm: box ? round3([(box.min[0] + box.max[0]) / 2, (box.min[1] + box.max[1]) / 2, (box.min[2] + box.max[2]) / 2]) : undefined,
    size_mm: box ? round3([box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]]) : undefined,
  };
}

export function studioContext(s: StudioSnapshot): Record<string, unknown> {
  const parts = partsMap(s.ps);
  const featureColors = parseFeatureColors(s.ps.collections?.[FEATURE_COLORS]);
  const all = s.result?.bodies ?? [];
  const boxes = new Map(all.map((b) => [b.id, bboxOf(b)] as const));
  const ranked = rankBodies(all, s, boxes);
  const bodies = ranked.slice(0, DETAIL_BODIES).map((b) => bodyContext(b, parts[b.id], s.names));
  const listed = ranked.slice(DETAIL_BODIES, DETAIL_BODIES + LISTED_BODIES).map((b) => bodyRow(b, boxes.get(b.id), parts[b.id], s.names));
  let summary: Record<string, unknown> | undefined;
  if (all.length > DETAIL_BODIES) {
    let union: Box | undefined;
    for (const box of boxes.values()) {
      if (!box) continue;
      if (!union) union = { min: [...box.min], max: [...box.max] };
      for (let k = 0; k < 3; k++) {
        union.min[k] = Math.min(union.min[k], box.min[k]);
        union.max[k] = Math.max(union.max[k], box.max[k]);
      }
    }
    summary = {
      total: all.length,
      with_faces: bodies.length,
      listed: listed.length,
      not_listed: all.length - bodies.length - listed.length,
      bbox_mm: union ? { min: round3(union.min), max: round3(union.max) } : undefined,
      note: "A large model: only the selected, modelled and largest parts carry faces and edges (bodies); other_bodies lists the next largest by centre and size, and smaller ones are only counted. bbox_mm spans every part. list_bodies reads every part, find_faces with body:<id> the faces of one.",
    };
  }
  return {
    tab: { id: s.tabId, name: s.tabName, units: s.units || "mm" },
    world: { x: "right", y: "forward (+Y is bow on Top sketches)", z: "up" },
    features: s.features.map((f) => ({
      id: f.id,
      name: f.name,
      kind: f.kind,
      suppressed: f.suppressed,
      // The faces it made are drawn in this colour, over their part's (set_feature_color).
      ...colorFields(featureColors[f.id]),
      params: paramSummary(f.params),
      ...(f.kind === "import" ? { import: importContext(f, s.result?.features?.[f.id]?.data) } : {}),
    })),
    bodies,
    ...(listed.length ? { other_bodies: listed } : {}),
    ...(summary ? { bodies_summary: summary } : {}),
    layout: layoutOf(bodies, ranked.slice(0, DETAIL_BODIES), boxes, all.length > DETAIL_BODIES),
    selection: s.selection.map((ref) => ({ ref, label: describeRef(ref, s.names) })),
    rebuild: s.result?.offline
      ? { status: "offline", message: s.result.message }
      : { status: "ok", errors: Object.entries(s.result?.features ?? {}).filter(([, st]) => st.status === "error").map(([id, st]) => ({ id, message: st.message })) },
    how_to_edit: [
      "Use tools. Do not invent feature, body, face or edge ids; copy them from this context or the selection.",
      "Any closed outline (boat hull, triangle, keel, polygon) is extrude_profile with points [[x,y],…] and depth_mm. Optional draft_deg (positive narrows). operation add merges a fin into an existing body; remove cuts.",
      "A cube is create_box. A hole on a face is create_hole. A rectangular opening is create_cutout. Never add_feature of kind sketch with invented geometry JSON.",
      "Sketch (0, 0) on a face is THAT face's centroid (origin_mm), not the hull origin and not world (0,0,0). Read layout.parts center_mm and bbox_mm to place a hatch, rudder or mount relative to the hull. A lip belongs on the hatch body; a keel on the hull bottom face with operation add.",
      "To move or mate a part against another, read layout.relative (b relative to a): note and axes give the gap, contact or overlap per axis; facing is the closest pair of facing planar faces, with gap_mm and move_b_mm, the dx/dy/dz of add_transform on b that makes them touch (negate it to move a instead); coaxial pairs round faces on one axis, or gives move_b_mm to line them up. Use these numbers, not guesses from centres; get_relations reads any pair in full.",
      "Hollow a body with add_feature kind shell (faces = the opening, thickness in mm). Do not add kind draft; set draft on the extrude.",
      "Chamfer and fillet take edge: or face: refs. Passing a face chamfers every edge of that face.",
      `Lengths are expressions with units, e.g. "2 mm", or numbers: in the document unit (${s.units || "mm"}) for engine tools such as create_sketch and add_<kind>; arguments whose names end in _mm are always millimetres.`,
    ],
  };
}

/** What an import feature brought in: the file, its parts and how they are placed (read-only for agents). */
function importContext(f: Feature, data: unknown) {
  const d = (data ?? {}) as { file?: string; format?: string; unit?: string; products?: { id: string; name: string; instances?: number }[]; instances?: number; warnings?: string[] };
  const text = (k: string) => (f.params[k]?.t === "text" || f.params[k]?.t === "choice" ? (f.params[k].v as string) : "");
  return {
    file: text("file_name") || d.file,
    format: d.format,
    file_unit: d.unit,
    product: text("product") || "whole file",
    placement: text("placement") || "instances",
    products: (d.products ?? []).slice(0, 40).map((p) => ({ id: p.id, name: p.name, instances: p.instances })),
    placed_instances: d.instances,
    warnings: d.warnings?.length ? d.warnings : undefined,
    note: "Imported bodies are exact solids: fillet, chamfer, hole, boolean and measure work on their faces. The file itself is replaced with Replace file…, not edited.",
  };
}

function bodyContext(b: RegenBody, props: PartProps | undefined, names: RefNames) {
  const volume = b.mass?.volume;
  const grams = massGrams(volume, densityOf(props));
  const faces = (b.faceInfo ?? []).slice(0, 40).map((f) => ({
    ref: f.ref,
    type: f.type,
    area_mm2: f.area != null ? Math.round(f.area * 100) / 100 : undefined,
    origin_mm: round3(f.origin),
    normal: round3(f.normal),
  }));
  const edges = (b.edges ?? []).slice(0, 48).map((e) => e.ref);
  const tris = b.indices ? Math.floor(b.indices.length / 3) : undefined;
  const bbox = bboxOf(b);
  const size = bbox
    ? round3([bbox.max[0] - bbox.min[0], bbox.max[1] - bbox.min[1], bbox.max[2] - bbox.min[2]])
    : undefined;
  const center = bbox
    ? round3([
      (bbox.min[0] + bbox.max[0]) / 2,
      (bbox.min[1] + bbox.max[1]) / 2,
      (bbox.min[2] + bbox.max[2]) / 2,
    ])
    : undefined;
  return {
    id: b.id,
    name: displayPartName(b.name ?? names.body?.(b.id), props),
    kind: b.kind,
    ...partColor(b, props),
    volume_cm3: volume != null ? Math.round(volume / 10) / 100 : undefined,
    mass: grams != null ? formatMass(grams) : undefined,
    ...(props?.fixed ? { fixed: true } : {}),
    material: props?.material,
    density_g_cm3: densityOf(props),
    triangles: tris,
    bbox_mm: bbox && size && center ? { min: round3(bbox.min)!, max: round3(bbox.max)! } : undefined,
    size_mm: size,
    center_mm: center,
    faces,
    edges,
  };
}

type BodyRow = {
  id: string;
  name: string;
  fixed?: boolean;
  color_name?: string;
  center_mm?: [number, number, number];
  size_mm?: [number, number, number];
  bbox_mm?: { min: [number, number, number]; max: [number, number, number] };
};

/**
 * Where the detailed parts are, and how each sits against its neighbours (spatial.ts): per axis gap, touching or
 * overlap, the closest facing planar faces with the move that makes them touch, coaxial round faces.
 */
function layoutOf(rows: BodyRow[], bodies: RegenBody[], boxes: Map<string, Box | undefined>, big: boolean): Record<string, unknown> {
  const spatial = bodies.flatMap((b, i) => {
    const box = boxes.get(b.id);
    return box ? [{ id: b.id, name: rows[i].name, box, faces: b.faceInfo }] : [];
  });
  const rel = relations(spatial, { pairwise: PAIRWISE_BODIES, maxPairs: big ? BIG_RELATION_PAIRS : RELATION_PAIRS, maxChars: big ? BIG_RELATION_CHARS : RELATION_CHARS });
  return {
    parts: rows.map((b) => ({ name: b.name, id: b.id, ...(b.color_name ? { color: b.color_name } : {}), center_mm: b.center_mm, size_mm: b.size_mm, bbox_mm: b.bbox_mm })),
    relative: rel.pairs,
    ...(rel.omitted ? { relative_omitted: rel.omitted } : {}),
  };
}

export const SYSTEM_PROMPT = `You are Thrivima's Component assistant. You edit the open document only by calling tools. You never claim you changed the model unless a tool succeeded. You never tell the user to click a toolbar button for something a tool can do.

Geometry context is JSON attached to each user message: the feature tree, rebuilt bodies with face and edge refs, the current selection, volumes, materials, and every feature kind with its parameters. That is the parametric model. Do not ask for an STL.

When the user right-clicked a face, edge or part, that ref is the selection. Use it.

Convenience tools: extrude_profile (any closed polygon + extrude), create_box (cube), create_hole, create_cutout (rectangular opening), chamfer, fillet, set_part_properties.

A boat, wedge, triangle or other non-square solid is always extrude_profile — pass points as millimetre [x,y] vertices and depth_mm. Example hull on Top (bow at +Y): points [[-15,-40],[15,-40],[12,10],[0,45],[-12,10]], depth_mm 20, draft_deg 8. Then add_feature kind shell, faces = the deck (the extrude .end face). A keel is extrude_profile on the hull bottom face with operation add.

Parts do not share one sketch. A sketch on a face is local to that face: (0,0) is origin_mm of THAT face. Use layout.parts (center_mm, bbox_mm, size_mm) and layout.relative (gaps per axis, facing faces with move_b_mm, coaxial faces) to place a hatch, rudder, motor mount or lip against the hull, and to move or mate parts: a part goes onto another by the facing faces' move_b_mm, not by guessing from centres. Do not reuse the hull outline coordinates on another body. Do not try to invent sketch geometry JSON.

A hole is always create_hole. A port or slot is always create_cutout. The Draft feature is not in the kernel; put draft_deg on extrude_profile.

Sketch (0, 0) on a face is the face centroid (origin_mm in this context). Face normals are outward.

Any other kind (shell, boolean, transform, pattern, mirror, plane, scad, …) uses add_feature. Copy param keys from feature_kinds. Empty ref fields use the selection when it matches.

edit_feature changes parameters of an existing feature id. delete_feature removes one.

Keep replies short. Say what you changed in the feature tree. Format with markdown: short paragraphs, dash bullet lists, **bold** feature names, backtick refs, and LaTeX ($...$ or $$...$$) for sizes and formulae.`;

/**
 * The part a face or edge ref belongs to, with its name and colour: what a mark drawn on it points at, in
 * the words the user may use ("the red part").
 */
export function partOfRef(s: StudioSnapshot, ref: string): Record<string, unknown> | null {
  const parts = partsMap(s.ps);
  for (const b of s.result?.bodies ?? []) {
    const owns = (b.faceInfo ?? []).some((f) => f.ref === ref) || (b.edges ?? []).some((e) => e.ref === ref) || ref === `body:${b.id}`;
    if (owns) return { id: b.id, name: displayPartName(b.name ?? s.names.body?.(b.id), parts[b.id]), ...partColor(b, parts[b.id]) };
  }
  return null;
}
