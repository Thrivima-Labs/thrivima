/**
 * CAD camera navigation (Z up) with mouse-mapping presets matching the tools
 * engineers already know, zoom to the surface under the cursor, an orbit
 * pivot under the cursor, touch and trackpad gestures, keyboard steps, and
 * animated standard views (plan §2.6, §3.9).
 */
import * as THREE from "three";
import { INERTIA_DAMPING, INERTIA_STOP, releaseSpeed } from "./inertia";
import { PalmGuard, safeReleaseCapture, safeSetCapture } from "../ui/lib/stylus";

// The preset list lives in a three-free module: the app shell (Preferences, the
// account menu) shows it without loading three.js.
import { NAV_PRESETS, type NavPreset } from "./navPresets";
export { NAV_PRESETS, type NavPreset };

/** Every preset also has these, for a mouse without the usual buttons (plan §2.6). */
export const NAV_FALLBACK_HINT = "Alt+drag orbits and Alt+Shift+drag pans in every preset.";

type Action = "orbit" | "pan" | null;

interface ButtonState {
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey?: boolean;
}

/** What a mouse press does in `preset`; null leaves it to selection. */
export function classify(preset: NavPreset, button: number, e: ButtonState): Action {
  const ctrl = e.ctrlKey || e.metaKey;
  // Fallbacks in every preset: a one-button mouse or a tablet pen still navigates.
  if (button === 0 && e.altKey) return e.shiftKey ? "pan" : "orbit";
  switch (preset) {
    case "graphicad":
    case "onshape":
    case "trackpad":
      if (button === 2) return ctrl ? "pan" : "orbit";
      if (button === 1) return "pan";
      return null;
    case "solidworks":
      if (button === 1) return ctrl ? "pan" : "orbit";
      return null;
    case "fusion":
    case "inventor":
      if (button === 1) return e.shiftKey ? "orbit" : "pan";
      return null;
    case "creo":
      if (button === 1) return e.shiftKey ? "pan" : "orbit";
      return null;
  }
}

export type ViewName = "front" | "back" | "top" | "bottom" | "left" | "right" | "iso";

/**
 * A press and release closer than this (CSS px) are a click, not a drag
 * (plan §2.6). A navigation drag starts only past it, so a click (a right
 * click opening the context menu, say) never moves the camera.
 */
export const DRAG_SLOP_PX = 4;

/** Radians of orbit per CSS px of drag. */
const ORBIT_PER_PX = 0.008;

/**
 * Vertical field of view of the perspective camera, degrees (plan §3.9). The
 * orthographic camera shows the same height at the target, so switching
 * projection never changes the framing.
 */
export const FOV_DEG = 30;
const HALF_FOV = THREE.MathUtils.degToRad(FOV_DEG / 2);

/** Distance at which a sphere of `radius` fits the view height, with a 10% margin. */
export const fitDistance = (radius: number) => (Math.max(radius, 1) / Math.sin(HALF_FOV)) * 1.1;

/** World units per CSS pixel at distance `dist` in a view `cssHeight` tall. */
export const worldPerPixelAt = (dist: number, cssHeight: number) => (2 * dist * Math.tan(HALF_FOV)) / Math.max(1, cssHeight);

/**
 * Clip planes for a camera `dist` from the centre of the visible content, a
 * sphere of `radius` (plan §3.9). Near sits a full radius in front of the
 * nearest content and far beyond the farthest, so nothing clips; keeping near
 * as far out as that allows keeps depth precision, so edges and faces do not
 * fight at any scale.
 */
export function clipPlanes(dist: number, radius: number, groundDistance?: number): { near: number; far: number } {
  // The ground grid runs toward the camera: no visible ground point is
  // nearer (in view depth) than about the camera's height over it, so near
  // stays under half that, or the grid would end in a hard line.
  const ground = groundDistance === undefined ? Infinity : 0.5 * groundDistance;
  const near = Math.max(dist / 1000, Math.min(dist - 2 * radius, ground), 0.01);
  const far = Math.max(4 * dist + 2 * radius, near * 2);
  return { near, far };
}

/**
 * Turntable angles that look along -`normal` with `up` pointing up on screen
 * (plan §3.9; PS-1, SK-2). The Z-up turntable cannot roll, so `up` only
 * decides the turn when looking straight down or up; tilted planes keep
 * world Z up.
 */
