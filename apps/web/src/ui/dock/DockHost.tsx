/**
 * The right dock: shows the open panel (one at a time) in a ResizableDock with
 * a header, its title and a Close button. Opening a panel moves focus to its
 * heading; Esc with focus inside closes it and hands focus back to the rail
 * button.
 *
 * It takes its width from the canvas on every desktop window, however narrow,
 * and floats over the canvas only on phones and tablets (a sheet, one at a
 * time). The generic dock's breakpoint (push from 1280 px) is right for the
 * left dock, which below it opens only when asked and closes again; this
 * dock opens by itself (the remembered panel, the Assistant on a first
 * visit), and an overlay that nobody asked for hid a third of a 1024 px
 * canvas while the canvas, and every centre computed from it, still counted
 * that third as visible.
 */
import { phrase } from "../../i18n";
import { X } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef } from "react";
import { IconButton } from "../components/IconButton";
import { useCompact } from "../lib/media";
import { useDockStore, useDockVersion } from "./DockProvider";
import { railButtonKey } from "./DockRail";
import { DOCK_SIZES } from "./resize";
import { ResizableDock } from "./ResizableDock";
import "./DockHost.css";

export interface DockHostProps {
  className?: string;
  /** "auto": push on desktop windows, overlay on phones and tablets. */
  mode?: "auto" | "push" | "overlay";
  /** Remembers the width under this key. */
  persistKey?: string;
}

export function DockHost({ className, mode = "auto", persistKey = "dock.right" }: DockHostProps) {
  const store = useDockStore();
  useDockVersion(store);
  // Phones and tablets: the shell's chat bar (shell/phone/PhoneChatBar.tsx) shows the Assistant, on the same hook.
  const compact = useCompact();
  const placed = mode === "auto" ? (compact ? "overlay" : "push") : mode;
  const rootRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Element | null>(null);
  const active = store?.active ?? null;
  const def = active && !(compact && active === "assistant") ? store!.get(active) : null;

  // Move focus to the heading once per open (not when a tab switch brings a panel back).
  useLayoutEffect(() => {
    if (!store || !def || store.focusRequest !== def.id) return;
    store.focusRequest = null;
    opener.current = document.activeElement;
    headingRef.current?.focus({ preventScroll: true });
  });

  const closeAndReturnFocus = () => {
    if (!store || !active) return;
    const button = document.querySelector<HTMLElement>(`[data-dock-button="${CSS.escape(railButtonKey(store.hostId, active))}"]`);
    store.close();
    const back = button ?? (opener.current instanceof HTMLElement && opener.current.isConnected ? opener.current : null);
    back?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || !def) return;
    // Keys from menus portalled out of the panel bubble here through React; their own Esc already ran.
    if (!rootRef.current?.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    closeAndReturnFocus();
  };

  if (!store) return null;
  const sizes = DOCK_SIZES.right;
  // Only the panel this dock shows. On a phone, opening the Assistant removes this dock, and its sheets-bus
  // listener outlives it into that commit: the chat's announcement must not close the Assistant it is about.
  const shownId = def?.id;
  const dismissSheet = () => {
    if (store.active === shownId) store.close();
  };
  return (
    <div id={store.hostId} ref={rootRef} className={["ui-dock-host", className].filter(Boolean).join(" ")} hidden={!def} onKeyDown={onKeyDown}>
      {def && (
        <ResizableDock side="right" label={phrase(def.label)} persistKey={persistKey} mode={placed} defaultWidth={sizes.width} minWidth={sizes.min} maxWidth={sizes.max} onSheetDismiss={dismissSheet}>
          {/* Not a <section>: the dock's frame is already the region named after the panel. */}
          <div className="ui-dock-panel" data-dock-panel={def.id}>
            <header className="ui-dock-panel-head">
              {/* The rail button's glyph, so the open panel reads as the button that opened it. */}
              <def.icon className="ui-dock-panel-icon" size={16} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
              <h2 ref={headingRef} tabIndex={-1} className="ui-dock-panel-title">
                {phrase(def.label)}
              </h2>
              <div className="ui-dock-panel-actions">
                {def.actions?.()}
                <IconButton label="Close panel" icon={X} size={28} shortcut="Escape" onClick={closeAndReturnFocus} />
              </div>
            </header>
            <div className="ui-dock-panel-body">{def.render()}</div>
          </div>
        </ResizableDock>
      )}
    </div>
  );
}
