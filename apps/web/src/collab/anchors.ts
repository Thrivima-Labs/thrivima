/**
 * What a comment is about (plan 4.10 task 5, usability critic: "a comment on
 * a face has no visible anchor"): the selected entities in words ("End face
 * of Extrude 1"), the point on the model where they were picked, and the view
 * the author had. The panel shows the words, the viewport a numbered pin at
 * the point, and "Go to" restores the view (C1 overlay and C11 handle).
 *
 * The point comes from the click that made the selection: a capture listener
 * notes the last pointer-down on a viewport canvas, and when the selection
 * changes soon after, the model under that pixel is ray-cast at once, before
 * the camera can move.
 */
import { Raycaster, Vector2, type Mesh, type Object3D } from "three";
import type { CameraState, Document } from "../doc/types";
import { describeRef, type RefNames } from "../partstudio/references";
import { getActiveViewport } from "../viewport/active";
import type { Vec3 } from "../viewport/types";
import { plural } from "../ui/format";

/** The opaque `geometry` of a comment anchor (protocol CommentAnchor), as GraphiCAD writes it. */
export interface AnchorGeometry {
  refs?: string[];
  /** "End face of Extrude 1", "2 edges of Fillet 1". */
  label?: string;
  /** Where the entity was picked, in world mm. */
  point?: Vec3;
  /** The author's view (orbit target, distance, angles). */
  camera?: CameraState;
}

export interface CommentAnchor {
  tab_id?: string;
  geometry?: AnchorGeometry | null;
}

// ---------------------------------------------------------------- the picked point

let lastDown: { x: number; y: number; t: number; canvas: HTMLCanvasElement } | null = null;
let listening = false;

/** Starts noting pointer-downs on viewport canvases (once per page). */
export function watchCanvasClicks(): void {
  if (listening || typeof document === "undefined") return;
  listening = true;
  document.addEventListener(
    "pointerdown",
    (e) => {
      const t = e.target;
      if (t instanceof HTMLCanvasElement && t.closest(".viewport")) lastDown = { x: e.clientX, y: e.clientY, t: performance.now(), canvas: t };
    },
    true,
  );
}

const isPickable = (o: Object3D): o is Mesh => {
  const m = o as Mesh & { isLineSegments2?: boolean; isLine2?: boolean };
  return !!m.isMesh && !m.isLineSegments2 && !m.isLine2;
};
const visible = (o: Object3D | null): boolean => !o || (o.visible && visible(o.parent));

/**
 * The model point under the last click on the active viewport, when that click
 * was within `withinMs`; null otherwise (a pick from the feature list, say).
 */
export function recentPickPoint(withinMs = 1500): Vec3 | null {
  const down = lastDown;
  if (!down || performance.now() - down.t > withinMs) return null;
  const ctx = getActiveViewport()?.overlay();
  if (!ctx || ctx.dom !== down.canvas) return null;
  const r = ctx.dom.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const ndc = new Vector2(((down.x - r.left) / r.width) * 2 - 1, -((down.y - r.top) / r.height) * 2 + 1);
  const ray = new Raycaster();
  ray.setFromCamera(ndc, ctx.camera());
  const meshes: Mesh[] = [];
  ctx.scene.traverse((o) => {
    if (isPickable(o) && visible(o)) meshes.push(o);
  });
  try {
    const hit = ray.intersectObjects(meshes, false)[0];
    return hit ? [hit.point.x, hit.point.y, hit.point.z] : null;
  } catch {
    // Something in the scene that cannot be ray-cast: no pin, the words and the view still say where.
    return null;
  }
}

/** The active view's camera, for "Go to". */
export function currentCamera(): CameraState | undefined {
  try {
    return getActiveViewport()?.getCamera() ?? undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- words

/** Names features of one Component for S2's reference labels. */
export function refNames(doc: Document | undefined, tabId: string | undefined): RefNames {
  const tab = tabId ? doc?.tabs[tabId] : undefined;
  const features = tab?.kind.type === "part_studio" ? tab.kind.features : {};
  const ordered = Object.values(features).sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  return {
    feature: (id) => features[id]?.name,
    order: (id) => ordered.findIndex((f) => f.id === id),
  };
}

/** The selection in words: "End face of Extrude 1", "2 edges of Fillet 1", "Top plane and 2 more". */
export function selectionLabel(refs: readonly string[], doc: Document | undefined, tabId: string | undefined): string | null {
  if (!refs.length) return null;
  const names = refNames(doc, tabId);
  const labels = refs.map((r) => describeRef(r, names));
  if (labels.length === 1) return labels[0];
  if (labels.every((l) => l === labels[0])) {
    // "Edge of Fillet 1" twice reads "2 edges of Fillet 1".
    const m = /^(Edge|Face|Vertex|Start face|End face) of (.+)$/.exec(labels[0]);
    if (m) {
      const noun = m[1].toLowerCase();
      return `${plural(labels.length, noun, noun === "vertex" ? "vertices" : `${noun}s`)} of ${m[2]}`;
    }
  }
  return `${labels[0]} and ${labels.length - 1} more`;
}

/** What a thread is about, in words: "End face of Extrude 1 · Component 1", "Component 1". */
export function anchorText(anchor: CommentAnchor | null | undefined, doc: Document | undefined): string | null {
  const a = anchor ?? {};
  const tab = a.tab_id ? doc?.tabs[a.tab_id]?.name : undefined;
  const g = a.geometry ?? undefined;
  const refs = Array.isArray(g?.refs) ? g.refs : [];
  const what = g?.label ?? (refs.length ? selectionLabel(refs, doc, a.tab_id) : null);
  if (what && tab) return `${what} · ${tab}`;
  return what ?? tab ?? null;
}

/** The anchor of a new comment: the open tab, the selection in words, where it was picked and the view. */
export function newAnchor(tabId: string | undefined, selection: readonly string[], doc: Document | undefined, point: Vec3 | null): CommentAnchor {
  if (!tabId) return {};
  const camera = currentCamera();
  const geometry: AnchorGeometry = {};
  if (selection.length) {
    geometry.refs = [...selection];
    geometry.label = selectionLabel(selection, doc, tabId) ?? undefined;
    if (point) geometry.point = point;
  }
  if (camera) geometry.camera = camera;
  return { tab_id: tabId, geometry: Object.keys(geometry).length ? geometry : undefined };
}
