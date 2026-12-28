/**
 * 3D-printing and timing-belt MCP tools:
 * - `export_for_slicer`: checks build-plate fit against printer presets or
 *   custom bed dimensions, recommends orientation or `split_with_pins` when
 *   oversized, exports 3MF/STL via REST, and returns a desktop slicer launch
 *   URI plus print summary.
 * - `belt_pulley_calc`: pure-math timing belt drive calculator (GT2, HTD3M,
 *   HTD5M, T2.5, MXL) returning exact pitch/outside diameters, belt length,
 *   center distance, wrap angle, teeth in mesh, and speed ratio.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Document, JsonSchema, ToolDef, ToolResult } from "@graphicad/ai-core";
import { localFilesEnabled, localPath } from "./localFiles";
import type { BranchHead, RegenResponse, ServerBody } from "./rest";

/** Minimal REST surface required by `printMcpTools` (structurally satisfied by `Rest`). */
export interface PrintToolRest {
  document: (id: string) => Promise<{ id: string; name: string; default_branch: string }>;
  head: (id: string, branch: string) => Promise<BranchHead>;
  regenerate: (
    id: string,
    branch: string,
    tab_id: string,
    opts?: { configuration?: string },
  ) => Promise<RegenResponse>;
  exportFile: (
    id: string,
    branch: string,
    tab_id: string,
    format: string,
    body_id?: string,
  ) => Promise<{ bytes: Uint8Array; filename?: string; type?: string }>;
  exportAudit?: (id: string, body: Record<string, unknown>) => Promise<unknown>;
}

export type SlicerId = "bambustudio" | "orcaslicer" | "prusaslicer" | "cura";
export type BeltProfileId = "gt2" | "htd3m" | "htd5m" | "t2_5" | "mxl";
type Vec3 = [number, number, number];
type AxisName = "x" | "y" | "z";

export interface PrinterBedPreset {
  id: string;
  name: string;
  bed_mm: Vec3;
  default_slicer: SlicerId;
}

export const PRINTER_PRESETS: readonly PrinterBedPreset[] = [
  { id: "bambu_x1c", name: "Bambu X1C", bed_mm: [256, 256, 256], default_slicer: "bambustudio" },
  { id: "bambu_p1s", name: "Bambu P1S", bed_mm: [256, 256, 256], default_slicer: "bambustudio" },
  { id: "bambu_a1", name: "Bambu A1", bed_mm: [256, 256, 256], default_slicer: "bambustudio" },
  { id: "bambu_a1_mini", name: "Bambu A1 mini", bed_mm: [180, 180, 180], default_slicer: "bambustudio" },
  { id: "prusa_mk4", name: "Prusa MK4", bed_mm: [250, 210, 220], default_slicer: "prusaslicer" },
  { id: "prusa_core_one", name: "Prusa Core One", bed_mm: [250, 220, 270], default_slicer: "prusaslicer" },
  { id: "voron_2_4_300", name: "Voron 2.4 300", bed_mm: [300, 300, 300], default_slicer: "orcaslicer" },
  { id: "voron_2_4_350", name: "Voron 2.4 350", bed_mm: [350, 350, 350], default_slicer: "orcaslicer" },
  { id: "ender_3", name: "Ender 3", bed_mm: [220, 220, 250], default_slicer: "cura" },
];

const SLICER_SCHEMES: Record<SlicerId, string> = {
  bambustudio: "bambustudio://open?file=",
  orcaslicer: "orcaslicer://open?file=",
  prusaslicer: "prusaslicer://open?file=",
  cura: "cura://open?file=",
};

export interface BeltProfileData {
  id: BeltProfileId;
  pitch_mm: number;
  pld_mm: number;
  tooth_depth_mm: number;
  recommended_min_teeth: number;
}

export const BELT_PROFILES: Record<BeltProfileId, BeltProfileData> = {
  gt2: { id: "gt2", pitch_mm: 2.0, pld_mm: 0.254, tooth_depth_mm: 0.76, recommended_min_teeth: 16 },
  htd3m: { id: "htd3m", pitch_mm: 3.0, pld_mm: 0.381, tooth_depth_mm: 1.14, recommended_min_teeth: 12 },
  htd5m: { id: "htd5m", pitch_mm: 5.0, pld_mm: 0.5715, tooth_depth_mm: 1.93, recommended_min_teeth: 14 },
  t2_5: { id: "t2_5", pitch_mm: 2.5, pld_mm: 0.30, tooth_depth_mm: 0.70, recommended_min_teeth: 12 },
  mxl: { id: "mxl", pitch_mm: 2.032, pld_mm: 0.254, tooth_depth_mm: 0.51, recommended_min_teeth: 14 },
};

