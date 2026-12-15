/**
 * Renders a sketch in its plane inside the 3D viewport and answers hit tests
 * in plane coordinates (plan §3.11, contract C2; REN-10, SK-19, SK-14, SK-6,
 * SK-13, PS-12, SK-16). Pure view: the Sketcher owns the sketch being edited
 * and the Component the passive sketches in the model.
 *
 * Two inputs while the Sketcher migrates: `render(scene)` takes contract C2's
 * `SketchScene`; `update(view)` takes the pre-C2 `SketchView` and is deleted
 * in integration week. Both draw through one path.
 *
 * What a layer draws, in this order within the layer:
 * - the sketch being edited (`active`, with a `plane`): a veil that dims the
 *   model to 35 %, then the plane fill and the sketch-plane grid;
 * - region fills (one draw call, state colours in uniforms);
 * - curves, one persistent LineSegments2 batch per look (style and state),
 *   with mitred joins, screen-constant dashes and, in the active sketch, a
 *   halo under every line so it reads on any face;
 * - round point markers (one draw call).
 *
 * Passive sketches (a `featureId`, or `active: false`) are depth-tested and
 * pulled in front of the face they lie on, dimmed to 60 % and 1.25 px, with
 * the parts a solid hides drawn faintly dashed; they show no points except
 * standalone ones (a Hole's centre) and highlighted ones, and no region fill
 * unless a region is hovered, picked or a candidate. They register with the
 * viewport's single ray cast as a pickable source (./pickables).
 *
 * Redrawing a scene with the same number of segments allocates nothing on
 * the GPU, and the JS work stays well inside the 8 ms drag budget
 * (CLAUDE.md); a theme change recolours uniforms and materials only.
 */
import * as THREE from "three";
import { depthAlong, screenSegmentDistance, type BoxQuery, type PickableSource, type PickQuery } from "../pickables";
import { viewportPalette, type ViewportPalette } from "../theme";
import { displayPickPx, displayPointPickPx, SKETCH_CURVE_PICK_PX, SKETCH_POINT_PICK_PX } from "../picking";
import type { OverlayContext, PickHit, PickKind, Ref } from "../types";
import { inRect, regionArea, segDist, segmentTouchesRect, smallestRegion, type Loop } from "./hits";
import { curveLook, GHOST_HIDDEN_OPACITY, GLOW_ALPHA, GLOW_EXTRA_PX, HIDDEN_OPACITY, lookKey, OVERLAY_STYLES, PASSIVE_OPACITY, pointLook, type CurveLook, type LayerCurveStyle } from "./looks";
import { SketchPlane, sketchGridSpacing } from "./plane";
import { PointBatch } from "./points";
import { PolylineBatch, type PolylineStyle } from "./polylines";
import { RegionBatch } from "./regions";
import type { SketchLayerHandle, SketchPoint, SketchScene, SkState } from "./types";
import { PolylineCache, sceneOfView, type OverlayCurve, type SketchView } from "./viewScene";
import { frameMatrix, toPlane, type Frame } from "../../partstudio/sketch/sketchModel";

export type { SketchView } from "./viewScene";

export type SketchHit =
  | { kind: "point"; id: string }
  | { kind: "entity"; id: string }
  | { kind: "region"; id: string }
  | null;

type Theme = "dark" | "light";

/**
 * Draw order of a layer's group among transparent objects (three sorts by
 * group order first): the model and its edges, then passive sketches, then
 * the sketch being edited, whose veil dims everything drawn before it.
 */
export const PASSIVE_GROUP_ORDER = 4;
export const ACTIVE_GROUP_ORDER = 5;
/** Draw order within a layer; curves add their look's order. */
const ORDER = { veil: 0, plane: 1, regions: 2, halo: 3, curves: 10, points: 30 } as const;

const SKETCH_KINDS: ReadonlySet<PickKind> = new Set(["sketch-region", "sketch-point", "sketch-curve"]);

