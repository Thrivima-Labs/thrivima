import { createContext, type ReactNode, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { DockStore } from "./store";
import { loadDockPreference, saveDockPreference } from "./pref";
import { COMPACT_QUERY } from "../lib/media";
import type { DockApi, DockPanelDef } from "./types";

// Pure annotations keep unused dock code out of production builds (the dev gallery imports it).
const DockContext = /* @__PURE__ */ createContext<DockStore | null>(null);

// Read when asked, not once: a desktop window narrowed under 1024 px is compact from then on.
const onCompact = () => typeof window !== "undefined" && !!window.matchMedia?.(COMPACT_QUERY).matches;

/**
 * Holds the dock's panels and open state for everything below it (one per
 * document page). With no `defaultActive` the panel the user last had open is
 * restored, and on a browser that has never chosen, that is the Assistant.
 * Phones and tablets open nothing by themselves (their chat bar is always
 * there so the 3D canvas stays unobstructed) and keep no choice, so a mobile
 * device never changes what a desktop on the same browser opens.
 */
export function DockProvider({ children, defaultActive }: { children: ReactNode; defaultActive?: string | null }) {
  const hostId = useId();
  const [store] = useState(() => {
    const remembered = defaultActive === undefined;
    return new DockStore(
      remembered ? (onCompact() ? null : loadDockPreference()) : defaultActive,
      `dock-host-${hostId.replace(/[^a-zA-Z0-9_-]/g, "")}`,
      remembered
        ? (active) => {
            if (!onCompact()) saveDockPreference(active);
          }
        : undefined,
    );
  });
  return <DockContext.Provider value={store}>{children}</DockContext.Provider>;
}

/** The provider's store, or null outside one. For DockRail, DockHost and tests. */
export function useDockStore(): DockStore | null {
  return useContext(DockContext);
}

const noSubscribe = () => () => {};
const zero = () => 0;

/** Re-renders the caller whenever panels, badges or the open panel change. */
export function useDockVersion(store: DockStore | null): number {
  return useSyncExternalStore(store?.subscribe ?? noSubscribe, store?.getVersion ?? zero, store?.getVersion ?? zero);
}

/**
 * Registers a panel while the caller is mounted. `render`, `badge` and
 * `actions` always run the latest render's closures; `deps` says when their
 * output changed, so the rail and the open panel re-render (like useCommands).
 * `null` registers nothing, for a panel that only exists in some modes; hooks
 * cannot be called conditionally. Outside a DockProvider it does nothing.
 */
export function useDockPanel(def: DockPanelDef | null, deps: unknown[]): void {
  const store = useContext(DockContext);
  const latest = useRef(def);
  useLayoutEffect(() => {
    latest.current = def;
  });
  const id = def?.id ?? null;
  // Layout effect: the rail button appears in the same frame as the panel's owner.
  // A def that turns null changes `id`, so it is unregistered before `latest` is cleared.
  useLayoutEffect(() => (id == null ? undefined : store?.register(id, () => latest.current!)), [store, id]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (id != null) store?.notify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** Open, close and toggle panels; `active` is the panel shown now. Inert outside a DockProvider. */
export function useDock(): DockApi {
  const store = useContext(DockContext);
  const version = useDockVersion(store);
  return useMemo<DockApi>(
    () => ({
      active: store?.active ?? null,
      open: (id) => store?.open(id),
      close: () => store?.close(),
      toggle: (id) => store?.toggle(id),
    }),
    // `version` stands for the store's mutable state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [store, version],
  );
}
