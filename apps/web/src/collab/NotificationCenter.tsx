/**
 * The notification list in the bell's popover (plan 4.10 task 7, CO-8):
 * grouped by document, each item with the actor's avatar, a glyph for its
 * kind, what happened and when. A click marks it read and deep-links to what
 * it announces: the review, the comment thread or the release card.
 * ↑/↓, Home and End move through the list; Esc and an outside click close it
 * (the Popover). Loaded on the bell's first open.
 */
import { cloud } from "../cloud/registry";
import { phrase } from "../i18n";
import {
  AtSign, BellOff, Building2, CheckCheck, CircleCheck, FileBox, GitMerge, GitPullRequestArrow, MessageSquareText,
  MessageSquareWarning, Share2, Stamp, type LucideIcon,
} from "lucide-react";
import { useCallback, type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/http";
import { Avatar, Button, EmptyState, friendlyError, toast } from "../ui";
import { RelTime, RowSkeletons } from "./bits";
import { changed, useOnChanged } from "./bus";
import { cx } from "./cx";
import { currentDocId, requestDeepLink } from "./deepLink";
import { presenceColor } from "./format";
import { groupNotifications, type Notification, notificationTarget, notificationText } from "./notify";

const GLYPH: Record<string, LucideIcon> = {
  mention: AtSign,
  comment_assigned: MessageSquareText,
  review_requested: GitPullRequestArrow,
  review_approved: CircleCheck,
  review_changes_requested: MessageSquareWarning,
  review_merged: GitMerge,
  share: Share2,
  org_invite: Building2,
};
const glyphOf = (kind: string): LucideIcon => GLYPH[kind] ?? (kind.startsWith("release_") ? Stamp : AtSign);

export interface NotificationCenterProps {
  go: (path: string) => void;
  /** The unread count changed here (an item opened, everything marked read). */
  onUnread: (n: number | ((cur: number) => number)) => void;
  /** Optional total unread count from the server (when >50 notifications exist). */
  totalUnread?: number;
  /** Optional callback to re-fetch the authoritative unread count from the server. */
  onRefreshCount?: () => void;
  /** Closes the popover (before navigating). */
  onClose: () => void;
  /** Showing the list is reading it (a phone): there is no "Mark all read" to find first. The title is the dialog's. */
  readOnShow?: boolean;
}

export default function NotificationCenter({ go, onUnread, totalUnread, onRefreshCount, onClose, readOnShow }: NotificationCenterProps) {
  const [items, setItems] = useState<Notification[] | null>(null);
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const ns = await api<Notification[]>("GET", "/notifications?limit=50");
      if (!alive) return;
      setItems(ns);
      // The rows keep their dots while the list is open: they say which are new. If the server doesn't hear it, the count stays.
      if (readOnShow && ns.some((n) => !n.read_at)) void api("POST", "/notifications/read-all").then(() => changed("notifications-read"), () => undefined);
      // Mentions and reviews do not carry the document's name; the documents list does.
      if (ns.some((n) => n.document_id && typeof n.data?.document_name !== "string")) {
        const docs = await api<{ id: string; name: string }[]>("GET", "/documents?limit=200").catch(() => []);
        if (alive) setNames(new Map(docs.map((d) => [d.id, d.name])));
      }
    })().catch((e) => {
      if (!alive) return;
      setError(friendlyError(e));
      setItems([]);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const groups = useMemo(() => (items ? groupNotifications(items, names) : []), [items, names]);
  const unread = items?.filter((n) => !n.read_at).length ?? 0;
  const hasUnread = unread > 0 || (totalUnread ?? 0) > 0;
  useOnChanged(
    "notifications",
    useCallback(() => {
      setItems((xs) => xs && xs.map((x) => ({ ...x, read_at: x.read_at ?? Date.now() })));
    }, []),
  );

  // The list takes focus once it has rows, unless the user already moved it.
  useEffect(() => {
    if (!items?.length) return;
    const pop = list.current?.closest<HTMLElement>(".ui-popover");
    const active = document.activeElement;
    if (pop && (active === pop || active === document.body)) rows()[0]?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items?.length]);

  const rows = () => [...(list.current?.querySelectorAll<HTMLButtonElement>("button.notif-row") ?? [])];
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = rows();
    const i = all.indexOf(document.activeElement as HTMLButtonElement);
    let next = -1;
    if (e.key === "ArrowDown") next = i < 0 ? 0 : Math.min(i + 1, all.length - 1);
    else if (e.key === "ArrowUp") next = i < 0 ? all.length - 1 : Math.max(i - 1, 0);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = all.length - 1;
    else return;
    e.preventDefault();
    all[next]?.focus();
  };

  const markAll = async () => {
    try {
      await api("POST", "/notifications/read-all");
      setItems((xs) => xs && xs.map((x) => ({ ...x, read_at: x.read_at ?? Date.now() })));
      onUnread(0);
    } catch (e) {
      toast({ title: "Couldn't mark the notifications read", description: friendlyError(e), tone: "danger" });
    }
  };

  const open = (n: Notification) => {
    onClose();
    let read: Promise<unknown> = Promise.resolve();
    if (!n.read_at && !readOnShow) {
      setItems((xs) => xs && xs.map((x) => (x.id === n.id ? { ...x, read_at: Date.now() } : x)));
      onUnread((c) => Math.max(0, c - 1));
      read = api("POST", `/notifications/${n.id}/read`)
        .then(() => onRefreshCount?.())
        .catch(() => undefined);
    }
    const target = notificationTarget(n);
    if (!target) return;
    if ("page" in target) {
      // A path of its own (a standalone cloud app), not a page of this one.
      // Leaving the page drops requests on their way: "read" goes first, for a second at most.
      if (target.page.startsWith("/")) void Promise.race([read, new Promise((r) => setTimeout(r, 1000))]).then(() => window.location.assign(target.page));
      else go(target.page);
      return;
    }
    // A page already showing the document takes the link at once; another opens it and takes it on mount.
    requestDeepLink(target.link);
    if (currentDocId() !== target.link.docId) go(`d/${target.link.docId}`);
  };

  return (
    <div className="co-notif" ref={list} onKeyDown={onKeyDown}>
      {!readOnShow && (
        <header className="co-notif-head">
          <h2 className="co-notif-title">{phrase("Notifications")}</h2>
          <Button variant="ghost" size="sm" icon={CheckCheck} disabled={!hasUnread} disabledReason="Everything is read" onClick={() => void markAll()}>
            {phrase("Mark all read")}
          </Button>
        </header>
      )}
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      {!items ? (
        <RowSkeletons n={3} />
      ) : groups.length ? (
        <div className="co-notif-groups">
          {groups.map((g) => (
            <section key={g.key || "none"} className="co-notif-group" aria-label={g.key ? (g.title ?? phrase("A document")) : phrase("Your organisation")}>
              <h3 className="co-notif-doc">
                {g.key ? <FileBox size={14} aria-hidden="true" /> : <Building2 size={14} aria-hidden="true" />}
                <span className="co-notif-doc-name">{g.key ? (g.title ?? phrase("A document")) : phrase("Your organisation")}</span>
              </h3>
              <ul className="co-notif-list">
                {g.items.map((n) => (
                  <li key={n.id}>
                    <NotificationRow n={n} onOpen={() => open(n)} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        !error && (
          <EmptyState size="sm" icon={BellOff} title={phrase("You're all caught up")} description="Mentions, review requests, shares and releases show up here." />
        )
      )}
    </div>
  );
}

function NotificationRow({ n, onOpen }: { n: Notification; onOpen: () => void }) {
  const { action, detail } = notificationText(n);
  const meta = cloud.notifyCloudMeta?.(n);
  const Glyph = meta?.icon ?? glyphOf(n.kind);
  const who = meta?.who ?? n.actor?.name ?? "Thrivima";
  return (
    <button type="button" className={cx("notif-row co-notif-row", !n.read_at && "unread")} onClick={onOpen}>
      <span className="co-notif-who" aria-hidden="true">
        <Avatar name={who.replace(/^@/, "")} size={28} color={n.actor ? presenceColor(n.actor.id) : undefined} />
        <span className="co-notif-glyph">
          <Glyph size={12} />
        </span>
      </span>
      <span className="co-notif-main">
        <span className="co-notif-line">
          <b>{who}</b> {phrase(action)}
        </span>
        {detail && <span className="co-notif-detail">{phrase(detail)}</span>}
        <RelTime t={n.created_at} className="co-notif-time" />
      </span>
      {!n.read_at && <span className="co-notif-dot" role="img" aria-label={phrase("Unread")} />}
    </button>
  );
}
