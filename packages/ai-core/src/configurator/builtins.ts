/**
 * Built-in parametric configurators for GraphiCAD:
 *  1. `gridfinity_bin`        — 42mm Gridfinity storage bin (7mm Z units)
 *  2. `gridfinity_baseplate`  — 42mm Gridfinity grid baseplate
 *  3. `project_enclosure`     — Electronics project enclosure with bosses & vents
 *  4. `cabinet_carcass`       — Parametric cabinet/shelf carcass + cut-list summary
 *  5. `steel_connection`      — Structural steel base / end plate with bolt pattern & gussets
 *
 * Every generator emits standard GraphiCAD tool calls (`set_variables`,
 * `create_sketch`, `add_extrude`, `add_hole`, `add_fillet`, `add_shell`, etc.)
 * so the resulting Component is 100% parametric and directly editable.
 */
import type {
  ConfiguratorGenerateOptions,
  ConfiguratorPlan,
  ConfiguratorSpec,
  ConfiguratorStep,
  ConfiguratorValues,
  DesignRule,
} from "./types";

const num = (values: ConfiguratorValues, key: string, fallback: number): number => {
  const v = values[key];
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
};

const bool = (values: ConfiguratorValues, key: string, fallback: boolean): boolean => {
  const v = values[key];
  return typeof v === "boolean" ? v : fallback;
};

const r2 = (n: number): number => Math.round(n * 100) / 100;

const mm = (n: number): string => `${r2(n)} mm`;

function pfx(options?: ConfiguratorGenerateOptions): string {
  const raw = options?.prefix?.trim();
  if (!raw) return "";
  return raw.endsWith("_") ? raw : `${raw}_`;
}

// ------------------------------------------------------------------ 1. Gridfinity Bin

const GRIDFINITY_BIN_RULES: readonly DesignRule[] = [
  {
    id: "gf_bin_min_wall",
    name: "Thin FDM wall warning",
    when: "wall_mm < 1.0",
    actions: [
      {
        type: "warn",
        message: "Wall thickness {wall_mm} mm is under 1.0 mm; use at least 2 perimeters (1.2 mm) for rigid bins.",
      },
    ],
  },
  {
    id: "gf_bin_large_footprint",
    name: "Large footprint print-bed advisory",
    when: "units_x * units_y > 24",
    actions: [
      {
        type: "warn",
        message: "Footprint {units_x}x{units_y} exceeds 24 Gridfinity units; verify printer bed dimensions.",
      },
    ],
  },
];