export function anglesForPlane(normal: readonly number[], up: readonly number[]): { theta: number; phi: number } {
  const len = Math.hypot(normal[0], normal[1], normal[2]) || 1;
  const n = [normal[0] / len, normal[1] / len, normal[2] / len];
  const theta = Math.abs(n[2]) > 0.999 ? (n[2] > 0 ? Math.atan2(-up[1], -up[0]) : Math.atan2(up[1], up[0])) : Math.atan2(n[1], n[0]);
  // Exactly on the pole the camera's up (world Z) would be undefined.
  const phi = THREE.MathUtils.clamp(Math.acos(THREE.MathUtils.clamp(n[2], -1, 1)), 1e-4, Math.PI - 1e-4);
  return { theta, phi };
}

/** Spherical angles (theta around Z from +X, phi from +Z). */
export const VIEWS: Readonly<Record<ViewName, readonly [number, number]>> = {
  front: [-Math.PI / 2, Math.PI / 2],
  back: [Math.PI / 2, Math.PI / 2],
  right: [0, Math.PI / 2],
  left: [Math.PI, Math.PI / 2],
  top: [-Math.PI / 2, 1e-4],
  bottom: [-Math.PI / 2, Math.PI - 1e-4],
  iso: [-Math.PI / 4, Math.atan(Math.SQRT2)],
};

const FACE_VIEWS: ViewName[] = ["front", "back", "left", "right", "top", "bottom"];

const angleNear = (a: number, b: number, tol = 0.08) => {
  let d = Math.abs(a - b) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d < tol;
};

/**
 * True when the camera is squared onto one of the six faces (plan D-6).
 * "auto" projection is orthographic then, and perspective the rest of the time.
 */
export function isFaceView(theta: number, phi: number): boolean {
  return FACE_VIEWS.some((name) => angleNear(theta, VIEWS[name][0]) && Math.abs(phi - VIEWS[name][1]) < 0.08);
}

/** Top or bottom, where the view cube shows the roll arrows. */
export function isPoleView(phi: number): boolean {
  return phi < 0.2 || phi > Math.PI - 0.2;
}

/** An empty view shows this much at the target: what FOV 45 at a 120 mm orbit showed before FOV 30. */
const EMPTY_VIEW_HEIGHT_MM = 100;

/** The camera never comes closer than this to the surface the wheel zooms toward (plan §3.9), mm. */
export const MIN_SURFACE_GAP_MM = 0.5;

/** Direction from the target to the camera for turntable angles. */
export function orbitDirection(theta: number, phi: number, out = new THREE.Vector3()): THREE.Vector3 {
  const sp = Math.sin(phi);
  return out.set(sp * Math.cos(theta), sp * Math.sin(theta), Math.cos(phi));
}

/** The turntable camera's orientation (columns: right, up, back) for the angles. */
function orientation(theta: number, phi: number, out: THREE.Matrix4): THREE.Matrix4 {
  const back = orbitDirection(theta, phi);
  const right = new THREE.Vector3(-Math.sin(theta), Math.cos(theta), 0);
  const up = back.clone().cross(right);
  return out.makeBasis(right, up, back);
}

/**
 * The camera's rotation for turntable angles turned by `roll` about the view
 * axis (positive turns the camera counterclockwise, the picture clockwise).
 */
export function cameraQuaternion(theta: number, phi: number, roll: number, out = new THREE.Quaternion()): THREE.Quaternion {
  out.setFromRotationMatrix(orientation(theta, phi, new THREE.Matrix4()));
  if (roll) out.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), roll));
  return out;
}

const QUARTER = Math.PI / 2;
const quarter = (a: number) => Math.round(a / QUARTER) * QUARTER;

/**
 * The view along (theta, phi) reached from the camera at (theta0, phi0,
 * roll0) by the shortest turn, squared to a quarter turn so the picture stays
 * square: from Top, the edge between Top and Right tilts the part toward its
 * right face instead of spinning it until world Z points up (matching
 * standard 3D CAD navigation). Looking straight down or up the quarter turn
 * goes into theta, as the roll arrows keep it; side views stay Z up, as the
 * standard views read.
 */
