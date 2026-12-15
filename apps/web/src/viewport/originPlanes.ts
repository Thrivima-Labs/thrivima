/**
 * The origin planes Top, Front and Right (plan §3.8, REN-6, PS-9): faint
 * squares through the origin with a DOM label, an origin dot, hover and
 * selection in the highlight colours, and picking (`plane:top`...).
 *
 * In "auto" they show while the view has no bodies (an empty Component
 * needs something to sketch on), while a plane is hovered, selected or
 * highlighted (from the feature tree, say), and while the consumer is
 * picking planes (its pick filter allows "plane"). A plane the user hid
 * from the tree or Views menu stays off unless they are picking a plane.
 *
 * Plane features (the Plane tool's results, `feature:<id>`) draw the same
 * way at their own origin, labelled with the feature's name. Unlike the
 * origin planes they always show, unless hidden, so a new plane is seen
 * where the kernel put it (a mirror or sketch on it can be judged by eye).
 */
import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { LineSegments2 } from "three/addons/lines/LineSegments2.js";
import type { EdgeMaterials } from "./edges";
import { HIGHLIGHT_LOOKS } from "./highlight";
import { markOverlay, SegmentBuffer } from "./segments";
import type { ViewportPalette } from "./theme";
import type { HighlightStyle, PickHit, Vec3 } from "./types";

export type PlaneRef = "plane:top" | "plane:front" | "plane:right";
export const ORIGIN_PLANE_REFS: readonly PlaneRef[] = ["plane:top", "plane:front", "plane:right"];
/** The name `main` used for PlaneRef. */
export type OriginPlaneRef = PlaneRef;

export function isOriginPlaneRef(v: unknown): v is PlaneRef {
  return v === "plane:top" || v === "plane:front" || v === "plane:right";
}

/** The principal planes' frames, as the Component's sketches use them (x, y in the plane, n its normal). */
export const ORIGIN_PLANES: readonly { ref: PlaneRef; label: string; x: Vec3; y: Vec3; n: Vec3 }[] = [
  { ref: "plane:top", label: "Top", x: [1, 0, 0], y: [0, 1, 0], n: [0, 0, 1] },
  { ref: "plane:front", label: "Front", x: [1, 0, 0], y: [0, 0, 1], n: [0, -1, 0] },
  { ref: "plane:right", label: "Right", x: [0, 1, 0], y: [0, 0, 1], n: [1, 0, 0] },
];

/** A plane feature to draw: its ref (`feature:<id>`), name and frame (origin, x, y in the plane, n its normal). */
export interface FeaturePlaneDef {
  ref: string;
  label: string;
  origin: Vec3;
  x: Vec3;
  y: Vec3;
  n: Vec3;
}

/** What one drawn plane is: an origin plane (at the origin) or a plane feature. */
type PlaneDef = { ref: string; label: string; origin?: Vec3; x: Vec3; y: Vec3; n: Vec3 };

/** Smallest side of a plane square, mm (plan §3.8). */
export const MIN_PLANE_MM = 60;
/** Side of the plane squares, mm: at least MIN_PLANE_MM, otherwise a fraction of the content. */
export function originPlaneSize(contentRadius: number | null): number {
  return Math.max(MIN_PLANE_MM, 0.6 * (contentRadius ?? 0));
}

/**
 * Which origin planes to draw. In "auto" that is an empty view, a plane
 * field that is picking, or a hovered/selected/highlighted plane. A plane
 * the user hid stays off unless they are picking a plane (a sketch dialog).
 */
export function visibleOriginPlanes(o: {
  mode: "auto" | "always" | "never" | undefined;
  hasVisibleBodies: boolean;
  /** Refs currently hovered, selected or highlighted. */
  highlighted: ReadonlySet<string>;
  pickingPlane: boolean;
  pickingEnabled?: boolean;
  hidden?: ReadonlySet<string>;
}): Set<PlaneRef> {
  const shown = new Set<PlaneRef>();
  const mode = o.mode ?? "auto";
  if (mode === "never") return shown;
  const empty = !o.hasVisibleBodies && o.pickingEnabled !== false;
  for (const d of ORIGIN_PLANES) {
    if (o.hidden?.has(d.ref) && !o.pickingPlane) continue;
    if (mode === "always" || o.highlighted.has(d.ref) || o.pickingPlane || empty) shown.add(d.ref);
  }
  return shown;
}

