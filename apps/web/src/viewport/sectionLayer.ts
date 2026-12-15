/**
 * Section view, the drawn half (./section.ts holds the maths).
 *
 * Clipping is local (`material.clippingPlanes`), so the section can cut some
 * bodies and leave others whole, and the grid, sketches and overlays are
 * never cut. The planes are objects that live as long as the view: moving the
 * section moves them in place, and no material is rebuilt.
 *
 * Cut faces are filled with the stencil cap technique, one body at a time so
 * each cap has its body's colour:
 * 1. the body's back faces, clipped, add one to the stencil; its front faces
 *    take one away. Nothing is tested against depth, so what is in front does
 *    not matter. Where the two do not cancel, the view looks into the solid.
 * 2. a quad on the plane is drawn where the stencil is not zero, tested
 *    against depth like any face, and puts the stencil back to zero.
 * Render order keeps the three steps of one body together.
 *
 * The cut-away half can be drawn as a ghost: the same mesh once more, clipped
 * by the planes turned round, so every part of a body is drawn exactly once.
 */
import * as THREE from "three";
import { cutDistance, type CutPlane, type SectionView } from "./section";

/** What a material is clipped by; `key` goes into material cache keys. */
export interface ClipSpec {
  planes: THREE.Plane[];
  /** Clip only what every plane removes (the ghost of the cut-away half). */
  intersection: boolean;
  key: string;
}

/** Stencil and cap steps come after the model's faces, edges and highlights (orders 0 to 6). */
const CAP_ORDER = 20;
/** The ghost blends over the caps behind it. */
export const GHOST_ORDER = 9000;
/** Hatch line spacing and width on screen, CSS px. */
const HATCH_PX = 9;
const HATCH_WIDTH_PX = 1.1;

const capVertex = /* glsl */ `
#include <common>
#include <clipping_planes_pars_vertex>
uniform vec3 hatchDir;
varying float vHatch;
void main() {
  #include <begin_vertex>
  vHatch = dot((modelMatrix * vec4(transformed, 1.0)).xyz, hatchDir);
  #include <project_vertex>
  #include <clipping_planes_vertex>
}`;

const capFragment = /* glsl */ `
#include <common>
#include <clipping_planes_pars_fragment>
uniform vec3 color;
uniform vec3 hatchColor;
uniform float opacity;
uniform float hatch;
uniform float spacing;
uniform float halfWidth;
varying float vHatch;
void main() {
  #include <clipping_planes_fragment>
  vec3 c = color;
  if (hatch > 0.5) {
    float s = vHatch / spacing;
    // Distance to the nearest line, in spacings; fwidth keeps the line one soft pixel wide at any zoom.
    float d = 0.5 - abs(fract(s) - 0.5);
    float aa = max(fwidth(s), 1e-5);
    c = mix(c, hatchColor, 1.0 - smoothstep(halfWidth - aa, halfWidth + aa, d));
  }
  gl_FragColor = vec4(c, opacity);
  #include <colorspace_fragment>
}`;

interface PlaneCap {
  back: THREE.Mesh;
  front: THREE.Mesh;
  quad: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
}

interface BodyCaps {
  group: THREE.Group;
  mesh: THREE.Mesh;
  caps: PlaneCap[];
  /** The cut-away half, or null. */
  ghost: THREE.Mesh | null;
}

/** What the layer needs of a body to cap and ghost it. */
export interface CapTarget {
  id: string;
  /** The body's group (placed by its matrix); stencil passes and the ghost are its children. */
  group: THREE.Group;
  /** The body's face mesh; its geometry is shared, never copied. */
  mesh: THREE.Mesh;
}

export interface CapLook {
  /** Linear colour of the cap. */
  color: THREE.Color;
  opacity: number;
  hatch: boolean;
}

const UP = new THREE.Vector3(0, 0, 1);

