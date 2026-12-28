/**
 * A regenerate response, from bytes to typed arrays. Pure, so it runs the same
 * in the decode worker (regenDecode.worker.ts) and, where there is no Worker,
 * on the main thread (decodeClient.ts).
 *
 * Bodies the server marks `unchanged` stay markers here; serverRegen matches
 * them to the bodies it already holds (regenCache.ts).
 */
import type { RegenBody, RegenResult } from "./regen";

export interface ServerBody {
  id: string; name: string; kind: RegenBody["kind"];
  /** Content hash (16 hex) of everything else in this object. */
  hash?: string;
  positions: string; normals: string; indices: string;
  faces: { ref: string; start: number; count: number; type: string; area?: number; origin?: [number, number, number]; normal?: [number, number, number]; color?: [number, number, number] | null }[];
  edges: { ref: string; points: string; free?: boolean }[];
  mass?: RegenBody["mass"];
  /** sRGB 0..1 from an imported file; the part's own colour overrides it. */
  color?: [number, number, number] | null;
  /** R7-B: sheet metal. */
  sheet?: RegenBody["sheet"];
  /** R8-B: the pre-thread mesh of a part with modeled threads. */
  lod?: { positions: string; normals: string; indices: string; triangles: number };
}

/** A body whose hash was in `known_bodies`: the rest comes from the copy already held. */
export interface UnchangedBody { id: string; name: string; hash: string; unchanged: true }

export interface RegenResponse {
  bodies?: (ServerBody | UnchangedBody)[];
  threads?: RegenResult["threads"]; // R8-A
  features?: RegenResult["features"];
  planes?: RegenResult["planes"];
  timings?: RegenResult["timings"];
  holes?: RegenResult["holes"];
  status?: string;
  sketch_frames?: RegenResult["sketchFrames"];
  projections?: RegenResult["projections"];
  sketch_bounds?: RegenResult["sketchBounds"];
  curves?: { ref: string; feature: string; points: string }[];
  members?: RegenResult["members"];
  r6?: { points3?: RegenResult["points3"]; aliases?: RegenResult["aliases"] };
  thread_models?: RegenResult["thread_models"];
}

export type WireBody = RegenBody | UnchangedBody;

/** A decoded response: bodies (full or unchanged markers), and everything else as RegenResult has it. */
export interface DecodedRegen {
  status?: string;
  bodies: WireBody[];
  rest: Omit<RegenResult, "bodies">;
}

export const isUnchanged = <B extends object>(b: B | UnchangedBody): b is UnchangedBody => (b as UnchangedBody).unchanged === true;