export function shortestTurn(theta0: number, phi0: number, roll0: number, theta: number, phi: number): { theta: number; phi: number; roll: number } {
  const from = orbitDirection(theta0, phi0), to = orbitDirection(theta, phi);
  const q = new THREE.Quaternion().setFromUnitVectors(from, to).multiply(cameraQuaternion(theta0, phi0, roll0));
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  if (Math.abs(to.z) > 0.999) {
    // At the pole the turntable's up is (-cos t, -sin t, 0) looking down and (cos t, sin t, 0) looking up.
    const t = to.z > 0 ? Math.atan2(-up.y, -up.x) : Math.atan2(up.y, up.x);
    return { theta: quarter(t), phi, roll: 0 };
  }
  if (Math.abs(to.z) < 1e-3) return { theta, phi, roll: 0 };
  const base = orientation(theta, phi, new THREE.Matrix4());
  const right = new THREE.Vector3().setFromMatrixColumn(base, 0), up0 = new THREE.Vector3().setFromMatrixColumn(base, 1);
  const roll = quarter(Math.atan2(-up.dot(right), up.dot(up0)));
  return { theta, phi, roll: Math.abs(roll) < 1e-9 ? 0 : roll };
}

/**
 * The target after an orbit from (theta0, phi0) to (theta1, phi1) about
 * `pivot` instead of about the target itself: the camera and the target
 * turn together around the pivot, so the point under the cursor stays put
 * while everything else swings around it (plan §3.9).
 */
export function orbitTargetAbout(target: THREE.Vector3, pivot: THREE.Vector3, theta0: number, phi0: number, theta1: number, phi1: number): THREE.Vector3 {
  const o0 = orientation(theta0, phi0, new THREE.Matrix4());
  const o1 = orientation(theta1, phi1, new THREE.Matrix4());
  // Orientation matrices are orthonormal: the inverse is the transpose.
  const turn = o1.multiply(o0.transpose());
  return target.clone().sub(pivot).applyMatrix4(turn).add(pivot);
}

/**
 * The zoom factor (new distance over old) allowed toward a surface `gap`
 * away: zooming in stops `minGap` short of it, never through it. Zooming
 * out is never limited.
 */
export function clampZoomFactor(factor: number, gap: number, minGap: number): number {
  if (factor >= 1 || !(gap > 0)) return factor;
  // Already as close as allowed (to rounding): hold still rather than creep through.
  if (gap <= minGap * (1 + 1e-9)) return 1;
  return Math.max(factor, minGap / gap);
}

/**
 * Zoom about a fixed world point: the target and the camera both scale
 * toward (factor < 1) or away from it, so that point keeps its place on
 * screen. Returns the new target; the orbit radius scales by `factor`.
 */
export function zoomTargetAbout(target: THREE.Vector3, fixed: THREE.Vector3, factor: number): THREE.Vector3 {
  return fixed.clone().add(target.clone().sub(fixed).multiplyScalar(factor));
}

/**
 * A wheel event that a trackpad, not a mouse wheel, most likely sent: pixel
 * deltas that are fractional or sideways (plan §2.6). Pinches arrive with
 * ctrlKey and are left out, so a mouse user's Ctrl+wheel never counts.
 */
export function looksLikeTrackpad(e: { deltaMode: number; deltaX: number; deltaY: number; ctrlKey: boolean }): boolean {
  if (e.deltaMode !== 0 || e.ctrlKey) return false;
  return e.deltaX !== 0 || !Number.isInteger(e.deltaY);
}

/** What a key does to a focused 3D view (plan §3.9, "Keyboard"). */
export type KeyStep =
  | { kind: "orbit"; dTheta: number; dPhi: number }
  | { kind: "pan"; dx: number; dy: number }
  | { kind: "zoom"; factor: number };

const KEY_ORBIT = THREE.MathUtils.degToRad(15);

/** The view step for a key, or null when the key is not a view key. */
export function keyStep(e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): KeyStep | null {
  if (e.altKey) return null;
  const mod = e.ctrlKey || e.metaKey;
  const arrows: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const a = arrows[e.key];
  if (a) {
    // Ctrl+arrows pan a tenth of the view; the content moves the way the arrow points.
    if (mod) return { kind: "pan", dx: a[0], dy: a[1] };
    const step = e.shiftKey ? Math.PI / 2 : KEY_ORBIT;
    return { kind: "orbit", dTheta: a[0] * step, dPhi: a[1] * step };
  }
  if (mod) return null;
  if (e.key === "+" || e.key === "=") return { kind: "zoom", factor: 1 / 1.25 };
  if (e.key === "-" || e.key === "_") return { kind: "zoom", factor: 1.25 };
  return null;
}

/** The user asked the OS for less motion: every camera move is a cut (plan §3.9). */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Two taps this close in time and place are a double-tap. */
export const DOUBLE_TAP_MS = 300;
export const DOUBLE_TAP_PX = 30;

