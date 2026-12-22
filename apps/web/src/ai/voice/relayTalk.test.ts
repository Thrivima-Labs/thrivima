import { describe, expect, it, vi } from "vitest";
import { RelayTalk, type HearAndSpeak, type HearAndSpeakEvents } from "./relayTalk";
import type { VoiceStatus, VoiceTurn } from "./voiceSession";

function fakeVoice() {
  const spoken: string[] = [];
  const calls: string[] = [];
  let ev: HearAndSpeakEvents | null = null;
  /** What the service transcribes for a push-to-talk commit; null: nothing was pending. */
  let lastWords: string | null = null;
  const voice: HearAndSpeak = {
    start: async (o) => void calls.push(`start muted=${!!o?.muted}`),
    setMuted: (m) => void calls.push(`muted=${m}`),
    speak: async (t) => void spoken.push(t),
    interrupt: () => void calls.push("interrupt"),
    passThrough: (on) => void calls.push(`through=${on}`),
    commit: async () => {
      calls.push("commit");
      await Promise.resolve();
      if (lastWords !== null) ev!.onTranscript(lastWords);
    },
    speaking: () => false,
    level: () => 0.3,
    stop: async () => void calls.push("stop"),
  };
  return { voice, spoken, calls, open: (e: HearAndSpeakEvents) => ((ev = e), voice), events: () => ev!, sayOnCommit: (w: string | null) => void (lastWords = w) };
}

