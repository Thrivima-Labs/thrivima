/**
 * Every collaboration action as a C4 command (addendum UX-D): comment,
 * reply, resolve, branch, version, restore, review, merge, release and
 * share, each with a stable id, a label, a one-sentence description, an icon
 * and a description of its arguments, so an agent or MCP bridge can do
 * through the registry what a person does with the mouse. Context menus
 * (UX-B) and the panels' buttons run the same commands, so there is one code
 * path per action.
 *
 * Arguments name what to act on (`{ commentId }`, `{ versionId, name }`).
 * Without them a command acts on the item the user last worked with (bus.ts
 * `getCurrent`), or opens the panel and form that asks for what is missing,
 * so a command picked from the palette still does something useful.
 *
 * `description` and `params` follow S0's announced C4 additions (UX-C/UX-D);
 * until they land, `asCommands` hands the extra fields through unchanged.
 */
import type { LucideIcon } from "lucide-react";
import {
  ArchiveRestore, CircleCheck, CircleDot, Crosshair, Eye, FilePen, GitBranch, GitBranchPlus, GitCompare, GitMerge, GitPullRequestArrow,
  GitPullRequestClosed, GitPullRequestCreateArrow, Link, Lock, MessageSquarePlus, Milestone, Pencil, Reply, Share2, Stamp, ThumbsDown, ThumbsUp, Trash2, UserMinus, UserPlus, X,
} from "lucide-react";
import { api } from "../api/http";
import type { Branch, Comment, Me, Version } from "../api/types";
import type { DocSession } from "../doc/session";
import type { Document } from "../doc/types";
import { type Command, type CommandParams, commandItem as uiCommandItem, confirmDialog, friendlyError, type MenuActionItem, type ParamSchema, registry, runCommand, toast } from "../ui";
import { getActiveViewport } from "../viewport/active";
import { anchorText, type CommentAnchor, newAnchor, recentPickPoint } from "./anchors";
import { ask } from "./ask";
import { branchNameProblem, suggestBranchName } from "./branchName";
import { changed, getCurrent, type CurrentKind } from "./bus";
import { plainBody, truncate } from "./format";
import { restoreOps } from "./restore";

// ---------------------------------------------------------------- argument schemas (UX-D)

export type { CommandParams, ParamSchema };

/** A collaboration command: S0's C4 command with the agent-facing fields filled in (UX-A, UX-D). */
export interface CollabCommand extends Command {
  description: string;
  icon: LucideIcon;
}

/** Hands commands to `useCommands`. */
export const asCommands = (list: CollabCommand[]): Command[] => list;

const id = (what: string): ParamSchema => ({ type: "string", format: "id", description: `The ${what}'s id. Default: the one the user last worked with.` });
const SEQ: ParamSchema = { type: "integer", minimum: 1, description: "The change's number in the branch history (the state right after it)." };
const ON_BRANCH: ParamSchema = { type: "string", description: "The branch whose history it is. Default: the current one." };
const P = (properties: Record<string, ParamSchema>, required: string[] = []): CommandParams => ({ type: "object", properties, required });

// ---------------------------------------------------------------- environment

/** What the commands act in: the open document, who is looking, and how to show results. */
export interface CollabEnv {
  docId: string;
  branch: string;
  me: Me;
  session: DocSession;
  doc: Document;
  role?: ReturnType<DocSession["role"]>;
  canEdit: boolean;
  /** False when the current branch is protected and the caller cannot manage it. */
  canEditBranch?: boolean;
  isOwner: boolean;
  /** The open element tab and selection: a new comment is anchored to them. */
  tabId?: string;
  selection: readonly string[];
  branches: readonly Branch[];
  go: (path: string) => void;
  ui: {
    openPanel: (panel: "versions" | "reviews" | "releases" | "comments") => void;
    /** Opens Comments on a thread; `then` starts a reply or an edit there. */
    showComment: (commentId: string, then?: "reply" | "edit") => void;
    /** Opens Comments with the new-comment field focused. */
    compose: () => void;
    showReview: (reviewId: string) => void;
    newReview: () => void;
    showRelease: (releaseId: string, then?: "reject") => void;
    newRelease: (versionId?: string) => void;
    /** Shows `from` compared with the current branch in Versions & history. */
    compare: (from: string, label: string) => void;
    /** Opens a saved version read-only, with Restore and Branch from here. */
    openVersion: (versionId: string) => void;
    share: () => void;
  };
}

type Args = Record<string, unknown> | undefined;
const arg = (a: unknown, k: string): string | undefined => {
  const v = (a as Args)?.[k];
  return typeof v === "string" && v.trim() ? v.trim() : undefined;
};
const numArg = (a: unknown, k: string): number | undefined => {
  const v = (a as Args)?.[k];
  return typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined;
};
const boolArg = (a: unknown, k: string, dflt: boolean): boolean => {
  const v = (a as Args)?.[k];
  return typeof v === "boolean" ? v : dflt;
};
const target = (a: unknown, k: string, kind: CurrentKind) => arg(a, k) ?? getCurrent(kind);

const fail = (title: string) => (e: unknown) => {
  toast({ title, description: friendlyError(e), tone: "danger" });
};
const need = (what: string): void => {
  toast({ title: `Pick ${what} first`, description: "Right-click it in its panel, or pass its id.", tone: "warning" });
};

const enc = encodeURIComponent;

// ---------------------------------------------------------------- links

/** A link that opens the document on this branch with a panel's item shown: `#/d/<doc>/<branch>?comment=<id>`. */
export function itemLink(env: Pick<CollabEnv, "docId" | "branch">, kind: "comment" | "review" | "release", itemId: string): string {
  return `${location.origin}${location.pathname}#/d/${enc(env.docId)}/${enc(env.branch)}?${kind}=${enc(itemId)}`;
}

