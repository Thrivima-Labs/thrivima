/**
 * ElevenLabs voice with a fake server, socket, microphone and speaker: no
 * network, no audio. The socket side follows the Scribe realtime protocol
 * as documented; the HTTP side is our own server's API.
 */
import { describe, expect, it } from "vitest";
import { SILENCE_CHUNK, type Microphone, type Speaker } from "./audio";
import { isLikelyEcho, openElevenVoice, parseSttMessage, splitSpeech, type ElevenDeps, type RelayStatus } from "./elevenVoice";

class FakeSocket {
  url = "";
  sent: Record<string, unknown>[] = [];
  closes = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.closes++;
  }
  server(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  audio() {
    return this.sent.filter((m) => m.message_type === "input_audio_chunk" && m.commit === false);
  }
  commits() {
    return this.sent.filter((m) => m.message_type === "input_audio_chunk" && m.commit === true);
  }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** A streamed audio/pcm body that gives `chunks` and then either ends or (hang) waits until the request is aborted. */
function pcmBody(chunks: Uint8Array[], signal: AbortSignal | undefined, hang = false): Response {
  let i = 0;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      signal?.addEventListener("abort", () => c.error(new DOMException("aborted", "AbortError")));
    },
    pull(c) {
      if (i < chunks.length) c.enqueue(chunks[i++]);
      else if (!hang) c.close();
      else return new Promise<void>(() => undefined);
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "audio/pcm" } });
}

const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

function bytesOf(b64: string): number[] {
  return Array.from(atob(b64), (c) => c.charCodeAt(0));
}

interface Setup {
  token?: () => Response;
  tts?: (body: { text: string; voice_id?: string }, signal: AbortSignal | undefined) => Response;
  micFails?: Error;
  echoTailMs?: number;
}

function setup(o: Setup = {}) {
  const socket = new FakeSocket();
  const requests: { url: string; init: RequestInit | undefined }[] = [];
  const ttsBodies: { text: string; voice_id?: string }[] = [];
  const ttsSignals: AbortSignal[] = [];
  const statuses: [RelayStatus, string | undefined][] = [];
  const partials: string[] = [];
  const transcripts: string[] = [];
  const mic = { onChunk: (_: string) => undefined as void, playing: (() => false) as () => boolean, muted: [] as boolean[], through: [] as boolean[], closes: 0, opened: false };
  const speaker = { played: [] as string[], rates: [] as (number | undefined)[], busy: false, flushes: 0, closes: 0 };
  let sockets = 0;

  const deps: ElevenDeps = {
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      requests.push({ url, init });
      if (url === "/api/voice/eleven/stt-token") return o.token ? o.token() : json(200, { token: "tok+1/=" });
      if (url === "/api/voice/eleven/tts") {
        const body = JSON.parse(String(init?.body)) as { text: string; voice_id?: string };
        ttsBodies.push(body);
        if (init?.signal) ttsSignals.push(init.signal);
        if (init?.signal?.aborted) throw new DOMException("aborted", "AbortError");
        return o.tts ? o.tts(body, init?.signal ?? undefined) : pcmBody([new Uint8Array([1, 0, 2, 0])], init?.signal ?? undefined);
      }
      return json(404, { error: { code: "not_found", message: "no route" } });
    }) as typeof fetch,
    socket: (url) => {
      sockets++;
      socket.url = url;
      return socket;
    },
    microphone: async (onChunk, playing) => {
      if (o.micFails) throw o.micFails;
      mic.onChunk = onChunk;
      mic.playing = playing ?? (() => false);
      mic.opened = true;
      const m: Microphone = {
        setMuted: (x) => void mic.muted.push(x),
        passThrough: (x) => void mic.through.push(x),
        level: () => 0.5,
        close: async () => void mic.closes++,
      };
      return m;
    },
    speaker: () => {
      const s: Speaker = {
        play: (b64, rate) => {
          speaker.played.push(b64);
          speaker.rates.push(rate);
          speaker.busy = true;
        },
        flush: () => {
          speaker.flushes++;
          speaker.busy = false;
        },
        speaking: () => speaker.busy,
        close: async () => void speaker.closes++,
      };
      return s;
    },
  };
  const voice = openElevenVoice(
    deps,
    {
      onPartial: (t) => void partials.push(t),
      onTranscript: (t) => void transcripts.push(t),
      onStatus: (s, d) => void statuses.push([s, d]),
    },
    { echoTailMs: o.echoTailMs },
  );
  /** Starts and lets the service answer session_started. */
  async function started(opts?: { muted?: boolean }) {
    const p = voice.start(opts);
    await tick();
    socket.server({ message_type: "session_started", session_id: "s1", config: { sample_rate: 16000, audio_format: "pcm_16000", commit_strategy: "vad" } });
    await p;
  }
  return { voice, socket, requests, ttsBodies, ttsSignals, statuses, partials, transcripts, mic, speaker, started, sockets: () => sockets };
}