export class SectionLayer {
  /** Keep the kept half: what every clipped body material uses. */
  readonly kept: THREE.Plane[] = [];
  /** The planes turned round: they keep the removed half, for the ghost. */
  readonly removed: THREE.Plane[] = [];
  readonly keptClip: ClipSpec = { planes: this.kept, intersection: false, key: "k" };
  readonly ghostClip: ClipSpec = { planes: this.removed, intersection: true, key: "g" };
  /** The cap quads, in world space. */
  readonly group = new THREE.Group();
  view: SectionView | null = null;

  private bodies = new Map<string, BodyCaps>();
  private quadGeometry = new THREE.PlaneGeometry(1, 1);
  /** Stencil pass materials by plane, side and list (opaque or transparent). */
  private stencil = new Map<string, THREE.MeshBasicMaterial>();
  /** Per plane, the other planes: a cap is cut by them, not by its own. */
  private others: THREE.Plane[][] = [];
  private sphere = new THREE.Sphere();
  private center = new THREE.Vector3();
  private normal = new THREE.Vector3();

  constructor() {
    this.group.name = "section-caps";
    // Screen furniture for the bounds and the occlusion passes: caps lie inside bodies that already count.
    this.group.userData.noBounds = true;
    this.group.userData.noAO = true;
  }

  get active(): boolean {
    return !!this.view && this.view.planes.length > 0;
  }

  /** Moves the planes to `view`'s; returns whether their number changed (materials then need new programs). */
  setView(view: SectionView | null): boolean {
    this.view = view && view.planes.length ? view : null;
    const planes: readonly CutPlane[] = this.view?.planes ?? [];
    const changed = planes.length !== this.kept.length;
    this.kept.length = planes.length;
    this.removed.length = planes.length;
    planes.forEach((p, i) => {
      const k = (this.kept[i] ??= new THREE.Plane());
      const r = (this.removed[i] ??= new THREE.Plane());
      // three keeps what is in front of a plane (normal · p + constant >= 0).
      k.normal.set(-p.normal[0], -p.normal[1], -p.normal[2]);
      k.constant = p.constant;
      r.normal.set(p.normal[0], p.normal[1], p.normal[2]);
      r.constant = -p.constant;
    });
    if (changed) {
      this.others = this.kept.map((_, i) => this.kept.filter((_p, j) => j !== i));
      for (const m of this.stencil.values()) m.dispose();
      this.stencil.clear();
    }
    return changed;
  }

