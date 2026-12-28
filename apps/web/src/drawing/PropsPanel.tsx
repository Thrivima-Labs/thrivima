/**
 * The Drawing tab's properties panel: the selected view, the selected
 * annotation, or the sheet and its title block when nothing is selected.
 * Keeps the e2e classes `.props-panel` and its `h3` title.
 */
import { phrase } from "../i18n";
import { Crop, Crosshair, ListOrdered, Plus, Scissors, Trash2, TriangleAlert, WandSparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button, Checkbox, Field, IconButton, Input, NumberInput, Popover, Segmented, Select, Textarea, type SelectOption } from "../ui";
import {
  annotationName, ORIENTATIONS, SCALES, scaleText, SIZES, sizeLabel, sizeMm, TITLE_FIELDS, viewScale, viewTitle,
  type Annotation, type BrokenOut, type Settings, type Sheet, type SourceRef, type View, type ViewBreak, type ViewHatch,
} from "./model";

/** What the properties offer for a view of an Assembly tab: its explode steps and display states. */
export interface AssemblyInfo {
  steps: { id: string; label: string }[];
  states: { id: string; name: string }[];
}

const READ_ONLY = "You can view this drawing but not change it.";
const options = (list: [string, string][]): SelectOption[] => list.map(([value, label]) => ({ value, label }));
// Radix Select items cannot have an empty value; "none" stands for an unset field.
const NONE = "none";

export function ViewProps({ view, sheet, readOnly, problem, extent, onChange, onDelete, onAutoDim, onBendTable, assembly, onDepthPick, depthPicking }: {
  view: View; sheet: Sheet; readOnly: boolean; onChange: (v: View) => void; onDelete: () => void; onAutoDim: () => void;
  /** The base view shows an Assembly tab: its explode steps and display states. */
  assembly?: AssemblyInfo | null;
  /** Takes broken-out `index`'s depth from the next point clicked on another view. */
  onDepthPick?: (index: number) => void;
  /** The broken-out whose depth point is being picked. */
  depthPicking?: number | null;
  /** The view's extent in view-local model mm, for placing a new break; null while it is being drawn. */
  extent?: [[number, number], [number, number]] | null;
  /** R7-B: adds the flat-pattern view's bend table; null when the view has no bends to list (and why). */
  onBendTable?: { run: () => void; reason: string | null };
  /** "Front view leaves the frame": shown as a warning above the fields. */
  problem?: string;
}) {
  const scale = viewScale(view);
  const scales = [...new Set([...SCALES, scale])].sort((a, b) => b - a);
  return (
    <div className="props-panel dt-props-body">
      <h3>{viewTitle(view, sheet)}</h3>
      {problem && (
        <p className="dt-props-warning" role="status">
          <TriangleAlert size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          <span>{problem}. Move it, or choose a smaller scale.</span>
        </p>
      )}
      <Field label="Scale">
        <Select size={28} disabled={readOnly} value={String(scale)} options={scales.map((s) => ({ value: String(s), label: scaleText(s) }))}
          onValueChange={(v) => {
            const s = Number(v);
            onChange(view.kind.type === "detail" ? { ...view, scale: s, kind: { ...view.kind, scale: s } } : { ...view, scale: s });
          }} />
      </Field>
      {view.kind.type === "base" && (
        <Field label="Orientation">
          <Select size={28} disabled={readOnly} value={typeof view.kind.orientation === "string" ? view.kind.orientation : "custom"}
            options={[...ORIENTATIONS.map((o) => ({ value: o, label: o[0].toUpperCase() + o.slice(1) })), ...(typeof view.kind.orientation === "string" ? [] : [{ value: "custom", label: "Custom", disabled: true }])]}
            onValueChange={(o) => view.kind.type === "base" && onChange({ ...view, kind: { ...view.kind, orientation: o } })} />
        </Field>
      )}
      {view.kind.type === "base" && assembly && <AssemblyView view={view} info={assembly} readOnly={readOnly} onChange={onChange} />}
      {view.kind.type === "detail" && <DetailShape view={view} readOnly={readOnly} onChange={onChange} />}
      {(view.kind.type === "section" || view.kind.type === "detail") && (
        <Field label="Label">
          <Input size={28} value={view.kind.label} disabled={readOnly} maxLength={2}
            onChange={(e) => (view.kind.type === "section" || view.kind.type === "detail") && onChange({ ...view, kind: { ...view.kind, label: e.target.value.toUpperCase() } })} />
        </Field>
      )}
      {view.kind.type === "section" && (view.kind.path?.length ?? 0) > 2 && (
        <p className="dt-note">
          {view.kind.aligned
            ? "Aligned: the second arm is revolved about the centre into the plane of the first."
            : `Stepped: ${(view.kind.path?.length ?? 1) - 1} segments, cut along the first and jogged across it. Jogs draw no line in the view.`}
        </p>
      )}
      <Field label="View label">
        <Input
          size={28}
          value={view.label ?? ""}
          maxLength={80}
          disabled={readOnly}
          placeholder={view.kind.type === "section" || view.kind.type === "detail" ? "Default" : "None"}
          onChange={(e) => onChange({ ...view, label: e.target.value || undefined })}
        />
      </Field>
      <div className="dt-checks">
        <Checkbox label="Hidden lines" checked={!!view.show_hidden} disabled={readOnly} onCheckedChange={(c) => onChange({ ...view, show_hidden: c })} />
        <Checkbox label="Tangent edges" checked={!!view.show_tangent} disabled={readOnly} onCheckedChange={(c) => onChange({ ...view, show_tangent: c })} />
        <Checkbox label="Cosmetic threads" checked={!!view.show_threads} disabled={readOnly} onCheckedChange={(c) => onChange({ ...view, show_threads: c || undefined })} />
        <Checkbox
          label="Shaded in colour"
          checked={!!view.shaded}
          disabled={readOnly || (view.kind.type === "base" && !!view.kind.source.flat)}
          onCheckedChange={(c) => onChange({ ...view, shaded: c || undefined, ...(c ? { show_hidden: false } : {}) })}
        />
        {view.kind.type === "base" && (
          <Checkbox label="Flat pattern (sheet metal)" checked={!!view.kind.source.flat} disabled={readOnly}
            onCheckedChange={(c) => view.kind.type === "base" && onChange({ ...view, show_hidden: c ? false : view.show_hidden, kind: { ...view.kind, source: { ...view.kind.source, flat: c || undefined }, orientation: c ? "top" : view.kind.orientation } })} />
        )}
      </div>
      {view.kind.type === "section" && <SectionOptions view={view} readOnly={readOnly} onChange={onChange} />}
      {(view.kind.type === "base" || view.kind.type === "projected" || view.kind.type === "section") && (
        <Breaks view={view} extent={extent ?? null} readOnly={readOnly} onChange={onChange} />
      )}
      {(view.crop?.length ?? 0) > 0 && (
        <>
          <h4>{phrase("Crop")}</h4>
          <p className="dt-note">{view.crop!.length === 4 ? "Cropped to a rectangle" : `Cropped to a ${view.crop!.length}-corner outline`}: lines and annotations outside it are left off.</p>
          <Button size="sm" variant="ghost" icon={Crop} disabled={readOnly} disabledReason={READ_ONLY} onClick={() => onChange({ ...view, crop: undefined })}>{phrase("Remove the crop")}</Button>
        </>
      )}
      {(view.broken_out?.length ?? 0) > 0 && <BrokenOuts view={view} readOnly={readOnly} onChange={onChange} onDepthPick={onDepthPick} picking={depthPicking ?? null} />}
      <div className="row-buttons dt-actions">
        <Button size="md" icon={WandSparkles} disabled={readOnly} disabledReason={READ_ONLY} onClick={onAutoDim}>{phrase("Auto-dimension")}</Button>
        {view.kind.type === "base" && view.kind.source.flat && onBendTable && (
          <Button size="md" icon={ListOrdered} disabled={readOnly || !!onBendTable.reason} disabledReason={readOnly ? READ_ONLY : (onBendTable.reason ?? READ_ONLY)} onClick={onBendTable.run}>{phrase("Bend table")}</Button>
        )}
        <Button size="md" variant="danger" icon={Trash2} disabled={readOnly} disabledReason={READ_ONLY} onClick={onDelete}>{phrase("Delete view")}</Button>
      </div>
    </div>
  );
}

