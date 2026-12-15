/**
 * The shell's commands (C4, UX-D). Since S0's Round 2 publish the kit's
 * `Command` carries what agents and the palette read (a description, the
 * parameters, `when` and `suggest`), so a shell command is a plain Command;
 * every one the shell registers has an icon and a description.
 */
import type { Command, CommandGroup } from "../ui";

/** How the shortcut sheet and the shortcut editor group commands, in order. */
export const COMMAND_GROUPS: [CommandGroup, string][] = [
  ["navigate", "General"],
  ["edit", "Editing"],
  ["select", "Selection"],
  ["view", "View"],
  ["feature", "Features"],
  ["sketch", "Sketch"],
  ["panel", "Panels"],
  ["export", "Export"],
  ["help", "Help"],
  ["settings", "Settings"],
];

export type ShellCommand = Command;

export function descriptionOf(c: Command): string | undefined {
  return typeof c.description === "string" && c.description ? c.description : undefined;
}

/** Whether `c` needs arguments the palette cannot supply (an agent-only form such as "rename the document with this id"). */
export function needsArguments(c: Command): boolean {
  const p = c.params as { required?: unknown } | undefined;
  return Array.isArray(p?.required) && p.required.length > 0;
}
