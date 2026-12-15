/**
 * The Mirror panel's body (SK-4): an explicit "Mirror line" field and an
 * "Entities" field, filled by picking in the canvas while the panel is open.
 * The Sketcher draws the copies as a live preview and checks that the result
 * solves before Mirror is enabled.
 */
import { phrase } from "../../i18n";
import { CircleAlert } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Button } from "../../ui/components/Button";
import { RefField } from "../../ui/components/RefField";
import { plural } from "../../ui/format";

export interface MirrorFormProps {
  axis: { ref: string; label: string } | null;
  entities: { ref: string; label: string }[];
  field: "axis" | "entities";
  /** Id of the Entities field's box, so the Sketcher can move focus to it. */
  entitiesId: string;
  /** Why Mirror cannot run yet: a missing pick, or a result that does not solve. */
  problem: string | null;
  /** The problem is the solver's verdict, not a missing pick, so it shows as an error. */
  failed: boolean;
  onField: (field: "axis" | "entities") => void;
  onRemove: (field: "axis" | "entities", ref: string) => void;
  onChipHover: (ref: string | null) => void;
  onApply: () => void;
  onCancel: () => void;
}

export function MirrorForm({ axis, entities, field, entitiesId, problem, failed, onField, onRemove, onChipHover, onApply, onCancel }: MirrorFormProps) {
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Enter applies from the fields; on a button it presses that button.
    if (e.key !== "Enter" || e.defaultPrevented || (e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    if (!problem) onApply();
  };
  return (
    <div className="sk-mirror-form" onKeyDown={onKeyDown}>
      <RefField
        label="Mirror line"
        required
        active={field === "axis"}
        refs={axis ? [axis] : []}
        prompt="Select a line"
        onActivate={() => onField("axis")}
        onRemove={(r) => onRemove("axis", r)}
        onChipHover={onChipHover}
      />
      <RefField
        id={entitiesId}
        label="Entities"
        required
        active={field === "entities"}
        refs={entities}
        count={entities.length ? plural(entities.length, "entity", "entities") : undefined}
        prompt="Select lines, circles or arcs"
        onActivate={() => onField("entities")}
        onRemove={(r) => onRemove("entities", r)}
        onChipHover={onChipHover}
      />
      {failed && problem ? (
        <p className="sk-mirror-error" role="alert">
          <CircleAlert size={14} strokeWidth={1.75} absoluteStrokeWidth aria-hidden="true" />
          {problem}
        </p>
      ) : (
        <p className="sk-mirror-hint" role="status">
          {problem ?? `The copies are tied to the originals with symmetric constraints.`}
        </p>
      )}
      <div className="sk-mirror-actions">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {phrase("Cancel")}
        </Button>
        <Button size="sm" variant="primary" onClick={onApply} disabled={!!problem} disabledReason={problem ?? "Pick the mirror line and the entities first"}>
          {phrase("Mirror")}
        </Button>
      </div>
    </div>
  );
}
