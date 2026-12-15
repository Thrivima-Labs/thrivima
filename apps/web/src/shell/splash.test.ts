/**
 * index.html paints the splash before any stylesheet exists, so it carries
 * its own copy of four tokens. This keeps that copy equal to tokens.css.
 */
import { describe, expect, it } from "vitest";
import html from "../../index.html?raw";

// Vitest empties CSS imports, `?raw` included, so the token file is read from
// disk. The app's tsconfig has DOM types only, hence the untyped specifier.
const fsModule = "node:fs";
const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as { readFileSync(path: URL, encoding: "utf8"): string };
const tokens = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");

const BOOT_TO_TOKEN = { "--boot-bg": "--bg-app", "--boot-text": "--text", "--boot-muted": "--text-secondary", "--boot-accent": "--accent-text" };

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`no rule for ${selector}`);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  const out: Record<string, string> = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim().toLowerCase();
  return out;
}

describe("the inline splash in index.html", () => {
  for (const [theme, selector] of [
    ["Graphite", ":root"],
    ["Paper", ':root[data-theme="light"]'],
  ] as const) {
    it(`uses the ${theme} token values`, () => {
      const boot = rule(html, selector);
      const real = rule(tokens, selector);
      for (const [b, t] of Object.entries(BOOT_TO_TOKEN)) expect({ [b]: boot[b] }).toEqual({ [b]: real[t] });
    });
  }

  for (const palette of ["google", "pink", "blue", "yellow", "purple", "orange"]) {
    it(`uses the ${palette} theme's token values (Paper with its tint over it)`, () => {
      const selector = `:root[data-theme="light"][data-palette="${palette}"]`;
      const boot = rule(html, selector);
      const real = { ...rule(tokens, ':root[data-theme="light"]'), ...rule(tokens, selector) };
      for (const [b, t] of Object.entries(BOOT_TO_TOKEN)) expect({ [b]: boot[b] }).toEqual({ [b]: real[t] });
    });
  }

  it("reads the theme key prefs.ts writes, before the app's script", () => {
    const script = html.indexOf('localStorage.getItem("graphicad.pref.theme")');
    expect(script).toBeGreaterThan(0);
    expect(script).toBeLessThan(html.indexOf("/src/main.tsx"));
  });
});
