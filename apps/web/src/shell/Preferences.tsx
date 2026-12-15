/**
 * Preferences (plan 4.8 M2 task 6, SH-16, D-21): language, theme, the screen layout, the mouse preset
 * with what each one does and a "coming from" picker, units, and ambient
 * occlusion. Every change applies at once; Done only closes. Opened from the
 * account menu, the palette or Mod+, on any page. Loaded lazily.
 */
import { Monitor, Moon, Sun } from "lucide-react";
import { Button, Dialog, Field, RadioCards, Segmented, Select, Toggle } from "../ui";
import { useOrbitInertia } from "../viewport/inertia";
import { NAV_PRESETS, type NavPreset } from "../viewport/navPresets";
import { chooseNavPreset } from "./AppCommands";
import { KeyboardPrefs } from "./KeyboardPrefs";
import { useLabelPref } from "./labelPrefs";
import { LayoutPreferences } from "./LayoutPreferences";
import { isLanguage, LANGUAGES, languageLabel, useI18n } from "../i18n";
import { type AppPrefs, COMING_FROM, THEME_OPTIONS, type ThemePreference, type Units } from "./prefs";
import { themeName } from "./themeLabel";

const THEME_GLYPH: Partial<Record<ThemePreference, typeof Moon>> = { dark: Moon, light: Sun, system: Monitor };
/** "None, I'm new to CAD" and "Another CAD" are words; the rest are product names, the same in every language. */
const comingFromLabel = (id: string, label: string, t: ReturnType<typeof useI18n>["t"]) => (id === "none" ? t("prefs.comingFrom.none") : id === "other" ? t("prefs.comingFrom.other") : label);

export interface PreferencesProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  prefs: AppPrefs;
}

export default function Preferences({ open, onOpenChange, prefs }: PreferencesProps) {
  const { t, language, setLanguage } = useI18n();
  const [inertia, setInertia] = useOrbitInertia();
  const [treeLabels, setTreeLabels] = useLabelPref("tree");
  const [toolbarLabels, setToolbarLabels] = useLabelPref("toolbar");
  const preset = NAV_PRESETS.find((p) => p.id === prefs.navPreset) ?? NAV_PRESETS[0];
  // The CAD whose preset is on; GraphiCAD's own preset reads as "new to CAD" until the user says otherwise.
  const from = COMING_FROM.find((c) => c.preset === prefs.navPreset)?.id ?? "other";
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("prefs.title")}
      description={t("prefs.description")}
      size={560}
      className="sh-prefs"
      footer={
        <Button variant="primary" onClick={() => onOpenChange(false)}>
          {t("common.done")}
        </Button>
      }
    >
      {/* One field, so no section title above it: "Language" twice read as a stutter. */}
      <section className="sh-prefs-section" aria-label={t("language.label")}>
        <Field label={t("language.label")} hint={t("language.hint")}>
          <Select
            value={language}
            onValueChange={(v) => isLanguage(v) && void setLanguage(v)}
            options={LANGUAGES.map((l) => ({ value: l.code, label: languageLabel(l) }))}
          />
        </Field>
      </section>
      <section className="sh-prefs-section" aria-labelledby="sh-prefs-appearance">
        <h3 id="sh-prefs-appearance" className="sh-prefs-title">
          {t("prefs.appearance")}
        </h3>
        <RadioCards
          label={t("prefs.theme")}
          layout="grid"
          columns={3}
          className="sh-prefs-themes"
          value={prefs.themePreference}
          onValueChange={(v) => prefs.setThemePreference(v as ThemePreference)}
          options={THEME_OPTIONS.map((o) => ({
            value: o.id,
            label: themeName(o.id, true),
            icon: THEME_GLYPH[o.id],
            description: o.id === "system" ? t("theme.followsComputer") : o.id === "dark" ? t("theme.darkTag") : t("theme.lightTag"),
            // The theme's own background and accent, whatever theme is on (tokens.css --swatch-*).
            meta: o.id === "system" ? undefined : <span className="sh-theme-swatch" data-swatch={o.id} aria-hidden="true" />,
          }))}
        />
      </section>
      <LayoutPreferences />
      <section className="sh-prefs-section" aria-labelledby="sh-prefs-mouse">
        <h3 id="sh-prefs-mouse" className="sh-prefs-title">
          {t("prefs.mouseTitle")}
        </h3>
        <Field label={t("prefs.comingFrom")} hint={t("prefs.comingFromHint")}>
          <Select
            value={from}
            onValueChange={(id) => {
              const c = COMING_FROM.find((x) => x.id === id);
              if (c) chooseNavPreset(prefs, c.preset);
            }}
            options={COMING_FROM.map((c) => ({ value: c.id, label: comingFromLabel(c.id, c.label, t) }))}
          />
        </Field>
        <Field label={t("prefs.mouseNav")} hint={preset.hint}>
          <Select value={prefs.navPreset} onValueChange={(id) => chooseNavPreset(prefs, id as NavPreset)} options={NAV_PRESETS.map((p) => ({ value: p.id, label: p.label }))} />
        </Field>
        <Toggle
          checked={inertia}
          onCheckedChange={setInertia}
          label={t("prefs.inertia")}
          description={t("prefs.inertiaHint")}
          labelPosition="start"
        />
      </section>
      <KeyboardPrefs />
      <section className="sh-prefs-section" aria-labelledby="sh-prefs-units">
        <h3 id="sh-prefs-units" className="sh-prefs-title">
          {t("prefs.units")}
        </h3>
        <Field label={t("prefs.lengths")} hint={t("prefs.lengthsHint")}>
          <Segmented
            aria-label={t("prefs.units")}
            value={prefs.units}
            onValueChange={(v) => prefs.setUnits(v as Units)}
            options={[
              { value: "mm", label: t("prefs.mm") },
              { value: "in", label: t("prefs.in") },
            ]}
          />
        </Field>
      </section>
      <section className="sh-prefs-section" aria-labelledby="sh-prefs-display">
        <h3 id="sh-prefs-display" className="sh-prefs-title">
          {t("prefs.display")}
        </h3>
        <Toggle
          checked={prefs.ambientOcclusion}
          onCheckedChange={prefs.setAmbientOcclusion}
          label={t("prefs.ao")}
          description={t("prefs.aoHint")}
          labelPosition="start"
        />
        <Toggle
          checked={treeLabels}
          onCheckedChange={setTreeLabels}
          label={t("prefs.treeLabels")}
          description={t("prefs.treeLabelsHint")}
          labelPosition="start"
        />
        <Toggle
          checked={toolbarLabels}
          onCheckedChange={setToolbarLabels}
          label={t("prefs.toolbarLabels")}
          description={t("prefs.toolbarLabelsHint")}
          labelPosition="start"
        />
      </section>
    </Dialog>
  );
}
