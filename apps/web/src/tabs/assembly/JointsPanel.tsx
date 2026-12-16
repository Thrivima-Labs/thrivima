/**
 * The Joints panel: every revolute, slider, cylindrical and pin-slot mate as
 * a live slider bounded by its limits (F23), and named poses saved in the
 * document ("Home", "Rest", "Ready"), with Go to and Play through them.
 * Every joint is on screen at once, not one at a time, because that is what
 * checking a robot's reach needs.
 *
 * Sliders preview while they move (the view only) and commit the pose once,
 * on release, as one undoable step.
 */
import { phrase } from "../../i18n";
import { Bookmark, BookmarkPlus, CircleAlert, LocateFixed, MoveUp, Pencil, Play, RefreshCw, RotateCcw, Ruler, Square, Trash2, TextCursorInput } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Button, Checkbox, Field, IconButton, InlineEdit, NumberInput, openContextMenuAt, Popover, Slider, Tooltip, type MenuItem } from "../../ui";
import { isMenuKey, menuPointFor, sectionedMenu } from "../menus";
import { offWhen } from "../offWhen";
import { directionText } from "./jointDirection";
import { mateKindInfo, type Mate } from "./model";

export interface JointView {
  mate: Mate;
  /** Degrees or mm. */
  value: number;
  rotation: boolean;
  min: number | null;
  max: number | null;
  atLimit: boolean;
  /** What the robot's own encoder reads at this joint's zero (deg or mm). */
  calibration?: number;
}

export interface Pose {
  id: string;
  name: string;
  /** Mate id → value (deg or mm). */
  values: Record<string, number>;
  order?: string;
}

export interface SimJointPeakInfo {
  peak_torque: number;
  rated_effort?: number;
  saturated: boolean;
  simTabId: string;
  stale?: boolean;
}

export interface JointsPanelProps {
  joints: JointView[];
  poses: Pose[];
  editReason: string | null;
  /** The pose being animated to, or "*" while playing through all. */
  playing: string | null;
  onDrive: (mate: string, value: number) => void;
  onCommit: () => void;
  onEditLimits: (mate: string) => void;
  onSavePose: () => void;
  onGoTo: (pose: Pose) => void;
  onPlayAll: () => void;
  onStop: () => void;
  onUpdatePose: (pose: Pose) => void;
  onRenamePose: (pose: Pose, name: string) => void;
  onDeletePose: (pose: Pose) => void;
  /** A pose just saved: its name opens for typing. */
  startRename?: string | null;
  onRenameStarted?: () => void;
  /** Joints a pose names that no longer exist, by pose. */
  missing: (pose: Pose) => number;
  /** Makes the current pose these joints' zero (nothing moves; limits stay around the new zero). */
  onSetZero?: (mates: string[]) => void;
  /** Sets a joint's calibration offset. */
  onCalibration?: (mate: string, value: number) => void;
  /** More of a joint's menu (R7-J: what it drives in a teleoperation pairing). */
  menuExtra?: (j: JointView) => MenuItem[];
  /** Under the joints: the cams' readouts (camJoints.tsx). */
  extra?: ReactNode;
  /** Dragging a joint lets the others move as the mates allow (reach_pose) instead of holding them (drive_mate). */
  freeOthers?: boolean;
  onFreeOthers?: (free: boolean) => void;
  /** Sweep the joint both ways and say how far it goes before the mechanism jams (find_joint_limits). */
  onFindLimits?: (j: JointView) => void;
  /** Simulated peak joint torques keyed by mate id or name, from a linked Simulation tab. */
  simJointPeaks?: Record<string, SimJointPeakInfo>;
  /** Open the linked Simulation tab when a joint's torque badge is clicked. */
  onOpenSim?: (simTabId: string) => void;
}

/** The range a slider covers: the limits, else a turn or ±100 mm. */
export function jointRange(j: Pick<JointView, "rotation" | "min" | "max">): [number, number] {
  return [j.min ?? (j.rotation ? -180 : -100), j.max ?? (j.rotation ? 180 : 100)];
}

/** "−110° to 110°", "no limits". */
export function limitText(j: Pick<JointView, "rotation" | "min" | "max">): string {
  const u = j.rotation ? "°" : " mm";
  const f = (v: number) => `${v < 0 ? "−" : ""}${Math.abs(Math.round(v * 10) / 10)}${u}`;
  if (j.min == null && j.max == null) return "No limits";
  if (j.min == null) return `Up to ${f(j.max!)}`;
  if (j.max == null) return `From ${f(j.min)}`;
  return `${f(j.min)} to ${f(j.max)}`;
}

