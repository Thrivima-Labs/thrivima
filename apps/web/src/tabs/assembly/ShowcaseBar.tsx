/**
 * Floating "Try It" interactive showcase bar shown at the bottom of an Assembly
 * canvas whenever Showcase stage ("studio" or "desk") is active.
 *
 * Surfaces saved poses, saved animations, explode/assemble toggle, continuous
 * turntable spin, and 1-click stage switching — without touching CAD mode.
 */
import { Box, Layers, Pause, Play, RotateCw, Sparkles } from "lucide-react";
import type { StageMode } from "../../viewport/showcaseStage";
import "./showcaseBar.css";

export interface ShowcaseBarProps {
  stageMode: StageMode;
  onStageMode: (m: StageMode) => void;
  poses: { id: string; name: string }[];
  animations: { id: string; name: string }[];
  posePlaying: boolean;
  activeAnimId: string | null;
  hasExplode: boolean;
  exploded: boolean;
  turntable: boolean;
  onPose: (id: string) => void;
  onPlayAnimation: (id: string) => void;
  onStopPlayback: () => void;
  onToggleExplode: () => void;
  onToggleTurntable: () => void;
}

export function ShowcaseBar({
  stageMode,
  onStageMode,
  poses,
  animations,
  posePlaying,
  activeAnimId,
  hasExplode,
  exploded,
  turntable,
  onPose,
  onPlayAnimation,
  onStopPlayback,
  onToggleExplode,
  onToggleTurntable,
}: ShowcaseBarProps) {
  if (stageMode === "cad") return null;
  const playing = posePlaying || activeAnimId !== null;

  return (
    <div className="showcase-bar" role="toolbar" aria-label="Interactive showcase controls" data-island-avoid>
      {poses.slice(0, 4).map((p) => (
        <button
          key={p.id}
          type="button"
          className="showcase-pill"
          onClick={() => onPose(p.id)}
          title={`Move assembly to pose "${p.name}"`}
        >
          {p.name}
        </button>
      ))}

      {animations.slice(0, 3).map((a) => {
        const isThis = activeAnimId === a.id;
        return (
          <button
            key={a.id}
            type="button"
            className={`showcase-pill${isThis ? " is-active" : ""}`}
            onClick={() => (isThis ? onStopPlayback() : onPlayAnimation(a.id))}
            title={isThis ? `Stop "${a.name}"` : `Play "${a.name}"`}
          >
            {isThis ? <Pause size={13} /> : <Play size={13} />}
            <span>{a.name}</span>
          </button>
        );
      })}

      {hasExplode && (
        <button
          type="button"
          className={`showcase-pill${exploded ? " is-active" : ""}`}
          onClick={onToggleExplode}
          title={exploded ? "Reassemble exploded view" : "See inside (exploded view)"}
        >
          <Layers size={13} />
          <span>{exploded ? "Assemble" : "See inside"}</span>
        </button>
      )}

      {playing && (
        <button
          type="button"
          className="showcase-pill is-stop"
          onClick={onStopPlayback}
          title="Stop playback"
        >
          <Pause size={13} />
          <span>Stop</span>
        </button>
      )}

      {(poses.length > 0 || animations.length > 0 || hasExplode) && <span className="showcase-sep" aria-hidden="true" />}

      <button
        type="button"
        className={`showcase-pill${turntable ? " is-active" : ""}`}
        onClick={onToggleTurntable}
        title={turntable ? "Stop turntable rotation" : "Slowly rotate around model"}
      >
        <RotateCw size={13} />
        <span>Rotate</span>
      </button>

      <button
        type="button"
        className="showcase-pill"
        onClick={() => window.dispatchEvent(new CustomEvent("graphicad:open-scene-dialog"))}
        title="Customize scene, choose a preset, or let AI match the best scene to this model"
      >
        <Sparkles size={13} />
        <span>Scene</span>
      </button>

      <button
        type="button"
        className="showcase-pill is-exit"
        onClick={() => onStageMode("cad")}
        title="Return to CAD engineering mode"
      >
        <Box size={13} />
        <span>CAD</span>
      </button>
    </div>
  );
}
