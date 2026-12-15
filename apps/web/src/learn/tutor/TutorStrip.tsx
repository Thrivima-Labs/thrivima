/**
 * "Learn with a tutor": the voice tutor's bar inside a lesson panel. It opens
 * a TutorSession (Gemini Live) on the browser's own Gemini key, else on the
 * server's (minutes from the day's budget, POST /api/tutor/token), and shows
 * what the tutor says as captions, so the lesson works without sound too.
 *
 * Controls: microphone, the tutor's language, screen sharing (a still of the
 * screen when the tutor asks to look), a box to type to it, and end.
 */
import { Camera, CameraOff, Mic, MicOff, Send, X } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { activeStudio } from "../../ai/activeStudio";
import { aiUsageSession } from "../../cloud/usage";
import { openMicrophone, openSpeaker } from "../../ai/voice/audio";
import type { LiveSocket } from "../../ai/voice/voiceSession";
import { DEFAULT_VOICE_MODEL, loadVoiceSettings } from "../../ai/voice/voiceSettings";
import { api, ApiError } from "../../api/http";
import { IconButton, Input, Select, Spinner } from "../../ui";
import type { Lesson } from "../lessons/types";
import { currentLanguage, phrase } from "../../i18n";
import { tutorDeclarations, tutorSystem, TUTOR_LANGUAGES } from "./tutorPrompt";
import { BudgetError, type Grant, type TutorHost, TutorSession, type TutorStatus } from "./tutorSession";

const LANG_KEY = "graphicad.tutor.language";
const SCREEN_KEY = "graphicad.tutor.screen";

const read = (k: string, fallback: string) => {
  try {
    return localStorage.getItem(k) ?? fallback;
  } catch {
    return fallback;
  }
};
const write = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private window: the choice lasts this page */
  }
};

/** The next stretch of tutor time on the server's key. */
async function serverGrant(): Promise<Grant> {
  try {
    const r = await api<{ token: string; expires_in_s: number; remaining_s: number }>("POST", "/tutor/token", { minutes: 10 });
    return { token: r.token, expiresInS: r.expires_in_s, remainingS: r.remaining_s };
  } catch (e) {
    if (e instanceof ApiError && e.status === 429) throw new BudgetError("Today's tutor minutes are used up; they come back at midnight. Carry on with Let me try.");
    if (e instanceof ApiError && e.status === 404) throw new Error("The voice tutor isn't available on this server. Add your own Gemini key in the voice settings to use it.");
    throw e;
  }
}

/** The read-only model tools' declarations, from the Assistant's toolset on the open Component. */
async function readToolSpecs(): Promise<{ name: string; description?: string; parameters?: unknown }[]> {
  const studio = activeStudio();
  if (!studio) return [];
  const [{ AgentTransaction }, { buildToolset }, { asAgentHost }] = await Promise.all([import("../../ai/agent/transaction"), import("../../ai/agent/toolset"), import("../../ai/agent/host")]);
  const tx = new AgentTransaction(asAgentHost(studio), { allowDestructive: () => false });
  try {
    return buildToolset(tx).functions.map((f) => f.function);
  } finally {
    tx.rollback();
  }
}

const STATUS_TEXT: Record<TutorStatus, string> = {
  connecting: "Connecting to your tutor…",
  listening: "Listening",
  speaking: "Speaking",
  thinking: "Checking…",
  muted: "Microphone off: type below",
  closed: "Tutor ended",
  error: "Tutor stopped",
};

export interface TutorStripProps {
  lesson: Lesson;
  host: TutorHost;
  /** The session, once started (the panel sends it lesson events); null when it ends. */
  onSession: (s: TutorSession | null) => void;
  /** Whether a still of the screen may be sent. */
  onScreenChange: (on: boolean) => void;
  onEnd: () => void;
}

