/**
 * The mate dialog (plan 4.9 task 6, UX-F): a floating card over the canvas
 * with the mate types as glyphs, one selection field per part, the result of
 * the live preview in words, full 6-DOF X/Y/Z offset and X/Y/Z rotation
 * controls, quick actions (Flip, Swap, ±90°, Reset), and multi-DOF limits.
 */
import { phrase } from "../../i18n";
import { ArrowLeftRight, ChevronDown, ChevronUp, CircleAlert, FlipVertical2, Lightbulb, RotateCcw, RotateCw } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { Button, Checkbox, Field, FloatingPanel, NumberInput, RefField, Tooltip } from "../../ui";
import { openHelp } from "../../learn/help";
import { DofRotation, DofTranslation } from "../icons";
import { MATE_KINDS, MEASURABLE_DOFS, mateKindInfo, type Dof, type MateKind, type Vec3 } from "./model";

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

export type LimitsMap = Partial<Record<Dof, { min: number | null; max: number | null }>>;

export interface MateDialogProps {
  editing: boolean;
  kind: MateKind;
  name: string;
  picks: [MatePickView | null, MatePickView | null];
  /** The field picks go to, or null when both are set and the user has not reopened one. */
  active: 0 | 1 | null;
  flip: boolean;
  /** Offset [x, y, z] in A's local frame (mm). */
  offset: Vec3;
  /** Euler rotation [rx, ry, rz] in A's local frame (deg). */
  rotation: Vec3;
  /** Target angle between Z axes (deg) for `angle` mates. */
  targetAngle: number;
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
  onSwap?: () => void;
  onRotate: (deltaDeg?: number) => void;
  onReset?: () => void;
  onOffset: (v: Vec3) => void;
  onRotation: (v: Vec3) => void;
  onTargetAngle: (deg: number) => void;
  onDone: () => void;
  onCancel: () => void;
  asBuilt?: boolean;
  onAsBuilt?: (on: boolean) => void;
  /** Motion limits keyed by measurable DOF (mm or deg). */
  limits?: LimitsMap;
  onLimits?: (dof: Dof, l: { min: number | null; max: number | null }) => void;
}

const PROMPTS: [string, string] = ["Pick a face or edge on the part that moves", "Pick where it attaches, on the part that stays"];
const AS_BUILT_PROMPTS: [string, string] = ["Pick the joint's axis: a round edge or face (a servo horn)", "Pick any face of the part it turns on"];
const AXES = ["X", "Y", "Z"] as const;
const DOF_LABELS: Record<Dof, string> = {
  tx: "Slide X",
  ty: "Slide Y",
  tz: "Slide Z",
  rx: "Rotate X",
  ry: "Rotate Y",
  rz: "Rotate Z",
};
const ANGLE_PRESETS = [0, 45, 90, 180] as const;
const TARGET_ANGLE_PRESETS = [30, 45, 90, 135] as const;

const r1 = (n: number) => Math.round(n * 10) / 10;

