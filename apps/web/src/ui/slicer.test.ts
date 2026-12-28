import { describe, expect, it, vi } from "vitest";
import {
  PRINTER_PRESETS,
  SLICERS,
  buildSlicerUri,
  checkBedFit,
  downloadModelFile,
  findPrinterPreset,
  normalizePrintFilename,
  sendToSlicer,
} from "./slicer";

describe("slicer presets and URI builders", () => {
  it("exposes all expected printer bed presets and resolves aliases", () => {
    const ids = PRINTER_PRESETS.map((p) => p.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "bambu_x1c",
        "bambu_p1s",
        "bambu_a1",
        "bambu_a1_mini",
        "prusa_mk4",
        "prusa_core_one",
        "voron_2_4_300",
        "voron_2_4_350",
        "ender_3",
      ]),
    );
    expect(findPrinterPreset("Bambu A1 mini")?.bedMm).toEqual([180, 180, 180]);
    expect(findPrinterPreset("prusa_core_one")?.bedMm).toEqual([250, 220, 270]);
    expect(findPrinterPreset("Voron 2.4 350")?.bedMm).toEqual([350, 350, 350]);
    expect(findPrinterPreset("unknown_printer")).toBeUndefined();
  });

  it("builds valid custom-protocol launch URIs for all 4 slicers", () => {
    const url = "https://cad.example.com/exports/bracket.3mf?token=abc";
    expect(buildSlicerUri("bambustudio", url)).toBe(
      `bambustudio://open?file=${encodeURIComponent(url)}`,
    );
    expect(buildSlicerUri("orcaslicer", url)).toBe(
      `orcaslicer://open?file=${encodeURIComponent(url)}`,
    );
    expect(buildSlicerUri("prusaslicer", url)).toBe(
      `prusaslicer://open?file=${encodeURIComponent(url)}`,
    );
    expect(buildSlicerUri("cura", url)).toBe(
      `cura://open?file=${encodeURIComponent(url)}`,
    );
    expect(Object.keys(SLICERS)).toHaveLength(4);
  });

  it("normalizes filenames for 3MF and STL exports", () => {
    expect(normalizePrintFilename("enclosure lid", "3mf")).toBe("enclosure lid.3mf");
    expect(normalizePrintFilename("part.stl", "3mf")).toBe("part.3mf");
    expect(normalizePrintFilename("part.STL", "stl")).toBe("part.STL");
  });
});

describe("bed fit checker and split-for-bed recommendations", () => {
  it("accepts parts that fit as oriented on Bambu X1C", () => {
    const x1c = findPrinterPreset("bambu_x1c")!;
    const report = checkBedFit([120, 80, 45], x1c.bedMm);
    expect(report.fits).toBe(true);
    expect(report.fitsAsOriented).toBe(true);
    expect(report.needsRotation).toBe(false);
    expect(report.splitRecommendation).toBeNull();
  });

  it("recommends 90-degree rotation when rotating makes the part fit", () => {
    const mk4 = findPrinterPreset("prusa_mk4")!; // 250 x 210 x 220 (usable 242 x 202 x 220)
    const report = checkBedFit([190, 235, 40], mk4.bedMm);
    expect(report.fits).toBe(true);
    expect(report.fitsAsOriented).toBe(false);
    expect(report.needsRotation).toBe(true);
    expect(report.recommendedOrientation).toEqual(["y", "x", "z"]);
    expect(report.splitRecommendation).toBeNull();
  });

  it("recommends split_with_pins when part exceeds build volume in every orientation", () => {
    const mini = findPrinterPreset("bambu_a1_mini")!; // 180 x 180 x 180 (usable 172 x 172 x 180)
    const report = checkBedFit([310, 120, 50], mini.bedMm);
    expect(report.fits).toBe(false);
    expect(report.splitRecommendation).not.toBeNull();
    expect(report.splitRecommendation?.primaryAxis).toBe("x");
    expect(report.splitRecommendation?.totalPieces).toBe(2);
    expect(report.splitRecommendation?.cutOffsetsMm).toEqual([0]);
    expect(report.splitRecommendation?.summary).toContain("split_with_pins");
  });
});

describe("sendToSlicer protocol launch and download fallback", () => {
  it("launches desktop slicer protocol URI when fileUrl is given", () => {
    const launched: string[] = [];
    const res = sendToSlicer({
      slicer: "orcaslicer",
      filename: "gearbox",
      fileUrl: "https://cad.example.com/gearbox.3mf",
      launchUri: (u) => launched.push(u),
    });
    expect(res.method).toBe("protocol");
    expect(res.uri).toMatch(/^orcaslicer:\/\/open\?file=/);
    expect(launched).toHaveLength(1);
  });

  it("falls back to browser download when protocol launch throws or no fileUrl is provided", () => {
    const click = vi.fn();
    const revokeObjectURL = vi.fn();
    const env = {
      createObjectURL: () => "blob:test-3mf",
      revokeObjectURL,
      createAnchor: () => ({ href: "", download: "", click }),
    };

    const res = sendToSlicer({
      slicer: "bambustudio",
      filename: "housing",
      format: "stl",
      bytes: new Uint8Array([1, 2, 3, 4]),
      downloadEnv: env,
    });
    expect(res.method).toBe("download");
    expect(res.downloadedFilename).toBe("housing.stl");
    expect(click).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test-3mf");

    const directName = downloadModelFile(new Uint8Array([9, 8]), "bracket", "3mf", env);
    expect(directName).toBe("bracket.3mf");
  });
});
