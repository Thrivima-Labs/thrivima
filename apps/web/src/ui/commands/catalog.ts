/**
 * The agent-readable command catalog (UX-D): every command registered right
 * now, as plain JSON. An MCP bridge or a browser agent lists it, picks an id
 * and calls `runCommand(id, args)` with arguments shaped by `params`. Nothing
 * here holds a function or a React component, so it survives JSON.stringify
 * and postMessage.
 */
import { isEnabled, registry, type CommandRegistry, type ScopedCommand } from "./registry";
import { applies, suggestionOf } from "./suggest";
import type { CommandContext, CommandGroup, CommandParams, ObjectParamSchema, ParamSchema, Scope } from "./types";

export interface CommandInfo {
  id: string;
  label: string;
  group: CommandGroup;
  /** The scope that registered it; the innermost definition of an id wins. */
  scope: Scope;
  description?: string;
  keywords?: string[];
  /** "Mod+Shift+Z"; `Mod` is ⌘ on macOS and Ctrl elsewhere. */
  shortcut?: string;
  /** The icon's component name ("Extrude", "Trash2"); absent when the command has none. */
  icon?: string;
  enabled: boolean;
  /** Why it cannot run now, when it cannot. */
  disabledReason?: string;
  /** Present when a context was given: whether `when(ctx)` holds. */
  applicable?: boolean;
  /** Present when a context was given and the command suggests itself there (0 to 1). */
  suggested?: number;
  /** The arguments `run` takes, always as an object schema. */
  params?: ObjectParamSchema;
}

export interface ListCommandsOptions {
  /** Only commands visible from this scope (it and the scopes outside it). */
  within?: Scope;
  /** Evaluate `when` and `suggest` against this context. */
  ctx?: CommandContext;
  /** With `ctx`: leave out commands that do not apply. */
  applicableOnly?: boolean;
}

/** The display name of an icon component: Lucide and createCadIcon both set one. */
export function iconName(icon: unknown): string | undefined {
  if (!icon || (typeof icon !== "function" && typeof icon !== "object")) return undefined;
  const named = icon as { displayName?: unknown; name?: unknown };
  const name = typeof named.displayName === "string" ? named.displayName : typeof named.name === "string" ? named.name : "";
  return name || undefined;
}

/**
 * A command's `params` as an object schema: the shorthand (a bare properties
 * map) is wrapped. A full schema says `type: "object"`; in a properties map
 * every value is a schema object, so `type` is never a string there.
 */
export function normalizeParams(params: CommandParams | undefined): ObjectParamSchema | undefined {
  if (!params) return undefined;
  const p = params as Partial<ObjectParamSchema>;
  if (typeof p.type === "string") {
    if (p.type !== "object") return undefined;
    return { ...(params as ObjectParamSchema), properties: p.properties ?? {} };
  }
  return { type: "object", properties: params as Readonly<Record<string, ParamSchema>> };
}

function safe<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/** One command as JSON. */
export function describeCommand({ command: c, scope }: ScopedCommand, ctx?: CommandContext): CommandInfo {
  const enabled = safe(() => isEnabled(c), false);
  const reason = enabled ? null : safe(() => c.disabledReason?.() ?? null, null);
  const info: CommandInfo = { id: c.id, label: c.label, group: c.group, scope, enabled };
  if (c.description) info.description = c.description;
  if (c.keywords?.length) info.keywords = [...c.keywords];
  if (c.shortcut) info.shortcut = c.shortcut;
  const icon = iconName(c.icon);
  if (icon) info.icon = icon;
  if (reason) info.disabledReason = reason;
  if (ctx) {
    info.applicable = applies(c, ctx);
    const s = suggestionOf(c, ctx);
    if (s) info.suggested = s.score;
  }
  // A structured clone drops anything a caller could mutate back into the registry.
  const params = normalizeParams(c.params);
  if (params) info.params = JSON.parse(JSON.stringify(params)) as ObjectParamSchema;
  return info;
}

/**
 * Every registered command, one per id, innermost definition first. The
 * catalog follows what is mounted: open a Component and its feature
 * commands appear, enter a sketch and the sketch tools do.
 */
export function listCommands(opts: ListCommandsOptions = {}, reg: CommandRegistry = registry): CommandInfo[] {
  const out: CommandInfo[] = [];
  for (const e of reg.entries(opts.within)) {
    const info = describeCommand(e, opts.ctx);
    if (opts.ctx && opts.applicableOnly && !info.applicable) continue;
    out.push(info);
  }
  return out;
}
