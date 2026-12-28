/**
 * Multi-angle 6-view shaded contact sheet renderer + exact millimeter geometric
 * blueprint extractor for STL meshes and imported bodies.
 *
 * Powers the "STL -> Parametric CAD / STEP Clone" AI reverse-engineering workflow:
 *  1. Renders a labeled 3×2 orthographic + isometric PNG contact sheet
 *     (Isometric, Top +Z, Front -Y, Back-Left, Right +X, Bottom -Z) with exact
 *     projected mm dimensions (pure Canvas 2D — zero WebGL context overhead).
 *  2. Extracts deterministic millimeter geometry directly from the triangle mesh:
 *     - Bounding box, volume, surface area, triangle count
 *     - Dominant planar elevation levels along X, Y, and Z (area-weighted)
 *     - Horizontal cross-section contours at key Z heights, detecting outer
 *       profiles, circular holes/bosses (exact [x, y] center & diameter), and
 *       rectangular cutouts
 *     - Prismatic vs. organic classification score so AI picks extrude/revolve
 *       vs. loft/surface/deform appropriately.
 */

type V3 = [number, number, number];
type V2 = [number, number];

function norm(v: V3): V3 {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;

export interface CameraSpec {
  id: string;
  label: string;
  eye: V3;
  up: V3;
  axes: [string, string];
}

export const SIX_VIEWS: readonly CameraSpec[] = [
  { id: "iso_front", label: "Isometric (+X -Y +Z)", eye: norm([1, -1.15, 0.85]), up: [0, 0, 1], axes: ["", ""] },
  { id: "top", label: "Top (+Z)", eye: [0, 0, 1], up: [0, 1, 0], axes: ["X", "Y"] },
  { id: "front", label: "Front (-Y)", eye: [0, -1, 0], up: [0, 0, 1], axes: ["X", "Z"] },
  { id: "iso_back", label: "Back-Left (-X +Y +Z)", eye: norm([-1, 1.15, 0.75]), up: [0, 0, 1], axes: ["", ""] },
  { id: "right", label: "Right (+X)", eye: [1, 0, 0], up: [0, 0, 1], axes: ["Y", "Z"] },
  { id: "bottom", label: "Bottom (-Z)", eye: [0, 0, -1], up: [0, -1, 0], axes: ["X", "Y"] },
];

export interface PlanarLevel {
  axis: "X" | "Y" | "Z";
  coord_mm: number;
  direction: "+" | "-";
  area_mm2: number;
}

export interface DetectedFeature2D {
  kind: "circle" | "rectangle" | "polygon";
  role: "outer" | "hole";
  center_mm: [number, number];
  diameter_mm?: number;
  size_mm?: [number, number];
  area_mm2: number;
  vertices?: number;
}

export interface SliceBlueprint {
  z_mm: number;
  loops: DetectedFeature2D[];
}

export interface MeshBlueprint {
  triangles: number;
  bbox_mm: { min: V3; max: V3; size: V3; center: V3 };
  volume_mm3: number;
  area_mm2: number;
  planar_levels: { X: PlanarLevel[]; Y: PlanarLevel[]; Z: PlanarLevel[] };
  slices_z: SliceBlueprint[];
  detected_circles: { center_xy_mm: [number, number]; diameter_mm: number; role: "outer" | "hole"; z_levels_mm: number[] }[];
  prismatic_score: number;
  organic_warning?: string;
}

/**
 * Pure geometric analyzer for a triangle mesh (`positions` + optional `indices`).
 * Extracts bounding box, signed volume, area, dominant axis-aligned planar levels,
 * horizontal Z cross-sections, circular holes/bosses, and prismatic vs organic score.
 */
export function analyzeMeshBlueprint(
  positions: Float32Array,
  indices?: Uint32Array | null,
  customSliceZ?: readonly number[],
): MeshBlueprint {
  const vertCount = Math.floor(positions.length / 3);
  const triIndices = indices ?? Uint32Array.from({ length: vertCount }, (_, i) => i);
  const triCount = Math.floor(triIndices.length / 3);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const x = positions[3 * i], y = positions[3 * i + 1], z = positions[3 * i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) {
    minX = minY = minZ = maxX = maxY = maxZ = 0;
  }
  const size: V3 = [round3(maxX - minX), round3(maxY - minY), round3(maxZ - minZ)];
  const center: V3 = [round3((minX + maxX) / 2), round3((minY + maxY) / 2), round3((minZ + maxZ) / 2)];

  // Accumulate volume, surface area, planar axis-aligned face clusters, and prismatic area.
  let signedVol6 = 0;
  let totalArea = 0;
  let axisOrCylArea = 0;
  const clusters: Record<"X" | "Y" | "Z", Map<string, { sumCoord: number; area: number; dir: "+" | "-" }>> = {
    X: new Map(),
    Y: new Map(),
    Z: new Map(),
  };

  for (let t = 0; t < triCount; t++) {
    const i0 = triIndices[3 * t], i1 = triIndices[3 * t + 1], i2 = triIndices[3 * t + 2];
    const ax = positions[3 * i0], ay = positions[3 * i0 + 1], az = positions[3 * i0 + 2];
    const bx = positions[3 * i1], by = positions[3 * i1 + 1], bz = positions[3 * i1 + 2];
    const cx = positions[3 * i2], cy = positions[3 * i2 + 1], cz = positions[3 * i2 + 2];

    // Signed tetrahedron volume * 6
    signedVol6 += ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);

    const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
    const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    const nlen = Math.hypot(nx, ny, nz);
    if (nlen < 1e-12) continue;
    const area = 0.5 * nlen;
    totalArea += area;

    const ux = nx / nlen, uy = ny / nlen, uz = nz / nlen;
    const absX = Math.abs(ux), absY = Math.abs(uy), absZ = Math.abs(uz);

    // Axis-aligned planar faces (within ~4° of X/Y/Z) OR vertical cylindrical walls (|nz| < 0.08).
    if (absZ > 0.996) {
      axisOrCylArea += area;
      const z = (az + bz + cz) / 3;
      const dir: "+" | "-" = uz >= 0 ? "+" : "-";
      const bucket = `${dir}:${Math.round(z * 4)}`; // 0.25 mm bucket
      const cur = clusters.Z.get(bucket) ?? { sumCoord: 0, area: 0, dir };
      cur.sumCoord += z * area;
      cur.area += area;
      clusters.Z.set(bucket, cur);
    } else if (absX > 0.996) {
      axisOrCylArea += area;
      const x = (ax + bx + cx) / 3;
      const dir: "+" | "-" = ux >= 0 ? "+" : "-";
      const bucket = `${dir}:${Math.round(x * 4)}`;
      const cur = clusters.X.get(bucket) ?? { sumCoord: 0, area: 0, dir };
      cur.sumCoord += x * area;
      cur.area += area;
      clusters.X.set(bucket, cur);
    } else if (absY > 0.996) {
      axisOrCylArea += area;
      const y = (ay + by + cy) / 3;
      const dir: "+" | "-" = uy >= 0 ? "+" : "-";
      const bucket = `${dir}:${Math.round(y * 4)}`;
      const cur = clusters.Y.get(bucket) ?? { sumCoord: 0, area: 0, dir };
      cur.sumCoord += y * area;
      cur.area += area;
      clusters.Y.set(bucket, cur);
    } else if (absZ < 0.08 || absX < 0.08 || absY < 0.08) {
      // Cylindrical/extruded side walls orthogonal to a principal axis.
      axisOrCylArea += area * 0.85;
    }
  }

  const minSignificantArea = Math.max(1.0, totalArea * 0.005);
  const finalizeLevels = (axis: "X" | "Y" | "Z"): PlanarLevel[] =>
    [...clusters[axis].values()]
      .filter((c) => c.area >= minSignificantArea)
      .map((c) => ({
        axis,
        coord_mm: round2(c.sumCoord / c.area),
        direction: c.dir,
        area_mm2: round2(c.area),
      }))
      .sort((a, b) => b.area_mm2 - a.area_mm2)
      .slice(0, 10)
      .sort((a, b) => a.coord_mm - b.coord_mm);

  const planar_levels = {
    X: finalizeLevels("X"),
    Y: finalizeLevels("Y"),
    Z: finalizeLevels("Z"),
  };

  // Pick informative Z slice heights: midpoints between distinct dominant Z levels (or 20%, 50%, 80% of Z).
  let sliceHeights: number[];
  if (customSliceZ?.length) {
    sliceHeights = [...new Set(customSliceZ.filter((z) => Number.isFinite(z)))].slice(0, 8);
  } else {
    const zCoords = [...new Set(planar_levels.Z.map((l) => l.coord_mm))].sort((a, b) => a - b);
    const mids: number[] = [];
    for (let i = 0; i + 1 < zCoords.length; i++) {
      if (zCoords[i + 1] - zCoords[i] > 0.4) mids.push(round2((zCoords[i] + zCoords[i + 1]) / 2));
    }
    if (mids.length === 0 && maxZ - minZ > 0.2) {
      mids.push(round2(minZ + (maxZ - minZ) * 0.25), round2(minZ + (maxZ - minZ) * 0.5), round2(minZ + (maxZ - minZ) * 0.75));
    }
    sliceHeights = mids.slice(0, 6);
  }

  const slices_z: SliceBlueprint[] = [];
  const circleMap = new Map<string, { sumX: number; sumY: number; sumD: number; count: number; role: "outer" | "hole"; zLevels: number[] }>();

  for (const z of sliceHeights) {
    const loops = sliceMeshAtZ(positions, triIndices, triCount, z);
    if (loops.length) {
      slices_z.push({ z_mm: z, loops });
      for (const lp of loops) {
        if (lp.kind === "circle" && lp.diameter_mm) {
          const key = `${lp.role}:${Math.round(lp.center_mm[0] * 2)}:${Math.round(lp.center_mm[1] * 2)}:${Math.round(lp.diameter_mm * 2)}`;
          const entry = circleMap.get(key) ?? { sumX: 0, sumY: 0, sumD: 0, count: 0, role: lp.role, zLevels: [] };
          entry.sumX += lp.center_mm[0];
          entry.sumY += lp.center_mm[1];
          entry.sumD += lp.diameter_mm;
          entry.count += 1;
          entry.zLevels.push(z);
          circleMap.set(key, entry);
        }
      }
    }
  }

  const detected_circles = [...circleMap.values()]
    .map((c) => ({
      center_xy_mm: [round2(c.sumX / c.count), round2(c.sumY / c.count)] as [number, number],
      diameter_mm: round2(c.sumD / c.count),
      role: c.role,
      z_levels_mm: c.zLevels,
    }))
    .sort((a, b) => (a.role === b.role ? b.diameter_mm - a.diameter_mm : a.role === "hole" ? -1 : 1))
    .slice(0, 32);

  const prismatic_score = totalArea > 1e-6 ? round2(Math.min(1, axisOrCylArea / totalArea)) : 0;
  return {
    triangles: triCount,
    bbox_mm: {
      min: [round3(minX), round3(minY), round3(minZ)],
      max: [round3(maxX), round3(maxY), round3(maxZ)],
      size,
      center,
    },
    volume_mm3: round2(Math.abs(signedVol6) / 6),
    area_mm2: round2(totalArea),
    planar_levels,
    slices_z,
    detected_circles,
    prismatic_score,
    ...(prismatic_score < 0.35
      ? {
          organic_warning:
            "This STL is predominantly free-form/organic (low planar/axial score). Consider loft/surface/deform tools or keeping it as a mesh solid instead of prismatic extrudes.",
        }
      : {}),
  };
}

