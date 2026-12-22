/**
 * Pure 3D geometry resolver & engineering sanity checker for FEA fixtures,
 * loads, and print orientation.
 *
 * Maps `FeaEntry` boundary conditions onto exact face triangles, centroids,
 * normals, and resolved force vectors from `RegenBody[]` so the viewport can
 * draw crisp 3D load arrows, fixture face tints/anchors, and catch common
 * setup mistakes (overlapping loads, opposing-normal single loads, missing
 * faces) before or after a solve.
 */
import type { FeaEntry } from "@graphicad/ai-core/src/fea";
import type { FaceInfo, RegenBody } from "../regen";

export type Vec3 = [number, number, number];

export interface ResolvedFaceGeom {
  ref: string;
  bodyId: string;
  centroid: Vec3;
  normal: Vec3;
  area: number;
  /** Up to 4 distributed sample points on the face (for multi-arrow load visualization). */
  samples: { point: Vec3; normal: Vec3 }[];
  /** Triangle slice `[start, count]` in the body's `indices` array (for face tint overlay). */
  indexStart: number;
  indexCount: number;
}

export interface ResolvedBoundaryItem {
  id: string;
  kind: "fixture" | "load";
  loadType?: "force" | "pressure" | "gravity" | "acceleration";
  name: string;
  faces: ResolvedFaceGeom[];
  missingFaces: string[];
  /** Unit vector for explicit direction, or null when "into each face". */
  direction: Vec3 | null;
  /** Magnitude in N (force), MPa (pressure), or m/s² (gravity/accel). */
  magnitude: number;
  /** Short badge text shown in the 3D view ("16.5 N", "Fixed XYZ", "9.81 m/s²"). */
  badge: string;
  /** Axes held for fixtures (e.g. ["x","y","z"]). */
  fixAxes?: string[];
  /** Net force vector contributed by this load in Newtons (for force loads). */
  netForceN?: Vec3;
}

export interface FeaSetupWarning {
  severity: "warning" | "info";
  code: "overlapping_loads" | "opposing_faces_single_load" | "missing_face" | "load_on_fixture";
  message: string;
  itemIds: string[];
}

export interface FeaBoundaryPlan {
  items: ResolvedBoundaryItem[];
  /** Sum of all explicit force loads in Newtons (pressure/gravity excluded unless known). */
  netForceN: Vec3;
  netForceMagN: number;
  warnings: FeaSetupWarning[];
  /** Bounding box of the target part (or all bodies if not narrowed). */
  bbox: { min: Vec3; max: Vec3; center: Vec3; diagonal: number } | null;
  /** Unit print-up vector (layer normal). */
  printUp: Vec3;
}

const AXES: Record<string, Vec3> = {
  "+x": [1, 0, 0], x: [1, 0, 0], "-x": [-1, 0, 0],
  "+y": [0, 1, 0], y: [0, 1, 0], "-y": [0, -1, 0],
  "+z": [0, 0, 1], z: [0, 0, 1], "-z": [0, 0, -1],
};

export function normalizeVec(v: readonly number[]): Vec3 | null {
  if (v.length < 3) return null;
  const x = Number(v[0]), y = Number(v[1]), z = Number(v[2]);
  const m = Math.hypot(x, y, z);
  if (!Number.isFinite(m) || m < 1e-9) return null;
  return [x / m, y / m, z / m];
}

export function parseDirection(dir: unknown, faceLookup?: Map<string, ResolvedFaceGeom>): Vec3 | null {
  if (dir == null) return null;
  if (typeof dir === "string") {
    const k = dir.trim().toLowerCase();
    if (AXES[k]) return AXES[k];
    const f = faceLookup?.get(dir.trim());
    if (f) return f.normal;
    return null;
  }
  if (Array.isArray(dir)) return normalizeVec(dir);
  return null;
}

export function parsePrintUp(up: unknown): Vec3 {
  return parseDirection(up) ?? [0, 0, 1];
}