function round(v: number, digits = 3): number {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
}

function findPreset(key: string): PrinterBedPreset | undefined {
  const norm = key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return PRINTER_PRESETS.find((p) => {
    const n = p.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return p.id === norm || n === norm;
  });
}

function bodyBbox(body: ServerBody): { min: Vec3; max: Vec3 } | null {
  if (body.bbox) return body.bbox;
  if (!body.positions) return null;
  const buf = Buffer.from(body.positions, "base64");
  const floats = new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4));
  if (floats.length < 3) return null;
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < floats.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (floats[i + k] < min[k]) min[k] = floats[i + k];
      if (floats[i + k] > max[k]) max[k] = floats[i + k];
    }
  }
  return Number.isFinite(min[0]) ? { min, max } : null;
}

function combinedSize(bodies: ServerBody[]): Vec3 | null {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (const b of bodies) {
    const bb = bodyBbox(b);
    if (!bb) continue;
    any = true;
    for (let k = 0; k < 3; k++) {
      if (bb.min[k] < min[k]) min[k] = bb.min[k];
      if (bb.max[k] > max[k]) max[k] = bb.max[k];
    }
  }
  if (!any) return null;
  return [
    Math.max(0, max[0] - min[0]),
    Math.max(0, max[1] - min[1]),
    Math.max(0, max[2] - min[2]),
  ];
}

const AXES: readonly AxisName[] = ["x", "y", "z"];
const PERMS: readonly [number, number, number][] = [
  [0, 1, 2],
  [1, 0, 2],
  [0, 2, 1],
  [2, 0, 1],
  [1, 2, 0],
  [2, 1, 0],
];

function evaluateBedFit(partSize: Vec3, bed: Vec3, margin: number) {
  const usable: Vec3 = [
    Math.max(1, bed[0] - 2 * margin),
    Math.max(1, bed[1] - 2 * margin),
    Math.max(1, bed[2]),
  ];
  const fitsPerm = (p: readonly [number, number, number]) =>
    partSize[p[0]] <= usable[0] + 1e-6 &&
    partSize[p[1]] <= usable[1] + 1e-6 &&
    partSize[p[2]] <= usable[2] + 1e-6;

  const fitsAsOriented = fitsPerm(PERMS[0]);
  let chosen = PERMS[0];
  let fits = fitsAsOriented;

  if (!fitsAsOriented) {
    const valid = PERMS.filter(fitsPerm);
    if (valid.length > 0) {
      valid.sort((a, b) => partSize[a[2]] - partSize[b[2]]);
      chosen = valid[0];
      fits = true;
    }
  }

  let split_recommendation: Record<string, unknown> | null = null;
  if (!fits) {
    const pieces: Vec3 = [
      Math.max(1, Math.ceil(partSize[0] / usable[0])),
      Math.max(1, Math.ceil(partSize[1] / usable[1])),
      Math.max(1, Math.ceil(partSize[2] / usable[2])),
    ];
    const ratios = [partSize[0] / usable[0], partSize[1] / usable[1], partSize[2] / usable[2]];
    let idx = 0;
    if (ratios[1] > ratios[idx]) idx = 1;
    if (ratios[2] > ratios[idx]) idx = 2;
    const axis = AXES[idx];
    const cuts = pieces[idx];
    const span = partSize[idx];
    const offsets = Array.from({ length: cuts - 1 }, (_, i) =>
      round(-span * 0.5 + (span * (i + 1)) / cuts, 2),
    );
    split_recommendation = {
      needed: true,
      tool: "add_split_with_pins",
      axis,
      cut_offsets_mm: offsets,
      pieces_per_axis: pieces,
      total_pieces: pieces[0] * pieces[1] * pieces[2],
      reason: `Part (${partSize.map((v) => round(v, 1)).join(" × ")} mm) exceeds usable bed (${usable.map((v) => round(v, 1)).join(" × ")} mm).`,
    };
  }

  return {
    fits_bed: fits,
    fits_as_oriented: fitsAsOriented,
    needs_rotation: fits && !fitsAsOriented,
    usable_bed_mm: usable.map((v) => round(v, 2)),
    recommended_orientation: [AXES[chosen[0]], AXES[chosen[1]], AXES[chosen[2]]],
    oriented_size_mm: [round(partSize[chosen[0]], 2), round(partSize[chosen[1]], 2), round(partSize[chosen[2]], 2)],
    split_recommendation,
  };
}

