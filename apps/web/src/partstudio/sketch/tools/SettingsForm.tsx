/**
 * The Sketch settings panel's body (S3b): grid, snaps, automatic
 * constraints, display and precision. Changes apply at once; the panel's
 * Cancel puts back what was there when it opened.
 */
import { phrase } from "../../../i18n";
import { Button } from "../../../ui/components/Button";
import { Checkbox } from "../../../ui/components/Checkbox";
import { Field } from "../../../ui/components/Field";
import { Select } from "../../../ui/components/Select";
import { Toggle } from "../../../ui/components/Toggle";
import { formatLength } from "../../../ui/format";
import { setSketchPrefs, sketchUnits, useSketchPrefs, type BoolPrefKey, type SketchPrefs } from "./prefs";

/** Every switch, with the words the panel, the palette and agents use. */
export const BOOL_PREFS: { key: BoolPrefKey; label: string; description: string; section: Section }[] = [
  { key: "grid", label: "Show grid", description: "Draw the sketch plane's grid", section: "grid" },
  { key: "gridSnap", label: "Snap to grid", description: "Clicks that snap to nothing else land on the grid", section: "grid" },
  { key: "snapEnd", label: "Endpoints", description: "Snap to the ends of lines and arcs, and to points", section: "snaps" },
  { key: "snapMid", label: "Midpoints", description: "Snap to the middle of lines", section: "snaps" },
  { key: "snapCenter", label: "Centres", description: "Snap to the centres of circles and arcs", section: "snaps" },
  { key: "snapQuad", label: "Quadrants", description: "Snap to the four quadrant points of circles", section: "snaps" },
  { key: "snapIntersection", label: "Intersections", description: "Snap to where curves cross", section: "snaps" },
  { key: "snapOnCurve", label: "On curve", description: "A click on a curve puts the new point on it", section: "snaps" },
  { key: "snapOrigin", label: "Origin", description: "Snap to the sketch origin", section: "snaps" },
  { key: "snapAxes", label: "Axes", description: "Snap to the sketch's horizontal and vertical axes", section: "snaps" },
  { key: "snapGuides", label: "Alignment guides", description: "Line up with other points horizontally or vertically", section: "snaps" },
  { key: "autoHV", label: "Horizontal and vertical", description: "Lines drawn nearly level or upright are made so", section: "auto" },
  { key: "autoCoincident", label: "Coincident and on-curve", description: "A click on a point or curve joins it", section: "auto" },
  { key: "autoTangent", label: "Tangent", description: "Curves drawn on from a curve's end stay tangent to it", section: "auto" },
  { key: "autoConstrainOnFinish", label: "Auto-constrain on finish", description: "Finishing the sketch adds the coincident, level, upright and tangent constraints the drawing shows, each tried with the solver first", section: "auto" },
  { key: "autoProject", label: "Project the face's edges", description: "A new sketch on a face starts with that face's edges projected as construction, to snap and dimension to", section: "auto" },
  { key: "autoParallel", label: "Parallel and perpendicular", description: "A line drawn along another line, or square to it, stays so", section: "auto" },
  { key: "autoEqual", label: "Equal", description: "A line as long as another, or a circle the size of another, stays equal to it", section: "auto" },
  { key: "trimToBlend", label: "Trim to blend", description: "A fillet or tangent line trims each circle back to its blends once the outline through it closes; the fillet box can switch it for one fillet", section: "auto" },
  { key: "showGlyphs", label: "Constraint symbols", description: "Show the symbols of geometric constraints", section: "display" },
  { key: "showDims", label: "Dimensions", description: "Show dimension values and their lines", section: "display" },
  { key: "showCoordDims", label: "Typed point positions", description: "Always show the X and Y dimensions that hold typed points; off, they show when the point or its curve is under the pointer or selected", section: "display" },
  { key: "showConstruction", label: "Construction geometry", description: "Show the dashed construction lines and circles", section: "display" },
  { key: "dofColours", label: "Colour by definition", description: "Colour curves by how fully defined they are", section: "display" },
];

type Section = "grid" | "snaps" | "auto" | "display";

const STEPS = [0, 0.1, 0.5, 1, 2, 5, 10, 25];
const RADII = [4, 6, 8, 10, 12, 16, 20, 24];
const WEIGHTS: { value: number; label: string }[] = [
  { value: 0.75, label: "Thin" },
  { value: 1, label: "Normal (default)" },
  { value: 1.5, label: "Medium" },
  { value: 2, label: "Thick" },
  { value: 3, label: "Heavy" },
];