export const GRIDFINITY_BIN_CONFIGURATOR: ConfiguratorSpec = {
  id: "gridfinity_bin",
  name: "Gridfinity Storage Bin",
  category: "storage",
  version: "1.0.0",
  description:
    "Standard 42 mm Gridfinity modular storage bin with 7 mm height increments, base foot profile, hollow shell, optional 6×2 mm magnet bores, stacking lip, and front label tab.",
  tags: ["gridfinity", "3d-printing", "storage", "organizer"],
  params: [
    { name: "units_x", type: "integer", label: "Width (X units)", group: "Grid Size", unit: "u", default: 2, min: 1, max: 8, step: 1, description: "42 mm per unit along X" },
    { name: "units_y", type: "integer", label: "Depth (Y units)", group: "Grid Size", unit: "u", default: 1, min: 1, max: 8, step: 1, description: "42 mm per unit along Y" },
    { name: "units_z", type: "integer", label: "Height (Z units)", group: "Grid Size", unit: "u", default: 3, min: 1, max: 12, step: 1, description: "7 mm per unit along Z" },
    { name: "wall_mm", type: "number", label: "Wall thickness", group: "Geometry", unit: "mm", default: 1.2, min: 0.8, max: 4.0, step: 0.2 },
    { name: "base_magnet_holes", type: "boolean", label: "Base magnet holes", group: "Features", default: true, description: "6.2 mm × 2.2 mm bottom corner magnet bores per cell" },
    { name: "stacking_lip", type: "boolean", label: "Stacking lip", group: "Features", default: true, description: "Upper perimeter lip for stacking bins" },
    { name: "label_tab", type: "boolean", label: "Front label tab", group: "Features", default: false, description: "Angled interior label shelf along the front wall" },
  ],
  rules: GRIDFINITY_BIN_RULES,
  generate(values, options): ConfiguratorPlan {
    const ux = Math.round(num(values, "units_x", 2));
    const uy = Math.round(num(values, "units_y", 1));
    const uz = Math.round(num(values, "units_z", 3));
    const wall = num(values, "wall_mm", 1.2);
    const magnetHoles = bool(values, "base_magnet_holes", true);
    const stackingLip = bool(values, "stacking_lip", true);
    const labelTab = bool(values, "label_tab", false);

    const k = pfx(options);
    const plane = options?.plane ?? "plane:top";
    const pitch = 42;
    const clearance = 0.5;
    const outerW = r2(ux * pitch - clearance);
    const outerD = r2(uy * pitch - clearance);
    const footH = 4.75;
    const bodyH = r2(uz * 7);
    const lipH = stackingLip ? 4.4 : 0;
    const totalH = r2(footH + bodyH + lipH);

    const variables: Record<string, string> = {
      [`${k}gf_pitch`]: "42 mm",
      [`${k}gf_clearance`]: "0.5 mm",
      [`${k}gf_units_x`]: String(ux),
      [`${k}gf_units_y`]: String(uy),
      [`${k}gf_units_z`]: String(uz),
      [`${k}gf_width`]: `${k}gf_units_x * ${k}gf_pitch - ${k}gf_clearance`,
      [`${k}gf_depth`]: `${k}gf_units_y * ${k}gf_pitch - ${k}gf_clearance`,
      [`${k}gf_foot_h`]: mm(footH),
      [`${k}gf_body_h`]: `${k}gf_units_z * 7 mm`,
      [`${k}gf_wall`]: mm(wall),
      [`${k}gf_corner_r`]: "3.75 mm",
    };

    const steps: ConfiguratorStep[] = [
      {
        tool: "set_variables",
        args: { variables },
        note: "Define Gridfinity parametric variables",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Gridfinity Foot Sketch`,
          plane,
          entities: [
            {
              type: "rectangle",
              id: "foot_outer",
              center: [0, 0],
              width: `${k}gf_width - 2.4 mm`,
              height: `${k}gf_depth - 2.4 mm`,
              fixed: true,
            },
          ],
        },
        note: "Sketch Gridfinity locating base foot",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Base Foot`,
          profiles: ["region:foot_outer"],
          depth: `${k}gf_foot_h`,
          operation: "new",
        },
        note: "Extrude locating base foot",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Bin Body Sketch`,
          plane,
          entities: [
            {
              type: "rectangle",
              id: "bin_outer",
              center: [0, 0],
              width: `${k}gf_width`,
              height: `${k}gf_depth`,
              fixed: true,
            },
          ],
        },
        note: "Sketch outer bin perimeter",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Bin Body`,
          profiles: ["region:bin_outer"],
          depth: `${k}gf_foot_h + ${k}gf_body_h`,
          operation: "add",
        },
        note: "Extrude main bin volume",
      },
      {
        tool: "add_fillet",
        args: {
          name: `${k}Outer Corner Fillets`,
          radius: `${k}gf_corner_r`,
          edges: ["vertical_outer_edges"],
        },
        note: "Round outer vertical corners to 3.75 mm Gridfinity standard",
      },
      {
        tool: "add_shell",
        args: {
          name: `${k}Hollow Bin`,
          faces: ["top_face"],
          thickness: `${k}gf_wall`,
        },
        note: "Shell bin from top face",
      },
    ];

    if (stackingLip) {
      steps.push(
        {
          tool: "create_sketch",
          args: {
            name: `${k}Stacking Lip Sketch`,
            plane: "top_face",
            entities: [
              {
                type: "rectangle",
                id: "lip_outer",
                center: [0, 0],
                width: `${k}gf_width`,
                height: `${k}gf_depth`,
                fixed: true,
              },
              {
                type: "rectangle",
                id: "lip_inner",
                center: [0, 0],
                width: `${k}gf_width - 2 * ${k}gf_wall - 1.6 mm`,
                height: `${k}gf_depth - 2 * ${k}gf_wall - 1.6 mm`,
                fixed: true,
              },
            ],
          },
          note: "Sketch upper stacking lip ring",
        },
        {
          tool: "add_extrude",
          args: {
            name: `${k}Stacking Lip`,
            profiles: ["region:lip_ring"],
            depth: "4.4 mm",
            operation: "add",
          },
          note: "Extrude stacking lip",
        },
      );
    }

    if (labelTab) {
      steps.push(
        {
          tool: "create_sketch",
          args: {
            name: `${k}Label Tab Sketch`,
            plane: "top_face",
            entities: [
              {
                type: "rectangle",
                id: "label_shelf",
                center: [0, r2(-(outerD / 2) + wall + 6)],
                width: `${k}gf_width - 2 * ${k}gf_wall`,
                height: "12 mm",
                fixed: true,
              },
            ],
          },
          note: "Sketch front label shelf",
        },
        {
          tool: "add_extrude",
          args: {
            name: `${k}Label Tab`,
            profiles: ["region:label_shelf"],
            depth: "2.4 mm",
            flip: true,
            operation: "add",
          },
          note: "Extrude interior label tab",
        },
      );
    }

    if (magnetHoles) {
      const magnetPoints: Record<string, unknown>[] = [];
      let idx = 1;
      for (let gx = 0; gx < ux; gx++) {
        for (let gy = 0; gy < uy; gy++) {
          const cx = (gx - (ux - 1) / 2) * pitch;
          const cy = (gy - (uy - 1) / 2) * pitch;
          for (const dx of [-13, 13]) {
            for (const dy of [-13, 13]) {
              magnetPoints.push({
                type: "point",
                id: `mag_${idx++}`,
                at: [r2(cx + dx), r2(cy + dy)],
                fixed: true,
              });
            }
          }
        }
      }
      steps.push(
        {
          tool: "create_sketch",
          args: {
            name: `${k}Magnet Hole Centers`,
            plane,
            entities: magnetPoints,
          },
          note: `Place ${magnetPoints.length} Gridfinity 6 mm magnet centers`,
        },
        {
          tool: "add_hole",
          args: {
            name: `${k}Base Magnet Bores`,
            type: "drilled",
            diameter: "6.2 mm",
            end: "blind",
            depth: "2.2 mm",
            points: magnetPoints.map((p) => `spoint:magnet_sketch:${String(p.id)}`),
          },
          note: "Cut 6.2 mm × 2.2 mm magnet pockets",
        },
      );
    }

    return {
      configuratorId: "gridfinity_bin",
      configuratorName: "Gridfinity Storage Bin",
      variables,
      steps,
      summary: `${ux}×${uy}×${uz}U Gridfinity bin (${outerW} × ${outerD} × ${totalH} mm, ${r2(wall)} mm walls${magnetHoles ? `, ${ux * uy * 4} magnet holes` : ""}${stackingLip ? ", stacking lip" : ""}${labelTab ? ", label tab" : ""}).`,
      warnings: [],
      metadata: {
        outer_mm: { x: outerW, y: outerD, z: totalH },
        cells: ux * uy,
        magnet_holes: magnetHoles ? ux * uy * 4 : 0,
      },
    };
  },
};

// ------------------------------------------------------------------ 2. Gridfinity Baseplate

