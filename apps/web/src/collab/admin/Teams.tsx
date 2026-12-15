/**
 * Teams (plan 4.10 task 12): the list, nested under parent teams, each with
 * its member count, opening the team's own page (`#/team/teams/<id>`). There
 * an admin renames it in place, picks its parent team, adds and removes
 * members, or deletes it after a confirmation that says what goes with it.
 */
import { phrase } from "../../i18n";
import { ArrowLeft, ChevronRight, Ellipsis, ExternalLink, Pencil, Plus, Trash2, UserMinus, UserPlus, UsersRound } from "lucide-react";
import { type Ref, useCallback, useEffect, useMemo, useState } from "react";
import { api, ApiError } from "../../api/http";
import { Button, EmptyState, Field, friendlyError, IconButton, InlineEdit, Menu, type MenuItem, plural, Select, Table, Tooltip } from "../../ui";
import { RowSkeletons } from "../bits";
import { NameForm } from "../NameForm";
import { rowMenu } from "../rowMenu";
import { PageHead, PersonCell, unless } from "./parts";
import { descendantsOf, type Member, type Team, teamHref, teamTree } from "./teamModel";

export type { Team };

export interface TeamActions {
  create: (name: string) => Promise<void>;
  rename: (teamId: string, name: string) => Promise<void>;
  setParent: (teamId: string, parent: string | null) => Promise<void>;
  addMember: (teamId: string, userId: string) => Promise<void>;
  removeMember: (teamId: string, userId: string) => Promise<void>;
  remove: (teamId: string) => Promise<boolean>;
}

const NO_ADMIN = "Only owners and admins can change teams";

export function TeamsPage({ teams, admin, actions, headRef }: { teams: Team[] | null; admin: boolean; actions: TeamActions; headRef: Ref<HTMLHeadingElement> }) {
  const byId = useMemo(() => new Map((teams ?? []).map((t) => [t.id, t])), [teams]);
  const newTeam = (
    <NameForm
      align="end"
      trigger={
        <Button id="ad-new-team" variant="primary" icon={Plus} disabled={!admin} disabledReason={NO_ADMIN}>
          {phrase("New team")}
        </Button>
      }
      title={phrase("New team")}
      fieldLabel="Team name"
      hint="Share projects and documents with a whole team at once."
      submitLabel="Create team"
      submitIcon={Plus}
      validate={(n) => (!n.trim() ? "Enter a name" : (teams ?? []).some((t) => t.name.toLowerCase() === n.trim().toLowerCase()) ? `There is already a team called ${n.trim()}` : null)}
      onSubmit={(n) => actions.create(n.trim())}
    />
  );
  const menu = (t: Team) => (): MenuItem[] => [
    { label: "Open", icon: ExternalLink, onSelect: () => (location.hash = teamHref({ section: "teams", teamId: t.id })) },
    { label: "Rename…", icon: Pencil, ...unless(admin ? null : NO_ADMIN), onSelect: () => (location.hash = `${teamHref({ section: "teams", teamId: t.id })}?rename=1`) },
    { kind: "separator" },
    { label: "Delete team…", icon: Trash2, danger: true, ...unless(admin ? null : NO_ADMIN), onSelect: () => void actions.remove(t.id) },
  ];
  return (
    <>
      <PageHead ref={headRef} title={phrase("Teams")} description="Groups of people you share projects and documents with together. A team can sit inside another." actions={newTeam} />
      <section className="ad-section" aria-labelledby="ad-teams-h">
        <h2 id="ad-teams-h" className="ui-sr-only">
          {phrase("Teams")}
        </h2>
        {!teams ? (
          <RowSkeletons n={3} />
        ) : teams.length ? (
          <ul className="ad-teams" aria-label={phrase("Teams")}>
            {teamTree(teams).map(({ team: t, depth }) => {
              const parent = t.parent_team_id ? byId.get(t.parent_team_id) : undefined;
              return (
                <li key={t.id} className="ad-team-item">
                  <a
                    href={teamHref({ section: "teams", teamId: t.id })}
                    className="ad-team-row list-row"
                    data-team={t.id}
                    style={depth ? { paddingInlineStart: `calc(var(--sp-3) + ${depth} * var(--sp-6))` } : undefined}
                    aria-label={`${t.name}, ${plural(t.member_count ?? 0, "member", "members")}${parent ? `, in ${parent.name}` : ""}`}
                    {...rowMenu(menu(t))}
                  >
                    <UsersRound className="co-row-icon" size={16} aria-hidden="true" />
                    <span className="ad-person-name">{t.name}</span>
                    {parent && <span className="ad-muted ad-team-parent">{phrase("in")} {parent.name}</span>}
                    <span className="ad-muted num ad-team-count">{plural(t.member_count ?? 0, "member", "members")}</span>
                    <ChevronRight className="ad-team-chevron" size={16} aria-hidden="true" />
                  </a>
                </li>
              );
            })}
          </ul>
        ) : (
          <EmptyState
            size="sm"
            icon={UsersRound}
            title={phrase("No teams yet")}
            description="Group people into teams, such as Mechanical or Suppliers, to give them access to projects and documents together."
            primary={admin ? { label: "New team", icon: Plus, onClick: () => document.getElementById("ad-new-team")?.click() } : undefined}
          />
        )}
      </section>
    </>
  );
}

