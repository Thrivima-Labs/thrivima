/**
 * Sketch with nothing to sketch on (plan §4.6 item 11, PS-9, SK-21): the
 * Component asks for a plane instead of guessing Top. The origin planes
 * show, a click on a plane or a flat face starts the sketch there, and this
 * prompt offers the three origin planes as buttons, so the keyboard path is
 * Sketch, then Enter (Top) or Tab to Front or Right. Esc gives up.
 */
import { phrase } from "../i18n";
import { X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useBackCloses } from "../shell/phone/back";
import { Button, IconButton, usePhone } from "../ui";
import { ReferencePlane, Sketch } from "../ui/icons/cad/core";
import type { PickKind } from "../viewport/types";
import "./planePick.css";

/** What the canvas picks while a plane is wanted: origin planes, plane features and faces (only flat ones take). */
export const PLANE_PICK_FILTER: ReadonlySet<PickKind> = new Set<PickKind>(["plane", "face"]);

export const ORIGIN_PLANES = [
  { ref: "plane:top", label: "Top" },
  { ref: "plane:front", label: "Front" },
  { ref: "plane:right", label: "Right" },
] as const;

export function PlanePickPrompt({ onPlane, onCancel }: { onPlane(ref: string): void; onCancel(): void }) {
  const first = useRef<HTMLButtonElement>(null);
  useBackCloses(usePhone(), onCancel);
  // Focus goes to Top, so Enter right after Sketch sketches there; the canvas still takes a click.
  // Two frames on, like the shell's own focus moves (shell/focus.ts), which would otherwise take it back.
  useEffect(() => {
    let id = requestAnimationFrame(() => (id = requestAnimationFrame(() => first.current?.focus({ preventScroll: true }))));
    return () => cancelAnimationFrame(id);
  }, []);
  return (
    <div className="ps-plane-pick" role="region" aria-label={phrase("Pick a sketch plane")}>
      <div className="ps-plane-pick-card">
        <Sketch className="ps-plane-pick-icon" size={20} aria-hidden="true" />
        <p className="ps-plane-pick-text" role="status">
          <strong>{phrase("Pick a plane or a flat face")}</strong>
          <span>{phrase("to sketch on, or choose an origin plane:")}</span>
        </p>
        <div className="ps-plane-pick-actions">
          {ORIGIN_PLANES.map((p, i) => (
            <Button key={p.ref} ref={i === 0 ? first : undefined} size="sm" variant={i === 0 ? "primary" : "secondary"} icon={ReferencePlane} onClick={() => onPlane(p.ref)}>
              {p.label}
            </Button>
          ))}
        </div>
        <IconButton label="Cancel" description="Leave without sketching" shortcut="Escape" icon={X} size={24} onClick={onCancel} />
      </div>
    </div>
  );
}
