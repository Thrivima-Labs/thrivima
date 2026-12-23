/**
 * The voice session end to end with a fake Gemini socket, microphone and
 * speaker, and the real toolset, transaction and session underneath: a
 * spoken request is one undo step, an unfinished one keeps nothing, and a
 * deletion waits for the user's yes.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { fakeStudio, loadWasm } from "../agent/fakeStudio";
import { partStudioWorkspace } from "../agent/loop";
import { asksThrough, PHOTO_ONLY_TEXT, THROUGH_ALL_REFUSED, throughAllUnasked, VoiceSession, type LiveSocket, type VoiceStatus, type VoiceTurn } from "./voiceSession";
import { markSketchArgs, pointedResult, wantOf } from "./mark";
import { currentWorkspace } from "./currentWorkspace";

beforeAll(loadWasm);

const tick = () => new Promise((r) => setTimeout(r, 0));

class FakeSocket implements LiveSocket {
  sent: Record<string, unknown>[] = [];
  closed = false;
  url = "";
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  send(data: string) {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close() {
    this.closed = true;
  }
  /** The server sends a message. */
  server(msg: unknown) {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  responses() {
    return this.sent.flatMap((m) => ((m.toolResponse as { functionResponses: { id: string; response: Record<string, unknown> }[] } | undefined)?.functionResponses ?? []));
  }
}

function setup(opts: { kernel?: boolean } = { kernel: true }) {
  const studio = fakeStudio(opts);
  const socket = new FakeSocket();
  const chunks: string[] = [];
  const played: string[] = [];
  let flushed = 0;
  let micClosed = false;
  /** Each microphone opened, with every setMuted it got. */
  const mics: boolean[][] = [];
  /** Every passThrough the microphones got (push to talk held: no echo gate). */
  const through: boolean[] = [];
  const turns: VoiceTurn[] = [];
  const statuses: VoiceStatus[] = [];
  const live: string[] = [];
  const session = new VoiceSession(
    {
      socket: (url) => {
        socket.url = url;
        return socket;
      },
      workspace: (o) => partStudioWorkspace(studio.host, o),
      microphone: async (onChunk) => {
        onChunk("AAAA");
        chunks.push("AAAA");
        const muted: boolean[] = [];
        mics.push(muted);
        return { setMuted: (m) => void muted.push(m), passThrough: (on) => void through.push(on), level: () => 0, close: async () => void (micClosed = true) };
      },
      pointed: (args) => pointedResult({ at: Date.now(), pick: { shape: "line", selected: ["edge:e1"], edges: [{ ref: "edge:e1", inside: 0.9, along: 1, gap: 2, length: 40, dir: [0, 0, 1] }, { ref: "edge:e2", inside: 0.4, along: 0, gap: 9, length: 60, dir: [1, 0, 0] }], corners: [], faces: [] } }, ["face:f1"], undefined, wantOf(args)),
      // A rectangle doodled on the Top plane from (15, 5) to (25, 15).
      markSketch: (args) =>
        markSketchArgs(
          { at: Date.now(), pick: { shape: "loop", selected: [], edges: [], corners: [], faces: [], spot: { face: "plane:top", point: [20, 10, 0], size: 10, thickness: 3, outline: [[15, 5, 0], [25, 5, 0], [25, 15, 0], [15, 15, 0], [15, 6, 0]] } } },
          (f) => (f === "plane:top" ? { origin: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] } : undefined),
          args,
        ),
      speaker: () => ({ play: (d) => void played.push(d), flush: () => void flushed++, speaking: () => false, close: async () => undefined }),
    },
    { onTurn: (t) => void turns.push(t), onStatus: (s) => void statuses.push(s), onLive: (l) => void live.push(l.user) },
  );
  return { live, studio, socket, session, turns, statuses, played, chunks, mics, through, flushed: () => flushed, micClosed: () => micClosed };
}

