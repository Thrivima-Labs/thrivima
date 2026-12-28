/**
 * Multi-physics simulation MCP tools:
 * - `run_thermal_fea` (steady-state 3D heat conduction & convection)
 * - `run_modal_fea` (natural vibration frequencies & mass participation)
 * - `run_buckling_fea` (linear eigenvalue buckling load factor)
 * - `run_fatigue_fea` (S-N fatigue life with Goodman/Gerber/Soderberg)
 * - `run_airflow_cfd` (3D D3Q19 LBM enclosure airflow + thermal convection)
 * - `run_beam_fea` (1D 3D-space 12-DOF Euler-Bernoulli frame/beam analysis)
 * - `run_nonlinear_fea` (elasto-plastic bilinear J2 yielding)
 * - `run_drop_impact_fea` (half-sine shock drop-impact analysis)
 */
import type { JsonSchema, ToolDef, ToolResult } from "@graphicad/ai-core";

/** Minimal REST transport interface implemented by `Rest` (and mockable in unit tests). */
export interface MultiphysicsRest {
  multiphysics(
    doc: string,
    branch: string | undefined,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>>;
  document?(id: string): Promise<{ id: string; default_branch?: string }>;
  head?(
    id: string,
    branch: string,
  ): Promise<{
    doc: {
      tabs: Record<string, { id: string; name: string; order: string; kind: { type: string } }>;
    };
  }>;
}

const V3_SCHEMA: JsonSchema = {
  type: "array",
  items: { type: "number" },
  minItems: 3,
  maxItems: 3,
};

const DOC_PROPS: Record<string, JsonSchema> = {
  document_id: { type: "string", minLength: 1, description: "Document id" },
  branch: { type: "string", minLength: 1, description: "Branch name; default main" },
  tab: { type: "string", minLength: 1, description: "Component tab id or name; default first Component" },
  part: { type: "string", minLength: 1, description: "Solid part id or name (when Component has multiple parts)" },
};

const MATERIAL_PROPS: Record<string, JsonSchema> = {
  material: {
    type: "string",
    description: "Material key (al6061, steel1018, pla, petg, abs, asa, pa, resin); defaults to FEA study material or al6061",
  },
  element_size: { type: "number", exclusiveMinimum: 0, description: "Target tetrahedral element size in mm (auto-sized if omitted)" },
};

const INLINE_STRUCTURAL_PROPS: Record<string, JsonSchema> = {
  fixtures: {
    type: "array",
    description: "Optional inline fixtures (overrides stored FEA fixtures)",
    items: {
      type: "object",
      properties: {
        label: { type: "string" },
        faces: { type: "array", items: { type: "string" }, minItems: 1 },
        fix: { type: "array", items: { type: "string", enum: ["x", "y", "z", "all"] } },
      },
      required: ["faces"],
      additionalProperties: false,
    },
  },
  loads: {
    type: "array",
    description: "Optional inline loads (overrides stored FEA loads)",
    items: {
      type: "object",
      properties: {
        label: { type: "string" },
        type: { type: "string", enum: ["force", "pressure", "gravity", "acceleration"] },
        faces: { type: "array", items: { type: "string" } },
        force_n: { type: "number" },
        direction: { description: "Direction string ('-z', '+x', …) or [x,y,z]" },
        mpa: { type: "number" },
        g_m_s2: { type: "number" },
        vector_m_s2: V3_SCHEMA,
      },
      required: ["type"],
      additionalProperties: false,
    },
  },
};

const schema = (properties: Record<string, JsonSchema>, required: string[] = ["document_id"]): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

async function resolveContext(
  rest: MultiphysicsRest,
  args: Record<string, unknown>,
): Promise<{ ok: true; docId: string; branch: string | undefined; tab: string } | { ok: false; error: string }> {
  const docId = String(args.document_id ?? "");
  if (!docId) return { ok: false, error: "document_id is required" };
  let branch = typeof args.branch === "string" && args.branch.trim() ? args.branch : undefined;
  let tab = typeof args.tab === "string" && args.tab.trim() ? args.tab : undefined;

  if ((!tab || !branch) && rest.document && rest.head) {
    const info = await rest.document(docId);
    branch = branch ?? info.default_branch ?? "main";
    const h = await rest.head(info.id, branch);
    const tabs = Object.values(h.doc.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
    const want = tab?.toLowerCase();
    const found = want
      ? tabs.find((t) => t.id === tab || t.name.toLowerCase() === want)
      : tabs.find((t) => t.kind.type === "part_studio");
    if (!found) {
      return {
        ok: false,
        error: tab ? `No Component tab ${JSON.stringify(tab)}` : "This document has no Component tab.",
      };
    }
    tab = found.id;
  }

  return { ok: true, docId, branch, tab: tab ?? "part_studio" };
}

async function dispatch(
  rest: MultiphysicsRest,
  kind: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const ctx = await resolveContext(rest, args);
  if (!ctx.ok) return ctx;

  const { document_id: _d, branch: _b, tab: _t, part, element_size, material, ...restParams } = args;
  const body: Record<string, unknown> = {
    tab: ctx.tab,
    kind,
    ...(part != null ? { part } : {}),
    ...(element_size != null ? { element_size } : {}),
    ...(material != null ? { material } : {}),
    params: restParams,
  };
  try {
    const out = await rest.multiphysics(ctx.docId, ctx.branch, body);
    return { ok: typeof out.ok === "boolean" ? out.ok : true, ...out };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

export function multiphysicsMcpTools(rest: MultiphysicsRest): ToolDef[] {
  return [
    {
      name: "run_thermal_fea",
      description:
        "Run steady-state 3D thermal FEA on a solid part: computes min/max/avg temperatures (°C), peak heat flux (W/m²), and thermal resistance (°C/W) under fixed temperature, heat flux, heat power, convective cooling, and volumetric heat generation boundary conditions.",
      parameters: schema({
        ...DOC_PROPS,
        ...MATERIAL_PROPS,
        conductivity_w_mk: { type: "number", exclusiveMinimum: 0, description: "Thermal conductivity W/(m·K); defaults from material" },
        bcs: {
          type: "array",
          description: "Thermal boundary conditions on B-rep face refs",
          items: {
            type: "object",
            properties: {
              kind: { type: "string", enum: ["fixed_temp", "heat_flux", "heat_power", "convection"] },
              label: { type: "string" },
              faces: { type: "array", items: { type: "string" }, minItems: 1 },
              temp_c: { type: "number", description: "Fixed temperature (°C) for fixed_temp" },
              flux_w_m2: { type: "number", description: "Heat flux (W/m²) for heat_flux" },
              power_w: { type: "number", description: "Total face heat power (W) for heat_power" },
              h_w_m2k: { type: "number", minimum: 0, description: "Convection coefficient W/(m²·K) for convection" },
              ambient_c: { type: "number", description: "Ambient air temperature (°C, default 25)" },
            },
            required: ["kind", "faces"],
            additionalProperties: false,
          },
        },
        ambient_h_w_m2k: { type: "number", minimum: 0, description: "Shorthand convective cooling h W/(m²·K) applied to all boundary faces" },
        ambient_c: { type: "number", description: "Ambient temperature °C for ambient_h_w_m2k (default 25)" },
        heat_gen_w_m3: { type: "number", description: "Volumetric heat generation, W/m³" },
        total_power_w: { type: "number", description: "Total internal heat generation spread over part volume, W" },
      }),
      example: {
        document_id: "doc-id",
        material: "al6061",
        total_power_w: 15,
        ambient_h_w_m2k: 25,
        ambient_c: 25,
      },
      run: (args) => dispatch(rest, "thermal", args),
    },

    {
      name: "run_modal_fea",
      description:
        "Run 3D modal vibration analysis (K φ = ω² M φ) on a solid part: computes lowest natural frequencies (Hz), effective modal mass participation ratios [X, Y, Z], and mode convergence. Supports constrained (stored or inline fixtures) or free-free vibration.",
      parameters: schema({
        ...DOC_PROPS,
        ...MATERIAL_PROPS,
        n_modes: { type: "integer", minimum: 1, maximum: 30, description: "Number of lowest modes to extract (default 6)" },
        fixtures: INLINE_STRUCTURAL_PROPS.fixtures,
      }),
      example: { document_id: "doc-id", material: "al6061", n_modes: 6 },
      run: (args) => dispatch(rest, "modal", args),
    },

    {
      name: "run_buckling_fea",
      description:
        "Run 3D linear eigenvalue buckling analysis ((K + λ K_g) φ = 0) on a solid part under its static pre-stress: returns the critical buckling load factor λ_cr (buckles at λ_cr × applied load) and lowest positive buckling modes.",
      parameters: schema({
        ...DOC_PROPS,
        ...MATERIAL_PROPS,
        n_modes: { type: "integer", minimum: 1, maximum: 12, description: "Number of positive buckling modes to extract (default 4)" },
        ...INLINE_STRUCTURAL_PROPS,
      }),
      example: { document_id: "doc-id", material: "steel1018", n_modes: 4 },
      run: (args) => dispatch(rest, "buckling", args),
    },

    {
      name: "run_fatigue_fea",
      description:
        "Run S-N high-cycle fatigue life analysis on a solid part using Goodman, Gerber, or Soderberg mean-stress correction and Basquin S-N curve: returns min cycles to failure, infinite-life fatigue safety factor, critical location, and % infinite-life elements.",
      parameters: schema({
        ...DOC_PROPS,
        ...MATERIAL_PROPS,
        criterion: { type: "string", enum: ["goodman", "gerber", "soderberg"], description: "Mean-stress criterion (default goodman)" },
        load_ratio_r: { type: "number", minimum: -10, exclusiveMaximum: 1, description: "Stress ratio R = sigma_min/sigma_max (0 pulsating, -1 fully reversed)" },
        kt: { type: "number", exclusiveMinimum: 0, description: "Fatigue stress concentration factor Kt (default 1.0)" },
        ultimate_mpa: { type: "number", exclusiveMinimum: 0, description: "Ultimate tensile strength Sut, MPa" },
        yield_mpa: { type: "number", exclusiveMinimum: 0, description: "Yield strength Sy, MPa" },
        endurance_mpa: { type: "number", exclusiveMinimum: 0, description: "Base endurance limit Se', MPa" },
        k_surface: { type: "number", exclusiveMinimum: 0, maximum: 1, description: "Marin surface factor (default 1.0)" },
        k_size: { type: "number", exclusiveMinimum: 0, maximum: 1, description: "Marin size factor (default 1.0)" },
        k_reliability: { type: "number", exclusiveMinimum: 0, maximum: 1, description: "Marin reliability factor (default 1.0)" },
        n_endurance: { type: "number", exclusiveMinimum: 1000, description: "Endurance knee cycles Ne (default 1e6)" },
        ...INLINE_STRUCTURAL_PROPS,
      }),
      example: { document_id: "doc-id", criterion: "goodman", load_ratio_r: 0, kt: 1.2 },
      run: (args) => dispatch(rest, "fatigue", args),
    },

    {
      name: "run_airflow_cfd",
      description:
        "Run 3D D3Q19 Lattice-Boltzmann (LBM) airflow CFD with Smagorinsky stabilization and thermal air convection around/inside a part or enclosure: computes velocity field stats, pressure drop (Pa), volumetric flow rate (L/min & CFM), outlet & peak air temperatures (°C), thermal resistance (°C/W), and stagnation fraction.",
      parameters: schema({
        ...DOC_PROPS,
        inlet_face: { type: "string", enum: ["-x", "+x", "-y", "+y", "-z", "+z"], description: "Inlet bounding-box face (default -x)" },
        outlet_face: { type: "string", enum: ["-x", "+x", "-y", "+y", "-z", "+z"], description: "Outlet bounding-box face (default opposite of inlet_face)" },
        inlet_velocity_m_s: { type: "number", exclusiveMinimum: 0, description: "Inlet air speed in m/s (default 2.0)" },
        inlet_temp_c: { type: "number", description: "Inlet air temperature in °C (default 25)" },
        resolution: { type: "integer", minimum: 8, maximum: 48, description: "Max voxel grid cells along longest axis (default 24, max 48)" },
        max_steps: { type: "integer", minimum: 40, maximum: 1500, description: "Max LBM iterations (default 320)" },
        padding_mm: { type: "number", minimum: 0, description: "External air padding around part bounding box in mm (default 0 for internal cavity)" },
        heat_sources: {
          type: "array",
          description: "Internal volumetric heat sources in the airflow",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              center_mm: V3_SCHEMA,
              radius_mm: { type: "number", exclusiveMinimum: 0 },
              power_w: { type: "number", exclusiveMinimum: 0 },
            },
            required: ["center_mm", "power_w"],
            additionalProperties: false,
          },
        },
      }),
      example: {
        document_id: "doc-id",
        inlet_face: "-x",
        outlet_face: "+x",
        inlet_velocity_m_s: 2.5,
        inlet_temp_c: 25,
        padding_mm: 10,
      },
      run: (args) => dispatch(rest, "cfd", args),
    },

    {
      name: "run_beam_fea",
      description:
        "Run 1D 3D-space 12-DOF Euler-Bernoulli beam/frame structural analysis: either pass explicit nodes & members or auto-extract members from the Component's Frame features. Returns max displacement (mm), axial/bending/von-Mises stresses (MPa), member end forces/moments, utilization, and safety factor.",
      parameters: schema({
        document_id: DOC_PROPS.document_id,
        branch: DOC_PROPS.branch,
        tab: DOC_PROPS.tab,
        material: MATERIAL_PROPS.material,
        e_mpa: { type: "number", exclusiveMinimum: 0, description: "Young's modulus override, MPa" },
        poisson: { type: "number", description: "Poisson's ratio override" },
        yield_mpa: { type: "number", exclusiveMinimum: 0, description: "Yield strength override, MPa" },
        section: {
          type: "object",
          description: "Default cross-section preset (rect, tube, pipe, i_beam, or custom)",
          properties: {
            kind: { type: "string", enum: ["rect", "tube", "pipe", "i_beam", "custom"] },
            width_mm: { type: "number" },
            height_mm: { type: "number" },
            wall_mm: { type: "number" },
            outer_diameter_mm: { type: "number" },
            flange_mm: { type: "number" },
            web_mm: { type: "number" },
            area_mm2: { type: "number" },
            iy_mm4: { type: "number" },
            iz_mm4: { type: "number" },
            j_mm4: { type: "number" },
            cy_mm: { type: "number" },
            cz_mm: { type: "number" },
          },
          required: ["kind"],
          additionalProperties: false,
        },
        nodes: { type: "array", items: V3_SCHEMA, description: "Node coordinates [x, y, z] in mm (omit to auto-extract from Frame features)" },
        members: {
          type: "array",
          description: "Beam members connecting node indices",
          items: {
            type: "object",
            properties: {
              label: { type: "string" },
              start_node: { type: "integer", minimum: 0 },
              end_node: { type: "integer", minimum: 0 },
              section: { type: "object" },
              up: V3_SCHEMA,
            },
            required: ["start_node", "end_node"],
            additionalProperties: false,
          },
        },
        supports: {
          type: "array",
          description: "Nodal supports (fixed, pinned, or custom)",
          items: {
            type: "object",
            properties: {
              node: { type: "integer", minimum: 0 },
              kind: { type: "string", enum: ["fixed", "pinned", "custom"] },
              fixed_disp: { type: "array", items: { type: "boolean" }, minItems: 3, maxItems: 3 },
              fixed_rot: { type: "array", items: { type: "boolean" }, minItems: 3, maxItems: 3 },
            },
            required: ["node"],
            additionalProperties: false,
          },
        },
        nodal_loads: {
          type: "array",
          description: "Concentrated nodal forces (N) and moments (N·mm)",
          items: {
            type: "object",
            properties: {
              node: { type: "integer", minimum: 0 },
              force_n: V3_SCHEMA,
              moment_n_mm: V3_SCHEMA,
            },
            required: ["node"],
            additionalProperties: false,
          },
        },
        distributed_loads: {
          type: "array",
          description: "Uniform distributed loads along members (N/mm)",
          items: {
            type: "object",
            properties: {
              member: { type: "integer", minimum: 0 },
              load_n_per_mm: V3_SCHEMA,
            },
            required: ["member", "load_n_per_mm"],
            additionalProperties: false,
          },
        },
      }),
      example: {
        document_id: "doc-id",
        material: "steel1018",
        nodes: [[0, 0, 0], [500, 0, 0]],
        members: [{ start_node: 0, end_node: 1 }],
        supports: [{ node: 0, kind: "fixed" }],
        nodal_loads: [{ node: 1, force_n: [0, 0, -1000] }],
      },
      run: (args) => dispatch(rest, "beam", args),
    },

    {
      name: "run_nonlinear_fea",
      description:
        "Run 3D nonlinear elasto-plastic FEA with bilinear J2 von Mises yielding (incremental secant-modulus iteration): computes peak plastic strain, yielded volume %, post-yield displacement and stress, and yield safety factor.",
      parameters: schema({
        ...DOC_PROPS,
        ...MATERIAL_PROPS,
        yield_mpa: { type: "number", exclusiveMinimum: 0, description: "Yield strength override, MPa" },
        tangent_modulus_mpa: { type: "number", exclusiveMinimum: 0, description: "Post-yield tangent modulus Et, MPa (default 0.05 * E)" },
        n_steps: { type: "integer", minimum: 1, maximum: 20, description: "Incremental load steps (default 5)" },
        max_iter_per_step: { type: "integer", minimum: 1, maximum: 50, description: "Max secant iterations per step (default 15)" },
        tol: { type: "number", exclusiveMinimum: 0, description: "Convergence tolerance (default 1e-3)" },
        ...INLINE_STRUCTURAL_PROPS,
      }),
      example: { document_id: "doc-id", material: "al6061", n_steps: 5 },
      run: (args) => dispatch(rest, "nonlinear", args),
    },

    {
      name: "run_drop_impact_fea",
      description:
        "Run 3D drop-impact shock simulation: computes impact velocity sqrt(2gh), half-sine peak deceleration G-load, shock inertia structural stress & deflection, safety factor, and optional post-yield plastic strain check. Auto-detects the impact contact face if no fixtures are set.",
      parameters: schema({
        ...DOC_PROPS,
        ...MATERIAL_PROPS,
        drop_height_mm: { type: "number", exclusiveMinimum: 0, description: "Drop height in mm (default 1000 mm = 1 m)" },
        impact_direction: { description: "Fall/impact direction ('-z', '+x', …) or [x, y, z] (default '-z')" },
        impact_duration_ms: { type: "number", exclusiveMinimum: 0, description: "Half-sine shock pulse duration in ms (default 2.0 ms)" },
        contact_stiffness_n_per_mm: { type: "number", exclusiveMinimum: 0, description: "Optional floor contact stiffness (N/mm) to derive impact_duration_ms automatically" },
        run_plastic_check: { type: "boolean", description: "Run elasto-plastic check if linear shock stress exceeds yield (default true)" },
        tangent_modulus_ratio: { type: "number", exclusiveMinimum: 0, maximum: 0.5, description: "Post-yield Et/E ratio for plastic check (default 0.05)" },
        fixtures: INLINE_STRUCTURAL_PROPS.fixtures,
      }),
      example: {
        document_id: "doc-id",
        material: "abs",
        drop_height_mm: 1000,
        impact_direction: "-z",
        impact_duration_ms: 2.0,
      },
      run: (args) => dispatch(rest, "drop_impact", args),
    },
  ];
}