/** Intersect triangle mesh with horizontal plane Z = zSlice and stitch segments into 2D loops. */
function sliceMeshAtZ(positions: Float32Array, tri: Uint32Array, triCount: number, zSlice: number): DetectedFeature2D[] {
  const segs: [V2, V2][] = [];
  for (let t = 0; t < triCount; t++) {
    const idx = [tri[3 * t], tri[3 * t + 1], tri[3 * t + 2]];
    const pts: V3[] = idx.map((i) => [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]]);
    const hits: V2[] = [];
    for (let e = 0; e < 3; e++) {
      const p0 = pts[e], p1 = pts[(e + 1) % 3];
      const d0 = p0[2] - zSlice, d1 = p1[2] - zSlice;
      if ((d0 < 0 && d1 >= 0) || (d1 < 0 && d0 >= 0)) {
        const denom = d1 - d0;
        if (Math.abs(denom) < 1e-12) continue;
        const u = -d0 / denom;
        hits.push([p0[0] + u * (p1[0] - p0[0]), p0[1] + u * (p1[1] - p0[1])]);
      }
    }
    if (hits.length === 2) {
      const dx = hits[1][0] - hits[0][0], dy = hits[1][1] - hits[0][1];
      if (dx * dx + dy * dy > 1e-8) segs.push([hits[0], hits[1]]);
    }
  }
  if (!segs.length) return [];

  // Stitch endpoints within 0.05 mm into closed polygons.
  const snapKey = (p: V2) => `${Math.round(p[0] * 20)},${Math.round(p[1] * 20)}`;
  const adj = new Map<string, { pt: V2; segIdx: number; other: V2 }[]>();
  const addEdge = (a: V2, b: V2, segIdx: number) => {
    const ka = snapKey(a);
    const list = adj.get(ka) ?? [];
    list.push({ pt: a, segIdx, other: b });
    adj.set(ka, list);
  };
  for (let i = 0; i < segs.length; i++) {
    addEdge(segs[i][0], segs[i][1], i);
    addEdge(segs[i][1], segs[i][0], i);
  }

  const used = new Uint8Array(segs.length);
  const rawLoops: { pts: V2[]; area: number; minX: number; maxX: number; minY: number; maxY: number }[] = [];

  for (let s = 0; s < segs.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const loop: V2[] = [segs[s][0], segs[s][1]];
    const startKey = snapKey(loop[0]);
    for (let guard = 0; guard < 2000; guard++) {
      const tip = loop[loop.length - 1];
      const tipKey = snapKey(tip);
      if (loop.length >= 3 && tipKey === startKey) break;
      const nextList = adj.get(tipKey);
      const next = nextList?.find((e) => !used[e.segIdx]);
      if (!next) break;
      used[next.segIdx] = 1;
      loop.push(next.other);
    }
    if (loop.length < 4) continue;
    let area2 = 0;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < loop.length - 1; i++) {
      const [x0, y0] = loop[i], [x1, y1] = loop[i + 1];
      area2 += x0 * y1 - x1 * y0;
      if (x0 < minX) minX = x0; if (x0 > maxX) maxX = x0;
      if (y0 < minY) minY = y0; if (y0 > maxY) maxY = y0;
    }
    const area = Math.abs(area2) * 0.5;
    if (area < 0.5) continue;
    rawLoops.push({ pts: loop.slice(0, -1), area, minX, maxX, minY, maxY });
  }

  if (!rawLoops.length) return [];
  rawLoops.sort((a, b) => b.area - a.area);

  // Classify each loop as outer vs hole by bounding-box containment inside a larger loop.
  const out: DetectedFeature2D[] = [];
  for (let i = 0; i < rawLoops.length && out.length < 16; i++) {
    const l = rawLoops[i];
    const insideLarger = rawLoops
      .slice(0, i)
      .some((o) => l.minX >= o.minX - 0.1 && l.maxX <= o.maxX + 0.1 && l.minY >= o.minY - 0.1 && l.maxY <= o.maxY + 0.1);
    const role: "outer" | "hole" = insideLarger ? "hole" : "outer";
    const w = l.maxX - l.minX, h = l.maxY - l.minY;
    const cx = (l.minX + l.maxX) / 2, cy = (l.minY + l.maxY) / 2;

    // Circularity check: aspect ratio ~1 and all points within 4% of mean radius (and >= 8 vertices).
    let isCircle = false;
    let meanR = 0;
    if (l.pts.length >= 8 && Math.min(w, h) > 0.5 && Math.max(w, h) / Math.min(w, h) < 1.08) {
      let sumR = 0;
      const rs = l.pts.map(([x, y]) => {
        const r = Math.hypot(x - cx, y - cy);
        sumR += r;
        return r;
      });
      meanR = sumR / rs.length;
      const maxDev = rs.reduce((m, r) => Math.max(m, Math.abs(r - meanR)), 0);
      if (meanR > 0.3 && maxDev / meanR < 0.045) isCircle = true;
    }

    if (isCircle) {
      out.push({
        kind: "circle",
        role,
        center_mm: [round2(cx), round2(cy)],
        diameter_mm: round2(meanR * 2),
        area_mm2: round2(l.area),
      });
    } else if (w > 0.2 && h > 0.2 && Math.abs(l.area - w * h) / (w * h) < 0.04) {
      out.push({
        kind: "rectangle",
        role,
        center_mm: [round2(cx), round2(cy)],
        size_mm: [round2(w), round2(h)],
        area_mm2: round2(l.area),
      });
    } else {
      out.push({
        kind: "polygon",
        role,
        center_mm: [round2(cx), round2(cy)],
        size_mm: [round2(w), round2(h)],
        area_mm2: round2(l.area),
        vertices: l.pts.length,
      });
    }
  }
  return out;
}