function resolveTabId(doc: Document, tabArg?: string): string | null {
  const tabs = Object.values(doc.tabs).sort((a, b) => (a.order < b.order ? -1 : 1));
  if (tabArg) {
    const hit = tabs.find(
      (t) => t.id === tabArg || t.name.toLowerCase() === tabArg.toLowerCase(),
    );
    return hit?.id ?? null;
  }
  const ps = tabs.find((t) => t.kind.type === "part_studio");
  return ps?.id ?? tabs[0]?.id ?? null;
}

/** Exact open-belt pitch length for two pitch diameters `d1, d2` at center distance `c`. */
function exactBeltLength(d1: number, d2: number, c: number): number {
  const diff = Math.abs(d2 - d1);
  const sinBeta = Math.min(1, diff / (2 * c));
  const beta = Math.asin(sinBeta);
  return 2 * c * Math.cos(beta) + (Math.PI * (d1 + d2)) / 2 + diff * beta;
}

/** Solve exact center distance `c` for pitch diameters `d1, d2` and belt pitch length `L`. */
function solveCenterDistance(d1: number, d2: number, beltLength: number): number | null {
  const diff = Math.abs(d2 - d1);
  const minC = (d1 + d2) * 0.5;
  const minL = exactBeltLength(d1, d2, minC);
  if (beltLength < minL - 1e-6) return null;

  // Quadratic initial estimate from standard textbook approximation.
  const b = 2 * beltLength - Math.PI * (d1 + d2);
  const disc = b * b - 8 * diff * diff;
  let c = disc > 0 ? (b + Math.sqrt(disc)) / 8 : minC + 1;
  c = Math.max(c, minC + 1e-4);

  // Newton-Raphson refinement to machine precision: dL/dC = 2 * cos(beta).
  for (let iter = 0; iter < 30; iter++) {
    const f = exactBeltLength(d1, d2, c) - beltLength;
    if (Math.abs(f) < 1e-10) break;
    const sinBeta = Math.min(0.999999, diff / (2 * c));
    const df = 2 * Math.sqrt(1 - sinBeta * sinBeta);
    if (df < 1e-9) break;
    c = Math.max(minC + 1e-6, c - f / df);
  }
  return c;
}

export interface BeltPulleyCalcInput {
  profile?: string;
  teeth_1: number;
  teeth_2: number;
  center_distance_mm?: number;
  belt_length_mm?: number;
  belt_teeth?: number;
}

