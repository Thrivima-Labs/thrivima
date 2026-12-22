/**
 * Talk with a voice that only hears and speaks (ElevenLabs: elevenVoice.ts),
 * and the typed Assistant doing the work. Each finished utterance goes to the
 * Assistant (its model, its tools, its undo step and chat entry); its reply is
 * spoken. The same surface as VoiceSession, so the voice bar, the microphone
 * button and push to talk drive either.
 */
import type { Step } from "../agent/loop";
import { RELAY_TOOL, type RelayAnswer, type VoiceEvents, type VoiceStatus } from "./voiceSession";

/** What relayTalk needs from a voice (elevenVoice.ts's RelayVoice). */
export interface HearAndSpeak {
  start(o?: { muted?: boolean }): Promise<void>;
  setMuted(muted: boolean): void;
  speak(text: string): Promise<void>;
  interrupt(): void;
  /** Push to talk held: nothing is held back as echo. */
  passThrough(on: boolean): void;
  /** Transcribe what was said since the last transcript now; resolves once its transcript (if any) has come. */
  commit(): Promise<void>;
  speaking(): boolean;
  level(): number;
  stop(): Promise<void>;
}

/** What the voice reports while it runs; relayTalk turns it into the voice bar's state. */
export interface HearAndSpeakEvents {
  onPartial(text: string): void;
  onTranscript(text: string): void;
  onStatus(status: VoiceStatus, detail?: string): void;
}

export class RelayTalk {
  private status: VoiceStatus = "closed";
  private muted = false;
  private ended = false;
  /** Utterances run one after another: a second one waits for the first reply. */
  private queue: Promise<void> = Promise.resolve();
  private voice: HearAndSpeak | null = null;
  private held = false;
  private mutedBeforeHold = true;
  /** What was said while the key is down: one request when it comes up, however often the voice cut it at a pause. */
  private heard: string[] | null = null;
  /** Whether the previous turn surfaced a non-fatal speech error that should clear on the next successful turn. */
  private hadSpeakError = false;

  constructor(
    private readonly open: (events: HearAndSpeakEvents) => HearAndSpeak,
    private readonly relay: (request: string) => Promise<RelayAnswer>,
    private readonly events: VoiceEvents = {},
  ) {}

  get current(): VoiceStatus {
    return this.status;
  }

  get microphoneMuted(): boolean {
    return this.muted;
  }

  async start(o: { microphone?: boolean } = {}): Promise<void> {
    // A push-to-talk key let go before the start still counts.
    this.muted ||= o.microphone === false;
    this.setStatus("connecting");
    this.voice = this.open({
      onPartial: (text) => {
        if (this.status === "working" && !this.held) return;
        this.events.onLive?.({ user: [...(this.heard ?? []), text].join(" "), typed: false, reply: "", steps: [] });
      },
      onTranscript: (text) => (this.heard ? void this.heard.push(text) : this.ask(text, false)),
      onStatus: (s, detail) => {
        if (this.ended) return;
        // The voice's own states, except while a request is with the Assistant ("working" is ours).
        if (s === "error" || s === "closed") void this.finish(s, detail);
        else if (this.status !== "working") this.setStatus(s === "listening" && this.muted ? "muted" : s, detail);
      },
    });
    if (this.held) this.voice.passThrough(true);
    try {
      await this.voice.start({ muted: this.muted });
      if (!this.ended && this.status === "connecting") this.setStatus(this.muted ? "muted" : "listening");
    } catch (err) {
      await this.finish("error", err instanceof Error ? err.message : String(err));
    }
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.voice?.setMuted(muted);
    if (this.status === "listening" || this.status === "muted") this.setStatus(muted ? "muted" : "listening");
  }

