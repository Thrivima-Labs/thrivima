/**
 * Shows or hides one thing from its row in the feature and part lists. With a pointer it is the eye CAD programs use;
 * on a phone, where an icon has no tooltip, it is the word of what a tap does.
 */
import { Eye, EyeOff } from "lucide-react";
import type { MouseEvent } from "react";
import { phrase, phraseWith } from "../i18n";
import { Button, IconButton, usePhone } from "../ui";

export function EyeToggle({ shown, what, label = phraseWith(shown ? "Hide {name}" : "Show {name}", { name: phrase(what) }), onToggle }: { shown: boolean; /** What it shows or hides, for its name ("Top"). */ what: string; label?: string; onToggle: () => void }) {
  const props = {
    tabIndex: -1,
    onClick: (e: MouseEvent) => {
      e.stopPropagation();
      onToggle();
    },
    onDoubleClick: (e: MouseEvent) => e.stopPropagation(),
  };
  if (usePhone())
    return (
      <Button {...props} variant="ghost" className="ps-eye-word" aria-label={label}>
        {shown ? "Hide" : "Show"}
      </Button>
    );
  return <IconButton {...props} className={`ps-eye${shown ? " is-shown" : ""}`} size={24} label={label} icon={shown ? Eye : EyeOff} pressed={shown} />;
}
