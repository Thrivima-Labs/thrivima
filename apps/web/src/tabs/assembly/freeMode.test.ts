import { describe, expect, it, vi } from "vitest";
import {
  AssemblyFreeModeController,
  intersectRayPlane,
  type FreeModeInstance,
  type M16,
  type Ray3,
} from "./freeMode";

const ident = (tx = 0, ty = 0, tz = 0): M16 => [
  1, 0, 0, tx,
  0, 1, 0, ty,
  0, 0, 1, tz,
  0, 0, 0, 1,
];

describe("AssemblyFreeModeController", () => {
  it("intersects pointer rays cleanly with the camera drag plane", () => {
    const hit = intersectRayPlane(
      { origin: [10, 20, 100], direction: [0, 0, -1] },
      [0, 0, 5],
      [0, 0, 1],
    );
    expect(hit).toEqual([10, 20, 5]);

    const parallel = intersectRayPlane(
      { origin: [0, 0, 10], direction: [1, 0, 0] },
      [0, 0, 0],
      [0, 0, 1],
    );
    expect(parallel).toBeNull();
  });

  it("refuses dragging grounded/fixed instances and respects toggle state", () => {
    const instances: Record<string, FreeModeInstance> = {
      base: { id: "base", fixed: true, transform: ident(0, 0, 0) },
      slider: { id: "slider", fixed: false, transform: ident(10, 0, 0) },
    };
    let hitTarget = "base";
    const ctrl = new AssemblyFreeModeController({
      pickInstance: () => ({ instanceId: hitTarget, hitPoint: [0, 0, 0] }),
      getInstances: () => instances,
    });

    const ray: Ray3 = { origin: [0, 0, 50], direction: [0, 0, -1] };
    // Disabled initially
    expect(ctrl.pointerDown(ray, [0, 0, -1])).toEqual({ started: false, reason: "disabled" });

    // Enable Free Mode -> fixed part refused
    expect(ctrl.toggle()).toBe(true);
    expect(ctrl.pointerDown(ray, [0, 0, -1])).toEqual({
      started: false,
      reason: "fixed",
      instanceId: "base",
    });

    // Movable part starts drag
    hitTarget = "slider";
    const started = ctrl.pointerDown(ray, [0, 0, -1]);
    expect(started.started).toBe(true);
    expect(ctrl.state).toBe("dragging");
  });

  it("delegates constrained mate-DOF solving with throttling, flushes pending move, and commits", async () => {
    const instances: Record<string, FreeModeInstance> = {
      slider: { id: "slider", fixed: false, transform: ident(0, 0, 0) },
    };
    const previews: Record<string, M16>[] = [];
    const commits: Array<{ initial: Record<string, M16>; final: Record<string, M16>; id: string }> = [];

    // Slider mate constrains motion purely along X axis (ignores Y/Z drag)
    const solveDrag = vi.fn((req: { instanceId: string; deltaWorld: [number, number, number] }) => ({
      transforms: {
        [req.instanceId]: ident(req.deltaWorld[0], 0, 0),
      },
      dof: 1,
      status: "under_constrained",
    }));

    const ctrl = new AssemblyFreeModeController(
      {
        pickInstance: () => ({ instanceId: "slider", hitPoint: [0, 0, 0] }),
        getInstances: () => instances,
        solveDrag,
        onPreviewTransforms: (t) => previews.push(t),
        onCommit: (initial, final, id) => commits.push({ initial, final, id }),
      },
      { enabled: true, minSolveIntervalMs: 20 },
    );

    ctrl.pointerDown({ origin: [0, 0, 50], direction: [0, 0, -1] }, [0, 0, -1]);

    // First move executes immediately
    const m1 = await ctrl.pointerMove({ origin: [15, 30, 50], direction: [0, 0, -1] }, 100);
    expect(m1.updated && !m1.throttled).toBe(true);
    expect(solveDrag).toHaveBeenCalledTimes(1);
    expect(previews.at(-1)?.slider[3]).toBe(15);
    expect(previews.at(-1)?.slider[7]).toBe(0); // constrained by slider mate!

    // Second move 5ms later is throttled and queued as pendingRay
    const m2 = await ctrl.pointerMove({ origin: [25, 40, 50], direction: [0, 0, -1] }, 105);
    expect(m2.updated && m2.throttled).toBe(true);
    expect(solveDrag).toHaveBeenCalledTimes(1);

    // pointerUp flushes the pending ray and commits final transform
    const up = await ctrl.pointerUp();
    expect(up.committed).toBe(true);
    expect(solveDrag).toHaveBeenCalledTimes(2);
    expect(commits).toHaveLength(1);
    expect(commits[0].initial.slider[3]).toBe(0);
    expect(commits[0].final.slider[3]).toBe(25);
    expect(ctrl.state).toBe("idle");
  });

  it("restores exact initial transforms cleanly when cancelled", async () => {
    const instances: Record<string, FreeModeInstance> = {
      arm: { id: "arm", fixed: false, transform: ident(5, 10, 0) },
    };
    const previews: Record<string, M16>[] = [];
    const onCancel = vi.fn();

    const ctrl = new AssemblyFreeModeController(
      {
        pickInstance: () => ({ instanceId: "arm", hitPoint: [5, 10, 0] }),
        getInstances: () => instances,
        onPreviewTransforms: (t) => previews.push(t),
        onCancel,
      },
      { enabled: true, minSolveIntervalMs: 0 },
    );

    ctrl.pointerDown({ origin: [5, 10, 50], direction: [0, 0, -1] }, [0, 0, -1]);
    await ctrl.pointerMove({ origin: [35, 50, 50], direction: [0, 0, -1] }, 10);
    expect(previews.at(-1)?.arm[3]).toBe(35);

    expect(ctrl.cancel()).toBe(true);
    expect(ctrl.state).toBe("idle");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(previews.at(-1)?.arm[3]).toBe(5);
    expect(previews.at(-1)?.arm[7]).toBe(10);
  });
});