const STYLES: readonly LayerCurveStyle[] = ["under", "full", "over", "construction", "reference", "preview", "guide", "trim-remove", "passive", "ready", "axis"];
const STATES: readonly SkState[] = ["normal", "hover", "selected", "error"];

/** Looks and batch keys by (style, state, passive), computed once: no strings are built per curve per frame. */
const LOOKS: { look: CurveLook; key: string }[] = [];
for (const style of STYLES) {
  for (const state of STATES) {
    for (const passive of [false, true]) {
      const look = curveLook(style, state, passive);
      LOOKS.push({ look, key: `${passive ? "p" : "a"}|${lookKey(look)}` });
    }
  }
}
const lookOf = (style: LayerCurveStyle, state: SkState | undefined, passive: boolean) =>
  LOOKS[(STYLES.indexOf(style) * STATES.length + STATES.indexOf(state ?? "normal")) * 2 + (passive ? 1 : 0)];

/** A curve end or point position as a map key (1e-6 mm, so coincident points meet). */
const posKey = (x: number, y: number) => `${Math.round(x * 1e6)},${Math.round(y * 1e6)}`;

/** Every live layer by its group, so dev probes can find the layers a view draws (never through userData: clones copy that as JSON). */
const byGroup = new WeakMap<THREE.Object3D, SketchLayer>();

/** The sketch layer that draws `group`, or null. */
export const sketchLayerOf = (group: THREE.Object3D): SketchLayer | null => byGroup.get(group) ?? null;

/**
 * Whether a sketch being edited draws its plane grid in `scene`: the world
 * grid should then step aside (plan §3.11, "the sketch-plane grid replaces
 * the world grid"). Cheap enough to ask every frame.
 */
export function sketchGridShown(scene: THREE.Object3D): boolean {
  for (const o of scene.children) if (byGroup.get(o)?.gridSpacing() != null) return true;
  return false;
}

/**
 * Whether a sketch is being edited in `scene`. Its plane carries its own X
 * and Y axes (the Sketcher's reference lines), so the world grid's axis
 * lines, which a Top, Front or Right sketch lies along, step aside.
 */
export function sketchEditedIn(scene: THREE.Object3D): boolean {
  for (const o of scene.children) if (o.visible && byGroup.get(o)?.editing) return true;
  return false;
}

interface HitRegion {
  id: string;
  outer: Loop;
  holes: readonly Loop[];
  area: number;
}

export class SketchLayer implements SketchLayerHandle, PickableSource {
  readonly group = new THREE.Group();
  readonly pickKinds = SKETCH_KINDS;
  private isDisposed = false;
  private passive = false;
  /** The scene last drawn (from `render`, or made from `update`'s view). */
  private scene: SketchScene | null = null;
  private polylinesByEntity = new Map<string, [number, number][]>();
  private hitPoints: readonly { id: string; at: readonly [number, number]; fit?: false }[] = [];
  private hitRegions: HitRegion[] = [];
  private batches = new Map<string, { batch: PolylineBatch; look: CurveLook; passive: boolean }>();
  private readonly points: PointBatch;
  private readonly regions: RegionBatch;
  private plane: SketchPlane | null = null;
  private unregisterPick: (() => void) | null = null;
  private readonly polylineCache = new PolylineCache();
  private gridListeners = new Set<(mm: number) => void>();
  private lastSpacing: number | null = null;
  /** The scene's line weight, applied to every curve batch's width. */
  private lineWeight = 1;
  /** Ghosted: the parts solids hide are drawn clearly (hidden-line), for a selected sketch or Alt pick-through. */
  private ghosted = false;
  private readonly wpp = () => this.ctx.worldPerPixel();

