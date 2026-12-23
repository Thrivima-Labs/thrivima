/**
 * The measured feedback under a surfacing feature's dialog (lazy: loaded
 * only when such a dialog opens). Rows come from surfacingReadout.ts; a row
 * over its limit is flagged. Reuses the Spring readout's styles.
 */
import { phrase } from "../../i18n";
import { readoutRows } from "./surfacingReadoutRows";

export default function SurfacingReadout({ kind, data, failed, updating }: { kind: string; data: Record<string, unknown> | undefined; failed: boolean; updating: boolean }) {
  const rows = readoutRows(kind, data);
  if (!rows.length) return null;
  return (
    <section className="ps-form-readout" aria-label={phrase("Measured result")} aria-busy={updating} data-testid="surfacing-readout">
      <h3 className="ps-form-readout-title">{failed ? "Measured (not met)" : "Measured"}</h3>
      <dl>
        {rows.map((r) => (
          <div key={r.label} className={r.miss ? "is-warning" : undefined} data-miss={r.miss ? "true" : undefined}>
            <dt>{r.label}</dt>
            <dd className="num">{r.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
