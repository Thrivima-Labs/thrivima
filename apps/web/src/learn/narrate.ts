/**
 * Lessons read aloud in an ElevenLabs voice (Learn's "Read aloud"): each step's
 * title and what to do, as it comes up. Speak-only: no microphone, no speech
 * to text. On Thrivima's key it counts against the day's voice minutes; on the
 * learner's own ElevenLabs key it doesn't.
 */
import { useEffect, useRef } from "react";
import { browserElevenDeps, openElevenVoice, type RelayVoice } from "../ai/voice/elevenVoice";
import { loadVoiceSettings, refreshElevenUsage } from "../ai/voice/voiceSettings";

const PREF = "graphicad.learn.narrate";

export function loadNarrate(): boolean {
  try {
    return localStorage.getItem(PREF) === "on";
  } catch {
    return false;
  }
}

export function saveNarrate(on: boolean): void {
  try {
    localStorage.setItem(PREF, on ? "on" : "off");
  } catch {
    /* private window: the choice lasts this page */
  }
}

/** What a step says aloud: what it is and what to do; a step to read also says why. */
export function narration(step: { title: string; hint: string; body?: string; kind?: "do" | "read" }): string {
  const parts = [step.title.replace(/[.:]?\s*$/, "."), step.hint];
  if (step.kind === "read" && step.body) parts.push(step.body);
  return parts.join(" ");
}

/**
 * Speaks `text` whenever it changes while `on`; a new text cuts the one before it off. `onError` hears why
 * speaking failed (the day's minutes used up, no key), once, and the caller turns narration off.
 */
export function useNarration(on: boolean, text: string | null, onError: (message: string) => void): void {
  const voice = useRef<RelayVoice | null>(null);
  const errRef = useRef(onError);
  errRef.current = onError;

  useEffect(() => {
    if (!on) return;
    const v = openElevenVoice(browserElevenDeps(), { onTranscript: () => undefined }, { voiceId: loadVoiceSettings().elevenVoice || undefined });
    voice.current = v;
    void v.start({ listen: false });
    return () => {
      voice.current = null;
      void v.stop();
      void refreshElevenUsage();
    };
  }, [on]);

  useEffect(() => {
    const v = voice.current;
    if (!on || !v || !text) return;
    v.interrupt();
    const ctl = new AbortController();
    v.speak(text, { signal: ctl.signal }).catch((e: unknown) => {
      if (!ctl.signal.aborted) errRef.current(e instanceof Error ? e.message : String(e));
    });
    return () => ctl.abort();
  }, [on, text]);
}
