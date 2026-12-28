/**
 * Assembly Free Mode — 1-click interactive grab-and-drag state machine.
 *
 * Allows a user to grab any non-grounded part instance directly in the Assembly
 * Studio viewport, project pointer rays onto a camera-aligned drag plane through
 * the initial pick point, delegate constrained mate-DOF solving to an injectable
 * `solveDrag` callback with frame throttling, and cleanly commit or cancel (undo)
 * back to the initial transforms snapshot.
 */

export type Vec3 = [number, number, number];
/** Row-major 4×4 rigid transform matching GraphiCAD's `M16`. */
export type M16 = number[];

export interface Ray3 {
  origin: Vec3;
  direction: Vec3;
}

export interface FreeModeInstance {
  id: string;
  name?: string;
  fixed: boolean;
  suppressed?: boolean;
  transform: M16;
}

export interface DragPickHit {
  instanceId: string;
  hitPoint: Vec3;
}

export interface DragSolveRequest {
  instanceId: string;
  proposedTransform: M16;
  deltaWorld: Vec3;
  initialTransforms: Record<string, M16>;
}

export interface DragSolveResult {
  transforms: Record<string, M16>;
  dof?: number;
  status?: string;
}

export interface FreeModeCallbacks {
  pickInstance(ray: Ray3): DragPickHit | null;
  getInstances(): Record<string, FreeModeInstance>;
  /** Constrained assembly solver callback (falls back to unconstrained translation if omitted). */
  solveDrag?(req: DragSolveRequest): DragSolveResult | Promise<DragSolveResult>;
  onPreviewTransforms?(transforms: Record<string, M16>): void;
  onCommit?(
    initialTransforms: Record<string, M16>,
    finalTransforms: Record<string, M16>,
    instanceId: string,
  ): void;
  onCancel?(initialTransforms: Record<string, M16>, instanceId: string): void;
}

export interface FreeModeOptions {
  /** Minimum interval in ms between `solveDrag` invocations while dragging (default 16 ms). */
  minSolveIntervalMs?: number;
  /** Minimum world translation (mm) required to consider a drag moved on commit (default 1e-4). */
  moveEpsilonMm?: number;
  /** Initial enabled state (default false). */
  enabled?: boolean;
}

export type PointerDownResult =
  | { started: true; instanceId: string; hitPoint: Vec3 }
  | { started: false; reason: "disabled" | "no_hit" | "fixed" | "suppressed" | "missing_instance"; instanceId?: string };

export type PointerMoveResult =
  | { updated: true; throttled: boolean; deltaWorld: Vec3; transforms: Record<string, M16> }
  | { updated: false; reason: "not_dragging" | "parallel_ray" };

export type PointerUpResult =
  | { committed: true; instanceId: string; transforms: Record<string, M16> }
  | { committed: false; reason: "not_dragging" | "no_motion" };

// ------------------------------------------------------------------ pure 3D geometry helpers

const dot3 = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const norm3 = (v: Vec3): Vec3 => {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 0, 1];
};

/** Intersects a 3D ray with a plane `(planePoint, planeNormal)`. Returns null if ray is parallel or behind origin. */
export function intersectRayPlane(ray: Ray3, planePoint: Vec3, planeNormal: Vec3): Vec3 | null {
  const n = norm3(planeNormal);
  const d = norm3(ray.direction);
  const denom = dot3(n, d);
  if (Math.abs(denom) < 1e-8) return null;
  const t = dot3(sub3(planePoint, ray.origin), n) / denom;
  if (t < 0) return null;
  return [ray.origin[0] + d[0] * t, ray.origin[1] + d[1] * t, ray.origin[2] + d[2] * t];
}

/** Translates a row-major 4×4 transform `m` by world delta `[dx, dy, dz]`. */
export function translateM16(m: M16, delta: Vec3): M16 {
  const out = [...m];
  out[3] += delta[0];
  out[7] += delta[1];
  out[11] += delta[2];
  return out;
}

function cloneTransformMap(map: Readonly<Record<string, M16>>): Record<string, M16> {
  const out: Record<string, M16> = {};
  for (const [id, m] of Object.entries(map)) out[id] = [...m];
  return out;
}

function transformsDiffer(a: Record<string, M16>, b: Record<string, M16>, eps: number): boolean {
  for (const id of Object.keys(b)) {
    const ma = a[id];
    const mb = b[id];
    if (!ma || !mb || ma.length !== mb.length) return true;
    for (let i = 0; i < ma.length; i++) {
      if (Math.abs(ma[i] - mb[i]) > eps) return true;
    }
  }
  return false;
}

// ------------------------------------------------------------------ state machine

interface ActiveDragSession {
  instanceId: string;
  startHitPoint: Vec3;
  dragPlaneNormal: Vec3;
  initialTransforms: Record<string, M16>;
  currentTransforms: Record<string, M16>;
  lastSolveTimeMs: number;
  lastDeltaWorld: Vec3;
  pendingRay: Ray3 | null;
  solveSeq: number;
}

export class AssemblyFreeModeController {
  private isEnabled: boolean;
  private readonly minSolveIntervalMs: number;
  private readonly moveEpsilonMm: number;
  private readonly callbacks: FreeModeCallbacks;
  private drag: ActiveDragSession | null = null;

  constructor(callbacks: FreeModeCallbacks, options: FreeModeOptions = {}) {
    this.callbacks = callbacks;
    this.isEnabled = options.enabled ?? false;
    this.minSolveIntervalMs = Math.max(0, options.minSolveIntervalMs ?? 16);
    this.moveEpsilonMm = Math.max(0, options.moveEpsilonMm ?? 1e-4);
  }

