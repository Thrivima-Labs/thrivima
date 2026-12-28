/**
 * Curated engineering datasheets for common off-the-shelf (COTS) mechanical,
 * electromechanical, thermal, and electronic components.
 *
 * Gives AI agents and designers verified dimensions, ISO 286 fits, dynamic and
 * static load ratings, speed/torque/electrical limits, exact mounting hole
 * coordinates, and manufacturer part numbers — linked directly to either:
 *   - Tier 1 (`tier1`): built-in parametric library (`insert_standard_part`), or
 *   - Tier 2 (`stepPartsId`): open-source `step.parts` 3D STEP catalog (`import_cots_part`).
 */

export type CotsCategory =
  | "bearing"
  | "motion"
  | "motor"
  | "electronics"
  | "thermal"
  | "connector"
  | "power"
  | "structure"
  | "power-transmission";

export interface CotsEnvelope {
  bore?: number;
  od?: number;
  width?: number;
  length?: number;
  height?: number;
  shaft_d?: number;
}

export interface CotsRatings {
  /** Dynamic radial load rating Cr (N). */
  dynamic_load_n?: number;
  /** Static radial load rating C0r (N). */
  static_load_n?: number;
  /** Grease limiting speed (RPM). */
  max_rpm?: number;
  /** Holding torque for steppers (N·m). */
  holding_torque_nm?: number;
  /** Stall torque for servos / gearmotors (N·m). */
  stall_torque_nm?: number;
  /** Nominal operating voltage (V) or [min, max] range. */
  voltage_v?: number | [number, number];
  /** Rated current per phase or nominal draw (A). */
  current_a?: number;
  /** Typical power draw (W). */
  power_w?: number;
  /** Fan airflow (CFM). */
  airflow_cfm?: number;
  /** Acoustic noise (dBA). */
  noise_dba?: number;
}

export interface CotsFits {
  shaft_fit?: string;
  housing_fit?: string;
  shaft_shoulder_mm?: number;
  housing_shoulder_mm?: number;
  clearance_mm?: number;
}

export interface CotsMounting {
  pattern: string;
  screw: string;
  /** Hole center coordinates [x, y] in mm relative to the part datum. */
  holes_mm?: [number, number][];
  /** Centering pilot boss/bore diameter in mm. */
  pilot_d_mm?: number;
  /** Recommended panel or enclosure cutout description. */
  cutout_mm?: string;
  notes?: string;
}

export interface CotsDatasheet {
  id: string;
  name: string;
  category: CotsCategory;
  standard?: string;
  aliases: string[];
  mpns: string[];
  /** Built-in parametric library family/config (Tier 1: insert_standard_part). */
  tier1?: { family: string; config: string };
  /** Verified canonical step.parts catalog id (Tier 2: import_cots_part). */
  stepPartsId?: string;
  envelope_mm: CotsEnvelope;
  mass_g?: number;
  ratings: CotsRatings;
  fits?: CotsFits;
  mounting?: CotsMounting;
  summary: string;
}

/** Deep-groove ball bearing builder (ISO 15, SKF/NSK typical 2Z shielded ratings). */
function ballBearing(
  code: string,
  bore: number,
  od: number,
  width: number,
  cr_n: number,
  c0r_n: number,
  max_rpm: number,
  mass_g: number,
  stepPartsId?: string,
  summaryExtra?: string,
): CotsDatasheet {
  const shaftShoulder = Math.round((bore + Math.min(3.5, (od - bore) * 0.25)) * 10) / 10;
  const housingShoulder = Math.round((od - Math.min(3.5, (od - bore) * 0.25)) * 10) / 10;
  return {
    id: `bearing-${code.toLowerCase()}`,
    name: `${code} Deep Groove Ball Bearing (${bore}×${od}×${width} mm)`,
    category: "bearing",
    standard: "ISO 15",
    aliases: [code, `${code}ZZ`, `${code}-2Z`, `${code}-2RS`, `${code} bearing`, `${bore}x${od}x${width}`],
    mpns: [`SKF ${code}-2Z`, `SKF ${code}-2RSH`, `NSK ${code}ZZ`],
    tier1: { family: "ball-bearing", config: code },
    ...(stepPartsId ? { stepPartsId } : {}),
    envelope_mm: { bore, od, width },
    mass_g,
    ratings: { dynamic_load_n: cr_n, static_load_n: c0r_n, max_rpm },
    fits: {
      shaft_fit: "k5 (rotating inner ring) or g6 (sliding/stationary)",
      housing_fit: "H7 (normal) or J7 (light press)",
      shaft_shoulder_mm: shaftShoulder,
      housing_shoulder_mm: housingShoulder,
    },
    summary: `ISO 15 radial ball bearing, ${bore} mm bore × ${od} mm OD × ${width} mm width. Cr=${cr_n} N, C0r=${c0r_n} N, up to ${max_rpm} RPM.${summaryExtra ? ` ${summaryExtra}` : ""}`,
  };
}

/** Linear ball bushing builder (LM-UU metric series). */
function linearBushing(
  code: string,
  bore: number,
  od: number,
  length: number,
  cr_n: number,
  c0r_n: number,
  mass_g: number,
  stepPartsId?: string,
): CotsDatasheet {
  return {
    id: `linear-${code.toLowerCase()}`,
    name: `${code} Linear Ball Bearing (${bore} mm shaft)`,
    category: "motion",
    standard: "JIS B 1512 / Metric LM-UU",
    aliases: [code, `${code} linear bearing`, `${bore}mm linear bearing`],
    mpns: [`MISUMI ${code}`, `THK ${code}`, `IKO ${code}`],
    tier1: { family: "linear-bearing", config: code },
    ...(stepPartsId ? { stepPartsId } : {}),
    envelope_mm: { bore, od, length },
    mass_g,
    ratings: { dynamic_load_n: cr_n, static_load_n: c0r_n },
    fits: {
      shaft_fit: "g6 / h6 hardened steel rod (HRC 58–64)",
      housing_fit: "H7 press/retaining-ring bore or clamped split block",
    },
    summary: `Recirculating ball bushing for Ø${bore} mm hardened linear shaft (${od} mm OD × ${length} mm long). Cr=${cr_n} N, C0r=${c0r_n} N.`,
  };
}

