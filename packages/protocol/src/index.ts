/**
 * Types for the gc-server REST API and the WebSocket collaboration protocol.
 *
 * Hand-written to mirror `services/gc-server` (see its README for endpoint
 * semantics). Conventions:
 * - Every timestamp (`*_at`, `time_ms`) is milliseconds since the Unix epoch.
 * - Ids are strings (UUID v7 for server-created entities).
 * - Errors are `ApiErrorBody` with an HTTP status code.
 */

// ---------------------------------------------------------------- gc-core model

export type TabId = string;
export type FeatureId = string;

export type LengthUnit = "mm" | "cm" | "m" | "in" | "ft";

export type ParamValue =
  | { t: "expr"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "text"; v: string }
  | { t: "choice"; v: string }
  | { t: "refs"; v: string[] }
  | { t: "json"; v: unknown };

export interface Feature {
  id: FeatureId;
  name: string;
  /** Fractional index key; features sort by `order`, then `id`. */
  order: string;
  /** Feature type key: `sketch`, `extrude`, `fillet`, `scad`, ... */
  kind: string;
  params: Record<string, ParamValue>;
  suppressed: boolean;
}

export interface PartStudioKind {
  type: "part_studio";
  /** Variable name → expression source, e.g. `bolt_d → "4 mm"`. */
  variables: Record<string, string>;
  features: Record<FeatureId, Feature>;
}

export interface ScadKind {
  type: "scad";
  source: string;
}

export interface DataTabKind {
  type: "assembly" | "drawing" | "bom" | "cam" | "sim" | "canvas";
  collections: Record<string, Record<string, unknown>>;
}

export type TabKind = PartStudioKind | ScadKind | DataTabKind;

export interface Tab {
  id: TabId;
  name: string;
  order: string;
  kind: TabKind;
}

export interface Document {
  id: string;
  name: string;
  units: LengthUnit;
  tabs: Record<TabId, Tab>;
  /** Document variables (name → expression), read by every Component; absent when there are none. */
  variables?: Record<string, string>;
}

/** `gc_core::ops::Op`, tagged by `op`. */
export type Op =
  | { op: "create_tab"; tab: Tab }
  | { op: "delete_tab"; tab: TabId }
  | { op: "rename_tab"; tab: TabId; name: string }
  | { op: "move_tab"; tab: TabId; order: string }
  | { op: "add_feature"; tab: TabId; feature: Feature }
  | { op: "delete_feature"; tab: TabId; feature: FeatureId }
  | { op: "move_feature"; tab: TabId; feature: FeatureId; order: string }
  | { op: "rename_feature"; tab: TabId; feature: FeatureId; name: string }
  | { op: "set_suppressed"; tab: TabId; feature: FeatureId; suppressed: boolean }
  /** `value: null` removes the parameter. */
  | { op: "set_param"; tab: TabId; feature: FeatureId; key: string; value: ParamValue | null }
  /** `expr: null` removes the variable. */
  | { op: "set_variable"; tab: TabId; name: string; expr: string | null }
  | { op: "set_scad_source"; tab: TabId; source: string }
  /** `expr: null` removes the document variable. */
  | { op: "set_doc_variable"; name: string; expr: string | null }
  /** Applied atomically; one undo step. */
  | { op: "batch"; ops: Op[] };

// ---------------------------------------------------------------- common

export type Role = "owner" | "editor" | "commenter" | "viewer";
export type OrgRole = "owner" | "admin" | "member" | "guest";

export interface ApiErrorBody {
  error: {
    /**
     * bad_request | unauthorized | invalid_credentials | forbidden | not_found | conflict |
     * rate_limited (429, with `Retry-After`) | upstream_error (502, e.g. the SSO identity provider) | internal
     */
    code: string;
    message: string;
    /** Present on some 409s, e.g. `MergeConflictDetails` from `POST /merge`. */
    details?: unknown;
  };
}

export interface User {
  id: string;
  name: string;
  email: string;
  created_at: number;
}

/** A user reference without the email. */
export interface UserRef {
  id: string;
  name: string;
}

export interface Health {
  status: "ok";
  version: string;
  time_ms: number;
  open_sessions: number;
  /** R7-H: whether the hosted MCP endpoint (`/api/mcp`) is on; absent on servers before it. */
  mcp?: boolean;
  /** Whether signed-out guests' solids are built here (`POST /api/guest/regenerate`, GC_GUEST_GEOMETRY); absent on servers before it. */
  guest_geometry?: boolean;
  /** Whether the server lends its Gemini key (`POST /api/voice/token`, `POST /api/render`, `POST /api/gemini/chat`; GC_GEMINI_API_KEY). */
  gemini?: boolean;
  /** Regenerations the server runs at once (GC_GEOMETRY_JOBS); the web app sizes its background queue from it. Absent on servers before it. */
  geometry_workers?: number;
}

// ---------------------------------------------------------------- auth

