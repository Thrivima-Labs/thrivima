/**
 * Send-to-Slicer workflow utility for 3D printing:
 * - Printer bed presets (Bambu X1C/P1S/A1/A1 mini, Prusa MK4/Core One, Voron 2.4 300/350, Ender 3)
 * - Bed-fit & orientation checker with automatic `split_with_pins` recommendations
 * - Slicer protocol URI builders (Bambu Studio, OrcaSlicer, PrusaSlicer, UltiMaker Cura)
 * - Browser 3MF/STL download fallback
 */

export type SlicerId = "bambustudio" | "orcaslicer" | "prusaslicer" | "cura";
export type PrintExportFormat = "3mf" | "stl";
export type Vec3 = [number, number, number];
export type AxisName = "x" | "y" | "z";

export interface SlicerSpec {
  id: SlicerId;
  name: string;
  scheme: string;
  preferredFormat: PrintExportFormat;
  /** Protocol path prefix used when opening a model URL in the desktop slicer. */
  openPrefix: string;
}

export const SLICERS: Record<SlicerId, SlicerSpec> = {
  bambustudio: {
    id: "bambustudio",
    name: "Bambu Studio",
    scheme: "bambustudio",
    preferredFormat: "3mf",
    openPrefix: "bambustudio://open?file=",
  },
  orcaslicer: {
    id: "orcaslicer",
    name: "OrcaSlicer",
    scheme: "orcaslicer",
    preferredFormat: "3mf",
    openPrefix: "orcaslicer://open?file=",
  },
  prusaslicer: {
    id: "prusaslicer",
    name: "PrusaSlicer",
    scheme: "prusaslicer",
    preferredFormat: "3mf",
    openPrefix: "prusaslicer://open?file=",
  },
  cura: {
    id: "cura",
    name: "UltiMaker Cura",
    scheme: "cura",
    preferredFormat: "3mf",
    openPrefix: "cura://open?file=",
  },
};

export interface PrinterPreset {
  id: string;
  name: string;
  manufacturer: string;
  /** Printable build volume [X, Y, Z] in mm. */
  bedMm: Vec3;
  defaultSlicer: SlicerId;
}

export const PRINTER_PRESETS: readonly PrinterPreset[] = [
  { id: "bambu_x1c", name: "Bambu X1C", manufacturer: "Bambu Lab", bedMm: [256, 256, 256], defaultSlicer: "bambustudio" },
  { id: "bambu_p1s", name: "Bambu P1S", manufacturer: "Bambu Lab", bedMm: [256, 256, 256], defaultSlicer: "bambustudio" },
  { id: "bambu_a1", name: "Bambu A1", manufacturer: "Bambu Lab", bedMm: [256, 256, 256], defaultSlicer: "bambustudio" },
  { id: "bambu_a1_mini", name: "Bambu A1 mini", manufacturer: "Bambu Lab", bedMm: [180, 180, 180], defaultSlicer: "bambustudio" },
  { id: "prusa_mk4", name: "Prusa MK4", manufacturer: "Prusa Research", bedMm: [250, 210, 220], defaultSlicer: "prusaslicer" },
  { id: "prusa_core_one", name: "Prusa Core One", manufacturer: "Prusa Research", bedMm: [250, 220, 270], defaultSlicer: "prusaslicer" },
  { id: "voron_2_4_300", name: "Voron 2.4 300", manufacturer: "Voron Design", bedMm: [300, 300, 300], defaultSlicer: "orcaslicer" },
  { id: "voron_2_4_350", name: "Voron 2.4 350", manufacturer: "Voron Design", bedMm: [350, 350, 350], defaultSlicer: "orcaslicer" },
  { id: "ender_3", name: "Ender 3", manufacturer: "Creality", bedMm: [220, 220, 250], defaultSlicer: "cura" },
] as const;

/** Default safety margin kept clear of the build plate perimeter (mm per side). */
export const DEFAULT_BED_MARGIN_MM = 4;

