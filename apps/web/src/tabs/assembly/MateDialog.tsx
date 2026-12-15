/**
 * The mate dialog (plan 4.9 task 6, UX-F): a floating card over the canvas
 * with the mate types as glyphs, one selection field per part, the result of
 * the live preview in words, and Flip, Rotate and Offset to adjust it. Every
 * pick has a colour that matches its highlight in the view: the first part
 * is amber (`--select`), the second magenta (`--select-2`).
 */
import { phrase } from "../../i18n";
import { ChevronDown, ChevronUp, CircleAlert, FlipVertical2, Lightbulb, RotateCw } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { Button, Checkbox, Field, FloatingPanel, NumberInput, RefField, Tooltip } from "../../ui";
import { openHelp } from "../../learn/help";
import { DofRotation, DofTranslation } from "../icons";
import { MATE_KINDS, mateKindInfo, type Dof, type MateKind } from "./model";

export interface MatePickView {
  ref: string;
  label: string;
}

export type MateResultView =
  | { state: "picking"; prompt: string }
  | { state: "solving" }
  | { state: "ok"; free: Dof[]; moving: string | null; instanceDof?: number }
  | { state: "warning"; free: Dof[]; moving: string | null; message: string }
  | { state: "error"; message: string; fix?: { label: string; run: () => void } };

export interface MateDialogProps {
  editing: boolean;
  kind: MateKind;
  name: string;
  picks: [MatePickView | null, MatePickView | null];
  /** The field picks go to, or null when both are set and the user has not reopened one. */
  active: 0 | 1 | null;
  flip: boolean;
  angle: number;
  offset: number;
  result: MateResultView;
  /** The type the picks chose, and why, while the user has not chosen one (UX-C). */
  guessed: { kind: MateKind; reason: string } | null;
  doneDisabledReason?: string;
  readOnly: boolean;
  onKind: (k: MateKind) => void;
  onName: (n: string) => void;
  onActivate: (i: 0 | 1) => void;
  onRemove: (i: 0 | 1) => void;
  onChipHover: (i: 0 | 1 | null) => void;
  onFlip: () => void;
  onRotate: () => void;
  onOffset: (mm: number) => void;
  onDone: () => void;
  onCancel: () => void;
  /**
   * As-built (Fusion 360's as-built joint): the joint goes where the first pick is, and the second pick only says which
   * part it turns on, so nothing moves. The way to joint an imported assembly that is already in place.
   */
  asBuilt?: boolean;
  onAsBuilt?: (on: boolean) => void;
  /** The primary DOF's limits (deg or mm), for mates that have one (F23); null min/max are open. */
  limits?: { min: number | null; max: number | null; rotation: boolean } | null;
  onLimits?: (l: { min: number | null; max: number | null }) => void;
}

const PROMPTS: [string, string] = ["Pick a face or edge on the part that moves", "Pick where it attaches, on the part that stays"];
const AS_BUILT_PROMPTS: [string, string] = ["Pick the joint's axis: a round edge or face (a servo horn)", "Pick any face of the part it turns on"];

