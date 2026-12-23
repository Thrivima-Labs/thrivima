import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery, usePhone } from "../ui/lib/media";
import { NAV_PRESETS, type NavPreset } from "../viewport/navPresets";

export type Theme = "dark" | "light";
/** Tinted light themes: Paper with tinted surfaces and accent (tokens.css, `data-palette`). */
export type Palette = "google" | "pink" | "blue" | "yellow" | "purple" | "orange";
export const PALETTES: readonly Palette[] = ["google", "pink", "blue", "yellow", "purple", "orange"];
const isPalette = (v: unknown): v is Palette => PALETTES.includes(v as Palette);
/** D-22: Graphite (dark, the default), Paper (light), System (follows the OS), or a tinted light theme. */
export type ThemePreference = Theme | "system" | Palette;

/**
 * Preferences live in localStorage as JSON under `graphicad.pref.<name>`.
 * index.html reads the theme keys before any JS runs, so the first paint is
 * already themed, and the visual harness writes them: keep the keys and their
 * values ("dark", "light", "system", and the palette names) as they are.
 */
export const prefKey = (name: string) => `graphicad.pref.${name}`;

function read<T>(name: string, fallback: T, valid: (v: unknown) => v is T): T {
  try {
    const raw = localStorage.getItem(prefKey(name));
    const v: unknown = raw ? JSON.parse(raw) : undefined;
    return valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

function write(name: string, v: unknown) {
  try {
    localStorage.setItem(prefKey(name), JSON.stringify(v));
  } catch {
    // Private windows and blocked storage: the choice lasts for this visit only.
  }
}

const isThemePreference = (v: unknown): v is ThemePreference => v === "dark" || v === "light" || v === "system" || isPalette(v);
const isNavPreset = (v: unknown): v is NavPreset => NAV_PRESETS.some((p) => p.id === v);
const isUnits = (v: unknown): v is Units => v === "mm" || v === "in";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

/** Display units for lengths (C8 formatLength): what new documents start with and how measurements read. */
export type Units = "mm" | "in";

/**
 * Preferences other areas read outside React (the viewport's ambient
 * occlusion, measurements' units). Each change also fires `PREFS_EVENT` on
 * window, so a renderer can follow without a re-render.
 */
export const PREFS_EVENT = "graphicad:prefs";
export function readUnitsPref(): Units {
  return read("units", "mm", isUnits);
}
export function readAmbientOcclusionPref(): boolean {
  return read("ao", true, isBool);
}

/**
 * The theme this person chose, or null: then a phone shows its own setting, which is what every other app on it does and
 * what can be read in the sun, and a computer shows Graphite. The app used to store Graphite for everyone, chosen or
 * not, so "dark" counts only with the mark beside it. index.html decides the same before the first paint.
 */
export function chosenTheme(): ThemePreference | null {
  const v = read<ThemePreference | null>("theme", null, isThemePreference);
  return v === "dark" && !read("themeChosen", false, isBool) ? null : v;
}

export interface AppPrefs {
  /** The theme on screen: the preference, with System resolved; a tinted theme is "light". */
  theme: Theme;
  /** The tint over Paper, or null for Graphite and Paper. */
  palette: Palette | null;
  navPreset: NavPreset;
  /** Shows `t` and remembers it. */
  setTheme: (t: Theme) => void;
  setNavPreset: (p: NavPreset) => void;
  /** What the user chose; "system" follows prefers-color-scheme. */
  themePreference: ThemePreference;
  setThemePreference: (t: ThemePreference) => void;
  units: Units;
  setUnits: (u: Units) => void;
  /** Soft shading in corners while the view is still (S1 reads it with readAmbientOcclusionPref). */
  ambientOcclusion: boolean;
  setAmbientOcclusion: (on: boolean) => void;
}

export function usePrefs(): AppPrefs {
  const [chosen, setThemePreference] = useState(chosenTheme);
  const phone = usePhone();
  const themePreference: ThemePreference = chosen ?? (phone ? "system" : "dark");
  const [navPreset, setNavPreset] = useState<NavPreset>(() => read("nav", "graphicad", isNavPreset));
  const [units, setUnits] = useState<Units>(readUnitsPref);
  const [ambientOcclusion, setAmbientOcclusion] = useState<boolean>(readAmbientOcclusionPref);
  const prefersLight = useMediaQuery("(prefers-color-scheme: light)");
  const palette: Palette | null = isPalette(themePreference) ? themePreference : null;
  const theme: Theme = palette ? "light" : themePreference === "system" ? (prefersLight ? "light" : "dark") : (themePreference as Theme);
  // Before paint, so a theme change never shows a frame in the old colours.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    if (palette) root.dataset.palette = palette;
    else delete root.dataset.palette;
  }, [theme, palette]);
  useEffect(() => {
    if (!chosen) return;
    write("theme", chosen);
    write("themeChosen", true);
  }, [chosen]);
  useEffect(() => write("nav", navPreset), [navPreset]);
  const first = useRef(true);
  useEffect(() => {
    write("units", units);
    write("ao", ambientOcclusion);
    if (first.current) {
      first.current = false;
      return;
    }
    window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: { units, ambientOcclusion } }));
  }, [units, ambientOcclusion]);
  // A new object only when a preference changed, so `prefs` is a stable prop.
  return useMemo(
    () => ({ theme, palette, navPreset, setTheme: setThemePreference, setNavPreset, themePreference, setThemePreference, units, setUnits, ambientOcclusion, setAmbientOcclusion }),
    [theme, palette, navPreset, themePreference, units, ambientOcclusion],
  );
}

export const THEME_OPTIONS: { id: ThemePreference; label: string }[] = [
  { id: "dark", label: "Graphite (dark)" },
  { id: "light", label: "Paper (light)" },
  { id: "google", label: "Google (light)" },
  { id: "pink", label: "Pink (light)" },
  { id: "blue", label: "Blue (light)" },
  { id: "yellow", label: "Yellow (light)" },
  { id: "purple", label: "Purple (light)" },
  { id: "orange", label: "Orange (light)" },
  { id: "system", label: "Same as system" },
];

/** D-21: "Which CAD are you coming from?" picks the mouse preset that feels like home. */
export const COMING_FROM: { id: string; label: string; preset: NavPreset }[] = [
  { id: "none", label: "None, I'm new to CAD", preset: "graphicad" },
  { id: "onshape", label: "Onshape", preset: "onshape" },
  { id: "solidworks", label: "SolidWorks", preset: "solidworks" },
  { id: "fusion", label: "Fusion", preset: "fusion" },
  { id: "creo", label: "Creo", preset: "creo" },
  { id: "inventor", label: "Inventor", preset: "inventor" },
  { id: "other", label: "Another CAD", preset: "graphicad" },
];
