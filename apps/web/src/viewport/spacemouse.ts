/**
 * 3Dconnexion SpaceMouse WebHID 6-DOF viewport controller.
 *
 * Supports 3Dconnexion (VID 0x256F) and legacy Logitech (VID 0x046D) 6-DOF
 * controllers over the browser WebHID API:
 *  - Report ID 1: 6-byte translation (tx, ty, tz Int16 LE) OR 12-byte combined
 *    translation + rotation packet (SpaceMouse Wireless / Universal Receiver)
 *  - Report ID 2: 6-byte rotation (rx, ry, rz Int16 LE)
 *  - Report ID 3: button bitmask (1–4 bytes LE)
 *
 * Provides configurable deadzone, exponential response shaping, dominant-axis
 * isolation, per-axis inversion, and Three.js-ready camera delta emission.
 */

export const SPACEMOUSE_VENDOR_IDS = [0x256f, 0x046d] as const;

export const SPACEMOUSE_HID_FILTERS = [
  { vendorId: 0x256f }, // 3Dconnexion
  { vendorId: 0x046d }, // Logitech (legacy SpaceNavigator / SpacePilot)
] as const;

export type SpaceMouseAxis = "tx" | "ty" | "tz" | "rx" | "ry" | "rz";

export interface SpaceMouseAxes {
  tx: number;
  ty: number;
  tz: number;
  rx: number;
  ry: number;
  rz: number;
}

export interface SpaceMouseState extends SpaceMouseAxes {
  /** Bitmask of currently pressed hardware buttons. */
  buttons: number;
}

/**
 * Three.js-friendly incremental camera motion delta derived from a 6-DOF packet.
 * Pan/dolly are dimensionless shaped velocities scaled by `translationScale`;
 * yaw/pitch/roll are shaped angular velocities scaled by `rotationScale`.
 */
export interface SpaceMouseCameraDelta {
  panX: number;
  panY: number;
  dollyZ: number;
  yaw: number;
  pitch: number;
  roll: number;
}

export interface SpaceMouseOptions {
  /** Normalized deadzone threshold in [0, 0.5] (default 0.04). */
  deadzone?: number;
  /** Exponential response curve exponent >= 1 (default 1.6). */
  exponent?: number;
  /** When true, only the single axis with largest magnitude is emitted (default false). */
  dominantAxis?: boolean;
  /** Output multiplier for translation axes (default 1.0). */
  translationScale?: number;
  /** Output multiplier for rotation axes (default 1.0). */
  rotationScale?: number;
  /** Full-scale raw Int16 deflection reported by the sensor (default 350). */
  maxRawValue?: number;
  /** Optional per-axis sign inversion flags. */
  invert?: Partial<Record<SpaceMouseAxis, boolean>>;
  /** Optional WebHID API implementation (defaults to `navigator.hid` in browsers). */
  hid?: NavigatorHidLike;
}

/** Minimal WebHID interfaces so the controller stays strictly typed and mockable in tests. */
export interface HidInputReportEventLike {
  readonly reportId: number;
  readonly data: DataView;
}

export interface HidDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName: string;
  readonly opened: boolean;
  open(): Promise<void>;
  close(): Promise<void>;
  addEventListener(type: "inputreport", listener: (ev: HidInputReportEventLike) => void): void;
  removeEventListener(type: "inputreport", listener: (ev: HidInputReportEventLike) => void): void;
}

export interface NavigatorHidLike {
  requestDevice(options: { filters: readonly { vendorId: number }[] }): Promise<HidDeviceLike[]>;
  getDevices?(): Promise<HidDeviceLike[]>;
}

export interface DecodedSpaceMouseReport {
  kind: "translation" | "rotation" | "combined" | "buttons" | "unknown";
  translation?: { tx: number; ty: number; tz: number };
  rotation?: { rx: number; ry: number; rz: number };
  buttons?: number;
}

const ZERO_AXES: SpaceMouseAxes = { tx: 0, ty: 0, tz: 0, rx: 0, ry: 0, rz: 0 };

/** Decodes a raw 3Dconnexion WebHID input report payload. */
export function decodeSpaceMouseReport(reportId: number, data: DataView): DecodedSpaceMouseReport {
  if (reportId === 1) {
    if (data.byteLength >= 12) {
      return {
        kind: "combined",
        translation: {
          tx: data.getInt16(0, true),
          ty: data.getInt16(2, true),
          tz: data.getInt16(4, true),
        },
        rotation: {
          rx: data.getInt16(6, true),
          ry: data.getInt16(8, true),
          rz: data.getInt16(10, true),
        },
      };
    }
    if (data.byteLength >= 6) {
      return {
        kind: "translation",
        translation: {
          tx: data.getInt16(0, true),
          ty: data.getInt16(2, true),
          tz: data.getInt16(4, true),
        },
      };
    }
  } else if (reportId === 2 && data.byteLength >= 6) {
    return {
      kind: "rotation",
      rotation: {
        rx: data.getInt16(0, true),
        ry: data.getInt16(2, true),
        rz: data.getInt16(4, true),
      },
    };
  } else if (reportId === 3 && data.byteLength >= 1) {
    let buttons = 0;
    const count = Math.min(4, data.byteLength);
    for (let i = 0; i < count; i++) {
      buttons |= data.getUint8(i) << (i * 8);
    }
    return { kind: "buttons", buttons: buttons >>> 0 };
  }
  return { kind: "unknown" };
}