const ASSEMBLED = "__assembled";
const ALL_STEPS = "all";

/** An assembly view: how far exploded, and which display state hides parts. */
function AssemblyView({ view, info, readOnly, onChange }: { view: View; info: AssemblyInfo; readOnly: boolean; onChange: (v: View) => void }) {
  if (view.kind.type !== "base") return null;
  const k = view.kind;
  const exploded = view.exploded ?? ASSEMBLED;
  return (
    <>
      <Field label="Exploded" hint={info.steps.length ? undefined : "Add explode steps in the Assembly to explode its views"}>
        <Select size={28} disabled={readOnly || !info.steps.length} value={exploded}
          options={[
            { value: ASSEMBLED, label: "Assembled" },
            { value: ALL_STEPS, label: "Exploded (every step)" },
            ...info.steps.slice(0, -1).map((st, i) => ({ value: st.id, label: `After step ${i + 1}: ${st.label}` })),
            ...(exploded !== ASSEMBLED && exploded !== ALL_STEPS && !info.steps.some((st) => st.id === exploded) ? [{ value: exploded, label: `Exploded to ${exploded}`, disabled: true }] : []),
          ]}
          onValueChange={(v) => onChange({ ...view, exploded: v === ASSEMBLED ? null : v })} />
      </Field>
      {info.states.length > 0 && (
        <Field label="Display state">
          <Select size={28} disabled={readOnly} value={k.source.display_state ?? NONE}
            options={[{ value: NONE, label: "Every part" }, ...info.states.map((st) => ({ value: st.id, label: st.name || st.id }))]}
            onValueChange={(v) => onChange({ ...view, kind: { ...k, source: { ...k.source, display_state: v === NONE ? null : v } } })} />
        </Field>
      )}
    </>
  );
}

