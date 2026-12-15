/**
 * Automated mating engine for Assembly Studio.
 *
 * Inspects placed B-rep face geometry (cylinders, cones, spheres, planes) across
 * pairs of instances and proposes solver-verified mates with persistent face
 * attachments (`ConnectorAttach`) and human-readable engineering reasons:
 *
 * 1. Multi-hole bolt / pin patterns (2+ coaxial cylinder pairs) -> single Fastened
 *    mate (prevents over-constraining multi-bolt flanges).
 * 2. Coaxial shaft/bore + perpendicular axial seating face -> Revolute or Fastened
 *    with connector placed on the axis/plane intersection.
 * 3. Pure coaxial cylinders (no axial stop) -> Cylindrical (slide + spin).
 * 4. Concentric spherical faces -> Ball joint.
 * 5. Two orthogonal facing/flush planar pairs (rail/carriage, slot) -> Slider
 *    along the cross-product line of the two guide normals.
 * 6. Closest overlapping opposite-normal planar faces -> Fastened (touching) or Planar.
 *
 * Every candidate can be dry-run validated against the real `gc-assembly` solver;
 * if a candidate would over-constrain a kinematic loop, it automatically relaxes
 * down the DOF ladder (fastened -> revolute -> cylindrical -> planar -> concentric).
 */
import type { ConnectorAttach } from "@graphicad/ai-core";
import { applyM, boxMoved, rotateM, type Box, type M16, type Vec3 } from "@graphicad/ai-core";
import type { FaceInfo, RegenBody } from "../../partstudio/regen";
import type { ConnectorFrame } from "../mateFrame";
import { connectorOnFace, cross, dot, invRigid, norm, sub, type MateKind } from "./model";

export interface AutoMateInstance {
  id: string;
  name: string;
  fixed: boolean;
  suppressed?: boolean;
  transform: M16;
  hardware?: boolean;
}

export interface AutoMateInput {
  instances: readonly AutoMateInstance[];
  /** Body geometry (in each instance's local coordinates) keyed by instance id. */
  bodies: ReadonlyMap<string, Pick<RegenBody, "positions" | "faceInfo">>;
  /** Existing unsuppressed mates (used to skip already-mated pairs unless explicitly scoped). */
  existingMates?: readonly { aInstance: string; bInstance: string; kind: MateKind }[];
  /** Existing unsuppressed rigid groups (parts in the same rigid group are already locked together). */
  rigidGroups?: readonly { instances: readonly string[] }[];
  /** If >= 2 ids are provided, only evaluate pairs where both instances are in `scopeIds`. */
  scopeIds?: ReadonlySet<string>;
  /** Maximum geometric gap / axis offset in mm to consider a candidate pair. Default 15 mm. */
  maxGapMm?: number;
  /** Prefer keeping parts in place (as-built) rather than snapping gaps closed. */
  asBuilt?: boolean;
  /** Optional live solver check for progressive conflict avoidance / auto-relaxation. */
  validate?: (candidate: AutoMateProposal, acceptedSoFar: readonly AutoMateProposal[]) => "ok" | "redundant" | "conflict";
}

export interface AutoMateSide {
  instance: string;
  instanceName: string;
  faceRef: string;
  faceType: string;
  frame: ConnectorFrame;
  /** Omitted when the computed world frame differs from raw face centroid/normal (so attach writeback never overwrites it). */
  attach?: ConnectorAttach;
}

export interface AutoMateProposal {
  id: string;
  kind: MateKind;
  /** Set when progressive solver validation automatically relaxed the mate kind to avoid over-constraint. */
  relaxedFrom?: MateKind;
  name: string;
  confidence: "high" | "medium";
  score: number;
  gapMm: number;
  reason: string;
  /** Side A moves to meet Side B (Side B stays fixed/grounded whenever possible). */
  a: AutoMateSide;
  b: AutoMateSide;
  asBuilt: boolean;
  solverStatus?: "ok" | "redundant";
}

/** Fallback DOF relaxation order when a proposed mate over-constrains an existing kinematic loop. */
export const RELAX_ORDER: Partial<Record<MateKind, readonly MateKind[]>> = {
  fastened: ["revolute", "cylindrical", "slider", "planar", "concentric", "parallel"],
  revolute: ["cylindrical", "concentric", "planar", "parallel"],
  slider: ["planar", "parallel"],
  cylindrical: ["concentric", "parallel"],
  coincident: ["planar", "parallel"],
};