/** Look up a printer preset by id or human-readable name (case- and punctuation-insensitive). */
export function findPrinterPreset(idOrName: string): PrinterPreset | undefined {
  const norm = idOrName.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
  return PRINTER_PRESETS.find((p) => {
    const nameNorm = p.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
    return p.id === norm || nameNorm === norm;
  });
}

export interface SplitPlan {
  needed: boolean;
  /** Number of pieces required along [X, Y, Z]. */
  piecesPerAxis: Vec3;
  totalPieces: number;
  /** Primary axis to split first with `split_with_pins`. */
  primaryAxis: AxisName;
  /** Recommended `split_with_pins` plane offsets from body center along `primaryAxis` (mm). */
  cutOffsetsMm: number[];
  summary: string;
}

export interface BedFitReport {
  fits: boolean;
  fitsAsOriented: boolean;
  needsRotation: boolean;
  partSizeMm: Vec3;
  bedMm: Vec3;
  usableBedMm: Vec3;
  /** Axis mapping `[bedX, bedY, bedZ]` taken from the part's original axes, e.g. `["x", "y", "z"]`. */
  recommendedOrientation: [AxisName, AxisName, AxisName];
  /** Part size after applying `recommendedOrientation`. */
  orientedSizeMm: Vec3;
  /** Amount by which each axis exceeds usable bed dimensions (0 when it fits). */
  overflowMm: Vec3;
  splitRecommendation: SplitPlan | null;
}

const AXIS_LABELS: readonly AxisName[] = ["x", "y", "z"];
const ORIENTATION_PERMS: readonly [number, number, number][] = [
  [0, 1, 2], // as-is
  [1, 0, 2], // rotate 90° around Z (swap X/Y on bed)
  [0, 2, 1], // tilt onto Y face
  [2, 0, 1], // tilt + spin
  [1, 2, 0], // tilt onto X face
  [2, 1, 0], // tilt onto X face + spin
];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Evaluate whether a part of bounding-box size `partSizeMm` fits on `bedMm`
 * (allowing `marginMm` clearance on each XY edge). Tries all 6 axis-aligned
 * 90° orientations before recommending a `split_with_pins` cut plan.
 */
