/**
 * The measured numbers a surfacing feature reports (its rebuild `data`), as
 * readout rows for the feature dialog: the seam's tangent angle and
 * curvature ratio for Match and Blend, the stitch counts for Knit, the peak
 * curvature and deviation for Fair. The same numbers an agent gets as
 * `report` from add_match_surface and friends. A row over its limit is
 * flagged, so a refused feature shows by how much it missed.
 */

export interface ReadoutRow {
  label: string;
  value: string;
  /** Over the limit the feature promises. */
  miss?: boolean;
}

type Data = Record<string, unknown>;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const fix = (v: number | undefined, digits: number) => (v == null ? "—" : (Math.round(v * 10 ** digits) / 10 ** digits).toString());
const mm = (v: unknown, digits = 4) => {
  const x = num(v);
  return x == null ? "—" : x !== 0 && Math.abs(x) < 10 ** -digits ? `${x.toExponential(1)} mm` : `${fix(x, digits)} mm`;
};


function seamRows(prefix: string, seam: unknown, g: string, limits: Data): ReadoutRow[] {
  const s = (seam ?? {}) as Data;
  const tan = num(s.tangent_deg);
  const dev = num(s.curvature_deviation_pct);
  const gap = num(s.gap_mm);
  const lt = num(limits.tangent_deg) ?? 0.1;
  const lc = num(limits.curvature_pct) ?? 5;
  const lg = num(limits.gap_mm) ?? 0.01;
  const rows: ReadoutRow[] = [{ label: `${prefix}gap`, value: mm(gap), miss: gap != null && gap > lg }];
  if (g !== "G0") rows.push({ label: `${prefix}tangent`, value: tan == null ? "—" : `${fix(tan, 4)}° (limit ${lt}°)`, miss: tan != null && tan >= lt });
  const lo = num(s.curvature_ratio_min);
  const hi = num(s.curvature_ratio_max);
  const ratio = lo == null || hi == null ? "—" : Math.abs(hi - lo) < 5e-4 ? fix(lo, 3) : `${fix(lo, 3)} to ${fix(hi, 3)}`;
  if (g === "G2") rows.push({ label: `${prefix}curvature ratio`, value: dev == null ? `${ratio} (one side flat)` : `${ratio} (${fix(dev, 2)} % off, limit ${lc} %)`, miss: dev == null || dev > lc });
  else rows.push({ label: `${prefix}curvature ratio`, value: ratio });
  return rows;
}

export function readoutRows(kind: string, data: Data | undefined): ReadoutRow[] {
  if (!data) return [];
  const limits = (data.limits ?? {}) as Data;
  const g = typeof data.continuity === "string" ? data.continuity : "G2";
  switch (kind) {
    case "match_surface":
      return [{ label: "Continuity", value: g }, ...seamRows("Seam ", data.seam, g, limits), { label: "Edge moved", value: mm(data.moved_mm, 3) }];
    case "blend_surface":
      return [{ label: "Continuity", value: g }, ...seamRows("First side ", data.seam1, g, limits), ...seamRows("Second side ", data.seam2, g, limits), { label: "Area", value: `${fix(num(data.area_mm2), 1)} mm²` }];
    case "fair_surface": {
      const faces = Array.isArray(data.faces) ? (data.faces as Data[]) : [];
      const budget = num(data.budget_mm);
      return faces.flatMap((f, i) => {
        const tag = faces.length > 1 ? ` ${i + 1}` : "";
        const dev = num(f.max_deviation_mm);
        return [
          { label: `Peak curvature${tag}`, value: `${fix(num(f.peak_curvature_before), 5)} → ${fix(num(f.peak_curvature_after), 5)} /mm (${fix(num(f.peak_reduction_pct), 1)} % lower)` },
          { label: `Deviation${tag}`, value: `max ${mm(dev)}, avg ${mm(f.avg_deviation_mm)}${budget != null ? ` (budget ${budget} mm)` : ""}`, miss: dev != null && budget != null && dev > budget },
        ];
      });
    }
    case "knit": {
      const rows: ReadoutRow[] = [];
      if (num(data.open_edges_before) != null) rows.push({ label: "Open edges", value: `${data.open_edges_before} → ${data.open_edges_after}` }, { label: "Seams stitched", value: String(data.seams_stitched) });
      rows.push({ label: "Largest gap left", value: mm(data.largest_gap_mm) }, { label: "Closed", value: data.closed ? (data.solid ? "yes, a solid" : "yes") : "no" });
      return rows;
    }
    case "boundary_surface":
      return data.mode === "coons"
        ? [{ label: "Patch", value: "exact Coons" }, { label: "Area", value: `${fix(num(data.area_mm2), 2)} mm²` }, { label: "Largest corner gap", value: mm(data.corner_gap_mm) }]
        : [{ label: "Deviation from boundary", value: mm(data.deviation_mm) }];
    case "fill": {
      const rows: ReadoutRow[] = [{ label: "Deviation from boundary", value: mm(data.deviation_mm) }];
      if (num(data.tangent_deviation_deg) != null) rows.push({ label: "Tangent deviation", value: `${fix(num(data.tangent_deviation_deg), 3)}°` });
      if (num(data.guide_deviation_mm) != null) rows.push({ label: "Distance to guides", value: `${mm(data.guide_deviation_mm)} (limit 0.05 mm)`, miss: (num(data.guide_deviation_mm) ?? 0) > 0.05 });
      return rows;
    }
    case "offset_surface":
      return num(data.measured_error_mm) == null ? [] : [{ label: "Measured offset error", value: mm(data.measured_error_mm) }];
    case "untrim": {
      const faces = Array.isArray(data.faces) ? (data.faces as Data[]) : [];
      return faces.map((f, i) => ({ label: `Area${faces.length > 1 ? ` ${i + 1}` : ""}`, value: `${fix(num(f.area_before_mm2), 1)} → ${fix(num(f.area_after_mm2), 1)} mm²` }));
    }
    case "unstitch": {
      const u = Array.isArray(data.unstitched) ? (data.unstitched as Data[]) : [];
      return u.map((x) => ({ label: "Faces split off", value: String(x.faces) }));
    }
    case "reverse_normal":
      return [{ label: "Faces turned over", value: String(data.faces_reversed ?? "—") }];
    default:
      return [];
  }
}