export const COTS_DATASHEETS: readonly CotsDatasheet[] = [
  // ---- Deep-groove ball bearings (ISO 15) ----
  ballBearing("623", 3, 10, 4, 540, 180, 50_000, 1.6, undefined, "Compact miniature bearing for 3 mm shafts and idlers."),
  ballBearing("624", 4, 13, 5, 1_300, 490, 45_000, 3.0, undefined, "Miniature 4 mm bore bearing for small pulleys and pivots."),
  ballBearing("625", 5, 16, 5, 1_140, 380, 40_000, 5.0, undefined, "Common in 3D printer V-wheels and 5 mm NEMA 17 shafts."),
  ballBearing("626", 6, 19, 6, 2_340, 950, 36_000, 8.0, undefined, "6 mm shaft bearing for compact gearboxes and rollers."),
  ballBearing("685", 5, 11, 5, 715, 280, 45_000, 1.8, undefined, "Thin-section 5 mm bore bearing where OD space is tight."),
  ballBearing("688", 8, 16, 5, 1_330, 570, 36_000, 4.0, undefined, "Thin-section 8 mm bore bearing for lightweight joints."),
  ballBearing("608", 8, 22, 7, 3_450, 1_370, 34_000, 12.0, "bearing_608zz", "Most widely available skate/robotics 8 mm shaft bearing."),
  ballBearing("6000", 10, 26, 8, 4_750, 1_960, 30_000, 19.0, undefined, "Light series 10 mm bore bearing."),
  ballBearing("6001", 12, 28, 8, 5_400, 2_360, 28_000, 22.0, "bearing_6001_zz_shielded_simple", "Light series 12 mm bore bearing."),
  ballBearing("6002", 15, 32, 9, 5_850, 2_850, 24_000, 30.0, undefined, "Light series 15 mm bore bearing."),
  ballBearing("6003", 17, 35, 10, 6_370, 3_250, 22_000, 39.0, undefined, "Light series 17 mm bore bearing."),
  ballBearing("6004", 20, 42, 12, 9_950, 5_000, 19_000, 69.0, undefined, "Light series 20 mm bore bearing."),
  ballBearing("6005", 25, 47, 12, 11_900, 6_550, 16_000, 80.0, undefined, "Light series 25 mm bore bearing."),
  ballBearing("6200", 10, 30, 9, 5_400, 2_360, 26_000, 32.0, undefined, "Medium-load 10 mm bore bearing."),
  ballBearing("6201", 12, 32, 10, 7_280, 3_100, 24_000, 37.0, "bearing_6201_2rs", "Medium-load 12 mm bore bearing."),
  ballBearing("6202", 15, 35, 11, 8_060, 3_750, 22_000, 45.0, "bearing_6202_zz_shielded_simple", "Medium-load 15 mm bore bearing."),
  ballBearing("6203", 17, 40, 12, 9_950, 4_750, 19_000, 65.0, undefined, "Medium-load 17 mm bore bearing."),
  ballBearing("6204", 20, 47, 14, 13_500, 6_550, 17_000, 106.0, undefined, "Medium-load 20 mm bore bearing."),

  // ---- Linear bushings & MGN miniature profile rails ----
  linearBushing("LM6UU", 6, 12, 19, 206, 265, 8.5),
  linearBushing("LM8UU", 8, 15, 24, 274, 392, 16, "linear_bearing_lm8uu"),
  linearBushing("LM10UU", 10, 19, 29, 372, 549, 28),
  linearBushing("LM12UU", 12, 21, 30, 510, 784, 31),
  linearBushing("LM16UU", 16, 28, 37, 774, 1_180, 69),
  {
    id: "linear-mgn9c",
    name: "MGN9C Miniature Linear Carriage & Rail",
    category: "motion",
    standard: "HIWIN MGN9",
    aliases: ["MGN9", "MGN9C", "MGN9 rail", "9mm linear rail"],
    mpns: ["HIWIN MGN9C", "HIWIN MGN9R"],
    stepPartsId: "linearslide_mgn9c",
    envelope_mm: { width: 20, length: 28.9, height: 10 },
    mass_g: 16,
    ratings: { dynamic_load_n: 1_860, static_load_n: 2_550 },
    mounting: {
      pattern: "4× M3 tapped (depth 3 mm) on 15×10 mm rectangle; rail uses M3 on 20 mm pitch",
      screw: "M3",
      holes_mm: [[-5, -7.5], [5, -7.5], [5, 7.5], [-5, 7.5]],
      notes: "Rail cross-section is 9 mm wide × 6.5 mm tall; combined rail+carriage stack height is 10 mm. Use M3×6 max in carriage.",
    },
    summary: "Compact 9 mm miniature profile linear guide (10 mm total stack height). High rigidity in small CNC/3D printer gantries.",
  },
  {
    id: "linear-mgn12c",
    name: "MGN12C Miniature Linear Carriage (Standard)",
    category: "motion",
    standard: "HIWIN MGN12",
    aliases: ["MGN12C", "MGN12 carriage", "MGN12", "12mm linear rail"],
    mpns: ["HIWIN MGN12C", "HIWIN MGN12R"],
    stepPartsId: "linearslide_mgn12c",
    envelope_mm: { width: 27, length: 34.7, height: 13 },
    mass_g: 34,
    ratings: { dynamic_load_n: 2_840, static_load_n: 3_920 },
    mounting: {
      pattern: "4× M3 tapped (depth 3.5 mm) on 20×15 mm rectangle; rail uses M3 on 25 mm pitch",
      screw: "M3",
      holes_mm: [[-7.5, -10], [7.5, -10], [7.5, 10], [-7.5, 10]],
      notes: "Rail is 12 mm wide × 8 mm tall; combined rail+carriage height is 13 mm. Fits directly onto 2020 extrusion with M3 T-nuts.",
    },
    summary: "Standard-length 12 mm profile linear carriage (27×34.7 mm, 13 mm stack height). Pairs with linearslide_mgn12_rail.",
  },
  {
    id: "linear-mgn12h",
    name: "MGN12H Miniature Linear Carriage (Long / High-Load)",
    category: "motion",
    standard: "HIWIN MGN12",
    aliases: ["MGN12H", "MGN12 long carriage", "MGN12H block"],
    mpns: ["HIWIN MGN12H", "HIWIN MGN12R"],
    stepPartsId: "linearslide_mgn12h",
    envelope_mm: { width: 27, length: 45.4, height: 13 },
    mass_g: 52,
    ratings: { dynamic_load_n: 3_720, static_load_n: 5_880 },
    mounting: {
      pattern: "4× M3 tapped (depth 3.5 mm) on 20×20 mm square; rail uses M3 on 25 mm pitch",
      screw: "M3",
      holes_mm: [[-10, -10], [10, -10], [10, 10], [-10, 10]],
      notes: "Rail is 12 mm wide × 8 mm tall; combined rail+carriage height is 13 mm. Square 20×20 mm M3 pattern.",
    },
    summary: "Extended-length high-moment MGN12H linear carriage (27×45.4 mm, 13 mm stack height, 20×20 mm M3 bolt square).",
  },
  {
    id: "linear-mgn12-rail",
    name: "MGN12 Linear Guide Rail (12×8 mm)",
    category: "motion",
    standard: "HIWIN MGN12R",
    aliases: ["MGN12 rail", "MGN12R", "12mm guide rail"],
    mpns: ["HIWIN MGN12R"],
    stepPartsId: "linearslide_mgn12_rail",
    envelope_mm: { width: 12, height: 8, length: 300 },
    ratings: { dynamic_load_n: 3_720, static_load_n: 5_880 },
    mounting: {
      pattern: "Counterbored M3 holes (Ø3.5 thru, Ø6×4.5 cbore) every 25 mm along centerline",
      screw: "M3 SHCS",
      notes: "Use ISO 4762 M3×8 socket head screws with M3 T-nuts on 2020 extrusion.",
    },
    summary: "Hardened 12×8 mm miniature linear rail for MGN12C / MGN12H carriages, 25 mm mounting hole pitch.",
  },

  // ---- Motors & Servos ----
  {
    id: "motor-nema14",
    name: "NEMA 14 Bipolar Stepper Motor (35×35×34 mm)",
    category: "motor",
    standard: "NEMA ICS 16",
    aliases: ["NEMA 14", "NEMA14", "35mm stepper"],
    mpns: ["StepperOnline 14HS13-0804S", "Moons MS14HS"],
    tier1: { family: "nema-stepper", config: "NEMA 14 34 mm" },
    envelope_mm: { width: 35.2, height: 35.2, length: 34, shaft_d: 5 },
    mass_g: 180,
    ratings: { holding_torque_nm: 0.18, voltage_v: [12, 24], current_a: 0.8, max_rpm: 1_200 },
    mounting: {
      pattern: "4× M3 tapped (depth 4.5 mm) on 26×26 mm square + Ø22 mm × 2 mm pilot boss",
      screw: "M3",
      holes_mm: [[-13, -13], [13, -13], [13, 13], [-13, 13]],
      pilot_d_mm: 22.2,
    },
    summary: "Compact 1.8° stepper (0.18 N·m, Ø5 mm shaft, 26×26 mm M3 pattern, Ø22 mm pilot).",
  },
  {
    id: "motor-nema17-40",
    name: "NEMA 17 Bipolar Stepper Motor (42×42×40 mm)",
    category: "motor",
    standard: "NEMA ICS 16",
    aliases: ["NEMA 17", "NEMA17", "42mm stepper", "17HS4401"],
    mpns: ["StepperOnline 17HS15-1504S", "USongshine 17HS4401"],
    tier1: { family: "nema-stepper", config: "NEMA 17 40 mm" },
    envelope_mm: { width: 42.3, height: 42.3, length: 40, shaft_d: 5 },
    mass_g: 280,
    ratings: { holding_torque_nm: 0.42, voltage_v: [12, 24], current_a: 1.5, max_rpm: 1_200 },
    mounting: {
      pattern: "4× M3 tapped (depth 4.5 mm) on 31×31 mm square + Ø22 mm × 2 mm pilot boss",
      screw: "M3",
      holes_mm: [[-15.5, -15.5], [15.5, -15.5], [15.5, 15.5], [-15.5, 15.5]],
      pilot_d_mm: 22.2,
      notes: "Use Ø22.2–22.5 mm pilot hole and Ø3.4 mm clearance holes on 31×31 mm square. Shaft is Ø5 mm with 4.5 mm D-flat.",
    },
    summary: "Standard 1.8° NEMA 17 stepper (0.42 N·m holding torque, Ø5 mm D-shaft, 31×31 mm M3 mount, Ø22 mm pilot).",
  },
  {
    id: "motor-nema17-48",
    name: "NEMA 17 High-Torque Stepper Motor (42×42×48 mm)",
    category: "motor",
    standard: "NEMA ICS 16",
    aliases: ["NEMA 17 48mm", "17HS19-2004S", "NEMA 17 high torque"],
    mpns: ["StepperOnline 17HS19-2004S1", "LDO-42STH48-2004AC"],
    tier1: { family: "nema-stepper", config: "NEMA 17 48 mm" },
    envelope_mm: { width: 42.3, height: 42.3, length: 48, shaft_d: 5 },
    mass_g: 390,
    ratings: { holding_torque_nm: 0.59, voltage_v: [12, 24], current_a: 2.0, max_rpm: 1_200 },
    mounting: {
      pattern: "4× M3 tapped (depth 4.5 mm) on 31×31 mm square + Ø22 mm × 2 mm pilot boss",
      screw: "M3",
      holes_mm: [[-15.5, -15.5], [15.5, -15.5], [15.5, 15.5], [-15.5, 15.5]],
      pilot_d_mm: 22.2,
    },
    summary: "High-torque 48 mm body NEMA 17 stepper (0.59 N·m, 2.0 A/phase, Ø5 mm shaft, 31×31 mm M3 mount).",
  },
  {
    id: "motor-nema23-56",
    name: "NEMA 23 Bipolar Stepper Motor (57×57×56 mm)",
    category: "motor",
    standard: "NEMA ICS 16",
    aliases: ["NEMA 23", "NEMA23", "57mm stepper", "23HS22"],
    mpns: ["StepperOnline 23HS22-2804S", "Moons 23HS"],
    tier1: { family: "nema-stepper", config: "NEMA 23 56 mm" },
    envelope_mm: { width: 57.2, height: 57.2, length: 56, shaft_d: 6.35 },
    mass_g: 700,
    ratings: { holding_torque_nm: 1.26, voltage_v: [24, 48], current_a: 2.8, max_rpm: 1_000 },
    mounting: {
      pattern: "4× Ø5.0 mm through-holes on 47.14×47.14 mm square + Ø38.1 mm × 1.6 mm pilot boss",
      screw: "M5",
      holes_mm: [[-23.57, -23.57], [23.57, -23.57], [23.57, 23.57], [-23.57, 23.57]],
      pilot_d_mm: 38.3,
    },
    summary: "CNC-grade NEMA 23 stepper (1.26 N·m, Ø6.35 mm / 1/4\" shaft, 47.14×47.14 mm M5 mount, Ø38.1 mm pilot).",
  },
  {
    id: "servo-sg90",
    name: "SG90 Micro Servo (9 g)",
    category: "motor",
    aliases: ["SG90", "9g servo", "micro servo", "MG90S"],
    mpns: ["TowerPro SG90", "TowerPro MG90S"],
    tier1: { family: "servo", config: "SG90" },
    stepPartsId: "sg90_micro_servo",
    envelope_mm: { length: 22.8, width: 12.2, height: 22.5 },
    mass_g: 9,
    ratings: { stall_torque_nm: 0.18, voltage_v: [4.8, 6.0], current_a: 0.65 },
    mounting: {
      pattern: "2× Ø2.2 mm flange holes spaced 27.5 mm apart",
      screw: "M2",
      holes_mm: [[-13.75, 0], [13.75, 0]],
      cutout_mm: "23.2 × 12.6 mm rectangular slot",
    },
    summary: "Ubiquitous 9 g micro servo (0.18 N·m @ 4.8 V, 23.2×12.6 mm panel cutout, 27.5 mm M2 ears).",
  },
  {
    id: "servo-mg996r",
    name: "MG996R Standard Metal-Gear Servo",
    category: "motor",
    aliases: ["MG996R", "MG995", "standard servo", "40x20 servo"],
    mpns: ["TowerPro MG996R", "DS3218"],
    tier1: { family: "servo", config: "MG996R" },
    envelope_mm: { length: 40.7, width: 19.7, height: 42.9 },
    mass_g: 55,
    ratings: { stall_torque_nm: 1.08, voltage_v: [4.8, 7.2], current_a: 2.5 },
    mounting: {
      pattern: "4× Ø4.4 mm flange holes on 49.5 × 10 mm pattern",
      screw: "M3 or M4",
      holes_mm: [[-24.75, -5], [24.75, -5], [24.75, 5], [-24.75, 5]],
      cutout_mm: "41.5 × 20.5 mm rectangular slot",
    },
    summary: "Standard-size metal-gear RC/robotics servo (1.08 N·m @ 6 V, 41.5×20.5 mm body cutout, 49.5×10 mm mount).",
  },
  {
    id: "servo-sts3215",
    name: "Feetech STS3215 Serial Bus Smart Servo (30 kg·cm)",
    category: "motor",
    aliases: ["STS3215", "Feetech STS3215", "SO101 servo", "SO-ARM100 servo"],
    mpns: ["Feetech STS3215-C018", "Feetech STS3215-C044"],
    tier1: { family: "servo", config: "STS3215" },
    envelope_mm: { length: 45.2, width: 24.7, height: 35.0 },
    mass_g: 55,
    ratings: { stall_torque_nm: 2.94, voltage_v: [6.0, 12.6], current_a: 2.7 },
    mounting: {
      pattern: "2× M3 tapped side holes + 4× M2.5 horn bolt circle (Ø16 mm); dual-axis rear idler",
      screw: "M3 / M2.5",
      notes: "12-bit magnetic encoder, 360° continuous or position mode, TTL half-duplex bus.",
    },
    summary: "30 kg·cm (2.94 N·m @ 12 V) magnetic-encoder serial bus robotic joint servo used in SO-100/SO-101 arms.",
  },

  // ---- Electronics & Single-Board Computers (step.parts Tier 2 STEP) ----
  {
    id: "sbc-raspberry-pi-5",
    name: "Raspberry Pi 5 Model B",
    category: "electronics",
    standard: "Raspberry Pi Form Factor",
    aliases: ["Raspberry Pi 5", "RPi 5", "Pi 5", "raspberry_pi_5"],
    mpns: ["SC1112 (8GB)", "SC1111 (4GB)"],
    stepPartsId: "raspberry_pi_5",
    envelope_mm: { length: 85, width: 56, height: 17 },
    mass_g: 46,
    ratings: { voltage_v: 5, current_a: 5, power_w: 25 },
    mounting: {
      pattern: "4× Ø2.75 mm mounting holes on 58×49 mm rectangle, inset 3.5 mm from left/bottom/top edges",
      screw: "M2.5 (Ø6 mm standoff max keepout)",
      holes_mm: [[3.5, 3.5], [61.5, 3.5], [61.5, 52.5], [3.5, 52.5]],
      cutout_mm: "Left edge: USB-C power + 2× micro-HDMI; Right edge: 2× USB3 + 2× USB2 + RJ45 Ethernet; Top: 40-pin GPIO",
      notes: "Origin at bottom-left PCB corner. Maintain ≥2.5 mm underside standoff clearance for SMD components.",
    },
    summary: "85×56 mm SBC with 58×49 mm M2.5 mounting pattern (3.5 mm edge inset), 40-pin GPIO, dual micro-HDMI, USB-C 5V/5A.",
  },
  {
    id: "sbc-raspberry-pi-4",
    name: "Raspberry Pi 4 Model B",
    category: "electronics",
    standard: "Raspberry Pi Form Factor",
    aliases: ["Raspberry Pi 4", "RPi 4", "Pi 4", "raspberry_pi_4_model_b"],
    mpns: ["SC0194 (4GB)", "SC0195 (8GB)"],
    stepPartsId: "raspberry_pi_4_model_b",
    envelope_mm: { length: 85, width: 56, height: 17 },
    mass_g: 46,
    ratings: { voltage_v: 5, current_a: 3, power_w: 15 },
    mounting: {
      pattern: "4× Ø2.75 mm holes on 58×49 mm rectangle (3.5 mm inset from left/bottom/top)",
      screw: "M2.5",
      holes_mm: [[3.5, 3.5], [61.5, 3.5], [61.5, 52.5], [3.5, 52.5]],
      cutout_mm: "USB-C power, 2× micro-HDMI, 3.5 mm audio on long edge; RJ45 + 4× USB on right edge",
    },
    summary: "85×56 mm SBC with 58×49 mm M2.5 mounting pattern and 5V/3A USB-C power.",
  },
  {
    id: "sbc-raspberry-pi-pico",
    name: "Raspberry Pi Pico / Pico W (RP2040)",
    category: "electronics",
    aliases: ["Raspberry Pi Pico", "Pi Pico", "RP2040", "raspberry_pi_pico"],
    mpns: ["SC0915", "SC0918 (Pico W)"],
    stepPartsId: "raspberry_pi_pico",
    envelope_mm: { length: 51, width: 21, height: 3.9 },
    mass_g: 4,
    ratings: { voltage_v: [1.8, 5.5], current_a: 0.3, power_w: 1.5 },
    mounting: {
      pattern: "4× Ø2.1 mm mounting holes on 47×11.4 mm rectangle",
      screw: "M2",
      holes_mm: [[2.0, 4.8], [49.0, 4.8], [49.0, 16.2], [2.0, 16.2]],
      cutout_mm: "Micro-USB port centered on short edge",
    },
    summary: "51×21 mm RP2040 microcontroller board with 47×11.4 mm M2 mounting holes and 2.54 mm castellated headers.",
  },
  {
    id: "mcu-arduino-uno",
    name: "Arduino UNO (R3 / R4 WiFi Form Factor)",
    category: "electronics",
    standard: "Arduino UNO",
    aliases: ["Arduino UNO", "Arduino UNO R3", "Arduino UNO R4", "arduino_uno_r4_wifi"],
    mpns: ["ABX00087 (UNO R4 WiFi)", "A000066 (UNO R3)"],
    stepPartsId: "arduino_uno_r4_wifi",
    envelope_mm: { length: 68.6, width: 53.3, height: 15 },
    mass_g: 25,
    ratings: { voltage_v: [6, 24], current_a: 0.5 },
    mounting: {
      pattern: "4× Ø3.2 mm asymmetric mounting holes",
      screw: "M3 (note top-left hole is very close to header — use nylon washer)",
      holes_mm: [[14.0, 2.5], [66.1, 7.6], [66.1, 35.6], [15.3, 50.8]],
      cutout_mm: "USB-C (R4) or USB-B (R3) + Ø9×11 mm barrel jack on X=0 edge",
    },
    summary: "68.6×53.3 mm Arduino UNO board with classic asymmetric 4×M3 mounting hole layout.",
  },
  {
    id: "mcu-esp32",
    name: "ESP32-C3 / Nano ESP32 Microcontroller Module",
    category: "electronics",
    aliases: ["ESP32", "ESP32-C3", "Arduino Nano ESP32", "esp32_c3_wroom_02"],
    mpns: ["ABX00083 (Arduino Nano ESP32)", "Espressif ESP32-C3-WROOM-02"],
    stepPartsId: "arduino_nano_esp32",
    envelope_mm: { length: 45, width: 18, height: 5 },
    mass_g: 5,
    ratings: { voltage_v: [5, 21], current_a: 0.5 },
    mounting: {
      pattern: "4× Ø1.65 mm corner holes on 42×15 mm or 2×15-pin 2.54 mm headers (15.24 mm row spacing)",
      screw: "M1.6 or pin header socket",
      cutout_mm: "USB-C port centered on short edge; keep metal away from PCB antenna end",
    },
    summary: "Compact Wi-Fi/BLE ESP32-S3 Nano board (45×18 mm, USB-C, 15.24 mm dual-row pin headers).",
  },
  {
    id: "display-oled-096",
    name: "0.96\" 128×64 I2C OLED Display Module (SSD1306)",
    category: "electronics",
    aliases: ["SSD1306", "0.96 OLED", "128x64 OLED", "adafruit_ssd1306"],
    mpns: ["Adafruit 326", "Generic SSD1306 0.96 I2C"],
    stepPartsId: "adafruit_ssd1306",
    envelope_mm: { length: 27.3, width: 27.8, height: 4.3 },
    mass_g: 4,
    ratings: { voltage_v: [3.3, 5.0], current_a: 0.02 },
    mounting: {
      pattern: "4× Ø2.2 mm corner holes on 23×23.5 mm",
      screw: "M2",
      cutout_mm: "Active display window 22.5 × 12.0 mm",
    },
    summary: "Compact 0.96\" monochrome 128×64 OLED module (27.3×27.8 mm PCB, I2C, M2 corners).",
  },

  // ---- Thermal / Fans ----
  {
    id: "fan-4010",
    name: "40×40×10 mm Axial Cooling Fan (4010)",
    category: "thermal",
    standard: "40 mm Square Fan",
    aliases: ["4010 fan", "40mm fan", "40x40 fan", "40x40x10", "NF-A4x10"],
    mpns: ["Noctua NF-A4x10 5V/12V", "Sunon MF40101V1", "GDSTIME 4010"],
    stepPartsId: "square_fan_grille_40mm",
    envelope_mm: { length: 40, width: 40, height: 10 },
    mass_g: 16,
    ratings: { voltage_v: [5, 24], current_a: 0.08, airflow_cfm: 4.8, noise_dba: 17.9, max_rpm: 4_500 },
    mounting: {
      pattern: "4× Ø3.5 mm (M3) holes on 32×32 mm square + Ø38 mm circular airflow opening",
      screw: "M3",
      holes_mm: [[-16, -16], [16, -16], [16, 16], [-16, 16]],
      cutout_mm: "Ø38 mm bore (or fan_cutout_cutter_40mm)",
    },
    summary: "Standard 40 mm enclosure/hotend fan (32×32 mm M3 mounting square, Ø38 mm airflow cutout).",
  },
  {
    id: "fan-8025",
    name: "80×80×25 mm Axial Cooling Fan (8025)",
    category: "thermal",
    standard: "80 mm Square Fan",
    aliases: ["8025 fan", "80mm fan", "80x80 fan", "80x80x25"],
    mpns: ["Noctua NF-A8", "Sunon EE80251B1"],
    envelope_mm: { length: 80, width: 80, height: 25 },
    mass_g: 75,
    ratings: { voltage_v: [12, 24], current_a: 0.15, airflow_cfm: 32.7, noise_dba: 17.7, max_rpm: 2_200 },
    mounting: {
      pattern: "4× Ø4.5 mm (M4) holes on 71.5×71.5 mm square + Ø76 mm airflow opening",
      screw: "M4 or fan self-tapper",
      holes_mm: [[-35.75, -35.75], [35.75, -35.75], [35.75, 35.75], [-35.75, 35.75]],
      cutout_mm: "Ø76 mm bore",
    },
    summary: "Standard 80 mm chassis cooling fan (71.5×71.5 mm M4 mount, Ø76 mm airflow cutout, ~33 CFM).",
  },
  {
    id: "fan-12025",
    name: "120×120×25 mm Axial Cooling Fan (12025)",
    category: "thermal",
    standard: "120 mm Square Fan",
    aliases: ["12025 fan", "120mm fan", "120x120 fan", "120x120x25"],
    mpns: ["Noctua NF-A12x25", "Arctic P12 PWM"],
    envelope_mm: { length: 120, width: 120, height: 25 },
    mass_g: 150,
    ratings: { voltage_v: [12, 24], current_a: 0.2, airflow_cfm: 60.1, noise_dba: 22.6, max_rpm: 2_000 },
    mounting: {
      pattern: "4× Ø4.5 mm (M4) holes on 105×105 mm square + Ø115 mm airflow opening",
      screw: "M4",
      holes_mm: [[-52.5, -52.5], [52.5, -52.5], [52.5, 52.5], [-52.5, 52.5]],
      cutout_mm: "Ø115 mm bore",
    },
    summary: "High-airflow 120 mm case/radiator fan (105×105 mm M4 mount, Ø115 mm cutout, ~60 CFM).",
  },

  // ---- Connectors & Power ----
  {
    id: "conn-usb-c",
    name: "USB Type-C Receptacle (Mid-Mount / PCB)",
    category: "connector",
    standard: "USB Type-C 2.1",
    aliases: ["USB-C", "USB Type-C", "usb_c_receptacle", "Type-C port"],
    mpns: ["Amphenol 12401610E4-2A", "GCT USB4085"],
    stepPartsId: "usb_c_receptacle_amphenol_12401610e4_2a",
    envelope_mm: { width: 8.94, length: 7.35, height: 3.26 },
    mass_g: 1.0,
    ratings: { voltage_v: [5, 20], current_a: 5, power_w: 100 },
    mounting: {
      pattern: "PCB SMD + 4 through-hole shield tabs",
      screw: "None (PCB soldered)",
      cutout_mm: "9.4 × 3.8 mm pill slot (R1.9 corners); add 13 × 7 mm outer recess for cable overmold",
    },
    summary: "Standard USB-C receptacle (8.94×3.26 mm shell; design enclosure slot 9.4×3.8 mm with 13×7 mm plug relief).",
  },
  {
    id: "conn-xt60",
    name: "AMASS XT60 High-Current DC Power Connector",
    category: "connector",
    standard: "AMASS XT60",
    aliases: ["XT60", "XT60M", "XT60F", "AMASS XT60", "battery connector"],
    mpns: ["AMASS XT60H-M", "AMASS XT60H-F", "AMASS XT60E-M (panel mount)"],
    stepPartsId: "amass_xt60_m_1x02_p7_2mm_vertical",
    envelope_mm: { width: 15.8, height: 8.1, length: 16.0 },
    mass_g: 7.2,
    ratings: { voltage_v: [0, 500], current_a: 60 },
    mounting: {
      pattern: "XT60E-M panel-mount version uses 2× M2.5 on 25 mm centers",
      screw: "M2.5 (for XT60E panel-mount)",
      holes_mm: [[-12.5, 0], [12.5, 0]],
      cutout_mm: "16.2 × 8.5 mm D-keyed rectangular cutout (one end beveled 45°)",
    },
    summary: "60 A continuous DC battery/robotics power connector (7.2 mm pin pitch, polarized D-shell).",
  },
  {
    id: "conn-iec-c14",
    name: "IEC 60320 C14 AC Mains Panel Inlet",
    category: "connector",
    standard: "IEC 60320 C14",
    aliases: ["IEC C14", "AC inlet", "power inlet", "C14 socket"],
    mpns: ["Schurter 6100-3", "Qualtek 703W-00/04"],
    stepPartsId: "panel_cutout_iec_c14",
    envelope_mm: { width: 50, height: 22.5, length: 30 },
    mass_g: 18,
    ratings: { voltage_v: [100, 250], current_a: 10, power_w: 2_500 },
    mounting: {
      pattern: "2× M3 countersunk screws on 40 mm horizontal centers",
      screw: "M3",
      holes_mm: [[-20, 0], [20, 0]],
      cutout_mm: "27.5 × 20.0 mm rectangular panel cutout (R2 corners)",
    },
    summary: "Standard 10 A / 250 VAC mains panel inlet (27.5×20.0 mm cutout, 2× M3 on 40 mm centers).",
  },
  {
    id: "power-18650",
    name: "18650 Lithium-Ion Cylindrical Cell & Single Holder",
    category: "power",
    standard: "IEC 61960 18650",
    aliases: ["18650", "18650 battery", "18650 cell", "Keystone 1042"],
    mpns: ["Samsung INR18650-35E", "Molicel P28A", "Keystone 1042 holder"],
    stepPartsId: "batteryholder_keystone_1042_1x18650",
    envelope_mm: { od: 18.5, length: 65.2 },
    mass_g: 48,
    ratings: { voltage_v: [3.0, 4.2], current_a: 10 },
    fits: { clearance_mm: 0.6 },
    mounting: {
      pattern: "Cell Ø18.5×65.2 mm (protected cells up to 70 mm); Keystone 1042 holder 77.1×20.7×15.4 mm",
      screw: "M2.5 / PCB mount",
    },
    summary: "Standard Ø18.5×65.2 mm 3.6V nominal Li-Ion cell (allow Ø19 mm × 66 mm bay for bare cell, 70 mm for protected).",
  },

  // ---- Structure & Power Transmission ----
  {
    id: "struct-2020-extrusion",
    name: "2020 T-Slot / V-Slot Aluminum Extrusion (20×20 mm)",
    category: "structure",
    standard: "20-Series Slot 6",
    aliases: ["2020", "2020 extrusion", "20x20 profile", "V-slot 2020"],
    mpns: ["Misumi HFS5-2020", "OpenBuilds V-Slot 2020"],
    tier1: { family: "extrusion", config: "2020 300 mm" },
    stepPartsId: "profile_2020_b_slot6_a",
    envelope_mm: { width: 20, height: 20, length: 300 },
    mass_g: 150,
    ratings: {},
    mounting: {
      pattern: "6 mm T-slot on all 4 faces (M3/M4/M5 T-nuts) + Ø5 mm center bore tapped M5 or M6",
      screw: "M5 (center tap / corner brackets)",
      notes: "Typical linear mass ~0.48 kg/m; moment of inertia Ix=Iy≈0.68 cm⁴ (6063-T5 aluminum).",
    },
    summary: "Modular 20×20 mm aluminum frame extrusion (6 mm slots for M3–M5 T-nuts, Ø5 mm center tap).",
  },
  {
    id: "pt-gt2-pulley-20t",
    name: "GT2 Timing Pulley 20T (2 mm pitch, 6 mm belt)",
    category: "power-transmission",
    standard: "GT2-2M",
    aliases: ["GT2 20T", "20T pulley", "GT2 pulley", "5mm bore pulley"],
    mpns: ["Gates 2MR-20-6", "E3D GT2-20T-5mm"],
    tier1: { family: "gt2-pulley", config: "20T 5mm bore" },
    envelope_mm: { bore: 5, od: 16, width: 16 },
    mass_g: 8,
    ratings: { max_rpm: 10_000 },
    fits: { shaft_fit: "H7 bore on Ø5 mm NEMA 17 D-shaft with 2× M3 set screws" },
    summary: "20-tooth GT2 timing pulley (pitch Ø12.73 mm, flange Ø16 mm, 6 mm belt width, 5 mm bore). 40 mm linear travel/rev.",
  },
  {
    id: "pt-t8-leadscrew-nut",
    name: "T8×8 Trapezoidal Leadscrew & Brass Flange Nut",
    category: "power-transmission",
    standard: "Tr8×8 (P2, 4-start)",
    aliases: ["T8 leadscrew", "T8 nut", "Tr8x8", "8mm leadscrew"],
    mpns: ["THSL-300-8D", "POM/Brass T8 Flange Nut"],
    envelope_mm: { bore: 8, od: 22, height: 15 },
    mass_g: 14,
    ratings: { dynamic_load_n: 800, static_load_n: 2_000 },
    mounting: {
      pattern: "4× Ø3.5 mm holes on Ø16 mm bolt circle (Ø22 mm flange, Ø10.2 mm boss through-hole)",
      screw: "M3",
      holes_mm: [[8, 0], [0, 8], [-8, 0], [0, -8]],
      pilot_d_mm: 10.5,
      notes: "Pitch 2 mm, 4-start = 8 mm lead per revolution (non-self-locking under vibration; use P2 1-start for self-locking).",
    },
    summary: "8 mm trapezoidal leadscrew nut (Ø22 mm flange, Ø10.2 mm pilot boss, 4× M3 on Ø16 mm BCD).",
  },
];