/**
 * Whether all three planes show. In "auto" that is an empty view, a plane
 * field that is picking, or (for callers that show all three together) a
 * hovered or selected plane; the view itself also shows a single
 * highlighted plane on its own (OriginPlanes.update).
 */
export function originPlanesVisible(o: {
  mode: "auto" | "always" | "never" | undefined;
  hasVisibleBodies: boolean;
  planeSelected: boolean;
  planeHovered: boolean;
  pickingPlane: boolean;
}): boolean {
  const highlighted = o.planeSelected || o.planeHovered ? new Set<string>(ORIGIN_PLANE_REFS) : new Set<string>();
  return visibleOriginPlanes({
    mode: o.mode,
    hasVisibleBodies: o.hasVisibleBodies,
    highlighted,
    pickingPlane: o.pickingPlane,
    pickingEnabled: true,
  }).size > 0;
}

/**
 * Screen points (px) to depth-test for a label box at (left, top), w × h:
 * its corners (inset a pixel, where the text's halo ends) and middles. A
 * box too small to measure yet is its top-left point alone.
 */
export function labelSamples(left: number, top: number, w: number, h: number): [number, number][] {
  if (!(w > 2 && h > 2)) return [[left, top]];
  const xs = [left + 1, left + w / 2, left + w - 1];
  const ys = [top + 1, top + h / 2, top + h - 1];
  const out: [number, number][] = [];
  for (const y of ys) for (const x of xs) out.push([x, y]);
  return out;
}

/**
 * Whether a part covers any of a DOM label anchored at `anchor` (world),
 * `size` px, its box shifted by `box` × its size from the anchor (CSS2D's
 * `center`, negated). Each sample is tested at the anchor's depth: the label
 * as a card facing the camera; a surface level with it covers it too.
 */
export function labelCovered(
  anchor: THREE.Vector3,
  size: { w: number; h: number },
  box: { dx: number; dy: number },
  view: { camera: THREE.Camera; width: number; height: number },
  covered: (world: Vec3) => boolean,
): boolean {
  const ndc = anchor.clone().project(view.camera);
  // Behind the camera or past the far plane: nothing to draw over.
  if (Math.abs(ndc.z) > 1) return false;
  const x = ((ndc.x + 1) / 2) * view.width, y = ((1 - ndc.y) / 2) * view.height;
  const at = (px: number, py: number, into: THREE.Vector3) => into.set((px / view.width) * 2 - 1, 1 - (py / view.height) * 2, ndc.z).unproject(view.camera);
  // A face level with the label (a plane lying on a part's face) counts as in
  // front of it: pushed back a few pixels' depth, the label reads as drawn on
  // the part, so it hides like one behind it.
  const eye = view.camera.getWorldPosition(new THREE.Vector3());
  const pixel = at(x + 1, y, new THREE.Vector3()).distanceTo(at(x, y, new THREE.Vector3()));
  const q = new THREE.Vector3(), dir = new THREE.Vector3();
  for (const [sx, sy] of labelSamples(x + box.dx * size.w, y + box.dy * size.h, size.w, size.h)) {
    at(sx, sy, q);
    const isOrtho = (view.camera as THREE.OrthographicCamera).isOrthographicCamera;
    if (isOrtho) view.camera.getWorldDirection(dir);
    else dir.subVectors(q, eye).normalize();
    const dist = isOrtho ? 0 : q.distanceTo(eye);
    q.addScaledVector(dir, Math.max(4 * pixel, 3e-3 * dist));
    if (covered(q.toArray() as Vec3)) return true;
  }
  return false;
}

/** A label's size, px; measured once it has laid out (its text never changes). */
const sizes = new WeakMap<HTMLElement, { w: number; h: number }>();
function labelSize(el: HTMLElement): { w: number; h: number } {
  const known = sizes.get(el);
  if (known) return known;
  const s = { w: el.offsetWidth, h: el.offsetHeight };
  if (s.w > 0 && s.h > 0) sizes.set(el, s);
  return s;
}

/** Fill opacity of a plane at rest (--accent-solid at 6%), and highlighted. */
const FILL_ALPHA = 0.06;
const HIGHLIGHT_FILL_ALPHA = 0.16;
/** Border: 1.25 px at 40%; highlighted, the style's outline width at full strength. */
const BORDER_PX = 1.25;
const BORDER_ALPHA = 0.4;