/**
 * Render a crisp 6-angle shaded orthographic + isometric PNG contact sheet
 * (1080 × 748 px) directly from `positions` + `indices` on an offscreen 2D canvas.
 * Returns `{ media_type: "image/png", data: base64 }` or null when Canvas 2D is unavailable.
 */
export function renderMeshContactSheet(
  positions: Float32Array,
  indices: Uint32Array | null | undefined,
  opts: { title?: string; sizeMm?: readonly [number, number, number]; colour?: [number, number, number] } = {},
): { media_type: "image/png"; data: string } | null {
  if (typeof document === "undefined") return null;
  const vertCount = Math.floor(positions.length / 3);
  if (vertCount < 3) return null;

  const cellW = 360, cellH = 350, headerH = 44;
  const cols = 3, rows = 2;
  const W = cellW * cols, H = headerH + cellH * rows;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Clean light engineering blueprint sheet background
  ctx.fillStyle = "#f8fafc";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#0f172a";
  ctx.fillRect(0, 0, W, headerH);
  ctx.fillStyle = "#f8fafc";
  ctx.font = "600 15px system-ui, -apple-system, sans-serif";
  const sz = opts.sizeMm;
  const headerText = `${opts.title || "Imported Mesh"}  —  6-View Engineering Contact Sheet${sz ? `   (${sz[0]} × ${sz[1]} × ${sz[2]} mm)` : ""}`;
  ctx.fillText(headerText, 16, 27);

  const tri = indices ?? Uint32Array.from({ length: vertCount }, (_, i) => i);
  const totalTris = Math.floor(tri.length / 3);
  // Decimate stride if huge mesh so 6 views still paint quickly in-browser (<150 ms).
  const maxTrisPerView = 60_000;
  const stride = totalTris > maxTrisPerView ? Math.ceil(totalTris / maxTrisPerView) : 1;
  const baseRgb = opts.colour ?? [118, 145, 178];

  SIX_VIEWS.forEach((cam, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const ox = col * cellW;
    const oy = headerH + row * cellH;

    // Cell frame & subtle grid
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(ox + 1, oy + 1, cellW - 2, cellH - 2);
    ctx.strokeStyle = "#cbd5e1";
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, cellW - 1, cellH - 1);

    const fwd: V3 = [-cam.eye[0], -cam.eye[1], -cam.eye[2]];
    const right = norm(cross(fwd, cam.up));
    const up = norm(cross(right, fwd));
    // Light slightly offset from camera so all 6 views are crisply legible.
    const light = norm([cam.eye[0] * 0.75 + right[0] * 0.35 + up[0] * 0.55, cam.eye[1] * 0.75 + right[1] * 0.35 + up[1] * 0.55, cam.eye[2] * 0.75 + right[2] * 0.35 + up[2] * 0.55]);

    const sx = new Float32Array(vertCount);
    const sy = new Float32Array(vertCount);
    const szBuf = new Float32Array(vertCount);
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (let i = 0; i < vertCount; i++) {
      const p: V3 = [positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]];
      const rx = dot(p, right), ry = dot(p, up), rz = dot(p, fwd);
      sx[i] = rx; sy[i] = ry; szBuf[i] = rz;
      if (rx < x0) x0 = rx; if (rx > x1) x1 = rx;
      if (ry < y0) y0 = ry; if (ry > y1) y1 = ry;
    }

    const padTop = 34, padSide = 26, padBot = 28;
    const drawW = cellW - 2 * padSide;
    const drawH = cellH - padTop - padBot;
    const spanX = x1 - x0 || 1;
    const spanY = y1 - y0 || 1;
    const k = Math.min(drawW / spanX, drawH / spanY);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const midX = ox + cellW / 2;
    const midY = oy + padTop + drawH / 2;

    const proj: { a: number; b: number; c: number; light: number; depth: number }[] = [];
    for (let t = 0; t < totalTris; t += stride) {
      const a = tri[3 * t], b = tri[3 * t + 1], c = tri[3 * t + 2];
      const pa: V3 = [positions[3 * a], positions[3 * a + 1], positions[3 * a + 2]];
      const pb: V3 = [positions[3 * b], positions[3 * b + 1], positions[3 * b + 2]];
      const pc: V3 = [positions[3 * c], positions[3 * c + 1], positions[3 * c + 2]];
      const nrm = cross([pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]]);
      const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
      if (len < 1e-12) continue;
      const lVal = Math.abs(dot(nrm, light)) / len;
      proj.push({ a, b, c, light: lVal, depth: (szBuf[a] + szBuf[b] + szBuf[c]) / 3 });
    }
    proj.sort((p, q) => q.depth - p.depth);

    ctx.lineWidth = 0.5;
    for (const f of proj) {
      const shade = 0.42 + 0.58 * f.light;
      ctx.fillStyle = ctx.strokeStyle = `rgb(${Math.round(baseRgb[0] * shade)} ${Math.round(baseRgb[1] * shade)} ${Math.round(baseRgb[2] * shade)})`;
      ctx.beginPath();
      ctx.moveTo(midX + (sx[f.a] - cx) * k, midY - (sy[f.a] - cy) * k);
      ctx.lineTo(midX + (sx[f.b] - cx) * k, midY - (sy[f.b] - cy) * k);
      ctx.lineTo(midX + (sx[f.c] - cx) * k, midY - (sy[f.c] - cy) * k);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // View label (top-left) and projected mm dimensions (bottom-right)
    ctx.fillStyle = "#0f172a";
    ctx.font = "600 12px system-ui, -apple-system, sans-serif";
    ctx.fillText(cam.label, ox + 10, oy + 20);
    if (cam.axes[0]) {
      ctx.fillStyle = "#475569";
      ctx.font = "500 11px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(`${cam.axes[0]}: ${round2(x1 - x0)} mm  ·  ${cam.axes[1]}: ${round2(y1 - y0)} mm`, ox + 10, oy + cellH - 10);
    }
  });

  const dataUrl = canvas.toDataURL("image/png");
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  return { media_type: "image/png", data: dataUrl.slice(comma + 1) };
}

