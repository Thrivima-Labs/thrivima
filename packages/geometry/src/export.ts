/** Mesh exporters: binary STL and 3MF (3MF preferred: it keeps manifold topology). */
import type { Part } from "./types";

export function toBinaryStl(parts: Part[]): Uint8Array {
  const tris = parts.reduce((n, p) => n + p.indices.length / 3, 0);
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  const header = "GraphiCAD binary STL";
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, tris, true);
  let o = 84;
  for (const p of parts) {
    const P = p.positions;
    for (let t = 0; t < p.indices.length; t += 3) {
      const [a, b, c] = [p.indices[t] * 3, p.indices[t + 1] * 3, p.indices[t + 2] * 3];
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      for (const v of [nx, ny, nz]) { dv.setFloat32(o, v, true); o += 4; }
      for (const i of [a, b, c]) for (let k = 0; k < 3; k++) { dv.setFloat32(o, P[i + k], true); o += 4; }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

/** Minimal 3MF model XML (callers zip it with the standard package parts). */
export function to3mfModelXml(parts: Part[]): string {
  const objs = parts
    .filter((p) => !p.is2d)
    .map((p, k) => {
      const verts: string[] = [];
      for (let i = 0; i < p.positions.length; i += 3)
        verts.push(`<vertex x="${p.positions[i]}" y="${p.positions[i + 1]}" z="${p.positions[i + 2]}"/>`);
      const tris: string[] = [];
      for (let i = 0; i < p.indices.length; i += 3)
        tris.push(`<triangle v1="${p.indices[i]}" v2="${p.indices[i + 1]}" v3="${p.indices[i + 2]}"/>`);
      return `<object id="${k + 1}" type="model"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object>`;
    });
  const items = objs.map((_, k) => `<item objectid="${k + 1}"/>`).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
<resources>${objs.join("")}</resources><build>${items}</build></model>`;
}