  /**
   * Gives one body its caps and ghost, or takes them away. `cap` null: no
   * filled cut; `ghost` null: the cut-away half is not drawn. `index` orders
   * the body's stencil steps among the others'.
   */
  sync(t: CapTarget, index: number, cap: CapLook | null, ghost: THREE.Material | null) {
    let b = this.bodies.get(t.id);
    if (!cap && !ghost) {
      if (b) this.drop(t.id, b);
      return;
    }
    if (b && (b.group !== t.group || b.mesh !== t.mesh)) {
      this.drop(t.id, b);
      b = undefined;
    }
    if (!b) this.bodies.set(t.id, (b = { group: t.group, mesh: t.mesh, caps: [], ghost: null }));

    // ---- ghost
    if (ghost) {
      if (!b.ghost) {
        b.ghost = new THREE.Mesh(t.mesh.geometry, ghost);
        b.ghost.renderOrder = GHOST_ORDER;
        b.ghost.userData.noBounds = true;
        b.ghost.userData.noAO = true;
        b.ghost.userData.sectionGhost = true;
        // Never hit: the ray cast lists its targets, and other ray casts skip what the section marks.
        b.ghost.raycast = () => undefined;
        t.group.add(b.ghost);
      }
      b.ghost.geometry = t.mesh.geometry;
      b.ghost.material = ghost;
    } else if (b.ghost) {
      t.group.remove(b.ghost);
      b.ghost = null;
    }

    // ---- caps
    const want = cap ? this.kept.length : 0;
    while (b.caps.length > want) this.dropCap(b, b.caps.pop()!);
    if (!cap) return;
    // Translucent caps sort with the transparent list; their stencil steps must sort with them.
    const transparent = cap.opacity < 1;
    for (let i = 0; i < want; i++) {
      let pc = b.caps[i];
      if (!pc) {
        const mk = (side: THREE.Side) => {
          const m = new THREE.Mesh(t.mesh.geometry, this.stencilMaterial(i, side, transparent));
          m.userData.noBounds = true;
          m.userData.noAO = true;
          m.userData.sectionCap = true;
          m.raycast = () => undefined;
          t.group.add(m);
          return m;
        };
        const quad = new THREE.Mesh(this.quadGeometry, this.capMaterial());
        quad.userData.sectionCap = true;
        quad.raycast = () => undefined;
        // Whatever the quad did not reach is cleared too, so the next body starts from zero.
        quad.onAfterRender = (renderer) => renderer.clearStencil();
        this.group.add(quad);
        b.caps[i] = pc = { back: mk(THREE.BackSide), front: mk(THREE.FrontSide), quad };
      }
      const order = CAP_ORDER + (index * this.kept.length + i) * 2;
      pc.back.geometry = pc.front.geometry = t.mesh.geometry;
      pc.back.material = this.stencilMaterial(i, THREE.BackSide, transparent);
      pc.front.material = this.stencilMaterial(i, THREE.FrontSide, transparent);
      pc.back.renderOrder = pc.front.renderOrder = order;
      pc.quad.renderOrder = order + 1;
      const m = pc.quad.material;
      const u = m.uniforms;
      u.color.value.copy(cap.color);
      u.hatchColor.value.copy(hatchColour(cap.color));
      u.opacity.value = cap.opacity;
      u.hatch.value = cap.hatch ? 1 : 0;
      m.transparent = transparent;
      m.clippingPlanes = this.others[i] ?? [];
      // Neighbouring bodies hatch the other way, as on a drawing.
      m.userData.hatchTurn = index % 2 === 1;
    }
  }

  /** Drops the caps and ghosts of bodies not in `keep`. */
  prune(keep: ReadonlySet<string>) {
    for (const [id, b] of this.bodies) if (!keep.has(id)) this.drop(id, b);
  }

  /**
   * Before each frame: every cap quad sits on its plane under its body, big
   * enough to cover the cut, and bodies the plane misses draw no cap at all.
   * `worldPerPixel` sizes the hatch.
   */
  place(worldPerPixel: number) {
    const planes = this.view?.planes ?? [];
    if (!planes.length) return;
    // Hatch spacing in mm, stepped in powers of two so the lines hold still through a zoom and then double.
    const spacing = 2 ** Math.round(Math.log2(Math.max(1e-6, HATCH_PX * worldPerPixel)));
    const halfWidth = Math.min(0.45, (HATCH_WIDTH_PX * worldPerPixel) / spacing / 2);
    for (const b of this.bodies.values()) {
      if (!b.caps.length) continue;
      const shown = b.group.visible;
      const g = b.mesh.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      b.mesh.updateWorldMatrix(true, false);
      const s = this.sphere.copy(g.boundingSphere!).applyMatrix4(b.mesh.matrixWorld);
      b.caps.forEach((pc, i) => {
        const pl = planes[i];
        const d = pl ? cutDistance(pl, [s.center.x, s.center.y, s.center.z]) : Infinity;
        const on = shown && Math.abs(d) < s.radius;
        pc.back.visible = pc.front.visible = pc.quad.visible = on;
        if (!on) return;
        this.normal.set(pl.normal[0], pl.normal[1], pl.normal[2]);
        // The sphere's centre dropped onto the plane; the quad covers the sphere's cut circle with room to spare.
        this.center.copy(s.center).addScaledVector(this.normal, -d);
        pc.quad.position.copy(this.center);
        pc.quad.quaternion.setFromUnitVectors(UP, this.normal);
        pc.quad.scale.setScalar(2.2 * s.radius);
        pc.quad.updateMatrixWorld(true);
        const u = pc.quad.material.uniforms;
        u.spacing.value = spacing;
        u.halfWidth.value = halfWidth;
        // 45° in the plane, the other diagonal for every second body.
        const ax = Math.abs(pl.normal[2]) < 0.9 ? UP : RIGHT;
        const a = new THREE.Vector3().crossVectors(this.normal, ax).normalize();
        const bdir = new THREE.Vector3().crossVectors(this.normal, a);
        (u.hatchDir.value as THREE.Vector3).copy(a).addScaledVector(bdir, pc.quad.material.userData.hatchTurn ? -1 : 1).normalize();
      });
    }
  }