async function connect(t: ReturnType<typeof setup>) {
  await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live" });
  t.socket.onopen?.({});
  t.socket.server({ setupComplete: {} });
  await vi.waitFor(() => expect(t.session.current).toBe("listening"));
}

const SKETCH = { name: "create_sketch", args: { plane: "plane:top", name: "Square", entities: [{ type: "rectangle", id: "sq", center: [0, 0], width: 40, height: 40, fixed: true }] } };

describe("VoiceSession", () => {
  it("sends the setup with the voice tools, then streams the microphone", async () => {
    const t = setup();
    await connect(t);
    expect(t.socket.url).toContain("key=test-key");
    const setupMsg = t.socket.sent[0].setup as { model: string; systemInstruction: { parts: { text: string }[] }; tools: { functionDeclarations: { name: string }[] }[] };
    expect(setupMsg.model).toBe("models/gemini-3.8-live");
    expect(setupMsg.systemInstruction.parts[0].text).toContain("## Voice");
    const names = setupMsg.tools[0].functionDeclarations.map((d) => d.name);
    expect(names).toContain("create_sketch");
    expect(names).not.toContain("post_gcode");
    // The everyday tools in full; the rest by name, reached through tool_schema / use_tool.
    expect(names).toEqual(expect.arrayContaining(["add_extrude", "add_fillet", "add_hole", "tool_schema", "use_tool"]));
    expect(names).not.toContain("add_spring");
    expect(setupMsg.systemInstruction.parts[0].text).toMatch(/## More tools[\s\S]*- add_spring: /);
    expect(t.socket.sent[1]).toEqual({ realtimeInput: { audio: { data: "AAAA", mimeType: "audio/pcm;rate=16000" } } });
    // Nothing was changed by opening the session.
    expect(t.studio.session.history()).toHaveLength(0);
  });

  it("runs a use_tool call exactly as the tool it names, and answers tool_schema with the full declaration", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ serverContent: { inputTranscription: { text: "sketch a 40 millimetre square on top" } } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "s1", name: "tool_schema", args: { names: ["add_spring"] } }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    const schema = t.socket.responses()[0];
    expect(schema).toMatchObject({ id: "s1", response: { ok: true } });
    expect(JSON.stringify(schema.response)).toContain("add_spring");
    t.socket.server({ toolCall: { functionCalls: [{ id: "u1", name: "use_tool", args: { name: SKETCH.name, arguments: JSON.stringify(SKETCH.args) } }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(2));
    const sent = t.socket.sent.at(-1) as { toolResponse: { functionResponses: { id: string; name: string }[] } };
    // Answered under the name Gemini called.
    expect(sent.toolResponse.functionResponses[0]).toMatchObject({ id: "u1", name: "use_tool" });
    expect(t.socket.responses()[1]).toMatchObject({ response: { ok: true } });
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.turns[0].steps.map((s) => [s.tool, s.status])).toEqual([["tool_schema", "ok"], ["create_sketch", "ok"]]);
    expect(t.studio.features().map((f) => f.kind)).toEqual(["sketch"]);
    expect(t.studio.session.history()).toHaveLength(1);
  });

  it("builds in the Component the user is on now, after switching tabs mid-session", async () => {
    const first = fakeStudio({ kernel: true });
    const second = fakeStudio({ kernel: true });
    let current = first;
    const socket = new FakeSocket();
    const session = new VoiceSession({
      socket: () => socket,
      workspace: currentWorkspace(() => (o) => partStudioWorkspace(current.host, o)),
      microphone: async () => ({ setMuted: () => undefined, level: () => 0, close: async () => undefined }),
      speaker: () => ({ play: () => undefined, flush: () => undefined, speaking: () => false, close: async () => undefined }),
    });
    await session.start({ apiKey: "k", model: "gemini-3.8-live" });
    socket.onopen?.({});
    socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(session.current).toBe("listening"));
    // Talk started in the first Component; the user opens the second and asks there.
    current = second;
    socket.server({ toolCall: { functionCalls: [{ id: "c1", ...SKETCH }] } });
    await vi.waitFor(() => expect(socket.responses()).toHaveLength(1));
    socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(second.features().map((f) => f.kind)).toEqual(["sketch"]));
    expect(first.features()).toEqual([]);
  });

  it("Gemini voice + your model: declares only ask_assistant, relays the words, and says the Assistant's reply", async () => {
    const studio = fakeStudio({ kernel: true });
    const asked: string[] = [];
    const socket = new FakeSocket();
    const turns: VoiceTurn[] = [];
    const session = new VoiceSession(
      {
        socket: () => socket,
        workspace: (o) => partStudioWorkspace(studio.host, o),
        microphone: async () => ({ setMuted: () => undefined, level: () => 0, close: async () => undefined }),
        speaker: () => ({ play: () => undefined, flush: () => undefined, speaking: () => false, close: async () => undefined }),
        relay: async (request) => {
          asked.push(request);
          return request.includes("cube") ? { ok: true, reply: "Added a 50 mm cube." } : { ok: false, reply: "", error: "No typing model is set up." };
        },
      },
      { onTurn: (t) => void turns.push(t) },
    );
    await session.start({ apiKey: "k", model: "gemini-3.8-live" });
    socket.onopen?.({});
    const setup = socket.sent[0].setup as { systemInstruction: { parts: { text: string }[] }; tools: { functionDeclarations: { name: string }[] }[] };
    expect(setup.tools[0].functionDeclarations.map((d) => d.name)).toEqual(["ask_assistant"]);
    // No model context and no CAD rules: a few thousand tokens a step.
    expect(setup.systemInstruction.parts[0].text.length).toBeLessThan(2000);
    socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(session.current).toBe("listening"));
    socket.server({ toolCall: { functionCalls: [{ id: "a1", name: "ask_assistant", args: { request: "make a 50 millimetre cube" } }] } });
    await vi.waitFor(() => expect(socket.responses()).toHaveLength(1));
    expect(asked).toEqual(["make a 50 millimetre cube"]);
    expect(socket.responses()[0]).toMatchObject({ id: "a1", response: { ok: true, reply: "Added a 50 mm cube." } });
    socket.server({ toolCall: { functionCalls: [{ id: "a2", name: "ask_assistant", args: { request: "fillet it" } }] } });
    await vi.waitFor(() => expect(socket.responses()).toHaveLength(2));
    expect(socket.responses()[1]).toMatchObject({ response: { ok: false, error: "No typing model is set up." } });
    socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(turns).toHaveLength(1));
    expect(turns[0].steps.map((x) => [x.tool, x.status])).toEqual([["ask_assistant", "ok"], ["ask_assistant", "error"]]);
    // The voice side changes nothing itself: the Assistant does, in its own undo step.
    expect(studio.session.history()).toHaveLength(0);
  });

  it("refuses a use_tool call whose arguments are not a JSON object, and changes nothing", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ toolCall: { functionCalls: [{ id: "u1", name: "use_tool", args: { name: "create_sketch", arguments: "{not json" } }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    expect(t.socket.responses()[0]).toMatchObject({ response: { ok: false } });
    expect(t.studio.features()).toEqual([]);
  });

  it("commits a spoken request as one undo step when the model finishes its turn", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ serverContent: { inputTranscription: { text: "sketch a 40 millimetre square on top" } } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "c1", ...SKETCH }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    expect(t.socket.responses()[0]).toMatchObject({ id: "c1", response: { ok: true } });
    // Staged, not saved, until the turn ends.
    expect(t.studio.session.history()).toHaveLength(0);
    t.socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "BBBB" } }] }, outputTranscription: { text: "Done, a 40 mm square." } } });
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.played).toEqual(["BBBB"]);
    expect(t.turns[0]).toMatchObject({ user: "sketch a 40 millimetre square on top", reply: "Done, a 40 mm square." });
    expect(t.turns[0].steps.map((s) => s.status)).toEqual(["ok"]);
    expect(t.turns[0].changes?.featureIds.length).toBe(1);
    expect(t.studio.features().map((f) => f.kind)).toEqual(["sketch"]);
    expect(t.studio.session.history()).toHaveLength(1);
    t.studio.session.undo();
    expect(t.studio.features()).toEqual([]);
  });

  it("keeps nothing when the session ends in the middle of a request", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ toolCall: { functionCalls: [{ id: "c1", ...SKETCH }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    await t.session.stop();
    expect(t.studio.session.history()).toHaveLength(0);
    expect(t.studio.features()).toEqual([]);
    expect(t.socket.closed).toBe(true);
    expect(t.micClosed()).toBe(true);
    expect(t.session.current).toBe("closed");
  });

  it("stops speaking when the user talks over the reply", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ serverContent: { interrupted: true } });
    await vi.waitFor(() => expect(t.flushed()).toBe(1));
  });

  it("refuses tools voice does not offer, and skips cancelled calls", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ toolCallCancellation: { ids: ["gone"] } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "gone", ...SKETCH }, { id: "c2", name: "post_gcode", args: {} }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    expect(t.socket.responses()[0]).toMatchObject({ id: "c2", response: { ok: false } });
    expect(String(t.socket.responses()[0].response.error)).toMatch(/not available by voice/);
  });

  it("waits for a spoken yes before deleting", async () => {
    const t = setup();
    await connect(t);
    // First request: a sketch to delete.
    t.socket.server({ serverContent: { inputTranscription: { text: "sketch a square" } } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "c1", ...SKETCH }] } });
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    const id = t.studio.features()[0].id;
    // "Get that out of here" is not a go-ahead.
    t.socket.server({ serverContent: { inputTranscription: { text: "get that out of here" } } });
    // Even a model that claims the user agreed is held back by what the user actually said.
    t.socket.server({ toolCall: { functionCalls: [{ id: "c2", name: "delete_feature", args: { features: [id], confirmed: true } }] } });
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(2));
    expect(t.turns[1].steps[0].status).toBe("confirm");
    expect(t.turns[1].confirm).toBe(true);
    expect(t.studio.features()).toHaveLength(1);
    // "Yes" is.
    t.socket.server({ serverContent: { inputTranscription: { text: "yes delete it" } } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "c3", name: "delete_feature", args: { features: [id] } }] } });
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(3));
    expect(t.turns[2].steps[0].status).toBe("ok");
    expect(t.studio.features()).toEqual([]);
  });

  it("reports why Gemini closed the connection, and rolls back", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ toolCall: { functionCalls: [{ id: "c1", ...SKETCH }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    t.socket.onclose?.({ code: 1007, reason: "API key not valid." });
    await vi.waitFor(() => expect(t.session.current).toBe("error"));
    expect(t.studio.session.history()).toHaveLength(0);
  });

  it("offers get_pointed, which resolves the mark for the kind of thing the change needs", async () => {
    const t = setup();
    await connect(t);
    const decls = (t.socket.sent[0].setup as { tools: { functionDeclarations: { name: string; parameters?: { properties: Record<string, { enum?: string[] }>; required?: string[] } }[] }[] }).tools[0].functionDeclarations;
    expect(decls[0].name).toBe("get_pointed");
    expect(decls[0].parameters?.properties.want.enum).toEqual(["edges", "point", "faces", "corners", "any"]);
    expect(decls[0].parameters?.required).toEqual(["want"]);
    t.socket.server({ serverContent: { inputTranscription: { text: "fillet this" } } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "p1", name: "get_pointed", args: { want: "edges" } }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    expect(t.socket.responses()[0].response).toMatchObject({ ok: true, want: "edges", refs: ["edge:e1"], confidence: "high", edges: [{ ref: "edge:e1", direction: "vertical", length_mm: 40 }] });
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.turns[0].steps[0]).toMatchObject({ tool: "get_pointed", title: "Find what you marked", status: "ok", mutates: false });
    // Reading the mark changes nothing.
    expect(t.studio.session.history()).toHaveLength(0);
  });

  it("sketch_at_mark draws the sketch where the user drew, through the checked sketch tool, as one undo step", async () => {
    const t = setup();
    await connect(t);
    const decls = (t.socket.sent[0].setup as { tools: { functionDeclarations: { name: string }[] }[] }).tools[0].functionDeclarations;
    expect(decls.map((d) => d.name).slice(0, 2)).toEqual(["get_pointed", "sketch_at_mark"]);
    t.socket.server({ serverContent: { inputTranscription: { text: "cut a rectangle here" } } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "s1", name: "sketch_at_mark", args: { shape: "rectangle" } }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    const res = t.socket.responses()[0].response;
    expect(res).toMatchObject({ ok: true, placed: expect.stringMatching(/10 × 10 mm rectangle/), depth: { wall_thickness_mm: 3 } });
    expect((res.regions as unknown[]).length).toBe(1);
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.turns[0].steps[0]).toMatchObject({ tool: "sketch_at_mark", title: "Sketch where you marked", status: "ok", mutates: true });
    // The sketch is on the plane drawn on, and spans exactly what was drawn: x 15..25, y 5..15.
    const sketch = t.studio.features().find((f) => f.kind === "sketch")!;
    expect(sketch.params.plane).toEqual({ t: "refs", v: ["plane:top"] });
    const pts = (sketch.params.geometry as { v: { points: { x: number; y: number }[] } }).v.points;
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    expect([Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)].map((n) => Math.round(n * 100) / 100)).toEqual([15, 25, 5, 15]);
    expect(t.studio.session.history()).toHaveLength(1);
  });

  it("refuses a cut through the whole part that the user did not ask for", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ serverContent: { inputTranscription: { text: "make a hole here" } } });
    // A hole with no end is the hole tool's default: through all.
    t.socket.server({ toolCall: { functionCalls: [{ id: "h1", name: "add_hole", args: { points: ["spoint:x:here"], size: "M5" } }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    expect(t.socket.responses()[0].response).toMatchObject({ ok: false, error: THROUGH_ALL_REFUSED });
    expect(t.studio.features()).toEqual([]);
  });

  it("knows when the user asked to go through", () => {
    expect(asksThrough("drill a hole right through")).toBe(true);
    expect(asksThrough("cut it all the way")).toBe(true);
    expect(asksThrough("a through hole here")).toBe(true);
    expect(asksThrough("make a 5 millimetre hole here")).toBe(false);
    const hole = (args: Record<string, unknown>) => ({ name: "add_hole", args });
    expect(throughAllUnasked(hole({}), "a hole here")).toBe(true);
    expect(throughAllUnasked(hole({ end: "through_all" }), "a hole here")).toBe(true);
    expect(throughAllUnasked(hole({ end: "up_to_next" }), "a hole here")).toBe(false);
    expect(throughAllUnasked(hole({}), "a hole right through")).toBe(false);
    expect(throughAllUnasked({ name: "add_extrude", args: { end: "Through all", operation: "remove" } }, "cut here")).toBe(true);
    expect(throughAllUnasked({ name: "add_extrude", args: { end: "blind", depth: 2, operation: "remove" } }, "cut here")).toBe(false);
    expect(throughAllUnasked({ name: "add_extrude", args: { end: "through_all", operation: "add" } }, "boss here")).toBe(false);
  });

  it("takes typed messages in the same conversation, queued until Gemini is ready, without opening the microphone", async () => {
    const t = setup();
    await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live", microphone: false });
    // Typed while connecting: it waits for the setup.
    t.session.sendText("sketch a 40 millimetre square on top");
    t.socket.onopen?.({});
    expect(t.socket.sent.some((m) => "realtimeInput" in m)).toBe(false);
    t.socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(t.session.current).toBe("muted"));
    expect(t.chunks).toEqual([]);
    expect(t.socket.sent.at(-1)).toEqual({ realtimeInput: { text: "sketch a 40 millimetre square on top" } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "c1", ...SKETCH }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    t.socket.server({ serverContent: { outputTranscription: { text: "Done." }, turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.turns[0]).toMatchObject({ user: "sketch a 40 millimetre square on top", typed: true, reply: "Done." });
    expect(t.studio.session.history()).toHaveLength(1);
    // Turning the microphone on opens it: from here on the user can talk as well.
    t.session.setMuted(false);
    await vi.waitFor(() => expect(t.session.current).toBe("listening"));
    expect(t.chunks).toEqual(["AAAA"]);
    t.session.sendText("now make it 10 thick");
    expect(t.socket.sent.at(-1)).toEqual({ realtimeInput: { text: "now make it 10 thick" } });
  });

  it("push to talk let go while connecting: the microphone opens muted, no status flicker, no turn ended", async () => {
    const t = setup();
    await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live" });
    t.session.setMuted(true);
    expect(t.session.microphoneMuted).toBe(true);
    expect(t.session.current).toBe("connecting");
    t.socket.onopen?.({});
    t.socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(t.session.current).toBe("muted"));
    expect(t.mics).toEqual([[true]]);
    // Nothing was said, so there is no turn for Gemini to answer.
    expect(t.socket.sent.some((m) => JSON.stringify(m).includes("audioStreamEnd"))).toBe(false);
    // Held again: the same microphone listens; let go: Gemini is told the turn ended.
    t.session.setMuted(false);
    expect(t.session.current).toBe("listening");
    t.session.setMuted(true);
    expect(t.mics).toEqual([[true, false, true]]);
    expect(t.socket.sent.some((m) => JSON.stringify(m).includes("audioStreamEnd"))).toBe(true);
  });

  it("a release before start() still counts", async () => {
    const t = setup();
    t.session.setMuted(true);
    await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live" });
    t.socket.onopen?.({});
    t.socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(t.session.current).toBe("muted"));
    expect(t.mics).toEqual([[true]]);
  });

  it("opens one microphone when asked again while the first is still opening", async () => {
    const t = setup();
    await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live", microphone: false });
    t.socket.onopen?.({});
    t.socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(t.session.current).toBe("muted"));
    t.session.setMuted(false);
    t.session.setMuted(true);
    t.session.setMuted(false);
    await vi.waitFor(() => expect(t.session.current).toBe("listening"));
    expect(t.mics).toHaveLength(1);
    expect(t.mics[0].at(-1)).toBe(false);
  });

  it("push to talk in a hands-free session: barges in, an answer to a pause mid-hold never acts, one turn as said", async () => {
    const t = setup();
    await connect(t);
    expect((t.socket.sent[0].setup as Record<string, unknown>).realtimeInputConfig).toBeUndefined();
    t.session.hold(true);
    expect(t.flushed()).toBe(1);
    expect(t.through).toEqual([false, true]);
    expect(t.session.current).toBe("listening");
    // Gemini's voice detection ends the turn at a pause and starts answering half the request.
    t.socket.server({ serverContent: { inputTranscription: { text: "make a 40 millimetre square" } } });
    t.socket.server({ toolCall: { functionCalls: [{ id: "c1", ...SKETCH }] } });
    t.socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "Ym9vbQ==" } }] }, outputTranscription: { text: "Sure, " } } });
    await tick();
    expect(t.socket.responses()).toEqual([]);
    expect(t.played).toEqual([]);
    expect(t.live.at(-1)).toBe("make a 40 millimetre square");
    // The user goes on talking: Gemini drops that answer and cancels its call.
    t.socket.server({ serverContent: { interrupted: true } });
    t.socket.server({ toolCallCancellation: { ids: ["c1"] } });
    t.socket.server({ serverContent: { turnComplete: true } });
    t.socket.server({ serverContent: { inputTranscription: { text: " on top" } } });
    await tick();
    const before = t.socket.sent.length;
    t.session.hold(false);
    // The turn ends now; the microphone stays on (hands-free again), so no mute.
    expect(t.socket.sent.slice(before)).toEqual([{ realtimeInput: { audioStreamEnd: true } }]);
    expect(t.mics[0].at(-1)).toBe(false);
    expect(t.through).toEqual([false, true, false]);
    expect(t.session.microphoneMuted).toBe(false);
    expect(t.session.current).toBe("listening");
    await tick();
    expect(t.statuses.at(-1)).toBe("listening");
    // The answer to the whole request.
    t.socket.server({ toolCall: { functionCalls: [{ id: "c2", ...SKETCH }] } });
    await vi.waitFor(() => expect(t.socket.responses()).toHaveLength(1));
    expect(t.socket.responses()[0].id).toBe("c2");
    t.socket.server({ serverContent: { outputTranscription: { text: "Done." }, turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.turns[0].user).toBe("make a 40 millimetre square on top");
    expect(t.turns[0].reply).toBe("Done.");
    expect(t.turns[0].steps.map((x) => x.tool)).toEqual(["create_sketch"]);
    expect(t.played).toEqual([]);
  });

  it("push to talk over a reply in progress: that reply ends as its own turn, what was said waits for the key", async () => {
    const t = setup();
    await connect(t);
    t.socket.server({ serverContent: { inputTranscription: { text: "what is this" } } });
    t.socket.server({ serverContent: { outputTranscription: { text: "It is a " } } });
    await tick();
    t.session.hold(true);
    t.socket.server({ serverContent: { inputTranscription: { text: "make it red" } } });
    t.socket.server({ serverContent: { interrupted: true } });
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.turns[0]).toMatchObject({ user: "what is this", reply: "It is a" });
    // A reply that is not talked over is said after the key, not lost.
    t.socket.server({ serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm", data: "Ym9vbQ==" } }] } } });
    await tick();
    expect(t.played).toEqual([]);
    t.session.hold(false);
    expect(t.played).toEqual(["Ym9vbQ=="]);
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(2));
    expect(t.turns[1].user).toBe("make it red");
  });

  it("push to talk while muted: listens for the hold, muted again after it", async () => {
    const t = setup();
    await connect(t);
    t.session.setMuted(true);
    t.session.hold(true);
    expect(t.session.microphoneMuted).toBe(false);
    t.session.hold(false);
    expect(t.session.microphoneMuted).toBe(true);
    expect(t.session.current).toBe("muted");
    expect(t.mics[0].slice(-3)).toEqual([true, false, true]);
  });

  it("a session started by the key marks its own turns: Gemini's voice detection is off, the key is the turn", async () => {
    const t = setup();
    t.session.hold(true);
    await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live", manualTurns: true });
    t.socket.onopen?.({});
    expect((t.socket.sent[0].setup as Record<string, unknown>).realtimeInputConfig).toEqual({ automaticActivityDetection: { disabled: true } });
    t.socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(t.session.current).toBe("listening"));
    const kinds = () => t.socket.sent.slice(1).map((m) => Object.keys((m.realtimeInput ?? {}) as object)[0] ?? Object.keys(m)[0]);
    expect(kinds()).toContain("activityStart");
    expect(t.through).toEqual([true]);
    t.session.hold(false);
    expect(kinds().at(-1)).toBe("activityEnd");
    expect(t.session.current).toBe("muted");
    // Never the hands-free signal: the API refuses it with manual turns.
    expect(kinds()).not.toContain("audioStreamEnd");
    // Typed while muted: a turn of its own.
    t.session.sendText("make it 10 thick");
    expect(t.socket.sent.slice(-3)).toEqual([{ realtimeInput: { activityStart: {} } }, { realtimeInput: { text: "make it 10 thick" } }, { realtimeInput: { activityEnd: {} } }]);
    // The microphone button works the same way: on starts a turn, off ends it.
    t.session.setMuted(false);
    expect(t.socket.sent.at(-1)).toEqual({ realtimeInput: { activityStart: {} } });
    t.session.setMuted(true);
    expect(t.socket.sent.at(-1)).toEqual({ realtimeInput: { activityEnd: {} } });
  });

  it("a key let go before a key-started session connects: it opens muted, with no turn to end", async () => {
    const t = setup();
    t.session.hold(true);
    t.session.hold(false);
    await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live", manualTurns: true });
    t.socket.onopen?.({});
    t.socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(t.session.current).toBe("muted"));
    expect(t.socket.sent.some((m) => JSON.stringify(m).includes("activity"))).toBe(false);
  });

  it("shows Gemini a photo before the words that go with it, in order, even while it connects", async () => {
    const t = setup();
    await t.session.start({ apiKey: "test-key", model: "gemini-3.8-live", microphone: false });
    // The setup tells Gemini how to read a photo: sizes come from the user's words.
    t.socket.onopen?.({});
    const system = JSON.stringify((t.socket.sent[0].setup as { systemInstruction: unknown }).systemInstruction);
    expect(system).toMatch(/## Photos/);
    expect(system).toMatch(/never invent an absolute size/);
    t.session.sendText("My knife handle broke. Make me a new one, eleven centimetres long, with a slot for the blade.", { data: "UEhPVE8=", thumb: "data:image/jpeg;base64,VEhVTUI=" });
    expect(t.socket.sent.some((m) => "realtimeInput" in m)).toBe(false);
    t.socket.server({ setupComplete: {} });
    await vi.waitFor(() => expect(t.session.current).toBe("muted"));
    const sent = t.socket.sent.filter((m) => "realtimeInput" in m);
    expect(sent).toEqual([
      { realtimeInput: { video: { data: "UEhPVE8=", mimeType: "image/jpeg" } } },
      { realtimeInput: { text: "My knife handle broke. Make me a new one, eleven centimetres long, with a slot for the blade." } },
    ]);
    t.socket.server({ serverContent: { outputTranscription: { text: "A kitchen knife with a cracked handle." }, turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    // The chat keeps the thumbnail, never the photo itself.
    expect(t.turns[0]).toMatchObject({ typed: true, photo: "data:image/jpeg;base64,VEhVTUI=", reply: "A kitchen knife with a cracked handle." });
    expect(JSON.stringify(t.turns[0])).not.toContain("UEhPVE8=");
  });

  it("answers a photo sent without words, and keeps it in the chat", async () => {
    const t = setup();
    await connect(t);
    t.session.sendText("  ", { data: "UEhPVE8=", thumb: "data:image/jpeg;base64,VEhVTUI=" });
    expect(t.socket.sent.slice(-2)).toEqual([
      { realtimeInput: { video: { data: "UEhPVE8=", mimeType: "image/jpeg" } } },
      { realtimeInput: { text: PHOTO_ONLY_TEXT } },
    ]);
    t.socket.server({ serverContent: { turnComplete: true } });
    await vi.waitFor(() => expect(t.turns).toHaveLength(1));
    expect(t.turns[0]).toMatchObject({ user: "", photo: "data:image/jpeg;base64,VEhVTUI=" });
    // Nothing at all is nothing to send.
    t.session.sendText("   ");
    expect(t.socket.sent.slice(-1)).toEqual([{ realtimeInput: { text: PHOTO_ONLY_TEXT } }]);
  });

  it("needs a key", async () => {
    const t = setup();
    await expect(t.session.start({ apiKey: " ", model: "m" })).rejects.toThrow(/API key/);
  });
});
