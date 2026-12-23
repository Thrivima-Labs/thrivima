/** Giving the print file away on a phone: the share sheet where it takes the file, the downloads where it does not. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saved: string[] = [];
vi.mock("../viewport/renderImage", () => ({ download: (_: Blob, name: string) => void saved.push(name) }));

const file = () => new File(["x"], "Pen holder.3mf", { type: "model/3mf" });
const phone = (share: () => Promise<void>, can = true) => {
  const spy = vi.fn(share);
  vi.stubGlobal("navigator", { share: spy, canShare: () => can });
  return spy;
};

describe("givePrintFile", () => {
  let give: typeof import("./SimpleDesign").givePrintFile;
  beforeEach(async () => {
    saved.length = 0;
    vi.resetModules();
    give = (await import("./SimpleDesign")).givePrintFile;
  }, 60_000);
  afterEach(() => vi.unstubAllGlobals());

  it("shares the file itself where the phone does", async () => {
    const share = phone(async () => undefined);
    expect(await give(file())).toBe("shared");
    expect(share).toHaveBeenCalledWith({ files: [expect.objectContaining({ name: "Pen holder.3mf" })], title: "Pen holder.3mf" });
    expect(saved).toEqual([]);
  });
  it("closing the share sheet is no failure and saves nothing", async () => {
    phone(async () => {
      throw new DOMException("closed", "AbortError");
    });
    expect(await give(file())).toBe("closed");
    expect(saved).toEqual([]);
  });
  it("saves it where the browser says that it can and then refuses the file, and does not ask it again", async () => {
    const share = phone(async () => {
      throw new DOMException("Permission denied", "NotAllowedError");
    });
    expect(await give(file())).toBe("saved");
    expect(await give(file())).toBe("saved");
    expect(share).toHaveBeenCalledTimes(1);
    expect(saved).toEqual(["Pen holder.3mf", "Pen holder.3mf"]);
  });
  it("saves it where nothing can be shared", async () => {
    phone(async () => undefined, false);
    expect(await give(file())).toBe("saved");
    vi.stubGlobal("navigator", {});
    expect(await give(file())).toBe("saved");
  });
});
