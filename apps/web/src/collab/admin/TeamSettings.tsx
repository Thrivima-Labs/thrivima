/**
 * Team settings (plan 4.10 task 12, CO-13, CO-19): a section list on the
 * left and one page per section on the right, each with its own address so
 * it can be linked, reloaded and reached with Back:
 *
 *   #/team                 Members and pending invitations
 *   #/team/teams[/<id>]    Teams, and one team's page
 *   #/team/security        Single sign-on            (owners and admins)
 *   #/team/provisioning    SCIM tokens               (owners and admins)
 *   #/team/audit           Audit log                 (owners and admins)
 *
 * The organisation's members, invitations and teams load here once and are
 * shared by the pages; every action is also a command (UX-D) while the page
 * is open, so the palette and agents reach them by id.
 */
import { cloud } from "../../cloud/registry";
import { phrase } from "../../i18n";
import { Crown, Download, Link2, ListTree, Lock, MailX, Plus, ScrollText, Send, ShieldCheck, Trash2, UserMinus, UserPlus, Users, UsersRound, Webhook as WebhookIcon } from "lucide-react";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api/http";
import type { Me } from "../../api/types";
import type { OrgCloudTab } from "../../cloud/types";
import { Avatar, type Command, confirmDialog, EmptyState, friendlyError, type IconComponent, plural, toast, useCommands } from "../../ui";
import { RowSkeletons } from "../bits";
import type { CommandParams } from "../commands";
import { copyText } from "../copy";
import { cx } from "../cx";
import { presenceColor } from "../format";
import { OrgTwoFactor } from "./OrgTwoFactor";
import { WebhooksPage } from "./Webhooks";
import { AuditPage, exportAuditCsv } from "./AuditLog";
import { type Invite, type InviteResult, MembersPage } from "./Members";
import { PageHead, signUpLink } from "./parts";
import { TeamDetail, type TeamActions, TeamsPage } from "./Teams";
import { lastActiveByActor, lastActiveOf, type AuditEntry, type Member, type OrgRole, parseTeamRoute, roleInSentence, type Team, type TeamRoute, type TeamSection, teamHref } from "./teamModel";

type TeamCommand = Command & { description: string; params?: CommandParams };

const ENTERPRISE_TABS: readonly OrgCloudTab[] = cloud.orgEnterpriseTabs ?? [];
const SECURITY_CLOUD_TAB = ENTERPRISE_TABS.find((t) => t.id === "security");
const EXTRA_SECTIONS = ENTERPRISE_TABS.filter((t) => t.id !== "security");

const SECTIONS: { id: TeamSection; label: string; icon: IconComponent; admin: boolean; cloudTab?: OrgCloudTab }[] = [
  { id: "members", label: "Members", icon: Users, admin: false },
  { id: "teams", label: "Teams", icon: UsersRound, admin: false },
  { id: "security", label: SECURITY_CLOUD_TAB?.label ?? "Security", icon: SECURITY_CLOUD_TAB?.icon ?? ShieldCheck, admin: true },
  ...EXTRA_SECTIONS.filter((t) => (t.insertBefore ?? "webhooks") === "webhooks").map((t) => ({
    id: t.id as TeamSection,
    label: t.label,
    icon: t.icon,
    admin: t.admin,
    cloudTab: t,
  })),
  { id: "webhooks", label: "Webhooks", icon: WebhookIcon, admin: true },
  ...EXTRA_SECTIONS.filter((t) => t.insertBefore === "audit").map((t) => ({
    id: t.id as TeamSection,
    label: t.label,
    icon: t.icon,
    admin: t.admin,
    cloudTab: t,
  })),
  { id: "audit", label: "Audit log", icon: ScrollText, admin: true },
];

