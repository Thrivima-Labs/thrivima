/**
 * Tools the model may call. They become GraphiCAD ops on the open Component
 * so undo, history and collaboration stay the same as a human edit.
 */
import type { Feature, Op, ParamValue } from "../doc/types";
import { orderedFeatures } from "../doc/types";
import type { FeatureDef, ParamSpec } from "../partstudio/catalog";
import { PARTS_COLLECTION, partsMap, serializePartProps, type PartProps } from "../partstudio/partProps";
import { acceptsRef } from "../partstudio/references";
import { asSketch } from "../partstudio/sketch/sketchModel";
import { studioContext, type StudioSnapshot } from "./context";
import { boxOps, cutoutOps, extrudeProfileOps, holeSketch, HOLE_POINT_ID, parsePolygon, polygonArea, polygonSketch, shiftSketch } from "./primitives";
import { faceCentreOffset, PROJECTED } from "./faceOrigin";
import { fixedParts, guardFixed, refOwner } from "@graphicad/ai-core/src/orient";

import type { ViewContextInput } from "@graphicad/ai-core";

export interface StudioApi {
  /** `label` names the edit in history ("Assistant: added 4 holes") instead of the generated summary. */
  apply(op: Op, label?: string): boolean;
  waitIdle(): Promise<void>;
  snapshot(): StudioSnapshot;
  nextId(): string;
  nextName(label: string): string;
  orderAfter(): string;
  /** `n` order keys after the last feature, so a batch of new features sorts in order. */
  orderKeys(n: number): string[];
  readOnly: boolean;
  /**
   * The model context for "Ask AI about this item" and "Capture window as
   * context" (ai-core viewContext): `refs` default to the selection. Read
   * only when the user asks.
   */
  viewContext?(o?: { refs?: readonly string[] }): ViewContextInput | null;
}

const FEATURE_KINDS = [
  "sketch", "extrude", "revolve", "sweep", "loft", "fillet", "chamfer", "shell", "draft", "hole", "thread",
  "linear_pattern", "circular_pattern", "curve_pattern", "mirror", "boolean", "transform", "plane", "scad", "script",
  "sheet_metal", "flange", "hem", "surface_extrude", "surface_loft", "thicken", "import",
  // R7-B: sheet metal.
  "sketched_bend", "jog", "sheet_form", "convert_sheet_metal", "unfold", "fold",
];

