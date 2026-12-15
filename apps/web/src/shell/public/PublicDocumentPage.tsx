/**
 * A published document, open to anyone (route `#/p/<doc>/<tab>`): signed in
 * or not, guest or not. The main branch's head, read-only; the server builds
 * its tabs (partstudio/publicRegen.ts), imports and all. Components and
 * Assemblies show as they do to a viewer; `?play=gait` starts the
 * assembly's first trajectory on a loop (the guest tour's robot dog).
 */
import { phrase } from "../../i18n";
import { Eye, Server } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { orderedTabs, type Document } from "../../doc/types";
import { PartStudio } from "../../partstudio/PartStudio";
import { publicRegen } from "../../partstudio/publicRegen";
import { AssemblyTab } from "../../tabs/AssemblyTab";
import { Button, EmptyState, Spinner } from "../../ui";
import { DocumentShell } from "../DocumentShell";
import { fallbackExports } from "../ExportMenu";
import { GuestSignIn, isGuest } from "../guest";
import { NotFound } from "../NotFound";
import { setPaletteSelection } from "../palette/state";
import type { AppPrefs } from "../prefs";
import { ViewerSession } from "./viewerSession";
import "../tour/tour.css";

interface PublicDocumentPageProps {
  docId: string;
  tabId?: string;
  go: (p: string) => void;
  prefs: AppPrefs;
}

type Loaded = { s: "loading" } | { s: "missing" } | { s: "error"; message: string } | { s: "ok"; name: string; doc: Document };

export function PublicDocumentPage({ docId, tabId, go, prefs }: PublicDocumentPageProps) {
  const [state, setState] = useState<Loaded>({ s: "loading" });
  useEffect(() => {
    let live = true;
    fetch(`/api/public/documents/${encodeURIComponent(docId)}`, { credentials: "include" })
      .then(async (r) => {
        if (!live) return;
        if (r.status === 404) return setState({ s: "missing" });
        if (!r.ok) return setState({ s: "error", message: `The server answered ${r.status}.` });
        const j = (await r.json()) as { name: string; doc: Document };
        if (live) setState({ s: "ok", name: j.name, doc: j.doc });
      })
      .catch((e) => live && setState({ s: "error", message: e instanceof Error ? e.message : String(e) }));
    return () => {
      live = false;
    };
  }, [docId]);
  const session = useMemo(() => (state.s === "ok" ? new ViewerSession(state.doc) : null), [state]);
  const regen = useMemo(() => publicRegen(docId), [docId]);

  if (state.s === "missing") return <NotFound kind="page" go={go} prefs={prefs} />;
  if (state.s !== "ok" || !session) {
    return (
      <div className="sh-public-loading" role="status">
        {state.s === "error" ? <p>{phrase("Could not open this document:")} {state.message}</p> : <><Spinner size={20} /> {phrase("Opening the published document…")}</>}
      </div>
    );
  }
  const doc = state.doc;
  const tabs = orderedTabs(doc);
  const active = doc.tabs[tabId ?? ""] ?? tabs[0];
  const guest = isGuest();

  return (
    <DocumentShell
      mode="local"
      session={session}
      name={state.name}
      renameReadOnlyReason="A published document is view only"
      activeTabId={active?.id ?? null}
      tabPath={(id) => `p/${docId}/${id}`}
      go={go}
      prefs={prefs}
      user={null}
      readOnlyReason="View only: a published document"
      headerStart={<span className="sh-public-badge"><Eye size={14} aria-hidden="true" /> {phrase("View only")}</span>}
      headerEnd={guest ? <GuestSignIn /> : <Button variant="primary" size="md" onClick={() => go("")}>{phrase("Open Thrivima")}</Button>}
      exportFallback={() => fallbackExports(active?.kind.type)}
      thumbnailKey={`public:${docId}`}
    >
      {active?.kind.type === "part_studio" && (
        <PartStudio key={active.id} session={session} tabId={active.id} regen={regen} theme={prefs.theme} navPreset={prefs.navPreset} onSelectionChange={setPaletteSelection} />
      )}
      {active?.kind.type === "assembly" && (
        <AssemblyTab key={active.id} session={session} tabId={active.id} theme={prefs.theme} navPreset={prefs.navPreset} regenFor={(t, cfg) => regen.regen(doc, t, null, cfg)} />
      )}
      {active && active.kind.type !== "part_studio" && active.kind.type !== "assembly" && (
        <EmptyState icon={Server} title={phrase("Not shown in a published document")} description="Components and Assemblies are shown here. Open the document on a Thrivima account to see this tab." />
      )}
    </DocumentShell>
  );
}
