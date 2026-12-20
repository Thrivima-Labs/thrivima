/** gc-core document model (JSON shapes; see crates/gc-core/src/model.rs). */

export type ParamValue =
  | { t: "expr"; v: string }
  | { t: "bool"; v: boolean }
  | { t: "text"; v: string }
  | { t: "choice"; v: string }
  | { t: "refs"; v: string[] }
  | { t: "json"; v: unknown };

export interface Feature {
  id: string;
  name: string;
  order: string;
  kind: string;
  params: Record<string, ParamValue>;
  suppressed: boolean;
}

export interface PartStudio {
  variables: Record<string, string>;
  features: Record<string, Feature>;
  /** Configuration name → variable overrides. */
  configurations?: Record<string, Record<string, string>>;
  /** Named maps of JSON objects. `"parts"` holds per-body material, density and colour. */
  collections?: Record<string, Record<string, unknown>>;
}

export type TabKind =
  | ({ type: "part_studio" } & PartStudio)
  | { type: "scad"; source: string }
  | { type: "assembly"; collections: Record<string, Record<string, unknown>> }
  | { type: "drawing"; collections: Record<string, Record<string, unknown>> }
  | { type: "bom"; collections: Record<string, Record<string, unknown>> }
  | { type: "cam"; collections: Record<string, Record<string, unknown>> }
  | { type: "sim"; collections: Record<string, Record<string, unknown>> }
  | { type: "canvas"; collections: Record<string, Record<string, unknown>> };

export interface Tab {
  id: string;
  name: string;
  order: string;
  kind: TabKind;
}

export interface Document {
  id: string;
  name: string;
  units?: "mm" | "cm" | "m" | "in" | "ft";
  tabs: Record<string, Tab>;
  /** Document variables (name → expression), read by every Component; a studio's own variable of the same name shadows one. Absent when there are none. */
  variables?: Record<string, string>;
}

export type Op =
  | { op: "create_tab"; tab: Tab }
  | { op: "delete_tab"; tab: string }
  | { op: "rename_tab"; tab: string; name: string }
  | { op: "move_tab"; tab: string; order: string }
  | { op: "add_feature"; tab: string; feature: Feature }
  | { op: "delete_feature"; tab: string; feature: string }
  | { op: "move_feature"; tab: string; feature: string; order: string }
  | { op: "rename_feature"; tab: string; feature: string; name: string }
  | { op: "set_suppressed"; tab: string; feature: string; suppressed: boolean }
  | { op: "set_param"; tab: string; feature: string; key: string; value: ParamValue | null }
  | { op: "set_variable"; tab: string; name: string; expr: string | null }
  | { op: "set_scad_source"; tab: string; source: string }
  | { op: "set_config_value"; tab: string; configuration: string; name: string; expr: string | null }
  | { op: "set_entry"; tab: string; collection: string; id: string; value: unknown | null }
  | { op: "set_doc_variable"; name: string; expr: string | null }
  | { op: "batch"; ops: Op[] };

/** Orbit camera: target xyz, distance, azimuth, polar angle (shared for follow mode). */
export type CameraState = [number, number, number, number, number, number];

export interface Collaborator {
  id: string;
  name: string;
  color: string;
  client: number;
  presence?: { tab?: string; camera?: CameraState };
}

export interface HistoryEntry {
  seq: number;
  user: string;
  time: number;
  summary: string;
  /** The op this entry applied, so history can name it like the server's ("Edited Sketch 1"). */
  op?: Op;
}

// Sorted once per set of tabs: a render asks many times, and an imported assembly has two thousand tabs. Callers get
// their own array, as they always did.
const tabOrder = new WeakMap<Document["tabs"], Tab[]>();
export const orderedTabs = (d: Document): Tab[] => {
  let sorted = tabOrder.get(d.tabs);
  if (!sorted) {
    sorted = Object.values(d.tabs).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
    tabOrder.set(d.tabs, sorted);
  }
  return sorted.slice();
};
export const orderedFeatures = (ps: PartStudio) =>
  Object.values(ps.features).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.id.localeCompare(b.id)));