/** Pure-math engineering calculator for synchronous timing belt drives. */
export function calculateBeltDrive(input: BeltPulleyCalcInput): ToolResult {
  const profileKey = (input.profile ?? "gt2").toLowerCase().replace("t2.5", "t2_5") as BeltProfileId;
  const spec = BELT_PROFILES[profileKey];
  if (!spec) {
    return {
      ok: false,
      error: `Unknown belt profile ${JSON.stringify(input.profile)}. Supported: gt2, htd3m, htd5m, t2_5, mxl.`,
    };
  }
  const z1 = Math.round(input.teeth_1);
  const z2 = Math.round(input.teeth_2);
  if (!Number.isFinite(z1) || !Number.isFinite(z2) || z1 < 8 || z2 < 8 || z1 > 200 || z2 > 200) {
    return { ok: false, error: "teeth_1 and teeth_2 must be integers between 8 and 200." };
  }

  const p = spec.pitch_mm;
  const d1 = (z1 * p) / Math.PI;
  const d2 = (z2 * p) / Math.PI;
  const od1 = d1 - 2 * spec.pld_mm;
  const od2 = d2 - 2 * spec.pld_mm;
  const minCenter = (od1 + od2) * 0.5 + p;

  const hasCenter = typeof input.center_distance_mm === "number" && Number.isFinite(input.center_distance_mm);
  const hasBeltTeeth = typeof input.belt_teeth === "number" && Number.isFinite(input.belt_teeth);
  const hasBeltLen = typeof input.belt_length_mm === "number" && Number.isFinite(input.belt_length_mm);

  let centerDist: number;
  let exactLength: number;
  let standardBeltTeeth: number;
  let standardBeltLength: number;
  let adjustedCenterDist: number;

  if (hasBeltTeeth || hasBeltLen) {
    standardBeltTeeth = hasBeltTeeth
      ? Math.round(input.belt_teeth!)
      : Math.round(input.belt_length_mm! / p);
    exactLength = hasBeltLen ? input.belt_length_mm! : standardBeltTeeth * p;
    standardBeltLength = standardBeltTeeth * p;
    const solved = solveCenterDistance(d1, d2, exactLength);
    if (solved === null || solved < minCenter * 0.9) {
      return {
        ok: false,
        error: `Belt length ${round(exactLength, 2)} mm is too short to wrap pulleys with ${z1}T and ${z2}T (minimum ~${round(exactBeltLength(d1, d2, minCenter), 2)} mm).`,
      };
    }
    centerDist = solved;
    adjustedCenterDist = solveCenterDistance(d1, d2, standardBeltLength) ?? solved;
  } else if (hasCenter) {
    centerDist = input.center_distance_mm!;
    if (centerDist <= (d1 + d2) * 0.5) {
      return {
        ok: false,
        error: `center_distance_mm (${centerDist} mm) must exceed half the sum of pitch diameters (${round((d1 + d2) * 0.5, 2)} mm) so the pulleys do not collide.`,
      };
    }
    exactLength = exactBeltLength(d1, d2, centerDist);
    standardBeltTeeth = Math.max(1, Math.round(exactLength / p));
    standardBeltLength = standardBeltTeeth * p;
    adjustedCenterDist = solveCenterDistance(d1, d2, standardBeltLength) ?? centerDist;
  } else {
    return {
      ok: false,
      error: "Provide either center_distance_mm, belt_length_mm, or belt_teeth.",
    };
  }

  const diff = Math.abs(d2 - d1);
  const sinBeta = Math.min(1, diff / (2 * centerDist));
  const beta = Math.asin(sinBeta);
  const wrapSmallRad = Math.PI - 2 * beta;
  const wrapLargeRad = Math.PI + 2 * beta;
  const zSmall = Math.min(z1, z2);
  const zLarge = Math.max(z1, z2);
  const timSmallExact = (zSmall * wrapSmallRad) / (2 * Math.PI);
  const timSmall = Math.floor(timSmallExact);
  const timLarge = Math.floor((zLarge * wrapLargeRad) / (2 * Math.PI));

  const warnings: string[] = [];
  if (timSmall < 6) {
    warnings.push(
      `Only ${timSmall} teeth engaged on the smaller (${zSmall}T) pulley; timing belt drives should have at least 6 teeth in mesh to prevent skipping.`,
    );
  }
  if (zSmall < spec.recommended_min_teeth) {
    warnings.push(
      `${zSmall}T is below the recommended minimum (${spec.recommended_min_teeth}T) for ${spec.id.toUpperCase()} belts.`,
    );
  }

  return {
    ok: true,
    profile: spec.id,
    pitch_mm: p,
    pulley_1: {
      teeth: z1,
      pitch_diameter_mm: round(d1, 4),
      outside_diameter_mm: round(od1, 4),
      root_diameter_mm: round(od1 - 2 * spec.tooth_depth_mm, 4),
    },
    pulley_2: {
      teeth: z2,
      pitch_diameter_mm: round(d2, 4),
      outside_diameter_mm: round(od2, 4),
      root_diameter_mm: round(od2 - 2 * spec.tooth_depth_mm, 4),
    },
    speed_ratio: round(z2 / z1, 4),
    center_distance_mm: round(centerDist, 4),
    exact_belt_length_mm: round(exactLength, 4),
    standard_belt_teeth: standardBeltTeeth,
    standard_belt_length_mm: round(standardBeltLength, 4),
    center_distance_for_standard_belt_mm: round(adjustedCenterDist, 4),
    wrap_angle_small_deg: round((wrapSmallRad * 180) / Math.PI, 2),
    wrap_angle_large_deg: round((wrapLargeRad * 180) / Math.PI, 2),
    teeth_in_mesh_small: timSmall,
    teeth_in_mesh_small_exact: round(timSmallExact, 2),
    teeth_in_mesh_large: timLarge,
    warnings,
    recommended_features: [
      { tool: "add_belt_pulley", params: { profile: spec.id, teeth: z1 } },
      { tool: "add_belt_pulley", params: { profile: spec.id, teeth: z2 } },
    ],
  };
}

const obj = (
  properties: Record<string, JsonSchema>,
  required: string[] = [],
): JsonSchema => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
});

