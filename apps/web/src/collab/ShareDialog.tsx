/**
 * Share (plan 4.10 task 6, CO-7): who can open the document and with which
 * role; owners change a role or remove access from each person's role menu
 * (Undo puts it back), invite people by name or email with a role, and make,
 * copy and revoke view-only links. Everyone else sees the same list read
 * only, with who to ask. Loaded on first use, so it adds nothing to the
 * first screen.
 */
import { phrase } from "../i18n";
import { Check, ChevronDown, CircleAlert, Copy, Link2, Link2Off, Mail, Share2, Undo2, UserMinus, UserPlus, Users } from "lucide-react";
import { type FormEvent, type KeyboardEvent, useCallback, useEffect, useId, useState } from "react";
import { api } from "../api/http";
import type { Me, User } from "../api/types";
import { Avatar, Badge, Button, Checkbox, confirmDialog, Dialog, EmptyState, Field, friendlyError, Input, Menu, type MenuItem, Select } from "../ui";
import { RelTime } from "./bits";
import { changed, useOnChanged } from "./bus";
import { cx } from "./cx";
import { focusSoon } from "./hooks";
import { presenceColor } from "./format";
import { rankPeople } from "./mentions";

type Role = "viewer" | "commenter" | "editor" | "owner";
interface Acl {
  principal_type: "user" | "team";
  principal_id: string;
  principal_name: string;
  role: Role;
  can_export: boolean;
}
interface Permissions {
  document: Acl[];
  project: Acl[];
  effective?: { role?: Role | null; can_export?: boolean; org_admin?: boolean; can_manage?: boolean } | Role | null;
}
interface ShareLink {
  id: string;
  can_export: boolean;
  created_by: string;
  created_at: number;
  /** Absent on links made before the server kept tokens: those can only be revoked. */
  token?: string;
}

const ROLES: { value: Role; label: string; hint: string }[] = [
  { value: "viewer", label: "Can view", hint: "Open and look" },
  { value: "commenter", label: "Can comment", hint: "Also comment and review" },
  { value: "editor", label: "Can edit", hint: "Also change the model" },
  { value: "owner", label: "Owner", hint: "Also share and delete" },
];
const roleLabel = (r: string) => ROLES.find((x) => x.value === r)?.label ?? r;
const linkUrl = (token: string) => `${location.origin}${location.pathname}#/share/${token}`;

export interface ShareDialogProps {
  docId: string;
  /** The signed-in user; fetched when absent. */
  me?: Me;
  onClose: () => void;
  /** Shows the read-only view even to an owner. Without it, the dialog asks the server who may share. */
  readOnly?: boolean;
}

