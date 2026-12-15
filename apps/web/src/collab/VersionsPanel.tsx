/**
 * The "Versions & history" dock panel (D-16, CO-10): the document's branches
 * and named versions above its change history, in one panel. Local mode has
 * no branches or versions; it shows the history.
 *
 * Every branch, version and change has a context menu (addendum UX-B):
 * switch, compare with the current branch, branch from it, restore it,
 * release it, rename, protect or delete, each a command (commands.ts). A
 * comparison asked for by a menu or a command shows at the top.
 *
 * `.history-drawer` stays on the panel's root and `.list-row` on change rows
 * only (e2e contract, plan section 4.3).
 */
import { phrase } from "../i18n";
import { Box, Copy, Ellipsis, GitBranch, GitBranchPlus, GitCompare, GitMerge, GitPullRequestArrow, Lock, Milestone, Network, List, Search, X } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/http";
import type { Branch, Me, MergeEvent, Version } from "../api/types";
import type { DocSession } from "../doc/session";
import type { Document } from "../doc/types";
import { Badge, Button, EmptyState, friendlyError, IconButton, type MenuItem, openContextMenuAt, Panel, plural, runCommand, Segmented, toast, Tooltip, usePersistentState } from "../ui";
import type { NavPreset } from "../viewport/navigation";
import { RelTime, RowSkeletons } from "./bits";
import { BranchGraph } from "./BranchGraph";
import { type BranchMeta, buildBranchGraph, type TreeFilter } from "./branchGraph";
import { branchNameProblem } from "./branchName";
import { changed, setCurrent, useOnChanged } from "./bus";
import { commandItem, copyText } from "./commands";
import { cx } from "./cx";
import { HistoryPanel } from "./HistoryPanel";
import { useLatest } from "./hooks";
import { NameForm } from "./NameForm";
import type { DocDiff } from "./diffChanges";
import { DiffModal } from "./DiffModal";
import { DiffView } from "./DiffView";
import { VersionView } from "./VersionView";
import { compact, rovingKeys, rowMenu, suggested } from "./rowMenu";

/** gc-server branch metadata (re-exported for HistoryPanel and callers). */
export type BranchInfo = Branch;

/** A comparison to show: `from` is a DocRef (`version:<id>`, `branch:<name>`, `seq:<branch>:<n>`), compared with the current branch. */
export interface CompareRequest {
  from: string;
  label: string;
  n: number;
}

export interface VersionsHistoryProps {
  session: DocSession;
  compare?: CompareRequest | null;
  onCloseCompare?: () => void;
  /** A version to open read-only (a command or link asked); `n` repeats the request. */
  openVersion?: { id: string; n: number } | null;
  /** Absent in local mode. */
  server?: {
    docId: string;
    branch: string;
    me: Me;
    canEdit: boolean;
    isOwner?: boolean;
    doc: Document;
    go: (path: string) => void;
    theme: "dark" | "light";
    navPreset: NavPreset;
    /** Called when the branch list loaded and differs from the last one reported. */
    onBranches: (branches: Branch[]) => void;
  };
}

