/**
 * Assembly Measure overlay: top-left Measure card (empty prompt, single-item
 * properties, or full two-pick MeasurePanel with Min / Max / Centre-to-centre,
 * ΔX/ΔY/ΔZ, Angle and 3D MeasureLayer) plus a camera-tracking floating chip.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, RotateCcw, X } from "lucide-react";
import { phrase } from "../../i18n";
import { MeasurePanel, spanOf, spanText, type SpanKind } from "../../partstudio/MeasurePanel";
import type { PairMeasure } from "../../partstudio/distance";
import type { MeasureReadout } from "../../partstudio/measure";
import { IconButton } from "../../ui/components/IconButton";
import { formatLength, type LengthUnit } from "../../ui/format";
import type { ThemeName } from "../../viewport/theme";
import type { OverlayContext } from "../../viewport/types";

interface Props {
  /** Committed two-pick measurement, when 2 items are picked. */
  pair: PairMeasure | null;
  /** Live hover preview pair when 1 item is picked and the pointer is over a 2nd item. */
  previewPair: PairMeasure | null;
  /** Single-item measurement (picked item 1, or hovered item when 0 picked). */
  single: MeasureReadout | null;
  /** Human-readable labels for the picked items. */
  names: readonly string[];
  /** Human-readable label for the hovered item (if any). */
  hoverName: string | null;
  units: LengthUnit;
  overlay: OverlayContext | null;
  theme: ThemeName;
  active: SpanKind;
  onActive: (k: SpanKind) => void;
  onClear: () => void;
  onClose: () => void;
}

const angleText = (deg: number) => formatLength(deg).replace(/ mm$/, "°");

export function AssemblyMeasureOverlay({
  pair,
  previewPair,
  single,
  names,
  hoverName,
  units,
  overlay,
  theme,
  active,
  onActive,
  onClear,
  onClose,
}: Props) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  useEffect(() => {
    if (!copiedKey) return;
    const t = window.setTimeout(() => setCopiedKey(null), 1500);
    return () => window.clearTimeout(t);
  }, [copiedKey]);

  const activePair = pair ?? previewPair;
  const activeSpan = activePair ? spanOf(activePair, pair ? active : "min") : null;
  const chip = activeSpan
    ? {
        anchor: [
          (activeSpan.a[0] + activeSpan.b[0]) / 2,
          (activeSpan.a[1] + activeSpan.b[1]) / 2,
          (activeSpan.a[2] + activeSpan.b[2]) / 2,
        ] as readonly [number, number, number],
        text: spanText(activeSpan, units),
      }
    : names.length === 1 && single?.anchor
      ? { anchor: single.anchor, text: single.text }
      : null;

  return (
    <>
      {chip && overlay && <AssemblyMeasureChip overlay={overlay} anchor={chip.anchor} text={chip.text} />}
      {pair && names.length >= 2 ? (
        <MeasurePanel
          measure={pair}
          names={[names[0]!, names[1]!]}
          units={units}
          overlay={overlay}
          theme={theme}
          active={active}
          onActive={onActive}
          onClose={onClose}
        />
      ) : (
        <section className="ps-measure-panel dt-asm-measure" aria-label={phrase("Measure")}>
          <header className="ps-measure-head">
            <span className="ps-measure-title">{phrase("Measure")}</span>
            <span className="ps-measure-what" title={names[0] ?? hoverName ?? undefined}>
              {names[0] ?? hoverName ?? phrase("Pick two items")}
            </span>
            {names.length > 0 && (
              <IconButton icon={RotateCcw} label="Clear selection" size={24} onClick={onClear} />
            )}
            <IconButton icon={X} label="Close measure" size={24} onClick={onClose} />
          </header>
          {names.length === 1 && single && single.readouts.length > 0 && (
            <div className="dt-asm-measure-single">
              {single.readouts.map((r) => {
                const key = `${r.label}:${r.value}`;
                return (
                  <div key={key} className="ps-measure-row">
                    <div className="dt-asm-measure-kv">
                      <span className="ps-measure-label">{r.label}</span>
                      <span className="ps-measure-value">{r.value}</span>
                    </div>
                    <IconButton
                      icon={Copy}
                      size={24}
                      label={copiedKey === key ? "Copied" : `Copy ${r.label.toLowerCase()}`}
                      onClick={() => void navigator.clipboard?.writeText(r.value).then(() => setCopiedKey(key), () => {})}
                    />
                  </div>
                );
              })}
            </div>
          )}
          {names.length === 1 && previewPair && (
            <p className="ps-measure-note dt-asm-measure-preview">
              {hoverName ? `${hoverName}: ` : ""}
              <strong>{spanText(previewPair.min, units)}</strong>
              {previewPair.angle != null ? ` · ${angleText(previewPair.angle)}` : ""}
            </p>
          )}
          <p className="ps-measure-note">
            {names.length === 0
              ? phrase("Click any face, edge, vertex or part to measure. Esc closes.")
              : phrase("Click a second face, edge, vertex or part for distance and angle.")}
          </p>
          <span className="ui-sr-only" aria-live="polite">{copiedKey ? "Copied" : ""}</span>
        </section>
      )}
    </>
  );
}

/** Floating distance label tracking a 3D world anchor on the assembly canvas. */
function AssemblyMeasureChip({ overlay, anchor, text }: { overlay: OverlayContext; anchor: readonly [number, number, number]; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const host = overlay.dom.parentElement;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const place = () => {
      const p = overlay.project([anchor[0], anchor[1], anchor[2]]);
      el.hidden = !p.visible;
      el.style.transform = `translate(${p.x}px, ${p.y}px) translate(-50%, calc(-100% - 10px))`;
    };
    place();
    return overlay.onCameraChange(place);
  }, [overlay, anchor, text]);
  if (!host) return null;
  return createPortal(<div ref={ref} className="ps-measure" role="status">{text}</div>, host);
}
