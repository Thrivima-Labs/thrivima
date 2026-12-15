/**
 * Walkthrough TTS speaker for Feature Tree Replay, aligned with the AI
 * Assistant's voice settings (`ai/voice/voiceSettings.ts`):
 * - When the Assistant uses Gemini ("live" or "relay", the default), walkthrough
 *   narration defaults to Gemini TTS (direct with the user's browser Gemini key,
 *   else via Thrivima's `/api/voice/gemini/tts` which uses the user's saved
 *   account Gemini key first, then the platform key), respecting the chosen
 *   Gemini voice (default "Kore").
 * - When the Assistant uses ElevenLabs ("eleven"), walkthrough narration
 *   defaults to ElevenLabs TTS (`/api/voice/eleven/tts`, user's saved key first,
 *   then platform key), respecting the chosen ElevenLabs voice (default George).
 * - If the preferred AI provider is unavailable or out of quota, it seamlessly
 *   tries the other AI provider (Gemini ↔ ElevenLabs) before ever falling back
 *   to the browser's Web Speech API (`speechSynthesis`).
 */
import { isGemini, loadAiSettings, loadBrowserKeys } from "../ai/settings";
import { browserElevenDeps, openElevenVoice, type RelayVoice } from "../ai/voice/elevenVoice";
import {
  currentElevenUsage,
  ELEVEN_VOICES,
  hasServerEleven,
  hasServerGemini,
  loadVoiceSettings,
  probeElevenUsage,
  probeServerGemini,
  refreshElevenUsage,
  type VoiceSettings,
} from "../ai/voice/voiceSettings";

export type SpeechEngine = "gemini" | "eleven" | "browser" | "none";

export interface SpeechStatus {
  engine: SpeechEngine;
  /** Short badge label, e.g. "Gemini · Kore", "ElevenLabs · George", or "Browser voice". */
  label: string;
  /** Set when both Gemini and ElevenLabs failed and browser TTS took over. */
  fallbackReason?: string;
}

export interface SpeakOptions {
  rate?: number;
  signal: AbortSignal;
  /** Called as soon as a provider begins speaking so the UI badge updates immediately. */
  onEngine?: (status: SpeechStatus) => void;
}

export interface ReplaySpeaker {
  /** Speak `text` and resolve with the engine used once playback finishes or `signal` aborts. */
  speak(text: string, opts: SpeakOptions): Promise<SpeechEngine>;
  /** Immediately silence any playing speech. */
  stop(): void;
  /** Release audio resources when replay ends. */
  dispose(): void;
}

export interface SynthesizedAudio {
  bytes: Uint8Array;
  mimeType: string;
  sampleRate: number;
}

export interface ReplaySpeakerDeps {
  fetch: typeof fetch;
  loadVoiceSettings: () => VoiceSettings;
  browserGeminiKey: () => string;
  probeServer: () => Promise<void>;
  hasServerEleven: () => boolean;
  hasServerGemini: () => boolean;
  elevenUsageSource: () => string | null;
  openEleven: (voiceId?: string) => RelayVoice;
  refreshElevenUsage: () => Promise<unknown>;
  playAudio: (audio: SynthesizedAudio, rate: number, signal: AbortSignal, registerStop: (fn: () => void) => void) => Promise<void>;
  speakBrowser: (text: string, rate: number, signal: AbortSignal) => Promise<SpeechEngine>;
  stopBrowser: () => void;
}

const PREF_VOICE = "graphicad.replay.voice";
const PREF_CAMERA = "graphicad.replay.camera";

export const GEMINI_TTS_PATH = "/api/voice/gemini/tts";
export const GEMINI_TTS_API = "https://generativelanguage.googleapis.com/v1beta/models";
export const GEMINI_TTS_MODELS: readonly string[] = [
  "gemini-3.8-flash-lite-tts",
  "gemini-3.8-flash-tts",
  "gemini-2.5-flash-preview-tts",
];
export const DEFAULT_GEMINI_VOICE = "Kore";

const AUDIO_CACHE_LIMIT = 24;

export function loadReplayVoicePref(): boolean {
  try {
    return localStorage.getItem(PREF_VOICE) !== "off";
  } catch {
    return true;
  }
}