function triCenterAndNormal(
  positions: Float32Array,
  i0: number,
  i1: number,
  i2: number,
): { center: Vec3; normal: Vec3; area: number } | null {
  const ax = positions[i0 * 3], ay = positions[i0 * 3 + 1], az = positions[i0 * 3 + 2];
  const bx = positions[i1 * 3], by = positions[i1 * 3 + 1], bz = positions[i1 * 3 + 2];
  const cx = positions[i2 * 3], cy = positions[i2 * 3 + 1], cz = positions[i2 * 3 + 2];
  if (!Number.isFinite(ax) || !Number.isFinite(bx) || !Number.isFinite(cx)) return null;
  const ux = bx - ax, uy = by - ay, uz = bz - az;
  const vx = cx - ax, vy = cy - ay, vz = cz - az;
  const nx = uy * vz - uz * vy;
  const ny = uz * vx - ux * vz;
  const nz = ux * vy - uy * vx;
  const mag = Math.hypot(nx, ny, nz);
  if (mag < 1e-12) return null;
  return {
    center: [(ax + bx + cx) / 3, (ay + by + cy) / 3, (az + bz + cz) / 3],
    normal: [nx / mag, ny / mag, nz / mag],
    area: 0.5 * mag,
  };
}

/** Build a fast lookup of face centroid, normal, area, and sample points from tessellated bodies. */
export function indexBodyFaces(bodies: readonly RegenBody[]): Map<string, ResolvedFaceGeom> {
  const map = new Map<string, ResolvedFaceGeom>();
  for (const body of bodies) {
    const pos = body.positions;
    const idx = body.indices;
    for (const fi of body.faceInfo ?? []) {
      const resolved = resolveOneFace(body.id, fi, pos, idx);
      if (resolved) map.set(fi.ref, resolved);
    }
  }
  return map;
}

function resolveOneFace(
  bodyId: string,
  fi: FaceInfo,
  positions: Float32Array,
  indices: Uint32Array,
): ResolvedFaceGeom | null {
  const start = fi.start ?? 0;
  const count = fi.count ?? 0;
  const triCount = Math.floor(count / 3);
  let areaSum = 0;
  let cx = 0, cy = 0, cz = 0;
  let nx = 0, ny = 0, nz = 0;
  const tris: { center: Vec3; normal: Vec3; area: number }[] = [];

  for (let t = 0; t < triCount; t++) {
    const base = start + t * 3;
    if (base + 2 >= indices.length) break;
    const tr = triCenterAndNormal(positions, indices[base], indices[base + 1], indices[base + 2]);
    if (!tr) continue;
    areaSum += tr.area;
    cx += tr.center[0] * tr.area;
    cy += tr.center[1] * tr.area;
    cz += tr.center[2] * tr.area;
    nx += tr.normal[0] * tr.area;
    ny += tr.normal[1] * tr.area;
    nz += tr.normal[2] * tr.area;
    tris.push(tr);
  }

  let centroid: Vec3;
  let normal: Vec3;
  if (areaSum > 1e-9) {
    centroid = [cx / areaSum, cy / areaSum, cz / areaSum];
    normal = normalizeVec([nx, ny, nz]) ?? normalizeVec(fi.normal ?? [0, 0, 1]) ?? [0, 0, 1];
  } else if (fi.origin) {
    centroid = [fi.origin[0], fi.origin[1], fi.origin[2]];
    normal = normalizeVec(fi.normal ?? [0, 0, 1]) ?? [0, 0, 1];
  } else {
    return null;
  }

  // Pick up to 3 well-spaced sample points on larger faces so arrows convey distributed loading.
  const samples: { point: Vec3; normal: Vec3 }[] = [];
  if (tris.length <= 1) {
    samples.push({ point: centroid, normal });
  } else {
    // Nearest triangle center to centroid first, then up to 2 farthest-point samples.
    let best0 = tris[0];
    let bestD = Infinity;
    for (const tr of tris) {
      const d = Math.hypot(tr.center[0] - centroid[0], tr.center[1] - centroid[1], tr.center[2] - centroid[2]);
      if (d < bestD) {
        bestD = d;
        best0 = tr;
      }
    }
    samples.push({ point: best0.center, normal: best0.normal });
    const targetCount = areaSum > 80 ? 3 : areaSum > 20 ? 2 : 1;
    while (samples.length < targetCount && tris.length > samples.length) {
      let far: (typeof tris)[number] | null = null;
      let farDist = -1;
      for (const tr of tris) {
        let minD = Infinity;
        for (const s of samples) {
          const d = Math.hypot(tr.center[0] - s.point[0], tr.center[1] - s.point[1], tr.center[2] - s.point[2]);
          if (d < minD) minD = d;
        }
        if (minD > farDist) {
          farDist = minD;
          far = tr;
        }
      }
      if (!far || farDist < 2.0) break;
      samples.push({ point: far.center, normal: far.normal });
    }
  }

  return {
    ref: fi.ref,
    bodyId,
    centroid,
    normal,
    area: fi.area != null && fi.area > 0 ? fi.area : areaSum,
    samples,
    indexStart: start,
    indexCount: count,
  };
}

