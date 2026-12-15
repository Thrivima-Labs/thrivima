/**
 * The Motion study dock panel: the study's motors on a timeline (one bar per
 * motor, ramps shaded, collisions in red under them, a playhead), play,
 * pause, scrub and a speed multiplier; the selected motor's settings; and
 * after a run the cycle time, a results table per motor (peak torque or
 * force against its rating, peak speed and when) and the collisions, each a
 * jump to its deepest moment. Everything here is props: useMotionStudy.tsx
 * owns the state and the runs.
 */
import { phrase } from "../../../i18n";
import { AlertTriangle, Crosshair, FileJson, Pause, Play, Plus, RotateCcw, Route, Sheet, Square, Trash2 } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useRef } from "react";
import { Badge, Button, IconButton, InlineEdit, NumberInput, ProgressBar, Segmented, Select, Slider, Spinner, Table, Toggle } from "../../../ui";
import { offWhen } from "../../offWhen";
import type { MotionRun } from "./useMotionStudy";
import { schedule, type Motor, type MotionStudy, type StudyJoint, type StudySummary, type Timed } from "./study";
import "./motion.css";

// check-ui-allow glyph-icon: "×" reads "times" in a playback speed ("2×"); it is text, not an icon
const SPEED_OPTIONS = [0.1, 0.25, 0.5, 1, 2].map((x) => ({ value: String(x), label: `${x}×` }));

export interface MotionStudyPanelProps {
  studies: MotionStudy[];
  study: MotionStudy | null;
  /** Joints a motor can drive (revolute and slider mates). */
  joints: StudyJoint[];
  allJoints: StudyJoint[];
  run: MotionRun | null;
  /** The study's saved results, when they still match the assembly. */
  saved: StudySummary | null;
  /** Saved results exist but the assembly or the study changed since. */
  savedStale: boolean;
  /** The run on screen was made before the last change. */
  stale: boolean;
  errors: string[];
  runReason: string | null;
  editReason: string | null;
  emptyReason: string | null;
  time: number;
  playing: boolean;
  rate: number;
  collide: boolean;
  motorSel: string | null;
  gravity: string;
  nameOf: (id: string) => string;
  onPick: (id: string) => void;
  onCreate: () => void;
  onDelete: () => void;
  onRename: (name: string) => void;
  onRate: (hz: number) => void;
  onPropagate: (on: boolean) => void;
  onGravity: (k: string) => void;
  onCollide: (on: boolean) => void;
  onAddMotor: () => void;
  onUpdateMotor: (id: string, patch: Partial<Motor>) => void;
  onRemoveMotor: (id: string) => void;
  onSelectMotor: (id: string | null) => void;
  onRun: () => void;
  onCancel: () => void;
  onPlay: () => void;
  onPause: () => void;
  onScrub: (t: number) => void;
  onSpeed: (x: number) => void;
  onReset: () => void;
  onJump: (t: number) => void;
  onExportCsv: () => void;
  onExportJson: () => void;
  onRecord: () => void;
}

const sec = (t: number) => `${t.toFixed(2)} s`;
const fmt = (v: number, d = 2) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 10 ? v.toFixed(1) : v.toFixed(d));
const speedUnit = (rot: boolean) => (rot ? "°/s" : "mm/s");
const torqueUnit = (rot: boolean) => (rot ? "N·m" : "N");
const GRAVITY_OPTIONS = [
  { value: "-z", label: "Down −Z" }, { value: "-y", label: "Down −Y" }, { value: "-x", label: "Down −X" },
  { value: "+z", label: "Down +Z" }, { value: "+y", label: "Down +Y" }, { value: "+x", label: "Down +X" }, { value: "off", label: "Off" },
];