/** A detail's region: the classic circle, or a rectangle (both in the parent's model mm). */
function DetailShape({ view, readOnly, onChange }: { view: View; readOnly: boolean; onChange: (v: View) => void }) {
  if (view.kind.type !== "detail") return null;
  const k = view.kind;
  const rect = k.rect ?? null;
  const set = (patch: Partial<typeof k>) => onChange({ ...view, kind: { ...k, ...patch } });
  return (
    <>
      <Field label="Region">
        <Select size={28} disabled={readOnly} value={rect ? "rectangle" : "circle"} options={options([["circle", "Circle"], ["rectangle", "Rectangle"]])}
          onValueChange={(v) => set(v === "rectangle" ? { rect: [r3(2 * k.radius), r3(2 * k.radius)] } : { rect: null, radius: rect ? r3(Math.max(rect[0], rect[1]) / 2) : k.radius })} />
      </Field>
      {rect ? (
        <div className="dt-break-range">
          <Field label="Width (mm)"><NumberInput size={28} disabled={readOnly} value={rect[0]} min={0.1} onChange={(_, v) => v != null && v > 0 && set({ rect: [v, rect[1]] })} aria-label={phrase("Detail width")} /></Field>
          <Field label="Height (mm)"><NumberInput size={28} disabled={readOnly} value={rect[1]} min={0.1} onChange={(_, v) => v != null && v > 0 && set({ rect: [rect[0], v] })} aria-label={phrase("Detail height")} /></Field>
        </div>
      ) : (
        <Field label="Radius (mm)"><NumberInput size={28} disabled={readOnly} value={r3(k.radius)} min={0.1} onChange={(_, v) => v != null && v > 0 && set({ radius: v })} aria-label={phrase("Detail radius")} /></Field>
      )}
      <Checkbox label="Outline in the detail" checked={!!view.boundary} disabled={readOnly} onCheckedChange={(c) => onChange({ ...view, boundary: c || undefined })} />
    </>
  );
}

