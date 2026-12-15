import * as THREE from "three";
import { describe, expect, it } from "vitest";
import {
  anglesForPlane, CadNavigation, cameraQuaternion, clampZoomFactor, classify, clipPlanes, DRAG_SLOP_PX, fitDistance, FOV_DEG, keyStep, looksLikeTrackpad,
  NAV_PRESETS, orbitDirection, orbitTargetAbout, shortestTurn, VIEWS, worldPerPixelAt, zoomTargetAbout,
} from "./navigation";

/** A navigation over a 800x600 element that ignores events. */
function nav(camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = new THREE.PerspectiveCamera(FOV_DEG, 800 / 600)) {
  const dom = { clientWidth: 800, clientHeight: 600, addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement;
  return { n: new CadNavigation(camera, dom, () => undefined), camera };
}

/** Screen position (px, y down) of a world point. */
function screen(camera: THREE.Camera, p: THREE.Vector3Tuple) {
  camera.updateMatrixWorld();
  const v = new THREE.Vector3(...p).project(camera);
  return { x: ((v.x + 1) / 2) * 800, y: ((1 - v.y) / 2) * 600 };
}

describe("clipPlanes", () => {
  it("follows the plan's formula", () => {
    expect(clipPlanes(1000, 50)).toEqual({ near: 900, far: 4100 });
    expect(clipPlanes(100, 50)).toEqual({ near: 0.1, far: 500 });
    expect(clipPlanes(0.001, 0)).toEqual({ near: 0.01, far: 0.02 });
  });
  it("never clips the content sphere, at any scale or distance", () => {
    for (const R of [0.05, 1, 40, 2000, 1e5]) {
      for (const k of [0, 0.5, 1, 4.25, 30, 1000]) {
        const dist = R * k;
        const { near, far } = clipPlanes(dist, R);
        // The nearest content is dist - R away (or the camera is inside it), the farthest dist + R.
        expect(near).toBeLessThanOrEqual(Math.max(dist - R, near));
        if (dist > R) expect(near).toBeLessThan(dist - R);
        expect(far).toBeGreaterThan(dist + R);
        expect(near).toBeGreaterThanOrEqual(0.01);
      }
    }
  });
  it("keeps depth precision when far from a small part (no z-fighting)", () => {
    // The old rule (near = dist/1000, far = dist*1000) gave a ratio of 1e6.
    const { near, far } = clipPlanes(fitDistance(50), 50);
    expect(far / near).toBeLessThan(10);
  });
});

describe("FOV 30 framing", () => {
  it("fits a sphere to the view height with a margin", () => {
    expect(fitDistance(100)).toBeCloseTo((100 / Math.sin(THREE.MathUtils.degToRad(15))) * 1.1, 6);
    expect(worldPerPixelAt(1000, 600)).toBeCloseTo((2 * 1000 * Math.tan(THREE.MathUtils.degToRad(15))) / 600, 9);
  });
  it("shows the same height at the target in orthographic projection", () => {
    const { n, camera } = nav(new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 10));
    n.radius = 500;
    n.apply();
    const o = camera as THREE.OrthographicCamera;
    expect(o.top - o.bottom).toBeCloseTo(2 * 500 * Math.tan(THREE.MathUtils.degToRad(15)), 6);
  });
});

