/**
 * Members and pending invitations (plan 4.10 task 12, CO-13). Each member
 * has an avatar, name and email, a role menu (or the reason it can't
 * change), when they were last active and joined, and a "…" menu that a
 * right-click or Shift+F10 also opens (UX-B). Invitations wait until the
 * person signs up with the invited address. A server with a mail server
 * emails them, and Resend emails them again; without one, Resend copies the
 * invitation's sign-up link (address filled in) for the admin to send.
 */
import { phrase } from "../../i18n";
import { ChevronDown, Crown, Copy, Ellipsis, Link2, Mail, MailX, Search, Send, ShieldCheck, UserMinus, UserPlus, Users, X } from "lucide-react";
import { type FormEvent, type ReactNode, type Ref, useMemo, useState } from "react";
import {
  Badge, Button, Dialog, EmptyState, Field, IconButton, Input, Menu, type MenuItem, plural, Select, Table, Textarea, Tooltip,
} from "../../ui";
import { RelTime, RowSkeletons } from "../bits";
import { copyText } from "../commands";
import { rowMenu } from "../rowMenu";
import { PageHead, PersonCell, signUpLink, unless } from "./parts";
import { assignableRoles, filterMembers, type Member, type OrgRole, parseEmails, roleChangeBlocked, roleLabel, ROLES, transferBlocked } from "./teamModel";

export interface Invite {
  id: string;
  email: string;
  role: OrgRole;
  invited_by?: string;
  created_at: number;
  /** When it was last emailed; null when the server sends no email. */
  sent_at?: number | null;
  /** Sign-up with the address filled in (the server builds it from its public URL). */
  signup_url?: string;
}

/** What inviting several addresses did: who joined, who is pending, and each address that failed with why. */
export interface InviteResult {
  added: number;
  pending: number;
  failed: { email: string; error: string }[];
}

export interface MemberActions {
  setRole: (userId: string, role: OrgRole) => void;
  remove: (userId: string) => void;
  transfer: (userId: string) => void;
  /** Emails the invitation again, or copies its link when the server sends no email. */
  resendInvite: (id: string) => Promise<void>;
  revokeInvite: (id: string) => void;
  invite: (emails: string[], role: OrgRole) => Promise<InviteResult>;
}

