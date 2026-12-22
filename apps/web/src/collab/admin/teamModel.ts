/**
 * The Team settings model, free of React: which page the address names,
 * what the audit log's filters ask the server, the words for audit events,
 * who may change whose role (with the reason when not), and the email list
 * an invitation takes. Tested in teamModel.test.ts.
 */

export type OrgRole = "owner" | "admin" | "member" | "guest";

export interface Member {
  user: { id: string; name: string };
  email: string;
  role: OrgRole;
  created_at: number;
  /** Last authenticated request; owners and admins get it (null: not seen since the server began recording). */
  last_active_at?: number | null;
}

export interface AuditEntry {
  id: number;
  actor_id?: string | null;
  actor_name: string | null;
  action: string;
  target_type: string;
  target_id?: string | null;
  details: unknown;
  ip: string | null;
  created_at: number;
}

export const ROLES: { value: OrgRole; label: string; description: string }[] = [
  { value: "owner", label: "Owner", description: "Everything an admin can do, plus making other owners and emptying the trash for good." },
  { value: "admin", label: "Admin", description: "Manages members, teams, single sign-on and the audit log." },
  { value: "member", label: "Member", description: "Creates projects and documents, and works on what is shared with them." },
  { value: "guest", label: "Guest", description: "Sees only what is shared with them; can't create projects." },
];

export const roleLabel = (r: string): string => ROLES.find((x) => x.value === r)?.label ?? humanizeWords(r);

/** "an admin", "a member": the role as it reads in a sentence. */
export const roleInSentence = (r: string): string => {
  const l = roleLabel(r).toLowerCase();
  return /^[aeiou]/.test(l) ? `an ${l}` : `a ${l}`;
};

const humanizeWords = (s: string): string => {
  const t = s.replace(/[._]+/g, " ").trim();
  return t ? t[0].toUpperCase() + t.slice(1) : t;
};

// ---------------------------------------------------------------- routes

export type TeamSection = "members" | "teams" | "security" | "ai" | "provisioning" | "webhooks" | "audit";

export interface TeamRoute {
  section: TeamSection;
  /** `#/team/teams/<id>`: one team's page. */
  teamId?: string;
}

const SECTION_IDS: readonly TeamSection[] = ["members", "teams", "security", "ai", "provisioning", "webhooks", "audit"];

