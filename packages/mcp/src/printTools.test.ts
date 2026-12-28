import { describe, expect, it, vi } from "vitest";
import { calculateBeltDrive, printMcpTools, type PrintToolRest } from "./printTools";

function makeMockRest(bbox: { min: [number, number, number]; max: [number, number, number] }): PrintToolRest {
  return {
    document: vi.fn(async (id: string) => ({ id, name: "Enclosure", default_branch: "main" })),
    head: vi.fn(async () => ({
      id: "b1",
      name: "main",
      seq: 1,
      doc: {
        id: "doc1",
        name: "Enclosure",
        tabs: {
          t1: {
            id: "t1",
            name: "Part Studio 1",
            order: "V",
            kind: { type: "part_studio" as const, variables: {}, features: {} },
          },
        },
      },
    })),
    regenerate: vi.fn(async () => ({
      tab_id: "t1",
      status: "ok",
      bodies: [
        {
          id: "body_1",
          name: "Part 1",
          kind: "solid",
          positions: "",
          faces: [],
          edges: [],
          bbox,
          mass: { volume: 12500, area: 4200, com: [0, 0, 0] as [number, number, number] },
        },
      ],
    })),
    exportFile: vi.fn(async (_id, _branch, _tab, format) => ({
      bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x00]),
      filename: `Enclosure.${format}`,
      type: format === "3mf" ? "model/3mf" : "model/stl",
    })),
    exportAudit: vi.fn(async () => ({ ok: true })),
  };
}

describe("belt_pulley_calc", () => {
  it("computes exact GT2 pitch diameters, belt length, wrap angle, teeth in mesh, and ratio", () => {
    const res = calculateBeltDrive({
      profile: "gt2",
      teeth_1: 20,
      teeth_2: 60,
      center_distance_mm: 100,
    }) as Record<string, any>;

    expect(res.ok).toBe(true);
    expect(res.pitch_mm).toBe(2.0);
    expect(res.pulley_1.pitch_diameter_mm).toBeCloseTo((20 * 2.0) / Math.PI, 4);
    expect(res.pulley_2.pitch_diameter_mm).toBeCloseTo((60 * 2.0) / Math.PI, 4);
    expect(res.speed_ratio).toBeCloseTo(3.0, 4);
    // Standard 20T-60T GT2 at 100mm center distance: L ≈ 2*100 + pi*(12.7324+38.1972)/2 + (25.4648)^2/(4*100) ≈ 281.62 mm
    expect(res.exact_belt_length_mm).toBeCloseTo(281.62, 1);
    expect(res.standard_belt_teeth).toBe(141);
    expect(res.teeth_in_mesh_small).toBeGreaterThanOrEqual(8);
    expect(res.warnings).toEqual([]);
  });

  it("solves exact center distance from a known closed-loop belt tooth count (round-trip)", () => {
    const forward = calculateBeltDrive({
      profile: "htd5m",
      teeth_1: 16,
      teeth_2: 32,
      center_distance_mm: 150,
    }) as Record<string, any>;
    expect(forward.ok).toBe(true);

    const reverse = calculateBeltDrive({
      profile: "htd5m",
      teeth_1: 16,
      teeth_2: 32,
      belt_length_mm: forward.exact_belt_length_mm,
    }) as Record<string, any>;
    expect(reverse.ok).toBe(true);
    expect(reverse.center_distance_mm).toBeCloseTo(150, 3);
  });

  it("supports all 5 belt profiles and warns when fewer than 6 teeth are in mesh", () => {
    for (const profile of ["gt2", "htd3m", "htd5m", "t2_5", "mxl"] as const) {
      const r = calculateBeltDrive({ profile, teeth_1: 20, teeth_2: 20, center_distance_mm: 80 });
      expect(r.ok).toBe(true);
    }

    const tight = calculateBeltDrive({
      profile: "gt2",
      teeth_1: 10,
      teeth_2: 100,
      center_distance_mm: 55,
    }) as Record<string, any>;
    expect(tight.ok).toBe(true);
    expect(tight.teeth_in_mesh_small).toBeLessThan(6);
    expect(tight.warnings.length).toBeGreaterThan(0);
  });
});

