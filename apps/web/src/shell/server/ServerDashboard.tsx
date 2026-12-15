/** Server mode's home page: the documents this account can open (plan W4). */
import { cloud } from "../../cloud/registry";
import { useMemo } from "react";
import type { Me } from "../../api/types";
import { useFirstRun } from "../home/FirstRun";
import { Home } from "../home/Home";
import { serverSource } from "../home/sources";
import type { AppPrefs } from "../prefs";
import { ServerHeader } from "./ServerHeader";

export function ServerDashboard({ me, go, prefs, onSignOut }: { me: Me; go: (p: string) => void; prefs: AppPrefs; onSignOut: () => void }) {
  const source = useMemo(() => serverSource(me), [me]);
  // SH-17: a new account gets the same welcome as local mode.
  const welcome = useFirstRun(source, go, prefs);
  const DashboardBanners = cloud.DashboardBanners;
  return (
    <Home
      source={source}
      go={go}
      header={
        <>
          <ServerHeader me={me} current="documents" go={go} prefs={prefs} onSignOut={onSignOut} onReplayWelcome={welcome.replay} />
          {DashboardBanners && <DashboardBanners go={go} account={{ name: me.user.name, email: me.user.email }} />}
        </>
      }
      overlay={welcome.overlay}
    />
  );
}
