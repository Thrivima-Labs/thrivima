/**
 * The last rung of the sketch's Esc ladder (plan section 2.6): with no tool
 * step, no tool and no selection left, Esc asks whether to leave the sketch.
 * Three answers, so it composes the S0 Dialog instead of ConfirmDialog: keep
 * editing (also the dialog's × and the default for Enter), finish, or
 * discard. Keep editing has the focus because the dialog comes from a run of
 * Esc presses, and the Enter that often follows them belongs to a value being
 * typed: it must not finish a half-drawn sketch (2db-07).
 */
import { phrase } from "../../i18n";
import { useRef } from "react";
import { Button } from "../../ui/components/Button";
import { Dialog } from "../../ui/components/Dialog";

export interface ExitSketchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Sketch 1", or "this sketch" before the host passes a name. */
  name: string;
  /** Anything differs from when the sketch opened. */
  changed: boolean;
  /** Leaving without changes deletes the feature (a new, empty sketch). */
  removesFeature: boolean;
  onFinish: () => void;
  onDiscard: () => void;
}

export function ExitSketchDialog({ open, onOpenChange, name, changed, removesFeature, onFinish, onDiscard }: ExitSketchDialogProps) {
  const keep = useRef<HTMLButtonElement>(null);
  const description = changed
    ? `Finish keeps your changes to ${name}. Discard throws them away.`
    : removesFeature
      ? `${upper(name)} is empty, so leaving removes it.`
      : `Nothing has changed in ${name}.`;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={phrase("Exit sketch?")}
      description={description}
      size={400}
      initialFocus={keep}
      className="sk-exit-dialog"
      footer={
        changed ? (
          <>
            <Button variant="danger" className="sk-exit-discard" onClick={onDiscard}>
              {phrase("Discard changes")}
            </Button>
            <Button ref={keep} variant="secondary" onClick={() => onOpenChange(false)}>
              {phrase("Keep editing")}
            </Button>
            <Button variant="primary" onClick={onFinish}>
              {phrase("Finish sketch")}
            </Button>
          </>
        ) : (
          <>
            <Button ref={keep} variant="secondary" onClick={() => onOpenChange(false)}>
              {phrase("Keep editing")}
            </Button>
            <Button variant="primary" onClick={onDiscard}>
              {phrase("Exit sketch")}
            </Button>
          </>
        )
      }
    />
  );
}

const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
