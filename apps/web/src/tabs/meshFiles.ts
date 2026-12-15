/**
 * Mesh and package writers for the data tabs' exports: binary STL, 3MF model
 * XML and the 3MF (OPC) zip. Pure functions, so vitest covers them in Node.
 */
import { strToU8, zipSync } from "fflate";

/** One object of a mesh export, already placed (millimetres). */
export interface ExportMesh {
  name: string;
  positions: Float32Array;
  /** Triangle corners into `positions`; null for a plain triangle list. */
  indices: Uint32Array | Uint16Array | null;
}

const triangleCount = (m: ExportMesh) => Math.floor((m.indices ? m.indices.length : m.positions.length / 3) / 3);

/** Binary STL of every mesh, triangles in order. */
export function binaryStl(meshes: readonly ExportMesh[]): Uint8Array {
  const tris = meshes.reduce((n, m) => n + triangleCount(m), 0);
  const buf = new ArrayBuffer(84 + tris * 50);
  const dv = new DataView(buf);
  const header = "GraphiCAD binary STL";
  for (let i = 0; i < header.length; i++) dv.setUint8(i, header.charCodeAt(i));
  dv.setUint32(80, tris, true);
  let o = 84;
  for (const m of meshes) {
    const P = m.positions;
    const I = m.indices;
    const n = triangleCount(m) * 3;
    for (let t = 0; t < n; t += 3) {
      const a = (I ? I[t] : t) * 3;
      const b = (I ? I[t + 1] : t + 1) * 3;
      const c = (I ? I[t + 2] : t + 2) * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2];
      const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      dv.setFloat32(o, nx, true); dv.setFloat32(o + 4, ny, true); dv.setFloat32(o + 8, nz, true);
      o += 12;
      for (const i of [a, b, c]) {
        dv.setFloat32(o, P[i], true); dv.setFloat32(o + 4, P[i + 1], true); dv.setFloat32(o + 8, P[i + 2], true);
        o += 12;
      }
      dv.setUint16(o, 0, true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}

const num = (v: number) => String(Math.round(v * 1e5) / 1e5);
const xmlAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * 3MF model XML, one object and one build item per mesh. Tessellations repeat
 * a vertex for every face that touches it; welding them back (0.1 µm grid)
 * gives slicers the closed, shared-vertex mesh the format expects.
 */
export function threeMfModel(meshes: readonly ExportMesh[]): string {
  const objects: string[] = [];
  const items: string[] = [];
  for (const m of meshes) {
    const P = m.positions;
    const I = m.indices;
    const ids = new Map<string, number>();
    const verts: string[] = [];
    const remap = new Uint32Array(P.length / 3);
    for (let v = 0; v < remap.length; v++) {
      const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
      const key = `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
      let id = ids.get(key);
      if (id === undefined) {
        id = ids.size;
        ids.set(key, id);
        verts.push(`<vertex x="${num(x)}" y="${num(y)}" z="${num(z)}"/>`);
      }
      remap[v] = id;
    }
    const tris: string[] = [];
    const n = triangleCount(m) * 3;
    for (let t = 0; t < n; t += 3) {
      const a = remap[I ? I[t] : t], b = remap[I ? I[t + 1] : t + 1], c = remap[I ? I[t + 2] : t + 2];
      // Welding collapses slivers to lines; 3MF forbids degenerate triangles.
      if (a === b || b === c || a === c) continue;
      tris.push(`<triangle v1="${a}" v2="${b}" v3="${c}"/>`);
    }
    if (!tris.length) continue;
    const id = objects.length + 1;
    objects.push(`<object id="${id}" type="model" name="${xmlAttr(m.name)}"><mesh><vertices>${verts.join("")}</vertices><triangles>${tris.join("")}</triangles></mesh></object>`);
    items.push(`<item objectid="${id}"/>`);
  }
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">` +
    `<metadata name="Application">GraphiCAD</metadata>` +
    `<resources>${objects.join("")}</resources><build>${items.join("")}</build></model>`
  );
}

const CONTENT_TYPES =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
  `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
  `<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>` +
  `</Types>`;

const RELS =
  `<?xml version="1.0" encoding="UTF-8"?>\n` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>` +
  `</Relationships>`;

/**
 * A 3MF package: the model XML zipped with the two OPC parts every reader
 * looks for first. A bare model XML is not a 3MF file (DT-12).
 */
export function zip3mf(model: string | Uint8Array): Uint8Array {
  return zipSync(
    {
      "[Content_Types].xml": strToU8(CONTENT_TYPES),
      "_rels/.rels": strToU8(RELS),
      "3D/3dmodel.model": typeof model === "string" ? strToU8(model) : model,
    },
    { level: 6 },
  );
}