export const TOOL_DEFS = [
  {
    type: "function" as const,
    function: {
      name: "create_box",
      description: "Add a cube: a square sketch on Top and a blind extrude. Optional chamfer on every edge of the new solid. For a non-square outline (boat hull, triangle, polygon) use extrude_profile.",
      parameters: {
        type: "object",
        properties: {
          size_mm: { type: "number", description: "Side length in millimetres. Default 20." },
          chamfer_mm: { type: "number", description: "If set and > 0, chamfer every edge of the new box by this distance in millimetres." },
          name: { type: "string", description: "Name for the extrude feature, e.g. Cube." },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_hole",
      description: "Put a hole on a planar face: a sketch with a point on that face, then a Hole feature. Use this whenever the user wants a hole. face defaults to the selected face.",
      parameters: {
        type: "object",
        properties: {
          face: { type: "string", description: "face: or plane: ref. Default: selected planar face." },
          x_mm: { type: "number", description: "Point X on the face sketch, millimetres. Default 0 (face origin, usually the centre)." },
          y_mm: { type: "number", description: "Point Y on the face sketch, millimetres. Default 0." },
          diameter_mm: { type: "number", description: "Simple drilled diameter in millimetres. Use this OR size (M5)." },
          size: { type: "string", description: "Standard size such as M5 or M6. Implies a clearance hole unless type is set." },
          type: { type: "string", description: "drilled, clearance, or tapped. Default clearance if size is set, else drilled." },
          style: { type: "string", description: "simple, counterbore, or countersink. Default simple." },
          end: { type: "string", description: "through_all or blind. Default through_all." },
          depth_mm: { type: "number", description: "Blind depth in millimetres." },
          standard: { type: "string", description: "iso or ansi_inch. Default iso." },
          fit: { type: "string", description: "close, normal, or loose for clearance holes." },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "create_cutout",
      description: "Cut a rectangular opening through a planar face: a rectangle sketch on that face, then an extrude-remove. Use this for ports, slots, windows and wall openings. Sketch (0,0) is the face centroid. face defaults to the selected face. Do not invent sketch geometry JSON.",
      parameters: {
        type: "object",
        properties: {
          face: { type: "string", description: "face: or plane: ref. Default: selected planar face." },
          width_mm: { type: "number", description: "Rectangle width in millimetres (sketch X). Required." },
          height_mm: { type: "number", description: "Rectangle height in millimetres (sketch Y). Required." },
          x_mm: { type: "number", description: "Centre X on the face sketch, millimetres. Default 0 (face centroid)." },
          y_mm: { type: "number", description: "Centre Y on the face sketch, millimetres. Default 0." },
          end: { type: "string", description: "through_all or blind. Default through_all." },
          depth_mm: { type: "number", description: "Blind depth in millimetres. Ignored for through_all." },
          name: { type: "string", description: "Name for the extrude feature, e.g. Ethernet Port." },
        },
        required: ["width_mm", "height_mm"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "extrude_profile",
      description: "Sketch a closed polygon (triangle, pentagon, hull outline, keel fin) on a plane or planar face and blind-extrude it. This is how you author non-rectangular solids. points are millimetres in the sketch: (0,0) is the plane origin or face centroid. On Top, +X is right and +Y is forward (use that for a boat bow). Positive draft_deg narrows along the extrude (printable tub/hull if the sketch is the bottom). operation add merges into existing bodies (keel on a hull bottom); remove cuts.",
      parameters: {
        type: "object",
        properties: {
          points: {
            type: "array",
            description: "Closed polygon vertices, at least 3. Each item is [x, y] or {x, y} in millimetres. Do not repeat the first point at the end.",
            items: {
              type: "array",
              items: { type: "number" },
            },
          },
          plane: { type: "string", description: "plane: or face: ref. Default: selected face, else plane:top." },
          depth_mm: { type: "number", description: "Extrude depth in millimetres. Required." },
          draft_deg: { type: "number", description: "Extrude draft in degrees. Positive narrows. Default 0. Use this instead of a Draft feature." },
          operation: { type: "string", description: "new, add, or remove. Default new." },
          flip: { type: "boolean", description: "Extrude the opposite way. Default false." },
          name: { type: "string", description: "Name for the extrude, e.g. Hull or Keel." },
        },
        required: ["points", "depth_mm"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "chamfer",
      description: "Bevel edges. refs are edge: or face: tokens. A face chamfers all of its edges. If refs is omitted, uses the selection, else every face of the selected or last body.",
      parameters: {
        type: "object",
        properties: {
          distance_mm: { type: "number", description: "Chamfer distance in millimetres. Default 1." },
          refs: { type: "array", items: { type: "string" }, description: "edge: and/or face: refs." },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "fillet",
      description: "Round edges. Same ref rules as chamfer.",
      parameters: {
        type: "object",
        properties: {
          radius_mm: { type: "number", description: "Radius in millimetres. Default 2." },
          refs: { type: "array", items: { type: "string" }, description: "edge: and/or face: refs." },
        },
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "add_feature",
      description: `Add any Component feature. kind is one of: ${FEATURE_KINDS.join(", ")}. params keys match feature_kinds in the model context. Lengths are numbers (mm) or strings with units. refs are face:/edge:/body:/region:/spoint:/plane:/axis: tokens. Empty ref fields use the current selection. Prefer extrude_profile for polygons, create_hole for holes, create_cutout for rectangular openings, and create_box for cubes. Do not add a sketch with invented geometry JSON. Do not add kind draft — set draft_deg on extrude_profile.`,
      parameters: {
        type: "object",
        properties: {
          kind: { type: "string" },
          name: { type: "string" },
          params: { type: "object", description: "Parameter map for that kind." },
        },
        required: ["kind"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "edit_feature",
      description: "Change parameters of an existing feature. feature_id is the id from the model context. params keys match that kind.",
      parameters: {
        type: "object",
        properties: {
          feature_id: { type: "string" },
          params: { type: "object" },
          name: { type: "string", description: "Optional new feature name." },
        },
        required: ["feature_id"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "delete_feature",
      description: "Remove a feature from the tree by id.",
      parameters: {
        type: "object",
        properties: { feature_id: { type: "string" } },
        required: ["feature_id"],
      },
    },
  },
  {
    type: "function" as const,
    function: {
      name: "set_part_properties",
      description: "Set a body's name, material, density (g/cm³) and/or colour (sRGB 0..1).",
      parameters: {
        type: "object",
        properties: {
          body_id: { type: "string" },
          name: { type: "string", description: "Bodies-list name, e.g. Bracket." },
          material: { type: "string", description: "A manufacturing material name such as Aluminium 6061 or Steel." },
          density: { type: "number" },
          color: { type: "array", items: { type: "number" }, description: "sRGB 0..1, three numbers." },
          fixed: { type: "boolean", description: "Fixed parts are not moved by transforms or mates." },
        },
      },
    },
  },
];

type Args = Record<string, unknown>;
const num = (v: unknown, fallback: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const str = (v: unknown) => (typeof v === "string" ? v : "");
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

function edgeRefs(api: StudioApi, given: string[]): string[] {
  const snap = api.snapshot();
  const ok = given.filter((r) => r.startsWith("edge:") || r.startsWith("face:"));
  if (ok.length) return ok;
  const fromSel = snap.selection.filter((r) => r.startsWith("edge:") || r.startsWith("face:"));
  if (fromSel.length) return fromSel;
  const bodyId = snap.selection.find((r) => r.startsWith("body:"))?.slice(5)
    ?? snap.result?.bodies.at(-1)?.id;
  const body = snap.result?.bodies.find((b) => b.id === bodyId);
  const faces = (body?.faceInfo ?? []).map((f) => f.ref).filter(Boolean);
  if (faces.length) return faces;
  return (body?.edges ?? []).map((e) => e.ref).filter(Boolean);
}

function planeOrFace(api: StudioApi, given: string): string {
  const snap = api.snapshot();
  const cand = given.trim() || snap.selection.find((r) => r.startsWith("face:") || r.startsWith("plane:")) || "";
  if (cand.startsWith("face:") || cand.startsWith("plane:")) return cand;
  return "plane:top";
}

function faceRef(api: StudioApi, given: string): string | null {
  const snap = api.snapshot();
  const cand = given.trim() || snap.selection.find((r) => r.startsWith("face:") || r.startsWith("plane:")) || "";
  if (cand.startsWith("face:") || cand.startsWith("plane:")) return cand;
  const bodyId = snap.selection.find((r) => r.startsWith("body:"))?.slice(5)
    ?? snap.result?.bodies.at(-1)?.id;
  const body = snap.result?.bodies.find((b) => b.id === bodyId);
  const planar = (body?.faceInfo ?? []).find((f) => f.type === "plane" || f.ref.endsWith(".end") || f.ref.endsWith(".start"));
  return planar?.ref ?? body?.faceInfo?.[0]?.ref ?? null;
}

async function after(api: StudioApi, summary: string): Promise<string> {
  await api.waitIdle();
  return JSON.stringify({ ok: true, summary, model: studioContext(api.snapshot()) });
}

export async function runTool(api: StudioApi, name: string, raw: string): Promise<string> {
  if (api.readOnly) return JSON.stringify({ ok: false, error: "This document is view only." });
  let args: Args = {};
  try {
    args = raw.trim() ? JSON.parse(raw) as Args : {};
  } catch {
    return JSON.stringify({ ok: false, error: "Tool arguments were not valid JSON." });
  }
  try {
    if (name === "create_box") return await createBox(api, args);
    if (name === "create_hole") return await createHole(api, args);
    if (name === "create_cutout") return await createCutout(api, args);
    if (name === "extrude_profile") return await createProfile(api, args);
    if (name === "chamfer" || name === "fillet") return await edgeFeature(api, name, args);
    if (name === "add_feature") return await addFeature(api, args);
    if (name === "edit_feature") return await editFeature(api, args);
    if (name === "delete_feature") return await deleteFeature(api, args);
    if (name === "set_part_properties") return await setProps(api, args);
    return JSON.stringify({ ok: false, error: `Unknown tool ${name}` });
  } catch (e) {
    return JSON.stringify({ ok: false, error: e instanceof Error ? e.message : String(e) });
  }
}

async function createBox(api: StudioApi, args: Args): Promise<string> {
  const snap = api.snapshot();
  const size = Math.abs(num(args.size_mm, 20)) || 20;
  const chamfer = args.chamfer_mm == null ? undefined : Math.abs(num(args.chamfer_mm, 0));
  const sketchId = api.nextId();
  const extrudeId = api.nextId();
  const chamferId = chamfer && chamfer > 0 ? api.nextId() : undefined;
  const keys = api.orderKeys(chamferId ? 3 : 2);
  const name = str(args.name).trim() || "Cube";
  const ops = boxOps({
    tabId: snap.tabId,
    sketchId,
    extrudeId,
    chamferId,
    sketchName: api.nextName("Sketch"),
    extrudeName: name === "Cube" ? api.nextName("Cube") : name,
    chamferName: chamferId ? api.nextName("Chamfer") : undefined,
    sketchOrder: keys[0],
    extrudeOrder: keys[1],
    chamferOrder: keys[2],
    sizeMm: size,
    chamferMm: chamfer,
  });
  const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
  if (!api.apply(op)) return JSON.stringify({ ok: false, error: "The cube could not be added." });
  return after(api, chamferId
    ? `Added ${name}: ${size} mm cube with ${chamfer} mm chamfer (${sketchId}, ${extrudeId}, ${chamferId}).`
    : `Added ${name}: ${size} mm cube (${sketchId}, ${extrudeId}).`);
}

async function createHole(api: StudioApi, args: Args): Promise<string> {
  const face = faceRef(api, str(args.face));
  if (!face) return JSON.stringify({ ok: false, error: "No face to put a hole on. Select a planar face or pass face." });
  const x = num(args.x_mm, 0);
  const y = num(args.y_mm, 0);
  const size = str(args.size).trim();
  const diameter = args.diameter_mm == null ? undefined : Math.abs(num(args.diameter_mm, 0));
  const type = str(args.type).trim() || (size ? "clearance" : "drilled");
  const style = str(args.style).trim() || "simple";
  const end = str(args.end).trim() || "through_all";
  const snap = api.snapshot();
  const sketchId = api.nextId();
  const holeId = api.nextId();
  const keys = api.orderKeys(2);
  const params: Record<string, ParamValue> = {
    points: { t: "refs", v: [`spoint:${sketchId}:${HOLE_POINT_ID}`] },
    style: { t: "choice", v: style },
    type: { t: "choice", v: type },
    standard: { t: "choice", v: str(args.standard).trim() || "iso" },
    size: { t: "text", v: size || "M5" },
    fit: { t: "choice", v: str(args.fit).trim() || "normal" },
    diameter: { t: "expr", v: `${diameter && diameter > 0 ? diameter : 5} mm` },
    end: { t: "choice", v: end },
    depth: { t: "expr", v: `${Math.abs(num(args.depth_mm, 10)) || 10} mm` },
  };
  const ops: Op[] = [
    {
      op: "add_feature",
      tab: snap.tabId,
      feature: {
        id: sketchId,
        name: api.nextName("Sketch"),
        order: keys[0],
        kind: "sketch",
        suppressed: false,
        params: {
          plane: { t: "refs", v: [face] },
          geometry: { t: "json", v: shiftSketch(holeSketch(x, y), faceCentreOffset(snap.result?.bodies, face)) },
          construction: { t: "json", v: [] },
          ...(faceCentreOffset(snap.result?.bodies, face) ? { origin: PROJECTED } : {}),
        },
      },
    },
    {
      op: "add_feature",
      tab: snap.tabId,
      feature: {
        id: holeId,
        name: api.nextName("Hole"),
        order: keys[1],
        kind: "hole",
        suppressed: false,
        params,
      },
    },
  ];
  if (!api.apply({ op: "batch", ops })) return JSON.stringify({ ok: false, error: "The hole could not be added." });
  const dia = params.diameter.t === "expr" ? params.diameter.v : "5 mm";
  const sizeLabel = params.size.t === "text" ? params.size.v : "M5";
  const what = type === "drilled" ? `${dia} drilled` : `${sizeLabel} ${type}`;
  return after(api, `Added ${what} hole on ${face} at (${x}, ${y}) mm (${sketchId}, ${holeId}).`);
}

async function createCutout(api: StudioApi, args: Args): Promise<string> {
  const face = faceRef(api, str(args.face));
  if (!face) return JSON.stringify({ ok: false, error: "No face to cut. Select a planar face or pass face." });
  const width = Math.abs(num(args.width_mm, 0));
  const height = Math.abs(num(args.height_mm, 0));
  if (!(width > 0) || !(height > 0)) {
    return JSON.stringify({ ok: false, error: "width_mm and height_mm must be positive." });
  }
  const x = num(args.x_mm, 0);
  const y = num(args.y_mm, 0);
  const end = str(args.end).trim() === "blind" ? "blind" as const : "through_all" as const;
  const snap = api.snapshot();
  const sketchId = api.nextId();
  const extrudeId = api.nextId();
  const keys = api.orderKeys(2);
  const name = str(args.name).trim() || api.nextName("Cutout");
  const ops = cutoutOps({
    tabId: snap.tabId,
    sketchId,
    extrudeId,
    sketchName: api.nextName("Sketch"),
    extrudeName: name,
    sketchOrder: keys[0],
    extrudeOrder: keys[1],
    face,
    faceShift: faceCentreOffset(snap.result?.bodies, face),
    widthMm: width,
    heightMm: height,
    xMm: x,
    yMm: y,
    end,
    depthMm: args.depth_mm == null ? undefined : Math.abs(num(args.depth_mm, 10)) || 10,
  });
  if (!api.apply({ op: "batch", ops })) return JSON.stringify({ ok: false, error: "The cutout could not be added." });
  const how = end === "blind" ? `blind ${Math.abs(num(args.depth_mm, 10)) || 10} mm` : "through-all";
  return after(api, `Added ${name}: ${width} × ${height} mm ${how} cutout on ${face} at (${x}, ${y}) mm (${sketchId}, ${extrudeId}).`);
}

async function createProfile(api: StudioApi, args: Args): Promise<string> {
  const pts = parsePolygon(args.points);
  if (!pts || Math.abs(polygonArea(pts)) < 1e-6) {
    return JSON.stringify({ ok: false, error: "points must be a closed polygon of at least 3 non-collinear [x, y] millimetre vertices." });
  }
  const depth = Math.abs(num(args.depth_mm, 0));
  if (!(depth > 0)) return JSON.stringify({ ok: false, error: "depth_mm must be positive." });
  const opRaw = str(args.operation).trim();
  const operation = opRaw === "add" || opRaw === "remove" ? opRaw : "new";
  const plane = planeOrFace(api, str(args.plane));
  const snap = api.snapshot();
  const sketchId = api.nextId();
  const extrudeId = api.nextId();
  const keys = api.orderKeys(2);
  const name = str(args.name).trim() || api.nextName("Extrude");
  const draft = args.draft_deg == null ? 0 : num(args.draft_deg, 0);
  const ops = extrudeProfileOps({
    tabId: snap.tabId,
    sketchId,
    extrudeId,
    sketchName: api.nextName("Sketch"),
    extrudeName: name,
    sketchOrder: keys[0],
    extrudeOrder: keys[1],
    plane,
    faceShift: faceCentreOffset(snap.result?.bodies, plane),
    points: pts,
    depthMm: depth,
    draftDeg: draft,
    operation,
    flip: args.flip === true,
  });
  if (!api.apply({ op: "batch", ops })) return JSON.stringify({ ok: false, error: "The profile could not be extruded." });
  const draftNote = draft ? `, ${draft}° draft` : "";
  return after(api, `Added ${name}: ${pts.length}-gon × ${depth} mm${draftNote} on ${plane} (${sketchId}, ${extrudeId}).`);
}

async function edgeFeature(api: StudioApi, kind: "chamfer" | "fillet", args: Args): Promise<string> {
  const snap = api.snapshot();
  const refs = edgeRefs(api, strs(args.refs));
  if (!refs.length) return JSON.stringify({ ok: false, error: "No edges or faces to use. Select a part or pass refs from the model context." });
  const value = kind === "chamfer" ? Math.abs(num(args.distance_mm, 1)) || 1 : Math.abs(num(args.radius_mm, 2)) || 2;
  const id = api.nextId();
  const label = kind === "chamfer" ? "Chamfer" : "Fillet";
  const params: Record<string, ParamValue> = { edges: { t: "refs", v: refs } };
  if (kind === "chamfer") params.distance = { t: "expr", v: `${value} mm` };
  else params.radius = { t: "expr", v: `${value} mm` };
  const ok = api.apply({
    op: "add_feature",
    tab: snap.tabId,
    feature: {
      id,
      name: api.nextName(label),
      order: api.orderAfter(),
      kind,
      suppressed: false,
      params,
    },
  });
  if (!ok) return JSON.stringify({ ok: false, error: `The ${kind} could not be added.` });
  return after(api, `Added ${label} ${value} mm on ${refs.length} ref(s) (${id}).`);
}

/** Fixed parts are not moved (ai-core orient.ts): the params to write, or why not. */
function unfixed(snap: StudioSnapshot, kind: string, params: Record<string, ParamValue>): Record<string, ParamValue> | string {
  const bodies = snap.result?.bodies ?? [];
  const g = guardFixed(kind, params, fixedParts(snap.ps.collections?.[PARTS_COLLECTION]), refOwner(bodies), (id) => bodies.find((b) => b.id === id)?.name ?? id);
  return g ? ("error" in g ? g.error : g.params) : params;
}

async function addFeature(api: StudioApi, args: Args): Promise<string> {
  const kind = str(args.kind).trim();
  if (!kind) return JSON.stringify({ ok: false, error: "kind is required." });
  const raw = (args.params && typeof args.params === "object" && !Array.isArray(args.params) ? args.params : {}) as Args;
  if (kind === "draft") {
    return JSON.stringify({
      ok: false,
      error: "The Draft feature is not in the kernel yet. Use extrude_profile with draft_deg (positive narrows along the extrude), or edit_feature on an existing extrude's draft parameter.",
    });
  }
  if (kind === "sketch") {
    const poly = parsePolygon(raw.geometry) ?? parsePolygon(raw.points);
    if (poly && Math.abs(polygonArea(poly)) > 1e-6) {
      raw.geometry = polygonSketch(poly);
    } else {
      const g = asSketch(raw.geometry);
      if (!g.points.length && !g.entities.length) {
        return JSON.stringify({
          ok: false,
          error: "Sketch geometry is empty or not in Thrivima form. For a hull, triangle or other outline use extrude_profile with points [[x,y],…]. For a rectangular opening use create_cutout. For a hole use create_hole.",
        });
      }
    }
  }
  const { featureDef } = await import("../partstudio/catalog");
  const def = featureDef(kind);
  if (!def) return JSON.stringify({ ok: false, error: `Unknown feature kind "${kind}". Use one of: ${FEATURE_KINDS.join(", ")}.` });
  const snap = api.snapshot();
  const params = unfixed(snap, def.kind, paramsFromArgs(def, raw, snap.selection));
  if (typeof params === "string") return JSON.stringify({ ok: false, error: params });
  const id = api.nextId();
  const name = str(args.name).trim() || api.nextName(def.label);
  const feature: Feature = {
    id,
    name,
    order: api.orderAfter(),
    kind: def.kind,
    suppressed: false,
    params,
  };
  if (!api.apply({ op: "add_feature", tab: snap.tabId, feature })) {
    return JSON.stringify({ ok: false, error: `${def.label} could not be added.` });
  }
  return after(api, `Added ${name} (${id}, ${def.kind}).`);
}

async function editFeature(api: StudioApi, args: Args): Promise<string> {
  const id = str(args.feature_id).replace(/^feature:/, "").trim();
  const snap = api.snapshot();
  const current = snap.ps.features[id] ?? orderedFeatures(snap.ps).find((f) => f.id === id);
  if (!current) return JSON.stringify({ ok: false, error: `No feature ${id}.` });
  const raw = (args.params && typeof args.params === "object" && !Array.isArray(args.params) ? args.params : {}) as Args;
  const { featureDef } = await import("../partstudio/catalog");
  const def = featureDef(current.kind);
  const given: Record<string, ParamValue> = {};
  for (const [key, value] of Object.entries(raw)) {
    const spec = def?.params.find((p) => p.key === key);
    const param = spec ? coerceParam(spec, value, snap.selection) : guessParam(value);
    if (param) given[key] = param;
  }
  const merged = { ...current.params, ...given };
  const held = unfixed(snap, current.kind, merged);
  if (typeof held === "string") return JSON.stringify({ ok: false, error: held });
  // A Mate turned round so its fixed part stays: both picks change.
  if (held !== merged) Object.assign(given, { first: held.first, second: held.second });
  const ops: Op[] = Object.entries(given).map(([key, value]) => ({ op: "set_param", tab: snap.tabId, feature: id, key, value }));
  const name = str(args.name).trim();
  if (name) ops.push({ op: "rename_feature", tab: snap.tabId, feature: id, name });
  if (!ops.length) return JSON.stringify({ ok: false, error: "No parameters to change." });
  const op: Op = ops.length === 1 ? ops[0] : { op: "batch", ops };
  if (!api.apply(op)) return JSON.stringify({ ok: false, error: `${current.name} could not be edited.` });
  return after(api, `Updated ${current.name} (${id}).`);
}

async function deleteFeature(api: StudioApi, args: Args): Promise<string> {
  const id = str(args.feature_id).replace(/^feature:/, "").trim();
  const snap = api.snapshot();
  const current = snap.ps.features[id];
  if (!current) return JSON.stringify({ ok: false, error: `No feature ${id}.` });
  if (!api.apply({ op: "delete_feature", tab: snap.tabId, feature: id })) {
    return JSON.stringify({ ok: false, error: `${current.name} could not be deleted.` });
  }
  return after(api, `Deleted ${current.name} (${id}).`);
}

async function setProps(api: StudioApi, args: Args): Promise<string> {
  const snap = api.snapshot();
  const bodyId = str(args.body_id).replace(/^body:/, "")
    || snap.selection.find((r) => r.startsWith("body:"))?.slice(5)
    || snap.result?.bodies.at(-1)?.id;
  if (!bodyId) return JSON.stringify({ ok: false, error: "No body to set properties on." });
  const next: PartProps = { ...partsMap(snap.ps)[bodyId] };
  if (str(args.name).trim()) next.name = str(args.name).trim();
  if (str(args.material)) next.material = str(args.material);
  if (args.density != null) next.density = num(args.density, 0);
  const color = Array.isArray(args.color) ? args.color.map(Number) : null;
  if (color && color.length >= 3 && color.every(Number.isFinite)) next.color = [color[0], color[1], color[2]];
  if (typeof args.fixed === "boolean") next.fixed = args.fixed;
  const value = serializePartProps(next);
  if (!api.apply({ op: "set_entry", tab: snap.tabId, collection: PARTS_COLLECTION, id: bodyId, value })) {
    return JSON.stringify({ ok: false, error: "Properties could not be saved." });
  }
  return after(api, `Updated properties of body ${bodyId}.`);
}

export function paramsFromArgs(def: FeatureDef, raw: Args, selection: string[]): Record<string, ParamValue> {
  const params: Record<string, ParamValue> = {};
  for (const spec of def.params) {
    const given = Object.prototype.hasOwnProperty.call(raw, spec.key) ? raw[spec.key] : undefined;
    const coerced = given === undefined ? fillRefs(spec, selection, spec.default) : coerceParam(spec, given, selection);
    if (coerced) params[spec.key] = coerced;
  }
  return params;
}

function fillRefs(spec: ParamSpec, selection: string[], fallback: ParamValue): ParamValue {
  const kind = spec.kind;
  if (kind.type !== "refs") return fallback;
  if (fallback.t === "refs" && fallback.v.length) return fallback;
  const picked = selection.filter((r) => acceptsRef(kind.select, r));
  if (!picked.length) return fallback;
  const max = kind.max;
  return { t: "refs", v: max === 1 ? picked.slice(0, 1) : picked };
}

function coerceParam(spec: ParamSpec, v: unknown, selection: string[]): ParamValue | null {
  const k = spec.kind;
  if (k.type === "length" || k.type === "angle" || k.type === "count" || k.type === "scalar") {
    if (typeof v === "number" && Number.isFinite(v)) {
      if (k.type === "angle") return { t: "expr", v: `${v} deg` };
      if (k.type === "count" || k.type === "scalar") return { t: "expr", v: String(v) };
      return { t: "expr", v: `${v} mm` };
    }
    if (typeof v === "string" && v.trim()) return { t: "expr", v: v.trim() };
    return spec.default;
  }
  if (k.type === "bool") return { t: "bool", v: v === true || v === "true" || v === 1 };
  if (k.type === "text") return { t: "text", v: v == null ? "" : String(v) };
  if (k.type === "choice") return { t: "choice", v: v == null ? String(spec.default.t === "choice" ? spec.default.v : "") : String(v) };
  if (k.type === "refs") {
    const given = strs(v);
    const picked = given.length ? given : selection.filter((r) => acceptsRef(k.select, r));
    const max = k.max;
    return { t: "refs", v: max === 1 ? picked.slice(0, 1) : picked };
  }
  if (k.type === "data") return { t: "json", v: spec.key === "geometry" ? asSketch(v) : v };
  return null;
}

function guessParam(v: unknown): ParamValue | null {
  if (typeof v === "boolean") return { t: "bool", v };
  if (typeof v === "number" && Number.isFinite(v)) return { t: "expr", v: String(v) };
  if (typeof v === "string") {
    if (/deg|mm|cm|in|rad|auto/i.test(v) || /^-?\d/.test(v)) return { t: "expr", v };
    return { t: "text", v };
  }
  if (Array.isArray(v) && v.every((x) => typeof x === "string")) return { t: "refs", v: v as string[] };
  if (v && typeof v === "object") return { t: "json", v };
  return null;
}
