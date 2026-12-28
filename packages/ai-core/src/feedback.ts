/**
 * Auto-feedback attached to CAD engine tool responses (shared by the in-app
 * assistant and the MCP server):
 * 1. Before/after geometric delta (body count, volume delta, no-op edit warnings).
 * 2. Structured kernel failure taxonomy (`kernel_feedback`) for deterministic agent recovery.
 */
import type { ToolResult } from "./engine";
import type { BodyView } from "./types";

export interface GeometryDelta {
  bodies_before: number;
  bodies_after: number;
  volume_delta_mm3: number;
  warnings: string[];
}

export type KernelErrorKind =
  | "invalid_input"
  | "radius_too_large"
  | "shell_too_thick"
  | "boolean_failed"
  | "sketch_unsolved"
  | "missing_reference"
  | "no_kernel"
  | "kernel_error";

export interface KernelFeedback {
  error_kind: KernelErrorKind;
  summary: string;
  suggested_action: string;
}

export const NO_OP_EDIT_WARNING =
  "No-op edit: geometry volume and body count did not change — check if the cut/tool missed the target body.";

const DIRECT_SOLID_MODIFIERS = new Set([
  "add_boolean",
  "add_fillet",
  "add_chamfer",
  "add_shell",
  "add_hole",
  "add_draft",
  "add_delete_face",
  "add_offset_face",
  "add_offset",
  "add_move_face",
  "add_replace_face",
  "add_remove_parts",
  "press_pull",
  "create_hole",
  "create_cutout",
  "chamfer",
  "fillet",
]);

const PROFILE_SOLID_TOOLS = new Set(["add_extrude", "add_revolve", "add_sweep", "add_loft", "extrude_profile"]);

const DIRECT_FEATURE_KINDS = new Set([
  "boolean",
  "fillet",
  "chamfer",
  "shell",
  "hole",
  "draft",
  "delete_face",
  "offset_face",
  "offset",
  "move_face",
  "replace_face",
  "remove_parts",
]);

const PROFILE_FEATURE_KINDS = new Set(["extrude", "revolve", "sweep", "loft"]);

/** True when a mutating call is expected to alter solid volume or body count (so a 0-delta is likely a missed cut/tool). */
export function isNoOpSensitiveEdit(toolName: string, args: Record<string, unknown>): boolean {
  if (DIRECT_SOLID_MODIFIERS.has(toolName)) return true;
  if (PROFILE_SOLID_TOOLS.has(toolName)) {
    const op = typeof args.operation === "string" ? args.operation.toLowerCase() : "";
    return op === "remove" || op === "intersect";
  }
  if (toolName === "add_feature") {
    const kind = typeof args.kind === "string" ? args.kind.toLowerCase() : "";
    if (DIRECT_FEATURE_KINDS.has(kind)) return true;
    if (PROFILE_FEATURE_KINDS.has(kind)) {
      const params = args.params && typeof args.params === "object" ? (args.params as Record<string, unknown>) : {};
      const op = typeof params.operation === "string" ? params.operation.toLowerCase() : "";
      return op === "remove" || op === "intersect";
    }
  }
  return false;
}

function hasFiniteVolume(bodies: readonly BodyView[]): boolean {
  return bodies.some((b) => typeof b.volume === "number" && Number.isFinite(b.volume));
}

function totalVolume(bodies: readonly BodyView[]): number {
  let sum = 0;
  for (const b of bodies) {
    if (typeof b.volume === "number" && Number.isFinite(b.volume)) sum += b.volume;
  }
  return sum;
}

