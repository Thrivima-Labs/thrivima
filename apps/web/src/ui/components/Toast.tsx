import { phrase } from "../../i18n";
import * as ToastPrimitive from "@radix-ui/react-toast";
import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from "lucide-react";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { IconComponent } from "../icons/types";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { createToastStore, TOAST_DURATION, type ToastOptions, type ToastRecord, type ToastTone } from "./toastStore";
import "./Toast.css";

export type { ToastAction, ToastOptions, ToastRecord, ToastTone } from "./toastStore";

const store = createToastStore();

/**
 * Shows a toast bottom-right, above the status bar (plan section 2.5):
 * `toast({ title: "Feature deleted", action: { label: "Undo", run: undo } })`.
 * Errors (tone "danger") are announced assertively and stay 8 s; a toast
 * with an action stays 10 s, and every timer pauses while the region is
 * hovered or focused. Returns an id for `dismissToast`.
 */
export function toast(t: ToastOptions): number {
  last = { tone: t.tone ?? "neutral", title: t.title, ...(typeof t.description === "string" ? { description: t.description } : {}), at: Date.now() };
  // Shown in the interface language; lastToast above keeps the English for the assistant's context.
  return store.add({
    ...t,
    title: phrase(t.title),
    ...(typeof t.description === "string" ? { description: phrase(t.description) } : {}),
    ...(t.action ? { action: { ...t.action, label: phrase(t.action.label) } } : {}),
  });
}

let last: { tone: ToastTone; title: string; description?: string; at: number } | null = null;

/** The last toast shown in this page (the assistant's model context names the last error or message). */
export function lastToast(): { tone: ToastTone; title: string; description?: string; at: number } | null {
  return last;
}

export function dismissToast(id: number): void {
  store.dismiss(id);
}

const TONE_ICONS: Record<ToastTone, IconComponent> = {
  neutral: Info,
  success: CircleCheck,
  warning: TriangleAlert,
  danger: CircleAlert,
};

/** One toast. Exported for the gallery, which pins a stack open in its own provider. */
export function ToastView({ record, onDismiss }: { record: ToastRecord; onDismiss: (id: number) => void }) {
  const Icon = TONE_ICONS[record.tone];
  return (
    <ToastPrimitive.Root
      className="ui-toast"
      data-tone={record.tone}
      open={record.open}
      duration={record.duration}
      // "foreground" is announced assertively: errors only.
      type={record.tone === "danger" ? "foreground" : "background"}
      onOpenChange={(open) => {
        if (!open && !escapeFromOutside) onDismiss(record.id);
      }}
    >
      {/* Tone is never colour alone: each has its own icon shape. */}
      <Icon className="ui-toast-icon" size={16} aria-hidden="true" />
      <div className="ui-toast-body">
        <ToastPrimitive.Title className="ui-toast-title">{record.title}</ToastPrimitive.Title>
        {record.description && <ToastPrimitive.Description className="ui-toast-description">{record.description}</ToastPrimitive.Description>}
      </div>
      {record.action && (
        <ToastPrimitive.Action altText={record.action.label} asChild>
          <Button size="sm" variant="secondary" className="ui-toast-action" onClick={record.action.run}>
            {record.action.label}
          </Button>
        </ToastPrimitive.Action>
      )}
      <ToastPrimitive.Close asChild>
        <IconButton label="Dismiss" icon={X} size={24} className="ui-toast-close" tooltipSide="top" />
      </ToastPrimitive.Close>
    </ToastPrimitive.Root>
  );
}

/** A toast region; the gallery renders one inline with `className` and no hotkey. */
export function ToastRegion({ children, className = "ui-toast-viewport", hotkey }: { children?: ReactNode; className?: string; hotkey?: string[] }) {
  return (
    <ToastPrimitive.Provider label={phrase("Notification")} swipeDirection="right" duration={TOAST_DURATION}>
      {children}
      {/* "Notifications" is the collaboration inbox's name; this region holds transient messages. */}
      <ToastPrimitive.Viewport className={className} label={phrase("Messages ({hotkey})")} hotkey={hotkey} />
    </ToastPrimitive.Provider>
  );
}

/** Mounted once by UiProvider; F8 focuses the region. */
export function Toaster() {
  const records = useSyncExternalStore(store.subscribe, store.get, store.get);
  useEffect(() => installEscapeGuard(), []);
  if (typeof document === "undefined") return null;
  return createPortal(
    <ToastRegion>
      {records.map((r) => (
        <ToastView key={r.id} record={r} onDismiss={store.dismiss} />
      ))}
    </ToastRegion>,
    document.body,
  );
}

/**
 * Radix closes the newest toast on any Escape while it is the top layer, even
 * when focus is in the canvas. Escape there means "back out one level" (plan
 * section 2.6) and must not throw away an Undo toast, so only an Escape
 * pressed inside a toast closes it. Window capture runs before Radix's
 * document listener, and nothing is prevented, so the app still gets the key.
 */
let escapeFromOutside = false;
let guards = 0;
function onKeyDownCapture(e: KeyboardEvent) {
  if (e.key !== "Escape") return;
  const target = e.target as Element | null;
  escapeFromOutside = !target?.closest?.(".ui-toast");
  if (escapeFromOutside) setTimeout(() => (escapeFromOutside = false), 0);
}
function installEscapeGuard(): () => void {
  if (guards++ === 0) window.addEventListener("keydown", onKeyDownCapture, true);
  return () => {
    if (--guards === 0) window.removeEventListener("keydown", onKeyDownCapture, true);
  };
}
