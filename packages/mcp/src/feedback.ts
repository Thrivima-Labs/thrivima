/**
 * Re-exported from `@graphicad/ai-core` so both the MCP server and the in-app
 * assistant share one identical auto-feedback implementation (before/after
 * geometric delta, no-op edit warnings, and structured kernel error taxonomy).
 */
export {
  classifyKernelFeedback,
  computeGeometryDelta,
  isNoOpSensitiveEdit,
  NO_OP_EDIT_WARNING,
  type GeometryDelta,
  type KernelErrorKind,
  type KernelFeedback,
} from "@graphicad/ai-core";
