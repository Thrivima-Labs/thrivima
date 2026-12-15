/**
 * A view-only link (route `#/share/<token>/<tab>`, made in the Share dialog):
 * anyone with the link sees the document, signed in or not. Nothing can change
 * here; "Copy to my workspace" makes the visitor their own copy to edit,
 * signing them in first when needed. `?copy` on the route resumes that copy
 * after a sign-in that left the page (SSO). Someone who already has access to the
 * document is offered the document itself.
 */
import { phrase } from "../../i18n";
import { Copy, Eye, FolderOpen, Server } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/http";
import type { DocDetail, Me } from "../../api/types";
import { orderedTabs, type Document } from "../../doc/types";
import { PartStudio } from "../../partstudio/PartStudio";
import { shareLinkRegen } from "../../partstudio/publicRegen";
import { AssemblyTab } from "../../tabs/AssemblyTab";
import { Button, EmptyState, friendlyError, Spinner } from "../../ui";
import { DocumentShell } from "../DocumentShell";
import { fallbackExports } from "../ExportMenu";
import { endGuest, isGuest } from "../guest";
import { setPaletteSelection } from "../palette/state";
import type { AppPrefs } from "../prefs";
import { ensureProject } from "../server/docs";
import { clearPrefetchedMe } from "../server/prefetch";
import { Splash } from "../Splash";
import { ViewerSession } from "./viewerSession";
import "../tour/tour.css";

const AuthPage = lazy(() => import("../server/AuthPage").then((m) => ({ default: m.AuthPage })));

interface SharedDocumentPageProps {
  token: string;
  tabId?: string;
  go: (p: string) => void;
  prefs: AppPrefs;
}

interface Shared {
  document: { id: string; name: string };
  can_export: boolean;
  doc: Document;
}

type Loaded = { s: "loading" } | { s: "missing" } | { s: "error"; message: string } | { s: "ok"; shared: Shared };

const READ_ONLY = "View only. Copy it to your workspace to change it.";

/** The signed-in account, or null; a guest session counts as signed out. */
async function whoAmI(): Promise<Me | null> {
  if (isGuest()) return null;
  const r = await fetch("/api/auth/me", { credentials: "include" }).catch(() => null);
  return r?.ok ? ((await r.json()) as Me) : null;
}

/** The visitor asked for a copy before signing in (`?copy` after the route). */
const copyAsked = () => /[?&]copy\b/.test(location.hash);