describe("ElevenLabs voice: listening", () => {
  it("gets a single-use token from our server and opens the documented realtime URL with it", async () => {
    const t = setup();
    const p = t.voice.start();
    await tick();
    expect(t.requests[0].url).toBe("/api/voice/eleven/stt-token");
    expect(t.requests[0].init?.method).toBe("POST");
    expect(t.socket.url).toBe("wss://api.elevenlabs.io/v1/speech-to-text/realtime?model_id=scribe_v3_live&audio_format=pcm_16000&commit_strategy=vad&min_speech_duration_ms=200&token=tok%2B1%2F%3D");
    // No API key anywhere in what the browser opens.
    expect(t.socket.url).not.toMatch(/xi-api-key|xi_api_key/);
    // Not listening until the service says the session started.
    let done = false;
    void p.then(() => (done = true));
    await tick();
    expect(done).toBe(false);
    t.socket.server({ message_type: "session_started", session_id: "s1" });
    await p;
    expect(t.statuses.map((s) => s[0])).toEqual(["connecting", "listening"]);
    // The echo gate is told when our own speech plays.
    expect(t.mic.playing()).toBe(false);
    t.speaker.busy = true;
    expect(t.mic.playing()).toBe(true);
  });

  it("sends audio chunks as input_audio_chunk only while unmuted, and a mute commits what was said", async () => {
    const t = setup();
    const p = t.voice.start();
    await tick();
    t.mic.onChunk("EARLY"); // before session_started: not sent
    t.socket.server({ message_type: "session_started" });
    await p;
    t.mic.onChunk("AAAA");
    expect(t.socket.sent).toEqual([{ message_type: "input_audio_chunk", audio_base_64: "AAAA", commit: false, sample_rate: 16000 }]);

    t.voice.setMuted(true);
    expect(t.mic.muted.at(-1)).toBe(true);
    expect(t.socket.sent.at(-1)).toEqual({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 });
    t.mic.onChunk("BBBB"); // already on its way when muted
    t.voice.setMuted(true); // nothing new: no second commit
    expect(t.socket.audio()).toHaveLength(1);
    expect(t.socket.commits()).toHaveLength(1);

    t.voice.setMuted(false);
    t.mic.onChunk("CCCC");
    expect(t.socket.audio().map((m) => m.audio_base_64)).toEqual(["AAAA", "CCCC"]);
    expect(t.statuses.map((s) => s[0])).toEqual(["connecting", "listening", "muted", "muted", "listening"]);
  });

  it("push to talk: the echo gate is passed while held, and commit() waits for that commit's transcript", async () => {
    const t = setup();
    t.voice.passThrough(true);
    await t.started();
    expect(t.mic.through).toEqual([true]);
    // Nothing sent since the last commit: nothing to wait for.
    await t.voice.commit();
    expect(t.socket.sent).toEqual([]);
    t.mic.onChunk("AAAA");
    let done = false;
    const c = t.voice.commit().then(() => (done = true));
    expect(t.socket.sent.at(-1)).toEqual({ message_type: "input_audio_chunk", audio_base_64: "", commit: true, sample_rate: 16000 });
    await tick();
    expect(done).toBe(false);
    t.socket.server({ message_type: "committed_transcript", text: "ten millimetres deep" });
    await c;
    expect(t.transcripts).toEqual(["ten millimetres deep"]);
    // Rapid second commit within 350 ms is rate-guarded to avoid ElevenLabs commit_throttled.
    t.mic.onChunk("FAST");
    await t.voice.commit();
    expect(t.socket.commits()).toHaveLength(1);
    // After the throttle gap, a commit with nothing said is answered by a per-commit error: that ends the wait too.
    await tick(360);
    t.mic.onChunk("BBBB");
    const quiet = t.voice.commit();
    expect(t.socket.commits()).toHaveLength(2);
    t.socket.server({ message_type: "insufficient_audio_activity" });
    await quiet;
    t.voice.passThrough(false);
    expect(t.mic.through).toEqual([true, false]);
  });

  it("starts muted when asked: defers opening the microphone until unmuted and sends nothing", async () => {
    const t = setup();
    await t.started({ muted: true });
    expect(t.statuses.at(-1)?.[0]).toBe("muted");
    expect(t.mic.opened).toBe(false);
    t.voice.setMuted(true);
    expect(t.socket.commits()).toHaveLength(0);
    // Unmuting opens the microphone on demand and starts listening.
    t.voice.setMuted(false);
    await tick();
    expect(t.mic.opened).toBe(true);
    expect(t.statuses.at(-1)?.[0]).toBe("listening");
    t.mic.onChunk("AAAA");
    expect(t.socket.audio()).toHaveLength(1);
  });

  it("maps partial and committed transcripts, and ignores empty commits and the timestamped repeat", async () => {
    const t = setup();
    await t.started();
    t.socket.server({ message_type: "partial_transcript", text: "make the" });
    t.socket.server({ message_type: "partial_transcript", text: "make the hole bigger" });
    t.socket.server({ message_type: "committed_transcript", text: "  Make the hole bigger. " });
    t.socket.server({ message_type: "committed_transcript_with_timestamps", text: "Make the hole bigger.", words: [] });
    t.socket.server({ message_type: "committed_transcript", text: "   " });
    t.socket.server({ message_type: "committed_transcript", text: "" });
    t.socket.server({ message_type: "final_transcript", text: "ignored" });
    t.socket.server({ message_type: "something_new", text: "ignored" });
    expect(t.partials).toEqual(["make the", "make the hole bigger"]);
    expect(t.transcripts).toEqual(["Make the hole bigger."]);
    expect(t.statuses.at(-1)?.[0]).toBe("listening");
  });

  it("turns documented error events into an error status and ends the session", async () => {
    const t = setup();
    await t.started();
    t.socket.server({ message_type: "error", error: "auth_error" });
    await tick();
    expect(t.statuses.at(-1)).toEqual(["error", "ElevenLabs refused the voice token. Start voice again."]);
    expect(t.socket.closes).toBe(1);
    expect(t.mic.closes).toBe(1);
    expect(t.speaker.closes).toBe(1);
    // Later frames and audio go nowhere.
    t.mic.onChunk("AAAA");
    t.socket.server({ message_type: "committed_transcript", text: "late" });
    expect(t.socket.audio()).toHaveLength(0);
    expect(t.transcripts).toEqual([]);
  });

  it("reads an error code sent as its own message_type, and keeps going on per-commit errors", async () => {
    expect(parseSttMessage(JSON.stringify({ message_type: "quota_exceeded", error: "Usage limit reached" }))).toMatchObject({ type: "error", code: "quota_exceeded", soft: false });
    expect(parseSttMessage(JSON.stringify({ message_type: "scribe_auth_error", error: "bad token" }))).toMatchObject({ type: "error", code: "auth_error" });
    expect(parseSttMessage(JSON.stringify({ message_type: "error", error: "something broke" }))).toMatchObject({ type: "error", code: "error", detail: "something broke" });
    expect(parseSttMessage("not json")).toEqual({ type: "other" });

    const t = setup();
    await t.started();
    t.socket.server({ message_type: "commit_throttled", error: "Commits sent too frequently" });
    t.socket.server({ message_type: "error", error: "insufficient_audio_activity" });
    await tick();
    expect(t.statuses.at(-1)?.[0]).toBe("listening");
    t.socket.server({ message_type: "invalid_request", error: "model_id is not valid" });
    await tick();
    expect(t.statuses.at(-1)).toEqual(["error", "Speech recognition stopped (invalid_request: model_id is not valid)."]);
  });

  it("reports the socket dropping as an error, a stop as closed, and stop is idempotent", async () => {
    const a = setup();
    await a.started();
    a.socket.onclose?.({ code: 1006, reason: "" });
    await tick();
    expect(a.statuses.at(-1)).toEqual(["error", "The connection to ElevenLabs was lost. Check the network and try again."]);

    const b = setup();
    await b.started();
    await b.voice.stop();
    await b.voice.stop();
    expect(b.statuses.filter((s) => s[0] === "closed")).toHaveLength(1);
    expect(b.statuses.some((s) => s[0] === "error")).toBe(false);
    expect([b.socket.closes, b.mic.closes, b.speaker.closes]).toEqual([1, 1, 1]);
    // The service closing after our close is not reported: the handlers are gone.
    expect(b.socket.onclose).toBeNull();
  });

  it("rejects start with our server's message when the token endpoint refuses", async () => {
    for (const [status, message] of [
      [404, "ElevenLabs voice is not set up on this server."],
      [401, "Sign in to use voice."],
    ] as const) {
      const t = setup({ token: () => json(status, { error: { code: "x", message } }) });
      await expect(t.voice.start()).rejects.toThrow(message);
      expect(t.statuses.at(-1)).toEqual(["error", message]);
      expect(t.sockets()).toBe(0);
    }
    const plain = setup({ token: () => new Response("busy", { status: 429 }) });
    await expect(plain.voice.start()).rejects.toThrow("The server could not start voice (429).");
  });

  it("rejects start when the microphone is refused, and closes the socket", async () => {
    const t = setup({ micFails: new DOMException("Permission denied", "NotAllowedError") });
    await expect(t.voice.start()).rejects.toThrow(/Microphone access was blocked/);
    expect(t.socket.closes).toBe(1);
    expect(t.statuses.at(-1)?.[0]).toBe("error");
  });

  it("rejects start when the socket closes before the session starts", async () => {
    const t = setup();
    const p = t.voice.start();
    await tick();
    t.socket.onclose?.({ code: 1008, reason: "Invalid token" });
    await expect(p).rejects.toThrow("Speech recognition stopped: Invalid token");
  });

  it("stop during start ends quietly", async () => {
    const t = setup();
    const p = t.voice.start();
    await tick();
    await t.voice.stop();
    await expect(p).resolves.toBeUndefined();
    expect(t.statuses.at(-1)?.[0]).toBe("closed");
  });
});

