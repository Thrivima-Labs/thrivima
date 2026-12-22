/**
 * High-level CAD wire, cable, harness, hose, and flexible conduit routing (`add_cable`).
 *
 * Builds parametric, B-Rep solid/hollow curved cables inside any Component using
 * kernel-native `sketch3d` + `pipe` features, while automatically computing:
 * - Realistic catenary gravity sag between anchor spans (`sag_mm`)
 * - Exact arc-length cut length in mm (ready for harness BOMs)
 * - Actual minimum 3D bend radius along the spline vs IPC/WHMA-A-620 minimum (`5 * D`)
 * - Optional hollow wall thickness for pneumatic/hydraulic hoses and corrugated conduits
 * - Standard harness colour coding (`#dc2626` power, `#111827` GND, `#eab308` CAN, etc.)
 */
import type { ChangeInfo, EngineHost, ToolDef, ToolResult } from "./engine";
import { colorToRgba } from "./sim";
import type { JsonSchema } from "./schema";
import type { Feature, Op, PartStudio, Vec3 } from "./types";
import { orderedFeatures } from "./types";
import { partStudio } from "./verify";

type Commit = (op: Op, change: ChangeInfo, extra?: Record<string, unknown>) => Promise<ToolResult>;

export interface CableRoutePlan {
  points: { id: string; x: number; y: number; z: number }[];
  entityType: "spline" | "polyline";
  bendRadiusMm: number;
  cutLengthMm: number;
  actualMinBendRadiusMm: number | null;
  recommendedMinBendRadiusMm: number;
  bendOk: boolean;
  warning?: string;
}

const r2 = (v: number) => Math.round(v * 100) / 100;
const dist3 = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);

/** Evaluate Catmull-Rom spline point at parameter t in [0, 1] between p1 and p2. */
function catmullRom(p0: Vec3, p1: Vec3, p2: Vec3, p3: Vec3, t: number): Vec3 {
  const t2 = t * t;
  const t3 = t2 * t;
  const interp = (a: number, b: number, c: number, d: number) =>
    0.5 *
    (2 * b +
      (-a + c) * t +
      (2 * a - 5 * b + 4 * c - d) * t2 +
      (-a + 3 * b - 3 * c + d) * t3);
  return [
    interp(p0[0], p1[0], p2[0], p3[0]),
    interp(p0[1], p1[1], p2[1], p3[1]),
    interp(p0[2], p1[2], p2[2], p3[2]),
  ];
}

/**
 * Plan a 3D cable/wire/hose path from waypoints (mm), injecting optional catenary sag,
 * computing arc-length cut length (mm) and minimum 3D curvature radius (mm).
 */
