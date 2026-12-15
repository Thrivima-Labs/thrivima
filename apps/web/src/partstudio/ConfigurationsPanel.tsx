/**
 * The Configurations dock panel (plan §4.6 item 14, C5, PS-15; R7-C): one
 * selector for the configuration the model shows, and the design table
 * (configurations × variables, feature parameters and suppression), which
 * loads when the panel is first shown (weld/DesignTablePanel.tsx).
 */
import { lazy, Suspense } from "react";
import type { Document, Op, PartStudio as PS } from "../doc/types";
import { Field, Select, Skeleton } from "../ui";
import "./configurationsPanel.css";
import type { RegenResult } from "./regen";

const DesignTablePanel = lazy(() => import("./weld/DesignTablePanel"));

// Radix Select items can't have an empty value; no configuration name starts with NUL.
const DEFAULT = "\u0000default";

export function ConfigurationsPanel(p: {
  ps: PS;
  doc: Document;
  tabId: string;
  studioName: string;
  readOnly: boolean;
  active: string | null;
  onActivate: (c: string | null) => void;
  apply(op: Op, label?: string): boolean;
  undo(): void;
  regenConfig?(configuration: string | null, ops: Op[]): Promise<RegenResult | null>;
}) {
  const configs = Object.keys(p.ps.configurations ?? {});
  return (
    <div className="ps-configs">
      {configs.length > 0 && (
        // One selector says which configuration the model shows (plan §4.6 item 14).
        <Field label="Shown configuration" htmlFor="ps-config-active">
          <Select
            id="ps-config-active"
            value={p.active ?? DEFAULT}
            options={[{ value: DEFAULT, label: "Default" }, ...configs.map((c) => ({ value: c, label: c }))]}
            onValueChange={(v) => p.onActivate(v === DEFAULT ? null : v)}
          />
        </Field>
      )}
      <Suspense fallback={<Skeleton height={96} />}>
        <DesignTablePanel {...p} />
      </Suspense>
    </div>
  );
}