export function MembersPage({
  orgName, meId, myRole, members, invites, lastActive, actions, headRef, inviting, setInviting, serverCanEmail,
}: {
  orgName: string;
  meId: string;
  myRole: OrgRole | undefined;
  members: Member[] | null;
  invites: Invite[];
  /** Latest recorded activity per user id; null for people who may not read the audit log. */
  lastActive: Map<string, number> | null;
  actions: MemberActions;
  headRef: Ref<HTMLHeadingElement>;
  inviting: boolean;
  setInviting: (open: boolean) => void;
  /** Whether the server sends invitation emails, when known. */
  serverCanEmail?: boolean | null;
}) {
  const admin = myRole === "owner" || myRole === "admin";
  const [q, setQ] = useState("");
  const owners = members?.filter((m) => m.role === "owner").length ?? 0;
  const [resending, setResending] = useState<string | null>(null);
  const resend = (id: string) => {
    if (resending) return;
    setResending(id);
    void actions.resendInvite(id).finally(() => setResending(null));
  };
  const linkOf = (i: Invite) => i.signup_url ?? signUpLink();
  // Whether this server emails invitations: prefer explicit server feedback, else infer from existing invites.
  const mails: boolean | null =
    serverCanEmail != null
      ? serverCanEmail
      : invites.length > 0
        ? invites.some((i) => i.sent_at != null)
        : null;
  const shown = useMemo(() => filterMembers(members ?? [], q), [members, q]);
  const names = useMemo(() => new Map((members ?? []).map((m) => [m.user.id, m.user.name])), [members]);
  const me = { id: meId, role: myRole };

  const memberMenu = (m: Member) => (): MenuItem[] => {
    const self = m.user.id === meId;
    const blocked = roleChangeBlocked(m, me, owners);
    const transfer = transferBlocked(m, me);
    const lastOwner = self && m.role === "owner" && owners <= 1;
    const items: MenuItem[] = [
      blocked
        ? { label: "Change role", icon: ShieldCheck, disabled: true, disabledReason: blocked, onSelect: () => undefined }
        : {
            kind: "submenu",
            label: "Change role",
            icon: ShieldCheck,
            items: assignableRoles(myRole).map((r) => ({ kind: "radio" as const, group: "role", value: r, label: roleLabel(r), checked: m.role === r, onSelect: () => actions.setRole(m.user.id, r) })),
          },
      { label: "Copy email", icon: Copy, onSelect: () => void copyText(m.email, "Email") },
    ];
    // Handing over ownership is an owner's act; others don't see it at all.
    if (myRole === "owner" && !self) items.push({ label: "Transfer ownership…", icon: Crown, ...unless(transfer), onSelect: () => actions.transfer(m.user.id) });
    if (self) {
      items.push({ kind: "separator" }, { label: "Leave organisation…", icon: UserMinus, danger: true, ...unless(lastOwner ? "You're the only owner. Transfer ownership first" : null), onSelect: () => actions.remove(m.user.id) });
    } else if (admin) {
      const cant = m.role === "owner" && myRole !== "owner" ? "Only owners can remove an owner" : null;
      items.push({ kind: "separator" }, { label: "Remove from organisation…", icon: UserMinus, danger: true, ...unless(cant), onSelect: () => actions.remove(m.user.id) });
    }
    return items;
  };

  const inviteMenu = (i: Invite) => (): MenuItem[] => [
    { label: "Copy sign-up link", icon: Link2, onSelect: () => void copyText(linkOf(i), "Sign-up link") },
    { label: "Copy email", icon: Copy, onSelect: () => void copyText(i.email, "Email") },
    { label: "Resend invitation", icon: Send, ...unless(resending ? "Sending…" : null), onSelect: () => resend(i.id) },
    { kind: "separator" },
    { label: "Revoke invitation…", icon: MailX, danger: true, onSelect: () => actions.revokeInvite(i.id) },
  ];

  return (
    <>
      <PageHead
        ref={headRef}
        title={phrase("Members")}
        description={members ? `${plural(members.length, "person", "people")} in ${orgName}.` : `Everyone in ${orgName}.`}
        actions={
          <Button variant="primary" icon={UserPlus} onClick={() => setInviting(true)} disabled={!admin} disabledReason="Only owners and admins can invite people">
            {phrase("Invite people")}
          </Button>
        }
      />
      <section className="ad-section" aria-labelledby="ad-members-h">
        <h2 id="ad-members-h" className="ui-sr-only">
          {phrase("Members")}
        </h2>
        <div className="ad-toolbar">
          <Input
            className="ad-search"
            type="search"
            aria-label={phrase("Filter members")}
            placeholder={phrase("Filter by name or email")}
            prefix={<Search size={14} aria-hidden="true" />}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && q) {
                e.preventDefault();
                setQ("");
              }
            }}
          />
          <span className="ad-muted ad-count" aria-live="polite">
            {members && q ? `${shown.length} of ${members.length}` : ""}
          </span>
        </div>
        {!members ? (
          <RowSkeletons n={4} />
        ) : shown.length ? (
          <Table className="ad-members">
            <thead>
              <tr>
                <th>{phrase("Member")}</th>
                <th>{phrase("Role")}</th>
                {lastActive && (
                  <th>
                    <Tooltip content="When they last used Thrivima, to the minute. Only owners and admins see this">
                      <span className="ad-th-hint" tabIndex={0}>
                        {phrase("Last active")}
                      </span>
                    </Tooltip>
                  </th>
                )}
                <th>{phrase("Joined")}</th>
                <th>
                  <span className="ui-sr-only">{phrase("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {shown.map((m) => {
                const self = m.user.id === meId;
                const items = memberMenu(m);
                const blocked = roleChangeBlocked(m, me, owners);
                const seen = lastActive?.get(m.user.id);
                return (
                  <tr key={m.user.id} className="ad-member-row" data-user={m.user.id} tabIndex={-1} {...rowMenu(items)}>
                    <td>
                      <PersonCell id={m.user.id} name={m.user.name} email={m.email} you={self} />
                    </td>
                    <td>
                      {!blocked ? (
                        <Menu
                          trigger={
                            <Button variant="ghost" size="sm" trailingIcon={ChevronDown} className="ad-role-button" aria-label={`Role of ${m.user.name}: ${roleLabel(m.role)}`}>
                              {roleLabel(m.role)}
                            </Button>
                          }
                          items={() => assignableRoles(myRole).map((r) => ({ kind: "radio" as const, group: "role", value: r, label: roleLabel(r), checked: m.role === r, onSelect: () => actions.setRole(m.user.id, r) }))}
                          label={`Role of ${m.user.name}`}
                        />
                      ) : admin ? (
                        <Tooltip content={blocked}>
                          <span className="ad-role" tabIndex={0} aria-label={`${roleLabel(m.role)}. ${blocked}`}>
                            {roleLabel(m.role)}
                          </span>
                        </Tooltip>
                      ) : (
                        <span className="ad-role">{roleLabel(m.role)}</span>
                      )}
                    </td>
                    {lastActive && <td className="ad-muted">{seen ? <RelTime t={seen} /> : <span className="ad-faint">{phrase("No activity recorded")}</span>}</td>}
                    <td className="ad-muted">
                      <RelTime t={m.created_at} />
                    </td>
                    <td className="ad-cell-actions">
                      <Menu trigger={<IconButton label={`More actions for ${m.user.name}`} icon={Ellipsis} size={28} tooltipSide="left" />} items={items} align="end" />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ) : members.length ? (
          <EmptyState size="sm" icon={Search} title={`No one matches “${q}”`} description="Check the spelling, or search by email address." secondary={{ label: "Clear filter", icon: X, onClick: () => setQ("") }} />
        ) : (
          <EmptyState
            size="sm"
            icon={Users}
            title={phrase("Nobody here yet")}
            description="Invite your colleagues to share projects and review each other's work."
            primary={admin ? { label: "Invite people", icon: UserPlus, onClick: () => setInviting(true) } : undefined}
          />
        )}
      </section>

      {admin && (
        <section className="ad-section" aria-labelledby="ad-invites-h">
          <div className="ad-section-head">
            <h2 id="ad-invites-h">
              {phrase("Pending invitations")}
              {invites.length > 0 && (
                <Badge size="sm" className="ad-head-count">
                  {invites.length}
                </Badge>
              )}
            </h2>
          </div>
          <p className="ad-hint">
            {mails === true
              ? "An invitation applies when the person signs up with that address. They were emailed; Resend emails them again."
              : mails === false
                ? "An invitation applies when the person signs up with that address. This server doesn't send email: Resend copies their sign-up link for you to send."
                : "An invitation applies when the person signs up with that address. Resend emails them again, or copies their sign-up link if email isn't configured."}
          </p>
          {invites.length ? (
            <ul className="ad-invites" aria-label={phrase("Pending invitations")}>
              {invites.map((i) => (
                <li key={i.id} className="ad-invite-row" tabIndex={-1} {...rowMenu(inviteMenu(i))}>
                  <Mail className="co-row-icon" size={16} aria-hidden="true" />
                  <span className="ad-invite-main">
                    <span className="ad-person-name">{i.email}</span>
                    <span className="ad-invite-meta">
                      {phrase("Invited")} <RelTime t={i.created_at} />
                      {i.invited_by && names.get(i.invited_by) ? ` by ${names.get(i.invited_by)}` : ""}
                      {i.sent_at != null && (
                        <>
                          {" · Emailed "}
                          <RelTime t={i.sent_at} />
                        </>
                      )}
                    </span>
                  </span>
                  <Badge size="sm">{roleLabel(i.role)}</Badge>
                  <span className="ad-invite-actions">
                    <IconButton label="Copy sign-up link" icon={Link2} size={28} onClick={() => void copyText(linkOf(i), "Sign-up link")} />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={Send}
                      className="ad-resend"
                      loading={resending === i.id}
                      disabled={!!resending && resending !== i.id}
                      disabledReason="Sending another invitation"
                      onClick={() => resend(i.id)}
                      aria-label={`Resend the invitation to ${i.email}`}
                    >
                      {phrase("Resend")}
                    </Button>
                    <Button variant="ghost" size="sm" icon={MailX} onClick={() => actions.revokeInvite(i.id)}>
                      {phrase("Revoke")}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <EmptyState size="sm" icon={Mail} title={phrase("No pending invitations")} description="Invite people by email; anyone who already has an account joins at once." primary={{ label: "Invite people", icon: UserPlus, onClick: () => setInviting(true) }} />
          )}
        </section>
      )}
      {inviting && <InviteDialog orgName={orgName} myRole={myRole} mails={mails} onClose={() => setInviting(false)} onInvite={actions.invite} />}
    </>
  );
}

/** Invite several people at once: addresses separated by commas, spaces or new lines, and one role. */
function InviteDialog({ orgName, myRole, mails, onClose, onInvite }: { orgName: string; myRole: OrgRole | undefined; mails: boolean | null; onClose: () => void; onInvite: (emails: string[], role: OrgRole) => Promise<InviteResult> }) {
  const [text, setText] = useState("");
  const [role, setRole] = useState<OrgRole>("member");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<InviteResult["failed"]>([]);
  const { emails, bad } = parseEmails(text);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!emails.length || bad.length || busy) return;
    setBusy(true);
    try {
      const r = await onInvite(emails, role);
      if (!r.failed.length) {
        onClose();
        return;
      }
      // What went through is done; what failed stays in the field with its reason.
      setFailed(r.failed);
      setText(r.failed.map((f) => f.email).join(", "));
    } finally {
      setBusy(false);
    }
  };
  const roles = ROLES.filter((r) => r.value !== "owner" || myRole === "owner");
  let error: ReactNode = null;
  if (bad.length) error = `${bad.join(", ")} ${bad.length === 1 ? "is not an email address" : "are not email addresses"}`;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && !busy && onClose()}
      title={`Invite people to ${orgName}`}
      description="People who already have an account join at once. Others join when they sign up with the invited address."
      size={560}
      onSubmit={() => void submit()}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy} disabledReason="Wait for the invitations to go out">
            {phrase("Cancel")}
          </Button>
          <Button type="submit" variant="primary" icon={UserPlus} loading={busy} disabled={!emails.length || bad.length > 0} disabledReason={bad.length ? `Check ${bad[0]}` : "Enter at least one email address"}>
            {emails.length > 1 ? `Invite ${emails.length} people` : "Invite"}
          </Button>
        </>
      }
    >
      <div className="co-form ad-invite-form">
        <Field label="Email addresses" hint={bad.length ? undefined : "Separate several with commas, spaces or new lines."} error={error}>
          <Textarea autoFocus rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="ada@example.com, grace@example.com" />
        </Field>
        {(emails.length > 0 || bad.length > 0) && (
          <ul className="ad-chips" aria-label={phrase("Addresses to invite")}>
            {emails.map((e) => (
              <li key={e} className="ad-chip">
                <Mail size={12} aria-hidden="true" />
                {e}
              </li>
            ))}
            {bad.map((e) => (
              <li key={e} className="ad-chip is-bad">
                <X size={12} aria-hidden="true" />
                <span>
                  {e}
                  <span className="ui-sr-only"> (not an email address)</span>
                </span>
              </li>
            ))}
          </ul>
        )}
        <Field label="Role" hint={roles.find((r) => r.value === role)?.description}>
          <Select value={role} onValueChange={(v) => setRole(v as OrgRole)} options={roles.map((r) => ({ value: r.value, label: r.label }))} />
        </Field>
        {failed.length > 0 && (
          <div className="ad-failures" role="alert">
            <p className="ad-failures-title">{failed.length === 1 ? "This address wasn't invited:" : `These ${failed.length} addresses weren't invited:`}</p>
            <ul>
              {failed.map((f) => (
                <li key={f.email}>
                  <b>{f.email}</b>: {f.error}
                </li>
              ))}
            </ul>
          </div>
        )}
        <p className="ad-hint">
          {mails === true ? (
            "People without an account are emailed an invitation with their sign-up link."
          ) : mails === false ? (
            <>
              This server doesn't send emails. After inviting,{" "}
              <button type="button" className="ad-link" onClick={() => void copyText(signUpLink(), "Sign-up link")}>
                {phrase("copy the sign-up link")}
              </button>{" "}
              and send it to them.
            </>
          ) : (
            <>
              People without an account are emailed if mail is configured on this server; otherwise,{" "}
              <button type="button" className="ad-link" onClick={() => void copyText(signUpLink(), "Sign-up link")}>
                {phrase("copy the sign-up link")}
              </button>{" "}
              and send it to them.
            </>
          )}
        </p>
      </div>
    </Dialog>
  );
}
