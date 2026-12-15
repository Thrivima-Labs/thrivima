import * as THREE from "three";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fileTokenBlocks, useFileTokens } from "./testing";
import {
  mixSrgb, parseColor, resolveToken, setTokenBlocks, srgb, THEME_PARAMS, tokenBlocksFromCss, viewportPalette, VIEWPORT_TOKENS,
  type ThemeName,
} from "./theme";

const THEMES: ThemeName[] = ["dark", "light"];
const byte = (v: number) => Math.round(v * 255);

describe("parseColor", () => {
  it("reads every hex form", () => {
    expect(parseColor("#98a2ae")).toEqual({ r: 0x98 / 255, g: 0xa2 / 255, b: 0xae / 255, a: 1 });
    expect(parseColor("#fff")).toEqual({ r: 1, g: 1, b: 1, a: 1 });
    expect(parseColor("#0008")?.a).toBeCloseTo(0x88 / 255);
    expect(parseColor("  #FF9F1A ")).toEqual(parseColor("#ff9f1a"));
    expect(parseColor("#ff9f1a80")?.a).toBeCloseTo(0x80 / 255);
  });
  it("reads rgb() and rgba() in comma and space syntax", () => {
    const edge = parseColor("rgba(6, 8, 11, 0.7)")!;
    expect([byte(edge.r), byte(edge.g), byte(edge.b), edge.a]).toEqual([6, 8, 11, 0.7]);
    expect(parseColor("rgb(6 8 11 / 70%)")).toEqual(edge);
    expect(parseColor("rgb(100%, 0%, 50%)")).toEqual({ r: 1, g: 0, b: 0.5, a: 1 });
  });
  it("rejects what three could not draw", () => {
    for (const s of ["", "steelblue", "#12345", "rgb(1, 2)", "rgb(a, b, c)", "color-mix(in srgb, red, blue)", "var(--x)"]) expect(parseColor(s)).toBeNull();
  });
});

describe("mixSrgb", () => {
  const steelblue = srgb([70 / 255, 130 / 255, 180 / 255]);
  const amber = srgb([1, 159 / 255, 26 / 255]);
  it("returns either end at 0 and 1", () => {
    expect(mixSrgb(steelblue, amber, 0).getHexString(THREE.SRGBColorSpace)).toBe("4682b4");
    expect(mixSrgb(steelblue, amber, 1).getHexString(THREE.SRGBColorSpace)).toBe("ff9f1a");
  });
  it("mixes the sRGB numbers, so steelblue toward amber turns amber rather than pink", () => {
    const m = mixSrgb(steelblue, amber, 0.55);
    const { r, g, b } = m.getRGB({ r: 0, g: 0, b: 0 }, THREE.SRGBColorSpace);
    expect([byte(r), byte(g), byte(b)]).toEqual([172, 146, 95]);
    // Red leads, then green: an orange hue, not the pink of a linear-light mix.
    expect(r > g && g > b).toBe(true);
    expect(mixSrgb(steelblue, amber, 0.55)).not.toBe(steelblue);
  });
});

describe("srgb", () => {
  it("decodes sRGB into the linear working space", () => {
    const c = srgb([70 / 255, 130 / 255, 180 / 255]);
    // Linear, not the raw sRGB numbers: REN-2 was taking those as linear.
    expect(c.r).toBeCloseTo(0.0612, 3);
    expect(c.g).toBeCloseTo(0.2232, 3);
    expect(c.b).toBeCloseTo(0.4564, 3);
    // And back out exactly, as the renderer's sRGB output does.
    expect(c.getHexString(THREE.SRGBColorSpace)).toBe("4682b4");
  });
  it("matches three's own parsing of the same CSS colour", () => {
    expect(srgb(parseColor("#98a2ae")!).equals(new THREE.Color("#98a2ae"))).toBe(true);
  });
});

