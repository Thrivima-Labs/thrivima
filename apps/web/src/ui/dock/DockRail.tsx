/**
 * The right rail (plan W1): one button per registered panel, tab panels above
 * the divider and document panels below. Each button's accessible name is the
 * panel label exactly; it carries aria-expanded and aria-controls, and its
 * count badge stays out of the name. One Tab stop, ↑/↓/Home/End between buttons.
 *
 * Phones have none: their chat bar's Tools sheet lists the panels
 * (shell/phone/ToolsSheet.tsx), so the model keeps the height a rail took.
 */
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { IconButton } from "../components/IconButton";
import { usePhone } from "../lib/media";
import { useDockStore, useDockVersion } from "./DockProvider";
import type { DockPanelDef } from "./types";
import "./DockRail.css";

export interface DockRailProps {
  "aria-label"?: string;
  className?: string;
  /** Where tooltips open; "left" for a rail on the right edge. */
  tooltipSide?: "left" | "right";
}

/** The data attribute a rail button carries, so the host can hand focus back to it. */
export const railButtonKey = (hostId: string, panelId: string) => `${hostId}:${panelId}`;

export function DockRail({ className, tooltipSide = "left", ...aria }: DockRailProps) {
  const store = useDockStore();
  useDockVersion(store);
  const rootRef = useRef<HTMLDivElement>(null);
  const phone = usePhone();
  const [current, setCurrent] = useState<string | null>(null);
  const panels = store?.list() ?? [];
  const active = store?.active ?? null;
  const tab = panels.filter((p) => p.group === "tab");
  const doc = panels.filter((p) => p.group === "document");
  const stop = current && panels.some((p) => p.id === current) ? current : (active ?? panels[0]?.id ?? null);

  // Keep the Tab stop on the open panel's button when the panel changes from elsewhere.
  useLayoutEffect(() => {
    if (active) setCurrent(active);
  }, [active]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const buttons = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-dock-button]") ?? []);
    if (!buttons.length) return;
    const at = buttons.findIndex((b) => b === e.target);
    const last = buttons.length - 1;
    const next = e.key === "Home" ? 0 : e.key === "End" ? last : e.key === "ArrowDown" ? (at < 0 || at === last ? 0 : at + 1) : at <= 0 ? last : at - 1;
    e.preventDefault();
    buttons[next].focus();
  };

  if (!store || phone) return null;

  const button = (p: DockPanelDef) => {
    const count = p.badge?.() ?? null;
    return (
      <IconButton
        key={p.id}
        label={p.label}
        icon={p.icon}
        size={32}
        badge={count}
        description={[p.description, count && p.badgeLabel ? p.badgeLabel(count) : null].filter(Boolean).join(" · ") || undefined}
        tooltipSide={tooltipSide}
        className="ui-dock-rail-btn"
        aria-expanded={active === p.id}
        aria-controls={store.hostId}
        data-dock-button={railButtonKey(store.hostId, p.id)}
        tabIndex={stop === p.id ? 0 : -1}
        onFocus={() => setCurrent(p.id)}
        onClick={() => store.toggle(p.id)}
      />
    );
  };

  return (
    <div
      ref={rootRef}
      // An empty rail keeps its width but is not announced as a toolbar with nothing in it.
      role={panels.length ? "toolbar" : undefined}
      aria-orientation={panels.length ? "vertical" : undefined}
      aria-label={panels.length ? (aria["aria-label"] ?? "Panels") : undefined}
      className={["ui-dock-rail", className].filter(Boolean).join(" ")}
      onKeyDown={onKeyDown}
    >
      {tab.map(button)}
      {tab.length > 0 && doc.length > 0 && <div className="ui-dock-rail-sep" aria-hidden="true" />}
      {doc.map(button)}
    </div>
  );
}