export function saveReplayVoicePref(on: boolean): void {
  try {
    localStorage.setItem(PREF_VOICE, on ? "on" : "off");
  } catch {
    /* private window */
  }
}

export function loadReplayCameraPref(): boolean {
  try {
    return localStorage.getItem(PREF_CAMERA) !== "off";
  } catch {
    return true;
  }
}

export function saveReplayCameraPref(on: boolean): void {
  try {
    localStorage.setItem(PREF_CAMERA, on ? "on" : "off");
  } catch {
    /* private window */
  }
}

/** Resolve any Gemini API key stored locally in this browser's Assistant settings. */
export function resolveBrowserGeminiKey(): string {
  const voiceKey = loadVoiceSettings().apiKey.trim();
  if (voiceKey) return voiceKey;
  const ai = loadAiSettings();
  if (isGemini(ai) && ai.apiKey.trim()) return ai.apiKey.trim();
  return loadBrowserKeys().gemini?.trim() ?? "";
}

/** Parse `rate=24000` from a MIME string like `audio/L16;codec=pcm;rate=24000`. */
export function parsePcmRate(mimeType: string): number {
  const m = /(?:^|;\s*)rate=(\d+)/i.exec(mimeType);
  if (!m) return 24000;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 8000 && n <= 96000 ? n : 24000;
}

export function isPcmMime(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return lower.includes("pcm") || lower.includes("audio/l16");
}

