/**
 * Plain-language error messages (plan section 2.6: "Errors say what happened
 * and what to do next. Every server error passes through friendlyError").
 *
 * gc-server answers `{"error": {"code", "message", "details"?}}` (services/
 * gc-server/src/error.rs); `api()` turns that into an `ApiError`. The session
 * WebSocket rejects edits with a bare message string. Raw messages are short,
 * lowercase and sometimes carry ids, so they are mapped here and never shown
 * as they are.
 */
import { ApiError } from "../../api/http";
import { phrase, tn } from "../../i18n";
import { plural } from "./numbers";

/** `error.code` values gc-server sends. */
export type ServerErrorCode =
  | "bad_request" | "unauthorized" | "invalid_credentials" | "no_account" | "wrong_password" | "forbidden" | "not_found"
  | "conflict" | "rate_limited" | "upstream_error" | "internal" | "payment_required";

export interface ErrorInfo {
  /**
   * - `http`: the server answered with an error status.
   * - `network` / `offline`: no answer (the browser is offline for `offline`).
   * - `aborted` / `timeout`: the request was cancelled, by code or by a deadline.
   * - `client`: anything else, such as an Error raised in the browser or a WebSocket rejection.
   */
  kind: "http" | "network" | "offline" | "timeout" | "aborted" | "client";
  status?: number;
  /** gc-server's `error.code`, when the body had one. */
  code?: string;
  /** The raw message. Log it; do not show it. */
  message: string;
  /** gc-server's `error.details`, e.g. unresolved merge conflicts. */
  details?: unknown;
  /** From 429 answers ("too many attempts; try again in 30 s"). */
  retryAfterSeconds?: number;
}

/** A replacement message, or a function that may return one (null or undefined falls through). */
export type FriendlyMessage = string | ((info: ErrorInfo) => string | null | undefined);

/**
 * Caller-specific messages, which win over the built-in ones. Keys, most
 * specific first: a gc-server code (`conflict`), an HTTP status (`404`), a
 * failure kind (`network`, `offline`, `timeout`, `aborted`). `fallback`
 * replaces the generic message used when nothing else applies.
 */
export type FriendlyErrorOverrides = { [status: number]: FriendlyMessage | undefined } & {
  [K in ServerErrorCode | "network" | "offline" | "timeout" | "aborted" | "fallback"]?: FriendlyMessage;
};

const GENERIC = "Something went wrong. Try again, and if it keeps happening, reload the page.";
const UNREACHABLE = "Can't reach the Thrivima server. Check your connection, then try again.";

/**
 * One or two sentences for a toast, banner or field error: what happened and
 * what to do next. `friendlyError(e, { 404: "This review was deleted." })`.
 * In the interface's language where it has the sentence, English otherwise.
 */
export function friendlyError(e: unknown, overrides: FriendlyErrorOverrides = {}): string {
  const info = errorInfo(e);
  // Being offline is a network failure too, so a `network` override covers it.
  const keys: (string | number | undefined)[] = [info.code, info.status, info.kind, info.kind === "offline" ? "network" : undefined];
  for (const k of keys) {
    if (k === undefined || k === "http" || k === "client") continue;
    const msg = pick(overrides[k as keyof FriendlyErrorOverrides], info);
    if (msg) return phrase(msg);
  }
  return phrase(builtIn(info) ?? pick(overrides.fallback, info) ?? GENERIC);
}

/** What kind of failure `e` is, with gc-server's code and raw message when it has them. */
export function errorInfo(e: unknown): ErrorInfo {
  if (isHttpError(e)) {
    const body = isObject(e.body) && isObject(e.body.error) ? e.body.error : undefined;
    const message = (typeof body?.message === "string" ? body.message : e.message) ?? "";
    const retry = /\btry again in (\d+)\s*s\b/i.exec(message);
    return {
      kind: "http",
      status: e.status,
      code: typeof body?.code === "string" ? body.code : undefined,
      message,
      details: body?.details,
      retryAfterSeconds: retry ? Number(retry[1]) : undefined,
    };
  }
  const message = typeof e === "string" ? e : isObject(e) && typeof e.message === "string" ? e.message : "";
  const name = isObject(e) && typeof e.name === "string" ? e.name : "";
  if (name === "AbortError") return { kind: "aborted", message };
  if (name === "TimeoutError") return { kind: "timeout", message };
  // fetch() rejects with a TypeError whose text depends on the browser.
  if (name === "TypeError" && /failed to fetch|networkerror|load failed|network request failed|fetch failed/i.test(message)) {
    return { kind: typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "network", message };
  }
  return { kind: "client", message };
}