/** The page a `#/team/...` address names; anything unknown is Members. */
export function parseTeamRoute(hash: string): TeamRoute {
  const path = hash.replace(/^#?\/?/, "").split("?")[0];
  const parts = path.split("/").filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  if (parts[0] !== "team") return { section: "members" };
  const section = SECTION_IDS.find((s) => s === parts[1]) ?? "members";
  if (section === "teams" && parts[2]) return { section, teamId: parts[2] };
  return { section };
}

/** The address of a page: `#/team`, `#/team/audit`, `#/team/teams/<id>`. */
export function teamHref(route: TeamRoute): string {
  if (route.section === "teams" && route.teamId) return `#/team/teams/${encodeURIComponent(route.teamId)}`;
  return route.section === "members" ? "#/team" : `#/team/${route.section}`;
}

// ---------------------------------------------------------------- roles

/**
 * Why `me` can't give `target` another role, or null when they can. The
 * server enforces the same rules; saying them first keeps the control honest.
 */
export function roleChangeBlocked(target: Member, me: { id: string; role: OrgRole | undefined }, owners: number): string | null {
  if (me.role !== "owner" && me.role !== "admin") return "Only owners and admins can change roles";
  if (target.user.id === me.id) return "You can't change your own role. Ask another owner or admin";
  if (target.role === "owner" && me.role !== "owner") return "Only owners can change an owner's role";
  if (target.role === "owner" && owners <= 1) return "The organisation needs at least one owner";
  return null;
}

/** The roles `me` may hand out: admins can't make owners. */
export function assignableRoles(myRole: OrgRole | undefined): OrgRole[] {
  return myRole === "owner" ? ["owner", "admin", "member", "guest"] : ["admin", "member", "guest"];
}

/** Why `me` can't hand ownership to `target`, or null. */
export function transferBlocked(target: Member, me: { id: string; role: OrgRole | undefined }): string | null {
  if (me.role !== "owner") return "Only an owner can hand over ownership";
  if (target.user.id === me.id) return "You are already an owner";
  if (target.role === "owner") return `${target.user.name} is already an owner`;
  if (target.role === "guest") return "Make them a member or admin first: guests can't own the organisation";
  return null;
}

// ---------------------------------------------------------------- activity

/**
 * When each member was last active, for people allowed to see it: the
 * server's own record when it keeps one (`last_active_at`, given to owners
 * and admins), else null. Members without a time are left out.
 */
export function lastActiveOf(members: readonly Pick<Member, "user" | "last_active_at">[]): Map<string, number> | null {
  if (!members.some((m) => m.last_active_at !== undefined)) return null;
  const out = new Map<string, number>();
  for (const m of members) if (m.last_active_at != null) out.set(m.user.id, m.last_active_at);
  return out;
}

/** The latest audit event per person: an older server's only record of activity. */
export function lastActiveByActor(entries: readonly Pick<AuditEntry, "actor_id" | "created_at" | "action">[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const e of entries) {
    // A failed sign-in is someone trying an account, not its owner being active.
    if (!e.actor_id || e.action === "login.failed" || e.action === "login.rate_limited") continue;
    const t = out.get(e.actor_id);
    if (t == null || e.created_at > t) out.set(e.actor_id, e.created_at);
  }
  return out;
}

/** Members whose name or email contains every word of `q`, in their order. */
export function filterMembers<M extends Pick<Member, "email"> & { user: { name: string } }>(members: readonly M[], q: string): M[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...members];
  return members.filter((m) => {
    const hay = `${m.user.name} ${m.email}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

// ---------------------------------------------------------------- invitations

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The addresses in pasted text (commas, semicolons, spaces, lines, or "Name <email>"), each once, with the ones that aren't addresses. */
export function parseEmails(text: string): { emails: string[]; bad: string[] } {
  const seen = new Set<string>();
  const emails: string[] = [];
  const bad: string[] = [];
  const record = (candidate: string) => {
    const t = candidate.trim().replace(/^<|>$/g, "");
    if (!t) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    (EMAIL.test(t) ? emails : bad).push(t);
  };
  // Split on commas (outside double quotes), semicolons and newlines first so "Name <email>" stays intact.
  const segments: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (const ch of text) {
    if (ch === '"') {
      inQuotes = !inQuotes;
      cur += ch;
    } else if (!inQuotes && (ch === "," || ch === ";" || ch === "\n" || ch === "\r")) {
      segments.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  segments.push(cur);

  for (const seg of segments) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    const angleRe = /([^<>]*?)<([^<>]+)>/g;
    let lastIndex = 0;
    let matched = false;
    let m: RegExpExecArray | null;
    while ((m = angleRe.exec(trimmed)) !== null) {
      matched = true;
      const lead = m[1].trim();
      if (lead) {
        for (const tok of lead.split(/\s+/)) {
          if (EMAIL.test(tok)) record(tok);
        }
      }
      record(m[2]);
      lastIndex = angleRe.lastIndex;
    }
    const tail = matched ? trimmed.slice(lastIndex).trim() : trimmed;
    if (tail) {
      for (const raw of tail.split(/\s+/)) {
        record(raw);
      }
    }
  }
  return { emails, bad };
}

// ---------------------------------------------------------------- audit log

export type AuditPeriod = "day" | "week" | "month" | "all";

export const PERIODS: { value: AuditPeriod; label: string; ms: number | null }[] = [
  { value: "day", label: "Last 24 hours", ms: 24 * 3600_000 },
  { value: "week", label: "Last 7 days", ms: 7 * 24 * 3600_000 },
  { value: "month", label: "Last 30 days", ms: 30 * 24 * 3600_000 },
  { value: "all", label: "All time", ms: null },
];

export interface AuditFilters {
  action: string;
  actor: string;
  period: AuditPeriod;
}

export const NO_FILTERS: AuditFilters = { action: "", actor: "", period: "all" };

export const filtersActive = (f: AuditFilters): boolean => !!f.action || !!f.actor || f.period !== "all";

/**
 * The audit endpoint's query for these filters: `since` from the period, and
 * `before` (the last id shown) for the next older page. Paging by time could
 * skip events that share a millisecond; ids are unique.
 */
export function auditQuery(f: AuditFilters, opts: { now: number; before?: number; limit?: number; csv?: boolean }): string {
  const q = new URLSearchParams();
  if (f.action) q.set("action", f.action);
  if (f.actor) q.set("actor_id", f.actor);
  const span = PERIODS.find((p) => p.value === f.period)?.ms;
  if (span != null) q.set("since", String(opts.now - span));
  if (opts.before != null) q.set("before", String(opts.before));
  if (opts.csv) q.set("format", "csv");
  else q.set("limit", String(opts.limit ?? 50));
  return q.toString();
}

/** Every event the server records, in words, grouped for the filter. */
export const AUDIT_ACTIONS: { group: string; actions: [string, string][] }[] = [
  {
    group: "Sign-in",
    actions: [
      ["login", "Signed in"],
      ["login.sso", "Signed in with SSO"],
      ["login.failed", "Failed to sign in"],
      ["login.sso.failed", "Failed to sign in with SSO"],
      ["login.sso_required", "Was told to use SSO"],
      ["login.rate_limited", "Was locked out after too many tries"],
      ["logout", "Signed out"],
      ["user.register", "Created an account"],
      ["password_reset.request", "Asked to reset a password"],
      ["password_reset.complete", "Reset a password"],
      ["api_token.create", "Created an API token"],
      ["api_token.revoke", "Revoked an API token"],
      ["login.second_step", "Was asked for a verification code"],
      ["login.2fa_failed", "Entered a wrong verification code"],
      ["2fa.enable", "Turned on two-step verification"],
      ["2fa.replace", "Moved two-step verification to a new app"],
      ["2fa.disable", "Turned off two-step verification"],
      ["2fa.recovery_codes", "Made new recovery codes"],
    ],
  },
  {
    group: "Organisation",
    actions: [
      ["org.create", "Created the organisation"],
      ["org.update", "Renamed the organisation"],
      ["org.invite", "Invited someone"],
      ["org.invite.revoke", "Revoked an invitation"],
      ["org.member.role", "Changed a role"],
      ["org.member.remove", "Removed a member"],
      ["org.require_2fa", "Changed the two-step verification rule"],
      ["webhook.create", "Added a webhook"],
      ["webhook.update", "Changed a webhook"],
      ["webhook.delete", "Deleted a webhook"],
      ["webhook.rotate_secret", "Rotated a webhook secret"],
      ["webhook.redeliver", "Resent a webhook delivery"],
      ["team.create", "Created a team"],
      ["team.update", "Changed a team"],
      ["team.delete", "Deleted a team"],
      ["team.member.add", "Added someone to a team"],
      ["team.member.remove", "Removed someone from a team"],
    ],
  },
  {
    group: "Sharing and export",
    actions: [
      ["permission.set", "Shared"],
      ["permission.remove", "Removed access"],
      ["share_link.create", "Created a view-only link"],
      ["share_link.revoke", "Revoked a view-only link"],
      ["export", "Exported"],
      ["export.denied", "Was refused an export"],
    ],
  },
  {
    group: "Documents",
    actions: [
      ["project.create", "Created a project"],
      ["project.delete", "Deleted a project"],
      ["document.create", "Created a document"],
      ["document.duplicate", "Duplicated a document"],
      ["document.rename", "Renamed a document"],
      ["document.move", "Moved a document"],
      ["document.trash", "Moved a document to the trash"],
      ["document.restore", "Restored a document"],
      ["document.purge", "Deleted a document for good"],
      ["branch.create", "Created a branch"],
      ["branch.rename", "Renamed a branch"],
      ["branch.protect", "Changed a branch's protection"],
      ["branch.delete", "Deleted a branch"],
      ["version.create", "Saved a version"],
      ["merge", "Merged a branch"],
      ["review.create", "Requested a review"],
      ["review.approve", "Approved a review"],
      ["review.request_changes", "Requested changes"],
      ["review.status", "Closed or reopened a review"],
      ["release.create", "Created a release"],
      ["release.approve", "Approved a release"],
      ["release.reject", "Rejected a release"],
      ["release.release", "Released"],
      ["release.obsolete", "Made a release obsolete"],
    ],
  },
  {
    group: "Identity",
    actions: [
      ["sso.update", "Changed single sign-on"],
      ["sso.delete", "Turned off single sign-on"],
      ["scim_token.create", "Created a provisioning token"],
      ["scim_token.revoke", "Revoked a provisioning token"],
      ["scim.user.create", "Provisioned a person"],
      ["scim.user.update", "Updated a provisioned person"],
      ["scim.user.deactivate", "Deactivated a person"],
      ["scim.user.reactivate", "Reactivated a person"],
      ["scim.user.delete", "Deprovisioned a person"],
      ["scim.group.create", "Provisioned a team"],
      ["scim.group.update", "Updated a provisioned team"],
      ["scim.group.delete", "Deprovisioned a team"],
    ],
  },
];

const ACTION_TEXT = new Map(AUDIT_ACTIONS.flatMap((g) => g.actions));

export const actionText = (a: string): string => ACTION_TEXT.get(a) ?? humanizeWords(a);

/** What an event was about, in words: a name, an email or a format from its details, else the kind of thing. */
export function detailText(e: Pick<AuditEntry, "details" | "target_type"> & { target_id?: string | null }, names?: ReadonlyMap<string, string>): string {
  const d = (e.details && typeof e.details === "object" ? e.details : {}) as Record<string, unknown>;
  // Team and member events carry only ids; the page knows their names.
  const known = (e.target_id && names?.get(e.target_id)) || (typeof d.user_id === "string" && names?.get(d.user_id));
  if (known) {
    const who = typeof d.user_id === "string" && d.user_id !== e.target_id ? names?.get(d.user_id) : undefined;
    return who ? `${who} · ${names?.get(e.target_id ?? "") ?? ""}`.replace(/ · $/, "") : known;
  }
  const name = ["name", "document_name", "email", "title", "format", "url", "role"].map((k) => d[k]).find((v): v is string => typeof v === "string" && !!v);
  if (name) return d.role && name !== d.role && typeof d.role === "string" ? `${name} · ${roleLabel(d.role)}` : name;
  return e.target_type ? humanizeWords(e.target_type) : "";
}

/** Who did it: provisioning and failed sign-ins have no account behind them. */
export const actorText = (e: Pick<AuditEntry, "actor_name" | "action">): string =>
  e.actor_name ?? (e.action.startsWith("scim") ? "Identity provider" : e.action.startsWith("login") ? "Unknown account" : "System");

// ---------------------------------------------------------------- teams

export interface Team {
  id: string;
  name: string;
  parent_team_id?: string | null;
  member_count?: number;
  created_at?: number;
}

/** Teams in tree order (each after its parent), with their depth. A missing parent counts as top level. */
export function teamTree(teams: readonly Team[]): { team: Team; depth: number }[] {
  const ids = new Set(teams.map((t) => t.id));
  const kids = new Map<string | null, Team[]>();
  for (const t of teams) {
    const p = t.parent_team_id && ids.has(t.parent_team_id) ? t.parent_team_id : null;
    kids.set(p, [...(kids.get(p) ?? []), t]);
  }
  const out: { team: Team; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (p: string | null, depth: number) => {
    for (const t of [...(kids.get(p) ?? [])].sort((a, b) => a.name.localeCompare(b.name))) {
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      out.push({ team: t, depth });
      walk(t.id, depth + 1);
    }
  };
  walk(null, 0);
  // A cycle the server should have refused still lists its teams.
  for (const t of teams) if (!seen.has(t.id)) out.push({ team: t, depth: 0 });
  return out;
}

/** A team and every team under it: none of them can become its parent. */
export function descendantsOf(teams: readonly Team[], id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const t of teams) {
      if (t.parent_team_id && out.has(t.parent_team_id) && !out.has(t.id)) {
        out.add(t.id);
        grew = true;
      }
    }
  }
  return out;
}