export function VersionsHistoryPanel({ session, server, compare, onCloseCompare, openVersion }: VersionsHistoryProps) {
  const [branches, setBranches] = useState<BranchInfo[] | null>(null);
  const [versions, setVersions] = useState<Version[] | null>(null);
  const [merges, setMerges] = useState<MergeEvent[]>([]);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const docId = server?.docId;
  const activeBranch = server?.branch;
  const meUser = server?.me.user;
  // The page re-renders on every report, so its callback may change identity each time;
  // read it through a ref so loading never depends on it (the prelude's refetch loop).
  const onBranches = useLatest(server?.onBranches);
  const reported = useRef<string | null>(null);

  const loadBranches = useCallback(async () => {
    if (!docId) return;
    const b = await api<BranchInfo[]>("GET", `/documents/${docId}/branches`);
    setBranches(b);
    if (reported.current !== key(b)) {
      reported.current = key(b);
      onBranches.current?.(b);
    }
  }, [docId, onBranches]);

  const loadVersions = useCallback(async () => {
    if (!docId) return;
    try {
      setVersions(await api<Version[]>("GET", `/documents/${docId}/versions`));
      setVersionsError(null);
    } catch (e) {
      setVersionsError(friendlyError(e));
      setVersions((v) => v ?? []);
    }
  }, [docId]);

  const loadMerges = useCallback(async () => {
    if (!docId) return;
    setMerges(await api<MergeEvent[]>("GET", `/documents/${docId}/merges`).catch(() => []));
  }, [docId]);

  useEffect(() => {
    loadBranches().catch(() => setBranches((b) => b ?? []));
  }, [loadBranches]);
  useEffect(() => {
    void loadVersions();
  }, [loadVersions]);
  useEffect(() => {
    void loadMerges();
  }, [loadMerges]);

  useOnChanged(
    "branches",
    useCallback(() => {
      void loadBranches().catch(() => undefined);
      void loadMerges();
    }, [loadBranches, loadMerges]),
  );
  useOnChanged("versions", loadVersions);
  useOnChanged(
    "history",
    useCallback(() => {
      void loadBranches().catch(() => undefined);
      void loadMerges();
    }, [loadBranches, loadMerges]),
  );

  // Keep the current branch's change count and latest editor live as ops arrive on the session.
  useEffect(() => {
    if (!activeBranch) return;
    const syncLiveHead = () => {
      const hist = session.history();
      const latest = hist.at(-1);
      if (!latest) return;
      setBranches((prev) => {
        if (!prev) return prev;
        const idx = prev.findIndex((b) => b.name === activeBranch);
        if (idx < 0 || latest.seq <= prev[idx].head_seq) return prev;
        const collab = session.collaborators().find((c) => c.id === latest.user);
        const editorName = collab?.name ?? (meUser && latest.user === meUser.id ? meUser.name : prev[idx].last_editor?.name);
        const next = prev.slice();
        next[idx] = {
          ...prev[idx],
          head_seq: latest.seq,
          last_op_at: latest.time,
          ...(editorName ? { last_editor: { id: latest.user, name: editorName } } : {}),
        };
        return next;
      });
    };
    syncLiveHead();
    return session.subscribe(syncLiveHead);
  }, [session, activeBranch, meUser]);

  return (
    <div className="history-drawer co-panel">
      {server ? (
        <>
          {compare && <CompareSection key={compare.n} {...server} request={compare} onClose={() => onCloseCompare?.()} />}
          <BranchesVersionsSection
            {...server}
            branches={branches}
            versions={versions}
            merges={merges}
            versionsError={versionsError}
            reloadBranches={loadBranches}
            reloadVersions={loadVersions}
            open={openVersion ?? null}
          />
        </>
      ) : (
        <p className="co-note">{phrase("Named versions and branches need a Thrivima server. Changes on this computer are listed below.")}</p>
      )}
      <HistoryPanel
        session={session}
        server={server ? { docId: server.docId, branch: server.branch, me: server.me, canEdit: server.canEdit } : undefined}
        branches={branches ?? []}
        versions={versions}
      />
    </div>
  );
}

const key = (bs: Branch[]) => bs.map((b) => `${b.id}:${b.name}:${b.protected}`).join("\n");
type ServerProps = NonNullable<VersionsHistoryProps["server"]>;

// ---------------------------------------------------------------- comparison

