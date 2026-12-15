/**
 * Release management: pin parts or tabs of an immutable version to a
 * revision (A, B, … Z, AA), route it through approvers, release or obsolete
 * it. Rejections are written inline and obsoleting asks first (CO-14).
 * Each release card has a context menu (addendum UX-B) whose actions are
 * commands (commands.ts, UX-D), like its buttons.
 */
import { phrase } from "../i18n";
import { Check, Ellipsis, FileText, Link, Milestone, Package, Stamp, ThumbsDown, ThumbsUp, X } from "lucide-react";
import { type MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/http";
import type { Me } from "../api/types";
import type { Document } from "../doc/types";
import { Avatar, Badge, type BadgeTone, Button, EmptyState, friendlyError, IconButton, type MenuItem, openContextMenuAt, runCommand, Segmented, toast } from "../ui";
import { RelTime, RowSkeletons } from "./bits";
import { setCurrent, useOnChanged } from "./bus";
import { commandItem, copyText, itemLink } from "./commands";
import { NewRelease } from "./NewRelease";
import { byItem, type RevisionEntry } from "./releaseModel";
import { rovingKeys, rowMenu, suggested } from "./rowMenu";
import { Composer } from "./Composer";
import { cx } from "./cx";
import { presenceColor } from "./format";
import { partNameOf } from "../partstudio/partNames";
import { flash, focusSoon } from "./hooks";

interface UserRef { id: string; name: string }
type State = "pending" | "approved" | "released" | "rejected" | "obsolete";
interface Release {
  id: string; version_id: string; version_name: string; title: string; notes: string; state: State; auto_release: boolean;
  created_by: UserRef; created_at: number; released_at: number | null;
  items: { item_key: string; tab_id: string; part_id: string | null; part_number: string | null; revision: string }[];
  approvers: { user: UserRef; state: "pending" | "approved" | "rejected"; comment: string | null }[];
}

const STATE: Record<State, { label: string; tone: BadgeTone }> = {
  pending: { label: "Waiting for approval", tone: "warning" },
  approved: { label: "Approved", tone: "accent" },
  released: { label: "Released", tone: "success" },
  rejected: { label: "Rejected", tone: "danger" },
  obsolete: { label: "Obsolete", tone: "neutral" },
};

export interface ReleasesPanelProps {
  docId: string;
  doc: Document;
  me: Me;
  /** The open branch, for copied links. */
  branch?: string;
  canEdit: boolean;
  /** Document owners and org admins can release anyone's approved release. */
  isOwner?: boolean;
  canManage?: boolean;
  /** The version a new release starts from ("Release this version"). */
  initialVersion?: string;
  /** Opens Versions & history, where versions are saved (a release needs one). */
  onOpenVersions?: () => void;
  /** Whether the new-release form shows; controlled when given, so the dock header's "New release" can open it. */
  creating?: boolean;
  onCreatingChange?: (creating: boolean) => void;
  /** A release to bring into view and mark (a notification, link or command); `n` repeats the request, `then` opens the reject form. */
  focus?: { id: string; n: number; then?: "reject" } | null;
}

export function ReleasesPanel({ docId, doc, me, canEdit, onOpenVersions, focus, initialVersion, ...props }: ReleasesPanelProps) {
  const canManage = props.canManage ?? props.isOwner ?? false;
  const canRelease = (r: Release) => canEdit && (r.created_by.id === me.user.id || canManage);
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [ownCreating, setOwnCreating] = useState(false);
  const creating = props.creating ?? ownCreating;
  const setCreating = (c: boolean) => (props.onCreatingChange ? props.onCreatingChange(c) : setOwnCreating(c));
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [view, setView] = useState<"releases" | "parts">("releases");
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setReleases(await api<Release[]>("GET", `/documents/${docId}/releases`));
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
      setReleases((r) => r ?? []);
    }
  }, [docId]);
  useEffect(() => {
    void load();
  }, [load]);
  useOnChanged("releases", load);
  // R7-I: the manufacturability report the server attached to a release ("DFM report <release id> …" in the blob store).
  const [reports, setReports] = useState<Record<string, { hash: string; name: string }>>({});
  const loadReports = useCallback(async () => {
    try {
      const list = await api<{ hash: string; name: string }[]>("GET", `/documents/${docId}/blobs`);
      const out: Record<string, { hash: string; name: string }> = {};
      for (const b of list) {
        const m = /^DFM report (\S+) /.exec(b.name);
        if (m) out[m[1]] = b;
      }
      setReports(out);
    } catch {
      setReports({});
    }
  }, [docId]);
  useEffect(() => {
    void loadReports();
  }, [loadReports, releases?.length]);
  // A deep link shows its release: scrolled into view, focused and marked for a moment.
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!focus || !releases) return;
    const card = listRef.current?.querySelector<HTMLElement>(`[data-release="${CSS.escape(focus.id)}"]`);
    if (!card) return;
    setCurrent("release", focus.id);
    if (focus.then === "reject") setRejecting(focus.id);
    card.scrollIntoView({ block: "nearest" });
    card.focus({ preventScroll: true });
    flash(card);
    // Handled once per request (`n`), not again when the list reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, releases === null]);

  const reject = async (r: Release, comment: string) => {
    await api("POST", `/documents/${docId}/releases/${r.id}/reject`, { comment });
    setRejecting(null);
    await load();
    toast({ title: `You rejected ${r.title}` });
  };
  const menu = (r: Release) => (): MenuItem[] => {
    setCurrent("release", r.id);
    const mine = r.approvers.find((a) => a.user.id === me.user.id);
    const args = { releaseId: r.id };
    const asked = r.state === "pending" && mine?.state === "pending";
    const approve = asked ? commandItem("release.approve", args, { label: "Approve" }) : null;
    const rejectItem = asked ? commandItem("release.reject", args, { label: "Reject…" }) : null;
    const release = r.state === "approved" && canRelease(r) ? commandItem("release.release", args, { label: "Release now" }) : null;
    const own = [commandItem("release.copyLink", args, { label: "Copy link" })].filter((i): i is NonNullable<typeof i> => !!i);
    const obsolete = r.state === "released" && canEdit ? commandItem("release.obsolete", args, { label: "Mark obsolete" }) : null;
    return [...suggested([approve, rejectItem, release]), ...own, ...(obsolete ? [{ kind: "separator" as const }, obsolete] : [])];
  };
  const moreAt = (items: () => MenuItem[]) => (e: MouseEvent<HTMLButtonElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    openContextMenuAt(Math.round(b.right - 8), Math.round(b.bottom + 4), items());
  };
  const itemName = (tabId: string, partId: string | null) => {
    const tab = doc.tabs[tabId];
    if (!partId) return tab?.name ?? "A deleted element";
    const named = tab?.kind.type === "part_studio" ? partNameOf(tab.kind, partId) : null;
    return named ? `${named} · ${tab?.name}` : `A part of ${tab?.name ?? "a deleted element"}`;
  };
  const dialog = creating && (
    <NewRelease
      docId={docId}
      doc={doc}
      me={me}
      branch={props.branch ?? "main"}
      initialVersion={initialVersion}
      onOpenVersions={onOpenVersions}
      onClose={() => setCreating(false)}
      onCreated={(r) => {
        setCreating(false);
        setView("releases");
        void load().then(() => focusSoonRelease(r.id));
      }}
    />
  );
  const focusSoonRelease = (id: string) =>
    requestAnimationFrame(() => {
      const card = listRef.current?.querySelector<HTMLElement>(`[data-release="${CSS.escape(id)}"]`);
      if (card) {
        card.focus({ preventScroll: true });
        card.scrollIntoView({ block: "nearest" });
        flash(card);
      }
    });

  return (
    <div className="co-panel co-releases">
      {releases && releases.length > 0 && (
        <div className="co-toolbar">
          <Segmented
            aria-label={phrase("Group")}
            size={24}
            fullWidth
            value={view}
            onValueChange={(v) => setView(v as "releases" | "parts")}
            options={[
              { value: "releases", label: "Releases", icon: Stamp },
              { value: "parts", label: "By part", icon: Package },
            ]}
          />
        </div>
      )}
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      {!releases ? (
        <RowSkeletons n={2} />
      ) : releases.length && view === "parts" ? (
        <ByPart docId={docId} itemName={itemName} onOpen={(id) => {
          setView("releases");
          focusSoonRelease(id);
        }} />
      ) : releases.length ? (
        <ul className="co-cards releases" aria-label={phrase("Releases")} ref={listRef} onKeyDown={rovingKeys("[data-release]")}>
          {releases.map((r, i) => {
            const mine = r.approvers.find((a) => a.user.id === me.user.id);
            const S = STATE[r.state];
            const items = menu(r);
            return (
              <li
                key={r.id}
                className="release co-card"
                data-release={r.id}
                tabIndex={i === 0 ? 0 : -1}
                aria-label={`${r.title}, ${S.label}`}
                {...rowMenu(items)}
                onFocus={(e) => e.target === e.currentTarget && setCurrent("release", r.id)}
              >
                <div className="co-card-head">
                  <Badge tone={S.tone}>{S.label}</Badge>
                  <span className="co-card-aside">
                    <Milestone size={14} aria-hidden="true" />
                    {r.version_name}
                  </span>
                  <IconButton label="More actions" icon={Ellipsis} size={24} tooltipSide="left" className="co-more" onClick={moreAt(items)} />
                </div>
                <p className="co-card-title">{r.title}</p>
                <ul className="co-release-items">
                  {r.items.map((i) => (
                    <li key={i.item_key}>
                      <span className="co-rev">{phrase("Rev")} {i.revision}</span>
                      <span className="co-release-item">{itemName(i.tab_id, i.part_id)}</span>
                      {i.part_number && <span className="co-muted num">{i.part_number}</span>}
                    </li>
                  ))}
                </ul>
                {r.notes && <p className="co-card-notes">{r.notes}</p>}
                {reports[r.id] && (
                  <a className="co-release-report" href={`/api/documents/${encodeURIComponent(docId)}/blobs/${reports[r.id].hash}`} download={reports[r.id].name}>
                    <FileText size={14} aria-hidden="true" />
                    {phrase("DFM report")}
                  </a>
                )}
                {r.approvers.length > 0 && (
                  <ul className="co-people" aria-label={phrase("Approvers")}>
                    {r.approvers.map((a) => (
                      <li key={a.user.id} className="co-person-row">
                        <Avatar name={a.user.name} size={20} color={presenceColor(a.user.id)} />
                        <span className="co-person-name">{a.user.name}</span>
                        {a.state === "approved" ? (
                          <Badge tone="success" icon={Check}>{phrase("Approved")}</Badge>
                        ) : a.state === "rejected" ? (
                          <Badge tone="danger" icon={X}>{phrase("Rejected")}</Badge>
                        ) : (
                          <Badge tone="neutral">{phrase("Pending")}</Badge>
                        )}
                        {a.comment && <span className="co-person-note">{a.comment}</span>}
                      </li>
                    ))}
                  </ul>
                )}
                {rejecting === r.id ? (
                  <Composer
                    label="Why is it rejected?"
                    required="Say why, so the author knows what to change"
                    submitLabel="Reject release"
                    submitIcon={ThumbsDown}
                    submitVariant="danger"
                    autoFocus
                    onSubmit={(t) => reject(r, t)}
                    onCancel={() => {
                      setRejecting(null);
                      focusSoon(`co-reject-${r.id}`);
                    }}
                  />
                ) : (
                  <div className="co-actions">
                    {r.state === "pending" && mine?.state === "pending" && (
                      <>
                        <Button size="sm" icon={ThumbsUp} onClick={() => runCommand("release.approve", { releaseId: r.id })}>
                          {phrase("Approve")}
                        </Button>
                        <Button id={`co-reject-${r.id}`} size="sm" icon={ThumbsDown} onClick={() => setRejecting(r.id)}>
                          {phrase("Reject")}
                        </Button>
                      </>
                    )}
                    {r.state === "approved" && canRelease(r) && (
                      <Button variant="primary" size="sm" icon={Stamp} onClick={() => runCommand("release.release", { releaseId: r.id })}>
                        {phrase("Release")}
                      </Button>
                    )}
                    {r.state === "released" && canEdit && (
                      <Button variant="ghost" size="sm" icon={X} onClick={() => runCommand("release.obsolete", { releaseId: r.id })}>
                        {phrase("Mark obsolete")}
                      </Button>
                    )}
                    {r.state === "pending" && r.created_by.id === me.user.id && (
                      // Approvers open the release from this link (or their notification).
                      <Button variant="ghost" size="sm" icon={Link} onClick={() => void copyText(itemLink({ docId, branch: props.branch ?? "main" }, "release", r.id), "Link for approvers")}>
                        {phrase("Copy link for approvers")}
                      </Button>
                    )}
                    <span className="co-card-meta">
                      {r.created_by.name} · <RelTime t={r.released_at ?? r.created_at} />
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          size="sm"
          icon={Stamp}
          title={phrase("No releases yet")}
          description="Release the parts of a saved version: each gets revision A, then B, and so on. Released revisions never change, so drawings and BOMs can rely on them."
          primary={canEdit ? { label: "New release", icon: Stamp, onClick: () => setCreating(true) } : undefined}
          secondary={!canEdit ? undefined : onOpenVersions ? { label: "Open Versions & history", icon: Milestone, onClick: onOpenVersions } : undefined}
        />
      )}
      {dialog}
    </div>
  );
}

/** Every item ever released, with its revisions newest first; the released one is current. */
function ByPart({ docId, itemName, onOpen }: { docId: string; itemName: (tabId: string, partId: string | null) => string; onOpen: (releaseId: string) => void }) {
  const [history, setHistory] = useState<RevisionEntry[] | null>(null);
  const load = useCallback(() => {
    api<RevisionEntry[]>("GET", `/documents/${docId}/revisions`).then(setHistory, () => setHistory([]));
  }, [docId]);
  useEffect(load, [load]);
  useOnChanged("releases", load);
  if (!history) return <RowSkeletons n={2} />;
  const groups = byItem(history);
  if (!groups.length) return <EmptyState size="sm" icon={Package} title={phrase("No revisions yet")} description="Each released item appears here with its revision history." />;
  return (
    <ul className="co-cards co-parts" aria-label={phrase("Released items")}>
      {groups.map((g) => (
        <li key={g.key} className="co-card co-part-card">
          <div className="co-card-head">
            <Package size={16} aria-hidden="true" className="co-row-icon" />
            <span className="co-card-title">{itemName(g.tabId, g.partId)}</span>
            {g.partNumber && <span className="co-card-aside num">{g.partNumber}</span>}
          </div>
          <ol className="co-revs" aria-label={`Revisions of ${itemName(g.tabId, g.partId)}`}>
            {g.revisions.map((r) => {
              const S = STATE[r.state];
              const current = g.current?.release_id === r.release_id;
              return (
                <li key={`${r.release_id}-${r.revision}`}>
                  <button type="button" className={cx("co-rev-row", current && "is-current")} onClick={() => onOpen(r.release_id)} aria-label={`Rev ${r.revision}, ${S.label}${current ? ", current" : ""}: ${r.release_title}. Show the release`}>
                    <span className="co-rev num">{phrase("Rev")} {r.revision}</span>
                    <Badge size="sm" tone={S.tone}>
                      {current ? "Current" : S.label}
                    </Badge>
                    <span className="co-rev-title">{r.release_title}</span>
                    <span className="co-row-aside">
                      <RelTime t={r.released_at ?? r.created_at} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </li>
      ))}
    </ul>
  );
}
