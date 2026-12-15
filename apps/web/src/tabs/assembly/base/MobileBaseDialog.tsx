/**
 * Mobile base: asks for the drive type, wheels, wheel diameter, wheelbase,
 * track width, gearmotor and ratio, shows what that makes (top speed,
 * pushing force, the parts) as the fields change, and builds it in this
 * assembly as one undoable change — the same plan as the create_mobile_base
 * agent tool (ai-core library/drivetrain/mobileBase.ts).
 */
import { phrase } from "../../../i18n";
import { Car, CircleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import {
  DRIVE_KINDS, gearmotorSpec, GEARMOTOR_SPECS, geared, planMobileBase, torqueAt, WHEEL_TYPES, wheelTypesFor,
  type BaseParams, type DriveKind, type MotorKey, type PlanContext, type WheelType,
} from "@graphicad/ai-core/src/library";
import { local } from "../../../kernel/local";
import { newTabId } from "../../../shell/tabs";
import { Field, FloatingPanel, NumberInput, Segmented, Select } from "../../../ui";
import { newId } from "../model";
import type { DriveHost } from "./types";
import "./base.css";

const ctxOf = (host: DriveHost): PlanContext => ({
  doc: host.doc() as unknown as PlanContext["doc"],
  newId: (p) => (p === "t" ? newTabId("part_studio") : newId(p)),
  between: local.orderKeyBetween,
});

const r2 = (n: number) => Math.round(n * 100) / 100;

export default function MobileBaseDialog({ host, onClose }: { host: DriveHost; onClose: () => void }) {
  const [p, setP] = useState<BaseParams>({ kind: "mecanum", wheelDiameter: 100, wheelbase: 400, trackWidth: 450, motor: "pg36", ratio: 19.2, omniWheels: 4, trackPitch: 25 });
  const [atRpm, setAtRpm] = useState<number | null>(null);
  const set = (patch: Partial<BaseParams>) => setP((x) => ({ ...x, ...patch }));
  const spec = gearmotorSpec(p.motor)!;
  const wheels = wheelTypesFor(p.kind);
  const plan = useMemo(() => {
    try {
      return { plan: planMobileBase(ctxOf(host), host.tabId, p), error: null };
    } catch (e) {
      return { plan: null, error: e instanceof Error ? e.message : String(e) };
    }
    // The plan reads the document for library tabs to reuse; the fields are what change it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p, host.tabId]);
  const s = plan.plan?.summary;
  const reason = host.editReason ?? host.serverReason ?? plan.error;

  const build = () => {
    if (reason) return;
    // Planned again at the click: the ids and order keys are this change's own.
    const fresh = planMobileBase(ctxOf(host), host.tabId, p);
    if (!host.apply(fresh.ops)) return;
    onClose();
    host.openDrivePanel();
    host.undoToast(`Built a ${DRIVE_KINDS.find((k) => k.id === p.kind)!.label.toLowerCase()} base`, host.undo, `${fresh.summary.instances} parts, ${fresh.summary.mates} joints.${fresh.notes.length ? ` ${fresh.notes.join(" ")}` : ""}`);
  };

  const label = (k: DriveKind) => (k === "tank" ? { d: "Sprocket pitch diameter", wb: "Sprocket centres", tw: "Track width" } : k === "omni" && p.omniWheels === 3 ? { d: "Wheel diameter", wb: "Wheelbase (unused)", tw: "Wheel circle diameter" } : { d: "Wheel diameter", wb: "Wheelbase", tw: "Track width" });
  const L = label(p.kind);
  const curve = s?.curve ?? geared(spec.rpm, spec.stall, p.ratio, spec.voltage);
  const rpmProbe = atRpm ?? Math.round(curve.noLoadRpm / 2);

  return (
    <FloatingPanel title={phrase("Mobile base")} icon={Car} persistKey="assembly.mobileBase" className="dt-base-dialog" width={380} onDone={build} onCancel={onClose} doneDisabledReason={reason ?? undefined}>
      <div className="dt-base-form">
        <Field label="Drive">
          <Select size={28} aria-label={phrase("Drive type")} value={p.kind} onValueChange={(v) => set({ kind: v as DriveKind, ...(wheelTypesFor(v as DriveKind).length ? { wheel: wheelTypesFor(v as DriveKind)[0] } : {}) })}
            options={DRIVE_KINDS.map((k) => ({ value: k.id, label: k.label }))} />
        </Field>
        {p.kind === "omni" && (
          <Field label="Omni wheels">
            <Segmented size={28} aria-label={phrase("Number of omni wheels")} value={String(p.omniWheels ?? 4)} onValueChange={(v) => set({ omniWheels: Number(v) as 3 | 4 })}
              options={[{ value: "3", label: "3 at 120°" }, { value: "4", label: "4 at the corners" }]} />
          </Field>
        )}
        {wheels.length > 1 && (
          <Field label="Wheels">
            <Select size={28} aria-label={phrase("Wheel type")} value={p.wheel && wheels.includes(p.wheel) ? p.wheel : wheels[0]} onValueChange={(v) => set({ wheel: v as WheelType })}
              options={wheels.map((w) => ({ value: w, label: WHEEL_TYPES.find((x) => x.id === w)!.label }))} />
          </Field>
        )}
        {p.kind === "tank" && (
          <Field label="Track pitch">
            <Segmented size={28} aria-label={phrase("Track pitch")} value={String(p.trackPitch ?? 25)} onValueChange={(v) => set({ trackPitch: Number(v) })}
              options={[20, 25, 32].map((x) => ({ value: String(x), label: `${x} mm` }))} />
          </Field>
        )}
        <div className="dt-base-row">
          <Field label={L.d}>
            <NumberInput size={28} aria-label={L.d} value={p.wheelDiameter} unit="mm" step={5} min={40} max={300} onChange={(_t, v) => v != null && set({ wheelDiameter: v })} />
          </Field>
        </div>
        <div className="dt-base-row">
          {!(p.kind === "omni" && p.omniWheels === 3) && (
            <Field label={L.wb}>
              <NumberInput size={28} aria-label={L.wb} value={p.wheelbase} unit="mm" step={10} min={100} max={3000} onChange={(_t, v) => v != null && set({ wheelbase: v })} />
            </Field>
          )}
          <Field label={L.tw}>
            <NumberInput size={28} aria-label={L.tw} value={p.trackWidth} unit="mm" step={10} min={100} max={3000} onChange={(_t, v) => v != null && set({ trackWidth: v })} />
          </Field>
        </div>
        <Field label="Gearmotor">
          <Select size={28} aria-label={phrase("Gearmotor")} value={p.motor} onValueChange={(v) => {
            const g = gearmotorSpec(v)!;
            set({ motor: v as MotorKey, ratio: g.ratios[Math.min(2, g.ratios.length - 1)] });
          }} options={GEARMOTOR_SPECS.map((g) => ({ value: g.key, label: `${g.label}, ${g.voltage} V` }))} />
        </Field>
        <Field label="Gear ratio">
          <Select size={28} aria-label={phrase("Gear ratio")} value={String(p.ratio)} onValueChange={(v) => set({ ratio: Number(v) })}
            options={spec.ratios.map((r) => {
              const c = geared(spec.rpm, spec.stall, r, spec.voltage);
              return { value: String(r), label: `${r}:1 · ${Math.round(c.noLoadRpm)} rpm · ${r2(c.stallTorque)} N·m` };
            })} />
        </Field>
        <div className="dt-base-curve" aria-label={phrase("Torque–speed curve")}>
          <span>{phrase("Output torque at")}</span>
          <NumberInput size={24} aria-label={phrase("Speed for the torque readout")} className="dt-base-rpm" value={rpmProbe} unit="rpm" step={10} min={0} max={curve.noLoadRpm} onChange={(_t, v) => setAtRpm(v)} />
          <strong className="num" data-torque-nm={r2(torqueAt(curve, rpmProbe))}>{r2(torqueAt(curve, rpmProbe))} N·m</strong>
          <span className="dt-base-hint">({curve.noLoadRpm} rpm no load, {curve.stallTorque} N·m stall)</span>
        </div>

        {plan.error ? (
          <p className="dt-base-note dt-base-error" role="alert"><CircleAlert size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" /> {plan.error}</p>
        ) : s ? (
          <div className="dt-base-summary" role="status" data-top-speed={s.topSpeed} data-instances={s.instances}>
            <dl>
              <dt>{phrase("Wheels")}</dt><dd>{s.wheels} × {s.wheel}</dd>
              <dt>{phrase("Motors")}</dt><dd>{s.motor}</dd>
              <dt>{phrase("Top speed")}</dt><dd className="num">{r2(s.topSpeed)} m/s</dd>
              <dt>{phrase("Pushing force")}</dt><dd className="num">{s.stallThrust} N at stall</dd>
              <dt>{phrase("Peak power")}</dt><dd className="num">{s.peakPower} W</dd>
              <dt>{phrase("Parts")}</dt><dd className="num">{s.instances} instances, {s.mates} joints</dd>
            </dl>
            {plan.plan!.notes.map((n, k) => <p key={k} className="dt-base-note">{n}</p>)}
          </div>
        ) : null}
        {host.serverReason && <p className="dt-base-note">{host.serverReason}</p>}
      </div>
    </FloatingPanel>
  );
}
