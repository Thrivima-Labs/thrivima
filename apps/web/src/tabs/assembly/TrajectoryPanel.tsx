/**
 * Trajectory: a timeline of keyframes between poses, played in joint space
 * under a speed limit, checked for collisions along the way and exported for
 * LeRobot or ROS to replay (trajectory.ts). Modelled on Fusion 360's motion
 * study (keyframes on a timeline) with a robot's speed limit instead of
 * fixed step times, and a collision check along the motion.
 *
 * Keyframes are captured from the joints as they stand (drag the tool with
 * IK, use the sliders or go to a saved pose) or added from a saved pose.
 */
import { phrase } from "../../i18n";
import { ArrowDown, ArrowUp, Crosshair, Download, Film, Play, Plus, ShieldAlert, Square, Trash2 } from "lucide-react";
import { Button, FloatingPanel, IconButton, NumberInput, Select, Slider, Spinner, openContextMenuAt, type MenuItem } from "../../ui";
import { isMenuKey, menuPointFor, sectionedMenu } from "../menus";
import { offWhen } from "../offWhen";
import type { MotionClash } from "./clashPairs";
import type { Pose } from "./JointsPanel";
import type { Keyframe, Timeline, Trajectory } from "./trajectory";

export interface TrajectoryPanelProps {
  traj: Trajectory | null;
  timeline: Timeline | null;
  poses: Pose[];
  /** Playback time (s). */
  time: number;
  playing: boolean;
  editReason: string | null;
  /** Why there is nothing to make a trajectory of (no joints). */
  emptyReason: string | null;
  check: { busy: string | null; clashes: MotionClash[] | null; samples: number; ms: number | null; error: string | null } | null;
  nameOf: (id: string) => string;
  onCreate: () => void;
  onAddCurrent: () => void;
  onAddPose: (pose: Pose) => void;
  onRemove: (k: Keyframe) => void;
  onMove: (k: Keyframe, dir: -1 | 1) => void;
  onHold: (k: Keyframe, seconds: number) => void;
  onGoTo: (k: Keyframe) => void;
  onSpeed: (degPerS: number) => void;
  onScrub: (t: number) => void;
  onPlay: () => void;
  onStop: () => void;
  onCheck: () => void;
  onPickClash: (c: MotionClash) => void;
  onExport: (format: "csv" | "json") => void;
  onClose: () => void;
}

const sec = (t: number) => `${t.toFixed(t < 10 ? 2 : 1)} s`;

