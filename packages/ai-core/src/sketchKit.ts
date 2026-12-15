/**
 * The sketcher's own pure modules, used by the DSL instead of a second copy
 * of their geometry: patterns and offsets (with the definitions and hidden
 * helpers the sketcher keeps beside a sketch, so "Edit pattern" works on what
 * the assistant made), the arc slot and polygon builders, the origin and axes
 * as reference geometry, and the ellipse helpers.
 *
 * They live in the web app (`apps/web/src/partstudio/sketch`, S3's area) and
 * import nothing but each other and three.js; the browser bundles them and
 * the MCP server runs them from source under Node's type stripping. This is
 * the one place ai-core reaches into the app: when those modules move to a
 * package of their own, only these imports change.
 */
export { finishEdit, hiddenIds, patternsOf, visibleSketch, type PatternSpec, type Direction } from "../../../apps/web/src/partstudio/sketch/tools/meta";
export { generate as generatePattern, editPattern, removeMade as removePatternCopies } from "../../../apps/web/src/partstudio/sketch/tools/pattern";
export { offset, offsetSource, orderChain, type OffsetSource } from "../../../apps/web/src/partstudio/sketch/tools/offset";
export { arcSlot, polygon as polygonShape } from "../../../apps/web/src/partstudio/sketch/tools/shapes";
export { isRef, normalizeRefs, REF_ORIGIN, REF_X, REF_Y, withRefs } from "../../../apps/web/src/partstudio/sketch/refs";
export { ellipsePoint } from "../../../apps/web/src/partstudio/sketch/spline";
// feat/sketch-depth: the new drawing vocabulary and modify tools (pure, Node type-strip safe).
export { arc3, tangentArc } from "../../../apps/web/src/partstudio/sketch/tools/shapes";
export { overallSlot } from "../../../apps/web/src/partstudio/sketch/tools/shapes";
export { arc3Slot, centerSlot, circle2, circle3, edgeCenterRect, polygonByEdge, roundedRect, tangentCircle } from "../../../apps/web/src/partstudio/sketch/tools/shapes2";
export { airfoil, conic, equationCurve, text as strokeText, type GenReport } from "../../../apps/web/src/partstudio/sketch/tools/generators";
export { breakOffset, copyEntities, divideCurve, insertSplinePoint, intersect, looseEnds, pasteClip, removeSplinePoint, reverseSpline, tieLooseEnds, transform, type EditResult } from "../../../apps/web/src/partstudio/sketch/tools/modify2";
export { drivenOf, makeDriven, setDimensionText, toggleRadiusDiameter } from "../../../apps/web/src/partstudio/sketch/tools/dimRole";
export { importSvg } from "../../../apps/web/src/partstudio/sketch/tools/svgImport";
export { sectionToSketch, type MeshInput } from "../../../apps/web/src/partstudio/sketch/tools/section";
export { autoConstrain } from "../../../apps/web/src/partstudio/sketch/tools/autoFinish";
export { trimAlong, trimAt } from "../../../apps/web/src/partstudio/sketch/trim";
export { extend as extendCurve, planSplit, split as splitCurve } from "../../../apps/web/src/partstudio/sketch/tools/extendSplit";
export { mirror as mirrorEntities } from "../../../apps/web/src/partstudio/sketch/sketchOps";
