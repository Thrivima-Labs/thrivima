/** Local mode's home page: documents kept in this browser (plan W4). */
import { HardDrive } from "lucide-react";
import { useMemo } from "react";
import { Icon } from "../../ui";
import { useFirstRun } from "../home/FirstRun";
import { Home } from "../home/Home";
import { localSource } from "../home/sources";
import { useI18n } from "../../i18n";
import { useGuestKernel, useGuestSession } from "../guest";
import type { AppPrefs } from "../prefs";
import { TopBar } from "./TopBar";

export function LocalDashboard({ go, prefs }: { go: (p: string) => void; prefs: AppPrefs }) {
  const { t } = useI18n();
  const source = useMemo(localSource, []);
  const welcome = useFirstRun(source, go, prefs);
  const guest = useGuestSession();
  const guestKernel = useGuestKernel(guest);
  return (
    <Home
      source={source}
      go={go}
      header={<TopBar prefs={prefs} current="documents" onReplayWelcome={welcome.replay} />}
      navNote={
        <>
          <Icon icon={HardDrive} size={16} />
          <span>{guest ? (guestKernel ? t("home.guestNoteKernel") : t("home.guestNote")) : t("home.localNote")}</span>
        </>
      }
      overlay={welcome.overlay}
    />
  );
}