/** Build the 3D-printing and timing-belt MCP tools (`export_for_slicer`, `belt_pulley_calc`). */
export function printMcpTools(rest: PrintToolRest): ToolDef[] {
  return [
    {
      name: "export_for_slicer",
      description:
        "Check 3D-printer build-plate fit against a printer preset (Bambu X1C/P1S/A1/A1 mini, Prusa MK4/Core One, Voron 2.4 300/350, Ender 3) or custom bed_mm, recommend orientation or split_with_pins if oversized, export 3MF or STL, and return the desktop slicer launch URI and print summary.",
      parameters: obj(
        {
          document_id: {
            type: "string",
            minLength: 1,
            description: "Document id (from list_documents or create_document)",
          },
          branch: {
            type: "string",
            minLength: 1,
            description: "Branch name; default the document's default branch",
          },
          tab: {
            type: "string",
            minLength: 1,
            description: "Component tab id or name; default the first Component",
          },
          body_id: {
            type: "string",
            minLength: 1,
            description: "Optional single body id to check and export",
          },
          printer: {
            type: "string",
            description:
              "Printer preset id or name (bambu_x1c, bambu_p1s, bambu_a1, bambu_a1_mini, prusa_mk4, prusa_core_one, voron_2_4_300, voron_2_4_350, ender_3). Default bambu_x1c.",
          },
          bed_mm: {
            type: "array",
            items: { type: "number", exclusiveMinimum: 0 },
            minItems: 3,
            maxItems: 3,
            description: "Optional custom printer build volume [X, Y, Z] in mm (overrides preset).",
          },
          slicer: {
            type: "string",
            enum: ["bambustudio", "orcaslicer", "prusaslicer", "cura"],
            description: "Target slicer application (default matches printer preset, or bambustudio).",
          },
          format: {
            type: "string",
            enum: ["3mf", "stl"],
            description: "Export mesh format: 3mf (default) or stl.",
          },
          margin_mm: {
            type: "number",
            minimum: 0,
            description: "Build-plate perimeter margin per side in mm (default 4).",
          },
          path: {
            type: "string",
            minLength: 1,
            description: "Optional local file path to write the exported 3MF/STL file.",
          },
        },
        ["document_id"],
      ),
      async run(args) {
        const docId = String(args.document_id);
        const printerArg = typeof args.printer === "string" ? args.printer : "bambu_x1c";
        const preset = findPreset(printerArg);
        const customBed = Array.isArray(args.bed_mm) && args.bed_mm.length === 3
          ? ([Number(args.bed_mm[0]), Number(args.bed_mm[1]), Number(args.bed_mm[2])] as Vec3)
          : null;

        if (!customBed && !preset) {
          return {
            ok: false,
            error: `Unknown printer preset ${JSON.stringify(printerArg)}. Available presets: ${PRINTER_PRESETS.map((p) => p.id).join(", ")}.`,
          };
        }

        const bedMm: Vec3 = customBed ?? preset!.bed_mm;
        const printerName = customBed ? `Custom (${bedMm.join(" × ")} mm)` : preset!.name;
        const slicer: SlicerId =
          (args.slicer as SlicerId | undefined) ?? preset?.default_slicer ?? "bambustudio";
        const format = (args.format as "3mf" | "stl" | undefined) ?? "3mf";
        const margin = typeof args.margin_mm === "number" ? args.margin_mm : 4;

        const info = await rest.document(docId);
        const branch = (args.branch as string | undefined) ?? info.default_branch ?? "main";
        const head = await rest.head(info.id, branch);
        const tabId = resolveTabId(head.doc, args.tab as string | undefined);
        if (!tabId) {
          return { ok: false, error: `Component tab not found in document ${docId}.` };
        }

        const regen = await rest.regenerate(info.id, branch, tabId);
        const allBodies = regen.bodies ?? [];
        const bodyId = args.body_id as string | undefined;
        const selectedBodies = bodyId
          ? allBodies.filter((b) => b.id === bodyId)
          : allBodies;
        if (selectedBodies.length === 0) {
          return {
            ok: false,
            error: bodyId
              ? `Body ${JSON.stringify(bodyId)} not found in tab ${tabId}.`
              : `No solid bodies found in tab ${tabId} to export.`,
          };
        }

        const partSize = combinedSize(selectedBodies);
        if (!partSize) {
          return { ok: false, error: "Could not determine part bounding box from regenerated geometry." };
        }

        const fit = evaluateBedFit(partSize, bedMm, margin);

        if (rest.exportAudit) {
          await rest.exportAudit(info.id, { format, tab_id: tabId, branch, slicer }).catch(() => undefined);
        }
        const exported = await rest.exportFile(info.id, branch, tabId, format, bodyId);
        const defaultName = `${info.name.replace(/[^a-zA-Z0-9._-]+/g, "_") || "part"}.${format}`;
        const filename = exported.filename ?? defaultName;

        let writtenPath: string | undefined;
        if (typeof args.path === "string" && localFilesEnabled()) {
          writtenPath = localPath(args.path);
          mkdirSync(dirname(writtenPath), { recursive: true });
          writeFileSync(writtenPath, exported.bytes);
        }

        const uriTarget = writtenPath ? `file://${writtenPath}` : filename;
        const slicerUri = `${SLICER_SCHEMES[slicer]}${encodeURIComponent(uriTarget)}`;

        const totalVolumeMm3 = selectedBodies.reduce((acc, b) => acc + (b.mass?.volume ?? 0), 0);
        const summary = fit.fits_bed
          ? fit.needs_rotation
            ? `Fits ${printerName} when rotated to orientation [${fit.recommended_orientation.join(", ")}] (${fit.oriented_size_mm.join(" × ")} mm). Exported ${format.toUpperCase()} (${exported.bytes.byteLength} bytes).`
            : `Fits ${printerName} as oriented (${partSize.map((v) => round(v, 1)).join(" × ")} mm). Exported ${format.toUpperCase()} (${exported.bytes.byteLength} bytes).`
          : `Oversized for ${printerName}: part is ${partSize.map((v) => round(v, 1)).join(" × ")} mm vs usable bed ${fit.usable_bed_mm.join(" × ")} mm. Recommend splitting with add_split_with_pins along ${(fit.split_recommendation as { axis: string }).axis.toUpperCase()}.`;

        return {
          ok: true,
          printer: printerName,
          bed_mm: bedMm,
          part_size_mm: partSize.map((v) => round(v, 2)),
          volume_mm3: round(totalVolumeMm3, 2),
          body_count: selectedBodies.length,
          ...fit,
          slicer,
          slicer_uri: slicerUri,
          format,
          bytes: exported.bytes.byteLength,
          filename,
          ...(writtenPath ? { path: writtenPath } : {}),
          summary,
        };
      },
    },
    {
      name: "belt_pulley_calc",
      description:
        "Calculate timing belt drive geometry (GT2, HTD3M, HTD5M, T2.5, MXL): exact pulley pitch and outside diameters, closed-loop belt length, standard belt tooth count, exact center distance, wrap angles, teeth in mesh, and speed ratio. Use before calling add_belt_pulley.",
      parameters: obj(
        {
          profile: {
            type: "string",
            enum: ["gt2", "htd3m", "htd5m", "t2_5", "mxl"],
            description: "Timing belt tooth profile (default gt2).",
          },
          teeth_1: {
            type: "integer",
            minimum: 8,
            maximum: 200,
            description: "Number of teeth on driving pulley 1.",
          },
          teeth_2: {
            type: "integer",
            minimum: 8,
            maximum: 200,
            description: "Number of teeth on driven pulley 2.",
          },
          center_distance_mm: {
            type: "number",
            exclusiveMinimum: 0,
            description: "Target center-to-center distance between pulley shafts (mm).",
          },
          belt_length_mm: {
            type: "number",
            exclusiveMinimum: 0,
            description: "Known closed-loop belt pitch length (mm); solves for exact center distance.",
          },
          belt_teeth: {
            type: "integer",
            minimum: 20,
            description: "Known closed-loop belt tooth count (e.g. 100 for a 200 mm GT2 belt); solves for exact center distance.",
          },
        },
        ["teeth_1", "teeth_2"],
      ),
      async run(args) {
        return calculateBeltDrive({
          profile: args.profile as string | undefined,
          teeth_1: Number(args.teeth_1),
          teeth_2: Number(args.teeth_2),
          center_distance_mm:
            args.center_distance_mm !== undefined ? Number(args.center_distance_mm) : undefined,
          belt_length_mm:
            args.belt_length_mm !== undefined ? Number(args.belt_length_mm) : undefined,
          belt_teeth: args.belt_teeth !== undefined ? Number(args.belt_teeth) : undefined,
        });
      },
    },
  ];
}
