/**
 * Unit tests for all 8 multi-physics MCP tools using a mock `MultiphysicsRest`.
 */
import { describe, expect, it, vi } from "vitest";
import { multiphysicsMcpTools, type MultiphysicsRest } from "./multiphysicsTools";

function makeMockRest() {
  const calls: { doc: string; branch: string | undefined; body: Record<string, unknown> }[] = [];
  const multiphysics = vi.fn(async (doc: string, branch: string | undefined, body: Record<string, unknown>) => {
    calls.push({ doc, branch, body });
    return {
      ok: true,
      kind: body.kind,
      sentence: `mock ${String(body.kind)} solved`,
      result: { mocked: true },
    };
  });
  const rest: MultiphysicsRest = {
    multiphysics,
    document: async (id) => ({ id, default_branch: "main" }),
    head: async () => ({
      doc: {
        tabs: {
          ps1: { id: "ps1", name: "Component", order: "a", kind: { type: "part_studio" } },
        },
      },
    }),
  };
  return { rest, calls, multiphysics };
}

describe("multiphysicsMcpTools", () => {
  it("registers all 8 multi-physics tools with valid JSON schemas", () => {
    const { rest } = makeMockRest();
    const tools = multiphysicsMcpTools(rest);
    const names = tools.map((t) => t.name);
    expect(names).toEqual([
      "run_thermal_fea",
      "run_modal_fea",
      "run_buckling_fea",
      "run_fatigue_fea",
      "run_airflow_cfd",
      "run_beam_fea",
      "run_nonlinear_fea",
      "run_drop_impact_fea",
    ]);
    for (const t of tools) {
      expect(t.description.length).toBeGreaterThan(20);
      expect(t.parameters.type).toBe("object");
      expect(t.parameters.required).toContain("document_id");
    }
  });

  it("dispatches run_thermal_fea with thermal BCs and conductivity", async () => {
    const { rest, calls } = makeMockRest();
    const tool = multiphysicsMcpTools(rest).find((t) => t.name === "run_thermal_fea")!;
    const out = await tool.run({
      document_id: "doc-1",
      material: "al6061",
      conductivity_w_mk: 167,
      total_power_w: 20,
      bcs: [{ kind: "convection", faces: ["face:top"], h_w_m2k: 30, ambient_c: 25 }],
    });
    expect(out).toMatchObject({ ok: true, kind: "thermal" });
    expect(calls[0]).toMatchObject({
      doc: "doc-1",
      branch: "main",
      body: {
        tab: "ps1",
        kind: "thermal",
        material: "al6061",
        params: {
          conductivity_w_mk: 167,
          total_power_w: 20,
          bcs: [{ kind: "convection", faces: ["face:top"], h_w_m2k: 30, ambient_c: 25 }],
        },
      },
    });
  });

  it("dispatches run_modal_fea and run_buckling_fea with mode counts", async () => {
    const { rest, calls } = makeMockRest();
    const tools = multiphysicsMcpTools(rest);
    const modal = tools.find((t) => t.name === "run_modal_fea")!;
    const buckling = tools.find((t) => t.name === "run_buckling_fea")!;

    const r1 = await modal.run({ document_id: "doc-1", branch: "dev", n_modes: 8, material: "steel1018" });
    expect(r1).toMatchObject({ ok: true, kind: "modal" });
    expect(calls[0].branch).toBe("dev");
    expect(calls[0].body).toMatchObject({ kind: "modal", material: "steel1018", params: { n_modes: 8 } });

    const r2 = await buckling.run({ document_id: "doc-1", n_modes: 3 });
    expect(r2).toMatchObject({ ok: true, kind: "buckling" });
    expect(calls[1].body).toMatchObject({ kind: "buckling", params: { n_modes: 3 } });
  });

  it("dispatches run_fatigue_fea with mean-stress criterion and Marin factors", async () => {
    const { rest, calls } = makeMockRest();
    const tool = multiphysicsMcpTools(rest).find((t) => t.name === "run_fatigue_fea")!;
    const out = await tool.run({
      document_id: "doc-1",
      criterion: "gerber",
      load_ratio_r: -1,
      kt: 1.5,
      k_surface: 0.85,
    });
    expect(out).toMatchObject({ ok: true, kind: "fatigue" });
    expect(calls[0].body).toMatchObject({
      kind: "fatigue",
      params: { criterion: "gerber", load_ratio_r: -1, kt: 1.5, k_surface: 0.85 },
    });
  });

  it("dispatches run_airflow_cfd with inlet/outlet and heat sources", async () => {
    const { rest, calls } = makeMockRest();
    const tool = multiphysicsMcpTools(rest).find((t) => t.name === "run_airflow_cfd")!;
    const out = await tool.run({
      document_id: "doc-1",
      inlet_face: "-x",
      outlet_face: "+x",
      inlet_velocity_m_s: 3.0,
      inlet_temp_c: 22,
      heat_sources: [{ label: "SoC", center_mm: [50, 25, 10], radius_mm: 8, power_w: 15 }],
    });
    expect(out).toMatchObject({ ok: true, kind: "cfd" });
    expect(calls[0].body).toMatchObject({
      kind: "cfd",
      params: {
        inlet_face: "-x",
        outlet_face: "+x",
        inlet_velocity_m_s: 3.0,
        inlet_temp_c: 22,
      },
    });
  });

  it("dispatches run_beam_fea with 3D nodes, members, supports, and loads", async () => {
    const { rest, calls } = makeMockRest();
    const tool = multiphysicsMcpTools(rest).find((t) => t.name === "run_beam_fea")!;
    const out = await tool.run({
      document_id: "doc-1",
      material: "steel1018",
      nodes: [[0, 0, 0], [500, 0, 0]],
      members: [{ start_node: 0, end_node: 1, label: "Boom" }],
      supports: [{ node: 0, kind: "fixed" }],
      nodal_loads: [{ node: 1, force_n: [0, 0, -500] }],
    });
    expect(out).toMatchObject({ ok: true, kind: "beam" });
    expect(calls[0].body).toMatchObject({
      kind: "beam",
      material: "steel1018",
      params: {
        nodes: [[0, 0, 0], [500, 0, 0]],
        supports: [{ node: 0, kind: "fixed" }],
      },
    });
  });

  it("dispatches run_nonlinear_fea and run_drop_impact_fea", async () => {
    const { rest, calls } = makeMockRest();
    const tools = multiphysicsMcpTools(rest);
    const nl = tools.find((t) => t.name === "run_nonlinear_fea")!;
    const drop = tools.find((t) => t.name === "run_drop_impact_fea")!;

    const r1 = await nl.run({
      document_id: "doc-1",
      yield_mpa: 276,
      tangent_modulus_mpa: 3500,
      n_steps: 6,
    });
    expect(r1).toMatchObject({ ok: true, kind: "nonlinear" });
    expect(calls[0].body).toMatchObject({
      kind: "nonlinear",
      params: { yield_mpa: 276, tangent_modulus_mpa: 3500, n_steps: 6 },
    });

    const r2 = await drop.run({
      document_id: "doc-1",
      drop_height_mm: 1200,
      impact_direction: "-z",
      impact_duration_ms: 1.5,
      run_plastic_check: true,
    });
    expect(r2).toMatchObject({ ok: true, kind: "drop_impact" });
    expect(calls[1].body).toMatchObject({
      kind: "drop_impact",
      params: {
        drop_height_mm: 1200,
        impact_direction: "-z",
        impact_duration_ms: 1.5,
        run_plastic_check: true,
      },
    });
  });

  it("works with a minimal MultiphysicsRest (no document/head) and surfaces errors cleanly", async () => {
    const minimal: MultiphysicsRest = {
      multiphysics: vi.fn(async () => {
        throw new Error("kernel unavailable");
      }),
    };
    const tool = multiphysicsMcpTools(minimal).find((t) => t.name === "run_thermal_fea")!;
    const res = await tool.run({ document_id: "doc-x", tab: "t9" });
    expect(res).toEqual({ ok: false, error: "kernel unavailable" });
  });
});
