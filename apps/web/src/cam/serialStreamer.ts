/**
 * GRBL 1.1 & Marlin Web Serial CNC machine controller & G-code streamer.
 *
 * Features:
 *  - Mockable `SerialTransport` interface + browser `WebSerialTransport` adapter
 *  - Jog (`$J=G91 ...` for GRBL / `G91 G0` for Marlin), Home (`$H` / `G28`),
 *    Z-probe (`G38.2`), Feed Hold (`!`), Resume (`~`), Soft Reset (`\x18`)
 *  - Character-counting RX buffer streaming protocol (128-byte GRBL buffer)
 *  - Real-time `<Idle|MPos:...>` status report, `ok`, `error:`, and `ALARM:` parsing
 */

export type CncFirmware = "grbl" | "marlin";

export type MachineState =
  | "Disconnected"
  | "Idle"
  | "Run"
  | "Hold"
  | "Jog"
  | "Alarm"
  | "Door"
  | "Check"
  | "Home"
  | "Sleep";

export interface MachinePosition {
  x: number;
  y: number;
  z: number;
}

export interface MachineStatus {
  state: MachineState;
  mpos?: MachinePosition;
  wpos?: MachinePosition;
  feedRate?: number;
  spindleRpm?: number;
  raw: string;
}

export interface StreamProgress {
  sentLines: number;
  ackedLines: number;
  totalLines: number;
  percent: number;
  currentLine: string;
  state: "idle" | "running" | "paused" | "completed" | "aborted" | "error";
  error?: string;
}

export interface JogRequest {
  x?: number;
  y?: number;
  z?: number;
  feedRate: number;
  units?: "mm" | "in";
}

export interface ProbeZRequest {
  maxTravelMm: number;
  feedRate: number;
  plateThicknessMm?: number;
}

/** Transport abstraction allowing deterministic unit tests without physical hardware. */
export interface SerialTransport {
  readonly connected: boolean;
  connect(baudRate: number): Promise<void>;
  disconnect(): Promise<void>;
  write(data: string): Promise<void>;
  onData(listener: (chunk: string) => void): () => void;
}

interface WebSerialPortLike {
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
}

interface NavigatorSerialLike {
  requestPort(): Promise<WebSerialPortLike>;
}

/** Browser Web Serial API transport implementation. */
export class WebSerialTransport implements SerialTransport {
  private port: WebSerialPortLike | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private readonly encoder = new TextEncoder();
  private readonly decoder = new TextDecoder();
  private readonly listeners = new Set<(chunk: string) => void>();
  private reading = false;
  private readonly serialApi?: NavigatorSerialLike;

  constructor(serialApi?: NavigatorSerialLike) {
    this.serialApi = serialApi;
  }

  static isSupported(serialApi?: NavigatorSerialLike): boolean {
    if (serialApi) return typeof serialApi.requestPort === "function";
    const nav = globalThis.navigator as (Navigator & { serial?: NavigatorSerialLike }) | undefined;
    return typeof nav?.serial?.requestPort === "function";
  }

  get connected(): boolean {
    return this.port !== null && this.writer !== null;
  }

