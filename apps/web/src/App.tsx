import { cloud } from "./cloud/registry";
import { phrase } from "./i18n";
import { FolderOpen, KeyRound, RotateCw } from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { forgetServer, probeServer, serverSeenBefore } from "./api/http";
import { isLocalKernelReady, loadLocalKernel } from "./kernel/local";
import type { LessonMeta as Lesson } from "./learn/content";
import { AppCommands } from "./shell/AppCommands";
import { CoinsSheetHost } from "./shell/phone/CoinsSheet";
import { endMaking } from "./shell/phone/making";
import { MakingHost } from "./shell/phone/MakingHost";
import { ExamplePicture } from "./shell/home/examples/ExamplePicture";
import { LearnRoute } from "./shell/LearnRoute";
import { LocalDashboard } from "./shell/local/LocalDashboard";
import { listLocalDocs } from "./shell/local/localDocs";
import { lessonNote, startLocalLesson } from "./shell/lessons";
import { TopBar } from "./shell/local/TopBar";
import { NotFound, ShellPage } from "./shell/NotFound";
import { setPaletteDocumentSearch } from "./shell/palette/state";
import { type AppPrefs, usePrefs } from "./shell/prefs";
import { isServerOnlyPath, useRoute } from "./shell/router";
import { preloadServerDocument, ServerApp } from "./shell/server/ServerApp";
import { clearPrefetchedMe, prefetchDocDetail, prefetchMe } from "./shell/server/prefetch";
import { asksForAccount, endGuest, GuestSession, isGuest, useGuest, useInFront, useNoAccountBehind } from "./shell/guest";
import { endGuestWork } from "./shell/heldSessions";
import { GuestTour } from "./shell/tour/GuestTour";
import { settleSignOut, watchSignOut } from "./shell/signedOut";
import { Splash } from "./shell/Splash";
import { decodeSegment, EmptyState, friendlyError, relativeTime, useCommands, usePhone } from "./ui";
import { isSimpleView } from "./ui/layout/simpleView";
import { part } from "./ui/lib/parts";

// Dev-only design-system gallery (#/__ui). It loads lazily inside the DEV branch, so
// production builds drop its code and the stylesheets its sections import.
const Gallery = import.meta.env.DEV ? lazy(() => import("./ui/gallery/Gallery").then((m) => ({ default: m.Gallery }))) : null;

// A document (Component, viewport, three.js) is its own chunk, so the dashboard's first load
// doesn't carry it. ServerApp splits its document route the same way.
const LocalDocumentPage = lazy(part(() => import("./shell/local/LocalDocumentPage").then((m) => ({ default: m.LocalDocumentPage }))));
// A published document (#/p/<doc>/<tab>): anyone views it, signed in or not.
// A view-only link (#/share/<token>/<tab>): anyone with it views; copying it needs an account.
const SharedDocumentPage = lazy(part(() => import("./shell/public/SharedDocumentPage").then((m) => ({ default: m.SharedDocumentPage }))));
const PublicDocumentPage = lazy(part(() => import("./shell/public/PublicDocumentPage").then((m) => ({ default: m.PublicDocumentPage }))));
/** The kernel for a page that can't open without it. */
const neededKernel = part(loadLocalKernel, { any: true });

const subscribePath = (cb: () => void) => {
  window.addEventListener("popstate", cb);
  return () => window.removeEventListener("popstate", cb);
};

export function App() {
  const pathname = useSyncExternalStore(subscribePath, () => window.location.pathname);
  // Cloud site pages (/download, /contact, /feedback, /terms, /refunds) are plugged via `@cloud`.
  const site = cloud.sitePageFor?.(pathname) ?? null;
  const SiteApp = cloud.SiteApp;
  const Standalone = cloud.standaloneApp?.(pathname) ?? null;
  if (site && SiteApp) {
    return (
      <Suspense fallback={<Splash stage="Opening…" />}>
        <SiteApp initial={site} />
      </Suspense>
    );
  }
  if (Standalone) {
    return (
      <Suspense fallback={<Splash stage="Opening…" />}>
        <Standalone />
      </Suspense>
    );
  }
  return (
    <>
      <Workspace />
      <OnTheWay />
    </>
  );
}

