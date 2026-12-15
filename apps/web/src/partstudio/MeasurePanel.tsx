/**
 * Measure: two picks of any kind (vertex, edge, face, part, origin or
 * feature plane) give their minimum, maximum and centre-to-centre distance,
 * each split into ΔX, ΔY and ΔZ, and the angle between them when both have a
 * direction. The chosen distance is drawn on the model (measureLayer.ts);
 * the card sits in the canvas' top-left corner, out of the model's way.
 */
import { phrase } from "../i18n";
import { useEffect, useRef, useState } from "react";
import { Copy, X } from "lucide-react";
import { formatLength, type LengthUnit } from "../ui/format";
import { IconButton } from "../ui/components/IconButton";
import type { OverlayContext } from "../viewport/types";
import type { ThemeName } from "../viewport/theme";
import { deltas, type PairMeasure, type Span } from "./distance";
import { MeasureLayer } from "./measureLayer";

export type SpanKind = "min" | "max" | "center";

const TITLES: Record<SpanKind, string> = { min: "Minimum", max: "Maximum", center: "Centre to centre" };

/** The span of `kind`, falling back to the minimum when the pair has none. */
export function spanOf(m: PairMeasure, kind: SpanKind): Span {
  return (kind === "max" ? m.max : kind === "center" ? m.center : null) ?? m.min;
}

/** "12.00 mm", the chip's and the copy button's text for one span. */
export function spanText(s: Span, units: LengthUnit): string {
  return formatLength(s.d, units);
}

const angleText = (deg: number) => formatLength(deg).replace(/ mm$/, "°");

export function MeasurePanel({ measure, names, units, overlay, theme, active, onActive, onClose }: {
  measure: PairMeasure;
  /** What was picked, first and second ("Planar face", "Edge"). */
  names: [string, string];
  units: LengthUnit;
  overlay: OverlayContext | null;
  theme: ThemeName;
  active: SpanKind;
  onActive: (k: SpanKind) => void;
  onClose: () => void;
}) {
  const layer = useRef<MeasureLayer | null>(null);
  const [copied, setCopied] = useState<SpanKind | null>(null);
  const span = spanOf(measure, active);

  useEffect(() => {
    if (!overlay) return;
    const l = new MeasureLayer(overlay);
    layer.current = l;
    return () => {
      l.dispose();
      layer.current = null;
    };
  }, [overlay]);
  useEffect(() => {
    layer.current?.set(span, theme);
  }, [span, theme, overlay]);
  useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(null), 1500);
    return () => window.clearTimeout(t);
  }, [copied]);

  const rows: SpanKind[] = ["min", ...(measure.max ? (["max"] as const) : []), ...(measure.center ? (["center"] as const) : [])];
  const note = measure.normal ? "Along the plane's normal" : null;

  return (
    <section className="ps-measure-panel" aria-label={phrase("Measure")}>
      <header className="ps-measure-head">
        <span className="ps-measure-title">{phrase("Measure")}</span>
        <span className="ps-measure-what" title={`${names[0]} to ${names[1]}`}>{names[0]} · {names[1]}</span>
        <IconButton icon={X} label="Close measure" size={24} onClick={onClose} />
      </header>
      {rows.map((k) => {
        const s = spanOf(measure, k);
        const d = deltas(s);
        const on = k === active;
        return (
          <div key={k} className={`ps-measure-row${on ? " is-active" : ""}`} data-span={k}>
            <button type="button" className="ps-measure-pick" aria-pressed={on} onClick={() => onActive(k)} title={on ? "Shown on the model" : "Show on the model"}>
              <span className="ps-measure-label">{TITLES[k]}</span>
              <span className="ps-measure-value">{spanText(s, units)}</span>
              <span className="ps-measure-deltas">
                {(["X", "Y", "Z"] as const).map((axis, i) => (
                  <span key={axis} className={`ps-measure-d ps-measure-d--${axis.toLowerCase()}`} data-axis={axis}>
                    <span className="ps-measure-ax">Δ{axis}</span> {formatLength(Math.abs(d[i]), units).replace(/ \w+$/, "")}
                  </span>
                ))}
              </span>
            </button>
            <IconButton
              icon={Copy}
              size={24}
              label={copied === k ? "Copied" : `Copy ${TITLES[k].toLowerCase()} distance`}
              onClick={() => void navigator.clipboard?.writeText(spanText(s, units)).then(() => setCopied(k), () => {})}
            />
          </div>
        );
      })}
      {measure.angle != null && (
        <div className="ps-measure-row ps-measure-angle">
          <span className="ps-measure-label">{phrase("Angle")}</span>
          <span className="ps-measure-value">{angleText(measure.angle)}</span>
        </div>
      )}
      {note && <p className="ps-measure-note">{note}: minimum and maximum.</p>}
      <span className="ui-sr-only" aria-live="polite">{copied ? "Copied" : ""}</span>
    </section>
  );
}
