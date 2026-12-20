/**
 * What @ offers in a Component (mentions.ts): what is selected first (a
 * face, an edge, a feature picked in the tree), the faces of a selected
 * feature, then the parts, the features in tree order (in their class
 * colour, with their key parameters), the origin planes, the variables and
 * the document's other Components.
 *
 * Also: whether a ref still names something (a stale @name is marked, not
 * dropped), and selecting a picked item through the studio's own selection
 * (AgentHost.revealFeatures / selectRefs: no second selection store).
 */
import { Box, Variable } from "lucide-react";
import type { StudioSnapshot } from "../context";
import type { Document } from "../../doc/types";
import { featureDef } from "../../partstudio/catalog";
import { defaultsOf, featureTypeWord, operationOf } from "../../partstudio/featureType";
import { describeRef, facesOfFeature, featureOfFace } from "../../partstudio/references";
import { featureKindIcon, Part, ReferencePlane } from "../../ui/icons/cad/core";
import { featureClass, featureFacts } from "../../ui/icons/featureClass";
import { SelectEdge, SelectFace, SelectVertex } from "../../partstudio/icons";
import type { AgentHost } from "./host";
import { refKind, uniqueLabels, type Mention } from "./mentions";

const PLANES: [string, string][] = [["plane:top", "Top plane"], ["plane:front", "Front plane"], ["plane:right", "Right plane"]];
/** A feature can make hundreds of faces (a pattern); the list offers the first ones, typing narrows. */
const MAX_FACES = 24;

const round = (n: number) => String(Math.round(n * 100) / 100);

const TAB_KIND_LABEL: Record<string, string> = {
  part_studio: "Component",
  assembly: "Assembly",
  drawing: "Drawing",
  bom: "BOM",
  cam: "Manufacture",
  sim: "Simulation",
  canvas: "Canvas",
  scad: "OpenSCAD",
};

export function studioMentions(snap: StudioSnapshot, doc?: Document | null): Mention[] {
  const features = new Map(snap.features.map((f) => [f.id, f]));
  const bodies = snap.result?.bodies ?? [];
  const faceInfo = new Map(bodies.flatMap((b) => (b.faceInfo ?? []).map((f) => [f.ref, f] as const)));
  const featureMention = (id: string, group: string): Mention | null => {
    const f = features.get(id);
    if (!f) return null;
    const def = featureDef(f.kind);
    const op = operationOf(f);
    const facts = featureFacts(f, { defaults: defaultsOf(def), instances: snap.result?.features?.[id]?.data?.instances }).join(" · ");
    return {
      ref: `feature:${id}`,
      label: f.name,
      kind: featureTypeWord(f, def),
      group,
      icon: featureKindIcon(f.kind, op),
      fc: featureClass(f.kind, op),
      ...(f.suppressed || facts ? { detail: [f.suppressed && "suppressed", facts].filter(Boolean).join(", ") } : {}),
    };
  };
  const faceMention = (ref: string, group: string): Mention => {
    const info = faceInfo.get(ref);
    const shape = info ? [info.type, info.radius ? `R${round(info.radius)} mm` : "", info.area ? `${round(info.area)} mm²` : ""].filter(Boolean).join(", ") : undefined;
    const label = describeRef(ref, snap.names);
    return { ref, label: info && label.startsWith("Face of") ? `${label} · ${info.type}` : label, kind: "Face", group, icon: SelectFace, ...(shape ? { detail: shape } : {}) };
  };
  const partLabel = (id: string) => describeRef(`body:${id}`, snap.names);
  const selected = snap.selection.map((ref): Mention | null => {
    if (ref.startsWith("feature:")) return featureMention(ref.slice(8), "Selected");
    if (ref.startsWith("body:")) return { ref, label: partLabel(ref.slice(5)), kind: "Part", group: "Selected", icon: Part };
    if (ref.startsWith("face:")) return faceMention(ref, "Selected");
    const kind = refKind(ref);
    const icon = ref.startsWith("edge:") ? SelectEdge : ref.startsWith("vertex:") ? SelectVertex : ref.startsWith("plane:") ? ReferencePlane : undefined;
    return { ref, label: describeRef(ref, snap.names), kind, group: "Selected", icon };
  });
  // The faces a selected feature made: "@ the end face of Extrude 2" without hunting for it in the view.
  const faces = snap.selection
    .filter((r) => r.startsWith("feature:"))
    .flatMap((r) => facesOfFeature(bodies, r.slice(8)).slice(0, MAX_FACES))
    .map((ref) => faceMention(ref, "Faces"));
  const parts = bodies.filter((b) => !b.id.startsWith("ctxi:") && !b.ghost).map((b): Mention => ({ ref: `body:${b.id}`, label: partLabel(b.id), kind: "Part", group: "Parts", icon: Part }));
  const feats = snap.features.map((f) => featureMention(f.id, "Features"));
  const planes = PLANES.map(([ref, label]): Mention => ({ ref, label, kind: "Plane", group: "Planes", icon: ReferencePlane }));
  // The studio's own variables shadow the document's of the same name, as in regeneration.
  const vars = { ...(doc?.variables ?? {}), ...snap.ps.variables };
  const variables = Object.entries(vars).map(([name, expr]): Mention => ({
    ref: `variable:${name}`,
    label: name,
    kind: name in snap.ps.variables ? "Variable" : "Document variable",
    group: "Variables",
    icon: Variable,
    detail: `= ${expr}`,
  }));
  const studios = Object.values(doc?.tabs ?? {})
    .filter((t) => t.id !== snap.tabId)
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
    .map((t): Mention => {
      const n = t.kind.type === "part_studio" ? Object.keys(t.kind.features).length : null;
      const detail = n !== null ? `another tab, ${n} feature${n === 1 ? "" : "s"}` : `another tab, ${TAB_KIND_LABEL[t.kind.type] ?? t.kind.type}`;
      return { ref: `tab:${t.id}`, label: t.name, kind: TAB_KIND_LABEL[t.kind.type] ?? t.kind.type, group: "Tabs", icon: Box, detail };
    });
  return uniqueLabels([...selected, ...faces, ...parts, ...feats, ...planes, ...variables, ...studios].filter((m): m is Mention => !!m));
}

