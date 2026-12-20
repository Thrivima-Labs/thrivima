/**
 * Zero-dialog direct-modeling HUD for everyday features (extrude, fillet,
 * chamfer, hole, shell). Floats at the bottom-center of the 3D stage with the
 * primary numeric value, quick operation/flip toggles, live volume consequence,
 * and 1-click expansion to the full FeatureDialog ("All options").
 */
import { phrase } from "../i18n";
import { ArrowLeftRight, Check, SlidersHorizontal, X } from "lucide-react";
import type { KeyboardEvent } from "react";
import type { ParamValue } from "../doc/types";
import { Button, IconButton, Segmented, Spinner, Tooltip } from "../ui";
import { BooleanIntersect, BooleanSubtract, BooleanUnion, featureKindIcon, NewBody } from "../ui/icons/cad/core";
import type { FeatureDef } from "./catalog";
import { VIEW_ONLY, why } from "./disabled";
import { exprText, type Draft } from "./draft";
import { ExprInput } from "./ExprInput";
import type { FeatureStatus } from "./regen";

export interface QuickFeatureSpec {
  primaryKey: string;
  primaryLabel: string;
  unit?: string;
  operationKey?: string;
  flipKey?: string;
  flipLabel?: string;
}

const QUICK_SPECS: Record<string, QuickFeatureSpec> = {
  extrude: { primaryKey: "depth", primaryLabel: "Depth", unit: "mm", operationKey: "operation", flipKey: "flip", flipLabel: "Flip direction" },
  revolve: { primaryKey: "angle", primaryLabel: "Angle", unit: "°", operationKey: "operation" },
  fillet: { primaryKey: "radius", primaryLabel: "Radius", unit: "mm" },
  chamfer: { primaryKey: "distance", primaryLabel: "Distance", unit: "mm" },
  hole: { primaryKey: "diameter", primaryLabel: "Diameter", unit: "mm" },
  shell: { primaryKey: "thickness", primaryLabel: "Thickness", unit: "mm", flipKey: "outward", flipLabel: "Shell outward" },
  draft: { primaryKey: "angle", primaryLabel: "Angle", unit: "°" },
  offset_face: { primaryKey: "distance", primaryLabel: "Distance", unit: "mm", flipKey: "flip", flipLabel: "Opposite direction" },
};

export function supportsInlineHud(kind: string, params?: Record<string, ParamValue>): boolean {
  if (!(kind in QUICK_SPECS)) return false;
  if (kind === "hole" && params) {
    return params.type?.t === "choice" && params.type.v === "drilled";
  }
  return true;
}

export interface InlineFeatureHudProps {
  def: FeatureDef;
  draft: Draft;
  variables: Record<string, string>;
  status?: FeatureStatus;
  updating: boolean;
  readOnly: boolean;
  commitBlocked?: string | null;
  volumeDeltaText?: string | null;
  hasFilterBelow: boolean;
  onChange: (key: string, value: ParamValue) => void;
  onDone: () => void;
  onCancel: () => void;
  onExpand: () => void;
}

export function InlineFeatureHud({
  def,
  draft,
  variables,
  status,
  updating,
  readOnly,
  commitBlocked,
  volumeDeltaText,
  hasFilterBelow,
  onChange,
  onDone,
  onCancel,
  onExpand,
}: InlineFeatureHudProps) {
  const spec = QUICK_SPECS[draft.kind];
  if (!spec) return null;

  const Icon = featureKindIcon(draft.kind);
  const showPrimary = draft.kind !== "hole" || (draft.params.type?.t === "choice" && draft.params.type.v === "drilled");
  const rawVal = draft.params[spec.primaryKey];
  const valText = exprText(rawVal ?? def.params.find((p) => p.key === spec.primaryKey)?.default);
  const rawOp = spec.operationKey ? draft.params[spec.operationKey] : undefined;
  const opVal = spec.operationKey ? (rawOp?.t === "choice" ? rawOp.v : "new") : null;
  const rawFlip = spec.flipKey ? draft.params[spec.flipKey] : undefined;
  const flipVal = spec.flipKey ? (rawFlip?.t === "bool" ? rawFlip.v : false) : false;
  const hasError = status?.status === "error";

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      if (!readOnly && !commitBlocked) onDone();
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  return (
    <div
      className={`ps-island ps-inline-hud${hasFilterBelow ? " has-filter" : ""}${hasError ? " has-error" : ""}`}
      role="dialog"
      aria-label={`${draft.name} quick controls`}
      data-island-avoid=""
      onKeyDown={onKeyDown}
    >
      <div className="ps-inline-hud-title">
        <Icon size={16} aria-hidden="true" />
        <span className="ps-inline-hud-name">{draft.name}</span>
        {updating && <Spinner size={12} label="Updating preview" />}
      </div>

      <span className="ps-action-dock-sep" aria-hidden="true" />

      {showPrimary && (
        <label className="ps-inline-hud-field" htmlFor={`hud-${spec.primaryKey}`}>
          <span className="ps-inline-hud-label">{spec.primaryLabel}</span>
          <ExprInput
            id={`hud-${spec.primaryKey}`}
            variables={variables}
            className="ps-expr ps-inline-hud-input"
            value={valText ?? ""}
            unit={spec.unit}
            disabled={readOnly}
            onChange={(t) => onChange(spec.primaryKey, { t: "expr", v: t })}
          />
        </label>
      )}

      {spec.operationKey && opVal && (
        <Segmented
          aria-label={phrase("Operation")}
          collapse="none"
          value={opVal}
          onValueChange={(v) => onChange(spec.operationKey!, { t: "choice", v })}
          options={[
            { value: "new", label: "New", icon: NewBody },
            { value: "add", label: "Add", icon: BooleanUnion },
            { value: "remove", label: "Cut", icon: BooleanSubtract },
            { value: "intersect", label: "Intersect", icon: BooleanIntersect },
          ]}
        />
      )}

      {spec.flipKey && (
        <Tooltip content={spec.flipLabel ?? "Flip"} side="top">
          <IconButton
            size={28}
            icon={ArrowLeftRight}
            label={spec.flipLabel ?? "Flip"}
            pressed={flipVal}
            variant={flipVal ? "subtle" : "ghost"}
            {...why(readOnly && VIEW_ONLY)}
            onClick={() => onChange(spec.flipKey!, { t: "bool", v: !flipVal })}
          />
        </Tooltip>
      )}

      {volumeDeltaText && (
        <span className="ps-inline-hud-delta ui-num" title={phrase("Live volume change")}>
          {volumeDeltaText}
        </span>
      )}

      <span className="ps-action-dock-sep" aria-hidden="true" />

      <div className="ps-inline-hud-actions">
        <Tooltip content="All options" description="Open the full feature panel" side="top">
          <IconButton size={28} icon={SlidersHorizontal} label="All options" onClick={onExpand} />
        </Tooltip>
        <Tooltip content="Cancel" shortcut="Escape" side="top">
          <IconButton size={28} icon={X} label="Cancel" onClick={onCancel} />
        </Tooltip>
        <Button
          size="sm"
          variant="primary"
          icon={Check}
          {...why(readOnly ? VIEW_ONLY : commitBlocked)}
          onClick={onDone}
        >
          {phrase("Done")}
        </Button>
      </div>
    </div>
  );
}