/** Broken-out sections: each cut half way through, to a depth, or as deep as a point on another view. */
function BrokenOuts({ view, readOnly, onChange, onDepthPick, picking }: { view: View; readOnly: boolean; onChange: (v: View) => void; onDepthPick?: (i: number) => void; picking: number | null }) {
  const list = view.broken_out ?? [];
  const put = (next: BrokenOut[]) => onChange({ ...view, broken_out: next.length ? next : undefined });
  const set = (i: number, b: Partial<BrokenOut>) => put(list.map((x, k) => (k === i ? { ...x, ...b } : x)));
  return (
    <>
      <h4>{phrase("Broken-out sections")}</h4>
      {list.map((b, i) => (
        <div key={i} className="dt-break">
          {b.to ? (
            <p className="dt-note">{phrase("As deep as a point on")} {b.to.view}: the cut follows it when the model changes.</p>
          ) : (
            <Field label="Depth (mm)" hint={b.depth ? "Behind the part's nearest face" : "0: half way through the part"}>
              <NumberInput size={28} disabled={readOnly} value={b.depth ?? 0} min={0} unit="mm" onChange={(_, v) => v != null && v >= 0 && set(i, { depth: v })} aria-label={phrase("Broken-out depth")} />
            </Field>
          )}
          <div className="row-buttons">
            {b.to ? (
              <Button size="sm" variant="ghost" disabled={readOnly} disabledReason={READ_ONLY} onClick={() => set(i, { to: null })}>{phrase("Use a depth")}</Button>
            ) : (
              <Button size="sm" variant="secondary" icon={Crosshair} aria-pressed={picking === i} disabled={readOnly || !onDepthPick} disabledReason={READ_ONLY} onClick={() => onDepthPick?.(i)}>
                {picking === i ? "Click a point…" : "Depth from a point"}
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={Trash2} disabled={readOnly} disabledReason={READ_ONLY} onClick={() => put(list.filter((_, k) => k !== i))}>{phrase("Remove")}</Button>
          </div>
        </div>
      ))}
      <p className="dt-note"><Scissors size={12} aria-hidden="true" /> {phrase("Draw another with the Broken-out tool.")}</p>
    </>
  );
}

const HATCHES: [NonNullable<ViewHatch["pattern"]>, string][] = [["general", "General (ANSI31)"], ["steel", "Steel (ANSI32)"], ["bronze", "Bronze (ANSI33)"], ["cross", "Plastic, rubber (ANSI37)"]];
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Section view options: half-section, depth, optional model cutting plane, and default hatch. */
function SectionOptions({ view, readOnly, onChange }: { view: View; readOnly: boolean; onChange: (v: View) => void }) {
  if (view.kind.type !== "section") return null;
  const k = view.kind;
  const plane = k.plane;
  const where = plane
    ? plane.datum
      ? `Plane ${plane.datum}`
      : `Through (${(plane.point ?? []).map(r3).join(", ")}), normal (${(plane.normal ?? []).map(r3).join(", ")})`
    : "";
  const hatch = k.hatches?.["*"] ?? {};
  const setHatch = (h: ViewHatch) => onChange({ ...view, kind: { ...k, hatches: { ...(k.hatches ?? {}), "*": { ...hatch, ...h } } } });
  return (
    <>
      <h4>{plane ? phrase("Cutting plane") : phrase("Section")}</h4>
      {plane && (
        <>
          <p className="dt-note">{phrase("Cut on the model, so it follows the part when it changes.")} {where}.</p>
          <Checkbox label="Look the other way" checked={!!plane.flip} disabled={readOnly} onCheckedChange={(c) => onChange({ ...view, kind: { ...k, plane: { ...plane, flip: c || undefined } } })} />
        </>
      )}
      <Checkbox label="Half section" checked={!!k.half} disabled={readOnly} onCheckedChange={(c) => onChange({ ...view, kind: { ...k, half: c || undefined } })} />
      <Field label="Section depth (mm)" hint="Empty cuts all the way through">
        <NumberInput size={28} disabled={readOnly} value={k.depth ?? ""} min={0} unit="mm" placeholder={phrase("Full")}
          onChange={(_, v) => onChange({ ...view, kind: { ...k, depth: v != null && v > 0 ? v : null } })} aria-label={phrase("Section depth")} />
      </Field>
      <Field label="Hatch">
        <Select size={28} disabled={readOnly} value={hatch.pattern ?? "general"} options={options(HATCHES)} onValueChange={(v) => setHatch({ pattern: v as ViewHatch["pattern"] })} />
      </Field>
      <Field label="Hatch angle (°)">
        <NumberInput size={28} disabled={readOnly} value={hatch.angle ?? 45} min={-180} max={180} onChange={(_, v) => v != null && setHatch({ angle: v })} aria-label={phrase("Hatch angle")} />
      </Field>
      <Field label="Hatch spacing (mm)">
        <NumberInput size={28} disabled={readOnly} value={hatch.spacing ?? 2.5} min={0.5} max={20} unit="mm" onChange={(_, v) => v != null && setHatch({ spacing: v })} aria-label={phrase("Hatch spacing")} />
      </Field>
    </>
  );
}

/**
 * Break lines: a band of a long view cut out so it fits the sheet, dimensions
 * across it still reading the true length. A new break takes the middle third
 * of the view along its longer side.
 */
function Breaks({ view, extent, readOnly, onChange }: { view: View; extent: [[number, number], [number, number]] | null; readOnly: boolean; onChange: (v: View) => void }) {
  const breaks = view.breaks ?? [];
  const put = (list: ViewBreak[]) => onChange({ ...view, breaks: list.length ? list : undefined });
  const add = () => {
    if (!extent) return;
    const w = extent[1][0] - extent[0][0], h = extent[1][1] - extent[0][1];
    const axis: ViewBreak["axis"] = w >= h ? "horizontal" : "vertical";
    const [lo, hi] = axis === "horizontal" ? [extent[0][0], extent[1][0]] : [extent[0][1], extent[1][1]];
    const third = (hi - lo) / 3;
    put([...breaks, { axis, from: r3(lo + third), to: r3(hi - third), gap: 6, style: "zigzag" }]);
  };
  const set = (i: number, b: Partial<ViewBreak>) => put(breaks.map((x, k) => (k === i ? { ...x, ...b } : x)));
  return (
    <>
      <h4>{phrase("Breaks")}</h4>
      {breaks.map((b, i) => (
        <div key={i} className="dt-break">
          <Field label="Cut out along">
            <Select size={28} disabled={readOnly} value={b.axis} options={options([["horizontal", "Horizontal (x)"], ["vertical", "Vertical (y)"]])} onValueChange={(v) => set(i, { axis: v as ViewBreak["axis"] })} />
          </Field>
          <div className="dt-break-range">
            <Field label="From (mm)"><NumberInput size={28} disabled={readOnly} value={b.from} onChange={(_, v) => v != null && set(i, { from: v })} aria-label={phrase("Break from")} /></Field>
            <Field label="To (mm)"><NumberInput size={28} disabled={readOnly} value={b.to} onChange={(_, v) => v != null && set(i, { to: v })} aria-label={phrase("Break to")} /></Field>
          </div>
          <Field label="Break lines">
            <Select size={28} disabled={readOnly} value={b.style ?? "zigzag"} options={options([["zigzag", "Zigzag"], ["straight", "Straight"], ["curve", "Curve (round bar)"]])} onValueChange={(v) => set(i, { style: v as ViewBreak["style"] })} />
          </Field>
          <Button size="sm" variant="ghost" icon={Trash2} disabled={readOnly} disabledReason={READ_ONLY} onClick={() => put(breaks.filter((_, k) => k !== i))}>{phrase("Remove break")}</Button>
        </div>
      ))}
      <Button size="sm" variant="secondary" icon={Plus} disabled={readOnly || !extent} disabledReason={readOnly ? READ_ONLY : "Waiting for the view to be drawn"} onClick={add}>{phrase("Add break")}</Button>
    </>
  );
}

const SURFACE_RA = [0.1, 0.2, 0.4, 0.8, 1.6, 3.2, 6.3, 12.5, 25];
const LAYS: [string, string][] = [[NONE, "None"], ["=", "= Parallel"], ["⊥", "⊥ Perpendicular"], ["X", "X Crossed"], ["M", "M Multidirectional"], ["C", "C Circular"], ["R", "R Radial"], ["P", "P Particulate"]];
const TOLERANCES = ["none", "symmetric", "deviation", "limits", "fit", "basic", "reference"];

/** What the properties say about a balloon's number: its part and the item the BOM gives it. */
export interface BalloonInfo {
  part: string | null;
  /** The BOM's item number for the part; null when the BOM does not list it (or there is none). */
  bomItem: string | null;
  onRenumber: () => void;
}

export function AnnotationProps({ ann, readOnly, balloon, onChange, onDelete }: {
  ann: Annotation; readOnly: boolean; balloon?: BalloonInfo; onChange: (a: Annotation) => void; onDelete: () => void;
}) {
  const tol = (ann.tolerance ?? { type: "none" }) as { type: string; value?: number; upper?: number; lower?: number; fit?: string };
  return (
    <div className="props-panel dt-props-body">
      <h3>{annotationName(ann)}</h3>
      {ann.type === "note" && (
        <Field label="Text" hint="{{material}}, {{part_number}} and other part properties are filled in.">
          <DraftTextarea value={String(ann.text ?? "")} disabled={readOnly} onCommit={(text) => onChange({ ...ann, text })} />
        </Field>
      )}
      {ann.type === "gdt" && <GdtProps ann={ann} readOnly={readOnly} onChange={onChange} />}
      {ann.type === "bolt_circle" && (
        <p className="dt-note">
          {`${Array.isArray(ann.holes) ? ann.holes.length : 0} holes on one pitch circle: its chain line and a radial centre line through each hole. Auto-dimension adds it with the pitch diameter and the angles.`}
        </p>
      )}
      {ann.type === "datum" && (
        <Field label="Letter">
          <Input size={28} value={String(ann.letter ?? "")} maxLength={2} disabled={readOnly} onChange={(e) => onChange({ ...ann, letter: e.target.value.toUpperCase() })} />
        </Field>
      )}
      {ann.type === "surface_finish" && (
        <>
          <Field label="Ra (µm)">
            <Select size={28} disabled={readOnly} value={ann.ra == null || ann.ra === "" ? NONE : String(ann.ra)}
              options={[{ value: NONE, label: "Not specified" }, ...SURFACE_RA.map((r) => ({ value: String(r), label: String(r) }))]}
              onValueChange={(v) => onChange({ ...ann, ra: v === NONE ? null : Number(v) })} />
          </Field>
          <Field label="Material removal">
            <Select size={28} disabled={readOnly} value={String(ann.process ?? "required")}
              options={options([["optional", "Any process"], ["required", "Required (machined)"], ["prohibited", "Prohibited"]])}
              onValueChange={(v) => onChange({ ...ann, process: v })} />
          </Field>
          <Field label="Lay">
            <Select size={28} disabled={readOnly} value={ann.lay ? String(ann.lay) : NONE} options={options(LAYS)}
              onValueChange={(v) => onChange({ ...ann, lay: v === NONE ? "" : v })} />
          </Field>
        </>
      )}
      {ann.type === "balloon" && (
        <>
          <Field label="Item" hint={balloonHint(balloon, String(ann.item ?? ""))}>
            <Input size={28} value={String(ann.item ?? "")} disabled={readOnly} onChange={(e) => onChange({ ...ann, item: e.target.value })} />
          </Field>
          {balloon?.bomItem != null && balloon.bomItem !== String(ann.item ?? "") && (
            <Button size="md" icon={ListOrdered} disabled={readOnly} disabledReason={READ_ONLY} onClick={balloon.onRenumber}>
              Use the BOM's number ({balloon.bomItem})
            </Button>
          )}
        </>
      )}
      {ann.type === "dimension" && (() => {
        const dimKind = (ann.kind as { type?: string } | undefined);
        const dimType = dimKind?.type;
        return (
        <>
          {(dimType === "diameter" || dimType === "radius") && (
            <Field label="Display">
              <Segmented size={28} aria-label={phrase("Dimension display")} value={dimType} disabled={readOnly}
                options={[{ value: "diameter", label: "Diameter (⌀)" }, { value: "radius", label: "Radius (R)" }]}
                onValueChange={(v) => onChange({ ...ann, kind: { ...(dimKind ?? {}), type: v } })} />
            </Field>
          )}
          <Field label="Text" hint="<> stands for the measured value.">
            <Input size={28} value={String(ann.override_text ?? "")} placeholder="<>" disabled={readOnly} onChange={(e) => onChange({ ...ann, override_text: e.target.value || undefined })} />
          </Field>
          <Field label="Tolerance">
            <Select size={28} disabled={readOnly} value={tol.type} options={TOLERANCES.map((t) => ({ value: t, label: t[0].toUpperCase() + t.slice(1) }))}
              onValueChange={(t) => {
                const next = t === "symmetric" ? { type: t, value: 0.1 } : t === "deviation" || t === "limits" ? { type: t, upper: 0.1, lower: -0.1 } : t === "fit" ? { type: t, fit: "H7" } : { type: t };
                onChange({ ...ann, tolerance: next });
              }} />
          </Field>
          {tol.type === "symmetric" && (
            <Field label="±">
              <NumberInput size={28} value={tol.value ?? 0} step={0.01} unit="mm" disabled={readOnly} onChange={() => {}} onCommit={(_t, v) => v != null && onChange({ ...ann, tolerance: { ...tol, value: v } })} />
            </Field>
          )}
          {(tol.type === "deviation" || tol.type === "limits") && (
            <>
              <Field label="Upper">
                <NumberInput size={28} value={tol.upper ?? 0} step={0.01} unit="mm" disabled={readOnly} onChange={() => {}} onCommit={(_t, v) => v != null && onChange({ ...ann, tolerance: { ...tol, upper: v } })} />
              </Field>
              <Field label="Lower">
                <NumberInput size={28} value={tol.lower ?? 0} step={0.01} unit="mm" disabled={readOnly} onChange={() => {}} onCommit={(_t, v) => v != null && onChange({ ...ann, tolerance: { ...tol, lower: v } })} />
              </Field>
            </>
          )}
          {tol.type === "fit" && (
            <Field label="Fit">
              <Input size={28} value={tol.fit ?? ""} disabled={readOnly} onChange={(e) => onChange({ ...ann, tolerance: { ...tol, fit: e.target.value } })} />
            </Field>
          )}
          <Field label="Decimals" hint="Empty uses the sheet's setting.">
            <NumberInput size={28} integer min={0} max={6} value={ann.precision == null ? "" : Number(ann.precision)} placeholder={phrase("Default")} disabled={readOnly}
              onChange={() => {}} onCommit={(_t, v) => onChange({ ...ann, precision: v })} />
          </Field>
        </>
        );
      })()}
      <div className="row-buttons dt-actions">
        <Button size="md" variant="danger" icon={Trash2} disabled={readOnly} disabledReason={READ_ONLY} onClick={onDelete}>{phrase("Delete")}</Button>
      </div>
    </div>
  );
}

function balloonHint(b: BalloonInfo | undefined, item: string): string {
  const part = b?.part ?? "this part";
  if (!b) return "The item number in the bill of materials.";
  if (b.bomItem == null) return `The BOM does not list ${part}; balloons on it share this number.`;
  return b.bomItem === item ? `${part[0].toUpperCase()}${part.slice(1)} is item ${b.bomItem} in the BOM.` : `The BOM numbers ${part} ${b.bomItem}.`;
}

/**
 * A textarea that commits once, on blur or when it goes away, so typing a
 * note is one step in the history rather than one per key. Esc reverts.
 */
function DraftTextarea({ value, disabled, onCommit }: { value: string; disabled?: boolean; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const latest = useRef({ draft, value, onCommit });
  latest.current = { draft, value, onCommit };
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  // Selecting something else unmounts the field before it blurs.
  useEffect(() => () => {
    const l = latest.current;
    if (editing.current && l.draft !== l.value) l.onCommit(l.draft);
  }, []);
  return (
    <Textarea
      ref={ref}
      rows={4}
      value={draft}
      disabled={disabled}
      onFocus={() => (editing.current = true)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        editing.current = false;
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && draft !== value) {
          e.stopPropagation();
          setDraft(value);
        }
      }}
    />
  );
}

const GDT_SYMBOLS: [string, string][] = [
  ["straightness", "⏤ Straightness"], ["flatness", "⏥ Flatness"], ["circularity", "○ Circularity"], ["cylindricity", "⌭ Cylindricity"],
  ["profile_line", "⌒ Profile of a line"], ["profile_surface", "⌓ Profile of a surface"], ["angularity", "∠ Angularity"],
  ["perpendicularity", "⊥ Perpendicularity"], ["parallelism", "∥ Parallelism"], ["position", "⌖ Position"], ["concentricity", "◎ Concentricity"],
  ["symmetry", "⌯ Symmetry"], ["circular_runout", "↗ Circular runout"], ["total_runout", "⌰ Total runout"],
];
// Form tolerances never reference datums (ISO 1101 / ASME Y14.5).
const FORM = new Set(["straightness", "flatness", "circularity", "cylindricity"]);

export interface DatumRefValue { letter: string; modifier?: string }
interface Frame { symbol: string; diameter_zone?: boolean; tolerance: number; material_modifier?: string; modifiers?: string[]; datums?: DatumRefValue[] }

/** Formats a GD&T frame's datum list for the Datums input ("A B(M) C"). */
export function formatDatums(datums: readonly DatumRefValue[] | undefined): string {
  return (datums ?? []).map((d) => d.letter + (d.modifier === "mmc" ? "(M)" : d.modifier === "lmc" ? "(L)" : "")).join(" ");
}

/** Parses up to three space/comma/pipe-separated datum references ("A B(M) C"). */
export function parseDatums(text: string): DatumRefValue[] {
  return text
    .toUpperCase()
    .split(/[\s,|]+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((t) => ({
      letter: t.replace(/\(.*\)/, ""),
      modifier: t.includes("(M)") ? "mmc" : t.includes("(L)") ? "lmc" : "none",
    }))
    .filter((d) => d.letter.length > 0);
}

/**
 * Buffered Datums input: preserves spaces while typing multi-datum strings
 * ("A B C"), resyncs when the annotation/frame changes, and commits on blur,
 * Enter, or unmount. Esc reverts to the saved value.
 */
function DatumInput({
  identity,
  datums,
  disabled,
  onCommit,
}: {
  identity: string;
  datums: readonly DatumRefValue[] | undefined;
  disabled: boolean;
  onCommit: (next: DatumRefValue[]) => void;
}) {
  const formatted = formatDatums(datums);
  const [draft, setDraft] = useState(formatted);
  const editing = useRef(false);
  const prevIdentity = useRef(identity);
  const latest = useRef({ draft, formatted, onCommit });
  latest.current = { draft, formatted, onCommit };

  useEffect(() => {
    if (prevIdentity.current !== identity) {
      prevIdentity.current = identity;
      editing.current = false;
      setDraft(formatted);
    } else if (!editing.current) {
      setDraft(formatted);
    }
  }, [identity, formatted]);

  useEffect(() => () => {
    if (!editing.current) return;
    const l = latest.current;
    const parsed = parseDatums(l.draft);
    if (formatDatums(parsed) !== l.formatted) l.onCommit(parsed);
  }, []);

  const commit = () => {
    const parsed = parseDatums(draft);
    const normalized = formatDatums(parsed);
    if (normalized !== formatted) onCommit(parsed);
    setDraft(normalized);
  };

  return (
    <Input
      size={28}
      value={draft}
      disabled={disabled}
      placeholder="A B C"
      onFocus={() => { editing.current = true; }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        editing.current = false;
        commit();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commit();
        } else if (e.key === "Escape" && draft !== formatted) {
          e.stopPropagation();
          setDraft(formatted);
        }
      }}
    />
  );
}