/** Applies normalization, deadzone rescaling, and exponential response shaping to one raw axis. */
export function shapeSpaceMouseAxis(
  raw: number,
  options: { deadzone: number; exponent: number; maxRawValue: number; inverted?: boolean },
): number {
  const maxRaw = Math.max(1, options.maxRawValue);
  const clamped = Math.max(-1, Math.min(1, raw / maxRaw));
  const abs = Math.abs(clamped);
  const dz = Math.max(0, Math.min(0.95, options.deadzone));
  if (abs <= dz) return 0;
  const rescaled = (abs - dz) / (1 - dz);
  const shaped = Math.pow(rescaled, Math.max(0.5, options.exponent));
  const signed = clamped < 0 ? -shaped : shaped;
  return options.inverted ? -signed : signed;
}

/** Keeps only the single axis with the greatest absolute value when dominant-axis mode is active. */
export function applyDominantAxis(axes: SpaceMouseAxes): SpaceMouseAxes {
  const entries: [SpaceMouseAxis, number][] = [
    ["tx", axes.tx],
    ["ty", axes.ty],
    ["tz", axes.tz],
    ["rx", axes.rx],
    ["ry", axes.ry],
    ["rz", axes.rz],
  ];
  let bestAxis: SpaceMouseAxis = "tx";
  let bestMag = 0;
  for (const [axis, val] of entries) {
    const mag = Math.abs(val);
    if (mag > bestMag) {
      bestMag = mag;
      bestAxis = axis;
    }
  }
  if (bestMag === 0) return { ...ZERO_AXES };
  return {
    tx: bestAxis === "tx" ? axes.tx : 0,
    ty: bestAxis === "ty" ? axes.ty : 0,
    tz: bestAxis === "tz" ? axes.tz : 0,
    rx: bestAxis === "rx" ? axes.rx : 0,
    ry: bestAxis === "ry" ? axes.ry : 0,
    rz: bestAxis === "rz" ? axes.rz : 0,
  };
}

/** Converts shaped SpaceMouse 6-DOF axes to Three.js camera pan/dolly/orbit deltas. */
export function axesToCameraDelta(
  axes: SpaceMouseAxes,
  scales: { translationScale: number; rotationScale: number },
): SpaceMouseCameraDelta {
  return {
    panX: axes.tx * scales.translationScale,
    panY: -axes.tz * scales.translationScale,
    dollyZ: axes.ty * scales.translationScale,
    pitch: axes.rx * scales.rotationScale,
    yaw: axes.rz * scales.rotationScale,
    roll: axes.ry * scales.rotationScale,
  };
}

type ResolvedOptions = {
  deadzone: number;
  exponent: number;
  dominantAxis: boolean;
  translationScale: number;
  rotationScale: number;
  maxRawValue: number;
  invert: Partial<Record<SpaceMouseAxis, boolean>>;
};

export class SpaceMouseController {
  private opts: ResolvedOptions;
  private hidApi: NavigatorHidLike | undefined;
  private device: HidDeviceLike | null = null;
  private rawAxes: SpaceMouseAxes = { ...ZERO_AXES };
  private currentState: SpaceMouseState = { ...ZERO_AXES, buttons: 0 };
  private readonly deltaListeners = new Set<(delta: SpaceMouseCameraDelta, state: SpaceMouseState) => void>();
  private readonly buttonListeners = new Set<(buttons: number, changed: { pressed: number; released: number }) => void>();
  private readonly boundHandler: (ev: HidInputReportEventLike) => void;

  constructor(options: SpaceMouseOptions = {}) {
    this.hidApi = options.hid;
    this.opts = {
      deadzone: options.deadzone ?? 0.04,
      exponent: options.exponent ?? 1.6,
      dominantAxis: options.dominantAxis ?? false,
      translationScale: options.translationScale ?? 1.0,
      rotationScale: options.rotationScale ?? 1.0,
      maxRawValue: options.maxRawValue ?? 350,
      invert: { ...(options.invert ?? {}) },
    };
    this.boundHandler = (ev) => this.handleInputReport(ev.reportId, ev.data);
  }

  private resolveHid(): NavigatorHidLike | undefined {
    if (this.hidApi) return this.hidApi;
    const nav = globalThis.navigator as (Navigator & { hid?: NavigatorHidLike }) | undefined;
    return nav?.hid;
  }

  static isSupported(hid?: NavigatorHidLike): boolean {
    if (hid) return typeof hid.requestDevice === "function";
    const nav = globalThis.navigator as (Navigator & { hid?: NavigatorHidLike }) | undefined;
    return typeof nav?.hid?.requestDevice === "function";
  }

  get connected(): boolean {
    return this.device !== null && this.device.opened;
  }

  get deviceName(): string | null {
    return this.device?.productName ?? null;
  }

