/**
 * The floating pill a view shows while a section view is on or while picking
 * a flat face on the canvas: shows status + live offset, lets the user pick
 * any flat face directly, flip the cut side without moving the plane, or turn
 * the section off in one click. On a phone its buttons are words on a line of
 * their own, 44 px high: there are no tooltips, and two small icons are not
 * two choices.
 */
import { ArrowLeftRight, Crosshair, Slice as SectionIcon, X } from "lucide-react";
import { phrase } from "../i18n";
import { Button, IconButton, usePhone } from "../ui";
import type { SectionView } from "./section";

export function SectionBadge({
  section,
  insets,
  picking,
  onPickFace,
  onFlip,
  onClear,
}: {
  section?: SectionView | null;
  insets?: { top: number };
  picking?: boolean;
  onPickFace?: (on: boolean) => void;
  onFlip?: () => void;
  onClear?: () => void;
}) {
  const phone = usePhone();
  const top = 12 + (insets?.top ?? 0);
  if (picking) {
    return (
      <div className="vp-section-badge is-picking" role="status" data-section-badge data-section-picking-badge style={{ top }}>
        <Crosshair size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
        <span>{phrase(phone ? "Tap a flat face to cut there" : "Click a flat face to place the section plane")}</span>
        {onPickFace && (
          <Button size="sm" variant="ghost" data-section-pick-cancel onClick={() => onPickFace(false)}>
            {phrase("Cancel")}
          </Button>
        )}
      </div>
    );
  }
  if (!section || !section.planes.length) return null;
  const scope = section.bodies ? (section.bodies.length === 1 ? "1 part" : `${section.bodies.length} parts`) : "everything";
  const label = section.offsetLabel
    ? `${phrase("Section view")} · ${scope} · ${section.offsetLabel}`
    : `${phrase("Section view · cuts")} ${scope}`;
  if (phone)
    return (
      <div className="vp-section-badge is-phone" role="status" data-section-badge style={{ top }}>
        <span className="vp-section-text num">{label}</span>
        <span className="vp-section-acts">
          {onPickFace && <Button variant="subtle" data-section-pick-face onClick={() => onPickFace(true)}>Pick a face</Button>}
          {onFlip && <Button variant="subtle" data-section-flip-side onClick={onFlip}>Flip</Button>}
          {onClear && <Button variant="subtle" aria-label={phrase("Turn off the section view")} onClick={onClear}>Turn off</Button>}
        </span>
      </div>
    );
  return (
    <div className="vp-section-badge" role="status" data-section-badge style={{ top }}>
      <SectionIcon size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
      <span className="vp-section-text num">{label}</span>
      {onPickFace && (
        <Button size="sm" variant="ghost" icon={Crosshair} data-section-pick-face onClick={() => onPickFace(true)}>
          {phrase("Select face")}
        </Button>
      )}
      {onFlip && (
        <IconButton
          size={24}
          icon={ArrowLeftRight}
          label="Flip cut side"
          description="Keep the other half of the model without moving the section plane."
          data-section-flip-side
          onClick={onFlip}
        />
      )}
      {onClear && (
        <IconButton
          size={24}
          icon={X}
          label="Turn the section view off"
          description="Shows the whole model again. The section's settings are kept."
          onClick={onClear}
        />
      )}
    </div>
  );
}
