import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { local } from "../kernel/local";
import type { Document, Op } from "./types";
import { LocalSession, RemoteSession } from "./session";

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.OPEN;
  binaryType = "";
  sent: string[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((ev?: { code?: number; reason?: string }) => void) | null = null;
  closedCount = 0;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close(code?: number, reason?: string) {
    this.closedCount += 1;
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.(code != null ? { code, reason } : undefined);
  }

  receive(data: unknown) {
    this.onmessage?.({ data });
  }
}

const emptyDoc = (name = "Placeholder"): Document => ({ id: "doc1", name, tabs: {} } as unknown as Document);

const docWithTab = (tabName = "Component 1"): Document =>
  ({
    id: "doc1",
    name: "Test",
    tabs: {
      t1: { id: "t1", name: tabName, order: "a", kind: { type: "part_studio", variables: {}, features: {} } },
    },
  }) as unknown as Document;

const snapshotFrame = (
  name: string,
  extra: Record<string, unknown> = {},
) =>
  JSON.stringify({
    t: "snapshot",
    seq: 1,
    client: 7,
    doc: emptyDoc(name),
    you: { id: "u1", name: "Alice", color: "#fff" },
    users: [],
    role: "owner",
    ...extra,
  });

describe("RemoteSession closeWhenSaved", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  async function open() {
    vi.spyOn(local, "docApply").mockImplementation((doc) => ({ doc, inverse: { op: "batch", ops: [] } as unknown as Op }) as never);
    const session = new RemoteSession("ws://example.test/doc", emptyDoc());
    const ws = FakeWebSocket.instances[0];
    ws.receive(snapshotFrame("Doc"));
    await vi.waitFor(() => expect(session.status()).toBe("live"));
    return { session, ws };
  }

  it("closes at once when the server has everything", async () => {
    const { session, ws } = await open();
    session.closeWhenSaved();
    expect(ws.closedCount).toBe(1);
  });

  it("waits for an edit the server has not confirmed, but not for ever", async () => {
    const { session, ws } = await open();
    expect(session.apply({ op: "rename_document", name: "New" } as unknown as Op)).toBe(true);
    session.closeWhenSaved(5_000);
    expect(ws.closedCount).toBe(0);
    vi.advanceTimersByTime(4_000);
    expect(ws.closedCount).toBe(0);
    vi.advanceTimersByTime(1_100);
    expect(ws.closedCount).toBe(1);
  });
});

describe("RemoteSession msgChain recovery (2.3)", () => {
  let errSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
    errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    errSpy.mockRestore();
  });

  it("closes and resyncs cleanly after malformed JSON instead of permanently freezing msgChain", async () => {
    const session = new RemoteSession("ws://example.test/doc", emptyDoc("Initial"));
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws1 = FakeWebSocket.instances[0];

    // Send corrupted JSON -> should catch error, close socket, and schedule reconnect.
    ws1.receive("{bad json");
    await vi.waitFor(() => expect(ws1.closedCount).toBe(1));
    expect(session.status()).toBe("offline");

    // Advance backoff timer -> reconnect opens ws2 with a fresh msgChain.
    vi.advanceTimersByTime(500);
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1];

    ws2.receive(snapshotFrame("Recovered Doc"));
    await vi.waitFor(() => expect(session.status()).toBe("live"));
    expect(session.doc().name).toBe("Recovered Doc");

    session.close();
  });

  it("recovers from corrupted binary gzip payloads without freezing subsequent reconnect snapshots", async () => {
    const session = new RemoteSession("ws://example.test/doc", emptyDoc("Initial"));
    const ws1 = FakeWebSocket.instances[0];

    // Invalid gzip bytes fail DecompressionStream.
    ws1.receive(new Uint8Array([0x00, 0x01, 0x02, 0x03]).buffer);
    await vi.waitFor(() => expect(ws1.closedCount).toBe(1));

    vi.advanceTimersByTime(500);
    const ws2 = FakeWebSocket.instances[1];
    ws2.receive(snapshotFrame("After Gzip Error"));
    await vi.waitFor(() => expect(session.status()).toBe("live"));
    expect(session.doc().name).toBe("After Gzip Error");

    session.close();
  });

  it("continues processing subsequent messages even if a malformed frame does not close the socket", async () => {
    const session = new RemoteSession("ws://example.test/doc", emptyDoc("Initial"));
    const ws1 = FakeWebSocket.instances[0];
    // Simulate a socket whose close() does not immediately tear down delivery.
    ws1.close = () => {
      ws1.closedCount += 1;
    };

    ws1.receive("{not json");
    ws1.receive(snapshotFrame("Still Alive"));

    await vi.waitFor(() => expect(session.status()).toBe("live"));
    expect(session.doc().name).toBe("Still Alive");
    expect(ws1.closedCount).toBe(1);

    session.close();
  });
});