describe("ElevenLabs voice: speaking", () => {
  it("splits long text into ordered sentence-sized requests", async () => {
    const t = setup();
    await t.started();
    const sentence = (n: number) => `Sentence number ${n} says the bracket is 3.5 mm thick and the fillet radius is two millimetres.`;
    const text = Array.from({ length: 12 }, (_, i) => sentence(i + 1)).join(" ");
    const p = t.voice.speak(text, { voiceId: "v1" });
    await tick(5);
    t.speaker.busy = false;
    await p;
    const sent = t.ttsBodies.map((b) => b.text);
    expect(sent.length).toBeGreaterThan(2);
    expect(sent.join(" ")).toBe(text);
    expect(sent[0]).toBe(sentence(1)); // the first sentence alone, to start sooner
    for (const s of sent) expect(s.length).toBeLessThanOrEqual(300);
    expect(t.ttsBodies.every((b) => b.voice_id === "v1")).toBe(true);
    const init = t.requests.find((r) => r.url === "/api/voice/eleven/tts")?.init;
    expect(init?.method).toBe("POST");
  });

  it("joins samples split across stream chunks: every byte in comes out once, in order", async () => {
    // Odd sizes either side of the 100 ms piece size, so pieces end mid-sample and carry a byte.
    const sizes = [3, 5, 1, 4801, 4801, 3, 4799, 7, 2];
    let k = 0;
    const chunks = sizes.map((n) => Uint8Array.from({ length: n }, () => k++ & 0xff));
    const all = chunks.flatMap((c) => Array.from(c));
    const t = setup({ tts: (_b, signal) => pcmBody(chunks, signal) });
    await t.started();
    const p = t.voice.speak("Hello there.");
    await tick(5);
    t.speaker.busy = false;
    await p;
    const out = t.speaker.played.flatMap(bytesOf);
    expect(all.length % 2).toBe(0);
    expect(out).toEqual(all);
    expect(t.speaker.played.length).toBeGreaterThan(2);
    expect(t.speaker.played.every((b) => bytesOf(b).length % 2 === 0)).toBe(true);
  });

  it("drops a lone trailing byte (half a sample)", async () => {
    const t = setup({ tts: (_b, signal) => pcmBody([new Uint8Array([1, 2, 3])], signal) });
    await t.started();
    const p = t.voice.speak("Hi.");
    await tick(5);
    t.speaker.busy = false;
    await p;
    expect(t.speaker.played.flatMap(bytesOf)).toEqual([1, 2]);
  });

  it("resolves only after playback has finished, with speaking status meanwhile", async () => {
    const t = setup();
    await t.started();
    let done = false;
    const p = t.voice.speak("All done.").then(() => (done = true));
    await tick(120);
    expect(done).toBe(false);
    expect(t.voice.speaking()).toBe(true);
    expect(t.statuses.at(-1)?.[0]).toBe("speaking");
    t.speaker.busy = false;
    await p;
    expect(t.voice.speaking()).toBe(false);
    expect(t.statuses.slice(-2).map((s) => s[0])).toEqual(["speaking", "listening"]);
  });

  it("goes back to muted, not listening, after speaking while muted", async () => {
    const t = setup();
    await t.started();
    const p = t.voice.speak("One.");
    await tick(5);
    t.voice.setMuted(true);
    expect(t.statuses.at(-1)?.[0]).toBe("speaking");
    t.speaker.busy = false;
    await p;
    expect(t.statuses.at(-1)?.[0]).toBe("muted");
  });

  it("interrupt aborts the request in flight and the queued ones, and flushes the speaker", async () => {
    const t = setup({ tts: (_b, signal) => pcmBody([new Uint8Array(4800)], signal, true) });
    await t.started();
    const first = t.voice.speak("First sentence. Second sentence that is queued behind it.");
    const second = t.voice.speak("Another reply.");
    await tick(5);
    expect(t.speaker.played).toHaveLength(1);
    t.voice.interrupt();
    await Promise.all([first, second]);
    expect(t.ttsSignals[0].aborted).toBe(true);
    expect(t.ttsBodies).toHaveLength(1); // nothing after the interrupt was requested
    expect(t.speaker.flushes).toBe(1);
    expect(t.voice.speaking()).toBe(false);
    expect(t.statuses.at(-1)?.[0]).toBe("listening");
  });

  it("echo suppression: replaces mic audio with silence while speaking and across the acoustic tail, and never self-interrupts hands-free", async () => {
    const t = setup({ tts: (_b, signal) => pcmBody([new Uint8Array(4800)], signal, true), echoTailMs: 80 });
    await t.started();
    const p = t.voice.speak("I created a 50 mm cube on the top plane.");
    await tick(5);
    // Microphone playing() flag stays true during playback and audio sent to Scribe is digital silence, never speaker echo.
    expect(t.mic.playing()).toBe(true);
    t.mic.onChunk("SPEAKER_ECHO_1");
    expect(t.socket.audio().map((m) => m.audio_base_64)).toEqual([SILENCE_CHUNK]);
    // Any partial or committed transcript arriving hands-free during playback is ignored (never self-interrupts or loops back).
    t.socket.server({ message_type: "partial_transcript", text: "I created a 50 mm" });
    t.socket.server({ message_type: "committed_transcript", text: "I created a 50 mm cube" });
    expect(t.speaker.flushes).toBe(0);
    expect(t.ttsSignals[0].aborted).toBe(false);
    expect(t.partials).toEqual([]);
    expect(t.transcripts).toEqual([]);

    // Finish playback -> still suppressed during the post-playback acoustic tail.
    t.voice.interrupt();
    await p;
    expect(t.mic.playing()).toBe(true);
    t.mic.onChunk("SPEAKER_ECHO_TAIL");
    expect(t.socket.audio().at(-1)?.audio_base_64).toBe(SILENCE_CHUNK);
    t.socket.server({ message_type: "committed_transcript", text: "on the top plane" });
    expect(t.transcripts).toEqual([]);
    // Silence frames never mark audio as uncommitted, so muting right after speech sends no bogus commit.
    t.voice.setMuted(true);
    expect(t.socket.commits()).toHaveLength(0);
    t.voice.setMuted(false);

    // After the acoustic tail expires, real mic audio flows normally again; late echo text is still filtered, while real user commands go through.
    await tick(100);
    expect(t.mic.playing()).toBe(false);
    t.mic.onChunk("REAL_USER_PCM");
    expect(t.socket.audio().at(-1)?.audio_base_64).toBe("REAL_USER_PCM");
    t.socket.server({ message_type: "committed_transcript", text: "created a 50 mm cube on the top plane" });
    expect(t.transcripts).toEqual([]);
    t.socket.server({ message_type: "committed_transcript", text: "now add a 10 mm hole" });
    expect(t.transcripts).toEqual(["now add a 10 mm hole"]);
  });

  it("echo suppression stays active across inter-chunk TTS fetches between sentences", async () => {
    let releaseSecond!: (r: Response) => void;
    let call = 0;
    const t = setup({
      echoTailMs: 50,
      tts: (_b, signal) => {
        call++;
        if (call === 1) return pcmBody([new Uint8Array(4800)], signal);
        return new Promise<Response>((r) => {
          releaseSecond = r;
        }) as unknown as Response;
      },
    });
    await t.started();
    const p = t.voice.speak("First sentence. Second sentence.");
    await tick(10);
    // Simulate first chunk finishing playback before second TTS HTTP response arrives.
    t.speaker.busy = false;
    await tick(10);
    expect(t.mic.playing()).toBe(true);
    t.mic.onChunk("GAP_ECHO");
    expect(t.socket.audio().map((m) => m.audio_base_64)).toEqual([SILENCE_CHUNK]);
    releaseSecond(pcmBody([new Uint8Array(4800)], undefined));
    await tick(10);
    t.speaker.busy = false;
    await p;
  });

  it("push-to-talk barge-in: with passThrough(true), words in a partial transcript interrupt and real mic audio goes through", async () => {
    const t = setup({ tts: (_b, signal) => pcmBody([new Uint8Array(4800)], signal, true), echoTailMs: 80 });
    await t.started();
    const p = t.voice.speak("A long answer.");
    await tick(5);
    t.voice.passThrough(true);
    t.mic.onChunk("PTT_USER_AUDIO");
    expect(t.socket.audio().at(-1)?.audio_base_64).toBe("PTT_USER_AUDIO");
    t.socket.server({ message_type: "partial_transcript", text: " " });
    t.socket.server({ message_type: "partial_transcript", text: "..." });
    expect(t.speaker.flushes).toBe(0);
    t.socket.server({ message_type: "partial_transcript", text: "wait" });
    await p;
    expect(t.speaker.flushes).toBe(1);
    expect(t.ttsSignals[0].aborted).toBe(true);
    expect(t.partials.at(-1)).toBe("wait");
    // Explicit push-to-talk commit is never dropped by echo filtering even right after playback.
    t.voice.passThrough(false);
    const committed = t.voice.commit();
    t.socket.server({ message_type: "committed_transcript", text: "a long answer" });
    await committed;
    expect(t.transcripts).toEqual(["a long answer"]);
  });

  it("an abort signal from the caller stops that speech and flushes queued speaker audio", async () => {
    const t = setup({ tts: (_b, signal) => pcmBody([new Uint8Array(4800)], signal, true) });
    await t.started();
    const ctl = new AbortController();
    const p = t.voice.speak("Stop me.", { signal: ctl.signal });
    await tick(5);
    expect(t.speaker.played).toHaveLength(1);
    ctl.abort();
    await p;
    expect(t.ttsSignals[0].aborted).toBe(true);
    expect(t.speaker.flushes).toBe(1);
    expect(t.voice.speaking()).toBe(false);
  });

  it("forwards playback rate to the speaker and plays even when speak() starts before start() finishes", async () => {
    let releaseToken!: (r: Response) => void;
    const tokenPromise = new Promise<Response>((r) => {
      releaseToken = r;
    });
    const t = setup({ token: () => tokenPromise as unknown as Response });
    const startP = t.voice.start({ muted: true });
    const speakP = t.voice.speak("Faster step.", { rate: 1.5 });
    await tick(5);
    expect(t.speaker.played.length).toBeGreaterThan(0);
    expect(t.speaker.rates.every((r) => r === 1.5)).toBe(true);
    t.speaker.busy = false;
    await speakP;
    releaseToken(json(200, { token: "tok-late" }));
    await tick();
    t.socket.server({ message_type: "session_started" });
    await startP;
  });

  it("rejects with our server's message when TTS is refused", async () => {
    const t = setup({ tts: () => json(429, { error: { code: "rate_limited", message: "Too many voice requests. Wait a moment." } }) });
    await t.started();
    await expect(t.voice.speak("Hello.")).rejects.toThrow("Too many voice requests. Wait a moment.");
    expect(t.voice.speaking()).toBe(false);
  });
});

