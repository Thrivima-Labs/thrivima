/**
 * The Talk button on the 3D view: one click opens the Assistant and starts a
 * voice conversation; while it runs the button says so (and that drawing on
 * the model points at things), and a click ends it. It also owns push to
 * talk for the view it sits on: holding the key (Space unless rebound)
 * listens, letting go ends the turn.
 */
import { phrase } from "../../i18n";
import { Mic, PhoneOff } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button, useDock } from "../../ui";
import { detectPlatform } from "../../ui/commands/keys";
import { useCompact } from "../../ui/lib/media";
import { requestPushToTalk, requestVoice, requestVoiceStop, subscribeVoiceStatus, voiceIsOn, voiceStatus } from "./launch";
import { holdToTalkText, openTalkSurface, pttBlocked, pttKeyDown, pttKeyUp, usePushToTalk } from "./pushToTalk";
import "./launcher.css";

const LABEL: Partial<Record<ReturnType<typeof voiceStatus>, string>> = {
  connecting: "Connecting…",
  listening: "Listening: speak, or draw on the model",
  working: "Working…",
  speaking: "Speaking…",
  muted: "Microphone muted",
};

/** `drawing`: the view lets the user draw on the model to point (a Component); off in other tabs. `ptt`: claim Space push-to-talk (off where Space edits cells or plays CAM). */
export function VoiceLauncher({ drawing = true, ptt: pttAllowed = true }: { drawing?: boolean; ptt?: boolean } = {}) {
  const dock = useDock();
  // Phones and tablets have their own Talk button inside the chat bar, always mounted: this one
  // only keeps a hardware keyboard's push to talk there.
  const compact = useCompact();
  const status = useSyncExternalStore(subscribeVoiceStatus, voiceStatus, voiceStatus);
  const on = voiceIsOn(status);
  const ptt = usePushToTalk();
  const held = usePushToTalkKey(pttAllowed && ptt.on ? ptt.binding : null, pttAllowed, () => {
    // The voice bar lives in the Assistant panel: open it so the bar can take the hold.
    if (!voiceIsOn(voiceStatus()) && !compact) dock.open("assistant");
    requestPushToTalk("hold");
  });
  if (compact) return null;
  const pttKey = pttAllowed && ptt.on ? ptt.binding : null;
  const label =
    pttKey && held && status !== "connecting"
      ? "Listening"
      : pttKey && status === "muted"
        ? holdToTalkText(pttKey)
        : status === "listening" && !drawing
          ? "Listening: speak"
          : LABEL[status];
  return (
    <div className={`ai-launcher${on ? " is-on" : ""}`}>
      {on && <span className="ai-launcher-status" role="status">{label}</span>}
      {on ? (
        <Button variant="danger" size="md" icon={PhoneOff} onClick={requestVoiceStop}>{phrase("End voice")}</Button>
      ) : (
        <Button
          variant="primary"
          size="md"
          icon={Mic}
          onClick={() => {
            dock.open("assistant");
            requestVoice();
          }}
        >
          {phrase("Talk")}
        </Button>
      )}
    </div>
  );
}

/**
 * Listens for the push-to-talk key on the window while `binding` is set.
 * Returns whether it is held. A lost key-up (the window loses focus, the view
 * unmounts) still releases, so the microphone never stays open.
 */
function usePushToTalkKey(binding: string | null, pttAllowed: boolean, hold: () => void): boolean {
  const [held, setHeld] = useState(false);
  const holdRef = useRef(hold);
  holdRef.current = hold;
  useEffect(() => (pttAllowed ? openTalkSurface() : undefined), [pttAllowed]);
  useEffect(() => {
    if (!binding) return;
    const platform = detectPlatform();
    let down = false;
    const release = () => {
      if (!down) return;
      down = false;
      setHeld(false);
      requestPushToTalk("release");
    };
    const onKeyDown = (e: KeyboardEvent) => {
      const a = pttKeyDown(e, { held: down, enabled: true, binding, platform, blocked: () => pttBlocked(e.target) });
      if (a === "ignore") return;
      // Space would otherwise click the focused button or scroll the page.
      e.preventDefault();
      if (a !== "hold") return;
      down = true;
      setHeld(true);
      holdRef.current();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (pttKeyUp(e, { held: down, binding }) !== "release") return;
      e.preventDefault();
      release();
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") release();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onHidden);
      release();
    };
  }, [binding]);
  return held;
}