export interface ColoredMesh {
  name?: string;
  positions: Float32Array;
  indices?: Uint32Array | null;
  /** sRGB 0..255 */
  rgb: [number, number, number];
  /** 0..1: metals get brighter crisp specular highlights. */
  metalness?: number;
  /** Optional row-major 4×4 world transform (assembly instance pose). */
  transform?: readonly number[] | null;
}

const DESIGN_VIEWS: readonly CameraSpec[] = [
  { id: "hero", label: "Hero Isometric", eye: norm([1.05, -1.2, 0.78]), up: [0, 0, 1], axes: ["", ""] },
  { id: "front_left", label: "Front-Left 3/4", eye: norm([-1.05, -1.15, 0.65]), up: [0, 0, 1], axes: ["", ""] },
  { id: "top", label: "Top (+Z)", eye: [0, 0, 1], up: [0, 1, 0], axes: ["X", "Y"] },
  { id: "front", label: "Front (-Y)", eye: [0, -1, 0], up: [0, 0, 1], axes: ["X", "Z"] },
  { id: "right", label: "Right (+X)", eye: [1, 0, 0], up: [0, 0, 1], axes: ["Y", "Z"] },
  { id: "back", label: "Back-Right 3/4", eye: norm([0.95, 1.2, 0.72]), up: [0, 0, 1], axes: ["", ""] },
];