/** A surface point under the pointer, given in normalized device coordinates; null over empty space. */
export type SurfaceProbe = (ndc: THREE.Vector2) => THREE.Vector3 | null;

interface Drag {
  action: Action;
  x: number;
  y: number;
  /** Where the press started: the orbit pivots on what was under it. */
  x0: number;
  y0: number;
  started: boolean;
  pointerId: number;
}

export class CadNavigation {
  target = new THREE.Vector3();
  radius = EMPTY_VIEW_HEIGHT_MM / (2 * Math.tan(HALF_FOV));
  theta = VIEWS.iso[0];
  phi = VIEWS.iso[1];
  /**
   * The picture's turn about the view axis, radians: non-zero only after a
   * view-cube click that came the short way (shortestTurn). Orbiting eases it
   * back to zero, so dragging is the Z-up turntable again.
   */
  roll = 0;
  preset: NavPreset = "graphicad";
  /**
   * The user has orbited, panned or zoomed since the view was made: the
   * camera is theirs, and nothing but a view command moves it again.
   */
  userMoved = false;
  /** The surface under a screen point; the view sets it, so zoom and orbit centre on what the user points at. */
  surfaceAt: SurfaceProbe | null = null;
  /** Wheel events look like a trackpad's while a mouse preset is on; called once per such gesture. */
  onTrackpadLikely: (() => void) | null = null;
  /** Presses the view keeps for itself (the view cube): navigation leaves them alone. */
  ignore: ((e: PointerEvent) => boolean) | null = null;
  /** When true for a primary pen drag (Apple Pencil), dragging orbits the 3D view instead of doing nothing. */
  penOrbits: ((e: PointerEvent) => boolean) | null = null;
  /** Set where a drag that starts beside the model turns about the model instead of the view's target (a simple view). */
  centreOf: (() => THREE.Vector3 | null) | null = null;
  /** What an orbit turns about while one is under way; the view draws the pivot dot there. */
  pivot: THREE.Vector3 | null = null;
  /** True from the moment a second finger lands until every finger is up: none of that is a tap. */
  multiTouch = false;
  /** The ground grid is shown: the clip planes keep it too (see clipPlanes). */
  ground = false;
  /** performance.now() of the last drag, wheel, pinch or key that moved the view (the frame guard's "moving"). */
  inputAt = -Infinity;
  /** Orbit inertia (plan §3.9, a preference, off by default): a flicked orbit keeps turning and slows down. */
  inertia = false;
  /** The turns of the orbit drag under way, for the speed at release. */
  private moves: { t: number; dTheta: number; dPhi: number }[] = [];
  /** A released orbit still turning: radians per ms, about `about`. */
  private spin: { theta: number; phi: number; about: THREE.Vector3 | null; t: number } | null = null;
  private drag: Drag | null = null;
  // `exact`: the state to land on, when it differs from `to` (an unwrapped
  // theta, or interpolation rounding), so getCamera() returns what was set.
  private anim: { from: number[]; to: number[]; exact?: number[]; t0: number; ms: number } | null = null;
  /** The visible content the clip planes must keep; null for an empty scene. */
  private clipSphere: THREE.Sphere | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  /** Palm rejection: ignores stray palm touches while Apple Pencil is hovering or pressed. */
  private readonly palm = new PalmGuard();
  /** Two-finger gesture: last centroid and spread. */
  private pinch: { cx: number; cy: number; spread: number } | null = null;
  /** The point the wheel last zoomed about. It stays under the cursor while zooming, so a gesture probes once. */
  private wheelPivot: { x: number; y: number; t: number; point: THREE.Vector3 | null } | null = null;
  private trackpadHits = 0;
  private lastWheel = -Infinity;

  constructor(
    private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    private dom: HTMLElement,
    private onChange: () => void,
  ) {
    dom.addEventListener("pointerdown", this.onDown);
    dom.addEventListener("pointermove", this.onMove);
    dom.addEventListener("pointerup", this.onUp);
    dom.addEventListener("pointercancel", this.onUp);
    dom.addEventListener("wheel", this.onWheel, { passive: false });
    dom.addEventListener("contextmenu", this.onContext);
    this.apply();
  }

  dispose() {
    this.dom.removeEventListener("pointerdown", this.onDown);
    this.dom.removeEventListener("pointermove", this.onMove);
    this.dom.removeEventListener("pointerup", this.onUp);
    this.dom.removeEventListener("pointercancel", this.onUp);
    this.dom.removeEventListener("wheel", this.onWheel);
    this.dom.removeEventListener("contextmenu", this.onContext);
  }

