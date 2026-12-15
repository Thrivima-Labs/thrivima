/**
 * One voice-tutor session over a lesson (Gemini Live): the tutor hears the
 * learner, speaks, and teaches through the lesson's own tools (TutorHost).
 *
 * - The lesson decides what is done (check_step reads the document); the
 *   tutor cannot tick a step, and does one only when the learner asks.
 * - The lesson tells the tutor what happens (`event`): a finished step, a
 *   learner who has gone quiet, an error. The tutor reacts without being asked.
 * - A session on the server's key runs in stretches (POST /api/tutor/token
 *   grants minutes from the day's budget). Before a stretch ends the session
 *   moves to a new connection with Gemini's session resumption, so the
 *   conversation carries on; when the day's minutes are used up it ends and
 *   says so.
 *
 * Everything with side effects (sockets, microphone, speaker, tokens, the
 * lesson) is injected, so the whole flow runs in tests without a browser.
 */
import type { Microphone, Speaker } from "../../ai/voice/audio";
import {
  audioEndMessage,
  audioMessage,
  closeReason,
  frameText,
  imageMessage,
  liveTokenUrl,
  liveUrl,
  parseServerMessage,
  setupMessage,
  textMessage,
  toolResponseMessage,
  type FunctionCall,
  type FunctionResponse,
  type LiveEvent,
} from "../../ai/voice/liveProtocol";
import type { LiveSocket } from "../../ai/voice/voiceSession";
import type { GeminiFunctionDeclaration } from "../../ai/voice/geminiSchema";

/** What the tutor's tools do: answered by the lesson panel. */
export interface TutorHost {
  state(): Record<string, unknown>;
  check(): { done: boolean; missing: string | null };
  showControl(): { shown: boolean };
  hint(): string;
  next(): { ok: boolean; reason?: string; now?: string };
  doItForMe(): Promise<{ ok: boolean; error?: string }>;
  /** A read-only model tool (list_features, measure…). */
  readTool(name: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  /** A still of the screen, JPEG base64, when the learner allows it. */
  snapshot(): Promise<string | null>;
}

export interface Grant {
  token: string;
  /** How long this stretch lasts. */
  expiresInS: number;
  remainingS?: number;
}

/** Why a grant was refused, for the learner. */
export class BudgetError extends Error {}

export interface TutorDeps {
  socket(url: string): LiveSocket;
  /** `playing`: whether the reply is coming out of the speaker, so the microphone can hold back its echo. */
  microphone(onChunk: (base64Pcm: string) => void, playing?: () => boolean): Promise<Microphone>;
  speaker(): Speaker;
  /** A token for the next stretch (server key); null when the browser's own key is used. */
  grant: (() => Promise<Grant>) | null;
  host: TutorHost;
  /** Timers, injectable for tests. */
  setTimeout?: (f: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
}

export type TutorStatus = "connecting" | "listening" | "speaking" | "thinking" | "muted" | "closed" | "error";

export interface TutorEvents {
  onStatus?(status: TutorStatus, detail?: string): void;
  /** What the tutor is saying now, and what the learner last said. */
  onCaption?(tutor: string, learner: string): void;
  /** Minutes left today on the server's key, when known. */
  onRemaining?(seconds: number): void;
  /** Gemini's token counts for a response (`usageMetadata`), for ai/voice/usage.ts. */
  onUsage?(usage: Record<string, unknown>): void;
}

export interface TutorOptions {
  apiKey?: string;
  model: string;
  voice?: string;
  language: string;
  system: string;
  functions: GeminiFunctionDeclaration[];
  /** The first thing the tutor hears from the lesson (it then greets the learner). */
  opening: string;
}

/** Renew this long before a stretch ends. */
const RENEW_EARLY_S = 45;

export class TutorSession {
  private ws: LiveSocket | null = null;
  private mic: Microphone | null = null;
  private speaker: Speaker | null = null;
  private opts: TutorOptions | null = null;
  private handle = "";
  private ready = false;
  private ended = false;
  private muted = false;
  private status: TutorStatus = "closed";
  private tutorSaid = "";
  private learnerSaid = "";
  private queue: Promise<void> = Promise.resolve();
  private renewTimer: unknown = null;
  private goodbyeTimer: unknown = null;
  private pending: string[] = [];
  /** A connection being swapped in during renewal. */
  private next: LiveSocket | null = null;
  private renewing = false;
  private renewRetries = 0;
  private initialGrantS: number | null = null;
  private nextGrantS: number | null = null;

  constructor(private readonly deps: TutorDeps, private readonly events: TutorEvents = {}) {}

  get current(): TutorStatus {
    return this.status;
  }

  async start(o: TutorOptions): Promise<void> {
    if (!this.deps.grant && !o.apiKey?.trim()) throw new Error("Add a Gemini API key in the voice settings to use the tutor here.");
    this.opts = o;
    this.setStatus("connecting");
    await this.connect(false);
  }