/** True for a fetch cancelled through an AbortController, which callers usually ignore. */
export function isAbortError(e: unknown): boolean {
  return errorInfo(e).kind === "aborted";
}

// ---------------------------------------------------------------- built-ins

function builtIn(info: ErrorInfo): string | null {
  switch (info.kind) {
    case "aborted": return "The request was cancelled.";
    case "timeout": return "The server took too long to answer. Try again in a moment.";
    case "offline": return "You're offline. Reconnect, then try again.";
    case "network": return UNREACHABLE;
    default: break;
  }
  const raw = info.message.trim();
  for (const [re, write] of RULES) {
    const m = re.exec(raw);
    if (m) return write(m, info);
  }
  if (info.kind === "client") return isPlainLanguage(raw) ? sentence(raw) : null;
  return byStatus(info, raw);
}

function byStatus(info: ErrorInfo, raw: string): string | null {
  const status = info.status ?? 0;
  switch (info.code) {
    case "invalid_credentials": return "That email and password don't match. Check them and try again, or reset your password.";
    case "no_account": return "No Thrivima account uses this email. Check the spelling, or create an account.";
    case "wrong_password": return "That password is wrong. Try again, or reset it with “Forgot password?”.";
    case "unauthorized": return "You're signed out. Sign in again to continue.";
    case "rate_limited": return rateLimited(info.retryAfterSeconds);
    case "payment_required": {
      if (isPlainLanguage(raw)) return sentence(raw);
      const d = isObject(info.details) ? info.details : undefined;
      if (d?.reason === "voice_minutes") return "Your voice minutes are used up. Check your voice settings or try again later.";
      if (d?.kind) return "Your AI allowance is used up. Wait for it to reset, upgrade, or use your own API key.";
      return "You have no room for another document. Choose a plan to create more.";
    }
    case "upstream_error": return "Your organization's sign-in or email service didn't respond as expected. Try again, or contact your administrator.";
    default: break;
  }
  if (status === 400 || status === 422) {
    return isPlainLanguage(raw) ? sentence(raw) : "The server couldn't accept that. Check what you entered and try again.";
  }
  if (status === 401) return "You're signed out. Sign in again to continue.";
  if (status === 402) return isPlainLanguage(raw) ? sentence(raw) : "Payment or credits are required to complete this request.";
  if (status === 403) return "You don't have permission to do that. Ask an owner or admin for access.";
  if (status === 404 || status === 410) return "This no longer exists, or you don't have access to it. Reload to see the latest.";
  if (status === 405 || status === 501) return "This server doesn't support that action. It may run an older version of Thrivima; ask your administrator.";
  if (status === 408) return "The server took too long to answer. Try again in a moment.";
  if (status === 409) return "Someone else changed this at the same time. Reload, then try again.";
  if (status === 413) return "That's too large for the server to accept. Try a smaller file.";
  if (status === 429) return rateLimited(info.retryAfterSeconds);
  // A proxy answering for a server that is down sends these without a gc-server body.
  if ((status === 502 || status === 503 || status === 504) && !info.code) return UNREACHABLE;
  if (status >= 500) return "Something went wrong on the server. Try again, and if it keeps happening, contact your administrator.";
  if (status >= 400) return "The server couldn't complete that request. Reload the page and try again.";
  return null;
}

type Rule = [RegExp, (m: RegExpExecArray, info: ErrorInfo) => string];

const quote = (s: string) => `“${s}”`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Who grants a role the server says is missing. */
const GRANTER: Record<string, string> = {
  "document owner": "the document's owner",
  editor: "the document's owner",
  commenter: "the document's owner",
  "project owner": "the project's owner",
  "project editor": "the project's owner",
  "organization admin": "an organization admin",
  "organization owner": "an organization owner",
};