  setCamera(c: THREE.PerspectiveCamera | THREE.OrthographicCamera) {
    this.camera = c;
    this.apply();
  }

  /** A navigation drag is under way (past the click slop), or two fingers are on the view. */
  get isDragging() {
    return this.drag?.started === true || this.pinch !== null;
  }

  /** A press navigation owns, moved or not: the view starts no box selection and no tap from it. */
  get claimsPointer() {
    return this.drag !== null || this.touches.size > 1;
  }

  /** A camera animation is running, or a released orbit is still turning. */
  get animating() {
    return this.anim !== null || this.spin !== null;
  }

  /** Stops a released orbit's spin: any new input takes the camera. */
  stopSpin() {
    this.spin = null;
  }

  /**
   * Orbit by a pointer delta in CSS px. The view cube’s drag uses this; the
   * mouse presets keep their own drag state.
   */
  orbitBy(dx: number, dy: number) {
    this.anim = null;
    this.spin = null;
    // The user turned the view: nothing frames it by itself any more (plan §2.1).
    this.userMoved = true;
    this.inputAt = performance.now();
    this.turn(-dx * ORBIT_PER_PX, -dy * ORBIT_PER_PX);
    this.apply();
  }

  /** Position the camera from target + spherical coordinates. */
  apply() {
    const c = this.camera;
    const dir = orbitDirection(this.theta, this.phi);
    c.position.copy(this.target).addScaledVector(dir, this.radius);
    c.up.set(0, 0, 1);
    c.lookAt(this.target);
    if (this.roll) c.rotateZ(this.roll);
    if (c instanceof THREE.OrthographicCamera) {
      const h = this.radius * Math.tan(HALF_FOV);
      const aspect = this.dom.clientWidth / Math.max(1, this.dom.clientHeight);
      c.left = -h * aspect;
      c.right = h * aspect;
      c.top = h;
      c.bottom = -h;
    }
    this.updateClipPlanes();
    this.onChange();
  }

  /** Sets the content the clip planes must keep visible and updates them (no camera change). */
  setClipSphere(s: THREE.Sphere | null) {
    this.clipSphere = s;
    this.updateClipPlanes();
  }

  /** Near and far from the content sphere (plan §3.9), for the current camera position. */
  updateClipPlanes() {
    const c = this.camera;
    const s = this.clipSphere;
    // Without content, a sphere the size of the orbit keeps whatever sits around the target.
    // Orthographic depth is linear, so a near plane close to the camera costs no precision there.
    const ground = this.ground ? (c instanceof THREE.OrthographicCamera ? 0 : Math.abs(c.position.z)) : undefined;
    const { near, far } = s ? clipPlanes(c.position.distanceTo(s.center), s.radius, ground) : clipPlanes(this.radius, this.radius, ground);
    c.near = near;
    c.far = far;
    c.updateProjectionMatrix();
  }

  /** World units per screen pixel at the target distance. */
  private worldPerPixel() {
    return worldPerPixelAt(this.radius, this.dom.clientHeight);
  }

