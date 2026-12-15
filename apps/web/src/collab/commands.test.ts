import { describe, expect, it } from "vitest";
import { normalizeParams } from "../ui";
import { type CollabEnv, collabCommands, LOCAL_BRANCHES, localCollabCommands } from "./commands";

describe("collaboration commands (UX-D)", () => {
  const list = collabCommands(() => null);
  it("have unique ids, a label, a one-sentence description and an icon", () => {
    const ids = list.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of list) {
      expect(c.id).toMatch(/^[a-z]+\.[a-zA-Z]+$/);
      expect(c.label.length).toBeGreaterThan(2);
      expect(c.description).toMatch(/^[A-Z].+\.$/);
      expect(c.icon).toBeTruthy();
    }
  });
  it("describe their arguments as a JSON-schema object", () => {
    for (const c of list) {
      if (!c.params) continue;
      const p = normalizeParams(c.params);
      expect(p?.type).toBe("object");
      for (const r of p?.required ?? []) expect(Object.keys(p?.properties ?? {})).toContain(r);
    }
  });
  it("cover commenting, branching, reviewing, merging, releasing and sharing", () => {
    const ids = new Set(list.map((c) => c.id));
    for (const id of ["comment.add", "comment.reply", "comment.resolve", "branch.create", "branch.merge", "version.save", "history.restore", "review.request", "review.approve", "review.merge", "release.create", "share.invite"]) {
      expect(ids.has(id)).toBe(true);
    }
  });
  it("do nothing without a document", () => {
    for (const c of list) expect(() => c.run({})).not.toThrow();
  });
  it("make branches in one step, saying why not for viewers and local documents (F34)", () => {
    const env = (role: "owner" | "viewer") => ({ canEdit: role !== "viewer", session: { role: () => role } }) as unknown as CollabEnv;
    const create = (role: "owner" | "viewer") => collabCommands(() => env(role)).find((c) => c.id === "branch.create")!;
    expect(create("owner").enabled?.()).toBe(true);
    expect(create("owner").disabledReason?.()).toBeNull();
    expect(create("viewer").enabled?.()).toBe(false);
    expect(create("viewer").disabledReason?.()).toMatch(/^Viewers can't make branches/);
    const [local] = localCollabCommands();
    expect(local).toMatchObject({ id: "branch.create", label: "New branch" });
    expect(local.icon).toBeTruthy();
    expect(local.enabled?.()).toBe(false);
    expect(local.disabledReason?.()).toBe(LOCAL_BRANCHES);
    expect(() => local.run({})).not.toThrow();
  });
});
