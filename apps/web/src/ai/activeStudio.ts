/**
 * The Component whose Assistant panel is up: its StudioApi, for code
 * outside the tab that drives the same validated tools (the guest tour builds
 * its desk organizer with them, feature by feature, as the Assistant would).
 */
import type { StudioApi } from "./tools";

let current: StudioApi | null = null;
const listeners = new Set<() => void>();

export function setActiveStudio(api: StudioApi | null): void {
  current = api;
  for (const f of listeners) f();
}
/** Clears it only if `api` is still the one registered (a newer Component may have taken over). */
export function clearActiveStudio(api: StudioApi): void {
  if (current === api) setActiveStudio(null);
}
export const activeStudio = (): StudioApi | null => current;
export function subscribeActiveStudio(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}