  private ndc(clientX: number, clientY: number): THREE.Vector2 {
    const rect = this.dom.getBoundingClientRect();
    return new THREE.Vector2(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  }

  /** Turns the view, about the pivot when there is one. */
  private turn(dTheta: number, dPhi: number) {
    const t0 = this.theta, p0 = this.phi;
    this.theta += dTheta;
    this.phi = THREE.MathUtils.clamp(this.phi + dPhi, 1e-4, Math.PI - 1e-4);
    // A rolled picture comes back upright within the first few degrees of a drag.
    if (this.roll) {
      const step = 3 * Math.hypot(dTheta, dPhi);
      this.roll = Math.abs(this.roll) <= step ? 0 : this.roll - Math.sign(this.roll) * step;
    }
    if (this.pivot) this.target.copy(orbitTargetAbout(this.target, this.pivot, t0, p0, this.theta, this.phi));
  }

  /** Slides the view by a screen delta, CSS px: the content follows the pointer. */
  private panBy(dx: number, dy: number) {
    const wpp = this.worldPerPixel();
    this.camera.updateMatrixWorld();
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.target.addScaledVector(right, -dx * wpp).addScaledVector(up, dy * wpp);
  }

  /**
   * Zoom by `factor` (new distance over old) toward the screen point `ndc`:
   * toward the surface there when there is one (`surface`, or the probe),
   * stopping short of it (plan §3.9); else toward that point on the plane
   * through the target.
   */
  zoomAt(ndc: THREE.Vector2, factor: number, surface?: THREE.Vector3 | null) {
    this.anim = null;
    this.spin = null;
    this.userMoved = true;
    const hit = surface === undefined ? (this.surfaceAt?.(ndc) ?? null) : surface;
    let fixed: THREE.Vector3 | null = null;
    if (hit) {
      fixed = hit;
      // Orthographic distance does not change what is seen; the orbit radius does.
      const gap = this.camera instanceof THREE.PerspectiveCamera ? this.camera.position.distanceTo(hit) : this.radius;
      factor = clampZoomFactor(factor, gap, Math.max(2 * this.camera.near, MIN_SURFACE_GAP_MM));
    } else {
      const ray = new THREE.Raycaster();
      this.camera.updateMatrixWorld();
      ray.setFromCamera(ndc, this.camera);
      const normal = new THREE.Vector3().subVectors(this.camera.position, this.target).normalize();
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, this.target);
      const p = new THREE.Vector3();
      if (ray.ray.intersectPlane(plane, p)) fixed = p;
    }
    const radius = THREE.MathUtils.clamp(this.radius * factor, 1e-3, 1e7);
    if (fixed) this.target.copy(zoomTargetAbout(this.target, fixed, radius / this.radius));
    this.radius = radius;
    this.apply();
  }

  /** One keyboard step (plan §3.9). Quarter turns animate unless the user asked for less motion. */
  keyStep(step: KeyStep) {
    this.spin = null;
    this.userMoved = true;
    this.inputAt = performance.now();
    const [theta, phi, radius, tx, ty, tz, roll] = this.goal();
    const target = new THREE.Vector3(tx, ty, tz);
    if (step.kind === "orbit") {
      const p = THREE.MathUtils.clamp(phi + step.dPhi, 1e-4, Math.PI - 1e-4);
      const big = Math.max(Math.abs(step.dTheta), Math.abs(step.dPhi)) > KEY_ORBIT * 1.5;
      // Left turns the model left, so the camera goes the other way round.
      this.animateToState(target, radius, theta - step.dTheta, p, big ? 300 : 120);
    } else if (step.kind === "pan") {
      this.anim = null;
      const h = this.dom.clientHeight / 10;
      this.panBy(-step.dx * h, -step.dy * h);
      this.apply();
    } else {
      this.animateToState(target, THREE.MathUtils.clamp(radius * step.factor, 1e-3, 1e7), theta, phi, 120, true, roll);
    }
  }

  /** Where the camera is headed: the end of the running animation, or where it is. */
  private goal(): number[] {
    if (this.anim) return this.anim.exact ?? this.anim.to;
    return [this.theta, this.phi, this.radius, this.target.x, this.target.y, this.target.z, this.roll];
  }

  /** One frame of a released orbit: turn by the speed, then lose speed (0.88 per 60 Hz frame). */
  private tickSpin(now: number): boolean {
    const s = this.spin!;
    const dt = Math.min(Math.max(now - s.t, 0), 100);
    s.t = now;
    const pivot = this.pivot;
    this.pivot = s.about;
    this.turn(s.theta * dt, s.phi * dt);
    this.pivot = pivot;
    const k = Math.pow(INERTIA_DAMPING, dt / (1000 / 60));
    s.theta *= k;
    s.phi *= k;
    // Still moving: the frame guard and the AO treat it as the user's motion.
    this.inputAt = now;
    if (Math.hypot(s.theta, s.phi) * (1000 / 60) < INERTIA_STOP) this.spin = null;
    this.apply();
    return true;
  }

  private onContext = (e: Event) => e.preventDefault();

  private onDown = (e: PointerEvent) => {
    this.palm.notePen(e, "down");
    if (this.ignore?.(e)) return;
    // A press catches a spinning view, as a hand stops a trackball.
    this.spin = null;
    if (e.pointerType === "touch") return this.touchDown(e);
    const action = classify(this.preset, e.button, e) ?? (e.pointerType === "pen" && e.button === 0 && this.penOrbits?.(e) ? "orbit" : null);
    if (!action) return;
    this.drag = { action, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, started: false, pointerId: e.pointerId };
    safeSetCapture(this.dom, e.pointerId);
    e.preventDefault();
  };

