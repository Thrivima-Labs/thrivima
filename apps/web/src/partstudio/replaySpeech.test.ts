import { describe, expect, it, vi } from "vitest";
import { DEFAULT_VOICE, type VoiceSettings } from "../ai/voice/voiceSettings";
import type { RelayVoice } from "../ai/voice/elevenVoice";
import {
  createReplaySpeaker,
  GEMINI_TTS_API,
  GEMINI_TTS_PATH,
  parsePcmRate,
  pcm16ToWav,
  type ReplaySpeakerDeps,
  type SpeechStatus,
  type SynthesizedAudio,
} from "./replaySpeech";

function fakeEleven(opts: { failSpeak?: Error } = {}): { voice: RelayVoice; spoken: { text: string; voiceId?: string }[]; interrupted: number; stopped: number } {
  const rec = { spoken: [] as { text: string; voiceId?: string }[], interrupted: 0, stopped: 0 };
  const voice: RelayVoice = {
    async start() {},
    setMuted() {},
    async speak(text, o) {
      rec.spoken.push({ text, voiceId: o?.voiceId });
      if (opts.failSpeak) throw opts.failSpeak;
    },
    interrupt() {
      rec.interrupted++;
    },
    passThrough() {},
    async commit() {},
    speaking: () => false,
    level: () => 0,
    async stop() {
      rec.stopped++;
    },
  };
  return { voice, ...rec };
}

function makeDeps(overrides: {
  voice?: Partial<VoiceSettings>;
  browserKey?: string;
  hasEleven?: boolean;
  hasGemini?: boolean;
  fetch?: typeof fetch;
  eleven?: RelayVoice;
} = {}) {
  let voiceSettings: VoiceSettings = { ...DEFAULT_VOICE, ...overrides.voice };
  let browserKey = overrides.browserKey ?? "";
  const played: { audio: SynthesizedAudio; rate: number }[] = [];
  const browserSpoken: string[] = [];
  const elevenMock = overrides.eleven ? { voice: overrides.eleven } : fakeEleven();
  const deps: Partial<ReplaySpeakerDeps> = {
    fetch: overrides.fetch ?? (vi.fn() as unknown as typeof fetch),
    loadVoiceSettings: () => voiceSettings,
    browserGeminiKey: () => browserKey,
    probeServer: async () => {},
    hasServerEleven: () => overrides.hasEleven ?? true,
    hasServerGemini: () => overrides.hasGemini ?? true,
    elevenUsageSource: () => "platform",
    openEleven: () => elevenMock.voice,
    refreshElevenUsage: async () => null,
    playAudio: async (audio, rate) => {
      played.push({ audio, rate });
    },
    speakBrowser: async (text) => {
      browserSpoken.push(text);
      return "browser";
    },
    stopBrowser: () => {},
  };
  return {
    deps,
    played,
    browserSpoken,
    setVoice: (next: Partial<VoiceSettings>) => {
      voiceSettings = { ...voiceSettings, ...next };
    },
    setBrowserKey: (k: string) => {
      browserKey = k;
    },
  };
}

