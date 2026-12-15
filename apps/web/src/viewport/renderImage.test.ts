import { describe, expect, it } from "vitest";
import { clampScale, matte, renderFileName } from "./renderImage";

describe("Render PNG helpers", () => {
  it("mattes a frame drawn over black and over white into straight alpha", () => {
    // Opaque red; pure background; a 50 % grey shadow over the background; a half-covered red edge.
    const black = [200, 30, 30, 255, 0, 0, 0, 255, 0, 0, 0, 255, 100, 15, 15, 255];
    const white = [200, 30, 30, 255, 255, 255, 255, 255, 128, 128, 128, 255, 228, 143, 143, 255];
    const out = [...matte(black, white)];
    expect(out.slice(0, 4)).toEqual([200, 30, 30, 255]);
    expect(out[7]).toBe(0);
    expect(out.slice(8, 12)).toEqual([0, 0, 0, 127]); // a shadow: black at half strength
    expect(out[15]).toBeGreaterThan(120);
    expect(out[15]).toBeLessThan(135);
    expect(out[12]).toBeGreaterThan(190); // the edge keeps its red, not a red darkened by the black frame
  });

  it("names the file after the document and tab, with the date", () => {
    const at = new Date(2026, 10, 22, 9, 5);
    expect(renderFileName("Motor mount – Assembly 1 – Thrivima", at)).toBe("Motor-mount-Assembly-1-2026-11-22-0905.png");
    expect(renderFileName("Thrivima", at)).toBe("render-2026-11-22-0905.png");
    expect(renderFileName("Bracket / v2: final? – Component – Thrivima", at)).toBe("Bracket-v2-final-Component-2026-11-22-0905.png");
  });

  it("draws at 2× by default and never past what the GPU can hold", () => {
    expect(clampScale(undefined, 1200, 800, 8192)).toBe(2);
    expect(clampScale(3, 1200, 800, 8192)).toBe(3);
    expect(clampScale(4, 3000, 1600, 8192)).toBeCloseTo(8192 / 3000);
    expect(clampScale(9, 100, 100, 8192)).toBe(4);
  });
});