const GRIDFINITY_BASEPLATE_RULES: readonly DesignRule[] = [
  {
    id: "gf_base_magnet_thickness",
    name: "Minimum thickness for magnet pockets",
    when: "magnet_holes > 0 && thickness_mm < 5.0",
    actions: [
      { type: "clamp", target: "thickness_mm", min: 5.0 },
      {
        type: "warn",
        message: "Baseplate thickness increased to 5.0 mm to accommodate 2.2 mm magnet pockets safely.",
      },
    ],
  },
];

export const GRIDFINITY_BASEPLATE_CONFIGURATOR: ConfiguratorSpec = {
  id: "gridfinity_baseplate",
  name: "Gridfinity Baseplate",
  category: "storage",
  version: "1.0.0",
  description:
    "Standard 42 mm Gridfinity modular grid baseplate with tapered cell cutouts, optional magnet pockets, and corner mounting screw holes.",
  tags: ["gridfinity", "baseplate", "3d-printing", "storage"],
  params: [
    { name: "units_x", type: "integer", label: "Columns (X units)", group: "Grid Size", unit: "u", default: 4, min: 1, max: 10, step: 1 },
    { name: "units_y", type: "integer", label: "Rows (Y units)", group: "Grid Size", unit: "u", default: 4, min: 1, max: 10, step: 1 },
    { name: "thickness_mm", type: "number", label: "Baseplate thickness", group: "Geometry", unit: "mm", default: 5.0, min: 4.0, max: 12.0, step: 0.5 },
    { name: "magnet_holes", type: "boolean", label: "Magnet pockets", group: "Features", default: true },
    { name: "screw_holes", type: "boolean", label: "Corner screw holes", group: "Features", default: false },
  ],
  rules: GRIDFINITY_BASEPLATE_RULES,
  generate(values, options): ConfiguratorPlan {
    const ux = Math.round(num(values, "units_x", 4));
    const uy = Math.round(num(values, "units_y", 4));
    const thickness = num(values, "thickness_mm", 5.0);
    const magnetHoles = bool(values, "magnet_holes", true);
    const screwHoles = bool(values, "screw_holes", false);

    const k = pfx(options);
    const plane = options?.plane ?? "plane:top";
    const pitch = 42;
    const width = r2(ux * pitch);
    const depth = r2(uy * pitch);

    const variables: Record<string, string> = {
      [`${k}bp_pitch`]: "42 mm",
      [`${k}bp_units_x`]: String(ux),
      [`${k}bp_units_y`]: String(uy),
      [`${k}bp_width`]: `${k}bp_units_x * ${k}bp_pitch`,
      [`${k}bp_depth`]: `${k}bp_units_y * ${k}bp_pitch`,
      [`${k}bp_thickness`]: mm(thickness),
      [`${k}bp_cell_open`]: "36.2 mm",
    };

    const pocketEntities: Record<string, unknown>[] = [];
    for (let gx = 0; gx < ux; gx++) {
      for (let gy = 0; gy < uy; gy++) {
        const cx = r2((gx - (ux - 1) / 2) * pitch);
        const cy = r2((gy - (uy - 1) / 2) * pitch);
        pocketEntities.push({
          type: "rectangle",
          id: `cell_${gx + 1}_${gy + 1}`,
          center: [cx, cy],
          width: `${k}bp_cell_open`,
          height: `${k}bp_cell_open`,
          fixed: true,
        });
      }
    }

    const steps: ConfiguratorStep[] = [
      {
        tool: "set_variables",
        args: { variables },
        note: "Define baseplate grid variables",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Baseplate Outer Sketch`,
          plane,
          entities: [
            {
              type: "rectangle",
              id: "bp_outer",
              center: [0, 0],
              width: `${k}bp_width`,
              height: `${k}bp_depth`,
              fixed: true,
            },
          ],
        },
        note: "Sketch baseplate outer boundary",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Baseplate Slab`,
          profiles: ["region:bp_outer"],
          depth: `${k}bp_thickness`,
          operation: "new",
        },
        note: "Extrude baseplate body",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Grid Pockets Sketch`,
          plane: "top_face",
          entities: pocketEntities,
        },
        note: `Sketch ${ux * uy} Gridfinity cell cutouts`,
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Grid Cutouts`,
          profiles: pocketEntities.map((e) => `region:${String(e.id)}`),
          depth: `${k}bp_thickness`,
          flip: true,
          operation: "remove",
        },
        note: "Cut grid openings through baseplate",
      },
      {
        tool: "add_fillet",
        args: {
          name: `${k}Baseplate Corner Fillets`,
          radius: "4 mm",
          edges: ["vertical_outer_edges"],
        },
        note: "Round outer corners to 4 mm",
      },
    ];

    if (magnetHoles) {
      const pts: Record<string, unknown>[] = [];
      let n = 1;
      for (let gx = 0; gx < ux; gx++) {
        for (let gy = 0; gy < uy; gy++) {
          const cx = (gx - (ux - 1) / 2) * pitch;
          const cy = (gy - (uy - 1) / 2) * pitch;
          for (const dx of [-13, 13]) {
            for (const dy of [-13, 13]) {
              pts.push({ type: "point", id: `bp_mag_${n++}`, at: [r2(cx + dx), r2(cy + dy)], fixed: true });
            }
          }
        }
      }
      steps.push(
        {
          tool: "create_sketch",
          args: { name: `${k}Baseplate Magnet Sketch`, plane: "top_face", entities: pts },
          note: `Lay out ${pts.length} magnet pocket centers`,
        },
        {
          tool: "add_hole",
          args: {
            name: `${k}Baseplate Magnet Pockets`,
            type: "drilled",
            diameter: "6.2 mm",
            end: "blind",
            depth: "2.2 mm",
            points: pts.map((p) => `spoint:bp_mag:${String(p.id)}`),
          },
          note: "Drill magnet pockets",
        },
      );
    }

    if (screwHoles) {
      const sx = r2(width / 2 - 4);
      const sy = r2(depth / 2 - 4);
      const corners = [
        { type: "point", id: "scr_1", at: [-sx, -sy], fixed: true },
        { type: "point", id: "scr_2", at: [sx, -sy], fixed: true },
        { type: "point", id: "scr_3", at: [sx, sy], fixed: true },
        { type: "point", id: "scr_4", at: [-sx, sy], fixed: true },
      ];
      steps.push(
        {
          tool: "create_sketch",
          args: { name: `${k}Mounting Screw Sketch`, plane: "top_face", entities: corners },
          note: "Lay out 4 corner M3 countersunk screw holes",
        },
        {
          tool: "add_hole",
          args: {
            name: `${k}Corner Mounting Holes`,
            type: "clearance",
            standard: "iso",
            size: "M3",
            style: "countersink",
            end: "through_all",
            points: corners.map((c) => `spoint:bp_screw:${c.id}`),
          },
          note: "Add M3 countersunk mounting holes",
        },
      );
    }

    return {
      configuratorId: "gridfinity_baseplate",
      configuratorName: "Gridfinity Baseplate",
      variables,
      steps,
      summary: `${ux}×${uy} Gridfinity baseplate (${width} × ${depth} × ${r2(thickness)} mm${magnetHoles ? ", magnet pockets" : ""}${screwHoles ? ", corner M3 screw holes" : ""}).`,
      warnings: [],
      metadata: {
        outer_mm: { x: width, y: depth, z: r2(thickness) },
        cells: ux * uy,
      },
    };
  },
};

