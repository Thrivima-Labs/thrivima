/**
 * Lightweight zero-dependency SVG telemetry sparklines for Physics Simulation:
 *  - Joint torques (qfrc_actuator, N·m) with saturation limit reference line
 *  - Total contact force (N)
 *  - Center-of-Mass height (z, mm)
 *  - Joint positions (deg / mm)
 */
import type { SimTelemetry } from "@graphicad/ai-core/src/sim";

export interface SimTelemetryChartProps {
  telemetry: SimTelemetry | null;
  /** Optional rated effort per joint name (for torque saturation limit dashed lines). */
  effortLimits?: Readonly<Record<string, number>>;
  /** Optional title prefix ("Live" or run label). */
  caption?: string;
}

const SERIES_COLORS = [
  "var(--viz-series)",
  "var(--success)",
  "var(--warning)",
  "var(--merged)",
  "var(--fc-sketch)",
  "var(--danger)",
];

const W = 256;
const H = 74;
const PAD_L = 4;
const PAD_R = 4;
const PAD_T = 6;
const PAD_B = 6;

function buildPath(xs: readonly number[], ys: readonly number[], minY: number, maxY: number): string {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return "";
  const t0 = xs[0];
  const tSpan = Math.max(1e-6, xs[n - 1] - t0);
  const ySpan = Math.max(1e-6, maxY - minY);
  const pw = W - PAD_L - PAD_R;
  const ph = H - PAD_T - PAD_B;
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    const px = PAD_L + ((xs[i] - t0) / tSpan) * pw;
    const py = PAD_T + ph - ((ys[i] - minY) / ySpan) * ph;
    parts.push(`${i === 0 ? "M" : "L"}${px.toFixed(1)} ${py.toFixed(1)}`);
  }
  return parts.join(" ");
}

function formatNum(v: number): string {
  if (!Number.isFinite(v)) return "0";
  const a = Math.abs(v);
  if (a >= 100) return v.toFixed(0);
  if (a >= 10) return v.toFixed(1);
  return v.toFixed(2);
}

interface SingleChartProps {
  title: string;
  unit: string;
  times: readonly number[];
  series: readonly { name: string; values: readonly number[]; color: string }[];
  limitLine?: number | null;
  area?: boolean;
}