/** Compute before/after geometric delta and flag silent no-op edits. */
export function computeGeometryDelta(
  toolName: string,
  args: Record<string, unknown>,
  beforeBodies: readonly BodyView[],
  afterBodies: readonly BodyView[],
): GeometryDelta {
  const bodies_before = beforeBodies.length;
  const bodies_after = afterBodies.length;
  const rawDelta = totalVolume(afterBodies) - totalVolume(beforeBodies);
  const rounded = Math.round(rawDelta * 1e6) / 1e6;
  const volume_delta_mm3 = Object.is(rounded, -0) ? 0 : rounded;
  const warnings: string[] = [];
  const volumeMeasured = (bodies_before === 0 && bodies_after === 0) || hasFiniteVolume(beforeBodies) || hasFiniteVolume(afterBodies);
  if (volumeMeasured && bodies_before === bodies_after && Math.abs(volume_delta_mm3) < 1e-6 && isNoOpSensitiveEdit(toolName, args)) {
    warnings.push(NO_OP_EDIT_WARNING);
  }
  return { bodies_before, bodies_after, volume_delta_mm3, warnings };
}

function extractErrorMessages(out: ToolResult): { messages: string[]; hasRebuildFailure: boolean } {
  const messages: string[] = [];
  let hasRebuildFailure = false;

  if (Array.isArray(out.failures) && out.failures.length > 0) {
    hasRebuildFailure = true;
    for (const f of out.failures as { name?: string; message?: string }[]) {
      const msg = typeof f?.message === "string" ? f.message.trim() : "";
      if (msg) messages.push(f.name ? `${f.name}: ${msg}` : msg);
    }
  }

  const rebuild = out.rebuild && typeof out.rebuild === "object" ? (out.rebuild as { errors?: unknown }) : null;
  if (rebuild && Array.isArray(rebuild.errors) && rebuild.errors.length > 0) {
    hasRebuildFailure = true;
    for (const e of rebuild.errors as ({ name?: string; message?: string } | string)[]) {
      if (typeof e === "string" && e.trim()) {
        messages.push(e.trim());
      } else if (e && typeof e === "object" && typeof e.message === "string" && e.message.trim()) {
        messages.push(e.name ? `${e.name}: ${e.message.trim()}` : e.message.trim());
      }
    }
  }

  if (Array.isArray(out.errors) && out.errors.length > 0) {
    hasRebuildFailure = true;
    for (const e of out.errors as ({ name?: string; message?: string } | string)[]) {
      if (typeof e === "string" && e.trim()) messages.push(e.trim());
      else if (e && typeof e === "object" && typeof e.message === "string" && e.message.trim()) {
        messages.push(e.name ? `${e.name}: ${e.message.trim()}` : e.message.trim());
      }
    }
  }

  if (typeof out.error === "string" && out.error.trim()) {
    const err = out.error.trim();
    if (/rebuild failed/i.test(err)) hasRebuildFailure = true;
    if (!messages.length) messages.push(err);
  }

  return { messages, hasRebuildFailure };
}

const SUGGESTED_ACTIONS: Record<KernelErrorKind, string> = {
  no_kernel: "Connect to or configure a geometry kernel server before running solid-modeling operations.",
  invalid_input: "Fix the missing, misspelled, or out-of-range arguments to match the tool schema (call tool_schema if needed) and retry.",
  radius_too_large: "Reduce the fillet radius or chamfer distance (check adjacent edge lengths or run curvature_analysis to find the tightest radius).",
  shell_too_thick: "Reduce the shell thickness (run thickness_analysis or curvature_analysis to verify minimum wall/radius limits) or review the removed faces.",
  boolean_failed: "Ensure target and tool bodies overlap cleanly without grazing coplanar/tangent faces (extend the tool slightly past the target) and inspect with verify_geometry.",
  sketch_unsolved: "Inspect constraints and loose ends with get_feature or sketch_loose_ends; remove conflicting constraints or close open profile loops.",
  missing_reference: "Re-query current refs with find_faces, find_edges, list_bodies, or list_features — an upstream edit may have renamed or removed the referenced entity.",
  kernel_error: "Run verify_geometry or inspect_geometry to check B-Rep health and tolerances, then adjust feature parameters or split the operation.",
};

