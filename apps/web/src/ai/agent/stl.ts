/**
 * R7-G2: an STL attachment's triangles for its 3D preview, binary or ASCII
 * (the server reads the same file for the model: attach::stl_summary).
 * Only the preview chunk imports this.
 */

/** Largest mesh previewed: a 5-million-triangle scan would stall the browser. */
export const MAX_PREVIEW_TRIANGLES = 2_000_000;

/** Vertex positions, three per triangle. */
export function stlPositions(buf: ArrayBuffer): Float32Array {
  const dv = new DataView(buf);
  const n = buf.byteLength >= 84 ? dv.getUint32(80, true) : -1;
  if (n >= 0 && 84 + n * 50 === buf.byteLength) {
    if (n > MAX_PREVIEW_TRIANGLES) throw new Error(`The mesh has ${n.toLocaleString()} triangles; up to ${MAX_PREVIEW_TRIANGLES.toLocaleString()} are previewed.`);
    const out = new Float32Array(n * 9);
    for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) out[i * 9 + k] = dv.getFloat32(84 + i * 50 + 12 + k * 4, true);
    return out;
  }
  const text = new TextDecoder().decode(buf);
  const v: number[] = [];
  for (const m of text.matchAll(/vertex\s+(\S+)\s+(\S+)\s+(\S+)/g)) {
    v.push(Number(m[1]), Number(m[2]), Number(m[3]));
    if (v.length > MAX_PREVIEW_TRIANGLES * 9) throw new Error(`The mesh has more than ${MAX_PREVIEW_TRIANGLES.toLocaleString()} triangles to preview.`);
  }
  const whole = v.length - (v.length % 9);
  if (!whole || v.some((x) => !Number.isFinite(x))) throw new Error("The STL has no triangles to show.");
  return new Float32Array(v.slice(0, whole));
}
