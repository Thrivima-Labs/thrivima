/**
 * Voice through ElevenLabs: Scribe realtime speech-to-text for what the user
 * says, and our server's text-to-speech endpoint for what we say back. It only
 * hears and speaks; deciding what to answer is the caller's job.
 *
 * The ElevenLabs API key never reaches the browser. The STT socket is opened
 * with a single-use token our server mints (POST /api/voice/eleven/stt-token),
 * and speech audio comes through our server (POST /api/voice/eleven/tts).
 * The wire protocol is spoken directly because the @elevenlabs/* SDKs do not
 * fit the on-demand bundle.
 *
 * Everything with side effects (fetch, the socket, the microphone, the
 * speaker) is injected, so the whole flow runs in tests without a browser.
 */
import { openMicrophone, openSpeaker, SILENCE_CHUNK, type Microphone, type Speaker } from "./audio";
import { INPUT_RATE } from "./liveProtocol";

export type RelayStatus = "connecting" | "listening" | "speaking" | "muted" | "closed" | "error";

export interface RelayVoiceEvents {
  /** Words so far in the utterance being spoken (live feedback). */
  onPartial?(text: string): void;
  /** A finished utterance (the STT committed it): what the user said. */
  onTranscript(text: string): void;
  onStatus?(status: RelayStatus, detail?: string): void;
}

export interface RelayVoice {
  /**
   * Gets a token from our server, opens the microphone and the STT socket. Resolves when listening (or muted if
   * started muted). `listen: false` only speaks (Learn's narration): no token, no microphone, no socket.
   */
  start(o?: { muted?: boolean; listen?: boolean }): Promise<void>;
  /** Push to talk / mic button: muted stops sending audio and commits what was said so far (so it is transcribed now); unmuted resumes. */
  setMuted(muted: boolean): void;
  /** Speaks `text` (our TTS endpoint → Speaker). Resolves when it has played out or was interrupted. Long text is spoken in sentence-sized requests, in order. */
  speak(text: string, o?: { voiceId?: string; signal?: AbortSignal; rate?: number }): Promise<void>;
  /** Stops speaking at once (the user talked over it): flushes the speaker and aborts pending TTS requests. */
  interrupt(): void;
  /** Push to talk held: the microphone holds nothing back as echo. */
  passThrough(on: boolean): void;
  /** Push to talk let go: commits what was said; resolves when its transcript (or an answer that there is none) came. */
  commit(): Promise<void>;
  speaking(): boolean;
  /** Microphone level 0..1 for the meter. */
  level(): number;
  stop(): Promise<void>;
}

export interface ElevenDeps {
  fetch: typeof fetch;
  socket(url: string): { send(data: string): void; close(code?: number, reason?: string): void; onopen: ((ev: unknown) => void) | null; onmessage: ((ev: { data: unknown }) => void) | null; onclose: ((ev: { code: number; reason: string }) => void) | null; onerror: ((ev: unknown) => void) | null };
  microphone(onChunk: (base64Pcm: string) => void, playing?: () => boolean): Promise<Microphone>;
  speaker(): Speaker;
}

type ElevenSocket = ReturnType<ElevenDeps["socket"]>;

// ------------------------------------------------------------------ wire protocol (speech-to-text/references/realtime-*.md)

export const STT_URL = "wss://api.elevenlabs.io/v1/speech-to-text/realtime";
export const STT_MODEL = "scribe_v3_live";
export const STT_TOKEN_PATH = "/api/voice/eleven/stt-token";
export const TTS_PATH = "/api/voice/eleven/tts";

/**
 * The realtime socket URL. The browser cannot set headers on a WebSocket, so the single-use token rides
 * in the query. VAD makes the service commit on silence: with the default (manual) strategy a live
 * microphone never gets a committed transcript. `min_speech_duration_ms=200` filters out <200 ms clicks
 * and brief transients without clipping short words.
 */
export function sttUrl(token: string): string {
  const q = new URLSearchParams({
    model_id: STT_MODEL,
    audio_format: `pcm_${INPUT_RATE}`,
    commit_strategy: "vad",
    min_speech_duration_ms: "200",
    token,
  });
  return `${STT_URL}?${q.toString()}`;
}

export const audioChunkMessage = (base64Pcm: string) => ({ message_type: "input_audio_chunk", audio_base_64: base64Pcm, commit: false, sample_rate: INPUT_RATE });
/**
 * Official ElevenLabs Realtime STT manual commit frame: an empty `input_audio_chunk` with `commit: true`
 * (the protocol only defines `input_audio_chunk` and `update_keyterms` as client-to-server events).
 */
