/**
 * Context menus built from the command registry (UX-B, UX-C). Every surface
 * that opens a menu on an object (a face, a tree row, a dimension, a mate, a
 * comment) lists the same three blocks in the same order:
 *
 *   1. "Suggested": at most three commands that suggest themselves for what
 *      was right-clicked (C4 `suggest`);
 *   2. the object's own actions;
 *   3. the generic items: Rename, Copy name, Hide or Show, "How this tool
 *      works", Delete.
 *
 * The builders return plain MenuItem lists for `ContextMenu` or
 * `openContextMenuAt`; vitest covers them in Node.
 */
import { Copy, Eye, EyeOff, LifeBuoy, Pencil, Trash2 } from "lucide-react";
import { isEnabled, registry, type CommandRegistry } from "../commands/registry";
import { applies, getSuggestions, runSuggestion, type RankedSuggestion } from "../commands/suggest";
import type { Command, CommandContext, Scope } from "../commands/types";
import type { MenuActionItem, MenuItem } from "./menuModel";
import { toast } from "./Toast";

/** At most this many suggestions head a context menu (UX-B). */
export const MAX_SUGGESTED = 3;

export interface CommandItemOptions {
  /** Passed to run(). */
  args?: unknown;
  /** Replaces the command's label in this menu. */
  label?: string;
  /** With a context, a command whose `when` does not hold is left out. */
  ctx?: CommandContext;
  danger?: boolean;
  /** The registry to resolve an id in (tests). */
  registry?: CommandRegistry;
}

/**
 * A menu item that runs a command, or null when the command is not registered
 * or does not apply to `ctx`. A command that applies but cannot run now stays
 * in the menu, disabled, with its reason (plan section 2.6).
 */
export function commandItem(command: Command | string, opts: CommandItemOptions = {}): MenuActionItem | null {
  const reg = opts.registry ?? registry;
  const c = typeof command === "string" ? reg.resolve(command) : command;
  if (!c) return null;
  if (opts.ctx && !applies(c, opts.ctx)) return null;
  let enabled = true;
  try {
    enabled = isEnabled(c);
  } catch {
    enabled = false;
  }
  const id = c.id;
  const base = { id, label: opts.label ?? c.label, icon: c.icon, shortcut: c.shortcut, danger: opts.danger ?? c.danger };
  if (!enabled) {
    let reason: string | null = null;
    try {
      reason = c.disabledReason?.() ?? null;
    } catch {
      reason = null;
    }
    return { ...base, disabled: true, disabledReason: reason || "Not available right now", onSelect: () => {} };
  }
  // Resolved again when chosen: the owner's latest closure runs, like a shortcut.
  return { ...base, onSelect: () => void (reg.resolve(id) ?? c).run(opts.args) };
}

/** Menu items for several commands, leaving out the ones that are missing or do not apply. */
export function commandItems(commands: readonly (Command | string)[], opts: CommandItemOptions = {}): MenuActionItem[] {
  return commands.map((c) => commandItem(c, opts)).filter((x): x is MenuActionItem => x != null);
}

/** The "Suggested" block: a heading, up to three suggestions, then a separator. Empty when there is nothing to suggest. */
export function suggestionItems(suggestions: readonly RankedSuggestion[], reg: CommandRegistry = registry): MenuItem[] {
  const top = suggestions.slice(0, MAX_SUGGESTED);
  if (!top.length) return [];
  return [
    { kind: "label", label: "Suggested" },
    ...top.map(
      (s): MenuActionItem => ({
        id: `suggested:${s.id}`,
        label: s.label,
        icon: s.icon,
        shortcut: s.command.shortcut,
        onSelect: () => void runSuggestion(s, reg),
      }),
    ),
    { kind: "separator" },
  ];
}

export interface StandardItemsOptions {
  /** Starts an inline rename (F2). */
  rename?: () => void;
  /** Copies the object's display name. A string is copied as is. */
  copyName?: string | (() => void);
  /** Hide or Show, depending on `hidden`. */
  visibility?: { hidden: boolean; toggle: () => void };
  /** "How this tool works": opens the help topic (C7 openHelp). */
  help?: () => void;
  /** Deletes the object; shown in the danger colour (Delete). */
  remove?: () => void;
  /** Applies to every standard item: a read-only document, say. */
  readOnlyReason?: string | null;
}