// ------------------------------------------------------------------ 3. Project Enclosure

const PROJECT_ENCLOSURE_RULES: readonly DesignRule[] = [
  {
    id: "enc_large_wall_warning",
    name: "Large enclosure wall stiffness check",
    when: "width_mm > 180 && wall_mm < 3.0",
    actions: [
      {
        type: "warn",
        message: "Enclosure width {width_mm} mm with {wall_mm} mm walls may flex; consider wall_mm >= 3.0 mm.",
      },
    ],
  },
  {
    id: "enc_corner_radius_clamp",
    name: "Corner radius safety bound",
    when: "corner_radius_mm > min(width_mm, depth_mm) / 3",
    actions: [
      {
        type: "set_variable",
        target: "corner_radius_mm",
        expr: "floor(min(width_mm, depth_mm) / 3)",
      },
      {
        type: "warn",
        message: "corner_radius_mm clamped to {corner_radius_mm} mm so corner fillets do not self-intersect.",
      },
    ],
  },
];

export const PROJECT_ENCLOSURE_CONFIGURATOR: ConfiguratorSpec = {
  id: "project_enclosure",
  name: "Electronics Project Enclosure",
  category: "electronics",
  version: "1.0.0",
  description:
    "Parametric electronics box with rounded outer walls, shell cavity, corner PCB mounting bosses, side cooling vent slots, and recessed lid clearance.",
  tags: ["electronics", "enclosure", "pcb", "3d-printing"],
  params: [
    { name: "width_mm", type: "number", label: "Outer width", group: "Dimensions", unit: "mm", default: 120, min: 30, max: 400, step: 2 },
    { name: "depth_mm", type: "number", label: "Outer depth", group: "Dimensions", unit: "mm", default: 80, min: 30, max: 300, step: 2 },
    { name: "height_mm", type: "number", label: "Outer height", group: "Dimensions", unit: "mm", default: 45, min: 15, max: 200, step: 1 },
    { name: "wall_mm", type: "number", label: "Wall thickness", group: "Structure", unit: "mm", default: 2.5, min: 1.2, max: 8.0, step: 0.2 },
    { name: "corner_radius_mm", type: "number", label: "Corner radius", group: "Structure", unit: "mm", default: 4.0, min: 0, max: 25, step: 0.5 },
    { name: "mounting_bosses", type: "boolean", label: "Corner mounting bosses", group: "Features", default: true },
    { name: "vent_slots", type: "boolean", label: "Side ventilation slots", group: "Features", default: true },
    { name: "lid_clearance_mm", type: "number", label: "Lid fit clearance", group: "Lid", unit: "mm", default: 0.25, min: 0.05, max: 1.0, step: 0.05 },
  ],
  rules: PROJECT_ENCLOSURE_RULES,
  generate(values, options): ConfiguratorPlan {
    const w = num(values, "width_mm", 120);
    const d = num(values, "depth_mm", 80);
    const h = num(values, "height_mm", 45);
    const wall = num(values, "wall_mm", 2.5);
    const cr = num(values, "corner_radius_mm", 4.0);
    const bosses = bool(values, "mounting_bosses", true);
    const vents = bool(values, "vent_slots", true);
    const lidClear = num(values, "lid_clearance_mm", 0.25);

    const k = pfx(options);
    const plane = options?.plane ?? "plane:top";
    const innerW = r2(w - 2 * wall);
    const innerD = r2(d - 2 * wall);
    const innerH = r2(h - wall);

    const variables: Record<string, string> = {
      [`${k}enc_w`]: mm(w),
      [`${k}enc_d`]: mm(d),
      [`${k}enc_h`]: mm(h),
      [`${k}enc_wall`]: mm(wall),
      [`${k}enc_corner_r`]: mm(cr),
      [`${k}enc_lid_clear`]: mm(lidClear),
      [`${k}enc_boss_od`]: "7 mm",
      [`${k}enc_boss_id`]: "2.8 mm",
    };

    const steps: ConfiguratorStep[] = [
      {
        tool: "set_variables",
        args: { variables },
        note: "Define project enclosure variables",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Enclosure Footprint`,
          plane,
          entities: [
            {
              type: "rectangle",
              id: "enc_outer",
              center: [0, 0],
              width: `${k}enc_w`,
              height: `${k}enc_d`,
              fixed: true,
            },
          ],
        },
        note: "Sketch enclosure outer footprint",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Enclosure Block`,
          profiles: ["region:enc_outer"],
          depth: `${k}enc_h`,
          operation: "new",
        },
        note: "Extrude enclosure shell block",
      },
    ];

    if (cr > 0) {
      steps.push({
        tool: "add_fillet",
        args: {
          name: `${k}Outer Corner Fillet`,
          radius: `${k}enc_corner_r`,
          edges: ["vertical_outer_edges"],
        },
        note: `Fillet vertical corners to ${r2(cr)} mm`,
      });
    }

    steps.push(
      {
        tool: "add_shell",
        args: {
          name: `${k}Enclosure Cavity`,
          faces: ["top_face"],
          thickness: `${k}enc_wall`,
        },
        note: "Hollow enclosure interior",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Lid Recess Step`,
          plane: "top_face",
          entities: [
            {
              type: "rectangle",
              id: "lid_rabbet",
              center: [0, 0],
              width: `${k}enc_w - ${k}enc_wall + 2 * ${k}enc_lid_clear`,
              height: `${k}enc_d - ${k}enc_wall + 2 * ${k}enc_lid_clear`,
              fixed: true,
            },
          ],
        },
        note: "Sketch lid seating rabbet with fit clearance",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Lid Rabbet Cut`,
          profiles: ["region:lid_rabbet"],
          depth: "2.0 mm",
          flip: true,
          operation: "remove",
        },
        note: "Cut stepped lid lip",
      },
    );

    if (bosses) {
      const bx = r2(Math.max(4, innerW / 2 - 4.5));
      const by = r2(Math.max(4, innerD / 2 - 4.5));
      const coords: [number, number][] = [
        [-bx, -by],
        [bx, -by],
        [bx, by],
        [-bx, by],
      ];
      steps.push(
        {
          tool: "create_sketch",
          args: {
            name: `${k}Mounting Bosses Sketch`,
            plane: "floor_face",
            entities: coords.map(([x, y], i) => ({
              type: "circle",
              id: `boss_${i + 1}`,
              center: [x, y],
              diameter: `${k}enc_boss_od`,
              fixed: true,
            })),
          },
          note: "Sketch 4 interior corner screw bosses",
        },
        {
          tool: "add_extrude",
          args: {
            name: `${k}Mounting Bosses`,
            profiles: coords.map((_, i) => `region:boss_${i + 1}`),
            depth: `${k}enc_h - ${k}enc_wall - 2 mm`,
            operation: "add",
          },
          note: "Extrude corner bosses",
        },
        {
          tool: "add_hole",
          args: {
            name: `${k}Boss Pilot Holes`,
            type: "drilled",
            diameter: `${k}enc_boss_id`,
            end: "blind",
            depth: "10 mm",
            points: coords.map((_, i) => `spoint:bosses:boss_${i + 1}.center`),
          },
          note: "Drill M3 self-tapping / heat-set pilot bores",
        },
      );
    }

    if (vents) {
      const slotCount = Math.max(3, Math.min(10, Math.floor((w - 2 * wall - 24) / 8)));
      const span = (slotCount - 1) * 7;
      const slotLen = r2(Math.max(8, Math.min(24, h * 0.45)));
      const ventEntities = Array.from({ length: slotCount }, (_, i) => ({
        type: "slot",
        id: `vent_${i + 1}`,
        center: [r2(-span / 2 + i * 7), r2(h * 0.55)],
        length: mm(slotLen),
        width: "2.5 mm",
        angle: 90,
        fixed: true,
      }));
      steps.push(
        {
          tool: "create_sketch",
          args: {
            name: `${k}Ventilation Slots Sketch`,
            plane: "front_outer_face",
            entities: ventEntities,
          },
          note: `Sketch ${slotCount} side cooling vent slots`,
        },
        {
          tool: "add_extrude",
          args: {
            name: `${k}Ventilation Slots`,
            profiles: ventEntities.map((e) => `region:${e.id}`),
            depth: `${k}enc_wall + 1 mm`,
            flip: true,
            operation: "remove",
          },
          note: "Cut ventilation slots through wall",
        },
      );
    }

    return {
      configuratorId: "project_enclosure",
      configuratorName: "Electronics Project Enclosure",
      variables,
      steps,
      summary: `${r2(w)} × ${r2(d)} × ${r2(h)} mm project enclosure (interior ${innerW} × ${innerD} × ${innerH} mm, ${r2(wall)} mm wall, R${r2(cr)} corners${bosses ? ", 4 corner bosses" : ""}${vents ? ", vent slots" : ""}).`,
      warnings: [],
      metadata: {
        outer_mm: { x: r2(w), y: r2(d), z: r2(h) },
        interior_mm: { x: innerW, y: innerD, z: innerH },
        lid_clearance_mm: r2(lidClear),
      },
    };
  },
};