function bodiesBbox(bodies: readonly RegenBody[], partId?: string): FeaBoundaryPlan["bbox"] {
  const chosen = partId ? bodies.filter((b) => b.id === partId || b.name === partId) : bodies;
  const list = chosen.length ? chosen : bodies;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity;
  let x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (const b of list) {
    const p = b.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      if (x < x0) x0 = x;
      if (y < y0) y0 = y;
      if (z < z0) z0 = z;
      if (x > x1) x1 = x;
      if (y > y1) y1 = y;
      if (z > z1) z1 = z;
    }
  }
  if (!Number.isFinite(x0)) return null;
  const diagonal = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
  return {
    min: [x0, y0, z0],
    max: [x1, y1, z1],
    center: [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2],
    diagonal: Math.max(diagonal, 1),
  };
}

const fmtNum = (n: number) => (Math.abs(n) >= 100 ? Math.round(n).toString() : String(Math.round(n * 10) / 10));

/**
 * Resolve every fixture/load in an FEA setup against the current tessellated
 * bodies and run engineering sanity checks on the boundary conditions.
 */
export function buildFeaBoundaryPlan(
  setup: Record<string, FeaEntry>,
  bodies: readonly RegenBody[],
): FeaBoundaryPlan {
  const faceMap = indexBodyFaces(bodies);
  const study = setup.study;
  const printUp = parsePrintUp((study?.print as Record<string, unknown> | undefined)?.up);
  const bbox = bodiesBbox(bodies, typeof study?.part === "string" ? study.part : undefined);

  const items: ResolvedBoundaryItem[] = [];
  const warnings: FeaSetupWarning[] = [];
  const loadsByFace = new Map<string, { id: string; name: string }[]>();
  const net: Vec3 = [0, 0, 0];

  for (const [id, e] of Object.entries(setup)) {
    if (e.kind === "study") continue;
    const rawFaces = Array.isArray(e.faces) ? e.faces.map(String) : [];
    const resolved: ResolvedFaceGeom[] = [];
    const missing: string[] = [];
    for (const ref of rawFaces) {
      const f = faceMap.get(ref);
      if (f) resolved.push(f);
      else missing.push(ref);
    }

    const name = typeof e.name === "string" && e.name.trim() ? e.name.trim() : id;

    // Before the first rebuild arrives there is nothing to look in, which is not the same as a lost face.
    if (missing.length && bodies.length) {
      warnings.push({
        severity: "warning",
        code: "missing_face",
        message: `${name} references ${missing.length} face${missing.length === 1 ? "" : "s"} no longer found on the rebuilt part (${missing[0]}).`,
        itemIds: [id],
      });
    }

    if (e.kind === "fixture") {
      const fixAxes = Array.isArray(e.fix) && e.fix.length ? (e.fix as string[]).map((s) => s.toUpperCase()) : ["X", "Y", "Z"];
      items.push({
        id,
        kind: "fixture",
        name,
        faces: resolved,
        missingFaces: missing,
        direction: null,
        magnitude: 0,
        badge: fixAxes.length === 3 ? `Fixed · ${name}` : `Held ${fixAxes.join("")} · ${name}`,
        fixAxes,
      });
      continue;
    }

    const loadType = (typeof e.type === "string" ? e.type : "force") as ResolvedBoundaryItem["loadType"];
    for (const rf of resolved) {
      const arr = loadsByFace.get(rf.ref) ?? [];
      arr.push({ id, name });
      loadsByFace.set(rf.ref, arr);
    }

    if (loadType === "gravity") {
      const g = Number(e.g_m_s2 ?? 9.80665);
      const dir = parseDirection(e.direction, faceMap) ?? [0, 0, -1];
      items.push({
        id,
        kind: "load",
        loadType: "gravity",
        name,
        faces: [],
        missingFaces: [],
        direction: dir,
        magnitude: g,
        badge: `Gravity ${fmtNum(g)} m/s²`,
      });
      continue;
    }

    if (loadType === "acceleration") {
      const vec = Array.isArray(e.vector_m_s2) ? (e.vector_m_s2 as number[]).map(Number) : [0, 0, -9.81];
      const mag = Math.hypot(vec[0] ?? 0, vec[1] ?? 0, vec[2] ?? 0);
      const dir = normalizeVec(vec) ?? [0, 0, -1];
      items.push({
        id,
        kind: "load",
        loadType: "acceleration",
        name,
        faces: [],
        missingFaces: [],
        direction: dir,
        magnitude: mag,
        badge: `Accel ${fmtNum(mag)} m/s²`,
      });
      continue;
    }

    if (loadType === "pressure") {
      const mpa = Number(e.mpa ?? 0);
      // Positive pressure pushes INTO each face (-normal).
      let fx = 0, fy = 0, fz = 0;
      for (const rf of resolved) {
        const fN = mpa * rf.area; // 1 MPa * 1 mm² = 1 N
        fx += -rf.normal[0] * fN;
        fy += -rf.normal[1] * fN;
        fz += -rf.normal[2] * fN;
      }
      net[0] += fx;
      net[1] += fy;
      net[2] += fz;
      items.push({
        id,
        kind: "load",
        loadType: "pressure",
        name,
        faces: resolved,
        missingFaces: missing,
        direction: null,
        magnitude: mpa,
        badge: `${fmtNum(mpa)} MPa · ${name}`,
        netForceN: [fx, fy, fz],
      });
      continue;
    }

    // Force load
    const forceN = Number(e.force_n ?? 0);
    const explicitDir = parseDirection(e.direction, faceMap);
    let netForceN: Vec3 = [0, 0, 0];

    if (explicitDir) {
      netForceN = [explicitDir[0] * forceN, explicitDir[1] * forceN, explicitDir[2] * forceN];
    } else if (resolved.length) {
      // Server averages area-weighted inward normals when direction is omitted on a multi-face force!
      let ax = 0, ay = 0, az = 0;
      let hasOpposing = false;
      for (let i = 0; i < resolved.length; i++) {
        const rf = resolved[i];
        ax += -rf.normal[0] * Math.max(rf.area, 1e-3);
        ay += -rf.normal[1] * Math.max(rf.area, 1e-3);
        az += -rf.normal[2] * Math.max(rf.area, 1e-3);
        for (let j = i + 1; j < resolved.length; j++) {
          const b = resolved[j];
          const dot = rf.normal[0] * b.normal[0] + rf.normal[1] * b.normal[1] + rf.normal[2] * b.normal[2];
          if (dot < -0.5) hasOpposing = true;
        }
      }
      const avgDir = normalizeVec([ax, ay, az]);
      if (avgDir) {
        netForceN = [avgDir[0] * forceN, avgDir[1] * forceN, avgDir[2] * forceN];
      }
      if (hasOpposing) {
        warnings.push({
          severity: "warning",
          code: "opposing_faces_single_load",
          message: `"${name}" applies one force across opposing faces — a single force load pushes all faces along one direction instead of squeezing them together. Split it into two separate loads (one per face) for clamp/pinch preload.`,
          itemIds: [id],
        });
      }
    }

    net[0] += netForceN[0];
    net[1] += netForceN[1];
    net[2] += netForceN[2];

    items.push({
      id,
      kind: "load",
      loadType: "force",
      name,
      faces: resolved,
      missingFaces: missing,
      direction: explicitDir,
      magnitude: forceN,
      badge: `${fmtNum(forceN)} N · ${name}`,
      netForceN,
    });
  }

  // Flag faces that receive multiple stacked loads (easy to accidentally double-load!).
  const reportedPairs = new Set<string>();
  for (const [faceRef, list] of loadsByFace.entries()) {
    if (list.length < 2) continue;
    const key = list.map((x) => x.id).sort().join("|");
    if (reportedPairs.has(key)) continue;
    reportedPairs.add(key);
    warnings.push({
      severity: "warning",
      code: "overlapping_loads",
      message: `${list.length} loads stack on the same face (${faceRef}): ${list.map((x) => `"${x.name}"`).join(" + ")}. Verify their combined resultant force isn't double-counted.`,
      itemIds: list.map((x) => x.id),
    });
  }

  // A load on a held face goes straight into the support: the part never feels it, and the result looks safe.
  const held = new Map(items.filter((i) => i.kind === "fixture" && i.fixAxes?.length === 3).flatMap((i) => i.faces.map((f) => [f.ref, i] as const)));
  for (const i of items) {
    const on = i.kind === "load" ? i.faces.find((f) => held.has(f.ref)) : undefined;
    if (!on) continue;
    const fx = held.get(on.ref)!;
    warnings.push({
      severity: "warning",
      code: "load_on_fixture",
      message: `"${i.name}" pushes on a face that "${fx.name}" holds still, so the part does not feel that push. Move one of them to another face.`,
      itemIds: [i.id, fx.id],
    });
  }

  const netForceMagN = Math.hypot(net[0], net[1], net[2]);
  return { items, netForceN: net, netForceMagN, warnings, bbox, printUp };
}
