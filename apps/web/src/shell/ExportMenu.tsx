/**
 * The header Export menu (contract C6, D-17): it lists the `export` commands
 * the open tab registers, so only formats that apply are offered. A tab that
 * registers none yet gets `fallback`, today's export actions for it, so
 * nothing is lost while the tabs move their exports into commands.
 * A phone lists the same items in a sheet (phone/ExportSheet.tsx).
 */
import { phrase } from "../i18n";
import { ChevronDown, Download } from "lucide-react";
import { Button, type Command, Menu, type MenuActionItem, type MenuItem, runCommand, useCommandList, usePhone } from "../ui";
import { ExportSheet } from "./phone/ExportSheet";
import type { TabKindType } from "./tabs";

const isExport = (c: Command) => c.group === "export";
/** App-wide viewport PNG commands always live in `group: "export"`, so they don't count as a tab's own file exports. */
const GLOBAL_EXPORT_IDS = new Set(["view.renderPng", "view.renderPngTransparent"]);
const isTabExport = (c: Command) => isExport(c) && !GLOBAL_EXPORT_IDS.has(c.id);

export const isActionItem = (i: MenuItem): i is MenuActionItem => i.kind === undefined || i.kind === "item";

export function exportMenuItems(commands: readonly Command[]): MenuItem[] {
  return commands.map((c) => {
    const enabled = c.enabled ? c.enabled() : true;
    return {
      id: c.id,
      label: c.label,
      icon: c.icon,
      shortcut: c.shortcut,
      disabled: !enabled,
      // A command that says nothing about why still gets a reason: disabled controls always explain themselves (plan 2.6).
      disabledReason: (enabled ? null : c.disabledReason?.()) ?? "Not available right now",
      onSelect: () => void runCommand(c.id),
    };
  });
}

export type ServerExportFormat = "step" | "stl" | "glb" | "dxf";

const PART_STUDIO_FORMATS: [ServerExportFormat, string][] = [
  ["step", "STEP (AP214)"],
  ["stl", "STL"],
  ["glb", "glTF Binary (.glb)"],
  ["dxf", "DXF (flat pattern)"],
];

/**
 * Today's exports for a tab kind. A Component exports through the server
 * (`serverExport`); without one (local mode) the formats are listed, disabled,
 * and so they are with `blocked`, the reason this user may not export.
 */
export function fallbackExports(kind: TabKindType | undefined, serverExport?: (format: ServerExportFormat) => void, blocked?: string): MenuItem[] {
  if (kind === "part_studio") {
    const reason = blocked ?? (serverExport ? undefined : "Requires a Thrivima server");
    return PART_STUDIO_FORMATS.map(([format, label]): MenuItem =>
      serverExport && !reason
        ? { id: `export.${format}`, label, onSelect: () => serverExport(format) }
        : { id: `export.${format}`, label, disabled: true, disabledReason: reason ?? "Requires a Thrivima server", onSelect: () => {} },
    );
  }
  // The data tabs (OpenSCAD, Drawing, BOM, Assembly) register their own formats (S5), so they never get here.
  return [{ id: "export.none", label: "This tab has nothing to export", disabled: true, disabledReason: "Formats for this tab appear here when it offers them", onSelect: () => {} }];
}

/** The manufacturing hand-off (ManufactureHost's commands): cut list, nesting, frames, print, instructions, cost. */
const isMake = (c: Command) => c.id.startsWith("manufacture.");
const MAKE_ORDER = ["manufacture.cost", "manufacture.cutlist", "manufacture.nest", "manufacture.frames", "manufacture.print", "manufacture.instructions"];

export function exportMenuEntries(commands: readonly Command[], make: readonly Command[], fallback: () => MenuItem[]): MenuItem[] {
  const hasTabExports = commands.some(isTabExport);
  const globalExports = commands.filter((c) => GLOBAL_EXPORT_IDS.has(c.id));
  const files = hasTabExports
    ? exportMenuItems(commands)
    : [...fallback(), ...(globalExports.length ? [{ kind: "separator" } as MenuItem, ...exportMenuItems(globalExports)] : [])];
  if (!make.length) return files;
  const sorted = [...make].sort((a, b) => MAKE_ORDER.indexOf(a.id) - MAKE_ORDER.indexOf(b.id));
  return [...files, { kind: "separator" } as MenuItem, { kind: "label", label: "Manufacture" } as MenuItem, ...exportMenuItems(sorted)];
}

export function ExportMenu({ fallback }: { fallback: () => MenuItem[] }) {
  const commands = useCommandList(isExport);
  const make = useCommandList(isMake);
  const items = () => exportMenuEntries(commands, make, fallback);
  if (usePhone()) return <ExportSheet items={items} />;
  return (
    <Menu
      trigger={
        <Button variant="ghost" icon={Download} trailingIcon={ChevronDown} className="sh-export">
          {phrase("Export")}
        </Button>
      }
      items={items}
      align="end"
      label="Export"
    />
  );
}
