/** Test fixtures: regenerate responses as the server writes them (base64 little-endian arrays). */
import type { RegenResponse, ServerBody, UnchangedBody } from "./regenDecode";

const b64 = (a: ArrayBufferView) => {
  const u = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  let s = "";
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s);
};

/** A one-triangle body whose numbers depend on `seed`, with `hash` when given. */
export function serverBody(id: string, seed: number, hash?: string): ServerBody {
  const p = new Float32Array([seed, 0, 0, 1, seed, 0, 0, 1, seed]);
  return {
    id,
    name: `Part ${id}`,
    kind: "solid",
    ...(hash ? { hash } : {}),
    positions: b64(p),
    normals: b64(new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1])),
    indices: b64(new Uint32Array([0, 1, 2])),
    faces: [{ ref: `face:${id}:1`, start: 0, count: 3, type: "plane", area: seed }],
    edges: [{ ref: `edge:${id}:1`, points: b64(new Float32Array([0, 0, 0, seed, 1, 1])) }, { ref: `edge:${id}:2`, points: b64(new Float32Array([1, 2, 3])), free: true }],
    mass: { volume: seed, area: 1, com: [0, 0, 0] },
    lod: { positions: b64(p), normals: b64(new Float32Array(9)), indices: b64(new Uint32Array([0, 1, 2])), triangles: 1 },
  };
}

export const unchanged = (id: string, hash: string, name = `Part ${id}`): UnchangedBody => ({ id, name, hash, unchanged: true });

/** A whole response around `bodies`. */
export function response(bodies: (ServerBody | UnchangedBody)[], extra: Partial<RegenResponse> = {}): RegenResponse {
  return {
    bodies,
    features: { f1: { status: "ok" as const, ms: 12 } },
    planes: {},
    timings: { total_ms: 40, regen_ms: 30, output_ms: 8, features_rebuilt: 1, features_reused: 4, bodies_sent: bodies.filter((b) => !("unchanged" in b)).length, bodies_unchanged: bodies.filter((b) => "unchanged" in b).length, cache: "partial" as const },
    curves: [{ ref: "curve:c1:a", feature: "c1", points: b64(new Float32Array([0, 1, 2, 3, 4, 5])) }],
    r6: { aliases: { "face:a": "face:b" } },
    ...extra,
  };
}