/** Apply an optional row-major 4×4 matrix to a mesh's flat XYZ buffer. */
export function applyRowMajorTransform(positions: Float32Array, m?: readonly number[] | null): Float32Array {
  if (!m || m.length < 16) return positions;
  const out = new Float32Array(positions.length);
  const [m0, m1, m2, m3, m4, m5, m6, m7, m8, m9, m10, m11] = m;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    out[i] = m0 * x + m1 * y + m2 * z + m3;
    out[i + 1] = m4 * x + m5 * y + m6 * z + m7;
    out[i + 2] = m8 * x + m9 * y + m10 * z + m11;
  }
  return out;
}

/** Compute world bounding box across multiple meshes (after transforms). */
export function computeMeshesBbox(meshes: readonly ColoredMesh[]): { min: V3; max: V3; size: V3; triangles: number } {
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  let triangles = 0;
  for (const mesh of meshes) {
    const pos = applyRowMajorTransform(mesh.positions, mesh.transform);
    const n = Math.floor(pos.length / 3);
    triangles += mesh.indices ? Math.floor(mesh.indices.length / 3) : Math.floor(n / 3);
    for (let i = 0; i < n; i++) {
      const x = pos[3 * i], y = pos[3 * i + 1], z = pos[3 * i + 2];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
    }
  }
  if (!Number.isFinite(minX)) minX = minY = minZ = maxX = maxY = maxZ = 0;
  return {
    min: [round2(minX), round2(minY), round2(minZ)],
    max: [round2(maxX), round2(maxY), round2(maxZ)],
    size: [round2(maxX - minX), round2(maxY - minY), round2(maxZ - minZ)],
    triangles,
  };
}

