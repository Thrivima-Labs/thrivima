import { phrase } from "../../i18n";
import { useEffect, useState } from "react";
import { Button, Dialog, Input } from "../../ui";

/** Rename document on a phone (More): the header has no room for the name, so it is typed here, never in prompt(). */
export function RenameDialog({ open, name, onClose, onRename }: { open: boolean; name: string; onClose: () => void; onRename: (name: string) => void }) {
  const [value, setValue] = useState(name);
  useEffect(() => {
    if (open) setValue(name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const next = value.trim();
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={phrase("Rename document")}
      size={400}
      onSubmit={() => {
        if (next && next !== name) onRename(next);
        onClose();
      }}
      footer={
        <>
          <Button onClick={onClose}>{phrase("Cancel")}</Button>
          <Button variant="primary" type="submit" disabled={!next} disabledReason="Type a name">
            {phrase("Rename")}
          </Button>
        </>
      }
    >
      <Input value={value} aria-label={phrase("Document name")} maxLength={120} onChange={(e) => setValue(e.target.value)} />
    </Dialog>
  );
}