/** What stands over a phone's screen from a tap on the home until the design is there. Beside the pages: they come and go under it. */
function OnTheWay() {
  const [route] = useRoute();
  return (
    <>
      {/* A ready-made design's picture. */}
      <ExamplePicture route={route} />
      {/* The words of a design being made. */}
      <MakingHost route={route} />
    </>
  );
}

/** The app itself: documents, dashboards, Learn and sign-in. */
function Workspace() {
  const [route, go] = useRoute();
  // On a phone the words are for someone making a thing, not for whoever runs the server.
  const phone = usePhone();
  const prefs = usePrefs();
  // Once, before anything reads what was typed here.
  useState(settleSignOut);
  useEffect(watchSignOut, []);
  const [loadedKernel, setKernel] = useState(false);
  // Another part of the app may have loaded it (shell/phone/warm.ts).
  const kernel = loadedKernel || isLocalKernelReady();
  const [server, setServer] = useState<boolean | null>(null);
  const [bootError, setBootError] = useState<unknown>(null);
  // Feature flag (shell/guest): a guest on a server gets the local-mode app, without an account.
  const guest = useGuest() && server === true;
  const wasGuest = useRef(guest);
  useEffect(() => {
    if (wasGuest.current && !guest) endGuestWork();
    wasGuest.current = guest;
  }, [guest]);
  // Forward to the phone's sign-in address after Back left it, or an invitation opened by someone who tried it as a guest.
  const wantsSignIn = guest ? asksForAccount(route, window.location.search) : null;
  const inFront = useInFront();
  useEffect(() => {
    if (!inFront) return;
    // The address itself, not only the route: "Continue as guest" has already left it, one event before the route follows.
    if (wantsSignIn && asksForAccount(window.location.hash.replace(/^#\/?/, "").split("/"), window.location.search)) endGuest(wantsSignIn);
  }, [wantsSignIn, inFront]);
  // A shared design asks who is there by itself (SharedDocumentPage), before it offers a copy.
  useNoAccountBehind(guest && route[0] !== "share");
  // A server this browser has used before that doesn't answer is restarting or down, not gone: falling
  // back to local mode then showed its documents as "not in this browser" (book survey 2D-08). Wait for it.
  const [serverDown, setServerDown] = useState(false);
  const [forcedLocal, setForcedLocal] = useState(false);
  const [probe, setProbe] = useState(0);
  useEffect(() => {
    if (forcedLocal) return;
    let stop = false;
    void probeServer().then((r) => {
      if (stop) return;
      if (r === "unreachable" && serverSeenBefore()) return setServerDown(true);
      setServerDown(false);
      setServer(r === "up");
    });
    return () => {
      stop = true;
    };
  }, [probe, forcedLocal]);
  useEffect(() => {
    if (!serverDown || forcedLocal) return;
    const t = window.setTimeout(() => setProbe((n) => n + 1), 3000);
    return () => window.clearTimeout(t);
  }, [serverDown, probe, forcedLocal]);
  // Only a document needs the geometry kernel (about 2 MB WASM). A document route
  // loads it at once; any other page warms it once the browser is idle, so the
  // dashboard paints without it and opening a document from there doesn't wait.
  const needsKernel = route[0] === "d" || route[0] === "p" || route[0] === "share";
  // Overlap auth, ServerDocument chunk, and document detail with /api/health + WASM boot
  // only when booting directly into ServerApp (never on #/p/, #/share/, or guest mode, where
  // an unconsumed null prefetch would bounce a later sign-in back to AuthPage).
  useEffect(() => {
    if (!serverSeenBefore()) return;
    if ((Gallery && route[0] === "__ui") || route[0] === "p" || route[0] === "share") return;
    if (isGuest() && !isServerOnlyPath(window.location.pathname)) return;
    const meP = prefetchMe();
    if (route[0] === "d" && route[1]) {
      const docId = route[1];
      preloadServerDocument();
      void meP.then((m) => {
        if (m) void prefetchDocDetail(docId).catch(() => undefined);
      });
    }
    // Only on initial boot; later navigations already have `me` and `ServerDocument`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (kernel) return;
    if (needsKernel) return void neededKernel().then(() => setKernel(true), setBootError);
    // A phone's home fetches it itself, after what is needed sooner (shell/phone/warm.ts), or not at all where data is dear.
    if (isSimpleView() && !route[0]) return;
    const load = () => void loadLocalKernel().then(() => setKernel(true), setBootError);
    const idle = window.requestIdleCallback ? window.requestIdleCallback(load, { timeout: 3000 }) : window.setTimeout(load, 1500);
    return () => (window.cancelIdleCallback ? window.cancelIdleCallback(idle) : window.clearTimeout(idle));
  }, [kernel, needsKernel, route[0]]);
  // What stands over the page must not hide this; and the internet may come back by itself.
  useEffect(() => {
    if (!bootError) return;
    endMaking();
    const again = () => (setBootError(null), neededKernel().then(() => setKernel(true), setBootError));
    addEventListener("online", again, { once: true });
    return () => removeEventListener("online", again);
  }, [bootError]);

  if (Gallery && route[0] === "__ui") {
    return (
      <Suspense fallback={null}>
        <Gallery prefs={prefs} />
      </Suspense>
    );
  }
  if (bootError && needsKernel) {
    return (
      <ShellPage prefs={prefs}>
        <EmptyState
          title={phrase("Thrivima couldn't start")}
          description={phone ? phrase("Check your internet, then reload.") : `The geometry kernel did not load. ${friendlyError(bootError)}`}
          primary={{ label: "Reload", icon: RotateCw, onClick: () => window.location.reload() }}
        />
      </ShellPage>
    );
  }
  if (serverDown && server === null) {
    return (
      <ShellPage prefs={prefs}>
        <EmptyState
          icon={RotateCw}
          title={phrase(phone ? "Thrivima isn't answering" : "Can't reach the Thrivima server")}
          description={phone ? phrase("This page tries again by itself. Your designs are safe.") : "It may be restarting. This page tries again every few seconds and opens where you were as soon as it answers; unfinished sketches are kept in this browser."}
          primary={{ label: phone ? "Try again" : "Try again now", icon: RotateCw, onClick: () => setProbe((n) => n + 1) }}
          secondary={{ label: phone ? "Use designs on this phone" : "Use this browser's documents", icon: FolderOpen, onClick: () => {
            forgetServer();
            clearPrefetchedMe();
            setForcedLocal(true);
            setServerDown(false);
            setServer(false);
          } }}
        />
      </ShellPage>
    );
  }
  if ((needsKernel && !kernel) || server === null) return <Splash stage={phone ? phrase("Opening Thrivima…") : needsKernel && !kernel ? "Loading geometry kernel…" : "Looking for a Thrivima server…"} />;
  if (route[0] === "p" && route[1]) {
    return (
      <GuestSession.Provider value={guest}>
        <Suspense fallback={<Splash stage={phone ? phrase("Opening your design…") : "Opening the document…"} />}>
          <PublicDocumentPage key={route[1]} docId={route[1]} tabId={route[2]} go={go} prefs={prefs} />
        </Suspense>
        <AppCommands prefs={prefs} go={go} />
        <CoinsSheetHost go={go} />
        <GuestTour go={go} />
      </GuestSession.Provider>
    );
  }
  if (route[0] === "share" && route[1]) {
    return (
      <GuestSession.Provider value={guest}>
        <Suspense fallback={<Splash stage={phone ? phrase("Opening your design…") : "Opening the document…"} />}>
          <SharedDocumentPage key={route[1]} token={route[1]} tabId={route[2]} go={go} prefs={prefs} />
        </Suspense>
        <AppCommands prefs={prefs} go={go} />
        <CoinsSheetHost go={go} />
      </GuestSession.Provider>
    );
  }
  const serverOnlyPath = isServerOnlyPath(window.location.pathname);
  return (
    <>
      {server && (!guest || serverOnlyPath) ? (
        <ServerApp route={route} go={go} prefs={prefs} />
      ) : (
        <GuestSession.Provider value={guest}>
          <LocalApp route={route} go={go} prefs={prefs} />
        </GuestSession.Provider>
      )}
      {/* Ctrl+K, "?" and Preferences on every page: dashboards, Learn, Team and documents. */}
      <AppCommands prefs={prefs} go={go} />
      {/* The coins page, over whatever page asked for it. */}
      <CoinsSheetHost go={go} />
      {/* The guest tour (shell/tour), over whatever page it has moved to. */}
      <GuestTour go={go} />
    </>
  );
}

const localLessonNote = (l: Lesson) => lessonNote(l, "local");

/** Local mode: documents live in this browser. */
function LocalApp({ route, go, prefs }: { route: string[]; go: (path: string) => void; prefs: AppPrefs }) {
  const phone = usePhone();
  // The palette finds this browser's documents by name.
  useEffect(() => {
    setPaletteDocumentSearch((q) =>
      listLocalDocs()
        .filter((d) => d.name.toLowerCase().includes(q.toLowerCase()))
        .map((d) => ({ id: d.id, name: d.name, detail: `Edited ${relativeTime(d.updated)}`, open: () => go(`d/${d.id}`) })),
    );
    return () => setPaletteDocumentSearch(null);
    // `go` only sets the hash; its identity does not matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Tokens belong to an account on a server: found, and disabled with the reason (plan §5.5).
  useCommands(
    "app",
    [
      {
        id: "account.tokens",
        label: "Personal access tokens",
        group: "settings",
        icon: KeyRound,
        keywords: ["api", "token", "pat", "mcp", "agent", "claude", "gemini", "antigravity", "sdk", "account"],
        description: "Make and revoke tokens for scripts and AI agents, and connect Claude Code, Claude Desktop, Cursor, Gemini CLI or Antigravity.",
        enabled: () => false,
        disabledReason: () => "Requires a Thrivima server",
        run: () => undefined,
      },
    ],
    [],
  );
  if (route[0] === "account") {
    return (
      <ShellPage prefs={prefs}>
        <EmptyState
          icon={KeyRound}
          title={phrase("Personal access tokens need a Thrivima server")}
          description="Tokens let scripts and AI agents use a Thrivima server as you. Here your documents live in this browser, without an account."
          primary={{ label: phone ? "Go to my designs" : "Go to documents", icon: FolderOpen, onClick: () => go("") }}
          className="sh-notfound"
        />
      </ShellPage>
    );
  }
  if (route[0] === "learn") {
    return (
      <div className="sh-page">
        <TopBar prefs={prefs} current="learn" />
        <LearnRoute topic={route[1] ? decodeSegment(route[1]) : undefined} go={go} onStartLesson={(l) => startLocalLesson(l, go)} lessonNote={localLessonNote} />
      </div>
    );
  }
  if (route[0] === "d" && route[1]) {
    return (
      <Suspense fallback={<Splash stage={phone ? phrase("Opening your design…") : "Opening document…"} />}>
        <LocalDocumentPage key={route[1]} docId={route[1]} tabId={route[2]} go={go} prefs={prefs} />
      </Suspense>
    );
  }
  if (route.length) return <NotFound kind="page" go={go} prefs={prefs} />;
  return <LocalDashboard go={go} prefs={prefs} />;
}