const COS_PARALLEL = Math.cos((3 * Math.PI) / 180); // within 3 deg
const COS_ORTHO = Math.cos((80 * Math.PI) / 180); // within 10 deg of 90 deg
const TOUCH_MM = 0.25;

interface WorldFace {
  local: FaceInfo;
  origin: Vec3;
  normal?: Vec3;
  axisOrigin?: Vec3;
  axisDir?: Vec3;
  radius?: number;
  area: number;
}

interface PlacedBody {
  inst: AutoMateInstance;
  box: Box;
  planes: WorldFace[];
  cylinders: WorldFace[];
  spheres: WorldFace[];
}

const vlen = (v: readonly number[]) => Math.hypot(v[0], v[1], v[2]);
const scale = (v: readonly number[], s: number): Vec3 => [v[0] * s, v[1] * s, v[2] * s];
const add = (a: readonly number[], b: readonly number[]): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const r1 = (n: number) => Math.round(n * 10) / 10;

function localBbox(positions: Float32Array): Box | null {
  if (positions.length < 3) return null;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2];
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }
  return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function boxDistance(a: Box, b: Box): number {
  const dx = Math.max(0, b.min[0] - a.max[0], a.min[0] - b.max[0]);
  const dy = Math.max(0, b.min[1] - a.max[1], a.min[1] - b.max[1]);
  const dz = Math.max(0, b.min[2] - a.max[2], a.min[2] - b.max[2]);
  return Math.hypot(dx, dy, dz);
}

function placedOf(inst: AutoMateInstance, body: Pick<RegenBody, "positions" | "faceInfo">): PlacedBody | null {
  const lb = localBbox(body.positions);
  if (!lb) return null;
  const box = boxMoved(lb, inst.transform);
  const planes: WorldFace[] = [];
  const cylinders: WorldFace[] = [];
  const spheres: WorldFace[] = [];
  for (const f of body.faceInfo) {
    const area = f.area ?? 0;
    if (f.type === "plane" && f.origin && f.normal) {
      planes.push({
        local: f,
        origin: applyM(inst.transform, f.origin),
        normal: norm(rotateM(inst.transform, f.normal)),
        area,
      });
    } else if ((f.type === "cylinder" || f.type === "cone") && f.axis && f.radius != null && f.radius > 0) {
      const axisOrigin = applyM(inst.transform, f.axis.origin);
      const axisDir = norm(rotateM(inst.transform, f.axis.dir));
      cylinders.push({
        local: f,
        origin: f.origin ? applyM(inst.transform, f.origin) : axisOrigin,
        axisOrigin,
        axisDir,
        radius: f.radius,
        area,
      });
    } else if (f.type === "sphere" && f.origin && f.radius != null && f.radius > 0) {
      spheres.push({
        local: f,
        origin: applyM(inst.transform, f.origin),
        radius: f.radius,
        area,
      });
    }
  }
  const byArea = (x: WorldFace, y: WorldFace) => y.area - x.area;
  planes.sort(byArea);
  cylinders.sort(byArea);
  spheres.sort(byArea);
  return {
    inst,
    box,
    planes: planes.slice(0, 48),
    cylinders: cylinders.slice(0, 48),
    spheres: spheres.slice(0, 16),
  };
}

