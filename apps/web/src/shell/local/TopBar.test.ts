/**
 * In guest mode (local mode on a server) TopBar offers the sign-in CTA;
 * plain local mode has no server account and omits it (and open-core builds
 * omit cloud Feedback extras).
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GuestSession } from "../guest";
import type { AppPrefs } from "../prefs";
import { TopBar } from "./TopBar";

const noop = () => undefined;
const prefs: AppPrefs = {
  theme: "dark",
  palette: null,
  navPreset: "thrivima" as AppPrefs["navPreset"],
  themePreference: "dark",
  units: "mm",
  ambientOcclusion: true,
  setTheme: noop,
  setNavPreset: noop,
  setThemePreference: noop,
  setUnits: noop,
  setAmbientOcclusion: noop,
};

const header = (guest: boolean, current: "documents" | "learn") =>
  renderToStaticMarkup(createElement(GuestSession.Provider, { value: guest }, createElement(TopBar, { prefs, current })));

describe("TopBar", () => {
  it.each(["documents", "learn"] as const)("offers a guest the Sign in action on %s", (page) => {
    expect(header(true, page)).toContain("Sign in");
  });

  it("omits guest and cloud controls in plain local mode", () => {
    const html = header(false, "documents");
    expect(html).not.toContain('aria-label="Feedback"');
    expect(html).not.toContain("Sign in");
  });
});