  /**
   * Push to talk, taken as said. Down: the reply stops at once and the microphone listens. Up: what was said
   * since goes to the Assistant as one request, and the microphone goes back to how it was before the key.
   */
  hold(on: boolean): void {
    if (on === this.held || this.ended) return;
    this.held = on;
    this.voice?.passThrough(on);
    if (on) {
      this.mutedBeforeHold = this.muted || this.status === "closed";
      this.heard = [];
      this.voice?.interrupt();
      this.setMuted(false);
      return;
    }
    const heard = this.heard ?? [];
    const done = this.voice?.commit() ?? Promise.resolve();
    this.setMuted(this.mutedBeforeHold);
    void done.then(() => {
      if (this.heard === heard) this.heard = null;
      this.ask(heard.join(" "), false);
    });
  }

  /** Stops the current spoken reply immediately without ending the session. */
  interrupt(): void {
    if (this.ended) return;
    this.voice?.interrupt();
  }

  /** A typed message in the same conversation: it goes to the Assistant and the reply is spoken. */
  sendText(text: string): void {
    this.ask(text, true);
  }

  level(): number {
    return this.voice?.level() ?? 0;
  }

  async stop(): Promise<void> {
    await this.finish("closed");
  }

  private ask(text: string, typed: boolean): void {
    const words = text.trim();
    if (!words || this.ended) return;
    this.queue = this.queue
      .then(async () => {
        if (this.ended) return;
        this.voice?.interrupt();
        const step: Step = { id: `r${Date.now()}`, tool: RELAY_TOOL, title: "Asked the assistant", status: "running", mutates: true };
        this.setStatus("working");
        this.events.onLive?.({ user: words, typed, reply: "", steps: [step] });
        let answer: RelayAnswer;
        try {
          answer = await this.relay(words);
        } catch (err) {
          answer = { ok: false, reply: "", error: err instanceof Error ? err.message : String(err) };
        }
        step.status = answer.ok ? "ok" : "error";
        const said = answer.ok ? answer.reply : `That didn't work: ${answer.error ?? "the assistant could not do it."}`;
        this.events.onLive?.({ user: words, typed, reply: said, steps: [step] });
        let speakErr: string | null = null;
        let fatalSpeak = false;
        try {
          if (said && !this.ended) {
            this.setStatus("speaking");
            await this.voice?.speak(said);
          }
        } catch (err) {
          speakErr = err instanceof Error ? err.message : String(err);
          fatalSpeak = isFatalSpeakError(err, speakErr);
        } finally {
          // The Assistant made its own chat entry; this turn is for the voice bar's history only.
          this.events.onTurn?.({ user: words, ...(typed ? { typed } : {}), reply: said, steps: [step], changes: null });
          this.events.onLive?.({ user: "", typed: false, reply: "", steps: [] });
          if (!this.ended) {
            if (speakErr) {
              if (fatalSpeak) {
                await this.finish("error", speakErr);
              } else {
                this.hadSpeakError = true;
                this.setStatus(this.muted ? "muted" : "listening", speakErr);
              }
            } else if (this.hadSpeakError) {
              this.hadSpeakError = false;
              this.setStatus(this.muted ? "muted" : "listening", "");
            } else {
              this.setStatus(this.muted ? "muted" : "listening");
            }
          }
        }
      })
      .catch(() => undefined);
  }

  private async finish(status: "closed" | "error", detail?: string): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    const v = this.voice;
    this.voice = null;
    await v?.stop().catch(() => undefined);
    this.setStatus(status, detail);
  }

  private setStatus(status: VoiceStatus, detail?: string): void {
    this.status = status;
    this.events.onStatus?.(status, detail);
  }
}

function isFatalSpeakError(err: unknown, message: string): boolean {
  const status = typeof err === "object" && err !== null && "status" in err ? (err as { status?: unknown }).status : undefined;
  if (status === 401 || status === 402 || status === 403) return true;
  return /\b(401|402|403)\b|minutes are used up|quota|unauthorized|forbidden|invalid.*key|not configured/i.test(message);
}