describe("printMcpTools (export_for_slicer & belt_pulley_calc)", () => {
  it("exports 3MF and returns slicer launch URI when part fits printer bed", async () => {
    const rest = makeMockRest({ min: [0, 0, 0], max: [120, 90, 45] });
    const tools = printMcpTools(rest);
    const tool = tools.find((t) => t.name === "export_for_slicer")!;
    expect(tool).toBeDefined();

    const res = (await tool.run({
      document_id: "doc1",
      printer: "bambu_x1c",
      slicer: "bambustudio",
      format: "3mf",
    })) as Record<string, any>;

    expect(res.ok).toBe(true);
    expect(res.fits_bed).toBe(true);
    expect(res.needs_rotation).toBe(false);
    expect(res.split_recommendation).toBeNull();
    expect(res.slicer_uri).toMatch(/^bambustudio:\/\/open\?file=/);
    expect(res.bytes).toBe(6);
    expect(rest.exportFile).toHaveBeenCalledWith("doc1", "main", "t1", "3mf", undefined);
  });

  it("recommends rotation when rotating fits a Prusa MK4 bed", async () => {
    const rest = makeMockRest({ min: [0, 0, 0], max: [190, 235, 40] });
    const tool = printMcpTools(rest).find((t) => t.name === "export_for_slicer")!;

    const res = (await tool.run({
      document_id: "doc1",
      printer: "Prusa MK4",
      format: "stl",
    })) as Record<string, any>;

    expect(res.ok).toBe(true);
    expect(res.fits_bed).toBe(true);
    expect(res.needs_rotation).toBe(true);
    expect(res.recommended_orientation).toEqual(["y", "x", "z"]);
    expect(res.slicer).toBe("prusaslicer");
    expect(res.slicer_uri).toMatch(/^prusaslicer:\/\/open\?file=/);
  });

  it("recommends split_with_pins when part exceeds build volume", async () => {
    const rest = makeMockRest({ min: [-160, -50, 0], max: [160, 50, 60] }); // 320 x 100 x 60 mm
    const tool = printMcpTools(rest).find((t) => t.name === "export_for_slicer")!;

    const res = (await tool.run({
      document_id: "doc1",
      printer: "bambu_a1_mini",
    })) as Record<string, any>;

    expect(res.ok).toBe(true);
    expect(res.fits_bed).toBe(false);
    expect(res.split_recommendation).toMatchObject({
      needed: true,
      tool: "add_split_with_pins",
      axis: "x",
      total_pieces: 2,
    });
    expect(res.summary).toContain("add_split_with_pins");
  });

  it("supports custom bed_mm and runs belt_pulley_calc via ToolDef", async () => {
    const rest = makeMockRest({ min: [0, 0, 0], max: [100, 100, 100] });
    const tools = printMcpTools(rest);
    const exporter = tools.find((t) => t.name === "export_for_slicer")!;
    const calc = tools.find((t) => t.name === "belt_pulley_calc")!;

    const customRes = (await exporter.run({
      document_id: "doc1",
      bed_mm: [150, 150, 150],
      slicer: "orcaslicer",
    })) as Record<string, any>;
    expect(customRes.ok).toBe(true);
    expect(customRes.fits_bed).toBe(true);
    expect(customRes.slicer_uri).toMatch(/^orcaslicer:\/\/open\?file=/);

    const calcRes = (await calc.run({
      profile: "gt2",
      teeth_1: 20,
      teeth_2: 40,
      belt_teeth: 100,
    })) as Record<string, any>;
    expect(calcRes.ok).toBe(true);
    expect(calcRes.speed_ratio).toBe(2);
    expect(calcRes.standard_belt_length_mm).toBe(200);
  });
});
