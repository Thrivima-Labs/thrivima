/**
 * Comments on the document (plan 4.10 task 5, CO-5, CO-6): a composer that
 * anchors a new thread to the open tab and selection, named in words ("End
 * face of Extrude 1"); numbered pins on the model for threads with a place;
 * "Go to" restores the author's view; @mentions autocomplete from the
 * people the document can be shared with and notify them; bodies render a
 * small Markdown. Threads reply, edit, resolve (with Undo) and delete inline
 * or from their context menu (UX-B), and every action is also a command
 * (commands.ts, UX-D). Updates arrive over the document's WebSocket.
 */
import { phrase } from "../i18n";
import { CircleCheck, CircleDot, Crosshair, Ellipsis, MapPin, MessageSquarePlus, MessageSquareText, Reply, Share2, TriangleAlert, X } from "lucide-react";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/http";
import type { Comment as ApiComment, Me } from "../api/types";
import type { DocSession } from "../doc/session";
import type { Document } from "../doc/types";
import type { Vec3 } from "../viewport/types";
import { Avatar, Badge, Button, EmptyState, friendlyError, IconButton, type MenuItem, openContextMenuAt, runCommand, Segmented } from "../ui";
import { anchorText, type CommentAnchor, newAnchor, recentPickPoint, selectionLabel, watchCanvasClicks } from "./anchors";
import { RelTime, RowSkeletons } from "./bits";
import { setCurrent, useOnChanged } from "./bus";
import { CommentPins, type Pin } from "./CommentPins";
import { commandItem } from "./commands";
import { onCommentEvent } from "./commentEvents";
import { Composer } from "./Composer";
import { cx } from "./cx";
import { plainBody, presenceColor, truncate } from "./format";
import { flash, focusSoon } from "./hooks";
import { Markdown } from "./Markdown";
import { useMentionSource } from "./mentionSource";
import { compact, rovingKeys, rowMenu, suggested } from "./rowMenu";

type Filter = "open" | "resolved" | "all";

/** A thread to show (a notification, a link or a command); `then` starts a reply or an edit, or focuses the new-comment field. */
export interface CommentFocus {
  id: string;
  n: number;
  then?: "reply" | "edit" | "compose";
}

type Comment = Omit<ApiComment, "replies"> & { deleted?: boolean; replies?: Comment[] };

export interface CommentsPanelProps {
  docId: string;
  branch: string;
  me: Me;
  /** Effective document role (`owner` | `editor` | `commenter` | `viewer`). */
  role?: ReturnType<DocSession["role"]>;
  /** True when the caller can comment, reply and resolve/reopen threads. */
  canComment?: boolean;
  /** The open element tab; a new comment is anchored to it. */
  tabId?: string;
  /** The selected references; a new comment is anchored to them. */
  selection: string[];
  /** For live updates; without it the list refreshes after changes made here. */
  session?: DocSession;
  /** For tab and feature names in anchors. */
  doc?: Document;
  isOwner?: boolean;
  /** Comments were added, resolved, reopened or deleted (the rail badge counts open threads). */
  onChanged?: () => void;
  focus?: CommentFocus | null;
}

interface Posted {
  comment: Comment;
  warnings?: { user_id: string; message: string }[];
}

const NEW_ID = "co-new-comment-field";

