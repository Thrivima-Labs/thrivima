/** Server mode: accounts, projects, real-time documents, versions, sharing, comments. */
import { cloud } from "../../cloud/registry";
import { phraseWith } from "../../i18n";
import { KeyRound, LogOut, ShieldCheck, Users } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { noteOwner } from "../../ai/agent/requestOwner";
import { onOpenRunDocument, runsOver, stopAllRuns } from "../../ai/agent/runs";
import { forgetPlatform, refreshPlatform } from "../../ai/platform";
import { api } from "../../api/http";
import type { DocInfo, Me } from "../../api/types";
import { setProgressScope } from "../../learn/progress";
import { decodeSegment, relativeTime, toast, useCommands, usePhone } from "../../ui";
import type { ShellCommand } from "../commandMeta";
import { bringGuestAlong, guestAtTheDoor, guestDesignsAre, guestLeft, guestPlace, isLocalDocPath, noteAccount, signInRoute, startGuest, useInFront, whoIsSignedIn } from "../guest";
import { setLessonAccount, startServerLesson } from "../lessons";
import { dropSessions } from "../heldSessions";
import { LearnRoute } from "../LearnRoute";
import { NotFound, PrivateDesign, ShellPage } from "../NotFound";
import { setPaletteDocumentSearch } from "../palette/state";
import type { AppPrefs } from "../prefs";
import { forgetPerson, tellSignedOut } from "../signedOut";
import { replaceHash, useAsk } from "../router";
import { part } from "../../ui/lib/parts";
import { Splash } from "../Splash";
import { abortApiRequests, trackApiRequests } from "./inflight";
import { clearPrefetch, prefetchDocDetail, takePrefetchedMe } from "./prefetch";
import { ServerDashboard } from "./ServerDashboard";
import { ServerHeader } from "./ServerHeader";

// Sign-in is not part of a signed-in first screen: it loads when it is needed.
// Nor are a document (Component, viewport, three.js) and Team, which the dashboard doesn't show.
const AuthPage = lazy(part(() => import("./AuthPage")));
const loadServerDocument = () => import("./ServerDocument");
const ServerDocument = lazy(part(() => loadServerDocument().then((m) => ({ default: m.ServerDocument }))));
/** Start downloading the ServerDocument chunk early while auth/WASM boot in parallel. */
export function preloadServerDocument(): void {
  // Lost on the way: the page asks for it again.
  void loadServerDocument().catch(() => undefined);
}
const TeamPage = lazy(part(() => import("../../collab/admin/TeamPage").then((m) => ({ default: m.TeamPage }))));
const ResetPassword = lazy(part(() => import("./AuthPage").then((m) => ({ default: m.ResetPassword }))));
const AccountPage = lazy(part(() => import("../account/AccountPage").then((m) => ({ default: m.AccountPage }))));