  get state(): SpaceMouseState {
    return { ...this.currentState };
  }

  get options(): Readonly<ResolvedOptions> {
    return { ...this.opts, invert: { ...this.opts.invert } };
  }

  updateOptions(patch: Partial<Omit<SpaceMouseOptions, "hid">>): void {
    this.opts = {
      ...this.opts,
      ...patch,
      invert: patch.invert ? { ...this.opts.invert, ...patch.invert } : this.opts.invert,
    };
  }

  onCameraDelta(listener: (delta: SpaceMouseCameraDelta, state: SpaceMouseState) => void): () => void {
    this.deltaListeners.add(listener);
    return () => this.deltaListeners.delete(listener);
  }

  onButtons(listener: (buttons: number, changed: { pressed: number; released: number }) => void): () => void {
    this.buttonListeners.add(listener);
    return () => this.buttonListeners.delete(listener);
  }

  async connect(existingDevice?: HidDeviceLike): Promise<boolean> {
    let dev = existingDevice ?? null;
    if (!dev) {
      const hid = this.resolveHid();
      if (!hid) {
        throw new Error("WebHID is not supported in this browser.");
      }
      const devices = await hid.requestDevice({ filters: SPACEMOUSE_HID_FILTERS });
      dev = devices[0] ?? null;
    }
    if (!dev) return false;

    if (this.device && this.device !== dev) {
      await this.disconnect();
    }
    if (!dev.opened) {
      await dev.open();
    }
    dev.addEventListener("inputreport", this.boundHandler);
    this.device = dev;
    return true;
  }

  async disconnect(): Promise<void> {
    if (!this.device) return;
    const dev = this.device;
    this.device = null;
    dev.removeEventListener("inputreport", this.boundHandler);
    if (dev.opened) {
      await dev.close();
    }
    this.rawAxes = { ...ZERO_AXES };
    this.currentState = { ...ZERO_AXES, buttons: 0 };
  }

  /** Processes a WebHID input report and notifies camera-delta or button listeners. */
  handleInputReport(reportId: number, data: DataView): void {
    const decoded = decodeSpaceMouseReport(reportId, data);
    if (decoded.kind === "unknown") return;

    if (decoded.kind === "buttons" && decoded.buttons !== undefined) {
      const prev = this.currentState.buttons;
      const next = decoded.buttons;
      this.currentState = { ...this.currentState, buttons: next };
      if (prev !== next) {
        const pressed = (next & ~prev) >>> 0;
        const released = (prev & ~next) >>> 0;
        for (const cb of this.buttonListeners) cb(next, { pressed, released });
      }
      return;
    }

    if (decoded.translation) {
      this.rawAxes.tx = decoded.translation.tx;
      this.rawAxes.ty = decoded.translation.ty;
      this.rawAxes.tz = decoded.translation.tz;
    }
    if (decoded.rotation) {
      this.rawAxes.rx = decoded.rotation.rx;
      this.rawAxes.ry = decoded.rotation.ry;
      this.rawAxes.rz = decoded.rotation.rz;
    }

    const shapedRaw: SpaceMouseAxes = {
      tx: shapeSpaceMouseAxis(this.rawAxes.tx, {
        deadzone: this.opts.deadzone,
        exponent: this.opts.exponent,
        maxRawValue: this.opts.maxRawValue,
        inverted: this.opts.invert.tx,
      }),
      ty: shapeSpaceMouseAxis(this.rawAxes.ty, {
        deadzone: this.opts.deadzone,
        exponent: this.opts.exponent,
        maxRawValue: this.opts.maxRawValue,
        inverted: this.opts.invert.ty,
      }),
      tz: shapeSpaceMouseAxis(this.rawAxes.tz, {
        deadzone: this.opts.deadzone,
        exponent: this.opts.exponent,
        maxRawValue: this.opts.maxRawValue,
        inverted: this.opts.invert.tz,
      }),
      rx: shapeSpaceMouseAxis(this.rawAxes.rx, {
        deadzone: this.opts.deadzone,
        exponent: this.opts.exponent,
        maxRawValue: this.opts.maxRawValue,
        inverted: this.opts.invert.rx,
      }),
      ry: shapeSpaceMouseAxis(this.rawAxes.ry, {
        deadzone: this.opts.deadzone,
        exponent: this.opts.exponent,
        maxRawValue: this.opts.maxRawValue,
        inverted: this.opts.invert.ry,
      }),
      rz: shapeSpaceMouseAxis(this.rawAxes.rz, {
        deadzone: this.opts.deadzone,
        exponent: this.opts.exponent,
        maxRawValue: this.opts.maxRawValue,
        inverted: this.opts.invert.rz,
      }),
    };

    const shaped = this.opts.dominantAxis ? applyDominantAxis(shapedRaw) : shapedRaw;
    this.currentState = { ...shaped, buttons: this.currentState.buttons };
    const delta = axesToCameraDelta(shaped, {
      translationScale: this.opts.translationScale,
      rotationScale: this.opts.rotationScale,
    });
    const snapshot = { ...this.currentState };
    for (const cb of this.deltaListeners) cb(delta, snapshot);
  }
}
