import { cloud } from "../../cloud/registry";
import { useI18n } from "../../i18n";
import { AccountMenu } from "../AccountMenu";
import { usePhone, useSimpleView } from "../../ui";
import { AppHeader, Brand, HeaderSearch, HelpMenu, PanelNav, ShellNav, SimplePlace } from "../AppHeader";
import { openPalette } from "../palette/state";
import { GuestSignIn, useGuestSession } from "../guest";
import type { AppPrefs } from "../prefs";

/** The header of the documents list and Learn when there is no account (local mode, plan W4). */
export function TopBar({ prefs, current, onReplayWelcome }: { prefs: AppPrefs; current: "documents" | "learn"; onReplayWelcome?: () => void }) {
  const { t } = useI18n();
  const guest = useGuestSession();
  const GuestExtras = cloud.GuestTopBarExtras;
  const home = current === "documents";
  const phone = usePhone();
  if (useSimpleView()) return <AppHeader start={home ? <Brand wordmark /> : <SimplePlace name={t("nav.learn")} />} end={null} coins={guest} simple={{ guest, signIn: guest && home }} />;
  const pages = [
    { label: t("home.documentsNav"), href: "#/", current: home },
    { label: t("nav.learn"), href: "#/learn", current: current === "learn" },
  ];
  return (
    <AppHeader
      coins={guest}
      signIn={guest}
      start={
        <>
          <Brand wordmark />
          <ShellNav items={pages} />
        </>
      }
      center={<HeaderSearch onOpen={() => openPalette()} placeholder={t("header.searchDocs")} />}
      end={
        <>
          <PanelNav items={pages} />
          {guest && (
            <>
              {GuestExtras && <GuestExtras />}
              {!phone && <GuestSignIn />}
            </>
          )}
          <HelpMenu onReplayWelcome={onReplayWelcome} />
          <AccountMenu prefs={prefs} user={null} />
        </>
      }
    />
  );
}
