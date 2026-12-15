/**
 * The body of the Linear and Circular pattern panels (S3b): the entities to
 * copy, filled by picking in the canvas, then the direction, count and
 * spacing (or the centre, count and angle). The Sketcher previews the copies
 * live and checks the pattern before Done is enabled.
 */
import { phrase } from "../../../i18n";
import { ArrowLeftRight, CircleAlert } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Checkbox } from "../../../ui/components/Checkbox";
import { Field } from "../../../ui/components/Field";
import { IconButton } from "../../../ui/components/IconButton";
import { Input } from "../../../ui/components/Input";
import { RefField } from "../../../ui/components/RefField";
import { Segmented } from "../../../ui/components/Segmented";
import { plural } from "../../../ui/format";

export type DirKind = "h" | "v" | "line" | "free";

/** One direction of a linear pattern, as typed. */
export interface DirDraft {
  dir: DirKind;
  line: string | null;
  angle: string;
  count: string;
  spacing: string;
  extent: boolean;
  reverse: boolean;
}

export interface PatternDraft {
  kind: "linear" | "circular";
  /** The pattern being edited; null for a new one. */
  editing: string | null;
  sources: string[];
  /** Which pick field the canvas fills. */
  field: "entities" | "line" | "line2" | "center" | null;
  first: DirDraft;
  second: DirDraft | null;
  /** Circular: the centre point, or the sketch origin. */
  center: string | "origin" | null;
  count: string;
  angle: string;
  full: boolean;
  reverse: boolean;
}

export interface Ref {
  ref: string;
  label: string;
}

export interface PatternFormProps {
  draft: PatternDraft;
  refOf: (id: string) => Ref;
  /** Field errors from parsing ("Enter a number"). */
  errors: Partial<Record<string, string>>;
  problem: string | null;
  onChange: (d: PatternDraft) => void;
  onChipHover: (ref: string | null) => void;
  onApply: () => void;
}

const DIRS = [
  { value: "h", label: "Horizontal" },
  { value: "v", label: "Vertical" },
  { value: "line", label: "Along a line" },
  { value: "free", label: "Angle" },
];

export function PatternForm({ draft, refOf, errors, problem, onChange, onChipHover, onApply }: PatternFormProps) {
  const set = (patch: Partial<PatternDraft>) => onChange({ ...draft, ...patch });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter" || e.defaultPrevented || (e.target as HTMLElement).closest("button, [role=radio]")) return;
    e.preventDefault();
    if (!problem) onApply();
  };
  return (
    <div className="sk-pattern-form" onKeyDown={onKeyDown}>
      <RefField
        label="Entities"
        required
        active={draft.field === "entities"}
        refs={draft.sources.map(refOf)}
        count={draft.sources.length ? plural(draft.sources.length, "entity", "entities") : undefined}
        prompt="Select lines, circles, arcs or points"
        onActivate={() => set({ field: "entities" })}
        onRemove={(r) => set({ sources: draft.sources.filter((x) => x !== r) })}
        onChipHover={onChipHover}
      />
      {draft.kind === "linear" ? (
        <>
          <DirectionFields
            title={phrase("Direction")}
            d={draft.first}
            field="line"
            active={draft.field === "line"}
            errors={errors}
            prefix="first"
            refOf={refOf}
            onChipHover={onChipHover}
            onPick={() => set({ field: "line" })}
            onChange={(first) => set({ first })}
          />
          <Checkbox
            label="Second direction"
            description="Make a grid"
            checked={!!draft.second}
            onCheckedChange={(on) => set({ second: on ? { ...draft.first, dir: draft.first.dir === "v" ? "h" : "v", line: null, count: "2", reverse: false, extent: false } : null, field: draft.field === "line2" ? null : draft.field })}
          />
          {draft.second && (
            <DirectionFields
              title={phrase("Second direction")}
              d={draft.second}
              field="line2"
              active={draft.field === "line2"}
              errors={errors}
              prefix="second"
              refOf={refOf}
              onChipHover={onChipHover}
              onPick={() => set({ field: "line2" })}
              onChange={(second) => set({ second })}
            />
          )}
        </>
      ) : (
        <>
          <RefField
            label="Centre"
            required
            active={draft.field === "center"}
            refs={draft.center ? [draft.center === "origin" ? { ref: "origin", label: "Origin" } : refOf(draft.center)] : []}
            prompt="Select a point, or the origin"
            onActivate={() => set({ field: "center" })}
            onRemove={() => set({ center: null, field: "center" })}
            onChipHover={onChipHover}
          />
          <div className="sk-pattern-row">
            <Field label="Count" error={errors.count}>
              <Input inputMode="numeric" value={draft.count} onChange={(e) => set({ count: e.target.value })} aria-label={phrase("Count")} />
            </Field>
            <Field label={draft.full ? "Angle (full circle)" : "Total angle"} error={errors.angle}>
              <Input value={draft.full ? "360" : draft.angle} disabled={draft.full} onChange={(e) => set({ angle: e.target.value })} aria-label={phrase("Total angle")} />
            </Field>
            <IconButton
              label={draft.reverse ? "Turning clockwise: turn counter-clockwise" : "Turning counter-clockwise: turn clockwise"}
              icon={ArrowLeftRight}
              pressed={draft.reverse}
              onClick={() => set({ reverse: !draft.reverse })}
              className="sk-pattern-reverse"
            />
          </div>
          <Checkbox label="Full circle" description="Spread the copies evenly all the way round" checked={draft.full} onCheckedChange={(full) => set({ full })} />
        </>
      )}
      {problem ? (
        <p className={draft.sources.length ? "sk-pattern-error" : "sk-pattern-hint"} role={draft.sources.length ? "alert" : "status"}>
          {draft.sources.length ? <CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> : null}
          {problem}
        </p>
      ) : (
        <p className="sk-pattern-hint" role="status">
          {phrase("Counts include the originals. The copies follow them")}{draft.kind === "linear" ? "; edit the spacing dimension in place to respace them" : ""}.
        </p>
      )}
    </div>
  );
}

