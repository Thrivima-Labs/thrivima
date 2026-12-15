import * as TooltipPrimitive from "@radix-ui/react-tooltip";
import { LucideProvider } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { ConfirmDialogHost } from "./components/ConfirmDialog";
import { ContextMenuHost } from "./components/ContextMenu";
import { TOOLTIP_DELAY, TOOLTIP_SKIP_DELAY, UiProviderContext } from "./components/providerContext";
import { Toaster } from "./components/Toast";
import { ICON_DEFAULTS } from "./icons/defaults";

/**
 * App-wide UI plumbing (plan section 4.4 step 11), mounted in main.tsx around
 * <App/>: tooltip timing, the toast region, and the hosts behind
 * openContextMenuAt() and confirmDialog(). The keyboard dispatcher stays
 * installed separately (main.tsx), so shortcuts work before React renders.
 *
 * Hosts render after the app and portal into <body>, so DOM-order queries
 * such as `getByRole("status").first()` still find the app's own elements.
 */
export function UiProvider({ children }: { children: ReactNode }) {
  useEffect(() => {
    // The gallery's Icon coverage page lists what this records. The branch and
    // its import vanish from production builds.
    if (import.meta.env.DEV) void import("./commands/coverage").then((m) => m.installCoverageRecorder());
  }, []);
  return (
    <UiProviderContext.Provider value={true}>
      {/* Plan section 2.4: 16 px icons with 1.75 px strokes that stay 1.75 px at every size; components size theirs. */}
      <LucideProvider {...ICON_DEFAULTS}>
        <TooltipPrimitive.Provider delayDuration={TOOLTIP_DELAY} skipDelayDuration={TOOLTIP_SKIP_DELAY}>
          {children}
          <Toaster />
          <ContextMenuHost />
          <ConfirmDialogHost />
        </TooltipPrimitive.Provider>
      </LucideProvider>
    </UiProviderContext.Provider>
  );
}