describe("isLikelyEcho", () => {
  const spoken = "I've created a 50 mm cube on the top plane. Would you like to add fillets or holes?";

  it("detects exact, trailing, and slightly misheard speaker echoes", () => {
    expect(isLikelyEcho("I've created a 50 mm cube on the top plane.", spoken)).toBe(true);
    expect(isLikelyEcho("created a fifty millimeter cube on top plane", spoken)).toBe(true);
    expect(isLikelyEcho("fillets or holes", spoken)).toBe(true);
    expect(isLikelyEcho("would you like to add fillets", spoken)).toBe(true);
  });

  it("does not drop short user replies or distinct follow-up requests", () => {
    expect(isLikelyEcho("yes", "Yes, I have added the cube.")).toBe(false);
    expect(isLikelyEcho("add fillets", spoken)).toBe(false);
    expect(isLikelyEcho("make it 80 mm taller", spoken)).toBe(false);
    expect(isLikelyEcho("add 2 mm fillets to the top", spoken)).toBe(false);
  });
});

describe("splitSpeech", () => {
  it("never cuts inside a word and keeps each request short", () => {
    const long = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");
    const parts = splitSpeech(long, 100);
    expect(parts.join(" ")).toBe(long);
    for (const p of parts) {
      expect(p.length).toBeLessThanOrEqual(100);
      expect(p).toMatch(/^word\d+( word\d+)*$/);
    }
  });

  it("keeps decimals whole, sends the first sentence alone and packs the rest", () => {
    expect(splitSpeech("The wall is 2.5 mm. Then a fillet. And a chamfer.", 300)).toEqual(["The wall is 2.5 mm.", "Then a fillet. And a chamfer."]);
    expect(splitSpeech("  \n ")).toEqual([]);
    expect(splitSpeech("Short.")).toEqual(["Short."]);
  });
});