function CompareSection({ docId, branch, doc, theme, navPreset, request, onClose }: ServerProps & { request: CompareRequest; onClose: () => void }) {
  const [diff, setDiff] = useState<DocDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [visual, setVisual] = useState(false);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    let alive = true;
    api<DocDiff>("GET", `/documents/${docId}/diff?from=${encodeURIComponent(request.from)}&to=${encodeURIComponent(`branch:${branch}`)}`).then(
      (d) => alive && setDiff(d),
      (e) => alive && setError(friendlyError(e)),
    );
    ref.current?.scrollIntoView({ block: "nearest" });
    return () => {
      alive = false;
    };
  }, [docId, branch, request.from]);
  return (
    <section className="co-compare" aria-label={`${request.label} compared with ${branch}`} ref={ref} tabIndex={-1}>
      <header className="co-compare-head">
        <GitCompare size={16} aria-hidden="true" className="co-row-icon" />
        <span className="co-compare-title">
          {request.label} → {branch}
        </span>
        <Button variant="ghost" size="sm" icon={Box} onClick={() => setVisual(true)} disabled={!diff || diff.identical} disabledReason={diff ? "Nothing changed" : "Loading the changes"}>
          {phrase("View 3D changes")}
        </Button>
        <IconButton label="Close comparison" icon={X} size={24} tooltipSide="left" onClick={onClose} />
      </header>
      {error ? (
        <p className="co-error" role="alert">
          {error}
        </p>
      ) : diff ? (
        <DiffView diff={diff} doc={doc} />
      ) : (
        <RowSkeletons n={2} />
      )}
      {visual && <DiffModal docId={docId} branch={branch} from={request.from} to={`branch:${branch}`} fromLabel={request.label} toLabel={branch} doc={doc} changes={diff} onClose={() => setVisual(false)} theme={theme} navPreset={navPreset} />}
    </section>
  );
}

// ---------------------------------------------------------------- branches

/** Who last changed a branch, and when; null for a branch with no changes of its own. */
type Activity = { user: { id: string; name: string }; at: number } | null;
interface OpenReview {
  id: string;
  title: string;
  source_branch_id?: string;
  source_branch: string;
}

/**
 * Each branch's last editor and the open review that would merge it.
 * Uses the enriched `last_editor` / `last_op_at` fields already returned by
 * `GET /branches`, falling back to per-branch `history?limit=1` only for older
 * servers that omit those fields on branches with `head_seq > 0`.
 */
function useBranchActivity(docId: string, branches: BranchInfo[] | null) {
  const [fallbackActivity, setFallbackActivity] = useState<Map<string, Activity>>(new Map());
  const [openReviews, setOpenReviews] = useState<OpenReview[]>([]);

  const needFallbackKey = (branches ?? [])
    .filter((b) => b.head_seq > 0 && b.last_op_at === undefined && b.last_editor === undefined)
    .slice(0, 30)
    .map((b) => b.name)
    .join("\n");

  const loadFallback = useCallback(async () => {
    if (!needFallbackKey) {
      setFallbackActivity(new Map());
      return;
    }
    const list = needFallbackKey.split("\n");
    const rows = await Promise.all(
      list.map((n) =>
        api<{ ops: { user: { id: string; name: string }; time_ms: number }[] }>("GET", `/documents/${docId}/branches/${encodeURIComponent(n)}/history?limit=1`).then(
          (h) => [n, h.ops[0] ? { user: h.ops[0].user, at: h.ops[0].time_ms } : null] as const,
          () => [n, null] as const,
        ),
      ),
    );
    setFallbackActivity(new Map(rows));
  }, [docId, needFallbackKey]);

  const loadReviews = useCallback(async () => {
    const open = await api<OpenReview[]>("GET", `/documents/${docId}/reviews?status=open`).catch(() => [] as OpenReview[]);
    setOpenReviews(open);
  }, [docId]);

  useEffect(() => {
    void loadFallback();
  }, [loadFallback]);
  useEffect(() => {
    void loadReviews();
  }, [loadReviews]);
  useOnChanged("history", useCallback(() => void loadFallback(), [loadFallback]));
  useOnChanged("reviews", useCallback(() => void loadReviews(), [loadReviews]));

  const activity = useMemo(() => {
    const map = new Map<string, Activity>();
    for (const b of branches ?? []) {
      if (b.last_editor && b.last_op_at != null) {
        map.set(b.name, { user: b.last_editor, at: b.last_op_at });
      } else if (b.head_seq === 0) {
        map.set(b.name, null);
      } else if (fallbackActivity.has(b.name)) {
        map.set(b.name, fallbackActivity.get(b.name) ?? null);
      }
    }
    return map;
  }, [branches, fallbackActivity]);

  const reviews = useMemo(() => {
    const map = new Map<string, OpenReview>();
    for (const r of openReviews) {
      if (r.source_branch_id) map.set(r.source_branch_id, r);
      map.set(r.source_branch, r);
    }
    return map;
  }, [openReviews]);

  const reviewCount = useMemo(() => {
    const ids = new Set(openReviews.map((r) => r.source_branch_id ?? r.source_branch));
    return ids.size;
  }, [openReviews]);

  return { activity, reviews, reviewCount };
}