export function MateDialog(p: MateDialogProps) {
  const info = mateKindInfo(p.kind);
  const [more, setMore] = useState(() => !info.common);
  const kinds = MATE_KINDS.filter((k) => k.common || more);
  const grid = useRef<HTMLDivElement>(null);

  // A radio group: one tab stop, arrows move and choose (plan 2.5 Segmented behaviour).
  const onGridKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = { ArrowRight: 1, ArrowDown: 4, ArrowLeft: -1, ArrowUp: -4 }[e.key];
    if (step == null && e.key !== "Home" && e.key !== "End") return;
    e.preventDefault();
    const i = kinds.findIndex((k) => k.id === p.kind);
    const next = e.key === "Home" ? 0 : e.key === "End" ? kinds.length - 1 : Math.min(kinds.length - 1, Math.max(0, i + (step ?? 0)));
    p.onKind(kinds[next].id);
    requestAnimationFrame(() => grid.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  };

  const swatch = (i: 0 | 1) => <span className={`dt-mate-swatch dt-mate-swatch--${i ? "b" : "a"}`} aria-hidden="true" />;
  const r = p.result;

  return (
    <FloatingPanel
      title={p.editing ? "Edit mate" : "Mate"}
      icon={info.icon}
      name={p.name}
      nameLabel="Mate name"
      onNameChange={p.readOnly ? undefined : p.onName}
      typeLabel={info.label}
      onDone={p.onDone}
      onCancel={p.onCancel}
      onHelp={() => openHelp("tool:mate")}
      doneDisabledReason={p.doneDisabledReason}
      persistKey="assembly.mate"
      className="dt-mate-dialog"
      width={328}
    >
      <div className="dt-mate-body" data-state={r.state}>
        <div className="dt-mate-section">
          <span className="dt-mate-caption" id="dt-mate-type-label">{phrase("Type")}</span>
          <div ref={grid} className="dt-mate-types" role="radiogroup" aria-labelledby="dt-mate-type-label" onKeyDown={onGridKey}>
            {kinds.map((k) => {
              const on = k.id === p.kind;
              const Icon = k.icon;
              return (
                <Tooltip key={k.id} content={k.label} description={k.description}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={on}
                    tabIndex={on ? 0 : -1}
                    className={`dt-mate-type${on ? " is-on" : ""}`}
                    disabled={p.readOnly}
                    onClick={() => p.onKind(k.id)}
                  >
                    <Icon size={20} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
                    <span className="dt-mate-type-label">{k.label}</span>
                  </button>
                </Tooltip>
              );
            })}
          </div>
          <div className="dt-mate-type-foot">
            <p className="dt-mate-desc">{info.description}.</p>
            <Button size="sm" variant="ghost" icon={more ? ChevronUp : ChevronDown} onClick={() => setMore((m) => !m)} aria-expanded={more}>
              {more ? "Fewer types" : "More types"}
            </Button>
          </div>
        </div>

        <div className="dt-mate-ref">
          {swatch(0)}
          <RefField
            label="First part"
            required
            active={p.active === 0}
            refs={p.picks[0] ? [p.picks[0]] : []}
            prompt={(p.asBuilt ? AS_BUILT_PROMPTS : PROMPTS)[0]}
            onActivate={() => p.onActivate(0)}
            onRemove={() => p.onRemove(0)}
            onChipHover={(ref) => p.onChipHover(ref ? 0 : null)}
            disabled={p.readOnly}
            id="fp-mate-a"
            className="dt-mate-ref-field"
          />
        </div>
        <div className="dt-mate-ref">
          {swatch(1)}
          <RefField
            label="Second part"
            required
            active={p.active === 1}
            refs={p.picks[1] ? [p.picks[1]] : []}
            prompt={(p.asBuilt ? AS_BUILT_PROMPTS : PROMPTS)[1]}
            onActivate={() => p.onActivate(1)}
            onRemove={() => p.onRemove(1)}
            onChipHover={(ref) => p.onChipHover(ref ? 1 : null)}
            disabled={p.readOnly}
            id="fp-mate-b"
            className="dt-mate-ref-field"
          />
        </div>

        {p.guessed && (
          <p className="dt-mate-suggest" role="note">
            <Lightbulb size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
            <span className="dt-grow">{p.guessed.reason}: {mateKindInfo(p.guessed.kind).label} fits best. Choose another type to change it.</span>
          </p>
        )}

        <div className="dt-mate-adjust" role="group" aria-label={phrase("Adjust the mate")}>
          <Button size="sm" variant="secondary" icon={FlipVertical2} aria-pressed={p.flip} onClick={p.onFlip} {...off(p.readOnly || r.state === "picking", "Pick both parts first")}>
            {phrase("Flip")}
          </Button>
          <Button size="sm" variant="secondary" icon={RotateCw} onClick={p.onRotate} {...off(p.readOnly || r.state === "picking" || !!p.asBuilt, p.asBuilt ? 'Turn off "Keep the parts where they are" to rotate' : "Pick both parts first")}>
            Rotate 90°
          </Button>
        </div>
        <Field label="Offset" orientation="horizontal" className="dt-mate-offset">
          <NumberInput size={28} value={p.offset} unit="mm" step={1} disabled={p.readOnly || p.asBuilt} onChange={(_t, v) => v != null && Number.isFinite(v) && p.onOffset(v)} />
        </Field>
        {p.onAsBuilt && (
          <Checkbox className="dt-mate-asbuilt" checked={!!p.asBuilt} onCheckedChange={p.onAsBuilt} disabled={p.readOnly || p.editing}
            label="Keep the parts where they are"
            description={p.editing ? "Set when the mate was made" : "The joint sits on the first pick; the second only names the part it turns on. For imported assemblies."} />
        )}
        {p.limits && p.onLimits && <LimitFields limits={p.limits} onLimits={p.onLimits} readOnly={p.readOnly} />}

        <MateResult result={r} angle={p.angle} />
      </div>
    </FloatingPanel>
  );
}

