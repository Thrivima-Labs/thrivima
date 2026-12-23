/**
 * FEATURE FLAG: guest mode ("Continue as guest" on the sign-in page).
 *
 * A guest uses Thrivima on a server without an account: the app runs as it
 * does in local mode, documents stay in this browser, and Component solids,
 * sharing and collaboration need an account. Nothing reaches the server.
 * Signing up or in from there copies what they made into the account
 * (guestCarry.ts).
 *
 * An account and a guest session never live side by side: whoever is signed in is no guest. The session ends on the
 * way to the sign-in page (`endGuest`), and again when a sign-in succeeds (`signedIn`), wherever its form stood. A
 * sign-in no form of ours saw, single sign-on coming back or another tab's, shows as an account behind the session
 * (`useNoAccountBehind`), and ends it too.
 *
 * The flag is on by default. Turn it off for a build with
 * `VITE_GC_GUEST_MODE=off`, or for one browser with
 * `localStorage["graphicad.flag.guestMode"] = "off"` ("on" forces it on).
 *
 * To remove the feature: delete this file, guestCarry.ts and the lines that
 * import them (`grep -rn "shell/guest" apps/web/src`), plus the `.sh-auth-guest` and
 * `.sh-guest-*` rules in the CSS. Nothing else depends on it.
 */
import { phrase, sentences, t } from "../i18n";
import { LogIn } from "lucide-react";
import { createContext, useContext, useEffect, useState, useSyncExternalStore } from "react";
import { askedAhead, serverHealth } from "../api/http";
import type { Me } from "../api/types";
import { Button, toast } from "../ui";
import { PHONE_QUERY } from "../ui/lib/media";
import { clearPrefetchedMe } from "./server/prefetch";

const FLAG_KEY = "graphicad.flag.guestMode";
const SESSION_KEY = "graphicad.guest";
/** Someone has signed in to an account in this browser before: they get the sign-in page, not a guest session. */
const ACCOUNT_KEY = "graphicad.hadAccount";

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