  private onMove = (e: PointerEvent) => {
    this.palm.notePen(e, "move");
    if (e.pointerType === "touch") return this.touchMove(e);
    if (!this.drag || e.pointerId !== this.drag.pointerId) return;
    this.dragTo(e.clientX, e.clientY);
  };

  /** Moves the drag in progress to (x, y); it starts once past the slop. */
  private dragTo(x: number, y: number) {
    const d = this.drag!;
    const dx = x - d.x;
    const dy = y - d.y;
    if (!d.started) {
      // Below the slop it is still a click: the camera stays exactly where it was.
      if (Math.hypot(x - d.x0, y - d.y0) < DRAG_SLOP_PX) return;
      d.started = true;
      this.anim = null;
      this.userMoved = true;
      // Orbit about what was under the cursor when the press began, else about the target.
      if (d.action === "orbit") this.pivot = this.surfaceAt?.(this.ndc(d.x0, d.y0)) ?? this.centreOf?.() ?? this.target.clone();
    }
    d.x = x;
    d.y = y;
    this.inputAt = performance.now();
    if (d.action === "orbit") {
      const t0 = this.theta, p0 = this.phi;
      this.turn(-dx * ORBIT_PER_PX, -dy * ORBIT_PER_PX);
      this.moves.push({ t: this.inputAt, dTheta: this.theta - t0, dPhi: this.phi - p0 });
      if (this.moves.length > 12) this.moves.shift();
    } else this.panBy(dx, dy);
    this.apply();
  }

  private onUp = (e: PointerEvent) => {
    this.palm.notePen(e, "up");
    if (e.pointerType === "touch") return this.touchUp(e);
    if (this.drag) safeReleaseCapture(this.dom, e.pointerId);
    this.endDrag();
  };

  private endDrag() {
    const had = this.pivot !== null;
    const orbit = this.drag?.started && this.drag.action === "orbit";
    if (orbit && this.inertia && !prefersReducedMotion()) {
      const now = performance.now();
      const v = releaseSpeed(this.moves, now);
      if (v) this.spin = { ...v, about: this.pivot?.clone() ?? null, t: now };
    }
    this.moves = [];
    this.drag = null;
    this.pivot = null;
    // The pivot dot goes with the drag.
    if (had) this.onChange();
  }

  // One finger orbits; two pan and pinch (plan §2.6, "Touch"). Taps, double
  // taps and long presses stay with the view, which sees the same events.
  private touchDown(e: PointerEvent) {
    // Apple Pencil palm rejection: ignore resting palm while Pencil is down or just hovered,
    // while still allowing deliberate two-finger pinch/pan once a second finger lands.
    if (this.palm.isPalmTouch(e, this.touches.size + 1)) return;
    if (this.touches.size === 0) this.multiTouch = false;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    safeSetCapture(this.dom, e.pointerId);
    if (this.touches.size === 1) {
      this.drag = { action: "orbit", x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, started: false, pointerId: e.pointerId };
    } else if (this.touches.size === 2) {
      this.multiTouch = true;
      this.endDrag();
      this.anim = null;
      this.pinch = this.spread();
    }
  }

  private touchMove(e: PointerEvent) {
    const t = this.touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX;
    t.y = e.clientY;
    if (this.touches.size === 1 && this.drag) return this.dragTo(e.clientX, e.clientY);
    if (!this.pinch || this.touches.size < 2) return;
    const now = this.spread();
    this.userMoved = true;
    this.inputAt = performance.now();
    this.panBy(now.cx - this.pinch.cx, now.cy - this.pinch.cy);
    this.apply();
    // Fingers apart zoom in; the point between them stays between them.
    if (now.spread > 0 && this.pinch.spread > 0 && now.spread !== this.pinch.spread) this.zoomAt(this.ndc(now.cx, now.cy), this.pinch.spread / now.spread);
    this.pinch = now;
  }

  private touchUp(e: PointerEvent) {
    this.touches.delete(e.pointerId);
    if (this.dom.hasPointerCapture(e.pointerId)) this.dom.releasePointerCapture(e.pointerId);
    if (this.touches.size < 2) this.pinch = null;
    // Lifting one of two fingers does not turn the other into an orbit.
    if (this.touches.size === 0 || this.drag?.pointerId === e.pointerId) this.endDrag();
  }

  /** Centroid and spread of the first two touches. */
  private spread() {
    const [a, b] = [...this.touches.values()];
    return { cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, spread: Math.hypot(a.x - b.x, a.y - b.y) };
  }