/** The page the address names, following Back and Forward. */
function useTeamRoute(): TeamRoute {
  const [route, setRoute] = useState(() => parseTeamRoute(location.hash));
  useEffect(() => {
    const on = () => setRoute(parseTeamRoute(location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

const go = (r: TeamRoute) => {
  location.hash = teamHref(r);
};

export default function TeamSettings({ me }: { me: Me }) {
  const org = me.orgs[0];
  const route = useTeamRoute();
  const [members, setMembers] = useState<Member[] | null>(null);
  const [invites, setInvites] = useState<Invite[]>([]);
  const [teams, setTeams] = useState<Team[] | null>(null);
  const [auditActivity, setAuditActivity] = useState<Map<string, number> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [teamRefresh, setTeamRefresh] = useState(0);
  const [serverCanEmail, setServerCanEmail] = useState<boolean | null>(null);
  // My role from the member list once it loads: it changes when I hand over ownership.
  const myRole = (members?.find((m) => m.user.id === me.user.id)?.role ?? (org?.role as OrgRole | undefined)) as OrgRole | undefined;
  const admin = myRole === "owner" || myRole === "admin";

  const load = useCallback(async () => {
    if (!org) return;
    try {
      const [m, t, i] = await Promise.all([
        api<Member[]>("GET", `/orgs/${org.id}/members`),
        api<Team[]>("GET", `/orgs/${org.id}/teams`),
        admin ? api<Invite[]>("GET", `/orgs/${org.id}/invites`).catch(() => []) : Promise.resolve([] as Invite[]),
      ]);
      setMembers(m);
      setTeams(t);
      setInvites(i);
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
      setMembers((x) => x ?? []);
      setTeams((x) => x ?? []);
    }
  }, [org, admin]);
  useEffect(() => {
    void load();
  }, [load]);
  // "Last active" comes with the member list (owners and admins only). A server
  // from before it kept that has only the audit log to go by.
  const recorded = useMemo(() => (members ? lastActiveOf(members) : null), [members]);
  const olderServer = !!members?.length && !recorded;
  useEffect(() => {
    if (!org || !admin || !olderServer) {
      setAuditActivity(null);
      return;
    }
    api<AuditEntry[]>("GET", `/orgs/${org.id}/audit?limit=500`).then(
      (rows) => setAuditActivity(lastActiveByActor(rows)),
      () => setAuditActivity(null),
    );
  }, [org, admin, olderServer]);
  const lastActive = admin ? (recorded ?? auditActivity) : null;

  const nameOf = useCallback((id: string) => members?.find((x) => x.user.id === id)?.user.name, [members]);

  // ---------------------------------------------------------------- member actions
  const setRole = useCallback(
    async (userId: string, role: OrgRole) => {
      if (!org) return;
      try {
        await api("PATCH", `/orgs/${org.id}/members/${encodeURIComponent(userId)}`, { role });
        toast({ title: `${nameOf(userId) ?? "The member"} is ${roleInSentence(role)} now`, tone: "success" });
        void load();
      } catch (e) {
        toast({ title: "Couldn't change the role", description: friendlyError(e), tone: "danger" });
      }
    },
    [org, nameOf, load],
  );
  const remove = useCallback(
    async (userId: string) => {
      if (!org) return;
      const name = nameOf(userId) ?? "this member";
      const self = userId === me.user.id;
      const ok = await confirmDialog({
        title: self ? `Leave ${org.name}?` : `Remove ${name} from ${org.name}?`,
        description: self ? "You lose access to its projects and documents. An owner or admin can invite you again." : `${name} loses access to the organisation's projects and documents, and leaves its teams. Invite them again to undo this.`,
        confirmLabel: self ? "Leave organisation" : "Remove member",
        destructive: true,
      });
      if (!ok) return;
      try {
        await api("DELETE", `/orgs/${org.id}/members/${encodeURIComponent(userId)}`);
        toast({ title: self ? `You left ${org.name}` : `Removed ${name}` });
        if (self) location.hash = "#/";
        else void load();
      } catch (e) {
        toast({ title: self ? "Couldn't leave the organisation" : "Couldn't remove the member", description: friendlyError(e), tone: "danger" });
      }
    },
    [org, nameOf, me.user.id, load],
  );
  const transfer = useCallback(
    async (userId: string) => {
      if (!org) return;
      const name = nameOf(userId) ?? "them";
      const ok = await confirmDialog({
        title: `Make ${name} the owner of ${org.name}?`,
        description: `${name} becomes an owner and you become an admin. Only an owner can make you an owner again.`,
        confirmLabel: "Transfer ownership",
        destructive: true,
      });
      if (!ok) return;
      try {
        await api("PATCH", `/orgs/${org.id}/members/${encodeURIComponent(userId)}`, { role: "owner" });
        await api("PATCH", `/orgs/${org.id}/members/${encodeURIComponent(me.user.id)}`, { role: "admin" });
        toast({ title: `${name} owns ${org.name} now`, description: "You are an admin.", tone: "success" });
      } catch (e) {
        toast({ title: "Couldn't transfer ownership", description: friendlyError(e), tone: "danger" });
      }
      void load();
    },
    [org, nameOf, me.user.id, load],
  );
  const revokeInvite = useCallback(
    async (id: string) => {
      if (!org) return;
      const inv = invites.find((x) => x.id === id);
      const ok = await confirmDialog({
        title: `Revoke the invitation${inv ? ` to ${inv.email}` : ""}?`,
        description: "Signing up with that address no longer adds them to the organisation. You can invite them again.",
        confirmLabel: "Revoke invitation",
        destructive: true,
      });
      if (!ok) return;
      try {
        await api("DELETE", `/orgs/${org.id}/invites/${encodeURIComponent(id)}`);
        toast({ title: "Invitation revoked" });
        void load();
      } catch (e) {
        toast({ title: "Couldn't revoke the invitation", description: friendlyError(e), tone: "danger" });
      }
    },
    [org, invites, load],
  );
  const resendInvite = useCallback(
    async (id: string) => {
      if (!org) return;
      try {
        const r = await api<{ invite: Invite; emailed: boolean }>("POST", `/orgs/${org.id}/invites/${encodeURIComponent(id)}/resend`, {});
        setServerCanEmail(r.emailed);
        if (r.emailed) {
          toast({ title: `Invitation emailed to ${r.invite.email}`, tone: "success" });
        } else {
          // No mail server: the link is the invitation, so hand it over.
          const link = r.invite.signup_url ?? signUpLink();
          const copied = await navigator.clipboard.writeText(link).then(() => true, () => false);
          toast(
            copied
              ? { title: "Sign-up link copied", description: `This server doesn't send email. Send the link to ${r.invite.email}: it opens sign-up with their address filled in.`, tone: "success" }
              : { title: "This server doesn't send email", description: `Send this sign-up link to ${r.invite.email}: ${link}`, tone: "neutral" },
          );
        }
        void load();
      } catch (e) {
        toast({ title: "Couldn't resend the invitation", description: friendlyError(e, { 429: "It was sent a few times just now. Try again in a few minutes." }), tone: "danger" });
      }
    },
    [org, load],
  );
  const invite = useCallback(
    async (emails: string[], role: OrgRole): Promise<InviteResult> => {
      if (!org) return { added: 0, pending: 0, failed: [] };
      const results = await Promise.allSettled(emails.map((email) => api<{ status: "added" | "pending"; emailed?: boolean; invite?: Invite }>("POST", `/orgs/${org.id}/invites`, { email, role })));
      const failed = results.flatMap((r, i) => (r.status === "rejected" ? [{ email: emails[i], error: friendlyError(r.reason, { 403: "You can't invite people with that role." }) }] : []));
      const done = results.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
      const added = done.filter((r) => r.status === "added").length;
      const waiting = done.filter((r) => r.status === "pending");
      const pending = waiting.length;
      const emailed = waiting.filter((r) => r.emailed).length;
      if (waiting.some((r) => typeof r.emailed === "boolean")) {
        setServerCanEmail(waiting.some((r) => r.emailed));
      }
      void load();
      if (added || pending) {
        // One invitation's own link fills in the address; for several, the plain sign-up page.
        const link = pending === 1 ? (waiting[0].invite?.signup_url ?? signUpLink()) : signUpLink();
        toast({
          title: [added && `${plural(added, "person", "people")} added`, pending && `${plural(pending, "invitation", "invitations")} waiting`].filter(Boolean).join(", "),
          description: !pending ? undefined : emailed === pending ? "We emailed them. They join when they sign up with that address." : "They join when they sign up with that address. Send them the sign-up link.",
          tone: "success",
          action: pending && emailed < pending ? { label: "Copy link", run: () => void copyText(link, "Sign-up link") } : undefined,
        });
      }
      return { added, pending, failed };
    },
    [org, load],
  );

  // ---------------------------------------------------------------- team actions
  const teamName = useCallback((id: string) => teams?.find((t) => t.id === id)?.name ?? "the team", [teams]);
  const teamActions = useMemo<TeamActions>(
    () => ({
      create: async (name) => {
        if (!org) return;
        const t = await api<Team>("POST", `/orgs/${org.id}/teams`, { name });
        await load();
        toast({ title: `Created team ${name}`, tone: "success", action: { label: "Open", run: () => go({ section: "teams", teamId: t.id }) } });
      },
      rename: async (id, name) => {
        try {
          await api("PATCH", `/teams/${encodeURIComponent(id)}`, { name });
          toast({ title: `Renamed the team to ${name}`, tone: "success" });
          setTeamRefresh((n) => n + 1);
        } catch (e) {
          toast({ title: "Couldn't rename the team", description: friendlyError(e), tone: "danger" });
        }
        void load();
      },
      setParent: async (id, parent) => {
        await api("PATCH", `/teams/${encodeURIComponent(id)}`, { parent_team_id: parent });
        toast({ title: parent ? `${teamName(id)} is inside ${teamName(parent)} now` : `${teamName(id)} is a top-level team now`, tone: "success" });
        setTeamRefresh((n) => n + 1);
        void load();
      },
      addMember: async (id, userId) => {
        try {
          await api("POST", `/teams/${encodeURIComponent(id)}/members`, { user_id: userId });
          toast({ title: `Added ${nameOf(userId) ?? "them"} to ${teamName(id)}`, tone: "success" });
          setTeamRefresh((n) => n + 1);
        } catch (e) {
          toast({ title: "Couldn't add the member", description: friendlyError(e), tone: "danger" });
        }
        void load();
      },
      removeMember: async (id, userId) => {
        try {
          await api("DELETE", `/teams/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`);
          setTeamRefresh((n) => n + 1);
          // Taking someone out of a team is easy to undo, so it doesn't ask first.
          toast({
            title: `Removed ${nameOf(userId) ?? "them"} from ${teamName(id)}`,
            action: {
              label: "Undo",
              run: () =>
                void api("POST", `/teams/${encodeURIComponent(id)}/members`, { user_id: userId }).then(
                  () => {
                    setTeamRefresh((n) => n + 1);
                    void load();
                  },
                  (e) => toast({ title: "Couldn't add them back", description: friendlyError(e), tone: "danger" }),
                ),
            },
            duration: 6000,
          });
        } catch (e) {
          toast({ title: "Couldn't remove the member", description: friendlyError(e), tone: "danger" });
        }
        void load();
      },
      remove: async (id) => {
        const name = teamName(id);
        const ok = await confirmDialog({
          title: `Delete the team ${name}?`,
          description: "Its access to projects and documents is removed with it; its members stay in the organisation. This can't be undone.",
          confirmLabel: "Delete team",
          destructive: true,
        });
        if (!ok) return false;
        try {
          await api("DELETE", `/teams/${encodeURIComponent(id)}`);
          toast({ title: `Deleted the team ${name}` });
          if (parseTeamRoute(location.hash).teamId === id) go({ section: "teams" });
          void load();
          return true;
        } catch (e) {
          toast({ title: "Couldn't delete the team", description: friendlyError(e), tone: "danger" });
          return false;
        }
      },
    }),
    [org, load, nameOf, teamName],
  );

  // ---------------------------------------------------------------- commands (UX-D)
  const commands = useMemo((): TeamCommand[] => {
    if (!org) return [];
    const onlyAdmins = (what: string) => () => (admin ? null : `Only owners and admins can ${what}`);
    const str = (a: unknown, k: string) => {
      const v = (a as Record<string, unknown> | undefined)?.[k];
      return typeof v === "string" && v ? v : undefined;
    };
    return [
      {
        id: "team.openSection",
        label: "Open a Team settings page",
        group: "navigate",
        icon: ListTree,
        description: "Shows Members, Teams, Security & SSO, Provisioning or the Audit log.",
        params: { type: "object", properties: { section: { type: "string", enum: SECTIONS.map((s) => s.id) } }, required: ["section"] },
        run: (a) => {
          const s = SECTIONS.find((x) => x.id === str(a, "section"));
          if (s) go({ section: s.id });
        },
      },
      {
        id: "team.invite",
        label: "Invite people to the organisation",
        group: "settings",
        icon: UserPlus,
        description: "Invites people by email; existing accounts join at once, others when they sign up with that address.",
        params: { type: "object", properties: { emails: { type: "array", items: { type: "string", format: "email" } }, role: { type: "string", enum: ["admin", "member", "guest"], default: "member" } }, required: [] },
        enabled: () => admin,
        disabledReason: onlyAdmins("invite people"),
        run: (a) => {
          const emails = (a as { emails?: unknown })?.emails;
          const role = (str(a, "role") ?? "member") as OrgRole;
          if (Array.isArray(emails) && emails.length) {
            void invite(emails.filter((x): x is string => typeof x === "string"), role).then((r) => {
              if (r.failed.length) toast({ title: plural(r.failed.length, "invitation failed", "invitations failed"), description: r.failed.map((f) => `${f.email}: ${f.error}`).join(" "), tone: "danger" });
            });
          } else {
            go({ section: "members" });
            setInviting(true);
          }
        },
      },
      {
        id: "team.copySignupLink",
        label: "Copy the sign-up link",
        group: "settings",
        icon: Link2,
        description: "Copies the address where invited people sign up. Each pending invitation also has its own link, with the address filled in.",
        run: () => void copyText(signUpLink(), "Sign-up link"),
      },
      {
        id: "team.setRole",
        label: "Change a member's role",
        group: "settings",
        icon: ShieldCheck,
        description: "Makes a member an owner, admin, member or guest of the organisation.",
        params: { type: "object", properties: { userId: { type: "string", format: "id" }, role: { type: "string", enum: ["owner", "admin", "member", "guest"] } }, required: ["userId", "role"] },
        enabled: () => admin,
        disabledReason: onlyAdmins("change roles"),
        run: (a) => {
          const userId = str(a, "userId");
          const role = str(a, "role") as OrgRole | undefined;
          if (userId && role) void setRole(userId, role);
        },
      },
      {
        id: "team.transferOwnership",
        label: "Transfer ownership",
        group: "settings",
        icon: Crown,
        description: "Makes another member an owner and you an admin, after asking.",
        params: { type: "object", properties: { userId: { type: "string", format: "id" } }, required: ["userId"] },
        enabled: () => myRole === "owner",
        disabledReason: () => (myRole === "owner" ? null : "Only an owner can hand over ownership"),
        run: (a) => {
          const userId = str(a, "userId");
          if (userId) void transfer(userId);
        },
      },
      {
        id: "team.removeMember",
        label: "Remove a member",
        group: "settings",
        icon: UserMinus,
        description: "Removes someone from the organisation after asking.",
        params: { type: "object", properties: { userId: { type: "string", format: "id" } }, required: ["userId"] },
        enabled: () => admin,
        disabledReason: onlyAdmins("remove members"),
        run: (a) => {
          const userId = str(a, "userId");
          if (userId) void remove(userId);
        },
      },
      {
        id: "team.resendInvite",
        label: "Resend an invitation",
        group: "settings",
        icon: Send,
        description: "Emails a pending invitation again; without a mail server, copies its sign-up link to send yourself.",
        params: { type: "object", properties: { inviteId: { type: "string", format: "id" } }, required: ["inviteId"] },
        enabled: () => admin,
        disabledReason: onlyAdmins("resend invitations"),
        run: (a) => {
          const inviteId = str(a, "inviteId");
          if (inviteId) void resendInvite(inviteId);
        },
      },
      {
        id: "team.revokeInvite",
        label: "Revoke an invitation",
        group: "settings",
        icon: MailX,
        description: "Revokes a pending invitation after asking.",
        params: { type: "object", properties: { inviteId: { type: "string", format: "id" } }, required: ["inviteId"] },
        enabled: () => admin,
        disabledReason: onlyAdmins("revoke invitations"),
        run: (a) => {
          const inviteId = str(a, "inviteId");
          if (inviteId) void revokeInvite(inviteId);
        },
      },
      {
        id: "team.createTeam",
        label: "Create a team",
        group: "settings",
        icon: Plus,
        description: "Creates a team in the organisation, to share projects and documents with its members together.",
        params: { type: "object", properties: { name: { type: "string" } }, required: [] },
        enabled: () => admin,
        disabledReason: onlyAdmins("create teams"),
        run: (a) => {
          const name = str(a, "name")?.trim();
          if (name) void teamActions.create(name).catch((e) => toast({ title: "Couldn't create the team", description: friendlyError(e), tone: "danger" }));
          else {
            go({ section: "teams" });
            requestAnimationFrame(() => document.getElementById("ad-new-team")?.click());
          }
        },
      },
      {
        id: "team.addToTeam",
        label: "Add a member to a team",
        group: "settings",
        icon: UserPlus,
        description: "Adds an organisation member to a team.",
        params: { type: "object", properties: { teamId: { type: "string", format: "id" }, userId: { type: "string", format: "id" } }, required: ["teamId", "userId"] },
        enabled: () => admin,
        disabledReason: onlyAdmins("change teams"),
        run: (a) => {
          const teamId = str(a, "teamId");
          const userId = str(a, "userId");
          if (teamId && userId) void teamActions.addMember(teamId, userId);
        },
      },
      {
        id: "team.removeFromTeam",
        label: "Remove a member from a team",
        group: "settings",
        icon: UserMinus,
        description: "Takes someone out of a team; they stay in the organisation.",
        params: { type: "object", properties: { teamId: { type: "string", format: "id" }, userId: { type: "string", format: "id" } }, required: ["teamId", "userId"] },
        enabled: () => admin,
        disabledReason: onlyAdmins("change teams"),
        run: (a) => {
          const teamId = str(a, "teamId");
          const userId = str(a, "userId");
          if (teamId && userId) void teamActions.removeMember(teamId, userId);
        },
      },
      {
        id: "team.deleteTeam",
        label: "Delete a team",
        group: "settings",
        icon: Trash2,
        danger: true,
        description: "Deletes a team and its access to projects and documents, after asking.",
        params: { type: "object", properties: { teamId: { type: "string", format: "id" } }, required: ["teamId"] },
        enabled: () => admin,
        disabledReason: onlyAdmins("delete teams"),
        run: (a) => {
          const teamId = str(a, "teamId") ?? parseTeamRoute(location.hash).teamId;
          if (teamId) void teamActions.remove(teamId);
        },
      },
      {
        id: "team.exportAudit",
        label: "Export the audit log",
        group: "settings",
        icon: Download,
        description: "Downloads the organisation's audit log as a CSV file.",
        enabled: () => admin,
        disabledReason: onlyAdmins("read the audit log"),
        run: () => exportAuditCsv(org),
      },
    ];
  }, [org, admin, myRole, invite, setRole, transfer, remove, resendInvite, revokeInvite, teamActions]);
  useCommands("app", commands, [commands]);

  // ---------------------------------------------------------------- navigation
  const mainRef = useRef<HTMLElement>(null);
  const headRef = useRef<HTMLHeadingElement>(null);
  const routeKey = `${route.section}/${route.teamId ?? ""}`;
  const first = useRef(true);
  // A new page starts at its top, and its heading takes focus so the move is announced (not on first load).
  useLayoutEffect(() => {
    mainRef.current?.scrollTo({ top: 0 });
    if (first.current) {
      first.current = false;
      return;
    }
    headRef.current?.focus({ preventScroll: true });
  }, [routeKey]);

  if (!org) {
    return (
      <div className="ad-body">
        <main className="ad-main">
          <EmptyState icon={Users} title={phrase("You are not in an organisation")} description="Ask an owner to invite you, or work on documents of your own from Documents." primary={{ label: "Go to Documents", icon: Users, onClick: () => (location.hash = "#/") }} />
        </main>
      </div>
    );
  }

  const section = SECTIONS.find((s) => s.id === route.section) ?? SECTIONS[0];
  const blocked = section.admin && !admin;
  let page;
  if (blocked) {
    page = (
      <>
        <PageHead ref={headRef} title={section.label} />
        <EmptyState icon={Lock} title={phrase("Only owners and admins can see this page")} description={`You are ${roleInSentence(myRole ?? "member")} of ${org.name}.`} primary={{ label: "Go to Members", icon: Users, onClick: () => go({ section: "members" }) }} />
      </>
    );
  } else if (section.id === "members") {
    page = <MembersPage orgName={org.name} meId={me.user.id} myRole={myRole} members={members} invites={invites} lastActive={lastActive} headRef={headRef} inviting={inviting} setInviting={setInviting} serverCanEmail={serverCanEmail} actions={{ setRole: (u, r) => void setRole(u, r), remove: (u) => void remove(u), transfer: (u) => void transfer(u), resendInvite: (i) => resendInvite(i), revokeInvite: (i) => void revokeInvite(i), invite }} />;
  } else if (section.id === "teams") {
    page = route.teamId ? (
      <TeamDetail key={route.teamId} teamId={route.teamId} teams={teams} members={members} admin={admin} actions={teamActions} headRef={headRef} refreshKey={teamRefresh} />
    ) : (
      <TeamsPage teams={teams} admin={admin} actions={teamActions} headRef={headRef} />
    );
  } else if (section.id === "security") {
    const SecurityCloud = SECURITY_CLOUD_TAB?.Component;
    page = (
      <>
        <PageHead
          ref={headRef}
          title={phrase(section.label)}
          description={SECURITY_CLOUD_TAB?.description ?? "Require two-step verification for everyone in the organisation."}
        />
        <section id="ad-2fa" className="ad-section" aria-label={phrase("Two-step verification")}>
          <OrgTwoFactor orgId={org.id} orgName={org.name} />
        </section>
        {SecurityCloud && (
          <Suspense fallback={<RowSkeletons n={3} />}>
            <SecurityCloud orgId={org.id} headRef={headRef} />
          </Suspense>
        )}
      </>
    );
  } else if (section.cloudTab) {
    const CloudTab = section.cloudTab.Component;
    page = (
      <Suspense fallback={<RowSkeletons n={3} />}>
        <CloudTab orgId={org.id} headRef={headRef} />
      </Suspense>
    );
  } else if (section.id === "webhooks") {
    page = <WebhooksPage orgId={org.id} headRef={headRef} />;
  } else {
    page = <AuditPage org={org} members={members} teams={teams} headRef={headRef} />;
  }

  return (
    <div className="ad-body">
      <nav className="ad-nav" aria-label={phrase("Team settings")}>
        <div className="ad-nav-org">
          <Avatar name={org.name} size={32} color={presenceColor(org.id)} />
          <span className="ad-nav-org-text">
            <span className="ad-nav-org-name">{org.name}</span>
            <span className="ad-nav-org-meta">{myRole ? `You are ${roleInSentence(myRole)}` : ""}</span>
          </span>
        </div>
        <ul className="ad-nav-list">
          {SECTIONS.filter((s) => admin || !s.admin).map((s) => {
            const current = s.id === section.id;
            const count = s.id === "members" ? members?.length : s.id === "teams" ? teams?.length : undefined;
            return (
              <li key={s.id}>
                <a href={teamHref({ section: s.id })} className={cx("ad-nav-link", current && "is-current")} aria-current={current ? "page" : undefined} data-section={s.id}>
                  <s.icon size={16} aria-hidden="true" />
                  <span className="ad-nav-label">{s.label}</span>
                  {count != null && (
                    <span className="ad-nav-count num" aria-label={s.id === "members" ? plural(count, "member", "members") : plural(count, "team", "teams")}>
                      {count}
                    </span>
                  )}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      <main className="ad-main dash-main" ref={mainRef} data-section={route.section}>
        {error && (
          <p className="co-error" role="alert">
            {error}
          </p>
        )}
        {page}
      </main>
    </div>
  );
}