export function checkBedFit(
  partSizeMm: Vec3,
  bedMm: Vec3,
  marginMm: number = DEFAULT_BED_MARGIN_MM,
): BedFitReport {
  const usable: Vec3 = [
    Math.max(1, bedMm[0] - 2 * marginMm),
    Math.max(1, bedMm[1] - 2 * marginMm),
    Math.max(1, bedMm[2]),
  ];

  const fitsPerm = (perm: readonly [number, number, number]): boolean =>
    partSizeMm[perm[0]] <= usable[0] + 1e-6 &&
    partSizeMm[perm[1]] <= usable[1] + 1e-6 &&
    partSizeMm[perm[2]] <= usable[2] + 1e-6;

  const fitsAsOriented = fitsPerm(ORIENTATION_PERMS[0]);
  let chosenPerm: readonly [number, number, number] = ORIENTATION_PERMS[0];
  let fits = fitsAsOriented;

  if (!fitsAsOriented) {
    // Prefer the orientation that fits with lowest Z height (better bed stability & faster print).
    const valid = ORIENTATION_PERMS.filter(fitsPerm);
    if (valid.length > 0) {
      valid.sort((a, b) => partSizeMm[a[2]] - partSizeMm[b[2]]);
      chosenPerm = valid[0];
      fits = true;
    } else {
      // No orientation fits: pick the one minimizing total piece count, then total overflow.
      let bestScore = Number.POSITIVE_INFINITY;
      for (const perm of ORIENTATION_PERMS) {
        const px = Math.ceil(partSizeMm[perm[0]] / usable[0]);
        const py = Math.ceil(partSizeMm[perm[1]] / usable[1]);
        const pz = Math.ceil(partSizeMm[perm[2]] / usable[2]);
        const overflow =
          Math.max(0, partSizeMm[perm[0]] - usable[0]) +
          Math.max(0, partSizeMm[perm[1]] - usable[1]) +
          Math.max(0, partSizeMm[perm[2]] - usable[2]);
        const score = px * py * pz * 1e6 + overflow;
        if (score < bestScore) {
          bestScore = score;
          chosenPerm = perm;
        }
      }
    }
  }

  const oriented: Vec3 = [
    round2(partSizeMm[chosenPerm[0]]),
    round2(partSizeMm[chosenPerm[1]]),
    round2(partSizeMm[chosenPerm[2]]),
  ];
  const overflow: Vec3 = [
    round2(Math.max(0, oriented[0] - usable[0])),
    round2(Math.max(0, oriented[1] - usable[1])),
    round2(Math.max(0, oriented[2] - usable[2])),
  ];

  let splitRecommendation: SplitPlan | null = null;
  if (!fits) {
    const pieces: Vec3 = [
      Math.max(1, Math.ceil(partSizeMm[0] / usable[0])),
      Math.max(1, Math.ceil(partSizeMm[1] / usable[1])),
      Math.max(1, Math.ceil(partSizeMm[2] / usable[2])),
    ];
    // Pick the part axis with the largest overflow ratio for the primary split_with_pins cut.
    const ratios = [
      partSizeMm[0] / usable[0],
      partSizeMm[1] / usable[1],
      partSizeMm[2] / usable[2],
    ];
    let primaryIdx = 0;
    if (ratios[1] > ratios[primaryIdx]) primaryIdx = 1;
    if (ratios[2] > ratios[primaryIdx]) primaryIdx = 2;
    const primaryAxis = AXIS_LABELS[primaryIdx];
    const cuts = pieces[primaryIdx];
    const span = partSizeMm[primaryIdx];
    const cutOffsetsMm: number[] = [];
    for (let i = 1; i < cuts; i++) {
      // Offsets relative to body center (-span/2 .. +span/2).
      cutOffsetsMm.push(round2(-span * 0.5 + (span * i) / cuts));
    }
    const totalPieces = pieces[0] * pieces[1] * pieces[2];
    splitRecommendation = {
      needed: true,
      piecesPerAxis: pieces,
      totalPieces,
      primaryAxis,
      cutOffsetsMm,
      summary: `Part (${partSizeMm.map(round2).join(" × ")} mm) exceeds usable bed (${usable.map(round2).join(" × ")} mm). Use split_with_pins along ${primaryAxis.toUpperCase()} (${totalPieces} piece${totalPieces === 1 ? "" : "s"}, cut offset${cutOffsetsMm.length === 1 ? "" : "s"} ${cutOffsetsMm.join(", ")} mm).`,
    };
  }

  return {
    fits,
    fitsAsOriented,
    needsRotation: fits && !fitsAsOriented,
    partSizeMm: [round2(partSizeMm[0]), round2(partSizeMm[1]), round2(partSizeMm[2])],
    bedMm,
    usableBedMm: [round2(usable[0]), round2(usable[1]), round2(usable[2])],
    recommendedOrientation: [
      AXIS_LABELS[chosenPerm[0]],
      AXIS_LABELS[chosenPerm[1]],
      AXIS_LABELS[chosenPerm[2]],
    ],
    orientedSizeMm: oriented,
    overflowMm: overflow,
    splitRecommendation,
  };
}

/** Build a custom-protocol launch URI for a desktop slicer. */
export function buildSlicerUri(slicer: SlicerId, fileUrlOrPath: string): string {
  const spec = SLICERS[slicer];
  if (!spec) {
    throw new Error(`Unsupported slicer: ${String(slicer)}`);
  }
  const target = fileUrlOrPath.trim();
  if (!target) {
    throw new Error("fileUrlOrPath must be non-empty");
  }
  return `${spec.openPrefix}${encodeURIComponent(target)}`;
}

