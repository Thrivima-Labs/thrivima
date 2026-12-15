/**
 * R8-A: a Hole draft as gc-core's `HoleRequest` (crates/gc-core/src/standards/hole.rs),
 * evaluated the way gc-features `regen/hole.rs::request` does: only the fields
 * in use, lengths in mm, angles in degrees, "auto" as null. The dialog's
 * preview and the rebuild then resolve the same request with the same code.
 */
import type { ParamValue } from "../../doc/types";
import { local } from "../../kernel/local";
import type { FeatureDef } from "../catalog";

export interface HoleQuery {
  request: Record<string, unknown>;
  /** The drill depth when the dialog knows it (blind), else null. */
  depth: number | null;
  through: boolean;
}

export function rawParam(def: FeatureDef, params: Record<string, ParamValue>, key: string): ParamValue | undefined {
  return params[key] ?? def.params.find((p) => p.key === key)?.default;
}

const str = (v: ParamValue | undefined): string => (v && (v.t === "choice" || v.t === "text" || v.t === "expr") ? v.v : "");

/** A length or angle expression: its value, null for "auto"/empty, undefined when it does not evaluate. */
export function quantity(text: string, variables: Record<string, string>): number | null | undefined {
  const t = text.trim();
  if (!t || t === "auto") return null;
  try {
    const r = local.expr(t, variables);
    return r.error || r.value == null ? undefined : r.value;
  } catch {
    return undefined;
  }
}

export function holeQuery(def: FeatureDef, params: Record<string, ParamValue>, variables: Record<string, string>): HoleQuery {
  const get = (k: string) => str(rawParam(def, params, k));
  const bool = (k: string) => {
    const v = rawParam(def, params, k);
    return v?.t === "bool" && v.v;
  };
  const num = (k: string, on = true) => (on ? quantity(get(k), variables) ?? null : null);
  const kind = get("type") || "clearance";
  const style = get("style") || "simple";
  const end = get("end") || "through_all";
  const standard = get("standard") || "iso";
  const tapped = kind === "tapped" || kind === "tapered_tapped";
  const blind = end === "blind";
  let thread_class = get("thread_class").trim();
  // As the rebuild reads it: before R8 the class defaulted to 6H for every standard.
  if (thread_class === "6H" && standard !== "iso") thread_class = "";
  const depth = blind ? num("depth") : null;
  const request: Record<string, unknown> = {
    standard,
    type: kind,
    size: get("size"),
    fit: get("fit") || "normal",
    diameter: kind === "drilled" ? num("diameter") : null,
    style,
    fastener: get("fastener") || "auto",
    end,
    depth,
    thread_depth: num("thread_depth", tapped),
    thread_through: bool("thread_through"),
    thread_class,
    hand: get("hand") || "right",
    thread_relief: tapped && bool("thread_relief"),
    tap: get("tap") || "cutting",
    bottom: get("bottom") || "point",
    tip_angle: blind ? num("tip_angle") ?? 0 : 0,
    taper_bore: get("taper_bore") || "drill",
    cbore_diameter: num("cbore_diameter", style === "counterbore"),
    cbore_depth: num("cbore_depth", style === "counterbore"),
    csink_diameter: num("csink_diameter", style === "countersink"),
    csink_angle: num("csink_angle", style === "countersink"),
    spotface_diameter: num("spotface_diameter", style === "spotface"),
    spotface_depth: num("spotface_depth", style === "spotface"),
    cdrill_diameter: num("cdrill_diameter", style === "counterdrill"),
    cdrill_depth: num("cdrill_depth", style === "counterdrill"),
    cdrill_angle: num("cdrill_angle", style === "counterdrill"),
  };
  // Up to next ends where the part does: the callout says THRU, as the rebuild's does when it exits.
  return { request, depth, through: end === "through_all" || end === "up_to_next" };
}