function GdtProps({ ann, readOnly, onChange }: { ann: Annotation; readOnly: boolean; onChange: (a: Annotation) => void }) {
  const frames = (ann.frames ?? []) as Frame[];
  const setFrame = (i: number, f: Frame) => onChange({ ...ann, frames: frames.map((x, k) => (k === i ? f : x)) });
  return (
    <>
      {frames.map((f, i) => (
        // One frame is the annotation itself, under the panel's heading; a composite frame's rows get a box and a legend each.
        <fieldset key={i} className={frames.length > 1 ? "gdt-frame" : "gdt-frame is-single"}>
          {frames.length > 1 && <legend>{`Frame ${i + 1}`}</legend>}
          <Field label="Characteristic">
            <Select size={28} disabled={readOnly} value={f.symbol} options={options(GDT_SYMBOLS)}
              onValueChange={(s) => setFrame(i, { ...f, symbol: s, datums: FORM.has(s) ? [] : f.datums })} />
          </Field>
          <Field label="Tolerance">
            <NumberInput size={28} value={f.tolerance} step={0.005} min={0} unit="mm" disabled={readOnly} onChange={() => {}}
              onCommit={(_t, v) => v != null && setFrame(i, { ...f, tolerance: v })} />
          </Field>
          <Checkbox label="Cylindrical zone (⌀)" checked={!!f.diameter_zone} disabled={readOnly} onCheckedChange={(c) => setFrame(i, { ...f, diameter_zone: c })} />
          <Field label="Material condition">
            <Select size={28} disabled={readOnly} value={f.material_modifier ?? "none"}
              options={options([["none", "None"], ["mmc", "Ⓜ MMC"], ["lmc", "Ⓛ LMC"], ["rfs", "Ⓢ RFS"]])}
              onValueChange={(m) => setFrame(i, { ...f, material_modifier: m })} />
          </Field>
          {!FORM.has(f.symbol) && (
            <Field label="Datums" hint="Primary, secondary, tertiary: A B C">
              <DatumInput
                identity={`${ann.id}:${i}`}
                datums={f.datums}
                disabled={readOnly}
                onCommit={(datums) => setFrame(i, { ...f, datums })}
              />
            </Field>
          )}
          {frames.length > 1 && <Button size="sm" variant="ghost" icon={Trash2} disabled={readOnly} disabledReason={READ_ONLY} onClick={() => onChange({ ...ann, frames: frames.filter((_, k) => k !== i) })}>{phrase("Remove frame")}</Button>}
        </fieldset>
      ))}
      <Button size="sm" variant="ghost" icon={Plus} disabled={readOnly} disabledReason={READ_ONLY} title={phrase("A second frame with the same characteristic makes a composite frame")}
        onClick={() => onChange({ ...ann, frames: [...frames, { ...frames[frames.length - 1], tolerance: (frames[frames.length - 1]?.tolerance ?? 0.1) / 2 }] })}>{phrase("Add frame")}</Button>
    </>
  );
}

