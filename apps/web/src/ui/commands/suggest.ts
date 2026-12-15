/**
 * Tier-1 suggestions (UX-C): deterministic, instant and local. Commands score
 * themselves against what the user is looking at (`suggest(ctx)`), and the
 * best few applicable, enabled ones are offered in context menus, the
 * selection mini-toolbar, the palette and the status bar's "Next step" chip.
 * One registry feeds all of them and the agent catalog. Pure: vitest covers it.
 */
import type { IconComponent } from "../icons/types";
import { isEnabled, registry, type CommandRegistry, type ScopedCommand } from "./registry";
import type { Command, CommandContext, Scope, Suggestion } from "./types";

export interface RankedSuggestion {
  id: string;
  command: Command;
  /** The scope that registered the command. */
  scope: Scope;
  score: number;
  /** The suggestion's own wording when it has one, else the command's label. */
  label: string;
  icon?: IconComponent;
  reason?: string;
  args?: unknown;
  primary: boolean;
}

const complained = new Set<string>();
/** One area's broken predicate must not take every menu down with it. */
function guarded<T>(id: string, what: string, fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (err) {
    if (import.meta.env.DEV && !complained.has(id + what)) {
      complained.add(id + what);
      console.warn(`Command "${id}": ${what} threw`, err);
    }
    return fallback;
  }
}

/** Whether `c` applies to `ctx` (its `when`, true when absent). */
export function applies(c: Command, ctx: CommandContext): boolean {
  return c.when ? guarded(c.id, "when()", () => c.when!(ctx) === true, false) : true;
}

/** A command's suggestion for `ctx`, normalised; null when it does not suggest itself here. */
export function suggestionOf(c: Command, ctx: CommandContext): Suggestion | null {
  if (!c.suggest) return null;
  const raw = guarded(c.id, "suggest()", () => c.suggest!(ctx), null);
  const s: Suggestion | null = typeof raw === "number" ? { score: raw } : (raw ?? null);
  if (!s || !Number.isFinite(s.score) || s.score <= 0) return null;
  return { ...s, score: Math.min(1, s.score) };
}

/**
 * The best `limit` suggestions among `entries`: applicable, enabled and
 * scoring above 0. Ties keep the registry's order (innermost scope first),
 * so a sketch's suggestion beats the Component's at the same score.
 */
export function rankSuggestions(entries: readonly ScopedCommand[], ctx: CommandContext, limit = 3): RankedSuggestion[] {
  const out: RankedSuggestion[] = [];
  for (const { command: c, scope } of entries) {
    const s = suggestionOf(c, ctx);
    if (!s || !applies(c, ctx) || !guarded(c.id, "enabled()", () => isEnabled(c), false)) continue;
    out.push({ id: c.id, command: c, scope, score: s.score, label: s.label || c.label, icon: c.icon, reason: s.reason, args: s.args, primary: !!s.primary });
  }
  // Array.prototype.sort is stable, so equal scores keep the registry's order.
  out.sort((a, b) => b.score - a.score || Number(b.primary) - Number(a.primary));
  return out.slice(0, Math.max(0, limit));
}

/** The top suggestions for `ctx` from commands registered in `scope` and the scopes outside it. */
export function getSuggestions(scope: Scope, ctx: CommandContext, limit = 3, reg: CommandRegistry = registry): RankedSuggestion[] {
  return rankSuggestions(reg.entries(scope), ctx, limit);
}

/**
 * Runs a suggestion with its arguments. The command is looked up again, so the
 * owner's latest closure runs, and nothing happens if it went away or became
 * disabled since the suggestion was shown. Returns whether it ran.
 */
export function runSuggestion(s: Pick<RankedSuggestion, "id" | "scope" | "args">, reg: CommandRegistry = registry): boolean {
  const c = reg.entries(s.scope).find((e) => e.command.id === s.id)?.command;
  if (!c || !isEnabled(c)) return false;
  c.run(s.args);
  return true;
}