/** A joint's zero and calibration: make the current pose its zero, and what the real robot reads there. */
function ZeroPopover({ j, editReason, onSetZero, onCalibration }: { j: JointView; editReason: string | null; onSetZero: (m: string[]) => void; onCalibration: (m: string, v: number) => void }) {
  const [open, setOpen] = useState(false);
  const unit = j.rotation ? "°" : "mm";
  return (
    <Popover open={open} onOpenChange={setOpen} label={`Zero and calibration of ${j.mate.name}`} className="dt-zero"
      trigger={<IconButton className="dt-row-action" size={24} icon={LocateFixed} label={`Zero and calibration of ${j.mate.name}`} pressed={open} {...offWhen(editReason)} />}>
      <div className="dt-zero-body">
        <h3 className="dt-insert-title">{j.mate.name}: zero and calibration</h3>
        <p className="dt-links-note">{phrase("The joint reads")} {fmtValue(j.value, unit)} now. Making this pose its zero moves nothing; its limits stay as numbers around the new zero, the way a calibrated robot's are.</p>
        <Button size="sm" variant="secondary" icon={LocateFixed} {...offWhen(editReason ?? (Math.abs(j.value) < 1e-6 ? "This pose is already the zero" : null))}
          onClick={() => (onSetZero([j.mate.id]), setOpen(false))}>{phrase("Set this pose as zero")}</Button>
        <Field label="Calibration offset" hint="What the robot's own encoder reads at this zero; added to exported trajectories">
          <NumberInput size={28} aria-label={`Calibration offset of ${j.mate.name}`} value={j.calibration ?? 0} unit={unit} step={j.rotation ? 1 : 0.5} disabled={!!editReason}
            onChange={() => undefined} onCommit={(_t, v) => v != null && Number.isFinite(v) && onCalibration(j.mate.id, v)} />
        </Field>
      </div>
    </Popover>
  );
}

const fmtValue = (v: number, unit: string) => `${v < 0 ? "−" : ""}${Math.abs(Math.round(v * 10) / 10)}${unit === "°" ? "°" : ` ${unit}`}`;