export interface DatasheetFilter {
  query?: string;
  category?: string;
  bore_mm?: number;
  max_od_mm?: number;
  max_width_mm?: number;
  min_radial_load_n?: number;
  min_rpm?: number;
  min_torque_nm?: number;
  voltage_v?: number;
  limit?: number;
}

const norm = (s: string) => s.toLowerCase().replace(/[×*]/g, "x").replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();

export function lookupDatasheet(idOrQuery: string): CotsDatasheet | undefined {
  const raw = idOrQuery.trim().toLowerCase();
  if (!raw) return undefined;
  // Exact match by id, stepPartsId, or alias first.
  const exact = COTS_DATASHEETS.find(
    (d) =>
      d.id.toLowerCase() === raw ||
      d.stepPartsId?.toLowerCase() === raw ||
      d.aliases.some((a) => a.toLowerCase() === raw) ||
      d.mpns.some((m) => m.toLowerCase() === raw),
  );
  if (exact) return exact;
  // Normalized token match.
  const want = norm(raw);
  const words = want.split(" ").filter(Boolean);
  if (!words.length) return undefined;
  let best: { d: CotsDatasheet; score: number } | null = null;
  for (const d of COTS_DATASHEETS) {
    const hay = norm(`${d.id} ${d.name} ${d.standard ?? ""} ${d.aliases.join(" ")} ${d.mpns.join(" ")} ${d.stepPartsId ?? ""}`);
    if (!words.every((w) => hay.includes(w))) continue;
    const score = words.reduce((acc, w) => acc + (hay.split(" ").includes(w) ? 3 : 1), 0);
    if (!best || score > best.score) best = { d, score };
  }
  return best?.d;
}

