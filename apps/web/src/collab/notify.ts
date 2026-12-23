/**
 * Notifications in words, grouped by document, and where each one leads
 * (plan 4.10 task 7, CO-8). Pure, so vitest covers it; the list itself is
 * NotificationCenter.tsx.
 */
import { cloud } from "../cloud/registry";
import { phrase, phraseWith } from "../i18n";
import type { DeepLink } from "./deepLink";
import { humanize, plainBody, truncate } from "./format";

/** gc-server's notification (`GET /notifications`). */
export interface Notification {
  id: string;
  kind: string;
  actor: { id: string; name: string } | null;
  document_id: string | null;
  data: Record<string, unknown>;
  created_at: number;
  read_at: number | null;
}

/** The Share dialog's words for a role. */
const ROLE_WORDS: Record<string, string> = { viewer: "can view", commenter: "can comment", editor: "can edit", owner: "owner" };

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/**
 * What happened, after the actor's name ("mentioned you"), and the line under
 * it: the comment's words, the review's or release's title. In English, for phrase(), unless a name is part of it.
 */
export function notificationText(n: Notification): { action: string; detail: string | null } {
  const cm = cloud.notifyCloudMeta?.(n);
  if (cm) return { action: cm.text, detail: cm.detail ?? null };
  const d = n.data ?? {};
  const title = str(d.title);
  const quoted = title ? `“${truncate(title, 80)}”` : null;
  switch (n.kind) {
    case "mention":
      return { action: "mentioned you", detail: str(d.excerpt) ? `“${truncate(plainBody(String(d.excerpt)), 120)}”` : null };
    case "comment_assigned":
      return { action: "assigned a comment to you", detail: str(d.excerpt) ? `“${truncate(plainBody(String(d.excerpt)), 120)}”` : null };
    case "review_requested":
      return { action: "asked you to review a change", detail: quoted };
    case "review_approved":
      return { action: "approved your review", detail: quoted };
    case "review_changes_requested":
      return { action: "requested changes on your review", detail: quoted };
    case "review_merged":
      return { action: "merged your review", detail: quoted };
    case "share": {
      const role = ROLE_WORDS[String(d.role)] ?? "can view";
      return { action: "shared a document with you", detail: `You ${role === "owner" ? "are an owner" : role}` };
    }
    case "org_invite":
      return { action: phraseWith("added you to {org}", { org: str(d.org_name) ?? phrase("an organisation") }), detail: null };
    case "release_approval_requested":
      return { action: "asked you to approve a release", detail: quoted };
    case "release_approved":
      return { action: "approved a release", detail: quoted };
    case "release_rejected":
      return { action: "rejected a release", detail: str(d.comment) ? `“${truncate(String(d.comment), 120)}”` : quoted };
    case "release_released":
      return { action: "released", detail: quoted };
    case "release_obsoleted":
      return { action: "marked a release obsolete", detail: quoted };
    default:
      return { action: humanize(n.kind).toLowerCase(), detail: quoted };
  }
}

/** Where a notification leads: a panel and item in its document, the Team page, or nowhere. */
export function notificationTarget(n: Notification): { link: DeepLink } | { page: string } | null {
  const cm = cloud.notifyCloudMeta?.(n);
  if (cm?.path) return { page: cm.path };
  const d = n.data ?? {};
  if (n.kind === "org_invite") return { page: "team" };
  if (!n.document_id) return null;
  const docId = n.document_id;
  if (n.kind === "mention" || n.kind === "comment_assigned") return { link: { docId, panel: "comments", commentId: str(d.comment_id) ?? undefined } };
  if (n.kind.startsWith("review_")) return { link: { docId, panel: "reviews", reviewId: str(d.review_id) ?? undefined } };
  if (n.kind.startsWith("release_")) return { link: { docId, panel: "releases", releaseId: str(d.release_id) ?? undefined } };
  return { link: { docId } };
}

export interface NotificationGroup {
  /** The document id, or "" for notifications about no document. */
  key: string;
  /** The document's name; null when it is not known (a deleted document). */
  title: string | null;
  items: Notification[];
}

/**
 * Notifications by document, newest group first; within a group newest
 * first. `names` maps document ids to names (from the notification itself
 * when it carries one, else the caller's list of documents).
 */
export function groupNotifications(items: readonly Notification[], names: ReadonlyMap<string, string>): NotificationGroup[] {
  const byKey = new Map<string, NotificationGroup>();
  const sorted = [...items].sort((a, b) => b.created_at - a.created_at);
  for (const n of sorted) {
    const about = n.document_id ? undefined : cloud.notifyCloudMeta?.(n)?.group;
    // A heading of its own never shares a key with a document's id.
    const key = n.document_id ?? (about ? `about:${about}` : "");
    let g = byKey.get(key);
    if (!g) {
      const own = str(n.data?.document_name);
      g = { key, title: about ?? (key ? (names.get(key) ?? own ?? null) : null), items: [] };
      byKey.set(key, g);
    }
    if (!g.title && key) g.title = str(n.data?.document_name);
    g.items.push(n);
  }
  return [...byKey.values()];
}
