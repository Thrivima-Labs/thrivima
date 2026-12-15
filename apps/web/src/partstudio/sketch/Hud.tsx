/**
 * The drawing readout (UX-E, plan 4.7 M4 task 15): while a shape is drawn, a
 * small label beside the pointer shows its size (line length and angle,
 * rectangle width × height, circle diameter, arc radius and sweep). Typing a
 * number turns it into fields: Tab moves to the next value, Enter draws the
 * shape with the typed values locked as driving dimensions, Esc goes back to
 * reading. Both are S0's point-anchored island (label, then panel), so the
 * canvas never sees their events and keys typed in the fields stay in them.
 */
import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import { AnchoredIsland } from "../../ui/components/AnchoredIsland";
import { NumberInput } from "../../ui/components/NumberInput";
import { formatLength } from "../../ui/format";
import type { HudField } from "./readout";
import { angleDigits, formatSketchLength, sketchUnits } from "./tools/prefs";

export type { HudField };

export interface HudProps {
  /** The pointer, or where typing began, in client pixels. */
  at: { x: number; y: number };
  /** The canvas: the readout stays inside it. */
  boundary: Element;
  fields: HudField[];
  /** Null while only reading; the typed text per field while typing. */
  texts: Record<string, string> | null;
  focus: number;
  error?: string | null;
  /** What the pointer snapped to ("Endpoint", "Midpoint", "Origin"), shown after the values. */
  snap?: string | null;
  onText(key: string, text: string): void;
  onFocusField(index: number): void;
  onCommit(): void;
  onCancel(): void;
}

/** Off the pointer's corner, clear of the cursor. */
const GAP = 18;

export const formatHudValue = (f: Pick<HudField, "unit" | "value">) => (f.unit === "°" ? `${formatLength(f.value, "mm", angleDigits()).replace(/ mm$/, "")}°` : formatSketchLength(f.value));

/** A line's angle reads as a word when it is level or upright: that is what the click will constrain. */
export function orthoWord(f: Pick<HudField, "key" | "value">): string | null {
  if (f.key !== "angle") return null;
  const d = ((f.value % 180) + 180) % 180;
  if (Math.min(d, 180 - d) < 0.5) return "Horizontal";
  if (Math.abs(d - 90) < 0.5) return "Vertical";
  return null;
}

export function Hud({ at, boundary, fields, texts, focus, error, snap, onText, onFocusField, onCommit, onCancel }: HudProps) {
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const editing = texts != null;

  // The focused field follows `focus`, the caret after what was typed.
  useLayoutEffect(() => {
    if (!editing) return;
    const el = inputs.current[focus];
    if (el && document.activeElement !== el) {
      el.focus({ preventScroll: true });
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, [editing, focus]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Tab") {
      e.preventDefault();
      onFocusField((focus + (e.shiftKey ? fields.length - 1 : 1)) % fields.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      onCommit();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onCancel();
    }
  };

  if (!editing) {
    // A horizontal or vertical snap already reads as the line's angle.
    const ortho = fields.map(orthoWord).find((w) => w && snap?.startsWith(w));
    // "Horizontal · On curve" with the angle already reading Horizontal: just "On curve".
    const snapShown = !snap || ortho === snap ? null : ortho && snap.startsWith(`${ortho} · `) ? snap.slice(ortho.length + 3) : snap;
    return (
      <AnchoredIsland variant="label" anchor={at} boundary={boundary} placement={[1, 1]} gap={GAP} label="Shape size" className="sk-hud">
        <span className="sk-hud-readout num">
          {fields.map((f, i) => {
            const word = orthoWord(f);
            return (
              <span key={f.key} className="sk-hud-value">
                {/* check-ui-allow glyph-icon: "×" reads "by" between width and height; it is text, not an icon */}
                {i > 0 && <span className="ui-island-sep sk-hud-sep">{f.unit === "°" ? "·" : "×"}</span>}
                {word ? (
                  <span className="ui-island-value">{word}</span>
                ) : (
                  <>
                    <abbr className="sk-hud-short" title={f.label}>
                      {f.short}
                    </abbr>{" "}
                    <span className="ui-island-value">{formatHudValue(f)}</span>
                  </>
                )}
              </span>
            );
          })}
          {snapShown && (
            <span className="sk-hud-value sk-hud-snap">
              <span className="ui-island-sep sk-hud-sep">·</span>
              {snapShown}
            </span>
          )}
        </span>
      </AnchoredIsland>
    );
  }

  return (
    <AnchoredIsland variant="panel" anchor={at} boundary={boundary} placement={[1, 1]} gap={GAP} label="Shape size" className="sk-hud is-editing" initialFocus={false} onEscape={onCancel}>
      <div onKeyDown={onKeyDown}>
        <div className="sk-hud-fields">
          {fields.map((f, i) => (
            <label key={f.key} className="sk-hud-field">
              <span className="sk-hud-label">{f.label}</span>
              <NumberInput
                ref={(el) => {
                  inputs.current[i] = el;
                }}
                size={24}
                aria-label={f.label}
                value={texts[f.key] ?? ""}
                placeholder={formatHudValue(f).replace(/ (?:mm|in)$|°$/, "")}
                unit={f.unit === "°" ? "°" : sketchUnits()}
                invalid={!!error && i === focus}
                onChange={(t) => onText(f.key, t)}
                onFocus={() => i !== focus && onFocusField(i)}
                className="sk-hud-input"
              />
            </label>
          ))}
        </div>
        {error ? (
          <p className="sk-hud-error" role="alert">
            {error}
          </p>
        ) : (
          <p className="sk-hud-hint">{fields.length > 1 ? "Tab next value · Enter draws · Esc stops typing" : "Enter draws · Esc stops typing"}</p>
        )}
      </div>
    </AnchoredIsland>
  );
}
