import { createContext } from "react";

/**
 * True below UiProvider. Components that need one of its providers (tooltips)
 * bring their own when it is missing, so they still work in isolation, e.g. in
 * a second React root.
 */
export const UiProviderContext = createContext(false);

/** Plan section 2.5: tooltips open after 400 ms, and after 100 ms when moving between triggers. */
export const TOOLTIP_DELAY = 400;
export const TOOLTIP_SKIP_DELAY = 100;