/** Copies text and says so in a toast. */
import { copyText } from "./copy";
export { copyText };

// ---------------------------------------------------------------- comments

interface CommentResponse {
  comment: Comment;
  warnings?: { user_id: string; message: string }[];
}

/** Says who was not told about a mention, and offers Share when the author may share. */
function mentionWarnings(env: CollabEnv, warnings: CommentResponse["warnings"]) {
  if (!warnings?.length) return;
  toast({
    title: warnings.length === 1 ? "One person wasn't notified" : `${warnings.length} people weren't notified`,
    description: `${warnings.map((w) => w.message).join(" ")} Share the document with them so they can see it.`,
    tone: "warning",
    action: env.isOwner ? { label: "Share", run: () => env.ui.share() } : undefined,
  });
}

/** Posts a comment (a reply with `parentId`), anchored to the open tab and selection; returns it and any warnings. */
export async function postComment(env: CollabEnv, body: string, opts: { parentId?: string; anchored?: boolean } = {}): Promise<CommentResponse> {
  const anchor: CommentAnchor | undefined = opts.parentId
    ? undefined
    : opts.anchored === false
      ? env.tabId
        ? { tab_id: env.tabId }
        : undefined
      : newAnchor(env.tabId, env.selection, env.doc, env.selection.length ? recentPickPoint() : null);
  const r = await api<CommentResponse>("POST", `/documents/${env.docId}/comments`, { body, parent_id: opts.parentId, anchor });
  changed("comments");
  mentionWarnings(env, r.warnings);
  return r;
}

export async function setResolved(env: CollabEnv, commentId: string, resolved: boolean): Promise<void> {
  await api("POST", `/documents/${env.docId}/comments/${enc(commentId)}/${resolved ? "resolve" : "reopen"}`);
  changed("comments");
  if (resolved) {
    toast({ title: "Comment resolved", action: { label: "Undo", run: () => void setResolved(env, commentId, false).catch(fail("Couldn't reopen the comment")) }, duration: 6000 });
  } else {
    toast({ title: "Comment reopened", tone: "success" });
  }
}

export async function editComment(env: CollabEnv, commentId: string, body: string): Promise<void> {
  const r = await api<CommentResponse>("PATCH", `/documents/${env.docId}/comments/${enc(commentId)}`, { body });
  changed("comments");
  mentionWarnings(env, r.warnings);
}

async function findComment(env: CollabEnv, commentId: string): Promise<{ thread: Comment; comment: Comment } | null> {
  const all = await api<Comment[]>("GET", `/documents/${env.docId}/comments?status=all`);
  for (const t of all) {
    if (t.id === commentId) return { thread: t, comment: t };
    const r = t.replies?.find((x) => x.id === commentId);
    if (r) return { thread: t, comment: r };
  }
  return null;
}

export async function deleteComment(env: CollabEnv, c: Pick<Comment, "id" | "replies" | "body">): Promise<boolean> {
  const ok = await confirmDialog({
    title: "Delete this comment?",
    description: `“${truncate(plainBody(c.body), 80)}”. ${c.replies?.length ? "Its replies stay, under a note that it was deleted. " : ""}This can't be undone.`,
    confirmLabel: "Delete comment",
    destructive: true,
  });
  if (!ok) return false;
  await api("DELETE", `/documents/${env.docId}/comments/${enc(c.id)}`);
  changed("comments");
  toast({ title: "Comment deleted" });
  return true;
}

