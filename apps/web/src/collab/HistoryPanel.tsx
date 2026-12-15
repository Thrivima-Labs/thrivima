/**
 * Changes on the current branch, newest first (CO-3, SH-19): the server's
 * persisted history, paged, plus ops arriving live, so the list survives a
 * reload. People are shown by name and avatar, consecutive changes by one
 * person form one group: the summary on the first line, author and time on
 * the second. Local mode lists the changes kept on this computer.
 *
 * Change rows keep `.list-row` inside the panel's `.history-drawer` root
 * (e2e contract, plan section 4.3).
 *
 * R6: a timeline, so changes and versions read in one order. A rail
 * runs down the list; each change has a badge saying what kind of change it
 * was (timeline.ts) and, on hover or focus, Compare and Restore beside it;
 * saved versions sit on the rail at the change they were saved after. Enter
 * on a change compares it with now; Shift+F10 opens its full menu.
 */
import { phrase } from "../i18n";
import { isDragEntry } from "./dragHistory";
import { ArchiveRestore, ChevronDown, ChevronsDown, Copy, GitBranch, GitBranchPlus, GitCompare, GitMerge, History, Milestone, PencilLine, Redo2, SquareDot, SquareMinus, SquarePlus, Undo2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/http";
import type { Me, Version } from "../api/types";
import type { DocSession } from "../doc/session";
import type { Document } from "../doc/types";
import { Avatar, Button, EmptyState, type EmptyStateAction, friendlyError, IconButton, type MenuActionItem, type MenuItem, Panel, plural, registry, runCommand, toast } from "../ui";
import { RelTime } from "./bits";
import { setCurrent, useOnChanged } from "./bus";
import { commandItem, copyText } from "./commands";
import { rovingKeys, rowMenu, suggested } from "./rowMenu";
import { cx } from "./cx";
import { featureOf, presenceColor } from "./format";
import { type FeatureNamer, fromServer, groupHistory, type HistoryGroup, type HistoryItem, mergeHistory, type ServerHistoryPage } from "./history";
import { why as whyNot } from "../partstudio/disabled";
import { BADGE_WORDS, type BadgeKind, changeBadge, withVersions } from "./timeline";
import type { BranchInfo } from "./VersionsPanel";

const PAGE = 50;
/** Local history keeps up to 2000 records; show them a page at a time. */
const LOCAL_PAGE = 100;
/** Changes shown per group before "N more". */
const GROUP_PREVIEW = 4;

export interface HistoryPanelProps {
  session: DocSession;
  /** Absent in local mode. */
  server?: { docId: string; branch: string; me: Me; canEdit?: boolean };
  branches: BranchInfo[];
  /** Already loaded by VersionsHistoryPanel; avoids a duplicate `/versions` fetch when passed. */
  versions?: Version[] | null;
}

const LOCAL_ONLY = "Needs a Thrivima server";

/**
 * A change's context menu (addendum UX-B): restore the branch to it, branch
 * from it, compare it with the current state, copy what it says. `on` is the
 * branch whose history it is; `head` marks the newest change of the current
 * branch, which is the current state.
 */
function changeMenu(e: HistoryItem, on: string | null, head: boolean): () => MenuItem[] {
  return () => {
    if (on) setCurrent("change", String(e.seq));
    const args = on ? { seq: e.seq, branch: on } : undefined;
    const local = (label: string, icon: MenuActionItem["icon"]): MenuActionItem => ({ id: label, label, icon, disabled: true, disabledReason: LOCAL_ONLY, onSelect: () => {} });
    const atHead = (label: string, icon: MenuActionItem["icon"]): MenuActionItem => ({ id: label, label, icon, disabled: true, disabledReason: "This change is the current state", onSelect: () => {} });
    const compare = !on ? local("Compare with current", GitCompare) : head ? atHead("Compare with current", GitCompare) : commandItem("history.compare", args, { label: "Compare with current" });
    const restore = !on ? local("Restore to this change", ArchiveRestore) : head ? atHead("Restore to this change", ArchiveRestore) : commandItem("history.restore", args, { label: "Restore to this change" });
    const branch = !on ? local("Branch from this change", GitBranchPlus) : commandItem("history.branch", args, { label: "Branch from this change" });
    const copy: MenuActionItem = { id: "copy", label: "Copy description", icon: Copy, onSelect: () => void copyText(e.summary, "Description") };
    return [...(on && !head ? suggested([compare]) : []), ...[restore, branch, on && !head ? null : compare, copy].filter((i): i is MenuActionItem => !!i)];
  };
}

export function HistoryPanel({ session, server, branches, versions: providedVersions }: HistoryPanelProps) {
  const [, force] = useState(0);
  useEffect(() => session.subscribe(() => force((n) => n + 1)), [session]);
  const base = server ? `/documents/${server.docId}/branches/${encodeURIComponent(server.branch)}/history` : null;
  // Batches name their feature from the document as it is now.
  const namer = useCallback<FeatureNamer>((tab, feature) => featureOf(session.doc(), tab, feature)?.name, [session]);
  // Entity edits are worded with names from the document as it is now.
  const docNow = useCallback(() => session.doc(), [session]);

  const [persisted, setPersisted] = useState<HistoryItem[]>([]);
  const [next, setNext] = useState<number | null>(null);
  const [loading, setLoading] = useState(!!base);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [localLimit, setLocalLimit] = useState(LOCAL_PAGE);

  /** The newest page: on open, and again shortly after live changes arrive (server names and times). */
  const loadHead = useCallback(
    async (first: boolean) => {
      if (!base) return;
      try {
        const page = await api<ServerHistoryPage>("GET", `${base}?limit=${PAGE}`);
        const items = page.ops.map((e) => fromServer(e, namer, docNow()));
        setPersisted((prev) => (first ? items : mergeHistory(items, prev)));
        if (first) setNext(page.next_before);
        setError(null);
      } catch (e) {
        if (first) setError(friendlyError(e));
      } finally {
        if (first) setLoading(false);
      }
    },
    [base, namer, docNow],
  );
  useEffect(() => {
    setPersisted([]);
    setNext(null);
    setLoading(!!base);
    void loadHead(true);
  }, [base, loadHead]);
  useOnChanged(
    "history",
    useCallback(() => {
      void loadHead(false);
    }, [loadHead]),
  );

  const live = session.history();
  useEffect(() => {
    if (!base || !live.length) return;
    const t = setTimeout(() => void loadHead(false), 800);
    return () => clearTimeout(t);
  }, [live.length, base, loadHead]);

  const loadOlder = async () => {
    if (!base || next == null) return;
    setLoadingOlder(true);
    try {
      const page = await api<ServerHistoryPage>("GET", `${base}?before=${next}&limit=${PAGE}`);
      setPersisted((prev) => mergeHistory(page.ops.map((e) => fromServer(e, namer, docNow())), prev));
      setNext(page.next_before);
    } catch (e) {
      toast({ title: "Couldn't load older changes", description: friendlyError(e), tone: "danger" });
    } finally {
      setLoadingOlder(false);
    }
  };

  // Live ops carry the author's id only; name them from what is known until the server's page arrives.
  const names = new Map<string, string>();
  for (const e of persisted) if (e.userId) names.set(e.userId, e.userName);
  for (const c of session.collaborators()) names.set(c.id, c.name);
  if (server) names.set(server.me.user.id, server.me.user.name);
  const liveItems: HistoryItem[] = live.map((e) => ({
    seq: e.seq,
    userId: server ? e.user : null,
    userName: server ? (names.get(e.user) ?? "Someone") : "You",
    time: e.time,
    summary: e.summary,
    kind: e.summary.startsWith("Undo: ") ? "undo" : e.summary.startsWith("Redo: ") ? "redo" : "do",
  }));
  for (const e of liveItems) e.badge = changeBadge(e);

  let items: HistoryItem[];
  let more = false;
  if (server) {
    items = mergeHistory(persisted, liveItems);
    more = next != null;
  } else {
    const all = mergeHistory([], liveItems);
    items = all.slice(0, localLimit);
    more = all.length > localLimit;
  }
  const total = server ? (items[0]?.seq ?? 0) : live.length;
  // After the count: a hidden drag is still a saved change.
  const groups = groupHistory(items.filter((e) => !isDragEntry(e.summary)));
  const ownVersions = useBranchVersions(providedVersions === undefined ? server?.docId : undefined);
  const versions = providedVersions === undefined ? ownVersions : (providedVersions ?? []);
  const current = server ? branches.find((b) => b.name === server.branch) : undefined;
  const parent = current?.base_branch_id ? branches.find((b) => b.id === current.base_branch_id) : undefined;
  const timeline = withVersions(groups, versions, server?.branch ?? "", !more, current?.id);
  const firstGroup = timeline.findIndex((e) => e.t === "group");
  const hasOrigin = !!parent || !!current?.base_branch_deleted;

  return (
    <Panel title={phrase("History")} count={loading ? null : total} collapsible persistId="co.versions.history" className="co-section co-history-section">
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      {loading ? (
        <p className="co-loading" aria-busy="true">
          {phrase("Loading changes…")}
        </p>
      ) : timeline.length ? (
        <ol className="co-history is-timeline" aria-label={server ? `Changes on ${server.branch}` : "Changes"} onKeyDown={rovingKeys(".co-history-row, .co-history-version")}>
          {timeline.map((e, i) =>
            e.t === "group" ? (
              <Group key={e.group.key} group={e.group} on={server?.branch ?? null} headSeq={items[0]?.seq} first={i === firstGroup} canEdit={server?.canEdit ?? false} />
            ) : (
              <VersionMark key={`v:${e.version.id}`} version={e.version} />
            ),
          )}
        </ol>
      ) : hasOrigin && server ? (
        <p className="co-history-none">{phrase("No changes on")} {server.branch} yet.</p>
      ) : (
        !error && (
          <EmptyState
            size="sm"
            icon={History}
            title={phrase("No changes yet")}
            description={server ? `Edits on ${server.branch} appear here as you and others make them.` : "Edits you make in this document appear here."}
            primary={firstStep()}
          />
        )
      )}
      {more && (
        <div className="co-section-foot">
          <Button
            variant="ghost"
            size="sm"
            icon={ChevronsDown}
            loading={loadingOlder}
            onClick={() => (server ? void loadOlder() : setLocalLimit((n) => n + LOCAL_PAGE))}
          >
            {phrase("Show older changes")}
          </Button>
        </div>
      )}
      {!more && !loading && server && current && (parent || current.base_branch_deleted) && (
        <>
          <p className="co-history-origin">
            <GitBranch size={14} aria-hidden="true" />
            <span>
              {phrase("Branched from")} {parent ? parent.name : `${current.base_branch_name ?? "a deleted branch"} (deleted)`}
              {current.base_seq != null && <> at #{current.base_seq}</>}
              {current.created_at != null && (
                <>
                  {" "}
                  · <RelTime t={current.created_at} />
                </>
              )}
            </span>
          </p>
          {parent && current.base_seq != null && (
            <ParentHistory
              docId={server.docId}
              parent={parent}
              branches={branches}
              before={current.base_seq + 1}
              namer={namer}
              doc={docNow}
              canEdit={server.canEdit ?? false}
              visited={[current.id]}
            />
          )}
        </>
      )}
    </Panel>
  );
}

/** The parent branch's changes up to the branch point, recursively walking ancestor branches. */
function ParentHistory({
  docId,
  parent,
  branches,
  before,
  namer,
  doc,
  canEdit,
  visited,
}: {
  docId: string;
  parent: BranchInfo;
  branches: BranchInfo[];
  before: number;
  namer: FeatureNamer;
  doc: () => Document;
  canEdit: boolean;
  visited: readonly string[];
}) {
  const [items, setItems] = useState<HistoryItem[] | null>(null);
  const [next, setNext] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const base = `/documents/${docId}/branches/${encodeURIComponent(parent.name)}/history`;
  const load = useCallback(
    async (from: number, first: boolean) => {
      setBusy(true);
      try {
        const page = await api<ServerHistoryPage>("GET", `${base}?before=${from}&limit=${PAGE}`);
        const got = page.ops.map((e) => fromServer(e, namer, doc()));
        setItems((prev) => (first ? got : mergeHistory(got, prev ?? [])));
        setNext(page.next_before);
      } catch (e) {
        if (first) setItems([]);
        toast({ title: `Couldn't load the history of ${parent.name}`, description: friendlyError(e), tone: "danger" });
      } finally {
        setBusy(false);
      }
    },
    [base, parent.name, namer, doc],
  );
  useEffect(() => {
    void load(before, true);
  }, [load, before]);

  const groups = groupHistory((items ?? []).filter((e) => !isDragEntry(e.summary)));
  const grandparent =
    parent.base_branch_id && !visited.includes(parent.base_branch_id)
      ? branches.find((b) => b.id === parent.base_branch_id)
      : undefined;

  return (
    <>
      {groups.length > 0 && (
        <ol className="co-history" aria-label={`Changes on ${parent.name} before the branch`} onKeyDown={rovingKeys(".co-history-row")}>
          {groups.map((g) => (
            <Group key={g.key} group={g} on={parent.name} canEdit={canEdit} />
          ))}
        </ol>
      )}
      {next != null && (
        <div className="co-section-foot">
          <Button variant="ghost" size="sm" icon={ChevronsDown} loading={busy} onClick={() => void load(next, false)}>
            {phrase("Show older changes")}
          </Button>
        </div>
      )}
      {items !== null && next == null && (grandparent || parent.base_branch_deleted) && (
        <>
          <p className="co-history-origin">
            <GitBranch size={14} aria-hidden="true" />
            <span>
              {parent.name} branched from {grandparent ? grandparent.name : `${parent.base_branch_name ?? "a deleted branch"} (deleted)`}
              {parent.base_seq != null && <> at #{parent.base_seq}</>}
            </span>
          </p>
          {grandparent && parent.base_seq != null && (
            <ParentHistory
              docId={docId}
              parent={grandparent}
              branches={branches}
              before={parent.base_seq + 1}
              namer={namer}
              doc={doc}
              canEdit={canEdit}
              visited={[...visited, parent.id]}
            />
          )}
        </>
      )}
    </>
  );
}

const BADGE_ICON: Record<BadgeKind, typeof SquarePlus> = {
  add: SquarePlus,
  del: SquareMinus,
  mod: SquareDot,
  undo: Undo2,
  redo: Redo2,
  merge: GitMerge,
  restore: ArchiveRestore,
};

/** The kind of change as a shape (and a tint), with its word for screen readers and in its tooltip: never colour alone. */
function ChangeBadge({ kind }: { kind: BadgeKind }) {
  const Icon = BADGE_ICON[kind];
  return (
    <span className={`co-history-badge is-${kind}`} role="img" aria-label={BADGE_WORDS[kind]} title={BADGE_WORDS[kind]}>
      <Icon size={14} aria-hidden="true" />
    </span>
  );
}

function Group({ group, on, headSeq, first, canEdit = false }: { group: HistoryGroup; on: string | null; headSeq?: number; first?: boolean; canEdit?: boolean }) {
  const [open, setOpen] = useState(false);
  const shown = open || group.items.length <= GROUP_PREVIEW + 1 ? group.items : group.items.slice(0, GROUP_PREVIEW);
  const hidden = group.items.length - shown.length;
  return (
    <li className={cx("co-history-group", group.items.length > 1 && "is-multi")}>
      <Avatar name={group.userName} size={24} color={group.userId ? presenceColor(group.userId) : undefined} className="co-history-avatar" />
      <ol className="co-history-items">
        {shown.map((e, i) => {
          const head = e.seq === headSeq;
          const args = on ? { seq: e.seq, branch: on } : undefined;
          const why = !on ? LOCAL_ONLY : head ? "This change is the current state" : null;
          const restoreWhy = why ?? (canEdit ? null : "You can view this document but not edit it");
          return (
            <li
              key={e.seq}
              className={cx("list-row co-history-row", i === 0 && "is-head", e.kind !== "do" && "is-undo", head && "is-now")}
              tabIndex={first && i === 0 ? 0 : -1}
              aria-keyshortcuts={on && !head ? "Enter Shift+F10" : "Shift+F10"}
              {...rowMenu(changeMenu(e, on, head))}
              onKeyDown={(ev) => {
                rowMenu(changeMenu(e, on, head)).onKeyDown(ev);
                // Enter compares the change with now, the timeline's everyday question.
                if (!ev.defaultPrevented && ev.key === "Enter" && ev.target === ev.currentTarget && args && !head) {
                  ev.preventDefault();
                  runCommand("history.compare", args);
                }
              }}
            >
              <span className="co-history-line">
                <ChangeBadge kind={e.badge ?? changeBadge(e)} />
                <span className="co-history-summary">{e.summary}</span>
                {head && on && <span className="co-history-now">{phrase("Now")}</span>}
              </span>
              {i === 0 && (
                <span className="co-history-meta">
                  {group.userName} · <RelTime t={e.time} />
                  {group.items.length > 1 && <> · {plural(group.items.length, "change", "changes")}</>}
                </span>
              )}
              <span className="co-history-actions">
                <IconButton
                  label="Compare with current"
                  description="Lists what changed since this change, with the 3D changes"
                  icon={GitCompare}
                  size={24}
                  tabIndex={-1}
                  tooltipSide="left"
                  {...whyNot(why)}
                  onClick={() => args && runCommand("history.compare", args)}
                />
                <IconButton
                  label="Restore to this change"
                  description="Makes the branch look as it did right after this change, as one step you can undo"
                  icon={ArchiveRestore}
                  size={24}
                  tabIndex={-1}
                  tooltipSide="left"
                  {...whyNot(restoreWhy)}
                  onClick={() => args && runCommand("history.restore", args)}
                />
              </span>
            </li>
          );
        })}
        {hidden > 0 && (
          <li className="co-history-more">
            <Button variant="ghost" size="sm" icon={ChevronDown} onClick={() => setOpen(true)}>
              {plural(hidden, "more change", "more changes")}
            </Button>
          </li>
        )}
      </ol>
    </li>
  );
}

/** A saved version on the timeline, at the change it was saved after: Enter opens it read-only. */
function VersionMark({ version: v }: { version: Version }) {
  const args = { versionId: v.id };
  const menu = (): MenuItem[] => {
    setCurrent("version", v.id);
    return [
      ...suggested([commandItem("version.open", args, { label: "Open read-only" }), commandItem("version.compare", args, { label: "Compare with current" })]),
      ...[commandItem("version.restore", args, { label: "Restore this version" }), commandItem("version.branch", args, { label: "Branch from here" })].filter((i): i is MenuActionItem => !!i),
    ];
  };
  return (
    <li
      className="co-history-version"
      tabIndex={-1}
      aria-label={`Version ${v.name}, saved by ${v.created_by.name}. Enter opens it read-only`}
      {...rowMenu(menu)}
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest("button")) runCommand("version.open", args);
      }}
      onKeyDown={(e) => {
        rowMenu(menu).onKeyDown(e);
        if (!e.defaultPrevented && e.key === "Enter" && e.target === e.currentTarget) {
          e.preventDefault();
          runCommand("version.open", args);
        }
      }}
    >
      <span className="co-history-version-node" aria-hidden="true">
        <Milestone size={14} />
      </span>
      <span className="co-history-version-main">
        <span className="co-history-version-name">{v.name}</span>
        <span className="co-history-meta">
          {phrase("Version saved by")} {v.created_by.name} · <RelTime t={v.created_at} />
        </span>
      </span>
    </li>
  );
}

/** This document's saved versions (server mode), for the timeline; reloaded when versions change. */
function useBranchVersions(docId: string | undefined): Version[] {
  const [versions, setVersions] = useState<Version[]>([]);
  const load = useCallback(async () => {
    if (!docId) return;
    setVersions(await api<Version[]>("GET", `/documents/${docId}/versions`).catch(() => []));
  }, [docId]);
  useEffect(() => {
    void load();
  }, [load]);
  useOnChanged("versions", load);
  return versions;
}

/** An empty history's next step: the first sketch, when the open tab can start one. */
function firstStep(): EmptyStateAction | undefined {
  const c = registry.resolve("sketch.on.top");
  if (!c || (c.enabled && !c.enabled())) return undefined;
  return { label: "Sketch on Top", icon: PencilLine, onClick: () => runCommand("sketch.on.top") };
}
