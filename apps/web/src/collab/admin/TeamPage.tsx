/**
 * Team and admin: the signed-in pages' shared header (S4's ServerHeader, with
 * Documents, Learn and Team, the search that opens the palette, Help, the
 * bell and the account menu) over the settings themselves, which load on
 * first use (TeamSettings.tsx) so the first screen of the app stays small.
 */
import { phrase } from "../../i18n";
import { lazy, Suspense } from "react";
import { api } from "../../api/http";
import type { Me } from "../../api/types";
import type { AppPrefs } from "../../shell/prefs";
import { ServerHeader } from "../../shell/server/ServerHeader";
import { RowSkeletons } from "../bits";

const TeamSettings = lazy(() => import("./TeamSettings"));

/** Without the page's own sign-out (ServerApp passes it), end the session here and start again. */
const signOutHere = () => {
  void api("POST", "/auth/logout")
    .catch(() => undefined)
    .finally(() => {
      location.hash = "#/";
      location.reload();
    });
};

export function TeamPage({ me, go, prefs, onSignOut }: { me: Me; go: (p: string) => void; prefs: AppPrefs; onSignOut?: () => void }) {
  return (
    <div className="dashboard sh-dashboard ad-page">
      <ServerHeader me={me} current="team" go={go} prefs={prefs} onSignOut={onSignOut ?? signOutHere} />
      <Suspense
        fallback={
          <div className="ad-body">
            <nav className="ad-nav" aria-label={phrase("Team settings")} aria-busy="true" />
            <main className="ad-main">
              <RowSkeletons n={6} />
            </main>
          </div>
        }
      >
        <TeamSettings me={me} />
      </Suspense>
    </div>
  );
}
