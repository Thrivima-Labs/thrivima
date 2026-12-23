import { useSyncExternalStore } from "react";
import { phrase } from "../i18n";
import { Logo } from "../ui";
import { partsHeldUp, watchLine } from "../ui/lib/parts";

/**
 * The loading screen, centred in whatever it fills: the window while the app
 * starts, the tab area while a document opens. It repeats the static splash
 * in index.html, which shows before any JS runs, so React taking over moves
 * nothing; only the stage text changes ("Loading geometry kernel…"). A page that
 * waits for the internet says so, and goes on by itself (ui/lib/parts.ts).
 */
export function Splash({ stage }: { stage: string }) {
  const held = useSyncExternalStore(watchLine, partsHeldUp, () => false);
  return (
    <div className="sh-splash" role="status">
      <div className="sh-splash-mark">
        <Logo />
        <span>{phrase("Thrivima")}</span>
      </div>
      <p className="sh-splash-stage">{phrase(held ? "Waiting for the internet" : stage)}</p>
    </div>
  );
}