export function JointsPanel(p: JointsPanelProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  useEffect(() => {
    if (!p.startRename) return;
    setRenaming(p.startRename);
    p.onRenameStarted?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.startRename]);
  const poseMenu = (pose: Pose): MenuItem[] =>
    sectionedMenu(
      [{ label: "Go to this pose", icon: Play, onSelect: () => p.onGoTo(pose), ...offWhen(p.editReason) }],
      [
        { label: "Update to the current pose", icon: RefreshCw, onSelect: () => p.onUpdatePose(pose), ...offWhen(p.editReason) },
        { label: "Rename", icon: TextCursorInput, shortcut: "F2", onSelect: () => setRenaming(pose.id), ...offWhen(p.editReason) },
      ],
      [{ label: "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: () => p.onDeletePose(pose), ...offWhen(p.editReason) }],
    );
  if (!p.joints.length) {
    return (
      <div className="dt-joints">
        <p className="dt-panel-note">
          {phrase("No joints yet. Add a revolute or slider mate (Add mate, or right-click a round edge) and it shows here as a slider. Group the parts of each link first, so a joint moves the whole link.")}
        </p>
      </div>
    );
  }
  const jointMenu = (j: JointView): MenuItem[] => sectionedMenu(
    [{ label: "Set this pose as zero", icon: LocateFixed, onSelect: () => p.onSetZero?.([j.mate.id]), ...offWhen(p.editReason ?? (Math.abs(j.value) < 1e-6 ? "This pose is already the zero" : null)) }],
    [
      { label: "Edit limits", icon: Pencil, onSelect: () => p.onEditLimits(j.mate.id), ...offWhen(p.editReason) },
      ...(p.onFindLimits ? [{ label: "Find usable range", icon: Ruler, onSelect: () => p.onFindLimits!(j), ...offWhen(p.playing ? "A pose is playing" : null) }] : []),
    ],
    p.menuExtra?.(j) ?? [],
  );
  const nonZero = p.joints.filter((j) => Math.abs(j.value) >= 1e-6);
  return (
    <div className="dt-joints">
      {p.onSetZero && (
        <div className="dt-poses-head">
          <h4 className="dt-poses-title">{phrase("Joints")}</h4>
          <Button size="sm" variant="ghost" icon={LocateFixed} {...offWhen(p.editReason ?? (nonZero.length ? null : "Every joint reads 0 already") ?? (p.playing ? "A pose is playing" : null))}
            onClick={() => p.onSetZero?.(nonZero.map((j) => j.mate.id))}>{phrase("Zero all here")}</Button>
        </div>
      )}
      {p.onFreeOthers && (
        <Tooltip content="On: a dragged joint takes the others along as the mates allow (a four-bar, a gripper). Off: the joints you do not drag hold still.">
          <div className="dt-joints-mode">
            <Checkbox checked={!!p.freeOthers} onCheckedChange={(v) => p.onFreeOthers!(v)} label="Let other joints move" />
          </div>
        </Tooltip>
      )}
      <ul className="list dt-list dt-joint-list" aria-label={phrase("Joints")}>
        {p.joints.map((j) => {
          const [lo, hi] = jointRange(j);
          const Icon = mateKindInfo(j.mate.kind).icon;
          const unit = j.rotation ? "°" : "mm";
          const label = `${j.mate.name} ${j.rotation ? "angle" : "position"}`;
          const dir = directionText(j.rotation);
          const dirId = `dt-joint-dir-${j.mate.id}`;
          const simPeak = p.simJointPeaks?.[j.mate.id] ?? p.simJointPeaks?.[j.mate.name];
          return (
            <li key={j.mate.id} className={`dt-joint${j.atLimit ? " is-at-limit" : ""}`} data-joint={j.mate.id} data-value={Math.round(j.value * 100) / 100}
              data-calibration={j.calibration ?? undefined}
              onContextMenu={(e) => {
                if ((e.target as HTMLElement).closest("input")) return;
                e.preventDefault();
                openContextMenuAt(e.clientX, e.clientY, jointMenu(j));
              }}
              onKeyDown={(e) => {
                if (isMenuKey(e) && !(e.target as HTMLElement).closest("input")) {
                  e.preventDefault();
                  const at = menuPointFor(e.target as HTMLElement);
                  openContextMenuAt(at.x, at.y, jointMenu(j));
                }
              }}>
              <div className="dt-joint-head">
                <Icon size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                <span className="ui-truncate dt-joint-name">{j.mate.name}</span>
                {j.atLimit && (
                  <Tooltip content="This joint is at one of its limits">
                    <span className="dt-joint-limit-flag"><CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />{phrase("At limit")}</span>
                  </Tooltip>
                )}
                {simPeak && (
                  <Tooltip
                    content={
                      simPeak.saturated
                        ? `Simulated peak torque saturated: ${simPeak.peak_torque.toFixed(1)} N·m${simPeak.rated_effort != null ? ` / ${simPeak.rated_effort.toFixed(1)} N·m` : ""}. Click to open Simulation.`
                        : `Simulated peak torque: ${simPeak.peak_torque.toFixed(1)} N·m${simPeak.rated_effort != null ? ` / ${simPeak.rated_effort.toFixed(1)} N·m` : ""}${simPeak.stale ? " (CAD changed)" : ""}. Click to open Simulation.`
                    }
                  >
                    <button
                      type="button"
                      className={`dt-joint-sim-badge num${simPeak.saturated ? " is-saturated" : simPeak.stale ? " is-stale" : ""}`}
                      onClick={() => p.onOpenSim?.(simPeak.simTabId)}
                    >
                      {simPeak.saturated ? `Sat! ${simPeak.peak_torque.toFixed(1)} N·m` : `${simPeak.peak_torque.toFixed(1)} N·m`}
                    </button>
                  </Tooltip>
                )}
                {p.onSetZero && p.onCalibration && <ZeroPopover j={j} editReason={p.editReason} onSetZero={p.onSetZero} onCalibration={p.onCalibration} />}
                <IconButton className="dt-row-action" size={24} icon={Pencil} label={`Edit the limits of ${j.mate.name}`} {...offWhen(p.editReason)} onClick={() => p.onEditLimits(j.mate.id)} />
              </div>
              <div className="dt-joint-drive">
                <Slider aria-label={label} aria-describedby={dirId} min={lo} max={hi} step={j.rotation ? 0.5 : 0.1} value={Math.max(lo, Math.min(hi, j.value))} disabled={!!p.editReason || !!p.playing}
                  onValueChange={(v) => p.onDrive(j.mate.id, v)} onValueCommit={() => p.onCommit()} />
                <NumberInput size={24} aria-label={label} className="dt-drive-value" value={Math.round(j.value * 10) / 10} unit={unit} step={j.rotation ? 5 : 1}
                  min={j.min ?? undefined} max={j.max ?? undefined} disabled={!!p.editReason || !!p.playing}
                  onChange={() => undefined}
                  onCommit={(_t, v) => {
                    if (v == null || !Number.isFinite(v)) return;
                    p.onDrive(j.mate.id, Math.max(lo, Math.min(hi, v)));
                    p.onCommit();
                  }} />
              </div>
              <div className="dt-joint-foot">
                <span className="dt-joint-range">{limitText(j)}{j.calibration ? ` · reads ${fmtValue(j.calibration, j.rotation ? "°" : "mm")} at zero` : ""}</span>
                {/* Which way is positive (R5F-29); the slider's description reads the full sentence. */}
                <span className="dt-joint-dir" data-direction={j.rotation ? "ccw" : "plus-z"}>
                  {j.rotation ? <RotateCcw size={12} strokeWidth={2} absoluteStrokeWidth aria-hidden="true" /> : <MoveUp size={12} strokeWidth={2} absoluteStrokeWidth aria-hidden="true" />}
                  {dir.short}
                  <span id={dirId} className="ui-sr-only">{dir.long}</span>
                </span>
              </div>
            </li>
          );
        })}
      </ul>
      {p.extra}
      <div className="dt-poses">
        <div className="dt-poses-head">
          <h4 className="dt-poses-title">{phrase("Poses")}</h4>
          <div className="dt-poses-actions">
            {p.playing ? (
              <Button size="sm" variant="secondary" icon={Square} onClick={p.onStop}>{phrase("Stop")}</Button>
            ) : (
              <Button size="sm" variant="ghost" icon={Play} {...offWhen(p.editReason ?? (p.poses.length < 2 ? "Save two poses to play through them" : null))} onClick={p.onPlayAll}>{phrase("Play all")}</Button>
            )}
            <Button size="sm" variant="secondary" icon={BookmarkPlus} {...offWhen(p.editReason)} onClick={p.onSavePose}>{phrase("Save pose")}</Button>
          </div>
        </div>
        {!p.poses.length && <p className="dt-panel-note">{phrase("Save the joints' values as a named pose (Home, Rest, Ready…) to come back to it, or to animate between poses.")}</p>}
        <ul className="list dt-list" aria-label={phrase("Poses")}>
          {p.poses.map((pose) => {
            const gone = p.missing(pose);
            return (
              <li key={pose.id} className={`list-row dt-row dt-pose${p.playing === pose.id ? " is-selected" : ""}`} data-pose-id={pose.id}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openContextMenuAt(e.clientX, e.clientY, poseMenu(pose));
                }}>
                {renaming === pose.id ? (
                  <InlineEdit className="dt-grow" value={pose.name} ariaLabel="Pose name" editing onEditingChange={(on) => !on && setRenaming(null)}
                    onCommit={(v) => { p.onRenamePose(pose, v); setRenaming(null); }} />
                ) : (
                  <button type="button" className="dt-row-main" title={p.editReason ?? `Moves the joints to ${pose.name}`} disabled={!!p.playing || !!p.editReason}
                    onClick={() => p.onGoTo(pose)} onDoubleClick={() => !p.editReason && setRenaming(pose.id)}
                    onKeyDown={(e) => {
                      if (isMenuKey(e)) {
                        e.preventDefault();
                        const at = menuPointFor(e.currentTarget);
                        openContextMenuAt(at.x, at.y, poseMenu(pose));
                      } else if (e.key === "F2" && !p.editReason) {
                        e.preventDefault();
                        setRenaming(pose.id);
                      } else if ((e.key === "Delete" || e.key === "Backspace") && !p.editReason) {
                        e.preventDefault();
                        p.onDeletePose(pose);
                      }
                    }}>
                    <Bookmark size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" className="dt-row-glyph" />
                    <span className="ui-truncate">{pose.name}</span>
                    <span className="dt-meta">{gone ? `${gone} joint${gone === 1 ? "" : "s"} gone` : `${Object.keys(pose.values).length} joint${Object.keys(pose.values).length === 1 ? "" : "s"}`}</span>
                  </button>
                )}
                <IconButton className="dt-row-action" size={24} icon={Play} label={`Go to ${pose.name}`} {...offWhen(p.editReason ?? (p.playing ? "A pose is playing" : null))} onClick={() => p.onGoTo(pose)} />
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
