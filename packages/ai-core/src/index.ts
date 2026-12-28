/** @graphicad/ai-core: shared by the in-app assistant (apps/web/src/ai) and the MCP server (packages/mcp). */
export * from "./types";
export * from "./schema";
export * from "./toolTiers";
export * from "./expr";
export * from "./refs";
export * from "./regionMatch";
export { outlineRegions } from "./namedRefs";
export * from "./catalog";
export * from "./sketch";
export * from "./geometry";
export * from "./verify";
export * from "./feedback";
export * from "./units";
export * from "./engine";
export * from "./importPlan";
export * from "./materials";
export * from "./assembly";
export * from "./bom";
export * from "./docEngine";
export * from "./inspection";
export * from "./drawingParts";
export { drawingTools, holeTableAnnotations, reviewSheet, preferredScale, sheetSize, targetOf, viewBounds, type DrawingToolsContext, type Finding as DrawingFinding } from "./drawingTools";
export * from "./cam";
export * from "./toolLibrary";
export * from "./sheetMetal"; // R7-B: sheet metal
export { followConnectors, frameDiffers, repairedAttach, resolveAttach, type AttachBody, type ConnectorChange } from "./connectorAttach";
export { assemblyExtraTools, driveJoints, jointMates, jointValues, type AsmHostHooks, type ContactMesh, type LinkProposal, type PartContact, type RobotInput, type RobotOutput } from "./assemblyTools";
// R7-D: the shared face-query engine and the direct-editing plans.
export * from "./faceQuery";
export { directTools, planHoleResize, planPressPull, planRemove, FACE_PREDICATE_SCHEMA, type Plan, type PlannedFeature } from "./directTools";
// R7-A: surface modelling helpers (surface_info is also an engine tool).
export { describeSurface, freeLoops, surfaceReport, type FreeLoop } from "./surfaces";
// R7-C: weldments and design tables.
export * from "./weld";
export * from "./designTable";
export * from "./featureFolders";
export * from "./treeTools";
export * from "./partDelete";
export { fixedParts, guardFixed, orientPose, refOwner, poseOf, poseParams, thenPose, TOWARD, type OrientPose, type OrientRequest } from "./orient";
// R7-F: analysis and 3D PMI.
export * from "./pmi";
export { analysisTools, attached, savePmiItem, ANALYSIS_TOOL_NAMES, MAX_ATTACHED, NEEDS_KERNEL, type AnalysisHost } from "./analysis";
export { feaTools, feaSetupOf, describeFeaItem, FEA_COLLECTION, FEA_MATERIALS, FEA_TOOL_NAMES, NEEDS_FEA_SERVER, type FeaHost, type FeaEntry } from "./fea";
export * from "./feaField";
export { buildDeformParams, checkDeformArgs, deformReport, deformTools, deformVerdict, DEFORM_PROPS, type DeformArgs, type DeformHost, type DeformMove, type LatticeMove } from "./deformTools";
// R7-G: reference images (canvas, decal): placement, calibration, tracing, tools.
export * from "./media";
// R7-I: design for manufacturing: checks from the server, fix planners, profile and waivers.
export * from "./dfm";
// R7-J: leader → follower teleoperation: the mapping, calibration and the tools.
export * from "./teleop";
// Physics simulation (MuJoCo): data model, MJCF compiler, terrain, OpenUSD, RL bundle, prop geometry, and agent tools.
export * from "./sim";
export * from "./simTerrain";
export * from "./usdExport";
export * from "./rlExport";
export * from "./cableTools";
export * from "./simScene";
export { simTools, SIM_TOOL_NAMES, type SimRunner, type SimRunOutput, type SimToolContext } from "./simTools";
// Section views: the stored state, the plane and the MCP tools.
export * from "./sectionView";
// Display opacity of instances and parts: the rules and the MCP tools.
export * from "./appearance";
// Manufacturing hand-off: cut lists of flat parts, nesting on stock sheets, frame cut lists, the 3D-print check, assembly instructions.
export { manufactureTools, MANUFACTURE_TOOL_NAMES, type ManufactureHost, type ManufactureDoc } from "./manufacture";
export * as manufacture from "./manufacture";
export * from "./viewContext";
export { encodePng, lookIn, partLook, renderView, QUALITIES, type Framed, type RenderAppearance, type RenderMesh, type RenderOptions, type RenderQuality, type Rendered, type ViewName } from "./viewRender";
export { drawList, expandDrawList, focusLeaves, hiddenBy, leafPose, placeNormals, placePositions, type DrawLeaf, type DrawList, type DrawSkip } from "./drawList";
// Material presets: the one table the app viewport and the headless renderer draw from.
export * from "./materialPresets";
export * from "./cmfPresets";
// R8-A: thread and hole standards (lookup_thread, list_hole_sizes, get_hole_callouts).
export * from "./holes";
// R8-B: thread representation levels and modeled-thread info.
export { threadTools, THREAD_LEVELS, PART_THREAD_KEY, type ThreadLevel, type ThreadModelView } from "./threadTools";
// Parametric configurator SDK, icLogic design rules, and assembly manual cards.
export * from "./configurator";
// Selection-aware user Custom Tools (macro pipeline, GraphiScript, AI-authored).
export * from "./customTools";
// Where parts sit relative to each other: gaps, contact, facing and coaxial faces (the assistants' layout and get_relations).
export {
  assemblyLayout,
  bodyFaceLandmarks,
  boxGap,
  coaxialFaces,
  computeOrientTransform,
  computeRelativeDelta,
  extractInstanceHoles,
  facingFaces,
  matesOf,
  parseDirection,
  placedPart,
  placement,
  recommendedHoleDiameter,
  relatePair,
  relations,
  spatialRadarForBodies,
  spatialRadarForInstance,
  TOUCH_MM,
  type BodyLandmarks,
  type ExtractedHole,
  type FaceLandmark,
  type HoleMatchType,
  type InstanceRadar,
  type RelationOptions,
  type RelativeAlign,
  type RelativeSide,
  type SpatialPart,
} from "./spatial";
// The relationship graph of a document (Relationships view, get_relationships).
export * from "./relations";
