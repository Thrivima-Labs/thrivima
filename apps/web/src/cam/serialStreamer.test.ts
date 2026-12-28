import { describe, expect, it } from "vitest";
import {
  CncSerialStreamer,
  parseGrblStatusReport,
  parseMarlinPositionReport,
  stripGcodeLine,
  type MachineStatus,
  type SerialTransport,
  type StreamProgress,
} from "./serialStreamer";

class MockSerialTransport implements SerialTransport {
  connected = false;
  baudRate = 0;
  readonly writes: string[] = [];
  private readonly listeners = new Set<(chunk: string) => void>();

  async connect(baudRate: number): Promise<void> {
    this.connected = true;
    this.baudRate = baudRate;
  }

  async disconnect(): Promise<void> {
    this.connected = false;
  }

  async write(data: string): Promise<void> {
    this.writes.push(data);
  }

  onData(listener: (chunk: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  receive(chunk: string): void {
    for (const l of this.listeners) l(chunk);
  }
}

describe("CNC Web Serial streamer (GRBL 1.1 & Marlin)", () => {
  it("parses GRBL status reports, Marlin M114 positions, and strips G-code comments", () => {
    const grbl = parseGrblStatusReport("<Idle|MPos:12.500,-3.250,0.000|WPos:2.500,0.000,0.000|FS:800,12000>");
    expect(grbl).toEqual({
      state: "Idle",
      mpos: { x: 12.5, y: -3.25, z: 0 },
      wpos: { x: 2.5, y: 0, z: 0 },
      feedRate: 800,
      spindleRpm: 12000,
      raw: "<Idle|MPos:12.500,-3.250,0.000|WPos:2.500,0.000,0.000|FS:800,12000>",
    });

    const marlin = parseMarlinPositionReport("X:15.25 Y:-4.00 Z:2.50 E:0.00 Count X:1220 Y:-320 Z:1000");
    expect(marlin).toEqual({ x: 15.25, y: -4, z: 2.5 });

    expect(stripGcodeLine("G1 X10 Y20 (move) ; inline comment")).toBe("G1 X10 Y20");
    expect(stripGcodeLine("  ; pure comment")).toBe("");
  });

  it("sends GRBL jog, home, Z-probe, hold, resume, and soft-reset commands", async () => {
    const transport = new MockSerialTransport();
    const cnc = new CncSerialStreamer({ firmware: "grbl", transport });
    await cnc.connect(115200);

    await cnc.jog({ x: 10, y: -5, feedRate: 600 });
    await cnc.home();
    await cnc.probeZ({ maxTravelMm: 20, feedRate: 50, plateThicknessMm: 1.5 });
    await cnc.feedHold();
    await cnc.cycleResume();
    await cnc.softReset();

    expect(transport.writes).toEqual([
      "$J=G91 G21 X10 Y-5 F600\n",
      "$H\n",
      "G38.2 Z-20 F50\n",
      "G92 Z1.5\n",
      "!",
      "~",
      "\x18",
    ]);
  });

  it("sends Marlin jog, home, and position query commands", async () => {
    const transport = new MockSerialTransport();
    const cnc = new CncSerialStreamer({ firmware: "marlin", transport });
    await cnc.connect(250000);

    await cnc.jog({ z: 2.5, feedRate: 300 });
    await cnc.home(["X", "Y"]);
    await cnc.queryStatus();

    expect(transport.writes).toEqual(["G91\n", "G0 Z2.5 F300\n", "G90\n", "G28 X Y\n", "M114\n"]);

    const statuses: MachineStatus[] = [];
    cnc.onStatus((s) => statuses.push(s));
    transport.receive("X:10.00 Y:20.00 Z:5.00 E:0.00\n");
    expect(statuses[0].mpos).toEqual({ x: 10, y: 20, z: 5 });
  });

  it("streams G-code with character-counting RX buffer flow control and tracks progress", async () => {
    const transport = new MockSerialTransport();
    // Small 36-byte RX buffer to force flow-control batching
    const cnc = new CncSerialStreamer({ firmware: "grbl", rxBufferBytes: 36, transport });
    await cnc.connect();

    const progressEvents: StreamProgress[] = [];
    cnc.onProgress((p) => progressEvents.push(p));

    const program = [
      "; test program",
      "G21 G90",            // 8 bytes with \n
      "G0 X10.000 Y10.000", // 19 bytes -> total 27 <= 36 (sent immediately)
      "G1 Z-2.000 F200",    // 16 bytes -> 27+16 = 43 > 36 (must wait for ok!)
      "G1 X50.000 Y50.000", // 19 bytes
    ].join("\n");

    const promise = cnc.streamGcode(program);
    // Allow initial synchronous/microtask pump
    await Promise.resolve();
    expect(transport.writes).toEqual(["G21 G90\n", "G0 X10.000 Y10.000\n"]);

    // Acknowledge first line -> frees 8 bytes -> 19 + 16 = 35 <= 36 -> sends 3rd line!
    transport.receive("ok\n");
    await Promise.resolve();
    expect(transport.writes).toEqual(["G21 G90\n", "G0 X10.000 Y10.000\n", "G1 Z-2.000 F200\n"]);

    // Acknowledge remaining lines
    transport.receive("ok\nok\nok\n");
    const result = await promise;
    expect(result.state).toBe("completed");
    expect(result.ackedLines).toBe(4);
    expect(result.totalLines).toBe(4);
    expect(result.percent).toBe(100);
    expect(progressEvents.at(-1)?.state).toBe("completed");
  });

  it("aborts streaming immediately on GRBL error: or ALARM: responses", async () => {
    const transport = new MockSerialTransport();
    const cnc = new CncSerialStreamer({ firmware: "grbl", transport });
    await cnc.connect();

    const errors: string[] = [];
    cnc.onError((e) => errors.push(e));

    const streamPromise = cnc.streamGcode(["G0 X10", "G0 X9999"]);
    await Promise.resolve();

    transport.receive("ALARM:2\n");
    const result = await streamPromise;
    expect(result.state).toBe("error");
    expect(result.error).toBe("ALARM:2");
    expect(cnc.status.state).toBe("Alarm");
    expect(errors).toContain("ALARM:2");
  });
});
