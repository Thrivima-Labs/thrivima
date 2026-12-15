/**
 * The mass properties report: what the Component and Assembly panels show
 * and what the MCP tool `mass_properties` returns, as one JSON shape.
 *
 * Units: g, mm, mm², mm³, g·mm²; densities in g/cm³. Every vector and tensor
 * is in the report's frame (Component: the part's; Assembly: the
 * assembly's), each body already placed by its caller.
 *
 * Weighing rule: a body counts towards mass, centre of mass and inertia when
 * it has a mass (a density or an entered mass). When some bodies have none,
 * the totals are of the weighed bodies only and `partial` says so. When no
 * body has one, the centre is the volume centroid (one density assumed) and
 * there is no mass or inertia.
 */
import { combineRigid, gyrationRadii, norm, symEigen, type RigidMass, type T9, type V3 } from "./rigid";
import { stability, type StabilityInput, type StabilityResult } from "./stability";

export interface MassItem {
  id: string;
  name: string;
  material?: string;
  /** g/cm³ when known. */
  density?: number;
  /** An entered mass in g (a bought part): wins over the density. */
  mass?: number;
  volume?: number;
  area?: number;
  /** Centre of the volume, report frame. */
  com?: V3;
  /** Unit-density tensor about `com`, mm⁵, report axes (kernel or mesh). */
  unitInertia?: readonly number[];
  /** Where the volume integrals came from: the exact B-rep or a display mesh. */
  source?: "brep" | "mesh";
}

export interface MassReportPart {
  id: string;
  name: string;
  material?: string;
  density_g_cm3?: number;
  mass_g?: number;
  /** Share of the weighed mass, %. */
  percent?: number;
  volume_mm3?: number;
  com_mm?: V3;
  source?: "brep" | "mesh";
}

export interface StabilityJson {
  ok: boolean;
  problem?: string;
  inside: boolean;
  support_points: number;
  ground_point_mm: V3;
  com_height_mm: number;
  margin_mm: number;
  tip_angle_deg: number;
  weakest_edge_mm: [V3, V3] | null;
  tips_towards: V3 | null;
  directional_margin_mm: Record<string, number | null>;
  directional_tip_angle_deg: Record<string, number | null>;
  polygon_mm: V3[];
}

export interface MassReport {
  count: number;
  weighed: number;
  unweighed: number;
  /** Some bodies have no mass: the totals leave them out. */
  partial: boolean;
  /** How the centre of mass was found: by mass, or (no masses at all) as the volume centroid. */
  com_basis: "mass" | "volume" | null;
  mass_g: number | null;
  volume_mm3: number;
  area_mm2: number;
  com_mm: V3 | null;
  /** About the centre of mass, report axes, row-major. */
  inertia_g_mm2: number[] | null;
  /** I1 ≤ I2 ≤ I3 and their orthonormal axes, each with its largest component positive. */
  principal: { moments_g_mm2: V3; axes: [V3, V3, V3] } | null;
  gyration_mm: V3 | null;
  /** Some volume integrals came from a display mesh, not the exact geometry. */
  mesh_bodies: number;
  parts: MassReportPart[];
  stability?: StabilityJson | null;
  dimensions?: MassDimensions | null;
}

export interface MassDimensions {
  com_to_origin_mm: number;
  com_offset_mm: V3;
  largest_face?: { ref: string; area_mm2: number; distance_mm: number } | null;
}

/** Mass in g of an item: its entered mass, else volume × density. */
export function itemMass(it: MassItem): number | undefined {
  if (it.mass != null && it.mass > 0) return it.mass;
  if (it.density != null && it.density > 0 && it.volume != null && it.volume > 0) return it.volume * it.density * 1e-3;
  return undefined;
}

