/**
 * The Gemini Live API's wire format (BidiGenerateContent over a WebSocket),
 * kept free of the DOM so it can be tested on its own. Field names follow
 * https://ai.google.dev/api/live; the API is in preview, so everything the
 * session reads goes through parseServerMessage and unknown fields are
 * ignored rather than trusted.
 */
import type { GeminiFunctionDeclaration } from "./geminiSchema";

export const LIVE_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/** Microphone audio as the API takes it, and the model's audio as it comes back. */
export const INPUT_RATE = 16000;
export const OUTPUT_RATE = 24000;

export function liveUrl(apiKey: string): string {
  return `${LIVE_URL}?key=${encodeURIComponent(apiKey.trim())}`;
}

/** The endpoint a short-lived token opens (the server's key stays on the server: gc-server api/gemini.rs). */
export const LIVE_TOKEN_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

export function liveTokenUrl(token: string): string {
  return `${LIVE_TOKEN_URL}?access_token=${encodeURIComponent(token.trim())}`;
}

export interface SetupOptions {
  model: string;
  system: string;
  functions: GeminiFunctionDeclaration[];
  voice?: string;
  /** BCP-47 language the model speaks ("hi-IN"); unset lets it choose. */
  language?: string;
  /**
   * Ask for session resumption: `""` for a new session that can be resumed later,
   * or a handle from an earlier session's `resumption` event to continue it.
   */
  resume?: string;
  /**
   * Turns are marked by the client (activityStart / activityEnd), with Gemini's own voice detection off:
   * a session started by the push-to-talk key, where a pause while the key is down must not end the turn.
   */
  manualTurns?: boolean;
}

/** Context size (tokens) at which Gemini drops the oldest turns: Talk's setup is ~22k, so ~40k of conversation fits. */
export const CONTEXT_TRIGGER = 64_000;
/** What is kept after a trim: the setup and the last ~18k tokens of turns. */
export const CONTEXT_KEEP = 40_000;

export function setupMessage(o: SetupOptions): Record<string, unknown> {
  const model = o.model.trim().startsWith("models/") ? o.model.trim() : `models/${o.model.trim()}`;
  return {
    setup: {
      model,
      generationConfig: {
        responseModalities: ["AUDIO"],
        ...(o.voice || o.language
          ? { speechConfig: { ...(o.voice ? { voiceConfig: { prebuiltVoiceConfig: { voiceName: o.voice } } } : {}), ...(o.language ? { languageCode: o.language } : {}) } }
          : {}),
      },
      systemInstruction: { parts: [{ text: o.system }] },
      ...(o.functions.length ? { tools: [{ functionDeclarations: o.functions }] } : {}),
      // What the user said and what the model said, as text for the chat.
      inputAudioTranscription: {},
      outputAudioTranscription: {},
      // Audio-only sessions otherwise end after about 15 minutes. Gemini re-reads the whole context for every
      // step, so its size is the cost of each step: left at Google's default (trim at 80 % of the window) a
      // 12-minute Talk session reached ~160k tokens a reply. Trimmed from CONTEXT_TRIGGER down to CONTEXT_KEEP,
      // a step costs at most the setup plus the last few turns; the model reads the part again with its tools.
      contextWindowCompression: { triggerTokens: String(CONTEXT_TRIGGER), slidingWindow: { targetTokens: String(CONTEXT_KEEP) } },
      ...(o.resume !== undefined ? { sessionResumption: o.resume ? { handle: o.resume } : {} } : {}),
      ...(o.manualTurns ? { realtimeInputConfig: { automaticActivityDetection: { disabled: true } } } : {}),
    },
  };
}

export const audioMessage = (base64Pcm: string) => ({ realtimeInput: { audio: { data: base64Pcm, mimeType: `audio/pcm;rate=${INPUT_RATE}` } } });

/** The microphone was paused: lets the server close the user's turn without waiting for more audio. */
export const audioEndMessage = () => ({ realtimeInput: { audioStreamEnd: true } });

/** The user's turn starts and ends: only with manual turns (the API refuses them while its voice detection is on). */
export const activityMessage = (start: boolean) => ({ realtimeInput: start ? { activityStart: {} } : { activityEnd: {} } });

export const textMessage = (text: string) => ({ realtimeInput: { text } });

/**
 * A still picture (JPEG, base64): the screen, so the model sees what the user sees, or a photo the user sent.
 * The Live API takes stills as `video` frames; one frame is enough for the model to look at it.
 */
export const imageMessage = (base64Jpeg: string) => ({ realtimeInput: { video: { data: base64Jpeg, mimeType: "image/jpeg" } } });

export interface FunctionResponse {
  id: string;
  name: string;
  response: Record<string, unknown>;
}

export const toolResponseMessage = (responses: FunctionResponse[]) => ({ toolResponse: { functionResponses: responses } });