// ---------------------------------------------------------------- one team

interface UserRef {
  id: string;
  name: string;
}

export function TeamDetail({ teamId, teams, members, admin, actions, headRef, refreshKey }: { teamId: string; teams: Team[] | null; members: Member[] | null; admin: boolean; actions: TeamActions; headRef: Ref<HTMLHeadingElement>; refreshKey?: number }) {
  const [team, setTeam] = useState<Team | null>(null);
  const [people, setPeople] = useState<UserRef[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [parentError, setParentError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(() => /[?&]rename=1/.test(location.hash));
  const load = useCallback(async () => {
    try {
      const [t, m] = await Promise.all([api<Team>("GET", `/teams/${encodeURIComponent(teamId)}`), api<UserRef[]>("GET", `/teams/${encodeURIComponent(teamId)}/members`)]);
      setTeam(t);
      setPeople(m);
      setError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setMissing(true);
      else setError(friendlyError(e));
      setPeople((p) => p ?? []);
    }
  }, [teamId]);
  useEffect(() => {
    void load();
  }, [load, refreshKey]);
  const back = (
    <a className="ad-back" href={teamHref({ section: "teams" })}>
      <ArrowLeft size={14} aria-hidden="true" />
      {phrase("All teams")}
    </a>
  );
  if (missing) {
    return (
      <>
        <PageHead ref={headRef} before={back} title={phrase("Team not found")} />
        <EmptyState icon={UsersRound} title={phrase("This team no longer exists")} description="Someone may have deleted it, or the link is wrong." primary={{ label: "All teams", icon: ArrowLeft, onClick: () => (location.hash = teamHref({ section: "teams" })) }} />
      </>
    );
  }
  const emails = new Map((members ?? []).map((m) => [m.user.id, m.email]));
  const inTeam = new Set((people ?? []).map((p) => p.id));
  const candidates = (members ?? []).filter((m) => !inTeam.has(m.user.id));
  const exclude = descendantsOf(teams ?? [], teamId);
  const parents = (teams ?? []).filter((t) => !exclude.has(t.id));
  const run = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } finally {
      void load();
    }
  };
  const name = team?.name ?? teams?.find((t) => t.id === teamId)?.name ?? "";
  return (
    <>
      <PageHead
        ref={headRef}
        before={back}
        title={
          admin && team ? (
            <InlineEdit
              className="ad-title-edit"
              value={team.name}
              ariaLabel="Team name"
              editing={renaming}
              onEditingChange={setRenaming}
              validate={(v) => (!v.trim() ? "Enter a name" : (teams ?? []).some((t) => t.id !== teamId && t.name.toLowerCase() === v.trim().toLowerCase()) ? `There is already a team called ${v.trim()}` : null)}
              onCommit={(v) => void run(() => actions.rename(teamId, v.trim()))}
            />
          ) : (
            name || " "
          )
        }
        description={people ? plural(people.length, "member", "members") : "Loading members…"}
        actions={
          <Menu
            trigger={<IconButton label={`More actions for ${name || "this team"}`} icon={Ellipsis} size={28} tooltipSide="left" />}
            align="end"
            items={() => [
              { label: "Rename", icon: Pencil, ...unless(admin ? null : NO_ADMIN), onSelect: () => setRenaming(true) },
              { kind: "separator" },
              { label: "Delete team…", icon: Trash2, danger: true, ...unless(admin ? null : NO_ADMIN), onSelect: () => void actions.remove(teamId) },
            ]}
          />
        }
      />
      {error && (
        <p className="co-error" role="alert">
          {error}
        </p>
      )}
      <section className="ad-section" aria-labelledby="ad-team-members-h">
        <div className="ad-section-head">
          <h2 id="ad-team-members-h">{phrase("Members")}</h2>
          {admin ? (
            <Select
              className="ad-add-member"
              aria-label={phrase("Add a member to the team")}
              placeholder={candidates.length ? "Add a member…" : "Everyone is in this team"}
              disabled={!candidates.length}
              value={undefined}
              onValueChange={(uid) => void run(() => actions.addMember(teamId, uid))}
              options={candidates.map((m) => ({ value: m.user.id, label: `${m.user.name} · ${m.email}`, icon: UserPlus }))}
            />
          ) : (
            <Tooltip content={NO_ADMIN}>
              <span className="ad-muted" tabIndex={0}>
                {phrase("View only")}
              </span>
            </Tooltip>
          )}
        </div>
        {!people ? (
          <RowSkeletons n={3} />
        ) : people.length ? (
          <Table className="ad-team-members">
            <thead>
              <tr>
                <th>{phrase("Member")}</th>
                <th>
                  <span className="ui-sr-only">{phrase("Actions")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {people.map((p) => (
                <tr key={p.id} className="ad-team-member-row" tabIndex={-1} {...rowMenu(() => [{ label: "Remove from team", icon: UserMinus, danger: true, ...unless(admin ? null : NO_ADMIN), onSelect: () => void run(() => actions.removeMember(teamId, p.id)) }])}>
                  <td>
                    <PersonCell id={p.id} name={p.name} email={emails.get(p.id)} />
                  </td>
                  <td className="ad-cell-actions">
                    <Button variant="ghost" size="sm" icon={UserMinus} disabled={!admin} disabledReason={NO_ADMIN} onClick={() => void run(() => actions.removeMember(teamId, p.id))} aria-label={`Remove ${p.name} from the team`}>
                      {phrase("Remove")}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </Table>
        ) : (
          <EmptyState size="sm" icon={UserPlus} title={phrase("No members yet")} description={admin ? "Add people from the organisation with the menu above." : "An owner or admin adds people to this team."} />
        )}
      </section>
      <section className="ad-section" aria-labelledby="ad-team-settings-h">
        <div className="ad-section-head">
          <h2 id="ad-team-settings-h">{phrase("Settings")}</h2>
        </div>
        <div className="ad-card admin-card">
          <Field className="ad-parent-field" label="Parent team" hint={parentError ? undefined : "Members of this team also count as members of its parent when sharing."} error={parentError}>
            <Select
              value={team?.parent_team_id ?? "__none"}
              disabled={!admin || !team}
              onValueChange={(v) => {
                setParentError(null);
                actions.setParent(teamId, v === "__none" ? null : v).then(
                  () => void load(),
                  (e) => setParentError(friendlyError(e, { 400: "A team can't sit inside one of its own sub-teams." })),
                );
              }}
              options={[{ value: "__none", label: "None (a top-level team)" }, ...parents.map((t) => ({ value: t.id, label: t.name, icon: UsersRound }))]}
            />
          </Field>
          {!admin && <p className="ad-hint">{NO_ADMIN}.</p>}
        </div>
      </section>
      {admin && (
        <section className="ad-section ad-danger" aria-labelledby="ad-team-danger-h">
          <div className="ad-section-head">
            <h2 id="ad-team-danger-h">{phrase("Delete this team")}</h2>
          </div>
          <div className="ad-card admin-card ad-danger-card">
            <p className="ad-hint">{phrase("The team's access to projects and documents goes with it. Its members stay in the organisation.")}</p>
            <div className="ad-actions">
              <Button variant="danger-subtle" icon={Trash2} onClick={() => void actions.remove(teamId)}>
                {phrase("Delete team")}
              </Button>
            </div>
          </div>
        </section>
      )}
    </>
  );
}
