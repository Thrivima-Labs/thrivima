/**
 * Per-browser Gemini voice settings, like the assistant's (ai/settings.ts):
 * the key never goes in the document, the Git repo or the server; the
 * browser sends it straight to Google when a voice session starts.
 */
import { platformState } from "../platform";
import { tourHeaders } from "../tourFlag";
import { prefKey } from "../../shell/prefs";
import { IMAGE_MODEL } from "../ads/nanoBanana";

export interface VoiceSettings {
  apiKey: string;
  model: string;
  /** A Gemini prebuilt voice ("Kore", "Puck"…); empty for the model's default. */
  voice: string;
  /** Nano Banana, for generated images (ai/ads); the same key. */
  imageModel: string;
  /**
   * How Talk works: "live" Gemini Live hears, builds with its own tools and speaks; "relay" Gemini Live only
   * hears and speaks, the typed Assistant's model builds; "eleven" ElevenLabs hears and speaks (this server's
   * key), the typed Assistant's model builds.
   */
  engine: VoiceEngine;
  /** The ElevenLabs voice id Talk and Learn speak with; empty for the server's default (George). */
  elevenVoice: string;
}

export type VoiceEngine = "live" | "relay" | "eleven";
const ENGINES: readonly VoiceEngine[] = ["live", "relay", "eleven"];

/** The Live model Google lists as its default for audio with function calling. */
export const DEFAULT_VOICE_MODEL = "gemini-3.8-live";

export const VOICE_NAMES = ["", "Kore", "Puck", "Charon", "Fenrir", "Aoede", "Leda", "Orus", "Zephyr"] as const;

/**
 * ElevenLabs' premade voices, offered by name. Anyone's key can use these; a voice of one's own (cloned or
 * designed in ElevenLabs) is pasted as its id.
 */
export const ELEVEN_VOICES: readonly { id: string; name: string; note: string }[] = [
  { id: "", name: "George", note: "warm, British, the default" },
  { id: "21m00Tcm4TlvDq8ikWAM", name: "Rachel", note: "calm, American" },
  { id: "EXAVITQu4vr4xnRuNgcx", name: "Sarah", note: "soft, American" },
  { id: "XrExE9yKIg1WjnnlVkGX", name: "Matilda", note: "friendly, American" },
  { id: "pFZP5JQG7iQjIQuC4Bku", name: "Lily", note: "warm, British" },
  { id: "onwK4e9ZLuTAKqWW03F9", name: "Daniel", note: "steady, British" },
  { id: "nPczCjzI2devNBz1zQrb", name: "Brian", note: "deep, American" },
  { id: "IKne3meq5aSn9XLyUdCD", name: "Charlie", note: "natural, Australian" },
];

/** A voice id as ElevenLabs makes them (the server checks the same). */
export const elevenVoiceOk = (v: string) => v === "" || /^[A-Za-z0-9]{8,40}$/.test(v);

export const DEFAULT_VOICE: VoiceSettings = { apiKey: "", model: DEFAULT_VOICE_MODEL, voice: "", imageModel: IMAGE_MODEL, engine: "live", elevenVoice: "" };

export function loadVoiceSettings(): VoiceSettings {
  try {
    const raw = localStorage.getItem(prefKey("ai-voice"));
    const v = raw ? (JSON.parse(raw) as Partial<VoiceSettings>) : {};
    return {
      apiKey: typeof v.apiKey === "string" ? v.apiKey : "",
      model: typeof v.model === "string" && v.model.trim() ? v.model : DEFAULT_VOICE_MODEL,
      voice: typeof v.voice === "string" ? v.voice : "",
      imageModel: typeof v.imageModel === "string" && v.imageModel.trim() ? v.imageModel : IMAGE_MODEL,
      engine: ENGINES.includes(v.engine as VoiceEngine) ? (v.engine as VoiceEngine) : "live",
      elevenVoice: typeof v.elevenVoice === "string" && elevenVoiceOk(v.elevenVoice.trim()) ? v.elevenVoice.trim() : "",
    };
  } catch {
    return { ...DEFAULT_VOICE };
  }
}