/** Orthogonal x-axis from a unit z-axis. */
function orthoX(z: Vec3): Vec3 {
  const ref: Vec3 = Math.abs(z[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  return norm(cross(ref, z));
}

/** Convert a world-space frame into `inst`'s local coordinate frame. */
function worldFrameToLocal(inst: AutoMateInstance, worldOrigin: Vec3, worldZ: Vec3, worldX?: Vec3): ConnectorFrame {
  const inv = invRigid(inst.transform);
  const origin = applyM(inv, worldOrigin);
  const z = norm(rotateM(inv, worldZ));
  const xRaw = worldX ? rotateM(inv, worldX) : orthoX(z);
  // Orthogonalize X against Z.
  const proj = sub(xRaw, scale(z, dot(xRaw, z)));
  const x = vlen(proj) > 1e-6 ? norm(proj) : orthoX(z);
  return { origin, x, z };
}

/** Perpendicular distance between two parallel lines (p1 + t*u) and (p2 + s*u). */
function axisOffset(p1: Vec3, p2: Vec3, u: Vec3): number {
  const v = sub(p2, p1);
  const perp = sub(v, scale(u, dot(v, u)));
  return vlen(perp);
}

/** Intersect line (p0 + t*u) with plane (planePt, planeN), falling back to p0 if nearly parallel. */
function linePlaneIntersection(p0: Vec3, u: Vec3, planePt: Vec3, planeN: Vec3): Vec3 {
  const denom = dot(u, planeN);
  if (Math.abs(denom) < 1e-4) return p0;
  const t = dot(sub(planePt, p0), planeN) / denom;
  return add(p0, scale(u, t));
}

function pairKey(a: string, b: string): string {
  return a < b ? `${a}\0${b}` : `${b}\0${a}`;
}

/** Order (moving, staying) so a fixed instance is always Side B (stays) when possible. */
function orderMovingStaying(A: PlacedBody, B: PlacedBody): [PlacedBody, PlacedBody] {
  if (A.inst.fixed && !B.inst.fixed) return [B, A];
  if (B.inst.fixed && !A.inst.fixed) return [A, B];
  // Hardware moves into parent structure.
  if (!A.inst.hardware && B.inst.hardware) return [B, A];
  return [A, B];
}

interface CoaxPair {
  fa: WorldFace;
  fb: WorldFace;
  offset: number;
  radDiff: number;
  avgR: number;
  axisWorld: Vec3;
}

interface PlanePair {
  fa: WorldFace;
  fb: WorldFace;
  gap: number;
  sideDist: number;
  minArea: number;
  flush: boolean;
}

function findCoaxialPairs(A: PlacedBody, B: PlacedBody, maxGap: number): CoaxPair[] {
  const out: CoaxPair[] = [];
  for (const fa of A.cylinders) {
    for (const fb of B.cylinders) {
      const da = fa.axisDir!, db = fb.axisDir!;
      const cos = dot(da, db);
      if (Math.abs(cos) < COS_PARALLEL) continue;
      const rA = fa.radius!, rB = fb.radius!;
      const maxR = Math.max(rA, rB);
      const radDiff = Math.abs(rA - rB);
      // Matching bore/pin or clearance hole (allow up to 35% or 2.5mm radial clearance).
      if (radDiff > Math.max(2.5, maxR * 0.35)) continue;
      const off = axisOffset(fa.axisOrigin!, fb.axisOrigin!, da);
      const tol = Math.min(maxGap, Math.max(2 * maxR + 0.5, 4));
      if (off > tol) continue;
      out.push({ fa, fb, offset: off, radDiff, avgR: (rA + rB) / 2, axisWorld: da });
    }
  }
  out.sort((x, y) => x.offset - y.offset || x.radDiff - y.radDiff || y.avgR - x.avgR);
  return out;
}

function findPlanePairs(A: PlacedBody, B: PlacedBody, maxGap: number): PlanePair[] {
  const out: PlanePair[] = [];
  const reach = (f: WorldFace) => (f.area > 0 ? Math.sqrt(f.area / Math.PI) : 50);
  for (const fa of A.planes) {
    for (const fb of B.planes) {
      const na = fa.normal!, nb = fb.normal!;
      const c = dot(na, nb);
      const facing = c <= -COS_PARALLEL;
      const flush = c >= COS_PARALLEL;
      if (!facing && !flush) continue;
      const v = sub(fb.origin, fa.origin);
      const signedD = dot(v, na);
      const gap = facing ? Math.max(0, signedD) : Math.abs(signedD);
      // For facing faces, allow slight penetration (-0.5 mm) up to maxGap.
      if (facing && (signedD < -0.5 || signedD > maxGap)) continue;
      if (flush && gap > Math.min(maxGap, 1.0)) continue;
      const side = sub(v, scale(na, signedD));
      const sideDist = vlen(side);
      const overlapReach = reach(fa) + reach(fb) + Math.min(maxGap, 10);
      if (sideDist > overlapReach) continue;
      out.push({ fa, fb, gap, sideDist, minArea: Math.min(fa.area, fb.area), flush });
    }
  }
  out.sort((x, y) => x.gap - y.gap || y.minArea - x.minArea || x.sideDist - y.sideDist);
  return out;
}

/** Count distinct coaxial axis lines (e.g., 2+ bolt holes separated by > 2 mm). */
function distinctAxisCount(pairs: readonly CoaxPair[]): number {
  const kept: CoaxPair[] = [];
  for (const p of pairs) {
    const dup = kept.some((k) => Math.abs(dot(k.axisWorld, p.axisWorld)) >= COS_PARALLEL && axisOffset(k.fa.axisOrigin!, p.fa.axisOrigin!, k.axisWorld) < 2.0);
    if (!dup) kept.push(p);
  }
  return kept.length;
}

function bestCandidateForPair(A: PlacedBody, B: PlacedBody, maxGap: number, asBuilt: boolean): AutoMateProposal | null {
  const [M, S] = orderMovingStaying(A, B);
  const coax = findCoaxialPairs(M, S, maxGap);
  const planes = findPlanePairs(M, S, maxGap);
  const facingPlanes = planes.filter((p) => !p.flush);

  // 1. Spherical ball-and-socket check.
  for (const sa of M.spheres) {
    for (const sb of S.spheres) {
      const dist = vlen(sub(sb.origin, sa.origin));
      const radDiff = Math.abs((sa.radius ?? 0) - (sb.radius ?? 0));
      if (dist <= maxGap && radDiff <= Math.max(2.0, Math.max(sa.radius ?? 0, sb.radius ?? 0) * 0.3)) {
        const zW: Vec3 = [0, 0, 1];
        const frameA = worldFrameToLocal(M.inst, sa.origin, zW);
        const frameB = asBuilt
          ? worldFrameToLocal(S.inst, sa.origin, zW)
          : worldFrameToLocal(S.inst, sb.origin, zW);
        return {
          id: `am_${M.inst.id}_${S.inst.id}`,
          kind: "ball",
          name: `Ball (${M.inst.name} – ${S.inst.name})`,
          confidence: dist <= TOUCH_MM ? "high" : "medium",
          score: 96 - dist * 2,
          gapMm: r1(dist),
          reason: `Matching Ø${r1((sa.radius ?? 0) * 2)} spherical faces (${r1(dist)} mm offset)`,
          a: { instance: M.inst.id, instanceName: M.inst.name, faceRef: sa.local.ref, faceType: "sphere", frame: frameA, attach: { ref: sa.local.ref, snap: "center" } },
          b: { instance: S.inst.id, instanceName: S.inst.name, faceRef: sb.local.ref, faceType: "sphere", frame: frameB, ...(asBuilt ? {} : { attach: { ref: sb.local.ref, snap: "center" } }) },
          asBuilt,
        };
      }
    }
  }

  // 2. Coaxial cylinders (Multi-bolt pattern / Revolute+shoulder / Cylindrical).
  if (coax.length > 0) {
    const primary = coax[0];
    const nDistinct = distinctAxisCount(coax.filter((c) => c.offset <= Math.max(TOUCH_MM * 2, primary.offset + 1.0)));
    // Look for a facing planar seating shoulder perpendicular to the cylinder axis.
    const seat = facingPlanes.find((p) => Math.abs(dot(p.fa.normal!, primary.axisWorld)) >= COS_PARALLEL && p.gap <= maxGap);

    const worldZ = seat ? seat.fa.normal! : primary.axisWorld;
    // Place connector at intersection of cylinder axis and seating plane (or cylinder midpoint).
    const worldOriginA = seat
      ? linePlaneIntersection(primary.fa.axisOrigin!, primary.axisWorld, seat.fa.origin, seat.fa.normal!)
      : primary.fa.axisOrigin!;
    const worldOriginB = asBuilt
      ? worldOriginA
      : seat
        ? linePlaneIntersection(primary.fb.axisOrigin!, primary.axisWorld, seat.fb.origin, seat.fb.normal!)
        : primary.fb.axisOrigin!;

    const frameA = worldFrameToLocal(M.inst, worldOriginA, worldZ);
    const frameB = worldFrameToLocal(S.inst, worldOriginB, worldZ, rotateM(M.inst.transform, frameA.x));

    const diaA = r1((primary.fa.radius ?? 0) * 2);
    const diaB = r1((primary.fb.radius ?? 0) * 2);
    const hardwareInvolved = !!(M.inst.hardware || S.inst.hardware);

    let kind: MateKind;
    let reason: string;
    let score: number;
    if (nDistinct >= 2) {
      kind = "fastened";
      reason = `${nDistinct} coaxial hole/pin pairs (Ø${diaA})${seat ? ` + seating face (${r1(seat.gap)} mm gap)` : ""} → Fastened (avoids over-constraint)`;
      score = 100 - primary.offset * 3 - (seat?.gap ?? 0);
    } else if (seat) {
      kind = hardwareInvolved ? "fastened" : "revolute";
      reason = `Coaxial Ø${diaA}/Ø${diaB} cylinder (${r1(primary.offset)} mm offset) + seating plane (${r1(seat.gap)} mm gap)`;
      score = 94 - primary.offset * 3 - seat.gap;
    } else {
      kind = hardwareInvolved ? "fastened" : "cylindrical";
      reason = `Coaxial Ø${diaA}/Ø${diaB} cylinders (${r1(primary.offset)} mm axis offset, free axial slide)`;
      score = 86 - primary.offset * 3;
    }
    const gapMm = r1(Math.max(primary.offset, seat?.gap ?? 0));
    return {
      id: `am_${M.inst.id}_${S.inst.id}`,
      kind,
      name: `${kind.charAt(0).toUpperCase() + kind.slice(1)} (${M.inst.name} – ${S.inst.name})`,
      confidence: gapMm <= 1.0 ? "high" : "medium",
      score,
      gapMm,
      reason,
      // Coaxial+seating uses an intersection origin & seating-plane Z; side B uses A's aligned worldZ/X (or asBuilt origin).
      // Omit `attach` whenever the computed frame differs from the raw face centroid/normal so writeback never corrupts it.
      a: { instance: M.inst.id, instanceName: M.inst.name, faceRef: primary.fa.local.ref, faceType: primary.fa.local.type, frame: frameA, ...(!seat && kind !== "fastened" ? { attach: { ref: primary.fa.local.ref, snap: "center" } } : {}) },
      b: { instance: S.inst.id, instanceName: S.inst.name, faceRef: primary.fb.local.ref, faceType: primary.fb.local.type, frame: frameB },
      asBuilt,
    };
  }

  // 3. Two orthogonal guide planes -> Slider along their intersection direction.
  if (planes.length >= 2) {
    const p1 = planes[0];
    const p2 = planes.find((p) => p !== p1 && Math.abs(dot(p.fa.normal!, p1.fa.normal!)) <= COS_ORTHO && p.gap <= Math.min(maxGap, 5));
    if (p1.gap <= Math.min(maxGap, 5) && p2) {
      const slideDir = norm(cross(p1.fa.normal!, p2.fa.normal!));
      const worldX = p1.fa.normal!;
      const worldOriginA = p1.fa.origin;
      const worldOriginB = asBuilt ? worldOriginA : add(p1.fb.origin, scale(p2.fa.normal!, dot(sub(p2.fb.origin, p1.fb.origin), p2.fa.normal!)));
      const frameA = worldFrameToLocal(M.inst, worldOriginA, slideDir, worldX);
      const frameB = worldFrameToLocal(S.inst, worldOriginB, slideDir, worldX);
      const gapMm = r1(Math.max(p1.gap, p2.gap));
      return {
        id: `am_${M.inst.id}_${S.inst.id}`,
        kind: "slider",
        name: `Slider (${M.inst.name} – ${S.inst.name})`,
        confidence: gapMm <= TOUCH_MM ? "high" : "medium",
        score: 88 - gapMm * 2,
        gapMm,
        reason: `Two orthogonal guide faces (${gapMm} mm gap) → slides along shared guide axis`,
        // Orthogonal guide sliders set Z = slideDir perpendicular to both plane normals: never attach to raw plane normal.
        a: { instance: M.inst.id, instanceName: M.inst.name, faceRef: p1.fa.local.ref, faceType: "plane", frame: frameA },
        b: { instance: S.inst.id, instanceName: S.inst.name, faceRef: p1.fb.local.ref, faceType: "plane", frame: frameB },
        asBuilt,
      };
    }
  }

  // 4. Closest overlapping facing planar pair -> Fastened (touching) or Planar (snaps flush).
  if (facingPlanes.length > 0) {
    const best = facingPlanes[0];
    const frameA = connectorOnFace(best.fa.local);
    const rawB = connectorOnFace(best.fb.local);
    const frameB: ConnectorFrame = asBuilt
      ? worldFrameToLocal(S.inst, best.fa.origin, best.fa.normal!, rotateM(M.inst.transform, frameA.x))
      : { origin: rawB.origin, x: rawB.x, z: [-rawB.z[0], -rawB.z[1], -rawB.z[2]] };
    const touching = best.gap <= TOUCH_MM;
    const kind: MateKind = touching || asBuilt ? "fastened" : "planar";
    const gapMm = r1(best.gap);
    return {
      id: `am_${M.inst.id}_${S.inst.id}`,
      kind,
      name: `${kind === "fastened" ? "Fastened" : "Planar"} (${M.inst.name} – ${S.inst.name})`,
      confidence: touching ? "high" : "medium",
      score: (touching ? 82 : 68) - best.gap * 2 + Math.min(8, Math.log10(Math.max(1, best.minArea))),
      gapMm,
      reason: touching
        ? `Touching opposite planar faces (${gapMm} mm gap)`
        : `Facing planar faces (${gapMm} mm gap) → Planar contact`,
      a: { instance: M.inst.id, instanceName: M.inst.name, faceRef: best.fa.local.ref, faceType: "plane", frame: frameA, attach: { ref: best.fa.local.ref, snap: "center" } },
      b: { instance: S.inst.id, instanceName: S.inst.name, faceRef: best.fb.local.ref, faceType: "plane", frame: frameB, ...(asBuilt ? {} : { attach: { ref: best.fb.local.ref, snap: "center", flip: true } }) },
      asBuilt,
    };
  }

  return null;
}

/**
 * Propose ranked, conflict-free automated mates across selected parts or the whole assembly.
 */
export function proposeAutoMates(input: AutoMateInput): AutoMateProposal[] {
  const maxGap = input.maxGapMm ?? 15;
  const asBuilt = !!input.asBuilt;
  const scoped = input.scopeIds && input.scopeIds.size >= 2 ? input.scopeIds : null;

  const active = input.instances.filter((i) => !i.suppressed && (!scoped || scoped.has(i.id)));
  const placed: PlacedBody[] = [];
  for (const inst of active) {
    const body = input.bodies.get(inst.id);
    if (!body) continue;
    const p = placedOf(inst, body);
    if (p) placed.push(p);
  }
  if (placed.length < 2) return [];

  // Pairs already mated or rigidly grouped.
  const skipPairs = new Set<string>();
  if (!scoped) {
    for (const m of input.existingMates ?? []) skipPairs.add(pairKey(m.aInstance, m.bInstance));
    for (const g of input.rigidGroups ?? []) {
      for (let i = 0; i < g.instances.length; i++) {
        for (let j = i + 1; j < g.instances.length; j++) {
          skipPairs.add(pairKey(g.instances[i], g.instances[j]));
        }
      }
    }
  }

  const raw: AutoMateProposal[] = [];
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) {
      const A = placed[i], B = placed[j];
      if (A.inst.fixed && B.inst.fixed) continue;
      if (skipPairs.has(pairKey(A.inst.id, B.inst.id))) continue;
      if (boxDistance(A.box, B.box) > maxGap + 1) continue;
      const cand = bestCandidateForPair(A, B, maxGap, asBuilt);
      if (cand) raw.push(cand);
    }
  }

  // Highest confidence & geometric score first so spanning tree picks strongest mates before redundant loops.
  raw.sort((a, b) => b.score - a.score || a.gapMm - b.gapMm);

  if (!input.validate) return raw;

  const accepted: AutoMateProposal[] = [];
  for (const cand of raw) {
    const st = input.validate(cand, accepted);
    if (st === "ok") {
      accepted.push({ ...cand, solverStatus: "ok" });
      continue;
    }
    if (st === "redundant") {
      // Skip redundant mates automatically so we don't over-constrain assemblies.
      continue;
    }
    // Conflict: try progressively relaxing the mate kind along RELAX_ORDER.
    const fallbacks = RELAX_ORDER[cand.kind] ?? [];
    for (const relaxed of fallbacks) {
      const trial: AutoMateProposal = {
        ...cand,
        kind: relaxed,
        relaxedFrom: cand.kind,
        name: `${relaxed.charAt(0).toUpperCase() + relaxed.slice(1)} (${cand.a.instanceName} – ${cand.b.instanceName})`,
        reason: `${cand.reason} · auto-relaxed from ${cand.kind} to avoid over-constraint`,
      };
      const rst = input.validate(trial, accepted);
      if (rst === "ok") {
        accepted.push({ ...trial, solverStatus: "ok" });
        break;
      }
    }
  }
  return accepted;
}