describe("RemoteSession Wave 2B fixes (2.4, 2.5, 2.6, 2.7, 2.29-2.32)", () => {
  let errSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let applySpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
    errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    applySpy = vi.spyOn(local, "docApply").mockImplementation((doc, op) => {
      const d = structuredClone(doc) as Document;
      const o = op as Op;
      if (o.op === "rename_tab") {
        const tab = d.tabs[o.tab];
        if (!tab) throw new Error("missing tab");
        const oldName = tab.name;
        tab.name = o.name;
        return { doc: d, inverse: { op: "rename_tab", tab: o.tab, name: oldName } as Op };
      }
      throw new Error(`unsupported test op ${(o as { op: string }).op}`);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    errSpy.mockRestore();
    warnSpy.mockRestore();
    applySpy.mockRestore();
  });

  it("stops reconnecting on server error frames and fatal close codes 4003/4004 (2.4)", async () => {
    const errors: string[] = [];
    const s1 = new RemoteSession("ws://example.test/doc", emptyDoc());
    s1.onError = (e) => errors.push(e);
    const ws1 = FakeWebSocket.instances[0];
    ws1.receive(JSON.stringify({ t: "error", error: "branch deleted" }));
    await vi.waitFor(() => expect(errors).toEqual(["branch deleted"]));
    expect(s1.status()).toBe("offline");
    expect(s1.terminalError()).toBe("branch deleted");
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    s1.close();

    const errors2: string[] = [];
    const s2 = new RemoteSession("ws://example.test/doc2", emptyDoc());
    s2.onError = (e) => errors2.push(e);
    const ws2 = FakeWebSocket.instances[1];
    ws2.close(4004, "Branch removed");
    expect(errors2).toEqual(["Branch removed"]);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    s2.close();
  });

  it("deduplicates committed ops via op_id + recent_op_ids and avoids re-sending in-flight ops on same-ws lag resync (2.5)", async () => {
    const session = new RemoteSession("ws://example.test/doc", docWithTab("One"));
    const ws1 = FakeWebSocket.instances[0];
    ws1.receive(snapshotFrame("Test", { doc: docWithTab("One") }));
    await vi.waitFor(() => expect(session.status()).toBe("live"));

    expect(session.apply({ op: "rename_tab", tab: "t1", name: "Two" })).toBe(true);
    expect(ws1.sent).toHaveLength(1);
    const sent1 = JSON.parse(ws1.sent[0]) as { t: string; cseq: number; op_id: string };
    expect(sent1.t).toBe("op");
    expect(typeof sent1.op_id).toBe("string");
    expect(sent1.op_id.length).toBeGreaterThan(4);

    // Same-connection lag-resync snapshot: in-flight op on ws1 must NOT be sent a second time.
    ws1.receive(snapshotFrame("Test", { seq: 2, doc: docWithTab("One") }));
    await vi.waitFor(() => expect(session.doc().tabs.t1.name).toBe("Two"));
    expect(ws1.sent).toHaveLength(1);

    // Disconnect and reconnect on ws2 where server already committed sent1.op_id.
    ws1.close();
    vi.advanceTimersByTime(500);
    const ws2 = FakeWebSocket.instances[1];
    ws2.receive(snapshotFrame("Test", { seq: 3, client: 9, doc: docWithTab("Two"), recent_op_ids: [sent1.op_id] }));
    await vi.waitFor(() => expect(session.status()).toBe("live"));
    expect(ws2.sent).toHaveLength(0);
    expect(session.saving()).toBe(false);

    // Server deduplicated ack clears pending op cleanly.
    expect(session.apply({ op: "rename_tab", tab: "t1", name: "Three" })).toBe(true);
    const sent2 = JSON.parse(ws2.sent[0]) as { cseq: number; op_id: string };
    expect(session.saving()).toBe(true);
    ws2.receive(JSON.stringify({ t: "ack", cseq: sent2.cseq, seq: 4, op_id: sent2.op_id, duplicate: true }));
    await vi.waitFor(() => expect(session.saving()).toBe(false));

    session.close();
  });

  it("cancels scheduled reconnectTimer and presenceTimer in close() (2.6)", async () => {
    const session = new RemoteSession("ws://example.test/doc", emptyDoc());
    const ws1 = FakeWebSocket.instances[0];
    ws1.receive(snapshotFrame("Live"));
    await vi.waitFor(() => expect(session.status()).toBe("live"));

    // First presence sends immediately; second schedules presenceTimer.
    session.setPresence({ tab: "t1" });
    session.setPresence({ tab: "t2" });
    const sentBeforeClose = ws1.sent.length;

    // Trigger disconnect (schedules reconnectTimer), then close immediately.
    ws1.close();
    session.close();

    vi.advanceTimersByTime(30_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ws1.sent).toHaveLength(sentBeforeClose);
  });

  it("closes socket for resync and does not append to history when server op fails locally (2.7)", async () => {
    const session = new RemoteSession("ws://example.test/doc", docWithTab("One"));
    const ws1 = FakeWebSocket.instances[0];
    ws1.receive(snapshotFrame("Test", { doc: docWithTab("One") }));
    await vi.waitFor(() => expect(session.status()).toBe("live"));

    // Op targets non-existent tab "missing" -> docApply throws.
    ws1.receive(JSON.stringify({ t: "op", seq: 2, user: "Bob", client: 99, cseq: null, op: { op: "rename_tab", tab: "missing", name: "X" }, summary: "Bad" }));
    await vi.waitFor(() => expect(ws1.closedCount).toBe(1));
    expect(session.history()).toHaveLength(0);

    session.close();
  });

  it("handles reject callbacks, branch updates, role/protected undo gating, and preserves presence across lag resync (2.29-2.32)", async () => {
    const rejected: string[] = [];
    const branchUpdates: { name?: string; protected?: boolean }[] = [];
    const session = new RemoteSession("ws://example.test/doc", docWithTab("One"));
    session.onReject = (e) => rejected.push(e);
    session.onBranch = (u) => branchUpdates.push(u);
    const ws1 = FakeWebSocket.instances[0];

    // Before live snapshot: canUndo/canRedo are false.
    expect(session.canUndo()).toBe(false);
    expect(session.canRedo()).toBe(false);

    // Connect as viewer -> cannot apply or undo/redo.
    ws1.receive(
      snapshotFrame("Test", {
        doc: docWithTab("One"),
        role: "viewer",
        users: [{ client: 2, id: "u2", name: "Bob", color: "#0f0" }],
      }),
    );
    await vi.waitFor(() => expect(session.status()).toBe("live"));
    expect(session.canUndo()).toBe(false);
    expect(session.canRedo()).toBe(false);
    expect(session.apply({ op: "rename_tab", tab: "t1", name: "Blocked" })).toBe(false);

    // Collaborator presence is preserved across lag-resync snapshot (2.32).
    ws1.receive(JSON.stringify({ t: "presence", client: 2, user: "u2", data: { tab: "t1", camera: [1, 2, 3, 4, 5, 6] } }));
    await vi.waitFor(() => expect(session.collaborators()[0]?.presence?.tab).toBe("t1"));
    ws1.receive(
      snapshotFrame("Test", {
        seq: 5,
        doc: docWithTab("One"),
        role: "editor",
        users: [{ client: 2, id: "u2", name: "Bob", color: "#0f0" }],
      }),
    );
    await vi.waitFor(() => expect(session.role()).toBe("editor"));
    expect(session.collaborators()[0]?.presence?.tab).toBe("t1");
    expect(session.canUndo()).toBe(true);
    expect(session.canRedo()).toBe(true);

    // Server pushes branch protection + rename (2.30) -> editor cannot apply on protected branch (2.29).
    ws1.receive(JSON.stringify({ t: "branch", name: "release-1", protected: true }));
    await vi.waitFor(() => expect(branchUpdates).toEqual([{ name: "release-1", protected: true }]));
    expect(session.canUndo()).toBe(false);
    expect(session.apply({ op: "rename_tab", tab: "t1", name: "Blocked" })).toBe(false);

    // Unprotect -> apply works, and server reject invokes onReject (2.29).
    ws1.receive(JSON.stringify({ t: "branch", name: "release-1", protected: false }));
    await vi.waitFor(() => expect(session.canUndo()).toBe(true));
    expect(session.apply({ op: "rename_tab", tab: "t1", name: "Two" })).toBe(true);
    const sent = JSON.parse(ws1.sent.at(-1)!) as { cseq: number };
    ws1.receive(JSON.stringify({ t: "reject", cseq: sent.cseq, error: "protected branch" }));
    await vi.waitFor(() => expect(rejected).toEqual(["protected branch"]));
    expect(session.doc().tabs.t1.name).toBe("One");

    session.close();
  });
});