describe("anglesForPlane", () => {
  it("looks down on the Top plane with +X to the right and +Y up (PS-1, SK-2)", () => {
    const a = anglesForPlane([0, 0, 1], [0, 1, 0]);
    expect(a.theta).toBeCloseTo(VIEWS.top[0]);
    const { n, camera } = nav();
    n.animateToState(new THREE.Vector3(), 200, a.theta, a.phi, 0);
    const o = screen(camera, [0, 0, 0]);
    const x = screen(camera, [10, 0, 0]);
    const y = screen(camera, [0, 10, 0]);
    expect(x.x - o.x).toBeGreaterThan(5);
    expect(Math.abs(x.y - o.y)).toBeLessThan(0.5);
    expect(o.y - y.y).toBeGreaterThan(5);
  });
  it("puts the given up direction up on screen for planes facing +Z or -Z", () => {
    for (const [normal, up] of [
      [[0, 0, 1], [1, 0, 0]],
      [[0, 0, 1], [0, -1, 0]],
      [[0, 0, -1], [0, 1, 0]],
      [[0, 0, -1], [-1, 0, 0]],
    ] as [THREE.Vector3Tuple, THREE.Vector3Tuple][]) {
      const a = anglesForPlane(normal, up);
      const { n, camera } = nav();
      n.animateToState(new THREE.Vector3(), 200, a.theta, a.phi, 0);
      const o = screen(camera, [0, 0, 0]);
      const u = screen(camera, up.map((v) => v * 10) as THREE.Vector3Tuple);
      expect(o.y - u.y, `up ${up} on normal ${normal}`).toBeGreaterThan(5);
      expect(Math.abs(u.x - o.x)).toBeLessThan(0.5);
    }
  });
  it("matches the standard views for the principal planes and keeps Z up on tilted ones", () => {
    const front = anglesForPlane([0, -1, 0], [0, 0, 1]);
    expect([front.theta, front.phi]).toEqual([VIEWS.front[0], VIEWS.front[1]]);
    const right = anglesForPlane([1, 0, 0], [0, 0, 1]);
    expect([right.theta, right.phi]).toEqual([VIEWS.right[0], VIEWS.right[1]]);
    const tilted = anglesForPlane([1, 1, 1], [0, 0, 1]);
    expect(tilted.theta).toBeCloseTo(Math.PI / 4);
    expect(tilted.phi).toBeCloseTo(Math.acos(1 / Math.sqrt(3)));
  });
});