  onData(listener: (chunk: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async connect(baudRate: number): Promise<void> {
    const api =
      this.serialApi ??
      (globalThis.navigator as (Navigator & { serial?: NavigatorSerialLike }) | undefined)?.serial;
    if (!api) {
      throw new Error("Web Serial API is not supported in this browser.");
    }
    const port = await api.requestPort();
    await port.open({ baudRate });
    this.port = port;
    this.writer = port.writable ? port.writable.getWriter() : null;
    if (port.readable) {
      this.reader = port.readable.getReader();
      this.reading = true;
      void this.readLoop();
    }
  }

  private async readLoop(): Promise<void> {
    while (this.reading && this.reader) {
      try {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          const text = this.decoder.decode(value, { stream: true });
          for (const cb of this.listeners) cb(text);
        }
      } catch {
        break;
      }
    }
  }

  async write(data: string): Promise<void> {
    if (!this.writer) throw new Error("Serial port is not connected.");
    await this.writer.write(this.encoder.encode(data));
  }

  async disconnect(): Promise<void> {
    this.reading = false;
    if (this.reader) {
      await this.reader.cancel().catch(() => undefined);
      this.reader.releaseLock();
      this.reader = null;
    }
    if (this.writer) {
      this.writer.releaseLock();
      this.writer = null;
    }
    if (this.port) {
      await this.port.close().catch(() => undefined);
      this.port = null;
    }
  }
}

// ------------------------------------------------------------------ parsers

const GRBL_STATES = new Set<MachineState>([
  "Idle",
  "Run",
  "Hold",
  "Jog",
  "Alarm",
  "Door",
  "Check",
  "Home",
  "Sleep",
]);

function parseTriplet(raw: string): MachinePosition | undefined {
  const parts = raw.split(",").map((s) => Number(s.trim()));
  if (parts.length < 3 || parts.some((n) => !Number.isFinite(n))) return undefined;
  return { x: parts[0], y: parts[1], z: parts[2] };
}

/** Parses a GRBL 1.1 real-time status report such as `<Idle|MPos:10.000,-5.500,0.000|FS:500,12000>`. */
export function parseGrblStatusReport(line: string): MachineStatus | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("<") || !trimmed.endsWith(">")) return null;
  const inner = trimmed.slice(1, -1);
  const fields = inner.split("|");
  if (fields.length === 0) return null;

  const baseState = fields[0].split(":")[0] as MachineState;
  const state: MachineState = GRBL_STATES.has(baseState) ? baseState : "Idle";
  const status: MachineStatus = { state, raw: trimmed };

  for (let i = 1; i < fields.length; i++) {
    const f = fields[i];
    if (f.startsWith("MPos:")) {
      const pos = parseTriplet(f.slice(5));
      if (pos) status.mpos = pos;
    } else if (f.startsWith("WPos:")) {
      const pos = parseTriplet(f.slice(5));
      if (pos) status.wpos = pos;
    } else if (f.startsWith("FS:")) {
      const [feed, spindle] = f.slice(3).split(",").map(Number);
      if (Number.isFinite(feed)) status.feedRate = feed;
      if (Number.isFinite(spindle)) status.spindleRpm = spindle;
    } else if (f.startsWith("F:")) {
      const feed = Number(f.slice(2));
      if (Number.isFinite(feed)) status.feedRate = feed;
    }
  }

  return status;
}

/** Parses a Marlin `M114` position response (`X:10.00 Y:20.50 Z:5.00 E:0.00 ...`). */
export function parseMarlinPositionReport(line: string): MachinePosition | null {
  const m = /\bX:(-?\d+(?:\.\d+)?)\s+Y:(-?\d+(?:\.\d+)?)\s+Z:(-?\d+(?:\.\d+)?)/.exec(line);
  if (!m) return null;
  return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]) };
}

/** Strips G-code `;` and `(...)` comments and trims whitespace. */
export function stripGcodeLine(line: string): string {
  return line
    .replace(/;.*$/, "")
    .replace(/\([^)]*\)/g, "")
    .trim();
}

const fmt = (n: number): string => String(Math.round(n * 1000) / 1000);

// ------------------------------------------------------------------ streamer controller

export interface CncStreamerOptions {
  firmware?: CncFirmware;
  baudRate?: number;
  /** GRBL RX serial buffer capacity in bytes (default 128). */
  rxBufferBytes?: number;
  transport?: SerialTransport;
}

interface ActiveStream {
  lines: string[];
  nextIndex: number;
  ackedLines: number;
  inFlightBytes: number[];
  paused: boolean;
  aborted: boolean;
  currentLine: string;
  resolve: (progress: StreamProgress) => void;
}

export class CncSerialStreamer {
  private readonly firmwareType: CncFirmware;
  private readonly defaultBaudRate: number;
  private readonly rxBufferBytes: number;
  private readonly transport: SerialTransport;
  private rxPartial = "";
  private machineStatus: MachineStatus = { state: "Disconnected", raw: "" };
  private activeStream: ActiveStream | null = null;
  private unsubTransport: (() => void) | null = null;

  private readonly statusListeners = new Set<(status: MachineStatus) => void>();
  private readonly progressListeners = new Set<(progress: StreamProgress) => void>();
  private readonly lineListeners = new Set<(line: string) => void>();
  private readonly errorListeners = new Set<(error: string) => void>();

  constructor(options: CncStreamerOptions = {}) {
    this.firmwareType = options.firmware ?? "grbl";
    this.defaultBaudRate = options.baudRate ?? 115200;
    this.rxBufferBytes = Math.max(32, options.rxBufferBytes ?? 128);
    this.transport = options.transport ?? new WebSerialTransport();
  }

  get firmware(): CncFirmware {
    return this.firmwareType;
  }

  get connected(): boolean {
    return this.transport.connected;
  }

  get status(): MachineStatus {
    return { ...this.machineStatus };
  }

  onStatus(cb: (status: MachineStatus) => void): () => void {
    this.statusListeners.add(cb);
    return () => this.statusListeners.delete(cb);
  }

  onProgress(cb: (progress: StreamProgress) => void): () => void {
    this.progressListeners.add(cb);
    return () => this.progressListeners.delete(cb);
  }

  onLine(cb: (line: string) => void): () => void {
    this.lineListeners.add(cb);
    return () => this.lineListeners.delete(cb);
  }