  /**
   * `theme` is a getter for layers the viewport creates (`createSketchLayer`),
   * so they recolour when the theme changes.
   */
  constructor(
    private ctx: OverlayContext,
    public frame: Frame,
    private theme: Theme | (() => Theme),
    /** The sketch feature drawn here: a passive sketch in the model; null for the sketch being edited. */
    readonly featureId: string | null = null,
  ) {
    this.group.matrixAutoUpdate = false;
    this.group.matrix.copy(frameMatrix(frame));
    this.group.matrixWorldNeedsUpdate = true;
    this.group.name = featureId ? `sketch:${featureId}` : "sketch";
    this.passive = featureId !== null;
    this.group.renderOrder = this.passive ? PASSIVE_GROUP_ORDER : ACTIVE_GROUP_ORDER;
    this.points = new PointBatch(this.passive);
    this.points.points.renderOrder = ORDER.points;
    this.regions = new RegionBatch(this.passive);
    this.regions.mesh.renderOrder = ORDER.regions;
    this.group.add(this.regions.mesh, this.points.points);
    this.restyle();
    byGroup.set(this.group, this);
    ctx.scene.add(this.group);
    if (featureId !== null && ctx.addPickable) this.unregisterPick = ctx.addPickable(this);
  }

  get disposed() {
    return this.isDisposed;
  }

  /** The sketch being edited is drawn here (an active scene). */
  get editing(): boolean {
    return !this.isDisposed && !this.passive && !!this.scene;
  }

  dispose() {
    if (this.isDisposed) return;
    this.isDisposed = true;
    this.unregisterPick?.();
    this.unregisterPick = null;
    for (const { batch } of this.batches.values()) batch.dispose();
    this.batches.clear();
    this.points.dispose();
    this.regions.dispose();
    this.plane?.dispose();
    this.plane = null;
    this.gridListeners.clear();
    this.group.clear();
    this.ctx.scene.remove(this.group);
    byGroup.delete(this.group);
    this.ctx.render();
  }

  private palette(): ViewportPalette {
    return viewportPalette(typeof this.theme === "function" ? this.theme() : this.theme);
  }