/** Opens a row's menu under its "…" button. */
const moreAt = (items: () => MenuItem[]) => (e: MouseEvent<HTMLButtonElement>) => {
  const r = e.currentTarget.getBoundingClientRect();
  openContextMenuAt(Math.round(r.right - 8), Math.round(r.bottom + 4), items());
};

function BranchesVersionsSection({
  docId,
  branch,
  canEdit,
  go,
  theme,
  navPreset,
  branches,
  versions,
  merges,
  versionsError,
  reloadBranches,
  reloadVersions,
  open,
}: ServerProps & {
  branches: BranchInfo[] | null;
  versions: Version[] | null;
  merges: MergeEvent[];
  versionsError: string | null;
  reloadBranches: () => Promise<void>;
  reloadVersions: () => Promise<void>;
  open: { id: string; n: number } | null;
}) {
  const { activity, reviews, reviewCount } = useBranchActivity(docId, branches);
  const [viewing, setViewing] = useState<Version | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TreeFilter>("all");
  const [viewMode, setViewMode] = usePersistentState<"tree" | "list">("co.versions.view", "tree", (v): v is "tree" | "list" => v === "tree" || v === "list");

  // A command asked for a version: open it once the list has it.
  const asked = useRef(0);
  useEffect(() => {
    if (!open || !versions || asked.current === open.n) return;
    asked.current = open.n;
    const v = versions.find((x) => x.id === open.id);
    if (v) setViewing(v);
  }, [open, versions]);

  const createBranch = async (name: string) => {
    await api("POST", `/documents/${docId}/branches`, { name, from: `branch:${branch}` });
    await reloadBranches().catch(() => undefined);
    changed("branches");
    toast({ title: `Created branch ${name}`, description: `You are on ${name} now. Edits stay there until it is merged.`, tone: "success" });
    go(`d/${docId}/${encodeURIComponent(name)}`);
  };

  const saveVersion = async (name: string, description: string) => {
    await api("POST", `/documents/${docId}/versions`, { name, description, branch });
    await reloadVersions();
    changed("versions");
    toast({ title: `Saved version ${name}`, description: `It marks ${branch} as it is now.`, tone: "success" });
  };

  const branchById = useMemo(() => new Map((branches ?? []).map((b) => [b.id, b])), [branches]);
  const defaultTargetFor = useCallback(
    (b: BranchInfo | undefined): string => {
      if (!b) return "main";
      const parent = b.base_branch_id ? branchById.get(b.base_branch_id) : undefined;
      if (parent && parent.name !== b.name) return parent.name;
      return "main";
    },
    [branchById],
  );

  const taken = (branches ?? []).map((b) => b.name);
  const branchMenu = (b: BranchInfo) => (): MenuItem[] => {
    setCurrent("branch", b.name);
    const current = b.name === branch;
    const main = b.name === "main";
    const args = { name: b.name };
    const rev = reviews.get(b.id) ?? reviews.get(b.name);
    const parentTarget = defaultTargetFor(b);
    const switchTo = !current ? commandItem("branch.switch", args, { label: "Switch to branch" }) : null;
    const review = rev ? commandItem("review.open", { reviewId: rev.id }, { label: `Open review “${rev.title}”` }) : current && !main ? commandItem("review.request", undefined, { label: "Request review" }) : null;
    const own = compact([
      !current && commandItem("branch.compare", args, { label: "Compare with current" }),
      !current && commandItem("branch.merge", { source: b.name, target: branch }, { label: `Merge into ${branch}` }),
      current && !main && commandItem("branch.merge", { source: b.name, target: parentTarget }, { label: `Merge into ${parentTarget}` }),
      current && !main && parentTarget !== "main" && commandItem("branch.merge", { source: b.name, target: "main" }, { label: "Merge into main" }),
      !main && commandItem("branch.rename", args, { label: "Rename…" }),
      commandItem("branch.protect", { name: b.name, protected: !b.protected }, { label: b.protected ? "Remove protection" : "Protect" }),
      { id: "copy-name", label: "Copy name", icon: Copy, onSelect: () => void copyText(b.name, "Branch name") },
    ]);
    const del = !main ? commandItem("branch.delete", args, { label: "Delete branch…" }) : null;
    return [...suggested([switchTo, review]), ...own, ...(del ? [{ kind: "separator" as const }, del] : [])];
  };

  const versionMenu = (v: Version) => (): MenuItem[] => {
    setCurrent("version", v.id);
    const args = { versionId: v.id };
    return [
      ...suggested([commandItem("version.open", args, { label: "Open read-only" }), commandItem("version.compare", args, { label: `Compare with ${branch}` })]),
      ...compact([
        commandItem("version.branch", args, { label: "Branch from here" }),
        commandItem("version.restore", args, { label: `Restore on ${branch}` }),
        commandItem("version.release", args, { label: "Release this version" }),
        { id: "copy-name", label: "Copy name", icon: Copy, onSelect: () => void copyText(v.name, "Version name") },
      ]),
    ];
  };

  const metaMap = useMemo(() => {
    const m = new Map<string, BranchMeta>();
    for (const b of branches ?? []) {
      const a = activity.get(b.name);
      const r = reviews.get(b.id) ?? reviews.get(b.name);
      m.set(b.name, { lastEditor: a?.user.name ?? b.last_editor?.name, lastAt: a?.at ?? b.last_op_at ?? undefined, reviewTitle: r?.title, reviewId: r?.id });
    }
    return m;
  }, [branches, activity, reviews]);

  const graph = useMemo(
    () => buildBranchGraph(branches ?? [], versions ?? [], metaMap, query, filter, merges),
    [branches, versions, metaMap, query, filter, merges],
  );

  const mergedByBranchId = useMemo(() => {
    const m = new Map<string, { targetName: string; tipMerged: boolean }>();
    for (const n of graph.nodes) {
      if (n.kind === "branch" && n.mergedInto) {
        m.set(n.branch.id, { targetName: n.mergedInto.targetName, tipMerged: n.mergedInto.tipMerged });
      }
    }
    return m;
  }, [graph.nodes]);

  const hasFilter = query.trim().length > 0 || filter !== "all";
  const clearFilter = () => {
    setQuery("");
    setFilter("all");
  };

  const filteredBranches = useMemo(() => {
    const set = new Set<string>();
    for (const n of graph.nodes) if (n.kind === "branch" && (!hasFilter || n.matched)) set.add(n.branch.id);
    return (branches ?? []).filter((b) => (!hasFilter && filter === "all") || set.has(b.id));
  }, [branches, graph.nodes, hasFilter, filter]);

  const filteredVersions = useMemo(() => {
    const set = new Set<string>();
    for (const n of graph.nodes) if (n.kind === "version" && (!hasFilter || n.matched)) set.add(n.version.id);
    return (versions ?? []).filter((v) => (!hasFilter && filter === "all") || set.has(v.id));
  }, [versions, graph.nodes, hasFilter, filter]);

  const currentBranchInfo = (branches ?? []).find((b) => b.name === branch);
  const footMergeTarget = defaultTargetFor(currentBranchInfo);
  const totalCount = (branches?.length ?? 0) + (versions?.length ?? 0);

  return (
    <Panel
      title={phrase("Branches & versions")}
      count={branches && versions ? totalCount : null}
      collapsible
      persistId="co.versions.branches"
      className="co-section"
      actions={
        <div className="co-section-actions">
          <Segmented
            iconOnly
            size={24}
            aria-label={phrase("Branch view layout")}
            value={viewMode}
            onValueChange={(v) => setViewMode(v as "tree" | "list")}
            options={[
              { value: "tree", label: "Tree", icon: Network },
              { value: "list", label: "List", icon: List },
            ]}
          />
          {canEdit && (
            <>
              <NameForm
                trigger={<IconButton label="New branch" icon={GitBranchPlus} size={24} tooltipSide="left" />}
                title={`New branch from ${branch}`}
                fieldLabel="Branch name"
                hint="Letters, digits, - _ . and /"
                submitLabel="Create branch"
                submitIcon={GitBranchPlus}
                validate={(n) => branchNameProblem(n, taken)}
                onSubmit={createBranch}
              />
              <NameForm
                trigger={<IconButton label="Save version" icon={Milestone} size={24} tooltipSide="left" />}
                title={`Save a version of ${branch}`}
                fieldLabel="Version name"
                initial={`V${(versions?.length ?? 0) + 1}`}
                withDescription
                submitLabel="Save version"
                submitIcon={Milestone}
                onSubmit={saveVersion}
              />
            </>
          )}
        </div>
      }
    >
      <div className="co-search-wrap">
        <label className="co-search-bar">
          <Search size={14} className="co-search-icon" aria-hidden="true" />
          <input
            type="search"
            className="co-search-input"
            placeholder={phrase("Search branches, versions, authors…")}
            aria-label={phrase("Search branches and versions")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {hasFilter && (
            <span className="co-search-count num" aria-live="polite">
              {graph.matchCount}
            </span>
          )}
          {query && (
            <IconButton label="Clear search" icon={X} size={24} onClick={() => setQuery("")} className="co-search-clear" />
          )}
        </label>
        <div className="co-filter-chips" role="tablist" aria-label={phrase("Filter branches and versions")}>
          {(
            [
              ["all", `All (${totalCount})`],
              ["branches", `Branches (${branches?.length ?? 0})`],
              ["versions", `Versions (${versions?.length ?? 0})`],
              ["review", `In review (${reviewCount})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={filter === id}
              className={cx("co-filter-chip", filter === id && "is-active")}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {versionsError && (
        <p className="co-error" role="alert">
          {versionsError}
        </p>
      )}

      {!branches || !versions ? (
        <RowSkeletons n={3} />
      ) : viewMode === "tree" ? (
        <BranchGraph
          nodes={graph.nodes}
          maxLane={graph.maxLane}
          currentBranch={branch}
          reviews={reviews}
          activity={metaMap}
          hasFilter={hasFilter}
          onClearFilter={clearFilter}
          menuForBranch={branchMenu}
          menuForVersion={versionMenu}
          onOpenVersion={setViewing}
        />
      ) : (
        <>
          {filteredBranches.length > 0 && (
            <ul className="co-list" aria-label={phrase("Branches")} onKeyDown={rovingKeys(".co-branch-row")}>
              {filteredBranches.map((b, i) => {
                const current = b.name === branch;
                const last = activity.get(b.name);
                const review = reviews.get(b.id) ?? reviews.get(b.name);
                const merged = mergedByBranchId.get(b.id);
                const items = branchMenu(b);
                return (
                  <li key={b.id} className={cx("co-branch-item", current && "is-selected")}>
                    <button
                      type="button"
                      className={cx("ui-row ui-row--flat co-row-button co-branch-row", current && "is-selected")}
                      aria-current={current || undefined}
                      tabIndex={i === 0 ? 0 : -1}
                      {...rowMenu(items)}
                      onClick={() => !current && runCommand("branch.switch", { name: b.name })}
                    >
                      <GitBranch className="co-row-icon" size={16} aria-hidden="true" />
                      <span className="co-row-main">
                        <span className="co-row-titleline">
                          <span className="co-row-title" title={b.name}>{b.name}</span>
                          {b.protected && (
                            <Tooltip content="Protected: changes arrive through reviews">
                              <span className="co-row-flag" role="img" aria-label={phrase("Protected")}>
                                <Lock size={14} aria-hidden="true" />
                              </span>
                            </Tooltip>
                          )}
                          {current && (
                            <Badge tone="accent" size="sm">
                              {phrase("Current")}
                            </Badge>
                          )}
                          {!current && merged?.tipMerged && (
                            <Badge tone="merged" size="sm" icon={GitMerge}>
                              {phrase("Merged")}
                            </Badge>
                          )}
                          <span className="co-row-aside num">{plural(b.head_seq, "change", "changes")}</span>
                        </span>
                        <span className="co-row-meta">
                          {last ? (
                            <>
                              {last.user.name} · <RelTime t={last.at} />
                            </>
                          ) : activity.has(b.name) ? (
                            "No changes yet"
                          ) : (
                            " "
                          )}
                        </span>
                        {review && (
                          <span className="co-row-meta co-branch-review">
                            <GitPullRequestArrow size={12} aria-hidden="true" />
                            <span className="co-row-desc-inline">{phrase("In review:")} {review.title}</span>
                          </span>
                        )}
                      </span>
                    </button>
                    <IconButton label={`Actions for ${b.name}`} icon={Ellipsis} size={24} tooltipSide="left" className="co-row-more" tabIndex={-1} onClick={moreAt(items)} />
                  </li>
                );
              })}
            </ul>
          )}

          {filteredVersions.length > 0 ? (
            <ul className="co-list" aria-label={phrase("Versions")} onKeyDown={rovingKeys(".co-version-row")}>
              {filteredVersions.map((v, i) => {
                const items = versionMenu(v);
                return (
                  <li
                    key={v.id}
                    className="co-row co-version-row"
                    tabIndex={i === 0 ? 0 : -1}
                    aria-label={`${v.name}, ${v.created_by.name}. Enter opens it read-only`}
                    {...rowMenu(items)}
                    onClick={(e) => {
                      if (!(e.target as HTMLElement).closest("button")) setViewing(v);
                    }}
                    onKeyDown={(e) => {
                      rowMenu(items).onKeyDown(e);
                      if (!e.defaultPrevented && e.key === "Enter" && e.target === e.currentTarget) {
                        e.preventDefault();
                        setViewing(v);
                      }
                    }}
                  >
                    <Milestone className="co-row-icon" size={16} aria-hidden="true" />
                    <span className="co-row-main">
                      <span className="co-row-titleline">
                        <span className="co-row-title" title={v.name}>{v.name}</span>
                        <Button variant="ghost" size="sm" icon={GitCompare} tabIndex={-1} onClick={() => runCommand("version.compare", { versionId: v.id })} aria-label={`Compare ${v.name} with ${branch}`}>
                          {phrase("Compare")}
                        </Button>
                        <IconButton label={`Actions for ${v.name}`} icon={Ellipsis} size={24} tooltipSide="left" className="co-row-more" tabIndex={-1} onClick={moreAt(items)} />
                      </span>
                      {v.description && <span className="co-row-desc">{v.description}</span>}
                      <span className="co-row-meta">
                        {v.created_by.name} · <RelTime t={v.created_at} /> · {v.branch_name}
                        {v.branch_deleted ? " (deleted)" : ""}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : !hasFilter && filter === "all" ? (
            <EmptyState
              size="sm"
              icon={Milestone}
              title={phrase("No versions yet")}
              description="Save a version to mark a milestone you can compare with, release or go back to."
              primary={canEdit ? { label: "Save version", icon: Milestone, onClick: () => runCommand("version.save") } : undefined}
            />
          ) : filteredBranches.length === 0 ? (
            <div className="co-graph-empty">
              <p className="co-hint">{phrase("Nothing matches your search or filter.")}</p>
              <Button size="sm" variant="ghost" onClick={clearFilter}>
                {phrase("Clear filter")}
              </Button>
            </div>
          ) : null}
        </>
      )}

      {canEdit && branch !== "main" && (
        <div className="co-section-foot">
          <Button size="sm" icon={GitMerge} onClick={() => runCommand("branch.merge", { source: branch, target: footMergeTarget })}>
            {phrase("Merge into")} {footMergeTarget}
          </Button>
          <span className="co-hint">{phrase("To choose conflicting values one by one, request a review instead.")}</span>
        </div>
      )}
      {viewing && <VersionView docId={docId} branch={branch} version={viewing} canEdit={canEdit} theme={theme} navPreset={navPreset} onClose={() => setViewing(null)} />}
    </Panel>
  );
}
