/** Contract C5 (plan section 4.2): dock panels. S4 places DockRail and DockHost; S2 and S6 register panels. */
import type { ReactNode } from "react";
import type { IconComponent } from "../icons/types";

export interface DockPanelDef {
  id: string;
  /** The rail button's accessible name, exactly: "Versions & history", "Reviews", "Releases", "Comments", "Variables", "Configurations", "Properties", "Assistant". */
  label: string;
  icon: IconComponent;
  /** Tab panels sit above the rail's divider, document panels below it. */
  group: "tab" | "document";
  order: number;
  /** Count on the rail button; null or 0 shows none. */
  badge?: () => number | null;
  render: () => ReactNode;
  /** Additive: what the count means, for the rail tooltip ("3 open reviews"). */
  badgeLabel?: (count: number) => string;
  /** Additive: one line under the label in the rail tooltip, saying what the panel is for. */
  description?: string;
  /** Additive: buttons for the panel header, before Close. */
  actions?: () => ReactNode;
}

export interface DockApi {
  /** The open panel, or null. A panel that is not registered right now is never active. */
  active: string | null;
  open(id: string): void;
  close(): void;
  toggle(id: string): void;
}