describe("token blocks", () => {
  const css = `
    /* comment { not a rule } */
    :root { --a: #111111; --b: var(--a); --c: rgba(1, 2, 3, 0.5); --d: var(--missing, #222222); }
    :root[data-theme="light"] { --a: #eeeeee; }
    @media (prefers-reduced-motion: reduce) { :root { --a: #333333; } }
    .other { --a: #444444; }
  `;
  const blocks = tokenBlocksFromCss(css);

  it("reads :root and the light rule only, skipping at-rules", () => {
    expect(blocks.root.get("--a")).toBe("#111111");
    expect(blocks.light.get("--a")).toBe("#eeeeee");
    expect(blocks.root.size).toBe(4);
  });
  it("resolves var() in the theme being read, like the cascade on the root", () => {
    expect(resolveToken(blocks, "dark", "--b")).toBe("#111111");
    expect(resolveToken(blocks, "light", "--b")).toBe("#eeeeee");
    expect(resolveToken(blocks, "light", "--c")).toBe("rgba(1, 2, 3, 0.5)");
    expect(resolveToken(blocks, "dark", "--d")).toBe("#222222");
    expect(resolveToken(blocks, "dark", "--nope")).toBeUndefined();
  });
  it("reads minified stylesheets too", () => {
    const min = tokenBlocksFromCss(":root{--a:#06080bb3;--b:#fff}:root[data-theme=light]{--a:#1e2530a6}");
    expect(parseColor(resolveToken(min, "dark", "--a")!)!.a).toBeCloseTo(0xb3 / 255);
    expect(resolveToken(min, "light", "--a")).toBe("#1e2530a6");
    expect(parseColor(resolveToken(min, "light", "--b")!)).toEqual({ r: 1, g: 1, b: 1, a: 1 });
  });
  it("gives up on reference cycles", () => {
    const loop = tokenBlocksFromCss(":root { --x: var(--y); --y: var(--x); }");
    expect(resolveToken(loop, "dark", "--x")).toBeUndefined();
  });
});

describe("viewport tokens in the real stylesheets", () => {
  const blocks = fileTokenBlocks();

  for (const theme of THEMES) {
    it(`defines every colour the view reads as a plain colour (${theme})`, () => {
      const bad = VIEWPORT_TOKENS.filter((t) => {
        const v = resolveToken(blocks, theme, t);
        return v === undefined || parseColor(v) === null;
      });
      expect(bad).toEqual([]);
    });
  }

  // The stage and the sheet (DESIGN-SYSTEM.md section 2): warm neutral, no blue in the greys.
  it("has the design system's values", () => {
    const hex = (theme: ThemeName, t: string) => resolveToken(blocks, theme, t);
    expect([hex("dark", "--viewport-top"), hex("dark", "--viewport-bottom")]).toEqual(["#272925", "#0f100e"]);
    // The sheet keeps a floor dark enough that light parts do not float (Round 1 design critic).
    expect([hex("light", "--viewport-top"), hex("light", "--viewport-bottom")]).toEqual(["#fbfaf6", "#d9d7cc"]);
    expect(hex("dark", "--part-default")).toBe("#98a2ae");
    expect(hex("light", "--part-default")).toBe("#98a2ae");
    expect([hex("dark", "--select"), hex("light", "--select")]).toEqual(["#ff9f1a", "#e07800"]);
    // The edge alpha is the token's: 0.70 dark, 0.65 light.
    expect(parseColor(hex("dark", "--edge")!)!.a).toBeCloseTo(0.7);
    expect(parseColor(hex("light", "--edge")!)!.a).toBeCloseTo(0.65);
    // Previews follow the UI status colour in Graphite; in Paper the text-grade
    // green read muddy as a translucent fill, so it is lighter (Round 1 critic).
    expect(hex("dark", "--preview-add")).toBe(resolveToken(blocks, "dark", "--success"));
    expect(hex("light", "--preview-add")).toBe("#34c27a");
  });
});

describe("viewportPalette", () => {
  beforeAll(useFileTokens);
  afterAll(() => setTokenBlocks(null));

  it("gives each theme its own colours, independent of the document's theme", () => {
    const dark = viewportPalette("dark").tone("--viewport-top");
    const light = viewportPalette("light").tone("--viewport-top");
    expect(dark.css).toBe("#272925");
    expect(light.css).toBe("#fbfaf6");
    expect(dark.color.getHexString(THREE.SRGBColorSpace)).toBe("272925");
  });
  it("keeps a token's alpha apart from its colour", () => {
    const edge = viewportPalette("dark").tone("--edge");
    expect(edge.alpha).toBeCloseTo(0.7);
    expect(edge.color.getHexString(THREE.SRGBColorSpace)).toBe("06080b");
  });
  it("draws an undefined token in grey instead of failing", () => {
    const warn = console.warn;
    console.warn = () => undefined;
    try {
      expect(viewportPalette("dark").tone("--no-such-token").alpha).toBe(1);
    } finally {
      console.warn = warn;
    }
  });
  it("carries the plan's numeric parameters", () => {
    expect(THEME_PARAMS.dark).toMatchObject({ exposure: 1, envIntensity: 1.0, keyIntensity: 1.7, fillIntensity: 0.45, rimIntensity: 0.55 });
    expect(THEME_PARAMS.light).toMatchObject({ exposure: 1, envIntensity: 1.05, keyIntensity: 1.55, fillIntensity: 0.5, rimIntensity: 0.45 });
    expect(viewportPalette("light").params).toBe(THEME_PARAMS.light);
  });
});