  onError(cb: (error: string) => void): () => void {
    this.errorListeners.add(cb);
    return () => this.errorListeners.delete(cb);
  }

  async connect(baudRate = this.defaultBaudRate): Promise<void> {
    if (!this.unsubTransport) {
      this.unsubTransport = this.transport.onData((chunk) => this.handleRxChunk(chunk));
    }
    await this.transport.connect(baudRate);
    this.setStatus({ state: "Idle", raw: "connected" });
  }

  async disconnect(): Promise<void> {
    if (this.activeStream) {
      this.finishStream("aborted", "Disconnected while streaming.");
    }
    if (this.unsubTransport) {
      this.unsubTransport();
      this.unsubTransport = null;
    }
    await this.transport.disconnect();
    this.rxPartial = "";
    this.setStatus({ state: "Disconnected", raw: "" });
  }

  private setStatus(next: MachineStatus): void {
    this.machineStatus = next;
    for (const cb of this.statusListeners) cb(next);
  }

  private emitError(msg: string): void {
    for (const cb of this.errorListeners) cb(msg);
  }

  private buildProgress(s: ActiveStream, state: StreamProgress["state"], error?: string): StreamProgress {
    const total = s.lines.length;
    const percent = total === 0 ? 100 : Math.round((s.ackedLines / total) * 1000) / 10;
    return {
      sentLines: s.nextIndex,
      ackedLines: s.ackedLines,
      totalLines: total,
      percent,
      currentLine: s.currentLine,
      state,
      ...(error ? { error } : {}),
    };
  }

  private emitProgress(progress: StreamProgress): void {
    for (const cb of this.progressListeners) cb(progress);
  }

  private finishStream(state: StreamProgress["state"], error?: string): void {
    const s = this.activeStream;
    if (!s) return;
    this.activeStream = null;
    const progress = this.buildProgress(s, state, error);
    this.emitProgress(progress);
    s.resolve(progress);
  }

  // ------------------------------------------------------------------ machine commands

  async sendLine(line: string): Promise<void> {
    const cleaned = line.trim();
    if (!cleaned) return;
    await this.transport.write(`${cleaned}\n`);
  }

  async jog(req: JogRequest): Promise<void> {
    const axes: string[] = [];
    if (req.x !== undefined && req.x !== 0) axes.push(`X${fmt(req.x)}`);
    if (req.y !== undefined && req.y !== 0) axes.push(`Y${fmt(req.y)}`);
    if (req.z !== undefined && req.z !== 0) axes.push(`Z${fmt(req.z)}`);
    if (axes.length === 0) return;

    const f = Math.max(1, req.feedRate);
    if (this.firmwareType === "grbl") {
      const unitCode = req.units === "in" ? "G20" : "G21";
      await this.sendLine(`$J=G91 ${unitCode} ${axes.join(" ")} F${fmt(f)}`);
    } else {
      await this.sendLine("G91");
      await this.sendLine(`G0 ${axes.join(" ")} F${fmt(f)}`);
      await this.sendLine("G90");
    }
  }

  async home(axes?: readonly ("X" | "Y" | "Z")[]): Promise<void> {
    if (this.firmwareType === "grbl") {
      await this.sendLine("$H");
    } else {
      const suffix = axes && axes.length > 0 ? ` ${axes.join(" ")}` : "";
      await this.sendLine(`G28${suffix}`);
    }
  }

  async probeZ(req: ProbeZRequest): Promise<void> {
    const travel = Math.abs(req.maxTravelMm);
    const feed = Math.max(1, req.feedRate);
    await this.sendLine(`G38.2 Z-${fmt(travel)} F${fmt(feed)}`);
    if (req.plateThicknessMm !== undefined) {
      await this.sendLine(`G92 Z${fmt(req.plateThicknessMm)}`);
    }
  }

  /** Real-time feed hold (GRBL `!` without newline; Marlin `M0`). */
  async feedHold(): Promise<void> {
    if (this.activeStream) {
      this.activeStream.paused = true;
      this.emitProgress(this.buildProgress(this.activeStream, "paused"));
    }
    if (this.firmwareType === "grbl") {
      await this.transport.write("!");
    } else {
      await this.sendLine("M0");
    }
  }

  /** Real-time cycle start / resume (GRBL `~`; Marlin `M108`). */
  async cycleResume(): Promise<void> {
    if (this.firmwareType === "grbl") {
      await this.transport.write("~");
    } else {
      await this.sendLine("M108");
    }
    if (this.activeStream && this.activeStream.paused) {
      this.activeStream.paused = false;
      this.emitProgress(this.buildProgress(this.activeStream, "running"));
      await this.pumpStream();
    }
  }

