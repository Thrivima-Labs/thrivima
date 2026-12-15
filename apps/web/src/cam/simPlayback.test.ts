import { describe, expect, it } from "vitest";
import { SIM_BASE_MOVES_PER_SEC, SIM_MAX_DT_SEC, stepSimPlayback } from "./simPlayback";

function runSeconds(speed: number, seconds: number, fps = 60, total = 100_000): { index: number; seeks: number } {
  let index = 0;
  let accum = 0;
  let seeks = 0;
  const frames = Math.round(seconds * fps);
  const dt = 1 / fps;
  for (let i = 0; i < frames; i++) {
    const step = stepSimPlayback(index, total, speed, dt, accum, false);
    accum = step.accum;
    if (step.nextIndex != null) {
      index = step.nextIndex;
      seeks++;
    }
    if (step.done) break;
  }
  return { index, seeks };
}

describe("CAM simulation playback stepping (5.13)", () => {
  it("differentiates 1×, 5×, 20×, 100×, and 500× proportionally over elapsed time", () => {
    const r1 = runSeconds(1, 1);
    const r5 = runSeconds(5, 1);
    const r20 = runSeconds(20, 1);
    const r100 = runSeconds(100, 1);
    const r500 = runSeconds(500, 1);

    expect(r1.index).toBe(SIM_BASE_MOVES_PER_SEC);
    expect(r5.index).toBe(5 * SIM_BASE_MOVES_PER_SEC);
    expect(r20.index).toBe(20 * SIM_BASE_MOVES_PER_SEC);
    expect(r100.index).toBe(100 * SIM_BASE_MOVES_PER_SEC);
    expect(r500.index).toBe(500 * SIM_BASE_MOVES_PER_SEC);
    // Regression guard: 1× must never equal 5×!
    expect(r5.index).toBe(r1.index * 5);
    expect(r1.seeks).toBeLessThan(r5.seeks);
  });

  it("does not queue overlapping seeks while a seek is in flight, then catches up cleanly", () => {
    let accum = 0;
    // Two 16.67ms frames at 20× (300 moves/s = 5 moves/frame) while seek is busy:
    const s1 = stepSimPlayback(10, 100, 20, 1 / 60, accum, true);
    expect(s1.nextIndex).toBeNull();
    expect(s1.done).toBe(false);
    accum = s1.accum;

    const s2 = stepSimPlayback(10, 100, 20, 1 / 60, accum, true);
    expect(s2.nextIndex).toBeNull();
    accum = s2.accum;

    // Seek finishes -> next frame advances by all 3 frames' worth (15 moves) in a single seek.
    const s3 = stepSimPlayback(10, 100, 20, 1 / 60, accum, false);
    expect(s3.nextIndex).toBe(25);
    expect(s3.done).toBe(false);
  });

  it("clamps at total and caps huge dt spikes", () => {
    const spike = stepSimPlayback(0, 1000, 1, 10, 0, false);
    expect(spike.nextIndex).toBe(Math.floor(SIM_BASE_MOVES_PER_SEC * SIM_MAX_DT_SEC));
    expect(spike.done).toBe(false);

    const end = stepSimPlayback(98, 100, 20, 0.1, 0, false);
    expect(end.nextIndex).toBe(100);
    expect(end.done).toBe(true);
    expect(end.accum).toBe(0);
  });
});
