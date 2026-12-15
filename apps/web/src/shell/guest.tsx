/**
 * FEATURE FLAG: guest mode ("Continue as guest" on the sign-in page).
 *
 * A guest uses Thrivima on a server without an account: the app runs as it
 * does in local mode, documents stay in this browser, and Component solids,
 * sharing and collaboration need an account. Nothing reaches the server.
 *
 * The flag is on by default. Turn it off for a build with
 * `VITE_GC_GUEST_MODE=off`, or for one browser with
 * `localStorage["graphicad.flag.guestMode"] = "off"` ("on" forces it on).
 *
 * To remove the feature: delete this file and the lines that import it
 * (`grep -rn "shell/guest" apps/web/src`), plus the `.sh-auth-guest` and
 * `.sh-guest-*` rules in the CSS. Nothing else depends on it.
 */
import { phrase } from "../i18n";
import { LogIn } from "lucide-react";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { Button } from "../ui";
import { clearPrefetchedMe } from "./server/prefetch";

const FLAG_KEY = "graphicad.flag.guestMode";
const SESSION_KEY = "graphicad.guest";

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

/** The flag's value from the build setting and a browser's own override; the override wins. */
export function guestModeEnabled(build: string | undefined, override: string | null): boolean {
  const off = (v: string) => /^(off|0|false|no)$/i.test(v.trim());
  if (override != null && override.trim()) return !off(override);
  return build == null || !build.trim() || !off(build);
}

/** Whether this build, in this browser, offers guest mode. */
export const GUEST_MODE = guestModeEnabled(import.meta.env.VITE_GC_GUEST_MODE as string | undefined, read(FLAG_KEY));

// The guest session: a mark in this browser, so a reload stays a guest. Changes notify subscribers.
const listeners = new Set<() => void>();
const notify = () => {
  for (const f of listeners) f();
};

/** Where the session lives when storage is blocked (a private window with site data off): until the page reloads. */
let memorySession = false;

export function isGuest(): boolean {
  return GUEST_MODE && (memorySession || read(SESSION_KEY) === "1");
}

/** Starts a guest session: the app switches to this browser's documents, at the documents page. */
export function startGuest(): void {
  if (!GUEST_MODE) return;
  try {
    localStorage.setItem(SESSION_KEY, "1");
  } catch {
    memorySession = true;
  }
  location.hash = "#/";
  notify();
}

/** Ends the guest session: back to the sign-in page. The guest's documents stay in this browser. */
export function endGuest(): void {
  memorySession = false;
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // Nothing stored to remove.
  }
  clearPrefetchedMe();
  location.hash = "#/";
  notify();
}

/** True while this browser is in a guest session. */
export function useGuest(): boolean {
  return useSyncExternalStore(
    (f) => {
      listeners.add(f);
      // Another tab starting or ending a guest session.
      const onStorage = (e: StorageEvent) => e.key === SESSION_KEY && f();
      addEventListener("storage", onStorage);
      return () => {
        listeners.delete(f);
        removeEventListener("storage", onStorage);
      };
    },
    isGuest,
    () => false,
  );
}

/** Set by App: the local-mode pages are showing a guest session on a server, not a server-less install. */
export const GuestSession = createContext(false);
export const useGuestSession = () => useContext(GuestSession);

/** The guest's way back to an account, for a page header. */
export function GuestSignIn() {
  return (
    <Button variant="primary" size="md" icon={LogIn} onClick={endGuest} className="sh-guest-signin">
      {phrase("Sign in")}
    </Button>
  );
}

// What a guest is told on the documents page now lives in i18n/messages (home.guestNote,
// and home.guestNoteKernel when the server builds a guest's solids: GC_GUEST_GEOMETRY).

let kernelProbe: Promise<boolean> | null = null;

/** Whether this server builds solids for guests (`guest_geometry` in /api/health); asked once per page load. */
export function guestKernel(): Promise<boolean> {
  kernelProbe ??= fetch("/api/health", { credentials: "omit" })
    .then((r) => (r.ok ? r.json() : null))
    .then((j: { guest_geometry?: unknown } | null) => j?.guest_geometry === true)
    .catch(() => false);
  return kernelProbe;
}

/** True once the server has said it builds a guest's solids; false until then, and outside a guest session. */
export function useGuestKernel(guest: boolean): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    if (!guest) return;
    let live = true;
    void guestKernel().then((v) => live && setOn(v));
    return () => {
      live = false;
    };
  }, [guest]);
  return guest && on;
}
