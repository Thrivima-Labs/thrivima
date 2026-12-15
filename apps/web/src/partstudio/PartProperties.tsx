/**
 * Right-click Properties for a Component body: standard manufacturing
 * materials (with their usual densities), a custom colour, and the resulting
 * mass. Nothing is written until Done; the canvas already shows the draft look.
 */
import { phrase } from "../i18n";
import { Palette } from "lucide-react";
import { useState } from "react";
import { Button, Checkbox, Field, FloatingPanel, Input, NumberInput, Select } from "../ui";
import { formatMass } from "../ui/format";
import { VIEW_ONLY } from "./disabled";
import {
  hexToRgb,
  MATERIAL_NAMES,
  materialDensity,
  rgbToHex,
  withMaterial,
  type PartProps,
} from "./partProps";

interface Props {
  name: string;
  draft: PartProps;
  /** This body's mass in grams, when volume and density are known. */
  partMassG?: number;
  /** Sum of every body's mass that has a density assigned. */
  systemMassG?: number;
  /** How many bodies still have no density, so the system total is incomplete. */
  unweighed?: number;
  readOnly: boolean;
  /** Why `name` can't be saved (another part already has it), or null. */
  validateName?: (name: string) => string | null;
  onChange: (next: PartProps) => void;
  onDone: () => void;
  onCancel: () => void;
}

const NONE = "__none__";
const MATERIAL_OPTIONS = [
  { value: NONE, label: "None" },
  ...MATERIAL_NAMES.map((name) => ({ value: name, label: name })),
];

export function PartProperties({ name, draft, partMassG, systemMassG, unweighed, readOnly, validateName, onChange, onDone, onCancel }: Props) {
  const material = draft.material;
  const standard = materialDensity(draft.material);
  const density = draft.density ?? standard;
  const nameError = !readOnly && validateName ? validateName(draft.name ?? name) : null;
  const committedHex = draft.color ? rgbToHex(draft.color) : "";
  const [hexText, setHexText] = useState(committedHex);
  const [seenHex, setSeenHex] = useState(committedHex);
  if (seenHex !== committedHex) {
    setSeenHex(committedHex);
    setHexText(committedHex);
  }
  // Native colour inputs require a hex value; satin grey until the user picks one.
  // check-ui-allow raw-hex: <input type="color"> cannot read CSS variables
  const hex = committedHex || "#98a2ae";
  const densityHint = standard != null && density != null && Math.abs(density - standard) > 1e-6
    ? `Typical for ${draft.material} is ${standard} g/cm³.`
    : standard != null
      ? "Typical density for this material in manufacturing."
      : "Grams per cubic centimetre.";

  return (
    <FloatingPanel
      className="feature-dialog ps-dialog"
      persistKey="partstudio.part-properties"
      title={draft.name?.trim() || name}
      icon={Palette}
      typeLabel="Properties"
      onDone={() => {
        if (nameError) return;
        onDone();
      }}
      onCancel={onCancel}
      doneDisabledReason={readOnly ? VIEW_ONLY : nameError ?? undefined}
    >
      <p className="ps-dialog-summary">{phrase("Name, material, colour and density for this part. The mass uses the rebuilt volume.")}</p>
      <div className="ps-dialog-fields">
        <Field label="Name" orientation="horizontal" error={nameError ?? undefined}>
          <Input
            value={draft.name ?? name}
            disabled={readOnly}
            aria-label={phrase("Part name")}
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
          />
        </Field>
        <Field label="Material" orientation="horizontal">
          <Select
            value={material ?? NONE}
            placeholder={phrase("None")}
            disabled={readOnly}
            onValueChange={(v) => onChange(withMaterial(draft, v === NONE ? undefined : v))}
            options={material && !MATERIAL_NAMES.includes(material)
              ? [...MATERIAL_OPTIONS, { value: material, label: material }]
              : MATERIAL_OPTIONS}
          />
        </Field>
        <Field label="Colour" orientation="horizontal">
          <div className="ps-color-row">
            <input
              type="color"
              aria-label={phrase("Part colour")}
              value={hex}
              disabled={readOnly}
              onChange={(e) => {
                const rgb = hexToRgb(e.target.value);
                if (rgb) onChange({ ...draft, color: rgb });
              }}
            />
            <Input
              value={hexText}
              placeholder={phrase("Default")}
              disabled={readOnly}
              onChange={(e) => {
                const t = e.target.value;
                setHexText(t);
                const trimmed = t.trim();
                if (!trimmed) {
                  const next = { ...draft };
                  delete next.color;
                  onChange(next);
                  return;
                }
                const rgb = hexToRgb(trimmed);
                if (rgb) onChange({ ...draft, color: rgb });
              }}
            />
            {draft.color && !readOnly && (
              <Button size="sm" variant="ghost" onClick={() => {
                const next = { ...draft };
                delete next.color;
                onChange(next);
              }}>
                {phrase("Reset")}
              </Button>
            )}
          </div>
        </Field>
        <Field label="Density" orientation="horizontal" hint={densityHint} aside="g/cm³">
          <NumberInput
            value={density ?? ""}
            step={0.01}
            min={0}
            precision={2}
            disabled={readOnly}
            onChange={(_t, n) => {
              const next = { ...draft };
              if (n == null || n <= 0) delete next.density;
              else next.density = n;
              onChange(next);
            }}
          />
        </Field>
        <Checkbox
          checked={!!draft.fixed}
          disabled={readOnly}
          label="Fixed"
          description="Dragging, Move, Orient and Mate leave it where it is."
          onCheckedChange={(on) => {
            const next: PartProps = { ...draft, fixed: on };
            if (!on) delete next.fixed;
            onChange(next);
          }}
        />
        <dl className="ps-mass">
          <div>
            <dt>{phrase("This part")}</dt>
            <dd className="mono">{partMassG != null ? formatMass(partMassG) : "Choose a material"}</dd>
          </div>
          <div>
            <dt>{phrase("All parts")}</dt>
            <dd className="mono">
              {systemMassG != null ? formatMass(systemMassG) : "—"}
              {unweighed ? ` · ${unweighed} without material` : ""}
            </dd>
          </div>
        </dl>
      </div>
    </FloatingPanel>
  );
}