/** The generic block in its fixed order: Rename, Copy name, Hide or Show, How this tool works, Delete. */
export function standardItems(o: StandardItemsOptions): MenuItem[] {
  const ro = o.readOnlyReason || null;
  const edit = (item: Omit<MenuActionItem, "disabled" | "disabledReason">): MenuActionItem => (ro ? { ...item, disabled: true, disabledReason: ro } : item);
  const out: MenuItem[] = [];
  if (o.rename) out.push(edit({ id: "std:rename", label: "Rename", icon: Pencil, shortcut: "F2", onSelect: o.rename }));
  if (o.copyName != null) {
    const copy = o.copyName;
    out.push({ id: "std:copy-name", label: "Copy name", icon: Copy, onSelect: typeof copy === "string" ? () => void copyWithToast(copy) : copy });
  }
  if (o.visibility) out.push({ id: "std:visibility", label: o.visibility.hidden ? "Show" : "Hide", icon: o.visibility.hidden ? Eye : EyeOff, onSelect: o.visibility.toggle });
  if (o.help) out.push({ id: "std:help", label: "How this tool works", icon: LifeBuoy, shortcut: "F1", onSelect: o.help });
  if (o.remove) {
    if (out.length) out.push({ kind: "separator" });
    out.push(edit({ id: "std:delete", label: "Delete", icon: Trash2, shortcut: "Delete", danger: true, onSelect: o.remove }));
  }
  return out;
}

export interface ContextMenuSpec {
  /** Suggestions to head the menu: a ready list, or the scope and context to ask the registry with. */
  suggested?: readonly RankedSuggestion[] | { scope: Scope; ctx: CommandContext; limit?: number };
  /** The object's own actions. Nulls and falses are dropped, so conditional items can be inlined. */
  actions?: readonly (MenuItem | null | false | undefined)[];
  /** The generic block: items, or the options for `standardItems`. */
  standard?: readonly (MenuItem | null | false | undefined)[] | StandardItemsOptions;
  /** Leave out own actions that already appear among the suggestions. Default false. */
  dedupe?: boolean;
  registry?: CommandRegistry;
}

/**
 * The whole context menu in UX-B order: Suggested, own actions, generic
 * items, separated. Empty blocks leave no stray separators (menuModel prunes them).
 */
export function contextMenuItems(spec: ContextMenuSpec): MenuItem[] {
  const reg = spec.registry ?? registry;
  const s = spec.suggested;
  const suggestions: readonly RankedSuggestion[] = !s ? [] : Array.isArray(s) ? s : getSuggestionsFor(s as { scope: Scope; ctx: CommandContext; limit?: number }, reg);
  const head = suggestionItems(suggestions, reg);
  const shownIds = new Set(suggestions.slice(0, MAX_SUGGESTED).map((x) => x.id));
  const own = (spec.actions ?? []).filter((x): x is MenuItem => !!x).filter((x) => !spec.dedupe || !("id" in x && x.id && shownIds.has(x.id)));
  const std = spec.standard == null ? [] : Array.isArray(spec.standard) ? (spec.standard as (MenuItem | null | false | undefined)[]).filter((x): x is MenuItem => !!x) : standardItems(spec.standard as StandardItemsOptions);
  return [...head, ...own, ...(own.length && std.length ? [{ kind: "separator" } as const] : []), ...std];
}

function getSuggestionsFor(q: { scope: Scope; ctx: CommandContext; limit?: number }, reg: CommandRegistry): RankedSuggestion[] {
  return getSuggestions(q.scope, q.ctx, Math.min(q.limit ?? MAX_SUGGESTED, MAX_SUGGESTED), reg);
}

async function copyWithToast(text: string): Promise<void> {
  const ok = await copyText(text);
  toast(ok ? { title: "Name copied", description: text, tone: "success" } : { title: "Couldn't copy the name", description: "The browser blocked the clipboard.", tone: "warning" });
}

/** Clipboard write that never throws (an insecure context or a denied permission just does nothing). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