function DirectionFields({
  title, d, field, active, errors, prefix, refOf, onChipHover, onPick, onChange,
}: {
  title: string;
  d: DirDraft;
  field: "line" | "line2";
  active: boolean;
  errors: Partial<Record<string, string>>;
  prefix: string;
  refOf: (id: string) => Ref;
  onChipHover: (ref: string | null) => void;
  onPick: () => void;
  onChange: (d: DirDraft) => void;
}) {
  const set = (patch: Partial<DirDraft>) => onChange({ ...d, ...patch });
  return (
    <fieldset className="sk-pattern-dir">
      <legend>{title}</legend>
      <Segmented value={d.dir} options={DIRS} onValueChange={(v) => {
        set({ dir: v as DirKind });
        if (v === "line" && !d.line) onPick();
      }} size={24} fullWidth aria-label={title} />
      {d.dir === "line" && (
        <RefField
          label="Line"
          required
          active={active}
          refs={d.line ? [refOf(d.line)] : []}
          prompt="Select a line"
          onActivate={onPick}
          onRemove={() => set({ line: null })}
          onChipHover={onChipHover}
          id={`sk-pattern-${field}`}
        />
      )}
      {d.dir === "free" && (
        <Field label="Angle" error={errors[`${prefix}.angle`]} hint="Or drag on the canvas">
          <Input value={d.angle} onChange={(e) => set({ angle: e.target.value })} aria-label={`${title} angle`} />
        </Field>
      )}
      <div className="sk-pattern-row">
        <Field label="Count" error={errors[`${prefix}.count`]}>
          <Input inputMode="numeric" value={d.count} onChange={(e) => set({ count: e.target.value })} aria-label={`${title} count`} />
        </Field>
        <Field label={d.extent ? "Total extent" : "Spacing"} error={errors[`${prefix}.spacing`]}>
          <Input value={d.spacing} onChange={(e) => set({ spacing: e.target.value })} aria-label={`${title} ${d.extent ? "extent" : "spacing"}`} />
        </Field>
        <IconButton label={d.reverse ? "Reversed: copy the other way" : "Copy the other way"} icon={ArrowLeftRight} pressed={d.reverse} onClick={() => set({ reverse: !d.reverse })} className="sk-pattern-reverse" />
      </div>
      <Segmented
        value={d.extent ? "extent" : "spacing"}
        options={[{ value: "spacing", label: "Spacing between" }, { value: "extent", label: "Total extent" }]}
        onValueChange={(v) => set({ extent: v === "extent" })}
        size={24}
        fullWidth
        aria-label={`${title}: spacing or total extent`}
      />
    </fieldset>
  );
}
