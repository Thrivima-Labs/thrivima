import { cloud } from "../../cloud/registry";
import { useI18n } from "../../i18n";
import { AccountMenu } from "../AccountMenu";
import { AppHeader, Brand, HeaderSearch, HelpMenu, ShellNav } from "../AppHeader";
import { openPalette } from "../palette/state";
import { GuestSignIn, useGuestSession } from "../guest";
import type { AppPrefs } from "../prefs";

/** The header of the documents list and Learn when there is no account (local mode, plan W4). */
export function TopBar({ prefs, current, onReplayWelcome }: { prefs: AppPrefs; current: "documents" | "learn"; onReplayWelcome?: () => void }) {
  const { t } = useI18n();
  const guest = useGuestSession();
  const GuestExtras = cloud.GuestTopBarExtras;
  return (
    <AppHeader
      start={
        <>
          <Brand wordmark />
          <ShellNav
            items={[
              { label: t("home.documentsNav"), href: "#/", current: current === "documents" },
              { label: t("nav.learn"), href: "#/learn", current: current === "learn" },
            ]}
          />
        </>
      }
      center={<HeaderSearch onOpen={() => openPalette()} placeholder={t("header.searchDocs")} />}
      end={
        <>
          {guest && (
            <>
              {GuestExtras && <GuestExtras />}
              <GuestSignIn />
            </>
          )}
          <HelpMenu onReplayWelcome={onReplayWelcome} />
          <AccountMenu prefs={prefs} user={null} />
        </>
      }
    />
  );
}