export function planCableRoute(
  rawWaypoints: readonly Vec3[],
  options: {
    diameter_mm: number;
    routing?: "spline" | "orthogonal";
    sag_mm?: number;
    bend_radius_mm?: number;
    min_bend_radius_mm?: number;
  },
): CableRoutePlan {
  if (rawWaypoints.length < 2) {
    throw new Error("A cable needs at least 2 3D waypoints [x, y, z] in mm.");
  }
  const dia = Math.max(0.2, options.diameter_mm);
  const routing = options.routing === "orthogonal" ? "orthogonal" : "spline";
  const sag = typeof options.sag_mm === "number" && Number.isFinite(options.sag_mm) ? options.sag_mm : 0;
  const recommendedMinBend = Math.max(dia * 1.1, options.min_bend_radius_mm ?? dia * 5);

  // Deduplicate consecutive identical points and optionally insert catenary sag midpoints along -Z.
  const pts: Vec3[] = [rawWaypoints[0]];
  for (let i = 1; i < rawWaypoints.length; i++) {
    const prev = pts[pts.length - 1];
    const cur = rawWaypoints[i];
    const span = dist3(prev, cur);
    if (span < 1e-3) continue;
    if (sag > 0 && routing === "spline") {
      // Drop midpoint along -Z proportionally to span (catenary approximation).
      const mid: Vec3 = [
        0.5 * (prev[0] + cur[0]),
        0.5 * (prev[1] + cur[1]),
        0.5 * (prev[2] + cur[2]) - sag,
      ];
      pts.push(mid);
    }
    pts.push(cur);
  }
  if (pts.length < 2) {
    throw new Error("Cable waypoints are all coincident; provide distinct 3D points.");
  }

  // Sample curve to compute cut length & minimum 3D bend radius via circumradius of consecutive triplets.
  const samples: Vec3[] = [];
  if (routing === "spline" && pts.length >= 3) {
    const subSteps = 12;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      for (let s = 0; s < subSteps; s++) {
        samples.push(catmullRom(p0, p1, p2, p3, s / subSteps));
      }
    }
    samples.push(pts[pts.length - 1]);
  } else {
    samples.push(...pts);
  }

  let cutLength = 0;
  for (let i = 1; i < samples.length; i++) cutLength += dist3(samples[i - 1], samples[i]);

  let minR = Infinity;
  if (routing === "spline") {
    for (let i = 1; i < samples.length - 1; i++) {
      const a = samples[i - 1], b = samples[i], c = samples[i + 1];
      const ab = dist3(a, b), bc = dist3(b, c), ca = dist3(c, a);
      const s = 0.5 * (ab + bc + ca);
      const areaSq = Math.max(0, s * (s - ab) * (s - bc) * (s - ca));
      const area = Math.sqrt(areaSq);
      if (area > 1e-6) {
        const R = (ab * bc * ca) / (4 * area);
        if (R < minR) minR = R;
      }
    }
  } else {
    const bendR = Math.max(dia * 1.1, options.bend_radius_mm ?? recommendedMinBend);
    if (pts.length >= 3) minR = bendR;
  }

  const actualMinR = Number.isFinite(minR) ? r2(minR) : null;
  const bendOk = actualMinR === null || actualMinR >= recommendedMinBend * 0.95;
  const warning = !bendOk && actualMinR !== null
    ? `Minimum bend radius (${actualMinR} mm) is tighter than recommended ${r2(recommendedMinBend)} mm (5× diameter ${dia} mm). Add intermediate waypoints or reduce sag.`
    : undefined;

  const bendRadiusMm = routing === "orthogonal" ? Math.max(dia * 1.1, options.bend_radius_mm ?? recommendedMinBend) : 0;
  return {
    points: pts.map((p, idx) => ({ id: `p${idx + 1}`, x: r2(p[0]), y: r2(p[1]), z: r2(p[2]) })),
    entityType: routing === "orthogonal" ? "polyline" : "spline",
    bendRadiusMm: r2(bendRadiusMm),
    cutLengthMm: r2(cutLength),
    actualMinBendRadiusMm: actualMinR,
    recommendedMinBendRadiusMm: r2(recommendedMinBend),
    bendOk,
    ...(warning ? { warning } : {}),
  };
}

function studioOf(host: Pick<EngineHost, "doc" | "tabId">): PartStudio {
  const p = partStudio(host.doc(), host.tabId());
  if (!p) throw new Error("not a Component");
  return p;
}

function nextOrderAfter(p: PartStudio): string {
  const list = orderedFeatures(p);
  const last = list.length ? list[list.length - 1].order : "";
  return last ? `${last}m` : "m";
}

