/**
 * Export commands for the data tabs (contract C6) and the files they write.
 *
 * Each tab registers its formats as `group: "export"` commands in the "tab"
 * scope while it is mounted, so the header Export menu (S4) only ever lists
 * the formats that apply to the active tab (D-17); the tabs keep no export
 * controls of their own. A failed export says so in a toast instead of
 * failing silently (DT-12).
 */
import { friendlyError, registry, runCommand, toast, useCommands, type Command, type IconComponent, type MenuActionItem } from "../ui";
import { offWhen } from "./offWhen";

export interface ExportFormat {
  /** `export.<format>` (C4 area command id). */
  id: string;
  /** The format's name as menus show it: "STL", "PDF (all sheets)". */
  label: string;
  icon?: IconComponent;
  keywords?: string[];
  /** Why the format cannot be exported right now; null when it can. */
  disabledReason: string | null;
  run: () => unknown;
}

/**
 * Registers `formats` as export commands while the calling tab is mounted and
 * returns them as menu items, for a tab menu that offers them too. The items
 * go through `runCommand`, so they and the header menu run the very same
 * commands.
 */
export function useExportCommands(formats: readonly ExportFormat[]): MenuActionItem[] {
  const commands: Command[] = formats.map((f) => ({
    id: f.id,
    label: f.label,
    group: "export",
    icon: f.icon,
    keywords: ["export", "download", "save as", ...(f.keywords ?? [])],
    enabled: () => f.disabledReason == null,
    disabledReason: () => f.disabledReason,
    run: () => void runExport(f),
  }));
  // One string, so the dependency list keeps its length when formats change.
  useCommands("tab", commands, [formats.map((f) => `${f.id}\u0001${f.label}\u0001${f.disabledReason ?? ""}`).join("\u0002")]);
  return formats.map((f) => ({
    id: f.id,
    label: f.label,
    icon: f.icon,
    ...offWhen(f.disabledReason),
    onSelect: () => {
      runCommand(f.id);
    },
  }));
}

async function runExport(f: ExportFormat) {
  try {
    await f.run();
  } catch (e) {
    toast({
      tone: "danger",
      title: `${f.label} export failed`,
      description: friendlyError(e, { fallback: "The file could not be written. Try again; if it keeps failing, reload the page." }),
    });
  }
}

// Dev builds only (dropped from production): the e2e suite reads the export commands
// here, since a dynamic import of the registry can load a second copy of it once the
// dev server has hot-reloaded the module under a new URL.
if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as Window & { __gcExportCommands?: () => unknown }).__gcExportCommands = () =>
    registry.list((c) => c.group === "export").map((c) => ({ id: c.id, label: c.label, enabled: c.enabled ? c.enabled() : true, reason: c.disabledReason ? c.disabledReason() : null }));
}

/** Saves `blob` as a download named `name`. */
export function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** A file name without characters that file systems reject. */
export function safeFileName(name: string, fallback = "export") {
  const clean = name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim();
  return clean || fallback;
}

export const MIME = { stl: "model/stl", threeMf: "model/3mf", csv: "text/csv", scad: "text/plain", json: "application/json" } as const;
