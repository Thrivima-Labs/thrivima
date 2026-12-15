import { type MessageKey, t } from "../i18n";
import type { ThemePreference } from "./prefs";

const DARK: readonly ThemePreference[] = ["dark"];

/** The theme's name in the interface language: "Graphite", "System". */
export function themeName(id: ThemePreference, short = false): string {
  if (id === "system") return t(short ? "theme.systemShort" : "theme.system");
  return t(`theme.${id}` as MessageKey);
}

/** The menu's label, which also says whether the theme is dark or light: "Paper (light)". */
export function themeLabel(id: ThemePreference): string {
  if (id === "system") return themeName(id);
  return t("theme.withTag", { name: themeName(id), tag: t(DARK.includes(id) ? "theme.darkTag" : "theme.lightTag").toLowerCase() });
}
