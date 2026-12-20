/**
 * Operation dialog (Fusion 360 Manufacture's model: Tool, Geometry, Heights,
 * Passes and Linking in one card), as the kit's FloatingPanel. Every change
 * is a draft: the viewport previews the regenerated toolpath and nothing is
 * saved until Done (one op, one undo step).
 */
import { phrase } from "../i18n";
import { Calculator } from "lucide-react";
import { opLabel, type CamHole, type CamOperation, type CamSelection, type CamTool, type CamWarning } from "@graphicad/ai-core";
import { Button, Checkbox, Field, FloatingPanel, NumberInput, RefField, Segmented, Select, Tooltip } from "../ui";
import { openHelp } from "../learn/help";
import type { IconComponent } from "../ui";
import { offWhen } from "../tabs/offWhen";

export interface OpDialogProps {
  op: CamOperation & { id: string };
  icon: IconComponent;
  editing: boolean;
  tools: { id: string; tool: CamTool; library: boolean }[];
  holes: CamHole[];
  /** The geometry field takes picks from the viewport. */
  picking: boolean;
  onPicking: (on: boolean) => void;
  onChange: (patch: Partial<CamOperation>) => void;
  onCalculate: () => void;
  calculateReason: string | null;
  onDone: () => void;
  onCancel: () => void;
  readOnly: boolean;
  status: { state: "idle" | "working" | "done" | "error"; text: string; warnings: CamWarning[] };
}

const r2 = (v: number) => Math.round(v * 100) / 100;

export function selectionRef(s: CamSelection): string {
  switch (s.type) {
    case "silhouette": return "sil";
    case "point": return `pt:${r2(s.point[0])},${r2(s.point[1])}`;
    case "holes": return `holes:${s.diameter ?? "all"}`;
    case "loops": return `loops:${s.loops.length}`;
  }
}

export function selectionLabel(s: CamSelection, holes: CamHole[]): string {
  switch (s.type) {
    case "silhouette": return "Outer profile";
    case "point": {
      const h = holes.find((x) => Math.hypot(x.center[0] - s.point[0], x.center[1] - s.point[1]) <= x.diameter / 2 + 0.6);
      return h ? `${h.floor == null ? "Through" : "Blind"} Ø${r2(h.diameter)} at X${r2(h.center[0])} Y${r2(h.center[1])}` : `Picked at X${r2(s.point[0])} Y${r2(s.point[1])}`;
    }
    case "holes": {
      if (s.diameter == null) return `All holes (${holes.length})`;
      const n = holes.filter((h) => Math.abs(h.diameter - s.diameter!) <= (s.tolerance ?? 0.05)).length;
      return `Ø${r2(s.diameter)} holes (${n})`;
    }
    case "loops": return `${s.loops.length} drawn loops`;
  }
}

/** What the geometry field offers from the keyboard (its list). */
export function selectionOptions(kind: CamOperation["kind"], holes: CamHole[]): CamSelection[] {
  if (kind === "drill") {
    const ds = [...new Set(holes.map((h) => r2(h.diameter)))].sort((a, b) => a - b);
    return [...ds.map((d): CamSelection => ({ type: "holes", diameter: d, tolerance: 0.05 })), ...holes.map((h): CamSelection => ({ type: "point", point: h.center }))];
  }
  const out: CamSelection[] = kind === "pocket" || kind === "adaptive" ? [] : [{ type: "silhouette" }];
  for (const h of holes) out.push({ type: "point", point: h.center });
  return out;
}

function num(label: string, value: unknown, set: (v: number | null) => void, o: { unit?: string; step?: number; min?: number; placeholder?: string; disabled?: boolean; integer?: boolean } = {}) {
  return (
    <Field label={label} orientation="horizontal" className="cam-field">
      <NumberInput size={28} value={value == null ? "" : (value as number)} unit={o.unit} step={o.step ?? 0.1} min={o.min} integer={o.integer} placeholder={o.placeholder} disabled={o.disabled}
        onChange={(t, v) => set(t.trim() === "" ? null : v != null && Number.isFinite(v) ? v : null)} />
    </Field>
  );
}

