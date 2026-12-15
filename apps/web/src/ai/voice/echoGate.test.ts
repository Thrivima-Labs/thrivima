import { describe, expect, it } from "vitest";
import { ECHO, EchoGate, rmsOf } from "./echoGate";

/** Feeds chunks 100 ms apart; returns what was sent for each. */
function feed(gate: EchoGate, levels: number[], playing: boolean | ((i: number) => boolean), start = 0) {
  return levels.map((rms, i) => gate.admit(`c${start + i}`, rms, typeof playing === "function" ? playing(i) : playing, (start + i) * 100));
}

describe("EchoGate", () => {
  it("passes everything while nothing plays", () => {
    const g = new EchoGate();
    expect(feed(g, [0.001, 0.3, 0.05], false).flat()).toEqual(["c0", "c1", "c2"]);
  });

  it("holds back the model's own voice coming back through the microphone", () => {
    const g = new EchoGate();
    // Echo of a reply: steady and fairly loud, as from laptop speakers with weak echo cancellation.
    const sent = feed(g, Array(30).fill(0.08), true).flat();
    expect(sent).toEqual([]);
    expect(g.bargedIn).toBe(false);
  });

  it("lets the user talk over the reply, with the start of what they said", () => {
    const g = new EchoGate();
    const sent = feed(g, [0.05, 0.05, 0.05, 0.05, 0.4, 0.45, 0.5, 0.4], true);
    expect(sent.slice(0, 6).flat()).toEqual([]);
    // The third loud chunk opens the gate and sends the held loud ones with it.
    expect(sent[6]).toEqual(["c4", "c5", "c6"]);
    expect(sent[7]).toEqual(["c7"]);
    expect(g.bargedIn).toBe(true);
  });

  it("is not opened by one loud chunk (a cough, a clap)", () => {
    const g = new EchoGate();
    expect(feed(g, [0.05, 0.05, 0.05, 0.6, 0.05, 0.6, 0.05], true).flat()).toEqual([]);
  });

  it("with headphones (no echo) ordinary speech gets through", () => {
    const g = new EchoGate();
    const sent = feed(g, [0.001, 0.001, 0.001, 0.06, 0.07, 0.06], true).flat();
    expect(sent).toEqual(["c3", "c4", "c5"]);
  });

  it("keeps holding for the room's echo tail, then passes everything again", () => {
    const g = new EchoGate();
    feed(g, [0.08, 0.08, 0.08], true);
    // Stopped playing at 200 ms: held until 600 ms.
    const after = feed(g, [0.08, 0.08, 0.08, 0.08, 0.01], false, 3);
    expect(after.map((s) => s.length)).toEqual([0, 0, 0, 1, 1]);
  });

  it("starts afresh for the next reply", () => {
    const g = new EchoGate();
    feed(g, [0.05, 0.05, 0.4, 0.4, 0.4], true);
    expect(g.bargedIn).toBe(true);
    feed(g, [0.01, 0.01, 0.01, 0.01, 0.01, 0.01], false, 5);
    expect(g.bargedIn).toBe(false);
    expect(feed(g, [0.08, 0.08, 0.08], true, 20).flat()).toEqual([]);
  });

  it("measures RMS", () => {
    expect(rmsOf(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(rmsOf(new Float32Array(0))).toBe(0);
    expect(ECHO.loudChunks).toBeGreaterThan(1);
  });
});