const ACCESS: Record<string, string> = {
  editor: "edit access",
  commenter: "comment access",
  "project editor": "edit access to the project",
  "organization admin": "admin rights in this organization",
};

const OWNERS: Record<string, string> = {
  "document owner": "the document's owners",
  "project owner": "the project's owners",
  "organization owner": "organization owners",
};

/** Known gc-server messages (lowercase, as the server writes them) and their plain-language form. */
const RULES: Rule[] = [
  // Sign-in and accounts
  [/^invalid email or password$/i, () => "That email and password don't match. Check them and try again, or reset your password."],
  [/^authentication required$/i, () => "You're signed out. Sign in again to continue."],
  [/^single sign-on is required for (\S+) accounts\b/i, (m) => `Accounts at ${m[1]} sign in through your organization. Use “Sign in with SSO”.`],
  [/^invalid or expired reset token$/i, () => "This password reset link has expired or was already used. Ask for a new one."],
  [/^password must be at least (\d+) characters$/i, (m) => `Use a password with at least ${m[1]} characters.`],
  [/^password is too long$/i, () => "That password is too long. Use a shorter one."],
  [/^invalid email address$/i, () => "Enter a valid email address, like name@example.com."],
  [/^email is already registered$/i, () => "An account with this email already exists. Sign in, or reset your password."],
  [/^invalid or expired sso state\b|^missing (state|code)$/i, () => "Single sign-on didn't finish. Start signing in again."],
  [/^the identity provider did not return an email$|^the identity provider reports this email as unverified$/i,
    () => "Your sign-in provider didn't confirm your email address. Contact your administrator."],
  [/^(\S+) is not an allowed domain for this organization$/i, (m) => `${m[1]} addresses can't join this organization. Use your work email, or ask an admin.`],
  [/^an account with this email exists outside this organization\b/i, () => "This email already has an account outside your organization. Ask an admin to invite it first."],
  [/^this account has been deactivated by the organization$/i, () => "Your organization has deactivated this account. Contact your administrator."],
  [/^origin not allowed$/i, () => "This page isn't allowed to reach the server. Open Thrivima from its usual web address."],

  // Permissions
  [/^you do not have export permission on this document$/i, () => "You don't have permission to export this document. Ask its owner to allow exports."],
  [/^an? (viewer|commenter) cannot edit this document$/i, (m) =>
    `You can ${m[1].toLowerCase() === "viewer" ? "view" : "comment on"} this document but not edit it. Ask its owner for edit access.`],
  [/^branch `([^`]+)` is protected: merge through an approved design review$/i, (m) => `${quote(m[1])} is protected. Merge into it through an approved design review.`],
  [/^branch `([^`]+)` is protected: the review needs at least one approval$/i, (m) => `${quote(m[1])} is protected, so this review needs an approval before it can be merged.`],
  [/^branch `([^`]+)` is protected: changes must be merged\b/i, (m) => `${quote(m[1])} is protected, so it can't be edited directly. Make a branch and merge it through a design review.`],
  [/^authors cannot review their own design review$/i, () => "You can't review your own design review. Ask someone else to review it."],
  [/^you can only (edit|delete) your own comments$/i, (m) => `You can only ${m[1].toLowerCase()} your own comments.`],
  [/^only the release's approvers can approve it$/i, () => "Only the approvers chosen for this release can approve it."],
  [/^only the author or a document owner can release$/i, () => "Only the release's author or a document owner can release it."],
  [/^the author cannot approve their own release$/i, () => "You can't approve your own release. Ask another approver."],
  [/^only owners can (remove owners|invite owners|grant or revoke the owner role)$/i, (m) =>
    `Only owners can ${m[1].toLowerCase() === "grant or revoke the owner role" ? "change who is an owner" : m[1].toLowerCase()}. Ask an owner of this organization.`],
  [/^guests cannot create projects$/i, () => "Guests can't create projects. Ask an organization admin to make you a member."],
  [/^(document owner|project owner|organization owner|organization admin|project editor|editor|commenter) role required(?: to (.+))?$/i, (m) => {
    const role = m[1].toLowerCase();
    const action = m[2]?.toLowerCase() ?? "do this";
    if (role.endsWith("owner")) return `Only ${OWNERS[role]} can ${action}. Ask ${GRANTER[role]} for help.`;
    return `You need ${ACCESS[role]} to ${action}. Ask ${GRANTER[role]} for access.`;
  }],
  [/^editor role on the target project required$/i, () => "You need edit access to the project you're moving it to. Ask that project's owner."],

  // Version control
  [/^branch head moved; retry$/i, () => "Someone else changed this branch at the same moment. Try again."],
  [/^a branch with this name already exists$/i, () => "A branch with this name already exists. Choose another name."],
  [/^branch names use letters\b/i, () => "Branch names can use letters, digits, - _ . and /, up to 100 characters."],
  [/^the default branch cannot be deleted$/i, () => "The default branch can't be deleted."],
  [/^the branch has (\d+) open design review\(s\)/i, (m) => `This branch has ${plural(Number(m[1]), "open design review", "open design reviews")}. Close or merge them first.`],
  [/^merge has (\d+) unresolved conflict\(s\)$/i, (m) => `This merge has ${plural(Number(m[1]), "unresolved conflict", "unresolved conflicts")}. Choose a value for each, then merge again.`],
  [/^target branch is changing too quickly\b/i, () => "The target branch is changing too quickly to merge. Wait a moment, then merge again."],
  [/^cannot merge a branch into itself$|^source and target branches must differ$/i, () => "Pick two different branches."],
  [/^review is (\w+)$/i, (m) => `This review is already ${m[1].toLowerCase()}. Reload to see its current state.`],
  [/^seq \d+\b|^seq \d+ is beyond the branch head\b/i, () => "That point in the history doesn't exist on this branch. Reload to see the latest history."],
  [/^nothing to (undo|redo)$/i, (m) => `There's nothing to ${m[1].toLowerCase()}.`],
  [/^cannot (undo|redo): /i, (m) => `This change can't be ${m[1].toLowerCase() === "undo" ? "undone" : "redone"}: a later edit depends on it.`],

  // Releases
  [/^release is (?:not )?(\w+)(?: any more)?$/i, () => "Someone else changed this release. Reload to see its current state."],
  [/^only approved releases can be released\b/i, () => "Only approved releases can be released. Wait for every approver first."],
  [/^only released revisions can be made obsolete\b/i, () => "Only released revisions can be marked obsolete."],
  [/^a rejection needs a comment$/i, () => "Say why you're rejecting it, so the author knows what to change."],
  [/^a release needs at least one item$/i, () => "Pick at least one part to release."],
  [/^revision (\S+) of .+ already exists$/i, (m) => `Revision ${m[1]} already exists. Use the next revision.`],
  [/^revision must be\b/i, () => "Revisions are 1 to 20 letters, digits, dots, dashes or underscores, like “B” or “1.2”."],
  [/^item .+ is listed twice$/i, () => "A part is listed twice. Remove the duplicate."],
  [/^tab \S+ does not exist in version\b/i, () => "A picked tab isn't in that version. Pick another version or tab."],

  // Comments, teams, organizations, projects
  [/^comment body must not be empty$/i, () => "Write something before posting."],
  [/^comment body is too long$/i, () => "That comment is too long. Shorten it, then post again."],
  [/^an? (document|organization) needs at least one owner$/i, (m) => `${cap(m[1].toLowerCase() === "document" ? "a document" : "an organization")} needs at least one owner. Make someone else an owner first.`],
  [/^project still contains documents\b/i, () => "This project still has documents, including some in the trash. Move or delete them first."],
  [/^document is not in the trash$/i, () => "This document isn't in the trash. Reload to see its current state."],
  [/^team exists$/i, () => "A team with this name already exists. Choose another name."],
  [/^team hierarchy would contain a cycle$/i, () => "A team can't sit inside one of its own sub-teams."],
  [/^user is not a member of the organization$/i, () => "That person isn't in this organization yet. Invite them first."],
  [/^(?:reviewer|approver) \S+ does not have (?:commenter )?access to this document$/i, () => "Someone you picked can't open this document. Share it with them first."],

  // Validation shared by many endpoints (util::validate_name)
  [/^([a-z][a-z ]*) must not be empty$/i, (m) => `${cap(m[1].toLowerCase())} can't be empty.`],
  [/^([a-z][a-z ]*) must be at most (\d+) characters$/i, (m) => `${cap(m[1].toLowerCase())} can be at most ${m[2]} characters.`],

  // Missing things (404)
  [/^endpoint not found$/i, () => "This server doesn't support that action. It may run an older version of Thrivima; ask your administrator."],
  [/^document not found$/i, () => "This document doesn't exist, or you don't have access to it. Check the link, or ask its owner to share it."],
  [/^user with that email not found$/i, () => "No one has a Thrivima account with that email. Check the address."],
  [/^(?:sso|single sign-on) configuration not found$/i, () => "Single sign-on isn't set up for this organization yet."],
  // gc_core::OpError, sent for edits that no longer apply to the current document.
  [/^(tab|feature) `[^`]*` not found$/i, (m) => `That ${m[1].toLowerCase()} no longer exists; someone may have deleted it. Reload to see the latest.`],
  [/^(tab|feature) `[^`]*` already exists$/i, (m) => `That ${m[1].toLowerCase()} already exists. Reload to see the latest.`],
  [/^tab `[^`]*` has the wrong type\b/i, () => "That change doesn't apply to this kind of tab."],
  [/^invalid name\b/i, () => "That name can't be used. Try another one."],
  // "share link not found", "comment not found"; an id or `name` after the noun is dropped.
  [/^([a-z][a-z -]*?)(?:\s+(?:`[^`]*`|\S*\d\S*))?\s+not found$/i, (m) =>
    `This ${m[1].toLowerCase()} no longer exists, or you don't have access to it. Reload to see the latest.`],

  // Rate limits
  [/^too many attempts\b/i, (_m, info) => rateLimited(info.retryAfterSeconds)],

  // Hidden by the server on purpose: there is nothing more to say.
  [/^internal server error$/i, () => "Something went wrong on the server. Try again, and if it keeps happening, contact your administrator."],
];

