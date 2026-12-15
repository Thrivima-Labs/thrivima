import { describe, expect, it } from "vitest";
import { fastenerInfo, isHardware } from "./hardware";

describe("fastenerInfo: the SO-101's standard hardware", () => {
  it("reads a DIN/ISO pan head screw", () => {
    expect(fastenerInfo("Pan Head Screw DIN EN ISO 7045 - M3 x 6 - H Steel 4.6 Plain")).toEqual({
      kind: "screw", size: "M3 × 6", standard: "ISO 7045", label: "M3 × 6 pan head screw",
    });
    expect(fastenerInfo("Pan Head Screw DIN EN ISO 7045 - M2.5 x 4 - H Steel 4.6 Plain")?.label).toBe("M2.5 × 4 pan head screw");
  });
  it("reads an ANSI tapping screw with an imperial size", () => {
    expect(fastenerInfo("Type I Cross Recessed Fillister Head Tapping Screw ANSI B18.6.4 1-42 x 0.1875 Type AB Steel Grade 2 Plain")).toEqual({
      kind: "screw", size: "#1-42 × 3/16″", standard: "ANSI B18.6.4", label: "#1-42 × 3/16″ fillister head tapping screw",
    });
    expect(fastenerInfo("Type I Cross Recessed Fillister Head Tapping Screw ANSI B18.6.4 0-48 x 0.1875 Type AB Steel Grade 2 Plain")?.size).toBe("#0-48 × 3/16″");
  });
  it("reads nuts by thread alone, not taking the pitch for a length", () => {
    expect(fastenerInfo("Hexagon Nut DIN 934 - M3 x 0.5 Steel 6 Plain")).toEqual({ kind: "nut", size: "M3", standard: "DIN 934", label: "M3 hex nut" });
    expect(fastenerInfo("Hexagon Nut DIN 555 - M3 Steel 6 Plain")).toEqual({ kind: "nut", size: "M3", standard: "DIN 555", label: "M3 hex nut" });
  });
  it("reads a spacer with its height from H06", () => {
    expect(fastenerInfo("hexagonal_spacer_FF_M2.5_H06_HEX5_pass_through")).toEqual({ kind: "spacer", size: "M2.5 × 6", label: "M2.5 × 6 hex spacer" });
  });
  it("leaves printed parts, servo internals and PCB parts alone", () => {
    for (const n of [
      "Base_SO101", "Upper_arm_SO101", "Under_arm_SO101", "Moving_Jaw_SO101", "Motor_holder_SO101_Base", "WaveShare_Mounting_Plate_SO101", "Wrist_Roll_Pitch_SO100",
      "MOTOR-1723_3", "SG-ZIJI_15", "XG-ZIJI_16", "ZK_122", "GE_27", "PCB-CHAZUO_92", "金属舵盘（驱动）", "金属舵盘（从动）",
      "User_Library-0603_SMD_Capacitor", "R0603", "SOT-23", "SOD323", "User_Library-QFN-16", "User_Library-sop-8", "User_Library-DG350-3,5-02P", "User_Library-TO-223_1_1",
      "X2564WV-03-N0SN", "698b116-264-211", "dc-005-5a-20", "050375033", "_2_1_2_3_4_AF0", "Extruded (2)", "Component1", "Board", "",
    ]) {
      expect(fastenerInfo(n), n).toBeNull();
    }
  });
});

describe("fastenerInfo: common naming", () => {
  it("reads metric sizes written several ways", () => {
    expect(fastenerInfo("Socket head cap screw M4x10")?.label).toBe("M4 × 10 socket head cap screw");
    expect(fastenerInfo("ISO 4762 M5 × 20")).toEqual({ kind: "screw", size: "M5 × 20", standard: "ISO 4762", label: "M5 × 20 socket head cap screw" });
    expect(fastenerInfo("DIN 912 M3 x 0.5 x 8")?.size).toBe("M3 × 8");
    expect(fastenerInfo("M3 washer DIN 125")?.label).toBe("M3 flat washer");
    expect(fastenerInfo("Heat set insert M3")?.label).toBe("M3 threaded insert");
    expect(fastenerInfo("Set screw M3 x 4")?.label).toBe("M3 × 4 set screw");
  });
  it("reads numbered and fractional imperial sizes", () => {
    expect(fastenerInfo("Button head screw #4-40 x 1/4")?.size).toBe("#4-40 × 1/4″");
    expect(fastenerInfo("Hex bolt 1/4-20 x 1")?.size).toBe("1/4″-20 × 1″");
  });
  it("reads pins and bearings only with a qualifier or designation", () => {
    expect(fastenerInfo("Dowel pin 3 x 10")?.kind).toBe("pin");
    expect(fastenerInfo("ISO 8734 3x10")?.kind).toBe("pin");
    expect(fastenerInfo("608ZZ bearing")).toMatchObject({ kind: "bearing", size: "608ZZ" });
    expect(fastenerInfo("Ball bearing 6202")?.kind).toBe("bearing");
    expect(fastenerInfo("Pin M3")).toBeNull();
    expect(fastenerInfo("Bearing")).toBeNull();
  });
  it("is conservative: a noun alone, or a noun that is not the head of the name, is not hardware", () => {
    for (const n of ["Nut", "Screw", "Pin 2", "M3 nut trap", "Screw holder", "M3 screw hole", "Bearing housing 608", "Ball bearing holder", "Hex nut bracket", "Bolt_cover_v2", "Lid screw cap", "Peanut", "Screwdriver", "Pin header 2x5", "Plate ISO 2768-m"]) {
      expect(fastenerInfo(n), n).toBeNull();
    }
  });
  it("names hardware without a size by its kind", () => {
    expect(fastenerInfo("Hex nut")).toEqual({ kind: "nut", label: "Hex nut" });
  });
});

describe("isHardware", () => {
  const screw = "Pan Head Screw DIN EN ISO 7045 - M3 x 6 - H Steel 4.6 Plain";
  it("follows the name by default", () => {
    expect(isHardware(undefined, screw)).toBe(true);
    expect(isHardware({}, "Base_SO101")).toBe(false);
  });
  it("lets the hardware property win either way", () => {
    expect(isHardware({ hardware: false }, screw)).toBe(false);
    expect(isHardware({ hardware: true }, "Base_SO101")).toBe(true);
    expect(isHardware({ hardware: "true" }, "Motor")).toBe(true);
    expect(isHardware({ hardware: null }, screw)).toBe(true);
  });
});