export interface FunctionCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/** What one server message means for the session; several can arrive in one message. */
export type LiveEvent =
  | { type: "setup_complete" }
  | { type: "audio"; data: string }
  | { type: "input_transcript"; text: string }
  | { type: "output_transcript"; text: string }
  | { type: "interrupted" }
  | { type: "turn_complete" }
  | { type: "tool_call"; calls: FunctionCall[] }
  | { type: "tool_cancel"; ids: string[] }
  | { type: "go_away"; timeLeft?: string }
  /** A handle that resumes this session on a new connection (session resumption). */
  | { type: "resumption"; handle: string }
  /** Tokens Gemini counted for a response (`usageMetadata`, raw): see usage.ts. */
  | { type: "usage"; usage: Record<string, unknown> }
  | { type: "error"; message: string };

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export function parseServerMessage(text: string): LiveEvent[] {
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return [{ type: "error", message: "The voice service sent a message that is not JSON." }];
  }
  if (!isObj(msg)) return [];
  const out: LiveEvent[] = [];
  if ("setupComplete" in msg) out.push({ type: "setup_complete" });
  if (isObj(msg.error)) out.push({ type: "error", message: String(msg.error.message ?? "The voice service reported an error.") });

  const sc = msg.serverContent;
  if (isObj(sc)) {
    if (isObj(sc.inputTranscription) && typeof sc.inputTranscription.text === "string") out.push({ type: "input_transcript", text: sc.inputTranscription.text });
    const parts = isObj(sc.modelTurn) && Array.isArray(sc.modelTurn.parts) ? sc.modelTurn.parts : [];
    for (const p of parts) {
      if (isObj(p) && isObj(p.inlineData) && typeof p.inlineData.data === "string" && String(p.inlineData.mimeType ?? "").startsWith("audio/")) {
        out.push({ type: "audio", data: p.inlineData.data });
      }
    }
    if (isObj(sc.outputTranscription) && typeof sc.outputTranscription.text === "string") out.push({ type: "output_transcript", text: sc.outputTranscription.text });
    if (sc.interrupted === true) out.push({ type: "interrupted" });
    if (sc.turnComplete === true) out.push({ type: "turn_complete" });
  }

  const tc = msg.toolCall;
  if (isObj(tc) && Array.isArray(tc.functionCalls)) {
    const calls = tc.functionCalls.filter(isObj).map((c) => ({
      id: String(c.id ?? ""),
      name: String(c.name ?? ""),
      args: isObj(c.args) ? c.args : {},
    }));
    if (calls.length) out.push({ type: "tool_call", calls });
  }
  const cancel = msg.toolCallCancellation;
  if (isObj(cancel) && Array.isArray(cancel.ids)) out.push({ type: "tool_cancel", ids: cancel.ids.map(String) });
  const sr = msg.sessionResumptionUpdate;
  if (isObj(sr) && sr.resumable === true && typeof sr.newHandle === "string" && sr.newHandle) out.push({ type: "resumption", handle: sr.newHandle });
  if (isObj(msg.usageMetadata)) out.push({ type: "usage", usage: msg.usageMetadata });
  if (isObj(msg.goAway)) out.push({ type: "go_away", ...(typeof msg.goAway.timeLeft === "string" ? { timeLeft: msg.goAway.timeLeft } : {}) });
  return out;
}

/** A WebSocket frame as text: the service sends JSON, as text or (in browsers) as a Blob. */
export async function frameText(data: unknown): Promise<string> {
  if (typeof data === "string") return data;
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
  if (typeof Blob !== "undefined" && data instanceof Blob) return data.text();
  return "";
}

/** Why the socket closed, in the user's words; the reason text is the service's own when it gave one. */
export function closeReason(code: number, reason: string): string {
  const said = reason.trim();
  if (/api key|permission|unauthori[sz]ed|invalid.*key/i.test(said)) return "Gemini refused the API key. Check it in the voice settings.";
  if (/model.*not found|not supported|unknown model/i.test(said)) return `Gemini does not offer that model for voice: ${said}`;
  if (/quota|rate|exhausted/i.test(said)) return "The Gemini key's quota is used up for now. Wait a moment, or use a key with billing.";
  if (said) return `Voice stopped: ${said}`;
  return code === 1006 ? "The connection to Gemini was lost. Check the network and try again." : `Voice stopped (code ${code}).`;
}

// ------------------------------------------------------------------ PCM helpers

/** Float samples in [-1, 1] as base64 little-endian 16-bit PCM. */
export function floatToPcm16Base64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Base64 little-endian 16-bit PCM as float samples. */
export function pcm16Base64ToFloat(data: string): Float32Array<ArrayBuffer> {
  const bin = atob(data);
  const n = bin.length >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    if (v >= 0x8000) v -= 0x10000;
    out[i] = v / 0x8000;
  }
  return out;
}
