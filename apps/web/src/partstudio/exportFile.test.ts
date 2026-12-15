import { describe, expect, it } from "vitest";
import { parseContentDispositionFilename, resolveDownloadFilename } from "./exportFile";

describe("exportFile filename resolution", () => {
  it("parses quoted filename and RFC 5987 UTF-8 filename*", () => {
    expect(parseContentDispositionFilename('attachment; filename="Mirror Stem Arm.step"')).toBe("Mirror Stem Arm.step");
    expect(
      parseContentDispositionFilename(
        `attachment; filename="Pi_ce _10.stl"; filename*=UTF-8''Pi%C3%A8ce%20%C3%9810.stl`,
      ),
    ).toBe("Pièce Ø10.stl");
    expect(parseContentDispositionFilename(null)).toBeNull();
  });

  it("uses the part's name with the server extension when preferredBase is supplied", () => {
    expect(
      resolveDownloadFilename('attachment; filename="Untitled_Document.step"', "step", "Mirror Stem Arm"),
    ).toBe("Mirror Stem Arm.step");
    expect(
      resolveDownloadFilename('attachment; filename="Mirror Stem Arm.stl"', "stl", "Mirror Stem Arm"),
    ).toBe("Mirror Stem Arm.stl");
    expect(
      resolveDownloadFilename(null, "flat_svg", "Mounting Bracket flat pattern"),
    ).toBe("Mounting Bracket flat pattern.svg");
  });

  it("falls back to header filename or format extension when preferredBase is omitted", () => {
    expect(resolveDownloadFilename('attachment; filename="Scooter_Mount.step"', "step")).toBe("Scooter_Mount.step");
    expect(resolveDownloadFilename(null, "flat_json")).toBe("model.json");
  });
});