export function TrajectoryPanel(p: TrajectoryPanelProps) {
  const tl = p.timeline;
  const keys = p.traj?.keyframes ?? [];
  const exportReason = keys.length < 2 ? "Add two keyframes or more first" : null;
  const sampled = p.traj?.timing === "sampled";
  const sampledReason = sampled ? "Recorded motion uses fixed timestamps" : null;
  const keyMenu = (k: Keyframe, i: number): MenuItem[] => sectionedMenu(
    [{ label: "Go to this keyframe", icon: Play, onSelect: () => p.onGoTo(k) }],
    [
      { label: "Move earlier", icon: ArrowUp, onSelect: () => p.onMove(k, -1), ...offWhen(p.editReason ?? sampledReason ?? (i === 0 ? "It is the first keyframe" : null)) },
      { label: "Move later", icon: ArrowDown, onSelect: () => p.onMove(k, 1), ...offWhen(p.editReason ?? sampledReason ?? (i === keys.length - 1 ? "It is the last keyframe" : null)) },
    ],
    [{ label: "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: () => p.onRemove(k), ...offWhen(p.editReason) }],
  );
  return (
    <FloatingPanel title={phrase("Trajectory")} icon={Film} persistKey="assembly.trajectory" className="dt-trajectory" width={360} onDone={p.onClose} onCancel={p.onClose}>
      <div className="dt-links-body">
        {p.emptyReason ? (
          <p className="dt-links-note">{p.emptyReason}</p>
        ) : !p.traj ? (
          <>
            <p className="dt-links-note">{phrase("A trajectory moves the robot through keyframes in joint space, no joint faster than its speed limit. Check it for collisions, then export it for LeRobot or ROS.")}</p>
            <Button variant="primary" icon={Plus} {...offWhen(p.editReason)} onClick={p.onCreate}>{phrase("New trajectory from the current pose")}</Button>
          </>
        ) : (
          <>
            {!sampled && (
              <div className="dt-traj-row">
                <span className="dt-grow dt-links-note">{phrase("Speed limit")}</span>
                <NumberInput size={24} aria-label={phrase("Speed limit")} className="dt-traj-speed" value={p.traj.speed} unit="°/s" step={10} min={1} max={2000} disabled={!!p.editReason}
                  onChange={() => undefined} onCommit={(_t, v) => v != null && v > 0 && p.onSpeed(v)} />
              </div>
            )}
            <ol className="list dt-list dt-keyframes" aria-label={phrase("Keyframes")}>
              {keys.map((k, i) => (
                <li key={k.id} className="list-row dt-row dt-keyframe" data-keyframe={i}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openContextMenuAt(e.clientX, e.clientY, keyMenu(k, i));
                  }}>
                  <button type="button" className="dt-row-main" title={phrase("Moves the joints to this keyframe")} onClick={() => p.onGoTo(k)}
                    onKeyDown={(e) => {
                      if (isMenuKey(e)) {
                        e.preventDefault();
                        const at = menuPointFor(e.currentTarget);
                        openContextMenuAt(at.x, at.y, keyMenu(k, i));
                      } else if ((e.key === "Delete" || e.key === "Backspace") && !p.editReason) {
                        e.preventDefault();
                        p.onRemove(k);
                      }
                    }}>
                    <span className="dt-keyframe-index num" aria-hidden="true">{i + 1}</span>
                    <span className="ui-truncate">{k.pose ? p.poses.find((x) => x.id === k.pose)?.name ?? "Pose" : `Keyframe ${i + 1}`}</span>
                    <span className="dt-meta num">{tl ? sec(tl.times[i] ?? 0) : ""}</span>
                  </button>
                  {!sampled && (
                    <NumberInput size={24} aria-label={`Hold at keyframe ${i + 1}`} className="dt-traj-hold" value={k.hold ?? 0} unit="s" step={0.5} min={0} max={60}
                      disabled={!!p.editReason} onChange={() => undefined} onCommit={(_t, v) => v != null && v >= 0 && p.onHold(k, v)} />
                  )}
                  <IconButton className="dt-row-action" size={24} icon={Trash2} label={`Delete keyframe ${i + 1}`} {...offWhen(p.editReason)} onClick={() => p.onRemove(k)} />
                </li>
              ))}
            </ol>
            <div className="dt-traj-row">
              <Button size="sm" variant="secondary" icon={Plus} {...offWhen(p.editReason)} onClick={p.onAddCurrent}>{phrase("Add current pose")}</Button>
              {p.poses.length > 0 && (
                <Select size={24} aria-label={phrase("Add a saved pose")} placeholder={phrase("Add a saved pose")} value={undefined} disabled={!!p.editReason}
                  options={p.poses.map((x) => ({ value: x.id, label: x.name }))} onValueChange={(id) => {
                    const pose = p.poses.find((x) => x.id === id);
                    if (pose) p.onAddPose(pose);
                  }} />
              )}
            </div>
            <div className="dt-traj-scrub">
              {p.playing ? (
                <IconButton size={28} icon={Square} label="Stop" onClick={p.onStop} />
              ) : (
                <IconButton size={28} icon={Play} label="Play the trajectory" {...offWhen(exportReason)} onClick={p.onPlay} />
              )}
              <Slider aria-label={phrase("Trajectory time")} min={0} max={Math.max(0.01, tl?.duration ?? 0)} step={0.01} value={Math.min(p.time, tl?.duration ?? 0)} disabled={!tl?.duration}
                onValueChange={p.onScrub} formatValue={(v) => sec(v)} />
              <span className="dt-meta num dt-traj-time" data-time={Math.round(p.time * 100) / 100}>{sec(p.time)} / {sec(tl?.duration ?? 0)}</span>
            </div>
            <div className="dt-traj-row">
              <Button size="sm" variant="secondary" icon={ShieldAlert} {...offWhen(exportReason ?? (p.check?.busy ? "Checking…" : null))} onClick={p.onCheck}>{phrase("Check collisions")}</Button>
              <span className="dt-grow" />
              <Button size="sm" variant="ghost" icon={Download} {...offWhen(exportReason)} onClick={() => p.onExport("csv")}>CSV</Button>
              <Button size="sm" variant="ghost" icon={Download} {...offWhen(exportReason)} onClick={() => p.onExport("json")}>JSON</Button>
            </div>
            {p.check?.busy && <p className="dt-links-note" role="status"><Spinner size={16} /> {p.check.busy}</p>}
            {p.check?.error && <p className="dt-links-note dt-links-error" role="alert">{p.check.error}</p>}
            {p.check?.clashes && !p.check.busy && (
              p.check.clashes.length ? (
                <ul className="list dt-list dt-clash-list" aria-label={phrase("Collisions along the trajectory")} data-clashes={p.check.clashes.length}>
                  {p.check.clashes.map((c) => (
                    <li key={`${c.a}|${c.b}`} className="list-row dt-row dt-clash" data-clash={`${c.a}|${c.b}`}>
                      <button type="button" className="dt-row-main dt-mate-row" onClick={() => p.onPickClash(c)} title={phrase("Shows the robot where this pair clashes most")}>
                        <Crosshair size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                        <span className="dt-mate-text">
                          <span className="ui-truncate dt-mate-name">{p.nameOf(c.a)} ↔ {p.nameOf(c.b)}</span>
                          <span className="ui-truncate dt-mate-parts">{c.from === c.to ? `At ${sec(c.from)}` : `${sec(c.from)} to ${sec(c.to)}`} · {c.depth.toFixed(2)} mm deep</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="dt-links-note dt-clash-none" role="status">{phrase("No collisions at")} {p.check.samples} poses along the trajectory{p.check.ms != null ? ` (checked in ${(p.check.ms / 1000).toFixed(1)} s)` : ""}.</p>
              )
            )}
          </>
        )}
      </div>
    </FloatingPanel>
  );
}