  /** Emergency soft-reset (GRBL `\x18` Ctrl-X; Marlin `M112`). Aborts any running stream. */
  async softReset(): Promise<void> {
    if (this.activeStream) {
      this.activeStream.aborted = true;
      this.finishStream("aborted", "Aborted by emergency soft-reset.");
    }
    if (this.firmwareType === "grbl") {
      await this.transport.write("\x18");
    } else {
      await this.sendLine("M112");
    }
  }

  async queryStatus(): Promise<void> {
    if (this.firmwareType === "grbl") {
      await this.transport.write("?");
    } else {
      await this.sendLine("M114");
    }
  }

  // ------------------------------------------------------------------ character-counting G-code streamer

  async streamGcode(program: string | readonly string[]): Promise<StreamProgress> {
    if (!this.connected) {
      throw new Error("Cannot stream G-code while disconnected.");
    }
    if (this.activeStream) {
      throw new Error("A G-code stream is already in progress.");
    }

    const rawLines = typeof program === "string" ? program.split(/\r?\n/) : [...program];
    const lines = rawLines.map(stripGcodeLine).filter((l) => l.length > 0);

    if (lines.length === 0) {
      const empty: StreamProgress = {
        sentLines: 0,
        ackedLines: 0,
        totalLines: 0,
        percent: 100,
        currentLine: "",
        state: "completed",
      };
      this.emitProgress(empty);
      return empty;
    }

    return new Promise<StreamProgress>((resolve) => {
      this.activeStream = {
        lines,
        nextIndex: 0,
        ackedLines: 0,
        inFlightBytes: [],
        paused: false,
        aborted: false,
        currentLine: lines[0],
        resolve,
      };
      this.emitProgress(this.buildProgress(this.activeStream, "running"));
      void this.pumpStream();
    });
  }

  private inFlightTotal(s: ActiveStream): number {
    return s.inFlightBytes.reduce((sum, n) => sum + n, 0);
  }

  private async pumpStream(): Promise<void> {
    const s = this.activeStream;
    if (!s || s.paused || s.aborted) return;

    while (this.activeStream === s && !s.paused && !s.aborted && s.nextIndex < s.lines.length) {
      const line = s.lines[s.nextIndex];
      const byteLen = line.length + 1; // including '\n'
      const used = this.inFlightTotal(s);
      // Character-counting protocol: fill up to rxBufferBytes (always allow 1 line if buffer is empty)
      if (s.inFlightBytes.length > 0 && used + byteLen > this.rxBufferBytes) {
        break;
      }
      s.inFlightBytes.push(byteLen);
      s.nextIndex++;
      s.currentLine = line;
      try {
        await this.transport.write(`${line}\n`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.emitError(msg);
        this.finishStream("error", msg);
        return;
      }
    }
  }

  private handleRxChunk(chunk: string): void {
    this.rxPartial += chunk;
    const parts = this.rxPartial.split(/\r?\n/);
    this.rxPartial = parts.pop() ?? "";
    for (const rawLine of parts) {
      const line = rawLine.trim();
      if (!line) continue;
      this.handleRxLine(line);
    }
  }

  private handleRxLine(line: string): void {
    for (const cb of this.lineListeners) cb(line);

    // GRBL status report
    if (line.startsWith("<") && line.endsWith(">")) {
      const parsed = parseGrblStatusReport(line);
      if (parsed) this.setStatus(parsed);
      return;
    }

    // Marlin M114 position report
    if (this.firmwareType === "marlin") {
      const mPos = parseMarlinPositionReport(line);
      if (mPos) {
        this.setStatus({ ...this.machineStatus, state: "Idle", mpos: mPos, raw: line });
        return;
      }
    }

    // ALARM:<code>
    if (line.startsWith("ALARM:")) {
      this.setStatus({ ...this.machineStatus, state: "Alarm", raw: line });
      this.emitError(line);
      if (this.activeStream) {
        this.finishStream("error", line);
      }
      return;
    }

    // error:<code>
    if (line.toLowerCase().startsWith("error:")) {
      this.emitError(line);
      if (this.activeStream) {
        this.finishStream("error", line);
      }
      return;
    }

    // Acknowledgement: "ok" (GRBL and Marlin)
    if (line === "ok" || line.startsWith("ok ")) {
      const s = this.activeStream;
      if (!s) return;
      if (s.inFlightBytes.length > 0) {
        s.inFlightBytes.shift();
        s.ackedLines++;
      }
      if (s.ackedLines >= s.lines.length) {
        this.finishStream("completed");
      } else {
        this.emitProgress(this.buildProgress(s, s.paused ? "paused" : "running"));
        void this.pumpStream();
      }
    }
  }
}