function rateLimited(seconds: number | undefined): string {
  if (!seconds) return "Too many attempts. Wait a moment, then try again.";
  return seconds < 60 ? tn("err.waitSeconds", seconds) : tn("err.waitMinutes", Math.ceil(seconds / 60));
}

// ---------------------------------------------------------------- helpers

/**
 * Raw text is shown only when it already reads like a person wrote it: short,
 * no ids, code, field names or JavaScript runtime errors.
 */
function isPlainLanguage(s: string): boolean {
  if (!s || s.length > 160) return false;
  if (/[`{}[\]<>|\\=$#@_]|::|=>/.test(s)) return false;
  if (/[0-9a-f]{8}-[0-9a-f]{4}-|\b(?=[a-z0-9]*\d)[a-z0-9]{12,}\b/i.test(s)) return false; // uuids and other ids
  if (/\b[a-z]+[A-Z]\w*/.test(s)) return false; // camelCase field names
  return !/\b(undefined|null|nan|json|deserializ\w*|serde|sqlite|panicked|unreachable|wasm|stack|typeerror|referenceerror|syntaxerror|rangeerror|is not a function|cannot read propert\w*|unexpected token|line \d+ column \d+)\b/i.test(s);
}

/** "the branch has 2 item(s); retry" -> "The branch has 2 items. Retry." */
function sentence(s: string): string {
  const fixed = s.replace(/\b(\d+) (\w+)\(s\)/g, (_all, n: string, w: string) => plural(Number(n), w, `${w}s`));
  return fixed
    .split(/;\s+/)
    .map((part) => cap(part.trim()).replace(/[.!?]*$/, (p) => p || "."))
    .join(" ");
}

function pick(m: FriendlyMessage | undefined, info: ErrorInfo): string | undefined {
  const s = typeof m === "function" ? m(info) : m;
  return s || undefined;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function isHttpError(e: unknown): e is { status: number; message?: string; body?: unknown } {
  if (e instanceof ApiError) return true;
  // Errors built by other clients (or another copy of this module) with the same shape.
  return isObject(e) && typeof e.status === "number" && e.status >= 400 && e.status < 600 && (e.message === undefined || typeof e.message === "string");
}