describe("replaySpeech", () => {
  it("builds a valid 44-byte RIFF/WAVE header around 16-bit mono PCM", () => {
    const pcm = new Uint8Array([1, 2, 3, 4, 5]); // odd byte trimmed to 4
    const wav = pcm16ToWav(pcm, 24000);
    expect(wav.byteLength).toBe(48);
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.subarray(8, 12))).toBe("WAVE");
    expect(new TextDecoder().decode(wav.subarray(12, 16))).toBe("fmt ");
    expect(new TextDecoder().decode(wav.subarray(36, 40))).toBe("data");
    const view = new DataView(wav.buffer);
    expect(view.getUint32(4, true)).toBe(40);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint32(28, true)).toBe(48000);
    expect(view.getUint32(40, true)).toBe(4);
    expect(Array.from(wav.subarray(44))).toEqual([1, 2, 3, 4]);
    expect(parsePcmRate("audio/L16;codec=pcm;rate=24000")).toBe(24000);
    expect(parsePcmRate("audio/pcm; rate=16000")).toBe(16000);
    expect(parsePcmRate("audio/wav")).toBe(24000);
  });

  it("defaults to Gemini TTS when Assistant engine is live (the default) and respects voice + caches repeats", async () => {
    const calls: { url: string; body: string }[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: String(init?.body ?? "") });
      return new Response(new Uint8Array([10, 20, 30, 40]), {
        status: 200,
        headers: { "content-type": "audio/pcm", "x-audio-sample-rate": "24000" },
      });
    }) as unknown as typeof fetch;

    const env = makeDeps({ voice: { engine: "live", voice: "Puck" }, fetch: fetchMock });
    const speaker = createReplaySpeaker(env.deps);
    const statuses: SpeechStatus[] = [];

    const eng1 = await speaker.speak("Step 1 adds the base plate.", {
      rate: 1.5,
      signal: new AbortController().signal,
      onEngine: (s) => statuses.push(s),
    });
    expect(eng1).toBe("gemini");
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(GEMINI_TTS_PATH);
    expect(JSON.parse(calls[0].body)).toEqual({ text: "Step 1 adds the base plate.", voice: "Puck" });
    expect(statuses[0]).toEqual({ engine: "gemini", label: "Gemini · Puck" });
    expect(env.played).toHaveLength(1);
    expect(env.played[0].rate).toBe(1.5);

    // Repeating the same step hits the in-memory cache (no second network request).
    const eng2 = await speaker.speak("Step 1 adds the base plate.", {
      rate: 1,
      signal: new AbortController().signal,
    });
    expect(eng2).toBe("gemini");
    expect(calls).toHaveLength(1);
    expect(env.played).toHaveLength(2);
    expect(env.browserSpoken).toHaveLength(0);
  });

  it("calls Google Gemini TTS directly when the user configured a browser Gemini API key", async () => {
    const urls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      urls.push(url);
      expect((init?.headers as Record<string, string>)["x-goog-api-key"]).toBe("AIzaTestKey");
      // First model returns 404 → cascades cleanly to next TTS model.
      if (urls.length === 1) {
        return new Response(JSON.stringify({ error: { message: "Model not found" } }), { status: 404 });
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: "AQIDBA==" } }],
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;

    const env = makeDeps({ voice: { engine: "relay", voice: "Aoede" }, browserKey: "AIzaTestKey", fetch: fetchMock });
    const speaker = createReplaySpeaker(env.deps);
    const eng = await speaker.speak("Creates a fillet.", { signal: new AbortController().signal });
    expect(eng).toBe("gemini");
    expect(urls[0]).toContain(`${GEMINI_TTS_API}/gemini-3.8-flash-lite-tts:generateContent`);
    expect(urls[1]).toContain(`${GEMINI_TTS_API}/gemini-3.8-flash-tts:generateContent`);
    expect(Array.from(env.played[0].audio.bytes)).toEqual([1, 2, 3, 4]);
  });

  it("defaults to ElevenLabs at all speeds when Assistant engine is eleven, with chosen voice", async () => {
    const el = fakeEleven();
    const env = makeDeps({ voice: { engine: "eleven", elevenVoice: "21m00Tcm4TlvDq8ikWAM" }, eleven: el.voice });
    const speaker = createReplaySpeaker(env.deps);
    const statuses: SpeechStatus[] = [];

    const eng = await speaker.speak("Cuts the mounting hole.", {
      rate: 1.5,
      signal: new AbortController().signal,
      onEngine: (s) => statuses.push(s),
    });
    expect(eng).toBe("eleven");
    expect(el.spoken).toEqual([{ text: "Cuts the mounting hole.", voiceId: "21m00Tcm4TlvDq8ikWAM" }]);
    expect(statuses[0]).toEqual({ engine: "eleven", label: "ElevenLabs · Rachel" });
  });

  it("falls across Gemini ↔ ElevenLabs before ever falling back to browser TTS", async () => {
    // 1. Assistant set to ElevenLabs, ElevenLabs quota exhausted → seamlessly falls over to Gemini.
    const failingEl = fakeEleven({ failSpeak: new Error("quota_exceeded") });
    const fetchOk = vi.fn(async () =>
      new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "content-type": "audio/pcm", "x-audio-sample-rate": "24000" },
      }),
    ) as unknown as typeof fetch;
    const env1 = makeDeps({ voice: { engine: "eleven" }, eleven: failingEl.voice, fetch: fetchOk });
    const sp1 = createReplaySpeaker(env1.deps);
    const eng1 = await sp1.speak("Extrudes upward.", { signal: new AbortController().signal });
    expect(eng1).toBe("gemini");
    expect(env1.browserSpoken).toHaveLength(0);

    // 2. Assistant set to Gemini, Gemini depleted → falls over to ElevenLabs before browser.
    const workingEl = fakeEleven();
    const fetchFail = vi.fn(async () => new Response(JSON.stringify({ error: { message: "credits depleted" } }), { status: 502 })) as unknown as typeof fetch;
    const env2 = makeDeps({ voice: { engine: "live" }, eleven: workingEl.voice, fetch: fetchFail });
    const sp2 = createReplaySpeaker(env2.deps);
    const eng2 = await sp2.speak("Extrudes upward.", { signal: new AbortController().signal });
    expect(eng2).toBe("eleven");
    expect(env2.browserSpoken).toHaveLength(0);

    // 3. Both Gemini and ElevenLabs fail → falls back to browser voice with clear diagnostic hint.
    const env3 = makeDeps({ voice: { engine: "live" }, eleven: failingEl.voice, fetch: fetchFail });
    const sp3 = createReplaySpeaker(env3.deps);
    const statuses: SpeechStatus[] = [];
    const eng3 = await sp3.speak("Extrudes upward.", {
      signal: new AbortController().signal,
      onEngine: (s) => statuses.push(s),
    });
    expect(eng3).toBe("browser");
    expect(env3.browserSpoken).toEqual(["Extrudes upward."]);
    expect(statuses.at(-1)?.engine).toBe("browser");
    expect(statuses.at(-1)?.fallbackReason).toContain("credits depleted");
    expect(statuses.at(-1)?.fallbackReason).toContain("quota_exceeded");

    // 4. Updating Assistant settings mid-session resets failure state and retries immediately.
    env3.setVoice({ engine: "live", voice: "Fenrir" });
    env3.setBrowserKey("AIzaFreshKey");
    (fetchFail as unknown as ReturnType<typeof vi.fn>).mockImplementationOnce(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=24000", data: "AQIDBA==" } }] } }],
        }),
        { status: 200 },
      ),
    );
    const eng4 = await sp3.speak("Now with a fresh key.", { signal: new AbortController().signal });
    expect(eng4).toBe("gemini");
  });
});
