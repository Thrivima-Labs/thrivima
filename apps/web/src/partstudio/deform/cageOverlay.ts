/**
 * The Deform control cage in the viewport: handles of constant screen size
 * drawn above the model (hover ring, active halo, hollow when the border
 * keeps them, a focus ring for the keyboard), the cage lines, and while a
 * handle is dragged the draft surface (cage field, ./field.ts) with the
 * falloff as a translucent dome and its radius ring. No kernel call happens
 * during a drag; the release saves one change (deformStore.commit).
 *
 * Handles are picked in screen space within HIT_PX of their centre, so the
 * target is 44 px whatever the zoom; a touch on a handle drags it instead of
 * orbiting (navigation.ignore). Shift moves along the normal only, Alt in the
 * tangent plane only, Ctrl mirrors across the symmetry plane; the wheel
 * during a drag resizes the falloff. Esc cancels.
 */
import * as THREE from "three";
import type { OverlayContext } from "../../viewport/types";
import { viewportPalette, type ThemeName } from "../../viewport/theme";
import { cancelDrag, dragTo, endDrag, isLocked, key, offsetOf, parseKey, selectInRect, startDrag, type DragMode } from "./cageState";
import { deformStore, type DeformSession } from "./deformStore";
import { draftSurface, gridIndices, spreadMoves, type CageData, type V3 } from "./field";

/** Visible handle diameter and the pick radius (a 44 px target), CSS px. */
export const HANDLE_PX = 9;
export const HIT_PX = 22;
const BOX_PX = 26; // the point sprite: room for ring and halo

const vertexShader = /* glsl */ `
attribute float state;
varying float vState;
uniform float pixelRatio;
void main() {
  vState = state;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  gl_PointSize = ${BOX_PX.toFixed(1)} * pixelRatio;
}`;

// state: 0 idle, 1 hover, 2 active/selected, 3 locked (hollow), +10 keyboard focus.
const fragmentShader = /* glsl */ `
varying float vState;
uniform vec3 fill;
uniform vec3 ring;
uniform vec3 halo;
uniform vec3 locked;
uniform vec3 focus;
uniform float pixelRatio;
float cover(float r, float d) { return clamp((r - d) * pixelRatio + 0.5, 0.0, 1.0); }
void main() {
  float d = length(gl_PointCoord - vec2(0.5)) * ${BOX_PX.toFixed(1)};
  float s = mod(vState, 10.0);
  bool focused = vState >= 10.0;
  float r = ${(HANDLE_PX / 2).toFixed(1)};
  vec4 c = vec4(0.0);
  if (s > 2.5) {
    // Locked: a hollow ring.
    float a = cover(r, d) - cover(r - 1.8, d);
    c = vec4(locked, a);
  } else {
    float disc = cover(s > 1.5 ? r + 1.0 : r, d);
    float edge = cover(r + 1.5, d) - cover(r, d);
    c = vec4(fill, disc);
    c = mix(c, vec4(halo, 1.0), edge * (1.0 - c.a));
    if (s > 0.5) {
      // Hover: an outer ring; active: a soft halo past it.
      float ringA = cover(r + 4.0, d) - cover(r + 2.5, d);
      c = mix(c, vec4(ring, 1.0), ringA);
      if (s > 1.5) c = mix(c, vec4(ring, 0.35), (cover(r + 7.0, d) - cover(r + 4.0, d)) * (1.0 - c.a));
    }
  }
  if (focused) {
    float f = cover(r + 10.0, d) - cover(r + 8.5, d);
    c = mix(c, vec4(focus, 1.0), f);
  }
  if (c.a < 0.004) discard;
  gl_FragColor = c;
  #include <colorspace_fragment>
}`;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const addv = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** Offsets of every node of each cage, for the edit's moves (falloff spread like the kernel). */
export function liveOffsets(s: Pick<DeformSession, "cages" | "edit" | "falloffMm" | "cubic">): V3[][] {
  return s.cages.map((c, face) => {
    if (c.grid[0] !== s.edit.grid[0] || c.grid[1] !== s.edit.grid[1]) return c.offsets;
    const moves = new Map<number, V3>();
    for (const [k, m] of s.edit.moves) {
      const p = parseKey(k);
      if (p.face !== face) continue;
      const q = p.v * c.grid[0] + p.u;
      moves.set(q, offsetOf(c, m, q));
    }
    return spreadMoves({ nodes: c.nodes, locked: c.nodes.map((_, q) => isLocked(c, q % c.grid[0], Math.floor(q / c.grid[0]), s.edit.lockBorder)) }, moves, s.falloffMm, s.cubic);
  });
}

