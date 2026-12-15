import { describe, expect, it } from "vitest";
import { ATTACH_ACCEPT, attachProblem, kindOfName, PHOTO_MAX_PIXELS, PHOTO_MAX_SIDE, photoFile, photoSize } from "./attachments";

describe("phone photos", () => {
  it("accepts HEIC and HEIF as images, but leaves them out of the picker so iOS converts library photos itself", () => {
    expect(kindOfName("IMG_0001.HEIC")).toBe("image");
    expect(kindOfName("shot.heif")).toBe("image");
    expect(attachProblem({ name: "IMG_0001.heic", size: 10 })).toBeNull();
    const accept = ATTACH_ACCEPT.split(",");
    expect(accept).not.toContain(".heic");
    expect(accept).not.toContain(".heif");
    expect(accept).toEqual(expect.arrayContaining([".jpg", ".jpeg", ".png"]));
  });

  it("draws a large photo small enough for a phone's canvas", () => {
    // A small photo keeps its size.
    expect(photoSize(1200, 900)).toEqual({ width: 1200, height: 900 });
    // An iPhone's 24 MP and 48 MP photos: under both limits, in proportion.
    for (const [w, h] of [[5712, 4284], [8064, 6048], [4284, 5712]]) {
      const s = photoSize(w, h);
      expect(Math.max(s.width, s.height)).toBeLessThanOrEqual(PHOTO_MAX_SIDE);
      expect(s.width * s.height).toBeLessThanOrEqual(PHOTO_MAX_PIXELS);
      expect(s.width / s.height).toBeCloseTo(w / h, 2);
    }
    // A panorama is held by its long side.
    expect(photoSize(16000, 3000)).toEqual({ width: 4096, height: 768 });
    expect(photoSize(0, 0)).toEqual({ width: 1, height: 1 });
  });

  it("names a camera file without a known extension after its type", () => {
    const at = new Date(2026, 11, 12, 9, 5, 7);
    const named = photoFile(new File([new Uint8Array(4)], "image", { type: "image/jpeg" }), at);
    expect(named.name).toBe("Photo 090507.jpg");
    expect(kindOfName(named.name)).toBe("image");
    expect(photoFile(new File([new Uint8Array(4)], "blob", { type: "image/heic" }), at).name).toBe("Photo 090507.heic");
    const kept = new File([new Uint8Array(4)], "IMG_1.jpg", { type: "image/jpeg" });
    expect(photoFile(kept, at)).toBe(kept);
  });
});