// ------------------------------------------------------------------ 4. Cabinet Carcass

const CABINET_CARCASS_RULES: readonly DesignRule[] = [
  {
    id: "cab_shelf_sag_warning",
    name: "Wide shelf sag check",
    when: "width_mm > 900 && board_thickness_mm < 18 && shelf_count > 0",
    actions: [
      {
        type: "warn",
        message: "Cabinet span {width_mm} mm with {board_thickness_mm} mm shelves may sag under load; use >= 18 mm board or add a center divider.",
      },
    ],
  },
];

export interface CutListPanel {
  part: string;
  quantity: number;
  length_mm: number;
  width_mm: number;
  thickness_mm: number;
  material: string;
}

export const CABINET_CARCASS_CONFIGURATOR: ConfiguratorSpec = {
  id: "cabinet_carcass",
  name: "Parametric Cabinet Carcass",
  category: "woodworking",
  version: "1.0.0",
  description:
    "Parametric woodworking cabinet/bookcase box with side panels, top/bottom stretchers, recessed back panel, evenly spaced shelves, and automatic sheet cut-list.",
  tags: ["woodworking", "cabinet", "furniture", "cut-list"],
  params: [
    { name: "width_mm", type: "number", label: "Overall width", group: "Dimensions", unit: "mm", default: 600, min: 200, max: 1800, step: 10 },
    { name: "height_mm", type: "number", label: "Overall height", group: "Dimensions", unit: "mm", default: 800, min: 200, max: 2400, step: 10 },
    { name: "depth_mm", type: "number", label: "Overall depth", group: "Dimensions", unit: "mm", default: 400, min: 150, max: 800, step: 10 },
    { name: "board_thickness_mm", type: "number", label: "Board thickness", group: "Material", unit: "mm", default: 18, min: 12, max: 30, step: 1 },
    { name: "shelf_count", type: "integer", label: "Interior shelves", group: "Layout", default: 2, min: 0, max: 8, step: 1 },
    { name: "back_panel_thickness_mm", type: "number", label: "Back panel thickness", group: "Material", unit: "mm", default: 6, min: 3, max: 18, step: 1 },
  ],
  rules: CABINET_CARCASS_RULES,
  generate(values, options): ConfiguratorPlan {
    const w = num(values, "width_mm", 600);
    const h = num(values, "height_mm", 800);
    const d = num(values, "depth_mm", 400);
    const t = num(values, "board_thickness_mm", 18);
    const shelves = Math.round(num(values, "shelf_count", 2));
    const backT = num(values, "back_panel_thickness_mm", 6);

    const k = pfx(options);
    const plane = options?.plane ?? "plane:top";

    const innerW = r2(w - 2 * t);
    const innerH = r2(h - 2 * t);
    const shelfD = r2(d - backT - 4);
    const backW = r2(w - t);
    const backH = r2(h - t);

    const cutList: CutListPanel[] = [
      { part: "Side Panel (L/R)", quantity: 2, length_mm: r2(h), width_mm: r2(d), thickness_mm: r2(t), material: `${r2(t)} mm Plywood/MDF` },
      { part: "Top & Bottom Panel", quantity: 2, length_mm: innerW, width_mm: r2(d), thickness_mm: r2(t), material: `${r2(t)} mm Plywood/MDF` },
      { part: "Back Panel", quantity: 1, length_mm: backH, width_mm: backW, thickness_mm: r2(backT), material: `${r2(backT)} mm Back Sheet` },
    ];
    if (shelves > 0) {
      cutList.push({
        part: "Adjustable Shelf",
        quantity: shelves,
        length_mm: r2(innerW - 2),
        width_mm: shelfD,
        thickness_mm: r2(t),
        material: `${r2(t)} mm Plywood/MDF`,
      });
    }

    const totalAreaM2 = r2(
      cutList.reduce((acc, item) => acc + (item.quantity * item.length_mm * item.width_mm) / 1_000_000, 0),
    );

    const variables: Record<string, string> = {
      [`${k}cab_w`]: mm(w),
      [`${k}cab_h`]: mm(h),
      [`${k}cab_d`]: mm(d),
      [`${k}cab_t`]: mm(t),
      [`${k}cab_back_t`]: mm(backT),
      [`${k}cab_inner_w`]: `${k}cab_w - 2 * ${k}cab_t`,
      [`${k}cab_inner_h`]: `${k}cab_h - 2 * ${k}cab_t`,
    };

    const steps: ConfiguratorStep[] = [
      {
        tool: "set_variables",
        args: { variables },
        note: "Define cabinet carcass parametric variables",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Side Panels Sketch`,
          plane,
          entities: [
            { type: "rectangle", id: "left_side", corner: [0, 0], width: `${k}cab_t`, height: `${k}cab_d`, fixed: true },
            { type: "rectangle", id: "right_side", corner: [r2(w - t), 0], width: `${k}cab_t`, height: `${k}cab_d`, fixed: true },
          ],
        },
        note: "Sketch left and right side panels",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Side Panels`,
          profiles: ["region:left_side", "region:right_side"],
          depth: `${k}cab_h`,
          operation: "new",
        },
        note: "Extrude vertical side panels",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Bottom Panel Sketch`,
          plane,
          entities: [
            { type: "rectangle", id: "bottom_panel", corner: [r2(t), 0], width: `${k}cab_inner_w`, height: `${k}cab_d`, fixed: true },
          ],
        },
        note: "Sketch bottom panel between sides",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Bottom Panel`,
          profiles: ["region:bottom_panel"],
          depth: `${k}cab_t`,
          operation: "new",
        },
        note: "Extrude bottom panel",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Top Panel Sketch`,
          plane: "top_offset_plane",
          entities: [
            { type: "rectangle", id: "top_panel", corner: [r2(t), 0], width: `${k}cab_inner_w`, height: `${k}cab_d`, fixed: true },
          ],
        },
        note: "Sketch top panel at cabinet height",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Top Panel`,
          profiles: ["region:top_panel"],
          depth: `${k}cab_t`,
          flip: true,
          operation: "new",
        },
        note: "Extrude top panel",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Back Panel Sketch`,
          plane,
          entities: [
            { type: "rectangle", id: "back_panel", corner: [r2(t / 2), r2(d - backT)], width: mm(backW), height: `${k}cab_back_t`, fixed: true },
          ],
        },
        note: "Sketch recessed back panel",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Back Panel`,
          profiles: ["region:back_panel"],
          depth: mm(backH),
          operation: "new",
        },
        note: "Extrude back panel",
      },
    ];

    if (shelves > 0) {
      const spacing = r2(innerH / (shelves + 1));
      for (let i = 1; i <= shelves; i++) {
        const z = r2(t + spacing * i);
        steps.push(
          {
            tool: "add_plane",
            args: {
              name: `${k}Shelf ${i} Plane`,
              method: "offset",
              reference: plane,
              offset: mm(z),
            },
            note: `Create offset plane for shelf ${i} at Z = ${z} mm`,
          },
          {
            tool: "create_sketch",
            args: {
              name: `${k}Shelf ${i} Sketch`,
              plane: `feature:${k}Shelf ${i} Plane`,
              entities: [
                { type: "rectangle", id: `shelf_${i}`, corner: [r2(t + 1), 2], width: mm(innerW - 2), height: mm(shelfD), fixed: true },
              ],
            },
            note: `Sketch shelf ${i}`,
          },
          {
            tool: "add_extrude",
            args: {
              name: `${k}Shelf ${i}`,
              profiles: [`region:shelf_${i}`],
              depth: `${k}cab_t`,
              operation: "new",
            },
            note: `Extrude shelf ${i}`,
          },
        );
      }
    }

    const cutSummary = cutList
      .map((c) => `${c.quantity}× ${c.part} (${c.length_mm}×${c.width_mm}×${c.thickness_mm} mm)`)
      .join("; ");

    return {
      configuratorId: "cabinet_carcass",
      configuratorName: "Parametric Cabinet Carcass",
      variables,
      steps,
      summary: `${r2(w)}×${r2(h)}×${r2(d)} mm cabinet carcass (${shelves} ${shelves === 1 ? "shelf" : "shelves"}, ~${totalAreaM2} m² panel area). Cut list: ${cutSummary}.`,
      warnings: [],
      metadata: {
        outer_mm: { x: r2(w), y: r2(d), z: r2(h) },
        interior_mm: { x: innerW, y: shelfD, z: innerH },
        total_panel_area_m2: totalAreaM2,
        cut_list: cutList,
      },
    };
  },
};

