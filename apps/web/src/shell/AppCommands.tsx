/**
 * What every page shares, mounted once by App: the app-scope commands (C4,
 * UX-D), so Ctrl+K, "?" and Preferences work on dashboards, Learn, Team and
 * documents alike, and the overlays they open. The palette, the shortcuts
 * sheet and Preferences load on first use: none is part of the first screen.
 */
import { themeLabel } from "./themeLabel";
import { phrase, t as tr } from "../i18n";
import { CircleHelp, Command as CommandIcon, Contrast, GraduationCap, ImageDown, Keyboard, LayoutGrid, Monitor, Moon, Mouse, Palette, Ruler, Settings2, Sparkles, Sun, SunMoon } from "lucide-react";
import { lazy, Suspense, useEffect, useState } from "react";
import { openHelp } from "../learn/help";
import { toast, useCommands, usePhone } from "../ui";
import { part } from "../ui/lib/parts";
import { getActiveViewport } from "../viewport/active";
import { NAV_PRESETS, type NavPreset } from "../viewport/navPresets";
import { download, renderFileName } from "../viewport/renderImage";
import type { ShellCommand } from "./commandMeta";
import { closePalette, preloadPalette, togglePalette, usePaletteState } from "./palette/state";
import { useBackCloses } from "./phone/back";
import { type AppPrefs, THEME_OPTIONS, type ThemePreference } from "./prefs";

const CommandPalette = lazy(() => import("./palette/CommandPalette"));
const ShortcutSheet = lazy(() => import("./ShortcutSheet"));
// A plain lazy() would take the whole page down with it where the internet is gone at the first tap.
const Preferences = lazy(part(() => import("./Preferences"), { ahead: true }));
/** Tapped without internet: it opens by itself when it's back. */
function OnItsWay() {
  useEffect(() => {
    if (!navigator.onLine) toast({ title: phrase("Waiting for the internet") });
  }, []);
  return null;
}

const THEME_ICON: Record<ThemePreference, typeof Moon> = { dark: Moon, light: Sun, system: Monitor, google: Palette, pink: Palette, blue: Palette, yellow: Palette, purple: Palette, orange: Palette };

/** Sets the mouse preset and says what it does, so a choice in a menu is confirmed (usability R1). */
export function chooseNavPreset(prefs: AppPrefs, id: NavPreset): void {
  const p = NAV_PRESETS.find((x) => x.id === id);
  prefs.setNavPreset(id);
  if (p && id !== prefs.navPreset) toast({ title: tr("cmd.mouseNav", { name: phrase(p.label) }), description: p.hint });
}

/**
 * Render PNG: the 3D view the user last worked in (Component or Assembly), in its materials and from its camera, at
 * twice the screen's pixels and without the grid, triad or view cube, saved as `<document>-<tab>-<date>-<time>.png`.
 */
export async function renderPng(o: { transparent?: boolean; scale?: number } = {}): Promise<void> {
  const v = getActiveViewport();
  if (!v?.renderImage) {
    toast({ title: "Nothing to render", description: "Open a Component or an Assembly first." });
    return;
  }
  try {
    const shot = await v.renderImage({ transparent: !!o.transparent, scale: o.scale });
    const name = renderFileName(document.title);
    download(shot.blob, name);
    toast({ title: "Render saved", description: `${name} · ${shot.width} × ${shot.height} px${o.transparent ? ", transparent background" : ""}` });
  } catch (e) {
    toast({ title: "The render failed", description: e instanceof Error ? e.message : String(e) });
  }
}

const RENDER_PARAMS = {
  type: "object",
  properties: {
    transparent: { type: "boolean", description: "Transparent background instead of the theme's." },
    scale: { type: "number", minimum: 1, maximum: 4, description: "Pixels per screen pixel; default 2." },
  },
} as const;

