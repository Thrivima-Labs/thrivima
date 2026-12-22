/**
 * Microphone in, model speech out. The microphone runs in a 16 kHz
 * AudioContext (the browser resamples) so its samples go to Gemini as they
 * are; replies are 24 kHz PCM, queued back to back so they play without gaps
 * and dropped at once when the user talks over them. While a reply plays,
 * the microphone holds back what is only its echo (echoGate.ts).
 */
import { EchoGate, rmsOf } from "./echoGate";
import { floatToPcm16Base64, INPUT_RATE, OUTPUT_RATE, pcm16Base64ToFloat } from "./liveProtocol";

/** About 100 ms of audio per message: small enough to feel live, large enough not to flood the socket. */
const CHUNK = INPUT_RATE / 10;

/** 100 ms of 16 kHz mono PCM16 digital silence, used to keep realtime STT alive while speaker output is suppressed. */
export const SILENCE_CHUNK = floatToPcm16Base64(new Float32Array(CHUNK));

// Runs on the audio thread: hands the samples to the page in CHUNK-sized pieces.
const WORKLET = `
class GcMicTap extends AudioWorkletProcessor {
  constructor() { super(); this.buf = new Float32Array(${CHUNK}); this.n = 0; }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) for (let i = 0; i < ch.length; i++) {
      this.buf[this.n++] = ch[i];
      if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice(0)); this.n = 0; }
    }
    return true;
  }
}
registerProcessor("gc-mic-tap", GcMicTap);
`;

export interface Microphone {
  /** Pause or resume sending; the microphone stays open. */
  setMuted(muted: boolean): void;
  /** Push to talk held: the user is the one talking, so nothing is held back as echo. */
  passThrough?(on: boolean): void;
  /** How loud the last chunk was, 0–1, for the level meter. */
  level(): number;
  close(): Promise<void>;
}

export interface MicrophoneOptions {
  /**
   * "gate" (default): EchoGate drops echo chunks while playing, opening on loud barge-in (Gemini Live).
   * "silence": while playing (and not passThrough), sends digital silence instead of microphone audio and
   * zeros the level meter, so speaker feedback never reaches STT and the realtime STT stream stays alive.
   */
  echoPolicy?: "gate" | "silence";
}

/**
 * `playing` says whether the model's reply is coming out of the speaker: while it is, chunks that are
 * only its echo are not sent, so the model does not take its own voice for the user interrupting.
 */
export async function openMicrophone(
  onChunk: (base64Pcm: string) => void,
  playing: () => boolean = () => false,
  options?: MicrophoneOptions,
): Promise<Microphone> {
  const echoPolicy = options?.echoPolicy ?? "gate";
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot use a microphone here. Voice needs a secure page (https or localhost).");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext({ sampleRate: INPUT_RATE });
    const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
    try {
      await ctx.audioWorklet.addModule(url);
    } finally {
      URL.revokeObjectURL(url);
    }
    const source = ctx.createMediaStreamSource(stream);
    const tap = new AudioWorkletNode(ctx, "gc-mic-tap");
    let muted = false;
    let through = false;
    let level = 0;
    const gate = new EchoGate();
    tap.port.onmessage = (e: MessageEvent<Float32Array>) => {
      const samples = e.data;
      if (muted) {
        level = 0;
        return;
      }
      if (!through && echoPolicy === "silence" && playing()) {
        level = 0;
        onChunk(SILENCE_CHUNK);
        return;
      }
      let peak = 0;
      for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
      level = peak;
      const pcm = floatToPcm16Base64(samples);
      if (through || echoPolicy === "silence") onChunk(pcm);
      else for (const chunk of gate.admit(pcm, rmsOf(samples), playing(), performance.now())) onChunk(chunk);
    };
    source.connect(tap);
    const audioCtx = ctx;
    return {
      setMuted: (m) => {
        muted = m;
        if (m) level = 0;
      },
      passThrough: (on) => void (through = on),
      level: () => (muted ? 0 : level),
      async close() {
        tap.port.onmessage = null;
        source.disconnect();
        tap.disconnect();
        for (const t of stream.getTracks()) t.stop();
        await audioCtx.close().catch(() => undefined);
      },
    };
  } catch (e) {
    for (const t of stream.getTracks()) t.stop();
    await ctx?.close().catch(() => undefined);
    throw e;
  }
}

export interface Speaker {
  play(base64Pcm: string, rate?: number): void;
  /** Drop everything queued: the user started talking. */
  flush(): void;
  /** Whether speech is still playing. */
  speaking(): boolean;
  close(): Promise<void>;
}

export function openSpeaker(): Speaker {
  const ctx = new AudioContext({ sampleRate: OUTPUT_RATE });
  // Route every chunk through a shared GainNode so if autoplay policy rejects element.play()
  // asynchronously, reconnecting this node to ctx.destination saves already-scheduled chunks too.
  const out = ctx.createGain();
  // Played through a media element, not straight to ctx.destination: Chrome's echo cancellation takes
  // what media elements play as the echo to remove, and may leave raw Web Audio output out of it.
  const stream = ctx.createMediaStreamDestination();
  const element = typeof Audio === "function" ? new Audio() : null;
  if (element) {
    element.srcObject = stream.stream;
    out.connect(stream);
    // Refused (no user gesture yet in this page): play the plain way rather than not at all.
    void element.play().catch(() => {
      try {
        out.disconnect();
      } catch {
        /* already disconnected */
      }
      out.connect(ctx.destination);
    });
  } else {
    out.connect(ctx.destination);
  }
  const playing = new Set<AudioBufferSourceNode>();
  let next = 0;
  return {
    play(data, rate = 1) {
      const samples = pcm16Base64ToFloat(data);
      if (!samples.length) return;
      if (ctx.state === "suspended") void ctx.resume();
      const r = Number.isFinite(rate) && rate > 0 ? Math.max(0.5, Math.min(2, rate)) : 1;
      const buffer = ctx.createBuffer(1, samples.length, OUTPUT_RATE);
      buffer.copyToChannel(samples, 0);
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      if (r !== 1) node.playbackRate.value = r;
      node.connect(out);
      // A small lead so the first chunk is not clipped while the context starts.
      next = Math.max(next, ctx.currentTime + 0.05);
      node.start(next);
      next += buffer.duration / r;
      playing.add(node);
      node.onended = () => playing.delete(node);
    },
    flush() {
      for (const n of playing) {
        try {
          n.stop();
        } catch {
          /* already stopped */
        }
      }
      playing.clear();
      next = 0;
    },
    speaking: () => playing.size > 0,
    async close() {
      this.flush();
      try {
        out.disconnect();
      } catch {
        /* already disconnected */
      }
      if (element) {
        element.pause();
        element.srcObject = null;
      }
      await ctx.close().catch(() => undefined);
    },
  };
}