export const commitMessage = () => ({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: INPUT_RATE });

/** The documented error codes. Each may arrive as `{message_type: "error", error: code}` or as its own message_type. */
const ERROR_CODES = new Set([
  "auth_error",
  "quota_exceeded",
  "input_error",
  "rate_limited",
  "commit_throttled",
  "invalid_request",
  "session_time_limit_exceeded",
  "unaccepted_terms",
  "resource_exhausted",
  "queue_overflow",
  "chunk_size_exceeded",
  "insufficient_audio_activity",
  "transcriber_error",
]);

/**
 * Errors about one commit, not the session: a push-to-talk tap with nothing said, or taps too close
 * together. The session carries on, so the user is not told it failed.
 */
const SOFT_ERRORS = new Set(["commit_throttled", "insufficient_audio_activity"]);

export type SttEvent = { type: "started" } | { type: "partial"; text: string } | { type: "committed"; text: string } | { type: "error"; code: string; detail: string; soft: boolean } | { type: "other" };

/** One server frame as an event. Unknown or malformed frames are "other": new event types must not end the session. */
export function parseSttMessage(text: string): SttEvent {
  let msg: unknown;
  try {
    msg = JSON.parse(text);
  } catch {
    return { type: "other" };
  }
  if (!msg || typeof msg !== "object") return { type: "other" };
  const m = msg as Record<string, unknown>;
  const kind = typeof m.message_type === "string" ? m.message_type : "";
  const said = typeof m.text === "string" ? m.text : "";
  if (kind === "session_started") return { type: "started" };
  if (kind === "partial_transcript") return { type: "partial", text: said };
  // committed_transcript_with_timestamps repeats the same text and only comes with include_timestamps, which is not asked for.
  if (kind === "committed_transcript") return { type: "committed", text: said };
  const detail = typeof m.error === "string" ? m.error : typeof m.message === "string" ? m.message : "";
  // Older Scribe sockets named these scribe_<code>; the docs name them plainly. Both are taken.
  const named = kind.replace(/^scribe_/, "");
  if (kind === "error" || ERROR_CODES.has(named) || /error$/.test(named)) {
    const plain = named.replace(/_error$/, "");
    const code = kind === "error" ? (ERROR_CODES.has(detail) ? detail : "error") : ERROR_CODES.has(named) ? named : ERROR_CODES.has(plain) ? plain : named;
    return { type: "error", code, detail, soft: SOFT_ERRORS.has(code) };
  }
  return { type: "other" };
}

/** What the user is told when speech recognition stops. */
export function sttErrorText(code: string, detail: string): string {
  if (code.startsWith("auth")) return "ElevenLabs refused the voice token. Start voice again.";
  if (code.startsWith("quota")) return "The ElevenLabs voice quota is used up for now.";
  if (/rate_limited|resource_exhausted|queue_overflow/.test(code)) return "ElevenLabs is busy right now. Wait a moment, then start voice again.";
  if (code.startsWith("session_time_limit")) return "The voice session reached its time limit. Start voice again.";
  if (code.startsWith("unaccepted_terms")) return "The ElevenLabs account has not accepted the speech-to-text terms yet.";
  const why = detail && detail !== code ? `${code}: ${detail}` : detail || code;
  return `Speech recognition stopped (${why}).`;
}

function closeText(code: number, reason: string): string {
  const said = reason.trim();
  if (said) return `Speech recognition stopped: ${said}`;
  return code === 1006 ? "The connection to ElevenLabs was lost. Check the network and try again." : `Speech recognition stopped (code ${code}).`;
}

function micText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return /denied|not allowed|permission/i.test(msg) ? "Microphone access was blocked. Allow it in the browser's site settings, then start voice again." : msg;
}

/** Our server's `{"error": {"message"}}`, or a plain sentence when it sent none. */
/** What a learner or a Talk user reads when the day's ElevenLabs minutes on Thrivima's key are gone. */
export const OUT_OF_MINUTES =
  "Today's ElevenLabs voice minutes are used up; they come back at midnight (India time). Add your own ElevenLabs key in the Assistant's settings to keep talking.";