export function saveVoiceSettings(s: VoiceSettings): void {
  try {
    localStorage.setItem(prefKey("ai-voice"), JSON.stringify({ apiKey: s.apiKey.trim(), model: s.model.trim(), voice: s.voice, imageModel: s.imageModel.trim(), engine: s.engine, elevenVoice: s.elevenVoice.trim() }));
  } catch {
    /* private mode */
  }
}

// The server's own Gemini key (GC_GEMINI_API_KEY, `gemini` in /api/health): Talk works without one here.
let serverGemini = false;
// The server's ElevenLabs key (GC_ELEVENLABS_API_KEY, `elevenlabs` in /api/health): the ElevenLabs voice is offered.
let serverEleven = false;
const serverListeners = new Set<() => void>();
let probe: Promise<boolean> | null = null;

/** Whether the server lends Talk its Gemini key; asked once per page load. */
export function probeServerGemini(): Promise<boolean> {
  probe ??= fetch("/api/health", { credentials: "omit" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { gemini?: unknown; elevenlabs?: unknown } | null) => {
      serverGemini = j?.gemini === true;
      serverEleven = j?.elevenlabs === true;
      for (const f of serverListeners) f();
      return serverGemini;
    })
    .catch(() => false);
  return probe;
}
export const hasServerGemini = () => {
  const tp = platformState().teamPolicy;
  if (tp?.team_voice?.has_gemini_key) return true;
  if (tp && !tp.show_thrivima_default) return false;
  return serverGemini;
};
/** ElevenLabs voice works here: the platform's key, a team key, or one the signed-in user saved. */
export const hasServerEleven = () => {
  if (elevenUsage?.source === "own" || elevenUsage?.source === "team") return true;
  const tp = platformState().teamPolicy;
  if (tp?.team_voice?.has_eleven_key) return true;
  if (tp && !tp.show_thrivima_default) return false;
  return serverEleven;
};
export function subscribeServerGemini(f: () => void): () => void {
  serverListeners.add(f);
  void probeServerGemini();
  void probeElevenUsage();
  return () => serverListeners.delete(f);
}

/** A short-lived Live token from the server, for a browser without its own key. */
export async function serverVoiceToken(): Promise<string> {
  const r = await fetch("/api/voice/token", { method: "POST", credentials: "include", headers: tourHeaders() });
  const j = (await r.json().catch(() => ({}))) as { token?: string; error?: { message?: string } };
  if (!r.ok || !j.token) throw new Error(j.error?.message ?? `The server could not start a voice session (${r.status}).`);
  return j.token;
}

/** GET /api/voice/eleven/usage: whose key ElevenLabs voice goes on, and today's minutes on the platform's. */
export interface ElevenUsage {
  source: "own" | "team" | "platform" | "none";
  tier: "paid" | "trial" | "free" | "guest";
  used_s: number;
  budget_s: number;
  remaining_s: number;
  resets_in_s: number;
  own_key?: { last4: string; created_at: number };
  org_name?: string;
}

let elevenUsage: ElevenUsage | null = null;
let usageProbe: Promise<ElevenUsage | null> | null = null;

export const currentElevenUsage = () => elevenUsage;

/** Asks again (after saving or removing a key, or speaking for a while); listeners hear the answer. */
export function refreshElevenUsage(): Promise<ElevenUsage | null> {
  usageProbe = fetch("/api/voice/eleven/usage", { credentials: "include" })
    .then((r) => (r.ok ? (r.json() as Promise<ElevenUsage>) : null))
    .catch(() => null)
    .then((u) => {
      elevenUsage = u;
      for (const f of serverListeners) f();
      return u;
    });
  return usageProbe;
}

export function probeElevenUsage(): Promise<ElevenUsage | null> {
  return usageProbe ?? refreshElevenUsage();
}

/** Minutes and seconds, for "12 min left". */
export const minutesText = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min` : `${Math.max(0, Math.round(s))} s`);

// Asked as soon as voice is loaded: a guest opening the Assistant must never be asked for a key the server has.
if (typeof window !== "undefined" && typeof fetch === "function") void probeServerGemini();

/** Ready to talk: a model, and this browser's key or the server's/team's; ElevenLabs needs the server/team/own ElevenLabs key. */
export const voiceReady = (s: VoiceSettings) => (s.engine === "eleven" ? hasServerEleven() : !!s.model.trim() && (!!s.apiKey.trim() || hasServerGemini()));
