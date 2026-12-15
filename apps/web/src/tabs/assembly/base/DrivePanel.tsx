/**
 * The Drive dock tab: drive a mobile base in the view. A body velocity
 * (vx, vy, ω) runs for a set time, or live from the keyboard (W/S forward,
 * A/D sideways — or turning on a base that cannot strafe — Q/E turning) or a
 * gamepad's sticks. Wheel speeds come from the drive's inverse kinematics,
 * the motion from its forward kinematics, integrated at a fixed 10 ms step
 * whatever the frame rate, so a run of t seconds always ends where the
 * odometry says. The view shows the robot moving with its wheels turning;
 * nothing is saved until "Keep this pose" (one undoable change).
 */
import { phrase } from "../../../i18n";
import { Gauge, Keyboard, LocateFixed, Pause, Play, RotateCcw, Save } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DriveSim, driveRig, DRIVE_KINDS, rpm, torqueAt, type BodyTwist, type Drive, type Pose2 } from "@graphicad/ai-core/src/library";
import { Button, Field, NumberInput, Select, Toggle } from "../../../ui";
import { offWhen } from "../../offWhen";
import type { Op } from "../../../doc/types";
import type { DriveHost } from "./types";
import "./base.css";

const STEP = 0.01;
const deg = (r: number) => (r * 180) / Math.PI;
const compose = (a: Pose2, b: Pose2): Pose2 => ({
  x: a.x + Math.cos(a.theta) * b.x - Math.sin(a.theta) * b.y,
  y: a.y + Math.sin(a.theta) * b.x + Math.cos(a.theta) * b.y,
  theta: a.theta + b.theta,
});

interface Readout { pose: Pose2; twist: BodyTwist; speeds: number[]; time: number; scale: number }

