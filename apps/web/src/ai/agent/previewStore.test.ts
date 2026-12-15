import { describe, expect, it } from "vitest";
import { aiPreviewKey, peekAiPreview, rebuiltUnderAiPreview, setAiPreview, settleAiPreview } from "./previewStore";

describe("previewStore", () => {
  it("keeps a running request's preview through the tab's own rebuilds", () => {
    const k = aiPreviewKey("doc", "main", "tab-a");
    setAiPreview(k, { n: 1 });
    rebuiltUnderAiPreview(k); // a remounted tab rebuilds mid-request
    expect(peekAiPreview<{ n: number }>(k)?.value).toEqual({ n: 1 });
    setAiPreview(k, null);
  });

  it("drops a committed request's preview at the next rebuild, not before", () => {
    const k = aiPreviewKey("doc", "main", "tab-b");
    setAiPreview(k, { n: 2 });
    settleAiPreview(k);
    expect(peekAiPreview(k)?.settling).toBe(true);
    rebuiltUnderAiPreview(k);
    expect(peekAiPreview(k)).toBeNull();
  });

  it("keeps tabs, branches and documents apart", () => {
    setAiPreview(aiPreviewKey("doc", "main", "t"), 1);
    expect(peekAiPreview(aiPreviewKey("doc", "other", "t"))).toBeNull();
    expect(peekAiPreview(aiPreviewKey("doc2", "main", "t"))).toBeNull();
    setAiPreview(aiPreviewKey("doc", "main", "t"), null);
  });
});