export function MotionStudyPanel(p: MotionStudyPanelProps) {
  if (p.emptyReason) return <div className="mo-body"><p className="mo-note">{p.emptyReason}</p></div>;
  if (!p.study) {
    return (
      <div className="mo-body">
        <p className="mo-note">{phrase("A motion study runs motors on the joints, each with a speed, an acceleration, a start and a duration, one after another or together. It reports the torque each motor needs against its rating, the peak speeds, any collisions and the cycle time.")}</p>
        <Button variant="primary" icon={Plus} {...offWhen(p.editReason)} onClick={p.onCreate}>{phrase("New motion study")}</Button>
      </div>
    );
  }
  const s = p.study;
  let timed: Timed[] = [];
  let scheduleError: string | null = null;
  try {
    timed = schedule(s.motors);
  } catch (e) {
    timed = [];
    scheduleError = e instanceof Error ? e.message : String(e);
  }
  const timedById = new Map(timed.map((m) => [m.motor.id, m]));
  const orderedMotors = timed.length ? timed.map((m) => m.motor) : s.motors;
  const result = p.run?.result ?? null;
  const summary: StudySummary | null = result ?? p.saved;
  const cycle = summary?.cycle_time ?? Math.max(0, ...timed.map((m) => m.t1));
  const busy = !!p.run?.busy;
  const sel = s.motors.find((m) => m.id === p.motorSel) ?? null;
  const jointOf = (id: string) => p.allJoints.find((j) => j.id === id);
  const state = busy ? "running" : result ? "done" : p.saved ? "saved" : "idle";
  return (
    <div className="mo-body" data-state={state} data-study={s.id}>
      <div className="mo-row">
        {p.studies.length > 1 ? (
          <Select size={24} aria-label={phrase("Motion study")} value={s.id} options={p.studies.map((x) => ({ value: x.id, label: x.name }))} onValueChange={p.onPick} className="mo-grow" />
        ) : (
          <span className="mo-grow mo-name"><InlineEdit value={s.name} ariaLabel="Study name" readOnly={!!p.editReason} readOnlyReason={p.editReason ?? undefined} onCommit={p.onRename} /></span>
        )}
        <IconButton size={24} icon={Plus} label="New motion study" {...offWhen(p.editReason)} onClick={p.onCreate} />
        <IconButton size={24} icon={Trash2} label={`Delete ${s.name}`} {...offWhen(p.editReason)} onClick={p.onDelete} />
      </div>

      {/* ---------------------------------------------------- timeline */}
      <Timeline motors={timed} cycle={cycle} time={p.time} selected={p.motorSel} jointOf={jointOf}
        collisions={summary?.collisions ?? []} canScrub={!!result} onScrub={p.onScrub} onSelect={p.onSelectMotor} />
      <div className="mo-scrub">
        {p.playing ? (
          <IconButton size={28} icon={Pause} label="Pause" onClick={p.onPause} />
        ) : (
          <IconButton size={28} icon={Play} label="Play the motion" {...offWhen(result ? null : "Run the study first")} onClick={p.onPlay} />
        )}
        <Slider aria-label={phrase("Motion time")} min={0} max={Math.max(0.01, cycle)} step={0.01} value={Math.min(p.time, cycle)} disabled={!result}
          onValueChange={p.onScrub} formatValue={sec} />
        <span className="mo-meta num" data-time={Math.round(p.time * 1000) / 1000}>{sec(p.time)}</span>
        <Select size={24} aria-label={phrase("Playback speed")} value={String(p.rate)} onValueChange={(v) => p.onSpeed(Number(v))}
          options={SPEED_OPTIONS} className="mo-speed" />
        <IconButton size={24} icon={RotateCcw} label="Back to the assembly's pose" {...offWhen(result ? null : "Nothing is shown")} onClick={p.onReset} />
      </div>

      {/* ---------------------------------------------------- motors */}
      {scheduleError && !p.errors.includes(scheduleError) && (
        <p className="mo-note mo-error" role="alert">{scheduleError}</p>
      )}
      <ul className="list mo-motors" aria-label={phrase("Motors")}>
        {orderedMotors.map((motor) => {
          const m = timedById.get(motor.id);
          const j = jointOf(motor.mate);
          return (
            <li key={motor.id} className={`list-row mo-motor${p.motorSel === motor.id ? " is-selected" : ""}`} data-motor={motor.id}>
              <button type="button" className="mo-motor-main" aria-pressed={p.motorSel === motor.id} onClick={() => p.onSelectMotor(p.motorSel === motor.id ? null : motor.id)}>
                <span className="ui-truncate mo-motor-name">{motor.name}</span>
                <span className="ui-truncate mo-meta">
                  {j?.name ?? "?"}
                  {m ? ` · ${motor.direction < 0 ? "−" : "+"}${fmt(Math.abs(m.travel))}${j?.rotation === false ? " mm" : "°"} · ${sec(m.t0)}–${sec(m.t1)}` : motor.after ? " · cyclic dependency" : ""}
                </span>
              </button>
              <IconButton className="mo-row-action" size={24} icon={Trash2} label={`Delete ${motor.name}`} {...offWhen(p.editReason)} onClick={() => p.onRemoveMotor(motor.id)} />
            </li>
          );
        })}
      </ul>
      <Button size="sm" variant="secondary" icon={Plus} {...offWhen(p.editReason)} onClick={p.onAddMotor}>{phrase("Add motor")}</Button>
      {sel && <MotorEditor motor={sel} study={s} joints={p.joints} editReason={p.editReason} onChange={(patch) => p.onUpdateMotor(sel.id, patch)} />}

      {/* ---------------------------------------------------- study settings and run */}
      <div className="mo-grid">
        <label className="mo-label" htmlFor="mo-rate">{phrase("Samples")}</label>
        <NumberInput id="mo-rate" size={24} aria-label={phrase("Sample rate")} value={s.rate ?? 60} unit="Hz" step={10} min={1} max={1000} integer disabled={!!p.editReason}
          onChange={() => undefined} onCommit={(_t, v) => v != null && v >= 1 && v <= 1000 && p.onRate(Math.round(v))} />
        <span className="mo-label">{phrase("Gravity")}</span>
        <Select size={24} aria-label={phrase("Gravity")} value={p.gravity} options={GRAVITY_OPTIONS} disabled={!!p.editReason} onValueChange={p.onGravity} />
      </div>
      <Toggle size="sm" checked={s.propagate !== false} disabled={!!p.editReason} onCheckedChange={p.onPropagate} label="Relations follow"
        description="Gears, belts, racks and screws tied to a motor's joint move with it; other joints hold still." />
      <Toggle size="sm" checked={p.collide} onCheckedChange={p.onCollide} label="Check collisions" description="Moving parts not mated to each other, along the whole run." />
      {p.errors.length > 0 && (
        <ul className="mo-errors" role="alert" aria-label={phrase("Problems with the study")}>
          {p.errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
      <div className="mo-row">
        {busy ? (
          <Button size="sm" variant="secondary" icon={Square} onClick={p.onCancel}>{phrase("Stop")}</Button>
        ) : (
          <Button size="sm" variant="primary" icon={Play} {...offWhen(p.runReason)} onClick={p.onRun}>{result || p.saved ? "Run again" : "Run study"}</Button>
        )}
        <span className="mo-grow" />
        <Button size="sm" variant="ghost" icon={Sheet} {...offWhen(result ? null : "Run the study first")} onClick={p.onExportCsv}>CSV</Button>
        <Button size="sm" variant="ghost" icon={FileJson} onClick={p.onExportJson}>JSON</Button>
        <IconButton size={24} icon={Route} label="Save as a trajectory" {...offWhen(!result ? "Run the study first" : p.editReason)} onClick={p.onRecord} />
      </div>
      {busy && (
        <div className="mo-progress" role="status">
          <span className="mo-note"><Spinner size={16} /> {p.run!.busy}</span>
          <ProgressBar value={Math.round((p.run!.progress ?? 0) * 100)} max={100} size={4} label="Study progress" />
        </div>
      )}
      {p.run?.error && <p className="mo-note mo-error" role="alert">{p.run.error}</p>}

      {/* ---------------------------------------------------- results */}
      {summary && !busy && <Results summary={summary} live={!!result} stale={p.stale} saved={!result} nameOf={p.nameOf} onJump={p.onJump} ms={p.run?.ms ?? null} />}
      {!summary && p.savedStale && !busy && <p className="mo-note">{phrase("The assembly or the study changed since the last run: run it again for results.")}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- timeline

function Timeline(p: {
  motors: Timed[];
  cycle: number;
  time: number;
  selected: string | null;
  jointOf: (id: string) => StudyJoint | undefined;
  collisions: { a: string; b: string; from: number; to: number }[];
  canScrub: boolean;
  onScrub: (t: number) => void;
  onSelect: (id: string) => void;
}) {
  const track = useRef<HTMLDivElement>(null);
  const span = Math.max(1e-6, p.cycle);
  const pct = (t: number) => `${Math.max(0, Math.min(100, (t / span) * 100))}%`;
  const scrubFrom = (e: ReactPointerEvent) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || !p.canScrub) return;
    p.onScrub(Math.max(0, Math.min(span, ((e.clientX - r.left) / r.width) * span)));
  };
  const ticks = niceTicks(span);
  return (
    <div className="mo-timeline" data-cycle={Math.round(p.cycle * 1000) / 1000}>
      <div className="mo-tl-axis" aria-hidden="true">
        {ticks.map((t) => <span key={t} style={{ left: pct(t) }}>{t % 1 === 0 ? `${t} s` : t.toFixed(1)}</span>)}
      </div>
      <div ref={track} className={`mo-tl-tracks${p.canScrub ? " can-scrub" : ""}`}
        onPointerDown={(e) => {
          if (!p.canScrub || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          scrubFrom(e);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && scrubFrom(e)}>
        {p.motors.map((m) => {
          const T = m.t1 - m.t0;
          const ramp = T > 0 ? (m.ramp / T) * 100 : 0;
          const rot = p.jointOf(m.motor.mate)?.rotation !== false;
          return (
            <div key={m.motor.id} className="mo-tl-row">
              <button type="button" className={`mo-tl-bar${p.selected === m.motor.id ? " is-selected" : ""}`} data-bar={m.motor.id}
                style={{ left: pct(m.t0), width: `calc(${pct(m.t1)} - ${pct(m.t0)})`, ["--ramp" as string]: `${ramp}%` }}
                title={`${m.motor.name}: ${sec(m.t0)} to ${sec(m.t1)}, up to ${fmt(m.peak)} ${speedUnit(rot)}`}
                onPointerDown={(e) => e.stopPropagation()} onClick={() => p.onSelect(m.motor.id)}>
                <span className="ui-truncate">{m.motor.name}</span>
              </button>
            </div>
          );
        })}
        {p.collisions.length > 0 && (
          <div className="mo-tl-row mo-tl-clashes" aria-label={phrase("Collisions")}>
            {p.collisions.map((c, k) => <span key={k} className="mo-tl-clash" style={{ left: pct(c.from), width: `max(3px, calc(${pct(c.to)} - ${pct(c.from)}))` }} />)}
          </div>
        )}
        <span className="mo-tl-head" style={{ left: pct(p.time) }} aria-hidden="true" />
      </div>
    </div>
  );
}

function niceTicks(span: number): number[] {
  const step = [0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10, 20, 30, 60].find((s) => span / s <= 6) ?? 120;
  const out: number[] = [];
  for (let t = 0; t <= span + 1e-9; t += step) out.push(Math.round(t * 1000) / 1000);
  return out;
}

// ---------------------------------------------------------------- one motor's settings

function MotorEditor({ motor: m, study, joints, editReason, onChange }: { motor: Motor; study: MotionStudy; joints: StudyJoint[]; editReason: string | null; onChange: (patch: Partial<Motor>) => void }) {
  const j = joints.find((x) => x.id === m.mate);
  const rot = j?.rotation !== false;
  const off = !!editReason;
  const num = (label: string, field: "speed" | "accel" | "start" | "duration", unit: string, step: number) => (
    <>
      <span className="mo-label">{label}</span>
      <NumberInput size={24} aria-label={`${m.name} ${label.toLowerCase()}`} value={m[field]} unit={unit} step={step} min={field === "start" ? 0 : 0.001} disabled={off}
        onChange={() => undefined} onCommit={(_t, v) => v != null && Number.isFinite(v) && onChange({ [field]: v })} />
    </>
  );
  return (
    <div className="mo-editor" aria-label={`${m.name} settings`} role="group">
      <div className="mo-grid">
        <span className="mo-label">{phrase("Name")}</span>
        <InlineEdit value={m.name} ariaLabel="Motor name" readOnly={off} onCommit={(v) => { if (v.trim()) onChange({ name: v.trim() }); }} />
        <span className="mo-label">{phrase("Joint")}</span>
        <Select size={24} aria-label={`${m.name} joint`} value={m.mate} disabled={off} options={joints.map((x) => ({ value: x.id, label: `${x.name} (${x.rotation ? "revolute" : "slider"})` }))}
          onValueChange={(v) => onChange({ mate: v })} />
        <span className="mo-label">{phrase("Direction")}</span>
        <Segmented size={24} aria-label={`${m.name} direction`} value={m.direction < 0 ? "-1" : "1"} disabled={off}
          options={[{ value: "1", label: rot ? "+ (counter-clockwise)" : "+ (along +Z)" }, { value: "-1", label: rot ? "− (clockwise)" : "− (along −Z)" }]}
          onValueChange={(v) => onChange({ direction: v === "-1" ? -1 : 1 })} />
        {num("Speed", "speed", speedUnit(rot), rot ? 10 : 10)}
        {num("Acceleration", "accel", rot ? "°/s²" : "mm/s²", 50)}
        <span className="mo-label">{phrase("Starts")}</span>
        <Select size={24} aria-label={`${m.name} starts`} value={m.after ?? ""} disabled={off}
          options={[{ value: "", label: "At the study's start" }, ...study.motors.filter((x) => x.id !== m.id).map((x) => ({ value: x.id, label: `After ${x.name}` }))]}
          onValueChange={(v) => onChange({ after: v || undefined })} />
        {num(m.after ? "Delay" : "Start", "start", "s", 0.1)}
        {num("Duration", "duration", "s", 0.1)}
        <span className="mo-label">{phrase("Rated")}</span>
        <NumberInput size={24} aria-label={`${m.name} rated ${rot ? "torque" : "force"}`} value={m.rated ?? ""} unit={torqueUnit(rot)} step={0.1} min={0} disabled={off} placeholder="none"
          onChange={() => undefined} onCommit={(t, v) => (t.trim() === "" ? onChange({ rated: undefined }) : v != null && v > 0 && onChange({ rated: v }))} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- results

function Results({ summary: r, live, stale, saved, nameOf, onJump, ms }: { summary: StudySummary; live: boolean; stale: boolean; saved: boolean; nameOf: (id: string) => string; onJump: (t: number) => void; ms: number | null }) {
  const over = r.motors.filter((m) => m.over_rated);
  return (
    <section className="mo-results" aria-label={phrase("Results")}>
      <div className="mo-cycle" data-cycle-time={Math.round(r.cycle_time * 1000) / 1000}>
        <span className="mo-label">{phrase("Cycle time")}</span>
        <span className="mo-cycle-value num">{sec(r.cycle_time)}</span>
        {over.length > 0 && <Badge size="sm" tone="danger" icon={AlertTriangle}>{over.length === 1 ? "1 motor over its rating" : `${over.length} motors over their rating`}</Badge>}
      </div>
      {stale && <p className="mo-note mo-warn" role="status">{phrase("The assembly or the study changed since this run: run it again.")}</p>}
      {saved && <p className="mo-note">{phrase("Saved results")}{r.ran_at ? ` from ${new Date(r.ran_at).toLocaleString()}` : ""}. Run again to play the motion.</p>}
      <Table className="mo-table" aria-label={phrase("Motor results")} flush>
        <thead>
          <tr><th scope="col">{phrase("Motor")}</th><th scope="col" className="num">{phrase("Peak torque")}</th><th scope="col" className="num">{phrase("Peak speed")}</th></tr>
        </thead>
        <tbody>
          {r.motors.map((m) => (
            <tr key={m.id} data-motor={m.id} data-over-rated={m.over_rated ? "true" : "false"} className={m.over_rated ? "is-over" : undefined}>
              <th scope="row" title={`${m.name} on ${m.joint}`}>
                <span className="mo-cell">
                  <span className="ui-truncate">{m.name}</span>
                  {m.over_rated && <Badge size="sm" tone="danger">{phrase("Over")}</Badge>}
                </span>
              </th>
              <td className="num" data-peak-torque={Math.round(m.peak_torque * 1e4) / 1e4}>
                <button type="button" className="mo-link" title={`At ${sec(m.peak_torque_at)} (gravity ${fmt(m.peak_gravity, 3)} ${torqueUnit(m.rotation)}); show it`} onClick={() => onJump(m.peak_torque_at)} disabled={!live}>
                  {fmt(Math.abs(m.peak_torque), 3)} {torqueUnit(m.rotation)}
                </button>
                <span className="mo-meta mo-sub">{m.rated != null ? `rated ${fmt(m.rated, 3)}` : "no rating"}</span>
              </td>
              <td className="num">
                <button type="button" className="mo-link" title={`At ${sec(m.peak_speed_at)}; show it`} onClick={() => onJump(m.peak_speed_at)} disabled={!live}>
                  {fmt(m.peak_speed, 1)} {speedUnit(m.rotation)}
                </button>
                <span className="mo-meta mo-sub">{phrase("at")} {sec(m.peak_speed_at)}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
      {r.joints.filter((j) => !j.driven).length > 0 && (
        <p className="mo-note">{phrase("Following:")} {r.joints.filter((j) => !j.driven).map((j) => `${j.name} up to ${fmt(j.peak_speed, 1)} ${speedUnit(j.rotation)}`).join(", ")}.</p>
      )}
      {r.collisions == null ? (
        <p className="mo-note">{phrase("Collisions were not checked.")}</p>
      ) : r.collisions.length ? (
        <ul className="list mo-clashes" aria-label={phrase("Collisions")} data-collisions={r.collisions.length}>
          {r.collisions.map((c, k) => (
            <li key={k} className="list-row mo-clash" data-collision={`${c.a}|${c.b}`} data-at={c.at}>
              <button type="button" className="mo-clash-main" onClick={() => onJump(c.at)} disabled={!live} title={phrase("Show the deepest moment")}>
                <Crosshair size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
                <span className="mo-clash-text">
                  <span className="ui-truncate">{nameOf(c.a)} ↔ {nameOf(c.b)}</span>
                  <span className="ui-truncate mo-meta">{c.from === c.to ? `At ${sec(c.from)}` : `${sec(c.from)} to ${sec(c.to)}`} · {c.depth.toFixed(2)} mm deep at {sec(c.at)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mo-note mo-ok" role="status">{phrase("No collisions at")} {r.collision_samples ?? r.samples} poses along the run.</p>
      )}
      {r.massless.length > 0 && <p className="mo-note">{phrase("No material, so no mass:")} {r.massless.slice(0, 6).join(", ")}{r.massless.length > 6 ? ` and ${r.massless.length - 6} more` : ""}.</p>}
      {r.warnings.map((w) => <p key={w} className="mo-note mo-warn">{w}</p>)}
      <details className="mo-formula">
        <summary>{phrase("How the torque is estimated")}</summary>
        <p>{r.formula}</p>
      </details>
      {live && <p className="mo-meta">{r.samples} samples at {r.rate} Hz{ms != null ? ` in ${(ms / 1000).toFixed(1)} s` : ""}.</p>}
    </section>
  );
}
