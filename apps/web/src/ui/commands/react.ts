import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { getKeymap, subscribeKeymap, type Keymap } from "./keymap";
import { isEnabled, registry } from "./registry";
import { getSuggestions, type RankedSuggestion } from "./suggest";
import type { Command, CommandContext, Scope } from "./types";

/**
 * Registers `commands` in `scope` while the component is mounted. Commands
 * always run the latest render's closures; `deps` only says when the list,
 * labels or enabled states changed, so menus and header buttons re-render.
 * Keep `deps` coarse: a sketch drag must not re-render the header.
 */
export function useCommands(scope: Scope, commands: Command[], deps: unknown[]): void {
  const latest = useRef(commands);
  useLayoutEffect(() => {
    latest.current = commands;
  });
  useEffect(() => registry.register(scope, () => latest.current), [scope]);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    registry.notify();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** The effective commands, one per id, innermost definition first (palette, menus, shortcut sheet). */
export function useCommandList(filter?: (c: Command) => boolean): Command[] {
  const version = useSyncExternalStore(registry.subscribe, registry.getVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => registry.list(filter), [version, filter]);
}

/** Whether `runCommand(id)` would run something now; for buttons that mirror a command. */
export function useCommandEnabled(id: string): boolean {
  useSyncExternalStore(registry.subscribe, registry.getVersion);
  const c = registry.resolve(id);
  return !!c && isEnabled(c);
}

/**
 * The top `limit` suggestions for `ctx` among the commands registered in
 * `scope` and the scopes outside it (UX-C): applicable, enabled, scoring above
 * 0, best first. Recomputed when the registry changes or `ctx` changes
 * identity, so memoise `ctx`. Context menus, which build their items when they
 * open, call `getSuggestions` instead.
 */
export function useSuggestions(scope: Scope, ctx: CommandContext, limit = 3): RankedSuggestion[] {
  const version = useSyncExternalStore(registry.subscribe, registry.getVersion);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => getSuggestions(scope, ctx, limit), [version, scope, ctx, limit]);
}

/**
 * The user's key overrides, re-rendering when they change: for toolbars and
 * tooltips that show a key from their own command objects (`effectiveShortcut`).
 */
export function useKeymap(): Keymap {
  return useSyncExternalStore(subscribeKeymap, getKeymap, getKeymap);
}