/** Wrap raw 16-bit signed little-endian mono PCM in a standard 44-byte RIFF/WAVE header. */
export function pcm16ToWav(pcm: Uint8Array, sampleRate = 24000): Uint8Array<ArrayBuffer> {
  const dataLen = pcm.byteLength & ~1;
  const buf = new ArrayBuffer(44 + dataLen);
  const view = new DataView(buf);
  const out = new Uint8Array(buf);
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataLen, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // AudioFormat: PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeStr(36, "data");
  view.setUint32(40, dataLen, true);
  out.set(pcm.subarray(0, dataLen), 44);
  return out;
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function clampRate(rate: number): number {
  return Math.max(0.75, Math.min(1.75, Number.isFinite(rate) ? rate : 1));
}

function elevenVoiceLabel(voiceId: string): string {
  const hit = ELEVEN_VOICES.find((v) => v.id === voiceId);
  return hit ? `ElevenLabs · ${hit.name}` : "ElevenLabs";
}

function geminiVoiceLabel(voiceName: string): string {
  return `Gemini · ${voiceName || DEFAULT_GEMINI_VOICE}`;
}

async function readErrorMessage(r: Response, fallback: string): Promise<string> {
  const j = (await r.json().catch(() => null)) as { error?: { message?: string } } | null;
  const msg = j?.error?.message?.trim();
  return msg || `${fallback} (${r.status})`;
}

/** Play synthesized audio via HTMLAudioElement (pitch-preserving speed) with Web Audio fallback. */
async function playAudioInBrowser(
  audio: SynthesizedAudio,
  rate: number,
  signal: AbortSignal,
  registerStop: (fn: () => void) => void,
): Promise<void> {
  if (signal.aborted || !audio.bytes.byteLength) return;
  const clamped = clampRate(rate);
  const pcm = isPcmMime(audio.mimeType);
  const blobBytes: Uint8Array<ArrayBuffer> = pcm
    ? pcm16ToWav(audio.bytes, audio.sampleRate)
    : new Uint8Array(audio.bytes.slice().buffer as ArrayBuffer);
  const blobType = pcm ? "audio/wav" : audio.mimeType;

  if (typeof Audio === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
    const url = URL.createObjectURL(new Blob([blobBytes], { type: blobType }));
    const el = new Audio(url);
    el.playbackRate = clamped;
    if ("preservesPitch" in el) (el as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
    try {
      await new Promise<void>((resolve, reject) => {
        let done = false;
        const cleanup = () => {
          el.onended = null;
          el.onerror = null;
          signal.removeEventListener("abort", stopNow);
        };
        const stopNow = () => {
          if (done) return;
          done = true;
          cleanup();
          try {
            el.pause();
            el.currentTime = 0;
          } catch {
            /* ignore */
          }
          resolve();
        };
        registerStop(stopNow);
        signal.addEventListener("abort", stopNow, { once: true });
        el.onended = () => {
          if (done) return;
          done = true;
          cleanup();
          resolve();
        };
        el.onerror = () => {
          if (done) return;
          done = true;
          cleanup();
          reject(new Error("Audio element playback failed"));
        };
        void el.play().catch((err) => {
          if (done) return;
          done = true;
          cleanup();
          reject(err);
        });
      });
      return;
    } catch {
      if (signal.aborted) return;
      // Fall through to Web Audio playback below if HTMLAudioElement was blocked or unsupported.
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Fallback: direct Web Audio API playback.
  if (typeof AudioContext === "undefined") return;
  const ctx = new AudioContext({ sampleRate: pcm ? audio.sampleRate : undefined });
  try {
    if (ctx.state === "suspended") await ctx.resume().catch(() => undefined);
    let buffer: AudioBuffer;
    if (pcm) {
      const count = audio.bytes.byteLength >> 1;
      buffer = ctx.createBuffer(1, count, audio.sampleRate);
      const ch = buffer.getChannelData(0);
      const view = new DataView(audio.bytes.buffer, audio.bytes.byteOffset, count * 2);
      for (let i = 0; i < count; i++) ch[i] = view.getInt16(i * 2, true) / 0x8000;
    } else {
      const copy = audio.bytes.slice().buffer as ArrayBuffer;
      buffer = await ctx.decodeAudioData(copy);
    }
    if (signal.aborted) return;
    await new Promise<void>((resolve) => {
      let done = false;
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.playbackRate.value = clamped;
      src.connect(ctx.destination);
      const finish = () => {
        if (done) return;
        done = true;
        signal.removeEventListener("abort", stopNow);
        resolve();
      };
      const stopNow = () => {
        try {
          src.stop();
        } catch {
          /* already stopped */
        }
        finish();
      };
      registerStop(stopNow);
      signal.addEventListener("abort", stopNow, { once: true });
      src.onended = finish;
      src.start();
    });
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

function pickBrowserVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | null {
  const voices = synth.getVoices?.() ?? [];
  if (!voices.length) return null;
  const english = voices.filter((v) => /^en\b/i.test(v.lang));
  return (
    english.find((v) => /natural|neural|google|samantha|aria|guy|daniel/i.test(v.name)) ??
    english.find((v) => v.localService) ??
    english[0] ??
    voices[0]
  );
}

function speakWithBrowser(text: string, rate: number, signal: AbortSignal): Promise<SpeechEngine> {
  if (typeof window === "undefined" || typeof window.speechSynthesis === "undefined" || typeof SpeechSynthesisUtterance === "undefined") {
    return Promise.resolve("none");
  }
  if (signal.aborted) return Promise.resolve("none");
  const synth = window.speechSynthesis;
  return new Promise<SpeechEngine>((resolve) => {
    let settled = false;
    const finish = (engine: SpeechEngine) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      resolve(engine);
    };
    const onAbort = () => {
      try {
        synth.cancel();
      } catch {
        /* ignore */
      }
      finish("none");
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      synth.cancel();
      const utt = new SpeechSynthesisUtterance(text);
      const voice = pickBrowserVoice(synth);
      if (voice) utt.voice = voice;
      utt.rate = Math.max(0.7, Math.min(1.8, rate));
      utt.pitch = 1.0;
      utt.onend = () => finish("browser");
      utt.onerror = () => finish("none");
      synth.speak(utt);
    } catch {
      finish("none");
    }
  });
}

function stopBrowserSpeech(): void {
  if (typeof window !== "undefined" && typeof window.speechSynthesis !== "undefined") {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
}

function defaultDeps(): ReplaySpeakerDeps {
  return {
    fetch: (input, init) => fetch(input, init),
    loadVoiceSettings,
    browserGeminiKey: resolveBrowserGeminiKey,
    probeServer: () =>
      Promise.all([probeServerGemini().catch(() => false), probeElevenUsage().catch(() => null)]).then(() => undefined),
    hasServerEleven,
    hasServerGemini,
    elevenUsageSource: () => currentElevenUsage()?.source ?? null,
    openEleven: (voiceId) => openElevenVoice(browserElevenDeps(), { onTranscript: () => undefined }, { voiceId }),
    refreshElevenUsage,
    playAudio: playAudioInBrowser,
    speakBrowser: speakWithBrowser,
    stopBrowser: stopBrowserSpeech,
  };
}

class HttpSpeechError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const PERMANENT_STATUSES = new Set([401, 402, 403, 404]);

function isPermanentFailure(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number") return PERMANENT_STATUSES.has(status);
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(401|402|403|404)\b|quota|minutes are used up|not configured|api key|unauthorized|forbidden|payment required/i.test(msg);
}

/** Synthesize speech directly with Google's Gemini TTS API using the user's browser API key. */
async function fetchGeminiDirect(
  fetchImpl: typeof fetch,
  apiKey: string,
  text: string,
  voiceName: string,
  preferredModel: string | null,
  signal: AbortSignal,
): Promise<{ audio: SynthesizedAudio; model: string }> {
  const models = preferredModel
    ? [preferredModel, ...GEMINI_TTS_MODELS.filter((m) => m !== preferredModel)]
    : GEMINI_TTS_MODELS;
  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ text }] }],
    generationConfig: {
      responseModalities: ["AUDIO"],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName },
        },
      },
    },
  });
  let lastErr = "Gemini TTS failed";
  let lastStatus: number | undefined;
  for (let i = 0; i < models.length; i++) {
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    const model = models[i];
    const r = await fetchImpl(`${GEMINI_TTS_API}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
      body,
      signal,
    });
    const j = (await r.json().catch(() => null)) as {
      candidates?: { content?: { parts?: { thought?: boolean; inlineData?: { mimeType?: string; data?: string }; inline_data?: { mime_type?: string; data?: string } }[] } }[];
      error?: { message?: string };
    } | null;
    if (r.ok) {
      const parts = j?.candidates?.[0]?.content?.parts ?? [];
      let mime = "";
      const chunks: Uint8Array[] = [];
      for (const p of parts) {
        if (p.thought) continue;
        const d = p.inlineData ?? (p.inline_data ? { mimeType: p.inline_data.mime_type, data: p.inline_data.data } : undefined);
        if (!d?.data) continue;
        const m = d.mimeType || "audio/L16;codec=pcm;rate=24000";
        if (!m.toLowerCase().startsWith("audio/")) continue;
        if (!mime) mime = m;
        chunks.push(base64ToBytes(d.data));
      }
      if (chunks.length) {
        const total = chunks.reduce((acc, c) => acc + c.byteLength, 0);
        const bytes = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) {
          bytes.set(c, off);
          off += c.byteLength;
        }
        return { audio: { bytes, mimeType: mime, sampleRate: parsePcmRate(mime) }, model };
      }
      lastErr = "Gemini returned no audio";
      continue;
    }
    const msg = j?.error?.message?.trim() || `Gemini TTS error (${r.status})`;
    lastErr = msg;
    lastStatus = r.status;
    const notFound = r.status === 404 || /not found|not supported/i.test(msg);
    if (notFound && i + 1 < models.length) continue;
    throw new HttpSpeechError(msg, r.status);
  }
  throw lastStatus !== undefined ? new HttpSpeechError(lastErr, lastStatus) : new Error(lastErr);
}

/** Synthesize speech through Thrivima's server endpoint (user's saved account Gemini key first, else platform key). */
async function fetchGeminiServer(
  fetchImpl: typeof fetch,
  text: string,
  voiceName: string,
  signal: AbortSignal,
): Promise<SynthesizedAudio> {
  const r = await fetchImpl(GEMINI_TTS_PATH, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, voice: voiceName }),
    signal,
  });
  if (!r.ok) throw new HttpSpeechError(await readErrorMessage(r, "Gemini TTS failed"), r.status);
  const mimeType = r.headers.get("content-type") || "audio/pcm";
  const rateHeader = Number(r.headers.get("x-audio-sample-rate") || "");
  const sampleRate = Number.isFinite(rateHeader) && rateHeader >= 8000 ? rateHeader : parsePcmRate(mimeType);
  const bytes = new Uint8Array(await r.arrayBuffer());
  if (!bytes.byteLength) throw new Error("Gemini returned empty audio");
  return { bytes, mimeType, sampleRate };
}

export function createReplaySpeaker(overrides: Partial<ReplaySpeakerDeps> = {}): ReplaySpeaker {
  const deps: ReplaySpeakerDeps = { ...defaultDeps(), ...overrides };
  let probed: Promise<void> | null = null;
  let eleven: RelayVoice | null = null;
  let elevenPending: Promise<RelayVoice | null> | null = null;
  let disposed = false;
  let workingGeminiModel: string | null = null;
  let activeStop: (() => void) | null = null;

  // Per-settings-snapshot failure memory so we don't repeatedly hit a depleted key on every step,
  // while immediately retrying if the user updates AI Assistant voice settings mid-session.
  let settingsSig = "";
  let geminiFailReason: string | null = null;
  let elevenFailReason: string | null = null;

  const audioCache = new Map<string, SynthesizedAudio>();
  const cacheGet = (key: string): SynthesizedAudio | undefined => {
    const hit = audioCache.get(key);
    if (!hit) return undefined;
    // Refresh LRU order.
    audioCache.delete(key);
    audioCache.set(key, hit);
    return hit;
  };
  const cacheSet = (key: string, val: SynthesizedAudio) => {
    if (audioCache.has(key)) audioCache.delete(key);
    audioCache.set(key, val);
    while (audioCache.size > AUDIO_CACHE_LIMIT) {
      const oldest = audioCache.keys().next().value;
      if (oldest === undefined) break;
      audioCache.delete(oldest);
    }
  };

  const ensureProbed = () => {
    probed ??= deps.probeServer().catch(() => undefined);
    return probed;
  };

  const syncSettings = (vs: VoiceSettings, browserKey: string) => {
    const sig = `${vs.engine}|${vs.voice}|${vs.elevenVoice}|${browserKey ? browserKey.slice(-6) : ""}|${deps.elevenUsageSource() ?? ""}`;
    if (sig !== settingsSig) {
      settingsSig = sig;
      geminiFailReason = null;
      elevenFailReason = null;
    }
  };

  const ensureEleven = (voiceId: string | undefined): Promise<RelayVoice | null> => {
    if (disposed) return Promise.resolve(null);
    if (eleven) return Promise.resolve(eleven);
    if (elevenPending) return elevenPending;
    elevenPending = (async () => {
      try {
        const v = deps.openEleven(voiceId);
        await v.start({ listen: false });
        if (disposed) {
          void v.stop();
          return null;
        }
        eleven = v;
        return v;
      } catch (err) {
        if (isPermanentFailure(err)) elevenFailReason = err instanceof Error ? err.message : String(err);
        return null;
      } finally {
        elevenPending = null;
      }
    })();
    return elevenPending;
  };

  const tryGemini = async (
    text: string,
    vs: VoiceSettings,
    browserKey: string,
    rate: number,
    signal: AbortSignal,
    stepReasons: { gemini?: string; eleven?: string },
    onEngine?: (s: SpeechStatus) => void,
  ): Promise<boolean> => {
    if (geminiFailReason || signal.aborted) {
      if (geminiFailReason) stepReasons.gemini = geminiFailReason;
      return false;
    }
    const voiceName = vs.voice.trim() || DEFAULT_GEMINI_VOICE;
    const cacheKey = `gemini:${voiceName}:${text}`;
    let audio = cacheGet(cacheKey);
    if (!audio) {
      const errors: { msg: string; permanent: boolean }[] = [];
      if (browserKey) {
        try {
          const res = await fetchGeminiDirect(deps.fetch, browserKey, text, voiceName, workingGeminiModel, signal);
          workingGeminiModel = res.model;
          audio = res.audio;
        } catch (err) {
          if (signal.aborted) return false;
          errors.push({ msg: err instanceof Error ? err.message : String(err), permanent: isPermanentFailure(err) });
        }
      }
      if (!audio && !signal.aborted) {
        try {
          audio = await fetchGeminiServer(deps.fetch, text, voiceName, signal);
        } catch (err) {
          if (signal.aborted) return false;
          errors.push({ msg: err instanceof Error ? err.message : String(err), permanent: isPermanentFailure(err) });
        }
      }
      if (!audio) {
        const msg = errors.map((e) => e.msg).filter(Boolean).join("; ") || "Gemini TTS unavailable";
        stepReasons.gemini = msg;
        if (errors.length > 0 && errors.every((e) => e.permanent)) geminiFailReason = msg;
        return false;
      }
      cacheSet(cacheKey, audio);
    }
    if (signal.aborted) return false;
    onEngine?.({ engine: "gemini", label: geminiVoiceLabel(voiceName) });
    let myStop: (() => void) | null = null;
    try {
      await deps.playAudio(audio, rate, signal, (fn) => {
        myStop = fn;
        activeStop = fn;
      });
    } finally {
      if (myStop && activeStop === myStop) activeStop = null;
    }
    return !signal.aborted;
  };

  const tryEleven = async (
    text: string,
    vs: VoiceSettings,
    rate: number,
    signal: AbortSignal,
    stepReasons: { gemini?: string; eleven?: string },
    onEngine?: (s: SpeechStatus) => void,
  ): Promise<boolean> => {
    if (elevenFailReason || signal.aborted) {
      if (elevenFailReason) stepReasons.eleven = elevenFailReason;
      return false;
    }
    if (!deps.hasServerEleven()) {
      elevenFailReason = "ElevenLabs voice is not configured";
      stepReasons.eleven = elevenFailReason;
      return false;
    }
    const voiceId = vs.elevenVoice.trim() || undefined;
    const v = await ensureEleven(voiceId);
    if (!v || signal.aborted) {
      if (elevenFailReason) stepReasons.eleven = elevenFailReason;
      return false;
    }
    try {
      v.interrupt();
      onEngine?.({ engine: "eleven", label: elevenVoiceLabel(vs.elevenVoice.trim()) });
      await v.speak(text, { voiceId, signal, rate: clampRate(rate) });
      return !signal.aborted;
    } catch (err) {
      if (signal.aborted) return false;
      const msg = err instanceof Error ? err.message : String(err);
      stepReasons.eleven = msg;
      if (isPermanentFailure(err)) elevenFailReason = msg;
      return false;
    }
  };

  return {
    async speak(text, { rate = 1, signal, onEngine }) {
      const clean = text.trim();
      if (!clean || signal.aborted || disposed) return "none";

      await ensureProbed();
      if (signal.aborted || disposed) return "none";

      const vs = deps.loadVoiceSettings();
      const browserKey = deps.browserGeminiKey();
      syncSettings(vs, browserKey);

      const stepReasons: { gemini?: string; eleven?: string } = {};
      // Follow the AI Assistant's voice engine setting ("live" / "relay" → Gemini; "eleven" → ElevenLabs),
      // and fall across to the other AI voice before ever falling back to browser speechSynthesis.
      const order: readonly ("gemini" | "eleven")[] = vs.engine === "eleven" ? ["eleven", "gemini"] : ["gemini", "eleven"];
      for (const provider of order) {
        if (signal.aborted || disposed) return "none";
        const ok =
          provider === "gemini"
            ? await tryGemini(clean, vs, browserKey, rate, signal, stepReasons, onEngine)
            : await tryEleven(clean, vs, rate, signal, stepReasons, onEngine);
        if (signal.aborted || disposed) return "none";
        if (ok) return provider;
      }

      if (signal.aborted || disposed) return "none";
      const gReason = stepReasons.gemini ?? geminiFailReason;
      const eReason = stepReasons.eleven ?? elevenFailReason;
      const reasons = [gReason ? `Gemini: ${gReason}` : null, eReason ? `ElevenLabs: ${eReason}` : null].filter(Boolean);
      const fallbackReason = reasons.length ? `Using browser voice (${reasons.join(" · ")})` : "Using browser voice";
      onEngine?.({ engine: "browser", label: "Browser voice", fallbackReason });
      return deps.speakBrowser(clean, rate, signal);
    },
    stop() {
      const stopAudio = activeStop;
      activeStop = null;
      stopAudio?.();
      eleven?.interrupt();
      deps.stopBrowser();
    },
    dispose() {
      disposed = true;
      this.stop();
      if (eleven) {
        const v = eleven;
        eleven = null;
        void v.stop();
        void deps.refreshElevenUsage();
      }
      audioCache.clear();
    },
  };
}
