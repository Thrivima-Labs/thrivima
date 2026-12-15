/**
 * The standard-parts library's data model. A *family* is what the browser
 * shows (a NEMA stepper, ISO 4762 screws); a *variant* is one Component
 * tab it makes in a document (NEMA 17, ISO 4762 M3); an *item* is one
 * configuration of that tab, the thing a BOM counts (48 mm, M3×10).
 *
 * Every part is a recipe: variables (the variant's base values), named
 * configurations that override them, and features that read them. Most
 * geometry is a GraphiScript feature, which the server turns into exact
 * B-rep; mounting holes are real Hole features, so callouts, drawings and
 * smart fastener insertion see them as holes.
 */
import type { ParamValue } from "../types";
import type { ScriptParam } from "./csg";

export type LibraryCategory = "motors" | "bearings" | "fasteners" | "motion" | "structure" | "springs" | "drivetrain";

export const CATEGORIES: { id: LibraryCategory; label: string }[] = [
  { id: "motors", label: "Motors and servos" },
  { id: "bearings", label: "Bearings" },
  { id: "fasteners", label: "Fasteners" },
  { id: "motion", label: "Pulleys, belts and gears" },
  { id: "structure", label: "Shafts and extrusions" },
  { id: "springs", label: "Springs" }, // R7-E
  { id: "drivetrain", label: "Wheels and drivetrain" },
];

export interface LibraryItem {
  /** Configuration name in the variant's tab: "48 mm", "M3×10", "608". */
  config: string;
  /** Picker values, by the family's picker labels: { Size: "M3", Length: "10 mm" }. */
  choice: Record<string, string>;
  /** Variable overrides for this configuration. */
  vars: Record<string, string>;
  /** What a BOM calls it: "ISO 4762 M3×10", "608-2RS", "NEMA 17 (48 mm)". */
  designation: string;
  description: string;
  /** Datasheet mass in kg, when the part is not solid material (motors, servos). */
  mass?: number;
  /** A motor's output torque–speed curve (gearmotors). */
  motor?: MotorCurve;
}

/**
 * A DC or BLDC gearmotor's linear torque–speed curve at its rated voltage,
 * at the output shaft (after the gearbox): torque = stall·(1 − rpm/no-load).
 */
export interface MotorCurve {
  /** Output speed with no load (rpm). */
  noLoadRpm: number;
  /** Output torque at stall (N·m). */
  stallTorque: number;
  /** Gearbox reduction (motor turns per output turn). */
  gearRatio: number;
  /** Volts the curve is for. */
  ratedVoltage: number;
}

export type FeatureSpec =
  | {
      kind: "script";
      key: string;
      name: string;
      source: string;
      /** Script parameter → expression. In a library tab these name its variables. */
      values: Record<string, string>;
      operation: "new" | "add" | "remove";
    }
  /**
   * A construction plane parallel to Top, `offset` (an expression) along +Z;
   * `flip` turns it over (its normal along -Z), so holes sketched on it drill
   * upwards into the part's underside. Points name it as `@<key>`.
   */
  | { kind: "plane"; key: string; name: string; offset: string; flip?: boolean }
  /** Fixed sketch points on `plane`: "plane:top", or "@<key>" for a recipe plane. */
  | { kind: "points"; key: string; name: string; plane: string; points: [number, number][] }
  | {
      kind: "hole"; key: string; name: string; sketch: string; params: Record<string, ParamValue>;
      /** What the hole is for a screw, when its type alone does not say (a thread-forming pilot). */
      thread?: HoleThread;
    }
  /**
   * R7-E: any catalogue feature (a Spring) with its parameters; expressions
   * name the variant's variables, as a script's values do.
   */
  | { kind: "feature"; key: string; name: string; feature: string; params: Record<string, ParamValue> }
  | {
      kind: "thread";
      key: string;
      name: string;
      /** The script feature whose first face (the cylinder it made) carries the thread. */
      faceOf: string;
      designation: string;
      length: string;
    };

/**
 * A library part's known threaded hole: a thread-forming pilot in a plastic
 * case, a tapped hole in a horn. Smart fasteners read it from the library
 * tab, so the screw that goes in is the one the part is made for.
 */
export interface HoleThread {
  /** "pilot": a thread-forming screw cuts its own thread; "tapped": a machine screw. */
  role: "pilot" | "tapped";
  /** The thread: "#1-42", "M3". */
  size: string;
  /** The screw family it takes ("tapping-screw", "iso7045"). */
  family: string;
  /** The recommended configuration of that family ("#1-42×3/16\"", "M3×6"). */
  screw?: string;
}

/** A plain bore a script makes (not a Hole feature), known by its diameter. */
export interface BoreThread extends HoleThread {
  diameter: number;
}

export interface LibraryVariant {
  /** Stable within the family: "nema17", "M3". */
  key: string;
  /** The Component tab's name. */
  tabName: string;
  /** The part's name in that tab. */
  partName: string;
  /** Base variable values (the first item's). */
  variables: Record<string, string>;
  items: LibraryItem[];
  features: FeatureSpec[];
  /** Bores the recipe's scripts make that take a screw (a horn's tapped holes). */
  bores?: BoreThread[];
}

export interface LibraryFamily {
  id: string;
  name: string;
  category: LibraryCategory;
  /** The standard it follows, when there is one. */
  standard?: string;
  summary: string;
  /** Where the dimensions come from. */
  source: string;
  keywords: string[];
  /** The part's local frame, so mates and placement are predictable. */
  frame: string;
  /** BOM material (density for the computed mass). */
  material?: string;
  /** Picker labels in order: ["Size", "Length"]. */
  pickers: string[];
  variants: LibraryVariant[];
  /** The item the browser opens on: "variant/config". */
  defaultItem: string;
  /** Script parameter declarations (labels and units for every variable). */
  params: ScriptParam[];
  /** Families with a free size (a belt's centre distance, a rod's length): the fields and how they make an item. */
  custom?: LibraryCustom;
}

export interface LibraryCustomField {
  key: string;
  label: string;
  /** "mm", "teeth", "°" or "" */
  unit: string;
  default: number;
  min: number;
  max: number;
  step: number;
  /** Fixed choices instead of a number box. */
  options?: number[];
}

export interface LibraryCustom {
  /** What the browser's "Custom" section is called: "Belt between two pulleys". */
  label: string;
  fields: LibraryCustomField[];
  /** Makes the item (or throws with a reason the user can act on); `note` explains a snap. */
  make(values: Record<string, number>): { variant: string; item: LibraryItem; note?: string };
}

/** A fully resolved choice. */
export interface LibraryPick {
  family: LibraryFamily;
  variant: LibraryVariant;
  item: LibraryItem;
}

/** Library recipe version stamped into documents; bump when a recipe's geometry changes. */
export const LIBRARY_VERSION = 2;

// ParamValue builders for feature specs.
export const pe = (v: string): ParamValue => ({ t: "expr", v });
export const pc = (v: string): ParamValue => ({ t: "choice", v });
export const pt = (v: string): ParamValue => ({ t: "text", v });
export const pb = (v: boolean): ParamValue => ({ t: "bool", v });

/** Formats a millimetre value without trailing zeros: 4.5 → "4.5 mm". */
export const mm = (n: number) => `${Math.round(n * 1000) / 1000} mm`;
/** "M3×10" style lengths: 10 → "10", 2.5 → "2.5". */
export const num = (n: number) => String(Math.round(n * 1000) / 1000);
