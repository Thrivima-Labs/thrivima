import { describe, expect, it } from "vitest";
import { captureDue, captureSize, FULL, MAX_INTERVAL_MS, MIN_INTERVAL_MS, minInterval, OWED_MS, QUIET_MS, SETTLE_MS, SMALL, type ThumbnailState } from "./thumbnailSchedule";

const state = (over: Partial<ThumbnailState> = {}): ThumbnailState => ({ cost: null, lastAt: -Infinity, lastInputAt: 0, lastChangeAt: 0, dirty: true, ...over });

describe("thumbnail schedule", () => {
  it("waits for the edit to settle and the user to pause", () => {
    expect(captureDue(state({ lastChangeAt: 1000, lastInputAt: -1e9 }), 1500)).toEqual({ due: false, retryIn: SETTLE_MS - 500 });
    expect(captureDue(state({ lastInputAt: 9000 }), 10000)).toEqual({ due: false, retryIn: QUIET_MS - 1000 });
    expect(captureDue(state({ lastInputAt: 1000, lastChangeAt: 1000 }), 1000 + QUIET_MS)).toEqual({ due: true });
  });

  it("does nothing without a change to picture", () => {
    expect(captureDue(state({ dirty: false }), 1e9)).toEqual({ due: false, retryIn: Infinity });
  });

  it("spaces captures by what they cost, within bounds", () => {
    expect(minInterval(null)).toBe(0);
    expect(minInterval(20)).toBe(MIN_INTERVAL_MS);
    // A 3 s capture (a 266-part robot under software GL) waits 150 s; a 30 s one no more than 10 minutes.
    expect(minInterval(3000)).toBe(150_000);
    expect(minInterval(30_000)).toBe(MAX_INTERVAL_MS);
    expect(captureDue(state({ cost: 3000, lastAt: 0 }), 100_000)).toEqual({ due: false, retryIn: 50_000 });
  });

  it("pictures a finished design at once: its maker may go at any moment", () => {
    const busy = { lastChangeAt: 10_000, lastInputAt: 10_400, cost: 3000, lastAt: 9000 };
    expect(captureDue(state({ ...busy, owed: true }), 10_000 + OWED_MS)).toEqual({ due: true });
    expect(captureDue(state({ ...busy, owed: true }), 10_100)).toEqual({ due: false, retryIn: OWED_MS - 100 });
    expect(captureDue(state(busy), 10_000 + OWED_MS).due).toBe(false);
  });

  it("takes none of a design that is still being made: it may yet be taken back", () => {
    expect(captureDue(state({ held: true, owed: true, lastInputAt: -1e9 }), 1e9)).toEqual({ due: false, retryIn: Infinity });
  });

  it("draws costly scenes at half size", () => {
    expect(captureSize(null)).toBe(FULL);
    expect(captureSize(40)).toBe(FULL);
    expect(captureSize(2000)).toBe(SMALL);
  });
});
