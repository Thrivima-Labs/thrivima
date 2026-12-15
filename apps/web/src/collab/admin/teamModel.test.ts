import { describe, expect, it } from "vitest";
import {
  actionText, actorText, assignableRoles, auditQuery, descendantsOf, detailText, filterMembers, filtersActive, lastActiveByActor, lastActiveOf, type Member, NO_FILTERS, parseEmails, parseTeamRoute, roleChangeBlocked, roleInSentence, teamHref, teamTree, transferBlocked,
} from "./teamModel";

const m = (id: string, role: Member["role"], name = id, email = `${id}@example.com`): Member => ({ user: { id, name }, email, role, created_at: 0 });

describe("team routes", () => {
  it("reads sections and a team's page from the address", () => {
    expect(parseTeamRoute("#/team")).toEqual({ section: "members" });
    expect(parseTeamRoute("#/team/audit")).toEqual({ section: "audit" });
    expect(parseTeamRoute("#/team/teams")).toEqual({ section: "teams" });
    expect(parseTeamRoute("#/team/teams/t%201")).toEqual({ section: "teams", teamId: "t 1" });
    expect(parseTeamRoute("#/team/nonsense")).toEqual({ section: "members" });
    expect(parseTeamRoute("#/team/security?x=1")).toEqual({ section: "security" });
  });
  it("round-trips through teamHref", () => {
    for (const r of [{ section: "members" as const }, { section: "provisioning" as const }, { section: "teams" as const, teamId: "abc/def" }]) {
      expect(parseTeamRoute(teamHref(r))).toEqual(r);
    }
    expect(teamHref({ section: "members" })).toBe("#/team");
  });
});

describe("roles", () => {
  const me = { id: "me", role: "admin" as const };
  it("says why a role can't change", () => {
    expect(roleChangeBlocked(m("me", "admin"), me, 1)).toMatch(/your own role/);
    expect(roleChangeBlocked(m("o", "owner"), me, 2)).toMatch(/Only owners/);
    expect(roleChangeBlocked(m("o", "owner"), { id: "me", role: "owner" }, 1)).toMatch(/at least one owner/);
    expect(roleChangeBlocked(m("x", "member"), { id: "me", role: "member" }, 1)).toMatch(/Only owners and admins/);
    expect(roleChangeBlocked(m("x", "member"), me, 1)).toBeNull();
    expect(roleChangeBlocked(m("o", "owner"), { id: "me", role: "owner" }, 2)).toBeNull();
  });
  it("admins can't make owners", () => {
    expect(assignableRoles("admin")).not.toContain("owner");
    expect(assignableRoles("owner")).toContain("owner");
  });
  it("hands ownership only from an owner to a non-guest", () => {
    const owner = { id: "me", role: "owner" as const };
    expect(transferBlocked(m("x", "member"), owner)).toBeNull();
    expect(transferBlocked(m("x", "guest"), owner)).toMatch(/guests/);
    expect(transferBlocked(m("x", "owner", "Ada"), owner)).toMatch(/Ada is already/);
    expect(transferBlocked(m("x", "member"), me)).toMatch(/Only an owner/);
  });
  it("reads roles in a sentence", () => {
    expect(roleInSentence("admin")).toBe("an admin");
    expect(roleInSentence("owner")).toBe("an owner");
    expect(roleInSentence("member")).toBe("a member");
  });
});

describe("activity and search", () => {
  it("keeps each person's latest event, ignoring failed sign-ins", () => {
    const last = lastActiveByActor([
      { actor_id: "a", created_at: 10, action: "login" },
      { actor_id: "a", created_at: 30, action: "export" },
      { actor_id: "a", created_at: 50, action: "login.failed" },
      { actor_id: null, created_at: 99, action: "scim.user.create" },
      { actor_id: "b", created_at: 5, action: "logout" },
    ]);
    expect(last.get("a")).toBe(30);
    expect(last.get("b")).toBe(5);
    expect(last.size).toBe(2);
  });
  it("reads the server's own record of activity, which only admins get", () => {
    const base = { email: "", role: "member" as const, created_at: 0 };
    expect(lastActiveOf([{ ...base, user: { id: "a", name: "A" } }])).toBeNull();
    const last = lastActiveOf([
      { ...base, user: { id: "a", name: "A" }, last_active_at: 40 },
      { ...base, user: { id: "b", name: "B" }, last_active_at: null },
    ]);
    expect(last && [...last]).toEqual([["a", 40]]);
  });
  it("filters members by every word of the query", () => {
    const list = [m("1", "member", "Ada Lovelace", "ada@x.org"), m("2", "member", "Bob Builder", "bob@y.org")];
    expect(filterMembers(list, "").length).toBe(2);
    expect(filterMembers(list, "ada").map((x) => x.user.id)).toEqual(["1"]);
    expect(filterMembers(list, "y.org BOB").map((x) => x.user.id)).toEqual(["2"]);
    expect(filterMembers(list, "ada bob")).toEqual([]);
  });
});