describe("camera state", () => {
  it("lands exactly on the state set, animated or not (REN-9)", () => {
    const { n } = nav();
    const target = new THREE.Vector3(0.1, 0.2, 0.3);
    // Far from the current angle, so the animation unwraps theta on the way.
    const theta = 3 * Math.PI + 0.123456789;
    n.animateToState(target, 123.456, theta, 1.1, 260);
    expect(n.tick(performance.now() + 10_000)).toBe(true);
    expect([n.target.x, n.target.y, n.target.z, n.radius, n.theta, n.phi]).toEqual([0.1, 0.2, 0.3, 123.456, theta, 1.1]);
    expect(n.tick(performance.now() + 20_000)).toBe(false);
  });
  it("jumps exactly without animation", () => {
    const { n } = nav();
    n.animateToState(new THREE.Vector3(1 / 3, 2 / 3, 1), 7 / 3, -2.5, 0.7, 0);
    expect([n.target.x, n.target.y, n.target.z, n.radius, n.theta, n.phi]).toEqual([1 / 3, 2 / 3, 1, 7 / 3, -2.5, 0.7]);
  });
  it("updates the clip planes from the content sphere without moving the camera", () => {
    let changes = 0;
    const camera = new THREE.PerspectiveCamera(FOV_DEG, 4 / 3);
    const dom = { clientWidth: 800, clientHeight: 600, addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement;
    const n = new CadNavigation(camera, dom, () => changes++);
    n.radius = 1000;
    n.apply();
    const before = changes;
    n.setClipSphere(new THREE.Sphere(new THREE.Vector3(), 50));
    expect(changes).toBe(before);
    expect(camera.near).toBeCloseTo(900);
    expect(camera.far).toBeCloseTo(4100);
  });
});

describe("clicks never move the camera (plan §2.1, UX-B)", () => {
  /** A navigation whose element dispatches the events the test sends. */
  function live() {
    const on = new Map<string, (e: unknown) => void>();
    const dom = {
      clientWidth: 800, clientHeight: 600,
      addEventListener: (t: string, f: (e: unknown) => void) => on.set(t, f),
      removeEventListener: (t: string) => on.delete(t),
      setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => true,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    } as unknown as HTMLElement;
    const n = new CadNavigation(new THREE.PerspectiveCamera(FOV_DEG, 800 / 600), dom, () => undefined);
    const send = (type: string, x: number, y: number, button = 2) =>
      on.get(type)?.({ button, clientX: x, clientY: y, pointerId: 1, shiftKey: false, ctrlKey: false, metaKey: false, preventDefault() {} });
    return { n, send };
  }
  const state = (n: CadNavigation) => [n.theta, n.phi, n.radius, n.target.x, n.target.y, n.target.z];

  it("leaves the view exactly as it was after a right click that wobbles less than the slop", () => {
    const { n, send } = live();
    const before = state(n);
    send("pointerdown", 400, 300);
    send("pointermove", 402, 301);
    send("pointermove", 398, 302);
    send("pointerup", 401, 302);
    expect(state(n)).toEqual(before);
    expect(n.userMoved).toBe(false);
    expect(n.isDragging).toBe(false);
  });
  it("orbits once the right drag passes the slop, and the camera is then the user's", () => {
    const { n, send } = live();
    const theta = n.theta;
    send("pointerdown", 400, 300);
    send("pointermove", 400 + DRAG_SLOP_PX + 1, 300);
    expect(n.isDragging).toBe(true);
    send("pointermove", 440, 300);
    send("pointerup", 440, 300);
    expect(n.theta).not.toBe(theta);
    expect(n.userMoved).toBe(true);
  });
});

/** A navigation whose element dispatches the events a test sends, with every pointer field filled in. */
function rig(opts: { camera?: THREE.PerspectiveCamera | THREE.OrthographicCamera } = {}) {
  const on = new Map<string, (e: unknown) => void>();
  const dom = {
    clientWidth: 800, clientHeight: 600,
    addEventListener: (t: string, f: (e: unknown) => void) => on.set(t, f),
    removeEventListener: (t: string) => on.delete(t),
    setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => true,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
  } as unknown as HTMLElement;
  const camera = opts.camera ?? new THREE.PerspectiveCamera(FOV_DEG, 800 / 600);
  const n = new CadNavigation(camera, dom, () => undefined);
  const base = { shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, pointerType: "mouse", pointerId: 1, button: 0 };
  const send = (type: string, x: number, y: number, more: Record<string, unknown> = {}) =>
    on.get(type)?.({ ...base, clientX: x, clientY: y, preventDefault() {}, ...more });
  const wheel = (x: number, y: number, more: Record<string, unknown>) =>
    on.get("wheel")?.({ deltaMode: 0, deltaX: 0, deltaY: 0, ctrlKey: false, shiftKey: false, clientX: x, clientY: y, preventDefault() {}, ...more });
  return { n, camera, send, wheel };
}

describe("presets and fallbacks (plan §2.6)", () => {
  const none = { shiftKey: false, ctrlKey: false, metaKey: false, altKey: false };
  it("Alt+left-drag orbits and Alt+Shift+left-drag pans in every preset", () => {
    for (const p of NAV_PRESETS) {
      expect(classify(p.id, 0, { ...none, altKey: true }), p.id).toBe("orbit");
      expect(classify(p.id, 0, { ...none, altKey: true, shiftKey: true }), p.id).toBe("pan");
      expect(classify(p.id, 0, none), `${p.id}: a plain left press selects`).toBeNull();
    }
  });
  it("offers a trackpad preset", () => {
    expect(NAV_PRESETS.map((p) => p.id)).toContain("trackpad");
  });
});

describe("orbit about the point under the cursor (plan §3.9)", () => {
  it("keeps the pivot where it is on screen while everything turns about it", () => {
    const { n, camera, send } = rig();
    n.radius = 300;
    n.apply();
    const pivot = new THREE.Vector3(40, -20, 10);
    n.surfaceAt = () => pivot.clone();
    const before = screen(camera, pivot.toArray());
    const theta = n.theta;
    send("pointerdown", 500, 250, { button: 2 });
    send("pointermove", 520, 260, { button: 2 });
    expect(n.pivot?.toArray()).toEqual(pivot.toArray());
    send("pointermove", 600, 300, { button: 2 });
    expect(n.theta).not.toBe(theta);
    // A rigid turn about the pivot keeps it in the same place in the camera's frame, so on screen.
    const after = screen(camera, pivot.toArray());
    expect(Math.abs(after.x - before.x)).toBeLessThan(1e-6);
    expect(Math.abs(after.y - before.y)).toBeLessThan(1e-6);
    send("pointerup", 600, 300, { button: 2 });
    expect(n.pivot).toBeNull();
  });
  it("turns the target rigidly about the pivot", () => {
    const pivot = new THREE.Vector3(10, 5, 2);
    const target = new THREE.Vector3(0, 0, 0);
    const t = orbitTargetAbout(target, pivot, -0.7, 1.0, -0.2, 0.6);
    expect(t.distanceTo(pivot)).toBeCloseTo(target.distanceTo(pivot), 9);
    // No turn, no change.
    expect(orbitTargetAbout(target, pivot, 0.3, 0.9, 0.3, 0.9).distanceTo(target)).toBeLessThan(1e-12);
    // The camera position, turned the same way, keeps its place relative to the pivot.
    const cam0 = target.clone().addScaledVector(orbitDirection(-0.7, 1.0), 100);
    const cam1 = t.clone().addScaledVector(orbitDirection(-0.2, 0.6), 100);
    expect(cam1.distanceTo(pivot)).toBeCloseTo(cam0.distanceTo(pivot), 9);
  });
  it("pivots on the target over empty space", () => {
    const { n, send } = rig();
    n.surfaceAt = () => null;
    const target = n.target.clone();
    send("pointerdown", 400, 300, { button: 2 });
    send("pointermove", 450, 330, { button: 2 });
    expect(n.target.distanceTo(target)).toBeLessThan(1e-9);
  });
});

describe("zoom to the surface under the cursor (plan §3.9)", () => {
  it("scales about the hit point and stops short of the surface", () => {
    expect(clampZoomFactor(0.5, 100, 0.5)).toBe(0.5);
    expect(clampZoomFactor(0.5, 0.8, 0.5)).toBeCloseTo(0.625);
    expect(clampZoomFactor(0.5, 0.4, 0.5)).toBe(1);
    expect(clampZoomFactor(2, 0.4, 0.5)).toBe(2);
    const t = zoomTargetAbout(new THREE.Vector3(10, 0, 0), new THREE.Vector3(0, 0, 0), 0.5);
    expect(t.toArray()).toEqual([5, 0, 0]);
  });
  it("keeps the surface point under the cursor and never passes through it", () => {
    const { n, camera, wheel } = rig();
    n.radius = 200;
    n.apply();
    // A surface 30 mm in front of the target, along the view.
    const toCam = camera.position.clone().sub(n.target).normalize();
    const hit = n.target.clone().addScaledVector(toCam, 30).add(new THREE.Vector3(5, -3, 2));
    n.surfaceAt = () => hit.clone();
    const at = screen(camera, hit.toArray());
    for (let i = 0; i < 400; i++) wheel(at.x, at.y, { deltaY: -100 });
    const after = screen(camera, hit.toArray());
    expect(Math.abs(after.x - at.x)).toBeLessThan(0.5);
    expect(Math.abs(after.y - at.y)).toBeLessThan(0.5);
    expect(camera.position.distanceTo(hit)).toBeGreaterThanOrEqual(0.5 - 1e-6);
    // The hit is still in front of the camera.
    const fwd = new THREE.Vector3();
    camera.getWorldDirection(fwd);
    expect(hit.clone().sub(camera.position).dot(fwd)).toBeGreaterThan(0);
  });
  it("zooms toward the plane through the target over empty space", () => {
    const { n, wheel } = rig();
    n.surfaceAt = () => null;
    const r = n.radius;
    wheel(400, 300, { deltaY: -100 });
    expect(n.radius).toBeLessThan(r);
    expect(n.target.length()).toBeLessThan(1e-9);
  });
});

describe("touch (plan §2.6)", () => {
  it("one finger orbits, two fingers pan and pinch, and a pinch is never a tap", () => {
    const { n, send } = rig();
    n.surfaceAt = () => null;
    const theta = n.theta;
    send("pointerdown", 400, 300, { pointerType: "touch", pointerId: 7 });
    send("pointermove", 440, 300, { pointerType: "touch", pointerId: 7 });
    expect(n.theta).not.toBe(theta);
    send("pointerup", 440, 300, { pointerType: "touch", pointerId: 7 });
    expect(n.multiTouch).toBe(false);

    const r = n.radius;
    const target = n.target.clone();
    send("pointerdown", 350, 300, { pointerType: "touch", pointerId: 1 });
    send("pointerdown", 450, 300, { pointerType: "touch", pointerId: 2 });
    expect(n.multiTouch).toBe(true);
    expect(n.claimsPointer).toBe(true);
    // Spread apart: zoom in.
    send("pointermove", 300, 300, { pointerType: "touch", pointerId: 1 });
    send("pointermove", 500, 300, { pointerType: "touch", pointerId: 2 });
    expect(n.radius).toBeLessThan(r);
    // Both move together: pan.
    const t1 = n.target.clone();
    send("pointermove", 300, 360, { pointerType: "touch", pointerId: 1 });
    send("pointermove", 500, 360, { pointerType: "touch", pointerId: 2 });
    expect(n.target.distanceTo(t1)).toBeGreaterThan(0);
    send("pointerup", 300, 360, { pointerType: "touch", pointerId: 1 });
    send("pointerup", 500, 360, { pointerType: "touch", pointerId: 2 });
    expect(n.isDragging).toBe(false);
    expect(n.multiTouch).toBe(true);
    expect(target).toBeDefined();
  });

  it("rejects resting palm touches while Apple Pencil is pressed or hovering", () => {
    const { n, send } = rig();
    n.surfaceAt = () => null;
    const theta0 = n.theta;
    // Apple Pencil hover + press: resting palm touch must not orbit the camera.
    send("pointermove", 400, 300, { pointerType: "pen", pointerId: 99, buttons: 0 });
    send("pointerdown", 400, 300, { pointerType: "pen", pointerId: 99 });
    send("pointerdown", 200, 400, { pointerType: "touch", pointerId: 10 });
    send("pointermove", 260, 400, { pointerType: "touch", pointerId: 10 });
    expect(n.theta).toBe(theta0);
    send("pointerup", 260, 400, { pointerType: "touch", pointerId: 10 });
    send("pointerup", 400, 300, { pointerType: "pen", pointerId: 99 });
    // Right after pen lift, stray single-finger palm is still rejected.
    send("pointerdown", 200, 400, { pointerType: "touch", pointerId: 11 });
    send("pointermove", 260, 400, { pointerType: "touch", pointerId: 11 });
    expect(n.theta).toBe(theta0);
    send("pointerup", 260, 400, { pointerType: "touch", pointerId: 11 });

    // When penOrbits allows it (e.g. Component 3D view), dragging Apple Pencil smoothly orbits.
    n.penOrbits = () => true;
    send("pointerdown", 400, 300, { pointerType: "pen", pointerId: 100 });
    send("pointermove", 450, 300, { pointerType: "pen", pointerId: 100 });
    expect(n.theta).not.toBe(theta0);
    send("pointerup", 450, 300, { pointerType: "pen", pointerId: 100 });
  });
});

describe("trackpad (plan §2.6)", () => {
  it("recognises trackpad wheel events and suggests the preset once per gesture", () => {
    expect(looksLikeTrackpad({ deltaMode: 0, deltaX: 0, deltaY: 100, ctrlKey: false })).toBe(false);
    expect(looksLikeTrackpad({ deltaMode: 0, deltaX: 0, deltaY: 3.5, ctrlKey: false })).toBe(true);
    expect(looksLikeTrackpad({ deltaMode: 0, deltaX: 4, deltaY: 0, ctrlKey: false })).toBe(true);
    expect(looksLikeTrackpad({ deltaMode: 0, deltaX: 0, deltaY: 1.5, ctrlKey: true })).toBe(false);
    expect(looksLikeTrackpad({ deltaMode: 1, deltaX: 0, deltaY: 1.5, ctrlKey: false })).toBe(false);
    const { n, wheel } = rig();
    let asked = 0;
    n.onTrackpadLikely = () => asked++;
    for (let i = 0; i < 10; i++) wheel(400, 300, { deltaY: 2.5 });
    expect(asked).toBe(1);
  });
  it("pans on two-finger scroll, zooms on pinch and orbits with Shift", () => {
    const { n, wheel } = rig();
    n.preset = "trackpad";
    n.surfaceAt = () => null;
    const s0 = [n.theta, n.radius, n.target.clone()] as const;
    wheel(400, 300, { deltaX: 20, deltaY: 10 });
    expect(n.target.distanceTo(s0[2])).toBeGreaterThan(0);
    expect(n.radius).toBe(s0[1]);
    wheel(400, 300, { deltaY: -10, ctrlKey: true });
    expect(n.radius).toBeLessThan(s0[1]);
    const theta = n.theta;
    wheel(400, 300, { deltaX: 30, shiftKey: true });
    expect(n.theta).not.toBe(theta);
  });
});

describe("keyboard (plan §3.9)", () => {
  const k = (key: string, more: Partial<{ shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }> = {}) =>
    keyStep({ key, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...more });
  it("maps arrows to 15° orbits, Shift to 90°, Ctrl to pan, and + and − to zoom", () => {
    expect(k("ArrowLeft")).toEqual({ kind: "orbit", dTheta: -THREE.MathUtils.degToRad(15), dPhi: 0 });
    expect(k("ArrowUp", { shiftKey: true })).toEqual({ kind: "orbit", dTheta: 0, dPhi: -Math.PI / 2 });
    expect(k("ArrowRight", { ctrlKey: true })).toEqual({ kind: "pan", dx: 1, dy: 0 });
    expect(k("+")?.kind).toBe("zoom");
    expect(k("-")?.kind).toBe("zoom");
    expect(k("a")).toBeNull();
    expect(k("ArrowLeft", { altKey: true })).toBeNull();
  });
  it("steps from where an animation is headed, so held keys add up", () => {
    const { n } = rig();
    const theta = n.theta;
    n.keyStep({ kind: "orbit", dTheta: 0.2, dPhi: 0 });
    n.keyStep({ kind: "orbit", dTheta: 0.2, dPhi: 0 });
    n.tick(performance.now() + 10_000);
    expect(n.theta).toBeCloseTo(theta - 0.4, 9);
  });
});

describe("orbit inertia (plan §3.9, a preference)", () => {
  /** An orbit drag of 4 moves, 16 ms apart, then a release `pause` ms after the last. */
  function flick(send: ReturnType<typeof rig>["send"], clock: { t: number }, pause = 0) {
    send("pointerdown", 400, 300, { button: 2 });
    for (let k = 1; k <= 4; k++) {
      clock.t += 16;
      send("pointermove", 400 + k * 20, 300, { button: 2 });
    }
    clock.t += pause;
    send("pointerup", 480, 300, { button: 2 });
  }
  const withClock = (fn: (clock: { t: number }) => void) => {
    const clock = { t: 1000 };
    const real = performance.now;
    performance.now = () => clock.t;
    try {
      fn(clock);
    } finally {
      performance.now = real;
    }
  };

  it("is off by default: a released orbit stops where it is", () =>
    withClock((clock) => {
      const { n, send } = rig();
      flick(send, clock);
      const theta = n.theta;
      expect(n.tick(clock.t + 16)).toBe(false);
      expect(n.theta).toBe(theta);
    }));

  it("when on, a flick keeps turning the same way, slows down and stops", () =>
    withClock((clock) => {
      const { n, send } = rig();
      n.inertia = true;
      flick(send, clock);
      const t0 = n.theta;
      expect(n.animating).toBe(true);
      let t = clock.t, steps = 0, last = Infinity;
      while (n.tick((t += 1000 / 60)) && steps < 1000) {
        steps++;
        const d = Math.abs(n.theta - t0);
        expect(d).toBeLessThanOrEqual(last === Infinity ? d : d + 1);
        last = d;
      }
      // The drag turned theta down (rightward drag); the spin carries on the same way.
      expect(n.theta).toBeLessThan(t0);
      expect(steps).toBeGreaterThan(10);
      expect(steps).toBeLessThan(200);
      expect(n.animating).toBe(false);
    }));

  it("does not spin after a drag that stopped before the release, and a press catches a spin", () =>
    withClock((clock) => {
      const { n, send } = rig();
      n.inertia = true;
      flick(send, clock, 200);
      expect(n.animating).toBe(false);
      flick(send, clock);
      expect(n.animating).toBe(true);
      send("pointerdown", 400, 300, { button: 0 });
      expect(n.animating).toBe(false);
    }));
});

describe("shortestTurn: a view-cube click tilts the picture the short way", () => {
  const upOf = (v: { theta: number; phi: number; roll: number }) =>
    new THREE.Vector3(0, 1, 0).applyQuaternion(cameraQuaternion(v.theta, v.phi, v.roll)).toArray().map((x) => Math.round(x * 1000) / 1000 + 0);
  const top = { theta: VIEWS.top[0], phi: VIEWS.top[1], roll: 0 };

  it("from Top, the Top/Right edge keeps the back of the part up on screen", () => {
    const v = shortestTurn(top.theta, top.phi, top.roll, 0, Math.PI / 4);
    expect(v.theta).toBe(0);
    expect(v.phi).toBe(Math.PI / 4);
    expect(upOf(v)).toEqual([0, 1, 0]);
  });

  it("from Front, the Top/Front edge needs no roll", () => {
    const v = shortestTurn(VIEWS.front[0], VIEWS.front[1], 0, -Math.PI / 2, Math.PI / 4);
    expect(v.roll).toBe(0);
  });

  it("Top from Iso keeps +Y up on screen (theta squared, no roll)", () => {
    const v = shortestTurn(VIEWS.iso[0], VIEWS.iso[1], 0, -Math.PI / 2, 1e-4);
    expect(v.roll).toBe(0);
    expect(v.theta).toBeCloseTo(-Math.PI / 2);
  });

  it("a side face stands upright again after a rolled edge view", () => {
    const edge = shortestTurn(top.theta, top.phi, top.roll, 0, Math.PI / 4);
    const v = shortestTurn(edge.theta, edge.phi, edge.roll, 0, Math.PI / 2);
    expect(v.roll).toBe(0);
  });
});