export function ServerApp({ route, go, prefs }: { route: string[]; go: (p: string) => void; prefs: AppPrefs }) {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [signingOut, setSigningOut] = useState(false);
  const userId = me?.user.id ?? null;
  useEffect(() => {
    let live = true;
    trackApiRequests();
    const warm = takePrefetchedMe();
    const p = warm ?? api<Me>("GET", "/auth/me").catch(() => null);
    void p.then((m) => {
      if (!live) return;
      setMe(m);
      // If we landed on a document route and haven't prefetched its detail yet, start immediately.
      if (m && route[0] === "d" && route[1]) {
        preloadServerDocument();
        void prefetchDocDetail(route[1]).catch(() => undefined);
      }
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Signing out first replaces the page with the splash, which unmounts it
  // and stops its polling (dashboard, notifications, the document socket);
  // then whatever is still in flight is cancelled before the session ends,
  // so no request comes back 401 afterwards.
  // Assistant requests go on after their document is left, but not after their user is: each saves what it finished.
  const signOut = useCallback(() => {
    stopAllRuns();
    setSigningOut(true);
  }, []);
  // "Open" on the notice of a request whose document is no longer open.
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => onOpenRunDocument((d) => goRef.current(`d/${d.docId}/${encodeURIComponent(d.branch ?? "main")}${d.tabId ? `/${d.tabId}` : ""}`)), []);
  useEffect(() => {
    if (!signingOut) return;
    // A request that is stopped here gets its coins back, and that has to be asked while the session is there. So has
    // one that ended a moment ago.
    stopAllRuns();
    runsOver(4000)
      .then(() => (userId ? forgetPerson(userId) : undefined))
      .then(() => {
        dropSessions();
        abortApiRequests();
        clearPrefetch();
        return api("POST", "/auth/logout");
      })
      .catch(() => undefined)
      .finally(() => {
        if (userId) tellSignedOut(userId);
        forgetPlatform();
        setMe(null);
        setSigningOut(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signingOut]);

  // Before the requests of this page: each is written down with its person (unfinished.ts).
  useEffect(() => noteOwner(me === undefined ? null : (me?.user.id ?? "guest")), [me]);
  // Nobody is signed in (the session ran out, or a guest came to sign in): a request a left design kept running ends too.
  useEffect(() => {
    if (me !== null) return;
    stopAllRuns();
    dropSessions();
  }, [me]);

  // Lesson progress belongs to the account, not to the browser: the server keeps it.
  useEffect(() => setProgressScope(userId, { server: true }), [userId]);
  // Cloud-only post-sign-in hooks (e.g. partner referral claim): no-op in open-core builds.
  useEffect(() => {
    if (!userId) return;
    noteAccount();
    // Before this the page may have held a guest's coins and prices: ask for this account's.
    void refreshPlatform();
    cloud.onAuthed?.();
  }, [userId]);
  useEffect(() => {
    setLessonAccount(me ?? null);
    return () => setLessonAccount(null);
  }, [me]);

  // The palette searches the server's documents, only while someone is signed in (a 401 would be an error).
  const signedIn = !!me && !signingOut;
  useEffect(() => {
    if (!signedIn) return;
    setPaletteDocumentSearch(async (q) => {
      const docs = await api<DocInfo[]>("GET", `/documents?${new URLSearchParams({ q, limit: "8" })}`);
      return docs.map((d) => ({ id: d.id, name: d.name, detail: `${d.project_name} · Edited ${relativeTime(d.updated_at)}`, open: () => go(`d/${d.id}/main`) }));
    });
    return () => setPaletteDocumentSearch(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signedIn]);

  const hasEnterpriseSso = Boolean(cloud.orgEnterpriseTabs?.length);
  const commands: ShellCommand[] = signedIn
    ? [
        {
          id: "nav.team",
          label: "Team and admin",
          group: "navigate",
          icon: Users,
          keywords: hasEnterpriseSso ? ["members", "organisation", "invite", "sso", "scim", "webhooks", "2fa"] : ["members", "organisation", "invite", "webhooks", "2fa"],
          description: hasEnterpriseSso ? "Members, teams, invitations, single sign-on and webhooks." : "Members, teams, invitations, security and webhooks.",
          run: () => go("team"),
        },
        { id: "account.tokens", label: "Personal access tokens", group: "settings", icon: KeyRound, keywords: ["api", "token", "pat", "mcp", "agent", "claude", "gemini", "antigravity", "sdk", "account"], description: "Make and revoke tokens for scripts and AI agents, and connect Claude Code, Claude Desktop, Cursor, Gemini CLI or Antigravity.", run: () => go("account/tokens") },
        { id: "account.security", label: "Two-step verification", group: "settings", icon: ShieldCheck, keywords: ["2fa", "mfa", "totp", "authenticator", "security", "recovery codes", "account"], description: "Turn on a second sign-in step with an authenticator app, or make new recovery codes.", run: () => go("account/security") },
        { id: "account.signOut", label: "Sign out", group: "settings", icon: LogOut, keywords: ["log out", "logout"], description: "End this session in this browser.", run: signOut },
      ]
    : [];
  useCommands("app", commands, [signedIn]);

  // A phone's first visit goes straight to making something; signing in is a button there, not a wall here.
  const phone = usePhone();
  const asGuest = me === null && !signingOut && guestAtTheDoor(phone, route);
  const inFront = useInFront();
  const waited = useRef(false);
  useEffect(() => {
    if (!asGuest) return;
    if (!inFront) return void (waited.current = true);
    if (!waited.current) return startGuest(location.hash || "#/");
    // They were in another tab meanwhile, perhaps to sign in there.
    let live = true;
    void whoIsSignedIn().then((m) => {
      if (!live) return;
      waited.current = false;
      if (m) setMe(m);
      else startGuest(location.hash || "#/");
    });
    return () => {
      live = false;
    };
  }, [asGuest, inFront]);

  // This sign-in ended a guest session: what they made goes into the account first, and the design they were on opens
  // (shell/guestCarry.ts). Read once per account: the mark goes when that is done.
  const fromGuest = useMemo(() => !!me && guestLeft() !== null, [me]);
  const [brought, setBrought] = useState(false);
  const bringing = fromGuest && !brought && !signingOut;
  useEffect(() => {
    if (!bringing || !me) return;
    let live = true;
    // The Assistant opens with the design: with the account's coins, not the ones the guest had left.
    void refreshPlatform();
    void bringGuestAlong(me).then((path) => {
      if (!live) return;
      if (path) replaceHash(path);
      setBrought(true);
    });
    return () => {
      live = false;
    };
  }, [bringing, me]);

  // A link to a design with nobody signed in. A phone says so first; the form has its place in the address, so Back leaves it.
  const locked = me === null && phone && route[0] === "d" && !!route[1] && !isLocalDocPath(route);
  const signInHere = useAsk("signin");
  useEffect(() => {
    if (me && signInHere.asked) signInHere.drop();
  }, [me, signInHere]);

  // Signed in at the phone's sign-in address: on to the documents.
  const atSignIn = !!me && !bringing && signInRoute(route) !== null;
  useEffect(() => {
    if (atSignIn) replaceHash("");
  }, [atSignIn]);

  // Back from there to a design kept in this browser, which an account can't open: its copy in the account opens instead.
  const guestDesign = me && !bringing && isLocalDocPath(route) ? route[1] : null;
  useEffect(() => {
    if (!guestDesign || !me) return;
    let live = true;
    void import("../guestCarry")
      .then((m) => m.accountCopy(guestDesign, me), () => null)
      .then((path) => {
        if (!live) return;
        if (!path) toast({ title: phraseWith("That design is only {place}", { place: guestPlace() }), description: guestDesignsAre(), tone: "warning" });
        replaceHash(path ?? "");
      });
    return () => {
      live = false;
    };
  }, [guestDesign, me]);

  if (window.location.pathname === "/reset-password") {
    return (
      <Suspense fallback={<Splash stage="Opening…" />}>
        <ResetPassword />
      </Suspense>
    );
  }
  if (signingOut) return <Splash stage="Signing out…" />;
  if (me === undefined) return <Splash stage="Connecting to Thrivima…" />;
  if (asGuest) return <Splash stage="Opening Thrivima…" />;
  if (locked && !signInHere.asked) return <PrivateDesign go={go} prefs={prefs} onSignIn={signInHere.ask} />;
  if (!me) {
    return (
      <Suspense fallback={<Splash stage="Opening sign-in…" />}>
        <AuthPage onAuthed={setMe} onBack={locked ? signInHere.back : undefined} />
      </Suspense>
    );
  }
  if (bringing) return <Splash stage="Bringing your designs with you…" />;
  const CheckoutReturn = cloud.CheckoutReturn;
  if (CheckoutReturn && cloud.isBillingReturnPath?.(window.location.pathname)) {
    return (
      <ShellPage prefs={prefs} user={me.user} onTeam={() => go("team")} onSignOut={signOut}>
        <Suspense fallback={<Splash stage="Checking your payment…" />}>
          <CheckoutReturn go={go} />
        </Suspense>
      </ShellPage>
    );
  }
  if (atSignIn || guestDesign) return <Splash stage="Opening Thrivima…" />;
  const PlanModal = cloud.PlanRequiredModal;
  return (
    <>
      <SignedIn route={route} go={go} prefs={prefs} me={me} signOut={signOut} />
      {/* A refused new document (402: the free trial is over) offers the plans, from any screen. */}
      {PlanModal && (
        <Suspense fallback={null}>
          <PlanModal go={go} />
        </Suspense>
      )}
    </>
  );
}

/**
 * The branch in a document route. Links encode it (`feature%2Fx`, so a "/" in a branch name can't split
 * the route), so it is decoded here; a malformed escape is taken as written.
 */
export function branchFromRoute(segment: string | undefined): string {
  if (!segment) return "main";
  return decodeSegment(segment);
}

function SignedIn({ route, go, prefs, me, signOut }: { route: string[]; go: (p: string) => void; prefs: AppPrefs; me: Me; signOut: () => void }) {
  if (route[0] === "d" && route[1]) {
    // Keyed by the document only: switching or creating a branch keeps the page,
    // its header and the open dock panel; ServerDocument reconnects to the branch.
    return (
      <Suspense fallback={<Splash stage="Opening document…" />}>
        <ServerDocument key={route[1]} me={me} docId={route[1]} branch={branchFromRoute(route[2])} tabId={route[3]} go={go} prefs={prefs} onSignOut={signOut} />
      </Suspense>
    );
  }
  if (route[0] === "team") {
    // Team draws the shared AppHeader itself now (S6), with this page's sign-out; the palette is app-wide.
    return (
      <Suspense fallback={<Splash stage="Opening Team…" />}>
        <TeamPage me={me} go={go} prefs={prefs} onSignOut={signOut} />
      </Suspense>
    );
  }
  if (route[0] === "account") {
    return (
      <Suspense fallback={<Splash stage="Opening account settings…" />}>
        <AccountPage me={me} go={go} prefs={prefs} onSignOut={signOut} section={route[1]} sub={route[2]} />
      </Suspense>
    );
  }
  if (route[0] === "learn") {
    // Learn keeps the signed-in header: the account, Team and notifications stay where they are (SH-14).
    return (
      <div className="sh-page">
        <ServerHeader me={me} current="learn" go={go} prefs={prefs} onSignOut={signOut} />
        <LearnRoute topic={route[1] ? decodeSegment(route[1]) : undefined} go={go} onStartLesson={(l) => void startServerLesson(me, l, go)} />
      </div>
    );
  }
  if (route.length && route[0] !== "") return <NotFound kind="page" go={go} prefs={prefs} user={me.user} onTeam={() => go("team")} onSignOut={signOut} />;
  return <ServerDashboard me={me} go={go} prefs={prefs} onSignOut={signOut} />;
}
