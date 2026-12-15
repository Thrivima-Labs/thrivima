/** The welcome dialog's "Which CAD are you coming from?" (D-21), wired to the mouse preset. */
import { chooseNavPreset } from "../AppCommands";
import { type AppPrefs, COMING_FROM } from "../prefs";

export function useComingFrom(prefs: AppPrefs) {
  return {
    value: COMING_FROM.find((c) => c.preset === prefs.navPreset && c.id !== "other")?.id ?? "none",
    options: COMING_FROM.map((c) => ({ value: c.id, label: c.label })),
    onChange: (id: string) => {
      const c = COMING_FROM.find((x) => x.id === id);
      if (c) chooseNavPreset(prefs, c.preset);
    },
  };
}