/** Min and max of the primary DOF (F23): drive, drag and animation stop there. */
function LimitFields({ limits, onLimits, readOnly }: { limits: { min: number | null; max: number | null; rotation: boolean }; onLimits: (l: { min: number | null; max: number | null }) => void; readOnly: boolean }) {
  const on = limits.min != null || limits.max != null;
  const unit = limits.rotation ? "°" : "mm";
  const dflt = limits.rotation ? 90 : 50;
  return (
    <div className="dt-mate-limits" role="group" aria-label={phrase("Limits")}>
      <Checkbox checked={on} disabled={readOnly} label="Limits"
        description={on ? "Driving and dragging stop at these values" : `Off: it ${limits.rotation ? "turns all the way round" : "slides freely"}`}
        onCheckedChange={(v) => onLimits(v ? { min: -dflt, max: dflt } : { min: null, max: null })} />
      {on && (
        <div className="dt-mate-limit-fields">
          <Field label="Min">
            <NumberInput size={28} value={limits.min ?? ""} unit={unit} step={limits.rotation ? 5 : 1} disabled={readOnly}
              onChange={(t, v) => onLimits({ min: t.trim() === "" ? null : v != null && Number.isFinite(v) ? v : limits.min, max: limits.max })} />
          </Field>
          <Field label="Max">
            <NumberInput size={28} value={limits.max ?? ""} unit={unit} step={limits.rotation ? 5 : 1} disabled={readOnly}
              onChange={(t, v) => onLimits({ min: limits.min, max: t.trim() === "" ? null : v != null && Number.isFinite(v) ? v : limits.max })} />
          </Field>
        </div>
      )}
      {on && limits.min != null && limits.max != null && limits.min > limits.max && <p className="dt-mate-limit-error" role="alert">{phrase("Min is above max: swap them.")}</p>}
    </div>
  );
}

const off = (when: boolean, reason: string) => (when ? { disabled: true as const, disabledReason: reason } : {});

/** What the preview shows, in words: the freedom left, or why the mate cannot be made. */
function MateResult({ result: r, angle }: { result: MateResultView; angle: number }) {
  if (r.state === "picking") return <p className="dt-mate-result dt-mate-result--hint" role="status">{r.prompt}</p>;
  if (r.state === "solving") return <p className="dt-mate-result dt-mate-result--hint" role="status">{phrase("Previewing…")}</p>;
  if (r.state === "error") {
    return (
      <div className="dt-mate-result dt-mate-result--error" role="alert">
        <CircleAlert size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
        <div className="dt-grow">
          <p>{r.message}</p>
          {r.fix && <Button size="sm" variant="secondary" onClick={r.fix.run}>{r.fix.label}</Button>}
        </div>
      </div>
    );
  }
  const rot = r.free.filter((d) => d.startsWith("r")).length;
  const tr = r.free.length - rot;
  return (
    <div className={`dt-mate-result${r.state === "warning" ? " dt-mate-result--warning" : ""}`} role="status">
      <span className="dt-mate-dofs" aria-hidden="true">
        {Array.from({ length: tr }, (_, i) => <DofTranslation key={`t${i}`} size={16} strokeWidth={1.75} absoluteStrokeWidth />)}
        {Array.from({ length: rot }, (_, i) => <DofRotation key={`r${i}`} size={16} strokeWidth={1.75} absoluteStrokeWidth />)}
      </span>
      <span className="dt-grow">
        {freedom(r.free)}
        {r.moving ? <span className="dt-mate-moving"> · {r.moving} moves into place{angle ? `, turned ${angle}°` : ""}</span> : null}
        {r.state === "warning" && <span className="dt-mate-warning-text">{r.message}</span>}
      </span>
    </div>
  );
}

function freedom(free: readonly Dof[]): string {
  const r = free.filter((d) => d.startsWith("r")).length;
  const t = free.length - r;
  if (!r && !t) return "Nothing moves";
  return `${[t ? `${t} ${t === 1 ? "slide" : "slides"}` : "", r ? `${r} ${r === 1 ? "rotation" : "rotations"}` : ""].filter(Boolean).join(" and ")} left`;
}