export function OpDialog(p: OpDialogProps) {
  const op = p.op;
  const set = (patch: Partial<CamOperation>) => p.onChange(patch);
  const val = (k: string) => op[k] as number | undefined;
  const setNum = (k: string) => (v: number | null) => set({ [k]: v ?? undefined });
  const ro = p.readOnly;
  const tool = p.tools.find((t) => t.id === op.tool)?.tool;
  const geometry = op.geometry ?? [];
  const opts = selectionOptions(op.kind, p.holes);
  const tabs = op.tabs as { count: number; width: number; height: number } | undefined;
  const needsGeometry = op.kind !== "facing" && op.kind !== "parallel" && op.kind !== "waterline";
  const geometryReason = needsGeometry && op.kind !== "drill" && !geometry.length ? "Pick the geometry to machine" : null;
  return (
    <FloatingPanel
      title={p.editing ? `Edit ${opLabel(op.kind)}` : opLabel(op.kind)}
      icon={p.icon}
      name={op.name}
      nameLabel="Operation name"
      onNameChange={ro ? undefined : (name) => set({ name })}
      typeLabel={opLabel(op.kind)}
      onDone={p.onDone}
      onCancel={p.onCancel}
      onHelp={() => openHelp(`tool:cam-${op.kind}`)}
      doneDisabledReason={ro ? "You can view this document but not change it" : geometryReason ?? undefined}
      persistKey="cam.op"
      className="cam-op-dialog"
      width={340}
    >
      <div className="cam-op-body" data-kind={op.kind} data-state={p.status.state}>
        <section className="cam-op-section" aria-label={phrase("Tool")}>
          <Field label="Tool" orientation="horizontal" className="cam-field">
            <Select size={28} value={op.tool} disabled={ro} aria-label={phrase("Tool")}
              options={p.tools.map((t) => ({ value: t.id, label: `T${t.tool.number} ${t.tool.name}${t.library ? " (library)" : ""}` }))}
              onValueChange={(v) => set({ tool: v })} />
          </Field>
          {tool && <p className="cam-op-note">{`${tool.flutes ?? 2} flutes · flute length ${tool.flute_length ?? tool.diameter * 3} mm · sticks out ${tool.stickout ?? "–"} mm`}</p>}
        </section>

        {needsGeometry && (
          <section className="cam-op-section" aria-label={phrase("Geometry")}>
            <RefField
              label={op.kind === "drill" ? "Holes" : op.kind === "pocket" || op.kind === "adaptive" ? "Pocket or area" : "Contour"}
              required={op.kind !== "drill"}
              active={p.picking}
              refs={geometry.map((s) => ({ ref: selectionRef(s), label: selectionLabel(s, p.holes) }))}
              prompt={op.kind === "drill" ? "All holes of the drill's size; pick holes to choose" : op.kind === "pocket" || op.kind === "adaptive" ? "Click a pocket floor or wall, or the area around the part" : "Click a wall, or choose Outer profile"}
              onActivate={() => p.onPicking(true)}
              onRemove={(ref) => set({ geometry: geometry.filter((s) => selectionRef(s) !== ref) })}
              options={() => opts.map((s) => ({ ref: selectionRef(s), label: selectionLabel(s, p.holes) }))}
              onToggle={(ref) => {
                const has = geometry.some((s) => selectionRef(s) === ref);
                const s = opts.find((x) => selectionRef(x) === ref);
                set({ geometry: has ? geometry.filter((x) => selectionRef(x) !== ref) : s ? [...geometry, s] : geometry });
              }}
              onSetAll={(refs) => set({ geometry: opts.filter((s) => refs.includes(selectionRef(s))) })}
              disabled={ro}
              id="cam-op-geometry"
            />
            {op.kind === "contour" && (
              <Field label="Side" orientation="horizontal" className="cam-field">
                <Segmented size={28} aria-label={phrase("Side")} value={String(op.side ?? "outside")} disabled={ro} onValueChange={(v) => set({ side: v })}
                  options={[{ value: "outside", label: "Outside" }, { value: "inside", label: "Inside" }, { value: "on", label: "On" }]} />
              </Field>
            )}
          </section>
        )}

        <section className="cam-op-section" aria-label={phrase("Heights")}>
          <h3 className="cam-op-h">{phrase("Heights")}</h3>
          {num("Top", val("top"), setNum("top"), { unit: "mm", placeholder: "Stock top", disabled: ro })}
          {op.kind !== "facing" && op.kind !== "chamfer" && num("Bottom", val("bottom"), setNum("bottom"), { unit: "mm", placeholder: op.kind === "drill" ? "Hole bottom" : "From the model", disabled: ro })}
          {num("Bottom offset", val("bottom_offset") ?? 0, setNum("bottom_offset"), { unit: "mm", disabled: ro })}
        </section>

        <section className="cam-op-section" aria-label={phrase("Passes")}>
          <h3 className="cam-op-h">{phrase("Passes")}</h3>
          {op.kind !== "drill" && op.kind !== "chamfer" && op.kind !== "parallel" && num(op.kind === "waterline" ? "Step down" : "Max step down", val("stepdown"), setNum("stepdown"), { unit: "mm", min: 0, placeholder: "One pass", disabled: ro })}
          {(op.kind === "pocket" || op.kind === "adaptive" || op.kind === "facing" || op.kind === "parallel") && num(op.kind === "adaptive" ? "Optimal load" : "Stepover", val("stepover"), setNum("stepover"), { unit: "mm", min: 0, disabled: ro })}
          {op.kind !== "drill" && op.kind !== "chamfer" && op.kind !== "facing" && num("Stock to leave", val("stock_to_leave") ?? 0, setNum("stock_to_leave"), { unit: "mm", disabled: ro })}
          {(op.kind === "pocket" || op.kind === "adaptive" || op.kind === "waterline" || op.kind === "contour") && num("Floor stock to leave", val("floor_stock_to_leave") ?? 0, setNum("floor_stock_to_leave"), { unit: "mm", disabled: ro })}
          {op.kind === "contour" && (
            <>
              {num("Lead-in radius", val("lead_radius") ?? 0, setNum("lead_radius"), { unit: "mm", min: 0, disabled: ro })}
              {num("Finishing passes", val("finish_passes") ?? 0, setNum("finish_passes"), { integer: true, step: 1, min: 0, disabled: ro })}
              {(val("finish_passes") ?? 0) > 0 && num("Finishing stepover", val("finish_stepover") ?? 0.2, setNum("finish_stepover"), { unit: "mm", min: 0, disabled: ro })}
              <Checkbox checked={!!tabs} disabled={ro} label="Tabs" description="Hold the part to the stock on the last passes"
                onCheckedChange={(on) => set({ tabs: on ? { count: 4, width: 4, height: 1 } : undefined })} />
              {tabs && (
                <div className="cam-op-row">
                  {num("Count", tabs.count, (v) => set({ tabs: { ...tabs, count: Math.max(1, Math.round(v ?? 4)) } }), { integer: true, step: 1, min: 1, disabled: ro })}
                  {num("Width", tabs.width, (v) => set({ tabs: { ...tabs, width: v ?? 4 } }), { unit: "mm", disabled: ro })}
                  {num("Height", tabs.height, (v) => set({ tabs: { ...tabs, height: v ?? 1 } }), { unit: "mm", disabled: ro })}
                </div>
              )}
            </>
          )}
          {(op.kind === "pocket" || op.kind === "adaptive") && (
            <>
              {num("Ramp angle", val("ramp_angle") ?? 3, setNum("ramp_angle"), { unit: "°", min: 0.5, disabled: ro })}
              <Checkbox checked={!!op.rest} disabled={ro} label="Rest machining" description="Clear only what the earlier, larger tools could not reach" onCheckedChange={(rest) => set({ rest })} />
              {!!op.rest && num("Previous tool Ø", val("rest_diameter"), setNum("rest_diameter"), { unit: "mm", min: 0, placeholder: "Auto", disabled: ro })}
              {op.kind === "adaptive" && <Checkbox checked={op.finish_walls !== false} disabled={ro} label="Finish the walls" description="One pass along the walls at each level" onCheckedChange={(v) => set({ finish_walls: v })} />}
            </>
          )}
          {op.kind === "drill" && (
            <>
              <Field label="Cycle" orientation="horizontal" className="cam-field">
                <Select size={28} aria-label={phrase("Cycle")} value={String(op.cycle ?? "drill")} disabled={ro} onValueChange={(v) => set({ cycle: v })}
                  options={[{ value: "drill", label: "Drill (G81)" }, { value: "dwell", label: "Drill with dwell (G82)" }, { value: "peck", label: "Deep peck (G83)" }, { value: "chip_break", label: "Chip breaking (G73)" }]} />
              </Field>
              {(op.cycle === "peck" || op.cycle === "chip_break") && num("Peck depth", val("peck"), setNum("peck"), { unit: "mm", min: 0, placeholder: "One diameter", disabled: ro })}
              {op.cycle === "dwell" && num("Dwell", val("dwell") ?? 0.2, setNum("dwell"), { unit: "s", min: 0, disabled: ro })}
              {num("Spot diameter", val("spot_diameter") ?? 0, setNum("spot_diameter"), { unit: "mm", min: 0, disabled: ro })}
              {num("Break through", val("break_through") ?? 0.5, setNum("break_through"), { unit: "mm", min: 0, disabled: ro })}
            </>
          )}
          {op.kind === "chamfer" && (
            <>
              {num("Chamfer width", val("chamfer_width") ?? 0.5, setNum("chamfer_width"), { unit: "mm", min: 0, disabled: ro })}
              {num("Tip offset", val("tip_offset") ?? 0.2, setNum("tip_offset"), { unit: "mm", min: 0, disabled: ro })}
            </>
          )}
          {(op.kind === "facing" || op.kind === "parallel") && num("Pass direction", val("angle") ?? 0, setNum("angle"), { unit: "°", step: 15, disabled: ro })}
          {(op.kind === "facing" || op.kind === "parallel" || op.kind === "waterline") && num("Boundary margin", val("margin"), setNum("margin"), { unit: "mm", placeholder: "0", disabled: ro })}
          {(op.kind === "facing" || op.kind === "parallel") && (
            <Checkbox checked={!!op.zigzag} disabled={ro} label="Zig-zag passes" description="Alternate pass direction to reduce rapid retracts" onCheckedChange={(zigzag) => set({ zigzag })} />
          )}
          {(op.kind === "parallel" || op.kind === "waterline") && num("Tolerance", val("tolerance") ?? 0.01, setNum("tolerance"), { unit: "mm", min: 0.001, step: 0.005, disabled: ro })}
          {op.kind !== "drill" && op.kind !== "facing" && (
            <Checkbox checked={op.climb !== false} disabled={ro} label="Climb milling" description="Keep the material on the tool's right (better finish on most machines)" onCheckedChange={(v) => set({ climb: v })} />
          )}
        </section>

        <section className="cam-op-section" aria-label={phrase("Feeds and speeds")}>
          <div className="cam-op-hrow">
            <h3 className="cam-op-h">{phrase("Feeds and speeds")}</h3>
            <Tooltip content="Calculate from the material and the tool's chip load">
              <Button size="sm" variant="ghost" icon={Calculator} onClick={p.onCalculate} {...offWhen(p.calculateReason)}>{phrase("Calculate")}</Button>
            </Tooltip>
          </div>
          {num("Spindle speed", val("rpm"), setNum("rpm"), { unit: "rpm", step: 100, min: 0, disabled: ro })}
          {num("Cutting feed", val("feed"), setNum("feed"), { unit: "mm/min", step: 10, min: 0, disabled: ro })}
          {num("Plunge feed", val("plunge_feed"), setNum("plunge_feed"), { unit: "mm/min", step: 10, min: 0, disabled: ro })}
          <Field label="Coolant" orientation="horizontal" className="cam-field">
            <Select size={28} aria-label={phrase("Coolant")} value={String(op.coolant ?? "off")} disabled={ro} onValueChange={(v) => set({ coolant: v as CamOperation["coolant"] })}
              options={[{ value: "off", label: "Off" }, { value: "flood", label: "Flood" }, { value: "mist", label: "Mist" }, { value: "air", label: "Air blast" }]} />
          </Field>
        </section>

        <div className={`cam-op-status is-${p.status.state}`} role="status" aria-live="polite">
          <span>{p.status.text}</span>
          {p.status.warnings.length > 0 && (
            <ul className="cam-op-warnings">
              {p.status.warnings.map((w, i) => <li key={i}>{w.message}</li>)}
            </ul>
          )}
        </div>
      </div>
    </FloatingPanel>
  );
}
