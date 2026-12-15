import { afterEach, describe, expect, it, vi } from "vitest";
import { agentExtras, forwardAgent, type AgentHost, type AgentWiring } from "./host";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("revealFeatures", () => {
  it("opens a phone's tree only for Show in tree, not for an @-mention", () => {
    vi.stubGlobal("requestAnimationFrame", () => 0);
    const selected: string[][] = [];
    let opened = 0;
    const wiring: AgentWiring = {
      session: { doc: () => ({ id: "d" }) as never, undo: () => undefined },
      regen: {} as never,
      tabId: "t",
      configuration: null,
      setConfiguration: () => undefined,
      readOnly: false,
      setPreview: () => undefined,
      settlePreview: () => undefined,
      setSelection: (refs) => void selected.push([...refs]),
      revealTree: () => void opened++,
    };
    const host = agentExtras(wiring);
    host.revealFeatures(["a"]);
    expect(selected).toEqual([["feature:a"]]);
    expect(opened).toBe(0);
    host.revealFeatures(["b"], { openTree: true });
    expect(selected.at(-1)).toEqual(["feature:b"]);
    expect(opened).toBe(1);
  });

  it("forwards the ask to open the tree", () => {
    const calls: unknown[] = [];
    const bag = { current: { revealFeatures: (ids: string[], opts?: { openTree?: boolean }) => void calls.push([ids, opts]) } as unknown as AgentHost };
    const host = forwardAgent(bag);
    host.revealFeatures!(["a"]);
    host.revealFeatures!(["b"], { openTree: true });
    expect(calls).toEqual([[["a"], undefined], [["b"], { openTree: true }]]);
  });
});
