import { describe, expect, it, vi } from "vitest";

vi.mock("../../ui", () => ({ toast: () => undefined }));

const { startRun, endRun } = await import("../../ai/agent/runs");
const { releaseSession, takeHeldSession } = await import("./heldSessions");

function fake(err: string | null = null) {
  const s = { closed: 0, closeWhenSaved: () => void s.closed++, terminalError: () => err, onBranch: (() => undefined) as (() => void) | undefined };
  return s;
}
const tick = () => new Promise((r) => setTimeout(r));

describe("a document's connection after its page is left", () => {
  it("closes at once when no request is working in it", () => {
    const s = fake();
    releaseSession("d", "main", s);
    expect(s.closed).toBe(1);
    expect(takeHeldSession("d", "main")).toBeNull();
  });

  it("stays open until the request ends, with the page's handlers gone", async () => {
    const s = fake();
    const ac = startRun("d:t@main", { docId: "d", branch: "main" })!;
    releaseSession("d", "main", s);
    expect(s.closed).toBe(0);
    expect(s.onBranch).toBeUndefined();
    endRun("d:t@main", ac);
    await tick();
    expect(s.closed).toBe(1);
    expect(takeHeldSession("d", "main")).toBeNull();
  });

  it("is taken back when the document opens again, and then belongs to the page", async () => {
    const s = fake();
    const ac = startRun("d:t@main", { docId: "d", branch: "main" })!;
    releaseSession("d", "main", s);
    expect(takeHeldSession("d", "side")).toBeNull();
    expect(takeHeldSession("d", "main")).toBe(s);
    // Left a second time while the same request runs: the first wait must not close it for the second.
    releaseSession("d", "main", s);
    expect(takeHeldSession("d", "main")).toBe(s);
    endRun("d:t@main", ac);
    await tick();
    expect(s.closed).toBe(0);
  });

  it("does not hold or hand back a connection the server ended", () => {
    const s = fake("Access to this document was revoked");
    const ac = startRun("d:t@main", { docId: "d", branch: "main" })!;
    releaseSession("d", "main", s);
    expect(s.closed).toBe(1);
    endRun("d:t@main", ac);
  });
});