export function CommentsPanel({ docId, branch, me, role, canComment: canCommentProp, tabId, selection, session, doc, isOwner, onChanged, focus }: CommentsPanelProps) {
  const effectiveRole = role ?? session?.role() ?? "editor";
  const canComment = canCommentProp ?? effectiveRole !== "viewer";
  const [comments, setComments] = useState<Comment[] | null>(null);
  const [filter, setFilter] = useState<Filter>("open");
  const [replying, setReplying] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setComments(await api<Comment[]>("GET", `/documents/${docId}/comments?status=${filter}`));
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
      setComments((c) => c ?? []);
    }
  }, [docId, filter]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => watchCanvasClicks(), []);
  const reload = useCallback(() => {
    void load();
    onChanged?.();
  }, [load, onChanged]);
  // Commands (a menu, the palette, an agent) changed comments.
  useOnChanged("comments", load);
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = onCommentEvent(session, () => {
      clearTimeout(t);
      t = setTimeout(() => void load(), 150);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, [session, load]);

  const mentions = useMentionSource(docId, me.user.id);

  // The point on the model a new comment is about: where the click that made the selection landed.
  const picked = useRef<Vec3 | null>(null);
  const selectionKey = selection.join("\n");
  useEffect(() => {
    picked.current = selectionKey ? recentPickPoint() : null;
  }, [selectionKey]);

  // A notification, link or command shows its thread, under "All" when the filter hides it.
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!focus) return;
    if (focus.then === "compose") {
      if (canComment) focusSoon(NEW_ID);
      return;
    }
    if (!comments) return;
    const thread = comments.find((c) => c.id === focus.id || c.replies?.some((r) => r.id === focus.id));
    if (!thread) {
      if (filter !== "all") {
        setComments(null);
        setFilter("all");
      }
      return;
    }
    setActive(thread.id);
    setCurrent("comment", focus.id);
    const focused = thread.id === focus.id ? thread : thread.replies?.find((r) => r.id === focus.id);
    if (focus.then === "reply" && canComment && !thread.deleted) {
      setEditing(null);
      setReplying(thread.id);
    } else if (focus.then === "edit" && canComment && !focused?.deleted) {
      setReplying(null);
      setEditing(focus.id);
    }
    const card = listRef.current?.querySelector<HTMLElement>(`[data-thread="${CSS.escape(thread.id)}"]`);
    if (!card) return;
    card.scrollIntoView({ block: "nearest" });
    if (!focus.then) card.focus({ preventScroll: true });
    flash(card);
    // Handled once per request (`n`), not again when the list reloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, comments === null]);

  // Mentioned people who cannot see the document were not notified: said under the composer, with Share for owners.
  const [warning, setWarning] = useState<string | null>(null);
  const notNotified = (warnings: Posted["warnings"]) => {
    setWarning(warnings?.length ? `${warnings.map((w) => w.message).join(" ")} Share the document with them so they can see it.` : null);
  };
  const post = async (body: string, parent?: string) => {
    const anchor = parent || !tabId ? undefined : newAnchor(tabId, selection, doc, selection.length ? (picked.current ?? recentPickPoint()) : null);
    const r = await api<Posted>("POST", `/documents/${docId}/comments`, { body, parent_id: parent, anchor });
    if (parent) closeReply(parent);
    reload();
    notNotified(r.warnings);
  };
  const edit = async (c: Comment, body: string) => {
    const r = await api<Posted>("PATCH", `/documents/${docId}/comments/${c.id}`, { body });
    setEditing(null);
    focusSoon(`co-thread-${threadOf(comments, c.id)}`);
    reload();
    notNotified(r.warnings);
  };
  // A closed reply composer hands focus back to its thread's Reply button.
  const closeReply = (id: string) => {
    setReplying(null);
    focusSoon(`co-reply-${id}`);
  };

  const menuFor =
    (c: Comment, thread: Comment): (() => MenuItem[]) =>
    () => {
      setCurrent("comment", c.id);
      const mine = c.author.id === me.user.id;
      const root = c.id === thread.id;
      const deleted = Boolean(c.deleted);
      const args = { commentId: c.id };
      const answer = canComment && root && !c.resolved && !deleted ? commandItem("comment.reply", args, { label: "Reply" }) : null;
      const close = canComment && root && !deleted ? (c.resolved ? commandItem("comment.reopen", args, { label: "Reopen" }) : commandItem("comment.resolve", args, { label: "Resolve" })) : null;
      // Someone else's open thread: answering or resolving it is the likely next step (UX-C).
      const lead = root && !c.resolved && !deleted && !mine && canComment;
      const own = compact([
        !lead && answer,
        !lead && close,
        root && !deleted && anchorText(c.anchor as CommentAnchor, doc) ? commandItem("comment.goTo", args, { label: "Go to anchor" }) : null,
        commandItem("comment.copyLink", args, { label: "Copy link" }),
        canComment && mine && !deleted ? commandItem("comment.edit", args, { label: "Edit" }) : null,
      ]);
      const del = canComment && !deleted && (mine || isOwner) ? commandItem("comment.delete", args, { label: "Delete" }) : null;
      return [...(lead ? suggested([answer, close]) : []), ...own, ...(del ? [{ kind: "separator" as const }, del] : [])];
    };
  const moreAt = (items: () => MenuItem[]) => (e: MouseEvent<HTMLButtonElement>) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    openContextMenuAt(Math.round(r.right - 8), Math.round(r.bottom + 4), items());
  };

  // Pins: open threads with a point on the model in the open tab, numbered as listed.
  const pins: Pin[] = [];
  const pinOf = new Map<string, number>();
  for (const c of comments ?? []) {
    const a = c.anchor as CommentAnchor | null;
    const point = a?.geometry?.point;
    if (c.resolved || c.deleted || !point || a?.tab_id !== tabId) continue;
    const n = pins.length + 1;
    pins.push({ id: c.id, n, point, text: `${c.author.name}: ${truncate(plainBody(c.body), 60)}` });
    pinOf.set(c.id, n);
  }
  const openThread = (id: string) => {
    setActive(id);
    setCurrent("comment", id);
    const card = listRef.current?.querySelector<HTMLElement>(`[data-thread="${CSS.escape(id)}"]`);
    if (card) {
      card.scrollIntoView({ block: "nearest" });
      card.focus({ preventScroll: true });
      flash(card);
    }
  };

  const where = selection.length ? selectionLabel(selection, doc, tabId) : null;
  return (
    <div className="co-panel co-comments">
      {canComment && (
        <Composer
          className="co-new-comment"
          id={NEW_ID}
          label="New comment"
          placeholder={where ? `Comment on ${where}… Type @ to mention someone` : "Write a comment… Type @ to mention someone"}
          submitLabel="Comment"
          submitIcon={MessageSquareText}
          mentions={mentions}
          onSubmit={(t) => post(t)}
        />
      )}
      {warning && (
        <div className="co-warning" role="status">
          <TriangleAlert size={14} aria-hidden="true" />
          <span>{warning}</span>
          {isOwner && (
            <Button variant="ghost" size="sm" icon={Share2} onClick={() => runCommand("share.open")}>
              {phrase("Share")}
            </Button>
          )}
          <IconButton label="Dismiss" icon={X} size={24} onClick={() => setWarning(null)} />
        </div>
      )}
      {canComment && where && (
        <p className="co-anchor-preview">
          <MapPin size={14} aria-hidden="true" />
          <span>{phrase("On")} {where}</span>
        </p>
      )}
      <div className="co-toolbar">
        <Segmented
          aria-label={phrase("Show")}
          size={24}
          fullWidth
          value={filter}
          onValueChange={(v) => {
            setComments(null);
            setFilter(v as Filter);
          }}
          options={[
            { value: "open", label: "Open" },
            { value: "resolved", label: "Resolved" },
            { value: "all", label: "All" },
          ]}
        />
      </div>
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      {!comments ? (
        <RowSkeletons n={3} />
      ) : comments.length ? (
        <ul className="co-cards comments" aria-label={phrase("Comments")} ref={listRef} onKeyDown={rovingKeys("[data-thread]")}>
          {comments.map((c, i) => {
            const anchor = anchorText(c.anchor as CommentAnchor, doc);
            const pin = pinOf.get(c.id);
            const items = menuFor(c, c);
            return (
              <li
                key={c.id}
                id={`co-thread-${c.id}`}
                className={cx("comment co-card co-thread", c.resolved && "resolved", active === c.id && "is-active")}
                data-thread={c.id}
                tabIndex={i === 0 ? 0 : -1}
                aria-label={c.deleted ? "Deleted comment" : `${c.author.name}: ${truncate(plainBody(c.body), 80)}`}
                {...rowMenu(items)}
                onFocus={(e) => {
                  if (e.target === e.currentTarget) setCurrent("comment", c.id);
                }}
                onClick={() => {
                  setActive(c.id);
                  setCurrent("comment", c.id);
                }}
              >
                <CommentHead c={c} more={<IconButton label="More actions" icon={Ellipsis} size={24} tooltipSide="left" className="co-more" onClick={moreAt(items)} />} />
                {c.deleted ? (
                  <p className="co-hint">{phrase("This comment was deleted.")}</p>
                ) : canComment && editing === c.id ? (
                  <Composer label="Edit comment" initial={c.body} required="Write something first" submitLabel="Save" autoFocus mentions={mentions} onSubmit={(t) => edit(c, t)} onCancel={() => setEditing(null)} />
                ) : (
                  <Markdown text={c.body} />
                )}
                {!c.deleted && anchor && (
                  <button
                    type="button"
                    className="co-anchor"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActive(c.id);
                      setCurrent("comment", c.id);
                      runCommand("comment.goTo", { commentId: c.id });
                    }}
                    aria-label={`Go to ${anchor}`}
                  >
                    {pin ? (
                      <span className="co-anchor-pin num" aria-hidden="true">
                        {pin}
                      </span>
                    ) : (
                      <MapPin size={14} aria-hidden="true" />
                    )}
                    <span className="co-anchor-text">{anchor}</span>
                    <Crosshair className="co-anchor-go" size={14} aria-hidden="true" />
                  </button>
                )}
                {c.replies && c.replies.length > 0 && (
                  <ul className="co-replies" aria-label={phrase("Replies")}>
                    {c.replies.map((r) => (
                      <li key={r.id} className="reply co-reply" data-comment={r.id} tabIndex={-1} {...rowMenu(menuFor(r, c))} onFocus={() => setCurrent("comment", r.id)}>
                        <CommentHead c={r} small />
                        {r.deleted ? (
                          <p className="co-hint">{phrase("This comment was deleted.")}</p>
                        ) : canComment && editing === r.id ? (
                          <Composer label="Edit reply" initial={r.body} required="Write something first" submitLabel="Save" autoFocus mentions={mentions} onSubmit={(t) => edit(r, t)} onCancel={() => setEditing(null)} />
                        ) : (
                          <Markdown text={r.body} />
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                {canComment && !c.deleted && (replying === c.id ? (
                  <Composer
                    label={`Reply to ${c.author.name}`}
                    placeholder={phrase("Write a reply… Type @ to mention someone")}
                    required="Write a reply first"
                    submitLabel="Reply"
                    submitIcon={Reply}
                    autoFocus
                    mentions={mentions}
                    onSubmit={(t) => post(t, c.id)}
                    onCancel={() => closeReply(c.id)}
                  />
                ) : (
                  <div className="co-actions">
                    {!c.resolved && (
                      <Button id={`co-reply-${c.id}`} variant="ghost" size="sm" icon={Reply} onClick={() => setReplying(c.id)}>
                        {phrase("Reply")}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={c.resolved ? CircleDot : CircleCheck}
                      onClick={(e) => {
                        e.stopPropagation();
                        runCommand(c.resolved ? "comment.reopen" : "comment.resolve", { commentId: c.id });
                      }}
                    >
                      {c.resolved ? "Reopen" : "Resolve"}
                    </Button>
                  </div>
                ))}
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          size="sm"
          icon={MessageSquareText}
          title={filter === "resolved" ? "No resolved comments" : filter === "open" ? "No open comments" : "No comments yet"}
          description={filter === "resolved" ? "Resolved threads collect here." : "Select a face or edge to comment on it, or write a note for everyone above. Type @ to mention someone."}
          primary={filter !== "resolved" && canComment ? { label: "Write a comment", icon: MessageSquarePlus, onClick: () => focusSoon(NEW_ID) } : undefined}
          secondary={filter === "resolved" ? { label: "Show open comments", icon: CircleDot, onClick: () => setFilter("open") } : undefined}
        />
      )}
      <CommentPins pins={pins} tabId={tabId} branch={branch} active={active} onOpen={openThread} />
    </div>
  );
}

const threadOf = (comments: Comment[] | null, id: string) => comments?.find((c) => c.id === id || c.replies?.some((r) => r.id === id))?.id ?? id;

function CommentHead({ c, small, more }: { c: Comment; small?: boolean; more?: ReactNode }) {
  return (
    <div className="co-comment-head">
      <Avatar name={c.author.name} size={small ? 20 : 24} color={presenceColor(c.author.id)} />
      <span className="co-comment-author">{c.author.name}</span>
      <RelTime t={c.created_at} className="co-comment-time" />
      {c.resolved && !small && (
        <Badge tone="success" size="sm" icon={CircleCheck}>
          {phrase("Resolved")}
        </Badge>
      )}
      {more}
    </div>
  );
}
