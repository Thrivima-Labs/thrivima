/**
 * A design review, laid out like a pull request (plan 4.10 task 8, CO-9):
 *
 * - a header with the status chip, the branch pills and the way back;
 * - **Conversation**: the timeline (opened, every verdict with its comment,
 *   comments, merged or closed), the Review composer (Comment, Approve or
 *   Request changes; the author only comments) and the merge box, whose
 *   checks say what holds the merge back ("1 review pending") and which
 *   offers "Merge anyway" when only reviews do;
 * - **Changes**: the conflicts to resolve, then the readable diff;
 * - **3D**: the geometry difference, with the full 3D diff a click away.
 *
 * Merge gate (CO-2): Merge is enabled once every conflict has a resolution.
 * The preview's `changes` take the target's value for unresolved conflicts,
 * so they can be empty while conflicts exist; they only block a merge when
 * there are no conflicts. Each choice re-runs the preview, so Changes shows
 * what the merge will do. After a merge the box says who merged it and
 * offers to delete the merged branch. "Close review" sits apart and asks.
 */
import { phrase } from "../i18n";
import {
  ArrowLeft, ArrowRight, Box, Check, CircleCheck, CircleDashed, CircleX, Ellipsis, GitBranch, GitMerge, GitPullRequestArrow, GitPullRequestClosed, History, MessageSquare, ThumbsDown, ThumbsUp, Trash2, X,
} from "lucide-react";
import { type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError } from "../api/http";
import type { Comment as ApiComment } from "../api/types";
import {
  Avatar, Badge, type BadgeTone, Button, confirmDialog, EmptyState, friendlyError, IconButton, type MenuItem, openContextMenuAt, plural, RadioCards, runCommand, Segmented, Tabs, TabsContent, TabsList, TabsTrigger, toast,
} from "../ui";
import { RelTime, RowSkeletons } from "./bits";
import { changed, setCurrent, useOnChanged } from "./bus";
import { commandItem } from "./commands";
import { onCommentEvent } from "./commentEvents";
import { onReviewEvent } from "./reviewEvents";
import { Composer } from "./Composer";
import { type Conflict, type ConflictChoice, conflictView, resolutionsFor } from "./conflicts";
import { cx } from "./cx";
import { changeItems, type DocDiff } from "./diffChanges";
import { DiffInline, DiffModal } from "./DiffModal";
import { DiffView } from "./DiffView";
import { presenceColor } from "./format";
import { compact } from "./rowMenu";
import { focusSoon, useLatest } from "./hooks";
import { paramLabel } from "./labels";
import { Markdown } from "./Markdown";
import { useMentionSource } from "./mentionSource";
import { type CheckState, mergedRefs, mergeGate, type ReviewerState, type ReviewLike, timeline, type TimelineEvent, type UserRef } from "./reviewModel";
import type { ReviewsPanelProps } from "./Reviews";

interface Review extends ReviewLike {
  id: string;
  source_branch_id?: string;
  target_branch_id?: string;
  branch_deleted?: boolean;
  merge_seq?: number | null;
  merge_status?: { clean: boolean; conflicts: number; approved: boolean } | null;
}
/** gc-server also says whether a comment was deleted (a root with replies stays as a tombstone). */
type Comment = ApiComment & { deleted?: boolean };
interface MergePreview {
  clean: boolean;
  conflicts: Conflict[];
  changes: DocDiff;
  doc: import("../doc/types").Document;
}

export const REVIEW_STATUS: Record<Review["status"], { label: string; tone: BadgeTone; icon: typeof GitMerge }> = {
  open: { label: "Open", tone: "success", icon: GitPullRequestArrow },
  merged: { label: "Merged", tone: "merged", icon: GitMerge },
  closed: { label: "Closed", tone: "neutral", icon: GitPullRequestClosed },
};

type Tab = "conversation" | "changes" | "3d";