/** MIME type for 3D-printing mesh export formats. */
export function printMimeType(format: PrintExportFormat): string {
  return format === "3mf" ? "model/3mf" : "model/stl";
}

/** Ensure a filename ends with `.3mf` or `.stl`. */
export function normalizePrintFilename(name: string, format: PrintExportFormat): string {
  const cleaned = name.trim().replace(/[\\/:"*?<>|]+/g, "_") || "model";
  const ext = `.${format}`;
  if (cleaned.toLowerCase().endsWith(ext)) return cleaned;
  return `${cleaned.replace(/\.(3mf|stl)$/i, "")}${ext}`;
}

export interface BrowserDownloadEnv {
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  createAnchor: () => { href: string; download: string; click: () => void };
}

/** Trigger a browser file download of a 3MF or STL byte buffer. */
export function downloadModelFile(
  bytes: Uint8Array,
  filename: string,
  format: PrintExportFormat,
  env?: BrowserDownloadEnv,
): string {
  const finalName = normalizePrintFilename(filename, format);
  const blob = new Blob([bytes as unknown as BlobPart], { type: printMimeType(format) });
  const runtime: BrowserDownloadEnv | null =
    env ??
    (typeof URL !== "undefined" && typeof document !== "undefined"
      ? {
          createObjectURL: (b) => URL.createObjectURL(b),
          revokeObjectURL: (u) => URL.revokeObjectURL(u),
          createAnchor: () => document.createElement("a"),
        }
      : null);
  if (!runtime) {
    throw new Error("Browser download environment is unavailable");
  }
  const url = runtime.createObjectURL(blob);
  try {
    const a = runtime.createAnchor();
    a.href = url;
    a.download = finalName;
    a.click();
  } finally {
    runtime.revokeObjectURL(url);
  }
  return finalName;
}

export interface SendToSlicerOptions {
  slicer: SlicerId;
  filename: string;
  format?: PrintExportFormat;
  /** Public or authenticated download URL that a desktop slicer can open via URI scheme. */
  fileUrl?: string;
  /** Raw exported 3MF/STL bytes for browser download fallback. */
  bytes?: Uint8Array;
  /** Optional protocol launcher override (defaults to `window.location.assign`). */
  launchUri?: (uri: string) => void;
  /** Optional browser download environment override for testing. */
  downloadEnv?: BrowserDownloadEnv;
}

export interface SendToSlicerResult {
  method: "protocol" | "download";
  slicer: SlicerId;
  format: PrintExportFormat;
  uri?: string;
  downloadedFilename?: string;
}

/**
 * Send an exported 3D model to the chosen desktop slicer via its custom URI
 * scheme when `fileUrl` is provided, falling back cleanly to a browser file
 * download when no remote URL is available or protocol launch fails.
 */
export function sendToSlicer(opts: SendToSlicerOptions): SendToSlicerResult {
  const spec = SLICERS[opts.slicer];
  const format = opts.format ?? spec.preferredFormat;

  if (opts.fileUrl) {
    const uri = buildSlicerUri(opts.slicer, opts.fileUrl);
    const launcher =
      opts.launchUri ??
      (typeof window !== "undefined"
        ? (u: string) => {
            window.location.assign(u);
          }
        : undefined);
    if (launcher) {
      try {
        launcher(uri);
        return { method: "protocol", slicer: opts.slicer, format, uri };
      } catch {
        // Fall through to browser download fallback below.
      }
    } else if (!opts.bytes) {
      return { method: "protocol", slicer: opts.slicer, format, uri };
    }
  }

  if (!opts.bytes) {
    throw new Error("sendToSlicer requires either fileUrl or bytes for download fallback");
  }
  const downloadedFilename = downloadModelFile(opts.bytes, opts.filename, format, opts.downloadEnv);
  return {
    method: "download",
    slicer: opts.slicer,
    format,
    downloadedFilename,
  };
}
