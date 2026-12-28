import { describe, expect, it, vi } from "vitest";
import {
  SPACEMOUSE_VENDOR_IDS,
  SpaceMouseController,
  applyDominantAxis,
  decodeSpaceMouseReport,
  shapeSpaceMouseAxis,
  type HidDeviceLike,
  type HidInputReportEventLike,
  type SpaceMouseCameraDelta,
} from "./spacemouse";

function makeInt16Report(values: number[]): DataView {
  const buf = new ArrayBuffer(values.length * 2);
  const view = new DataView(buf);
  values.forEach((v, i) => view.setInt16(i * 2, v, true));
  return view;
}

function makeMockHidDevice(): HidDeviceLike & { emit(reportId: number, data: DataView): void } {
  let opened = false;
  const listeners = new Set<(ev: HidInputReportEventLike) => void>();
  return {
    vendorId: SPACEMOUSE_VENDOR_IDS[0],
    productId: 0xc635,
    productName: "SpaceMouse Compact",
    get opened() {
      return opened;
    },
    async open() {
      opened = true;
    },
    async close() {
      opened = false;
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
    emit(reportId, data) {
      for (const l of listeners) l({ reportId, data });
    },
  };
}

describe("SpaceMouse WebHID 6-DOF controller", () => {
  it("decodes separate translation (1), rotation (2), combined 12-byte (1), and button (3) reports", () => {
    const t = decodeSpaceMouseReport(1, makeInt16Report([175, -350, 70]));
    expect(t).toEqual({ kind: "translation", translation: { tx: 175, ty: -350, tz: 70 } });

    const r = decodeSpaceMouseReport(2, makeInt16Report([100, -50, 200]));
    expect(r).toEqual({ kind: "rotation", rotation: { rx: 100, ry: -50, rz: 200 } });

    const combo = decodeSpaceMouseReport(1, makeInt16Report([10, 20, 30, 40, 50, 60]));
    expect(combo.kind).toBe("combined");
    expect(combo.translation).toEqual({ tx: 10, ty: 20, tz: 30 });
    expect(combo.rotation).toEqual({ rx: 40, ry: 50, rz: 60 });

    const btnBuf = new ArrayBuffer(2);
    new DataView(btnBuf).setUint16(0, 0b0000_0101, true);
    const b = decodeSpaceMouseReport(3, new DataView(btnBuf));
    expect(b).toEqual({ kind: "buttons", buttons: 5 });
  });

  it("applies deadzone, exponential response shaping, and dominant-axis mode", () => {
    expect(shapeSpaceMouseAxis(10, { deadzone: 0.05, exponent: 2.0, maxRawValue: 350 })).toBe(0);
    const mid = shapeSpaceMouseAxis(175, { deadzone: 0.0, exponent: 2.0, maxRawValue: 350 });
    expect(mid).toBeCloseTo(0.25, 6);
    const inv = shapeSpaceMouseAxis(350, { deadzone: 0.0, exponent: 1.5, maxRawValue: 350, inverted: true });
    expect(inv).toBeCloseTo(-1, 6);

    const dom = applyDominantAxis({ tx: 0.2, ty: -0.75, tz: 0.1, rx: 0.4, ry: 0.0, rz: -0.3 });
    expect(dom).toEqual({ tx: 0, ty: -0.75, tz: 0, rx: 0, ry: 0, rz: 0 });
  });

  it("connects via WebHID, emits camera deltas and button transitions, and disconnects cleanly", async () => {
    const dev = makeMockHidDevice();
    const requestDevice = vi.fn(async () => [dev]);
    const ctrl = new SpaceMouseController({
      deadzone: 0.0,
      exponent: 1.0,
      translationScale: 2.0,
      rotationScale: 0.5,
      hid: { requestDevice },
    });

    const deltas: SpaceMouseCameraDelta[] = [];
    const btnEvents: Array<{ buttons: number; pressed: number; released: number }> = [];
    ctrl.onCameraDelta((d) => deltas.push(d));
    ctrl.onButtons((buttons, changed) => btnEvents.push({ buttons, ...changed }));

    const ok = await ctrl.connect();
    expect(ok).toBe(true);
    expect(ctrl.connected).toBe(true);
    expect(ctrl.deviceName).toBe("SpaceMouse Compact");
    expect(requestDevice).toHaveBeenCalledWith({
      filters: [{ vendorId: 0x256f }, { vendorId: 0x046d }],
    });

    // Combined 6-DOF report
    dev.emit(1, makeInt16Report([350, 0, -175, 0, 0, 350]));
    expect(deltas).toHaveLength(1);
    expect(deltas[0].panX).toBeCloseTo(2.0, 5);
    expect(deltas[0].panY).toBeCloseTo(1.0, 5);
    expect(deltas[0].yaw).toBeCloseTo(0.5, 5);

    // Enable dominant-axis mode
    ctrl.updateOptions({ dominantAxis: true });
    dev.emit(1, makeInt16Report([100, 300, 50, 0, 0, 100]));
    expect(deltas[1].panX).toBe(0);
    expect(deltas[1].dollyZ).toBeGreaterThan(0);

    // Button press then release
    const b1 = new ArrayBuffer(1);
    new DataView(b1).setUint8(0, 0b10);
    dev.emit(3, new DataView(b1));
    const b2 = new ArrayBuffer(1);
    new DataView(b2).setUint8(0, 0b00);
    dev.emit(3, new DataView(b2));
    expect(btnEvents).toEqual([
      { buttons: 2, pressed: 2, released: 0 },
      { buttons: 0, pressed: 0, released: 2 },
    ]);

    await ctrl.disconnect();
    expect(ctrl.connected).toBe(false);
    expect(ctrl.deviceName).toBeNull();
  });
});