export function SheetProps({ sheet, settings, readOnly, props, source, onChange, onSettings }: {
  sheet: Sheet; settings: Settings; readOnly: boolean; props: Record<string, string>; source: SourceRef | null;
  onChange: (s: Sheet) => void; onSettings: (s: Settings) => void;
}) {
  const tb = sheet.title_block ?? {};
  return (
    <div className="props-panel dt-props-body">
      <h3>{sheet.name}</h3>
      <Field label="Size">
        <Select size={28} disabled={readOnly} value={typeof sheet.size === "string" ? sheet.size : "custom"}
          options={[...SIZES.map((s) => ({ value: s, label: sizeLabel(s) })), { value: "custom", label: "Custom" }]}
          onValueChange={(v) => {
            if (v === "custom") {
              const [w, h] = sizeMm(sheet);
              onChange({ ...sheet, size: { custom: { w, h } } });
            } else {
              onChange({ ...sheet, size: v });
            }
          }} />
      </Field>
      {typeof sheet.size === "object" ? (
        <div className="dt-break-range">
          <Field label="Width (mm)">
            <NumberInput size={28} disabled={readOnly} value={sheet.size.custom.w} min={50} unit="mm" aria-label={phrase("Sheet width")}
              onChange={(_, v) => {
                if (typeof sheet.size === "object" && v != null && v >= 50) {
                  onChange({ ...sheet, size: { custom: { w: v, h: sheet.size.custom.h } } });
                }
              }} />
          </Field>
          <Field label="Height (mm)">
            <NumberInput size={28} disabled={readOnly} value={sheet.size.custom.h} min={50} unit="mm" aria-label={phrase("Sheet height")}
              onChange={(_, v) => {
                if (typeof sheet.size === "object" && v != null && v >= 50) {
                  onChange({ ...sheet, size: { custom: { w: sheet.size.custom.w, h: v } } });
                }
              }} />
          </Field>
        </div>
      ) : (
        <Checkbox label="Landscape" checked={sheet.landscape !== false} disabled={readOnly} onCheckedChange={(c) => onChange({ ...sheet, landscape: c })} />
      )}
      <Field label="Projection">
        <Select size={28} disabled={readOnly} value={sheet.projection ?? "first_angle"} options={options([["first_angle", "First angle (ISO)"], ["third_angle", "Third angle (ANSI)"]])}
          onValueChange={(v) => onChange({ ...sheet, projection: v as Sheet["projection"] })} />
      </Field>
      <Field label="Standard">
        <Select size={28} disabled={readOnly} value={settings.standard ?? "iso"} options={options([["iso", "ISO"], ["ansi", "ASME / ANSI"]])}
          onValueChange={(v) => onSettings({ standard: v as "iso" | "ansi" })} />
      </Field>
      <Field label="Units">
        <Select size={28} disabled={readOnly} value={settings.units ?? "mm"} options={options([["mm", "Millimetres"], ["in", "Inches"]])}
          onValueChange={(v) => onSettings({ units: v as "mm" | "in" })} />
      </Field>
      <Field label="Decimals">
        <NumberInput size={28} integer min={0} max={6} value={settings.default_precision ?? 2} disabled={readOnly} onChange={() => {}}
          onCommit={(_t, v) => v != null && onSettings({ default_precision: v })} />
      </Field>
      {(settings.units ?? "mm") === "mm" && (
        <Checkbox label="Keep trailing zeros" description="5.50, not 5.5 (ISO and ASME drop them in millimetres)" checked={!!settings.trailing_zeros} disabled={readOnly}
          onCheckedChange={(c) => onSettings({ trailing_zeros: c || undefined })} />
      )}
      <h4>{phrase("Title block")}</h4>
      {TITLE_FIELDS.map(([k, label]) => (
        <Field key={k} label={label}>
          <Input size={28} defaultValue={String(tb[k] ?? "")} key={`${sheet.id}${k}${String(tb[k] ?? "")}`} disabled={readOnly}
            placeholder={props[k] ? `${props[k]} (from the part)` : k === "material" ? "{{material}}" : ""}
            onBlur={(e) => e.target.value !== String(tb[k] ?? "") && onChange({ ...sheet, title_block: { ...tb, [k]: e.target.value } })} />
        </Field>
      ))}
      {source && <p className="dt-note">{phrase("Empty fields use the part's properties. Edit them in a BOM tab.")}</p>}
      <h4>{phrase("Revisions")}</h4>
      {(sheet.revision_table ?? []).length ? (
        <ul className="dt-revisions">
          {(sheet.revision_table ?? []).map((r, i) => (
            <li key={i}>
              <strong>{r.rev}</strong>
              <span className="ui-truncate">{r.description}{r.author ? ` (${r.author})` : ""}</span>
              <span className="dt-meta num">{r.date}</span>
              <IconButton size={24} icon={Trash2} label={`Delete revision ${r.rev}`} disabled={readOnly} disabledReason={READ_ONLY}
                onClick={() => {
                  const next = (sheet.revision_table ?? []).filter((_, k) => k !== i);
                  onChange({ ...sheet, revision_table: next, title_block: { ...tb, revision: next.at(-1)?.rev ?? "" } });
                }} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="dt-note">{phrase("No revisions yet.")}</p>
      )}
      <AddRevision sheet={sheet} readOnly={readOnly} onAdd={(description, author) => {
        const revs = sheet.revision_table ?? [];
        const rev = String.fromCharCode(65 + revs.length);
        onChange({ ...sheet, title_block: { ...tb, revision: rev }, revision_table: [...revs, { rev, description, date: new Date().toISOString().slice(0, 10), author }] });
      }} />
    </div>
  );
}

/** "Add revision" opens a small form; Cancel and Esc add nothing. */
function AddRevision({ sheet, readOnly, onAdd }: { sheet: Sheet; readOnly: boolean; onAdd: (description: string, author: string) => void }) {
  const [open, setOpen] = useState(false);
  const revs = sheet.revision_table ?? [];
  const rev = String.fromCharCode(65 + revs.length);
  const [text, setText] = useState("");
  const [author, setAuthor] = useState("");
  const submit = () => {
    onAdd(text.trim(), author.trim());
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) {
          setText(revs.length ? "" : "Initial release");
          setAuthor("");
        }
      }}
      label={`Revision ${rev}`}
      trigger={<Button size="md" icon={Plus} disabled={readOnly} disabledReason={READ_ONLY}>{phrase("Add revision")}</Button>}
    >
      <form className="dt-popover-form" onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label={`Revision ${rev}: description`}>
          <Input size={28} autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={phrase("What changed")} />
        </Field>
        <Field label="Author">
          <Input size={28} value={author} onChange={(e) => setAuthor(e.target.value)} placeholder={phrase("Optional")} />
        </Field>
        <div className="dt-popover-actions">
          <Button size="md" variant="ghost" type="button" onClick={() => setOpen(false)}>{phrase("Cancel")}</Button>
          <Button size="md" variant="primary" type="submit">{phrase("Add revision")} {rev}</Button>
        </div>
      </form>
    </Popover>
  );
}