  private onWheel = (e: WheelEvent) => {
    e.preventDefault();
    const now = performance.now();
    this.inputAt = now;
    // A pause starts a new gesture: count trackpad-like events afresh.
    if (now - this.lastWheel > 400) this.trackpadHits = 0;
    this.lastWheel = now;
    if (this.preset !== "trackpad" && looksLikeTrackpad(e) && ++this.trackpadHits === 3) this.onTrackpadLikely?.();
    // Lines and pages (Firefox, some mice): a line is about 16 px.
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.dom.clientHeight : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (this.preset === "trackpad" && !e.ctrlKey) {
      this.anim = null;
      this.spin = null;
      this.userMoved = true;
      // Two-finger scroll pans; with Shift it orbits.
      if (e.shiftKey) this.turn(-dx * ORBIT_PER_PX * 0.5, -dy * ORBIT_PER_PX * 0.5);
      else this.panBy(-dx, -dy);
      this.apply();
      return;
    }
    // A pinch (ctrlKey) sends small deltas; a wheel notch about 100.
    const factor = Math.exp(dy * (e.ctrlKey ? 0.01 : 0.0015));
    const w = this.wheelPivot;
    const fresh = !w || now - w.t > 300 || Math.hypot(e.clientX - w.x, e.clientY - w.y) > 2;
    const ndc = this.ndc(e.clientX, e.clientY);
    const surface = fresh ? (this.surfaceAt?.(ndc) ?? null) : w.point;
    this.wheelPivot = { x: e.clientX, y: e.clientY, t: now, point: surface };
    this.zoomAt(ndc, factor, surface);
  };

  /** Animate to a standard view, optionally re-centring on a bounding sphere. */
  animateTo(view: ViewName | null, sphere?: THREE.Sphere, ms = 300) {
    const [theta, phi] = view ? VIEWS[view] : [this.theta, this.phi];
    const target = sphere ? sphere.center : this.target;
    const radius = sphere ? fitDistance(sphere.radius) : this.radius;
    this.animateToState(target.clone(), radius, theta, phi, ms, false);
  }

  /** Animate to explicit spherical angles around a sphere (e.g. normal to a sketch plane). */
  animateToAngles(theta: number, phi: number, sphere: THREE.Sphere, ms = 300, roll = 0) {
    this.animateToState(sphere.center.clone(), fitDistance(sphere.radius), theta, phi, ms, false, roll);
  }

  /**
   * Animate to an exact camera state, or jump there when `ms` is 0 or the
   * user prefers reduced motion (plan §3.9). With `exact` (the default) it
   * lands on `theta` as given; otherwise on the same angle the short way round.
   * `roll` is the picture's turn to land on (CadNavigation.roll).
   */
  animateToState(target: THREE.Vector3, radius: number, theta: number, phi: number, ms = 300, exact = true, roll = 0) {
    this.spin = null;
    // Take the short way round.
    let t = theta;
    while (t - this.theta > Math.PI) t -= 2 * Math.PI;
    while (t - this.theta < -Math.PI) t += 2 * Math.PI;
    let r = roll;
    while (r - this.roll > Math.PI) r -= 2 * Math.PI;
    while (r - this.roll < -Math.PI) r += 2 * Math.PI;
    const end = [exact ? theta : t, phi, radius, target.x, target.y, target.z, roll];
    if (ms <= 0 || prefersReducedMotion()) {
      this.anim = null;
      this.target.copy(target);
      [this.radius, this.theta, this.phi, this.roll] = [radius, end[0], phi, roll];
      this.apply();
      return;
    }
    this.anim = {
      from: [this.theta, this.phi, this.radius, this.target.x, this.target.y, this.target.z, this.roll],
      to: [t, phi, radius, target.x, target.y, target.z, r],
      exact: end,
      t0: performance.now(),
      ms,
    };
  }

  /** Advance animations; returns true while animating. */
  tick(now: number): boolean {
    if (this.spin) return this.tickSpin(now);
    if (!this.anim) return false;
    const a = this.anim;
    const k = Math.min(1, (now - a.t0) / a.ms);
    const e = 1 - Math.pow(1 - k, 3);
    // The last step lands exactly: f + (t - f) * 1 can differ from t in the last bit.
    const v = k >= 1 ? (a.exact ?? a.to) : a.from.map((f, i) => f + (a.to[i] - f) * e);
    [this.theta, this.phi, this.radius] = v;
    this.target.set(v[3], v[4], v[5]);
    this.roll = v[6];
    if (k >= 1) this.anim = null;
    this.apply();
    return true;
  }
}
