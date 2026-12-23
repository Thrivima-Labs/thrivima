/**
 * The phone's simple view (docs/design/mobile-chat.md §7): one box to say what to make, the model, and nothing else.
 * It is what a phone opens with; "All tools" in the header's menu brings back the full phone layout, and this
 * browser remembers the choice. Only phones have it: on tablets and desktops `useSimpleView` is always false.
 *
 * It arranges what is there and takes nothing away: the document, its commands and the Assistant are the same.
 */
import { useSyncExternalStore } from "react";
import { PHONE_QUERY, usePhone } from "../lib/media";

export type PhoneView = "simple" | "full";

const KEY = "graphicad.pref.phoneView";

export const parsePhoneView = (raw: string | null): PhoneView => (raw === "full" ? "full" : "simple");

function read(): PhoneView {
  try {
    return parsePhoneView(localStorage.getItem(KEY));
  } catch {
    return "simple";
  }
}

let current: PhoneView | null = null;
const listeners = new Set<() => void>();

export const phoneView = (): PhoneView => (current ??= read());

export function setPhoneView(next: PhoneView): void {
  current = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* private mode: it holds until the page closes */
  }
  for (const f of [...listeners]) f();
}

function subscribe(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** Whether this is a phone showing the simple view. */
export function useSimpleView(): boolean {
  const view = useSyncExternalStore(subscribe, phoneView, () => "full" as const);
  return usePhone() && view === "simple";
}

/** `useSimpleView` outside React: this phone, now. */
export const isSimpleView = (): boolean => typeof window !== "undefined" && !!window.matchMedia?.(PHONE_QUERY).matches && phoneView() === "simple";

// Another tab changed it: follow.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    current = null;
    for (const f of [...listeners]) f();
  });
}
