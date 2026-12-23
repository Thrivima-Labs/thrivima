/**
 * A view-only link (route `#/share/<token>/<tab>`, made in the Share dialog):
 * anyone with the link sees the document, signed in or not. Nothing can change
 * here; "Copy to my workspace" makes the visitor their own copy to edit,
 * signing them in first when needed. It is offered only where the link's owner
 * allows it: the server refuses the others, and nobody should sign up for a no.
 * `?copy` on the route is that wish, and the sign-in form shows exactly while
 * it is there: Back takes it away, a sign-in that left the page (SSO) returns
 * to it. Someone who already has access to the document is offered the
 * document itself.
 */
import { phrase, phraseWith } from "../../i18n";
import { Copy, Eye, FolderOpen, Server } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { refreshPlatform } from "../../ai/platform";
import { api } from "../../api/http";
import type { DocDetail, Me } from "../../api/types";
import { orderedTabs, type Document } from "../../doc/types";
import { PartStudio } from "../../partstudio/PartStudio";
import { shareLinkRegen } from "../../partstudio/publicRegen";
import { AssemblyTab } from "../../tabs/AssemblyTab";
import { Button, EmptyState, friendlyError, Spinner, usePhone } from "../../ui";
import { DocumentShell } from "../DocumentShell";
import { fallbackExports } from "../ExportMenu";
import { bringGuestAlong, guestLeft, signedIn, whoIsSignedIn } from "../guest";
import { ShellPage } from "../NotFound";
import { setPaletteSelection } from "../palette/state";
import type { AppPrefs } from "../prefs";
import { useAsk } from "../router";
import { ensureProject } from "../server/docs";
import { clearPrefetchedMe } from "../server/prefetch";
import { Splash } from "../Splash";
import { DesignDidNotOpen, ViewOnlyMain } from "./ViewOnly";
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
  /** Whether visitors may take it: download files, and make their own copy. */
  can_export?: boolean;
  doc: Document;
}

type Loaded = { s: "loading" } | { s: "missing" } | { s: "error"; message: string } | { s: "ok"; shared: Shared };

const READ_ONLY = "View only. Copy it to your workspace to change it.";
const READ_ONLY_ASK = "View only. Ask its owner for a copy to change it.";
const NO_DOWNLOADS = "The link's owner hasn't allowed downloads. Ask them for the file.";