interface PlaneObjects {
  def: PlaneDef;
  holder: THREE.Group;
  fill: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  border: LineSegments2;
  label: CSS2DObject;
}

export class OriginPlanes {
  readonly group = new THREE.Group();
  private planes: PlaneObjects[];
  private outline = new SegmentBuffer();
  private dot: CSS2DObject;
  private half = MIN_PLANE_MM / 2;
  private palette: ViewportPalette | null = null;
  private plane = new THREE.Plane();
  private hit = new THREE.Vector3();

  constructor(private lines: EdgeMaterials) {
    this.group.name = "origin-planes";
    this.group.userData.noAO = true;
    // One unit square outline, scaled with the plane.
    this.outline.begin();
    this.outline.polyline([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], true);
    this.outline.commit();
    this.planes = ORIGIN_PLANES.map((def) => this.makePlane(def));
    const dotEl = document.createElement("div");
    dotEl.className = "vp-origin-dot";
    this.dot = new CSS2DObject(dotEl);
    this.group.add(this.dot);
    this.group.visible = false;
  }

  setPalette(p: ViewportPalette) {
    this.palette = p;
  }

  /** The plane features to draw (replacing the last set); unchanged defs keep their objects. */
  setFeaturePlanes(defs: readonly FeaturePlaneDef[]) {
    const key = JSON.stringify(defs);
    if (key === this.featureKey) return;
    this.featureKey = key;
    for (const pl of this.features) this.disposePlane(pl);
    this.features = defs.map((d) => this.makePlane(d));
  }

  private featureKey = "[]";
  private features: PlaneObjects[] = [];