export interface CageHooks {
  /** The press belongs to the cage: no pick, no selection change. */
  claim(): void;
  setDragging(on: boolean): void;
}

export class CageOverlay {
  private group = new THREE.Group();
  private handles: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private lines: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private ghost: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private dome: THREE.Mesh<THREE.SphereGeometry, THREE.MeshBasicMaterial>;
  private ring: THREE.LineLoop<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private hud: HTMLDivElement;
  private band: HTMLDivElement;
  private keys: string[] = [];
  private world: V3[] = [];
  private unsub: () => void;
  private prevIgnore: ((e: PointerEvent) => boolean) | null;
  private arm: { pointer: number; x: number; y: number; k: string | null; active: boolean; start: V3; normal: V3; band: boolean } | null = null;

  constructor(
    private ctx: OverlayContext,
    theme: ThemeName,
    private hooks: CageHooks,
  ) {
    const p = viewportPalette(theme);
    const mat = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      uniforms: {
        fill: { value: p.tone("--select").color.clone() },
        ring: { value: p.tone("--preselect").color.clone() },
        halo: { value: p.tone("--select-halo").color.clone() },
        locked: { value: p.tone("--edge-strong").color.clone() },
        focus: { value: p.tone("--focus-ring").color.clone() },
        pixelRatio: { value: 1 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    this.handles = new THREE.Points(new THREE.BufferGeometry(), mat);
    this.handles.onBeforeRender = (r) => (this.handles.material.uniforms.pixelRatio.value = r.getPixelRatio());
    this.handles.renderOrder = 1000;
    this.lines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: p.tone("--edge").color, transparent: true, opacity: 0.55, depthTest: false, toneMapped: false }));
    this.lines.renderOrder = 999;
    const ghostTone = p.tone("--preview-add");
    this.ghost = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ color: ghostTone.color, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false, toneMapped: false }));
    this.ghost.renderOrder = 998;
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), new THREE.MeshBasicMaterial({ color: ghostTone.color, transparent: true, opacity: 0.1, depthWrite: false, toneMapped: false }));
    this.ring = new THREE.LineLoop(circle(64), new THREE.LineBasicMaterial({ color: p.tone("--preselect").color, transparent: true, opacity: 0.9, depthTest: false, toneMapped: false }));
    this.ring.renderOrder = 999;
    for (const o of [this.handles, this.lines, this.ghost, this.dome, this.ring]) {
      o.frustumCulled = false;
      o.userData.noBounds = true;
      o.userData.excludeBounds = true;
      o.userData.noAO = true;
      o.raycast = () => undefined;
      this.group.add(o);
    }
    ctx.scene.add(this.group);
    const host = ctx.dom.parentElement ?? ctx.dom;
    this.hud = document.createElement("div");
    this.hud.className = "deform-hud";
    this.hud.setAttribute("aria-hidden", "true");
    this.band = document.createElement("div");
    this.band.className = "deform-band";
    host.append(this.hud, this.band);

    this.prevIgnore = ctx.nav.ignore;
    // A touch (or press) on a handle drags it rather than orbiting the view.
    ctx.nav.ignore = (e) => (!!this.active() && this.hit(e.clientX, e.clientY) != null) || !!this.prevIgnore?.(e);
    ctx.dom.addEventListener("pointerdown", this.down, true);
    ctx.dom.addEventListener("pointermove", this.move, true);
    ctx.dom.addEventListener("pointerup", this.up, true);
    ctx.dom.addEventListener("pointercancel", this.cancel, true);
    ctx.dom.addEventListener("wheel", this.wheel, { capture: true, passive: false });
    window.addEventListener("keydown", this.key, true);
    this.unsub = deformStore.subscribe(() => this.sync());
    const offCam = ctx.onCameraChange(() => this.syncHud());
    const prev = this.unsub;
    this.unsub = () => {
      prev();
      offCam();
    };
    this.sync();
  }

  dispose() {
    this.arm = null;
    this.hooks.setDragging(false);
    this.unsub();
    this.ctx.nav.ignore = this.prevIgnore;
    this.ctx.dom.removeEventListener("pointerdown", this.down, true);
    this.ctx.dom.removeEventListener("pointermove", this.move, true);
    this.ctx.dom.removeEventListener("pointerup", this.up, true);
    this.ctx.dom.removeEventListener("pointercancel", this.cancel, true);
    this.ctx.dom.removeEventListener("wheel", this.wheel, true);
    window.removeEventListener("keydown", this.key, true);
    this.ctx.scene.remove(this.group);
    for (const o of [this.handles, this.lines, this.ghost, this.ring]) {
      o.geometry.dispose();
      (o.material as THREE.Material).dispose();
    }
    this.dome.geometry.dispose();
    this.dome.material.dispose();
    this.hud.remove();
    this.band.remove();
    if (this.ctx.dom.style.cursor) this.ctx.dom.style.cursor = "";
    this.ctx.render();
  }

  private active(): DeformSession | null {
    const s = deformStore.get();
    return s && !s.passive && !s.readOnly ? s : null;
  }

  /** Rebuild the drawn cage from the session. */
  private sync() {
    const s = deformStore.get();
    if (!s || !s.cages.length) {
      this.group.visible = false;
      this.keys = [];
      this.world = [];
      this.syncHud();
      this.ctx.render();
      return;
    }
    this.group.visible = true;
    const offs = liveOffsets(s);
    const keys: string[] = [];
    const world: V3[] = [];
    const states: number[] = [];
    const segs: number[] = [];
    s.cages.forEach((c, face) => {
      const [nu, nv] = c.grid;
      const at = (u: number, v: number) => addv(c.nodes[v * nu + u], offs[face][v * nu + u] ?? [0, 0, 0]);
      for (let v = 0; v < nv; v++) {
        for (let u = 0; u < nu; u++) {
          const k = key(face, u, v);
          keys.push(k);
          world.push(at(u, v));
          const locked = isLocked(c, u, v, s.edit.lockBorder);
          let st = locked ? 3 : s.edit.drag?.keys.includes(k) || s.edit.selection.has(k) ? 2 : s.hover === k ? 1 : 0;
          if (s.edit.focus === k) st += 10;
          states.push(st);
          const link = (u2: number, v2: number) => segs.push(...at(u, v), ...at(u2, v2));
          if (u + 1 < nu) link(u + 1, v);
          else if (c.closed[0]) link(0, v);
          if (v + 1 < nv) link(u, v + 1);
          else if (c.closed[1]) link(u, 0);
        }
      }
    });
    this.keys = keys;
    this.world = world;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(world.flat(), 3));
    g.setAttribute("state", new THREE.Float32BufferAttribute(states, 1));
    this.handles.geometry.dispose();
    this.handles.geometry = g;
    const lg = new THREE.BufferGeometry();
    lg.setAttribute("position", new THREE.Float32BufferAttribute(segs, 3));
    this.lines.geometry.dispose();
    this.lines.geometry = lg;

    // The draft surface and the falloff, only while a handle is being dragged.
    const dragging = !!s.edit.drag;
    this.ghost.visible = dragging;
    this.dome.visible = this.ring.visible = dragging && s.falloffMm > 0;
    if (dragging) {
      const ghosts: number[] = [];
      const idx: number[] = [];
      s.cages.forEach((c: CageData, face) => {
        if (c.grid[0] !== s.edit.grid[0] || c.grid[1] !== s.edit.grid[1] || !c.samples.points.length) return;
        const pts = draftSurface(c, offs[face]);
        const base = ghosts.length / 3;
        ghosts.push(...pts);
        for (const i of gridIndices(c.samples.n[0], c.samples.n[1])) idx.push(base + i);
      });
      const gg = new THREE.BufferGeometry();
      gg.setAttribute("position", new THREE.Float32BufferAttribute(ghosts, 3));
      gg.setIndex(idx);
      this.ghost.geometry.dispose();
      this.ghost.geometry = gg;
      const focusKey = s.edit.focus ?? s.edit.drag!.keys[0];
      const i = keys.indexOf(focusKey);
      if (i >= 0 && s.falloffMm > 0) {
        const { face } = parseKey(focusKey);
        const c = s.cages[face];
        const q = parseKey(focusKey).v * c.grid[0] + parseKey(focusKey).u;
        const centre = c.nodes[q];
        this.dome.position.set(...centre);
        this.dome.scale.setScalar(s.falloffMm);
        this.ring.position.set(...centre);
        this.ring.scale.setScalar(s.falloffMm);
        this.ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...(c.normals[q] ?? [0, 0, 1])));
      }
    }
    this.syncHud();
    this.ctx.render();
  }

  private syncHud() {
    const s = deformStore.get();
    const hud = s?.hud;
    this.hud.hidden = !hud;
    if (hud) {
      this.hud.textContent = hud.text;
      this.hud.style.transform = `translate(${Math.round(hud.x + 18)}px, ${Math.round(hud.y + 14)}px)`;
    }
    const b = s?.band;
    this.band.hidden = !b;
    if (b) {
      const [x0, x1] = [Math.min(b.x0, b.x1), Math.max(b.x0, b.x1)];
      const [y0, y1] = [Math.min(b.y0, b.y1), Math.max(b.y0, b.y1)];
      Object.assign(this.band.style, { left: `${x0}px`, top: `${y0}px`, width: `${x1 - x0}px`, height: `${y1 - y0}px` });
    }
  }

  /** The handle under a point (CSS px, client), within HIT_PX. */
  private hit(clientX: number, clientY: number): string | null {
    const rect = this.ctx.dom.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    let best: string | null = null;
    let bd = HIT_PX;
    this.world.forEach((p, i) => {
      const s = this.ctx.project(p);
      if (!s.visible) return;
      const d = Math.hypot(s.x - x, s.y - y);
      if (d <= bd) {
        bd = d;
        best = this.keys[i];
      }
    });
    return best;
  }

  private ray(clientX: number, clientY: number): { o: V3; d: V3 } {
    const rect = this.ctx.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1, -((clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1);
    const rc = new THREE.Raycaster();
    rc.setFromCamera(ndc, this.ctx.camera());
    const { origin: o, direction: d } = rc.ray;
    return { o: [o.x, o.y, o.z], d: [d.x, d.y, d.z] };
  }

  /** Where the pointer is on the drag's plane (free: facing the camera; tangent: the face's plane) or line (normal). */
  private along(clientX: number, clientY: number, mode: DragMode): V3 | null {
    const a = this.arm!;
    const r = this.ray(clientX, clientY);
    if (mode === "normal") {
      // Closest point on the normal line through the start to the pointer ray.
      const n = a.normal;
      const w = sub(a.start, r.o);
      const b = dot(n, r.d);
      const den = 1 - b * b;
      if (den < 1e-9) return null;
      const t = (b * dot(r.d, w) - dot(n, w)) / den;
      return addv(a.start, scl(n, t));
    }
    const pn = mode === "tangent" ? a.normal : norm(scl(this.viewDir(), -1));
    const den = dot(pn, r.d);
    if (Math.abs(den) < 1e-9) return null;
    const t = dot(sub(a.start, r.o), pn) / den;
    return addv(r.o, scl(r.d, t));
  }

  private viewDir(): V3 {
    const v = new THREE.Vector3();
    this.ctx.camera().getWorldDirection(v);
    return [v.x, v.y, v.z];
  }

  private mirrorOf = (k: string, d: V3): { key: string; d: V3 } | null => {
    const s = deformStore.get();
    if (!s) return null;
    const { face, u, v } = parseKey(k);
    const c = s.cages[face];
    if (!c) return null;
    const q = v * c.grid[0] + u;
    if (s.mirrorPlane) {
      const { origin, normal } = s.mirrorPlane;
      const p = c.nodes[q];
      const target = sub(p, scl(normal, 2 * dot(sub(p, origin), normal)));
      let best: { key: string; dist: number } | null = null;
      s.cages.forEach((cc, f) =>
        cc.nodes.forEach((pp, qq) => {
          const dist = Math.hypot(...sub(pp, target));
          if (!best || dist < best.dist) best = { key: key(f, qq % cc.grid[0], Math.floor(qq / cc.grid[0])), dist };
        }),
      );
      const found = best as { key: string; dist: number } | null;
      if (!found || found.key === k) return null;
      return { key: found.key, d: sub(d, scl(normal, 2 * dot(d, normal))) };
    }
    // No plane: across the cage's own middle in u, the move reflected along u.
    const mu = c.grid[0] - 1 - u;
    if (mu === u) return null;
    const eu = norm(sub(c.nodes[v * c.grid[0] + Math.min(u + 1, c.grid[0] - 1)], c.nodes[v * c.grid[0] + Math.max(u - 1, 0)]));
    return { key: key(face, mu, v), d: sub(d, scl(eu, 2 * dot(d, eu))) };
  };

  private down = (e: PointerEvent) => {
    const s = this.active();
    if (!s || (e.button !== 0 && e.pointerType === "mouse")) return;
    const k = this.hit(e.clientX, e.clientY);
    if (k) {
      const { face, u, v } = parseKey(k);
      const c = s.cages[face];
      const q = v * c.grid[0] + u;
      e.stopImmediatePropagation();
      e.preventDefault();
      this.hooks.claim();
      this.arm = { pointer: e.pointerId, x: e.clientX, y: e.clientY, k, active: false, start: this.world[this.keys.indexOf(k)], normal: c.normals[q] ?? [0, 0, 1], band: false };
      // Click to select (Shift adds); the drag starts past a few pixels.
      const selection = new Set(e.shiftKey ? s.edit.selection : s.edit.selection.has(k) ? s.edit.selection : []);
      if (!isLocked(c, u, v, s.edit.lockBorder)) selection.add(k);
      deformStore.update({ edit: { ...s.edit, selection, focus: k } });
      return;
    }
    if (e.shiftKey && this.keys.length && this.nearCage(e.clientX, e.clientY)) {
      // Shift-drag beside the cage draws a rubber band over handles.
      e.stopImmediatePropagation();
      e.preventDefault();
      this.hooks.claim();
      this.arm = { pointer: e.pointerId, x: e.clientX, y: e.clientY, k: null, active: false, start: [0, 0, 0], normal: [0, 0, 1], band: true };
    }
  };

  private nearCage(clientX: number, clientY: number): boolean {
    const rect = this.ctx.dom.getBoundingClientRect();
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of this.world) {
      const s = this.ctx.project(p);
      if (!s.visible) continue;
      x0 = Math.min(x0, s.x); y0 = Math.min(y0, s.y); x1 = Math.max(x1, s.x); y1 = Math.max(y1, s.y);
    }
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    return x >= x0 - 60 && x <= x1 + 60 && y >= y0 - 60 && y <= y1 + 60;
  }

  private move = (e: PointerEvent) => {
    const s = this.active();
    if (!s) return;
    const a = this.arm;
    if (!a) {
      // Hover: ring and a grab cursor (touch has no hover; the handle simply answers a press).
      if (e.pointerType === "touch" || e.buttons) return;
      const k = this.hit(e.clientX, e.clientY);
      if (k !== s.hover) deformStore.update({ hover: k });
      // Over a handle the cage owns the pointer: no face preselection under it, and its cursor stays.
      if (k) e.stopImmediatePropagation();
      const c = k ? s.cages[parseKey(k).face] : null;
      const lockedHere = k && c ? isLocked(c, parseKey(k).u, parseKey(k).v, s.edit.lockBorder) : false;
      this.ctx.dom.style.cursor = k ? (lockedHere ? "not-allowed" : "grab") : "";
      return;
    }
    if (e.pointerId !== a.pointer) return;
    e.stopImmediatePropagation();
    const rect = this.ctx.dom.getBoundingClientRect();
    if (!a.active) {
      if (Math.hypot(e.clientX - a.x, e.clientY - a.y) < 4) return;
      a.active = true;
      this.hooks.setDragging(true);
      this.ctx.dom.setPointerCapture?.(e.pointerId);
      if (a.k) {
        const edit = startDrag(s.edit, s.cages, a.k);
        if (!edit.drag) {
          this.arm = null;
          this.hooks.setDragging(false);
          return;
        }
        deformStore.update({ edit });
        this.ctx.dom.style.cursor = "grabbing";
      }
    }
    if (a.band) {
      deformStore.update({ band: { x0: a.x - rect.left, y0: a.y - rect.top, x1: e.clientX - rect.left, y1: e.clientY - rect.top } });
      return;
    }
    const mode: DragMode = e.shiftKey ? "normal" : e.altKey ? "tangent" : "free";
    const hitNow = this.along(e.clientX, e.clientY, mode);
    const hitStart = this.along(a.x, a.y, mode);
    if (!hitNow || !hitStart) return;
    const delta = sub(hitNow, hitStart);
    const cur = deformStore.get()!;
    const edit = dragTo(cur.edit, cur.cages, delta, mode, e.ctrlKey || e.metaKey ? this.mirrorOf : undefined);
    const m = edit.moves.get(a.k!);
    const text = mode === "normal" || (m && !m.xyz)
      ? `Δn ${fmt(m?.dn ?? 0)} mm`
      : `Δ ${(m?.xyz ?? [0, 0, 0]).map((x) => fmt(x)).join("  ")} mm`;
    deformStore.update({ edit, hud: { x: e.clientX - rect.left, y: e.clientY - rect.top, text: `${text}${mode === "normal" ? " · normal" : mode === "tangent" ? " · tangent" : ""}${e.ctrlKey || e.metaKey ? " · mirrored" : ""}` } });
  };

  private up = (e: PointerEvent) => {
    const a = this.arm;
    if (!a || e.pointerId !== a.pointer) return;
    e.stopImmediatePropagation();
    this.arm = null;
    this.hooks.setDragging(false);
    this.hooks.claim();
    const s = deformStore.get();
    if (!s) return;
    if (a.band) {
      const b = s.band;
      const rect = this.ctx.dom.getBoundingClientRect();
      const edit = b
        ? selectInRect(s.edit, this.keys.filter((k) => !isLocked(s.cages[parseKey(k).face], parseKey(k).u, parseKey(k).v, s.edit.lockBorder)), (k) => {
            const p = this.ctx.project(this.world[this.keys.indexOf(k)]);
            return p.visible ? [p.x, p.y] : null;
          }, b, true)
        : s.edit;
      void rect;
      deformStore.update({ band: null, edit });
      if (edit.selection.size) s.say(`${edit.selection.size} handle${edit.selection.size === 1 ? "" : "s"} selected`);
      return;
    }
    if (this.ctx.dom.style.cursor === "grabbing") this.ctx.dom.style.cursor = "grab";
    const { edit, commit } = endDrag(s.edit);
    const falloffChanged = s.falloffMm;
    deformStore.update({ edit, hud: null });
    if (commit) s.commit(commit, falloffChanged);
  };

  private cancel = (e: PointerEvent) => {
    const a = this.arm;
    if (!a || e.pointerId !== a.pointer) return;
    e.stopImmediatePropagation();
    this.arm = null;
    this.hooks.setDragging(false);
    this.hooks.claim();
    if (this.ctx.dom.style.cursor === "grabbing") this.ctx.dom.style.cursor = "";
    const s = deformStore.get();
    if (!s) return;
    if (a.band) {
      deformStore.update({ band: null });
      return;
    }
    deformStore.update({ edit: cancelDrag(s.edit), hud: null });
  };

  private wheel = (e: WheelEvent) => {
    const s = this.active();
    if (!s?.edit.drag) return;
    // During a drag the wheel sizes the falloff (the dome follows), never the view.
    e.preventDefault();
    e.stopImmediatePropagation();
    const c = s.cages[0];
    const span = c ? Math.hypot(...sub(c.nodes[c.nodes.length - 1], c.nodes[0])) : 50;
    const step = Math.max(0.5, Math.round(span * 0.02 * 2) / 2);
    const next = Math.max(0, Math.round((s.falloffMm + (e.deltaY < 0 ? step : -step)) * 10) / 10);
    deformStore.update({ falloffMm: next, hud: s.hud ? { ...s.hud, text: `Falloff ${next.toFixed(1)} mm` } : s.hud });
  };

  private key = (e: KeyboardEvent) => {
    const s = this.active();
    if (e.key !== "Escape" || !s) return;
    if (s.edit.drag || this.arm) {
      // Esc puts the handles back and keeps the dialog open.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (this.arm) this.ctx.dom.releasePointerCapture?.(this.arm.pointer);
      this.arm = null;
      this.hooks.setDragging(false);
      deformStore.update({ edit: cancelDrag(s.edit), hud: null, band: null });
      s.say("Move cancelled");
    }
  };
}

const fmt = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)}`;

function circle(n: number): THREE.BufferGeometry {
  const pts: number[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2;
    pts.push(Math.cos(a), Math.sin(a), 0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pts, 3));
  return g;
}
