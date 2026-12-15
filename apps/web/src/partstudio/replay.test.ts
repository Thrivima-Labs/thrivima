import { describe, expect, it } from "vitest";
import { replayStart, replayStep } from "./replay";

describe("design replay steps", () => {
  it("walks from an empty model through every feature, then finishes", () => {
    const seen: number[] = [];
    let i = replayStart(false, 4, 5);
    expect(i).toBe(-1);
    for (;;) {
      const s = replayStep(i, 5);
      if ("done" in s) break;
      i = s.next;
      seen.push(i);
    }
    expect(seen).toEqual([0, 1, 2, 3, 4]);
  });
  it("resumes a paused replay where the bar is", () => {
    expect(replayStart(true, 2, 5)).toBe(2);
    expect(replayStep(2, 5)).toEqual({ next: 3 });
  });
  it("starts again from the beginning once a replay has reached the end", () => {
    expect(replayStart(true, 4, 5)).toBe(-1);
  });
  it("finishes straight away on the last feature, and with one feature shows just that", () => {
    expect(replayStep(4, 5)).toEqual({ done: true });
    expect(replayStep(-1, 1)).toEqual({ next: 0 });
    expect(replayStep(0, 1)).toEqual({ done: true });
  });
});