/** The item as a rigid body in g, mm, g·mm²; null without a mass or a centre. */
export function itemRigid(it: MassItem): RigidMass | null {
  const m = itemMass(it);
  if (m == null || !it.com) return null;
  // Effective density (g/mm³) also scales an entered mass's tensor: the mass is spread as the volume is.
  const rho = it.volume && it.volume > 0 ? m / it.volume : 0;
  const inertia: T9 = it.unitInertia ? it.unitInertia.map((v) => v * rho) : [0, 0, 0, 0, 0, 0, 0, 0, 0];
  return { mass: m, com: it.com, inertia };
}

export function massReport(items: readonly MassItem[], opts: { support?: Omit<StabilityInput, "com"> | null; faces?: readonly FaceForDims[] } = {}): MassReport {
  let volume = 0, area = 0, meshBodies = 0;
  const rigid: RigidMass[] = [];
  for (const it of items) {
    volume += it.volume ?? 0;
    area += it.area ?? 0;
    if (it.source === "mesh") meshBodies++;
    const r = itemRigid(it);
    if (r) rigid.push(r);
  }
  const weighed = rigid.length;
  const total = weighed ? combineRigid(rigid) : null;
  let com: V3 | null = total ? total.com : null;
  let basis: MassReport["com_basis"] = total ? "mass" : null;
  if (!total) {
    // Nothing weighed: the volume centroid, which is the centre of mass at one density.
    let w = 0;
    const c: V3 = [0, 0, 0];
    for (const it of items) if (it.com && it.volume && it.volume > 0) {
      for (let k = 0; k < 3; k++) c[k] += it.com[k] * it.volume;
      w += it.volume;
    }
    if (w > 0) {
      com = [c[0] / w, c[1] / w, c[2] / w];
      basis = "volume";
    }
  }
  const hasTensor = total && total.mass > 0 && total.inertia.some((v) => v !== 0);
  const eig = hasTensor ? symEigen(total.inertia) : null;
  const parts: MassReportPart[] = items.map((it) => {
    const m = itemMass(it);
    return {
      id: it.id, name: it.name,
      ...(it.material ? { material: it.material } : {}),
      ...(it.density != null ? { density_g_cm3: it.density } : {}),
      ...(m != null ? { mass_g: m } : {}),
      ...(m != null && total && total.mass > 0 && it.com ? { percent: (100 * m) / total.mass } : {}),
      ...(it.volume != null ? { volume_mm3: it.volume } : {}),
      ...(it.com ? { com_mm: it.com } : {}),
      ...(it.source ? { source: it.source } : {}),
    };
  });
  const report: MassReport = {
    count: items.length,
    weighed,
    unweighed: items.length - weighed,
    partial: weighed > 0 && weighed < items.length,
    com_basis: basis,
    mass_g: total ? total.mass : null,
    volume_mm3: volume,
    area_mm2: area,
    com_mm: com,
    inertia_g_mm2: hasTensor ? total.inertia : null,
    principal: eig ? { moments_g_mm2: eig.values, axes: eig.vectors } : null,
    gyration_mm: eig && total ? gyrationRadii(eig.values, total.mass) : null,
    mesh_bodies: meshBodies,
    parts,
  };
  if (com && opts.support) report.stability = stabilityJson(stability({ ...opts.support, com }), opts.support.support.length);
  if (com) report.dimensions = dimensions(com, opts.faces ?? []);
  return report;
}

export function stabilityJson(s: StabilityResult, points: number): StabilityJson {
  return {
    ok: s.ok, ...(s.problem ? { problem: s.problem } : {}), inside: s.inside, support_points: points,
    ground_point_mm: s.groundPoint, com_height_mm: s.comHeight, margin_mm: s.margin, tip_angle_deg: s.tipAngleDeg,
    weakest_edge_mm: s.weakest ? [s.weakest.a, s.weakest.b] : null, tips_towards: s.weakest?.outward ?? null,
    directional_margin_mm: s.directional, directional_tip_angle_deg: s.directionalAngleDeg, polygon_mm: s.polygon,
  };
}

/** A planar face for "distance to the largest face": its ref, area, a point on it and its normal. */
export interface FaceForDims { ref: string; area: number; origin: V3; normal: V3 }

