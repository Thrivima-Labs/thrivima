/** R7-I: open a Component and its Manufacturability panel from elsewhere (the release dialog, the BOM roll-up). */
import { runCommand } from "../../ui";

/** The panel's command registers once the tab has mounted, so it is retried for about a second. */
export function openDfmPanel(tabId: string, parts?: string[]): void {
  runCommand(`tab.open.${tabId}`);
  let tries = 0;
  const attempt = () => {
    if (runCommand("panel.dfm", parts?.length ? { parts } : undefined) || ++tries > 60) return;
    requestAnimationFrame(attempt);
  };
  requestAnimationFrame(attempt);
}
