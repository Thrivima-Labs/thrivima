/**
 * The account menu at the header's end (plan W1, SH-16): who is signed in,
 * Preferences, the theme, language and mouse-navigation shortcuts, personal access
 * tokens, Team, and Sign out.
 * Local mode has no account, so the same menu opens from a Preferences
 * button. Every row has its icon (UX-A); the choices sit in submenus whose
 * triggers carry the icons, since a radio row has its dot in that column.
 * The kit's identity row heads it with who is signed in.
 */
import { KeyRound, Languages, LogOut, Monitor, Moon, Mouse, Palette, Settings2, Sun, SunMoon, Users } from "lucide-react";
import { Avatar, IconButton, Menu, type MenuItem, runCommand, usePhone } from "../ui";
import { NAV_PRESETS } from "../viewport/navPresets";
import { chooseNavPreset } from "./AppCommands";
import { LANGUAGES, languageLabel, useI18n } from "../i18n";
import { type AppPrefs, THEME_OPTIONS } from "./prefs";
import { themeLabel } from "./themeLabel";
import { navigateHash } from "./router";

export interface AccountUser {
  name: string;
  email?: string;
}

export interface AccountMenuProps {
  prefs: AppPrefs;
  /** The signed-in user; null in local mode. */
  user: AccountUser | null;
  onTeam?: () => void;
  onSignOut?: () => void;
}

const THEME_ICON: Record<string, typeof Moon> = { dark: Moon, light: Sun, system: Monitor, google: Palette, pink: Palette, blue: Palette, yellow: Palette, purple: Palette, orange: Palette };

export function AccountMenu({ prefs, user, onTeam, onSignOut }: AccountMenuProps) {
  const { t, language, setLanguage } = useI18n();
  const phone = usePhone();
  const items = (): MenuItem[] => [
    // Who is signed in: the avatar, the name, and the email on its own line, cut short rather than wrapped (R1 critic).
    ...(user ? [{ kind: "header" as const, title: user.name, subtitle: user.email, leading: <Avatar name={user.name} size={32} /> }, { kind: "separator" as const }] : []),
    { label: t("account.preferences"), icon: Settings2, shortcut: "Mod+,", onSelect: () => void runCommand("app.preferences") },
    {
      kind: "submenu",
      id: "theme",
      label: t("account.theme"),
      icon: THEME_ICON[prefs.themePreference] ?? SunMoon,
      items: THEME_OPTIONS.map(
        (o): MenuItem => ({ kind: "radio", group: "theme", value: o.id, label: themeLabel(o.id), checked: prefs.themePreference === o.id, onSelect: () => prefs.setThemePreference(o.id) }),
      ),
    },
    {
      kind: "submenu",
      id: "language",
      label: t("language.label"),
      icon: Languages,
      items: LANGUAGES.map(
        (l): MenuItem => ({ kind: "radio", group: "language", value: l.code, label: languageLabel(l), checked: language === l.code, onSelect: () => void setLanguage(l.code) }),
      ),
    },
    // A phone has no mouse to set up.
    ...(phone
      ? []
      : [
          {
            kind: "submenu" as const,
            id: "mouse",
            label: t("account.mouse"),
            icon: Mouse,
            items: NAV_PRESETS.map(
              (p): MenuItem => ({ kind: "radio", group: "nav", value: p.id, label: p.label, checked: prefs.navPreset === p.id, onSelect: () => chooseNavPreset(prefs, p.id) }),
            ),
          },
        ]),
    // Tokens belong to an account: local mode shows the row, disabled with the reason (plan §5.5).
    // The reason is a tooltip, which a finger can't open: a phone leaves the row out.
    ...(phone && !user
      ? []
      : [
          { kind: "separator" as const },
          user
            ? {
                label: t("account.tokens"),
                icon: KeyRound,
                onSelect: () => {
                  if (!runCommand("account.tokens")) navigateHash("account/tokens");
                },
              }
            : { label: t("account.tokens"), icon: KeyRound, disabled: true, disabledReason: t("common.needsServer"), onSelect: () => {} },
        ]),
    ...(onTeam ? [{ label: t("account.team"), icon: Users, onSelect: onTeam }] : []),
    ...(onSignOut ? [{ kind: "separator" as const }, { label: t("account.signOut"), icon: LogOut, onSelect: onSignOut }] : []),
  ];
  const trigger = user ? (
    // A no-op click makes Avatar a button; the menu opens on pointer-down and keys.
    <Avatar name={user.name} size={28} title={t("account.avatarTitle", { name: user.name })} aria-label={t("account.label")} onClick={() => {}} className="sh-account" />
  ) : (
    <IconButton label={t("account.prefsButton")} icon={Settings2} />
  );
  return <Menu trigger={trigger} items={items} align="end" label={user ? t("account.label") : t("account.prefsButton")} />;
}