export function AppCommands({ prefs, go }: { prefs: AppPrefs; go: (path: string) => void }) {
  const palette = usePaletteState();
  // Here and not in the palette, whose code may still be coming: the ⋯ panel it opens from hands it the entry Back needs.
  useBackCloses(usePhone() && palette.open, closePalette);
  // Mounted on first open and kept, so they close with their animation and hand focus back.
  const [sheet, setSheet] = useState<boolean | null>(null);
  const [prefsOpen, setPrefsOpen] = useState<boolean | null>(null);

  // The palette's code arrives while the app is idle, so the first Ctrl+K opens at once.
  useEffect(() => {
    const t = setTimeout(() => void preloadPalette().catch(() => undefined), 2500);
    return () => clearTimeout(t);
  }, []);

  const nextTheme: ThemePreference = prefs.theme === "dark" ? "light" : "dark";
  const commands: ShellCommand[] = [
    {
      id: "app.palette",
      label: "Command palette",
      group: "navigate",
      icon: CommandIcon,
      shortcut: "Mod+K",
      allowInInput: true,
      description: "Find any tool, panel, document or help topic and run it.",
      run: togglePalette,
    },
    {
      id: "app.shortcuts",
      label: "Keyboard shortcuts",
      group: "help",
      icon: Keyboard,
      shortcut: "?",
      keywords: ["keys", "hotkeys", "cheat sheet"],
      description: "Show every shortcut that works right now.",
      run: () => setSheet(true),
    },
    {
      id: "app.preferences",
      label: "Preferences…",
      group: "settings",
      icon: Settings2,
      shortcut: "Mod+,",
      keywords: ["settings", "options", "theme", "units", "mouse"],
      description: "Theme, mouse navigation, units and display quality.",
      run: () => setPrefsOpen(true),
    },
    {
      id: "nav.documents",
      label: "Go to documents",
      group: "navigate",
      icon: LayoutGrid,
      keywords: ["home", "dashboard", "all documents"],
      description: "Open the list of your documents.",
      run: () => go(""),
    },
    {
      // Pages without a tool of their own (dashboards, Learn, Team): F1 opens Learn. A document overrides it.
      id: "app.help",
      label: "Help",
      group: "help",
      icon: CircleHelp,
      shortcut: "F1",
      allowInInput: true,
      description: "Open Learn: guides, lessons and a page for every tool.",
      run: () => openHelp(""),
    },
    {
      // Found from anywhere (UX-D); the Component's own registration replaces this one while a Component is open.
      id: "panel.assistant",
      label: "Assistant",
      group: "panel",
      icon: Sparkles,
      keywords: ["ai", "chat", "ask", "help", "copilot"],
      description: "Chat with the assistant about your model; its changes are steps you can undo.",
      enabled: () => false,
      disabledReason: () => "Open a Component tab to use the assistant",
      run: () => undefined,
    },
    {
      id: "nav.learn",
      label: "Open Learn",
      group: "help",
      icon: GraduationCap,
      keywords: ["tutorial", "lessons", "guides", "help"],
      description: "Guides, interactive lessons and a page for every tool.",
      run: () => go("learn"),
    },
    {
      id: "theme.cycle",
      // Built from translated pieces (i18n): the joined sentence would match no phrase.
      label: tr("cmd.switchTheme", { name: themeLabel(nextTheme === "light" ? "light" : "dark") }),
      group: "settings",
      icon: SunMoon,
      keywords: ["theme", "dark", "light", "appearance", "colour", "color"],
      description: "Swap between the dark and the light theme.",
      run: () => prefs.setThemePreference(nextTheme),
    },
    ...THEME_OPTIONS.map(
      (o): ShellCommand => ({
        id: `theme.${o.id}`,
        label: tr("cmd.theme", { name: themeLabel(o.id) }),
        group: "settings",
        icon: THEME_ICON[o.id],
        keywords: ["theme", "appearance"],
        description: o.id === "system" ? "Follow the light or dark setting of this computer." : tr("cmd.useTheme", { name: themeLabel(o.id) }),
        enabled: () => prefs.themePreference !== o.id,
        disabledReason: () => "This theme is on",
        run: () => prefs.setThemePreference(o.id),
      }),
    ),
    ...(["mm", "in"] as const).map(
      (u): ShellCommand => ({
        id: `prefs.units.${u}`,
        label: u === "mm" ? "Units: millimetres" : "Units: inches",
        group: "settings",
        icon: Ruler,
        keywords: ["units", "metric", "imperial", u],
        description: u === "mm" ? tr("cmd.unitsMm") : tr("cmd.unitsIn"),
        enabled: () => prefs.units !== u,
        disabledReason: () => "These units are on",
        run: () => prefs.setUnits(u),
      }),
    ),
    {
      id: "prefs.ambientOcclusion",
      label: prefs.ambientOcclusion ? "Turn ambient occlusion off" : "Turn ambient occlusion on",
      group: "settings",
      icon: Contrast,
      keywords: ["ao", "shading", "quality", "display"],
      description: "Soft shading in corners and creases while the view is still.",
      params: { type: "object", properties: { on: { type: "boolean", description: "On or off; without it, it toggles." } } },
      run: (args) => {
        const on = (args as { on?: unknown } | undefined)?.on;
        prefs.setAmbientOcclusion(typeof on === "boolean" ? on : !prefs.ambientOcclusion);
      },
    },
    ...[false, true].map(
      (transparent): ShellCommand => ({
        id: transparent ? "view.renderPngTransparent" : "view.renderPng",
        label: transparent ? "Render PNG (transparent background)" : "Render PNG",
        group: "export",
        icon: ImageDown,
        keywords: ["render", "image", "picture", "photo", "screenshot", "png", "export", "customer", "hi-res", ...(transparent ? ["alpha", "transparent", "cut out"] : [])],
        description: transparent
          ? "Save the 3D view as a high-resolution PNG on a transparent background, ready to drop into a slide or a page."
          : "Save the 3D view as a high-resolution PNG: twice the screen's pixels, the parts in their materials, the current camera, no grid or orientation gyro.",
        params: RENDER_PARAMS,
        enabled: () => !!getActiveViewport()?.renderImage,
        disabledReason: () => "Open a Component or an Assembly to render its view",
        run: (args) => {
          const a = (args ?? {}) as { transparent?: unknown; scale?: unknown };
          void renderPng({ transparent: typeof a.transparent === "boolean" ? a.transparent : transparent, scale: typeof a.scale === "number" ? a.scale : undefined });
        },
      }),
    ),
    ...NAV_PRESETS.map(
      (n): ShellCommand => ({
        id: `nav.preset.${n.id}`,
        label: tr("cmd.mouseNav", { name: phrase(n.label) }),
        group: "settings",
        icon: Mouse,
        keywords: ["mouse", "orbit", "pan", "navigation", n.label],
        description: n.hint,
        enabled: () => prefs.navPreset !== n.id,
        disabledReason: () => "This preset is on",
        run: () => chooseNavPreset(prefs, n.id),
      }),
    ),
  ];
  useCommands("app", commands, [prefs.theme, prefs.themePreference, prefs.navPreset, prefs.units, prefs.ambientOcclusion]);

  return (
    <Suspense fallback={null}>
      {palette.open && <CommandPalette />}
      {sheet != null && <ShortcutSheet open={sheet} onOpenChange={setSheet} />}
      <Suspense fallback={<OnItsWay />}>{prefsOpen != null && <Preferences open={prefsOpen} onOpenChange={setPrefsOpen} prefs={prefs} />}</Suspense>
    </Suspense>
  );
}