/** Calls `f` when a guest session begins or ends in this page; returns the unsubscribe. */
export function watchGuest(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

export function isGuest(): boolean {
  return GUEST_MODE && (memorySession || read(SESSION_KEY) === "1");
}

/** Starts a guest session: the app switches to this browser's documents, at the documents page or at `to` (a hash). */
export function startGuest(to = "#/"): void {
  if (!GUEST_MODE) return;
  // Back to being a guest: nothing is on its way to an account, and the address no longer asks for one.
  forgetGuestLeft();
  forgetSignInAsk();
  try {
    localStorage.setItem(SESSION_KEY, "1");
  } catch {
    memorySession = true;
  }
  location.hash = to;
  notify();
}

/** The mark goes, and what was made waits for the account that comes next (`guestLeft`). */
function leaveSession(): void {
  memorySession = false;
  // From the sign-in page's own address (Forward after Back), what they left before still counts.
  if (!signInAsked()) leftAt = isLocalDocPath(location.hash.slice(2).split("/")) ? location.hash : null;
  try {
    localStorage.removeItem(SESSION_KEY);
    const [, , doc = null, tab = null] = leftAt?.split("/") ?? [];
    localStorage.setItem(LEFT_KEY, JSON.stringify({ at: Date.now(), doc, tab } satisfies GuestLeft));
  } catch {
    // Storage is off: nothing to remove, and no kept designs to bring to an account.
  }
  clearPrefetchedMe();
}

/**
 * Someone has an account now: called at every sign-in that succeeds, before anything else happens with it. Most pages
 * have ended the guest session already; one that shows the form inside it (a shared design) has not.
 */
export function signedIn(): void {
  noteAccount();
  if (!isGuest()) return;
  leaveSession();
  notify();
}

/** Ends the guest session: on to the sign-in page, or to `at` (a hash) that shows it. The guest's documents stay in this browser. */
export function endGuest(want: "login" | "register" = "login", at?: string): void {
  leaveSession();
  // On a phone the sign-in page has an address of its own, so Back leaves it (`opensAsGuest`). Elsewhere it stays the
  // front door, which is the sign-in page there.
  location.hash = at ?? (isPhoneScreen() ? SIGN_IN_PATH[want] : "#/");
  notify();
}

const SIGN_IN_PATH = { login: "#/signin", register: "#/signup" } as const;
export const isPhoneScreen = () => typeof window !== "undefined" && !!window.matchMedia?.(PHONE_QUERY).matches;

// ---- opening on a phone without a sign-in wall

/** The document a guest left for the sign-in page: "Continue as guest" goes back to it. */
let leftAt: string | null = null;
export const guestLeftAt = (): string => leftAt ?? "#/";

// ---- signing in from a guest session: their designs come along (guestCarry.ts)

/** A guest session that has just ended on the way to a sign-in: when, and the design and tab they were on. */
export interface GuestLeft {
  at: number;
  doc: string | null;
  tab: string | null;
}
const LEFT_KEY = "graphicad.guestLeft";
/** Time for a password reset by email; after that a sign-in is an ordinary one, perhaps someone else's. */
const LEFT_MS = 60 * 60 * 1000;

/** The guest session this sign-in follows, if it does. Kept in storage: single sign-on leaves the page and comes back. */
export function guestLeft(now = Date.now()): GuestLeft | null {
  try {
    const v = JSON.parse(read(LEFT_KEY) ?? "null") as GuestLeft | null;
    return v && typeof v.at === "number" && now - v.at < LEFT_MS && now >= v.at - 60_000 ? v : null;
  } catch {
    return null;
  }
}

/** They left from a page without a design, and `doc` was still being made: that is the one to open. */
export function noteGuestLeft(doc: string): void {
  const left = guestLeft();
  if (!left || left.doc) return;
  try {
    localStorage.setItem(LEFT_KEY, JSON.stringify({ ...left, doc } satisfies GuestLeft));
  } catch {
    /* storage off: nothing is carried either */
  }
}

export function forgetGuestLeft(): void {
  try {
    localStorage.removeItem(LEFT_KEY);
  } catch {
    /* storage off: there was none */
  }
}

let bringing: Promise<string | null> | null = null;

/**
 * The rest of a sign-in that ended a guest session, on whichever page it happened: their designs go into the account,
 * once, and what could not is said. Resolves with the design they had been on, to open it; null when there is none.
 */
export function bringGuestAlong(me: Me): Promise<string | null> {
  bringing ??= inOneTab(async () => {
    // Another tab has just done it.
    if (!guestLeft()) return null;
    const { path, note } = await import("./guestCarry")
      .then((m) => m.bringGuestDesigns(me))
      .catch(() => ({ path: null, note: { title: "Your designs didn't come along", description: sentences(phrase("Nothing is lost."), guestDesignsAre()) } }));
    forgetGuestLeft();
    // Until dismissed: it says where their work is.
    if (note) toast({ ...note, tone: "warning", duration: Infinity });
    return path;
  }).finally(() => {
    bringing = null;
  });
  return bringing;
}

/** Two tabs that both learn of the sign-in would each copy every design. */
function inOneTab<T>(run: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === "undefined" ? undefined : (navigator.locks as LockManager | undefined);
  return locks ? (locks.request("graphicad.guestCarry", run) as Promise<T>) : run();
}

/** Where a guest's designs are, in the words of the screen in front of them. */
export const guestPlace = () => phrase(isPhoneScreen() ? "on this phone" : "in this browser");
/** How someone signed in opens a design that is only there. */
export const guestDesignsAre = () => t("carry.open", { place: guestPlace() });

/** A document kept in this browser (localDocs.ts newLocalId): only the guest and local-mode app can open it. */
export const isLocalDocPath = (route: readonly string[]) => route[0] === "d" && !!route[1]?.startsWith("local-");

/** The sign-in page's own addresses on a phone, and which form each opens. */
export function signInRoute(route: readonly string[]): "login" | "register" | null {
  return route[0] === "signin" ? "login" : route[0] === "signup" ? "register" : null;
}
export const signInAsked = (): "login" | "register" | null => signInRoute(location.hash.replace(/^#\/?/, "").split("/"));

/**
 * Which form the address asks a guest to be shown, if any: the sign-in page's own address, an invitation (only its
 * link can say who is invited), or a single sign-on that came back without an account. The site's "Start designing"
 * (a bare `?signup`) asks for nothing a guest does not have.
 */
export function asksForAccount(route: readonly string[], search: string): "login" | "register" | null {
  const q = new URLSearchParams(search);
  return signInRoute(route) ?? (q.get("signup")?.includes("@") ? "register" : q.has("sso_error") ? "login" : null);
}

/** Takes `?signup`, `?forgot` and `?sso_error` off the address once they have done their job: a reload must not ask again. */
export function forgetSignInAsk(): void {
  const q = new URLSearchParams(location.search);
  const asks = ["signup", "forgot", "sso_error"].filter((k) => q.has(k));
  if (!asks.length) return;
  for (const k of asks) q.delete(k);
  const rest = q.toString();
  history.replaceState(history.state, "", `${location.pathname}${rest ? `?${rest}` : ""}${location.hash}`);
}

/** Someone signed in: from now on this browser opens on sign-in rather than as a guest. */
export function noteAccount(): void {
  try {
    localStorage.setItem(ACCOUNT_KEY, "1");
  } catch {
    /* storage off: nothing to remember it with */
  }
}

/**
 * Whether a signed-out visit goes straight in as a guest instead of to the sign-in page: on a phone, at the front
 * door. Asking to sign in goes to an address of its own (`signInRoute`); that, a link to a document, an invitation
 * (`?signup`), a failed single sign-on (`?sso_error`) and a browser that has had an account all get the sign-in page.
 * A document kept in this browser opens too: that is Back pressed on the sign-in page, and sign-in could not open it.
 */
export function opensAsGuest(v: { phone: boolean; enabled: boolean; route: readonly string[]; path: string; search: string; hadAccount: boolean }): boolean {
  if (!v.enabled || !v.phone || (v.path !== "/" && v.path !== "/index.html")) return false;
  if (isLocalDocPath(v.route)) return true;
  if (v.hadAccount) return false;
  const q = new URLSearchParams(v.search);
  if (q.has("signup") || q.has("sso_error")) return false;
  return !v.route[0];
}

/** `opensAsGuest` for this page, now. */
export function guestAtTheDoor(phone: boolean, route: readonly string[]): boolean {
  return opensAsGuest({ phone, enabled: GUEST_MODE, route, path: location.pathname, search: location.search, hadAccount: read(ACCOUNT_KEY) === "1" });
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

/**
 * Whether this tab is the one being looked at. A guest's design in one tab starts a guest session and the sign-in page
 * in another ends it: each would undo the other's for ever, so only the one in front decides who is there.
 */
export function useInFront(): boolean {
  return useSyncExternalStore(
    (f) => {
      document.addEventListener("visibilitychange", f);
      return () => document.removeEventListener("visibilitychange", f);
    },
    () => document.visibilityState !== "hidden",
    () => true,
  );
}

/** Who the server says is signed in here; null for nobody, or when it did not answer. */
export async function whoIsSignedIn(): Promise<Me | null> {
  const r = await (askedAhead("GET", "/auth/me") ?? fetch("/api/auth/me", { credentials: "include" })).catch(() => null);
  return r?.ok ? ((await r.json().catch(() => null)) as Me | null) : null;
}

/**
 * While `on`, asks the server once whether the guest in front of it has an account after all, and ends the guest
 * session if so. A person stuck like that stayed a guest for good: no page of a guest ever asked.
 */
export function useNoAccountBehind(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    let live = true;
    void whoIsSignedIn().then((me) => live && me && signedIn());
    return () => {
      live = false;
    };
  }, [on]);
}

/** Set by App: the local-mode pages are showing a guest session on a server, not a server-less install. */
export const GuestSession = createContext(false);
export const useGuestSession = () => useContext(GuestSession);

/** The guest's way back to an account, for a page header. */
export function GuestSignIn() {
  return (
    <Button variant="primary" size="md" icon={LogIn} onClick={() => endGuest()} className="sh-guest-signin">
      {phrase("Sign in")}
    </Button>
  );
}

// What a guest is told on the documents page now lives in i18n/messages (home.guestNote,
// and home.guestNoteKernel when the server builds a guest's solids: GC_GUEST_GEOMETRY).

let kernelProbe: Promise<boolean> | null = null;

/** Whether this server builds solids for guests (`guest_geometry` in /api/health); asked once per page load. */
export function guestKernel(): Promise<boolean> {
  kernelProbe ??= serverHealth()
    .then((j) => j?.guest_geometry === true)
    .catch(() => ((kernelProbe = null), false));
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
