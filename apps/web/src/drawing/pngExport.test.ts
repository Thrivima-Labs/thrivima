import { describe, expect, it } from "vitest";
import { MAX_PIXELS, MAX_SIDE, rasterSize, svgSizeMm, withDpi } from "./pngExport";

describe("PNG export", () => {
  it("reads the sheet size from the SVG", () => {
    expect(svgSizeMm('<svg xmlns="http://www.w3.org/2000/svg" width="420mm" height="297mm" viewBox="0 0 420 297"><text width="1mm"/></svg>')).toEqual([420, 297]);
    expect(svgSizeMm("<svg>")).toBeNull();
  });

  it("sizes an A4 sheet at 300 dpi exactly", () => {
    const r = rasterSize([297, 210], 300);
    expect(r.width).toBe(3507);
    expect(r.height).toBe(2480);
    expect(r.dpi).toBe(300);
  });

  it("scales a sheet too big for the browser down instead of failing", () => {
    const r = rasterSize([1189, 841], 600);
    expect(r.width * r.height).toBeLessThanOrEqual(MAX_PIXELS);
    expect(Math.max(r.width, r.height)).toBeLessThanOrEqual(MAX_SIDE);
    expect(r.dpi).toBeLessThan(600);
    expect(r.width / r.height).toBeCloseTo(1189 / 841, 2);
  });

  it("writes the resolution into a pHYs chunk right after IHDR", () => {
    // Signature + a 13-byte IHDR + IEND: enough structure for the splice.
    const png = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 0x1f, 0x15, 0xc4, 0x89,
      0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
    ]);
    const out = withDpi(png, 300);
    expect(out.length).toBe(png.length + 21);
    expect(String.fromCharCode(...out.subarray(37, 41))).toBe("pHYs");
    const v = new DataView(out.buffer);
    expect(v.getUint32(41)).toBe(11811); // 300 dpi in pixels per metre
    expect(out[49]).toBe(1);
    // CRC of "pHYs" + data, checked against a known value for 11811 ppm.
    expect(v.getUint32(50)).toBe(0x78a53f76);
    expect(String.fromCharCode(...out.subarray(58, 62))).toBe("IEND");
  });
});