export function SharedDocumentPage({ token, tabId, go, prefs }: SharedDocumentPageProps) {
  const [state, setState] = useState<Loaded>({ s: "loading" });
  // undefined while asking the server who is signed in.
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [hasAccess, setHasAccess] = useState(false);
  const { asked, ask, back, drop } = useAsk("copy");
  const [copying, setCopying] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The same as `copying`, known at once and not at the next paint. */
  const making = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const phone = usePhone();

  useEffect(() => {
    let live = true;
    setState({ s: "loading" });
    fetch(`/api/share/${encodeURIComponent(token)}`, { credentials: "include" })
      .then(async (r) => {
        if (!live) return;
        if (r.status === 404) return setState({ s: "missing" });
        if (!r.ok) return setState({ s: "error", message: `The server answered ${r.status}.` });
        const shared = (await r.json()) as Shared;
        if (live) setState({ s: "ok", shared });
      })
      .catch((e) => live && setState({ s: "error", message: e instanceof Error ? e.message : String(e) }));
    void whoIsSignedIn().then((m) => {
      if (!live) return;
      // Back from single sign-on, which left before any page of ours could end the guest session.
      if (m) signedIn();
      setMe(m);
    });
    return () => {
      live = false;
    };
  }, [token, attempt]);

  const docId = state.s === "ok" ? state.shared.document.id : null;
  const canCopy = state.s === "ok" && state.shared.can_export !== false;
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
      making.current = true;
      setCopying(true);
      setProblem(null);
      try {
        const project = await ensureProject(account);
        const d = await api<DocDetail>("POST", `/share/${encodeURIComponent(token)}/copy`, { project_id: project });
        clearPrefetchedMe();
        go(`d/${d.id}/main`);
      } catch (e) {
        setProblem(phraseWith("Couldn't copy the document: {why}", { why: friendlyError(e, { 402: "your plan doesn't allow another document. See the plans to add more." }) }));
      } finally {
        making.current = false;
        setCopying(false);
      }
    },
    [token, go],
  );

  // The copy asked for before signing in is made once signed in. The wish leaves the address first: Back from the copy,
  // or a reload, would make another. A link that allows no copies drops it as well.
  useEffect(() => {
    if (!asked || me === undefined || state.s !== "ok" || (canCopy && !me)) return;
    drop();
    if (me && canCopy) void copy(me);
  }, [asked, me, state.s, canCopy, drop, copy]);
  const askCopy = () => (me ? void copy(me) : ask());

  // The coins on screen are the account's from now on, not the guest's.
  const authed = (m: Me) => {
    void refreshPlatform();
    setMe(m);
  };
  // What they made as a guest goes with them, after the copy: that is what they asked for, and a plan may have room for
  // one. Where the copy opens, the app does this itself (ServerApp).
  useEffect(() => {
    if (me && !asked && !copying && !making.current && guestLeft()) void bringGuestAlong(me);
  }, [me, asked, copying]);

  const session = useMemo(() => (state.s === "ok" ? new ViewerSession(state.shared.doc) : null), [state]);
  const regen = useMemo(() => shareLinkRegen(token), [token]);

  if (state.s === "missing") {
    return (
      <ShellPage prefs={prefs}>
        <EmptyState
          className="sh-notfound"
          icon={Eye}
          title={phrase("This link doesn't work any more")}
          description={phone ? "The person who sent it may have switched it off or deleted the design. Ask them for a new link." : "Its owner may have revoked it, or the document was deleted. Ask them for a new link."}
          primary={{ label: "Go to Thrivima", icon: FolderOpen, onClick: () => go("") }}
        />
      </ShellPage>
    );
  }
  if (state.s === "error") return <DesignDidNotOpen detail={state.message} onRetry={() => setAttempt((n) => n + 1)} go={go} prefs={prefs} />;
  if (state.s !== "ok" || !session) {
    return (
      <div className="sh-public-loading" role="status">
        <Spinner size={20} /> {phrase(phone ? "Opening the design…" : "Opening the shared document…")}
      </div>
    );
  }
  const { shared } = state;
  if (asked && me === null && canCopy) {
    const name = shared.document.name;
    return (
      <Suspense fallback={<Splash stage="Opening sign-in…" />}>
        <AuthPage
          reason={phone ? phraseWith("Then “{name}” is copied for you, and you can change your copy.", { name }) : `Sign in or create a free account to copy “${name}” to your workspace, where you can change it.`}
          // Back to the design they were looking at, with nothing copied.
          onBack={back}
          onGuest={back}
          onAuthed={authed}
        />
      </Suspense>
    );
  }
  const doc = shared.doc;
  const tabs = orderedTabs(doc);
  const active = doc.tabs[tabId ?? ""] ?? tabs[0];
  const readOnly = canCopy ? READ_ONLY : READ_ONLY_ASK;

  const tab = (
    <>
      {active?.kind.type === "part_studio" && (
        <PartStudio
          key={active.id}
          session={session}
          tabId={active.id}
          regen={regen}
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          onSelectionChange={setPaletteSelection}
          canExport={canCopy}
          exportBlockedReason={canCopy ? null : NO_DOWNLOADS}
          exactExportReason={canCopy ? null : NO_DOWNLOADS}
        />
      )}
      {active?.kind.type === "assembly" && (
        <AssemblyTab key={active.id} session={session} tabId={active.id} theme={prefs.theme} navPreset={prefs.navPreset} regenFor={(t, cfg) => regen.regen(doc, t, null, cfg)} />
      )}
      {active && active.kind.type !== "part_studio" && active.kind.type !== "assembly" && (
        <EmptyState icon={Server} title={phrase("Not shown on a view-only link")} description={canCopy ? "Components and Assemblies are shown here. Copy the document to your workspace to see this tab." : "Components and Assemblies are shown here."} />
      )}
    </>
  );

  return (
    <DocumentShell
      mode="local"
      session={session}
      name={shared.document.name}
      renameReadOnlyReason={readOnly}
      activeTabId={active?.id ?? null}
      tabPath={(id) => `share/${token}/${id}`}
      go={go}
      prefs={prefs}
      user={me?.user ?? null}
      readOnlyReason={readOnly}
      headerStart={phone ? undefined : <span className="sh-public-badge" title={phrase(readOnly)}><Eye size={14} aria-hidden="true" /> {phrase("View only")}</span>}
      headerEnd={phone ? undefined : (
        <span className="sh-share-actions">
          {problem && <span className="sh-share-problem" role="alert">{problem}</span>}
          {hasAccess && (
            <Button variant="secondary" size="md" icon={FolderOpen} onClick={() => go(`d/${shared.document.id}/main`)}>
              {phrase("Open document")}
            </Button>
          )}
          {canCopy && (
            <Button variant="primary" size="md" icon={Copy} loading={copying || asked} onClick={askCopy} title={me ? "Make your own copy to edit" : "Sign in or create an account, then make your own copy to edit"}>
              {phrase("Copy to my workspace")}
            </Button>
          )}
        </span>
      )}
      exportFallback={() => (canCopy ? fallbackExports(active?.kind.type) : fallbackExports(active?.kind.type, undefined, NO_DOWNLOADS))}
      thumbnailKey={`share:${shared.document.id}`}
    >
      {!phone ? tab : hasAccess ? (
        <ViewOnlyMain note="You can change this one." action="Open to edit" onAction={() => go(`d/${shared.document.id}/main`)}>{tab}</ViewOnlyMain>
      ) : canCopy ? (
        <ViewOnlyMain note="Your copy is yours to change." action="Make my own copy" busy={copying || asked} problem={problem} onAction={askCopy}>{tab}</ViewOnlyMain>
      ) : (
        <ViewOnlyMain note="Ask the maker for a copy.">{tab}</ViewOnlyMain>
      )}
    </DocumentShell>
  );
}