function Sparkline({ title, unit, times, series, limitLine, area = false }: SingleChartProps) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const s of series) {
    for (const v of s.values) {
      if (Number.isFinite(v)) {
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
  }
  if (limitLine != null && Number.isFinite(limitLine) && limitLine > 0) {
    hi = Math.max(hi, limitLine);
    if (lo < 0) lo = Math.min(lo, -limitLine);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (Math.abs(hi - lo) < 1e-4) {
    lo -= 0.5;
    hi += 0.5;
  }
  const pad = (hi - lo) * 0.08;
  const minY = area ? Math.min(0, lo) : lo - pad;
  const maxY = hi + pad;
  const ySpan = Math.max(1e-6, maxY - minY);
  const ph = H - PAD_T - PAD_B;
  const toY = (v: number) => PAD_T + ph - ((v - minY) / ySpan) * ph;

  const latest = series[0]?.values.at(-1);

  return (
    <div className="sim-chart-card">
      <div className="sim-chart-head">
        <span className="sim-chart-title">{title}</span>
        <span className="sim-chart-readout num">
          {latest != null ? `${formatNum(latest)} ${unit}` : `0 ${unit}`}
        </span>
      </div>
      <svg
        className="sim-chart-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`${title} (${unit})`}
        preserveAspectRatio="none"
      >
        {/* Subtle mid & zero grid lines */}
        <line
          x1={PAD_L}
          x2={W - PAD_R}
          y1={PAD_T + ph / 2}
          y2={PAD_T + ph / 2}
          stroke="var(--border-subtle)"
          strokeWidth="1"
        />
        {minY < 0 && maxY > 0 && (
          <line
            x1={PAD_L}
            x2={W - PAD_R}
            y1={toY(0)}
            y2={toY(0)}
            stroke="var(--border)"
            strokeWidth="1"
          />
        )}
        {limitLine != null && limitLine > 0 && (
          <>
            <line
              x1={PAD_L}
              x2={W - PAD_R}
              y1={toY(limitLine)}
              y2={toY(limitLine)}
              stroke="var(--danger)"
              strokeWidth="1"
              strokeDasharray="4 3"
            />
            {minY < -limitLine * 0.5 && (
              <line
                x1={PAD_L}
                x2={W - PAD_R}
                y1={toY(-limitLine)}
                y2={toY(-limitLine)}
                stroke="var(--danger)"
                strokeWidth="1"
                strokeDasharray="4 3"
              />
            )}
          </>
        )}
        {series.map((s) => {
          const d = buildPath(times, s.values, minY, maxY);
          if (!d) return null;
          const areaD = area ? `${d} L${(W - PAD_R).toFixed(1)} ${(H - PAD_B).toFixed(1)} L${PAD_L.toFixed(1)} ${(H - PAD_B).toFixed(1)} Z` : "";
          return (
            <g key={s.name}>
              {area && areaD && <path d={areaD} fill={s.color} fillOpacity={0.18} />}
              <path d={d} fill="none" stroke={s.color} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" />
            </g>
          );
        })}
      </svg>
      <div className="sim-chart-foot num">
        <span>min {formatNum(lo)}</span>
        <span>max {formatNum(hi)}</span>
        {limitLine != null && limitLine > 0 && <span className="sim-chart-limit">limit {formatNum(limitLine)}</span>}
      </div>
      {series.length > 1 && (
        <div className="sim-chart-legend">
          {series.slice(0, 6).map((s) => (
            <span key={s.name} className="sim-chart-legend-item">
              <span className="sim-chart-swatch" style={{ backgroundColor: s.color }} aria-hidden="true" />
              <span className="sim-chart-legend-name">{s.name}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export function SimTelemetryChart({ telemetry, effortLimits, caption }: SimTelemetryChartProps) {
  if (!telemetry || telemetry.t.length < 2) {
    return (
      <div className="sim-chart-empty">
        <p className="sim-muted">Press Play or Run Batch to record live telemetry sparklines.</p>
      </div>
    );
  }

  const jointEntries = Object.entries(telemetry.joints);
  const torqueSeries = jointEntries.slice(0, 6).map(([name, jt], idx) => ({
    name,
    values: jt.torque,
    color: SERIES_COLORS[idx % SERIES_COLORS.length],
  }));
  const posSeries = jointEntries.slice(0, 6).map(([name, jt], idx) => ({
    name,
    values: jt.pos,
    color: SERIES_COLORS[idx % SERIES_COLORS.length],
  }));

  // Pick a representative saturation limit line if joints share or declare rated effort.
  let effortLimit: number | null = null;
  if (effortLimits && jointEntries.length > 0) {
    const vals = jointEntries
      .map(([name]) => effortLimits[name])
      .filter((v): v is number => typeof v === "number" && Number.isFinite(v) && v > 0);
    if (vals.length > 0) effortLimit = Math.min(...vals);
  }

  return (
    <div className="sim-telemetry-grid">
      {caption && <div className="sim-telemetry-caption">{caption}</div>}
      {torqueSeries.length > 0 && (
        <Sparkline
          title="Joint torque"
          unit="N·m"
          times={telemetry.t}
          series={torqueSeries}
          limitLine={effortLimit}
        />
      )}
      <Sparkline
        title="Contact force"
        unit="N"
        times={telemetry.t}
        series={[{ name: "Total", values: telemetry.total_contact_force_n, color: "var(--warning)" }]}
        area
      />
      <Sparkline
        title="Center of mass Z"
        unit="mm"
        times={telemetry.t}
        series={[{ name: "COM Z", values: telemetry.com_z_mm, color: "var(--sk-reference)" }]}
      />
      {posSeries.length > 0 && (
        <Sparkline
          title="Joint position"
          unit="deg/mm"
          times={telemetry.t}
          series={posSeries}
        />
      )}
    </div>
  );
}
