/**
 * Whether a request made something. One that made and changed nothing gives its coins back (AgentPanel.tsx), and a
 * change to the design is not the only thing that is made: a strength study, a picture and a file are worth their coins too.
 */
import type { Op } from "../../doc/types";
import type { AgentOutcome, Step } from "./loop";

/** Gone to the person, or done in another document, the moment the step is: whatever becomes of the request. */
const AT_ONCE = /^(export_\w+|post_gcode|edit_other_document)$/;
/** Made or told only when the request ends well: Stop and a failure take these away with the rest. */
const AT_THE_END = /^(generate_image|run_fea|run_physics_sim|run_motion_study|run_gen_study|run_parametric_study|print_orientation_study)$/;

/** What a step hands over besides a change to the design, should it go well. Looking something up for an answer is not that. */
export function gives(tool: string, args: unknown): Step["gives"] {
  const a = (args && typeof args === "object" ? args : {}) as { id?: unknown; dry_run?: unknown };
  if (a.dry_run === true) return undefined;
  if (tool === "run_command") return /(^|\.)export/i.test(String(a.id ?? "")) ? "now" : undefined;
  return AT_ONCE.test(tool) ? "now" : AT_THE_END.test(tool) ? "end" : undefined;
}

/** `ended`: the request came to its own end, and nothing was taken back. */
export const delivered = (steps: readonly Step[], ended: boolean): boolean =>
  steps.some((s) => s.status === "ok" && (s.gives === "now" || (ended && s.gives === "end")));

/** A feature that is lines or a place to draw them: nothing to see, save or print until a shape is made from it. */
export const isOutline = (f: { kind: string }): boolean => /^(sketch|sketch3d|plane)$/.test(f.kind);

/** Whether these changes only draw lines of their own, which no shape uses yet: the design looks as it did. */
export function onlyDraws(ops: readonly Op[]): boolean {
  const drawn = new Set<string>();
  const ok = (op: Op): boolean => {
    if (op.op === "batch") return op.ops.every(ok);
    if (op.op === "add_feature") return isOutline(op.feature) && !!drawn.add(op.feature.id);
    return "feature" in op && typeof op.feature === "string" && drawn.has(op.feature);
  };
  return ops.every(ok);
}

export const madeSomething = (o: Pick<AgentOutcome, "steps" | "changes" | "outline" | "fea" | "rolledBack" | "stopped">): boolean =>
  (!!o.changes && !o.outline) || !!o.fea || delivered(o.steps, !o.rolledBack && !o.stopped);
