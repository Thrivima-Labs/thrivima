import { cloud } from "../../cloud/registry";
import { phrase, tn, useI18n } from "../../i18n";
import { FolderOpen, GitBranch, RotateCw, Share2, TriangleAlert } from "lucide-react";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, wsUrl } from "../../api/http";
import type { DocDetail, Me } from "../../api/types";
import { changed, useOnChanged } from "../../collab/bus";
import { presenceColor } from "../../collab/format";
import { NotificationBell } from "../../collab/Notifications";
import { CollabPanels } from "../../collab/panels";
import { Presence } from "../../collab/Presence";
import { RemoteSession } from "../../doc/session";
import { orderedTabs, type Document, type Tab } from "../../doc/types";
import { DrawingTab } from "../../drawing/DrawingTab";
import { drawingViews } from "../../drawing/drawingViews";
import { LessonOverlay } from "../../learn/LessonOverlay";
import { useDocumentLesson } from "../../learn/lessonRun";
import { startServerLesson } from "../lessons";
import { exportFile } from "../../partstudio/exportFile";
import { PartStudio } from "../../partstudio/PartStudio";
import { serverRegen } from "../../partstudio/serverRegen";
import { AssemblyTab } from "../../tabs/AssemblyTab";
import { BomTab } from "../../tabs/BomTab";
import { CamTab } from "../../cam/CamTab";
import { ScadTab } from "../../tabs/ScadTab";
import { SimTab } from "../../tabs/SimTab";
import { CanvasTab } from "../../tabs/CanvasTab";
import { storeImage } from "../../media/images";
import { Badge, Button, EmptyState, friendlyError, runCommand, toast, useSimpleView } from "../../ui";
import { DocumentShell } from "../DocumentShell";
import { FollowFrame } from "../FollowFrame";
import { fallbackExports, type ServerExportFormat } from "../ExportMenu";
import type { ShellCommand } from "../commandMeta";
import { lessonCommands } from "../local/LocalDocumentPage";
import { clearNameEditRequest, hasNameEditRequest, takeShareRequest } from "../nameEdit";
import { NotFound, OpenFailed, ShellPage } from "../NotFound";
import { setPaletteSelection } from "../palette/state";
import type { AppPrefs } from "../prefs";
import { Splash } from "../Splash";
import { BranchMenu } from "./BranchMenu";
import { releaseSession, takeHeldSession } from "./heldSessions";
import { takePrefetchedDocDetail } from "./prefetch";

interface ServerDocumentProps {
  me: Me;
  docId: string;
  branch: string;
  tabId?: string;
  go: (p: string) => void;
  prefs: AppPrefs;
  onSignOut: () => void;
}

const VIEW_ONLY = "You can view this document but not change it";

