/**
 * Design reviews (CAD pull requests): the list and a new review. A review's
 * detail (conversation, changes, 3D and the merge box) is ReviewDetail.tsx.
 */
import { phrase } from "../i18n";
import { ArrowLeft, Check, GitBranch, GitPullRequestArrow, GitPullRequestCreateArrow, Milestone } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/http";
import type { Branch, Me } from "../api/types";
import type { DocSession } from "../doc/session";
import type { Document } from "../doc/types";
import { Button, Checkbox, EmptyState, Field, friendlyError, IconButton, Input, type MenuItem, Segmented, Select, Textarea } from "../ui";
import type { NavPreset } from "../viewport/navigation";
import { RelTime, RowSkeletons } from "./bits";
import { setCurrent, useOnChanged } from "./bus";
import { onReviewEvent } from "./reviewEvents";
import { commandItem } from "./commands";
import { humanize } from "./format";
import { REVIEW_STATUS as STATUS, ReviewDetail } from "./ReviewDetail";
import type { Reviewer } from "./reviewModel";
import { requestBlocked } from "./reviewRules";
import { rovingKeys, rowMenu, suggested } from "./rowMenu";

export { DiffView } from "./DiffView";
export type { DocDiff } from "./diffChanges";

// ---------------------------------------------------------------- types (subset of @graphicad/protocol)

interface UserRef { id: string; name: string }
type ReviewStatus = "open" | "merged" | "closed";
interface Review {
  id: string; source_branch: string; target_branch: string; title: string; description: string; status: ReviewStatus;
  created_by: UserRef; created_at: number; merged_at: number | null; reviewers: Reviewer[]; approvals: number;
}
interface AclEntry { principal_type: "user" | "team"; principal_id: string; principal_name: string; role: string }

const ROLE: Record<string, string> = { viewer: "Can view", commenter: "Can comment", editor: "Can edit", owner: "Owner" };

// ---------------------------------------------------------------- reviews panel

export interface ReviewsPanelProps {
  docId: string;
  branch: string;
  me: Me;
  /** Effective document role (`owner` | `editor` | `commenter` | `viewer`). */
  role?: "owner" | "editor" | "commenter" | "viewer";
  /** Document editors/owners can create and merge reviews. */
  canEdit?: boolean;
  /** Commenters/editors/owners can comment and submit review verdicts. */
  canComment?: boolean;
  /** Document owners (and org admins) can close and reopen anyone's review. */
  isOwner: boolean;
  branches: Branch[];
  /** The branch being viewed, for tab and feature names in conflicts. */
  doc: Document;
  theme: "dark" | "light";
  navPreset: NavPreset;
  /** A review was merged into `target`. */
  onMerged: (target: string) => void;
  /** Reviews were created, merged, closed or reopened (the rail badge counts open ones). */
  onChanged?: () => void;
  /** Opens Versions & history, where branches are made (a review needs two). */
  onOpenVersions?: () => void;
  /** The document's live session: a review in view follows its comments and verdicts. */
  session?: DocSession;
  /** What the panel shows; controlled when given, so the dock header's "Request review" can switch it. */
  view?: ReviewsView;
  onViewChange?: (view: ReviewsView) => void;
}

export type ReviewsView = { kind: "list" } | { kind: "new" } | { kind: "detail"; id: string };

/** Why a review cannot be requested yet, or null. */

