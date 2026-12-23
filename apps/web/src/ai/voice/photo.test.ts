import { describe, expect, it } from "vitest";
import { bytesToBase64, fitSize, isPhotoFile, PHOTO_MAX, THUMB_MAX } from "./photo";

describe("photos for Gemini", () => {
  it("scale a phone photo down to fit, keeping its proportions, and never enlarge a small one", () => {
    expect(fitSize(4032, 3024, PHOTO_MAX)).toEqual({ width: 1024, height: 768 });
    expect(fitSize(3024, 4032, PHOTO_MAX)).toEqual({ width: 768, height: 1024 });
    expect(fitSize(4032, 3024, THUMB_MAX)).toEqual({ width: 256, height: 192 });
    expect(fitSize(640, 480, PHOTO_MAX)).toEqual({ width: 640, height: 480 });
    // A degenerate picture still gives a drawable size.
    expect(fitSize(0, 0, PHOTO_MAX)).toEqual({ width: 1, height: 1 });
  });

  it("know a photo by its type, or by its name when the picker gives no type", () => {
    expect(isPhotoFile({ type: "image/jpeg", name: "x" })).toBe(true);
    expect(isPhotoFile({ type: "", name: "IMG_2041.JPG" })).toBe(true);
    expect(isPhotoFile({ type: "application/pdf", name: "drawing.pdf" })).toBe(false);
  });

  it("encode bytes as base64, also past the size one spread can take", () => {
    expect(bytesToBase64(new Uint8Array([65, 66, 67]))).toBe("QUJD");
    const big = new Uint8Array(300_000).fill(65);
    expect(atob(bytesToBase64(big)).length).toBe(300_000);
  });
});