export function ServerDocument({ me, docId, branch, tabId, go, prefs, onSignOut }: ServerDocumentProps) {
  // Lesson commands are labelled in the interface language: rebuild them when it changes.
  useI18n();
  const [detail, setDetail] = useState<DocDetail | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setError(null);
    const warm = attempt === 0 ? takePrefetchedDocDetail(docId) : null;
    (warm ?? api<DocDetail>("GET", `/documents/${docId}`))
      .then((d) => current && setDetail(d))
      .catch((e) => current && setError(e));
    return () => {
      current = false;
    };
  }, [docId, attempt]);
  // The page outlives a branch switch, so its branch list would too: a branch made elsewhere
  // (another person, the API, an agent) must be known before Reviews can propose it. Quiet: a
  // failure keeps the list it has. Not cancelled on cleanup, so StrictMode's rerun cannot drop it;
  // the merge only touches this document.
  const lastBranch = useRef(branch);
  const refreshBranches = useCallback(() => {
    api<DocDetail>("GET", `/documents/${docId}`)
      .then((d) => setDetail((cur) => (cur?.id === d.id ? { ...cur, branches: d.branches } : cur)))
      .catch(() => undefined);
  }, [docId]);
  useEffect(() => {
    if (branch === lastBranch.current) return;
    lastBranch.current = branch;
    refreshBranches();
  }, [branch, refreshBranches]);
  // Keep BranchMenu, ReviewsPanel and palette commands in sync even when the Versions dock is closed.
  useOnChanged("branches", refreshBranches);

  // The socket opens only for a document the server agreed to show: one it
  // refuses would fail the upgrade and retry in the background forever.
  // Created in an effect so StrictMode's mount, unmount, mount does not leave a closed session.
  const known = detail?.id === docId;
  // One session per branch. The page itself stays mounted across a branch
  // switch (ServerApp keys it by document), so the header, the element tabs
  // and the open dock panel stay put while the tab content reconnects.
  const [conn, setConn] = useState<{ session: RemoteSession; branch: string } | null>(null);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const activeTabRef = useRef<string | undefined>(tabId);
  activeTabRef.current = tabId;
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (!known) return;
    setSessionError(null);
    // An Assistant request still working here after the page was left kept its connection: carry on in that one.
    const s = takeHeldSession(docId, branch) ?? new RemoteSession(wsUrl(docId, branch), { id: docId, name: "", tabs: {} } as Document);
    s.onReject = (err) => {
      // A free-plan limit (a Component or Assembly too many): say so, with the way out.
      if (/^The free plan/.test(err)) {
        toast({ title: "Free plan limit", description: err, action: { label: "Choose a plan", run: () => cloud.openBilling?.(goRef.current) } });
        return;
      }
      toast({ tone: "danger", title: "Edit couldn't be saved", description: err });
    };
    s.onError = (err) => {
      setSessionError(err);
      if (/branch/i.test(err)) refreshBranches();
    };
    s.onBranch = (update) => {
      setDetail((cur) => {
        if (!cur || cur.id !== docId) return cur;
        return {
          ...cur,
          branches: cur.branches.map((b) =>
            b.name === branch
              ? {
                  ...b,
                  ...(update.name ? { name: update.name } : {}),
                  ...(typeof update.protected === "boolean" ? { protected: update.protected } : {}),
                }
              : b,
          ),
        };
      });
      changed("branches");
      if (update.name && update.name !== branch) {
        const suffix = activeTabRef.current ? `/${activeTabRef.current}` : "";
        goRef.current(`d/${docId}/${encodeURIComponent(update.name)}${suffix}`);
      }
    };
    setConn({ session: s, branch });
    return () => releaseSession(docId, branch, s);
  }, [known, docId, branch, attempt, refreshBranches]);
  const session = conn?.session ?? null;
  // The render between a branch switch and its new session still has the old one: show no content from it.
  const switching = !!conn && conn.branch !== branch;
  const regen = useMemo(() => serverRegen(docId, branch), [docId, branch]);
  const views = useMemo(() => drawingViews(docId, branch), [docId, branch]);
  // The Drawing tab's: part names, volumes and cut lists (its views are the server's hidden-line output), so no mesh it draws.
  const regenFor = useCallback((tab: string) => regen.regen(session?.doc() ?? ({ tabs: {} } as unknown as Document), tab, null, null, { meshQuality: "draft" }), [regen, session]);
  const [, force] = useState(0);
  useEffect(() => session?.subscribe(() => force((n) => n + 1)), [session]);
  const [editName] = useState(() => hasNameEditRequest(docId));
  useEffect(() => clearNameEditRequest(docId), [docId]);
  // A card's "Share…" on the home page opens the document with Share open (all roles: owners edit, others view read-only).
  const shareAsked = useRef<string | null>(null);
  useEffect(() => {
    if (!detail || detail.id !== docId || !session || shareAsked.current === docId) return;
    shareAsked.current = docId;
    if (takeShareRequest(docId)) runCommand("share.open");
  }, [detail, docId, session]);

  // Effective role, org-admin management, and branch protection.
  const role = session?.status() === "live" ? session.role() : (detail?.role ?? session?.role() ?? "viewer");
  const detailMeta = detail as (DocDetail & { org_id?: string; org_admin?: boolean; can_manage?: boolean }) | null;
  const orgAdmin =
    Boolean(detailMeta?.org_admin) ||
    (Boolean(detailMeta?.org_id) && me.orgs.some((o) => o.id === detailMeta?.org_id && (o.role === "admin" || o.role === "owner")));
  const serverCanManage = session?.status() === "live" ? session.serverCanManageFlag() : null;
  const canManage = role === "owner" || (serverCanManage !== null ? serverCanManage : Boolean(detailMeta?.can_manage) || orgAdmin);
  const currentBranch = detail?.branches.find((b) => b.name === branch);
  const branchProtected = session?.branchProtectedOverride() ?? Boolean(currentBranch?.protected);
  const roleCanEdit = role === "owner" || role === "editor";
  const protectedLocked = branchProtected && !canManage;
  // The free plan: after the trial only the creator's first documents can be edited
  // (server: store/billing.rs doc_plan); this one can still be opened and exported.
  const plan = detail?.id === docId ? detail.plan : undefined;
  const planLocked = Boolean(plan?.locked) && roleCanEdit;
  const canEdit = roleCanEdit && !protectedLocked && !planLocked;
  // Say so once when such a document opens, with the way out.
  const toldPlan = useRef<string | null>(null);
  const simple = useSimpleView();
  useEffect(() => {
    if (!planLocked || !plan || toldPlan.current === docId) return;
    toldPlan.current = docId;
    // The simple view names no plan: its home and a refused design say what a free account can do (cloud/designRoom.ts).
    if (simple) return void toast({ title: "You can only look at this design", description: tn("full.locked", plan.document_limit) });
    toast({
      title: "This document is read-only on the free plan",
      description: tn("plan.readOnly", plan.document_limit),
      action: { label: "Choose a plan", run: () => cloud.openBilling?.(goRef.current) },
    });
  }, [planLocked, plan, docId, simple]);
  useEffect(() => {
    if (!session) return;
    session.setAccessHints({
      branchProtected: Boolean(currentBranch?.protected),
      canManage: Boolean(detailMeta?.can_manage) || role === "owner" || orgAdmin,
    });
  }, [session, currentBranch?.protected, detailMeta?.can_manage, role, orgAdmin]);

  // Follow mode: track one collaborator's tab and camera.
  const [following, setFollowing] = useState<number | null>(null);
  useEffect(() => {
    setFollowing(null);
  }, [branch]);
  const docNow = session?.doc();
  const activeTabId = docNow ? (docNow.tabs[tabId ?? ""]?.id ?? orderedTabs(docNow)[0]?.id) : tabId;
  const leader = following != null && !switching ? session?.collaborators().find((u) => u.client === following) : undefined;
  const hasLeader = Boolean(leader);
  const leaderTab = leader?.presence?.tab;
  const followPrev = useRef<{ following: number | null; leaderTab: string | undefined; tabId: string | undefined }>({
    following: null,
    leaderTab: undefined,
    tabId: activeTabId,
  });
  useEffect(() => {
    const prev = followPrev.current;
    followPrev.current = { following, leaderTab, tabId: activeTabId };
    if (following == null) return;
    if (session && !switching && !hasLeader) {
      setFollowing(null);
      return;
    }
    const leaderMovedOrStarted = prev.following !== following || prev.leaderTab !== leaderTab;
    const userSwitchedTab = prev.following === following && prev.tabId !== activeTabId && prev.tabId !== undefined;
    if (userSwitchedTab && !leaderMovedOrStarted && activeTabId !== leaderTab) {
      setFollowing(null);
      return;
    }
    if (leaderTab && leaderTab !== activeTabId && session?.doc().tabs[leaderTab]) {
      go(`d/${docId}/${encodeURIComponent(branch)}/${leaderTab}`);
    }
  }, [following, hasLeader, leaderTab, activeTabId, session, switching, docId, branch, go]);
  useEffect(() => {
    if (following == null) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && setFollowing(null);
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [following]);
  const { lesson, run: lessonRun, start: setLesson, close: closeLesson } = useDocumentLesson(docId);
  const [selection, setSelection] = useState<string[]>([]);
  // References name entities of one branch's model; another branch starts with nothing picked.
  useEffect(() => setSelection([]), [branch]);
  // The palette's Suggested section reads what is selected (UX-C).
  const onSelection = useCallback((refs: string[]) => {
    setSelection(refs);
    setPaletteSelection(refs);
  }, []);
  const openTab = useCallback((id: string) => go(`d/${docId}/${encodeURIComponent(branch)}/${id}`), [go, docId, branch]);

  const page = { prefs, user: me.user, onTeam: () => go("team"), onSignOut };
  if (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return <NotFound kind="document" go={go} {...page} />;
    return <OpenFailed error={error} go={go} onRetry={() => setAttempt((n) => n + 1)} {...page} />;
  }
  if (!detail || !session) {
    return (
      <ShellPage {...page}>
        <Splash stage="Opening document…" />
      </ShellPage>
    );
  }
  if (sessionError) {
    const branchMissing = /branch/i.test(sessionError) && branch !== "main";
    return (
      <ShellPage {...page}>
        <EmptyState
          icon={TriangleAlert}
          title={branchMissing ? `Branch "${branch}" is no longer available` : "Connection closed"}
          description={sessionError}
          primary={
            branchMissing
              ? { label: "Open main", icon: GitBranch, onClick: () => go(`d/${docId}/main`) }
              : { label: "Go to documents", icon: FolderOpen, onClick: () => go("") }
          }
          secondary={
            branchMissing
              ? { label: "Go to documents", icon: FolderOpen, onClick: () => go("") }
              : {
                  label: "Try again",
                  icon: RotateCw,
                  onClick: () => {
                    setSessionError(null);
                    setAttempt((n) => n + 1);
                  },
                }
          }
          className="sh-notfound"
        />
      </ShellPage>
    );
  }

  const doc = session.doc();
  const tabs = orderedTabs(doc);
  const active: Tab | undefined = doc.tabs[tabId ?? ""] ?? tabs[0];
  const base = `d/${docId}/${encodeURIComponent(branch)}`;
  const protectedReason = `Branch "${branch}" is protected — create a branch and open a review to make changes`;
  const planReason = plan
    ? tn("plan.reason", plan.document_limit)
    : VIEW_ONLY;
  const readOnlyReason = canEdit ? undefined : planLocked ? planReason : protectedLocked ? protectedReason : VIEW_ONLY;
  const accessLabel = canEdit ? undefined : planLocked ? "Read-only: free plan" : protectedLocked ? "Protected" : role === "commenter" ? "Can comment" : "View only";

  const rename = async (name: string) => {
    const before = detail;
    setDetail({ ...detail, name });
    try {
      const d = await api<DocDetail>("PATCH", `/documents/${docId}`, { name });
      setDetail((cur) => (cur ? { ...cur, ...d, branches: cur.branches } : d));
    } catch (e) {
      setDetail(before);
      toast({ tone: "danger", title: "Couldn't rename the document", description: friendlyError(e) });
    }
  };
  const serverExport = async (format: ServerExportFormat) => {
    if (!active) return;
    try {
      await exportFile(docId, branch, active.id, format);
    } catch (e) {
      toast({ tone: "danger", title: "Export failed", description: friendlyError(e) });
    }
  };

  return (
    <DocumentShell
      mode="server"
      session={session}
      name={detail.name}
      onRename={roleCanEdit ? (n) => void rename(n) : undefined}
      renameReadOnlyReason={VIEW_ONLY}
      canDelete={role === "owner"}
      editNameOnOpen={editName && roleCanEdit}
      projectName={detail.project_name}
      activeTabId={active?.id ?? null}
      tabPath={(id) => `${base}/${id}`}
      go={go}
      prefs={prefs}
      user={me.user}
      onTeam={page.onTeam}
      onSignOut={onSignOut}
      readOnlyReason={readOnlyReason}
      accessLabel={accessLabel}
      exportFallback={() => fallbackExports(active?.kind.type, serverExport, detail.can_export ? undefined : "You don't have permission to export this document")}
      headerStart={
        <>
          <BranchMenu branch={branch} branches={detail.branches} onSwitch={(b) => go(`d/${docId}/${encodeURIComponent(b)}`)} />
          {!canEdit && (
            <Badge tone="neutral" variant="outline" className="sh-role">
              {accessLabel}
            </Badge>
          )}
          {planLocked && (
            <Button size="sm" variant="primary" onClick={() => cloud.openBilling?.(go)} title={planReason}>
              {phrase("Upgrade to edit")}
            </Button>
          )}
        </>
      }
      headerEnd={
        <>
          <Presence session={session} following={following} onFollow={setFollowing} />
          <NotificationBell go={go} />
          {cloud.DocumentHeaderExtras && (
            <Suspense fallback={null}>
              <cloud.DocumentHeaderExtras
                docId={docId}
                docName={detail.name}
                branch={branch}
                tab={active?.id}
                canShare={canManage}
                account={{ name: me.user.name, email: me.user.email }}
              />
            </Suspense>
          )}
          <Button variant={canManage ? "primary" : "secondary"} icon={Share2} onClick={() => runCommand("share.open")}>
            {phrase("Share")}
          </Button>
        </>
      }
      panels={
        <CollabPanels
          mode="server"
          session={session}
          docId={docId}
          branch={branch}
          me={me}
          doc={doc}
          role={role}
          canEdit={roleCanEdit}
          canEditBranch={canEdit}
          canManage={canManage}
          go={go}
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          tabId={active?.id}
          selection={selection}
          branches={detail.branches}
          onBranches={(b) => setDetail((d) => (d ? { ...d, branches: b } : d))}
          onMerged={(t) => go(`d/${docId}/${encodeURIComponent(t)}`)}
        />
      }
      userId={me.user.id}
      importServer={{ docId, branch }}
      thumbnailKey={docId}
      thumbnailUpload={{ docId, branch, canEdit: canEdit && (branch === "main" || detail.thumbnail_updated_at == null) }}
      commands={[
        ...detail.branches
          .filter((b) => b.name !== branch)
          .map(
            (b): ShellCommand => ({
              id: `branch.open.${b.name}`,
              label: `Switch to branch ${b.name}`,
              group: "navigate",
              icon: GitBranch,
              keywords: ["branch", "switch", b.name],
              description: b.protected ? "A protected branch: changes reach it through reviews." : "Open this document on that branch.",
              run: () => go(`d/${docId}/${encodeURIComponent(b.name)}`),
            }),
          ),
        ...lessonCommands(setLesson),
      ]}
    >
      {(switching || (session.status() === "connecting" && !tabs.length)) && <Splash stage={switching ? `Opening ${branch}…` : "Opening document…"} />}
      {!switching && active?.kind.type === "part_studio" && (
        <PartStudio
          // Keyed by branch too: a tab's state (selection, open dialog, camera) belongs to one branch's session.
          key={`${branch}/${active.id}`}
          session={session}
          tabId={active.id}
          regen={regen}
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          onOpenLearn={(k) => go(`learn/tool:${k}`)}
          onOpenTab={openTab}
          onSelectionChange={onSelection}
          followCamera={!leaderTab || leaderTab === active.id ? (leader?.presence?.camera ?? null) : null}
          canExport={detail.can_export}
          exportBlockedReason={detail.can_export ? null : "You don't have permission to export this document"}
          onExactExport={detail.can_export
            ? (opts) => exportFile(docId, branch, active.id, opts.format, { bodyId: opts.bodyId, quality: opts.quality, fileName: opts.fileName })
            : undefined}
          exactExportReason={detail.can_export ? null : "You don't have permission to export this document"}
        />
      )}
      {!switching && active?.kind.type === "scad" && <ScadTab key={`${branch}/${active.id}`} session={session} tabId={active.id} theme={prefs.theme} navPreset={prefs.navPreset} />}
      {!switching && active?.kind.type === "assembly" && (
        <AssemblyTab
          key={`${branch}/${active.id}`}
          branch={branch}
          session={session}
          tabId={active.id}
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          regenFor={(tab, cfg) => regen.regen(doc, tab, null, cfg)}
          regenPreviewFor={regen.previews ? (tab, cfg, ops, signal) => regen.regen(session.doc(), tab, null, cfg, { preview: ops, signal }) : undefined}
          regenBatchFor={regen.regenBatch ? (items, onItem, onError, signal) => regen.regenBatch!(doc, items, onItem, onError, signal) : undefined}
          onOpenTab={openTab}
        />
      )}
      {!switching && active?.kind.type === "bom" && <BomTab key={`${branch}/${active.id}`} session={session} tabId={active.id} />}
      {!switching && active?.kind.type === "cam" && (
        <CamTab key={`${branch}/${active.id}`} session={session} tabId={active.id} theme={prefs.theme} navPreset={prefs.navPreset} mode="server" docId={docId} branch={branch} />
      )}
      {!switching && active?.kind.type === "sim" && (
        <SimTab
          key={`${branch}/${active.id}`}
          session={session}
          tabId={active.id}
          docId={docId}
          branch={branch}
          mode="server"
          theme={prefs.theme}
          navPreset={prefs.navPreset}
          regenFor={(tab, cfg, preview, signal) => regen.regen(doc, tab, null, cfg, preview?.length || signal ? { preview, signal } : undefined)}
          regenBatchFor={regen.regenBatch ? (items, onItem, onError, signal) => regen.regenBatch!(doc, items, onItem, onError, signal) : undefined}
          onOpenTab={openTab}
        />
      )}
      {!switching && active?.kind.type === "canvas" && (
        <CanvasTab
          key={`${branch}/${active.id}`}
          session={session}
          tabId={active.id}
          docId={docId}
          mode="server"
          regenFor={(tab, cfg, preview, signal) => regen.regen(doc, tab, null, cfg, preview?.length || signal ? { preview, signal } : undefined)}
          onOpenTab={openTab}
          uploadImage={async (file) => {
            const s = await storeImage(docId, file);
            return { src: `/api/documents/${encodeURIComponent(docId)}/blobs/${encodeURIComponent(s.display)}`, hash: s.image };
          }}
        />
      )}
      {!switching && active?.kind.type === "drawing" && <DrawingTab key={`${branch}/${active.id}`} session={session} tabId={active.id} docId={docId} views={views} regenFor={regenFor} />}
      {lesson && <LessonOverlay key={lessonRun} lesson={lesson} session={session} docId={docId} onClose={closeLesson} onNext={(l) => void startServerLesson(me, l, go)} />}
      {leader && <FollowFrame name={leader.name} color={presenceColor(leader.id)} onStop={() => setFollowing(null)} />}
    </DocumentShell>
  );
}
