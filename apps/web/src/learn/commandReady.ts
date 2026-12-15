/** Whether a registered command can run now, for help that points at commands other areas own. */
import { registry } from "../ui/commands";

export function commandReady(id: string): boolean {
  const c = registry.resolve(id);
  if (!c) return false;
  try {
    return c.enabled ? c.enabled() : true;
  } catch {
    // Another area's check that throws counts as off, rather than breaking the caller.
    return false;
  }
}

/** Why `id` cannot run now: the command's own reason, `fallback` when it is not registered. */
export function commandBlockedReason(id: string, fallback: string): string | null {
  const c = registry.resolve(id);
  if (!c) return fallback;
  if (commandReady(id)) return null;
  try {
    return c.disabledReason?.() ?? fallback;
  } catch {
    return fallback;
  }
}