function dimensions(com: V3, faces: readonly FaceForDims[]): MassDimensions {
  let largest: FaceForDims | null = null;
  for (const f of faces) if (!largest || f.area > largest.area) largest = f;
  let face: MassDimensions["largest_face"] = null;
  if (largest) {
    const n = largest.normal, l = norm(n) || 1;
    const d = Math.abs(((com[0] - largest.origin[0]) * n[0] + (com[1] - largest.origin[1]) * n[1] + (com[2] - largest.origin[2]) * n[2]) / l);
    face = { ref: largest.ref, area_mm2: largest.area, distance_mm: d };
  }
  return { com_to_origin_mm: norm(com), com_offset_mm: com, largest_face: face };
}

/** The report with numbers rounded for an agent: 6 significant digits, tiny noise to 0. */
export function roundedReport<T>(value: T): T {
  const round = (v: number) => (Math.abs(v) < 1e-9 ? 0 : Number(v.toPrecision(6)));
  const walk = (v: unknown): unknown => (typeof v === "number" ? round(v) : Array.isArray(v) ? v.map(walk) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)])) : v);
  return walk(value) as T;
}

export interface ReportFormat {
  length(mm: number): string;
  volume(mm3: number): string;
  area(mm2: number): string;
  mass(g: number): string;
  inertia(gmm2: number): string;
}

/** Tab-separated rows for a spreadsheet: one per part, the total, then the inertia and the stability. */
export function reportTable(r: MassReport, fmt: ReportFormat, label = "Part"): string {
  const xyz = (v: readonly number[] | null | undefined) => (v ? v.map((x) => fmt.length(x)) : ["", "", ""]);
  const rows: string[][] = [
    [label, "Material", "Density (g/cm³)", "Volume", "Mass", "Mass %", "CoM X", "CoM Y", "CoM Z"],
    ...r.parts.map((p) => [p.name, p.material ?? "", p.density_g_cm3 != null ? String(p.density_g_cm3) : "", p.volume_mm3 != null ? fmt.volume(p.volume_mm3) : "", p.mass_g != null ? fmt.mass(p.mass_g) : "", p.percent != null ? p.percent.toFixed(1) : "", ...xyz(p.com_mm)]),
    ["Total", "", "", fmt.volume(r.volume_mm3), r.mass_g != null ? fmt.mass(r.mass_g) : "", r.partial ? `partial (${r.unweighed} without mass)` : "", ...xyz(r.com_mm)],
  ];
  if (r.inertia_g_mm2) {
    const I = r.inertia_g_mm2;
    rows.push([], ["Inertia about the CoM", "X", "Y", "Z"]);
    for (let i = 0; i < 3; i++) rows.push([["Ix·", "Iy·", "Iz·"][i], fmt.inertia(I[i * 3]), fmt.inertia(I[i * 3 + 1]), fmt.inertia(I[i * 3 + 2])]);
  }
  if (r.principal) {
    rows.push([], ["Principal moment", "Value", "Axis X", "Axis Y", "Axis Z", "Gyration radius"]);
    for (let k = 0; k < 3; k++) {
      const a = r.principal.axes[k];
      rows.push([`I${k + 1}`, fmt.inertia(r.principal.moments_g_mm2[k]), a[0].toFixed(4), a[1].toFixed(4), a[2].toFixed(4), r.gyration_mm ? fmt.length(r.gyration_mm[k]) : ""]);
    }
  }
  const s = r.stability;
  if (s) {
    rows.push([]);
    if (!s.ok) rows.push(["Stability", s.problem ?? "no support polygon"]);
    else {
      rows.push(["Stability", s.inside ? "stands" : "tips over", "Margin", fmt.length(s.margin_mm), "Tip-over angle (°)", s.tip_angle_deg.toFixed(1), "CoM height", fmt.length(s.com_height_mm)]);
      rows.push(["Margin by direction", ...Object.entries(s.directional_margin_mm).flatMap(([d, v]) => [d, v != null ? fmt.length(v) : ""])]);
    }
  }
  return rows.map((row) => row.join("\t")).join("\n");
}