export interface RegisterRequest {
  name: string;
  email: string;
  /** At least 8 characters. */
  password: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

/** Response of register (201) and login (200); also sets the `gc_session` cookie. */
export interface AuthResponse {
  user: User;
  /** Session token, usable as `Authorization: Bearer <token>` or `?token=` on the WebSocket. */
  token: string;
  orgs: Org[];
  /** New recovery codes, when this sign-in also finished a two-step verification setup an org required (shown once). */
  recovery_codes?: string[];
  /** Recovery codes left, when this sign-in spent one. */
  recovery_codes_left?: number;
}

// ---------------------------------------------------------------- two-step verification

/** `totp`: send a code to `POST /auth/login/2fa`. `enroll`: an org requires two-step verification; set it up first. */
export type TwoFactorStep = "totp" | "enroll";

/** `POST /auth/login` when the password was right and a second step follows (no cookie yet). */
export interface MfaRequiredResponse {
  mfa_required: true;
  step: TwoFactorStep;
  /** `gcm_…`, valid until `expires_at` (10 minutes) and for 5 wrong codes. */
  pending_token: string;
  expires_at: number;
  /** The org that requires it (`enroll` only). */
  required_by?: string;
}

export type LoginResponse = AuthResponse | MfaRequiredResponse;

export const isMfaRequired = (r: LoginResponse): r is MfaRequiredResponse => (r as MfaRequiredResponse).mfa_required === true;

/** `POST /auth/login/2fa` and `/auth/login/2fa/enroll/confirm`. */
export interface LoginTwoFactorRequest {
  pending_token: string;
  /** 6 digits from the authenticator app, or a recovery code (`xxxxx-xxxxx`; case, spaces and dashes ignored). */
  code: string;
}

/** `POST /auth/2fa/enroll` (`{password}`) and `POST /auth/login/2fa/enroll` (`{pending_token}`). */
export interface TotpEnrollment {
  /** Base32 secret, for typing into an app by hand. */
  secret: string;
  /** `otpauth://totp/Thrivima:<email>?secret=…`: draw it as a QR code. */
  otpauth_uri: string;
  issuer: string;
  account: string;
  digits: number;
  period: number;
}

/** `GET /auth/2fa` */
export interface TwoFactorStatus {
  enabled: boolean;
  enabled_at: number | null;
  recovery_codes_left: number;
  /** An org the user belongs to requires it for password sign-in. */
  required_by: string | null;
  /** False for accounts that sign in only with SSO. */
  available: boolean;
}

/** `POST /auth/2fa/confirm` and `POST /auth/2fa/recovery-codes`. */
export interface RecoveryCodesResponse {
  recovery_codes: string[];
}

/** `POST /auth/2fa/disable` and `POST /auth/2fa/recovery-codes` bodies. */
export interface PasswordAndCodeRequest {
  password: string;
  code: string;
}

/** `GET`/`PUT /orgs/{org}/security` (PUT body: `{require_2fa}`). */
export interface OrgSecurity {
  require_2fa: boolean;
  members: number;
  members_with_2fa: number;
  members_sso_only: number;
}

export interface MeResponse {
  user: User;
  orgs: Org[];
}

export interface TokenInfo {
  id: string;
  name: string | null;
  created_at: number;
  last_used_at: number | null;
  expires_at: number | null;
}

export interface CreateTokenRequest {
  name: string;
  expires_in_days?: number;
}

export interface CreateTokenResponse {
  token: TokenInfo;
  /** Raw `gcp_…` token; only returned once. */
  secret: string;
}

// ---------------------------------------------------------------- orgs & teams

export interface Org {
  id: string;
  name: string;
  created_at: number;
  /** The caller's role. */
  role?: OrgRole;
}

export interface Member {
  user: UserRef;
  email: string;
  role: OrgRole;
  created_at: number;
  /**
   * The member's last authenticated request (refreshed at most once a
   * minute); null if not seen since the server began recording it. Present
   * only for org owners and admins.
   */
  last_active_at?: number | null;
}

export interface InviteRequest {
  email: string;
  /** Default `member`. */
  role?: OrgRole;
}

export interface Invite {
  id: string;
  org_id: string;
  email: string;
  role: OrgRole;
  invited_by: string;
  created_at: number;
  accepted_at: number | null;
  /** When the invitation was last emailed; null if it never was (no SMTP). */
  sent_at: number | null;
  /** Where the person signs up: `{public url}/?signup=<email>` (no secret; the invitation applies to that address). */
  signup_url?: string;
}

export interface InviteResponse {
  /** `added`: the user existed and is now a member. `pending`: applied when they register. */
  status: "added" | "pending";
  user?: UserRef;
  invite?: Invite;
  /** A pending invitation was emailed (the server has SMTP). */
  emailed: boolean;
}

/** `POST /orgs/{org}/invites/{id}/resend` */
export interface ResendInviteResponse {
  invite: Invite;
  /** False when the server sends no email: share `invite.signup_url` instead. */
  emailed: boolean;
}

export interface Team {
  id: string;
  org_id: string;
  name: string;
  parent_team_id: string | null;
  created_at: number;
  member_count: number;
}

export interface CreateTeamRequest {
  name: string;
  parent_team_id?: string | null;
}

export interface UpdateTeamRequest {
  name?: string;
  /** `null` makes the team top-level; omit to keep. */
  parent_team_id?: string | null;
}

export interface AuditEntry {
  id: number;
  org_id: string | null;
  actor_id: string | null;
  actor_name: string | null;
  /** e.g. login, login.failed, permission.set, export, export.denied, version.create, merge, document.trash */
  action: string;
  target_type: string;
  target_id: string | null;
  ip: string | null;
  details: unknown;
  created_at: number;
}

export interface AuditQuery {
  action?: string;
  actor_id?: string;
  target_id?: string;
  since?: number;
  until?: number;
  limit?: number;
  format?: "json" | "csv";
}

// ---------------------------------------------------------------- projects, documents, sharing

export interface Project {
  id: string;
  org_id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: number;
  document_count: number;
  /** Project-level role; null when access is only via individual documents. */
  role: Role | null;
}

export interface CreateProjectRequest {
  org_id: string;
  name: string;
  description?: string;
}

/** `default` is the older name of `part_studio_scad`. */
export type DocumentTemplate = "blank" | "default" | "part_studio" | "part_studio_scad" | "scad";

export interface CreateDocumentRequest {
  project_id: string;
  name: string;
  description?: string;
  /** Free-form folder path within the project, e.g. `fixtures/jigs`. */
  folder?: string;
  /** Default `part_studio` (Component 1 only); `part_studio_scad` adds main.scad. */
  template?: DocumentTemplate;
  /** A copy of one of the app's own samples. */
  sample?: boolean;
  /**
   * One more tab the document starts with, whole: its initial state, not an edit, so undo does not take it away.
   * Checked like `create_tab`.
   */
  tab?: Tab;
}

export interface CreateDocumentResponse extends DocDetail {
  /** The id of the request's `tab`. Missing after a request with one: an older server, which ignored it. */
  tab?: string;
}

export interface DocInfo {
  id: string;
  project_id: string;
  project_name: string;
  org_id: string;
  name: string;
  description: string;
  folder: string;
  created_by: UserRef;
  created_at: number;
  updated_at: number;
  trashed_at: number | null;
  starred: boolean;
  last_visited_at: number | null;
  role: Role | null;
  can_export: boolean;
  /** The free plan's limits on this document (GET /api/documents/{id}); absent when nothing limits it. */
  plan?: DocPlan;
}

/**
 * The free plan's limits on one document, once its creator's trial is over and
 * its workspace has no plan. `locked`: not one of the creator's first
 * `document_limit` documents, so it can be read and exported but not edited.
 * Adding a Component or Assembly past its limit answers 402
 * (`details.reason: "free_plan_tab_limit"`).
 */
export interface DocPlan {
  locked: boolean;
  document_limit: number;
  component_limit: number;
  assembly_limit: number;
}

export interface DocDetail extends DocInfo {
  branches: Branch[];
  default_branch: string;
}

export interface DocumentListQuery {
  q?: string;
  project_id?: string;
  starred?: boolean;
  trashed?: boolean;
  limit?: number;
  offset?: number;
}

export interface UpdateDocumentRequest {
  name?: string;
  description?: string;
  folder?: string;
}

export interface MoveDocumentRequest {
  project_id: string;
  folder?: string;
}

export interface DuplicateDocumentRequest {
  name?: string;
  project_id?: string;
  branch?: string;
}

export interface Access {
  role: Role;
  can_export: boolean;
  org_admin: boolean;
}

export interface AclEntry {
  resource_type: "document" | "project";
  resource_id: string;
  principal_type: "user" | "team";
  principal_id: string;
  principal_name: string;
  role: Role;
  can_export: boolean;
  granted_by: string | null;
  created_at: number;
}

export interface PermissionRequest {
  /** Default `user`. */
  principal_type?: "user" | "team";
  /** User or team id; for users `email` may be used instead. */
  principal_id?: string;
  email?: string;
  role: Role;
  /** Default: true for editor/owner, false otherwise. */
  can_export?: boolean;
}

export interface DocumentPermissions {
  document: AclEntry[];
  project: AclEntry[];
  effective: Access;
}

export interface ShareLink {
  id: string;
  document_id: string;
  can_export: boolean;
  created_by: string;
  created_at: number;
  /** Raw `gcl_…` token; absent on links made before tokens were kept. */
  token?: string;
}

export interface ShareCopyRequest {
  /** One of the caller's projects. */
  project_id: string;
  name?: string;
}

export interface SharedDocument {
  document: { id: string; name: string };
  role: "viewer";
  can_export: boolean;
  branch: Branch;
  seq: number;
  doc: Document;
}

export interface ExportAuditRequest {
  /** e.g. `stl`, `3mf`, `step`. */
  format: string;
  tab_id?: string;
  branch?: string;
  version_id?: string;
}

export interface ExportAuditResponse {
  allowed: true;
  audit_id: number;
}

// ---------------------------------------------------------------- version control

export interface Branch {
  id: string;
  document_id: string;
  name: string;
  protected: boolean;
  head_seq: number;
  base_branch_id: string | null;
  base_seq: number | null;
  created_by: string;
  created_at: number;
}

export interface BranchHead extends Branch {
  seq: number;
  content_hash: string;
  doc: Document;
}

/**
 * A document ref: `branch:<name>` (current head), `version:<id>`, `seq:<branch>:<n>`.
 * A bare branch name is accepted too.
 */
export type DocRef = string;

export interface CreateBranchRequest {
  name: string;
  /** Default `branch:main`. */
  from?: DocRef;
}

export interface UpdateBranchRequest {
  name?: string;
  /** Owner / org admin only. */
  protected?: boolean;
}

export interface PostOpRequest {
  op: Op;
  /**
   * What history calls the edit instead of the generated summary, e.g.
   * "Assistant: added 4 holes". One line, at most 200 characters (longer is
   * cut with "…"); blank means none.
   */
  label?: string;
}

export interface Applied {
  seq: number;
  summary: string;
}

export type OpKind = "do" | "undo" | "redo";

/** `POST …/branches/{b}/undo` (`to_seq`: undo only) and `…/redo`. Empty body: one step. */
export interface StepRequest {
  count?: number;
  to_seq?: number;
}

export interface StepResponse {
  undone?: number;
  redone?: number;
  head_seq: number;
  /** The records appended, in order; `of` is the record each one reverts. */
  ops: { seq: number; kind: "undo" | "redo"; of: number; summary: string }[];
}

/** `POST /documents/import-archive` (the archive itself: `GET /documents/{id}/archive`). */
export interface ArchiveImport {
  document_id: string;
  name: string;
  branch: string;
  head_seq: number;
  tabs: number;
  ops: number;
  blobs: number;
  versions: number;
  verified: true;
  /** The archived document id, branch, schema_version and producer. */
  source: Record<string, unknown>;
}

export interface HistoryEntry {
  seq: number;
  user: UserRef;
  /** WebSocket client id that sent the op; 0 for REST. */
  client: number;
  time_ms: number;
  kind: OpKind;
  undo_of: number | null;
  summary: string;
  op: Op;
  /** The op that undoes it; present only when `op` edits collection entities (`set_entry`), whose old values let a client word the change. */
  inverse?: Op;
}

export interface HistoryResponse {
  branch: string;
  head_seq: number;
  /** Newest first. */
  ops: HistoryEntry[];
  /** Pass as `before` for the next (older) page; null at the beginning. */
  next_before: number | null;
}

export interface AtSeqResponse {
  branch: string;
  seq: number;
  content_hash: string;
  doc: Document;
}

export interface Version {
  id: string;
  document_id: string;
  branch_id: string;
  branch_name: string;
  seq: number;
  name: string;
  description: string;
  content_hash: string;
  created_by: UserRef;
  created_at: number;
}

export interface VersionWithDoc extends Version {
  doc: Document;
}

/** A document that reads another one (`GET /documents/{id}/used-by`). */
export interface UsedByRow {
  /** The consuming document's id. */
  document: string;
  /** Its name. */
  name: string;
  /** The tab of the used document it reads ("" when unknown). */
  source_tab: string;
  /** The consuming document's tab that reads it. */
  consumer_tab: string;
  /** That tab's name. */
  consumer_tab_name?: string;
  kind: "instance" | "subassembly" | "derived";
  /** What it reads: a version id, `branch:<name>`, or "" for the main branch (workspace). */
  version: string;
}

export interface UsedByResponse {
  used_by: UsedByRow[];
  /** Consuming documents the caller cannot read: counted, never named. */
  hidden: number;
}

export interface CreateVersionRequest {
  name: string;
  description?: string;
  /** Default `main`. */
  branch?: string;
  /** Default: branch head. */
  seq?: number;
}

export interface RefInfo {
  ref: string;
  branch: string;
  branch_id: string;
  seq: number;
  content_hash: string;
}

export interface TabRef {
  id: string;
  name: string;
  type: "part_studio" | "scad" | "assembly" | "drawing" | "bom" | "cam" | "sim";
}

export interface FeatureRef {
  tab_id: string;
  tab_name: string;
  id: string;
  name: string;
  kind: string;
}

export interface DocDiff {
  identical: boolean;
  tabs: {
    added: TabRef[];
    removed: TabRef[];
    renamed: { id: string; old: string; new: string }[];
    moved: TabRef[];
  };
  features: {
    added: FeatureRef[];
    removed: FeatureRef[];
    moved: { tab_id: string; id: string; name: string; old_index: number; new_index: number }[];
    renamed: { tab_id: string; id: string; old: string; new: string }[];
    suppressed: { tab_id: string; id: string; name: string; suppressed: boolean }[];
  };
  params: {
    tab_id: string;
    feature_id: string;
    feature_name: string;
    key: string;
    old: ParamValue | null;
    new: ParamValue | null;
  }[];
  variables: { tab_id: string; tab_name: string; name: string; old: string | null; new: string | null }[];
  scad: {
    tab_id: string;
    tab_name: string;
    added_lines: number;
    removed_lines: number;
    /** Unified diff with `--- a/<tab>` / `+++ b/<tab>` headers. */
    unified: string;
  }[];
  /** Component configuration values; an empty `name` is the configuration itself. */
  configurations: { tab_id: string; tab_name: string; configuration: string; name: string; old: string | null; new: string | null }[];
  /**
   * Collection entities that differ, whole (assembly instances, connectors,
   * mates, relations, explode steps; drawing sheets and settings; BOM
   * properties and settings; a Component's `parts` properties).
   */
  entries: {
    tab_id: string;
    tab_name: string;
    tab_type: "part_studio" | "assembly" | "drawing" | "bom" | "cam" | "sim";
    collection: string;
    id: string;
    old: unknown | null;
    new: unknown | null;
  }[];
  /** Document variables (shared by every Component). */
  doc_variables: { name: string; old: string | null; new: string | null }[];
}

export interface DiffResponse extends DocDiff {
  from: RefInfo;
  to: RefInfo;
}

/**
 * Conflict paths (segments escaped like JSON Pointer):
 * `tabs/<tab>`, `tabs/<tab>/name|order|source`, `tabs/<tab>/variables/<name>`,
 * `tabs/<tab>/features/<f>`, `tabs/<tab>/features/<f>/name|order|suppressed`,
 * `tabs/<tab>/features/<f>/params/<key>`.
 */
export interface MergeConflict {
  path: string;
  kind: "value" | "delete_modify" | "text";
  description: string;
  base: unknown | null;
  /** Target branch value. */
  ours: unknown | null;
  /** Source branch value. */
  theirs: unknown | null;
  /** `text` conflicts: SCAD source with conflict markers. */
  merged_with_markers?: string;
}

/** `"ours"` (target), `"theirs"` (source), or a literal value (`null` removes). */
export type MergeResolution = "ours" | "theirs" | unknown;

export interface MergeRequest {
  /** Branch merged from (name or id). */
  source: string;
  /** Branch merged into (name or id). */
  target: string;
  resolutions?: Record<string, MergeResolution>;
}

export interface MergeSide {
  branch: string;
  branch_id: string;
  seq: number;
}

export interface MergePreview {
  source: MergeSide;
  target: MergeSide;
  base: MergeSide;
  clean: boolean;
  conflicts: MergeConflict[];
  unresolved: string[];
  /** Merged document (unresolved conflicts take the target's value). */
  doc: Document;
  /** What the merge changes on the target. */
  changes: DocDiff;
}

export interface MergeResponse {
  seq: number;
  summary: string;
  noop: boolean;
  conflicts_resolved: number;
}

/** `error.details` of a 409 from `POST /merge` or review merge. */
export interface MergeConflictDetails {
  conflicts: MergeConflict[];
  unresolved: string[];
}

// ---------------------------------------------------------------- design reviews

export type ReviewStatus = "open" | "merged" | "closed";

export interface Reviewer {
  user: UserRef;
  state: "pending" | "approved" | "changes_requested";
  updated_at: number;
}

export interface Review {
  id: string;
  document_id: string;
  source_branch_id: string;
  source_branch: string;
  target_branch_id: string;
  target_branch: string;
  title: string;
  description: string;
  status: ReviewStatus;
  created_by: UserRef;
  created_at: number;
  updated_at: number;
  merged_by: string | null;
  merged_at: number | null;
  merge_seq: number | null;
  reviewers: Reviewer[];
  approvals: number;
}

export interface ReviewDetail extends Review {
  merge_status: { clean: boolean; conflicts: number; approved: boolean } | null;
  /** Every verdict given, oldest first (`reviewers` holds only each reviewer's latest). */
  verdicts: Verdict[];
}

export interface Verdict {
  id: string;
  user: UserRef;
  verdict: "approved" | "changes_requested";
  /** The comment posted with the verdict (anchored to the review), if any. */
  comment_id: string | null;
  created_at: number;
}

export interface CreateReviewRequest {
  title: string;
  description?: string;
  source: string;
  target: string;
  /** User ids; each must have access to the document. */
  reviewers?: string[];
}

export interface VerdictRequest {
  comment?: string;
}

export interface ReviewMergeRequest {
  resolutions?: Record<string, MergeResolution>;
}

export interface ReviewMergeResponse {
  review: Review;
  merge: MergeResponse;
}

// ---------------------------------------------------------------- comments & notifications

export interface CommentAnchor {
  tab_id?: string;
  feature_id?: string;
  branch_id?: string;
  version_id?: string;
  review_id?: string;
  /** Opaque, e.g. `{ face: "...", point: [x, y, z], camera: {...} }`. */
  geometry?: unknown;
  /** Opaque drawing region. */
  region?: unknown;
}

export interface Comment {
  id: string;
  document_id: string;
  parent_id: string | null;
  author: UserRef;
  /** Markdown; mentions are `@[Name](user:<id>)`. Empty when deleted. */
  body: string;
  anchor: CommentAnchor;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: number | null;
  assignee: UserRef | null;
  due_date: string | null;
  created_at: number;
  updated_at: number;
  deleted: boolean;
  /** Present on thread roots in list responses. */
  replies?: Comment[];
}

export interface CreateCommentRequest {
  body: string;
  parent_id?: string;
  anchor?: CommentAnchor;
  assignee_id?: string;
  due_date?: string;
}

export interface UpdateCommentRequest {
  /** Author only. */
  body?: string;
  /** `null` unassigns. */
  assignee_id?: string | null;
  due_date?: string | null;
}

export interface CommentListQuery {
  status?: "open" | "resolved" | "all";
  tab?: string;
  feature?: string;
  review?: string;
  version?: string;
}

export interface CommentResponse {
  comment: Comment;
  warnings: { user_id: string; message: string }[];
}

export type NotificationKind =
  | "mention"
  | "review_requested"
  | "review_approved"
  | "review_changes_requested"
  | "review_merged"
  | "share"
  | "comment_assigned"
  | "org_invite"
  | "release_approval_requested"
  | "release_approved"
  | "release_rejected"
  | "release_released"
  | "release_obsoleted"
  | "support_reply"
  | "support_resolved"
  | "ai_allowance";

export interface Notification {
  id: string;
  kind: NotificationKind;
  actor: UserRef | null;
  document_id: string | null;
  data: Record<string, unknown>;
  created_at: number;
  read_at: number | null;
}

// ---------------------------------------------------------------- password reset, SSO, SCIM tokens

/** `POST /api/auth/password-reset` (always 204 unless rate limited). */
export interface PasswordResetRequest {
  email: string;
}

/** `POST /api/auth/password-reset/confirm` (204; ends all of the user's sessions). */
export interface PasswordResetConfirmRequest {
  /** `gcr_…` from the reset link (`/reset-password?token=…`). */
  token: string;
  password: string;
}

/**
 * `GET /api/auth/sso/start` query. Responds `302` to the identity provider;
 * the IdP returns to `/api/auth/sso/callback`, which sets the session cookie
 * and redirects (`302`) to `return_to`.
 */
export interface SsoStartQuery {
  /** Finds the org by email domain. */
  email?: string;
  /** Or name the org directly. */
  org?: string;
  /** Same-origin path to land on after login (default `/`). */
  return_to?: string;
}

/** `GET /api/orgs/{org}/sso` (admin). The client secret is write-only. */
export interface SsoConfig {
  org_id: string;
  issuer: string;
  client_id: string;
  has_client_secret: boolean;
  allowed_domains: string[];
  /** Password login is refused for these domains (org owners excepted). */
  enforce: boolean;
  /** Org role given to users at their first SSO login. */
  default_role: OrgRole;
  /** The redirect URI to register with the identity provider. */
  redirect_uri: string;
  created_at: number;
  updated_at: number;
}

/** `PUT /api/orgs/{org}/sso` (admin). */
export interface PutSsoConfigRequest {
  /** HTTPS (plain HTTP only on loopback); `{issuer}/.well-known/openid-configuration` must resolve. */
  issuer: string;
  client_id: string;
  /** Required the first time; omit to keep the stored secret. */
  client_secret?: string;
  allowed_domains?: string[];
  enforce?: boolean;
  /** Default `member`; never `owner`. */
  default_role?: Exclude<OrgRole, "owner">;
}

/** A trusted IdP signing certificate, as `SamlConfig` lists it. */
export interface SamlCertificate {
  /** Subject common name (or the whole subject). */
  subject: string;
  not_after: number | null;
  expired: boolean;
}

/** An IdP group whose members join a team at each SAML sign-in. */
export interface SamlGroupTeam {
  group: string;
  team_id: string;
}

/** `GET /api/orgs/{org}/saml` (admin). */
export interface SamlConfig {
  org_id: string;
  idp_entity_id: string;
  idp_sso_url: string;
  idp_slo_url: string | null;
  certificates: SamlCertificate[];
  /** Set when imported by URL; Test connection refetches it. */
  metadata_url: string | null;
  /** Attribute names (Name or FriendlyName); common Entra ID and LDAP names are also tried. */
  attr_email: string;
  attr_name: string;
  attr_groups: string;
  group_teams: SamlGroupTeam[];
  /** Accept unsolicited (IdP-initiated) responses. */
  allow_idp_initiated: boolean;
  enforce: boolean;
  default_role: OrgRole;
  allowed_domains: string[];
  /** What to register with the IdP. */
  sp_entity_id: string;
  acs_url: string;
  sp_metadata_url: string;
  created_at: number;
  updated_at: number;
}

/** `PUT /api/orgs/{org}/saml` (admin): one of `metadata_url`, `metadata_xml`, or the three `idp_*` fields. */
export interface PutSamlConfigRequest {
  metadata_url?: string;
  metadata_xml?: string;
  idp_entity_id?: string;
  idp_sso_url?: string;
  idp_slo_url?: string;
  /** PEM or base64 DER. */
  idp_certs?: string[];
  attr_email?: string;
  attr_name?: string;
  attr_groups?: string;
  group_teams?: SamlGroupTeam[];
  allowed_domains?: string[];
  enforce?: boolean;
  /** Default true. */
  allow_idp_initiated?: boolean;
  default_role?: Exclude<OrgRole, "owner">;
}

/** `POST /api/orgs/{org}/saml/test`: server-side checks and a test sign-in URL. */
export interface SamlTestStart {
  checks: { id: "metadata" | "certificates" | "sso_url"; label: string; ok: boolean; detail: string }[];
  /** Open in a new window; the result is recorded instead of signing anyone in. */
  login_url: string;
  test_id: string;
}

/** `GET /api/orgs/{org}/saml/test/{test_id}`. */
export interface SamlTestResult {
  status: "pending" | "ok" | "error";
  error?: string | null;
  name_id?: string;
  email?: string | null;
  name?: string | null;
  groups?: string[];
  teams?: SamlGroupTeam[];
  attributes?: { name: string; friendly_name: string | null; values: string[] }[];
  at?: number;
}

export interface ScimToken {
  id: string;
  org_id: string;
  name: string;
  created_by: string;
  created_at: number;
  last_used_at: number | null;
}

/** `POST /api/orgs/{org}/scim-tokens` body is `{name}`. */
export interface CreateScimTokenResponse {
  token: ScimToken;
  /** `gcscim_…` bearer token for the IdP; shown only once. */
  secret: string;
}

// ---------------------------------------------------------------- webhooks

export type WebhookEvent = "document.version_created" | "release.state_changed" | "comment.created" | "review.state_changed";
export const WEBHOOK_EVENTS: readonly WebhookEvent[] = ["document.version_created", "release.state_changed", "comment.created", "review.state_changed"];

export type WebhookDeliveryStatus = "pending" | "succeeded" | "failed";

export interface Webhook {
  id: string;
  org_id: string;
  url: string;
  description: string;
  events: WebhookEvent[];
  active: boolean;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  /** After a rotation: the old secret also signs until then. */
  previous_secret_expires_at: number | null;
  last_delivery: { status: WebhookDeliveryStatus; response_status: number | null; created_at: number } | null;
}

export interface CreateWebhookRequest {
  url: string;
  events: WebhookEvent[];
  description?: string;
}

export interface UpdateWebhookRequest {
  url?: string;
  events?: WebhookEvent[];
  description?: string;
  active?: boolean;
}

/** `POST /orgs/{org}/webhooks` (201) and `POST …/rotate-secret`. */
export interface WebhookWithSecret {
  webhook: Webhook;
  /** `whsec_…`, shown only now. */
  secret: string;
}

export interface WebhookDelivery {
  id: string;
  webhook_id: string;
  /** The body's `id`: the same for every delivery (and redelivery) of one event. */
  event_id: string;
  event: WebhookEvent | "ping";
  status: WebhookDeliveryStatus;
  attempts: number;
  next_attempt_at: number | null;
  last_attempt_at: number | null;
  response_status: number | null;
  /** The first KiB of the receiver's answer. */
  response_body: string | null;
  error: string | null;
  duration_ms: number | null;
  created_at: number;
  /** Only from `GET …/deliveries/{d}`. */
  payload?: WebhookPayload;
}

/** The JSON body POSTed to the webhook's URL. Signed in `X-Thrivima-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">`. */
export interface WebhookPayload {
  id: string;
  type: WebhookEvent | "ping";
  created_at: number;
  org_id: string;
  /** Has `document: {id, name}` and `actor: {id, name}` for document events, plus `version`, `release` (+ `previous_state`, `state`), `comment`, or `review` (+ `previous_status`, `status`). */
  data: Record<string, unknown>;
}

// ---------------------------------------------------------------- releases

export type ReleaseState = "pending" | "approved" | "released" | "rejected" | "obsolete";

export interface ReleaseItemRequest {
  tab_id: TabId;
  /** A part (body) within the tab; omit to release the whole tab. */
  part_id?: string;
  part_number?: string;
  /** Default: the next letter revision for the item (A … Z, AA, AB …). */
  revision?: string;
}

export interface CreateReleaseRequest {
  /** The immutable version the release is pinned to. */
  version_id: string;
  items: ReleaseItemRequest[];
  title: string;
  notes?: string;
  /** User ids; each needs commenter access; never the author. Empty = approved at once. */
  approvers?: string[];
  /** Release as soon as all approvers approved (default `true`); otherwise wait for `POST …/release`. */
  auto_release?: boolean;
}

export interface ReleaseItem {
  /** `tab_id`, or `tab_id/part_id`: the key revisions are counted per. */
  item_key: string;
  tab_id: TabId;
  part_id: string | null;
  part_number: string | null;
  revision: string;
}

export interface ReleaseApprover {
  user: UserRef;
  state: "pending" | "approved" | "rejected";
  comment: string | null;
  updated_at: number;
}

export interface Release {
  id: string;
  document_id: string;
  version_id: string;
  version_name: string;
  title: string;
  notes: string;
  state: ReleaseState;
  auto_release: boolean;
  created_by: UserRef;
  created_at: number;
  updated_at: number;
  approved_at: number | null;
  released_at: number | null;
  released_by: string | null;
  rejected_at: number | null;
  obsoleted_at: number | null;
  obsoleted_by: string | null;
  items: ReleaseItem[];
  approvers: ReleaseApprover[];
}

/** Body of approve / obsolete (optional). */
export interface ReleaseCommentRequest {
  comment?: string;
}

/** Body of reject (the comment is required). */
export interface RejectReleaseRequest {
  comment: string;
}

/** `GET /api/documents/{id}/revisions?tab_id=&part_id=`: per item, in revision order. */
export interface RevisionEntry {
  item_key: string;
  tab_id: TabId;
  part_id: string | null;
  part_number: string | null;
  revision: string;
  /** State of the release carrying this revision. */
  state: ReleaseState;
  release_id: string;
  release_title: string;
  version_id: string;
  created_by: UserRef;
  created_at: number;
  released_at: number | null;
  obsoleted_at: number | null;
}

// ---------------------------------------------------------------- Learn

/** `GET /me/lessons` maps lesson ids to these; `PUT /me/lessons/{id}` returns one. */
export interface LessonProgress {
  /** Most steps ever ticked in one run. */
  done: number;
  total: number;
  /** When the lesson was first finished. */
  completed_at: number | null;
  /** When the record last improved. */
  updated_at: number;
}

/** `PUT /me/lessons/{id}`: a run ticked `done` of `total` steps (0–1000). The server keeps the best run and the first completion. */
export interface RecordLessonRequest {
  done: number;
  total: number;
}

// ---------------------------------------------------------------- AI chat proxy

/** OpenAI chat-completions message, plus the native content the `anthropic` dialect returns. */
/** R7-G: a content part; `gc_attachment` names a file in a document's store, read and shaped by the server. */
export type AiContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  | { type: "gc_attachment"; document: string; hash: string; id: string; pages?: string };

export interface AiChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | AiContentPart[] | null;
  tool_calls?: { id: string; type?: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
  /** Anthropic dialect: the assistant turn's native content blocks (thinking included). Send it back unchanged. */
  anthropic_content?: unknown[];
}

/** `POST /ai/chat` */
export interface AiChatRequest {
  /** Optional with a saved key: the key's own base URL is used (a different origin is refused). */
  base_url?: string;
  /** A key for this request only: wins over a saved key, never stored or logged. Omit to use a saved key. */
  api_key?: string;
  /** Which saved key (`PUT /ai/keys`) to use when `api_key` is omitted … */
  provider?: string;
  /** … and its label (default `default`); or `key_id`. */
  key_label?: string;
  key_id?: string;
  model: string;
  messages: AiChatMessage[];
  /** OpenAI function tools. */
  tools?: unknown[];
  /** OpenAI dialect only. */
  temperature?: number;
  /** Answer as server-sent events of `chat.completion.chunk`s, ending `data: [DONE]`. */
  stream?: boolean;
  /** Default: `anthropic` for `*.anthropic.com`, else `openai`. */
  dialect?: "openai" | "anthropic";
  max_tokens?: number;
  /** How hard to think, sent as the host documents it (services/gc-server ai_thinking.rs); left out, the host's default. */
  effort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  /** R7-G: the model takes images (default true); otherwise attachments and tool images are described in text. */
  vision?: boolean;
  /** Sent upstream as `anthropic-workspace-id`, for an Anthropic key not scoped to a workspace. Letters, digits, `_` and `-`. */
  workspace_id?: string;
}

/** A saved Assistant chat, as listed (`GET /ai/chats?document=&key=`). */
export interface AiChatMeta {
  id: string;
  /** The document item's conversation key, `<doc>:<tab>`. */
  key: string;
  title: string;
  /** Messages in it. */
  count: number;
  created_at: number;
  updated_at: number;
}

/** `GET /ai/chats/{id}` */
export interface AiChat extends AiChatMeta {
  document_id: string;
  /** The web app's chat entries (ai/agent/conversation.ts), as saved. */
  entries: unknown[];
}

/** `PUT /ai/chats/{id}` */
export interface AiChatPutRequest {
  document_id: string;
  key: string;
  title: string;
  entries: unknown[];
}

/** `PUT /ai/keys`: save a model-provider key to the account (write-only; replaces the key with the same provider and label). */
export interface AiKeyPutRequest {
  /** Preset family (`openai`, `anthropic`, `deepseek`, `gemini`, `openrouter`, `ollama`) or `custom`. */
  provider: string;
  /** Default `default`. */
  label?: string;
  base_url: string;
  model: string;
  api_key: string;
  /** Optional Anthropic workspace ID (`anthropic-workspace-id`) for keys not scoped to a workspace. */
  workspace_id?: string;
}

/** A saved key as every endpoint returns it: never the secret. */
export interface AiKeyMeta {
  id: string;
  provider: string;
  label: string;
  base_url: string;
  model: string;
  /** Optional Anthropic workspace ID saved with this key. */
  workspace_id?: string;
  /** First 16 hex digits of SHA-256(key). */
  fingerprint: string;
  /** Last four characters; empty for a key shorter than 16. */
  last4: string;
  created_at: number;
  last_used_at: number | null;
}

/** `POST /ai/keys/{id}/test` */
export interface AiKeyTestResult {
  ok: boolean;
  status?: number;
  message: string;
}

/** `GET|PUT /orgs/{org}/ai-policy` */
export interface OrgAiPolicy {
  byok_enabled: boolean;
  /** Hosts members' own keys may be used with (`api.example.com`, `*.example.com`); empty: any. */
  allowed_hosts: string[];
}

/** `GET /ai/policy`: the caller's orgs combined, most restrictive first. */
export interface AiEffectivePolicy {
  byok_enabled: boolean;
  /** The org that turned BYOK off. */
  disabled_by?: string;
  /** [org name, hosts]: a host must be on every list. */
  allowlists: [string, string[]][];
}

/** R7-G: `GET /documents/{id}/attachments/{hash}`: what the assistant sees of a stored file. */
export interface AttachmentDigest {
  hash: string;
  kind: "image" | "pdf" | "sheet" | "text" | "cad" | "mesh";
  name: string;
  size: number;
  tokens: { native: number; text: number };
  warnings: string[];
  model_text: string;
  image?: { width: number; height: number; media_type: string };
  original?: { width: number; height: number };
  pdf?: { pages: number; text_chars: number; figures: { page: number; width: number; height: number }[] };
  sheets?: { name: string; rows: number; cols: number; header: string[]; sample: string[][] }[];
  text?: { chars: number; lines: number; truncated: boolean };
  cad?: Record<string, unknown>;
  mesh?: { triangles: number; volume_mm3: number; bbox_mm: { min: number[]; max: number[]; size: number[] } };
}
/** `POST /documents/{id}/attachments/{hash}/read` */
export interface AttachmentReadRequest { id?: string; sheet?: string; start_row?: number; row_count?: number; pages?: string; offset?: number }
/** `POST /documents/{id}/blobs/{hash}/render` */
export interface RenderImageRequest { rect?: [number, number, number, number]; flip_h?: boolean; flip_v?: boolean; edge?: number; format?: "png" | "gray" }
export interface RenderedImageResponse { media_type: string; data: string; width: number; height: number; rect: [number, number, number, number]; source: { width: number; height: number } }

// ---------------------------------------------------------------- admin

export interface TrashedDocument {
  id: string;
  org_id: string;
  name: string;
  trashed_at: number;
}

/** `POST /api/admin/purge-trash?days=&org_id=` (org owners). */
export interface PurgeTrashResponse {
  purged: TrashedDocument[];
}

// ---------------------------------------------------------------- WebSocket protocol
// GET /api/ws/documents/{id}/branches/{branch}  (cookie, Bearer, ?token= or ?share=)

export interface Participant {
  id: string;
  name: string;
  color: string;
}

export interface ParticipantWithClient extends Participant {
  client: number;
}

/** First message after connecting, and again after a lag resync. */
export interface WsSnapshot {
  t: "snapshot";
  seq: number;
  /** Connection id, unique within the branch session. */
  client: number;
  doc: Document;
  you: Participant;
  /** Everyone connected, including you. */
  users: ParticipantWithClient[];
  role: Role;
  branch: { id: string; name: string; protected: boolean };
}

/** Broadcast to every client, including the sender (its acknowledgement). */
export interface WsOp {
  t: "op";
  seq: number;
  user: string;
  /** 0 when the op came from REST (merges, POST …/ops). */
  client: number;
  /** The sender's cseq; null for REST ops. */
  cseq: number | null;
  op: Op;
  summary: string;
}

/** Sent only to the client whose op/undo/redo failed. */
export interface WsReject {
  t: "reject";
  cseq: number;
  error: string;
}

export interface WsPresence {
  t: "presence";
  client: number;
  user: string;
  data: unknown;
}

export interface WsJoin {
  t: "join";
  user: ParticipantWithClient;
}

export interface WsLeave {
  t: "leave";
  client: number;
}

export interface WsComment {
  t: "comment";
  event: "created" | "updated" | "deleted";
  comment: Comment;
}

/** A design review of the document changed (any branch's clients get it). */
export interface WsReview {
  t: "review";
  event: "created" | "updated" | "verdict" | "status";
  review: Review;
  /** With `event: "verdict"`: the verdict just given. */
  verdict?: Verdict;
}

export interface WsPong {
  t: "pong";
}

/** Malformed message or session failure. */
export interface WsError {
  t: "error";
  error: string;
}

export type ServerMessage =
  | WsSnapshot
  | WsOp
  | WsReject
  | WsPresence
  | WsJoin
  | WsLeave
  | WsComment
  | WsReview
  | WsPong
  | WsError;

export type ClientMessage =
  /** `label`: what history calls the edit (see `PostOpRequest.label`). `base`: the last seq the client had applied
   *  when it made the op; an op that would re-create an entry deleted after it is rejected (a stale whole-entry
   *  rewrite, e.g. a solve that started before the delete). */
  | { t: "op"; cseq: number; op: Op; label?: string; base?: number }
  | { t: "undo"; cseq: number }
  | { t: "redo"; cseq: number }
  /** Throttled to 30/s per connection; never persisted. */
  | { t: "presence"; data: unknown }
  | { t: "ping" };

// ---------------------------------------------------------------- geometry (POST …/branches/{b}/…)

export interface RegenerateRequest {
  tab_id: string; rollback?: string; configuration?: string; /** DocRef to regenerate instead of the branch head. */ at?: string;
  /**
   * Ops applied in memory to a copy of that document before regenerating (a
   * feature dialog's live preview). Never persisted or broadcast; the first op
   * that does not apply fails the request with 400 `preview op <i> is invalid: …`.
   */
  preview?: Op[];
  /**
   * Content hashes of the bodies the client already holds for this tab and
   * configuration (from its last result). Bodies with one of these hashes come
   * back as `RegenerateUnchangedBody`. At most 4096; the server ignores extras.
   */
  known_bodies?: string[];
  /** Display mesh quality (default `standard`); each body's `mesh_stats` says what it got. */
  mesh_quality?: MeshQuality;
}
/** Display mesh quality: `draft` (coarse, unrefined), `standard` (the app's), `fine` (close-ups). */
export type MeshQuality = "draft" | "standard" | "fine";
/** Triangle shape of a display mesh: an aspect above 10 (longest edge over its altitude, equilateral = 1) is a sliver. */
export interface MeshShape { triangles: number; sliver_pct: number; p95_aspect: number }
/**
 * A body's `mesh_stats`: the quality it was meshed at, its deflections, and
 * triangle shape over all faces and over the curved ones (planes, cylinders
 * and cones keep long strips, which shade correctly).
 */
export interface MeshStats { quality: MeshQuality; linear_mm: number; angular_rad: number; all: MeshShape; curved: MeshShape }
/** A body the client already holds (its hash was in `known_bodies`): everything but the name comes from that copy. */
export interface RegenerateUnchangedBody { id: string; name: string; hash: string; unchanged: true }
/**
 * `timings` of a regenerate response. Servers before the rebuild-performance
 * work send `total_ms` only (then the regeneration alone).
 */
export interface RegenerateTimings {
  /** The whole server time for the request: regen, output and serialisation. */
  total_ms: number;
  /** Feature rebuild only. */
  regen_ms?: number;
  /** Meshing, face descriptors, edges, recognition, mass and JSON. */
  output_ms?: number;
  /** The tessellation part of `output_ms`. */
  mesh_ms?: number;
  /** The mass-properties part of `output_ms` (most of it on a large part). */
  mass_ms?: number;
  /** Triangles in the bodies sent in full. */
  triangles_sent?: number;
  features_rebuilt?: number;
  /** Features restored from a checkpoint. */
  features_reused?: number;
  bodies_sent?: number;
  bodies_unchanged?: number;
  cache?: "hit" | "partial" | "miss" | "off" | "disk";
  /** Loading the document (and applying `preview`) before anything else. */
  load_ms?: number;
  /** Loading the other documents Derived features read. */
  sources_ms?: number;
  /** Reading imported files the parse cache did not hold. */
  blobs_ms?: number;
  /** Waiting for a geometry worker: a free job slot, then the worker's queue. */
  queued_ms?: number;
  /** This request joined an identical one already running; `queued_ms` is its wait for that result. */
  joined?: boolean;
  /** Geometry jobs the server runs at once (`GC_GEOMETRY_JOBS`); the web client sizes its background queue from it. */
  workers?: number;
}
/** The same types under the names the server branch introduced them with. */
export type RegenBodyUnchanged = RegenerateUnchangedBody;
export type RegenTimings = RegenerateTimings;
export interface ExportFileRequest { tab_id: string; format: "step" | "stl" | "dxf" | "flat_svg" | "flat_json"; body_id?: string; quality?: "print" | "fine"; /** R8-B: STEP with the modeled threads' geometry (default: the pre-thread solid). */ thread_geometry?: boolean; preview?: unknown[] }
export interface DrawingSourceRef { document: string; tab: string; part?: string | null; configuration?: string | null; version?: string | null }
export interface DrawingViewsRequest { drawing: unknown; sheet_id?: string | null; sources?: DrawingSourceRef[] }
type P2 = [number, number];
export interface ViewGeometry {
  visible?: P2[][]; hidden?: P2[][]; smooth?: P2[][]; outlines?: P2[][]; threads?: P2[][];
  edges?: [string, P2[]][]; circles?: [string, P2, number][]; vertices?: [string, P2][];
  hatch?: P2[][][]; bbox?: [P2, P2]; origin?: [number, number, number];
}
export interface DrawingHoleGroup { feature: string; callout: string; spec: Record<string, unknown>; count: number; edge: string; center: [number, number]; /** R8-A */ lines?: string[]; body?: string }
/** R8-A: a cosmetic thread's note and the view-local point its leader points at. */
export interface DrawingThreadNote { text: string; at: [number, number]; feature: string }
export interface DrawingViewsResponse { views: Record<string, ViewGeometry>; bboxes: ([number[], number[]] | null)[]; holes: Record<string, DrawingHoleGroup[]>; thread_notes?: Record<string, DrawingThreadNote[]> }

// ---------------------------------------------------------------- uploaded files (CAD import)
// POST /documents/{id}/blobs (raw body, X-Filename), GET /documents/{id}/blobs[/{hash}],
// POST /documents/{id}/blobs/{hash}/analyze.

/** Row-major 4x4, millimetres. */
export type Transform4 = [
  number, number, number, number, number, number, number, number,
  number, number, number, number, number, number, number, number,
];
export interface BlobUploaded { hash: string; size: number; name: string; mime: string }
export interface BlobInfo { hash: string; name: string; mime: string; size: number; created_by: string | null; created_at: number }
export interface AnalyzeRequest {
  /** Default true: what the import feature does. */ heal?: boolean;
  /** Measure the parts' volumes instead of analysing: answers `ImportVolumes`. */ volumes?: boolean;
}
/** `analyze` with `volumes: true`: measured after the analysis is shown (the analysis leaves `volume` null). */
export interface ImportVolumes { hash: string; /** mm³ by product id (closed solids only). */ volumes: Record<string, number>; /** Placed parts, per placement (mm³). */ placed_mm3: number; volume_ms: number }
export interface ImportProduct {
  /** Stable within the file (e.g. `0:1:1:3`): the import feature's `product`. */
  id: string;
  name: string;
  /** Name to show: without Fusion's " v12", or the component's name for "SOLID". */
  display_name: string;
  kind: "part" | "assembly";
  solids: number; shells: number; faces: number; face_count: number;
  bbox: [[number, number, number], [number, number, number]] | null;
  volume: number | null;
  /** sRGB 0..1 */
  color: [number, number, number] | null;
  /** Placed leaf instances of this product. */
  instances: number;
}
export interface ImportInstance {
  /** Instance indices from the root joined with `/`. */
  path: string; parent: string | null; product: string; name: string;
  /** Child to parent. */
  transform: Transform4;
}
export interface ImportLeaf { path: string; product: string; /** Part to world. */ transform: Transform4; color: [number, number, number] | null }
export interface ImportAnalysis {
  hash: string;
  file_name: string;
  size: number;
  format: "step" | "iges" | "stl";
  /** The file's unit as written; geometry is always millimetres. */
  unit: string;
  unit_mm: number;
  healed: boolean;
  products: ImportProduct[];
  instances: ImportInstance[];
  leaves: ImportLeaf[];
  summary: {
    /** Instances an assembly import places: one per solid of each placed part. */
    parts: number; instances: number; /** Placed parts in the file. */ placements: number; assemblies: number;
    solids: number; shells: number; faces: number;
    bbox: [[number, number, number], [number, number, number]] | null;
  };
  warnings: string[];
  analyze_ms: number;
}

// ---------------------------------------------------------------- DXF import (gc-dxf, POST …/blobs/{hash}/dxf)
export interface DxfImportRequest {
  /** `top` (default), `front`, `right`, or a plane ref (`plane:…`). */
  plane?: string;
  /** Default `per_layer` when two or more layers hold geometry. */
  layers?: "per_layer" | "single";
  /** Read the file in this unit instead of its `$INSUNITS` (`mm`, `in`, `cm`, …). */
  units?: string;
  /** A Component: also answer `plan`. Editors only. */
  tab?: string;
  /** With `tab`; default main. */
  branch?: string;
  /** `false` leaves `layers[].geometry` out. */
  geometry?: boolean;
}
/** gc-sketch geometry: points and entities (line, circle, arc, ellipse, elliptical_arc, spline), no constraints. */
export interface DxfSketchGeometry {
  points: { id: string; x: number; y: number; fixed?: boolean }[];
  entities: ({ type: "line" | "circle" | "arc" | "ellipse" | "elliptical_arc" | "spline"; id: string } & Record<string, unknown>)[];
  constraints: unknown[];
}
export interface DxfLayer {
  name: string;
  /** DXF entities imported from the layer. */
  dxf_entities: number;
  /** Sketch entities they made (a polyline makes one per segment). */
  entities: number;
  /** Curve ends no other curve meets: profiles through them do not close. */
  open_ends: number;
  geometry?: DxfSketchGeometry;
}
export interface DxfImportPlan {
  tab: string;
  branch: string;
  /** The head the op was planned against. */
  base_seq: number;
  mode: "per_layer" | "single";
  plane: string;
  /** One `batch`: the sketches, and the folder entry when there are several. Post it to `…/ops` as is. */
  op: Op;
  sketches: { id: string; name: string; layers: string[]; entities: number }[];
  folder: { id: string; name: string } | null;
}
export interface DxfImport {
  hash: string;
  file_name: string;
  /** `$ACADVER`, e.g. AC1009 (R12). */
  dxf_version: string | null;
  unit: string;
  /** `assumed`: the file has no unit; millimetres were assumed (and `warnings` says so). */
  unit_source: "file" | "assumed" | "override";
  scale_to_mm: number;
  bbox: { min: [number, number]; max: [number, number]; size: [number, number] } | null;
  /** Imported entities by DXF type. */
  counts: Record<string, number>;
  /** Left out, by DXF type or a reason in brackets ("(paper space)"). */
  skipped: Record<string, number>;
  layers: DxfLayer[];
  /** Ends closer than this share one sketch point. */
  join_tolerance_mm: number;
  approximated: { splines: number; max_deviation_mm: number };
  default_layers: "per_layer" | "single";
  mode: "per_layer" | "single";
  plane: string;
  warnings: string[];
  read_ms: number;
  plan?: DxfImportPlan;
}

// ---------------------------------------------------------------- Platform AI (README "Platform AI")

export type AiRequestSize = "small" | "medium" | "large";

/** What a request of each size costs at most, in coins (for a guest, exactly). */
export type AiPrices = Record<AiRequestSize, number>;

/** What someone has to spend on the platform's AI (`GET /ai/allowance`, `GET /ai/coins`). Absent: they have no coins, and nothing is refused for them. */
export interface AiCoins {
  /** Can be spent now: the smaller of what is left of the period and of today. */
  left: number;
  total: number;
  period: "month" | "day";
  period_left: number;
  resets_at: number;
  /** Today's share of a month; null without one. */
  today_left: number | null;
  today_total: number | null;
  today_resets_at: number | null;
  /** A guest: every request costs exactly its price. */
  fixed: boolean;
  /** On the caller's default model. */
  prices: AiPrices & { picture: number; talk: number };
  /** Guests: what a new account made now has as `left` on its first day (null: its plan has no limit). */
  signup_total?: number | null;
  /** Guests: a new account's coins each day (null: its month has no daily share) and in a month (null: no limit), the free plan's where it starts on a trial. */
  signup_day?: number | null;
  signup_month?: number | null;
}

/** One request, as the one who sent it sees it. */
export interface AiCoinUse {
  request: string;
  at: number;
  size: AiRequestSize;
  price: number;
  used: number;
  refunded: boolean;
  /** `used` is final, unless another step follows. */
  settled: boolean;
}

/** `GET /ai/coins`: the latest 20, newest first; `?request=<id>`: that one. */
export interface AiCoinsResponse {
  coins?: AiCoins;
  recent: AiCoinUse[];
}

/** `POST /ai/coins/refund {request}`: how many coins came back. */
export interface AiRefund {
  request: string;
  returned: number;
  coins?: AiCoins;
}

/** `details` of the 409 when coins do not come back. */
export interface AiRefundRefusal {
  reason: "already" | "late" | "daily" | "monthly";
  /** `daily`: it was others at the same address. */
  shared?: boolean;
  resets_at?: number;
}

/** What the browser is told of its AI allowance: percentages and coins, never dollars. */
export interface AiAllowance {
  tier: "guest" | "free" | "trial" | "paid";
  metered: boolean;
  paused: boolean;
  state: "ok" | "low" | "out";
  month?: { percent: number; resets_at: number };
  day?: { percent: number; resets_at: number };
  site_out?: boolean;
  /** Guests only. */
  messages?: { left: number; total: number; resets_at: number };
  talk?: boolean;
  turnstile_site_key?: string | null;
  coins?: AiCoins;
  /** Why the next request would be refused, however small: what its 402 would say. Absent: it would start. */
  refusal?: AiLimitDetails & { message: string };
}

export interface PlatformModelInfo {
  id: string;
  label: string;
  family: string;
  model: string;
  provider: string;
  provider_label: string;
  free: boolean;
  default: boolean;
  /** On this model; absent for people without coins. */
  prices?: AiPrices;
}

/**
 * `POST /platform/chat`: the `/ai/chat` shape without a key or base URL. Headers: `x-gc-request` (the message's id: all
 * its steps carry it and share one price), `x-gc-size` (AiRequestSize) and `x-gc-price` (the coins the person was shown;
 * a higher price is refused with "quote" first). The answer's `x-gc-quote` is the price. A stream that was cut off ends
 * with `data: {"error":{"message":…}}`.
 */
export interface PlatformChatRequest {
  model: string;
  /** Text, pictures as `data:image/…` and `gc_attachment` parts. A picture or file by its web address is refused (400). */
  messages: unknown[];
  tools?: unknown[];
  temperature?: number;
  stream?: boolean;
  max_tokens?: number;
  vision?: boolean;
  turnstile?: string;
}

export type AiLimitKind = "monthly" | "daily" | "site" | "guest_budget" | "guest_messages" | "guest_talk" | "busy" | "paused" | "model" | "unavailable" | "turnstile" | "coins" | "quote" | "too_long";

/** `details` of a 402 `payment_required` from the platform AI endpoints. */
export interface AiLimitDetails {
  kind: AiLimitKind;
  tier?: string;
  resets_at?: number;
  signup?: boolean;
  site_key?: string | null;
  /** An account could go on with a key of its own. */
  own_key?: boolean;
  /** `guest_messages`: it was others at the same address. */
  shared?: boolean;
  /** `guest_budget`, `monthly`: the coins ran out before they were all spent, because the person's requests cost more than their price. */
  early?: boolean;
  /** `coins`: what the request needs, and what is left. */
  needed?: number;
  left?: number;
  /** `quote`: what carrying on costs, under a new request id. */
  coins?: number;
}

// ---------------------------------------------------------------- ElevenLabs voice (api/eleven.rs)

/** `GET|POST /voice/eleven/usage`: whose key voice goes on, and today's seconds on the platform's. */
export interface ElevenUsage {
  source: "own" | "platform" | "none";
  tier: "paid" | "trial" | "free" | "guest";
  used_s: number;
  budget_s: number;
  remaining_s: number;
  resets_in_s: number;
  own_key?: ElevenOwnKey;
}

/** A user's own ElevenLabs key, as the API shows it (never the secret). */
export interface ElevenOwnKey {
  last4: string;
  created_at: number;
}

/** `POST /voice/eleven/stt-token`. */
export interface ElevenSttToken {
  token: string;
  expires_in_s: number;
  source: "own" | "platform";
  /** Listening already counted (the platform's key); the browser reports the rest. */
  first_listen_s: number;
  remaining_s: number | null;
}

// ---------------------------------------------------------------- physics simulation (sim tab)

export type SimCollisionMode = "mesh" | "box" | "auto";
export type SimUnmatedMode = "auto" | "fixed" | "free";
export type SimPropShape = "box" | "cylinder" | "sphere" | "ramp" | "table";
export type SimActuatorMode = "position" | "velocity" | "torque";
export type SimProgramUnit = "deg" | "mm" | "rad" | "m" | "deg/s" | "mm/s" | "rad/s" | "m/s" | "nm" | "n";

/** Simulation tab `config/main` entry. */
export interface SimConfig {
  /** ID of the linked Assembly tab. */
  assembly_tab: string;
  /** Gravity vector in m/s² (default `[0, 0, -9.81]`). */
  gravity: [number, number, number];
  /** Physics integrator timestep in seconds (default `0.002`, clamped `0.0005..0.02`). */
  timestep: number;
  /** Solver iterations per step (default `50`). */
  iterations: number;
  /** True gives the root link a `<freejoint/>` (auto-true when the assembly has a mobile drive). */
  floating_base: boolean;
  /** Include a ground floor plane at z = 0 (default `true`). */
  floor: boolean;
  /** MuJoCo floor friction `[sliding, torsional, rolling]` (default `[1.0, 0.005, 0.0001]`). */
  floor_friction: [number, number, number];
  /** Default joint damping (N·m·s/rad or N·s/m, default `0.2`). */
  joint_damping: number;
  /** Default joint armature / rotor inertia (kg·m² or kg, default `0.01`). */
  joint_armature: number;
  /** Collision geometry mode: `"mesh"`, `"box"`, or `"auto"` (default `"auto"`). */
  collision_mode: SimCollisionMode;
  /** How disconnected unmated parts are treated: `"auto"` (fixed when > 24 unmated roots, else free), `"fixed"`, or `"free"`. */
  unmated_mode?: SimUnmatedMode;
  /** Default simulation duration in seconds (default `4.0`). */
  duration: number;
}

/** A prop object placed in the simulation scene (`props` collection). */
export interface SimProp {
  id: string;
  name: string;
  shape: SimPropShape;
  /**
   * Full dimensions in mm:
   * - `box` / `ramp` / `table`: `[lx, ly, lz]`
   * - `cylinder`: `[diameter, diameter, height]`
   * - `sphere`: `[diameter, diameter, diameter]`
   */
  size: [number, number, number];
  /** World position in mm (Z-up): center for box/cylinder/sphere; base center (bottom at `pos[2]`) for ramp/table. */
  pos: [number, number, number];
  /** Euler XYZ rotation in degrees (default `[0, 0, 0]`). */
  rot_deg?: [number, number, number];
  /** True adds `<freejoint/>` so the prop falls, slides, and can be pushed or grasped. */
  dynamic: boolean;
  /** Mass in kg for dynamic props (default `0.25`). */
  mass_kg?: number;
  /** MuJoCo friction `[sliding, torsional, rolling]` (default `[0.9, 0.005, 0.0001]`). */
  friction?: [number, number, number];
  /** Hex colour string, e.g. `"#e07a5f"`. */
  color?: string;
}

export interface SimProgramKeyframe {
  /** Time in seconds. */
  t: number;
  /** Target value in `SimProgram.unit` (or canonical SI if `unit` omitted). */
  value: number;
}

export interface SimProgramSine {
  /** Amplitude in `SimProgram.unit` (or canonical SI if `unit` omitted). */
  amp: number;
  /** Frequency in Hz. */
  freq_hz: number;
  /** DC offset in `SimProgram.unit` (default `0`). */
  offset?: number;
  /** Initial phase in degrees (default `0`). */
  phase_deg?: number;
}

/** Joint actuator trajectory/controller entry (`programs` collection). */
export interface SimProgram {
  id: string;
  name: string;
  /** Mate ID or joint name in the linked assembly. */
  joint: string;
  mode: SimActuatorMode;
  /** Unit of `constant`, `keyframes[].value`, and `sine` values; omitted means canonical SI. */
  unit?: SimProgramUnit;
  kp?: number;
  kv?: number;
  force_limit?: number;
  constant?: number;
  keyframes?: SimProgramKeyframe[];
  sine?: SimProgramSine;
}

/** Peak joint metrics collected across a simulation run. */
export interface SimJointPeak {
  joint: string;
  mode: string;
  peak_torque: number;
  peak_speed: number;
  min_pos: number;
  max_pos: number;
  rated_effort?: number;
  saturated: boolean;
}

/** Aggregated contact summary between two geoms during a simulation run. */
export interface SimContactEvent {
  geom_a: string;
  geom_b: string;
  count: number;
  peak_force_n: number;
  first_t: number;
  last_t: number;
}

/** Displacement of a prop from start to end of a simulation run (mm). */
export interface SimPropDisplacement {
  prop: string;
  start_mm: [number, number, number];
  end_mm: [number, number, number];
  delta_mm: [number, number, number];
  max_z_mm: number;
}

/** Base stability and centre-of-mass metrics across a simulation run. */
export interface SimStability {
  max_base_tilt_deg: number;
  tipped_over: boolean;
  min_com_z_mm: number;
  final_com_mm: [number, number, number];
}

export interface SimJointTelemetry {
  pos: number[];
  torque: number[];
}

export interface SimTelemetry {
  t: number[];
  joints: Record<string, SimJointTelemetry>;
  total_contact_force_n: number[];
  com_z_mm: number[];
}

export interface SimFrame {
  /** Timestamp in seconds. */
  t: number;
  /** Body name → `[x, y, z, qw, qx, qy, qz]` (metres, unit quaternion wxyz). */
  bodies: Record<string, [number, number, number, number, number, number, number]>;
}

/** Per-link physics feedback mapping MuJoCo body forces and joint torques back to CAD Components. */
export interface SimLinkFeedback {
  body: string;
  part_studio_tab: string;
  part_id: string;
  part_name: string;
  instance_ids: string[];
  mass_kg: number;
  peak_contact_force_n: number;
  contact_count: number;
  adjacent_joints: {
    joint: string;
    peak_torque: number;
    rated_effort?: number;
    saturated: boolean;
  }[];
  warnings: string[];
}

/** Persisted summary of one completed physics simulation run (`runs` collection). */
export interface SimRunSummary {
  id: string;
  timestamp: number;
  duration: number;
  steps: number;
  diverged: boolean;
  diagnostic?: string;
  joint_peaks: SimJointPeak[];
  contacts: SimContactEvent[];
  prop_displacements: SimPropDisplacement[];
  stability: SimStability;
  /** Joint name → final value in deg (revolute/continuous) or mm (prismatic), ready for `apply_sim_pose`. */
  final_joints: Record<string, number>;
  /** Downsampled (≤ 120 samples) time-series telemetry. */
  telemetry: SimTelemetry;
  /** Optional compact body-pose keyframes for playback and `capture_sim_view`. */
  frames?: SimFrame[];
  /** Deterministic hash of the CAD document inputs (assembly, components, materials, variables) at run time. */
  cad_hash?: string;
  /** Per-link physics feedback keyed by MuJoCo body name. */
  link_feedback?: Record<string, SimLinkFeedback>;
}

/** A connected participant in a live multi-viewer simulation room (`sim_hub.rs`). */
export interface SimParticipant {
  /** WebSocket client connection id. */
  client: number;
  /** User id. */
  id: string;
  name: string;
  color: string;
  /** True when this participant is a Python SDK / external physics bridge. */
  is_bridge: boolean;
  /** Present on spectator entries: whether the participant can request control. */
  can_edit?: boolean;
}

/** Multi-viewer live simulation room role state (`sim_roles` WebSocket message). */
export interface SimRoleState {
  tab: string;
  controller: SimParticipant | null;
  queue: SimParticipant[];
  spectators: SimParticipant[];
  spectator_count: number;
  max_spectators: number;
  bridge_connected: boolean;
}