export function TutorStrip({ lesson, host, onSession, onScreenChange, onEnd }: TutorStripProps) {
  // Until the learner picks one, the tutor speaks the interface language when it can (Hindi, Malayalam), else English.
  const [language, setLanguage] = useState(() => read(LANG_KEY, TUTOR_LANGUAGES.find((l) => l.code === `${currentLanguage()}-IN`)?.code ?? "en-IN"));
  const [screen, setScreen] = useState(() => read(SCREEN_KEY, "off") === "on");
  const [status, setStatus] = useState<TutorStatus>("connecting");
  const [detail, setDetail] = useState<string | null>(null);
  const [caption, setCaption] = useState({ tutor: "", learner: "" });
  const [remaining, setRemaining] = useState<number | null>(null);
  const [typed, setTyped] = useState("");
  const session = useRef<TutorSession | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;

  useEffect(() => onScreenChange(screen), [screen, onScreenChange]);

  // One session per language: changing it starts the tutor again in the new one.
  useEffect(() => {
    let live = true;
    const settings = loadVoiceSettings();
    const own = settings.apiKey.trim();
    const lang = TUTOR_LANGUAGES.find((l) => l.code === language) ?? TUTOR_LANGUAGES[0];
    const usage = aiUsageSession({ feature: "tutor", keySource: own ? "own" : "server", model: settings.model || DEFAULT_VOICE_MODEL });
    const s = new TutorSession(
      {
        socket: (url) => new WebSocket(url) as unknown as LiveSocket,
        microphone: openMicrophone,
        speaker: openSpeaker,
        grant: own ? null : serverGrant,
        // Through the ref, so the session always reaches the panel's current state.
        host: {
          state: () => hostRef.current.state(),
          check: () => hostRef.current.check(),
          showControl: () => hostRef.current.showControl(),
          hint: () => hostRef.current.hint(),
          next: () => hostRef.current.next(),
          doItForMe: () => hostRef.current.doItForMe(),
          readTool: (n, a) => hostRef.current.readTool(n, a),
          snapshot: () => hostRef.current.snapshot(),
        },
      },
      {
        onStatus: (st, d) => {
          if (!live) return;
          setStatus(st);
          setDetail(d ?? null);
          if (st === "closed" || st === "error") onSession(null);
        },
        onCaption: (tutor, learner) => live && setCaption({ tutor, learner }),
        onRemaining: (r) => live && setRemaining(r),
        onUsage: (u) => usage?.add(u),
      },
    );
    session.current = s;
    void (async () => {
      try {
        const reads = await readToolSpecs();
        if (!live) return;
        await s.start({
          apiKey: own || undefined,
          model: settings.model || DEFAULT_VOICE_MODEL,
          voice: settings.voice || undefined,
          language: lang.code,
          system: tutorSystem(lesson, lang),
          functions: tutorDeclarations(reads),
          opening: "The learner has just started the lesson with you as their tutor.",
        });
        if (live) onSession(s);
      } catch (e) {
        if (!live) return;
        setStatus("error");
        setDetail(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => {
      live = false;
      onSession(null);
      void s.stop().finally(() => usage?.end());
    };
    // The session restarts only for a new lesson or language.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lesson.id, language]);

  const muted = status === "muted";
  const ended = status === "closed" || status === "error";
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!typed.trim()) return;
    session.current?.sendText(typed);
    setTyped("");
  };

  return (
    <section className="sh-tutor" aria-label={phrase("Voice tutor")} data-status={status}>
      <div className="sh-tutor-head">
        <span className="sh-tutor-dot" aria-hidden="true" />
        <span className="sh-tutor-status" role="status">
          {status === "connecting" && <Spinner size={12} />} {STATUS_TEXT[status]}
          {remaining != null && !ended && <span className="sh-tutor-left"> · {Math.max(0, Math.round(remaining / 60))} min left today</span>}
        </span>
        <IconButton
          size={24}
          label={muted ? "Turn the microphone on" : "Turn the microphone off"}
          icon={muted ? MicOff : Mic}
          pressed={!muted}
          disabled={ended || status === "connecting"}
          disabledReason={ended ? "The tutor has ended" : "Wait for the tutor to connect"}
          onClick={() => session.current?.setMuted(!muted)}
        />
        <IconButton
          size={24}
          label={screen ? "Stop sharing the screen with the tutor" : "Let the tutor see the screen"}
          description="When on, the tutor can look at a still of your screen when it asks to."
          icon={screen ? Camera : CameraOff}
          pressed={screen}
          onClick={() => {
            write(SCREEN_KEY, screen ? "off" : "on");
            setScreen((v) => !v);
          }}
        />
        <IconButton size={24} label="End the tutor" icon={X} onClick={onEnd} />
      </div>
      <p className="sh-tutor-caption" aria-live="polite">
        {caption.tutor || (status === "connecting" ? "" : ended ? "" : "…")}
      </p>
      {caption.learner && <p className="sh-tutor-heard">{phrase("You:")} {caption.learner}</p>}
      {detail && <p className="sh-tutor-detail">{detail}</p>}
      <form className="sh-tutor-row" onSubmit={send}>
        <Input size={24} value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={phrase("Ask or answer the tutor…")} aria-label={phrase("Type to the tutor")} disabled={ended} />
        <IconButton size={24} label="Send to the tutor" icon={Send} type="submit" disabled={ended || !typed.trim()} disabledReason={ended ? "The tutor has ended" : "Type something first"} />
      </form>
      <label className="sh-tutor-lang">
        <span>{phrase("Tutor speaks")}</span>
        <Select
          size={24}
          aria-label={phrase("The tutor's language")}
          value={language}
          onValueChange={(v) => {
            write(LANG_KEY, v);
            setLanguage(v);
          }}
          options={TUTOR_LANGUAGES.map((l) => ({ value: l.code, label: l.label }))}
        />
      </label>
    </section>
  );
}