  get enabled(): boolean {
    return this.isEnabled;
  }

  get state(): "idle" | "dragging" {
    return this.drag ? "dragging" : "idle";
  }

  get draggedInstanceId(): string | null {
    return this.drag?.instanceId ?? null;
  }

  setEnabled(on: boolean): void {
    if (!on && this.drag) {
      this.cancel();
    }
    this.isEnabled = on;
  }

  toggle(): boolean {
    this.setEnabled(!this.isEnabled);
    return this.isEnabled;
  }

  pointerDown(ray: Ray3, cameraForward: Vec3): PointerDownResult {
    if (!this.isEnabled) {
      return { started: false, reason: "disabled" };
    }
    const hit = this.callbacks.pickInstance(ray);
    if (!hit) {
      return { started: false, reason: "no_hit" };
    }
    const instances = this.callbacks.getInstances();
    const inst = instances[hit.instanceId];
    if (!inst) {
      return { started: false, reason: "missing_instance", instanceId: hit.instanceId };
    }
    if (inst.fixed) {
      return { started: false, reason: "fixed", instanceId: hit.instanceId };
    }
    if (inst.suppressed) {
      return { started: false, reason: "suppressed", instanceId: hit.instanceId };
    }

    const snapshot: Record<string, M16> = {};
    for (const [id, item] of Object.entries(instances)) {
      snapshot[id] = [...item.transform];
    }

    this.drag = {
      instanceId: hit.instanceId,
      startHitPoint: [...hit.hitPoint],
      dragPlaneNormal: norm3(cameraForward),
      initialTransforms: snapshot,
      currentTransforms: cloneTransformMap(snapshot),
      lastSolveTimeMs: -Infinity,
      lastDeltaWorld: [0, 0, 0],
      pendingRay: null,
      solveSeq: 0,
    };

    return { started: true, instanceId: hit.instanceId, hitPoint: [...hit.hitPoint] };
  }

  async pointerMove(ray: Ray3, nowMs = Date.now()): Promise<PointerMoveResult> {
    const session = this.drag;
    if (!session) {
      return { updated: false, reason: "not_dragging" };
    }

    const pt = intersectRayPlane(ray, session.startHitPoint, session.dragPlaneNormal);
    if (!pt) {
      return { updated: false, reason: "parallel_ray" };
    }

    const deltaWorld = sub3(pt, session.startHitPoint);
    session.lastDeltaWorld = deltaWorld;

    if (nowMs - session.lastSolveTimeMs < this.minSolveIntervalMs) {
      session.pendingRay = ray;
      return {
        updated: true,
        throttled: true,
        deltaWorld,
        transforms: cloneTransformMap(session.currentTransforms),
      };
    }

    session.pendingRay = null;
    session.lastSolveTimeMs = nowMs;
    await this.applyDragDelta(session, deltaWorld);

    return {
      updated: true,
      throttled: false,
      deltaWorld,
      transforms: cloneTransformMap(session.currentTransforms),
    };
  }

  private async applyDragDelta(session: ActiveDragSession, deltaWorld: Vec3): Promise<void> {
    const baseTransform = session.initialTransforms[session.instanceId];
    const proposedTransform = translateM16(baseTransform, deltaWorld);
    const seq = ++session.solveSeq;

    let nextTransforms: Record<string, M16>;
    if (this.callbacks.solveDrag) {
      const solved = await this.callbacks.solveDrag({
        instanceId: session.instanceId,
        proposedTransform,
        deltaWorld,
        initialTransforms: cloneTransformMap(session.initialTransforms),
      });
      // Ignore stale out-of-order async solves if cancelled or superseded
      if (this.drag !== session || session.solveSeq !== seq) return;
      nextTransforms = {
        ...cloneTransformMap(session.initialTransforms),
        ...cloneTransformMap(solved.transforms),
      };
    } else {
      nextTransforms = cloneTransformMap(session.initialTransforms);
      nextTransforms[session.instanceId] = proposedTransform;
    }

    session.currentTransforms = nextTransforms;
    this.callbacks.onPreviewTransforms?.(cloneTransformMap(nextTransforms));
  }

  async pointerUp(): Promise<PointerUpResult> {
    const session = this.drag;
    if (!session) {
      return { committed: false, reason: "not_dragging" };
    }

    // Flush the latest throttled pointer ray before committing
    if (session.pendingRay) {
      const pt = intersectRayPlane(session.pendingRay, session.startHitPoint, session.dragPlaneNormal);
      if (pt) {
        const deltaWorld = sub3(pt, session.startHitPoint);
        await this.applyDragDelta(session, deltaWorld);
      }
    }

    this.drag = null;
    const moved = transformsDiffer(session.initialTransforms, session.currentTransforms, this.moveEpsilonMm);
    if (!moved) {
      return { committed: false, reason: "no_motion" };
    }

    const initialCopy = cloneTransformMap(session.initialTransforms);
    const finalCopy = cloneTransformMap(session.currentTransforms);
    this.callbacks.onCommit?.(initialCopy, finalCopy, session.instanceId);
    return { committed: true, instanceId: session.instanceId, transforms: finalCopy };
  }

  cancel(): boolean {
    const session = this.drag;
    if (!session) return false;
    this.drag = null;
    const restored = cloneTransformMap(session.initialTransforms);
    this.callbacks.onPreviewTransforms?.(restored);
    this.callbacks.onCancel?.(restored, session.instanceId);
    return true;
  }
}
