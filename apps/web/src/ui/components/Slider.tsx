/**
 * Single-value slider on Radix Slider (D-11). Arrow keys step, Shift and
 * PageUp/PageDown take ten steps, Home and End jump to the ends. The root is
 * 24 px tall so the whole track is a comfortable hit target; `showValue` adds
 * a tabular readout. Pair it with a NumberInput when exact values matter.
 */
import * as RSlider from "@radix-ui/react-slider";
import { type CSSProperties, forwardRef } from "react";
import { cx } from "./cx";
import { useFieldControl } from "./Field";
import { formatNumber } from "./number";
import "./Slider.css";

export interface SliderProps {
  value: number;
  onValueChange: (value: number) => void;
  /** When the user lets go (pointer up, or after a key press). */
  onValueCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
  /** Formats the readout and the value announced to screen readers ("40 %"). */
  formatValue?: (value: number) => string;
  showValue?: boolean;
  id?: string;
  name?: string;
  className?: string;
  style?: CSSProperties;
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
}

export const Slider = /* @__PURE__ */ forwardRef<HTMLSpanElement, SliderProps>(function Slider(
  {
    value, onValueChange, onValueCommit, min = 0, max = 100, step = 1, disabled, formatValue, showValue, id, name, className, style,
    "aria-label": ariaLabel, "aria-labelledby": labelledBy, "aria-describedby": describedBy,
  },
  ref,
) {
  const f = useFieldControl({ id, describedBy, disabled });
  const text = formatValue ? formatValue(value) : formatNumber(value);
  return (
    <div className={cx("ui-slider", f.disabled && "is-disabled", className)} style={style}>
      <RSlider.Root
        ref={ref}
        className="ui-slider-root"
        value={[value]}
        onValueChange={(v) => onValueChange(v[0])}
        onValueCommit={onValueCommit ? (v) => onValueCommit(v[0]) : undefined}
        min={min}
        max={max}
        step={step}
        disabled={f.disabled}
        name={name}
      >
        <RSlider.Track className="ui-slider-track">
          <RSlider.Range className="ui-slider-range" />
        </RSlider.Track>
        <RSlider.Thumb
          id={f.id}
          className="ui-slider-thumb"
          aria-label={ariaLabel}
          aria-labelledby={labelledBy ?? f.labelId}
          aria-describedby={f.describedBy}
          aria-valuetext={formatValue ? text : undefined}
        />
      </RSlider.Root>
      {showValue && (
        <output className="ui-slider-value num" aria-hidden="true">
          {text}
        </output>
      )}
    </div>
  );
});
