/**
 * The document panels in the right dock (contract C5, plan W1 and D-16):
 * Versions & history, Reviews, Releases and Comments. Each fills the dock's
 * body; DockHost draws the title and Close, moves focus in on open and back
 * to the rail button on close, and closes on Esc. The rail shows the number
 * of open reviews and open comment threads. The page places DockProvider,
 * DockHost and DockRail; `panel.<id>` commands (C4) open each panel.
 *
 * Server mode also registers every collaboration action as a command
 * (commands.ts, addendum UX-D) and routes what those commands show: a
 * thread, a review, a release, a comparison or the Share dialog. Links made
 * with "Copy link" (`#/d/<doc>/<branch>?comment=<id>`) open here as well.
 */
import { GitPullRequestArrow, GitPullRequestCreateArrow, History, MessageSquareText, Plus, Stamp } from "lucide-react";
import { lazy, type ReactNode, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/http";
import type { Branch, Me } from "../api/types";
import type { DocSession } from "../doc/session";
import type { Document } from "../doc/types";
import { type Command, IconButton, plural, useCommands } from "../ui";
import { useDock, useDockPanel } from "../ui/dock";
import type { NavPreset } from "../viewport/navigation";
import { watchCanvasClicks } from "./anchors";
import { AskHost } from "./ask";
import { clearCurrent, setCurrent, useOnChanged } from "./bus";
import { asCommands, type CollabEnv, collabCommands, localCollabCommands } from "./commands";
import { onCommentEvent } from "./commentEvents";
import type { CommentFocus } from "./CommentsPanel";
import { RowSkeletons } from "./bits";
import { type DeepLink, onDeepLink, requestDeepLink, takeDeepLink } from "./deepLink";
import { onReviewEvent } from "./reviewEvents";
import type { ReviewsView } from "./Reviews";
import { requestBlocked } from "./reviewRules";
import type { CompareRequest } from "./VersionsPanel";

// The panels load when first opened, so a document's first screen carries none of them.
const ShareDialog = lazy(() => import("./ShareDialog"));
const VersionsHistoryPanel = lazy(() => import("./VersionsPanel").then((m) => ({ default: m.VersionsHistoryPanel })));
const ReviewsPanel = lazy(() => import("./Reviews").then((m) => ({ default: m.ReviewsPanel })));
const ReleasesPanel = lazy(() => import("./Releases").then((m) => ({ default: m.ReleasesPanel })));
const CommentsPanel = lazy(() => import("./CommentsPanel").then((m) => ({ default: m.CommentsPanel })));

function Loading({ children }: { children: ReactNode }) {
  return (
    <Suspense
      fallback={
        <div className="co-panel" aria-busy="true">
          <RowSkeletons n={4} />
        </div>
      }
    >
      {children}
    </Suspense>
  );
}

/** Local mode: only Versions & history, which shows the session's micro-version history. */
export interface LocalCollabPanelsProps {
  mode: "local";
  session: DocSession;
}

/**
 * Server mode. `me` must keep its identity between renders; `doc` may be the
 * session's own document. Callbacks may be inline arrows.
 */
export interface ServerCollabPanelsProps {
  mode: "server";
  session: DocSession;
  docId: string;
  branch: string;
  me: Me;
  doc: Document;
  role?: ReturnType<DocSession["role"]>;
  canEdit: boolean;
  /** False when the open branch is protected and the caller cannot manage it. */
  canEditBranch?: boolean;
  /** True for document owners and org admins. */
  canManage?: boolean;
  go: (path: string) => void;
  theme: "dark" | "light";
  navPreset: NavPreset;
  /** The open element tab; a new comment is anchored to it. */
  tabId?: string;
  /** The selected references; a new comment is anchored to them. */
  selection: string[];
  branches: Branch[];
  /** The Versions panel reloaded the branch list and it changed. */
  onBranches: (branches: Branch[]) => void;
  /** A review was merged into `target`; the Reviews panel stays open on it. */
  onMerged: (target: string) => void;
}

export type CollabPanelsProps = LocalCollabPanelsProps | ServerCollabPanelsProps;

/** Dock panel ids, for `useDock().open(id)`. */
export const COLLAB_PANEL_IDS = {
  versions: "versions",
  reviews: "reviews",
  releases: "releases",
  comments: "comments",
} as const;

/** `?comment=<id>`, `?review=<id>` or `?release=<id>` after the document's route (a copied link). */
function linkInAddress(docId: string): DeepLink | null {
  const q = new URLSearchParams(location.hash.split("?")[1] ?? "");
  const comment = q.get("comment");
  const review = q.get("review");
  const release = q.get("release");
  if (comment) return { docId, panel: "comments", commentId: comment };
  if (review) return { docId, panel: "reviews", reviewId: review };
  if (release) return { docId, panel: "releases", releaseId: release };
  return null;
}

type DescribedCommand = Command & { description: string };

/**
 * Registers the document panels with the enclosing DockProvider: all four in
 * server mode, Versions & history in local mode. Returns what the page must
 * render beside them (the dialogs commands open).
 */
export function useCollabPanels(p: CollabPanelsProps): ReactNode {
  const dock = useDock();
  const server = p.mode === "server" ? p : null;
  const counts = useCounts(server?.docId ?? null, p.session);
  // Content keys: a fresh but equal array (`branches ?? []`) must not re-render the dock.
  const branchesKey = server?.branches.map((b) => `${b.id}:${b.name}:${b.protected}:${b.head_seq}`).join("\n");
  const selectionKey = server?.selection.join("\n");
  const role = server?.role ?? p.session.role();
  const canComment = role !== "viewer";
  const isOwner = server?.canManage ?? role === "owner";
  const canEditBranch = server?.canEditBranch ?? server?.canEdit ?? false;
  // Panel views live here, so the dock header's buttons and commands can switch them.
  const [reviewsView, setReviewsView] = useState<ReviewsView>({ kind: "list" });
  const [newRelease, setNewRelease] = useState<{ versionId?: string } | null>(null);
  // A notification, a link or a command names the item to show; `n` makes a repeat request a new one.
  const [commentFocus, setCommentFocus] = useState<CommentFocus | null>(null);
  const [releaseFocus, setReleaseFocus] = useState<{
    id: string;
    n: number;
    then?: "reject";
  } | null>(null);
  const [compare, setCompare] = useState<CompareRequest | null>(null);
  const [versionView, setVersionView] = useState<{ id: string; n: number } | null>(null);
  const [sharing, setSharing] = useState(false);
  const docId = server?.docId;
  // Only a change of document resets the views: an effect that runs again for the same one
  // (StrictMode's second mount) must not undo what a deep link just opened.
  const viewsOf = useRef(docId);
  useEffect(() => {
    if (viewsOf.current === docId) return;
    viewsOf.current = docId;
    clearCurrent();
    setReviewsView({ kind: "list" });
    setNewRelease(null);
    setCommentFocus(null);
    setReleaseFocus(null);
    setCompare(null);
    setVersionView(null);
  }, [docId]);
  const branch = server?.branch;
  const branchOf = useRef(branch);
  useEffect(() => {
    if (branchOf.current === branch) return;
    branchOf.current = branch;
    setCurrent("change", null);
  }, [branch]);
  // The dock's open() may be a fresh function each render; commands and links read the latest.
  const openRef = useRef(dock.open);
  useLayoutEffect(() => {
    openRef.current = dock.open;
  });
  useEffect(() => {
    if (!docId) return;
    const consume = () => {
      const link = takeDeepLink(docId);
      if (!link) return;
      if (link.panel === "reviews" && link.reviewId) setReviewsView({ kind: "detail", id: link.reviewId });
      if (link.panel === "comments" && link.commentId) setCommentFocus({ id: link.commentId, n: Date.now() });
      if (link.panel === "releases") {
        setNewRelease(null);
        if (link.releaseId) setReleaseFocus({ id: link.releaseId, n: Date.now() });
      }
      if (link.panel) openRef.current(link.panel);
    };
    const readAddress = () => {
      const fromAddress = linkInAddress(docId);
      if (fromAddress) requestDeepLink(fromAddress);
      consume();
    };
    readAddress();
    const offLink = onDeepLink(consume);
    window.addEventListener("hashchange", readAddress);
    return () => {
      offLink();
      window.removeEventListener("hashchange", readAddress);
    };
  }, [docId]);
  const blocked = server ? requestBlocked(server.branches) : null;
  // A comment made later is anchored where the click that made the selection landed, even when
  // the Comments panel was not open yet at that click.
  useEffect(() => {
    if (docId) watchCanvasClicks();
  }, [docId]);

  // ---------------------------------------------------------------- commands (UX-D)
  const env = useRef<CollabEnv | null>(null);
  const ui = useMemo<CollabEnv["ui"]>(
    () => ({
      openPanel: (id) => openRef.current(id),
      showComment: (id, then) => {
        setCommentFocus({ id, n: Date.now(), then });
        openRef.current(COLLAB_PANEL_IDS.comments);
      },
      compose: () => {
        setCommentFocus({ id: "", n: Date.now(), then: "compose" });
        openRef.current(COLLAB_PANEL_IDS.comments);
      },
      showReview: (id) => {
        setReviewsView({ kind: "detail", id });
        openRef.current(COLLAB_PANEL_IDS.reviews);
      },
      newReview: () => {
        setReviewsView({ kind: "new" });
        openRef.current(COLLAB_PANEL_IDS.reviews);
      },
      showRelease: (id, then) => {
        setNewRelease(null);
        setReleaseFocus({ id, n: Date.now(), then });
        openRef.current(COLLAB_PANEL_IDS.releases);
      },
      newRelease: (versionId) => {
        setNewRelease({ versionId });
        openRef.current(COLLAB_PANEL_IDS.releases);
      },
      compare: (from, label) => {
        setCompare({ from, label, n: Date.now() });
        openRef.current(COLLAB_PANEL_IDS.versions);
      },
      share: () => setSharing(true),
      openVersion: (id) => {
        setVersionView({ id, n: Date.now() });
        openRef.current(COLLAB_PANEL_IDS.versions);
      },
    }),
    [],
  );
  useLayoutEffect(() => {
    env.current = server
      ? {
          docId: server.docId,
          branch: server.branch,
          me: server.me,
          session: server.session,
          doc: server.doc,
          role,
          canEdit: server.canEdit,
          canEditBranch,
          isOwner,
          tabId: server.tabId,
          selection: server.selection,
          branches: server.branches,
          go: server.go,
          ui,
        }
      : null;
  });
  const serverMode = !!server;
  // Registered once per document: each command reads `env` when it runs.
  const actions = useMemo(() => asCommands(serverMode ? collabCommands(() => env.current) : localCollabCommands()), [serverMode, docId]);

  useDockPanel(
    {
      id: COLLAB_PANEL_IDS.versions,
      label: "Versions & history",
      icon: History,
      group: "document",
      order: 10,
      render: () => (
        <Loading>
          <VersionsHistoryPanel
            session={p.session}
            compare={compare}
            onCloseCompare={() => setCompare(null)}
            openVersion={versionView}
            server={
              server
                ? {
                    docId: server.docId,
                    branch: server.branch,
                    me: server.me,
                    canEdit: server.canEdit,
                    isOwner,
                    doc: server.doc,
                    go: server.go,
                    theme: server.theme,
                    navPreset: server.navPreset,
                    onBranches: server.onBranches,
                  }
                : undefined
            }
          />
        </Loading>
      ),
    },
    [p.session, server?.docId, server?.branch, server?.me, server?.canEdit, isOwner, server?.doc, server?.theme, server?.navPreset, compare, versionView],
  );

  useDockPanel(
    server && {
      id: COLLAB_PANEL_IDS.reviews,
      label: "Reviews",
      icon: GitPullRequestArrow,
      group: "document",
      order: 20,
      badge: () => counts.reviews,
      badgeLabel: (n) => plural(n, "open review", "open reviews"),
      actions: () =>
        reviewsView.kind === "list" && server.canEdit ? (
          // Tooltips beside header buttons, not under them: under, they would cover the panel's first row.
          <IconButton
            label="Request review"
            icon={GitPullRequestCreateArrow}
            size={28}
            tooltipSide="left"
            disabled={!!blocked}
            disabledReason={blocked ?? ""}
            onClick={() => setReviewsView({ kind: "new" })}
          />
        ) : null,
      render: () => (
        <Loading>
          <ReviewsPanel
            session={server.session}
            view={reviewsView}
            onViewChange={setReviewsView}
            docId={server.docId}
            branch={server.branch}
            me={server.me}
            role={role}
            canEdit={server.canEdit}
            canComment={canComment}
            isOwner={isOwner}
            branches={server.branches}
            doc={server.doc}
            theme={server.theme}
            navPreset={server.navPreset}
            onMerged={server.onMerged}
            onChanged={counts.loadReviews}
            onOpenVersions={() => dock.open(COLLAB_PANEL_IDS.versions)}
          />
        </Loading>
      ),
    },
    [server?.docId, server?.branch, server?.me, server?.session, role, server?.canEdit, canComment, isOwner, branchesKey, server?.doc, server?.theme, server?.navPreset, counts.reviews, reviewsView],
  );

  useDockPanel(
    server && {
      id: COLLAB_PANEL_IDS.releases,
      label: "Releases",
      icon: Stamp,
      group: "document",
      order: 30,
      actions: () => (server.canEdit && !newRelease ? <IconButton label="New release" icon={Plus} size={28} tooltipSide="left" onClick={() => setNewRelease({})} /> : null),
      render: () => (
        <Loading>
          <ReleasesPanel
            docId={server.docId}
            doc={server.doc}
            me={server.me}
            branch={server.branch}
            canEdit={server.canEdit}
            canManage={isOwner}
            creating={!!newRelease}
            initialVersion={newRelease?.versionId}
            onCreatingChange={(c) => setNewRelease(c ? {} : null)}
            onOpenVersions={() => dock.open(COLLAB_PANEL_IDS.versions)}
            focus={releaseFocus}
          />
        </Loading>
      ),
    },
    [server?.docId, server?.doc, server?.me, server?.branch, server?.canEdit, isOwner, newRelease, releaseFocus],
  );

  useDockPanel(
    server && {
      id: COLLAB_PANEL_IDS.comments,
      label: "Comments",
      icon: MessageSquareText,
      group: "document",
      order: 40,
      badge: () => counts.comments,
      badgeLabel: (n) => plural(n, "open comment", "open comments"),
      render: () => (
        <Loading>
          <CommentsPanel
            docId={server.docId}
            branch={server.branch}
            me={server.me}
            role={role}
            canComment={canComment}
            tabId={server.tabId}
            selection={server.selection}
            session={server.session}
            doc={server.doc}
            isOwner={isOwner}
            onChanged={counts.loadComments}
            focus={commentFocus}
          />
        </Loading>
      ),
    },
    [server?.docId, server?.branch, server?.me, role, canComment, server?.tabId, selectionKey, server?.session, server?.doc, isOwner, counts.comments, commentFocus],
  );

  // Contract C4: the palette, menus, shortcuts and agents reach the panels and actions by id.
  const panelCommands: DescribedCommand[] = [
    {
      id: "panel.versions",
      label: "Versions & history",
      group: "panel",
      icon: History,
      keywords: ["history", "versions", "branches", "changes"],
      description: "Opens the branches, saved versions and change history of this document.",
      run: () => dock.open(COLLAB_PANEL_IDS.versions),
    },
    ...(server
      ? [
          {
            id: "panel.reviews",
            label: "Reviews",
            group: "panel" as const,
            icon: GitPullRequestArrow,
            keywords: ["review", "merge", "pull request"],
            description: "Opens the design reviews of this document.",
            run: () => dock.open(COLLAB_PANEL_IDS.reviews),
          },
          {
            id: "panel.releases",
            label: "Releases",
            group: "panel" as const,
            icon: Stamp,
            keywords: ["release", "revision"],
            description: "Opens the releases of this document's parts.",
            run: () => dock.open(COLLAB_PANEL_IDS.releases),
          },
          {
            id: "panel.comments",
            label: "Comments",
            group: "panel" as const,
            icon: MessageSquareText,
            keywords: ["comment", "discussion", "mention"],
            description: "Opens the comment threads of this document, with their pins on the model.",
            run: () => dock.open(COLLAB_PANEL_IDS.comments),
          },
        ]
      : []),
  ];
  useCommands("document", [...panelCommands, ...actions], [serverMode, actions]);

  return server ? (
    <>
      <AskHost />
      {sharing && (
        <Suspense fallback={null}>
          <ShareDialog docId={server.docId} me={server.me} onClose={() => setSharing(false)} />
        </Suspense>
      )}
    </>
  ) : null;
}

/** useCollabPanels as an element, for a page whose session exists only after its early returns. */
export function CollabPanels(props: CollabPanelsProps) {
  return <>{useCollabPanels(props)}</>;
}

/**
 * Open reviews and open comment threads, for the rail badges. Comments follow
 * the document's WebSocket; both refresh when the page becomes visible again,
 * once a minute, and when a panel or command changes them.
 */
function useCounts(docId: string | null, session: DocSession) {
  const [reviews, setReviews] = useState<number | null>(null);
  const [comments, setComments] = useState<number | null>(null);
  const loadReviews = useCallback(() => {
    if (!docId) return;
    api<unknown[]>("GET", `/documents/${docId}/reviews?status=open`).then(
      (r) => setReviews(r.length),
      () => undefined,
    );
  }, [docId]);
  const loadComments = useCallback(() => {
    if (!docId) return;
    api<unknown[]>("GET", `/documents/${docId}/comments?status=open`).then(
      (c) => setComments(c.length),
      () => undefined,
    );
  }, [docId]);
  useOnChanged("reviews", loadReviews);
  useOnChanged("comments", loadComments);
  useEffect(() => {
    setReviews(null);
    setComments(null);
    loadReviews();
    loadComments();
  }, [loadReviews, loadComments]);
  useEffect(() => {
    if (!docId) return;
    let tc: ReturnType<typeof setTimeout> | undefined;
    let tr: ReturnType<typeof setTimeout> | undefined;
    const offComments = onCommentEvent(session, () => {
      clearTimeout(tc);
      tc = setTimeout(loadComments, 300);
    });
    const offReviews = onReviewEvent(session, () => {
      clearTimeout(tr);
      tr = setTimeout(loadReviews, 300);
    });
    return () => {
      clearTimeout(tc);
      clearTimeout(tr);
      offComments();
      offReviews();
    };
  }, [docId, session, loadComments, loadReviews]);
  useEffect(() => {
    if (!docId) return;
    const refresh = () => {
      if (document.visibilityState !== "visible") return;
      loadReviews();
      loadComments();
    };
    document.addEventListener("visibilitychange", refresh);
    const t = setInterval(refresh, 60_000);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      clearInterval(t);
    };
  }, [docId, loadReviews, loadComments]);
  return { reviews, comments, loadReviews, loadComments };
}
