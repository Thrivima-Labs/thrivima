import { afterEach, describe, expect, it, vi } from "vitest";
import type { Document } from "../../doc/types";
import { onVoiceWish, setVoiceStatus } from "../voice/launch";
import { openTabTool } from "./openTabTool";

function makeDoc(): Document {
  return {
    id: "doc1",
    name: "SO-ARM100",
    units: "mm",
    tabs: {
      ps1: { id: "ps1", name: "Wrist_Roll_08c", order: "a", kind: { type: "part_studio", variables: {}, features: {} } as never },
      asm1: { id: "asm1", name: "Robot Assembly", order: "b", kind: { type: "assembly", collections: {} } as never },
      sim1: { id: "sim1", name: "MuJoCo Simulation", order: "c", kind: { type: "sim", collections: {} } as never },
      bom1: { id: "bom1", name: "Parts List", order: "d", kind: { type: "bom", collections: {} } as never },
    },
  } as unknown as Document;
}

describe("openTabTool", () => {
  afterEach(() => {
    setVoiceStatus("closed");
    vi.useRealTimers();
  });

  it("resolves tabs by id, exact name, kind alias, and substring", async () => {
    const doc = makeDoc();
    const opened: string[] = [];
    const after: (() => void)[] = [];
    const tool = openTabTool({ doc: () => doc, currentTabId: "asm1", openTab: (id) => opened.push(id), after });

    const r1 = await tool.run({ tab: "sim" });
    expect(r1.ok).toBe(true);
    expect((r1 as { tab?: { id: string } }).tab?.id).toBe("sim1");

    const r2 = await tool.run({ tab: "wrist_roll" });
    expect(r2.ok).toBe(true);
    expect((r2 as { tab?: { id: string } }).tab?.id).toBe("ps1");

    const r3 = await tool.run({ tab: "bill of materials" });
    expect(r3.ok).toBe(true);
    expect((r3 as { tab?: { id: string } }).tab?.id).toBe("bom1");

    const rSame = await tool.run({ tab: "Robot Assembly" });
    expect(rSame.ok).toBe(true);
    expect(rSame.summary).toMatch(/Already viewing/i);

    const rMiss = await tool.run({ tab: "nonexistent" });
    expect(rMiss.ok).toBe(false);

    after.forEach((fn) => fn());
    expect(opened).toEqual(["sim1", "ps1", "bom1"]);
  });

  it("resumes active voice session automatically after switching tabs", async () => {
    vi.useFakeTimers();
    const doc = makeDoc();
    const opened: string[] = [];
    const after: (() => void)[] = [];
    const wishes: string[] = [];
    const unsub = onVoiceWish((w) => wishes.push(w));
    setVoiceStatus("listening");

    try {
      const tool = openTabTool({ doc: () => doc, currentTabId: "asm1", openTab: (id) => opened.push(id), after });
      const res = await tool.run({ tab: "Simulation" });
      expect(res.ok).toBe(true);
      after.forEach((fn) => fn());
      expect(opened).toEqual(["sim1"]);
      expect(wishes).toEqual([]);
      vi.advanceTimersByTime(250);
      expect(wishes).toEqual(["start"]);
    } finally {
      unsub();
    }
  });

  it("supports dynamic currentTabId, onSelect metadata, and deferred onCommit switching", async () => {
    const doc = makeDoc();
    let active = "ps1";
    const selected: string[] = [];
    const committed: (() => void)[] = [];
    const opened: string[] = [];
    const tool = openTabTool({
      doc: () => doc,
      currentTabId: () => active,
      openTab: (id) => opened.push(id),
      onCommit: (fn) => committed.push(fn),
      onSelect: async (tab) => {
        selected.push(tab.id);
        active = tab.id;
        return { focused: true };
      },
    });

    const r1 = await tool.run({ tab: "Robot Assembly" });
    expect(r1.ok).toBe(true);
    expect(r1.focused).toBe(true);
    expect(selected).toEqual(["asm1"]);
    // Not switched yet until onCommit flushes.
    expect(opened).toEqual([]);
    committed.forEach((fn) => fn());
    expect(opened).toEqual(["asm1"]);

    // Calling open_tab on the now-current tab still invokes onSelect.
    const r2 = await tool.run({ tab: "Robot Assembly" });
    expect(r2.ok).toBe(true);
    expect(r2.summary).toMatch(/Already viewing/i);
    expect(r2.focused).toBe(true);
    expect(selected).toEqual(["asm1", "asm1"]);
  });
});
