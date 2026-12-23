import { describe, expect, it } from "vitest";
import { closeReason, CONTEXT_KEEP, CONTEXT_TRIGGER, floatToPcm16Base64, imageMessage, liveUrl, parseServerMessage, pcm16Base64ToFloat, setupMessage, textMessage, toolResponseMessage } from "./liveProtocol";

describe("Gemini Live wire format", () => {
  it("sends a still picture as one JPEG video frame, and text as realtime input", () => {
    expect(imageMessage("QUJD")).toEqual({ realtimeInput: { video: { data: "QUJD", mimeType: "image/jpeg" } } });
    expect(textMessage("make a handle")).toEqual({ realtimeInput: { text: "make a handle" } });
  });

  it("puts the key in the query string, escaped", () => {
    expect(liveUrl(" a+b/c ")).toMatch(/BidiGenerateContent\?key=a%2Bb%2Fc$/);
  });

  it("builds the setup message", () => {
    const m = setupMessage({ model: "gemini-3.8-live", system: "Be brief.", functions: [{ name: "list_features", description: "d", behavior: "BLOCKING" }], voice: "Kore" }) as { setup: Record<string, unknown> };
    expect(m.setup.model).toBe("models/gemini-3.8-live");
    expect(m.setup.generationConfig).toEqual({ responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } } });
    expect(m.setup.systemInstruction).toEqual({ parts: [{ text: "Be brief." }] });
    expect(m.setup.tools).toEqual([{ functionDeclarations: [{ name: "list_features", description: "d", behavior: "BLOCKING" }] }]);
    expect(m.setup.inputAudioTranscription).toEqual({});
    expect(m.setup.outputAudioTranscription).toEqual({});
    // A model already written with its prefix is not prefixed twice.
    expect((setupMessage({ model: "models/x", system: "", functions: [] }) as { setup: { model: string; tools?: unknown } }).setup).toMatchObject({ model: "models/x" });
    expect((setupMessage({ model: "x", system: "", functions: [] }) as { setup: { tools?: unknown } }).setup.tools).toBeUndefined();
  });

  it("reads audio, transcripts, interruptions and turn ends", () => {
    const events = parseServerMessage(JSON.stringify({
      serverContent: {
        inputTranscription: { text: "make it " },
        modelTurn: { parts: [{ inlineData: { mimeType: "audio/pcm;rate=24000", data: "AAA=" } }, { text: "ignored" }] },
        outputTranscription: { text: "Sure." },
        interrupted: true,
        turnComplete: true,
      },
    }));
    expect(events).toEqual([
      { type: "input_transcript", text: "make it " },
      { type: "audio", data: "AAA=" },
      { type: "output_transcript", text: "Sure." },
      { type: "interrupted" },
      { type: "turn_complete" },
    ]);
  });

  it("reads tool calls, cancellations, setup and go-away", () => {
    expect(parseServerMessage('{"setupComplete":{}}')).toEqual([{ type: "setup_complete" }]);
    expect(parseServerMessage(JSON.stringify({ toolCall: { functionCalls: [{ id: "c1", name: "add_extrude", args: { depth: 10 } }, { id: "c2", name: "list_features" }] } }))).toEqual([
      { type: "tool_call", calls: [{ id: "c1", name: "add_extrude", args: { depth: 10 } }, { id: "c2", name: "list_features", args: {} }] },
    ]);
    expect(parseServerMessage('{"toolCallCancellation":{"ids":["c1"]}}')).toEqual([{ type: "tool_cancel", ids: ["c1"] }]);
    expect(parseServerMessage('{"goAway":{"timeLeft":"10s"}}')).toEqual([{ type: "go_away", timeLeft: "10s" }]);
    expect(parseServerMessage("not json")[0].type).toBe("error");
  });

  it("answers tool calls by id", () => {
    expect(toolResponseMessage([{ id: "c1", name: "add_extrude", response: { ok: true } }])).toEqual({ toolResponse: { functionResponses: [{ id: "c1", name: "add_extrude", response: { ok: true } }] } });
  });

  it("round-trips 16-bit PCM", () => {
    const back = pcm16Base64ToFloat(floatToPcm16Base64(new Float32Array([0, 0.5, -0.5, 1, -1, 2])));
    expect(Array.from(back).map((v) => Math.round(v * 100) / 100)).toEqual([0, 0.5, -0.5, 1, -1, 1]);
  });

  it("explains why the socket closed", () => {
    expect(closeReason(1007, "API key not valid. Please pass a valid API key.")).toMatch(/refused the API key/);
    expect(closeReason(1006, "")).toMatch(/connection to Gemini was lost/);
    expect(closeReason(1011, "Internal error")).toBe("Voice stopped: Internal error");
  });

  it("caps the context Gemini re-reads every step", () => {
    const m = setupMessage({ model: "gemini-3.8-live", system: "s", functions: [] }) as { setup: { contextWindowCompression: unknown } };
    expect(m.setup.contextWindowCompression).toEqual({ triggerTokens: String(CONTEXT_TRIGGER), slidingWindow: { targetTokens: String(CONTEXT_KEEP) } });
    expect(CONTEXT_KEEP).toBeLessThan(CONTEXT_TRIGGER);
  });
});