  /** How many cap quads are drawn now (tests and the dev probe). */
  get capCount(): number {
    let n = 0;
    for (const b of this.bodies.values()) for (const c of b.caps) if (c.quad.visible) n++;
    return n;
  }

  get ghostCount(): number {
    let n = 0;
    for (const b of this.bodies.values()) if (b.ghost) n++;
    return n;
  }

  /** The materials the ghosts draw with (so the view's cache keeps them). */
  materials(into: Set<THREE.Material>) {
    for (const b of this.bodies.values()) if (b.ghost) into.add(b.ghost.material as THREE.Material);
  }

  dispose() {
    for (const [id, b] of this.bodies) this.drop(id, b);
    for (const m of this.stencil.values()) m.dispose();
    this.stencil.clear();
    this.quadGeometry.dispose();
    this.group.removeFromParent();
  }

  private drop(id: string, b: BodyCaps) {
    for (const c of b.caps) this.dropCap(b, c);
    b.caps.length = 0;
    if (b.ghost) b.group.remove(b.ghost);
    this.bodies.delete(id);
  }

  private dropCap(b: BodyCaps, c: PlaneCap) {
    b.group.remove(c.back, c.front);
    this.group.remove(c.quad);
    c.quad.material.dispose();
  }

  private stencilMaterial(plane: number, side: THREE.Side, transparent: boolean): THREE.MeshBasicMaterial {
    const key = `${plane}|${side}|${transparent}`;
    let m = this.stencil.get(key);
    if (!m) {
      const op = side === THREE.BackSide ? THREE.IncrementWrapStencilOp : THREE.DecrementWrapStencilOp;
      m = new THREE.MeshBasicMaterial({
        colorWrite: false,
        depthWrite: false,
        depthTest: false,
        transparent,
        side,
        clippingPlanes: [this.kept[plane]],
        stencilWrite: true,
        stencilFunc: THREE.AlwaysStencilFunc,
        stencilFail: op,
        stencilZFail: op,
        stencilZPass: op,
      });
      this.stencil.set(key, m);
    }
    return m;
  }

  private capMaterial(): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        color: { value: new THREE.Color() },
        hatchColor: { value: new THREE.Color() },
        opacity: { value: 1 },
        hatch: { value: 0 },
        spacing: { value: 1 },
        halfWidth: { value: 0.06 },
        hatchDir: { value: new THREE.Vector3(1, 0, 0) },
      },
      vertexShader: capVertex,
      fragmentShader: capFragment,
      clipping: true,
      side: THREE.DoubleSide,
      // The cap is a flat fill in its exact colour, like a section on a drawing: not lit, not tone mapped.
      toneMapped: false,
      stencilWrite: true,
      stencilRef: 0,
      stencilFunc: THREE.NotEqualStencilFunc,
      stencilFail: THREE.ReplaceStencilOp,
      stencilZFail: THREE.ReplaceStencilOp,
      stencilZPass: THREE.ReplaceStencilOp,
    });
  }
}

const RIGHT = new THREE.Vector3(1, 0, 0);

/** Hatch lines darker on a light cap, lighter on a dark one (linear colours). */
export function hatchColour(cap: THREE.Color): THREE.Color {
  const lum = 0.2126 * cap.r + 0.7152 * cap.g + 0.0722 * cap.b;
  return lum > 0.18 ? cap.clone().multiplyScalar(0.35) : cap.clone().lerp(WHITE, 0.6);
}

const WHITE = new THREE.Color(1, 1, 1);