export function ReviewDetail(props: ReviewsPanelProps & { id: string; onBack: () => void }) {
  const { docId, id, me, isOwner, doc, onBack, onMerged, onChanged } = props;
  const role = props.role ?? props.session?.role() ?? "viewer";
  const canEdit = props.canEdit ?? (role === "owner" || role === "editor");
  const canComment = props.canComment ?? role !== "viewer";
  const [r, setR] = useState<Review | null>(null);
  const [preview, setPreview] = useState<MergePreview | null>(null);
  const [previewMissingBranch, setPreviewMissingBranch] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [threads, setThreads] = useState<Comment[] | null>(null);
  const [mergedBy, setMergedBy] = useState<UserRef | null>(null);
  const [mergedDiff, setMergedDiff] = useState<DocDiff | null>(null);
  const [choices, setChoices] = useState<Record<string, ConflictChoice>>({});
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("conversation");
  const [diffOpen, setDiffOpen] = useState(false);
  const [merging, setMerging] = useState(false);
  const conflicts = useRef<Conflict[]>([]);
  const choicesRef = useLatest(choices);
  const mentions = useMentionSource(docId, me.user.id);
  // Opening a review moves focus to its title, so the list's row that opened it is not left focused and gone.
  const titleRef = useRef<HTMLHeadingElement>(null);
  const focused = useRef(false);
  useEffect(() => {
    if (!r || focused.current) return;
    focused.current = true;
    const active = document.activeElement;
    // Only when focus was in the panel (or lost with the list): never steal it from the canvas or a field elsewhere.
    if (!active || active === document.body || titleRef.current?.closest("[data-dock-panel]")?.contains(active)) titleRef.current?.focus({ preventScroll: true });
  }, [r]);

  const loadThreads = useCallback(async () => {
    setThreads(await api<Comment[]>("GET", `/documents/${docId}/comments?status=all&review=${encodeURIComponent(id)}`).catch(() => []));
  }, [docId, id]);
  const load = useCallback(async () => {
    try {
      const rv = await api<Review>("GET", `/documents/${docId}/reviews/${id}`);
      setR(rv);
      void loadThreads();
      if (rv.status === "open") {
        if (rv.branch_deleted) {
          conflicts.current = [];
          setPreview(null);
          setPreviewMissingBranch(true);
          setPreviewError(null);
        } else {
          try {
            let pv = await api<MergePreview>("POST", `/documents/${docId}/merge/preview`, { source: rv.source_branch, target: rv.target_branch });
            conflicts.current = pv.conflicts;
            // A reload (someone commented) keeps the choices made so far, and Changes keeps showing their result.
            const made = choicesRef.current;
            if (pv.conflicts.length && Object.keys(made).length) {
              pv = await api<MergePreview>("POST", `/documents/${docId}/merge/preview`, { source: rv.source_branch, target: rv.target_branch, resolutions: resolutionsFor(pv.conflicts, made) });
            }
            setPreview(pv);
            setPreviewMissingBranch(false);
            setPreviewError(null);
          } catch (pe) {
            conflicts.current = [];
            setPreview(null);
            if (pe instanceof ApiError && pe.status === 404) {
              setPreviewMissingBranch(true);
              setPreviewError(null);
            } else {
              setPreviewMissingBranch(false);
              setPreviewError(friendlyError(pe));
            }
          }
        }
      } else {
        setPreview(null);
        setPreviewMissingBranch(false);
        setPreviewError(null);
      }
      if (rv.status === "merged") {
        const refs = mergedRefs(rv);
        if (refs) {
          // Who merged: the change the merge made on the target names its author.
          api<{ ops: { user: UserRef }[] }>("GET", `/documents/${docId}/branches/${encodeURIComponent(rv.target_branch)}/history?before=${(rv.merge_seq ?? 0) + 1}&limit=1`).then(
            (h) => setMergedBy(h.ops[0]?.user ?? null),
            () => undefined,
          );
          api<DocDiff>("GET", `/documents/${docId}/diff?from=${encodeURIComponent(refs.before)}&to=${encodeURIComponent(refs.after)}`).then(setMergedDiff, () => undefined);
        }
      }
      setError(null);
    } catch (e) {
      setError(friendlyError(e, { 404: "This review was deleted, or you no longer have access to it." }));
    }
  }, [docId, id, loadThreads]);
  useEffect(() => {
    void load();
    setCurrent("review", id);
  }, [load, id]);
  useOnChanged("reviews", load);
  useOnChanged("comments", loadThreads);
  // Verdicts, status changes and comments arrive on the document's socket; a burst (a verdict and its comment) loads once.
  const session = props.session;
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined;
    const soon = () => {
      clearTimeout(t);
      t = setTimeout(() => void load(), 150);
    };
    const offComments = onCommentEvent(session, soon);
    const offReviews = onReviewEvent(session, (e) => e.review.id === id && soon());
    const off = () => {
      offComments();
      offReviews();
    };
    const visible = () => document.visibilityState === "visible" && void load();
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(t);
      off();
      document.removeEventListener("visibilitychange", visible);
    };
  }, [session, load, id]);

  // Each choice re-runs the preview, so Changes shows what the merge will do.
  const chosen = JSON.stringify(choices);
  const seq = useRef(0);
  useEffect(() => {
    // Without a choice the preview from load() already says what the merge would do.
    if (!r || r.status !== "open" || !conflicts.current.length || chosen === "{}") return;
    const mine = ++seq.current;
    const t = setTimeout(() => {
      api<MergePreview>("POST", `/documents/${docId}/merge/preview`, {
        source: r.source_branch,
        target: r.target_branch,
        resolutions: resolutionsFor(conflicts.current, JSON.parse(chosen) as Record<string, ConflictChoice>),
      })
        .then((pv) => mine === seq.current && setPreview(pv))
        .catch(() => undefined);
    }, 200);
    return () => clearTimeout(t);
  }, [chosen, r, docId]);

  const events = useMemo(() => (r ? timeline(r, (threads ?? []).filter((t) => !t.deleted || t.replies?.length), mergedBy) : []), [r, threads, mergedBy]);

  if (!r) {
    return (
      <div className="co-panel co-review">
        <div className="co-subhead">
          <IconButton label="All reviews" icon={ArrowLeft} size={24} tooltipSide="right" onClick={onBack} />
        </div>
        {error ? (
          <p className="co-error" role="alert">
            {error}
          </p>
        ) : (
          <RowSkeletons n={3} />
        )}
      </div>
    );
  }

  const author = r.created_by.id === me.user.id;
  const manage = author || isOwner;
  const sourceBranch = r.source_branch_id
    ? props.branches.find((b) => b.id === r.source_branch_id)
    : props.branches.find((b) => b.name === r.source_branch);
  const targetBranch = r.target_branch_id
    ? props.branches.find((b) => b.id === r.target_branch_id)
    : props.branches.find((b) => b.name === r.target_branch);
  const branchLeft = Boolean(sourceBranch);
  const targetLeft = Boolean(targetBranch);
  const branchDeleted = Boolean(r.branch_deleted) || previewMissingBranch;
  const list = preview?.conflicts ?? [];
  const unresolved = list.filter((c) => !choices[c.path]).length;
  const gate = mergeGate({
    loading: !preview && !branchDeleted && !previewError,
    branchDeleted,
    previewError,
    conflicts: list.length,
    unresolved,
    identical: !!preview?.changes.identical,
    reviewers: r.reviewers,
    approvals: r.approvals,
    target: r.target_branch,
    targetProtected: !!targetBranch?.protected,
    plural,
  });
  const diff = r.status === "open" ? (preview?.changes ?? null) : r.status === "merged" ? mergedDiff : null;
  const changeCount = diff ? changeItems(diff, preview?.doc ?? doc, paramLabel).length : null;
  // What the 3D diff compares: the target and the branch while open, the target around the merge after.
  const refs =
    r.status === "merged"
      ? mergedRefs(r)
      : r.status === "open"
        ? !branchDeleted
          ? { before: `branch:${targetBranch?.name ?? r.target_branch}`, after: `branch:${sourceBranch?.name ?? r.source_branch}` }
          : null
        : branchLeft && targetLeft
          ? { before: `branch:${targetBranch!.name}`, after: `branch:${sourceBranch!.name}` }
          : null;
  const diffLabels = r.status === "merged" ? { from: `${r.target_branch} before`, to: `${r.target_branch} after the merge` } : { from: r.target_branch, to: r.source_branch };

  const verdict = async (path: "approve" | "request-changes", comment: string) => {
    await api("POST", `/documents/${docId}/reviews/${id}/${path}`, { comment: comment || undefined });
    changed("comments");
    await load();
    onChanged?.();
    toast({ title: path === "approve" ? "You approved this review" : "You requested changes", tone: path === "approve" ? "success" : undefined });
  };
  const comment = async (body: string) => {
    await api("POST", `/documents/${docId}/comments`, { body, anchor: { review_id: id } });
    changed("comments");
    await loadThreads();
  };
  const close = async () => {
    const ok = await confirmDialog({
      title: "Close this review?",
      description: `Nobody can approve or merge it until it is reopened. The branch ${r.source_branch} stays as it is.`,
      confirmLabel: "Close review",
    });
    if (!ok) return;
    try {
      await api("POST", `/documents/${docId}/reviews/${id}/close`);
      await load();
      onChanged?.();
      toast({ title: "Review closed", description: "Find it under Closed to reopen it." });
    } catch (e) {
      toast({ title: "Couldn't close the review", description: friendlyError(e), tone: "danger" });
    }
  };
  const reopen = async () => {
    try {
      await api("POST", `/documents/${docId}/reviews/${id}/reopen`);
      await load();
      onChanged?.();
      toast({ title: "Review reopened", tone: "success" });
    } catch (e) {
      toast({ title: "Couldn't reopen the review", description: friendlyError(e), tone: "danger" });
    }
  };
  const merge = async (anyway: boolean) => {
    if (!canEdit || merging || (anyway ? gate.anyway?.reason : !gate.ready)) return;
    if (anyway) {
      const waiting = r.reviewers.filter((x) => x.state !== "approved").map((x) => x.user.name);
      const ok = await confirmDialog({
        title: `Merge ${r.source_branch} without every approval?`,
        description: `${waiting.length ? `${waiting.join(", ")} ${waiting.length === 1 ? "hasn't" : "haven't"} approved it. ` : ""}The merge changes ${r.target_branch} for everyone; undoing it means changing it back by hand.`,
        confirmLabel: "Merge anyway",
      });
      if (!ok) return;
    }
    setMerging(true);
    setError(null);
    try {
      await api("POST", `/documents/${docId}/reviews/${id}/merge`, { resolutions: resolutionsFor(list, choices) });
      toast({ title: `Merged ${r.source_branch} into ${r.target_branch}`, tone: "success" });
      changed("branches");
      changed("history");
      onChanged?.();
      onMerged(r.target_branch);
      await load();
      focusSoon(`${id}-merged`);
    } catch (e) {
      setError(friendlyError(e));
      void load();
    } finally {
      setMerging(false);
    }
  };
  const S = REVIEW_STATUS[r.status];
  const names = { target: r.target_branch, source: r.source_branch };
  // Esc inside the review backs out one level, to the list; from the panel's title it closes the panel.
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return;
    e.preventDefault();
    e.stopPropagation();
    onBack();
  };
  const moreItems = (): MenuItem[] => {
    const args = { reviewId: r.id };
    const end = r.status === "open" && manage ? commandItem("review.close", args, { label: "Close review…" }) : r.status === "closed" && manage ? commandItem("review.reopen", args, { label: "Reopen" }) : null;
    return compact([
      commandItem("review.copyLink", args, { label: "Copy link" }),
      !!refs && { id: "diff", label: "View 3D changes", icon: Box, onSelect: () => setDiffOpen(true) },
      !!end && { kind: "separator" },
      end,
    ]);
  };
  const more = (e: MouseEvent<HTMLButtonElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    openContextMenuAt(Math.round(b.right - 8), Math.round(b.bottom + 4), moreItems());
  };

  return (
    <div className="co-panel co-review" onKeyDown={onKeyDown}>
      <div className="co-subhead">
        <IconButton label="All reviews" icon={ArrowLeft} size={24} tooltipSide="right" onClick={onBack} />
        <Badge tone={S.tone} icon={S.icon}>
          {S.label}
        </Badge>
        <IconButton label="More review actions" icon={Ellipsis} size={24} tooltipSide="left" className="co-subhead-end" onClick={more} />
      </div>
      <div className="co-review-head">
        <h3 className="co-review-title" tabIndex={-1} ref={titleRef}>
          {r.title}
        </h3>
        <p className="co-review-meta">
          <BranchPill name={r.source_branch} gone={r.status === "open" ? branchDeleted && !branchLeft : !branchLeft} />
          <ArrowRight className="co-review-arrow" size={14} aria-hidden="true" />
          <span className="ui-sr-only">{phrase("into")}</span>
          <BranchPill name={r.target_branch} gone={r.status === "open" ? branchDeleted && !targetLeft : !targetLeft} />
        </p>
        <p className="co-review-meta">
          {r.created_by.name} · <RelTime t={r.created_at} />
        </p>
      </div>
      <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="co-review-tabs">
        <TabsList size="sm" aria-label={phrase("Review")}>
          <TabsTrigger value="conversation" count={threads ? events.filter((e) => e.kind === "comment" || (e.kind === "verdict" && e.comment)).length || null : null}>
            {phrase("Conversation")}
          </TabsTrigger>
          <TabsTrigger value="changes" count={changeCount || (list.length ? list.length : null)}>
            {phrase("Changes")}
          </TabsTrigger>
          <TabsTrigger value="3d">
            3D
          </TabsTrigger>
        </TabsList>

        <TabsContent value="conversation" className="co-review-body">
          <Timeline events={events} loading={!threads} />
          {canComment && (
            <section className="co-review-compose" aria-label={author || r.status !== "open" ? "Comment" : "Review"}>
              {r.status === "open" && !author ? (
                <ReviewComposer key={id} mentions={mentions} onVerdict={verdict} onComment={comment} />
              ) : (
                <Composer label="Comment on this review" placeholder={phrase("Leave a comment")} submitLabel="Comment" submitIcon={MessageSquare} required="Write something first" mentions={mentions} onSubmit={comment} />
              )}
            </section>
          )}
          {r.status === "open" && (
            <MergeBox
              id={id}
              r={r}
              gate={gate}
              canEdit={canEdit}
              merging={merging}
              onMerge={() => void merge(false)}
              onMergeAnyway={() => void merge(true)}
              onResolve={() => {
                setTab("changes");
                focusSoon(`${id}-conflicts`);
              }}
            />
          )}
          {r.status === "merged" && (
            <div className="co-merge-box is-merged" role="status">
              <GitMerge className="co-merge-glyph" size={16} aria-hidden="true" />
              <p className="co-merge-done" id={`${id}-merged`} tabIndex={-1}>
                {phrase("Merged")}{mergedBy ? ` by ${mergedBy.name}` : ""} · {r.merged_at != null && <RelTime t={r.merged_at} />}
              </p>
              {branchLeft && sourceBranch ? (
                <div className="co-merge-after">
                  <span className="co-hint">{sourceBranch.name} is merged. Delete it to keep the branch list short; its history stays.</span>
                  <Button size="sm" icon={Trash2} disabled={!isOwner} disabledReason="Only the document's owners can delete branches" onClick={() => runCommand("branch.delete", { name: sourceBranch.name })}>
                    {phrase("Delete branch")} {sourceBranch.name}
                  </Button>
                </div>
              ) : (
                <span className="co-hint">{phrase("Branch")} {r.source_branch} was deleted.</span>
              )}
            </div>
          )}
          {error && (
            <p className="co-error" role="alert">
              {error}
            </p>
          )}
          {r.status === "open" && manage && (
            // Apart from the verdicts and the merge box: closing ends the review (plan 4.10 task 8).
            <div className="co-review-foot">
              <Button variant="ghost" size="sm" icon={GitPullRequestClosed} onClick={() => void close()}>
                {phrase("Close review")}
              </Button>
            </div>
          )}
          {r.status === "closed" && manage && (
            <div className="co-review-foot">
              <Button size="sm" icon={GitPullRequestArrow} onClick={() => void reopen()}>
                {phrase("Reopen review")}
              </Button>
            </div>
          )}
        </TabsContent>

        <TabsContent value="changes" className="co-review-body">
          {preview && list.length > 0 && (
            <section className="co-block co-block--first" aria-labelledby={`${id}-conflicts`}>
              <h4 className="co-block-title" id={`${id}-conflicts`} tabIndex={-1}>
                {phrase("Conflicts")}
                <span className="co-block-count num">
                  {list.length - unresolved} of {list.length} resolved
                </span>
              </h4>
              <p className="co-hint">{phrase("Both branches changed these since")} {r.source_branch} was made. Choose the value to keep for each.</p>
              <ul className="co-conflicts">
                {list.map((c) => {
                  const v = conflictView(c, [preview.doc, doc], names, paramLabel);
                  return (
                    <li key={c.path} className={cx("co-conflict", choices[c.path] && "is-resolved")}>
                      <div className="co-conflict-head">
                        <span className="co-conflict-title">{v.title}</span>
                        {v.context && <span className="co-conflict-context">{v.context}</span>}
                      </div>
                      <p className="co-conflict-why">{v.explanation}</p>
                      <RadioCards
                        label={`Value of ${v.title} to keep`}
                        hideLabel
                        className="co-choices"
                        value={choices[c.path] ?? null}
                        onValueChange={(val) => setChoices((s) => ({ ...s, [c.path]: val as ConflictChoice }))}
                        options={[
                          { value: "ours", label: r.target_branch, icon: GitBranch, meta: v.ours, data: { "data-branch": r.target_branch, "data-choice": "ours" } },
                          { value: "theirs", label: r.source_branch, icon: GitBranch, meta: v.theirs, data: { "data-branch": r.source_branch, "data-choice": "theirs" } },
                          ...(v.baseChoosable && v.base != null ? [{ value: "base", label: "Original", icon: History, meta: v.base, data: { "data-choice": "base" } }] : []),
                        ]}
                      />
                      {c.merged_with_markers && (
                        <details className="co-details">
                          <summary>{phrase("Show the conflicting lines")}</summary>
                          <pre className="co-code">{c.merged_with_markers}</pre>
                        </details>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          <section className={cx("co-block", !(preview && list.length) && "co-block--first")} aria-labelledby={`${id}-changes`}>
            <h4 className="co-block-title" id={`${id}-changes`}>
              {r.status === "merged" ? "What the merge changed" : "Changes"}
              {refs && (
                <Button variant="ghost" size="sm" icon={Box} className="co-block-action" onClick={() => setDiffOpen(true)}>
                  {phrase("View 3D changes")}
                </Button>
              )}
            </h4>
            {diff ? (
              <DiffView diff={diff} doc={preview?.doc ?? doc} pending={unresolved} />
            ) : r.status === "closed" ? (
              <p className="co-hint">{branchLeft ? "A closed review is not compared. Reopen it to see what merging would change." : `Branch ${r.source_branch} was deleted.`}</p>
            ) : branchDeleted ? (
              <p className="co-hint">{phrase("A branch in this review was deleted, so its changes can't be compared.")}</p>
            ) : previewError ? (
              <p className="co-error" role="alert">
                {previewError}
              </p>
            ) : (
              <RowSkeletons n={2} />
            )}
          </section>
        </TabsContent>

        <TabsContent value="3d" className="co-review-body">
          {tab === "3d" &&
            (refs ? (
              <DiffInline docId={docId} branch={r.target_branch} from={refs.before} to={refs.after} fromLabel={diffLabels.from} toLabel={diffLabels.to} doc={preview?.doc ?? doc} changes={r.status === "merged" ? diff : null} theme={props.theme} navPreset={props.navPreset} />
            ) : (
              <EmptyState size="sm" icon={Box} title={phrase("Nothing to compare")} description={`Branch ${r.source_branch} was deleted, so its geometry can't be shown.`} />
            ))}
        </TabsContent>
      </Tabs>
      {diffOpen && refs && (
        // An open review's Changes show the merge result; the 3D diff compares the two branches, so it lists their own differences.
        <DiffModal docId={docId} branch={r.target_branch} from={refs.before} to={refs.after} fromLabel={diffLabels.from} toLabel={diffLabels.to} doc={preview?.doc ?? doc} changes={r.status === "merged" ? diff : null} theme={props.theme} navPreset={props.navPreset} onClose={() => setDiffOpen(false)} />
      )}
    </div>
  );
}

function BranchPill({ name, gone }: { name: string; gone?: boolean }) {
  return (
    <Badge variant="outline" icon={GitBranch} className={gone ? "co-branch-gone" : undefined}>
      {name}
      {gone && <span className="ui-sr-only"> (deleted)</span>}
    </Badge>
  );
}

// ---------------------------------------------------------------- conversation

const VERDICT: Record<Exclude<ReviewerState, "pending">, { text: string; icon: typeof Check; tone: "success" | "danger" }> = {
  approved: { text: "approved these changes", icon: CircleCheck, tone: "success" },
  changes_requested: { text: "requested changes", icon: CircleX, tone: "danger" },
};

function Timeline({ events, loading }: { events: TimelineEvent[]; loading: boolean }) {
  return (
    <ol className="co-timeline" aria-label={phrase("Conversation")} aria-busy={loading || undefined}>
      {events.map((e, i) => (
        <li key={`${e.kind}-${i}`} className={cx("co-tl", `co-tl-${e.kind}`, e.kind === "verdict" && `is-${e.state}`)}>
          <TimelineItem e={e} />
        </li>
      ))}
      {loading && (
        <li className="co-tl">
          <RowSkeletons n={1} />
        </li>
      )}
    </ol>
  );
}

function Who({ u }: { u: UserRef }) {
  return <Avatar name={u.name} size={20} color={presenceColor(u.id)} className="co-tl-avatar" />;
}

function TimelineItem({ e }: { e: TimelineEvent }): ReactNode {
  switch (e.kind) {
    case "opened":
      return (
        <>
          <Who u={e.who} />
          <div className="co-tl-main">
            <p className="co-tl-line">
              <b>{e.who.name}</b> opened this review · <RelTime t={e.at} />
            </p>
            {e.description ? <Markdown text={e.description} className="co-tl-card" /> : <p className="co-hint">{phrase("No description.")}</p>}
          </div>
        </>
      );
    case "verdict": {
      const v = VERDICT[e.state];
      return (
        <>
          <span className={`co-tl-glyph is-${v.tone}`} aria-hidden="true">
            <v.icon size={16} />
          </span>
          <div className="co-tl-main">
            <p className="co-tl-line">
              <b>{e.who.name}</b> {v.text} · <RelTime t={e.at} />
            </p>
            {e.comment && (e.comment.deleted ? <p className="co-hint">{phrase("This comment was deleted.")}</p> : <Markdown text={e.comment.body} className="co-tl-card" />)}
            {(e.comment?.replies ?? []).map((x) => (
              <div key={x.id} className="co-tl-reply">
                <p className="co-tl-line">
                  <b>{x.author.name}</b> replied · <RelTime t={x.created_at} />
                </p>
                <Markdown text={x.body} />
              </div>
            ))}
          </div>
        </>
      );
    }
    case "comment":
      return (
        <>
          <Who u={e.who} />
          <div className="co-tl-main">
            <p className="co-tl-line">
              <b>{e.who.name}</b> commented · <RelTime t={e.at} />
            </p>
            {e.comment.deleted ? <p className="co-hint">{phrase("This comment was deleted.")}</p> : <Markdown text={e.comment.body} className="co-tl-card" />}
            {(e.comment.replies ?? []).map((x) => (
              <div key={x.id} className="co-tl-reply">
                <p className="co-tl-line">
                  <b>{x.author.name}</b> replied · <RelTime t={x.created_at} />
                </p>
                <Markdown text={x.body} />
              </div>
            ))}
          </div>
        </>
      );
    case "merged":
      return (
        <>
          <span className="co-tl-glyph is-merged" aria-hidden="true">
            <GitMerge size={16} />
          </span>
          <p className="co-tl-line co-tl-main">
            <b>{e.who?.name ?? "Someone"}</b> merged it · <RelTime t={e.at} />
          </p>
        </>
      );
    case "closed":
      return (
        <>
          <span className="co-tl-glyph" aria-hidden="true">
            <GitPullRequestClosed size={16} />
          </span>
          <p className="co-tl-line co-tl-main">
            The review was closed · <RelTime t={e.at} />
          </p>
        </>
      );
  }
}

type Choice = "comment" | "approve" | "changes";
const CHOICES = [
  { value: "comment", label: "Comment", icon: MessageSquare },
  { value: "approve", label: "Approve", icon: ThumbsUp },
  { value: "changes", label: "Request changes", icon: ThumbsDown },
] as const;

/** The Review composer: one field and the verdict that goes with it (hidden for the author). */
function ReviewComposer({ mentions, onVerdict, onComment }: { mentions: ReturnType<typeof useMentionSource>; onVerdict: (path: "approve" | "request-changes", text: string) => Promise<void>; onComment: (text: string) => Promise<void> }) {
  const [choice, setChoice] = useState<Choice>("comment");
  const c = CHOICES.find((x) => x.value === choice)!;
  return (
    <div className="co-review-composer">
      <Segmented aria-label={phrase("Your review")} size={24} fullWidth value={choice} onValueChange={(v) => setChoice(v as Choice)} options={CHOICES.map((x) => ({ ...x }))} />
      <Composer
        label={choice === "changes" ? "What needs to change?" : choice === "approve" ? "Approval comment" : "Comment on this review"}
        placeholder={choice === "approve" ? "Add a comment (optional)" : choice === "changes" ? "Say what needs to change" : "Leave a comment"}
        submitLabel={c.label}
        submitIcon={c.icon}
        required={choice === "changes" ? "Say what needs to change first" : choice === "comment" ? "Write something first" : undefined}
        allowEmpty={choice === "approve"}
        mentions={mentions}
        onSubmit={async (t) => {
          if (choice === "comment") await onComment(t);
          else await onVerdict(choice === "approve" ? "approve" : "request-changes", t);
          setChoice("comment");
        }}
      />
    </div>
  );
}

// ---------------------------------------------------------------- merge box

const CHECK_ICON: Record<CheckState, { icon: typeof Check; label: string }> = {
  ok: { icon: CircleCheck, label: "Passed" },
  pending: { icon: CircleDashed, label: "Waiting" },
  fail: { icon: CircleX, label: "Blocking" },
};

function MergeBox({ id, r, gate, canEdit, merging, onMerge, onMergeAnyway, onResolve }: { id: string; r: Review; gate: ReturnType<typeof mergeGate>; canEdit: boolean; merging: boolean; onMerge: () => void; onMergeAnyway: () => void; onResolve: () => void }) {
  const noEdit = "You can't edit this document";
  return (
    <section className={cx("co-merge-box co-merge-checks", gate.ready && canEdit && "is-ready")} aria-labelledby={`${id}-merge`}>
      <h4 className="co-block-title" id={`${id}-merge`}>
        {gate.ready ? "Ready to merge" : "Merge checks"}
      </h4>
      <ul className="co-checks">
        {gate.checks.map((c) => {
          const I = CHECK_ICON[c.state];
          return (
            <li key={c.id} className={cx("co-check", `is-${c.state}`)}>
              <span className="co-check-mark" role="img" aria-label={I.label}>
                <I.icon size={16} aria-hidden="true" />
              </span>
              <span className="co-check-text">{c.text}</span>
              {c.id === "conflicts" && c.state === "fail" && canEdit && (
                <Button variant="ghost" size="sm" onClick={onResolve}>
                  {phrase("Resolve")}
                </Button>
              )}
              {c.id === "reviews" && r.reviewers.length > 0 && (
                <ul className="co-check-people" aria-label={phrase("Reviewers")}>
                  {r.reviewers.map((x) => (
                    <li key={x.user.id} className="co-person-row">
                      <Avatar name={x.user.name} size={20} color={presenceColor(x.user.id)} />
                      <span className="co-person-name">{x.user.name}</span>
                      <VerdictBadge state={x.state} />
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {canEdit && (
        <div className="co-merge-actions">
          {gate.anyway && (
            <Button size="sm" icon={GitMerge} disabled={!!gate.anyway.reason || merging} disabledReason={gate.anyway.reason ?? "Merging…"} onClick={onMergeAnyway}>
              {phrase("Merge anyway")}
            </Button>
          )}
          <Button variant="primary" size="sm" icon={GitMerge} loading={merging} disabled={!gate.ready} disabledReason={gate.reason ?? noEdit} onClick={onMerge}>
            {phrase("Merge into")} {r.target_branch}
          </Button>
        </div>
      )}
    </section>
  );
}

export function VerdictBadge({ state }: { state: ReviewerState }) {
  if (state === "approved")
    return (
      <Badge tone="success" icon={Check}>
        {phrase("Approved")}
      </Badge>
    );
  if (state === "changes_requested")
    return (
      <Badge tone="danger" icon={X}>
        {phrase("Changes requested")}
      </Badge>
    );
  return (
    <Badge tone="neutral" icon={CircleDashed}>
      {phrase("Pending")}
    </Badge>
  );
}
