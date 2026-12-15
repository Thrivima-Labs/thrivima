/**
 * Section on a model plane: the cut is defined on the part (a model axis
 * through its centre with an offset, or a datum plane from its 3D
 * annotations) rather than by a line drawn on the parent view, so the section
 * follows the model when it changes. The server draws it before it is kept:
 * a plane the parent view does not see edge-on is refused with the reason.
 */
import { phrase } from "../i18n";
import { useState } from "react";
import { Button, Dialog, Field, NumberInput, Select } from "../ui";
import type { ViewHatch } from "./model";

export type PlaneChoice = { kind: "axis"; axis: "x" | "y" | "z"; offset: number } | { kind: "datum"; letter: string };

export interface SectionPlaneDialogProps {
  open: boolean;
  parentTitle: string;
  /** Datum letters the part's 3D annotations define on planar faces. */
  datums: string[];
  busy: boolean;
  error: string | null;
  onCancel(): void;
  onCreate(plane: PlaneChoice, hatch: NonNullable<ViewHatch["pattern"]>): void;
}

export function SectionPlaneDialog(p: SectionPlaneDialogProps) {
  const [choice, setChoice] = useState<string>("x");
  const [offset, setOffset] = useState(0);
  const [hatch, setHatch] = useState<NonNullable<ViewHatch["pattern"]>>("general");
  const isDatum = choice.startsWith("datum:");
  const options = [
    { value: "x", label: "Across X, through the part's centre" },
    { value: "y", label: "Across Y, through the part's centre" },
    { value: "z", label: "Across Z, through the part's centre" },
    ...p.datums.map((d) => ({ value: `datum:${d}`, label: `Datum plane ${d}` })),
  ];
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onCancel()} title={phrase("Section on a model plane")} size={400}
      description={`Cuts ${p.parentTitle} on a plane of the part, so the section follows the model. The plane must be seen edge-on in that view.`}
      footer={
        <>
          <Button variant="ghost" size="md" onClick={p.onCancel}>{phrase("Cancel")}</Button>
          <Button variant="primary" size="md" loading={p.busy} onClick={() => p.onCreate(isDatum ? { kind: "datum", letter: choice.slice(6) } : { kind: "axis", axis: choice as "x" | "y" | "z", offset }, hatch)}>{phrase("Add section")}</Button>
        </>
      }>
      <div className="dt-plane-form">
        <Field label="Cutting plane">
          <Select size={28} value={choice} onValueChange={setChoice} options={options} aria-label={phrase("Cutting plane")} />
        </Field>
        {!isDatum && (
          <Field label="Offset from the centre (mm)">
            <NumberInput size={28} value={offset} unit="mm" onChange={(_, v) => v != null && setOffset(v)} aria-label={phrase("Offset from the centre")} />
          </Field>
        )}
        <Field label="Hatch">
          <Select size={28} value={hatch} onValueChange={(v) => setHatch(v as NonNullable<ViewHatch["pattern"]>)} aria-label={phrase("Hatch")}
            options={[{ value: "general", label: "General (ANSI31)" }, { value: "steel", label: "Steel (ANSI32)" }, { value: "bronze", label: "Bronze (ANSI33)" }, { value: "cross", label: "Plastic, rubber (ANSI37)" }]} />
        </Field>
        {p.error && <p className="dt-props-warning" role="alert">{p.error}</p>}
      </div>
    </Dialog>
  );
}