// ---------------------------------------------------------------- base64

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const LOOKUP = /* @__PURE__ */ (() => {
  const t = new Uint8Array(256).fill(255);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

type FromBase64 = (s: string) => Uint8Array;
const nativeFromBase64: FromBase64 | null =
  typeof (Uint8Array as unknown as { fromBase64?: FromBase64 }).fromBase64 === "function"
    ? (s) => (Uint8Array as unknown as { fromBase64: FromBase64 }).fromBase64(s)
    : null;

/**
 * Standard base64 (padding optional) to bytes, in a buffer of exactly that
 * size so typed array views over it need no copy. `atob` plus a charCodeAt
 * loop builds a binary string first; this writes the bytes directly.
 */
export function base64ToBytes(b64: string, useNative = true): Uint8Array {
  if (useNative && nativeFromBase64) return nativeFromBase64(b64);
  let len = b64.length;
  while (len > 0 && b64.charCodeAt(len - 1) === 61 /* = */) len--;
  const out = new Uint8Array((len * 3) >> 2);
  let o = 0;
  let i = 0;
  for (; i + 4 <= len; i += 4) {
    const n = (LOOKUP[b64.charCodeAt(i)] << 18) | (LOOKUP[b64.charCodeAt(i + 1)] << 12) | (LOOKUP[b64.charCodeAt(i + 2)] << 6) | LOOKUP[b64.charCodeAt(i + 3)];
    out[o++] = n >> 16;
    out[o++] = (n >> 8) & 255;
    out[o++] = n & 255;
  }
  const left = len - i;
  if (left >= 2) {
    const n = (LOOKUP[b64.charCodeAt(i)] << 18) | (LOOKUP[b64.charCodeAt(i + 1)] << 12) | (left === 3 ? LOOKUP[b64.charCodeAt(i + 2)] << 6 : 0);
    out[o++] = n >> 16;
    if (left === 3) out[o++] = (n >> 8) & 255;
  }
  return out;
}

const f32 = (b64: string) => {
  const b = base64ToBytes(b64);
  return new Float32Array(b.buffer, b.byteOffset, b.byteLength >> 2);
};
const u32 = (b64: string) => {
  const b = base64ToBytes(b64);
  return new Uint32Array(b.buffer, b.byteOffset, b.byteLength >> 2);
};

// ---------------------------------------------------------------- response

function decodeBody(b: ServerBody | UnchangedBody): WireBody {
  if (isUnchanged(b)) return { id: b.id, name: b.name, hash: b.hash, unchanged: true };
  return {
    id: b.id,
    name: b.name,
    kind: b.kind,
    ...(b.hash ? { hash: b.hash } : {}),
    positions: f32(b.positions),
    normals: f32(b.normals),
    indices: u32(b.indices),
    faces: b.faces.map((f) => (f.color ? { ref: f.ref, start: f.start, count: f.count, color: f.color } : { ref: f.ref, start: f.start, count: f.count })),
    faceInfo: b.faces,
    edges: b.edges.map((e) => ({ ref: e.ref, points: f32(e.points), ...(e.free ? { free: true } : {}) })),
    mass: b.mass,
    ...(b.sheet ? { sheet: b.sheet } : {}),
    ...(b.color ? { color: [b.color[0], b.color[1], b.color[2], 1] as [number, number, number, number] } : {}),
    ...(b.lod ? { lod: { positions: f32(b.lod.positions), normals: f32(b.lod.normals), indices: u32(b.lod.indices), triangles: b.lod.triangles } } : {}), // R8-B
  };
}

/** The parsed JSON, decoded. */
export function decodeRegen(r: RegenResponse): DecodedRegen {
  const rest: Omit<RegenResult, "bodies"> = {
    features: r.features ?? {},
    planes: r.planes ?? {},
    timings: r.timings,
    sketchFrames: r.sketch_frames,
    projections: r.projections,
    ...(r.sketch_bounds && Object.keys(r.sketch_bounds).length ? { sketchBounds: r.sketch_bounds } : {}),
    ...(r.holes?.length ? { holes: r.holes } : {}),
    ...(r.threads?.length ? { threads: r.threads } : {}),
    ...(r.thread_models?.length ? { thread_models: r.thread_models } : {}),
    ...r6Fields(r),
  };
  return { status: r.status, bodies: (r.bodies ?? []).map(decodeBody), rest };
}

/** The response body as text (or bytes), parsed and decoded. */
export function decodeRegenText(text: string): DecodedRegen {
  return decodeRegen((text ? JSON.parse(text) : {}) as RegenResponse);
}

/** The R6 additions to a regeneration (curves, frame members, 3D sketch points, face aliases), when there are any. */
function r6Fields(r: RegenResponse): Partial<RegenResult> {
  const out: Partial<RegenResult> = {};
  if (r.curves?.length) out.curves = r.curves.map((c) => ({ ref: c.ref, feature: c.feature, points: f32(c.points) }));
  if (r.members && Object.keys(r.members).length) out.members = r.members;
  if (r.r6?.points3 && Object.keys(r.r6.points3).length) out.points3 = r.r6.points3;
  if (r.r6?.aliases && Object.keys(r.r6.aliases).length) out.aliases = r.r6.aliases;
  return out;
}

/** Every typed array's buffer in a decoded response, once: what the worker hands over instead of copying. */
export function transferablesOf(d: DecodedRegen): ArrayBuffer[] {
  const seen = new Set<ArrayBuffer>();
  const add = (a: ArrayBufferView | undefined) => {
    if (a && a.buffer instanceof ArrayBuffer) seen.add(a.buffer);
  };
  for (const b of d.bodies) {
    if (isUnchanged(b)) continue;
    add(b.positions);
    add(b.normals);
    add(b.indices);
    for (const e of b.edges ?? []) add(e.points);
    if (b.lod) {
      add(b.lod.positions);
      add(b.lod.normals);
      add(b.lod.indices);
    }
  }
  for (const c of d.rest.curves ?? []) add(c.points);
  return [...seen];
}

// ---------------------------------------------------------------- worker protocol

/** `body` as bytes is handed over (transferred), not copied. */
export type DecodeRequest = { id: number; body: Blob | ArrayBuffer } | { id: number; line: string };
export interface BatchDecodeMeta {
  index: number;
  ok: boolean;
  status?: number;
  message?: string;
}
export type DecodeReply =
  | { id: number; ok: true; result: DecodedRegen; batch?: BatchDecodeMeta }
  | { id: number; ok: false; error: string };

/** Decode one NDJSON envelope line from `/regenerate-batch` without blocking the UI thread. */
export function decodeBatchLineText(line: string): { result: DecodedRegen; batch: BatchDecodeMeta } {
  const env = JSON.parse(line) as { index: number; ok: boolean; result?: RegenResponse; status?: number; message?: string };
  if (!env.ok) {
    return {
      result: { bodies: [], rest: { features: {}, planes: {} } },
      batch: { index: env.index, ok: false, status: env.status, message: env.message },
    };
  }
  return {
    result: decodeRegen(env.result ?? {}),
    batch: { index: env.index, ok: true },
  };
}

const textOf = (b: Blob | ArrayBuffer): Promise<string> => (b instanceof ArrayBuffer ? Promise.resolve(new TextDecoder().decode(b)) : b.text());

/** What the worker does with one message; exported so tests run exactly this. */
export async function handleDecodeRequest(req: DecodeRequest): Promise<{ reply: DecodeReply; transfer: ArrayBuffer[] }> {
  try {
    if ("line" in req) {
      const { result, batch } = decodeBatchLineText(req.line);
      return { reply: { id: req.id, ok: true, result, batch }, transfer: transferablesOf(result) };
    }
    const result = decodeRegenText(await textOf(req.body));
    return { reply: { id: req.id, ok: true, result }, transfer: transferablesOf(result) };
  } catch (e) {
    return { reply: { id: req.id, ok: false, error: e instanceof Error ? e.message : String(e) }, transfer: [] };
  }
}
