import { beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.fn();
vi.mock("../../ui", () => ({ toast: (o: unknown) => toast(o) }));

const runs = await import("./runs");
const { loadConversation, updateConversation, watchConversation } = await import("./conversation");

describe("Assistant runs outside the panel", () => {
  beforeEach(() => toast.mockClear());

  it("runs one request per conversation, and each tab's on its own", () => {
    const a = runs.startRun("d:t1", { tabId: "t1", docId: "d" });
    expect(a).not.toBeNull();
    expect(runs.startRun("d:t1", { tabId: "t1", docId: "d" })).toBeNull();
    const b = runs.startRun("d:t2", { tabId: "t2", docId: "d" });
    expect(b).not.toBeNull();
    expect(runs.busyTabIds()).toEqual(["t1", "t2"]);
    runs.endRun("d:t1", a!);
    runs.endRun("d:t2", b!);
    expect(runs.busyTabIds()).toEqual([]);
  });

  it("keeps the live view stable until it changes, and ignores a request that already ended", () => {
    const ac = runs.startRun("k", { tabId: "t" })!;
    const first = runs.liveRun("k");
    expect(runs.liveRun("k")).toBe(first);
    runs.updateRun("k", ac, (l) => ({ ...l, text: "half" }));
    expect(runs.liveRun("k")?.text).toBe("half");
    runs.endRun("k", ac);
    const next = runs.startRun("k", { tabId: "t" })!;
    // The first request's late progress must not show in the second one's chat.
    runs.updateRun("k", ac, (l) => ({ ...l, text: "late" }));
    runs.endRun("k", ac);
    expect(runs.liveRun("k")?.text).toBe("");
    runs.endRun("k", next);
    expect(runs.liveRun("k")).toBeNull();
  });

  it("gives the same busy-tab array while the set of tabs is unchanged", () => {
    const ac = runs.startRun("x", { tabId: "t9" })!;
    const before = runs.busyTabIds();
    runs.updateRun("x", ac, (l) => ({ ...l, text: "more" }));
    expect(runs.busyTabIds()).toBe(before);
    runs.endRun("x", ac);
  });

  it("stops the requests of a closing document only", () => {
    const mine = runs.startRun("d1:a", { tabId: "a", docId: "d1" })!;
    const other = runs.startRun("d2:b", { tabId: "b", docId: "d2" })!;
    runs.stopRunsOf("d1");
    expect(mine.signal.aborted).toBe(true);
    expect(other.signal.aborted).toBe(false);
    runs.stopRun("d2:b");
    expect(other.signal.aborted).toBe(true);
    runs.endRun("d1:a", mine);
    runs.endRun("d2:b", other);
  });

  it("says when a document's last request on a branch has ended", async () => {
    expect(runs.whenRunsEnd("w", "main")).toBeNull();
    const a = runs.startRun("w:1@main", { docId: "w", branch: "main" })!;
    const b = runs.startRun("w:2@main", { docId: "w", branch: "main" })!;
    expect(runs.whenRunsEnd("w", "side")).toBeNull();
    let over = false;
    const end = runs.whenRunsEnd("w", "main")!.then(() => void (over = true));
    runs.endRun("w:1@main", a);
    await Promise.resolve();
    expect(over).toBe(false);
    runs.endRun("w:2@main", b);
    await end;
    expect(over).toBe(true);
  });

  it("after its document is left, Open on the notice opens the document", () => {
    const opened: unknown[] = [];
    const off = runs.onOpenRunDocument((d) => opened.push(d));
    const close = runs.documentOpened("gone");
    const ac = runs.startRun("gone:t@main", { tabId: "t", tabName: "UGV Body", docId: "gone", branch: "main" })!;
    expect(runs.documentAway("gone")).toBe(false);
    close();
    expect(runs.documentAway("gone")).toBe(true);
    runs.noticeIfAway("gone:t@main", { title: "finished" });
    (toast.mock.calls[0][0] as { action: { run(): void } }).action.run();
    expect(opened).toEqual([{ docId: "gone", branch: "main", tabId: "t" }]);
    runs.endRun("gone:t@main", ac);
    off();
  });

  it("gives a notice only when the chat is not on screen, with Open going to its tab", () => {
    const opened: string[] = [];
    const off = runs.onOpenRunTab((t) => opened.push(t));
    runs.documentOpened("d");
    const ac = runs.startRun("d:c1", { tabId: "c1", tabName: "Component 1", docId: "d" })!;
    const hide = runs.showingConversation("d:c1");
    runs.noticeIfAway("d:c1", { title: "finished", text: "Added 4 holes" });
    expect(toast).not.toHaveBeenCalled();
    hide();
    runs.noticeIfAway("d:c1", { title: "finished", text: "Added 4 holes" });
    expect(toast).toHaveBeenCalledTimes(1);
    const t = toast.mock.calls[0][0] as { title: string; description: string; action: { run(): void } };
    expect(t.title).toBe("Assistant finished in Component 1");
    expect(t.description).toBe("Added 4 holes");
    t.action.run();
    expect(opened).toEqual(["c1"]);
    runs.endRun("d:c1", ac);
    off();
  });
});

describe("conversations written from outside the panel", () => {
  it("tells the panel showing it, and reads back the same array until it changes", () => {
    const seen: number[] = [];
    const off = watchConversation("d:w", () => seen.push(loadConversation("d:w").length));
    const empty = loadConversation("d:w");
    expect(loadConversation("d:w")).toBe(empty);
    updateConversation("d:w", (e) => [...e, { id: "1", role: "assistant", content: "Late reply" }]);
    expect(seen).toEqual([1]);
    expect(loadConversation("d:other")).toEqual([]);
    off();
    updateConversation("d:w", (e) => [...e, { id: "2", role: "user", content: "again" }]);
    expect(seen).toEqual([1]);
  });
});
