import { describe, expect, it } from "vitest";
import type { AgentWorkspace, WorkspaceFactory } from "../agent/loop";
import { currentWorkspace } from "./currentWorkspace";

describe("currentWorkspace", () => {
  it("every request goes to the tab that is current when it is made, not the one Talk started in", async () => {
    const made: string[] = [];
    const tab = (name: string): WorkspaceFactory => () => {
      made.push(name);
      return {} as AgentWorkspace;
    };
    let current: WorkspaceFactory | null = tab("Component 3");
    const factory = currentWorkspace(() => current);
    await factory({ allowDestructive: () => false });
    // The user opens Component 4; the session (and this factory) carry on.
    current = tab("Component 4");
    await factory({ allowDestructive: () => false });
    expect(made).toEqual(["Component 3", "Component 4"]);
  });

  it("says so when there is no Component to change", () => {
    expect(() => currentWorkspace(() => null)({ allowDestructive: () => false })).toThrow(/no Component/);
  });
});
