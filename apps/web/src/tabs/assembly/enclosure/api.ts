/**
 * The electronics endpoint (`POST /documents/{id}/branches/{b}/electronics`,
 * docs/electronics.md), typed for the Enclosure panel. The server does the
 * geometry and saves the change; nothing here edits the document itself.
 */
import { api } from "../../../api/http";

export type Edge = "north" | "south" | "east" | "west";

export interface FileRef { role: string; name: string; hash: string; inline?: boolean }
export interface FileStatus { role: string; name: string; pinned: string; state: "current" | "newer" | "missing" | "inline"; newer: { hash: string; name: string; created_at: number } | null }

export interface BoardRow {
  id: string;
  name: string;
  source: "step" | "dxf";
  tab: string;
  instances: string[];
  size_mm: { width: number; height: number; thickness: number };
  connectors: number;
  mounting_holes: number;
  components: number;
  pinned: FileRef[];
  imported_at: number;
  source_moved: boolean;
  source_status: FileStatus[];
  enclosure: { tab: string; params: EnclosureParams; instances: { base: string; lid: string } } | null;
}

export interface EnclosureParams {
  wall: number;
  floor: number;
  lid_thickness: number;
  clearance: number;
  clearance_above: number;
  standoff_height: number;
  standoff_diameter: number;
  pilot_diameter: number;
  pilot_depth: number;
  screw_clearance: number;
  boss_diameter: number;
  lip_height: number;
  lip_thickness: number;
  lip_clearance: number;
  round_corners: boolean;
  aperture_clearance: number;
  vents: { count: number; slot_width: number; slot_length: number; pitch: number; along_x: boolean } | null;
  cable_passes: { id: string; edge: Edge; position: number; diameter: number; z?: number }[];
  tab_id: string;
  tab_name: string;
}

export const DEFAULT_PARAMS: EnclosureParams = {
  wall: 2, floor: 2, lid_thickness: 2, clearance: 1, clearance_above: 2,
  standoff_height: 4, standoff_diameter: 6, pilot_diameter: 2.5, pilot_depth: 6,
  screw_clearance: 3.4, boss_diameter: 7, lip_height: 2, lip_thickness: 1, lip_clearance: 0.2,
  round_corners: false, aperture_clearance: 0.4, vents: null, cable_passes: [], tab_id: "enclosure", tab_name: "Enclosure",
};

export interface FeatureInfo { id: string; name: string; kind: string; part: "reference" | "base" | "lid"; what: string }
export interface Aperture {
  id: string; name: string; source: "connector" | "cable"; shape: "rect" | "circle"; edge: Edge;
  u: number; v: number; w: number; h: number; inner: number; outer: number;
  status: "ok" | "blocked" | "outside"; issues: string[];
}
export interface ApertureIssue { id: string; name: string; wall: string; issues: string[] }
export interface Report { blocked: ApertureIssue[]; outside: ApertureIssue[]; warnings: string[] }
export interface Violation { kind: string; item: string; message: string; actual_mm: number; required_mm: number }

export interface ImportResult {
  ok: true; dry_run: boolean; applied: boolean; board: string; name: string; part_studio: string; instances: string[]; source: string;
  size_mm: { width: number; height: number; thickness: number }; mounting_holes: number; components: number;
  connectors: { id: string; name: string; edge: Edge; position: number }[]; warnings: string[]; pinned: FileRef[];
}
export interface GenerateResult {
  ok: true; dry_run: boolean; applied: boolean; board: string; part_studio: string; parts: number; instances: string[];
  features: FeatureInfo[]; standoffs: unknown[]; lid_bosses: unknown[]; vents: unknown[]; apertures: Aperture[]; apertures_cut: number;
  report: Report; clearance_violations: Violation[]; warnings: unknown[]; interference_instances: string[];
}
export interface CheckResult { ok: true; board: string; clearance_violations: Violation[]; apertures: Report; interference: { instances: string[] } }
export interface CutRow { panel: string; item: string; feature: string; shape: string; x_mm: number; y_mm: number; width_mm: number | null; height_mm: number | null; diameter_mm: number | null; perimeter_mm: number }
export interface PanelResult {
  ok: true; board: string; available: string[];
  panel: { panel: string; thickness_mm: number; width_mm: number; height_mm: number; dxf: string; csv: string; cut_list: CutRow[]; cut_length_mm: number; notes: string[] };
}

export interface Mount {
  origin?: [number, number, number];
  normal?: [number, number, number];
  x_axis?: [number, number, number];
  position?: [number, number, number];
  rotation_z?: number;
  offset?: number;
  flip?: boolean;
  anchor?: "origin" | "center";
}

export interface ImportRequest {
  name?: string;
  step?: { hash: string };
  outline?: { hash: string };
  sidecar_file?: { hash: string };
  mount?: Mount;
  dry_run?: boolean;
}

const url = (doc: string, branch: string) => `/documents/${encodeURIComponent(doc)}/branches/${encodeURIComponent(branch)}/electronics`;

export const electronics = {
  boards: (doc: string, branch: string) => api<{ ok: true; boards: BoardRow[] }>("POST", url(doc, branch), { action: "boards" }),
  importBoard: (doc: string, branch: string, req: ImportRequest) => api<ImportResult>("POST", url(doc, branch), { action: "import_board", ...req }),
  generate: (doc: string, branch: string, board: string, params: Partial<EnclosureParams>, dry_run: boolean) =>
    api<GenerateResult>("POST", url(doc, branch), { action: "generate_enclosure", board, params, dry_run }),
  apertures: (doc: string, branch: string, board: string, params: Partial<EnclosureParams>) =>
    api<{ ok: true; apertures: Aperture[]; report: Report; cut: number }>("POST", url(doc, branch), { action: "list_apertures", board, params }),
  check: (doc: string, branch: string, board: string, params: Partial<EnclosureParams>) => api<CheckResult>("POST", url(doc, branch), { action: "check", board, params }),
  panel: (doc: string, branch: string, board: string, panel: string, params: Partial<EnclosureParams>) =>
    api<PanelResult>("POST", url(doc, branch), { action: "export_panel", board, panel, params }),
};

/** Edits to the generator's parameters as the request body: only what differs from `base` (defaults or stored params). */
export function changed(p: EnclosureParams, base: EnclosureParams = DEFAULT_PARAMS): Partial<EnclosureParams> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) if (JSON.stringify(v) !== JSON.stringify((base as unknown as Record<string, unknown>)[k])) out[k] = v;
  return out as Partial<EnclosureParams>;
}

/** Saves text as a file the browser downloads. */
export function download(name: string, text: string, type: string) {
  const url_ = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url_;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url_), 1000);
}
