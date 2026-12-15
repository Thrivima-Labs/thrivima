import { afterEach, describe, expect, it, vi } from "vitest";
import { viewJpeg } from "./LessonOverlay";
import { TopicPage } from "./topics";

vi.mock("../shell/thumbnails", () => ({
  captureActiveThumbnail: vi.fn(async () => new Blob(["fake"], { type: "image/png" })),
}));

describe("LessonOverlay & Learn topics regressions", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("viewJpeg always closes the ImageBitmap on both success and failure", async () => {
    // 1. Success path: closes ImageBitmap and returns base64 payload.
    const closeOk = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 80, close: closeOk })));
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({ drawImage: vi.fn() }),
        toDataURL: () => "data:image/jpeg;base64,QUJD",
      }),
    });
    expect(await viewJpeg()).toBe("QUJD");
    expect(closeOk).toHaveBeenCalledTimes(1);

    // 2. Failure path (drawImage throws): still closes ImageBitmap and returns null.
    const closeFail = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 100, height: 80, close: closeFail })));
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          drawImage: () => {
            throw new Error("canvas failure");
          },
        }),
        toDataURL: () => "",
      }),
    });
    expect(await viewJpeg()).toBeNull();
    expect(closeFail).toHaveBeenCalledTimes(1);
  });

  it("TopicPage keys GuidePage and LessonPage by id so switching topics resets state", () => {
    const guideA = TopicPage({ kind: "guide", id: "basics" });
    const guideB = TopicPage({ kind: "guide", id: "assistant" });
    expect(guideA.key).toBe("basics");
    expect(guideB.key).toBe("assistant");

    const lessonA = TopicPage({ kind: "lesson", id: "start-box" });
    const lessonB = TopicPage({ kind: "lesson", id: "sketch-basics" });
    expect(lessonA.key).toBe("start-box");
    expect(lessonB.key).toBe("sketch-basics");
  });
});
