/**
 * The standard parts library: parametric motors, servos, bearings,
 * fasteners, pulleys, belts, gears, shafts and extrusions as recipes, and
 * the ops that put them into documents. Imported on its own path
 * (`@graphicad/ai-core/src/library`) so it stays out of first-load bundles.
 */
export * from "./types";
export * from "./csg";
export * from "./catalog";
export * from "./plan";
export * from "./preview";
export * from "./fasteners";
export * from "./fastenerPlan";
export * from "./holeStack";
export * from "./smartFasteners";
export * from "./fastenerHold";
export * from "./servoMount";
export { beltLength, centreFor, exactBeltItem, planBelt, GT2_BELT_LENGTHS, type BeltPlan } from "./families/motion";
export * from "./beltPlan";
export { ASME_FLAT82, ISO_4762, ISO_7380, ISO_4032, ISO_7089, INSERTS, SHIM_SIZES, SHOULDER_BOLTS, type ScrewSize, type ShoulderBoltSpec } from "./families/fasteners";
export { HEX_SPACERS, ISO_7045, TAPPING_INCH, TAPPING_PT, TAPPING_SCREWS, tappingConfig, type PanSize, type TappingSize } from "./families/hardware";
export { libraryTools, type LibraryToolHost } from "./tools";
export {
  COTS_DATASHEETS,
  lookupDatasheet,
  recommendDatasheets,
  type CotsCategory,
  type CotsDatasheet,
  type CotsEnvelope,
  type CotsFits,
  type CotsMounting,
  type CotsRatings,
  type DatasheetFilter,
} from "./datasheets";
export {
  cotsTools,
  findCotsTab,
  planCotsImport,
  type CotsFetchResponse,
  type CotsPlatformInfo,
  type CotsPlatformTestResponse,
  type CotsToolHost,
  type ExternalCotsItem,
  type ExternalCotsSearchResponse,
  type SimReadyFetchResponse,
  type SimReadyIndexItem,
  type SimReadyPhysicsMeta,
  type SimReadySearchResponse,
  type VendorInspectResponse,
  type VendorOfferItem,
  type VendorSearchResponse,
} from "./cotsTools";
// Drivetrain: mobile bases, drive kinematics (mirroring gc-assembly's drive.rs) and their agent tools.
export {
  bodyDelta, bodyTwist, DriveError, DriveSim, driveGeometry, driveRig, DRIVE_KINDS, integrate, limitSpeeds, poseAt, rpm, wheelSpeeds,
  type BodyTwist, type Drive, type DriveAssembly, type DriveGeometry, type DriveKind, type DriveRig, type DriveState, type DriveWheel, type MotorSpec, type Pose2,
  type WheelCommand, type WheelGeometry,
} from "./drivetrain/kinematics";
export { DEFAULT_BASE, planMobileBase, WHEEL_TYPES, wheelTypesFor, type BaseParams, type BasePlan, type BaseSummary, type MotorKey, type WheelType } from "./drivetrain/mobileBase";
export { describeDrive, driveAssemblyOf, drivetrainTools, planDriveMotion, type DriveToolHost } from "./drivetrain/tools";
export { gearmotorSpec, GEARMOTOR_SPECS, geared, gearboxEfficiency, peakPower, rpmAt, sprocketPitchRadius, torqueAt, type GearmotorSpec } from "./families/drivetrain";
export * from "./gears";
