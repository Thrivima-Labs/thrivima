import { describe, expect, it, vi } from "vitest";
import type { LiveSocket } from "../../ai/voice/voiceSession";
import { BudgetError, type Grant, TutorSession, type TutorHost } from "./tutorSession";
import { tutorDeclarations, tutorSystem, TUTOR_LANGUAGES } from "./tutorPrompt";
import type { Lesson } from "../lessons/types";

class FakeSocket implements LiveSocket {
  sent: Record<string, unknown>[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  constructor(public url: string) {}
  send(d: string) {
    this.sent.push(JSON.parse(d));
  }
  close() {
    this.closed = true;
  }
  serve(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  texts() {
    return this.sent.map((m) => (m.realtimeInput as { text?: string } | undefined)?.text).filter(Boolean) as string[];
  }
  responses() {
    return this.sent.flatMap((m) => ((m.toolResponse as { functionResponses?: { name: string; response: Record<string, unknown> }[] } | undefined)?.functionResponses ?? []));
  }
}

const flush = () => new Promise((r) => setTimeout(r, 0));

function harness(o: { grants?: (Grant | Error)[]; host?: Partial<TutorHost> } = {}) {
  const sockets: FakeSocket[] = [];
  const timers: (() => void)[] = [];
  const host: TutorHost = {
    state: () => ({ step: 1, title: "Draw a rectangle" }),
    check: () => ({ done: false, missing: "No rectangle yet." }),
    showControl: () => ({ shown: true }),
    hint: () => "Press R",
    next: () => ({ ok: false, reason: "Step 1 is not done yet." }),
    doItForMe: async () => ({ ok: true }),
    readTool: async (name) => ({ ok: true, tool: name }),
    snapshot: async () => null,
    ...o.host,
  };
  const spies = { doItForMe: vi.spyOn(host, "doItForMe"), showControl: vi.spyOn(host, "showControl"), check: vi.spyOn(host, "check") };
  const grants = [...(o.grants ?? [])];
  const status: string[] = [];
  const s = new TutorSession(
    {
      socket: (url) => {
        const ws = new FakeSocket(url);
        sockets.push(ws);
        queueMicrotask(() => ws.onopen?.({}));
        return ws;
      },
      microphone: async () => ({ setMuted: () => {}, level: () => 0, close: async () => {} }),
      speaker: () => ({ play: () => {}, flush: () => {}, speaking: () => false, close: async () => {} }),
      grant: o.grants
        ? async () => {
            const g = grants.shift();
            if (!g || g instanceof Error) throw g ?? new Error("no grant");
            return g;
          }
        : null,
      host,
      setTimeout: (f) => (timers.push(f), timers.length),
      clearTimeout: () => {},
    },
    { onStatus: (x) => status.push(x) },
  );
  return { s, sockets, timers, spies, status };
}

const LESSON: Lesson = {
  id: "t",
  title: "Your first part",
  summary: "Sketch and extrude.",
  minutes: 5,
  track: "start",
  level: 1,
  start: "blank",
  tab: "part_studio",
  tools: ["extrude"],
  steps: [{ title: "Draw a rectangle", hint: "Press R", body: "Rectangles are four lines.", done: () => false }],
};
const START = { model: "gemini-live", language: "hi-IN", system: "sys", functions: tutorDeclarations([]), opening: "The learner started." };

describe("the tutor session", () => {
  it("sets up in the learner's language, resumable, and opens with the lesson", async () => {
    const h = harness({ grants: [{ token: "t1", expiresInS: 600, remainingS: 900 }] });
    await h.s.start(START);
    await flush();
    const ws = h.sockets[0];
    expect(ws.url).toContain("access_token=t1");
    const setup = ws.sent[0].setup as Record<string, Record<string, unknown>>;
    expect((setup.generationConfig.speechConfig as { languageCode: string }).languageCode).toBe("hi-IN");
    expect(setup.sessionResumption).toEqual({});
    ws.serve({ setupComplete: {} });
    await flush();
    await flush();
    expect(ws.texts()).toEqual(["[lesson] The learner started."]);
  });

  it("answers its tools from the lesson, and never ticks a step itself", async () => {
    const h = harness({ grants: [{ token: "t1", expiresInS: 600 }] });
    await h.s.start(START);
    await flush();
    const ws = h.sockets[0];
    ws.serve({ setupComplete: {} });
    ws.serve({ toolCall: { functionCalls: [{ id: "1", name: "check_step", args: {} }, { id: "2", name: "show_control", args: {} }, { id: "3", name: "next_step", args: {} }, { id: "4", name: "list_features", args: {} }] } });
    await flush();
    await flush();
    const r = ws.responses();
    expect(r.map((x) => x.name)).toEqual(["check_step", "show_control", "next_step", "list_features"]);
    expect(r[0].response).toMatchObject({ done: false, missing: "No rectangle yet." });
    expect(r[2].response).toMatchObject({ ok: false });
    expect(r[3].response).toMatchObject({ tool: "list_features" });
    expect(h.spies.showControl).toHaveBeenCalledOnce();
    expect(h.spies.doItForMe).not.toHaveBeenCalled();
  });

  it("does the step only through do_it_for_me", async () => {
    const h = harness({ grants: [{ token: "t1", expiresInS: 600 }] });
    await h.s.start(START);
    await flush();
    h.sockets[0].serve({ setupComplete: {} });
    h.sockets[0].serve({ toolCall: { functionCalls: [{ id: "9", name: "do_it_for_me", args: {} }] } });
    await flush();
    await flush();
    expect(h.spies.doItForMe).toHaveBeenCalledOnce();
  });

  it("passes lesson events on as [lesson] messages", async () => {
    const h = harness({ grants: [{ token: "t1", expiresInS: 600 }] });
    await h.s.start(START);
    await flush();
    h.s.event("The learner finished step 1.");
    h.sockets[0].serve({ setupComplete: {} });
    await flush();
    await flush();
    expect(h.sockets[0].texts()).toContain("[lesson] The learner finished step 1.");
  });

  it("moves to a resumed connection before a stretch ends", async () => {
    const h = harness({ grants: [{ token: "t1", expiresInS: 600 }, { token: "t2", expiresInS: 600 }] });
    await h.s.start(START);
    await flush();
    const first = h.sockets[0];
    first.serve({ setupComplete: {} });
    first.serve({ sessionResumptionUpdate: { newHandle: "h-42", resumable: true } });
    await flush();
    h.timers[0](); // the renewal timer
    await flush();
    await flush();
    const second = h.sockets[1];
    expect(second.url).toContain("access_token=t2");
    expect((second.sent[0].setup as { sessionResumption: unknown }).sessionResumption).toEqual({ handle: "h-42" });
    second.serve({ setupComplete: {} });
    await flush();
    expect(first.closed).toBe(true);
    // Talk goes to the new connection.
    h.s.sendText("what is a region?");
    expect(second.texts()).toContain("what is a region?");
  });

  it("says goodbye and ends when today's minutes are used up", async () => {
    const h = harness({ grants: [{ token: "t1", expiresInS: 600 }, new BudgetError("today's tutor minutes are used up")] });
    await h.s.start(START);
    await flush();
    h.sockets[0].serve({ setupComplete: {} });
    await flush();
    h.timers[0]();
    await flush();
    await flush();
    expect(h.sockets[0].texts().some((t) => /time is ending/.test(t) && /used up/.test(t))).toBe(true);
    h.timers.at(-1)!();
    await flush();
    expect(h.s.current).toBe("closed");
  });

  it("guards overlapping renew() calls and retries once if the replacement socket closes before setupComplete", async () => {
    const h = harness({
      grants: [
        { token: "t1", expiresInS: 600 },
        { token: "t2", expiresInS: 600 },
        { token: "t3", expiresInS: 600 },
      ],
    });
    await h.s.start(START);
    await flush();
    const first = h.sockets[0];
    first.serve({ setupComplete: {} });
    await flush();
    // Two overlapping goAway events trigger only one renewal socket.
    first.serve({ goAway: { timeLeft: "5s" } });
    first.serve({ goAway: { timeLeft: "4s" } });
    await flush();
    await flush();
    expect(h.sockets).toHaveLength(2);
    const second = h.sockets[1];
    // Premature close of the replacement socket before setupComplete triggers one retry.
    second.onclose?.({ code: 1006, reason: "dropped" });
    await flush();
    await flush();
    expect(h.sockets).toHaveLength(3);
    const third = h.sockets[2];
    expect(third.url).toContain("access_token=t3");
    third.serve({ setupComplete: {} });
    await flush();
    expect(first.closed).toBe(true);
    expect(h.s.current).toBe("listening");
  });

  it("does not overwrite connecting status when setMuted() is called before setupComplete", async () => {
    const h = harness({ grants: [{ token: "t1", expiresInS: 600 }] });
    await h.s.start(START);
    await flush();
    expect(h.s.current).toBe("connecting");
    h.s.setMuted(true);
    expect(h.s.current).toBe("connecting");
    h.sockets[0].serve({ setupComplete: {} });
    await flush();
    expect(h.s.current).toBe("muted");
  });
});

describe("the tutor's instructions", () => {
  it("carry the lesson's steps, the why, the language and the rules", () => {
    const sys = tutorSystem(LESSON, TUTOR_LANGUAGES.find((l) => l.code === "ta-IN")!);
    expect(sys).toContain("Speak Tamil");
    expect(sys).toContain("1. Draw a rectangle");
    expect(sys).toContain("Why: Rectangles are four lines.");
    expect(sys).toMatch(/Only say a step is done when check_step says so/);
    expect(sys).toMatch(/do_it_for_me only when the learner asks/);
  });
  it("give the tutor its own tools and read-only model tools only", () => {
    const names = tutorDeclarations([
      { name: "list_features", description: "x", parameters: { type: "object", properties: {} } },
      { name: "add_extrude", description: "x", parameters: { type: "object", properties: {} } },
    ]).map((d) => d.name);
    expect(names).toContain("check_step");
    expect(names).toContain("list_features");
    expect(names).not.toContain("add_extrude");
  });
});