export function SettingsForm({ drawnGrid, onReset }: { drawnGrid: number | null; onReset: () => void }) {
  const p = useSketchPrefs();
  const set = (patch: Partial<SketchPrefs>) => setSketchPrefs(patch);
  const of = (s: Section) => BOOL_PREFS.filter((b) => b.section === s);
  const auto = drawnGrid ? `Auto (${formatLength(drawnGrid, "mm", Number.isInteger(drawnGrid) ? 0 : undefined)} now)` : "Auto";
  return (
    <div className="sk-settings-form">
      <section aria-labelledby="sk-set-grid">
        <h3 id="sk-set-grid">{phrase("Grid")}</h3>
        {of("grid").map((b) => (
          <Toggle key={b.key} label={b.label} description={b.description} checked={p[b.key]} onCheckedChange={(v) => set({ [b.key]: v })} size="sm" />
        ))}
        <Field label="Spacing" hint={p.grid || p.gridSnap ? "A fixed spacing is drawn and snapped to; Auto follows the zoom" : "Turn on the grid or grid snap to set its spacing"} disabled={!p.grid && !p.gridSnap}>
          <Select
            value={String(p.gridStep)}
            onValueChange={(v) => set({ gridStep: Number(v) })}
            options={STEPS.map((s) => ({ value: String(s), label: s === 0 ? auto : formatLength(s, "mm", s < 1 ? 1 : 0) }))}
            disabled={!p.grid && !p.gridSnap}
            size={28}
          />
        </Field>
      </section>
      <section aria-labelledby="sk-set-snaps">
        <h3 id="sk-set-snaps">{phrase("Snap to")}</h3>
        <div className="sk-settings-grid">
          {of("snaps").map((b) => (
            <Checkbox key={b.key} label={b.label} description={undefined} title={b.description} checked={p[b.key]} onCheckedChange={(v) => set({ [b.key]: v })} />
          ))}
        </div>
        <Field label="Snap radius" hint="How close the pointer must come. Hold Shift to snap to nothing.">
          <Select value={String(p.snapRadius)} onValueChange={(v) => set({ snapRadius: Number(v) })} options={RADII.map((r) => ({ value: String(r), label: `${r} px${r === 8 ? " (default)" : ""}` }))} size={28} />
        </Field>
      </section>
      <section aria-labelledby="sk-set-auto">
        <h3 id="sk-set-auto">{phrase("Automatic constraints")}</h3>
        {of("auto").map((b) => (
          <Toggle key={b.key} label={b.label} description={b.description} checked={p[b.key]} onCheckedChange={(v) => set({ [b.key]: v })} size="sm" />
        ))}
      </section>
      <section aria-labelledby="sk-set-display">
        <h3 id="sk-set-display">{phrase("Display")}</h3>
        {of("display").map((b) => (
          <Toggle key={b.key} label={b.label} description={b.description} checked={p[b.key]} onCheckedChange={(v) => set({ [b.key]: v })} size="sm" />
        ))}
        <Field label="Line weight" hint="How thick sketch curves are drawn">
          <Select value={String(p.lineWeight)} onValueChange={(v) => set({ lineWeight: Number(v) })} options={WEIGHTS.map((w) => ({ value: String(w.value), label: w.label }))} size={28} />
        </Field>
      </section>
      <section aria-labelledby="sk-set-precision">
        <h3 id="sk-set-precision">{phrase("Precision")}</h3>
        <div className="sk-settings-row">
          <Field label="Lengths">
            <Select value={String(p.lengthDigits)} onValueChange={(v) => set({ lengthDigits: Number(v) })} options={[0, 1, 2, 3, 4].map((d) => ({ value: String(d), label: formatLength(12.3456, "mm", d) }))} size={28} />
          </Field>
          <Field label="Angles">
            <Select value={String(p.angleDigits)} onValueChange={(v) => set({ angleDigits: Number(v) })} options={[0, 1, 2, 3].map((d) => ({ value: String(d), label: `${(45.1234).toFixed(d)}°` }))} size={28} />
          </Field>
        </div>
        <p className="sk-settings-note">Lengths read in the document's unit ({sketchUnits() === "in" ? "inches" : "millimetres"}); a number typed without a unit is in it too. Typed values may use any unit (2 in, 5 cm) or a variable.</p>
      </section>
      <div className="sk-settings-actions">
        <Button size="sm" variant="ghost" onClick={onReset}>
          {phrase("Restore defaults")}
        </Button>
      </div>
    </div>
  );
}