  /** Something that happened in the lesson, for the tutor to react to. */
  event(text: string): void {
    this.say(`[lesson] ${text}`);
  }

  /** The learner typed instead of speaking. */
  sendText(text: string): void {
    const t = text.trim();
    if (!t) return;
    this.learnerSaid = t;
    this.emitCaption();
    this.say(t);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.mic?.setMuted(muted);
    if (muted && this.mic) this.send(audioEndMessage());
    if (this.ready && !this.ended && this.status !== "connecting") {
      this.setStatus(muted ? "muted" : "listening");
    }
  }

  /** Send a still of the screen now (the learner pressed "look"). */
  async look(): Promise<boolean> {
    const img = await this.deps.host.snapshot();
    if (!img) return false;
    this.send(imageMessage(img));
    return true;
  }

  level(): number {
    return this.mic?.level() ?? 0;
  }

  async stop(): Promise<void> {
    await this.shutdown("closed");
  }

  // ---------------------------------------------------------------- connections

  private closeSocket(ws: LiveSocket | null, reason: string): void {
    if (!ws) return;
    ws.onclose = null;
    ws.onmessage = null;
    try {
      ws.close(1000, reason);
    } catch {
      /* already closed */
    }
  }

  private async connect(renewal: boolean): Promise<void> {
    const o = this.opts!;
    let url: string;
    let grant: Grant | null = null;
    if (this.deps.grant) {
      grant = await this.deps.grant();
      url = liveTokenUrl(grant.token);
      if (grant.remainingS !== undefined) this.events.onRemaining?.(grant.remainingS);
    } else url = liveUrl(o.apiKey!);
    if (this.ended) return;
    const ws = this.deps.socket(url);
    if (renewal) {
      this.closeSocket(this.next, "superseded");
      this.next = ws;
      this.nextGrantS = grant?.expiresInS ?? null;
    } else {
      this.ws = ws;
      this.initialGrantS = grant?.expiresInS ?? null;
    }
    ws.onopen = () =>
      ws.send(JSON.stringify(setupMessage({ model: o.model, system: o.system, functions: o.functions, voice: o.voice, language: o.language, resume: this.handle })));
    ws.onmessage = (ev) => {
      void frameText(ev.data).then((text) => {
        for (const e of parseServerMessage(text)) this.handle_(ws, e);
      });
    };
    ws.onerror = () => undefined;
    ws.onclose = (ev) => {
      if (this.ended) return;
      if (ws === this.next) {
        this.next = null;
        this.nextGrantS = null;
        this.renewing = false;
        const reason = closeReason(ev.code, ev.reason);
        if (this.renewRetries < 1) {
          this.renewRetries++;
          void this.renew();
        } else {
          this.endSoon(`The tutor couldn't continue: ${reason}`);
        }
        return;
      }
      if (ws !== this.ws) return;
      void this.shutdown("error", closeReason(ev.code, ev.reason));
    };
  }

  private scheduleRenewal(seconds: number): void {
    const set = this.deps.setTimeout ?? ((f, ms) => setTimeout(f, ms));
    const clear = this.deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    if (this.renewTimer) clear(this.renewTimer);
    this.renewTimer = set(() => void this.renew(), Math.max(5, seconds - RENEW_EARLY_S) * 1000);
  }

  private endSoon(why: string): void {
    if (this.ended || this.goodbyeTimer) return;
    // The current stretch still has a little time: let the tutor say goodbye, then end.
    this.say(`[lesson] The tutor's time is ending (${why}). Tell the learner in one sentence that you have to stop now and they can carry on with Let me try.`);
    const set = this.deps.setTimeout ?? ((f, ms) => setTimeout(f, ms));
    this.goodbyeTimer = set(() => void this.shutdown("closed", why), (RENEW_EARLY_S - 10) * 1000);
  }

  /** Move to a new connection that resumes this conversation. */
  private async renew(): Promise<void> {
    if (this.ended || this.renewing || this.next) return;
    this.renewing = true;
    try {
      await this.connect(true);
      if (this.ended) this.renewing = false;
    } catch (e) {
      this.renewing = false;
      const why = e instanceof BudgetError ? e.message : `The tutor couldn't continue: ${e instanceof Error ? e.message : String(e)}`;
      this.endSoon(why);
    }
  }

