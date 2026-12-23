/**
 * The header of every signed-in page that is not a document (plan W4):
 * Documents, Learn and Team, the search that opens the palette, the bell and
 * the account menu. One header for the dashboard, Learn and Team, so moving
 * between them changes only the content.
 */
import type { Me } from "../../api/types";
import { cloud } from "../../cloud/registry";
import { NotificationBell } from "../../collab/Notifications";
import { useI18n } from "../../i18n";
import { AccountMenu } from "../AccountMenu";
import { useSimpleView } from "../../ui";
import { AppHeader, Brand, HeaderSearch, HelpMenu, PanelNav, ShellNav, SimplePlace } from "../AppHeader";
import { openPalette } from "../palette/state";
import type { AppPrefs } from "../prefs";

export type ServerPage = "documents" | "learn" | "team" | "account";

export interface ServerHeaderProps {
  me: Me;
  current: ServerPage;
  go: (path: string) => void;
  prefs: AppPrefs;
  onSignOut: () => void;
  /** The home page: Help offers the welcome dialog again. */
  onReplayWelcome?: () => void;
}

export function ServerHeader({ me, current, go, prefs, onSignOut, onReplayWelcome }: ServerHeaderProps) {
  const { t } = useI18n();
  if (useSimpleView())
    return (
      <AppHeader
        start={current === "documents" ? <Brand wordmark /> : <SimplePlace name={current === "learn" ? t("nav.learn") : current === "team" ? t("nav.team") : t("account.label")} />}
        end={null}
        coins
        simple={{ account: { name: me.user.name, email: me.user.email, signOut: onSignOut } }}
      />
    );
  const pages = [
    { label: t("home.documentsNav"), href: "#/", current: current === "documents" },
    { label: t("nav.learn"), href: "#/learn", current: current === "learn" },
    { label: t("nav.team"), href: "#/team", current: current === "team" },
  ];
  return (
    <AppHeader
      coins
      start={
        <>
          <Brand wordmark />
          <ShellNav items={pages}>
            {cloud.ShellNavExtras && <cloud.ShellNavExtras />}
          </ShellNav>
        </>
      }
      center={<HeaderSearch onOpen={() => openPalette()} placeholder={t("header.searchDocs")} />}
      end={
        <>
          <PanelNav items={pages} />
          <NotificationBell go={go} />
          <HelpMenu onReplayWelcome={onReplayWelcome} />
          <AccountMenu prefs={prefs} user={me.user} onTeam={() => go("team")} onSignOut={onSignOut} />
        </>
      }
    />
  );
}