/** Shows what a comment is about: its tab, the author's view, and its pin. */
export async function goToAnchor(env: CollabEnv, anchor: CommentAnchor | null | undefined): Promise<boolean> {
  const tab = anchor?.tab_id;
  const geometry = anchor?.geometry;
  if (!tab || !env.doc.tabs[tab]) return false;
  const before = getActiveViewport();
  if (tab !== env.tabId) env.go(`d/${enc(env.docId)}/${enc(env.branch)}/${enc(tab)}`);
  if (!geometry?.camera) return true;
  // The tab's viewport mounts after the route changes; wait for it, then move its camera.
  const deadline = performance.now() + 4000;
  while (performance.now() < deadline) {
    const vp = getActiveViewport();
    if (vp && (tab === env.tabId || vp !== before)) {
      vp.setCamera(geometry.camera, true);
      break;
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  // The model owner may highlight the entity (S2 registers selection commands); the pin marks it either way.
  if (geometry.refs?.length && registry.resolve("select.set")) runCommand("select.set", { refs: geometry.refs });
  return true;
}

// ---------------------------------------------------------------- branches and history

async function createBranch(env: CollabEnv, name: string, from: string, switchTo: boolean, fromLabel: string): Promise<void> {
  await api("POST", `/documents/${env.docId}/branches`, { name, from });
  changed("branches");
  toast({
    title: `Created branch ${name}`,
    description: switchTo ? `From ${fromLabel}. You are on ${name} now; edits stay there until it is merged.` : `From ${fromLabel}.`,
    tone: "success",
  });
  if (switchTo) env.go(`d/${enc(env.docId)}/${enc(name)}`);
}

/** Creates a branch from `from` (a DocRef), asking for the name when `name` is absent. */
async function branchFrom(env: CollabEnv, from: string, fromLabel: string, name: string | undefined, switchTo: boolean, suggestion: string): Promise<void> {
  const taken = env.branches.map((b) => b.name);
  if (name) {
    const problem = branchNameProblem(name, taken);
    if (problem) throw new Error(problem);
    return createBranch(env, name, from, switchTo, fromLabel);
  }
  await ask({
    title: "New branch",
    description: `From ${fromLabel}.`,
    label: "Branch name",
    initial: suggestBranchName(suggestion),
    hint: "Letters, digits, - _ . and /",
    submitLabel: "Create branch",
    submitIcon: GitBranchPlus,
    validate: (v) => branchNameProblem(v, taken),
    onSubmit: (v) => createBranch(env, v, from, switchTo, fromLabel),
  });
}

/** Makes the current branch match `then`, as one undoable change. */
function restoreTo(env: CollabEnv, then: Document, what: string): void {
  const ops = restoreOps(env.session.doc(), then);
  if (!ops.length) {
    toast({ title: `Already the same as ${what}`, description: "Nothing to restore." });
    return;
  }
  // Named in history, so the timeline shows it as a restore and says of what.
  if (!env.session.apply({ op: "batch", ops }, { label: `Restored ${what}` })) throw new Error(`The document can't go back to ${what}. Try branching from it instead.`);
  changed("history");
  toast({
    title: `Restored ${what}`,
    description: `${ops.length === 1 ? "One change" : `${ops.length} changes`} in one step.`,
    action: { label: "Undo", run: () => env.session.undo() },
    duration: 8000,
  });
}

export async function mergeBranch(env: CollabEnv, source: string, targetBranch: string): Promise<void> {
  const pv = await api<{ conflicts: { path: string }[] }>("POST", `/documents/${env.docId}/merge/preview`, { source, target: targetBranch });
  if (pv.conflicts.length) {
    const ok = await confirmDialog({
      title: `Merge ${source} into ${targetBranch}?`,
      description: `${pv.conflicts.length === 1 ? "One change conflicts" : `${pv.conflicts.length} changes conflict`} with ${targetBranch}. Merging keeps ${source}'s values. To choose value by value, request a review instead.`,
      confirmLabel: `Merge and keep ${source}'s values`,
    });
    if (!ok) return;
  }
  const resolutions = Object.fromEntries(pv.conflicts.map((c) => [c.path, "theirs"]));
  await api("POST", `/documents/${env.docId}/merge`, { source, target: targetBranch, resolutions });
  changed("branches");
  changed("history");
  toast({ title: `Merged ${source} into ${targetBranch}`, tone: "success" });
  env.go(`d/${enc(env.docId)}/${enc(targetBranch)}`);
}

export async function deleteBranch(env: CollabEnv, name: string): Promise<boolean> {
  const ok = await confirmDialog({
    title: `Delete branch ${name}?`,
    description: "Its versions, reviews and merges keep working, but nobody can open or edit the branch again. This can't be undone.",
    confirmLabel: "Delete branch",
    destructive: true,
  });
  if (!ok) return false;
  await api("DELETE", `/documents/${env.docId}/branches/${enc(name)}`);
  changed("branches");
  toast({ title: `Deleted branch ${name}` });
  if (name === env.branch) env.go(`d/${enc(env.docId)}/main`);
  return true;
}

// ---------------------------------------------------------------- the commands

const BRANCH_CREATE_DESCRIPTION = "Creates a branch from the current branch (or from a version or a point in history) and switches to it; asks for a name when none is given.";
const BRANCH_CREATE_KEYWORDS = ["branch", "fork", "experiment", "new branch"];

/** Why a local document has no branches. */
export const LOCAL_BRANCHES = "Branches need a Thrivima server. This document is saved in this browser.";

/**
 * A local document's collaboration commands: there to be found, disabled
 * with the reason (plan 2.1 principle 7: one system, two modes).
 */
export function localCollabCommands(): CollabCommand[] {
  return [
    {
      id: "branch.create",
      label: "New branch",
      group: "panel",
      icon: GitBranchPlus,
      description: BRANCH_CREATE_DESCRIPTION,
      keywords: BRANCH_CREATE_KEYWORDS,
      enabled: () => false,
      disabledReason: () => LOCAL_BRANCHES,
      run: () => undefined,
    },
  ];
}

/**
 * The collaboration commands for one open document in server mode. `env` is
 * read when a command runs, so the list is registered once per document.
 */
export function collabCommands(envOf: () => CollabEnv | null): CollabCommand[] {
  const run = (fn: (env: CollabEnv, a: unknown) => Promise<unknown> | void, failTitle: string) => (a?: unknown) => {
    const env = envOf();
    if (!env) return;
    try {
      const p = fn(env, a);
      if (p && typeof (p as Promise<unknown>).catch === "function") (p as Promise<unknown>).catch(fail(failTitle));
    } catch (e) {
      fail(failTitle)(e);
    }
  };
  const role = () => envOf()?.role ?? envOf()?.session.role() ?? "viewer";
  const canComment = () => role() !== "viewer";
  const canEdit = () => !!envOf()?.canEdit;
  const canEditBranch = () => {
    const e = envOf();
    return !!e && (e.canEditBranch ?? e.canEdit);
  };
  const isOwner = () => !!envOf()?.isOwner;
  const noComment = () => (canComment() ? null : "You can view this document but not comment on it");
  const noEdit = () => (canEdit() ? null : "You can't edit this document");
  const noEditBranch = () => (canEditBranch() ? null : canEdit() ? "This branch is protected — create a branch instead" : "You can't edit this document");
  const noOwner = () => (isOwner() ? null : "Only the document's owners can do this");

  const cmds: CollabCommand[] = [
    // ---- comments
    {
      id: "comment.add",
      label: "Add comment",
      group: "panel",
      icon: MessageSquarePlus,
      description: "Posts a comment on the document, anchored to the open tab and the current selection; without a body it opens the comment field.",
      keywords: ["comment", "note", "discuss", "mention"],
      params: P({
        body: { type: "string", description: "Markdown text. Mention someone with @[Name](user:<id>); they are notified." },
        anchored: { type: "boolean", description: "Attach it to the open tab and selection.", default: true },
      }),
      enabled: canComment,
      disabledReason: noComment,
      run: run((env, a) => {
        const body = arg(a, "body");
        if (!body) return env.ui.compose();
        return postComment(env, body, { anchored: boolArg(a, "anchored", true) }).then(() => toast({ title: "Comment posted", tone: "success" }));
      }, "Couldn't post the comment"),
    },
    {
      id: "comment.reply",
      label: "Reply to comment",
      group: "panel",
      icon: Reply,
      description: "Replies to a comment thread; without a body it opens the thread with the reply field.",
      params: P({ commentId: id("comment"), body: { type: "string", description: "Markdown text of the reply." } }),
      enabled: canComment,
      disabledReason: noComment,
      run: run((env, a) => {
        const c = target(a, "commentId", "comment");
        if (!c) return need("a comment");
        const body = arg(a, "body");
        if (!body) return env.ui.showComment(c, "reply");
        return postComment(env, body, { parentId: c });
      }, "Couldn't post the reply"),
    },
    {
      id: "comment.resolve",
      label: "Resolve comment",
      group: "panel",
      icon: CircleCheck,
      description: "Marks a comment thread resolved; it moves to the Resolved list and can be reopened.",
      params: P({ commentId: id("comment") }),
      enabled: canComment,
      disabledReason: noComment,
      run: run((env, a) => {
        const c = target(a, "commentId", "comment");
        return c ? setResolved(env, c, true) : need("a comment");
      }, "Couldn't resolve the comment"),
    },
    {
      id: "comment.reopen",
      label: "Reopen comment",
      group: "panel",
      icon: CircleDot,
      description: "Reopens a resolved comment thread.",
      params: P({ commentId: id("comment") }),
      enabled: canComment,
      disabledReason: noComment,
      run: run((env, a) => {
        const c = target(a, "commentId", "comment");
        return c ? setResolved(env, c, false) : need("a comment");
      }, "Couldn't reopen the comment"),
    },
    {
      id: "comment.edit",
      label: "Edit comment",
      group: "panel",
      icon: Pencil,
      description: "Changes the text of one of your own comments; without a body it opens the comment for editing.",
      params: P({ commentId: id("comment"), body: { type: "string", description: "The new Markdown text." } }),
      enabled: canComment,
      disabledReason: noComment,
      run: run((env, a) => {
        const c = target(a, "commentId", "comment");
        if (!c) return need("a comment");
        const body = arg(a, "body");
        if (!body) return env.ui.showComment(c, "edit");
        return editComment(env, c, body).then(() => toast({ title: "Comment updated", tone: "success" }));
      }, "Couldn't change the comment"),
    },
    {
      id: "comment.delete",
      label: "Delete comment",
      group: "panel",
      icon: Trash2,
      danger: true,
      description: "Deletes a comment after asking; replies stay under a note that it was deleted.",
      params: P({ commentId: id("comment") }),
      enabled: canComment,
      disabledReason: noComment,
      run: run(async (env, a) => {
        const c = target(a, "commentId", "comment");
        if (!c) return need("a comment");
        const found = await findComment(env, c);
        if (!found) throw new Error("That comment no longer exists.");
        await deleteComment(env, found.comment);
      }, "Couldn't delete the comment"),
    },
    {
      id: "comment.copyLink",
      label: "Copy link to comment",
      group: "panel",
      icon: Link,
      description: "Copies a link that opens this document with the comment thread shown.",
      params: P({ commentId: id("comment") }),
      run: run((env, a) => {
        const c = target(a, "commentId", "comment");
        return c ? copyText(itemLink(env, "comment", c), "Link") : need("a comment");
      }, "Couldn't copy the link"),
    },
    {
      id: "comment.goTo",
      label: "Go to comment",
      group: "navigate",
      icon: Crosshair,
      description: "Shows what a comment is about: opens its tab, restores the author's view and marks its pin.",
      params: P({ commentId: id("comment") }),
      run: run(async (env, a) => {
        const c = target(a, "commentId", "comment");
        if (!c) return need("a comment");
        const found = await findComment(env, c);
        if (!found) throw new Error("That comment no longer exists.");
        env.ui.showComment(found.thread.id);
        const anchor = found.thread.anchor as CommentAnchor | null;
        if (!(await goToAnchor(env, anchor))) {
          toast({ title: "This comment is about the whole document", description: anchorText(anchor, env.doc) ?? "It has no place in the model." });
        }
      }, "Couldn't show the comment"),
    },

    // ---- branches
    {
      id: "branch.create",
      label: "New branch",
      group: "panel",
      icon: GitBranchPlus,
      description: BRANCH_CREATE_DESCRIPTION,
      keywords: BRANCH_CREATE_KEYWORDS,
      params: P({
        name: { type: "string", description: "Letters, digits, - _ . and /." },
        from: { type: "string", description: "Where it starts: branch:<name>, version:<id> or seq:<branch>:<n>. Default: the current branch." },
        switch: { type: "boolean", description: "Open the new branch.", default: true },
      }),
      enabled: canEdit,
      disabledReason: () => (canEdit() ? null : "Viewers can't make branches. Ask an owner for edit access."),
      run: run((env, a) => {
        const from = arg(a, "from") ?? `branch:${env.branch}`;
        const label = from.startsWith("branch:") ? from.slice(7) : from.startsWith("version:") ? "a version" : "a point in history";
        return branchFrom(env, from, label, arg(a, "name"), boolArg(a, "switch", true), "");
      }, "Couldn't create the branch"),
    },
    {
      id: "branch.switch",
      label: "Switch branch",
      group: "navigate",
      icon: GitBranch,
      description: "Opens the document on another branch.",
      params: P({ name: { type: "string", description: "The branch name." } }, ["name"]),
      run: run(async (env, a) => {
        const name = arg(a, "name") ?? getCurrent("branch");
        if (!name) return env.ui.openPanel("versions");
        if (!env.branches.some((b) => b.name === name)) {
          const fresh = await api<Branch[]>("GET", `/documents/${env.docId}/branches`).catch(() => [] as Branch[]);
          if (!fresh.some((b) => b.name === name)) throw new Error(`There is no branch called ${name}.`);
          changed("branches");
        }
        env.go(`d/${enc(env.docId)}/${enc(name)}`);
      }, "Couldn't switch branch"),
    },
    {
      id: "branch.compare",
      label: "Compare branch with current",
      group: "panel",
      icon: GitCompare,
      description: "Lists what differs between a branch and the branch you are on, in Versions & history.",
      params: P({ name: { type: "string", description: "The branch to compare." } }),
      run: run((env, a) => {
        const name = arg(a, "name") ?? getCurrent("branch");
        if (!name) return need("a branch");
        env.ui.compare(`branch:${name}`, name);
      }, "Couldn't compare"),
    },
    {
      id: "branch.rename",
      label: "Rename branch",
      group: "panel",
      icon: FilePen,
      description: "Renames a branch; asks for the new name when none is given.",
      params: P({ name: { type: "string", description: "The branch to rename. Default: the current one." }, newName: { type: "string", description: "Letters, digits, - _ . and /." } }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run(async (env, a) => {
        const name = arg(a, "name") ?? getCurrent("branch") ?? env.branch;
        if (name === "main") throw new Error("The main branch keeps its name.");
        const taken = env.branches.map((b) => b.name).filter((b) => b !== name);
        const rename = async (newName: string) => {
          await api("PATCH", `/documents/${env.docId}/branches/${enc(name)}`, { name: newName });
          changed("branches");
          changed("versions");
          changed("reviews");
          toast({ title: `Renamed ${name} to ${newName}`, tone: "success" });
          if (name === env.branch) env.go(`d/${enc(env.docId)}/${enc(newName)}`);
        };
        const newName = arg(a, "newName");
        if (newName) {
          const problem = branchNameProblem(newName, taken);
          if (problem) throw new Error(problem);
          return rename(newName);
        }
        await ask({ title: `Rename ${name}`, label: "Branch name", initial: name, hint: "Letters, digits, - _ . and /", submitLabel: "Rename", submitIcon: FilePen, validate: (v) => (v.trim() === name ? "Type a new name" : branchNameProblem(v, taken)), onSubmit: rename });
      }, "Couldn't rename the branch"),
    },
    {
      id: "branch.protect",
      label: "Protect branch",
      group: "panel",
      icon: Lock,
      description: "Protects a branch so changes reach it only through reviews, or lifts the protection.",
      params: P({ name: { type: "string", description: "The branch. Default: the current one." }, protected: { type: "boolean", description: "Protect (true) or unprotect (false).", default: true } }),
      enabled: isOwner,
      disabledReason: noOwner,
      run: run(async (env, a) => {
        const name = arg(a, "name") ?? getCurrent("branch") ?? env.branch;
        const on = boolArg(a, "protected", true);
        await api("PATCH", `/documents/${env.docId}/branches/${enc(name)}`, { protected: on });
        changed("branches");
        toast({ title: on ? `${name} is protected` : `${name} is no longer protected`, description: on ? "Changes reach it through reviews." : undefined, tone: "success" });
      }, "Couldn't change the protection"),
    },
    {
      id: "branch.delete",
      label: "Delete branch",
      group: "panel",
      icon: Trash2,
      danger: true,
      description: "Deletes a branch after asking; its versions, reviews and merges keep working.",
      params: P({ name: { type: "string", description: "The branch to delete." } }),
      enabled: isOwner,
      disabledReason: noOwner,
      run: run(async (env, a) => {
        const name = arg(a, "name") ?? getCurrent("branch");
        if (!name) return need("a branch");
        if (name === "main") throw new Error("The main branch can't be deleted.");
        await deleteBranch(env, name);
      }, "Couldn't delete the branch"),
    },
    {
      id: "branch.merge",
      label: "Merge branch",
      group: "panel",
      icon: GitMerge,
      description: "Merges a branch into another (default: the current branch into main), keeping the merged branch's values where they conflict.",
      params: P({ source: { type: "string", description: "Branch merged from. Default: the current one." }, target: { type: "string", description: "Branch merged into.", default: "main" } }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run((env, a) => {
        const source = arg(a, "source") ?? env.branch;
        const into = arg(a, "target") ?? "main";
        if (source === into) throw new Error(`Pick a branch other than ${into} to merge.`);
        return mergeBranch(env, source, into);
      }, "Couldn't merge"),
    },

    // ---- versions
    {
      id: "version.save",
      label: "Save version",
      group: "panel",
      icon: Milestone,
      description: "Saves a named, unchangeable version of the current branch; asks for the name when none is given.",
      keywords: ["version", "milestone", "snapshot", "tag"],
      params: P({ name: { type: "string", description: "For example V2." }, description: { type: "string", description: "What the version is for." } }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run(async (env, a) => {
        const save = async (name: string, description: string) => {
          await api("POST", `/documents/${env.docId}/versions`, { name, description, branch: env.branch });
          changed("versions");
          toast({ title: `Saved version ${name}`, description: `It marks ${env.branch} as it is now.`, tone: "success" });
        };
        const name = arg(a, "name");
        if (name) return save(name, arg(a, "description") ?? "");
        const count = (await api<Version[]>("GET", `/documents/${env.docId}/versions`)).length;
        await ask({ title: `Save a version of ${env.branch}`, label: "Version name", initial: `V${count + 1}`, detail: { label: "Description", placeholder: "What this version is for" }, submitLabel: "Save version", submitIcon: Milestone, onSubmit: save });
      }, "Couldn't save the version"),
    },
    {
      id: "version.open",
      label: "Open version read-only",
      group: "panel",
      icon: Eye,
      description: "Shows a saved version as it was, without changing anything, with Restore, Branch from here and Compare.",
      keywords: ["version", "view", "look", "old"],
      params: P({ versionId: id("version") }),
      run: run((env, a) => {
        const v = target(a, "versionId", "version");
        if (!v) return need("a version");
        env.ui.openVersion(v);
      }, "Couldn't open the version"),
    },
    {
      id: "version.compare",
      label: "Compare version with current",
      group: "panel",
      icon: GitCompare,
      description: "Lists what changed between a saved version and the current branch.",
      params: P({ versionId: id("version") }),
      run: run(async (env, a) => {
        const v = target(a, "versionId", "version");
        if (!v) return need("a version");
        const version = await api<Version>("GET", `/documents/${env.docId}/versions/${enc(v)}`);
        env.ui.compare(`version:${v}`, version.name);
      }, "Couldn't compare"),
    },
    {
      id: "version.branch",
      label: "Branch from version",
      group: "panel",
      icon: GitBranchPlus,
      description: "Creates a branch that starts at a saved version and switches to it.",
      params: P({ versionId: id("version"), name: { type: "string", description: "The new branch's name." } }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run(async (env, a) => {
        const v = target(a, "versionId", "version");
        if (!v) return need("a version");
        const version = await api<Version>("GET", `/documents/${env.docId}/versions/${enc(v)}`);
        await branchFrom(env, `version:${v}`, version.name, arg(a, "name"), true, `from-${version.name}`);
      }, "Couldn't create the branch"),
    },
    {
      id: "version.restore",
      label: "Restore version",
      group: "panel",
      icon: ArchiveRestore,
      description: "Makes the current branch match a saved version, as one change that can be undone.",
      params: P({ versionId: id("version") }),
      enabled: canEditBranch,
      disabledReason: noEditBranch,
      run: run(async (env, a) => {
        const v = target(a, "versionId", "version");
        if (!v) return need("a version");
        const version = await api<Version & { doc: Document }>("GET", `/documents/${env.docId}/versions/${enc(v)}`);
        restoreTo(env, version.doc, version.name);
      }, "Couldn't restore the version"),
    },
    {
      id: "version.release",
      label: "Release version",
      group: "panel",
      icon: Stamp,
      description: "Starts a release of a saved version's parts in the Releases panel.",
      params: P({ versionId: id("version") }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run((env, a) => env.ui.newRelease(target(a, "versionId", "version")), "Couldn't start the release"),
    },

    // ---- history
    {
      id: "history.restore",
      label: "Restore to this change",
      group: "panel",
      icon: ArchiveRestore,
      description: "Makes the current branch look as it did right after one change in its history, as one change that can be undone.",
      params: P({ seq: SEQ, branch: ON_BRANCH }, ["seq"]),
      enabled: canEditBranch,
      disabledReason: noEditBranch,
      run: run(async (env, a) => {
        const seq = numArg(a, "seq") ?? numArg({ seq: getCurrent("change") }, "seq");
        if (seq == null) return need("a change in the history");
        const on = arg(a, "branch") ?? env.branch;
        const at = await api<{ doc: Document }>("GET", `/documents/${env.docId}/branches/${enc(on)}/at/${seq}`);
        restoreTo(env, at.doc, on === env.branch ? `change ${seq}` : `change ${seq} of ${on}`);
      }, "Couldn't restore"),
    },
    {
      id: "history.branch",
      label: "Branch from this change",
      group: "panel",
      icon: GitBranchPlus,
      description: "Creates a branch that starts right after one change in the current branch's history.",
      params: P({ seq: SEQ, branch: ON_BRANCH, name: { type: "string", description: "The new branch's name." } }, ["seq"]),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run((env, a) => {
        const seq = numArg(a, "seq") ?? numArg({ seq: getCurrent("change") }, "seq");
        if (seq == null) return need("a change in the history");
        const on = arg(a, "branch") ?? env.branch;
        return branchFrom(env, `seq:${on}:${seq}`, `change ${seq} on ${on}`, arg(a, "name"), true, `${on}-at-${seq}`);
      }, "Couldn't create the branch"),
    },
    {
      id: "history.compare",
      label: "Compare change with current",
      group: "panel",
      icon: GitCompare,
      description: "Lists what changed on the current branch since one change in its history.",
      params: P({ seq: SEQ, branch: ON_BRANCH }, ["seq"]),
      run: run((env, a) => {
        const seq = numArg(a, "seq") ?? numArg({ seq: getCurrent("change") }, "seq");
        if (seq == null) return need("a change in the history");
        const on = arg(a, "branch") ?? env.branch;
        env.ui.compare(`seq:${on}:${seq}`, on === env.branch ? `change ${seq}` : `change ${seq} of ${on}`);
      }, "Couldn't compare"),
    },

    // ---- reviews
    {
      id: "review.request",
      label: "Request review",
      group: "panel",
      icon: GitPullRequestCreateArrow,
      description: "Asks people to review a branch before it is merged; without a title it opens the review form.",
      keywords: ["review", "pull request", "approve", "merge"],
      params: P({
        title: { type: "string" },
        description: { type: "string" },
        source: { type: "string", description: "Branch to merge. Default: the current one." },
        target: { type: "string", description: "Branch to merge into.", default: "main" },
        reviewers: { type: "array", items: { type: "string", format: "id" }, description: "User ids of the reviewers." },
      }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run(async (env, a) => {
        const title = arg(a, "title");
        if (!title) return env.ui.newReview();
        const reviewers = Array.isArray((a as Args)?.reviewers) ? ((a as Args)!.reviewers as unknown[]).filter((x): x is string => typeof x === "string") : [];
        const r = await api<{ id: string }>("POST", `/documents/${env.docId}/reviews`, {
          title,
          description: arg(a, "description") ?? "",
          source: arg(a, "source") ?? env.branch,
          target: arg(a, "target") ?? "main",
          reviewers,
        });
        changed("reviews");
        env.ui.showReview(r.id);
      }, "Couldn't request the review"),
    },
    {
      id: "review.open",
      label: "Open review",
      group: "navigate",
      icon: GitPullRequestArrow,
      description: "Opens a design review in the Reviews panel.",
      params: P({ reviewId: id("review") }),
      run: run((env, a) => {
        const r = target(a, "reviewId", "review");
        return r ? env.ui.showReview(r) : env.ui.openPanel("reviews");
      }, "Couldn't open the review"),
    },
    {
      id: "review.approve",
      label: "Approve review",
      group: "panel",
      icon: ThumbsUp,
      description: "Approves a design review, with an optional comment for the author.",
      params: P({ reviewId: id("review"), comment: { type: "string" } }),
      enabled: canComment,
      disabledReason: noComment,
      run: run(async (env, a) => {
        const r = target(a, "reviewId", "review");
        if (!r) return need("a review");
        const comment = arg(a, "comment");
        await api("POST", `/documents/${env.docId}/reviews/${enc(r)}/approve`, { comment });
        changed("reviews");
        if (comment) changed("comments");
        toast({ title: "You approved the review", tone: "success" });
      }, "Couldn't approve the review"),
    },
    {
      id: "review.requestChanges",
      label: "Request changes",
      group: "panel",
      icon: ThumbsDown,
      description: "Asks the author of a design review to change something; without a comment it opens the review to write one.",
      params: P({ reviewId: id("review"), comment: { type: "string", description: "What needs to change." } }),
      enabled: canComment,
      disabledReason: noComment,
      run: run(async (env, a) => {
        const r = target(a, "reviewId", "review");
        if (!r) return need("a review");
        const comment = arg(a, "comment");
        if (!comment) return env.ui.showReview(r);
        await api("POST", `/documents/${env.docId}/reviews/${enc(r)}/request-changes`, { comment });
        changed("reviews");
        changed("comments");
        toast({ title: "You asked for changes", tone: "success" });
      }, "Couldn't request changes"),
    },
    {
      id: "review.merge",
      label: "Merge review",
      group: "panel",
      icon: GitMerge,
      description: "Merges a design review's branch; if values conflict, it opens the review to choose them first.",
      params: P({ reviewId: id("review") }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run(async (env, a) => {
        const r = target(a, "reviewId", "review");
        if (!r) return need("a review");
        const d = await api<{ target_branch: string; merge_status?: { conflicts: number } | null }>("GET", `/documents/${env.docId}/reviews/${enc(r)}`);
        if (d.merge_status && d.merge_status.conflicts > 0) {
          env.ui.showReview(r);
          toast({ title: "Choose the conflicting values first", description: "The review shows each conflict with its values.", tone: "warning" });
          return;
        }
        await api("POST", `/documents/${env.docId}/reviews/${enc(r)}/merge`, {});
        changed("reviews");
        changed("branches");
        changed("history");
        toast({ title: `Merged into ${d.target_branch}`, tone: "success" });
        env.go(`d/${enc(env.docId)}/${enc(d.target_branch)}`);
      }, "Couldn't merge the review"),
    },
    {
      id: "review.close",
      label: "Close review",
      group: "panel",
      icon: GitPullRequestClosed,
      danger: true,
      description: "Closes a design review without merging, after asking; it can be reopened.",
      params: P({ reviewId: id("review") }),
      run: run(async (env, a) => {
        const r = target(a, "reviewId", "review");
        if (!r) return need("a review");
        const ok = await confirmDialog({ title: "Close this review?", description: "The branch is not merged. You can reopen the review later.", confirmLabel: "Close review", destructive: true });
        if (!ok) return;
        await api("POST", `/documents/${env.docId}/reviews/${enc(r)}/close`);
        changed("reviews");
        toast({ title: "Review closed" });
      }, "Couldn't close the review"),
    },
    {
      id: "review.reopen",
      label: "Reopen review",
      group: "panel",
      icon: GitPullRequestArrow,
      description: "Reopens a closed design review.",
      params: P({ reviewId: id("review") }),
      run: run(async (env, a) => {
        const r = target(a, "reviewId", "review");
        if (!r) return need("a review");
        await api("POST", `/documents/${env.docId}/reviews/${enc(r)}/reopen`);
        changed("reviews");
        toast({ title: "Review reopened", tone: "success" });
      }, "Couldn't reopen the review"),
    },
    {
      id: "review.copyLink",
      label: "Copy link to review",
      group: "panel",
      icon: Link,
      description: "Copies a link that opens this document with the review shown.",
      params: P({ reviewId: id("review") }),
      run: run((env, a) => {
        const r = target(a, "reviewId", "review");
        return r ? copyText(itemLink(env, "review", r), "Link") : need("a review");
      }, "Couldn't copy the link"),
    },

    // ---- releases
    {
      id: "release.create",
      label: "New release",
      group: "panel",
      icon: Stamp,
      description: "Opens the release form for a saved version's parts, which then go to their approvers.",
      keywords: ["release", "revision", "approve"],
      params: P({ versionId: id("version") }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run((env, a) => env.ui.newRelease(arg(a, "versionId")), "Couldn't start the release"),
    },
    {
      id: "release.open",
      label: "Open release",
      group: "navigate",
      icon: Stamp,
      description: "Shows a release in the Releases panel.",
      params: P({ releaseId: id("release") }),
      run: run((env, a) => {
        const r = target(a, "releaseId", "release");
        return r ? env.ui.showRelease(r) : env.ui.openPanel("releases");
      }, "Couldn't open the release"),
    },
    {
      id: "release.approve",
      label: "Approve release",
      group: "panel",
      icon: ThumbsUp,
      description: "Approves a release you were asked to approve, with an optional comment.",
      params: P({ releaseId: id("release"), comment: { type: "string" } }),
      enabled: canComment,
      disabledReason: noComment,
      run: run(async (env, a) => {
        const r = target(a, "releaseId", "release");
        if (!r) return need("a release");
        await api("POST", `/documents/${env.docId}/releases/${enc(r)}/approve`, { comment: arg(a, "comment") });
        changed("releases");
        toast({ title: "You approved the release", tone: "success" });
      }, "Couldn't approve the release"),
    },
    {
      id: "release.reject",
      label: "Reject release",
      group: "panel",
      icon: ThumbsDown,
      danger: true,
      description: "Rejects a release you were asked to approve; the comment says why. Without one it opens the release to write it.",
      params: P({ releaseId: id("release"), comment: { type: "string", description: "Why it is rejected." } }),
      enabled: canComment,
      disabledReason: noComment,
      run: run(async (env, a) => {
        const r = target(a, "releaseId", "release");
        if (!r) return need("a release");
        const comment = arg(a, "comment");
        if (!comment) return env.ui.showRelease(r, "reject");
        await api("POST", `/documents/${env.docId}/releases/${enc(r)}/reject`, { comment });
        changed("releases");
        toast({ title: "You rejected the release" });
      }, "Couldn't reject the release"),
    },
    {
      id: "release.release",
      label: "Release now",
      group: "panel",
      icon: Stamp,
      description: "Releases an approved release, so its revisions become official.",
      params: P({ releaseId: id("release") }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run(async (env, a) => {
        const r = target(a, "releaseId", "release");
        if (!r) return need("a release");
        await api("POST", `/documents/${env.docId}/releases/${enc(r)}/release`);
        changed("releases");
        toast({ title: "Released", tone: "success" });
      }, "Couldn't release"),
    },
    {
      id: "release.obsolete",
      label: "Mark release obsolete",
      group: "panel",
      icon: X,
      danger: true,
      description: "Marks a released release obsolete after asking; its revisions stay in the history.",
      params: P({ releaseId: id("release") }),
      enabled: canEdit,
      disabledReason: noEdit,
      run: run(async (env, a) => {
        const r = target(a, "releaseId", "release");
        if (!r) return need("a release");
        const ok = await confirmDialog({
          title: "Mark this release obsolete?",
          description: "Its revisions stay in the history, but drawings and BOMs show them as obsolete. This can't be undone.",
          confirmLabel: "Mark obsolete",
          destructive: true,
        });
        if (!ok) return;
        await api("POST", `/documents/${env.docId}/releases/${enc(r)}/obsolete`, {});
        changed("releases");
        toast({ title: "The release is obsolete" });
      }, "Couldn't update the release"),
    },
    {
      id: "release.copyLink",
      label: "Copy link to release",
      group: "panel",
      icon: Link,
      description: "Copies a link that opens this document with the release shown.",
      params: P({ releaseId: id("release") }),
      run: run((env, a) => {
        const r = target(a, "releaseId", "release");
        return r ? copyText(itemLink(env, "release", r), "Link") : need("a release");
      }, "Couldn't copy the link"),
    },

    // ---- sharing
    {
      id: "share.open",
      label: "Share document",
      group: "panel",
      icon: Share2,
      description: "Opens Share: who has access and with which role, invitations and view-only links.",
      keywords: ["share", "invite", "access", "permission", "link"],
      run: run((env) => env.ui.share(), "Couldn't open Share"),
    },
    {
      id: "share.invite",
      label: "Share with someone",
      group: "panel",
      icon: UserPlus,
      description: "Gives a person access to this document with a role; they are notified.",
      params: P({ email: { type: "string", format: "email" }, role: { type: "string", enum: ["viewer", "commenter", "editor", "owner"], default: "editor" } }, ["email"]),
      enabled: isOwner,
      disabledReason: noOwner,
      run: run(async (env, a) => {
        const email = arg(a, "email");
        if (!email) return env.ui.share();
        await api("PUT", `/documents/${env.docId}/permissions`, { email, role: arg(a, "role") ?? "editor" });
        changed("share");
        toast({ title: `Shared with ${email}`, tone: "success" });
      }, "Couldn't share the document"),
    },
    {
      id: "share.setRole",
      label: "Change access role",
      group: "panel",
      icon: UserPlus,
      description: "Changes what a person with access may do in this document.",
      params: P({ userId: { type: "string", format: "id" }, role: { type: "string", enum: ["viewer", "commenter", "editor", "owner"] } }, ["userId", "role"]),
      enabled: isOwner,
      disabledReason: noOwner,
      run: run(async (env, a) => {
        const user = arg(a, "userId");
        const r = arg(a, "role");
        if (!user || !r) return env.ui.share();
        await api("PUT", `/documents/${env.docId}/permissions`, { principal_type: "user", principal_id: user, role: r });
        changed("share");
      }, "Couldn't change the role"),
    },
    {
      id: "share.removeAccess",
      label: "Remove access",
      group: "panel",
      icon: UserMinus,
      danger: true,
      description: "Removes a person's access to this document.",
      params: P({ userId: { type: "string", format: "id" } }, ["userId"]),
      enabled: isOwner,
      disabledReason: noOwner,
      run: run(async (env, a) => {
        const user = arg(a, "userId");
        if (!user) return env.ui.share();
        await api("DELETE", `/documents/${env.docId}/permissions/user/${enc(user)}`);
        changed("share");
        toast({ title: "Access removed" });
      }, "Couldn't remove the access"),
    },
  ];
  return cmds;
}

/**
 * A menu item for a registered command, with its icon, label, shortcut and
 * disabled reason (addendum UX-B), run with `args`: S0's `commandItem`.
 * Null when the command is not registered (local mode, say).
 */
export function commandItem(cmdId: string, args?: unknown, overrides: Partial<Pick<MenuActionItem, "label" | "danger">> = {}): MenuActionItem | null {
  return uiCommandItem(cmdId, { args, label: overrides.label, danger: overrides.danger });
}
