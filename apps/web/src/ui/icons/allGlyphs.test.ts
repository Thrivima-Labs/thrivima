import { describe, expect, it, vi } from "vitest";

// Every module that draws CAD glyphs, wherever it lives. createCadIcon warns in
// dev builds about glyphs off the 24 px live area; a set without its own test
// (the assembly glyphs once shipped a rack-pinion arrow 0.75 px over the edge)
// is still caught here.
const modules = import.meta.glob(["../../**/icons/**/*.{ts,tsx}", "!../../**/*.test.{ts,tsx}"]);

describe("every CAD glyph set", () => {
  it("finds the glyph modules", () => {
    const paths = Object.keys(modules);
    expect(paths.some((p) => p.includes("tabs/icons/"))).toBe(true);
    expect(paths.some((p) => p.includes("drawing/icons/"))).toBe(true);
    expect(paths.some((p) => p.includes("partstudio/sketch/icons/"))).toBe(true);
  });

  it("keeps every glyph inside the live area, parseable, with one subpath per dashed part", async () => {
    vi.resetModules();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      for (const load of Object.values(modules)) await load();
      expect(warn.mock.calls.map((c) => String(c[0]))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