/**
 * Render a 6-angle colored studio visual-review contact sheet for a Component
 * (multi-body) or an entire Assembly. Used by `inspect_design_views` so the AI
 * can visually inspect proportions, silhouette, edge breaks, clearances, and
 * CMF color harmony before finishing a build.
 */
export function renderDesignContactSheet(
  meshes: readonly ColoredMesh[],
  opts: { title?: string; sizeMm?: V3 } = {},
): { media_type: "image/png"; data: string } | null {
  if (typeof document === "undefined" || !meshes.length) return null;

  // Prepare transformed meshes & total triangle budget for smooth <150ms rendering.
  const prepared = meshes
    .filter((m) => m.positions.length >= 9)
    .map((m) => {
      const pos = applyRowMajorTransform(m.positions, m.transform);
      const vCount = Math.floor(pos.length / 3);
      const tri = m.indices ?? Uint32Array.from({ length: vCount }, (_, i) => i);
      return { pos, vCount, tri, triCount: Math.floor(tri.length / 3), rgb: m.rgb, metal: m.metalness ?? 0 };
    });
  if (!prepared.length) return null;

  const totalSceneTris = prepared.reduce((s, m) => s + m.triCount, 0);
  const maxTrisPerView = 55_000;
  const stride = totalSceneTris > maxTrisPerView ? Math.ceil(totalSceneTris / maxTrisPerView) : 1;

  const cols = 3, rows = 2;
  const cellW = 420, cellH = 340, headerH = 42;
  const W = cols * cellW, H = headerH + rows * cellH;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  // Warm studio editorial contact sheet background
  ctx.fillStyle = "#f2efe9";
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "#1c1e22";
  ctx.fillRect(0, 0, W, headerH);
  ctx.fillStyle = "#f6f4ef";
  ctx.font = "600 15px system-ui, -apple-system, sans-serif";
  const sz = opts.sizeMm;
  ctx.fillText(
    `${opts.title || "Design Visual Review"}  —  6-Angle Studio Check${sz ? `   (${sz[0]} × ${sz[1]} × ${sz[2]} mm)` : ""}`,
    16,
    27,
  );

  DESIGN_VIEWS.forEach((cam, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const ox = col * cellW;
    const oy = headerH + row * cellH;

    // Warm sunlit studio backdrop gradient per cell
    const grad = ctx.createLinearGradient(ox, oy, ox, oy + cellH);
    grad.addColorStop(0, "#faf8f3");
    grad.addColorStop(1, "#ece7dc");
    ctx.fillStyle = grad;
    ctx.fillRect(ox + 1, oy + 1, cellW - 2, cellH - 2);
    ctx.strokeStyle = "#d9d3c7";
    ctx.lineWidth = 1;
    ctx.strokeRect(ox + 0.5, oy + 0.5, cellW - 1, cellH - 1);

    const fwd: V3 = [-cam.eye[0], -cam.eye[1], -cam.eye[2]];
    const right = norm(cross(fwd, cam.up));
    const up = norm(cross(right, fwd));
    const keyL = norm([
      cam.eye[0] * 0.65 - right[0] * 0.45 + up[0] * 0.62,
      cam.eye[1] * 0.65 - right[1] * 0.45 + up[1] * 0.62,
      cam.eye[2] * 0.65 - right[2] * 0.45 + up[2] * 0.62,
    ]);
    const fillL = norm([
      cam.eye[0] * 0.4 + right[0] * 0.72 - up[0] * 0.15,
      cam.eye[1] * 0.4 + right[1] * 0.72 - up[1] * 0.15,
      cam.eye[2] * 0.4 + right[2] * 0.72 - up[2] * 0.15,
    ]);
    const halfKey = norm([keyL[0] + cam.eye[0], keyL[1] + cam.eye[1], keyL[2] + cam.eye[2]]);

    // Project all meshes into camera space to find shared tight fit.
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    const projected = prepared.map((m) => {
      const sx = new Float32Array(m.vCount);
      const sy = new Float32Array(m.vCount);
      const szBuf = new Float32Array(m.vCount);
      for (let i = 0; i < m.vCount; i++) {
        const p: V3 = [m.pos[3 * i], m.pos[3 * i + 1], m.pos[3 * i + 2]];
        const rx = dot(p, right), ry = dot(p, up), rz = dot(p, fwd);
        sx[i] = rx; sy[i] = ry; szBuf[i] = rz;
        if (rx < x0) x0 = rx; if (rx > x1) x1 = rx;
        if (ry < y0) y0 = ry; if (ry > y1) y1 = ry;
      }
      return { ...m, sx, sy, szBuf };
    });

    const padTop = 34, padSide = 26, padBot = 28;
    const drawW = cellW - 2 * padSide;
    const drawH = cellH - padTop - padBot;
    const spanX = x1 - x0 || 1;
    const spanY = y1 - y0 || 1;
    const k = Math.min(drawW / spanX, drawH / spanY);
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
    const midX = ox + cellW / 2;
    const midY = oy + padTop + drawH / 2;

    const faces: { x0: number; y0: number; x1: number; y1: number; x2: number; y2: number; depth: number; r: number; g: number; b: number }[] = [];
    for (const m of projected) {
      for (let t = 0; t < m.triCount; t += stride) {
        const a = m.tri[3 * t], b = m.tri[3 * t + 1], c = m.tri[3 * t + 2];
        const ax = m.pos[3 * a], ay = m.pos[3 * a + 1], az = m.pos[3 * a + 2];
        const bx = m.pos[3 * b], by = m.pos[3 * b + 1], bz = m.pos[3 * b + 2];
        const cx3 = m.pos[3 * c], cy3 = m.pos[3 * c + 1], cz3 = m.pos[3 * c + 2];
        const nrm = cross([bx - ax, by - ay, bz - az], [cx3 - ax, cy3 - ay, cz3 - az]);
        const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
        if (len < 1e-12) continue;
        const nn: V3 = [nrm[0] / len, nrm[1] / len, nrm[2] / len];
        // Flip normal if facing away so thin/open shells still light cleanly.
        const viewDot = dot(nn, cam.eye);
        if (viewDot < 0) {
          nn[0] = -nn[0]; nn[1] = -nn[1]; nn[2] = -nn[2];
        }
        const diffKey = Math.max(0, dot(nn, keyL));
        const diffFill = Math.max(0, dot(nn, fillL));
        const hemi = 0.5 + 0.5 * nn[2];
        const spec = Math.pow(Math.max(0, dot(nn, halfKey)), m.metal > 0.5 ? 28 : 14) * (m.metal > 0.5 ? 0.55 : 0.16);
        const shade = 0.24 + 0.14 * hemi + 0.56 * diffKey + 0.18 * diffFill;
        const r = Math.min(255, Math.round(m.rgb[0] * shade * 1.02 + spec * (m.metal > 0.5 ? m.rgb[0] * 0.5 + 128 : 255)));
        const g = Math.min(255, Math.round(m.rgb[1] * shade * 1.0 + spec * (m.metal > 0.5 ? m.rgb[1] * 0.5 + 128 : 252)));
        const bl = Math.min(255, Math.round(m.rgb[2] * shade * 0.97 + spec * (m.metal > 0.5 ? m.rgb[2] * 0.5 + 128 : 248)));
        faces.push({
          x0: midX + (m.sx[a] - cx) * k, y0: midY - (m.sy[a] - cy) * k,
          x1: midX + (m.sx[b] - cx) * k, y1: midY - (m.sy[b] - cy) * k,
          x2: midX + (m.sx[c] - cx) * k, y2: midY - (m.sy[c] - cy) * k,
          depth: (m.szBuf[a] + m.szBuf[b] + m.szBuf[c]) / 3,
          r, g, b: bl,
        });
      }
    }
    faces.sort((p, q) => q.depth - p.depth);

    ctx.lineWidth = 0.45;
    for (const f of faces) {
      const css = `rgb(${f.r} ${f.g} ${f.b})`;
      ctx.fillStyle = css;
      ctx.strokeStyle = css;
      ctx.beginPath();
      ctx.moveTo(f.x0, f.y0);
      ctx.lineTo(f.x1, f.y1);
      ctx.lineTo(f.x2, f.y2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    ctx.fillStyle = "#2b2e33";
    ctx.font = "600 12px system-ui, -apple-system, sans-serif";
    ctx.fillText(cam.label, ox + 10, oy + 20);
    if (cam.axes[0]) {
      ctx.fillStyle = "#69655c";
      ctx.font = "500 11px ui-monospace, SFMono-Regular, monospace";
      ctx.fillText(`${cam.axes[0]}: ${round2(x1 - x0)} mm  ·  ${cam.axes[1]}: ${round2(y1 - y0)} mm`, ox + 10, oy + cellH - 10);
    }
  });

  const dataUrl = canvas.toDataURL("image/png");
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return null;
  return { media_type: "image/png", data: dataUrl.slice(comma + 1) };
}

/** Standard prompt sent to AI Assistant when user clicks "Rebuild as Parametric CAD / STEP". */
export function stlRebuildPrompt(fileName: string): string {
  const clean = fileName.replace(/\.stl$/i, "").trim() || "Imported STL";
  return (
    `Rebuild the imported STL mesh "${clean}" as a clean, editable parametric CAD model (suitable for exact STEP export):\n` +
    `1. Call capture_mesh_views first to inspect the 6-angle orthographic/isometric snapshots AND exact millimeter geometric blueprint (planar Z/X/Y levels, cross-sections, detected circular holes/bosses, and bounding box).\n` +
    `2. Create a new Component tab named "${clean} (Parametric)" via work_in_component { create: "${clean} (Parametric)" }.\n` +
    `3. Model an accurate parametric clone using clean sketches, extrudes, revolves, holes, fillets/chamfers, and shared variables matching the blueprint dimensions.\n` +
    `4. Compare volume, bounding box, and (when both bodies are in scope) run deviation_analysis to verify dimensional fidelity, then summarize the rebuilt features and dimensions.`
  );
}