function trimSummary(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > 240 ? `${clean.slice(0, 237)}...` : clean;
}

/**
 * Classify kernel / validation failures into a structured taxonomy when
 * `out.ok === false` or `errors.length > 0`; returns `null` on clean success.
 */
export function classifyKernelFeedback(toolName: string, out: ToolResult): KernelFeedback | null {
  const { messages, hasRebuildFailure } = extractErrorMessages(out);
  const hasErrors = out.ok === false || messages.length > 0;
  if (!hasErrors) return null;

  const combined = [
    ...messages,
    typeof out.error === "string" ? out.error : "",
  ]
    .filter(Boolean)
    .join(" | ");
  const summary = trimSummary(messages[0] ?? (typeof out.error === "string" ? out.error : "Operation failed"));

  let error_kind: KernelErrorKind;

  if (/no geometry kernel|not_configured|needs the geometry kernel|needs a thrivima server|no rebuild is available/i.test(combined)) {
    error_kind = "no_kernel";
  } else if (
    /is not a known argument|is required\b|must be a json object|not valid json|confirmed:\s*true|viewer access|commenter access|view[- ]only|unexpected argument|unknown parameter/i.test(
      combined,
    )
  ) {
    error_kind = "invalid_input";
  } else if (
    /radius.*(too large|too big|exceed|invalid)|fillet.*(fail|could not|cannot|too large|zero)|chamfer.*(fail|could not|cannot|too large|distance)|cannot blend|blend.*fail|chfids|distance.*too large/i.test(
      combined,
    )
  ) {
    error_kind = "radius_too_large";
  } else if (
    /shell.*(too thick|fail|cannot|could not|self-intersect|collapse)|thickness.*(too large|too thick|exceed)|wall.*too thick|offset.*(too large|too far|collapse)/i.test(
      combined,
    )
  ) {
    error_kind = "shell_too_thick";
  } else if (
    /boolean|bop(algo)?|fuse.*fail|cut.*fail|intersect.*fail|non-manifold|self-intersect|coplanar|did not intersect|missed the target|no overlap|disjoint/i.test(
      combined,
    )
  ) {
    error_kind = "boolean_failed";
  } else if (
    /over-?constrained|under-?constrained|unsolved|contradict|redundant constraint|solver.*fail|sketch.*(did not solve|failed|error)|loose end|open profile|not closed|no closed region|profile.*open|no region/i.test(
      combined,
    )
  ) {
    error_kind = "sketch_unsolved";
  } else if (
    /no (such )?(face|edge|body|part|feature|plane|sketch|region|vertex|axis|tab|variable|pmi)\b|does not exist|not found\b|missing ref|unknown ref|no longer exists|cannot find|unresolved|stale ref|did you mean/i.test(
      combined,
    )
  ) {
    error_kind = "missing_reference";
  } else if (hasRebuildFailure && (toolName === "add_fillet" || toolName === "add_chamfer")) {
    error_kind = "radius_too_large";
  } else if (hasRebuildFailure && toolName === "add_shell") {
    error_kind = "shell_too_thick";
  } else if (hasRebuildFailure && toolName === "add_boolean") {
    error_kind = "boolean_failed";
  } else if (hasRebuildFailure && (toolName === "create_sketch" || toolName === "edit_sketch")) {
    error_kind = "sketch_unsolved";
  } else if (
    /was not (added|run|saved|edited)|must be\b|expected\b|out of range|cannot be (zero|negative|empty)|needs at least|give .* not both|do not apply/i.test(
      combined,
    )
  ) {
    error_kind = "invalid_input";
  } else {
    error_kind = "kernel_error";
  }

  const suggested_action =
    out.needs_confirmation === true
      ? "Ask the user to confirm this deletion, then re-run with confirmed: true."
      : SUGGESTED_ACTIONS[error_kind];

  return { error_kind, summary, suggested_action };
}