export function recommendDatasheets(f: DatasheetFilter): CotsDatasheet[] {
  const words = f.query ? norm(f.query).split(" ").filter(Boolean) : [];
  const cat = f.category?.trim().toLowerCase();
  const scored: { d: CotsDatasheet; score: number }[] = [];

  for (const d of COTS_DATASHEETS) {
    if (cat && d.category !== cat) continue;
    if (typeof f.bore_mm === "number") {
      const b = d.envelope_mm.bore ?? d.envelope_mm.shaft_d;
      if (b === undefined || Math.abs(b - f.bore_mm) > 0.25) continue;
    }
    if (typeof f.max_od_mm === "number") {
      const od = d.envelope_mm.od ?? d.envelope_mm.width;
      if (od === undefined || od > f.max_od_mm + 1e-6) continue;
    }
    if (typeof f.max_width_mm === "number") {
      const w = d.envelope_mm.width ?? d.envelope_mm.height;
      if (w === undefined || w > f.max_width_mm + 1e-6) continue;
    }
    if (typeof f.min_radial_load_n === "number") {
      const cr = d.ratings.dynamic_load_n;
      if (cr === undefined || cr < f.min_radial_load_n) continue;
    }
    if (typeof f.min_rpm === "number") {
      const rpm = d.ratings.max_rpm;
      if (rpm === undefined || rpm < f.min_rpm) continue;
    }
    if (typeof f.min_torque_nm === "number") {
      const tq = d.ratings.holding_torque_nm ?? d.ratings.stall_torque_nm;
      if (tq === undefined || tq < f.min_torque_nm) continue;
    }
    if (typeof f.voltage_v === "number") {
      const v = d.ratings.voltage_v;
      if (v === undefined) continue;
      if (Array.isArray(v)) {
        if (f.voltage_v < v[0] - 0.5 || f.voltage_v > v[1] + 0.5) continue;
      } else if (Math.abs(v - f.voltage_v) > 0.5) {
        continue;
      }
    }

    let score = 10;
    if (words.length) {
      const hay = norm(
        `${d.id} ${d.name} ${d.category} ${d.standard ?? ""} ${d.aliases.join(" ")} ${d.mpns.join(" ")} ${d.summary} ${d.stepPartsId ?? ""}`,
      );
      const tokens = new Set(hay.split(" "));
      let matched = 0;
      for (const w of words) {
        if (tokens.has(w)) {
          score += 5;
          matched++;
        } else if (hay.includes(w)) {
          score += 2;
          matched++;
        }
      }
      if (matched === 0) continue;
      if (matched === words.length) score += 8;
    }
    // Prefer compact / lower-OD bearings when filtering by bore & load.
    if (typeof f.bore_mm === "number" && d.envelope_mm.od) {
      score -= d.envelope_mm.od * 0.01;
    }
    scored.push({ d, score });
  }

  scored.sort((a, b) => b.score - a.score || a.d.name.localeCompare(b.d.name));
  return scored.slice(0, f.limit ?? 12).map((x) => x.d);
}