describe("invitations", () => {
  it("splits pasted addresses including mail-client Name <email> entries without flagging display names as bad (2.46)", () => {
    expect(parseEmails("a@x.com, b@y.org;\n c@z.io  a@x.com")).toEqual({ emails: ["a@x.com", "b@y.org", "c@z.io"], bad: [] });
    expect(parseEmails("Ada Lovelace <ada@example.com>, Grace Hopper <grace@example.com>")).toEqual({
      emails: ["ada@example.com", "grace@example.com"],
      bad: [],
    });
    expect(parseEmails('"Lovelace, Ada" <ada@example.com>, bob@example.com')).toEqual({
      emails: ["ada@example.com", "bob@example.com"],
      bad: [],
    });
    expect(parseEmails("Ada <ada@x.com> nope")).toEqual({ emails: ["ada@x.com"], bad: ["nope"] });
    expect(parseEmails("A@X.com a@x.com").emails).toEqual(["A@X.com"]);
    expect(parseEmails("  ")).toEqual({ emails: [], bad: [] });
  });
});

describe("audit log", () => {
  it("builds the query from the filters", () => {
    expect(auditQuery(NO_FILTERS, { now: 1000 })).toBe("limit=50");
    const q = new URLSearchParams(auditQuery({ action: "login", actor: "u1", period: "day" }, { now: 100_000_000, before: 812, limit: 20 }));
    expect(q.get("action")).toBe("login");
    expect(q.get("actor_id")).toBe("u1");
    expect(q.get("since")).toBe(String(100_000_000 - 24 * 3600_000));
    // Paged by id: several events can share a millisecond.
    expect(q.get("before")).toBe("812");
    expect(q.has("until")).toBe(false);
    expect(q.get("limit")).toBe("20");
    const csv = new URLSearchParams(auditQuery({ action: "", actor: "", period: "week" }, { now: 1e9, csv: true }));
    expect(csv.get("format")).toBe("csv");
    expect(csv.has("limit")).toBe(false);
    expect(filtersActive(NO_FILTERS)).toBe(false);
    expect(filtersActive({ ...NO_FILTERS, period: "day" })).toBe(true);
  });
  it("words events", () => {
    expect(actionText("org.member.role")).toBe("Changed a role");
    expect(actionText("weird.new_thing")).toBe("Weird new thing");
    expect(detailText({ details: { email: "a@x.com", role: "admin" }, target_type: "org" })).toBe("a@x.com · Admin");
    expect(detailText({ details: { name: "Plate" }, target_type: "document" })).toBe("Plate");
    expect(detailText({ details: null, target_type: "document" })).toBe("Document");
    const names = new Map([["t1", "Mechanical"], ["u1", "Bob"]]);
    expect(detailText({ details: { user_id: "u1" }, target_type: "team", target_id: "t1" }, names)).toBe("Bob · Mechanical");
    expect(detailText({ details: {}, target_type: "team", target_id: "t1" }, names)).toBe("Mechanical");
    expect(detailText({ details: {}, target_type: "team", target_id: "gone" }, names)).toBe("Team");
    expect(actorText({ actor_name: null, action: "scim.user.create" })).toBe("Identity provider");
    expect(actorText({ actor_name: "Ada", action: "login" })).toBe("Ada");
  });
});

describe("teams", () => {
  const teams = [
    { id: "b", name: "Mechanical", parent_team_id: "a" },
    { id: "a", name: "Engineering", parent_team_id: null },
    { id: "c", name: "Fixtures", parent_team_id: "b" },
    { id: "d", name: "Suppliers" },
    { id: "e", name: "Orphan", parent_team_id: "gone" },
  ];
  it("lists teams under their parents, sorted by name", () => {
    expect(teamTree(teams).map((x) => `${x.depth}${x.team.id}`)).toEqual(["0a", "1b", "2c", "0e", "0d"]);
  });
  it("still lists teams in a cycle", () => {
    expect(teamTree([{ id: "x", name: "X", parent_team_id: "y" }, { id: "y", name: "Y", parent_team_id: "x" }]).length).toBe(2);
  });
  it("finds a team's sub-teams, which can't become its parent", () => {
    expect([...descendantsOf(teams, "a")].sort()).toEqual(["a", "b", "c"]);
    expect([...descendantsOf(teams, "d")]).toEqual(["d"]);
  });
});
