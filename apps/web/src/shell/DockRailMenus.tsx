/**
 * Right-click on the dock rail (UX-B): each panel button offers Open or
 * Close, opening it from the palette, and its help. The rail itself is the
 * kit's (C5); this wraps it and reads which button was hit from the
 * `data-dock-button` key the rail puts on every button.
 */
import { CircleHelp, Command as CommandIcon, PanelRightClose, PanelRightOpen } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { openHelp } from "../learn/help";
import { type MenuItem, useDockStore } from "../ui";
import { openShellContextMenu } from "./contextMenu";
import { openPalette } from "./palette/state";

/** Where the help for a document panel lives; tab panels have none of their own yet. */
const PANEL_HELP: Record<string, string> = {
  versions: "guide:versions",
  reviews: "guide:versions",
  releases: "guide:versions",
  comments: "guide:versions",
};

export function DockRailMenus({ children }: { children: ReactNode }) {
  const store = useDockStore();
  const onContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    const button = (e.target as HTMLElement).closest<HTMLElement>("[data-dock-button]");
    const key = button?.dataset.dockButton;
    if (!store || !button || !key) return;
    const id = key.slice(key.indexOf(":") + 1);
    const def = store.get(id);
    if (!def) return;
    const open = store.active === id;
    const items: MenuItem[] = [
      open
        ? { label: `Close ${def.label}`, icon: PanelRightClose, shortcut: "Escape", onSelect: () => store.close() }
        : { label: `Open ${def.label}`, icon: PanelRightOpen, onSelect: () => store.open(id) },
      { label: "Find a panel or command…", icon: CommandIcon, shortcut: "Mod+K", onSelect: () => openPalette() },
      { kind: "separator" },
      { label: "How this panel works", icon: CircleHelp, onSelect: () => openHelp(PANEL_HELP[id] ?? "") },
    ];
    openShellContextMenu(e, items, def.label, button);
  };
  return (
    <div className="sh-dock-rail" onContextMenu={onContextMenu}>
      {children}
    </div>
  );
}