  private makePlane(def: PlaneDef): PlaneObjects {
    const basis = new THREE.Matrix4().makeBasis(new THREE.Vector3(...def.x), new THREE.Vector3(...def.y), new THREE.Vector3(...def.n));
    const holder = new THREE.Group();
    holder.quaternion.setFromRotationMatrix(basis);
    if (def.origin) holder.position.set(...def.origin);
    const fill = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }),
    );
    fill.renderOrder = 1;
    const border = markOverlay(new LineSegments2(this.outline.geometry));
    border.renderOrder = 2;
    const el = document.createElement("div");
    el.className = "vp-plane-label";
    el.textContent = def.label;
    const label = new CSS2DObject(el);
    // CSS2DObject centres its element on the anchor; the label sits inside the square's corner.
    label.center.set(0, 0);
    holder.add(fill, border, label);
    this.group.add(holder);
    return { def, holder, fill, border, label };
  }

  private disposePlane(pl: PlaneObjects) {
    this.group.remove(pl.holder);
    pl.fill.geometry.dispose();
    pl.fill.material.dispose();
    pl.label.element.remove();
  }

  /** Origin planes, then plane features. */
  private all(): PlaneObjects[] {
    return this.features.length ? [...this.planes, ...this.features] : this.planes;
  }

  /**
   * Shows `visible` planes, `side` mm across, each in its highlight style
   * (or at rest), and hides the rest.
   */
  update(visible: ReadonlySet<string>, styles: ReadonlyMap<string, HighlightStyle>, side: number) {
    const p = this.palette;
    this.group.visible = visible.size > 0 && !!p;
    if (!p || !visible.size) {
      this.setLabelsShown(false);
      return;
    }
    this.half = side / 2;
    const accent = p.tone("--accent-solid").color;
    for (const pl of this.all()) {
      const on = visible.has(pl.def.ref);
      pl.fill.visible = pl.border.visible = on;
      (pl.label.element as HTMLElement).style.display = on ? "" : "none";
      pl.label.visible = on;
      if (!on) continue;
      const st = styles.get(pl.def.ref);
      const color = st ? p.tone(HIGHLIGHT_LOOKS[st].token).color : accent;
      pl.fill.material.color.copy(color);
      pl.fill.material.opacity = st ? HIGHLIGHT_FILL_ALPHA : FILL_ALPHA;
      pl.fill.scale.set(side, side, 1);
      pl.border.scale.set(side, side, 1);
      pl.border.material = this.lines.get({ color, opacity: st ? 1 : BORDER_ALPHA, width: st ? HIGHLIGHT_LOOKS[st].outline : BORDER_PX, chrome: true });
      pl.label.position.set(-this.half, this.half, 0);
      pl.label.element.classList.toggle("is-highlighted", !!st);
    }
    // The origin dot belongs to the origin planes.
    this.dot.visible = this.planes.some((pl) => visible.has(pl.def.ref));
    (this.dot.element as HTMLElement).style.display = this.dot.visible ? "" : "none";
  }

  /**
   * Hides each shown label (and the origin dot) that a part covers anywhere,
   * so "Front" never reads over a solid in front of it (F16): the label is
   * depth-tested as if it stood facing the camera at its anchor. With `view`
   * the whole label box is sampled (`labelSamples`), so a label whose text
   * runs onto a part in front of it hides too, not only one whose corner is
   * covered; a label in front of a part still shows. `covered` is the view's
   * occlusion ray cast; call this after each frame the camera or the model
   * changed in.
   */
  occludeLabels(covered: (world: Vec3) => boolean, view?: { camera: THREE.Camera; width: number; height: number }) {
    const w = new THREE.Vector3();
    const show = (el: HTMLElement, hidden: boolean) => {
      const v = hidden ? "hidden" : "";
      if (el.style.visibility !== v) el.style.visibility = v;
    };
    if (!this.group.visible) {
      for (const pl of this.all()) show(pl.label.element as HTMLElement, false);
      show(this.dot.element as HTMLElement, false);
      return;
    }
    const hiddenAt = (anchor: THREE.Vector3, el: HTMLElement, box: { dx: number; dy: number }) =>
      view ? labelCovered(anchor, labelSize(el), box, view, covered) : covered(anchor.toArray() as Vec3);
    for (const pl of this.all()) {
      if (!pl.label.visible) continue;
      pl.label.getWorldPosition(w);
      // The label's top-left corner sits on its anchor (center 0, 0).
      show(pl.label.element as HTMLElement, hiddenAt(w, pl.label.element as HTMLElement, { dx: -pl.label.center.x, dy: -pl.label.center.y }));
    }
    if (this.dot.visible) {
      this.dot.getWorldPosition(w);
      show(this.dot.element as HTMLElement, hiddenAt(w, this.dot.element as HTMLElement, { dx: -this.dot.center.x, dy: -this.dot.center.y }));
    }
  }

  /** Line materials in use (for the view's material sweep). */
  materials(into: Set<THREE.Material>) {
    for (const pl of this.all()) if (pl.border.visible) into.add(pl.border.material);
  }

  /** Plane hits along `ray` (world space), for the view's ray cast. */
  pick(ray: THREE.Ray): PickHit[] {
    if (!this.group.visible) return [];
    const out: PickHit[] = [];
    for (const pl of this.all()) {
      if (!pl.fill.visible) continue;
      const n = new THREE.Vector3(...pl.def.n);
      const o = new THREE.Vector3(...(pl.def.origin ?? [0, 0, 0]));
      this.plane.setFromNormalAndCoplanarPoint(n, o);
      if (!ray.intersectPlane(this.plane, this.hit)) continue;
      const rel = this.hit.clone().sub(o);
      const u = rel.dot(new THREE.Vector3(...pl.def.x));
      const v = rel.dot(new THREE.Vector3(...pl.def.y));
      if (Math.abs(u) > this.half || Math.abs(v) > this.half) continue;
      // The side the camera looks at.
      if (n.dot(ray.direction) > 0) n.negate();
      out.push({ ref: pl.def.ref, kind: "plane", point: this.hit.toArray() as Vec3, normal: n.toArray() as Vec3, depth: ray.origin.distanceTo(this.hit) });
    }
    return out;
  }

  /** The plane's frame, for Normal to: origin (the world origin for Top, Front, Right), x, y and n. */
  frameOf(ref: string): { origin: Vec3; x: Vec3; y: Vec3; n: Vec3 } | null {
    const d = this.all().find((pl) => pl.def.ref === ref)?.def;
    return d ? { origin: d.origin ?? [0, 0, 0], x: d.x, y: d.y, n: d.n } : null;
  }

  dispose() {
    for (const pl of this.all()) this.disposePlane(pl);
    this.dot.element.remove();
    this.outline.dispose();
  }

  private setLabelsShown(on: boolean) {
    for (const pl of this.all()) {
      pl.label.visible = on;
      (pl.label.element as HTMLElement).style.display = on ? "" : "none";
    }
    this.dot.visible = on;
    (this.dot.element as HTMLElement).style.display = on ? "" : "none";
  }
}