/**
 * Whether `ref` still names something in this Component. Without a rebuild yet,
 * geometry refs get the benefit of the doubt; a feature, variable or tab is
 * checked against the document itself.
 */
export function studioRefExists(snap: StudioSnapshot, doc: Document | null | undefined, ref: string): boolean {
  const colon = ref.indexOf(":");
  const kind = ref.slice(0, colon);
  const rest = ref.slice(colon + 1);
  const bodies = snap.result?.bodies;
  const hasFeature = (id: string) => !!snap.ps.features[id];
  switch (kind) {
    case "feature": return hasFeature(rest);
    case "body": return !bodies || bodies.some((b) => b.id === rest);
    case "face": return !bodies ? hasFeature(featureOfFace(ref) ?? "") : bodies.some((b) => (b.faceInfo ?? []).some((f) => f.ref === ref) || (b.faces ?? []).some((f) => f.ref === ref));
    case "edge":
    case "vertex": return rest.split("#")[0].split("|").map(featureOfFace).every((f) => !f || hasFeature(f));
    case "region":
    case "spoint":
    case "sline": return hasFeature(rest.split(":")[0]);
    case "variable": return rest in snap.ps.variables || rest in (doc?.variables ?? {});
    case "tab": return !doc || !!doc.tabs[rest];
    default: return true;
  }
}

/** Refs the Component's selection holds (viewport, tree): what selecting a mention can show. */
const SELECTABLE = new Set(["body", "face", "edge", "vertex", "plane", "axis", "region", "spoint", "sline"]);

/**
 * Selects a picked @item in the Component as a click would: a feature in the
 * tree (scrolled into view), geometry in the view. Variables and other tabs
 * have nothing to select. Returns whether it selected anything.
 */
export function selectStudioMention(host: Pick<AgentHost, "revealFeatures" | "selectRefs">, ref: string): boolean {
  const kind = ref.slice(0, ref.indexOf(":"));
  if (kind === "feature" && host.revealFeatures) {
    host.revealFeatures([ref.slice(8)]);
    return true;
  }
  if (SELECTABLE.has(kind) && host.selectRefs) {
    host.selectRefs([ref]);
    return true;
  }
  return false;
}
