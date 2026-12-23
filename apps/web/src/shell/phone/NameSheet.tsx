/** Change a design's name on a phone (docs/design/mobile-chat.md §7): from its name in the header, and from the Menu. */
import { useEffect, useId, useRef, useState } from "react";
import { phrase } from "../../i18n";
import { Button, Input } from "../../ui";
import { ActionSheet } from "../../ui/components/ActionSheet";
import type { RenameDialogProps } from "./RenameDialog";

export function NameSheet({ open, name, onClose, onRename }: RenameDialogProps) {
  const [value, setValue] = useState(name);
  const field = useRef<HTMLInputElement>(null);
  const form = useId();
  useEffect(() => {
    if (open) setValue(name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const next = value.trim();
  return (
    <ActionSheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="Change name"
      initialFocus={field}
      footer={
        <Button variant="primary" type="submit" form={form} disabled={!next} disabledReason="Type a name first">
          {phrase("Save")}
        </Button>
      }
    >
      <form
        id={form}
        className="ui-asheet-field"
        onSubmit={(e) => {
          e.preventDefault();
          if (!next) return;
          if (next !== name) onRename(next);
          onClose();
        }}
      >
        <Input ref={field} value={value} maxLength={120} aria-label={phrase("Name")} enterKeyHint="done" autoComplete="off" onFocus={(e) => e.currentTarget.select()} onChange={(e) => setValue(e.target.value)} />
      </form>
    </ActionSheet>
  );
}