export function ReviewsPanel(props: ReviewsPanelProps) {
  const { docId, branches } = props;
  const role = props.role ?? props.session?.role() ?? "viewer";
  const canEdit = props.canEdit ?? (role === "owner" || role === "editor");
  const canComment = props.canComment ?? role !== "viewer";
  const [ownView, setOwnView] = useState<ReviewsView>({ kind: "list" });
  const view = props.view ?? ownView;
  const setView = (v: ReviewsView) => (props.onViewChange ? props.onViewChange(v) : setOwnView(v));
  const [status, setStatus] = useState<ReviewStatus>("open");
  const [reviews, setReviews] = useState<Review[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setReviews(await api<Review[]>("GET", `/documents/${docId}/reviews?status=${status}`));
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
      setReviews((r) => r ?? []);
    }
  }, [docId, status]);
  useEffect(() => {
    if (view.kind === "list") void load();
  }, [load, view.kind]);
  useOnChanged(
    "reviews",
    useCallback(() => {
      if (view.kind === "list") void load();
    }, [load, view.kind]),
  );
  // Someone else opened, reviewed, merged or closed a review: the list follows.
  const listSession = props.session;
  useEffect(() => {
    if (view.kind !== "list") return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const off = onReviewEvent(listSession, () => {
      clearTimeout(t);
      t = setTimeout(() => void load(), 150);
    });
    return () => {
      clearTimeout(t);
      off();
    };
  }, [listSession, load, view.kind]);
  // Back from a review, focus returns to its row in the list (or the list's first control).
  const listRef = useRef<HTMLDivElement>(null);
  const returnTo = useRef<string | null>(null);
  useEffect(() => {
    if (view.kind !== "list" || !reviews || returnTo.current == null) return;
    const root = listRef.current;
    const row = root?.querySelector<HTMLElement>(`[data-review="${CSS.escape(returnTo.current)}"]`) ?? root?.querySelector<HTMLElement>("[role=radio], button");
    returnTo.current = null;
    row?.focus();
  }, [view.kind, reviews]);
  const back = (id: string) => {
    returnTo.current = id;
    // The list reloads; focus waits for the fresh one, which has a review created meanwhile.
    setReviews(null);
    setView({ kind: "list" });
  };

  if (view.kind === "detail") {
    return <ReviewDetail key={view.id} {...props} role={role} canEdit={canEdit} canComment={canComment} id={view.id} onBack={() => back(view.id)} />;
  }
  if (view.kind === "new" && canEdit) {
    return (
      <NewReview
        {...props}
        role={role}
        canEdit={canEdit}
        canComment={canComment}
        onCancel={() => back("")}
        onCreated={(r) => {
          props.onChanged?.();
          setView({ kind: "detail", id: r.id });
        }}
      />
    );
  }
  const blocked = requestBlocked(branches);
  return (
    <div className="co-panel co-reviews" ref={listRef}>
      <div className="co-toolbar">
        <Segmented
          aria-label={phrase("Status")}
          size={24}
          fullWidth
          value={status}
          onValueChange={(v) => {
            setReviews(null);
            setStatus(v as ReviewStatus);
          }}
          options={(["open", "merged", "closed"] as const).map((s) => ({ value: s, label: STATUS[s].label }))}
        />
      </div>
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      {!reviews ? (
        <RowSkeletons n={2} />
      ) : reviews.length ? (
        <ul className="co-list" aria-label={`${STATUS[status].label} reviews`} onKeyDown={rovingKeys("[data-review]")}>
          {reviews.map((r, i) => {
            const S = STATUS[r.status];
            return (
              <li key={r.id}>
                <button
                  type="button"
                  className="co-row co-review-row"
                  data-review={r.id}
                  tabIndex={i === 0 ? 0 : -1}
                  {...rowMenu(reviewMenu(r, props.me.user.id, props.isOwner, canEdit, canComment))}
                  onFocus={() => setCurrent("review", r.id)}
                  onClick={() => setView({ kind: "detail", id: r.id })}
                >
                  <S.icon className={`co-row-icon co-state-${r.status}`} size={16} aria-label={S.label} />
                  <span className="co-row-main">
                    <span className="co-row-title">{r.title}</span>
                    <span className="co-row-meta">
                      {r.source_branch} → {r.target_branch}
                    </span>
                    <span className="co-row-meta">
                      {r.created_by.name} · <RelTime t={r.created_at} />
                    </span>
                  </span>
                  {r.reviewers.length > 0 && (
                    <span className="co-row-aside num" aria-label={`${r.approvals} of ${r.reviewers.length} approved`}>
                      <Check size={14} aria-hidden="true" />
                      {r.approvals}/{r.reviewers.length}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState
          size="sm"
          icon={GitPullRequestArrow}
          title={`No ${status} reviews`}
          description={
            status === "open"
              ? !canEdit
                ? "Reviews of changes to this document appear here."
                : blocked
                  ? "Make a branch in Versions & history, change it, then request a review to merge it."
                  : "Request a review to have your branch checked before it is merged."
              : status === "merged"
                ? "Reviews appear here once their branch is merged."
                : "Closed reviews appear here. You can reopen them."
          }
          primary={status === "open" && !blocked && canEdit ? { label: "Request review", icon: GitPullRequestCreateArrow, onClick: () => setView({ kind: "new" }) } : undefined}
          secondary={status === "open" && blocked && canEdit && props.onOpenVersions ? { label: "Open Versions & history", icon: Milestone, onClick: props.onOpenVersions } : undefined}
        />
      )}
    </div>
  );
}

/**
 * A review's context menu (addendum UX-B), with what the user is likely to do
 * next first: approve or ask for changes when they were asked to review it,
 * merge it when it is their approved review.
 */
function reviewMenu(r: Review, me: string, isOwner?: boolean, canEdit?: boolean, canComment?: boolean): () => MenuItem[] {
  return () => {
    setCurrent("review", r.id);
    const args = { reviewId: r.id };
    const author = r.created_by.id === me;
    const asked = !!canComment && r.status === "open" && r.reviewers.some((x) => x.user.id === me && x.state === "pending");
    const ready = !!canEdit && r.status === "open" && author && r.reviewers.length > 0 && r.approvals >= r.reviewers.length;
    const open = commandItem("review.open", args, { label: "Open" });
    const lead = suggested([asked && commandItem("review.approve", args, { label: "Approve" }), asked && commandItem("review.requestChanges", args, { label: "Request changes…" }), ready && commandItem("review.merge", args, { label: `Merge into ${r.target_branch}` })]);
    const own = [open, canComment && r.status === "open" && !author && !asked ? commandItem("review.approve", args, { label: "Approve" }) : null, commandItem("review.copyLink", args, { label: "Copy link" })].filter(
      (x): x is NonNullable<typeof x> => !!x,
    );
    const manage = author || isOwner;
    const end = r.status === "open" && manage ? commandItem("review.close", args, { label: "Close review…" }) : r.status === "closed" && manage ? commandItem("review.reopen", args, { label: "Reopen" }) : null;
    return [...lead, ...own, ...(end ? [{ kind: "separator" as const }, end] : [])];
  };
}

// ---------------------------------------------------------------- new review

function NewReview({ docId, branch, branches, me, onCancel, onCreated }: ReviewsPanelProps & { onCancel: () => void; onCreated: (r: Review) => void }) {
  const others = branches.filter((b) => b.name !== branch);
  const [source, setSource] = useState(branch === (branches[0]?.name ?? "main") && others[0] ? others[0].name : branch);
  const [target, setTarget] = useState(branches.find((b) => b.name !== source)?.name ?? "main");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [people, setPeople] = useState<AclEntry[] | null>(null);
  const [reviewers, setReviewers] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<{ document: AclEntry[]; project: AclEntry[] }>("GET", `/documents/${docId}/permissions`)
      .then((p) => {
        const seen = new Map<string, AclEntry>();
        for (const a of [...p.document, ...p.project]) if (a.principal_type === "user" && a.principal_id !== me.user.id) seen.set(a.principal_id, a);
        setPeople([...seen.values()]);
      })
      .catch(() => setPeople([]));
  }, [docId, me.user.id]);
  useEffect(() => {
    if (target === source) setTarget(branches.find((b) => b.name !== source)?.name ?? "main");
  }, [source, target, branches]);

  const submit = async () => {
    if (busy || source === target) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Review>("POST", `/documents/${docId}/reviews`, { title: title.trim() || `Merge ${source} into ${target}`, description, source, target, reviewers: [...reviewers] });
      onCreated(r);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="co-panel co-form co-review-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onKeyDown={(e) => {
        // Esc backs out of the form before it closes the panel.
        if (e.key === "Escape" && !e.defaultPrevented) {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <div className="co-subhead">
        <IconButton label="Back to reviews" icon={ArrowLeft} size={24} tooltipSide="right" onClick={onCancel} />
        <h3 className="co-subhead-title">{phrase("Request a review")}</h3>
      </div>
      <div className="co-form-row">
        <Field label="From branch">
          <Select value={source} onValueChange={setSource} options={branches.map((b) => ({ value: b.name, label: b.name, icon: GitBranch }))} />
        </Field>
        <Field label="Into">
          <Select value={target} onValueChange={setTarget} options={branches.filter((b) => b.name !== source).map((b) => ({ value: b.name, label: b.name, icon: GitBranch }))} />
        </Field>
      </div>
      <Field label="Title">
        <Input value={title} placeholder={`Merge ${source} into ${target}`} onChange={(e) => setTitle(e.target.value)} autoFocus />
      </Field>
      <Field label="Description" hint="What changed and why.">
        <Textarea rows={3} autoGrow value={description} onChange={(e) => setDescription(e.target.value)} />
      </Field>
      <fieldset className="co-fieldset">
        <legend className="co-legend">{phrase("Reviewers")}</legend>
        {people == null ? (
          <RowSkeletons n={1} />
        ) : people.length ? (
          people.map((p) => (
            <Checkbox
              key={p.principal_id}
              checked={reviewers.has(p.principal_id)}
              onCheckedChange={(on) =>
                setReviewers((s) => {
                  const n = new Set(s);
                  if (on) n.add(p.principal_id);
                  else n.delete(p.principal_id);
                  return n;
                })
              }
              label={p.principal_name}
              description={ROLE[p.role] ?? humanize(p.role)}
            />
          ))
        ) : (
          <p className="co-hint">{phrase("Share the document with teammates to ask them for a review.")}</p>
        )}
      </fieldset>
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      <div className="co-form-actions">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {phrase("Cancel")}
        </Button>
        <Button type="submit" variant="primary" size="sm" icon={GitPullRequestCreateArrow} loading={busy} disabled={source === target} disabledReason="Pick two different branches">
          {phrase("Create review")}
        </Button>
      </div>
    </form>
  );
}