export default function DrivePanel({ host }: { host: DriveHost }) {
  const drives = host.assembly.drives;
  const [driveId, setDriveId] = useState<string | null>(drives[0]?.id ?? null);
  const drive: Drive | undefined = drives.find((d) => d.id === driveId) ?? drives[0];
  const holonomic = !!DRIVE_KINDS.find((k) => k.id === drive?.kind)?.holonomic;

  // The rig is worked out from the committed poses; a commit (Keep this pose, Undo) starts a new one.
  const rigKey = JSON.stringify([drive?.id, host.assembly.instances.map((i) => i.transform), host.assembly.mates.length]);
  const rig = useMemo(() => {
    if (!drive) return { rig: null, error: null };
    try {
      return { rig: driveRig(host.assembly, drive.id), error: null };
    } catch (e) {
      return { rig: null, error: e instanceof Error ? e.message : String(e) };
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rigKey]);
  const sim = useRef<DriveSim | null>(null);
  const baseline = drive?.state?.pose ?? { x: 0, y: 0, theta: 0 };
  const [read, setRead] = useState<Readout | null>(null);
  useEffect(() => {
    sim.current = rig.rig ? new DriveSim(rig.rig) : null;
    if (!rig.rig) setRunning(null);
    setRead(null);
    host.setMotion(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rig]);
  // The tab hands a new host each render: clear the drawn motion only when the panel goes.
  const hostRef = useRef(host);
  hostRef.current = host;
  useEffect(() => () => hostRef.current.setMotion(null), []);

  const [vx, setVx] = useState(0.5);
  const [vy, setVy] = useState(0);
  const [wDeg, setWDeg] = useState(0);
  const [duration, setDuration] = useState(2);
  const [running, setRunning] = useState<null | "timed" | "live">(null);
  const keys = useRef(new Set<string>());
  const remaining = useRef(0);

  const top = useMemo(() => {
    const m = drive?.wheels[0]?.motor;
    const r = rig.rig?.geometry.wheels[0]?.radius ?? 50;
    return m ? (m.no_load_rpm * 2 * Math.PI * r) / 60 / 1000 : 1;
  }, [drive, rig]);

  const show = () => {
    const s = sim.current;
    if (!s) return;
    host.setMotion(s.transforms());
    setRead({ pose: compose(baseline, s.pose), twist: { ...s.twist }, speeds: s.commands.map((c) => c.speed), time: (drive?.state?.time ?? 0) + s.time, scale: s.scale });
  };
  const showRef = useRef(show);
  showRef.current = show;

  /** The command now: the fields for a timed run, keys and sticks when live. */
  const command = (): BodyTwist => {
    if (running !== "live") return { vx: vx * 1000, vy: vy * 1000, omega: (wDeg * Math.PI) / 180 };
    const k = keys.current;
    const fwd = (k.has("w") || k.has("arrowup") ? 1 : 0) - (k.has("s") || k.has("arrowdown") ? 1 : 0);
    const side = (k.has("a") || k.has("arrowleft") ? 1 : 0) - (k.has("d") || k.has("arrowright") ? 1 : 0);
    const turn = (k.has("q") ? 1 : 0) - (k.has("e") ? 1 : 0);
    let t: BodyTwist = { vx: fwd * top * 600, vy: holonomic ? side * top * 600 : 0, omega: (holonomic ? turn : turn || side) * 1.5 };
    const pad = typeof navigator !== "undefined" && navigator.getGamepads ? [...navigator.getGamepads()].find((g) => g) : null;
    if (pad) {
      const dz = (v: number) => (Math.abs(v) < 0.12 ? 0 : v);
      const [lx, ly, rx] = [dz(pad.axes[0] ?? 0), dz(pad.axes[1] ?? 0), dz(pad.axes[2] ?? 0)];
      if (lx || ly || rx) t = { vx: -ly * top * 1000, vy: holonomic ? -lx * top * 1000 : 0, omega: -(holonomic ? rx : rx || lx) * 2 };
    }
    return t;
  };
  const commandRef = useRef(command);
  commandRef.current = command;

  // The loop: fixed steps of 10 ms; a timed run stops exactly at its duration.
  useEffect(() => {
    if (!running) return;
    let last = performance.now(), acc = 0, raf = 0;
    const tick = (now: number) => {
      const s = sim.current;
      if (!s) return;
      acc += Math.min(0.1, (now - last) / 1000);
      last = now;
      const cmd = commandRef.current();
      while (acc >= STEP - 1e-9) {
        if (running === "timed") {
          if (remaining.current <= 1e-9) break;
          const h = Math.min(STEP, remaining.current);
          s.step(cmd, h);
          remaining.current -= h;
        } else s.step(cmd, STEP);
        acc -= STEP;
      }
      showRef.current();
      if (running === "timed" && remaining.current <= 1e-9) {
        // Stopped: the wheels no longer turn.
        s.commands = s.commands.map(() => ({ speed: 0 }));
        s.twist = { vx: 0, vy: 0, omega: 0 };
        showRef.current();
        setRunning(null);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  // Keys drive only while live, and never while typing in a field.
  useEffect(() => {
    if (running !== "live") return;
    const typing = (e: KeyboardEvent) => e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement;
    const down = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if (typing(e) || !["w", "a", "s", "d", "q", "e", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) return;
      keys.current.add(k);
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.key.toLowerCase());
    const blur = () => keys.current.clear();
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
      keys.current.clear();
    };
  }, [running]);

  const run = () => {
    remaining.current = duration;
    setRunning("timed");
  };
  const reset = () => {
    setRunning(null);
    if (rig.rig) sim.current = new DriveSim(rig.rig);
    host.setMotion(null);
    setRead(null);
    if (drive?.state && (drive.state.pose.x || drive.state.pose.y || drive.state.pose.theta || drive.state.time) && !host.editReason) {
      host.apply([{ op: "set_entry", tab: host.tabId, collection: "drives", id: drive.id, value: { ...drive, state: { pose: { x: 0, y: 0, theta: 0 }, twist: { vx: 0, vy: 0, omega: 0 }, wheel_speeds: drive.wheels.map(() => 0), time: 0 } } } as Op]);
    }
  };
  const keep = () => {
    const s = sim.current;
    if (!s || !drive || !read) return;
    setRunning(null);
    const moved = s.transforms();
    const ops: Op[] = host.assembly.instances.filter((i) => moved[i.id]).map((i) => ({ op: "set_entry", tab: host.tabId, collection: "instances", id: i.id, value: { ...i, transform: moved[i.id] } } as Op));
    ops.push({ op: "set_entry", tab: host.tabId, collection: "drives", id: drive.id, value: { ...drive, state: { ...s.state(), pose: read.pose, time: read.time } } } as Op);
    if (host.apply(ops)) host.undoToast("Kept the base's pose", host.undo, `${(read.pose.x / 1000).toFixed(3)} m, ${(read.pose.y / 1000).toFixed(3)} m, ${deg(read.pose.theta).toFixed(1)}°`);
  };

  if (!drive) return <p className="dt-panel-note">{phrase("No drive here. Mobile base (in the toolbar's search) builds a base with one.")}</p>;
  const g = rig.rig?.geometry;
  const curve = drive.wheels[0]?.motor;
  const pose = read?.pose ?? baseline;
  const speeds = read?.speeds ?? drive.wheels.map(() => 0);
  const time = read?.time ?? drive.state?.time ?? 0;

  return (
    <div className="dt-base-panel">
      {drives.length > 1 && (
        <Field label="Drive">
          <Select size={28} aria-label={phrase("Drive")} value={drive.id} onValueChange={(v) => setDriveId(v)} options={drives.map((d) => ({ value: d.id, label: d.name || d.id }))} />
        </Field>
      )}
      <p className="dt-base-caption" data-drive-kind={drive.kind}>
        {drive.name || "Drive"} · {g ? `${Math.round(g.wheelbase)} mm wheelbase, ${Math.round(g.track_width)} mm track, Ø${Math.round(2 * g.wheels[0].radius)} wheels` : ""}
      </p>
      {rig.error && <p className="dt-base-note dt-base-error" role="alert">{rig.error}</p>}

      <div className="dt-base-twist" role="group" aria-label={phrase("Body velocity")}>
        <Field label="vx">
          <NumberInput size={28} aria-label={phrase("Forward speed")} value={vx} unit="m/s" step={0.1} onChange={(_t, v) => setVx(v ?? 0)} />
        </Field>
        <Field label="vy" hint={holonomic ? undefined : "Not on this drive"}>
          <NumberInput size={28} aria-label={phrase("Sideways speed")} value={vy} unit="m/s" step={0.1} disabled={!holonomic} onChange={(_t, v) => setVy(v ?? 0)} />
        </Field>
        <Field label="ω">
          <NumberInput size={28} aria-label={phrase("Turn rate")} value={wDeg} unit="°/s" step={15} onChange={(_t, v) => setWDeg(v ?? 0)} />
        </Field>
      </div>
      <div className="dt-base-actions">
        <span className="dt-base-for">{phrase("for")}</span>
        <NumberInput size={28} aria-label={phrase("Run time")} className="dt-base-duration" value={duration} unit="s" step={0.5} min={0.01} max={120} onChange={(_t, v) => setDuration(Math.max(0.01, v ?? 1))} />
        {running === "timed"
          ? <Button size="sm" variant="secondary" icon={Pause} onClick={() => setRunning(null)}>{phrase("Stop")}</Button>
          : <Button size="sm" variant="primary" icon={Play} {...offWhen(rig.rig ? null : "The drive cannot read its wheels")} onClick={run}>{phrase("Run")}</Button>}
        <Button size="sm" variant="ghost" icon={RotateCcw} onClick={reset}>{phrase("Reset")}</Button>
      </div>
      <Toggle size="sm" checked={running === "live"} disabled={!rig.rig} onCheckedChange={(on) => rig.rig && setRunning(on ? "live" : null)} label={<><Keyboard size={14} aria-hidden="true" /> {phrase("Drive with keys or a gamepad")}</>}
        description={holonomic ? "W/S forward and back, A/D sideways, Q/E turn; or the left stick and the right stick's x" : "W/S forward and back, A/D or Q/E turn; or the left stick"} />

      <section className="dt-base-odometry" aria-label={phrase("Odometry")} data-x-mm={pose.x.toFixed(3)} data-y-mm={pose.y.toFixed(3)} data-theta-deg={deg(pose.theta).toFixed(4)} data-time-s={time.toFixed(3)} data-running={running ?? ""}>
        <h3><LocateFixed size={14} aria-hidden="true" /> {phrase("Odometry")}</h3>
        <dl>
          <dt>x</dt><dd className="num">{(pose.x / 1000).toFixed(3)} m</dd>
          <dt>y</dt><dd className="num">{(pose.y / 1000).toFixed(3)} m</dd>
          <dt>θ</dt><dd className="num">{deg(pose.theta).toFixed(1)}°</dd>
          <dt>t</dt><dd className="num">{time.toFixed(2)} s</dd>
        </dl>
        {read && (
          <p className="dt-base-hint num">
            {phrase("Moving at")} {(read.twist.vx / 1000).toFixed(2)}, {(read.twist.vy / 1000).toFixed(2)} m/s, {deg(read.twist.omega).toFixed(0)}°/s
            {read.scale < 1 ? ` — the motors top out at ${Math.round(read.scale * 100)}% of the command` : ""}
          </p>
        )}
      </section>

      <section aria-label={phrase("Wheel speeds")}>
        <h3 className="dt-base-h"><Gauge size={14} aria-hidden="true" /> {phrase("Wheels")}</h3>
        <table className="dt-base-wheels">
          <thead><tr><th scope="col">{phrase("Wheel")}</th><th scope="col" className="num">{phrase("rad/s")}</th><th scope="col" className="num">{phrase("rpm")}</th>{curve && <th scope="col" className="num">{phrase("Torque left")}</th>}</tr></thead>
          <tbody>
            {(g?.wheels ?? []).map((w, k) => {
              const r = rpm(speeds[k] ?? 0);
              return (
                <tr key={w.name + k} data-wheel={w.name} data-rad-s={(speeds[k] ?? 0).toFixed(4)}>
                  <td>{w.name}</td>
                  <td className="num">{(speeds[k] ?? 0).toFixed(2)}</td>
                  <td className="num">{r.toFixed(0)}</td>
                  {curve && <td className="num">{torqueAt({ noLoadRpm: curve.no_load_rpm, stallTorque: curve.stall_torque, gearRatio: curve.gear_ratio ?? 1, ratedVoltage: curve.rated_voltage ?? 0 }, r).toFixed(2)} N·m</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <div className="dt-base-actions">
        <Button size="sm" variant="secondary" icon={Save} {...offWhen(host.editReason ?? (read ? null : "Drive the base first"))} onClick={keep}>{phrase("Keep this pose")}</Button>
      </div>
    </div>
  );
}