  /** Pointer event → plane coordinates (or null if parallel). */
  planePoint(e: { clientX: number; clientY: number }): [number, number] | null {
    const rect = this.ctx.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, this.ctx.camera());
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(...this.frame.n), new THREE.Vector3(...this.frame.origin));
    const hit = new THREE.Vector3();
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    return toPlane(this.frame, hit);
  }

  /** A point's reach in plane units (SKETCH_POINT_PICK_PX by default, for this display). */
  pickRadius(px = displayPointPickPx(SKETCH_POINT_PICK_PX)) {
    return this.ctx.worldPerPixel() * px;
  }

  /** An entity as last drawn by `update` or `render`, sampled to a polyline in plane coordinates. */
  polyline(id: string): [number, number][] | undefined {
    return this.polylinesByEntity.get(id);
  }

  /** World bounds of what was last drawn (curves and points), or null when empty: Fit frames the sketch being edited (F7). */
  worldBounds(): THREE.Box3 | null {
    const box = new THREE.Box3();
    const m = frameMatrix(this.frame);
    const v = new THREE.Vector3();
    for (const poly of this.polylinesByEntity.values()) for (const [x, y] of poly) box.expandByPoint(v.set(x, y, 0).applyMatrix4(m));
    for (const p of this.hitPoints) if (p.fit !== false) box.expandByPoint(v.set(p.at[0], p.at[1], 0).applyMatrix4(m));
    return box.isEmpty() ? null : box;
  }

  /**
   * What lies at plane point `pt`: the nearest point within the pick radius,
   * else the nearest curve, else (with `regions`) the smallest region that
   * contains it. Previews, guides and snap markers are never hit.
   */
  hitTest(pt: [number, number], opts: { regions?: boolean; exclude?: Set<string> } = {}): SketchHit {
    if (!this.scene) return null;
    const r = this.pickRadius();
    let best: SketchHit = null;
    let bestD = r;
    for (const p of this.hitPoints) {
      if (opts.exclude?.has(p.id)) continue;
      const d = Math.hypot(p.at[0] - pt[0], p.at[1] - pt[1]);
      if (d < bestD) {
        bestD = d;
        best = { kind: "point", id: p.id };
      }
    }
    if (best) return best;
    // Curves reach a little further than points (12 px against 10), and the whole way: no 0.8 factor.
    bestD = this.ctx.worldPerPixel() * displayPickPx(SKETCH_CURVE_PICK_PX);
    for (const [id, poly] of this.polylinesByEntity) {
      if (opts.exclude?.has(id)) continue;
      for (let i = 0; i + 1 < poly.length; i++) {
        const d = segDist(pt, poly[i], poly[i + 1]);
        if (d < bestD) {
          bestD = d;
          best = { kind: "entity", id };
        }
      }
    }
    if (best || !opts.regions) return best;
    const reg = smallestRegion(pt, this.hitRegions, (x) => x.area);
    return reg ? { kind: "region", id: reg.id } : null;
  }

  /** Draw a C2 scene. */
  render(s: SketchScene) {
    if (this.isDisposed) return;
    if (!sameFrame(s.frame, this.frame)) {
      this.frame = s.frame;
      this.group.matrix.copy(frameMatrix(s.frame));
      this.group.matrixWorldNeedsUpdate = true;
    }
    this.hitPoints = s.points.filter((p) => p.style !== "snap-target" && p.style !== "snap-active");
    this.hitRegions = s.regions.map((r) => ({ id: r.id, outer: r.outer, holes: r.holes, area: regionArea(r.outer, r.holes) }));
    const weight = s.lineWeight && s.lineWeight > 0 ? s.lineWeight : 1;
    if (weight !== this.lineWeight) {
      this.lineWeight = weight;
      this.restyle();
    }
    this.draw(s, NO_CURVES, NO_POINTS);
  }

  /** Draw a pre-C2 view: the sketch being edited, or a passive sketch when the layer has a `featureId`. */
  update(v: SketchView) {
    if (this.isDisposed) return;
    const { scene, overlays, markers } = sceneOfView(v, this.frame, this.featureId === null, this.polylineCache, this.wpp());
    // Every point of the sketch, drawn or not (a passive sketch draws few): the scene lists them all.
    this.hitPoints = scene.points;
    this.hitRegions = scene.regions.map((r, i) => ({ id: r.id, outer: r.outer, holes: r.holes, area: v.regions[i]?.area ?? regionArea(r.outer, r.holes) }));
    this.draw(scene, overlays, markers);
  }

  /** Redraw the last input in the current theme, e.g. after a theme change: recolours only. */
  refresh() {
    if (this.isDisposed) return;
    this.restyle();
    this.ctx.render();
  }

  /** Spacing of the sketch-plane grid's finest lines that are at least half drawn, mm; null without a grid. */
  gridSpacing(): number | null {
    return this.plane?.gridShown ? sketchGridSpacing(this.ctx.worldPerPixel(), this.plane.fixed) : null;
  }

  /**
   * Calls `cb` with the sketch-plane grid's spacing whenever it changes while
   * a grid is drawn (S3's "Grid 5 mm"); returns the unsubscribe function.
   */
  onGridSpacing(cb: (mm: number) => void): () => void {
    this.gridListeners.add(cb);
    const now = this.gridSpacing();
    if (now !== null) queueMicrotask(() => this.gridListeners.has(cb) && cb(now));
    return () => {
      this.gridListeners.delete(cb);
    };
  }

  private checkGridSpacing() {
    if (!this.gridListeners.size) return;
    const mm = this.gridSpacing();
    if (mm === null || mm === this.lastSpacing) return;
    this.lastSpacing = mm;
    // After the frame: listeners may set React state.
    queueMicrotask(() => {
      for (const cb of this.gridListeners) cb(mm);
    });
  }

  // ------------------------------------------------------------------ drawing

  private draw(s: SketchScene, overlays: readonly OverlayCurve[], markers: readonly SketchPoint[]) {
    const passive = !s.active;
    if (passive !== this.passive) {
      this.passive = passive;
      this.group.renderOrder = passive ? PASSIVE_GROUP_ORDER : ACTIVE_GROUP_ORDER;
      this.points.setDepthTest(passive);
      this.regions.setDepthTest(passive && !this.ghosted);
      this.restyle();
    }
    this.scene = s;

    // Curves: entities name hit-test results and anchor annotations; overlays are only drawn.
    this.polylinesByEntity.clear();
    for (const { batch } of this.batches.values()) batch.begin();
    for (const c of s.curves) {
      if (!OVERLAY_STYLES.has(c.style)) this.polylinesByEntity.set(c.id, c.pts);
      this.batchFor(c.style, c.state, passive).add(c.pts);
    }
    for (const c of overlays) this.batchFor(c.style, c.state, passive).add(c.pts);
    for (const { batch } of this.batches.values()) batch.end();

    // Points: a passive sketch shows standalone points (not a curve's end) and highlighted ones.
    const ends = passive ? curveEnds(s.curves) : null;
    this.points.begin();
    for (const p of s.points) {
      const state = p.state ?? "normal";
      if (ends && state === "normal" && ends.has(posKey(p.at[0], p.at[1]))) continue;
      const highlighted = state === "hover" || state === "selected";
      this.points.add(p.at[0], p.at[1], pointLook(p.style, state, passive), passive && !highlighted ? PASSIVE_OPACITY : 1);
    }
    for (const p of markers) this.points.add(p.at[0], p.at[1], pointLook(p.style, p.state ?? "normal", passive), 1);
    this.points.end();

    // Regions: a passive sketch fills only those hovered, picked or offered to a dialog field,
    // unless no feature uses it yet (`open`): then every closed region keeps its fill, as while it was drawn.
    this.regions.begin();
    for (const r of s.regions) {
      const state = r.state ?? "normal";
      if (passive && state === "normal" && !s.open) continue;
      this.regions.add(r.outer, r.holes, state);
    }
    this.regions.end();

    // The sketch being edited: the plane, its grid, and the model dimmed behind it.
    const plane = passive ? undefined : s.plane;
    if (plane) {
      const p = this.ensurePlane();
      p.show(plane.fill, plane.grid, plane.dimModel ?? true, plane.axes);
      p.setSpacing(s.gridSpacing);
    } else this.plane?.show(false, false, false);

    this.ctx.render();
  }

  private batchFor(style: LayerCurveStyle, state: SkState | undefined, passive: boolean): PolylineBatch {
    const { look, key } = lookOf(style, state, passive);
    let entry = this.batches.get(key);
    if (!entry) {
      const batch = new PolylineBatch(this.styleOf(look, passive, this.palette()), this.wpp);
      batch.setOrder(ORDER.curves + look.order, ORDER.halo);
      batch.begin();
      this.group.add(...batch.objects);
      entry = { batch, look, passive };
      this.batches.set(key, entry);
    }
    return entry.batch;
  }

  private styleOf(look: CurveLook, passive: boolean, pal: ViewportPalette): PolylineStyle {
    const tone = pal.tone(look.token);
    const halo = pal.tone("--select-halo");
    return {
      color: tone.color,
      opacity: look.opacity * tone.alpha,
      width: look.width * this.lineWeight,
      dashed: look.dashed,
      depthTest: passive,
      halo: look.glow ? { color: tone.color, alpha: GLOW_ALPHA, extra: GLOW_EXTRA_PX } : look.halo ? { color: halo.color, alpha: halo.alpha } : null,
      hiddenOpacity: passive ? (this.ghosted ? GHOST_HIDDEN_OPACITY : HIDDEN_OPACITY) : 0,
    };
  }

  /**
   * Ghost a passive sketch: what a solid hides is drawn as clear dashed
   * hidden lines instead of faint ones, and its highlighted region fills are
   * drawn over the part, so a sketch under the part it made can be seen and
   * picked (Alt-click).
   */
  setGhost(on: boolean) {
    if (on === this.ghosted || this.isDisposed) return;
    this.ghosted = on;
    // Its hovered and picked region fills show through the part too: a profile drawn under a plate was
    // invisible while its row was pointed at (usability run).
    this.regions.setDepthTest(this.passive && !on);
    this.restyle();
    this.ctx.render();
  }

  get ghost(): boolean {
    return this.ghosted;
  }

  private ensurePlane(): SketchPlane {
    if (!this.plane) {
      this.plane = new SketchPlane(this.group, () => this.ctx.nav.radius, () => this.checkGridSpacing());
      this.plane.setOrder(ORDER.veil, ORDER.plane);
      this.plane.setPalette(this.palette(), this.frame);
      this.group.add(...this.plane.objects);
    }
    return this.plane;
  }

  /** Every colour from the current theme's tokens; geometry is untouched. */
  private restyle() {
    const pal = this.palette();
    for (const e of this.batches.values()) e.batch.setStyle(this.styleOf(e.look, e.passive, pal));
    const halo = pal.tone("--select-halo");
    const tone = (t: string) => pal.tone(t).color;
    this.points.setPalette(tone, halo.color, halo.alpha);
    this.regions.setPalette(tone);
    this.plane?.setPalette(pal, this.frame);
  }

  // ------------------------------------------------------- pickable source (C1)

  pickEnabled(): boolean {
    return !this.isDisposed && this.passive && this.featureId !== null && !!this.scene && this.group.visible && !!this.group.parent;
  }

  private ref(kind: "region" | "spoint" | "sline", id: string): Ref {
    return `${kind}:${this.featureId}:${id}`;
  }

  /** Points, curves and the region under the pointer (passive sketches; see ../pickables). */
  pick(q: PickQuery): PickHit[] {
    const s = this.scene;
    if (!s || !this.pickEnabled()) return [];
    this.group.updateWorldMatrix(true, false);
    const m = this.group.matrixWorld;
    const hits: PickHit[] = [];
    // Thin sketched curves get their own, wider reach when the viewport gives one.
    const tol = q.sketchTolerancePx ?? q.tolerancePx;
    // Points keep a little less reach than curves (10 px against 12), so a short line stays a line.
    const pointTol = q.sketchTolerancePx != null ? tol * (SKETCH_POINT_PICK_PX / SKETCH_CURVE_PICK_PX) : tol;
    const w = new THREE.Vector3();
    const feature = this.featureId ?? undefined;

    if (q.kinds.has("sketch-point")) {
      for (const p of this.hitPoints) {
        w.set(p.at[0], p.at[1], 0).applyMatrix4(m);
        const sp = q.toScreen(w);
        const d = sp.visible ? Math.hypot(sp.x - q.pointer.x, sp.y - q.pointer.y) : Infinity;
        if (d > pointTol) continue;
        hits.push({ ref: this.ref("spoint", p.id), kind: "sketch-point", point: [w.x, w.y, w.z], depth: depthAlong(q.ray, w), feature, distPx: d });
      }
    }

    if (q.kinds.has("sketch-curve")) {
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      for (const [id, poly] of this.polylinesByEntity) {
        let best = Infinity;
        let at: THREE.Vector3 | null = null;
        let sa = q.toScreen(a.set(poly[0][0], poly[0][1], 0).applyMatrix4(m));
        for (let i = 1; i < poly.length; i++) {
          b.set(poly[i][0], poly[i][1], 0).applyMatrix4(m);
          const sb = q.toScreen(b);
          if (sa.visible || sb.visible) {
            const d = screenSegmentDistance(q.pointer.x, q.pointer.y, sa, sb);
            if (d < best) {
              best = d;
              // The segment's point nearest the ray, in 3D: interpolating on screen would land
              // elsewhere under perspective, and the depth would not match the face it lies on.
              at ??= new THREE.Vector3();
              q.ray.distanceSqToSegment(a, b, undefined, at);
            }
          }
          a.copy(b);
          sa = sb;
        }
        if (at && best <= tol) hits.push({ ref: this.ref("sline", id), kind: "sketch-curve", point: [at.x, at.y, at.z], depth: depthAlong(q.ray, at), feature, distPx: best });
      }
    }

    if (q.kinds.has("sketch-region") && this.hitRegions.length) {
      const n = new THREE.Vector3(...this.frame.n);
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, new THREE.Vector3(...this.frame.origin));
      const hit = new THREE.Vector3();
      if (q.ray.intersectPlane(plane, hit)) {
        const reg = smallestRegion(toPlane(this.frame, hit), this.hitRegions, (x) => x.area);
        if (reg) {
          if (n.dot(q.ray.direction) > 0) n.negate();
          hits.push({
            ref: this.ref("region", reg.id), kind: "sketch-region", point: [hit.x, hit.y, hit.z], normal: [n.x, n.y, n.z],
            depth: q.ray.origin.distanceTo(hit), feature,
          });
        }
      }
    }
    return hits;
  }

  /** Refs of the points, curves and regions inside (window) or touching (crossing) the rectangle. */
  boxSelect(q: BoxQuery): Ref[] {
    if (!this.scene || !this.pickEnabled()) return [];
    this.group.updateWorldMatrix(true, false);
    const m = this.group.matrixWorld;
    const w = new THREE.Vector3();
    const screen = (p: readonly [number, number]) => q.toScreen(w.set(p[0], p[1], 0).applyMatrix4(m));
    const inside = (loop: Loop) => loop.every((p) => {
      const sp = screen(p);
      return sp.visible && inRect(q.rect, sp.x, sp.y);
    });
    const touches = (loop: Loop, closed: boolean) => {
      for (let i = 0; i < loop.length; i++) {
        const j = i + 1 < loop.length ? i + 1 : closed ? 0 : -1;
        const a = screen(loop[i]);
        if (j < 0) return a.visible && inRect(q.rect, a.x, a.y);
        const ax = a.x, ay = a.y;
        const b = screen(loop[j]);
        if (segmentTouchesRect(q.rect, ax, ay, b.x, b.y)) return true;
      }
      return false;
    };
    const take = (l: Loop, closed: boolean) => (q.mode === "window" ? inside(l) : touches(l, closed));
    const out: Ref[] = [];
    if (q.kinds.has("sketch-point")) for (const p of this.hitPoints) if (inside([p.at])) out.push(this.ref("spoint", p.id));
    if (q.kinds.has("sketch-curve")) for (const [id, poly] of this.polylinesByEntity) if (take(poly, false)) out.push(this.ref("sline", id));
    if (q.kinds.has("sketch-region")) for (const r of this.hitRegions) if (take(r.outer, true)) out.push(this.ref("region", r.id));
    return out;
  }

  // ------------------------------------------------------------------ testing

  /** What the layer draws now, for tests and dev probes. */
  stats() {
    let segments = 0;
    let drawn = 0;
    for (const { batch } of this.batches.values()) {
      segments += batch.segments;
      if (batch.segments) drawn += batch.objects.filter((o) => o.visible).length;
    }
    return {
      batches: this.batches.size,
      lineDraws: drawn,
      segments,
      points: this.points.markers,
      regionTriangles: this.regions.triangles,
      plane: this.plane ? { grid: this.plane.gridShown, veil: this.plane.veil.visible, fill: this.plane.grid.visible, axes: this.plane.axesShown } : null,
      passive: this.passive,
    };
  }
}

const NO_CURVES: readonly OverlayCurve[] = [];
const NO_POINTS: readonly SketchPoint[] = [];

/** Both ends of every entity curve: the points a passive sketch does not mark. */
function curveEnds(curves: SketchScene["curves"]): Set<string> {
  const out = new Set<string>();
  for (const c of curves) {
    if (OVERLAY_STYLES.has(c.style) || c.pts.length < 2) continue;
    const a = c.pts[0], b = c.pts[c.pts.length - 1];
    out.add(posKey(a[0], a[1]));
    out.add(posKey(b[0], b[1]));
  }
  return out;
}

function sameFrame(a: Frame, b: Frame) {
  return (["origin", "x", "y", "n"] as const).every((k) => a[k][0] === b[k][0] && a[k][1] === b[k][1] && a[k][2] === b[k][2]);
}