function nextCableName(p: PartStudio, base: string): string {
  const taken = new Set(Object.values(p.features).map((f) => f.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  for (let i = 2; i < 1000; i++) {
    const cand = `${base} ${i}`;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return `${base} ${Date.now()}`;
}

export function cableTools(host: EngineHost, commit: Commit): ToolDef[] {
  const vec3: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
  return [
    {
      name: "add_cable",
      mutates: true,
      description:
        "Route a 3D wire, cable harness, flexible hose, or curvy conduit inside the active Component as a parametric B-Rep solid (3D spline/polyline + swept Pipe). Supports realistic catenary gravity sag (`sag_mm`), hollow hoses (`hollow` + `wall_mm`), orthogonal bends with tangent fillets (`routing: 'orthogonal'`), harness colour coding, and automatically computes BOM cut length (mm) and IPC minimum bend radius check.",
      parameters: {
        type: "object",
        properties: {
          name: { type: "string", description: "Cable name (e.g. 'Motor Power Harness', 'Pneumatic Hose')" },
          waypoints: {
            type: "array",
            items: vec3,
            minItems: 2,
            description: "Ordered 3D waypoints [[x, y, z], ...] in mm",
          },
          diameter_mm: { type: "number", exclusiveMinimum: 0, description: "Outer cable/hose diameter in mm (default 6)" },
          routing: { type: "string", enum: ["spline", "orthogonal"], description: "'spline' (smooth 3D curve, default) or 'orthogonal' (straight runs with tangent bend fillets)" },
          sag_mm: { type: "number", minimum: 0, description: "Optional catenary gravity sag in mm inserted along -Z between spline waypoints (e.g. 25)" },
          bend_radius_mm: { type: "number", exclusiveMinimum: 0, description: "Fillet bend radius in mm for 'orthogonal' routing (default 5 × diameter_mm)" },
          hollow: { type: "boolean", description: "True creates a hollow hose or conduit tube (default false)" },
          wall_mm: { type: "number", exclusiveMinimum: 0, description: "Wall thickness in mm when hollow is true (default diameter_mm / 5)" },
          operation: { type: "string", enum: ["new", "add", "remove"], description: "Boolean operation: 'new' (separate cable body, default), 'add', or 'remove'" },
          color: { type: "string", description: "Optional hex colour for wire insulation (e.g. '#dc2626' red, '#111827' black, '#eab308' yellow, '#2563eb' blue)" },
        },
        required: ["waypoints"],
        additionalProperties: false,
      },
      async run(args) {
        const p = studioOf(host);
        const rawWps = Array.isArray(args.waypoints) ? (args.waypoints as Vec3[]) : [];
        if (rawWps.length < 2 || !rawWps.every((w) => Array.isArray(w) && w.length === 3 && w.every((n) => typeof n === "number" && Number.isFinite(n)))) {
          return { ok: false, error: "waypoints must be an array of at least two [x, y, z] mm coordinates." };
        }
        const diameter = typeof args.diameter_mm === "number" && args.diameter_mm > 0 ? args.diameter_mm : 6;
        const routing = args.routing === "orthogonal" ? "orthogonal" : "spline";
        const hollow = args.hollow === true;
        const wall = typeof args.wall_mm === "number" && args.wall_mm > 0 ? args.wall_mm : r2(diameter * 0.2);
        if (hollow && wall >= diameter / 2) {
          return { ok: false, error: `wall_mm (${wall}) must be smaller than radius (${diameter / 2} mm).` };
        }

        let plan: CableRoutePlan;
        try {
          plan = planCableRoute(rawWps, {
            diameter_mm: diameter,
            routing,
            sag_mm: typeof args.sag_mm === "number" ? args.sag_mm : 0,
            bend_radius_mm: typeof args.bend_radius_mm === "number" ? args.bend_radius_mm : undefined,
          });
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }

        const baseName = nextCableName(p, typeof args.name === "string" && args.name.trim() ? args.name.trim() : "Cable");
        const sketchId = host.newId();
        const pipeId = host.newId();
        const ord1 = nextOrderAfter(p);
        const ord2 = `${ord1}m`;
        const tabId = host.tabId();

        const sketchFeature: Feature = {
          id: sketchId,
          kind: "sketch3d",
          name: `${baseName} Path`,
          order: ord1,
          suppressed: false,
          params: {
            geometry: {
              t: "json",
              v: {
                points: plan.points,
                entities: [
                  {
                    id: "c1",
                    type: plan.entityType,
                    points: plan.points.map((pt) => pt.id),
                    closed: false,
                  },
                ],
                ...(plan.bendRadiusMm > 0 ? { bend_radius: plan.bendRadiusMm } : {}),
              },
            },
          },
        };

        const pipeFeature: Feature = {
          id: pipeId,
          kind: "pipe",
          name: baseName,
          order: ord2,
          suppressed: false,
          params: {
            path: { t: "refs", v: [`curve:${sketchId}:c1`] },
            diameter: { t: "expr", v: String(diameter) },
            hollow: { t: "bool", v: hollow },
            ...(hollow ? { wall: { t: "expr", v: String(wall) } } : {}),
            operation: { t: "choice", v: typeof args.operation === "string" ? args.operation : "new" },
          },
        };

        const ops: Op[] = [
          { op: "add_feature", tab: tabId, feature: sketchFeature },
          { op: "add_feature", tab: tabId, feature: pipeFeature },
        ];
        if (typeof args.color === "string" && args.color.trim()) {
          const rgba = colorToRgba(args.color.trim(), [0.15, 0.15, 0.18, 1]);
          ops.push({
            op: "set_entry",
            tab: tabId,
            collection: "parts",
            id: pipeId,
            value: { name: baseName, color: [rgba[0], rgba[1], rgba[2]] },
          });
        }

        return commit(
          { op: "batch", ops },
          { kind: "add", label: baseName, features: [sketchId, pipeId] },
          {
            cable: {
              name: baseName,
              sketch_id: sketchId,
              pipe_id: pipeId,
              diameter_mm: diameter,
              hollow,
              ...(hollow ? { wall_mm: wall } : {}),
              routing,
              cut_length_mm: plan.cutLengthMm,
              min_bend_radius_mm: plan.actualMinBendRadiusMm,
              recommended_min_bend_radius_mm: plan.recommendedMinBendRadiusMm,
              bend_ok: plan.bendOk,
              ...(plan.warning ? { warning: plan.warning } : {}),
            },
          },
        );
      },
    },
  ];
}