// ------------------------------------------------------------------ 5. Steel Connection Plate

const STEEL_CONNECTION_RULES: readonly DesignRule[] = [
  {
    id: "steel_min_edge_distance",
    name: "Minimum bolt edge distance (1.5×d)",
    when: "edge_distance_mm < bolt_diameter_mm * 1.5",
    actions: [
      {
        type: "warn",
        message: "Edge distance {edge_distance_mm} mm is below 1.5 × bolt diameter ({bolt_diameter_mm} mm); increase edge_distance_mm to satisfy AISC/Eurocode tearing checks.",
      },
    ],
  },
  {
    id: "steel_plate_thin_check",
    name: "Minimum plate thickness relative to bolt diameter",
    when: "plate_thickness_mm < bolt_diameter_mm * 0.5",
    actions: [
      {
        type: "warn",
        message: "Plate thickness {plate_thickness_mm} mm is less than 0.5 × bolt diameter ({bolt_diameter_mm} mm); verify bearing and prying action.",
      },
    ],
  },
];

export const STEEL_CONNECTION_CONFIGURATOR: ConfiguratorSpec = {
  id: "steel_connection",
  name: "Structural Steel Connection Plate",
  category: "structural",
  version: "1.0.0",
  description:
    "Parametric column base plate or beam end-plate with configurable M10–M36 anchor/structural bolt grid, clearance bores, edge-distance validation, and optional welded triangular stiffener gussets.",
  tags: ["structural", "steel", "base-plate", "bolted-connection"],
  params: [
    { name: "plate_width_mm", type: "number", label: "Plate width", group: "Plate", unit: "mm", default: 300, min: 100, max: 800, step: 10 },
    { name: "plate_height_mm", type: "number", label: "Plate height", group: "Plate", unit: "mm", default: 300, min: 100, max: 800, step: 10 },
    { name: "plate_thickness_mm", type: "number", label: "Plate thickness", group: "Plate", unit: "mm", default: 16, min: 6, max: 50, step: 2 },
    { name: "bolt_diameter_mm", type: "number", label: "Bolt nominal diameter", group: "Bolts", unit: "mm", default: 20, min: 10, max: 36, step: 2 },
    { name: "bolt_rows", type: "integer", label: "Bolt rows (Y)", group: "Bolts", default: 2, min: 2, max: 6, step: 1 },
    { name: "bolt_cols", type: "integer", label: "Bolt columns (X)", group: "Bolts", default: 2, min: 2, max: 6, step: 1 },
    { name: "edge_distance_mm", type: "number", label: "Bolt edge distance", group: "Bolts", unit: "mm", default: 40, min: 15, max: 120, step: 5 },
    { name: "stiffener_gussets", type: "boolean", label: "Welded stiffener gussets", group: "Stiffeners", default: true },
  ],
  rules: STEEL_CONNECTION_RULES,
  generate(values, options): ConfiguratorPlan {
    const pw = num(values, "plate_width_mm", 300);
    const ph = num(values, "plate_height_mm", 300);
    const pt = num(values, "plate_thickness_mm", 16);
    const boltD = num(values, "bolt_diameter_mm", 20);
    const rows = Math.round(num(values, "bolt_rows", 2));
    const cols = Math.round(num(values, "bolt_cols", 2));
    const edge = num(values, "edge_distance_mm", 40);
    const gussets = bool(values, "stiffener_gussets", true);

    const k = pfx(options);
    const plane = options?.plane ?? "plane:top";
    const holeD = r2(boltD + (boltD >= 24 ? 3 : 2));

    const warnings: string[] = [];
    const spanX = pw - 2 * edge;
    const spanY = ph - 2 * edge;
    const pitchX = cols > 1 ? r2(spanX / (cols - 1)) : 0;
    const pitchY = rows > 1 ? r2(spanY / (rows - 1)) : 0;

    if (spanX <= 0 || spanY <= 0) {
      warnings.push(`Edge distance (${r2(edge)} mm) leaves no interior bolt span on ${r2(pw)}×${r2(ph)} mm plate.`);
    } else {
      const minPitch = r2(boltD * 2.5);
      if (cols > 1 && pitchX < minPitch) {
        warnings.push(`Horizontal bolt pitch (${pitchX} mm) is below recommended 2.5×d (${minPitch} mm).`);
      }
      if (rows > 1 && pitchY < minPitch) {
        warnings.push(`Vertical bolt pitch (${pitchY} mm) is below recommended 2.5×d (${minPitch} mm).`);
      }
    }

    const variables: Record<string, string> = {
      [`${k}plate_w`]: mm(pw),
      [`${k}plate_h`]: mm(ph),
      [`${k}plate_t`]: mm(pt),
      [`${k}bolt_d`]: mm(boltD),
      [`${k}hole_d`]: mm(holeD),
      [`${k}edge_dist`]: mm(edge),
    };

    const boltPoints: Record<string, unknown>[] = [];
    let bIdx = 1;
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        // Skip interior holes if 3x3+ perimeter-style? No, keep full bolt matrix as configured.
        const x = cols === 1 ? 0 : r2(-pw / 2 + edge + c * pitchX);
        const y = rows === 1 ? 0 : r2(-ph / 2 + edge + r * pitchY);
        boltPoints.push({ type: "point", id: `bolt_${bIdx++}`, at: [x, y], fixed: true });
      }
    }

    const steps: ConfiguratorStep[] = [
      {
        tool: "set_variables",
        args: { variables },
        note: "Define structural plate & bolt variables",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Connection Plate Sketch`,
          plane,
          entities: [
            {
              type: "rectangle",
              id: "plate_profile",
              center: [0, 0],
              width: `${k}plate_w`,
              height: `${k}plate_h`,
              fixed: true,
            },
          ],
        },
        note: "Sketch base/end plate profile",
      },
      {
        tool: "add_extrude",
        args: {
          name: `${k}Steel Plate`,
          profiles: ["region:plate_profile"],
          depth: `${k}plate_t`,
          operation: "new",
        },
        note: "Extrude structural steel plate",
      },
      {
        tool: "create_sketch",
        args: {
          name: `${k}Bolt Pattern Sketch`,
          plane: "top_face",
          entities: boltPoints,
        },
        note: `Lay out ${rows}×${cols} (${boltPoints.length}) M${r2(boltD)} bolt centers`,
      },
      {
        tool: "add_hole",
        args: {
          name: `${k}Bolt Clearance Holes`,
          type: "drilled",
          diameter: `${k}hole_d`,
          end: "through_all",
          points: boltPoints.map((p) => `spoint:bolt_pattern:${String(p.id)}`),
        },
        note: `Drill ${boltPoints.length} × Ø${holeD} mm clearance holes`,
      },
    ];

    if (gussets) {
      const gussetH = r2(Math.min(pw, ph) * 0.35);
      const gussetL = r2(Math.min(pw, ph) * 0.28);
      const gussetT = r2(Math.max(8, Math.round(pt * 0.6)));
      steps.push(
        {
          tool: "create_sketch",
          args: {
            name: `${k}Stiffener Gusset Sketch`,
            plane: "plane:front",
            entities: [
              {
                type: "polyline",
                id: "gusset_left",
                points: [
                  [r2(-pw * 0.15), r2(pt)],
                  [r2(-pw * 0.15 - gussetL), r2(pt)],
                  [r2(-pw * 0.15), r2(pt + gussetH)],
                ],
                closed: true,
                fixed: true,
              },
              {
                type: "polyline",
                id: "gusset_right",
                points: [
                  [r2(pw * 0.15), r2(pt)],
                  [r2(pw * 0.15 + gussetL), r2(pt)],
                  [r2(pw * 0.15), r2(pt + gussetH)],
                ],
                closed: true,
                fixed: true,
              },
            ],
          },
          note: "Sketch symmetric triangular stiffener gussets",
        },
        {
          tool: "add_extrude",
          args: {
            name: `${k}Stiffener Gussets`,
            profiles: ["region:gusset_left", "region:gusset_right"],
            depth: mm(gussetT),
            symmetric: true,
            operation: "add",
          },
          note: `Extrude ${gussetT} mm thick stiffener gussets`,
        },
      );
    }

    return {
      configuratorId: "steel_connection",
      configuratorName: "Structural Steel Connection Plate",
      variables,
      steps,
      summary: `${r2(pw)}×${r2(ph)}×${r2(pt)} mm steel connection plate with ${rows}×${cols} M${r2(boltD)} (Ø${holeD} mm) bolts @ ${r2(edge)} mm edge distance${gussets ? " and welded stiffener gussets" : ""}.`,
      warnings,
      metadata: {
        plate_mm: { width: r2(pw), height: r2(ph), thickness: r2(pt) },
        bolts: { count: rows * cols, rows, cols, nominal_mm: r2(boltD), clearance_mm: holeD, pitch_x_mm: pitchX, pitch_y_mm: pitchY },
      },
    };
  },
};

export const BUILTIN_CONFIGURATORS: readonly ConfiguratorSpec[] = [
  GRIDFINITY_BIN_CONFIGURATOR,
  GRIDFINITY_BASEPLATE_CONFIGURATOR,
  PROJECT_ENCLOSURE_CONFIGURATOR,
  CABINET_CARCASS_CONFIGURATOR,
  STEEL_CONNECTION_CONFIGURATOR,
];
