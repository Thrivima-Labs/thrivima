/**
 * Floating on-canvas subtitle & transport card during Feature Tree Replay.
 * Displays the current step's engineering explanation (synchronized with TTS
 * narration and smart camera framing) plus Prev / Play-Pause / Next, Voice,
 * Smart Camera, Speed, and Re-center controls.
 */
import { phrase } from "../i18n";
import { Focus, Pause, Play, SkipBack, SkipForward, Video, VideoOff, Volume2, VolumeX, X } from "lucide-react";
import { Badge, IconButton, ProgressBar } from "../ui";
import type { ReplayStepExplanation } from "./replayExplain";
import type { SpeechEngine } from "./replaySpeech";

export interface ReplayOverlayProps {
  index: number;
  total: number;
  playing: boolean;
  speaking: boolean;
  engine: SpeechEngine;
  voiceLabel?: string;
  voiceHint?: string | null;
  voiceOn: boolean;
  cameraOn: boolean;
  userMovedCamera: boolean;
  speed: number;
  explanation: ReplayStepExplanation;
  onPlayPause: () => void;
  onPrev: () => void;
  onNext: () => void;
  onToggleVoice: () => void;
  onToggleCamera: () => void;
  onCycleSpeed: () => void;
  onRecenter: () => void;
  onStop: () => void;
}

export function ReplayOverlay(p: ReplayOverlayProps) {
  const stepLabel = p.index < 0 ? "Intro" : `Step ${p.index + 1} / ${p.total}`;
  return (
    <div className="ps-replay-card" role="region" aria-label={phrase("Design walkthrough replay")}>
      <div className="ps-replay-card-head">
        <span className="ps-replay-card-step num">{stepLabel}</span>
        <strong className="ps-replay-card-title">{p.explanation.title}</strong>
        <Badge size="sm" tone={p.explanation.stageId === "cut" ? "warning" : p.explanation.stageId === "finish" ? "accent" : "neutral"}>
          {p.explanation.stageLabel}
        </Badge>
        {p.voiceOn && p.speaking && (
          <span className="ps-replay-speaking" aria-label={phrase("Speaking explanation")} title={p.voiceHint ?? undefined}>
            <span className="ps-replay-eq" aria-hidden="true"><i /><i /><i /></span>
            <span>{p.voiceLabel || (p.engine === "gemini" ? "Gemini" : p.engine === "eleven" ? "ElevenLabs" : "Browser voice")}</span>
          </span>
        )}
        <div className="ps-replay-card-spacer" />
        <IconButton size={24} icon={X} label="End replay" onClick={p.onStop} />
      </div>

      <p className="ps-replay-card-caption" aria-live="polite">
        {p.explanation.caption}
      </p>

      <ProgressBar value={Math.max(0, p.index + 1)} max={Math.max(1, p.total)} label="Design replay progress" />

      <div className="ps-replay-card-controls">
        <div className="ps-replay-transport">
          <IconButton size={24} icon={SkipBack} label="Previous feature" disabled={p.index <= -1} disabledReason="Already at the start" onClick={p.onPrev} />
          <IconButton size={24} icon={p.playing ? Pause : Play} label={p.playing ? "Pause replay" : "Resume replay"} onClick={p.onPlayPause} />
          <IconButton size={24} icon={SkipForward} label="Next feature" disabled={p.index >= p.total - 1} disabledReason="Already at the last feature" onClick={p.onNext} />
        </div>

        <div className="ps-replay-toggles">
          <button type="button" className="ps-replay-speed" title={phrase("Change walkthrough speed")} onClick={p.onCycleSpeed}>
            {/* check-ui-allow glyph-icon: "1.5×" is the speed, written as text */}
            {p.speed}×
          </button>
          <IconButton
            size={24}
            icon={p.voiceOn ? Volume2 : VolumeX}
            label={p.voiceOn ? "Mute voice narration" : "Turn on voice narration"}
            pressed={p.voiceOn}
            onClick={p.onToggleVoice}
          />
          <IconButton
            size={24}
            icon={p.cameraOn ? Video : VideoOff}
            label={p.cameraOn ? "Turn off smart camera movement" : "Turn on smart camera movement"}
            pressed={p.cameraOn}
            onClick={p.onToggleCamera}
          />
          {p.cameraOn && p.userMovedCamera && (
            <button type="button" className="ps-replay-recenter" onClick={p.onRecenter}>
              <Focus size={13} aria-hidden="true" />
              <span>{phrase("Re-focus")}</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