export function SharedDocumentPage({ token, tabId, go, prefs }: SharedDocumentPageProps) {
  const [state, setState] = useState<Loaded>({ s: "loading" });
  // undefined while asking the server who is signed in.
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [hasAccess, setHasAccess] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [copying, setCopying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetch(`/api/share/${encodeURIComponent(token)}`, { credentials: "include" })
      .then(async (r) => {
        if (!live) return;
        if (r.status === 404) return setState({ s: "missing" });
        if (!r.ok) return setState({ s: "error", message: `The server answered ${r.status}.` });
        const shared = (await r.json()) as Shared;
        if (live) setState({ s: "ok", shared });
      })
      .catch((e) => live && setState({ s: "error", message: e instanceof Error ? e.message : String(e) }));
    void whoAmI().then((m) => live && setMe(m));
    return () => {
      live = false;
    };
  }, [token]);

  const docId = state.s === "ok" ? state.shared.document.id : null;
  useEffect(() => {
    if (!me || !docId) return setHasAccess(false);
    let live = true;
    // A 404 or 403 just means the link is this visitor's only way in.
    api("GET", `/documents/${docId}`).then(() => live && setHasAccess(true), () => live && setHasAccess(false));
    return () => {
      live = false;
    };
  }, [me, docId]);

  const copy = useCallback(
    async (account: Me) => {
      setCopying(true);
      setProblem(null);
      try {
        const project = await ensureProject(account);
        const d = await api<DocDetail>("POST", `/share/${encodeURIComponent(token)}/copy`, { project_id: project });
        // A guest who signed in to copy leaves the guest session: the copy is on their account.
        if (isGuest()) endGuest();
        clearPrefetchedMe();
        go(`d/${d.id}/main`);
      } catch (e) {
        setProblem(`Couldn't copy the document: ${friendlyError(e, { 402: "your plan doesn't allow another document. See the plans to add more." })}`);
        // Back to the plain link, so a reload doesn't try again.
        if (copyAsked()) go(`share/${token}`);
      } finally {
        setCopying(false);
      }
    },
    [token, go],
  );

  // A copy asked for before signing in: carry it out once signed in, once.
  const resumed = useRef(false);
  useEffect(() => {
    if (!copyAsked() || resumed.current || me === undefined || state.s !== "ok") return;
    resumed.current = true;
    if (me) void copy(me);
    else setSigningIn(true);
  }, [me, state.s, copy]);

  const askCopy = () => {
    if (me) return void copy(me);
    // The route remembers the intent, so an SSO sign-in that leaves the page comes back to the copy.
    go(`share/${token}${tabId ? `/${tabId}` : ""}?copy`);
    resumed.current = true;
    setSigningIn(true);
  };

  const session = useMemo(() => (state.s === "ok" ? new ViewerSession(state.shared.doc) : null), [state]);
  const regen = useMemo(() => shareLinkRegen(token), [token]);

  if (signingIn) {
    return (
      <Suspense fallback={<Splash stage="Opening sign-in…" />}>
        <AuthPage
          reason={`Sign in or create a free account to copy ${state.s === "ok" ? `“${state.shared.document.name}”` : "this document"} to your workspace, where you can change it.`}
          onAuthed={(m) => {
            clearPrefetchedMe();
            setSigningIn(false);
            setMe(m);
            void copy(m);
          }}
        />
      </Suspense>
    );
  }
  if (state.s === "missing") {
    return (
      <EmptyState
        className="sh-notfound"
        icon={Eye}
        title={phrase("This link doesn't work any more")}
        description="Its owner may have revoked it, or the document was deleted. Ask them for a new link."
        primary={{ label: "Go to Thrivima", icon: FolderOpen, onClick: () => go("") }}
      />
    );
  }
  if (state.s !== "ok" || !session) {
    return (
      <div className="sh-public-loading" role="status">
        {state.s === "error" ? <p>{phrase("Could not open this document:")} {state.message}</p> : <><Spinner size={20} /> {phrase("Opening the shared document…")}</>}
      </div>
    );
  }
  const { shared } = state;
  const doc = shared.doc;
  const tabs = orderedTabs(doc);
  const active = doc.tabs[tabId ?? ""] ?? tabs[0];

  return (
    <DocumentShell
      mode="local"
      session={session}
      name={shared.document.name}
      renameReadOnlyReason={READ_ONLY}
      activeTabId={active?.id ?? null}
      tabPath={(id) => `share/${token}/${id}`}
      go={go}
      prefs={prefs}
      user={me?.user ?? null}
      readOnlyReason={READ_ONLY}
      headerStart={<span className="sh-public-badge" title={READ_ONLY}><Eye size={14} aria-hidden="true" /> {phrase("View only")}</span>}
      headerEnd={
        <span className="sh-share-actions">
          {problem && <span className="sh-share-problem" role="alert">{problem}</span>}
          {hasAccess && (
            <Button variant="secondary" size="md" icon={FolderOpen} onClick={() => go(`d/${shared.document.id}/main`)}>
              {phrase("Open document")}
            </Button>
          )}
          <Button variant="primary" size="md" icon={Copy} loading={copying} onClick={askCopy} title={me ? "Make your own copy to edit" : "Sign in or create an account, then make your own copy to edit"}>
            {phrase("Copy to my workspace")}
          </Button>
        </span>
      }
      exportFallback={() => (shared.can_export ? fallbackExports(active?.kind.type) : fallbackExports(active?.kind.type, undefined, "The link's owner hasn't allowed downloads. Copy it to your workspace to export."))}
      thumbnailKey={`share:${shared.document.id}`}
    >
      {active?.kind.type === "part_studio" && (
        <PartStudio
          key={active.id}
          session={session}
          tabId={active.id}
          regen={regen}
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          onSelectionChange={setPaletteSelection}
          canExport={shared.can_export}
          exportBlockedReason={shared.can_export ? null : "The link's owner hasn't allowed downloads. Copy it to your workspace to export."}
          exactExportReason={shared.can_export ? null : "The link's owner hasn't allowed downloads. Copy it to your workspace to export."}
        />
      )}
      {active?.kind.type === "assembly" && (
        <AssemblyTab key={active.id} session={session} tabId={active.id} theme={prefs.theme} navPreset={prefs.navPreset} regenFor={(t, cfg) => regen.regen(doc, t, null, cfg)} />
      )}
      {active && active.kind.type !== "part_studio" && active.kind.type !== "assembly" && (
        <EmptyState icon={Server} title={phrase("Not shown on a view-only link")} description="Components and Assemblies are shown here. Copy the document to your workspace to see this tab." />
      )}
    </DocumentShell>
  );
}