export default function ShareDialog({ docId, me: given, onClose, readOnly }: ShareDialogProps) {
  const [fetched, setFetched] = useState<Me | null>(null);
  useEffect(() => {
    if (!given) api<Me>("GET", "/auth/me").then(setFetched, () => undefined);
  }, [given]);
  const me: Me = given ?? fetched ?? { user: { id: "", name: "", email: "" }, orgs: [] };
  const [perms, setPerms] = useState<Permissions | null>(null);
  const [links, setLinks] = useState<ShareLink[] | null>(null);
  const [fresh, setFresh] = useState<ShareLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  // What just happened, said inside the dialog: a toast would sit behind the modal and take its Esc.
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const say = useCallback((text: string, error = false) => setNote({ text, error }), []);
  const load = useCallback(async () => {
    try {
      setPerms(await api<Permissions>("GET", `/documents/${docId}/permissions`));
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
    }
  }, [docId]);
  useEffect(() => {
    void load();
  }, [load]);
  useOnChanged("share", load);

  const myEntry = perms?.document.find((p) => p.principal_type === "user" && p.principal_id === me.user.id) ?? perms?.project.find((p) => p.principal_type === "user" && p.principal_id === me.user.id);
  const effective = perms?.effective;
  const myRole = (typeof effective === "string" ? effective : effective?.role) ?? myEntry?.role ?? null;
  const effectiveCanManage = typeof effective === "object" && effective != null && (Boolean(effective.org_admin) || Boolean(effective.can_manage));
  const owner = !readOnly && (myRole === "owner" || effectiveCanManage);

  const loadLinks = useCallback(async () => {
    try {
      setLinks(await api<ShareLink[]>("GET", `/documents/${docId}/share-links`));
    } catch {
      setLinks([]);
    }
  }, [docId]);
  useEffect(() => {
    if (owner) void loadLinks();
  }, [owner, loadLinks]);

  const setRole = async (p: Acl, role: Role) => {
    try {
      await api("PUT", `/documents/${docId}/permissions`, { principal_type: p.principal_type, principal_id: p.principal_id, role, can_export: p.can_export });
      changed("share");
      say(`${p.principal_name} ${role === "owner" ? "is an owner now" : `${roleLabel(role).toLowerCase()} now`}.`);
    } catch (e) {
      say(`Couldn't change the role: ${friendlyError(e)}`, true);
    }
  };
  // Removed people stay listed, with Undo, while the dialog is open: a toast would sit behind the modal.
  const [removed, setRemoved] = useState<Acl[]>([]);
  const remove = async (p: Acl) => {
    try {
      await api("DELETE", `/documents/${docId}/permissions/${p.principal_type}/${encodeURIComponent(p.principal_id)}`);
      setRemoved((r) => [...r.filter((x) => x.principal_id !== p.principal_id), p]);
      changed("share");
      say(`${p.principal_name} can no longer open this document.`);
    } catch (e) {
      say(`Couldn't remove the access: ${friendlyError(e, { 409: "a document needs at least one owner. Make someone else an owner first." })}`, true);
    }
  };
  const undoRemove = async (p: Acl) => {
    try {
      await api("PUT", `/documents/${docId}/permissions`, { principal_type: p.principal_type, principal_id: p.principal_id, role: p.role, can_export: p.can_export });
      setRemoved((r) => r.filter((x) => x.principal_id !== p.principal_id));
      changed("share");
      say(`${p.principal_name} has access again.`);
    } catch (e) {
      say(`Couldn't give the access back: ${friendlyError(e)}`, true);
    }
  };
  const makeLink = async (canExport: boolean) => {
    try {
      const l = await api<ShareLink>("POST", `/documents/${docId}/share-links`, { can_export: canExport });
      setFresh(l);
      if (l.token) {
        await (navigator.clipboard?.writeText(linkUrl(l.token)) ?? Promise.reject(new Error("no clipboard"))).then(
          () => say(`Link created and copied. Anyone with it can view the document without an account${canExport ? ", and copy it to their own workspace to edit" : ", but not copy it or download files"}.`),
          () => say("Link created. Copy it from the list below."),
        );
      }
      void loadLinks();
    } catch (e) {
      say(`Couldn't create the link: ${friendlyError(e)}`, true);
    }
  };
  const copyLink = (token: string) =>
    void (navigator.clipboard?.writeText(linkUrl(token)) ?? Promise.reject(new Error("no clipboard"))).then(
      () => say("Link copied. Anyone with it can view the document without an account."),
      () => say(`Couldn't copy automatically. The link is ${linkUrl(token)}`, true),
    );
  const revoke = async (l: ShareLink) => {
    const ok = await confirmDialog({
      title: "Revoke this link?",
      description: "Anyone who opens it afterwards is turned away. Make a new link to share again. This can't be undone.",
      confirmLabel: "Revoke link",
      destructive: true,
    });
    if (!ok) return;
    try {
      await api("DELETE", `/documents/${docId}/share-links/${l.id}`);
      if (fresh?.id === l.id) setFresh(null);
      say("Link revoked. Anyone who opens it now is turned away.");
      // The row and its button are gone: focus stays in the dialog, on the button that makes a new link.
      focusSoon("co-share-make-link");
      void loadLinks();
    } catch (e) {
      say(`Couldn't revoke the link: ${friendlyError(e)}`, true);
    }
  };

  // Someone with document and project access is listed once, with their document role.
  const direct = new Set((perms?.document ?? []).map((p) => `${p.principal_type}:${p.principal_id}`));
  const viaProject = (perms?.project ?? []).filter((p) => !direct.has(`${p.principal_type}:${p.principal_id}`));
  const owners = (perms?.document ?? []).filter((p) => p.role === "owner" && p.principal_type === "user");
  const people = [...(perms?.document ?? [])].sort((a, b) => (a.principal_id === me.user.id ? -1 : b.principal_id === me.user.id ? 1 : a.principal_name.localeCompare(b.principal_name)));

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={phrase("Share")}
      description={owner ? "Choose who can open this document and what they can do." : "Who can open this document. Only its owners can change this."}
      className="co-share"
      footer={
        <Button variant="primary" icon={Check} onClick={onClose}>
          {phrase("Done")}
        </Button>
      }
    >
      {owner && <Invite docId={docId} me={me} existing={new Set(people.map((p) => p.principal_id))} say={say} />}
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      <section className="co-share-section" aria-labelledby="co-share-people">
        <h3 className="co-share-heading" id="co-share-people">
          <Users size={16} aria-hidden="true" />
          {phrase("People with access")}
        </h3>
        <ul className="co-people co-share-people" aria-label={phrase("People with access")}>
          {people.map((p) => {
            const self = p.principal_type === "user" && p.principal_id === me.user.id;
            const lastOwner = p.role === "owner" && owners.length <= 1;
            const items = (): MenuItem[] => [
              ...ROLES.map((r): MenuItem =>
                lastOwner && r.value !== "owner"
                  ? {
                      kind: "radio",
                      group: "role",
                      value: r.value,
                      label: r.label,
                      checked: p.role === r.value,
                      disabled: true,
                      disabledReason: "A document needs at least one owner",
                      onSelect: () => {},
                    }
                  : {
                      kind: "radio",
                      group: "role",
                      value: r.value,
                      label: r.label,
                      checked: p.role === r.value,
                      onSelect: () => void setRole(p, r.value),
                    },
              ),
              { kind: "separator" as const },
              lastOwner
                ? { label: "Remove access", icon: UserMinus, danger: true, disabled: true, disabledReason: "A document needs at least one owner", onSelect: () => {} }
                : { label: "Remove access", icon: UserMinus, danger: true, onSelect: () => void remove(p) },
            ];
            return (
              <li key={`${p.principal_type}:${p.principal_id}`} className="co-person-row co-share-row" data-principal={p.principal_id}>
                {p.principal_type === "team" ? <Users className="co-row-icon" size={20} aria-hidden="true" /> : <Avatar name={p.principal_name} size={24} color={presenceColor(p.principal_id)} />}
                <span className="co-person-name">
                  {p.principal_name}
                  {self && <span className="co-muted"> (you)</span>}
                </span>
                {p.principal_type === "team" && <Badge size="sm">{phrase("Team")}</Badge>}
                {owner && !self ? (
                  <Menu
                    trigger={
                      <Button variant="ghost" size="sm" trailingIcon={ChevronDown} aria-label={`Role of ${p.principal_name}: ${roleLabel(p.role)}`}>
                        {roleLabel(p.role)}
                      </Button>
                    }
                    items={items}
                    align="end"
                    label={`Role of ${p.principal_name}`}
                  />
                ) : (
                  <span className="co-share-role">{roleLabel(p.role)}</span>
                )}
              </li>
            );
          })}
          {removed
            .filter((p) => !people.some((x) => x.principal_id === p.principal_id))
            .map((p) => (
              <li key={`removed:${p.principal_id}`} className="co-person-row co-share-row is-removed">
                <Avatar name={p.principal_name} size={24} color={presenceColor(p.principal_id)} />
                <span className="co-person-name">
                  {p.principal_name}
                  <span className="co-muted"> · access removed</span>
                </span>
                <Button variant="ghost" size="sm" icon={Undo2} onClick={() => void undoRemove(p)} aria-label={`Undo: give ${p.principal_name} access again`}>
                  {phrase("Undo")}
                </Button>
              </li>
            ))}
          {viaProject.map((p) => (
            <li key={`project:${p.principal_type}:${p.principal_id}`} className="co-person-row co-share-row">
              {p.principal_type === "team" ? <Users className="co-row-icon" size={20} aria-hidden="true" /> : <Avatar name={p.principal_name} size={24} color={presenceColor(p.principal_id)} />}
              <span className="co-person-name">{p.principal_name}</span>
              <Badge size="sm">{phrase("Project")}</Badge>
              <span className="co-share-role" title={phrase("Set on the project: change it there")}>
                {roleLabel(p.role)}
              </span>
            </li>
          ))}
        </ul>
        {!owner && perms && (
          <p className="co-hint">
            {owners.length ? `To change who has access, ask ${owners.map((o) => o.principal_name).join(" or ")}.` : "To change who has access, ask the project's owner."}
          </p>
        )}
      </section>
      {owner && (
        <section className="co-share-section" aria-labelledby="co-share-links">
          <h3 className="co-share-heading" id="co-share-links">
            <Link2 size={16} aria-hidden="true" />
            {phrase("View-only links")}
          </h3>
          <LinkMaker onMake={makeLink} />
          {links && links.length > 0 ? (
            <ul className="co-share-links" aria-label={phrase("Active links")}>
              {links.map((l) => (
                <li key={l.id} className={cx("co-share-linkrow", fresh?.id === l.id && "is-new")}>
                  <Link2 className="co-row-icon" size={16} aria-hidden="true" />
                  <span className="co-row-main">
                    <span className="co-row-title">{l.can_export ? "View and export" : "View only"}</span>
                    <span className="co-row-meta">
                      {phrase("Created")} <RelTime t={l.created_at} />
                      {fresh?.id === l.id ? " · just made" : ""}
                    </span>
                  </span>
                  {l.token ? (
                    <Button variant="ghost" size="sm" icon={Copy} onClick={() => copyLink(l.token!)} aria-label={`Copy the link created ${new Date(l.created_at).toLocaleString()}`}>
                      {phrase("Copy link")}
                    </Button>
                  ) : (
                    <span className="co-row-meta" title={phrase("Links made before links could be copied again can only be revoked. Make a new one to share.")}>{phrase("Can't be copied")}</span>
                  )}
                  <Button variant="ghost" size="sm" icon={Link2Off} onClick={() => void revoke(l)} aria-label={`Revoke the link created ${new Date(l.created_at).toLocaleString()}`}>
                    {phrase("Revoke")}
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            links && <p className="co-hint">No links yet. Anyone with a link can view the document without an account, but not change it. Allow copies and downloads if they should have their own to edit.</p>
          )}
        </section>
      )}
      {!perms && !error && <EmptyState size="sm" icon={Share2} title={phrase("Loading who has access…")} />}
      <p className={cx("co-share-note", note?.error && "is-error")} role="status" aria-live={note?.error ? "assertive" : "polite"}>
        {note && (note.error ? <CircleAlert size={14} aria-hidden="true" /> : <Check size={14} aria-hidden="true" />)}
        {note?.text}
      </p>
    </Dialog>
  );
}

function LinkMaker({ onMake }: { onMake: (canExport: boolean) => Promise<void> }) {
  const [canExport, setCanExport] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <div className="co-share-linkmaker">
      <Button
        id="co-share-make-link"
        icon={Link2}
        loading={busy}
        onClick={() => {
          setBusy(true);
          void onMake(canExport).finally(() => setBusy(false));
        }}
      >
        {phrase("Create and copy link")}
      </Button>
      <Checkbox checked={canExport} onCheckedChange={setCanExport} label="Allow copies and downloads" />
    </div>
  );
}

/** Invite by name or email, with a role; names autocomplete from the people in your organisations. */
function Invite({ docId, me, existing, say }: { docId: string; me: Me; existing: ReadonlySet<string>; say: (text: string, error?: boolean) => void }) {
  const [who, setWho] = useState("");
  const [role, setRole] = useState<Role>("editor");
  const [options, setOptions] = useState<User[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [unknown, setUnknown] = useState<string | null>(null);
  const listId = useId();
  const org = me.orgs.find((o) => o.role === "owner" || o.role === "admin");

  useEffect(() => {
    const q = who.trim();
    if (!q || q.includes("@")) {
      setOptions([]);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      api<User[]>("GET", `/users?q=${encodeURIComponent(q)}&limit=8`)
        .then((u) => {
          if (!alive) return;
          setOptions(rankPeople(u.filter((x) => x.id !== me.user.id), q) as User[]);
          setActive(0);
        })
        .catch(() => alive && setOptions([]));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [who, me.user.id]);

  const share = async (email: string) => {
    setBusy(true);
    setError(null);
    setUnknown(null);
    try {
      await api("PUT", `/documents/${docId}/permissions`, { email, role });
      changed("share");
      say(`Shared with ${email}: ${roleLabel(role).toLowerCase()}. They are notified.`);
      setWho("");
    } catch (e) {
      const notFound = (e as { status?: number })?.status === 404;
      if (notFound) setUnknown(email);
      setError(friendlyError(e, { 404: "Nobody with that email has a Thrivima account here yet." }));
    } finally {
      setBusy(false);
    }
  };
  const pick = (u: User) => {
    if (busy) return;
    setOpen(false);
    setWho(u.email);
    void share(u.email);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (open && options[active]) return pick(options[active]);
    const email = who.trim();
    if (!email || busy) return;
    if (!email.includes("@")) {
      setError("Pick a person from the list, or type their email address.");
      return;
    }
    void share(email);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (!open || !options.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  };
  const inviteToOrg = async () => {
    if (!org || !unknown) return;
    try {
      await api("POST", `/orgs/${org.id}/invites`, { email: unknown, role: "member" });
      say(`Invited ${unknown} to ${org.name}. Share the document with them once they have joined.`);
      setUnknown(null);
      setError(null);
    } catch (e) {
      say(`Couldn't send the invitation: ${friendlyError(e)}`, true);
    }
  };
  const listOpen = open && options.length > 0;
  return (
    <form className="co-share-invite" onSubmit={submit}>
      <Field label="Add people" error={error} className="co-share-who">
        <Input
          type="text"
          autoFocus
          placeholder={phrase("Name or email address")}
          value={who}
          autoComplete="off"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={listOpen}
          aria-controls={listOpen ? listId : undefined}
          aria-activedescendant={listOpen ? `${listId}-${active}` : undefined}
          onChange={(e) => {
            setWho(e.target.value);
            setOpen(true);
            setError(null);
            setUnknown(null);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
        />
      </Field>
      <Field label="Role" className="co-share-rolefield">
        <Select value={role} onValueChange={(v) => setRole(v as Role)} options={ROLES.map((r) => ({ value: r.value, label: r.label }))} aria-label={phrase("Role for new people")} />
      </Field>
      <Button type="submit" variant="primary" icon={UserPlus} loading={busy} disabled={!who.trim()} disabledReason="Type a name or an email address">
        {phrase("Share")}
      </Button>
      {listOpen && (
        <ul className="co-mention-list co-share-suggest" role="listbox" id={listId} aria-label={phrase("People")}>
          {options.map((u, i) => (
            <li
              key={u.id}
              id={`${listId}-${i}`}
              role="option"
              aria-selected={i === active}
              className={cx("co-mention-option", i === active && "is-active")}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => pick(u)}
            >
              <Avatar name={u.name} size={20} color={presenceColor(u.id)} />
              <span className="co-mention-name">{u.name}</span>
              <span className="co-mention-email">{existing.has(u.id) ? "Has access" : u.email}</span>
            </li>
          ))}
        </ul>
      )}
      {unknown && org && (
        <p className="co-hint co-share-unknown">
          <Mail size={14} aria-hidden="true" />
          <span>{unknown} has no account yet.</span>
          <Button variant="ghost" size="sm" icon={Mail} onClick={() => void inviteToOrg()}>
            {phrase("Invite to")} {org.name}
          </Button>
        </p>
      )}
    </form>
  );
}