export function MateDialog(p: MateDialogProps) {
  const info = mateKindInfo(p.kind);
  const [more, setMore] = useState(() => !info.common);
  const kinds = MATE_KINDS.filter((k) => k.common || more);
  const grid = useRef<HTMLDivElement>(null);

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
  const hasAnyAdjust = p.flip || p.offset.some((v) => v !== 0) || p.rotation.some((v) => v !== 0) || (p.kind === "angle" && p.targetAngle !== 0);
  const adjustOff = p.readOnly || !!p.asBuilt;
  const dofs = MEASURABLE_DOFS[p.kind] ?? [];

  const setAxis = (vec: Vec3, i: 0 | 1 | 2, val: number | null, cb: (v: Vec3) => void) => {
    if (val == null || !Number.isFinite(val)) return;
    const next: Vec3 = [vec[0], vec[1], vec[2]];
    next[i] = val;
    cb(next);
  };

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
      width={356}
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
          {p.onSwap && (
            <Button size="sm" variant="secondary" icon={ArrowLeftRight} onClick={p.onSwap} {...off(p.readOnly || (!p.picks[0] && !p.picks[1]), "Pick parts first")}>
              {phrase("Swap")}
            </Button>
          )}
          <Button size="sm" variant="secondary" icon={RotateCcw} onClick={() => p.onRotate(-90)} {...off(adjustOff || r.state === "picking", p.asBuilt ? 'Turn off "Keep the parts where they are" to rotate' : "Pick both parts first")}>
            -90°
          </Button>
          <Button size="sm" variant="secondary" icon={RotateCw} onClick={() => p.onRotate(90)} {...off(adjustOff || r.state === "picking", p.asBuilt ? 'Turn off "Keep the parts where they are" to rotate' : "Pick both parts first")}>
            +90°
          </Button>
          {p.onReset && (
            <Button size="sm" variant="ghost" onClick={p.onReset} {...off(adjustOff || !hasAnyAdjust, "No offsets or rotations to reset")}>
              {phrase("Reset")}
            </Button>
          )}
        </div>

        {p.kind === "angle" && (
          <div className="dt-mate-section">
            <Field label={phrase("Target angle")} orientation="horizontal">
              <NumberInput size={28} value={p.targetAngle} unit="°" step={5} disabled={adjustOff} onChange={(_t, v) => v != null && Number.isFinite(v) && p.onTargetAngle(v)} />
            </Field>
            <div className="dt-mate-presets">
              {TARGET_ANGLE_PRESETS.map((deg) => (
                <Button key={deg} size="sm" variant={p.targetAngle === deg ? "secondary" : "ghost"} onClick={() => p.onTargetAngle(deg)} {...off(adjustOff, p.asBuilt ? 'Turn off "Keep the parts where they are" to adjust angle' : "Read only")}>
                  {deg}°
                </Button>
              ))}
            </div>
          </div>
        )}

        <div className="dt-mate-section" role="group" aria-label={phrase("Offset (mm)")}>
          <span className="dt-mate-caption">{phrase("Offset (mm)")}</span>
          <div className="dt-mate-vec3">
            {AXES.map((ax, i) => (
              <Field key={ax} label={<span className={`dt-mate-axis-label dt-mate-axis--${ax.toLowerCase()}`}>{ax}</span>}>
                <NumberInput size={28} value={p.offset[i]} unit="mm" step={1} disabled={adjustOff} onChange={(_t, v) => setAxis(p.offset, i as 0 | 1 | 2, v, p.onOffset)} />
              </Field>
            ))}
          </div>
        </div>

        <div className="dt-mate-section" role="group" aria-label={phrase("Rotation (deg)")}>
          <span className="dt-mate-caption">{phrase("Rotation (deg)")}</span>
          <div className="dt-mate-vec3">
            {AXES.map((ax, i) => (
              <Field key={ax} label={<span className={`dt-mate-axis-label dt-mate-axis--${ax.toLowerCase()}`}>R{ax.toLowerCase()}</span>}>
                <NumberInput size={28} value={p.rotation[i]} unit="°" step={5} disabled={adjustOff} onChange={(_t, v) => setAxis(p.rotation, i as 0 | 1 | 2, v, p.onRotation)} />
              </Field>
            ))}
          </div>
          <div className="dt-mate-presets">
            <span className="dt-mate-caption">Rz</span>
            {ANGLE_PRESETS.map((deg) => (
              <Button key={deg} size="sm" variant={p.rotation[2] === deg ? "secondary" : "ghost"} onClick={() => p.onRotation([p.rotation[0], p.rotation[1], deg])} {...off(adjustOff, p.asBuilt ? 'Turn off "Keep the parts where they are" to rotate' : "Read only")}>
                {deg}°
              </Button>
            ))}
          </div>
        </div>

        {p.onAsBuilt && (
          <Checkbox className="dt-mate-asbuilt" checked={!!p.asBuilt} onCheckedChange={p.onAsBuilt} disabled={p.readOnly || p.editing}
            label="Keep the parts where they are"
            description={p.editing ? "Set when the mate was made" : "The joint sits on the first pick; the second only names the part it turns on. For imported assemblies."} />
        )}

        {dofs.length > 0 && p.onLimits && (
          <div className="dt-mate-limits" role="group" aria-label={phrase("Limits")}>
            {dofs.map((dof) => (
              <LimitFields
                key={dof}
                dof={dof}
                label={dofs.length > 1 ? `Limits · ${DOF_LABELS[dof]}` : "Limits"}
                limits={p.limits?.[dof] ?? { min: null, max: null }}
                onLimits={(l) => p.onLimits!(dof, l)}
                readOnly={p.readOnly}
              />
            ))}
          </div>
        )}

        <MateResult result={r} offset={p.offset} rotation={p.rotation} targetAngle={p.kind === "angle" ? p.targetAngle : 0} />
      </div>
    </FloatingPanel>
  );
}

/** Min and max of one measurable DOF: drive, drag and animation stop there. */
function LimitFields({ dof, label, limits, onLimits, readOnly }: { dof: Dof; label: string; limits: { min: number | null; max: number | null }; onLimits: (l: { min: number | null; max: number | null }) => void; readOnly: boolean }) {
  const rotation = dof.startsWith("r");
  const on = limits.min != null || limits.max != null;
  const unit = rotation ? "°" : "mm";
  const dflt = rotation ? 90 : 50;
  return (
    <div className="dt-mate-limit-group">
      <Checkbox checked={on} disabled={readOnly} label={label}
        description={on ? "Driving and dragging stop at these values" : `Off: it ${rotation ? "turns all the way round" : "slides freely"}`}
        onCheckedChange={(v) => onLimits(v ? { min: -dflt, max: dflt } : { min: null, max: null })} />
      {on && (
        <div className="dt-mate-limit-fields">
          <Field label="Min">
            <NumberInput size={28} value={limits.min ?? ""} unit={unit} step={rotation ? 5 : 1} disabled={readOnly}
              onChange={(t, v) => onLimits({ min: t.trim() === "" ? null : v != null && Number.isFinite(v) ? v : limits.min, max: limits.max })} />
          </Field>
          <Field label="Max">
            <NumberInput size={28} value={limits.max ?? ""} unit={unit} step={rotation ? 5 : 1} disabled={readOnly}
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
function MateResult({ result: r, offset, rotation, targetAngle }: { result: MateResultView; offset: Vec3; rotation: Vec3; targetAngle: number }) {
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
  const extras: string[] = [];
  if (offset.some((v) => v !== 0)) extras.push(`offset (${offset.map(r1).join(", ")}) mm`);
  if (rotation.some((v) => v !== 0)) extras.push(`rot (${rotation.map(r1).join(", ")})°`);
  if (targetAngle) extras.push(`angle ${r1(targetAngle)}°`);
  return (
    <div className={`dt-mate-result${r.state === "warning" ? " dt-mate-result--warning" : ""}`} role="status">
      <span className="dt-mate-dofs" aria-hidden="true">
        {Array.from({ length: tr }, (_, i) => <DofTranslation key={`t${i}`} size={16} strokeWidth={1.75} absoluteStrokeWidth />)}
        {Array.from({ length: rot }, (_, i) => <DofRotation key={`r${i}`} size={16} strokeWidth={1.75} absoluteStrokeWidth />)}
      </span>
      <span className="dt-grow">
        {freedom(r.free)}
        {r.moving ? <span className="dt-mate-moving"> · {r.moving} moves into place{extras.length ? `, ${extras.join(", ")}` : ""}</span> : null}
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