describe("LocalSession reload undo restoration (2.8)", () => {
  let applySpy: ReturnType<typeof vi.spyOn>;
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    });
    applySpy = vi.spyOn(local, "docApply").mockImplementation((doc, op) => {
      const d = structuredClone(doc) as Document;
      const o = op as Op;
      if (o.op === "rename_tab") {
        const tab = d.tabs[o.tab];
        const oldName = tab.name;
        tab.name = o.name;
        return { doc: d, inverse: { op: "rename_tab", tab: o.tab, name: oldName } as Op };
      }
      throw new Error("unsupported");
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    applySpy.mockRestore();
  });

  it("rebuilds undone set from persisted records so undo after reload undoes the prior edit", () => {
    const key = "test.local.reload";
    const s1 = new LocalSession(docWithTab("V0"), key);
    s1.apply({ op: "rename_tab", tab: "t1", name: "V1" });
    s1.apply({ op: "rename_tab", tab: "t1", name: "V2" });
    s1.undo(); // back to V1
    expect(s1.doc().tabs.t1.name).toBe("V1");

    // Reload from localStorage -> must skip the already-undone V2 edit and undo V1 -> V0!
    const s2 = new LocalSession(docWithTab("V0"), key);
    expect(s2.doc().tabs.t1.name).toBe("V1");
    expect(s2.canUndo()).toBe(true);
    s2.undo();
    expect(s2.doc().tabs.t1.name).toBe("V0");
    expect(s2.canUndo()).toBe(false);
  });
});