describe("RelayTalk", () => {
  it("each finished utterance goes to the Assistant and its reply is spoken", async () => {
    const f = fakeVoice();
    const statuses: VoiceStatus[] = [];
    const turns: VoiceTurn[] = [];
    const asked: string[] = [];
    const t = new RelayTalk(f.open, async (r) => (asked.push(r), { ok: true, reply: `Done: ${r}.` }), { onStatus: (s) => void statuses.push(s), onTurn: (x) => void turns.push(x) });
    await t.start();
    expect(t.current).toBe("listening");
    f.events().onPartial("make a");
    f.events().onTranscript("make a 50 mm cube");
    f.events().onTranscript("  ");
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(asked).toEqual(["make a 50 mm cube"]);
    expect(f.spoken).toEqual(["Done: make a 50 mm cube."]);
    expect(statuses).toEqual(expect.arrayContaining(["connecting", "listening", "working", "speaking"]));
    expect(turns[0].steps.map((s) => [s.tool, s.status])).toEqual([["ask_assistant", "ok"]]);
    expect(t.current).toBe("listening");
  });

  it("says why when the Assistant could not do it, and keeps going", async () => {
    const f = fakeVoice();
    const t = new RelayTalk(f.open, async () => ({ ok: false, reply: "", error: "No typing model is set up." }));
    await t.start();
    t.sendText("fillet it");
    await vi.waitFor(() => expect(f.spoken).toHaveLength(1));
    expect(f.spoken[0]).toMatch(/No typing model is set up/);
  });

  it("mute and push to talk reach the voice; a voice that fails ends the session with its reason", async () => {
    const f = fakeVoice();
    const statuses: [VoiceStatus, string | undefined][] = [];
    const t = new RelayTalk(f.open, async () => ({ ok: true, reply: "" }), { onStatus: (s, d) => void statuses.push([s, d]) });
    await t.start({ microphone: false });
    expect(f.calls[0]).toBe("start muted=true");
    expect(t.current).toBe("muted");
    t.setMuted(false);
    expect(t.microphoneMuted).toBe(false);
    expect(t.current).toBe("listening");
    expect(t.level()).toBe(0.3);
    f.events().onStatus("error", "ElevenLabs refused the token");
    await vi.waitFor(() => expect(t.current).toBe("error"));
    expect(statuses.at(-1)).toEqual(["error", "ElevenLabs refused the token"]);
    expect(f.calls).toContain("stop");
    await t.stop();
    expect(f.calls.filter((c) => c === "stop")).toHaveLength(1);
  });

  it("push to talk in a hands-free session: barges in, one request for the whole hold, and keeps listening after", async () => {
    const f = fakeVoice();
    const asked: string[] = [];
    const t = new RelayTalk(f.open, async (r) => (asked.push(r), { ok: true, reply: "Done." }));
    await t.start();
    f.calls.length = 0;
    t.hold(true);
    expect(f.calls).toEqual(["through=true", "interrupt", "muted=false"]);
    // The service commits at each pause; while the key is down those pieces wait.
    f.events().onTranscript("make a hole");
    f.events().onTranscript("ten millimetres");
    f.events().onPartial("deep");
    await Promise.resolve();
    expect(asked).toEqual([]);
    f.sayOnCommit("deep");
    t.hold(false);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked).toEqual(["make a hole ten millimetres deep"]);
    expect(f.calls.slice(0, 6)).toEqual(["through=true", "interrupt", "muted=false", "through=false", "commit", "muted=false"]);
    expect(t.microphoneMuted).toBe(false);
    // After the key, hands-free again: the next utterance is its own request.
    f.events().onTranscript("thanks");
    await vi.waitFor(() => expect(asked).toEqual(["make a hole ten millimetres deep", "thanks"]));
  });

  it("push to talk while muted, or starting the session: muted again after the key, nothing pending sends one request", async () => {
    const f = fakeVoice();
    const asked: string[] = [];
    const t = new RelayTalk(f.open, async (r) => (asked.push(r), { ok: true, reply: "" }));
    // Started by the key (VoiceBar holds before it starts).
    t.hold(true);
    await t.start({ microphone: true });
    expect(f.calls.slice(0, 2)).toEqual(["through=true", "start muted=false"]);
    f.events().onTranscript("a 40 mm cube");
    f.sayOnCommit(null);
    t.hold(false);
    await vi.waitFor(() => expect(asked).toEqual(["a 40 mm cube"]));
    expect(t.microphoneMuted).toBe(true);
    expect(t.current).toBe("muted");
    // A tap with nothing said asks nothing.
    t.hold(true);
    t.hold(false);
    await new Promise((r) => setTimeout(r, 0));
    expect(asked).toEqual(["a 40 mm cube"]);
    expect(t.microphoneMuted).toBe(true);
  });

  it("a key let go before the start keeps the session muted", async () => {
    const f = fakeVoice();
    const t = new RelayTalk(f.open, async () => ({ ok: true, reply: "" }));
    t.hold(true);
    t.hold(false);
    await t.start({ microphone: true });
    expect(f.calls).toContain("start muted=true");
    expect(t.current).toBe("muted");
  });

  it("recovers from transient speak() errors: clears live, reports detail, and keeps handling later turns", async () => {
    const f = fakeVoice();
    let failNext = true;
    f.voice.speak = async (text) => {
      if (failNext) {
        failNext = false;
        throw new Error("The server could not speak (502).");
      }
      f.spoken.push(text);
    };
    const statuses: [VoiceStatus, string | undefined][] = [];
    const lives: { user: string; reply: string }[] = [];
    const turns: VoiceTurn[] = [];
    const asked: string[] = [];
    const t = new RelayTalk(
      f.open,
      async (r) => (asked.push(r), { ok: true, reply: `Reply: ${r}` }),
      {
        onStatus: (s, d) => void statuses.push([s, d]),
        onLive: (l) => void lives.push({ user: l.user, reply: l.reply }),
        onTurn: (x) => void turns.push(x),
      },
    );
    await t.start();

    // First turn fails TTS transiently -> must not deadlock queue or leave live captions stuck.
    t.sendText("first request");
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(lives.at(-1)).toEqual({ user: "", reply: "" });
    expect(t.current).toBe("listening");
    expect(statuses.at(-1)).toEqual(["listening", "The server could not speak (502)."]);

    // Second turn still runs and clears the previous transient error detail.
    t.sendText("second request");
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(asked).toEqual(["first request", "second request"]);
    expect(f.spoken).toEqual(["Reply: second request"]);
    expect(t.current).toBe("listening");
    expect(statuses.at(-1)).toEqual(["listening", ""]);
  });

  it("ends the session cleanly with status 'error' on 402/fatal speak() errors", async () => {
    const f = fakeVoice();
    f.voice.speak = async () => {
      throw new Error("Today's ElevenLabs voice minutes are used up; they come back at midnight (India time).");
    };
    const statuses: [VoiceStatus, string | undefined][] = [];
    const lives: { user: string; reply: string }[] = [];
    const turns: VoiceTurn[] = [];
    const t = new RelayTalk(
      f.open,
      async () => ({ ok: true, reply: "Done." }),
      {
        onStatus: (s, d) => void statuses.push([s, d]),
        onLive: (l) => void lives.push({ user: l.user, reply: l.reply }),
        onTurn: (x) => void turns.push(x),
      },
    );
    await t.start();

    t.sendText("extrude 10 mm");
    await vi.waitFor(() => expect(t.current).toBe("error"));
    expect(turns).toHaveLength(1);
    expect(lives.at(-1)).toEqual({ user: "", reply: "" });
    expect(f.calls).toContain("stop");
    expect(statuses.at(-1)?.[0]).toBe("error");
    expect(statuses.at(-1)?.[1]).toMatch(/minutes are used up/i);
  });

  it("interrupt() stops speaking cleanly and stray partials during working do not wipe live steps", async () => {
    const f = fakeVoice();
    let releaseRelay!: (a: { ok: boolean; reply: string }) => void;
    const lives: { user: string; reply: string; steps: number }[] = [];
    const t = new RelayTalk(
      f.open,
      () =>
        new Promise((r) => {
          releaseRelay = r;
        }),
      {
        onLive: (l) => void lives.push({ user: l.user, reply: l.reply, steps: l.steps.length }),
      },
    );
    await t.start();
    f.events().onTranscript("make a bracket");
    await vi.waitFor(() => expect(t.current).toBe("working"));
    const before = lives.at(-1);
    expect(before).toEqual({ user: "make a bracket", reply: "", steps: 1 });
    // A background partial while the Assistant is working must not overwrite the running step display.
    f.events().onPartial("ambient noise");
    expect(lives.at(-1)).toEqual(before);

    releaseRelay({ ok: true, reply: "Bracket ready." });
    await vi.waitFor(() => expect(f.spoken).toEqual(["Bracket ready."]));
    f.calls.length = 0;
    t.interrupt();
    expect(f.calls).toEqual(["interrupt"]);
  });
});