async function serverError(r: Response, what: string): Promise<string> {
  const j = (await r.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (r.status === 402) return OUT_OF_MINUTES;
  return j?.error?.message || `The server could not ${what} (${r.status}).`;
}

export const USAGE_PATH = "/api/voice/eleven/usage";
/** How often listening on the platform's key is reported. */
const REPORT_MS = 60_000;
/** Most listening one report may carry (the server takes at most 75 s). */
const MAX_REPORT_S = 75;

// ------------------------------------------------------------------ speech text

/** Below the server's 2000-character limit: a sentence-sized request starts playing sooner and an interrupt wastes less. */
export const SPEAK_CHUNK = 300;
const TTS_LIMIT = 2000;

/**
 * Text cut into the requests it is spoken in, in order. Whole sentences are packed together up to
 * `max`, except the first, which goes alone so speech starts as soon as possible. A sentence longer
 * than `max` is cut between words; only a single word over the server's limit is ever cut inside.
 */
export function splitSpeech(text: string, max = SPEAK_CHUNK): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  // A full stop followed by a space ends a sentence; "3.5 mm" stays whole.
  const sentences = clean.split(/(?<=[.!?…])\s+/);
  const pieces: string[] = [];
  for (const s of sentences) {
    if (s.length <= max) {
      pieces.push(s);
      continue;
    }
    let line = "";
    for (let word of s.split(" ")) {
      while (word.length > TTS_LIMIT) {
        if (line) pieces.push(line);
        line = "";
        pieces.push(word.slice(0, TTS_LIMIT));
        word = word.slice(TTS_LIMIT);
      }
      if (line && line.length + 1 + word.length > max) {
        pieces.push(line);
        line = word;
      } else line = line ? `${line} ${word}` : word;
    }
    if (line) pieces.push(line);
  }
  const out: string[] = [];
  let cur = "";
  for (const p of pieces) {
    if (cur && (out.length === 0 || cur.length + 1 + p.length > max)) {
      out.push(cur);
      cur = p;
    } else cur = cur ? `${cur} ${p}` : p;
  }
  if (cur) out.push(cur);
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** 100 ms of 24 kHz PCM16: network chunks can be tiny, and each piece played is one audio node. */
const MIN_PIECE = 4800;
/** How long a push-to-talk release waits for its transcript. */
const COMMIT_WAIT_MS = 3000;
/** Minimum spacing between manual commit frames to avoid ElevenLabs `commit_throttled` errors. */
const COMMIT_MIN_GAP_MS = 350;
/** How often playback is checked for having finished. */
const POLL_MS = 50;
/**
 * How long after Web Audio finishes scheduling samples we keep suppressing microphone input:
 * covers MediaStreamDestination + HTMLAudioElement + OS/Bluetooth output latency + room reverb.
 */
export const ECHO_TAIL_MS = 900;
/** How long after playback ends we still drop late-arriving STT commits that match our own TTS text. */
export const ECHO_TEXT_WINDOW_MS = 2500;

/** Words, not just noise or punctuation: what counts as the user talking over the reply. */
const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

const ECHO_WORD_RE = /[\p{L}\p{N}]+/gu;

function normalizeWords(text: string): string[] {
  return text.toLowerCase().match(ECHO_WORD_RE) ?? [];
}

/**
 * Whether `candidate` looks like a transcription of our own recently spoken `spoken` TTS text.
 * Uses ordered subsequence overlap (LCS >= 70%) plus at least one consecutive matching bigram and
 * a minimum length (>= 3 words, or >= 2 words totaling >= 15 chars) so short user replies ("yes",
 * "add fillets") and reordered follow-up commands ("add 2 mm fillets to the top") are never dropped.
 */
export function isLikelyEcho(candidate: string, spoken: string): boolean {
  const cand = normalizeWords(candidate);
  if (cand.length < 2) return false;
  if (cand.length === 2 && cand[0].length + cand[1].length < 15) return false;
  const ref = normalizeWords(spoken);
  if (ref.length < 2) return false;

  const refBigrams = new Set<string>();
  for (let i = 1; i < ref.length; i++) refBigrams.add(`${ref[i - 1]} ${ref[i]}`);
  let hasBigram = false;
  for (let i = 1; i < cand.length; i++) {
    if (refBigrams.has(`${cand[i - 1]} ${cand[i]}`)) {
      hasBigram = true;
      break;
    }
  }
  if (!hasBigram) return false;

  // Ordered subsequence (LCS) ensures words appear in the same spoken order, not scattered across the reply.
  const m = cand.length;
  const prev = new Uint16Array(m + 1);
  const curr = new Uint16Array(m + 1);
  for (let i = 0; i < ref.length; i++) {
    const rw = ref[i];
    for (let j = 0; j < m; j++) {
      curr[j + 1] = rw === cand[j] ? prev[j] + 1 : Math.max(prev[j + 1], curr[j]);
    }
    prev.set(curr);
  }
  return prev[m] / m >= 0.7;
}

// ------------------------------------------------------------------ the session

class ElevenVoice implements RelayVoice {
  private ws: ElevenSocket | null = null;
  private mic: Microphone | null = null;
  private micOpening: Promise<void> | null = null;
  private speaker: Speaker | null = null;
  private muted = false;
  private ready = false;
  private ended = false;
  private begun = false;
  private status: RelayStatus = "closed";
  /** Audio sent since the last commit: a mute with nothing new to transcribe sends no commit. */
  private uncommitted = false;
  private lastCommitAt = -Infinity;
  private through = false;
  /** commit() calls waiting for the service's answer. */
  private commits: (() => void)[] = [];
  /** Every speak() not yet finished, queued ones included, so interrupt() can stop them all. */
  private speeches = new Set<AbortController>();
  /** speak() calls play one after another, never over each other. */
  private queue: Promise<void> = Promise.resolve();
  /** Timestamp (ms) until which microphone input stays suppressed after playback to let speaker/room echo decay. */
  private echoTailUntil = 0;
  /** Recently spoken TTS text and when playback last ended, for dropping late-arriving echo transcripts. */
  private recentSpoken = "";
  private lastSpokenAt = 0;
  private readonly echoTailMs: number;
  private waitReady: { resolve(): void; reject(e: Error): void } | null = null;
  /** Listening on the platform's key: counted while the microphone is open and reported each minute. */
  private metered = false;
  private prepaidS = 0;
  private listenedMs = 0;
  private reportedS = 0;
  private listenSince: number | null = null;
  private reportTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private deps: ElevenDeps,
    private events: RelayVoiceEvents,
    private opts: { voiceId?: string; echoTailMs?: number } = {},
  ) {
    this.echoTailMs = opts.echoTailMs ?? ECHO_TAIL_MS;
  }

  async start(o: { muted?: boolean; listen?: boolean } = {}): Promise<void> {
    if (this.begun) throw new Error("This voice session has already started. Open a new one.");
    this.begun = true;
    // Initialize the speaker immediately so early speak() calls (e.g. typed messages while connecting) are never dropped.
    this.speaker = this.deps.speaker();
    if (o.listen === false) {
      this.muted = true;
      this.ready = true;
      this.setStatus("muted");
      return;
    }
    this.muted ||= !!o.muted;
    this.setStatus("connecting");
    let token: string;
    try {
      const r = await this.deps.fetch(STT_TOKEN_PATH, { method: "POST", credentials: "include" });
      if (!r.ok) throw Object.assign(new Error(await serverError(r, "start voice")), { status: r.status });
      const j = (await r.json().catch(() => ({}))) as { token?: unknown; first_listen_s?: unknown };
      if (typeof j.token !== "string" || !j.token) throw new Error("The server sent no voice token.");
      token = j.token;
      if (typeof j.first_listen_s === "number" && j.first_listen_s > 0) {
        this.metered = true;
        this.prepaidS = j.first_listen_s;
      }
    } catch (e) {
      if (this.ended) return;
      return this.fail(e instanceof Error ? e.message : String(e));
    }
    if (this.ended) return;

    const started = new Promise<void>((resolve, reject) => (this.waitReady = { resolve, reject }));
    // Settled by fail() as well; the rejection is handed to the caller below, never left unhandled.
    started.catch(() => undefined);
    const ws = this.deps.socket(sttUrl(token));
    this.ws = ws;
    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") this.handle(parseSttMessage(ev.data));
      else if (typeof Blob !== "undefined" && ev.data instanceof Blob) void ev.data.text().then((t) => this.handle(parseSttMessage(t)));
    };
    ws.onerror = () => undefined; // onclose follows with the reason
    ws.onclose = (ev) => void this.fail(closeText(ev.code, ev.reason)).catch(() => undefined);

    // Defer getUserMedia until unmuted when started muted (e.g. typed messages), avoiding an unexpected mic prompt.
    if (this.muted) {
      await started;
      if (!this.ended && !this.muted && !this.mic) {
        await this.openMic().catch((err) => this.fail(micText(err)));
      }
    } else {
      const mic = this.openMic().catch((err) => this.fail(micText(err)));
      await Promise.all([started, mic]);
    }
    if (this.ended) return;
    this.ready = true;
    this.listening(!this.muted);
    if (this.metered) this.reportTimer = setInterval(() => void this.report(), REPORT_MS);
    this.setStatus(this.muted ? "muted" : "listening");
  }

  private openMic(): Promise<void> {
    if (this.mic) return Promise.resolve();
    if (this.micOpening) return this.micOpening;
    this.micOpening = this.deps
      .microphone(
        (chunk) => this.onChunk(chunk),
        () => this.isEchoSuppressed(),
      )
      .then((m) => {
        if (this.ended) {
          void m.close();
        } else {
          this.mic = m;
          m.setMuted(this.muted);
          m.passThrough?.(this.through);
        }
      })
      .finally(() => {
        this.micOpening = null;
      });
    return this.micOpening;
  }

  /** The microphone opened or closed, for metering. */
  private listening(on: boolean): void {
    const now = Date.now();
    if (this.listenSince !== null) this.listenedMs += now - this.listenSince;
    this.listenSince = on ? now : null;
  }

  /** Listening past what the token counted, sent to the server; the day's end stops the session. */
  private async report(): Promise<void> {
    if (this.ended || !this.metered) return;
    this.listening(this.listenSince !== null);
    const owed = Math.floor(this.listenedMs / 1000) - this.prepaidS - this.reportedS;
    if (owed < 1) return;
    const secs = Math.min(owed, MAX_REPORT_S);
    this.reportedS += secs;
    try {
      const r = await this.deps.fetch(USAGE_PATH, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ listening_s: secs }),
      });
      if (r.status === 402) await this.fail(OUT_OF_MINUTES).catch(() => undefined);
    } catch {
      /* offline for a moment: the next report carries it */
      this.reportedS -= secs;
    }
  }

  setMuted(muted: boolean): void {
    if (this.ended) return;
    this.muted = muted;
    if (!muted && this.ready && this.ws && !this.mic) {
      void this.openMic().then(
        () => {
          if (this.ended) return;
          this.listening(!this.muted);
          if (this.status !== "speaking") this.setStatus(this.muted ? "muted" : "listening");
        },
        (err) => {
          if (this.ended) return;
          this.muted = true;
          this.setStatus("muted", micText(err));
        },
      );
      return;
    }
    this.mic?.setMuted(muted);
    if (this.ready && this.ws) this.listening(!muted);
    // Push to talk let go: transcribe now rather than after the VAD's silence wait.
    if (muted && this.uncommitted) this.sendCommit();
    if (this.ready && this.status !== "speaking") this.setStatus(muted ? "muted" : "listening");
  }

  async speak(text: string, o: { voiceId?: string; signal?: AbortSignal; rate?: number } = {}): Promise<void> {
    const parts = splitSpeech(text);
    if (!parts.length || this.ended || o.signal?.aborted) return;
    const ctl = new AbortController();
    const cancel = () => {
      ctl.abort();
      this.speaker?.flush();
    };
    o.signal?.addEventListener("abort", cancel, { once: true });
    this.speeches.add(ctl);
    this.uncommitted = false;
    this.rememberSpoken(text);
    const mine = this.queue.then(() => this.play(parts, o.voiceId || this.opts.voiceId, ctl.signal, o.rate));
    this.queue = mine.catch(() => undefined);
    try {
      await mine;
    } finally {
      o.signal?.removeEventListener("abort", cancel);
      this.speeches.delete(ctl);
      if (!this.speeches.size && !this.ended && this.status === "speaking") this.setStatus(this.muted ? "muted" : "listening");
    }
  }

  interrupt(): void {
    const wasSpeaking = this.speaking();
    for (const c of this.speeches) c.abort();
    this.speaker?.flush();
    if (wasSpeaking && !this.through) this.markEchoTail();
    if (!this.ended && this.status === "speaking") this.setStatus(this.muted ? "muted" : "listening");
  }

  passThrough(on: boolean): void {
    this.through = on;
    if (on) this.echoTailUntil = 0;
    this.mic?.passThrough?.(on);
  }

  commit(): Promise<void> {
    if (!this.ready || this.ended || !this.uncommitted) return Promise.resolve();
    if (!this.sendCommit()) return Promise.resolve();
    return new Promise((resolve) => {
      // Never waits forever on a service that did not answer: what came so far still goes.
      const timer = setTimeout(done, COMMIT_WAIT_MS);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.commits.push(done);
    });
  }

  speaking(): boolean {
    return this.speeches.size > 0 || (this.speaker?.speaking() ?? false);
  }

  level(): number {
    return this.mic?.level() ?? 0;
  }

  async stop(): Promise<void> {
    await this.shutdown("closed");
  }

  // ---------------------------------------------------------------- internals

  /** Sends a manual commit frame unless one was sent too recently (avoiding ElevenLabs `commit_throttled`). */
  private sendCommit(now = Date.now()): boolean {
    this.uncommitted = false;
    if (now - this.lastCommitAt < COMMIT_MIN_GAP_MS) return false;
    this.lastCommitAt = now;
    this.send(commitMessage());
    return true;
  }

  private isEchoSuppressed(now = Date.now()): boolean {
    return this.speaking() || now < this.echoTailUntil;
  }

  private rememberSpoken(text: string): void {
    const now = Date.now();
    const keep = now - this.lastSpokenAt <= ECHO_TEXT_WINDOW_MS && this.recentSpoken ? `${this.recentSpoken} ${text}` : text;
    // Cap to the most recent ~1500 chars so long sessions stay bounded.
    this.recentSpoken = keep.length > 1500 ? keep.slice(-1500) : keep;
    this.lastSpokenAt = now;
  }

  private markEchoTail(): void {
    const now = Date.now();
    this.echoTailUntil = Math.max(this.echoTailUntil, now + this.echoTailMs);
    this.lastSpokenAt = now;
  }

  private matchesRecentSpeech(text: string, now = Date.now()): boolean {
    if (!this.recentSpoken || now - this.lastSpokenAt > ECHO_TEXT_WINDOW_MS) return false;
    return isLikelyEcho(text, this.recentSpoken);
  }

  private onChunk(chunk: string): void {
    // Checked here too, not only in the microphone: a chunk already on its way when the user muted is not sent.
    if (this.muted || !this.ready || this.ended) return;
    if (!this.through && this.isEchoSuppressed()) {
      // Never forward speaker playback or its acoustic tail to Scribe; send digital silence so the
      // realtime WebSocket stays alive and VAD settles cleanly without marking audio as uncommitted.
      this.send(audioChunkMessage(SILENCE_CHUNK));
      return;
    }
    this.send(audioChunkMessage(chunk));
    this.uncommitted = true;
  }

  private handle(e: SttEvent): void {
    if (this.ended) return;
    switch (e.type) {
      case "started":
        this.waitReady?.resolve();
        this.waitReady = null;
        return;
      case "partial":
        if (!this.through) {
          // While speaking or in the post-playback echo tail, no real mic audio is sent to Scribe:
          // any partial arriving now is acoustic echo or stale pre-speech noise, never a self-interrupt.
          if (this.isEchoSuppressed() || this.matchesRecentSpeech(e.text)) return;
        } else if (hasWords(e.text) && this.speaking()) {
          this.interrupt();
        }
        this.events.onPartial?.(e.text);
        return;
      case "committed": {
        this.uncommitted = false;
        const said = e.text.trim();
        const drop = !this.through && this.commits.length === 0 && (this.isEchoSuppressed() || this.matchesRecentSpeech(said));
        if (said && !drop) this.events.onTranscript(said);
        this.answered();
        return;
      }
      case "error":
        this.answered();
        if (!e.soft) void this.fail(sttErrorText(e.code, e.detail)).catch(() => undefined);
        return;
    }
  }

  private answered(): void {
    for (const done of this.commits.splice(0)) done();
  }

  /** One speak() call's requests, in order, each streamed into the speaker; resolves once it has all played or was stopped. */
  private async play(parts: string[], voiceId: string | undefined, signal: AbortSignal, rate?: number): Promise<void> {
    if (!this.speaker && !this.ended) this.speaker = this.deps.speaker();
    let playedAudio = false;
    try {
      for (const text of parts) {
        if (signal.aborted || this.ended) return;
        let r: Response;
        try {
          r = await this.deps.fetch(TTS_PATH, {
            method: "POST",
            credentials: "include",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(voiceId ? { text, voice_id: voiceId } : { text }),
            signal,
          });
        } catch (e) {
          if (signal.aborted || this.ended) return;
          throw e;
        }
        if (!r.ok) throw Object.assign(new Error(await serverError(r, "speak")), { status: r.status });
        if (await this.stream(r, signal, rate)) playedAudio = true;
      }
      await this.playedOut(signal);
    } finally {
      if (playedAudio && !this.through) this.markEchoTail();
    }
  }

  /** The response body as PCM16 pieces for the speaker; a sample split between two network chunks is joined. */
  private async stream(r: Response, signal: AbortSignal, rate?: number): Promise<boolean> {
    let pending = new Uint8Array(0);
    let fed = false;
    const feed = (bytes: Uint8Array, last: boolean) => {
      const all = new Uint8Array(pending.length + bytes.length);
      all.set(pending);
      all.set(bytes, pending.length);
      if (!last && all.length < MIN_PIECE) {
        pending = all;
        return;
      }
      // A lone byte at the end of the whole stream is half a sample: dropped.
      const even = all.length & ~1;
      if (even && !signal.aborted && this.speaker) {
        const chunk = bytesToBase64(all.subarray(0, even));
        if (rate != null && rate !== 1) this.speaker.play(chunk, rate);
        else this.speaker.play(chunk);
        fed = true;
        this.lastSpokenAt = Date.now();
        if (this.status !== "speaking") this.setStatus("speaking");
      }
      pending = last ? new Uint8Array(0) : all.slice(even);
    };
    if (!r.body) {
      if (!signal.aborted) feed(new Uint8Array(await r.arrayBuffer()), true);
      return fed;
    }
    const reader = r.body.getReader();
    try {
      for (;;) {
        if (signal.aborted || this.ended) {
          await reader.cancel().catch(() => undefined);
          return fed;
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value?.length) feed(value, false);
      }
    } catch (e) {
      if (signal.aborted || this.ended) return fed;
      throw e;
    }
    feed(new Uint8Array(0), true);
    return fed;
  }

  /** Until the speaker has nothing left to play, or this speech was stopped. */
  private playedOut(signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const check = () => {
        if (signal.aborted || this.ended || !this.speaker?.speaking()) {
          signal.removeEventListener("abort", check);
          clearInterval(timer);
          resolve();
        }
      };
      const timer = setInterval(check, POLL_MS);
      signal.addEventListener("abort", check);
      check();
    });
  }

  private send(msg: object): void {
    try {
      this.ws?.send(JSON.stringify(msg));
    } catch {
      /* the socket is closing; onclose reports why */
    }
  }

  private setStatus(status: RelayStatus, detail?: string): void {
    this.status = status;
    this.events.onStatus?.(status, detail);
  }

  /** Ends the session with `detail` as the error, and rejects a start() still waiting. */
  private async fail(detail: string): Promise<never> {
    const waiting = this.waitReady;
    this.waitReady = null;
    await this.shutdown("error", detail);
    const err = new Error(detail);
    waiting?.reject(err);
    throw err;
  }

  private async shutdown(status: "closed" | "error", detail?: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    this.ready = false;
    if (this.reportTimer) clearInterval(this.reportTimer);
    this.reportTimer = null;
    this.answered();
    for (const c of this.speeches) c.abort();
    const ws = this.ws;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      try {
        ws.close(1000, "voice stopped");
      } catch {
        /* already closed */
      }
    }
    const mic = this.mic;
    const speaker = this.speaker;
    this.mic = null;
    this.speaker = null;
    await Promise.all([mic?.close(), speaker?.close()]);
    this.setStatus(status, detail);
    // start() waiting on the socket when stop() came: it ends quietly.
    this.waitReady?.resolve();
    this.waitReady = null;
  }
}

export function openElevenVoice(deps: ElevenDeps, events: RelayVoiceEvents, opts: { voiceId?: string; echoTailMs?: number } = {}): RelayVoice {
  return new ElevenVoice(deps, events, opts);
}

/** The browser defaults: global fetch, WebSocket, openMicrophone (silence-while-speaking echo policy), openSpeaker. */
export const browserElevenDeps = (): ElevenDeps => ({
  // Called through a wrapper: fetch detached from window throws "Illegal invocation" in some browsers.
  fetch: (input, init) => fetch(input, init),
  socket: (url) => new WebSocket(url) as unknown as ReturnType<ElevenDeps["socket"]>,
  microphone: (onChunk, playing) => openMicrophone(onChunk, playing, { echoPolicy: "silence" }),
  speaker: openSpeaker,
});
