/**
 * The Explode panel (plan 4.9 task 9): the exploded view's steps in the order
 * they play, each in words ("Part 1 (2) · 50 mm along +Z"). Clicking a step
 * shows the view exploded up to it; a step's direction and distance are
 * edited in place, and its menu moves it up or down, gives it the selected
 * parts, or deletes it (with Undo). Cancel and Esc change nothing (DT-7).
 */
import { phrase } from "../../i18n";
import { ArrowDown, ArrowUp, Check, Eye, Pencil, Trash2, Users, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";
import { Button, Checkbox, Field, IconButton, NumberInput, openContextMenuAt, Panel, Segmented, type MenuItem } from "../../ui";
import { ExplodeStep } from "../icons";
import { isMenuKey, menuPointFor, sectionedMenu } from "../menus";
import { offWhen } from "../offWhen";
import { axisOf, stepSummary, translateOf, type Axis } from "./explode";
import type { ExplodeStepEntry } from "./model";

export interface ExplodePanelProps {
  /** In play order. */
  steps: ExplodeStepEntry[];
  nameOf: (instance: string) => string;
  units: "mm" | "in";
  /** Why steps cannot be changed (read-only access); null when they can. */
  editReason: string | null;
  /** The instances selected in the view, for "Use the selected parts". */
  selection: string[];
  /** How far the view is exploded: 0 assembled, n after step n. */
  shown: number;
  onShow: (upTo: number) => void;
  onChange: (step: ExplodeStepEntry) => void;
  onMove: (id: string, dir: -1 | 1) => void;
  onDelete: (step: ExplodeStepEntry) => void;
}

const AXES = [{ value: "x", label: "X" }, { value: "y", label: "Y" }, { value: "z", label: "Z" }];

export function ExplodePanel({ steps, nameOf, units, editReason, selection, shown, onShow, onChange, onMove, onDelete }: ExplodePanelProps) {
  const [editing, setEditing] = useState<string | null>(null);
  const menu = (s: ExplodeStepEntry, i: number): MenuItem[] => {
    const own: MenuItem[] = [
      { label: "Show this step", icon: Eye, onSelect: () => onShow(i + 1) },
      { label: "Edit", icon: Pencil, onSelect: () => setEditing(s.id), ...offWhen(editReason) },
      {
        label: "Use the selected parts", icon: Users, onSelect: () => onChange({ ...s, instances: selection }),
        ...offWhen(editReason ?? (selection.length ? null : "Select the parts this step moves first")),
      },
      { label: "Move up", icon: ArrowUp, shortcut: "Alt+ArrowUp", onSelect: () => onMove(s.id, -1), ...offWhen(editReason ?? (i === 0 ? "It is the first step" : null)) },
      { label: "Move down", icon: ArrowDown, shortcut: "Alt+ArrowDown", onSelect: () => onMove(s.id, 1), ...offWhen(editReason ?? (i === steps.length - 1 ? "It is the last step" : null)) },
    ];
    const generic: MenuItem[] = [{ label: "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: () => onDelete(s), ...offWhen(editReason) }];
    return sectionedMenu([], own, generic);
  };
  const onRowKey = (e: KeyboardEvent<HTMLButtonElement>, s: ExplodeStepEntry, i: number) => {
    if (isMenuKey(e)) {
      e.preventDefault();
      const p = menuPointFor(e.currentTarget);
      openContextMenuAt(p.x, p.y, menu(s, i));
    } else if (editReason) {
      return;
    } else if (e.key === "Enter" || e.key === "F2") {
      e.preventDefault();
      setEditing(s.id);
    } else if (e.key === "Delete" || e.key === "Backspace") {
      // The row's own Delete: the tab's Delete acts on the selected parts, not on the focused step.
      e.preventDefault();
      onDelete(s);
    } else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      e.preventDefault();
      onMove(s.id, e.key === "ArrowUp" ? -1 : 1);
    }
  };

  return (
    <Panel title={phrase("Explode steps")} count={steps.length} className="dt-explode-panel" collapsible persistId="assembly.explode">
      {steps.length ? (
        <ol className="list dt-list dt-explode-steps" aria-label={phrase("Explode steps")}>
          {steps.map((s, i) =>
            editing === s.id ? (
              <StepEditor key={s.id} index={i} step={s} units={units} onDone={(next) => { onChange(next); setEditing(null); }} onCancel={() => setEditing(null)} />
            ) : (
              <li key={s.id} className={`list-row dt-row dt-explode-step ${shown >= i + 1 && shown < i + 2 ? "is-selected" : ""}`} data-step={s.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openContextMenuAt(e.clientX, e.clientY, menu(s, i));
                }}>
                <button type="button" className="dt-row-main dt-mate-row" aria-current={shown >= i + 1 && shown < i + 2 ? "step" : undefined}
                  onClick={() => onShow(i + 1)} onDoubleClick={() => !editReason && setEditing(s.id)} onKeyDown={(e) => onRowKey(e, s, i)}
                  aria-keyshortcuts="Enter Delete Alt+ArrowUp Alt+ArrowDown">
                  <ExplodeStep size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                  <span className="dt-mate-text">
                    <span className="ui-truncate dt-mate-name">{`Step ${i + 1}`}</span>
                    <span className="ui-truncate dt-mate-parts">{stepSummary(s, nameOf, units)}</span>
                  </span>
                </button>
                {!editReason && (
                  <IconButton className="dt-row-action" size={24} icon={Pencil} label={`Edit step ${i + 1}`} description="Change its direction and distance" onClick={() => setEditing(s.id)} />
                )}
              </li>
            ),
          )}
        </ol>
      ) : (
        <p className="dt-panel-note">{phrase("Select parts, then Add explode step to move them apart in the exploded view.")}</p>
      )}
    </Panel>
  );
}

/** A step's direction, distance, optional XYZ vector and rotation, edited in its row. */
function StepEditor({ index, step, units, onDone, onCancel }: { index: number; step: ExplodeStepEntry; units: "mm" | "in"; onDone: (s: ExplodeStepEntry) => void; onCancel: () => void }) {
  const scale = units === "in" ? 1 / 25.4 : 1;
  const start = axisOf(step.translate);
  const nonZeroAxes = step.translate.filter((v) => Math.abs(v) > 1e-6).length;
  const [advanced, setAdvanced] = useState(nonZeroAxes > 1 || Math.abs(step.rotate_angle ?? 0) > 1e-6);
  const [axis, setAxis] = useState<Axis>(start.axis);
  const [distance, setDistance] = useState<number | null>(start.distance * scale);
  const [vec, setVec] = useState<[number | null, number | null, number | null]>([
    step.translate[0] * scale,
    step.translate[1] * scale,
    step.translate[2] * scale,
  ]);
  const [rotAxis, setRotAxis] = useState<Axis>(() => {
    const ra = step.rotate_axis;
    if (!ra) return "z";
    const m = Math.max(Math.abs(ra[0]), Math.abs(ra[1]), Math.abs(ra[2]));
    return m === Math.abs(ra[0]) ? "x" : m === Math.abs(ra[1]) ? "y" : "z";
  });
  const [rotAngle, setRotAngle] = useState<number | null>(step.rotate_angle ?? 0);
  const reason = advanced
    ? vec.some((v) => v == null || !Number.isFinite(v)) ? "Enter X, Y and Z values" : rotAngle == null || !Number.isFinite(rotAngle) ? "Enter a rotation angle" : null
    : distance == null || !Number.isFinite(distance) ? "Enter a distance" : null;
  const toggleAdvanced = (on: boolean) => {
    if (on) {
      const t = translateOf(axis, (distance ?? 0) / scale);
      setVec([t[0] * scale, t[1] * scale, t[2] * scale]);
    } else {
      const t: [number, number, number] = [(vec[0] ?? 0) / scale, (vec[1] ?? 0) / scale, (vec[2] ?? 0) / scale];
      const next = axisOf(t);
      setAxis(next.axis);
      setDistance(next.distance * scale);
    }
    setAdvanced(on);
  };
  const done = () => {
    if (reason) return;
    if (advanced) {
      const translate: [number, number, number] = [
        (vec[0] ?? 0) / scale,
        (vec[1] ?? 0) / scale,
        (vec[2] ?? 0) / scale,
      ];
      const ang = rotAngle ?? 0;
      if (Math.abs(ang) > 1e-6) {
        const ra: [number, number, number] = rotAxis === "x" ? [1, 0, 0] : rotAxis === "y" ? [0, 1, 0] : [0, 0, 1];
        onDone({ ...step, translate, rotate_axis: ra, rotate_angle: ang });
      } else {
        const { rotate_axis: _ra, rotate_angle: _rg, ...rest } = step;
        onDone({ ...rest, translate });
      }
      return;
    }
    const { rotate_axis: _ra, rotate_angle: _rg, ...rest } = step;
    onDone({ ...rest, translate: translateOf(axis, distance! / scale) });
  };
  return (
    <li className="list-row dt-row dt-explode-step is-editing" data-step={step.id}>
      <form className="dt-explode-edit" aria-label={`Edit step ${index + 1}`}
        onSubmit={(e) => { e.preventDefault(); done(); }}
        onKeyDown={(e) => {
          if (e.key !== "Escape") return;
          // Esc leaves the editor only; the tab's Esc (clear the selection) waits for the next press.
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }}>
        <span className="dt-mate-name">{`Step ${index + 1}`}</span>
        <Checkbox checked={advanced} onCheckedChange={toggleAdvanced} label="Vector & rotation" />
        {advanced ? (
          <div className="dt-explode-edit-fields">
            {(["X", "Y", "Z"] as const).map((label, k) => (
              <Field key={label} label={label}>
                <NumberInput size={24} aria-label={`${label} offset`} value={vec[k] ?? ""} unit={units} step={units === "in" ? 0.25 : 5}
                  onChange={(_t, v) => setVec((prev) => prev.map((x, i) => (i === k ? v : x)) as [number | null, number | null, number | null])} />
              </Field>
            ))}
            <Segmented aria-label={phrase("Rotation axis")} value={rotAxis} onValueChange={(v) => setRotAxis(v as Axis)} size={24} options={AXES} collapse="none" className="dt-explode-axis" />
            <NumberInput size={24} aria-label={phrase("Rotation angle")} value={rotAngle ?? ""} unit="°" step={15} onChange={(_t, v) => setRotAngle(v)} />
          </div>
        ) : (
          <div className="dt-explode-edit-fields">
            <Segmented aria-label={phrase("Direction")} value={axis} onValueChange={(v) => setAxis(v as Axis)} size={24} options={AXES} collapse="none" className="dt-explode-axis" />
            <NumberInput size={24} aria-label={phrase("Distance")} autoFocus value={distance ?? ""} unit={units} step={units === "in" ? 0.25 : 5} onChange={(_t, v) => setDistance(v)} />
          </div>
        )}
        <div className="dt-explode-edit-actions">
          <Button size="sm" variant="ghost" type="button" icon={X} onClick={onCancel}>{phrase("Cancel")}</Button>
          <Button size="sm" variant="primary" type="submit" icon={Check} {...offWhen(reason)}>{phrase("Done")}</Button>
        </div>
      </form>
    </li>
  );
}