  private handle_(from: LiveSocket, e: LiveEvent): void {
    // A renewal's connection takes over once Gemini has resumed the session on it.
    if (from === this.next) {
      if (e.type === "setup_complete") {
        const old = this.ws;
        const expiresInS = this.nextGrantS;
        this.ws = from;
        this.next = null;
        this.nextGrantS = null;
        this.renewing = false;
        this.renewRetries = 0;
        this.closeSocket(old, "renewed");
        if (expiresInS != null) this.scheduleRenewal(expiresInS);
      } else if (e.type !== "resumption") return;
    } else if (from !== this.ws) return;
    switch (e.type) {
      case "setup_complete":
        if (!this.ready) {
          this.ready = true;
          if (this.initialGrantS != null) {
            const exp = this.initialGrantS;
            this.initialGrantS = null;
            this.scheduleRenewal(exp);
          }
          void this.openAudio().then(() => {
            for (const t of this.pending.splice(0)) this.send(textMessage(t));
            this.send(textMessage(`[lesson] ${this.opts!.opening}`));
          });
        }
        break;
      case "resumption":
        this.handle = e.handle;
        break;
      case "audio":
        this.speaker?.play(e.data);
        if (this.status !== "thinking") this.setStatus("speaking");
        break;
      case "input_transcript":
        this.learnerSaid = (this.learnerSaid + e.text).slice(-200);
        this.emitCaption();
        break;
      case "output_transcript":
        this.tutorSaid += e.text;
        this.emitCaption();
        break;
      case "interrupted":
        this.speaker?.flush();
        break;
      case "tool_call":
        this.queue = this.queue.then(() => this.runCalls(e.calls));
        break;
      case "turn_complete":
        this.queue = this.queue.then(() => {
          this.tutorSaid = "";
          this.learnerSaid = "";
          if (!this.ended) this.setStatus(this.muted ? "muted" : "listening");
        });
        break;
      case "usage":
        this.events.onUsage?.(e.usage);
        break;
      case "go_away":
        // Gemini is about to close this connection: move to a new one now.
        void this.renew();
        break;
      case "error":
        void this.shutdown("error", e.message);
        break;
      default:
        break;
    }
  }

  private async openAudio(): Promise<void> {
    try {
      this.speaker = this.deps.speaker();
      const mic = await this.deps.microphone((chunk) => this.send(audioMessage(chunk)), () => this.speaker?.speaking() ?? false);
      if (this.ended) return void (await mic.close());
      this.mic = mic;
      mic.setMuted(this.muted);
      this.setStatus(this.muted ? "muted" : "listening");
    } catch (err) {
      // Typing still works: a refused microphone mutes rather than ends the tutor.
      this.muted = true;
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus("muted", /denied|not allowed|permission/i.test(msg) ? "Microphone access was blocked: type to the tutor, or allow the microphone in the browser's site settings." : msg);
    }
  }

  private async runCalls(calls: FunctionCall[]): Promise<void> {
    if (this.ended) return;
    this.setStatus("thinking");
    const h = this.deps.host;
    const responses: FunctionResponse[] = [];
    for (const c of calls) {
      let r: Record<string, unknown>;
      try {
        switch (c.name) {
          case "lesson_state":
            r = { ok: true, ...h.state() };
            break;
          case "check_step":
            r = { ok: true, ...h.check() };
            break;
          case "show_control":
            r = { ok: true, ...h.showControl() };
            break;
          case "show_hint":
            r = { ok: true, hint: h.hint() };
            break;
          case "next_step":
            r = { ...h.next() };
            break;
          case "do_it_for_me":
            r = { ...(await h.doItForMe()) };
            break;
          case "look_at_screen": {
            const img = await h.snapshot();
            if (img) this.send(imageMessage(img));
            r = img ? { ok: true, note: "A still of the screen was sent with this answer." } : { ok: false, error: "Screen sharing is off: ask the learner to turn on the camera icon in the tutor bar, or to describe what they see." };
            break;
          }
          default:
            r = await h.readTool(c.name, c.args);
        }
      } catch (err) {
        r = { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      responses.push({ id: c.id, name: c.name, response: r });
    }
    if (responses.length) this.send(toolResponseMessage(responses));
  }

  // ---------------------------------------------------------------- plumbing

  private say(text: string): void {
    if (this.ended) return;
    if (this.ready) this.send(textMessage(text));
    else this.pending.push(text);
  }

  private send(msg: unknown): void {
    if (this.ended || !this.ws) return;
    try {
      this.ws.send(JSON.stringify(msg));
    } catch {
      /* closing: onclose says why */
    }
  }

  private emitCaption(): void {
    this.events.onCaption?.(this.tutorSaid.trim(), this.learnerSaid.trim());
  }

  private setStatus(s: TutorStatus, detail?: string): void {
    this.status = s;
    this.events.onStatus?.(s, detail);
  }

  private async shutdown(status: "closed" | "error", detail?: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    const clear = this.deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>));
    if (this.renewTimer) clear(this.renewTimer);
    if (this.goodbyeTimer) clear(this.goodbyeTimer);
    this.renewTimer = this.goodbyeTimer = null;
    this.renewing = false;
    this.closeSocket(this.ws, "tutor stopped");
    this.closeSocket(this.next, "tutor stopped");
    this.ws = this.next = null;
    await Promise.all([this.mic?.close(), this.speaker?.close()]);
    this.mic = null;
    this.speaker = null;
    this.setStatus(status, detail);
  }
}
